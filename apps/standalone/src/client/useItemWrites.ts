import {
  applyScoreWrite,
  clearScoreFields,
  formatItemKey,
  type ItemPatch,
  type ItemScores,
  keepItemScores,
  type LabelDimension,
  type OpenStatus,
  parseItemKey,
  removeDimensionLabels,
  type ScoreField,
  type Scores,
  type StatusOverride,
} from '@top-right/model';
import { type Dispatch, type SetStateAction, useCallback, useLayoutEffect, useRef, useState } from 'react';

import type { ItemsResponse } from '#src/shared/items-response.ts';
import {
  type MissingLabels,
  scoresResponseSchema,
  statusPatchSchema,
  statusResponseSchema,
} from '#src/shared/write-requests.ts';

import { describeRequestError, HostResponseError, postJson } from './host-requests.ts';
import { createMissingLabels, readMissingLabels } from './missing-labels.ts';
import { clearFailureOf, type Failure, type LabelRepair } from './request-failure.ts';

/** The dimensions whose scores the host keeps in an issue's labels. */
const LABEL_DIMENSIONS: readonly LabelDimension[] = ['urgency', 'value', 'effort'];

/** The user's scores and status overrides, with the writes that change them at the host. */
export interface ItemWrites {
  scores: Record<string, ItemScores>;
  setScores: Dispatch<SetStateAction<Record<string, ItemScores>>>;
  overrides: Record<string, StatusOverride>;
  setOverrides: Dispatch<SetStateAction<Record<string, StatusOverride>>>;
  changeScores: (itemKey: string, changed: Scores) => void;
  clearScores: (itemKey: string, fields: readonly ScoreField[]) => void;
  keepScores: (itemKey: string) => void;
  changeStatus: (itemKey: string, status: OpenStatus, sourceState: 'closed' | 'open') => void;
  /** Applies what the host wrote for an item outside these writes: its resulting scores, its labels, or both. */
  applyWrittenItem: (
    itemKey: string,
    written: { scores?: ItemScores | undefined; labels?: string[] | undefined },
  ) => void;
  /** Returns the count of writes at the source so far, which marks the start of a read. */
  countWrites: () => number;
  /** Returns the patches written after write `since`, and forgets the earlier ones for `repos`, which a read covers. */
  takeNewerPatches: (since: number, repos: ReadonlySet<string>) => Map<string, ItemPatch>;
}

/**
 * Holds the user's scores and status overrides and writes their changes to the host, optimistically and in order per
 * item, applying each write's changes at the source through `patchItems`.
 */
export function useItemWrites(
  data: ItemsResponse | undefined,
  patchItems: (patches: ReadonlyMap<string, ItemPatch>) => void,
  setFailure: Dispatch<SetStateAction<Failure | undefined>>,
): ItemWrites {
  const [scores, setScores] = useState<Record<string, ItemScores>>({});
  const [overrides, setOverrides] = useState<Record<string, StatusOverride>>({});
  // Writes for one item run in order, so that a late response cannot overwrite a newer change.
  const writeQueues = useRef(new Map<string, Promise<void>>());
  // A refresh answered after a write at the source may have read the issues before it, so the client re-applies newer
  // writes.
  const itemWrites = useRef(new Map<string, { patch: ItemPatch; sequence: number }>());
  const itemWriteCount = useRef(0);

  const countWrites = useCallback(() => itemWriteCount.current, []);
  const takeNewerPatches = useCallback((since: number, repos: ReadonlySet<string>) => {
    const newer = new Map<string, ItemPatch>();
    for (const [itemKey, write] of itemWrites.current) {
      if (write.sequence > since) newer.set(itemKey, write.patch);
      else if (repos.has(parseItemKey(itemKey)?.repo ?? '')) itemWrites.current.delete(itemKey);
    }
    return newer;
  }, []);

  function enqueueWrite(itemKey: string, write: () => Promise<void>): Promise<void> {
    const earlier = writeQueues.current.get(itemKey);
    const queued = (async () => {
      await earlier;
      await write();
    })();
    writeQueues.current.set(itemKey, queued);
    return queued;
  }

  // Repeat through the latest render, whose scores a failed repeat restores.
  const latestWrites = useRef({ writeChange, writeKeep });
  useLayoutEffect(() => {
    latestWrites.current = { writeChange, writeKeep };
  });

  /** Repeats a refused write through the latest render's write functions. */
  function repeatWrite(repeat: RepeatableWrite): Promise<void> {
    const writes = latestWrites.current;
    return repeat.kind === 'change'
      ? writes.writeChange(repeat.itemKey, repeat.changed)
      : writes.writeKeep(repeat.itemKey);
  }

  /** Returns the repair that creates `missingLabels`, then repeats the write; a failed creation keeps the repair. */
  function buildRepair(missingLabels: MissingLabels, repeat: RepeatableWrite): LabelRepair {
    const repair: LabelRepair = {
      missingLabels,
      run: async () => {
        try {
          await createMissingLabels(missingLabels);
        } catch (error) {
          setFailure({
            kind: 'write',
            message: `Labels not created: ${describeRequestError(error)}. Try again.`,
            repair,
          });
          return;
        }
        await repeatWrite(repeat);
      },
    };
    return repair;
  }

  /** Applies the fields that a write at the source changed, and keeps them for a refresh that read before the write. */
  const applyPatch = useCallback(
    (itemKey: string, patch: ItemPatch) => {
      if (patch.labels === undefined && patch.sourceStatus === undefined) return;
      itemWriteCount.current += 1;
      const merged = { ...itemWrites.current.get(itemKey)?.patch, ...patch };
      itemWrites.current.set(itemKey, { patch: merged, sequence: itemWriteCount.current });
      patchItems(new Map([[itemKey, patch]]));
    },
    [patchItems],
  );

  const applyWrittenItem = useCallback(
    (
      itemKey: string,
      { scores: written, labels }: { scores?: ItemScores | undefined; labels?: string[] | undefined },
    ) => {
      if (labels) applyPatch(itemKey, { labels });
      if (written) setScores((current) => ({ ...current, [itemKey]: written }));
    },
    [applyPatch],
  );

  /**
   * Applies `optimistic` to an item's scores and posts the write; a failure restores the scores and calls `undo`, and a
   * refusal for missing labels offers to create them and `repeat` the write.
   */
  function writeScores(write: ScoreWrite): Promise<void> {
    const { itemKey, optimistic, path, payload, failure, undo, repeat } = write;
    const previous = scores[itemKey];
    setScores((current) => ({ ...current, [itemKey]: optimistic(current[itemKey]) }));
    return enqueueWrite(itemKey, async () => {
      try {
        const body = await postJson(path, payload, scoresResponseSchema);
        if (body.labels) applyPatch(itemKey, { labels: body.labels });
        setScores((current) => ({ ...current, [itemKey]: body.scores }));
        setFailure(clearFailureOf('write'));
      } catch (error) {
        setScores((current) => replaceEntry(current, itemKey, previous));
        undo?.();
        const message = `${failure}: ${describeRequestError(error)}.`;
        const missingLabels = readMissingLabels(error);
        setFailure(
          missingLabels && repeat
            ? { kind: 'write', message, repair: buildRepair(missingLabels, repeat) }
            : { kind: 'write', message: `${message} Try again.` },
        );
      }
    });
  }

  function changeScores(itemKey: string, changed: Scores): void {
    void writeChange(itemKey, changed);
  }

  /** Writes the author's changed scores, and resolves once the write settles. */
  function writeChange(itemKey: string, changed: Scores): Promise<void> {
    const at = new Date().toISOString();
    return writeScores({
      itemKey,
      optimistic: (entry) => applyScoreWrite(entry, changed, 'author', at),
      path: '/api/scores',
      payload: { itemKey, scores: changed },
      failure: 'Score not saved',
      repeat: { kind: 'change', itemKey, changed },
    });
  }

  function clearScores(itemKey: string, fields: readonly ScoreField[]): void {
    const item = data?.items.find((candidate) => formatItemKey(candidate) === itemKey);
    const dimensions = LABEL_DIMENSIONS.filter((dimension) => fields.includes(dimension));
    const relabeled = item && dimensions.length > 0 ? item : undefined;
    // Drop the labels too, so that a label score does not show in the cleared row until the host answers.
    if (data && relabeled) {
      applyPatch(itemKey, { labels: removeDimensionLabels(relabeled.labels, dimensions, data.scoreLabelMapping) });
    }
    void writeScores({
      itemKey,
      optimistic: (entry) => clearScoreFields(entry, fields),
      path: '/api/scores/clear',
      payload: { itemKey, fields },
      failure: 'Score not cleared',
      undo: relabeled && (() => applyPatch(itemKey, { labels: relabeled.labels })),
    });
  }

  function keepScores(itemKey: string): void {
    void writeKeep(itemKey);
  }

  /** Keeps the agent's scores of an item as the author's, and resolves once the write settles. */
  function writeKeep(itemKey: string): Promise<void> {
    const at = new Date().toISOString();
    return writeScores({
      itemKey,
      optimistic: (entry) => keepItemScores(entry, at),
      path: '/api/keep',
      payload: { itemKey },
      failure: 'Scores not kept',
      repeat: { kind: 'keep', itemKey },
    });
  }

  function changeStatus(itemKey: string, status: OpenStatus, sourceState: 'closed' | 'open'): void {
    const previous = overrides[itemKey];
    // Set To do as an override too, so that an item whose source says In progress shows To do until the host answers.
    const optimistic: StatusOverride = { status, sourceState, at: new Date().toISOString() };
    setOverrides((current) => replaceEntry(current, itemKey, optimistic));
    void enqueueWrite(itemKey, async () => {
      try {
        const body = await postJson('/api/status', { itemKey, status, sourceState }, statusResponseSchema);
        // The patch schema strips the answer's other fields.
        applyPatch(itemKey, statusPatchSchema.parse(body));
        setOverrides((current) => replaceEntry(current, itemKey, body.override ?? undefined));
        setFailure(clearFailureOf('write'));
      } catch (error) {
        // Apply the item's new fields when the host wrote the source before its store failed.
        const written = error instanceof HostResponseError ? statusPatchSchema.safeParse(error.body) : undefined;
        if (written?.success) applyPatch(itemKey, written.data);
        setOverrides((current) => replaceEntry(current, itemKey, previous));
        setFailure({ kind: 'write', message: `Status not saved: ${describeRequestError(error)}. Try again.` });
      }
    });
  }

  return {
    scores,
    setScores,
    overrides,
    setOverrides,
    changeScores,
    clearScores,
    keepScores,
    changeStatus,
    applyWrittenItem,
    countWrites,
    takeNewerPatches,
  };
}

// region | Helpers
/** A write that a refusal for missing labels can repeat once the labels exist. */
type RepeatableWrite = { kind: 'change'; itemKey: string; changed: Scores } | { kind: 'keep'; itemKey: string };

/** One write of an item's scores: the optimistic change, the request, and what a failure reports and undoes. */
interface ScoreWrite {
  itemKey: string;
  optimistic: (entry: ItemScores | undefined) => ItemScores;
  path: string;
  payload: unknown;
  /** The alert's opening words when the write fails. */
  failure: string;
  undo?: (() => void) | undefined;
  repeat?: RepeatableWrite | undefined;
}

/** Returns `record` with `key` set to `value`, or without `key` when `value` is undefined. */
function replaceEntry<T>(record: Readonly<Record<string, T>>, key: string, value: T | undefined): Record<string, T> {
  const rest = Object.fromEntries(Object.entries(record).filter(([entryKey]) => entryKey !== key));
  return value === undefined ? rest : { ...rest, [key]: value };
}
// endregion | Helpers
