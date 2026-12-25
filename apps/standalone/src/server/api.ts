import type { IncomingMessage, ServerResponse } from 'node:http';

import type { StatusStrategy } from '@top-right/adapter-github';
import type { Store } from '@top-right/store';
import { runPrompt } from '@williamthorsen/toolbelt.acp/proposed';
import { describeError } from '@williamthorsen/toolbelt.errors';

import { createAgentRoutes, type RunAgent } from './agent-routes.ts';
import type { AgentConfig } from './config.ts';
import { sendJson } from './http-json.ts';
import { createItemRoutes } from './item-routes.ts';
import type { ItemsCache } from './items-cache.ts';
import { createLabelRoutes, type LabelCreator } from './label-routes.ts';
import type { LabelWriter } from './label-write.ts';
import { createRepoRoutes, type RepoEditor } from './repo-routes.ts';
import { findRefusal } from './request-guard.ts';
import type { RouteTable } from './route-table.ts';
import { createSettingsRoutes } from './settings-routes.ts';

export interface ApiOptions {
  /** The agent that the author instructs from the page; without it, the host has no agent routes. */
  agent?: AgentConfig | undefined;
  /** Runs a prompt on the agent; `runPrompt` from `@williamthorsen/toolbelt.acp` outside tests. */
  runAgent?: RunAgent | undefined;
  /** The absolute path of the config file that lists `repos`. */
  configPath: string;
  items: ItemsCache;
  /** Creates score labels in a repository; without it, the host has no route that creates a label. */
  labelCreator?: LabelCreator | undefined;
  /** Writes urgency, value, and effort to an issue's labels; without it, the host keeps every score in the store. */
  labelWriter?: LabelWriter | undefined;
  /**
   * Returns the configured repositories (`owner/name`), whose open issues `items` reads with their recently closed ones;
   * an edit of the config file changes them while the host runs.
   */
  repos: () => readonly string[];
  /** Edits the config file's repository list; without it, the host has no route that edits the list. */
  repoEditor?: RepoEditor | undefined;
  /** Returns how a repository tracks In progress; without one, the host keeps an item's status as an override. */
  statusStrategyFor?: ((repo: string) => StatusStrategy | undefined) | undefined;
  store: Store;
  /** The user whose scores the host reads and writes. */
  userId: string;
  now?: () => Date;
}

/** Returns a handler that answers the host's `/api/` routes and passes every other request to `next`. */
export function createApiHandler({
  agent,
  runAgent = runPrompt,
  configPath,
  items,
  labelCreator,
  labelWriter,
  repos,
  repoEditor,
  statusStrategyFor,
  store,
  userId,
  now = () => new Date(),
}: ApiOptions) {
  const routes: RouteTable = {
    ...createSettingsRoutes({ configPath, repos, store, userId }),
    ...createItemRoutes({
      hasAgent: agent !== undefined,
      items,
      labelWriter,
      repos,
      statusStrategyFor,
      store,
      userId,
      now,
    }),
    ...(labelCreator && createLabelRoutes({ labelCreator, repos, store, userId })),
    ...(repoEditor && createRepoRoutes({ configPath, editor: repoEditor, repos })),
    ...(agent && {
      ...createAgentRoutes({
        agent,
        hasLabelWriter: labelWriter !== undefined,
        items,
        repos,
        runAgent,
        store,
        userId,
        now,
      }),
    }),
  };

  return async (request: IncomingMessage, response: ServerResponse, next: () => void): Promise<void> => {
    const route = routes[new URL(request.url ?? '/', 'http://localhost').pathname];
    if (!route) {
      next();
      return;
    }
    const refusal = findRefusal(request);
    if (refusal !== undefined) {
      sendJson(response, 403, { error: refusal });
      return;
    }
    if (request.method !== route.method) {
      response.setHeader('allow', route.method);
      sendJson(response, 405, { error: `Use ${route.method} for this path.` });
      return;
    }
    try {
      await route.handle(request, response);
    } catch (error) {
      sendJson(response, 500, { error: describeError(error) });
    }
  };
}
