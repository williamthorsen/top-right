import type { ServerResponse } from 'node:http';

import { GitHubNotFoundError, GitHubScopeError } from '@top-right/adapter-github';
import { describeError } from '@williamthorsen/toolbelt.errors';
import type { z } from 'zod';

import { reposEditRequestSchema } from '#src/shared/write-requests.ts';

import { applyReposEdit, ConfigEditRefusal, type ReposEdit } from './config.ts';
import type { HostConfigHolder } from './host-config.ts';
import { readRequest, sendJson } from './http-json.ts';
import type { RouteTable } from './route-table.ts';
import { StartupError } from './startup-error.ts';

export const REPOS_PATH = '/api/repos';

/** What the route edits the config file through, and the holder whose config the edit replaces. */
export interface RepoEditor {
  /**
   * Resolves to the canonical `owner/name` of a repository that the token can read; rejects with a
   * `GitHubNotFoundError` or a `GitHubScopeError` when it cannot.
   */
  readRepository: (repo: string) => Promise<string>;
  readConfigText: () => Promise<string>;
  writeConfigText: (text: string) => Promise<void>;
  prepare: HostConfigHolder['prepare'];
}

export interface RepoRoutesOptions {
  /** The absolute path of the config file, which refusals name. */
  configPath: string;
  editor: RepoEditor;
  /** Returns the configured repositories, which a successful edit answers with. */
  repos: () => readonly string[];
}

/**
 * Returns the route that adds a repository to the config file's list or removes one, one edit at a time, and applies
 * the edit to the running host; a refused edit leaves the file and the host as they were.
 */
export function createRepoRoutes({ configPath, editor, repos }: RepoRoutesOptions): RouteTable {
  // Each edit reads the file that the previous edit wrote; the queue never rejects.
  let queue: Promise<void> = Promise.resolve();

  return {
    [REPOS_PATH]: {
      method: 'POST',
      handle: async (request, response) => {
        const body = await readRequest(request, response, reposEditRequestSchema);
        if (!body) return;
        const previous = queue;
        const edit = (async () => {
          await previous;
          await applyEdit(body, response);
        })();
        queue = settle(edit);
        await edit;
      },
    },
  };

  /** Applies `body` to the config file and the host, answering with the new list or the refusal. */
  async function applyEdit(body: z.infer<typeof reposEditRequestSchema>, response: ServerResponse): Promise<void> {
    let edit: ReposEdit = body;
    if ('add' in body) {
      try {
        edit = { add: await editor.readRepository(body.add) };
      } catch (error) {
        if (error instanceof GitHubNotFoundError || error instanceof GitHubScopeError) {
          sendJson(response, 400, { error: `${error.message}.` });
        } else {
          sendJson(response, 502, { error: describeError(error) });
        }
        return;
      }
    }
    try {
      const next = applyReposEdit(await editor.readConfigText(), configPath, edit);
      const commit = await editor.prepare(next.config);
      await editor.writeConfigText(next.text);
      commit();
    } catch (error) {
      if (!(error instanceof ConfigEditRefusal || error instanceof StartupError)) throw error;
      sendJson(response, 400, { error: error.message });
      return;
    }
    sendJson(response, 200, { repos: [...repos()] });
  }
}

// region | Helpers
/** Resolves once `promise` settles, whether it fulfills or rejects. */
async function settle(promise: Promise<unknown>): Promise<void> {
  try {
    await promise;
  } catch {
    // The caller of the settled promise handles its rejection.
  }
}
// endregion | Helpers
