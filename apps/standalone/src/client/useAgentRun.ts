import type { ItemScores } from '@top-right/model';
import { useCallback, useRef, useState } from 'react';

import {
  agentDiscardResponseSchema,
  type AgentEvent,
  agentEventSchema,
  type AgentOutcome,
} from '#src/shared/agent-events.ts';
import { batchScoresResponseSchema } from '#src/shared/write-requests.ts';

import { type AgentBatch, createBatch, reapplyItem } from './agent-batch.ts';
import {
  type AgentFilter,
  applyFilter,
  listShownRepos,
  type RepoFilterBinding,
  restoreFilter,
} from './agent-filter.ts';
import { describeRequestError, HostResponseError, postJson, postStream } from './host-requests.ts';

/** A change that the agent suggested, as the stream reports it. */
export type SuggestedChange = Extract<AgentEvent, { type: 'suggested' }>['changes'][number];

/** What the host wrote for an item: its resulting scores, its labels, or both. */
export interface ItemWritten {
  scores?: ItemScores | undefined;
  labels?: string[] | undefined;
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
        batches: [...run.batches, createBatch(event)],
      };
    case 'filtered':
      return run;
    case 'discarded':
      return { ...run, isDiscarded: run.suggestions.length > 0 };
    case 'ended':
      return { ...run, activity: undefined, outcome: event.outcome, failure: event.message };
  }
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

// endregion | Helpers
