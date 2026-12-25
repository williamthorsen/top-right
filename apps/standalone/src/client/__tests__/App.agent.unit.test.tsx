// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import type { AgentEvent } from '#src/shared/agent-events.ts';
import type { ItemsResponse } from '#src/shared/items-response.ts';

import { App } from '../App.tsx';
import { setUpAppEnvironment } from '../test-utils/app-environment.ts';
import { AT, ITEM_KEY, ITEMS, REPO } from '../test-utils/app-fixtures.ts';
import { stubFetch } from '../test-utils/fetch-stub.ts';

setUpAppEnvironment();

const WITH_AGENT: ItemsResponse = { ...ITEMS, agent: true };
const RUN_AT = '2026-11-08T11:00:00.000Z';
const SUGGESTED_SCORES = {
  [ITEM_KEY]: {
    urgency: {
      score: 'critical' as const,
      by: 'agent' as const,
      at: RUN_AT,
      previous: 'medium' as const,
      reason: 'Blocks the release',
    },
  },
};
const SUGGESTED_RUN: AgentEvent[] = [
  { type: 'started', at: RUN_AT },
  { type: 'activity', text: 'Recording suggestions' },
  {
    type: 'suggested',
    changes: [{ itemKey: ITEM_KEY, field: 'urgency', from: 'medium', to: 'critical', reason: 'Blocks the release' }],
    scores: SUGGESTED_SCORES,
  },
  { type: 'ended', outcome: 'suggested' },
];

const OTHER_REPO = 'williamthorsen/toolbelt';
const OTHER_ITEM = {
  ...ITEMS.items[0],
  repo: OTHER_REPO,
  number: 3,
  title: 'Share the helpers',
  url: `https://github.com/${OTHER_REPO}/issues/3`,
  createdAt: '2026-11-01T09:00:00Z',
  updatedAt: '2026-11-01T09:00:00Z',
  state: 'open' as const,
  labels: [],
  relations: [],
};
const WITH_TWO_REPOS: ItemsResponse = {
  ...WITH_AGENT,
  items: [...ITEMS.items, OTHER_ITEM],
  abbreviations: { [REPO]: 'T', [OTHER_REPO]: 'B' },
  reads: { [REPO]: { readAt: AT, isStale: false }, [OTHER_REPO]: { readAt: AT, isStale: false } },
};
const FILTERED_RUN: AgentEvent[] = [
  { type: 'started', at: RUN_AT },
  { type: 'filtered', repos: [REPO], reason: 'Only top-right has new issues' },
  { type: 'ended', outcome: 'filtered' },
];

const COMMANDED_RUN: AgentEvent[] = [
  { type: 'started', at: RUN_AT },
  {
    type: 'commanded',
    id: 1,
    reason: 'Raise #12 to critical',
    entries: [{ itemKey: ITEM_KEY, scores: { urgency: 'critical' } }],
    changes: [{ itemKey: ITEM_KEY, field: 'urgency', from: 'medium', to: 'critical' }],
    labels: { [ITEM_KEY]: { add: ['urgency:critical'], remove: [] } },
  },
  { type: 'ended', outcome: 'proposed' },
];

describe('the agent in the app', () => {
  it('offers no toggle when the host runs no agent', async () => {
    stubFetch(() => Promise.resolve(Response.json(ITEMS)));
    render(<App />);
    await screen.findByRole('button', { name: /^T\.12:/ });

    expect(screen.queryByRole('button', { name: 'Agent' })).not.toBeInTheDocument();
  });

  it('opens and closes the panel through the toggle, which reports its state', async () => {
    const user = userEvent.setup();
    stubFetch(() => Promise.resolve(Response.json(WITH_AGENT)));
    render(<App />);
    const toggle = await screen.findByRole('button', { name: 'Agent' });

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('textbox', { name: 'Instruction' })).toHaveFocus();
    await user.click(toggle);

    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('complementary', { name: 'Agent' })).not.toBeInTheDocument();
  });

  it('returns focus to the toggle when Close closes the panel', async () => {
    const user = userEvent.setup();
    stubFetch(() => Promise.resolve(Response.json(WITH_AGENT)));
    render(<App />);
    const toggle = await screen.findByRole('button', { name: 'Agent' });
    await user.click(toggle);

    await user.click(screen.getByRole('button', { name: 'Close' }));

    expect(toggle).toHaveFocus();
    expect(screen.queryByRole('complementary', { name: 'Agent' })).not.toBeInTheDocument();
  });

  it('runs a starter, shows the suggestion on the chart with its reason, and selects its item from the row', async () => {
    const user = userEvent.setup();
    stubFetch((path) =>
      Promise.resolve(path === '/api/agent/run' ? streamEvents(SUGGESTED_RUN) : Response.json(WITH_AGENT)),
    );
    render(<App />);
    await user.click(await screen.findByRole('button', { name: 'Agent' }));

    await user.click(screen.getByRole('button', { name: 'Score the unscored items' }));
    await user.click(await screen.findByRole('button', { name: /Medium → Critical urgency/ }));

    expect(screen.getByText(/item suggested/)).toHaveTextContent('1 item suggested');
    expect(screen.getByRole('complementary', { name: 'Item detail' })).toHaveTextContent('Blocks the release');
  });

  it('discards a run’s suggestions and applies the scores that the host answers', async () => {
    const user = userEvent.setup();
    stubFetch((path) => {
      if (path === '/api/agent/run') return Promise.resolve(streamEvents(SUGGESTED_RUN));
      if (path === '/api/agent/discard') return Promise.resolve(Response.json({ scores: { [ITEM_KEY]: {} } }));
      return Promise.resolve(Response.json(WITH_AGENT));
    });
    render(<App />);
    await user.click(await screen.findByRole('button', { name: 'Agent' }));
    await user.click(screen.getByRole('button', { name: 'Suggest urgency changes' }));

    await user.click(await screen.findByRole('button', { name: 'Discard' }));

    expect(await screen.findByText('Discarded')).toBeInTheDocument();
    expect(readPostedBody('/api/agent/discard')).toStrictEqual({ at: RUN_AT });
  });

  it('applies a commanded batch and shows each item’s written labels on the chart', async () => {
    const user = userEvent.setup();
    stubFetch((path) => {
      if (path === '/api/agent/run') return Promise.resolve(streamEvents(COMMANDED_RUN));
      if (path === '/api/scores/batch') {
        return Promise.resolve(
          Response.json({
            outcomes: [{ kind: 'written', itemKey: ITEM_KEY, scores: {}, labels: ['feature', 'urgency:critical'] }],
          }),
        );
      }
      return Promise.resolve(Response.json(WITH_AGENT));
    });
    render(<App />);
    await user.click(await screen.findByRole('button', { name: 'Agent' }));
    await user.click(screen.getByRole('button', { name: 'Suggest urgency changes' }));

    await user.click(await screen.findByRole('button', { name: 'Apply changes' }));

    expect(await screen.findByText(/^Applied to 1 of 1 item/)).toBeInTheDocument();
    expect(readPostedBody('/api/scores/batch')).toStrictEqual({
      entries: [{ itemKey: ITEM_KEY, scores: { urgency: 'critical' } }],
    });
    await user.click(screen.getByRole('button', { name: /Medium → Critical urgency/ }));
    const urgency = screen.getByRole('radiogroup', { name: 'Urgency' });
    expect(within(urgency).getByRole('radio', { name: 'Critical' })).toBeChecked();
  });

  it('creates the labels that a refused item lacks and re-applies that item alone', async () => {
    const user = userEvent.setup();
    const missing = ['urgency:critical', 'value:must-have'];
    let batches = 0;
    stubFetch((path) => {
      if (path === '/api/agent/run') return Promise.resolve(streamEvents(COMMANDED_RUN));
      if (path === '/api/labels') return Promise.resolve(Response.json({ repo: REPO, created: missing }));
      if (path === '/api/scores/batch') {
        const outcome =
          batches++ === 0
            ? {
                kind: 'refused',
                itemKey: ITEM_KEY,
                error: `${REPO} has no label "urgency:critical", "value:must-have"`,
                missingLabels: { repo: REPO, labels: missing },
              }
            : { kind: 'written', itemKey: ITEM_KEY, scores: {}, labels: ['feature', 'urgency:critical'] };
        return Promise.resolve(Response.json({ outcomes: [outcome] }));
      }
      return Promise.resolve(Response.json(WITH_AGENT));
    });
    render(<App />);
    await user.click(await screen.findByRole('button', { name: 'Agent' }));
    await user.click(screen.getByRole('button', { name: 'Suggest urgency changes' }));
    await user.click(await screen.findByRole('button', { name: 'Apply changes' }));
    expect(await screen.findByText(/^Applied to 0 of 1 item/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Create labels and retry' }));

    expect(await screen.findByText(/^Applied to 1 of 1 item/)).toBeInTheDocument();
    expect(readPostedBody('/api/labels')).toStrictEqual({ repo: REPO, labels: missing });
    expect(readLastPostedBody('/api/scores/batch')).toStrictEqual({
      entries: [{ itemKey: ITEM_KEY, scores: { urgency: 'critical' } }],
    });
    expect(screen.queryByRole('button', { name: 'Create labels and retry' })).not.toBeInTheDocument();
    expect(screen.queryByText(/^Not applied/)).not.toBeInTheDocument();
  });

  it('keeps the control and says so when the labels are not created', async () => {
    const user = userEvent.setup();
    stubFetch((path) => {
      if (path === '/api/agent/run') return Promise.resolve(streamEvents(COMMANDED_RUN));
      if (path === '/api/labels') return Promise.resolve(Response.json({ error: 'GitHub is down' }, { status: 502 }));
      if (path === '/api/scores/batch') {
        return Promise.resolve(
          Response.json({
            outcomes: [
              {
                kind: 'refused',
                itemKey: ITEM_KEY,
                error: `${REPO} has no label "urgency:critical"`,
                missingLabels: { repo: REPO, labels: ['urgency:critical'] },
              },
            ],
          }),
        );
      }
      return Promise.resolve(Response.json(WITH_AGENT));
    });
    render(<App />);
    await user.click(await screen.findByRole('button', { name: 'Agent' }));
    await user.click(screen.getByRole('button', { name: 'Suggest urgency changes' }));
    await user.click(await screen.findByRole('button', { name: 'Apply changes' }));

    await user.click(await screen.findByRole('button', { name: 'Create labels and retry' }));

    expect(await screen.findByText('Labels not created: GitHub is down. Try again.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create labels and retry' })).toBeEnabled();
    expect(vi.mocked(fetch).mock.calls.filter(([input]) => input === '/api/scores/batch')).toHaveLength(1);
  });

  it('reports a batch that the host refuses and keeps offering Apply', async () => {
    const user = userEvent.setup();
    stubFetch((path) => {
      if (path === '/api/agent/run') return Promise.resolve(streamEvents(COMMANDED_RUN));
      if (path === '/api/scores/batch') {
        return Promise.resolve(Response.json({ error: 'an item appears more than once' }, { status: 400 }));
      }
      return Promise.resolve(Response.json(WITH_AGENT));
    });
    render(<App />);
    await user.click(await screen.findByRole('button', { name: 'Agent' }));
    await user.click(screen.getByRole('button', { name: 'Suggest urgency changes' }));

    await user.click(await screen.findByRole('button', { name: 'Apply changes' }));

    expect(
      await screen.findByText(/^Not applied: an item appears more than once\. Nothing changed\./),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Apply changes' })).toBeEnabled();
  });

  it('cancels the run in progress and applies the scores that the host restored', async () => {
    const user = userEvent.setup();
    const { promise: afterCancel, resolve: endRun } = Promise.withResolvers<readonly AgentEvent[]>();
    stubFetch((path) => {
      if (path === '/api/agent/run') return Promise.resolve(streamEvents(SUGGESTED_RUN.slice(0, -1), afterCancel));
      if (path === '/api/agent/cancel') {
        endRun([
          { type: 'discarded', scores: { [ITEM_KEY]: ITEMS.scores[ITEM_KEY] ?? {} } },
          { type: 'ended', outcome: 'cancelled' },
        ]);
        return Promise.resolve(new Response(null, { status: 204 }));
      }
      return Promise.resolve(Response.json(WITH_AGENT));
    });
    render(<App />);
    await user.click(await screen.findByRole('button', { name: 'Agent' }));
    await user.click(screen.getByRole('button', { name: 'Suggest urgency changes' }));
    await user.click(await screen.findByRole('button', { name: /Medium → Critical urgency/ }));
    const pane = screen.getByRole('complementary', { name: 'Item detail' });
    expect(pane).toHaveTextContent('Blocks the release');

    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(await screen.findByText('Cancelled.')).toBeInTheDocument();
    expect(pane).not.toHaveTextContent('Blocks the release');
  });

  it('shows the repositories that the agent chose, names what it hid, and undoes the selection', async () => {
    const user = userEvent.setup();
    stubTwoRepos(() => streamEvents(FILTERED_RUN));
    render(<App />);
    await user.click(await screen.findByRole('button', { name: 'Agent' }));

    await user.click(screen.getByRole('button', { name: 'Score the unscored items' }));

    expect(await screen.findByText('Showing 1 repository')).toBeInTheDocument();
    expect(screen.getByText(/^Hidden:/)).toHaveTextContent('Hidden: toolbelt (B)');
    expect(screen.getByRole('button', { name: 'Repos: top-right' })).toBeInTheDocument();
    expect(readPostedBody('/api/agent/run')).toStrictEqual({ prompt: expect.any(String) });

    await user.click(screen.getByRole('button', { name: 'Undo' }));

    expect(screen.getByRole('button', { name: 'Repos: All repos' })).toBeInTheDocument();
    expect(screen.getByText('Undone')).toBeInTheDocument();
  });

  it('withdraws Undo once the author changes the selection, and sends the shown repositories with a prompt', async () => {
    const user = userEvent.setup();
    stubTwoRepos(() => streamEvents(FILTERED_RUN));
    render(<App />);
    await user.click(await screen.findByRole('button', { name: 'Agent' }));
    await user.click(screen.getByRole('button', { name: 'Score the unscored items' }));
    await screen.findByText('Showing 1 repository');

    await user.click(screen.getByRole('button', { name: 'Repos: top-right' }));
    await user.click(screen.getByRole('menuitemcheckbox', { name: /toolbelt/ }));
    await user.keyboard('{Escape}');

    expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Score the unscored items' }));
    expect(readLastPostedBody('/api/agent/run')).toMatchObject({ shownRepos: [REPO, OTHER_REPO] });
  });

  it('restores the earlier selection when a run that changed it is cancelled', async () => {
    const user = userEvent.setup();
    const { promise: afterCancel, resolve: endRun } = Promise.withResolvers<readonly AgentEvent[]>();
    stubTwoRepos(
      () => streamEvents(FILTERED_RUN.slice(0, -1), afterCancel),
      () => endRun([{ type: 'ended', outcome: 'cancelled' }]),
    );
    render(<App />);
    await user.click(await screen.findByRole('button', { name: 'Agent' }));
    await user.click(screen.getByRole('button', { name: 'Score the unscored items' }));
    expect(await screen.findByRole('button', { name: 'Repos: top-right' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(await screen.findByText('Cancelled.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Repos: All repos' })).toBeInTheDocument();
  });

  it.each([
    {
      name: 'a stream that closes without an outcome',
      respond: () => streamEvents(FILTERED_RUN.slice(0, -1)),
      failure: /the host did not respond/,
    },
    {
      name: 'a failure that arrives in the same read as the selection',
      respond: () =>
        new Response(
          [...FILTERED_RUN.slice(0, -1), { type: 'ended', outcome: 'failed' }]
            .map((event) => `${JSON.stringify(event)}\n`)
            .join(''),
        ),
      failure: /failed/i,
    },
  ])('restores the earlier selection after $name', async ({ respond, failure }) => {
    const user = userEvent.setup();
    stubTwoRepos(respond);
    render(<App />);
    await user.click(await screen.findByRole('button', { name: 'Agent' }));

    await user.click(screen.getByRole('button', { name: 'Score the unscored items' }));

    expect(await screen.findByText(failure)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Repos: All repos' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
  });

  it('reports a run that the host refuses', async () => {
    const user = userEvent.setup();
    stubFetch((path) =>
      Promise.resolve(
        path === '/api/agent/run'
          ? Response.json({ error: 'Another run is in progress.' }, { status: 409 })
          : Response.json(WITH_AGENT),
      ),
    );
    render(<App />);
    await user.click(await screen.findByRole('button', { name: 'Agent' }));

    await user.click(screen.getByRole('button', { name: 'Suggest urgency changes' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Failed: Another run is in progress.');
  });

  it('fails a run whose stream closes before it ends', async () => {
    const user = userEvent.setup();
    stubFetch((path) =>
      Promise.resolve(
        path === '/api/agent/run' ? streamEvents([{ type: 'started', at: RUN_AT }]) : Response.json(WITH_AGENT),
      ),
    );
    render(<App />);
    await user.click(await screen.findByRole('button', { name: 'Agent' }));

    await user.click(screen.getByRole('button', { name: 'Suggest urgency changes' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Failed: the host did not respond');
  });

  it('reports a discard that the host refuses and keeps offering Discard', async () => {
    const user = userEvent.setup();
    stubFetch((path) => {
      if (path === '/api/agent/run') return Promise.resolve(streamEvents(SUGGESTED_RUN));
      if (path === '/api/agent/discard') {
        return Promise.resolve(Response.json({ error: 'A run is in progress.' }, { status: 409 }));
      }
      return Promise.resolve(Response.json(WITH_AGENT));
    });
    render(<App />);
    await user.click(await screen.findByRole('button', { name: 'Agent' }));
    await user.click(screen.getByRole('button', { name: 'Suggest urgency changes' }));

    await user.click(await screen.findByRole('button', { name: 'Discard' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Not discarded: A run is in progress.');
    expect(screen.getByRole('button', { name: 'Discard' })).toBeInTheDocument();
  });
});

// region | Helpers
/** Returns the body that the page last posted to `path`, parsed as JSON. */
function readLastPostedBody(path: string): unknown {
  const call = vi.mocked(fetch).mock.calls.findLast(([input]) => input === path);
  return typeof call?.[1]?.body === 'string' ? JSON.parse(call[1].body) : undefined;
}

/** Returns the body that the page posted to `path`, parsed as JSON. */
function readPostedBody(path: string): unknown {
  const call = vi.mocked(fetch).mock.calls.find(([input]) => input === path);
  return typeof call?.[1]?.body === 'string' ? JSON.parse(call[1].body) : undefined;
}

/**
 * Returns a response that streams `events` as NDJSON and, when `held` is given, stays open until it settles and then
 * streams the events that it resolves to.
 */
function streamEvents(events: readonly AgentEvent[], held?: Promise<readonly AgentEvent[]>): Response {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream({
      async start(controller) {
        for (const event of events) controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
        const heldEvents = held ? await held : [];
        for (const event of heldEvents) controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
        controller.close();
      },
    }),
    { headers: { 'content-type': 'application/x-ndjson' } },
  );
}

/** Stubs a host of two repositories that runs the agent with `run` and calls `onCancel` on a cancellation. */
function stubTwoRepos(run: () => Response, onCancel?: () => void): void {
  stubFetch((path) => {
    if (path === '/api/agent/run') return Promise.resolve(run());
    if (path === '/api/agent/cancel') {
      onCancel?.();
      return Promise.resolve(new Response(null, { status: 204 }));
    }
    return Promise.resolve(Response.json(WITH_TWO_REPOS));
  });
}
// endregion | Helpers
