import type { StatusStrategy } from '@top-right/adapter-github';

import type { HostConfig } from './config.ts';

/** The host's current config, which an edit of the config file replaces while the host runs. */
export interface HostConfigHolder {
  config: () => HostConfig;
  /** The configured repositories, as `owner/name`. */
  repos: () => readonly string[];
  /**
   * Returns how a repository tracks its status: through the GitHub Project that its config entry names, else through
   * GitHub's native issue status; `undefined` for a repository that the host does not read.
   */
  statusStrategyFor: (repo: string) => StatusStrategy | undefined;
  /**
   * Resolves what `next` needs, such as a project that no earlier config named, and returns the function that makes
   * `next` the current config. Rejects, changing nothing, when a project cannot be resolved.
   */
  prepare: (next: HostConfig) => Promise<() => void>;
}

/** What the holder reads repository status through. */
export interface StrategySources {
  /** The strategy of every repository whose entry names no project. */
  issueStatus: StatusStrategy;
  /** Resolves the projects that `config` names, by canonical URL, as `resolveProjectStrategies` does. */
  resolveStrategies: (config: Pick<HostConfig, 'projectOf' | 'projectOptions'>) => Promise<Map<string, StatusStrategy>>;
}

/** Returns a holder whose current config is `initial`, once the projects that `initial` names are resolved. */
export async function createHostConfigHolder(
  initial: HostConfig,
  { issueStatus, resolveStrategies }: StrategySources,
): Promise<HostConfigHolder> {
  // Keyed by URL and options, so that a project whose options change is resolved again.
  const strategies = new Map<string, StatusStrategy>();
  let current = initial;
  let currentRepos: readonly string[] = Object.freeze([...initial.repos]);

  async function prepare(next: HostConfig): Promise<() => void> {
    const unresolved = Object.fromEntries(
      Object.entries(next.projectOf).filter(([, url]) => !strategies.has(buildStrategyKey(url, next))),
    );
    const resolved = await resolveStrategies({ projectOf: unresolved, projectOptions: next.projectOptions });
    return () => {
      for (const [url, strategy] of resolved) strategies.set(buildStrategyKey(url, next), strategy);
      current = next;
      currentRepos = Object.freeze([...next.repos]);
    };
  }

  (await prepare(initial))();
  return {
    config: () => current,
    repos: () => currentRepos,
    statusStrategyFor: (repo) => {
      if (!current.repos.includes(repo)) return undefined;
      const url = current.projectOf[repo];
      return url === undefined ? issueStatus : strategies.get(buildStrategyKey(url, current));
    },
    prepare,
  };
}

// region | Helpers
/** Returns the key of the strategy for the project at `url` with the options that `config` lists for it. */
function buildStrategyKey(url: string, config: HostConfig): string {
  return `${url} ${JSON.stringify(config.projectOptions[url] ?? null)}`;
}
// endregion | Helpers
