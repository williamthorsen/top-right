import { DEFAULT_SCORE_LABEL_MAPPING } from '@top-right/model';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createMemoryStore } from '#src/test-utils/memory-store.ts';

import type { LabelCreator } from '../label-routes.ts';
import { closeServers, ITEM, post, startServer } from '../test-utils/api-server.ts';

afterEach(closeServers);

describe('POST /api/labels', () => {
  it("creates the mapped labels, once each and in the mapping's spelling, and answers with those created", async () => {
    const labelCreator = vi.fn<LabelCreator>((_repo, labels) => Promise.resolve(labels.slice(1)));
    const baseUrl = await startServer({ labelCreator });

    const response = await post(`${baseUrl}/api/labels`, {
      repo: ITEM.repo,
      labels: ['URGENCY:HIGH', 'value:must-have', 'urgency:high'],
    });

    expect(labelCreator).toHaveBeenCalledWith(ITEM.repo, ['urgency:high', 'value:must-have']);
    expect(response.status).toBe(200);
    expect(await response.json()).toStrictEqual({ repo: ITEM.repo, created: ['value:must-have'] });
  });

  it("reads the user's saved mapping", async () => {
    const scoreLabelMapping = {
      ...DEFAULT_SCORE_LABEL_MAPPING,
      urgency: { ...DEFAULT_SCORE_LABEL_MAPPING.urgency, critical: ['P0'] },
    };
    const labelCreator = vi.fn<LabelCreator>((_repo, labels) => Promise.resolve([...labels]));
    const baseUrl = await startServer({ labelCreator, store: createMemoryStore({ scoreLabelMapping }) });

    const accepted = await post(`${baseUrl}/api/labels`, { repo: ITEM.repo, labels: ['p0'] });
    const refused = await post(`${baseUrl}/api/labels`, { repo: ITEM.repo, labels: ['urgency:critical'] });

    expect(accepted.status).toBe(200);
    expect(labelCreator).toHaveBeenCalledWith(ITEM.repo, ['P0']);
    expect(refused.status).toBe(400);
  });

  it.each([
    {
      case: 'the repository is not configured',
      body: { repo: 'someone/else', labels: ['urgency:high'] },
      error: 'someone/else is not a configured repository.',
    },
    {
      case: 'the mapping does not list a label',
      body: { repo: ITEM.repo, labels: ['urgency:high', 'bug', 'wontfix'] },
      error: 'The score-label mapping does not list "bug", "wontfix".',
    },
  ])('if $case, answers 400 and creates nothing', async ({ body, error }) => {
    const labelCreator = vi.fn<LabelCreator>(() => Promise.resolve([]));
    const baseUrl = await startServer({ labelCreator });

    const response = await post(`${baseUrl}/api/labels`, body);

    expect(response.status).toBe(400);
    expect(await response.json()).toStrictEqual({ error });
    expect(labelCreator).not.toHaveBeenCalled();
  });

  it('if the request names no label, answers 400', async () => {
    const baseUrl = await startServer({ labelCreator: vi.fn<LabelCreator>() });

    const response = await post(`${baseUrl}/api/labels`, { repo: ITEM.repo, labels: [] });

    expect(response.status).toBe(400);
  });

  it('if GitHub refuses the creation, answers 502 with the reason', async () => {
    const labelCreator = vi.fn<LabelCreator>(() => Promise.reject(new Error('Resource not accessible by integration')));
    const baseUrl = await startServer({ labelCreator });

    const response = await post(`${baseUrl}/api/labels`, { repo: ITEM.repo, labels: ['urgency:high'] });

    expect(response.status).toBe(502);
    expect(await response.json()).toStrictEqual({ error: 'Resource not accessible by integration' });
  });

  it('on a host without a label creator, passes the request on as an unknown path', async () => {
    const baseUrl = await startServer({});

    const response = await post(`${baseUrl}/api/labels`, { repo: ITEM.repo, labels: ['urgency:high'] });

    expect(await response.text()).toBe('next');
  });
});
