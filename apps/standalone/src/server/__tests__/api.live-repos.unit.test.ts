import { McpServer } from '@modelcontextprotocol/server';
import type { WorkItem } from '@top-right/model';
import type { RunEvent } from '@williamthorsen/toolbelt.acp/proposed';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createApiHandler } from '../api.ts';
import type { LabelCreator } from '../label-routes.ts';
import { closeServers, ITEM, post, startServer } from '../test-utils/api-server.ts';
import { connectToolClient } from '../test-utils/tool-client.ts';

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

  it('creates labels in a repository that the config lists only since startup', async () => {
    let repos: readonly string[] = [ITEM.repo];
    const labelCreator = vi.fn<LabelCreator>((_repo, labels) => Promise.resolve([...labels]));
    const baseUrl = await startServer({ labelCreator, repos: () => repos });

    repos = [ITEM.repo, OTHER_REPO];
    const response = await post(`${baseUrl}/api/labels`, { repo: OTHER_REPO, labels: ['urgency:high'] });

    expect(response.status).toBe(200);
    expect(labelCreator).toHaveBeenCalledWith(OTHER_REPO, ['urgency:high']);
  });

  it('gives an agent run the repositories that the config listed when the run started', async () => {
    let repos: readonly string[] = [ITEM.repo];
    const listed: unknown[] = [];
    const baseUrl = await startServer({
      agent: { harness: 'claude-code' },
      loadItems: () => Promise.resolve([ITEM, OTHER_ITEM]),
      repos: () => repos,
      runAgent: async function* (options) {
        const server = await options.tools?.createServer({ era: 'modern' });
        if (!(server instanceof McpServer)) throw new TypeError('expected the run’s MCP server');
        const callTool = await connectToolClient(server);
        repos = [ITEM.repo, OTHER_REPO];
        listed.push((await callTool('list_repos')).json);
        yield stopped();
      },
    });

    await (await post(`${baseUrl}/api/agent/run`, { prompt: 'List the repositories' })).text();
    await (await post(`${baseUrl}/api/agent/run`, { prompt: 'List the repositories' })).text();

    expect(listed).toMatchObject([[{ repo: ITEM.repo }], [{ repo: ITEM.repo }, { repo: OTHER_REPO }]]);
    expect(listed[0]).toHaveLength(1);
  });
});

// region | Helpers
/** Returns the end of a turn that answered. */
function stopped(): RunEvent {
  return { type: 'stopped', stopReason: 'end_turn' };
}
// endregion | Helpers
