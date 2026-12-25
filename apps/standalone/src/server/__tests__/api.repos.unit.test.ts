import { GitHubNotFoundError, type StatusStrategy } from '@top-right/adapter-github';
import type { WorkItem } from '@top-right/model';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createApiHandler } from '../api.ts';
import { parseConfig } from '../config.ts';
import { createHostConfigHolder, type HostConfigHolder } from '../host-config.ts';
import type { RepoEditor } from '../repo-routes.ts';
import { StartupError } from '../startup-error.ts';
import { closeServers, CONFIG_PATH, ITEM, post, startServer } from '../test-utils/api-server.ts';

const OTHER_REPO = 'williamthorsen/toolbelt';
const OTHER_ITEM: WorkItem = { ...ITEM, repo: OTHER_REPO, url: 'https://github.com/williamthorsen/toolbelt/issues/11' };
const PROJECT_URL = 'https://github.com/users/williamthorsen/projects/1';
// The repositories that the fake token can read, by the canonical name that GitHub reports.
const READABLE = new Map([ITEM.repo, OTHER_REPO].map((repo) => [repo.toLowerCase(), repo]));

afterEach(closeServers);

describe(createApiHandler, () => {
  describe('POST /api/repos', () => {
    it('adds a repository under its canonical name, writes the file, and serves it without a restart', async () => {
      const host = await startHost({ repos: [{ repo: ITEM.repo }], agent: { harness: 'claude-code' } });

      const response = await post(`${host.baseUrl}/api/repos`, { add: 'WilliamThorsen/Toolbelt' });

      expect(response.status).toBe(200);
      expect(await response.json()).toStrictEqual({ repos: [ITEM.repo, OTHER_REPO] });
      expect(JSON.parse(host.file())).toStrictEqual({
        repos: [{ repo: ITEM.repo }, { repo: OTHER_REPO }],
        agent: { harness: 'claude-code' },
      });
      const settings: unknown = await (await fetch(`${host.baseUrl}/api/settings`)).json();
      const items: unknown = await (await fetch(`${host.baseUrl}/api/items`)).json();
      expect(settings).toMatchObject({ repos: [ITEM.repo, OTHER_REPO] });
      expect(items).toMatchObject({ items: [ITEM, OTHER_ITEM] });
    });

    it('removes a repository, writes the file, and stops serving it', async () => {
      const host = await startHost({ repos: [{ repo: ITEM.repo }, { repo: OTHER_REPO }] });

      const response = await post(`${host.baseUrl}/api/repos`, { remove: OTHER_REPO });

      expect(await response.json()).toStrictEqual({ repos: [ITEM.repo] });
      expect(JSON.parse(host.file())).toStrictEqual({ repos: [{ repo: ITEM.repo }] });
      const reads = await post(`${host.baseUrl}/api/items/read`, { repos: [OTHER_REPO] });
      expect(reads.status).toBe(400);
    });

    it('applies two edits that arrive together, each to the file that the other wrote', async () => {
      const host = await startHost({ repos: [{ repo: ITEM.repo }, { repo: OTHER_REPO }] });

      const [first, second] = await Promise.all([
        post(`${host.baseUrl}/api/repos`, { add: 'williamthorsen/codeassembly' }),
        post(`${host.baseUrl}/api/repos`, { remove: OTHER_REPO }),
      ]);

      expect([first.status, second.status]).toStrictEqual([200, 200]);
      expect(host.holder.repos()).toStrictEqual([ITEM.repo, 'williamthorsen/codeassembly']);
      expect(JSON.parse(host.file())).toMatchObject({
        repos: [{ repo: ITEM.repo }, { repo: 'williamthorsen/codeassembly' }],
      });
    });

    it.each([
      [
        'a repository that the token cannot read',
        { add: 'williamthorsen/private' },
        /williamthorsen\/private: repository not found/,
      ],
      ['a repository that is already listed', { add: ITEM.repo.toUpperCase() }, /is already listed/],
      ['the removal of the last repository', { remove: ITEM.repo }, /is the only repository/],
    ])('refuses %s, naming it, and changes nothing', async (_case, edit, message) => {
      const host = await startHost({ repos: [{ repo: ITEM.repo }] });
      const before = host.file();

      const response = await post(`${host.baseUrl}/api/repos`, edit);

      expect(response.status).toBe(400);
      expect(await response.json()).toStrictEqual({ error: expect.stringMatching(message) });
      expect(host.file()).toBe(before);
      expect(host.holder.repos()).toStrictEqual([ITEM.repo]);
    });

    it('refuses to remove the last repository that names a project whose options the file lists', async () => {
      const host = await startHost({
        repos: [{ repo: ITEM.repo }, { repo: OTHER_REPO, project: PROJECT_URL }],
        projects: { [PROJECT_URL]: { toDo: ['Todo'], inProgress: ['Doing'] } },
      });
      const before = host.file();

      const response = await post(`${host.baseUrl}/api/repos`, { remove: OTHER_REPO });

      expect(await response.json()).toStrictEqual({
        error: expect.stringContaining(`Remove the repository and the project's options in ${CONFIG_PATH}`),
      });
      expect(host.file()).toBe(before);
    });

    it('if a project that the file names cannot be resolved, refuses with the reason and changes nothing', async () => {
      const host = await startHost({ repos: [{ repo: ITEM.repo }] });
      // A hand edit since startup names a project that the token cannot read.
      host.setFile({ repos: [{ repo: ITEM.repo, project: PROJECT_URL }] });
      host.failProjects('The GitHub token cannot read the project.');

      const response = await post(`${host.baseUrl}/api/repos`, { add: OTHER_REPO });

      expect(await response.json()).toStrictEqual({ error: 'The GitHub token cannot read the project.' });
      expect(JSON.parse(host.file())).toStrictEqual({ repos: [{ repo: ITEM.repo, project: PROJECT_URL }] });
      expect(host.holder.repos()).toStrictEqual([ITEM.repo]);
    });

    it('if the write fails, answers 500 and keeps the current list', async () => {
      const host = await startHost({ repos: [{ repo: ITEM.repo }] });
      host.editor.writeConfigText = () => Promise.reject(new Error('EACCES: permission denied'));

      const response = await post(`${host.baseUrl}/api/repos`, { add: OTHER_REPO });

      expect(response.status).toBe(500);
      expect(await response.json()).toStrictEqual({ error: expect.stringContaining('EACCES') });
      expect(host.holder.repos()).toStrictEqual([ITEM.repo]);
    });

    it('if GitHub fails otherwise, answers 502 with the reason', async () => {
      const host = await startHost({ repos: [{ repo: ITEM.repo }] });
      host.editor.readRepository = () => Promise.reject(new Error('fetch failed'));

      const response = await post(`${host.baseUrl}/api/repos`, { add: OTHER_REPO });

      expect(response.status).toBe(502);
      expect(await response.json()).toStrictEqual({ error: expect.stringContaining('fetch failed') });
    });

    it('refuses a body that names neither an addition nor a removal', async () => {
      const host = await startHost({ repos: [{ repo: ITEM.repo }] });

      const response = await post(`${host.baseUrl}/api/repos`, { add: 'not-a-repo' });

      expect(response.status).toBe(400);
    });

    it('without a repository editor, passes the request on to the page server', async () => {
      const baseUrl = await startServer({});

      expect(await (await post(`${baseUrl}/api/repos`, { add: OTHER_REPO })).text()).toBe('next');
    });
  });
});

// region | Helpers
interface TestHost {
  baseUrl: string;
  editor: RepoEditor;
  /** Makes every later project resolution fail with a `StartupError` with `message`. */
  failProjects: (message: string) => void;
  file: () => string;
  holder: HostConfigHolder;
  setFile: (json: unknown) => void;
}

/** Starts the API with a config file held in memory, whose initial content is `json`. */
async function startHost(json: unknown): Promise<TestHost> {
  let text = JSON.stringify(json);
  let projectFailure: string | undefined;
  const holder = await createHostConfigHolder(parseConfig(text, CONFIG_PATH), {
    issueStatus: buildStrategy(),
    resolveStrategies: ({ projectOf }) =>
      projectFailure === undefined
        ? Promise.resolve(new Map(Object.values(projectOf).map((url) => [url, buildStrategy()])))
        : Promise.reject(new StartupError(projectFailure)),
  });
  const editor: RepoEditor = {
    readRepository: (repo) => {
      const canonical = READABLE.get(repo.toLowerCase()) ?? (repo === 'williamthorsen/codeassembly' ? repo : undefined);
      return canonical === undefined
        ? Promise.reject(new GitHubNotFoundError(`${repo}: repository not found, or the token cannot read it`))
        : Promise.resolve(canonical);
    },
    readConfigText: () => Promise.resolve(text),
    writeConfigText: vi.fn((next: string) => {
      text = next;
      return Promise.resolve();
    }),
    prepare: holder.prepare,
  };
  const baseUrl = await startServer({
    loadItems: () => Promise.resolve([ITEM, OTHER_ITEM]),
    repos: holder.repos,
    repoEditor: editor,
  });
  return {
    baseUrl,
    editor,
    failProjects: (message) => {
      projectFailure = message;
    },
    file: () => text,
    holder,
    setFile: (next) => {
      text = JSON.stringify(next);
    },
  };
}

/** Returns a strategy that neither reads nor writes. */
function buildStrategy(): StatusStrategy {
  return {
    issueFields: '',
    read: () => {
      throw new Error('unexpected read');
    },
    write: () => Promise.reject(new Error('unexpected write')),
  };
}
// endregion | Helpers
