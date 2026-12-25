import { type Collection, type ItemScores, type RepoScope, resolveShownRepos } from '@top-right/model';
import { type RefObject, useCallback, useRef, useState } from 'react';

import {
  agentDiscardResponseSchema,
  type AgentEvent,
  agentEventSchema,
  type AgentOutcome,
} from '#src/shared/agent-events.ts';
import { type BatchScoresResponse, batchScoresResponseSchema, type MissingLabels } from '#src/shared/write-requests.ts';

import { describeRequestError, HostResponseError, postJson, postStream } from './host-requests.ts';
import { createMissingLabels } from './missing-labels.ts';

const EMPTY_SCOPE: RepoScope = { collectionIds: new Set(), repos: new Set() };

/** A change that the agent suggested, as the stream reports it. */
export type SuggestedChange = Extract<AgentEvent, { type: 'suggested' }>['changes'][number];

/** A batch of scores that the author commanded, as the stream reports it. */
export type CommandedBatch = Extract<AgentEvent, { type: 'commanded' }>;

/** The outcome of one item's write when the author applied a batch. */
export type BatchOutcome = BatchScoresResponse['outcomes'][number];

/** A commanded batch in the conversation, with how far the author's confirmation has got. */
export interface AgentBatch {
  batch: CommandedBatch;
  state: 'applied' | 'applying' | 'pending';
  /** When the page posted the batch, in milliseconds since the epoch; undefined until it does. */
  appliedAt: number | undefined;
  /** How long the write took, in seconds, once it is applied. */
  seconds: number | undefined;
  outcomes: BatchOutcome[];
  /** Why the last attempt to apply the batch failed. */
  failure: string | undefined;
  /** The items whose labels the page is creating before it re-applies them. */
  reapplying: string[];
  /** Why the last re-apply of an item failed, by item key. */
  reapplyFailures: Record<string, string>;
}

/** What the host wrote for an item: its resulting scores, its labels, or both. */
export interface ItemWritten {
  scores?: ItemScores | undefined;
  labels?: string[] | undefined;
}

/** The page's Repos filter, which a run can set, with what resolves it to repositories. */
export interface RepoFilterBinding {
  scope: RepoScope | undefined;
  setScope: (scope: RepoScope) => void;
  collections: readonly Collection[];
  /** The configured repositories, as `owner/name`. */
  repos: readonly string[];
}

/** The repositories that a run asked the chart to show, and the selection that it replaced. */
export interface AgentFilter {
  /** The repositories that the agent asked for, every configured one when `isAll`. */
  shown: string[];
  isAll: boolean;
  /** Why the agent chose them. */
  reason: string;
  /** The repositories shown before the run that the agent's selection leaves out. */
  hidden: string[];
  /** The selection from before the run's first change. */
  before: RepoScope;
  /** The selection that the run set; undefined when the chart already showed what the agent asked for. */
  applied: RepoScope | undefined;
  /** Whether Undo, or the run's cancellation or failure, restored `before`. */
  isUndone: boolean;
}

/** One prompt in the conversation and what its run has reported so far. */
export interface AgentRun {
  id: number;
  prompt: string;
  /** The run's stamp, which its suggestions carry; undefined until the host starts it. */
  at: string | undefined;
  /** When the page sent the prompt, in milliseconds since the epoch. */
  startedAt: number;
  /** The tool call that the agent is making, while the run is in progress. */
  activity: string | undefined;
  /** The agent's answer, as its chunks arrive. */
  message: string;
  suggestions: SuggestedChange[];
  batches: AgentBatch[];
  filter: AgentFilter | undefined;
  outcome: AgentOutcome | undefined;
  /** Why the run failed, or why its suggestions were not discarded. */
  failure: string | undefined;
  isDiscarded: boolean;
}

/**
 * The conversation, whether a run is in progress, and the actions that start, cancel, and discard runs and apply a
 * run's commanded batch.
 */
export interface AgentConversation {
  runs: readonly AgentRun[];
  isRunning: boolean;
  start: (prompt: string) => void;
  cancel: () => void;
  discard: (runId: number) => void;
  apply: (runId: number, batchId: number) => void;
  /** Creates the labels that an applied batch's item lacked, then re-applies that item alone. */
  reapply: (runId: number, batchId: number, itemKey: string) => void;
  /** Restores the selection from before the run, while the run's selection is still the chart's. */
  undoFilter: (runId: number) => void;
  /** Returns whether the run's selection is still the chart's, which Undo requires. */
  isFilterCurrent: (run: AgentRun) => boolean;
}

/**
 * Holds the page's conversation with the agent: Each prompt is a run whose events the host streams; `onItemWritten`
 * receives what the host wrote for each item that a suggestion, a discard, or an applied batch changed, and
 * `filterBinding`, undefined until the issues load, is the Repos filter that a run sets.
 */
export function useAgentRun(
  onItemWritten: (itemKey: string, written: ItemWritten) => void,
  filterBinding?: RepoFilterBinding,
): AgentConversation {
  const [runs, setRuns] = useState<AgentRun[]>([]);
  const nextId = useRef(1);
  // The latest binding, which a run's events read when they arrive.
  const binding = useRef(filterBinding);
  binding.current = filterBinding;
  const isRunning = runs.some((run) => run.outcome === undefined);

  const updateRun = useCallback((id: number, update: (run: AgentRun) => AgentRun) => {
    setRuns((current) => current.map((run) => (run.id === id ? update(run) : run)));
  }, []);

  const updateBatch = useCallback(
    (runId: number, batchId: number, update: (batch: AgentBatch) => AgentBatch) => {
      updateRun(runId, (run) => ({
        ...run,
        batches: run.batches.map((entry) => (entry.batch.id === batchId ? update(entry) : entry)),
      }));
    },
    [updateRun],
  );

  const onScores = useCallback(
    (scores: Readonly<Record<string, ItemScores>>) => {
      for (const [itemKey, written] of Object.entries(scores)) onItemWritten(itemKey, { scores: written });
    },
    [onItemWritten],
  );

  const start = useCallback(
    (prompt: string) => {
      const id = nextId.current;
      nextId.current += 1;
      setRuns((current) => [...current, createRun(id, prompt)]);
      const shownRepos = listShownRepos(binding.current);
      // The run's selection, which its later events and its outcome read.
      let filter: AgentFilter | undefined;
      const stream = { hasEnded: false };
      function rollBack(): void {
        if (filter === undefined) return;
        const restored = restoreFilter(binding, filter);
        updateRun(id, (run) => ({ ...run, filter: restored }));
      }
      void (async () => {
        try {
          await postStream('/api/agent/run', { prompt, shownRepos }, agentEventSchema, (event) => {
            switch (event.type) {
              case 'suggested':
              case 'discarded':
                onScores(event.scores);
                break;
              case 'filtered': {
                filter = applyFilter(binding, event, filter);
                const shown = filter;
                updateRun(id, (run) => ({ ...run, filter: shown }));
                break;
              }
              case 'ended':
                stream.hasEnded = true;
                if (event.outcome === 'cancelled' || event.outcome === 'failed') rollBack();
                break;
              default:
            }
            updateRun(id, (run) => applyEvent(run, event));
          });
        } catch (error) {
          rollBack();
          updateRun(id, (run) => ({ ...run, outcome: 'failed', failure: describeRequestError(error) }));
          return;
        }
        // A stream that ended without its outcome lost its connection to the host.
        if (stream.hasEnded) return;
        rollBack();
        updateRun(id, (run) => ({ ...run, outcome: 'failed', failure: 'the host did not respond' }));
      })();
    },
    [onScores, updateRun],
  );

  // The host's stream reports the cancelled run's outcome, so the answer to this request carries nothing to read.
  const cancel = useCallback(() => {
    void fetch('/api/agent/cancel', { method: 'POST' }).catch(() => {});
  }, []);

  const discard = useCallback(
    (runId: number) => {
      const run = runs.find((candidate) => candidate.id === runId);
      if (run?.at === undefined) return;
      const { at } = run;
      void (async () => {
        try {
          const { scores } = await postJson('/api/agent/discard', { at }, agentDiscardResponseSchema);
          onScores(scores);
          updateRun(runId, (current) => ({ ...current, isDiscarded: true, failure: undefined }));
        } catch (error) {
          updateRun(runId, (current) => ({ ...current, failure: `Not discarded: ${describeRequestError(error)}` }));
        }
      })();
    },
    [onScores, runs, updateRun],
  );

  const apply = useCallback(
    (runId: number, batchId: number) => {
      const entry = runs.find((run) => run.id === runId)?.batches.find((candidate) => candidate.batch.id === batchId);
      if (entry?.state !== 'pending') return;
      const appliedAt = Date.now();
      updateBatch(runId, batchId, (current) => ({ ...current, state: 'applying', appliedAt, failure: undefined }));
      void (async () => {
        try {
          const { outcomes } = await postJson(
            '/api/scores/batch',
            { entries: entry.batch.entries },
            batchScoresResponseSchema,
          );
          for (const outcome of outcomes) {
            onItemWritten(outcome.itemKey, {
              ...(outcome.kind === 'written' && { scores: outcome.scores }),
              labels: outcome.labels,
            });
          }
          const seconds = Math.max(0, Math.round((Date.now() - appliedAt) / 1000));
          updateBatch(runId, batchId, (current) => ({ ...current, state: 'applied', seconds, outcomes }));
        } catch (error) {
          // The host answers only after its writes, so an answer that refuses the batch wrote nothing.
          const consequence =
            error instanceof HostResponseError ? 'Nothing changed' : 'Some items may have changed; reload to see them';
          const failure = `Not applied: ${describeRequestError(error)}. ${consequence}. Try again.`;
          updateBatch(runId, batchId, (current) => ({ ...current, state: 'pending', failure }));
        }
      })();
    },
    [onItemWritten, runs, updateBatch],
  );

  const reapply = useCallback(
    (runId: number, batchId: number, itemKey: string) => {
      const entry = runs.find((run) => run.id === runId)?.batches.find((candidate) => candidate.batch.id === batchId);
      const outcome = entry?.outcomes.find((candidate) => candidate.itemKey === itemKey);
      const request = entry?.batch.entries.find((candidate) => candidate.itemKey === itemKey);
      if (!entry || !request || outcome?.kind !== 'refused' || entry.reapplying.includes(itemKey)) return;
      const { missingLabels } = outcome;
      if (missingLabels === undefined) return;
      updateBatch(runId, batchId, (current) => ({ ...current, reapplying: [...current.reapplying, itemKey] }));
      void (async () => {
        const result = await reapplyItem(request, missingLabels);
        if (result.kind === 'outcome') {
          const next = result.outcome;
          onItemWritten(itemKey, { ...(next.kind === 'written' && { scores: next.scores }), labels: next.labels });
        }
        updateBatch(runId, batchId, (current) => {
          const { [itemKey]: _, ...failures } = current.reapplyFailures;
          return {
            ...current,
            reapplying: current.reapplying.filter((key) => key !== itemKey),
            ...(result.kind === 'outcome'
              ? {
                  outcomes: current.outcomes.map((candidate) =>
                    candidate.itemKey === itemKey ? result.outcome : candidate,
                  ),
                  reapplyFailures: failures,
                }
              : { reapplyFailures: { ...failures, [itemKey]: result.failure } }),
          };
        });
      })();
    },
    [onItemWritten, runs, updateBatch],
  );

  const undoFilter = useCallback(
    (runId: number) => {
      const filter = runs.find((run) => run.id === runId)?.filter;
      if (filter === undefined) return;
      const restored = restoreFilter(binding, filter);
      updateRun(runId, (run) => ({ ...run, filter: restored }));
    },
    [runs, updateRun],
  );

  const isFilterCurrent = useCallback(
    (run: AgentRun) => run.filter?.applied !== undefined && run.filter.applied === filterBinding?.scope,
    [filterBinding?.scope],
  );

  return { runs, isRunning, start, cancel, discard, apply, reapply, undoFilter, isFilterCurrent };
}

// region | Helpers
/** Returns `run` with what `event` reports. */
function applyEvent(run: AgentRun, event: AgentEvent): AgentRun {
  switch (event.type) {
    case 'started':
      return { ...run, at: event.at };
    case 'activity':
      return { ...run, activity: event.text };
    case 'message':
      return { ...run, message: run.message + event.text };
    case 'suggested':
      return { ...run, suggestions: [...run.suggestions, ...event.changes] };
    case 'commanded':
      return {
        ...run,
        batches: [
          ...run.batches,
          {
            batch: event,
            state: 'pending',
            appliedAt: undefined,
            seconds: undefined,
            outcomes: [],
            failure: undefined,
            reapplying: [],
            reapplyFailures: {},
          },
        ],
      };
    case 'filtered':
      return run;
    case 'discarded':
      return { ...run, isDiscarded: run.suggestions.length > 0 };
    case 'ended':
      return { ...run, activity: undefined, outcome: event.outcome, failure: event.message };
  }
}

/**
 * Sets the chart to `repos`, which a run's earlier selection `previous` may already have changed, and returns the run's
 * selection, or `previous` before the issues load; the hidden repositories are measured against the selection from
 * before the run.
 */
function applyFilter(
  bindingRef: RefObject<RepoFilterBinding | undefined>,
  { repos, reason }: { repos: readonly string[]; reason: string },
  previous: AgentFilter | undefined,
): AgentFilter | undefined {
  const binding = bindingRef.current;
  if (binding === undefined) return previous;
  const current = binding.scope ?? EMPTY_SCOPE;
  const before = previous?.before ?? current;
  const shown = new Set(repos);
  const isAll = binding.repos.every((repo) => shown.has(repo));
  const shownBefore = resolveShownRepos(before, binding.collections) ?? new Set(binding.repos);
  const hidden = [...shownBefore.difference(shown)];
  const shownNow = resolveShownRepos(current, binding.collections) ?? new Set(binding.repos);
  const isUnchanged = shownNow.size === shown.size && shown.isSubsetOf(shownNow);
  if (isUnchanged) return { shown: [...repos], isAll, reason, hidden, before, applied: undefined, isUndone: false };
  const applied: RepoScope = { collectionIds: new Set(), repos: isAll ? new Set() : shown };
  setBoundScope(bindingRef, applied);
  return { shown: [...repos], isAll, reason, hidden, before, applied, isUndone: false };
}

/** Returns a run of `prompt` that the host has not yet started. */
function createRun(id: number, prompt: string): AgentRun {
  return {
    id,
    prompt,
    at: undefined,
    startedAt: Date.now(),
    activity: undefined,
    message: '',
    suggestions: [],
    batches: [],
    filter: undefined,
    outcome: undefined,
    failure: undefined,
    isDiscarded: false,
  };
}
/** Returns the repositories that the chart shows, or undefined for every configured one or before the issues load. */
function listShownRepos(binding: RepoFilterBinding | undefined): string[] | undefined {
  if (binding?.scope === undefined) return undefined;
  const shown = resolveShownRepos(binding.scope, binding.collections);
  return shown && [...shown];
}

/**
 * Creates the labels that a batch item lacked, then re-applies the item alone, and resolves to its new outcome, or to
 * why creating the labels or re-applying the item failed.
 */
async function reapplyItem(
  request: CommandedBatch['entries'][number],
  missingLabels: MissingLabels,
): Promise<{ kind: 'failed'; failure: string } | { kind: 'outcome'; outcome: BatchOutcome }> {
  try {
    await createMissingLabels(missingLabels);
  } catch (error) {
    return { kind: 'failed', failure: `Labels not created: ${describeRequestError(error)}. Try again.` };
  }
  try {
    const { outcomes } = await postJson('/api/scores/batch', { entries: [request] }, batchScoresResponseSchema);
    const [outcome] = outcomes;
    if (outcome === undefined) throw new Error('the host answered without an outcome');
    return { kind: 'outcome', outcome };
  } catch (error) {
    return { kind: 'failed', failure: `Not re-applied: ${describeRequestError(error)}. Try again.` };
  }
}

/**
 * Restores the selection from before the run while the run's selection is still the chart's, and returns the filter.
 */
function restoreFilter(bindingRef: RefObject<RepoFilterBinding | undefined>, filter: AgentFilter): AgentFilter {
  const scope = bindingRef.current?.scope;
  if (filter.applied === undefined || scope !== filter.applied) return filter;
  setBoundScope(bindingRef, filter.before);
  return { ...filter, isUndone: true };
}

/**
 * Sets the chart's scope and records it in the binding at once, so that an event read before the page renders again
 * sees it.
 */
function setBoundScope(bindingRef: RefObject<RepoFilterBinding | undefined>, scope: RepoScope): void {
  const binding = bindingRef.current;
  if (binding === undefined) return;
  binding.setScope(scope);
  bindingRef.current = { ...binding, scope };
}

// endregion | Helpers
