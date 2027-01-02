import type { AgentEvent } from '#src/shared/agent-events.ts';
import { type BatchScoresResponse, batchScoresResponseSchema, type MissingLabels } from '#src/shared/write-requests.ts';

import { describeRequestError, postJson } from './host-requests.ts';
import { createMissingLabels } from './missing-labels.ts';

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

/** The outcome of one item's write when the author applied a batch. */
export type BatchOutcome = BatchScoresResponse['outcomes'][number];

/** A batch of scores that the author commanded, as the stream reports it. */
export type CommandedBatch = Extract<AgentEvent, { type: 'commanded' }>;

/** Returns a commanded batch that awaits the author's confirmation. */
export function createBatch(batch: CommandedBatch): AgentBatch {
  return {
    batch,
    state: 'pending',
    appliedAt: undefined,
    seconds: undefined,
    outcomes: [],
    failure: undefined,
    reapplying: [],
    reapplyFailures: {},
  };
}

/**
 * Creates the labels that a batch item lacked, then re-applies the item alone, and resolves to its new outcome, or to
 * why creating the labels or re-applying the item failed.
 */
export async function reapplyItem(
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
