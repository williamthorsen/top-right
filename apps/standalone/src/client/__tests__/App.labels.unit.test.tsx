// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { App } from '../App.tsx';
import { setUpAppEnvironment } from '../test-utils/app-environment.ts';
import { AT, ITEM_KEY, ITEMS, REPO } from '../test-utils/app-fixtures.ts';
import { stubFetch } from '../test-utils/fetch-stub.ts';

setUpAppEnvironment();

const MISSING = ['urgency:critical', 'value:must-have'];
const REFUSAL = {
  error: `${REPO} has no label "urgency:critical", "value:must-have"`,
  missingLabels: { repo: REPO, labels: MISSING },
};
const WRITTEN = { itemKey: ITEM_KEY, scores: {}, labels: ['feature', 'urgency:critical'] };

describe(App, () => {
  it('if a write is refused for missing labels, names them and creates them before repeating the write', async () => {
    const user = userEvent.setup();
    let writes = 0;
    stubFetch((path) => {
      if (path === '/api/scores') {
        return Promise.resolve(writes++ === 0 ? Response.json(REFUSAL, { status: 502 }) : Response.json(WRITTEN));
      }
      if (path === '/api/labels') return Promise.resolve(Response.json({ repo: REPO, created: MISSING }));
      return Promise.resolve(Response.json(ITEMS));
    });
    render(<App />);

    await selectItem(user);
    await user.click(within(getGroup('Urgency')).getByRole('radio', { name: 'Critical' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(
      `Score not saved: ${REPO} has no label "urgency:critical", "value:must-have".Creates the labels in ${REPO} at GitHub.`,
    );
    const repair = within(alert).getByRole('button', { name: 'Create labels and retry' });
    expect(repair).toHaveAccessibleDescription(`Creates the labels in ${REPO} at GitHub.`);

    await user.click(repair);

    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect(readPostedBodies('/api/labels')).toStrictEqual([{ repo: REPO, labels: MISSING }]);
    expect(readPostedBodies('/api/scores')).toHaveLength(2);
    expect(within(getGroup('Urgency')).getByRole('radio', { name: 'Critical' })).toBeChecked();
  });

  it('if the labels are not created, says so, keeps the control, and does not repeat the write', async () => {
    const user = userEvent.setup();
    stubFetch((path) => {
      if (path === '/api/scores') return Promise.resolve(Response.json(REFUSAL, { status: 502 }));
      if (path === '/api/labels') return Promise.resolve(Response.json({ error: 'GitHub is down' }, { status: 502 }));
      return Promise.resolve(Response.json(ITEMS));
    });
    render(<App />);

    await selectItem(user);
    await user.click(within(getGroup('Urgency')).getByRole('radio', { name: 'Critical' }));
    await user.click(await screen.findByRole('button', { name: 'Create labels and retry' }));

    expect(await screen.findByText(/^Labels not created: GitHub is down\. Try again\./)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create labels and retry' })).toBeEnabled();
    expect(readPostedBodies('/api/scores')).toHaveLength(1);
    expect(within(getGroup('Urgency')).getByRole('radio', { name: 'Medium' })).toBeChecked();
  });

  it('if Keep is refused for missing labels, repeats the Keep once the labels exist', async () => {
    const user = userEvent.setup();
    const agentScored = {
      ...ITEMS,
      scores: { [ITEM_KEY]: { urgency: { score: 'critical' as const, by: 'agent' as const, at: AT } } },
    };
    let keeps = 0;
    stubFetch((path) => {
      if (path === '/api/keep') {
        return Promise.resolve(keeps++ === 0 ? Response.json(REFUSAL, { status: 502 }) : Response.json(WRITTEN));
      }
      if (path === '/api/labels') return Promise.resolve(Response.json({ repo: REPO, created: MISSING }));
      return Promise.resolve(Response.json(agentScored));
    });
    render(<App />);

    await selectItem(user);
    await user.click(screen.getByRole('button', { name: /^Keep/ }));
    await user.click(await screen.findByRole('button', { name: 'Create labels and retry' }));

    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect(readPostedBodies('/api/keep')).toStrictEqual([{ itemKey: ITEM_KEY }, { itemKey: ITEM_KEY }]);
  });

  it('offers no label control for a refusal with another cause', async () => {
    const user = userEvent.setup();
    stubFetch((path) =>
      Promise.resolve(
        path === '/api/scores' ? Response.json({ error: 'disk full' }, { status: 500 }) : Response.json(ITEMS),
      ),
    );
    render(<App />);

    await selectItem(user);
    await user.click(within(getGroup('Urgency')).getByRole('radio', { name: 'Critical' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Score not saved: disk full. Try again.');
    expect(screen.queryByRole('button', { name: 'Create labels and retry' })).not.toBeInTheDocument();
  });
});

// region | Helpers
function getGroup(name: string): HTMLElement {
  return screen.getByRole('radiogroup', { name });
}

/** Returns the parsed body of each POST to `path`, in the order in which the page sent them. */
function readPostedBodies(path: string): unknown[] {
  return vi
    .mocked(fetch)
    .mock.calls.filter(([input]) => input === path)
    .map(([, init]) => {
      const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      return body;
    });
}

async function selectItem(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await user.click(await screen.findByRole('button', { name: /^T\.12:/ }));
}
// endregion | Helpers
