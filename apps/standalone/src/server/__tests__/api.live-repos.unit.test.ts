import type { WorkItem } from '@top-right/model';
import { afterEach, describe, expect, it } from 'vitest';

import { createApiHandler } from '../api.ts';
import { closeServers, ITEM, startServer } from '../test-utils/api-server.ts';

const OTHER_REPO = 'williamthorsen/toolbelt';
const OTHER_ITEM: WorkItem = { ...ITEM, repo: OTHER_REPO, url: 'https://github.com/williamthorsen/toolbelt/issues/11' };

afterEach(closeServers);

describe(createApiHandler, () => {
  it('answers from the repositories that the config lists at each request', async () => {
    let repos: readonly string[] = [ITEM.repo];
    const baseUrl = await startServer({ loadItems: () => Promise.resolve([ITEM, OTHER_ITEM]), repos: () => repos });

    repos = [ITEM.repo, OTHER_REPO];
    const settings: unknown = await (await fetch(`${baseUrl}/api/settings`)).json();
    const items: unknown = await (await fetch(`${baseUrl}/api/items`)).json();

    expect(settings).toMatchObject({ repos: [ITEM.repo, OTHER_REPO] });
    expect(items).toMatchObject({ items: [ITEM, OTHER_ITEM] });
  });
});
