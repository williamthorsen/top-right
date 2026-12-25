import {
  applyScoreWrite,
  DEFAULT_SCORE_LABEL_MAPPING,
  formatItemKey,
  type ItemScores,
  omitUnchangedScores,
  planLabelChange,
  type ResolvedItemScores,
  resolveItemScores,
  SCORE_FIELDS,
  type ScoreField,
  type ScoreLabelMapping,
  type Scores,
  type ScoreTypes,
  type WorkItem,
} from '@top-right/model';
import type { Store } from '@top-right/store';
import { z } from 'zod';

import { compactScores, scoresRequestSchema } from '#src/shared/write-requests.ts';

import { readLevels } from './label-write.ts';

/** One entry of a score batch: the scores that the agent writes for one item, with why it chose them. */
export interface BatchEntry {
  itemKey: string;
  scores: Scores;
  reason?: string;
}

/** The labels that a write adds to an item and removes from it. */
export interface LabelChange {
  add: string[];
  remove: string[];
}

/** An entry of a commanded batch, with its label change where the host writes labels. */
export interface CommandedEntry extends BatchEntry {
  labels?: LabelChange;
}

/** A planned commanded batch: the problems that refuse it, or its entries and the changes that writing them makes. */
export type CommandedPlan =
  { kind: 'invalid'; problems: string[] } | { kind: 'valid'; entries: CommandedEntry[]; changes: ScoreChange[] };

/** A parsed batch, or the problems that refuse it. */
export type BatchParse = { kind: 'invalid'; problems: string[] } | { kind: 'valid'; entries: BatchEntry[] };

/** A change that writing a batch makes to one field. */
export interface ScoreChange<F extends ScoreField = ScoreField> {
  itemKey: string;
  field: F;
  from: ScoreTypes[F] | undefined;
  to: ScoreTypes[F];
}

/** What `parseScoreBatch` checks each entry against beside its shape. */
export interface BatchLimits {
  /** The items that the source shows as open, by key. */
  openKeys: ReadonlySet<string>;
  /** When given, a level for which the mapping lists no label is refused, as `planLabelChange` refuses it. */
  mapping?: ScoreLabelMapping | undefined;
}

/** How `submitScoreBatch` writes a batch. */
export interface SubmitOptions {
  /** The stamp of every score that the batch writes. */
  at: string;
  /** Plans the batch without writing it. */
  isDryRun?: boolean | undefined;
  /** Refuses a level for which the user's score-label mapping lists no label. */
  requiresLabels?: boolean | undefined;
}

/** A submitted batch: the problems that refused it, or the changes that it made and each written item's scores. */
export type BatchSubmission =
  | { kind: 'invalid'; problems: string[] }
  | { kind: 'valid'; entries: BatchEntry[]; changes: ScoreChange[]; written: Record<string, ItemScores> };

const batchEntrySchema = scoresRequestSchema.extend({ reason: z.string().trim().min(1).optional() });

/**
 * Returns the entries without each score that the item already resolves to, a label's level included, and without an
 * entry left with none, so that an agent's write of the author's level neither marks the item nor reports a change.
 */
export function omitHeldScores(
  entries: readonly BatchEntry[],
  resolved: Readonly<Record<string, ResolvedItemScores>>,
): BatchEntry[] {
  return entries
    .map((entry) => ({ ...entry, scores: omitUnchangedScores(entry.scores, resolved[entry.itemKey]) }))
    .filter(({ scores }) => SCORE_FIELDS.some((field) => scores[field] !== undefined));
}

/**
 * Parses a batch of `{ itemKey, scores, reason? }` entries, refusing it whole when any entry is malformed, repeats a
 * key, names an item outside `openKeys`, or sets a level that `mapping` lists no label for, so that only an item that
 * the source shows as open receives a score.
 */
export function parseScoreBatch(json: unknown, { openKeys, mapping }: BatchLimits): BatchParse {
  if (!Array.isArray(json))
    return { kind: 'invalid', problems: ['the input is not a JSON array of { itemKey, scores }'] };
  const problems: string[] = [];
  const entries: BatchEntry[] = [];
  const seen = new Set<string>();
  for (const [index, value] of json.entries()) {
    const label = `entry ${index + 1}`;
    const parsed = batchEntrySchema.safeParse(value);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        problems.push(`${label}: ${issue.path.join('.') || 'entry'}: ${issue.message}`);
      }
      continue;
    }
    const { itemKey, reason } = parsed.data;
    const scores = compactScores(parsed.data.scores);
    if (seen.has(itemKey)) problems.push(`${label}: ${itemKey} appears more than once`);
    else if (!openKeys.has(itemKey))
      problems.push(`${label}: ${itemKey} is not an open issue of a configured repository`);
    const labelPlan = mapping && planLabelChange(scores, mapping);
    if (labelPlan?.kind === 'refused') problems.push(`${label}: ${labelPlan.message}`);
    seen.add(itemKey);
    entries.push({ itemKey, scores, ...(reason !== undefined && { reason }) });
  }
  return problems.length > 0 ? { kind: 'invalid', problems } : { kind: 'valid', entries };
}

/**
 * Plans `json` as a batch of scores that the author commanded for the open `items`, without writing it. Each level that
 * a label or an author score already holds is dropped. A field that an agent's pending score holds is kept, because the
 * author's write settles it, and its change is reported from the score that the pending score replaced, or from the
 * pending score when the author restates that level. Where `hasLabelWriter`, each entry also states the labels that
 * writing it as the author adds to the item and removes from it.
 */
export async function planCommandedBatch(
  store: Store,
  userId: string,
  items: readonly WorkItem[],
  json: unknown,
  { hasLabelWriter }: { hasLabelWriter: boolean },
): Promise<CommandedPlan> {
  const { scores, scoreLabelMapping } = await store.readUserState(userId);
  const mapping = scoreLabelMapping ?? DEFAULT_SCORE_LABEL_MAPPING;
  const itemsByKey = new Map(items.map((item) => [formatItemKey(item), item]));
  const batch = parseScoreBatch(json, { openKeys: new Set(itemsByKey.keys()), mapping });
  if (batch.kind === 'invalid') return batch;
  const entries: CommandedEntry[] = [];
  const changes: ScoreChange[] = [];
  for (const { itemKey, scores: values } of batch.entries) {
    const labels = itemsByKey.get(itemKey)?.labels ?? [];
    const resolved = resolveItemScores(scores[itemKey], labels, mapping);
    const commanded = omitHeldValues(values, readSettledScores(resolved));
    const origins = readChangeOrigins(resolved, commanded);
    const fieldChanges = SCORE_FIELDS.flatMap(
      (field) => planFieldChange(itemKey, field, origins[field], commanded[field]) ?? [],
    );
    if (fieldChanges.length === 0) continue;
    changes.push(...fieldChanges);
    const after = applyScoreWrite(scores[itemKey], commanded, 'author', '');
    const labelChange = hasLabelWriter ? planItemLabelChange(labels, after, mapping) : undefined;
    entries.push({ itemKey, scores: commanded, ...(labelChange && { labels: labelChange }) });
  }
  return { kind: 'valid', entries, changes };
}

/**
 * Returns the field changes that writing `entries` as the agent at `at` makes to the stored `scores`, each reported
 * from the score that the item resolves to in `resolved`, a label's level included.
 */
export function planScoreChanges(
  entries: readonly BatchEntry[],
  scores: Readonly<Record<string, ItemScores>>,
  resolved: Readonly<Record<string, ResolvedItemScores>>,
  at: string,
): ScoreChange[] {
  const changes: ScoreChange[] = [];
  for (const { itemKey, scores: values } of entries) {
    const after = applyScoreWrite(scores[itemKey], values, 'agent', at);
    for (const field of SCORE_FIELDS) {
      const change = planFieldChange(itemKey, field, resolved[itemKey]?.[field]?.score, after[field]?.score);
      if (change) changes.push(change);
    }
  }
  return changes;
}

/**
 * Parses `json` as a batch for the open `items`, drops each level that an item already holds, and writes the rest as
 * the agent's, unless `isDryRun`.
 */
export async function submitScoreBatch(
  store: Store,
  userId: string,
  items: readonly WorkItem[],
  json: unknown,
  { at, isDryRun = false, requiresLabels = false }: SubmitOptions,
): Promise<BatchSubmission> {
  const { scores, scoreLabelMapping } = await store.readUserState(userId);
  const mapping = scoreLabelMapping ?? DEFAULT_SCORE_LABEL_MAPPING;
  const openKeys = new Set(items.map((item) => formatItemKey(item)));
  const batch = parseScoreBatch(json, { openKeys, mapping: requiresLabels ? mapping : undefined });
  if (batch.kind === 'invalid') return batch;
  const resolved = Object.fromEntries(
    items.map((item): [string, ResolvedItemScores] => {
      const itemKey = formatItemKey(item);
      return [itemKey, resolveItemScores(scores[itemKey], item.labels, mapping)];
    }),
  );
  const entries = omitHeldScores(batch.entries, resolved);
  const changes = planScoreChanges(entries, scores, resolved, at);
  const written = isDryRun ? {} : await writeScoreBatch(store, userId, entries, at);
  return { kind: 'valid', entries, changes, written };
}

/**
 * Writes each entry through the store as the agent with its reason, every entry stamped with the same `at`, and returns
 * each item's resulting scores.
 */
export async function writeScoreBatch(
  store: Store,
  userId: string,
  entries: readonly BatchEntry[],
  at: string,
): Promise<Record<string, ItemScores>> {
  const written: Record<string, ItemScores> = {};
  for (const { itemKey, scores, reason } of entries) {
    written[itemKey] = await store.writeScores(userId, itemKey, scores, 'agent', at, reason);
  }
  return written;
}

// region | Helpers
interface ResolvedEntry<T> {
  score: T;
  by: 'agent' | 'author' | 'label';
  previous?: T;
}

/** Returns the values of `values` that differ from the ones in `held`. */
function omitHeldValues(values: Scores, held: Scores): Scores {
  return compactScores({
    urgency: values.urgency === held.urgency ? undefined : values.urgency,
    value: values.value === held.value ? undefined : values.value,
    effort: values.effort === held.effort ? undefined : values.effort,
    progress: values.progress === held.progress ? undefined : values.progress,
  });
}

/**
 * Returns the labels that writing `after` adds to an item with `labels` and removes from it, leaving out an addition
 * that the item already has and a removal that it lacks.
 */
function planItemLabelChange(
  labels: readonly string[],
  after: ItemScores,
  mapping: ScoreLabelMapping,
): LabelChange | undefined {
  const plan = planLabelChange(readLevels(after), mapping);
  if (plan.kind === 'refused') return undefined;
  const present = new Set(labels.map((label) => label.toLowerCase()));
  return {
    add: plan.add.filter((label) => !present.has(label.toLowerCase())),
    remove: plan.remove.filter((label) => present.has(label.toLowerCase())),
  };
}

/** Returns the level from which writing `to` over a resolved entry is reported. */
function readChangeOrigin<T>(entry: ResolvedEntry<T> | undefined, to: T | undefined): T | undefined {
  if (entry?.by !== 'agent') return entry?.score;
  return entry.previous === to ? entry.score : entry.previous;
}

/** Returns, for each field of `commanded`, the level from which its change is reported. */
function readChangeOrigins(resolved: ResolvedItemScores, commanded: Scores): Scores {
  return compactScores({
    urgency: readChangeOrigin(resolved.urgency, commanded.urgency),
    value: readChangeOrigin(resolved.value, commanded.value),
    effort: readChangeOrigin(resolved.effort, commanded.effort),
    progress: readChangeOrigin(resolved.progress, commanded.progress),
  });
}

/** Returns the score that a label or the author holds in each field, omitting a field that an agent's score holds. */
function readSettledScores(resolved: ResolvedItemScores): Scores {
  return compactScores({
    urgency: readSettledScore(resolved.urgency),
    value: readSettledScore(resolved.value),
    effort: readSettledScore(resolved.effort),
    progress: readSettledScore(resolved.progress),
  });
}

/** Returns the score of a resolved entry that a label or the author holds. */
function readSettledScore<T>(entry: ResolvedEntry<T> | undefined): T | undefined {
  return entry?.by === 'agent' ? undefined : entry?.score;
}

function planFieldChange<F extends ScoreField>(
  itemKey: string,
  field: F,
  from: ScoreTypes[F] | undefined,
  to: ScoreTypes[F] | undefined,
): ScoreChange<F> | undefined {
  return to === undefined || to === from ? undefined : { itemKey, field, from, to };
}
// endregion | Helpers
