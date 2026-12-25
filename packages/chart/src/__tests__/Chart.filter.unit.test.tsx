import { render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import type { Collection, RepoScope, StatusOverride, WorkItem } from '@top-right/model';
import { type ReactElement, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { Chart } from '../Chart.tsx';
import { buildItem, place, renderChart, REPO } from '../test-utils/chart-fixtures.tsx';
import { getGroup, getPane } from '../test-utils/chart-queries.ts';
import { chooseRepos, getReposButton } from '../test-utils/repo-menu.ts';

const CA = 'williamthorsen/codeassembly';
const TOOLS = 'williamthorsen/toolbelt';
const IN_PROGRESS: StatusOverride = { status: 'in-progress', sourceState: 'open', at: '2026-11-08T00:00:00.000Z' };

describe(Chart, () => {
  describe('with a filter', () => {
    const ABBREVIATIONS = { [REPO]: 'tr', [CA]: 'ca' };

    it("removes the other repos' items from the cells and the gutters, and labels the rest by number alone", async () => {
      const user = userEvent.setup();
      renderChart(
        [
          buildItem({ number: 1 }),
          buildItem({ number: 2 }),
          buildItem({ number: 3, repo: CA }),
          buildItem({ number: 4, repo: CA }),
        ],
        { abbreviations: ABBREVIATIONS, scores: { [`${REPO}#1`]: place(3, 3), [`${CA}#3`]: place(4, 4) } },
      );
      expect(screen.getByRole('button', { name: /^ca\.3:/ })).toBeInTheDocument();

      await chooseRepos(user, 'top-right (tr)');

      expect(screen.getByRole('button', { name: /^1:/ })).toBeInTheDocument();
      expect(within(getGutter()).getByRole('button', { name: /^2:/ })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /^(ca\.)?3:/ })).not.toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /^(ca\.)?4:/ })).not.toBeInTheDocument();
    });

    it('offers All repos, then each repo by name and abbreviation, sorted by name, without a Collections group', async () => {
      const user = userEvent.setup();
      renderChart([buildItem({ number: 1 })], { abbreviations: ABBREVIATIONS });
      expect(getReposButton()).toHaveAccessibleName('Repos: All repos');

      await user.click(getReposButton());

      const menu = screen.getByRole('menu', { name: 'Repos' });
      expect(
        within(menu)
          .getAllByRole('menuitemcheckbox')
          .map((item) => item.textContent),
      ).toEqual(['✓All repos', 'codeassembly (ca)', 'top-right (tr)']);
      expect(within(menu).queryByRole('group', { name: 'Collections' })).not.toBeInTheDocument();
      expect(within(menu).getByRole('group', { name: 'Repositories' })).toBeInTheDocument();
    });

    it('offers two repos that share a name and an abbreviation as separate items', async () => {
      const user = userEvent.setup();
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      renderChart([buildItem({ number: 1 })], { abbreviations: { 'alice/tools': 'T', 'bob/tools': 'T' } });

      await user.click(getReposButton());

      expect(screen.getAllByRole('menuitemcheckbox', { name: 'tools (T)' })).toHaveLength(2);
      expect(consoleError).not.toHaveBeenCalled();
      consoleError.mockRestore();
    });

    it('when In progress is turned off, removes the items in progress and keeps the counts', async () => {
      const user = userEvent.setup();
      renderChart([buildItem({ number: 1 }), buildItem({ number: 2 })], { overrides: { [`${REPO}#2`]: IN_PROGRESS } });
      const toggle = screen.getByRole('button', { name: /^In progress/ });
      expect(toggle).toBePressed();

      await user.click(toggle);

      expect(toggle).not.toBePressed();
      expect(toggle).toHaveAccessibleName('In progress 1');
      expect(screen.getByRole('button', { name: /^To do/ })).toHaveAccessibleName('To do 1');
      expect(screen.getByRole('button', { name: /^T\.1:/ })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /^T\.2:/ })).not.toBeInTheDocument();
    });

    it('hides closed items until Done is turned on, and counts them under Done', async () => {
      const user = userEvent.setup();
      renderChart([buildItem({ number: 1 }), buildItem({ number: 2, state: 'closed' })]);
      const toggle = screen.getByRole('button', { name: /^Done/ });
      expect(toggle).not.toBePressed();
      expect(toggle).toHaveAccessibleName('Done 1');
      expect(screen.queryByRole('button', { name: /^T\.2:/ })).not.toBeInTheDocument();

      await user.click(toggle);

      expect(toggle).toBePressed();
      expect(screen.getByRole('button', { name: /^T\.2:/ })).toBeInTheDocument();
    });

    it('hides backlog items until Backlog is turned on, and counts them under Backlog', async () => {
      const user = userEvent.setup();
      renderChart([buildItem({ number: 1 }), buildItem({ number: 2, sourceStatus: 'backlog' })]);
      const toggle = screen.getByRole('button', { name: /^Backlog/ });
      expect(toggle).not.toBePressed();
      expect(toggle).toHaveAccessibleName('Backlog 1');
      expect(screen.queryByRole('button', { name: /^T\.2:/ })).not.toBeInTheDocument();

      await user.click(toggle);

      expect(toggle).toBePressed();
      expect(screen.getByRole('button', { name: /^T\.2:/ })).toBeInTheDocument();
    });

    it('counts backlog items in the review queues only while Backlog is on', async () => {
      const user = userEvent.setup();
      renderChart([buildItem({ number: 1 }), buildItem({ number: 2, sourceStatus: 'backlog' })]);
      expect(screen.getByRole('button', { name: 'Review unscored (1)' })).toBeInTheDocument();

      await user.click(screen.getByRole('button', { name: /^Backlog/ }));

      expect(screen.getByRole('button', { name: 'Review unscored (2)' })).toBeInTheDocument();
    });

    it('counts each status within the repo filter', async () => {
      const user = userEvent.setup();
      renderChart([buildItem({ number: 1 }), buildItem({ number: 2 }), buildItem({ number: 3, repo: CA })], {
        abbreviations: ABBREVIATIONS,
        overrides: { [`${REPO}#2`]: IN_PROGRESS },
      });
      expect(screen.getByRole('button', { name: /^To do/ })).toHaveAccessibleName('To do 2');

      await chooseRepos(user, 'codeassembly (ca)');

      expect(screen.getByRole('button', { name: /^To do/ })).toHaveAccessibleName('To do 1');
      expect(screen.getByRole('button', { name: /^In progress/ })).toHaveAccessibleName('In progress 0');
    });

    it('counts the review queues over the filtered items only', async () => {
      const user = userEvent.setup();
      renderChart([buildItem({ number: 1 }), buildItem({ number: 2, repo: CA })], { abbreviations: ABBREVIATIONS });
      expect(screen.getByRole('button', { name: 'Review unscored (2)' })).toBeInTheDocument();

      await chooseRepos(user, 'top-right (tr)');

      expect(screen.getByRole('button', { name: 'Review unscored (1)' })).toBeInTheDocument();
    });

    it('ends a running review on a filter change, and clears a selection that the filter hides', async () => {
      const user = userEvent.setup();
      renderChart([buildItem({ number: 1 }), buildItem({ number: 2, repo: CA })], { abbreviations: ABBREVIATIONS });
      await user.click(screen.getByRole('button', { name: 'Review unscored (2)' }));
      expect(screen.getByRole('button', { name: /^ca\.2:/ })).toBePressed();

      await chooseRepos(user, 'top-right (tr)');

      expect(screen.getByRole('button', { name: 'Review unscored (1)' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /^1:/ })).not.toBePressed();
      expect(getPane()).toHaveTextContent('No item selected');
    });

    it('when a status change in the pane hides the selected item, clears it and keeps the review running', async () => {
      const user = userEvent.setup();
      renderBoard([buildItem({ number: 1 }), buildItem({ number: 2 }), buildItem({ number: 3 })]);
      await user.click(screen.getByRole('button', { name: /^In progress/ }));
      await user.click(screen.getByRole('button', { name: 'Review unscored (3)' }));
      expect(screen.getByRole('button', { name: /^T\.1:/ })).toBePressed();

      await user.click(within(getGroup('Status')).getByRole('radio', { name: 'In progress' }));

      expect(screen.queryByRole('button', { name: /^T\.1:/ })).not.toBeInTheDocument();
      expect(screen.getByRole('toolbar', { name: 'Review' })).toHaveTextContent('Unscored · – of 2');
      await user.click(screen.getByRole('button', { name: 'Skip' }));
      expect(screen.getByRole('button', { name: /^T\.2:/ })).toBePressed();
    });

    it('keeps listing a relation to a filtered-out item in the pane, by its abbreviated id', async () => {
      const user = userEvent.setup();
      const blocker = buildItem({ number: 2, repo: CA });
      renderChart([buildItem({ number: 1, relations: [{ kind: 'blocked-by', ref: blocker }] }), blocker], {
        abbreviations: ABBREVIATIONS,
      });

      await chooseRepos(user, 'top-right (tr)');
      await user.click(screen.getByRole('button', { name: /^1:/ }));

      expect(within(getPane()).getByRole('button', { name: /ca\.2 Issue 2/ })).toBeInTheDocument();
      expect(within(getPane()).getByText('tr.1')).toBeInTheDocument();
    });
  });

  describe('with collections', () => {
    const ABBREVIATIONS = { [REPO]: 'tr', [CA]: 'ca', [TOOLS]: 'tb' };
    const COLLECTIONS: Collection[] = [
      { id: 'c1', name: 'Product', repos: [REPO, CA] },
      { id: 'c2', name: 'Solo', repos: [TOOLS] },
    ];
    const ITEMS = [buildItem({ number: 1 }), buildItem({ number: 2, repo: CA }), buildItem({ number: 3, repo: TOOLS })];

    it('offers the collections in their order in a group of their own, before the repositories', async () => {
      const user = userEvent.setup();
      renderWithCollections(ITEMS, ABBREVIATIONS, COLLECTIONS);

      await user.click(getReposButton());

      const collections = screen.getByRole('group', { name: 'Collections' });
      expect(
        within(collections)
          .getAllByRole('menuitemcheckbox')
          .map((item) => item.textContent),
      ).toEqual(['Product', 'Solo']);
      expect(collections.compareDocumentPosition(screen.getByRole('group', { name: 'Repositories' }))).toBe(
        Node.DOCUMENT_POSITION_FOLLOWING,
      );
    });

    it('shows the union of the selected collections and repositories, naming them in the label', async () => {
      const user = userEvent.setup();
      renderWithCollections(
        [...ITEMS, buildItem({ number: 4, repo: 'williamthorsen/other' })],
        { ...ABBREVIATIONS, 'williamthorsen/other': 'o' },
        COLLECTIONS,
      );

      await chooseRepos(user, 'Product', 'toolbelt (tb)');

      expect(getReposButton()).toHaveAccessibleName('Repos: Product, toolbelt');
      expect(getReposButton()).toHaveTextContent('Product, toolbelt');
      expect(getGutterLabels()).toEqual(['tr.1', 'ca.2', 'tb.3']);
      expect(screen.getByRole('button', { name: /^To do/ })).toHaveAccessibleName('To do 3');
    });

    it('stays open while entries are toggled, and checks each selected entry', async () => {
      const user = userEvent.setup();
      renderWithCollections(ITEMS, ABBREVIATIONS, COLLECTIONS);
      await user.click(getReposButton());

      await user.click(screen.getByRole('menuitemcheckbox', { name: 'Product' }));
      await user.click(screen.getByRole('menuitemcheckbox', { name: 'toolbelt (tb)' }));

      expect(screen.getByRole('menu', { name: 'Repos' })).toBeVisible();
      expect(screen.getByRole('menuitemcheckbox', { name: 'All repos' })).not.toBeChecked();
      expect(screen.getByRole('menuitemcheckbox', { name: 'Product' })).toBeChecked();
      expect(screen.getByRole('menuitemcheckbox', { name: 'toolbelt (tb)' })).toBeChecked();
    });

    it('clears the selection on All repos', async () => {
      const user = userEvent.setup();
      renderWithCollections(ITEMS, ABBREVIATIONS, COLLECTIONS, 'c1');

      await chooseRepos(user, 'All repos');

      expect(getReposButton()).toHaveAccessibleName('Repos: All repos');
      expect(getGutterLabels()).toEqual(['tr.1', 'ca.2', 'tb.3']);
    });

    it('starts at the default collection, which the label names', () => {
      renderWithCollections(ITEMS, ABBREVIATIONS, COLLECTIONS, 'c1');

      expect(getReposButton()).toHaveAccessibleName('Repos: Product');
      expect(getGutterLabels()).toEqual(['tr.1', 'ca.2']);
    });

    it('starts at every repo when the default names an unknown collection', () => {
      renderWithCollections(ITEMS, ABBREVIATIONS, COLLECTIONS, 'gone');

      expect(getReposButton()).toHaveAccessibleName('Repos: All repos');
      expect(getGutterLabels()).toEqual(['tr.1', 'ca.2', 'tb.3']);
    });

    it('labels items by number alone when a collection of one repo is shown', () => {
      renderWithCollections(ITEMS, ABBREVIATIONS, COLLECTIONS, 'c2');

      expect(getGutterLabels()).toEqual(['3']);
    });

    it('labels items by their abbreviated ids when a collection of two repos is shown', () => {
      renderWithCollections(ITEMS, ABBREVIATIONS, COLLECTIONS, 'c1');

      expect(getGutterLabels()).toEqual(['tr.1', 'ca.2']);
    });
  });

  describe('with a host that follows the shown repositories', () => {
    const ABBREVIATIONS = { [REPO]: 'tr', [CA]: 'ca', [TOOLS]: 'tb' };
    const COLLECTIONS: Collection[] = [{ id: 'c1', name: 'Product', repos: [REPO, CA] }];
    const ITEMS = [buildItem({ number: 1 }), buildItem({ number: 2, repo: CA }), buildItem({ number: 3, repo: TOOLS })];

    it('reports the default collection once on mount', () => {
      const onShownReposChange = vi.fn();
      renderWithCollections(ITEMS, ABBREVIATIONS, COLLECTIONS, 'c1', onShownReposChange);

      expect(onShownReposChange.mock.calls).toStrictEqual([[new Set([REPO, CA])]]);
    });

    it('reports every repository as undefined without a default collection', () => {
      const onShownReposChange = vi.fn();
      renderWithCollections(ITEMS, ABBREVIATIONS, COLLECTIONS, undefined, onShownReposChange);

      expect(onShownReposChange.mock.calls).toStrictEqual([[undefined]]);
    });

    it('reports each change of the repositories, and not a change of the statuses', async () => {
      const user = userEvent.setup();
      const onShownReposChange = vi.fn();
      renderWithCollections(ITEMS, ABBREVIATIONS, COLLECTIONS, 'c1', onShownReposChange);

      await user.click(screen.getByRole('button', { name: /^Done/ }));
      await chooseRepos(user, 'toolbelt (tb)');

      expect(onShownReposChange.mock.calls).toStrictEqual([[new Set([REPO, CA])], [new Set([REPO, CA, TOOLS])]]);
    });

    it('reports the repository that a host-selected item adds to the filter', () => {
      const onShownReposChange = vi.fn();
      render(
        <Chart
          abbreviations={ABBREVIATIONS}
          collections={COLLECTIONS}
          defaultCollectionId="c1"
          items={ITEMS}
          onSelectedKeyChange={vi.fn()}
          onShownReposChange={onShownReposChange}
          selectedKey={`${TOOLS}#3`}
        />,
      );

      expect(onShownReposChange).toHaveBeenLastCalledWith(new Set([REPO, CA, TOOLS]));
    });
  });

  describe('with a host that holds the repo scope', () => {
    const ABBREVIATIONS = { [REPO]: 'tr', [CA]: 'ca', [TOOLS]: 'tb' };
    const COLLECTIONS: Collection[] = [{ id: 'c1', name: 'Product', repos: [REPO, CA] }];
    const ITEMS = [buildItem({ number: 1 }), buildItem({ number: 2, repo: CA }), buildItem({ number: 3, repo: TOOLS })];

    it('starts at the default collection while the host passes no scope', () => {
      render(
        <Chart
          abbreviations={ABBREVIATIONS}
          collections={COLLECTIONS}
          defaultCollectionId="c1"
          items={ITEMS}
          onRepoScopeChange={vi.fn()}
        />,
      );

      expect(getReposButton()).toHaveAccessibleName('Repos: Product');
    });

    it("shows the host's scope and follows a new one", () => {
      const { rerender } = render(
        <Chart abbreviations={ABBREVIATIONS} items={ITEMS} onRepoScopeChange={vi.fn()} repoScope={scopeOf(CA)} />,
      );
      expect(getReposButton()).toHaveAccessibleName('Repos: codeassembly');

      rerender(
        <Chart abbreviations={ABBREVIATIONS} items={ITEMS} onRepoScopeChange={vi.fn()} repoScope={scopeOf(TOOLS)} />,
      );

      expect(getReposButton()).toHaveAccessibleName('Repos: toolbelt');
      expect(screen.getByRole('button', { name: /^3:/ })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /^(ca\.)?2:/ })).not.toBeInTheDocument();
    });

    it('reports a change in the Repos menu, and shows it once the host passes it back', async () => {
      const user = userEvent.setup();
      const onRepoScopeChange = vi.fn();
      renderWithHostScope(ITEMS, ABBREVIATIONS, onRepoScopeChange);

      await chooseRepos(user, 'toolbelt (tb)');

      expect(onRepoScopeChange).toHaveBeenCalledWith({ collectionIds: new Set(), repos: new Set([TOOLS]) });
      expect(getReposButton()).toHaveAccessibleName('Repos: toolbelt');
    });

    it('reports the repository that a host-selected item adds to the scope', () => {
      const onRepoScopeChange = vi.fn();
      render(
        <Chart
          abbreviations={ABBREVIATIONS}
          items={ITEMS}
          onRepoScopeChange={onRepoScopeChange}
          onSelectedKeyChange={vi.fn()}
          repoScope={scopeOf(REPO)}
          selectedKey={`${TOOLS}#3`}
        />,
      );

      expect(onRepoScopeChange).toHaveBeenLastCalledWith({ collectionIds: new Set(), repos: new Set([REPO, TOOLS]) });
    });

    it('ends a running review when the host changes the scope', async () => {
      const user = userEvent.setup();
      const { rerender } = render(
        <Chart abbreviations={ABBREVIATIONS} items={ITEMS} onRepoScopeChange={vi.fn()} repoScope={undefined} />,
      );
      await user.click(screen.getByRole('button', { name: 'Review unscored (3)' }));
      expect(screen.getByRole('button', { name: 'End review' })).toBeInTheDocument();

      rerender(
        <Chart abbreviations={ABBREVIATIONS} items={ITEMS} onRepoScopeChange={vi.fn()} repoScope={scopeOf(TOOLS)} />,
      );

      expect(screen.queryByRole('button', { name: 'End review' })).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Review unscored (1)' })).toBeInTheDocument();
    });
  });
});

// region | Helpers
function getGutter(): HTMLElement {
  return screen.getByRole('list', { name: 'Unscored items' });
}

/** Returns the id label of each item in the gutter, read from the start of its button's accessible name. */
function getGutterLabels(): string[] {
  return within(getGutter())
    .getAllByRole('button')
    .map((button) => button.getAttribute('aria-label')?.split(':', 1)[0] ?? '');
}

/** Renders the chart with a host that applies the author's status changes to its overrides, as the page does. */
function renderBoard(items: WorkItem[]) {
  function BoardHost(): ReactElement {
    const [overrides, setOverrides] = useState<Record<string, StatusOverride>>({});
    return (
      <Chart
        abbreviations={{}}
        items={items}
        onStatusChange={(itemKey, status) =>
          setOverrides((current) => ({ ...current, [itemKey]: { status, sourceState: 'open', at: IN_PROGRESS.at } }))
        }
        overrides={overrides}
      />
    );
  }
  return render(<BoardHost />);
}

/** Renders the chart with the user's collections and default collection, as the host passes them. */
function renderWithCollections(
  items: WorkItem[],
  abbreviations: Record<string, string>,
  collections: Collection[],
  defaultCollectionId?: string,
  onShownReposChange?: (repos: ReadonlySet<string> | undefined) => void,
) {
  return render(
    <Chart
      abbreviations={abbreviations}
      collections={collections}
      defaultCollectionId={defaultCollectionId}
      items={items}
      onShownReposChange={onShownReposChange}
    />,
  );
}
/** Renders the chart with a host that holds the repo scope and passes back each change, as the page does. */
function renderWithHostScope(
  items: WorkItem[],
  abbreviations: Record<string, string>,
  onRepoScopeChange: (scope: RepoScope) => void,
) {
  function ScopeHost(): ReactElement {
    const [scope, setScope] = useState<RepoScope | undefined>();
    return (
      <Chart
        abbreviations={abbreviations}
        items={items}
        onRepoScopeChange={(next) => {
          onRepoScopeChange(next);
          setScope(next);
        }}
        repoScope={scope}
      />
    );
  }
  return render(<ScopeHost />);
}

/** Returns a scope of the repositories alone. */
function scopeOf(...repos: string[]): RepoScope {
  return { collectionIds: new Set(), repos: new Set(repos) };
}
// endregion | Helpers
