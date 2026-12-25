import { createServer, type OutgoingHttpHeaders, request, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import type { WorkItem } from '@top-right/model';

import { createMemoryStore } from '#src/test-utils/memory-store.ts';

import { type ApiOptions, createApiHandler } from '../api.ts';
import { createItemsCache } from '../items-cache.ts';

export const ITEM: WorkItem = {
  repo: 'williamthorsen/top-right',
  number: 11,
  title: 'Plot the issues',
  url: 'https://github.com/williamthorsen/top-right/issues/11',
  state: 'open',
  createdAt: '2026-11-01T09:00:00Z',
  updatedAt: '2026-11-01T09:00:00Z',
  labels: ['feature'],
  relations: [],
};
export const ITEM_KEY = 'williamthorsen/top-right#11';
export const CONFIG_PATH = '/home/author/top-right/config.local.json';
export const NOW = new Date('2026-11-08T12:00:00.000Z');
export const EARLIER = '2026-11-01T09:00:00.000Z';

const servers: Server[] = [];

/** Closes every server that `startServer` started; a test file calls it after each test. */
export function closeServers(): void {
  for (const server of servers.splice(0)) server.close();
}

/** Posts `body` as JSON to `url`, abandoning the request when `signal` aborts. */
export function post(url: string, body: unknown, signal?: AbortSignal): Promise<Response> {
  return fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    ...(signal && { signal }),
  });
}

/**
 * Sends a request to `url` through `node:http`, which sends the `Host` that `headers` names, and resolves to the
 * response's status; a request without a `body` sends none.
 */
export function send(
  url: string,
  { method = 'GET', headers = {}, body }: { method?: string; headers?: OutgoingHttpHeaders; body?: string },
): Promise<number> {
  return new Promise((resolve, reject) => {
    const outgoing = request(url, { method, headers }, (response) => {
      response.resume();
      response.on('end', () => resolve(response.statusCode ?? 0));
    });
    outgoing.on('error', reject);
    outgoing.end(body);
  });
}

/**
 * Starts the API on a free port, with an items cache unless `overrides` supplies one; the cache reads each repository's
 * items from what `loadItems` returns.
 */
export async function startServer({
  loadItems = () => Promise.resolve([ITEM]),
  repos = [ITEM.repo],
  ...overrides
}: Partial<Omit<ApiOptions, 'repos'>> & {
  loadItems?: () => Promise<WorkItem[]>;
  /** The configured repositories, or a function that returns them when a test changes them. */
  repos?: readonly string[] | (() => readonly string[]);
}): Promise<string> {
  const handle = createApiHandler({
    configPath: CONFIG_PATH,
    items: createItemsCache({
      loadRepo: async (repo) => (await loadItems()).filter((item) => item.repo === repo),
      now: () => NOW,
    }),
    repos: typeof repos === 'function' ? repos : () => repos,
    store: createMemoryStore(),
    userId: 'github:author',
    now: () => NOW,
    ...overrides,
  });
  const server = createServer((request, response) => void handle(request, response, () => response.end('next')));
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, 'localhost', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('server has no port');
  return `http://localhost:${(address satisfies AddressInfo).port}`;
}
