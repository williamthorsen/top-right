import { type Collection, type RepoScope, resolveShownRepos } from '@top-right/model';
import type { RefObject } from 'react';

const EMPTY_SCOPE: RepoScope = { collectionIds: new Set(), repos: new Set() };

/** The repositories that a run asked the chart to show, and the selection that it replaced. */
export interface AgentFilter {
  /** The repositories that the agent asked for, every configured one when `isAll`. */
  shown: string[];
  isAll: boolean;
  /** Why the agent chose them. */
  reason: string;
  /** The repositories shown before the run that the agent's selection leaves out. */
  hidden: string[];
  /** The selection from before the run's first change. */
  before: RepoScope;
  /** The selection that the run set; undefined when the chart already showed what the agent asked for. */
  applied: RepoScope | undefined;
  /** Whether Undo, or the run's cancellation or failure, restored `before`. */
  isUndone: boolean;
}

/**
 * Sets the chart to `repos`, which a run's earlier selection `previous` may already have changed, and returns the run's
 * selection, or `previous` before the issues load; the hidden repositories are measured against the selection from
 * before the run.
 */
export function applyFilter(
  bindingRef: RefObject<RepoFilterBinding | undefined>,
  { repos, reason }: { repos: readonly string[]; reason: string },
  previous: AgentFilter | undefined,
): AgentFilter | undefined {
  const binding = bindingRef.current;
  if (binding === undefined) return previous;
  const current = binding.scope ?? EMPTY_SCOPE;
  const before = previous?.before ?? current;
  const shown = new Set(repos);
  const isAll = binding.repos.every((repo) => shown.has(repo));
  const shownBefore = resolveShownRepos(before, binding.collections) ?? new Set(binding.repos);
  const hidden = [...shownBefore.difference(shown)];
  const shownNow = resolveShownRepos(current, binding.collections) ?? new Set(binding.repos);
  const isUnchanged = shownNow.size === shown.size && shown.isSubsetOf(shownNow);
  if (isUnchanged) return { shown: [...repos], isAll, reason, hidden, before, applied: undefined, isUndone: false };
  const applied: RepoScope = { collectionIds: new Set(), repos: isAll ? new Set() : shown };
  setBoundScope(bindingRef, applied);
  return { shown: [...repos], isAll, reason, hidden, before, applied, isUndone: false };
}

/** Returns the repositories that the chart shows, or undefined for every configured one or before the issues load. */
export function listShownRepos(binding: RepoFilterBinding | undefined): string[] | undefined {
  if (binding?.scope === undefined) return undefined;
  const shown = resolveShownRepos(binding.scope, binding.collections);
  return shown && [...shown];
}

/** The page's Repos filter, which a run can set, with what resolves it to repositories. */
export interface RepoFilterBinding {
  scope: RepoScope | undefined;
  setScope: (scope: RepoScope) => void;
  collections: readonly Collection[];
  /** The configured repositories, as `owner/name`. */
  repos: readonly string[];
}

/**
 * Restores the selection from before the run while the run's selection is still the chart's, and returns the filter.
 */
export function restoreFilter(bindingRef: RefObject<RepoFilterBinding | undefined>, filter: AgentFilter): AgentFilter {
  const scope = bindingRef.current?.scope;
  if (filter.applied === undefined || scope !== filter.applied) return filter;
  setBoundScope(bindingRef, filter.before);
  return { ...filter, isUndone: true };
}

// region | Helpers
/**
 * Sets the chart's scope and records it in the binding at once, so that an event read before the page renders again
 * sees it.
 */
function setBoundScope(bindingRef: RefObject<RepoFilterBinding | undefined>, scope: RepoScope): void {
  const binding = bindingRef.current;
  if (binding === undefined) return;
  binding.setScope(scope);
  bindingRef.current = { ...binding, scope };
}

// endregion | Helpers
