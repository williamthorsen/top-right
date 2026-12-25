import { MissingLabelsError } from '@top-right/adapter-github';
import type { ItemScores, WorkItem } from '@top-right/model';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createMemoryStore } from '#src/test-utils/memory-store.ts';

import type { LabelWriter } from '../label-write.ts';
import { closeServers, EARLIER, ITEM, ITEM_KEY, NOW, post, startServer } from '../test-utils/api-server.ts';

const AT = NOW.toISOString();
const OTHER: WorkItem = { ...ITEM, number: 12, title: 'Read the labels', labels: [] };
const OTHER_KEY = `${ITEM.repo}#12`;

afterEach(closeServers);

describe('POST /api/scores/batch', () => {
  it('writes each item as the author on a host without a label writer, reporting each outcome', async () => {
    const store = createMemoryStore({
      scores: { [ITEM_KEY]: { value: { score: 'must-have', by: 'agent', at: EARLIER, previous: 'nice-to-have' } } },
    });
    const baseUrl = await startServer({ store, loadItems: () => Promise.resolve([ITEM, OTHER]) });

    const response = await post(`${baseUrl}/api/scores/batch`, {
      entries: [
        { itemKey: ITEM_KEY, scores: { urgency: 'high' } },
        { itemKey: OTHER_KEY, scores: { urgency: 'low' } },
      ],
    });

    const written: ItemScores = {
      urgency: { score: 'high', by: 'author', at: AT },
      value: { score: 'must-have', by: 'author', at: AT },
    };
    expect(response.status).toBe(200);
    expect(await response.json()).toStrictEqual({
      outcomes: [
        { kind: 'written', itemKey: ITEM_KEY, scores: written },
        { kind: 'written', itemKey: OTHER_KEY, scores: { urgency: { score: 'low', by: 'author', at: AT } } },
      ],
    });
    expect(store.state.scores[ITEM_KEY]).toStrictEqual(written);
  });

  it('writes the labels of each item in order and continues past one refused for missing labels', async () => {
    const store = createMemoryStore();
    const labelWriter = vi.fn<LabelWriter>((ref) =>
      ref.number === ITEM.number
        ? Promise.reject(new MissingLabelsError(ITEM.repo, ['urgency:high']))
        : Promise.resolve(['urgency:low']),
    );
    const baseUrl = await startServer({ store, labelWriter, loadItems: () => Promise.resolve([ITEM, OTHER]) });
    await fetch(`${baseUrl}/api/items`);

    const response = await post(`${baseUrl}/api/scores/batch`, {
      entries: [
        { itemKey: ITEM_KEY, scores: { urgency: 'high' } },
        { itemKey: OTHER_KEY, scores: { urgency: 'low', progress: 0.5 } },
      ],
    });

    expect(labelWriter.mock.calls.map(([ref]) => ref.number)).toStrictEqual([11, 12]);
    expect(await response.json()).toStrictEqual({
      outcomes: [
        {
          kind: 'refused',
          itemKey: ITEM_KEY,
          error: `${ITEM.repo} has no label "urgency:high"`,
          missingLabels: { repo: ITEM.repo, labels: ['urgency:high'] },
        },
        {
          kind: 'written',
          itemKey: OTHER_KEY,
          scores: { progress: { score: 0.5, by: 'author', at: AT } },
          labels: ['urgency:low'],
        },
      ],
    });
    expect(store.state.scores).toStrictEqual({ [OTHER_KEY]: { progress: { score: 0.5, by: 'author', at: AT } } });
  });

  it('reports the labels that a write left when the store fails after it', async () => {
    const store = createMemoryStore();
    vi.spyOn(store, 'clearScores').mockRejectedValue(new Error('disk full'));
    const labelWriter = vi.fn<LabelWriter>(() => Promise.resolve(['feature', 'urgency:high']));
    const baseUrl = await startServer({ store, labelWriter });

    const response = await post(`${baseUrl}/api/scores/batch`, {
      entries: [{ itemKey: ITEM_KEY, scores: { urgency: 'high' } }],
    });

    expect(await response.json()).toStrictEqual({
      outcomes: [
        {
          kind: 'refused',
          itemKey: ITEM_KEY,
          error: 'the labels changed at GitHub, but the score was not saved: disk full',
          labels: ['feature', 'urgency:high'],
        },
      ],
    });
  });

  it.each([
    { case: 'no entries', entries: [] },
    {
      case: 'a repeated item',
      entries: [
        { itemKey: ITEM_KEY, scores: { urgency: 'high' } },
        { itemKey: ITEM_KEY, scores: { value: 'must-have' } },
      ],
    },
    { case: 'a level off the scale', entries: [{ itemKey: ITEM_KEY, scores: { urgency: 'urgent' } }] },
  ])('refuses a batch with $case, writing nothing', async ({ entries }) => {
    const store = createMemoryStore();
    const baseUrl = await startServer({ store });

    const response = await post(`${baseUrl}/api/scores/batch`, { entries });

    expect(response.status).toBe(400);
    expect(store.state.scores).toStrictEqual({});
  });
});
