import { execFile } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import {
  createIssueStatusStrategy,
  createLabels,
  fetchIssues,
  fetchIssuesOfRepos,
  fetchRepositoryName,
  fetchViewerLogin,
  type GraphqlRequest,
  updateIssueLabels,
} from '@top-right/adapter-github';
import type { WorkItem } from '@top-right/model';
import { describeError } from '@williamthorsen/toolbelt.errors';
import { writeAtomic } from '@williamthorsen/toolbelt.filesystem/candidate';

import { type AgentConfig, computeClosedSince, formatAbbreviationNotice, readConfig } from './config.ts';
import { resolveDatabasePath } from './database-path.ts';
import { createGithubRequest } from './github-request.ts';
import { createHostConfigHolder, type HostConfigHolder } from './host-config.ts';
import type { LabelCreator } from './label-routes.ts';
import type { LabelWriter } from './label-write.ts';
import { resolveProjectStrategies } from './project-strategies.ts';
import type { RepoEditor } from './repo-routes.ts';
import { openSqliteStore, type SqliteStore } from './sqlite-store.ts';
import { StartupError } from './startup-error.ts';
import { resolveToken } from './token.ts';
import { describeScopeWarnings, fetchTokenScopes } from './token-scopes.ts';

/** What the host and the CLI read and write: the configured repositories, the user, and the user's store. */
export interface HostContext {
  /** The agent that the config names, which the author instructs from the page. */
  agent: AgentConfig | undefined;
  /** The absolute path of the config file that the host read. */
  configPath: string;
  databasePath: string;
  /** The config that the host read at startup, which an edit of the repository list replaces. */
  hostConfig: HostConfigHolder;
  /** Creates score labels in a repository through the GitHub adapter. */
  labelCreator: LabelCreator;
  /** Writes an issue's labels through the GitHub adapter. */
  labelWriter: LabelWriter;
  /**
   * Reads the open issues of the configured repositories and those closed within the configured window, with each open
   * issue's source status.
   */
  loadItems: () => Promise<WorkItem[]>;
  /** Reads one configured repository's issues as `loadItems` reads each repository's. */
  loadRepo: (repo: string) => Promise<WorkItem[]>;
  /** Edits the config file's repository list and applies the edit to `hostConfig`. */
  repoEditor: RepoEditor;
  store: SqliteStore;
  /** The user whose scores are read and written, as `github:<login>`. */
  userId: string;
}

const CONFIG_PATH = fileURLToPath(new URL('../../config.local.json', import.meta.url));

/**
 * Reads the config, resolves the GitHub token and user, resolves each configured project, warns about scopes that the
 * token's writes lack, and opens the store; throws a `StartupError` on a problem.
 */
export async function openHostContext(): Promise<HostContext> {
  const config = await readConfig(CONFIG_PATH);
  const notice = formatAbbreviationNotice(config);
  if (notice !== undefined) console.warn(`top-right: ${notice}`);
  const token = await resolveToken(process.env, runCommand);
  const request = createGithubRequest(token);
  const { repos } = config;
  const userId = await resolveUserId(request);
  const hostConfig = await createHostConfigHolder(config, {
    issueStatus: createIssueStatusStrategy(request),
    resolveStrategies: (projects) => resolveProjectStrategies(request, projects),
  });
  const { statusStrategyFor } = hostConfig;
  const scopeWarnings = describeScopeWarnings(await fetchTokenScopes(token), {
    hasIssueStatusRepos: repos.some((repo) => config.projectOf[repo] === undefined),
    hasProjectRepos: repos.some((repo) => config.projectOf[repo] !== undefined),
  });
  for (const warning of scopeWarnings) console.warn(`top-right: ${warning}`);
  const databasePath = resolveDatabasePath(process.env, os.homedir());
  const store = openStore(databasePath);
  return {
    agent: config.agent,
    configPath: CONFIG_PATH,
    databasePath,
    hostConfig,
    labelCreator: (repo, labels) => createLabels(request, repo, labels),
    labelWriter: (ref, change) => updateIssueLabels(request, ref.repo, ref.number, change),
    loadItems: () =>
      fetchIssuesOfRepos(request, hostConfig.repos(), {
        closedSince: computeClosedSince(new Date(), hostConfig.config().closedWindowDays),
        strategyFor: statusStrategyFor,
      }),
    loadRepo: (repo) =>
      fetchIssues(request, repo, {
        closedSince: computeClosedSince(new Date(), hostConfig.config().closedWindowDays),
        status: statusStrategyFor(repo),
      }),
    repoEditor: {
      readRepository: (repo) => fetchRepositoryName(request, repo),
      readConfigText: () => readFile(CONFIG_PATH, 'utf8'),
      writeConfigText: (text) => writeAtomic(CONFIG_PATH, text),
      prepare: hostConfig.prepare,
    },
    store,
    userId,
  };
}

// region | Helpers
function openStore(databasePath: string): SqliteStore {
  try {
    mkdirSync(path.dirname(databasePath), { recursive: true });
    return openSqliteStore(databasePath);
  } catch (error) {
    const reason = describeError(error);
    throw new StartupError(
      `The score store did not open at ${databasePath}: ${reason}. Set TOP_RIGHT_DB to another path.`,
    );
  }
}

/** Returns the id under which the token's user keeps scores, as `github:<login>`. */
async function resolveUserId(request: GraphqlRequest): Promise<string> {
  try {
    return `github:${await fetchViewerLogin(request)}`;
  } catch (error) {
    const reason = describeError(error);
    throw new StartupError(`The GitHub user could not be read: ${reason}`);
  }
}

async function runCommand(command: string, args: readonly string[]): Promise<string> {
  const { stdout } = await promisify(execFile)(command, [...args]);
  return stdout;
}
// endregion | Helpers
