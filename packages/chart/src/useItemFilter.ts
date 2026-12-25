import {
  buildDefaultFilter,
  type Collection,
  countByStatus,
  filterItems,
  formatItemKey,
  type ItemFilter,
  type ItemRef,
  type RepoScope,
  resolveShownRepos,
  type StatusCategory,
  type StatusOverride,
  type WorkItem,
} from '@top-right/model';
import { useMemo, useState } from 'react';

import { type Abbreviations, labelItem } from './item-label.ts';

const NO_COLLECTIONS: readonly Collection[] = [];

/** The board's filter, with the items that it keeps and the labels and counts that follow from it. */
export interface ItemFilterState {
  filter: ItemFilter;
  setFilter: (filter: ItemFilter) => void;
  /** The repositories that the filter's scope resolves to, or undefined for every repository. */
  shownRepos: ReadonlySet<string> | undefined;
  visibleItems: WorkItem[];
  visibleKeys: ReadonlySet<string>;
  /** The count of each status within the shown repositories, whatever statuses the filter keeps. */
  statusCounts: Record<StatusCategory, number>;
  /** Returns an item's label on the board: the number alone while one repo is shown, else the abbreviated id. */
  labelOf: (ref: Pick<ItemRef, 'number' | 'repo'>) => string;
  /** Whether the host has passed a scope that the filter has not yet acknowledged. */
  isScopeChangedByHost: boolean;
  /** Acknowledges the host's scope, clearing the items that the filter revealed under the previous one. */
  acknowledgeScope: () => void;
}

/** The repo scope that the host holds, which each change of the filter's scope is reported to. */
export interface HostRepoScope {
  /** The host's scope; undefined stands for the default collection. */
  scope: RepoScope | undefined;
  onScopeChange: (scope: RepoScope) => void;
}

/**
 * Holds the board's filter, which starts at the default collection on every mount, and derives what it keeps,
 * resolving the scope against the current `collections`. With `hostScope`, the scope is the host's, and every change of
 * it that the board makes is reported to the host.
 */
export function useItemFilter({
  items,
  overrides,
  abbreviations,
  collections = NO_COLLECTIONS,
  defaultCollectionId,
  hostScope,
}: {
  items: readonly WorkItem[];
  overrides: Readonly<Record<string, StatusOverride>>;
  abbreviations: Abbreviations;
  collections?: readonly Collection[] | undefined;
  defaultCollectionId?: string | undefined;
  hostScope?: HostRepoScope | undefined;
}): ItemFilterState {
  const [ownFilter, setOwnFilter] = useState<ItemFilter>(() => buildDefaultFilter(defaultCollectionId, collections));
  const scope = hostScope?.scope ?? ownFilter.scope;
  // The scope that the board last set or acknowledged, so that a host's echo of a reported scope is not a host change.
  const [seenScope, setSeenScope] = useState(scope);
  const filter = useMemo(() => (scope === ownFilter.scope ? ownFilter : { ...ownFilter, scope }), [ownFilter, scope]);

  function setFilter(next: ItemFilter): void {
    setOwnFilter(next);
    setSeenScope(next.scope);
    if (hostScope && next.scope !== scope) hostScope.onScopeChange(next.scope);
  }

  const shownRepos = useMemo(() => resolveShownRepos(filter.scope, collections), [filter.scope, collections]);
  const visibleItems = useMemo(
    () => filterItems(items, overrides, filter, shownRepos),
    [items, overrides, filter, shownRepos],
  );
  const visibleKeys = useMemo(() => new Set(visibleItems.map(formatItemKey)), [visibleItems]);
  const statusCounts = useMemo(() => countByStatus(items, overrides, shownRepos), [items, overrides, shownRepos]);

  return {
    filter,
    setFilter,
    shownRepos,
    visibleItems,
    visibleKeys,
    statusCounts,
    labelOf: (ref) => (shownRepos?.size === 1 ? String(ref.number) : labelItem(ref, abbreviations)),
    isScopeChangedByHost: scope !== seenScope,
    acknowledgeScope: () => {
      setSeenScope(scope);
      setOwnFilter((current) => ({ ...current, scope, revealedKeys: new Set() }));
    },
  };
}
