// @vitest-environment jsdom
// eslint-disable-next-line testing-library/no-manual-cleanup -- Vitest runs without globals, so Testing Library cannot register its own cleanup.
import { cleanup, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { DEFAULT_SCORE_LABEL_MAPPING } from '@top-right/model';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { SettingsResponse } from '#src/shared/settings.ts';

import { SettingsPage } from '../SettingsPage.tsx';

import '@testing-library/jest-dom/vitest';

const SETTINGS: SettingsResponse = {
  repos: ['w/codeassembly', 'w/top-right'],
  configPath: '/home/author/top-right/apps/standalone/config.local.json',
  abbreviations: { 'w/codeassembly': 'ca' },
  workTypeMapping: null,
  scoreLabelMapping: null,
  collections: [],
  defaultCollectionId: null,
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  globalThis.history.replaceState(null, '', '/');
});

describe(SettingsPage, () => {
  it('while the settings load, shows the header and a loading line', () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise<Response>(() => {})),
    );

    render(<SettingsPage />);

    expect(screen.getByRole('link', { name: 'Top Right' })).toBeInTheDocument();
    expect(screen.getByText('Loading settings')).toBeInTheDocument();
  });

  it('if loading fails, shows the header and one alert line that names the cause', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(Response.json({ error: 'disk full' }, { status: 500 }))),
    );

    render(<SettingsPage />);

    expect(await screen.findByRole('alert')).toHaveTextContent('Settings did not load: disk full');
    expect(screen.getByRole('navigation', { name: 'Pages' })).toBeInTheDocument();
  });

  it('marks Settings as the current page and links the header to the chart with the selected item', async () => {
    globalThis.history.replaceState(null, '', '/settings?item=w%2Ftop-right%2312');
    void stubFetch(() => Promise.resolve(Response.json(SETTINGS)));

    render(<SettingsPage />);

    const nav = within(await screen.findByRole('navigation', { name: 'Pages' }));
    expect(nav.getByRole('link', { name: 'Settings' })).toHaveAttribute('aria-current', 'page');
    expect(nav.getByRole('link', { name: 'Chart' })).toHaveAttribute('href', '/?item=w%2Ftop-right%2312');
    expect(screen.getByRole('link', { name: 'Top Right' })).toHaveAttribute('href', '/?item=w%2Ftop-right%2312');
  });

  it('lists the repositories and names the config file that their edits are written to', async () => {
    void stubFetch(() => Promise.resolve(Response.json(SETTINGS)));

    render(<SettingsPage />);

    const section = await screen.findByRole('region', { name: 'Repositories' });
    expect(
      within(section)
        .getAllByRole('listitem')
        .map((item) => item.firstChild?.textContent),
    ).toStrictEqual(SETTINGS.repos);
    expect(section).toHaveTextContent(`Edits are written to ${SETTINGS.configPath}.`);
    expect(section).not.toHaveTextContent('restart');
  });

  describe('repository edits', () => {
    it('adds a repository and lists it in the section and the repo-dependent forms', async () => {
      const edited = { ...SETTINGS, repos: [...SETTINGS.repos, 'w/hq'] };
      const fetch = stubRepoEdits(() => Response.json({ repos: edited.repos }), edited);
      render(<SettingsPage />);
      const section = await screen.findByRole('region', { name: 'Repositories' });

      const user = userEvent.setup();
      await user.click(within(section).getByRole('button', { name: 'Add repository' }));
      expect(within(section).getByRole('textbox', { name: 'Repository' })).toHaveFocus();
      await user.type(within(section).getByRole('textbox', { name: 'Repository' }), ' w/hq ');
      await user.click(within(section).getByRole('button', { name: 'Add' }));

      expect(fetch).toHaveBeenCalledWith(
        '/api/repos',
        expect.objectContaining({ body: JSON.stringify({ add: 'w/hq' }) }),
      );
      expect(await within(section).findByRole('button', { name: 'Remove w/hq' })).toBeInTheDocument();
      expect(within(section).queryByRole('textbox', { name: 'Repository' })).not.toBeInTheDocument();
      expect(within(section).getByRole('button', { name: 'Add repository' })).toHaveFocus();
      const abbreviations = screen.getByRole('form', { name: 'Repo abbreviations' });
      expect(within(abbreviations).getByRole('textbox', { name: 'w/hq' })).toBeInTheDocument();
    });

    it('removes a repository and moves focus to the next row', async () => {
      const edited = { ...SETTINGS, repos: ['w/top-right'] };
      const fetch = stubRepoEdits(() => Response.json({ repos: edited.repos }), edited);
      render(<SettingsPage />);
      const section = await screen.findByRole('region', { name: 'Repositories' });

      await userEvent.setup().click(within(section).getByRole('button', { name: 'Remove w/codeassembly' }));

      expect(fetch).toHaveBeenCalledWith(
        '/api/repos',
        expect.objectContaining({ body: JSON.stringify({ remove: 'w/codeassembly' }) }),
      );
      expect(await within(section).findByRole('button', { name: 'Remove w/top-right' })).toHaveFocus();
      expect(within(section).queryByRole('button', { name: 'Remove w/codeassembly' })).not.toBeInTheDocument();
    });

    it('explains the cost of Remove on every Remove button', async () => {
      void stubFetch(() => Promise.resolve(Response.json(SETTINGS)));
      render(<SettingsPage />);
      const section = await screen.findByRole('region', { name: 'Repositories' });

      const removeButtons = within(section).getAllByRole('button', { name: /^Remove / });
      for (const button of removeButtons) {
        expect(button).toHaveAccessibleDescription(
          "Remove deletes the repository's entry from the config file, its project link included.",
        );
      }
    });

    it("shows the host's refusal in the section and keeps the list and the typed value", async () => {
      void stubRepoEdits(
        () => Response.json({ error: 'w/codeassembly is already listed.' }, { status: 400 }),
        SETTINGS,
      );
      render(<SettingsPage />);
      const section = await screen.findByRole('region', { name: 'Repositories' });

      const user = userEvent.setup();
      await user.click(within(section).getByRole('button', { name: 'Add repository' }));
      await user.type(within(section).getByRole('textbox', { name: 'Repository' }), 'w/codeassembly');
      await user.click(within(section).getByRole('button', { name: 'Add' }));

      expect(await within(section).findByRole('alert')).toHaveTextContent(
        'Not saved: w/codeassembly is already listed.',
      );
      expect(within(section).getByRole('textbox', { name: 'Repository' })).toHaveValue('w/codeassembly');
      expect(within(section).getByRole('textbox', { name: 'Repository' })).toHaveFocus();
      expect(within(section).getAllByRole('listitem')).toHaveLength(SETTINGS.repos.length);
    });

    it('reports a malformed name at the field without sending a request', async () => {
      const fetch = stubFetch(() => Promise.resolve(Response.json(SETTINGS)));
      render(<SettingsPage />);
      const section = await screen.findByRole('region', { name: 'Repositories' });

      const user = userEvent.setup();
      await user.click(within(section).getByRole('button', { name: 'Add repository' }));
      const field = within(section).getByRole('textbox', { name: 'Repository' });
      await user.type(field, 'not-a-repo');
      await user.click(within(section).getByRole('button', { name: 'Add' }));

      expect(field).toBeInvalid();
      expect(field).toHaveAccessibleDescription('owner/name Enter the repository as owner/name.');
      expect(fetch).not.toHaveBeenCalledWith('/api/repos', expect.anything());
      await user.type(field, 'x');
      expect(field).toBeValid();
    });

    it('says that the edit was saved when Settings fails to reload after it', async () => {
      let settingsReads = 0;
      void stubFetch((path) => {
        if (path === '/api/repos') return Promise.resolve(Response.json({ repos: ['w/top-right'] }));
        settingsReads += 1;
        return Promise.resolve(
          settingsReads === 1 ? Response.json(SETTINGS) : Response.json({ error: 'disk full' }, { status: 500 }),
        );
      });
      render(<SettingsPage />);
      const section = await screen.findByRole('region', { name: 'Repositories' });

      await userEvent.setup().click(within(section).getByRole('button', { name: 'Remove w/codeassembly' }));

      expect(await within(section).findByRole('alert')).toHaveTextContent(
        'The edit was saved, but Settings did not reload: disk full. Reload the page.',
      );
    });
  });

  it('posts a saved section and shows the refusal that the host returns', async () => {
    const fetch = stubFetch((path) =>
      Promise.resolve(
        path === '/api/abbreviations'
          ? Response.json({ error: '"t" is used by w/a and w/b. Give each its own abbreviation.' }, { status: 400 })
          : Response.json(SETTINGS),
      ),
    );
    render(<SettingsPage />);
    const section = await screen.findByRole('form', { name: 'Repo abbreviations' });

    await userEvent.setup().click(within(section).getByRole('button', { name: 'Save' }));

    expect(fetch).toHaveBeenCalledWith('/api/abbreviations', expect.objectContaining({ method: 'POST' }));
    expect(within(section).getByRole('alert')).toHaveTextContent(
      'Not saved: "t" is used by w/a and w/b. Give each its own abbreviation.',
    );
  });

  it('restores the default mapping by posting a null mapping', async () => {
    const fetch = stubFetch((path) =>
      Promise.resolve(Response.json(path === '/api/work-type-mapping' ? { mapping: null } : SETTINGS)),
    );
    render(<SettingsPage />);
    const section = await screen.findByRole('form', { name: 'Work types' });

    await userEvent.setup().click(within(section).getByRole('button', { name: 'Restore defaults' }));

    expect(fetch).toHaveBeenCalledWith(
      '/api/work-type-mapping',
      expect.objectContaining({ body: JSON.stringify({ mapping: null }) }),
    );
    expect(await within(section).findByRole('status')).toHaveTextContent('Saved');
  });

  it('saves the score-label mapping through its own route', async () => {
    const fetch = stubFetch((path) =>
      Promise.resolve(
        Response.json(path === '/api/score-label-mapping' ? { mapping: DEFAULT_SCORE_LABEL_MAPPING } : SETTINGS),
      ),
    );
    render(<SettingsPage />);
    const section = await screen.findByRole('form', { name: 'Score labels' });

    await userEvent.setup().click(within(section).getByRole('button', { name: 'Save' }));

    expect(fetch).toHaveBeenCalledWith(
      '/api/score-label-mapping',
      expect.objectContaining({ body: JSON.stringify({ mapping: DEFAULT_SCORE_LABEL_MAPPING }) }),
    );
    expect(await within(section).findByRole('status')).toHaveTextContent('Saved');
  });

  it('saves the collections through their own route, posting a missing default as null', async () => {
    const saved = { collections: [{ id: 'c1', name: 'Core', repos: ['w/top-right'] }], defaultCollectionId: null };
    const fetch = stubFetch((path) =>
      Promise.resolve(Response.json(path === '/api/collections' ? saved : { ...SETTINGS, ...saved })),
    );
    render(<SettingsPage />);
    const section = await screen.findByRole('form', { name: 'Collections' });

    await userEvent.setup().click(within(section).getByRole('button', { name: 'Save' }));

    expect(fetch).toHaveBeenCalledWith('/api/collections', expect.objectContaining({ body: JSON.stringify(saved) }));
    expect(await within(section).findByRole('status')).toHaveTextContent('Saved');
  });
});

// region | Helpers
/** Stubs the host so that `/api/repos` answers with `answer` and every later settings read with `edited`. */
function stubRepoEdits(answer: () => Response, edited: SettingsResponse) {
  let hasEdited = false;
  return stubFetch((path) => {
    if (path === '/api/repos') {
      hasEdited = true;
      return Promise.resolve(answer());
    }
    return Promise.resolve(Response.json(hasEdited ? edited : SETTINGS));
  });
}

function stubFetch(respond: (path: string) => Promise<Response>) {
  const fetch = vi.fn((input: string, _init?: RequestInit) => respond(input));
  vi.stubGlobal('fetch', fetch);
  return fetch;
}
// endregion | Helpers
