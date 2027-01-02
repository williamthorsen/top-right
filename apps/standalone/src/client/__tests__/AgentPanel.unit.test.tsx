// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { createRef } from 'react';
import { describe, expect, it, vi } from 'vitest';

import type { AgentBatch } from '../agent-batch.ts';
import type { AgentFilter } from '../agent-filter.ts';
import { AGENT_STARTERS } from '../agent-starters.ts';
import { AgentPanel } from '../AgentPanel.tsx';
import { setUpAppEnvironment } from '../test-utils/app-environment.ts';
import type { AgentConversation, AgentRun } from '../useAgentRun.ts';

setUpAppEnvironment();

const ITEM_KEY = 'w/top-right#12';

const MISSING_LABELS_OUTCOME = {
  kind: 'refused' as const,
  itemKey: ITEM_KEY,
  error: 'w/r has no label "urgency:critical", "value:must-have"',
  missingLabels: { repo: 'w/r', labels: ['urgency:critical', 'value:must-have'] },
};

describe(AgentPanel, () => {
  it('shows one line while the conversation is empty, and starts a run from a starter', async () => {
    const user = userEvent.setup();
    const { conversation } = renderPanel([]);

    expect(screen.getByText('Ask about the backlog, or start from a suggestion above.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Suggest urgency changes' }));

    expect(conversation.start).toHaveBeenCalledWith(AGENT_STARTERS[0]?.prompt);
  });

  it('sends the instruction on Enter, starts a new line on Shift+Enter, and offers Send only with text', async () => {
    const user = userEvent.setup();
    const { conversation } = renderPanel([]);
    const field = screen.getByRole('textbox', { name: 'Instruction' });

    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
    await user.type(field, 'Score the bugs{Shift>}{Enter}{/Shift}first{Enter}');

    expect(conversation.start).toHaveBeenCalledWith('Score the bugs\nfirst');
    expect(field).toHaveValue('');
  });

  it('shows a run in progress with its activity and Cancel, and disables the starters', async () => {
    const user = userEvent.setup();
    const { conversation } = renderPanel([buildRun({ activity: 'Reading items' })], { isRunning: true });

    expect(screen.getByRole('status')).toHaveTextContent(/^Reading items$/);
    expect(screen.getByText(/^\d+ s$/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Suggest urgency changes' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(conversation.cancel).toHaveBeenCalled();
  });

  it.each([
    { outcome: 'empty', text: 'The agent finished without a result.' },
    { outcome: 'cancelled', text: 'Cancelled.' },
    { outcome: 'failed', text: 'Failed: The harness is not signed in' },
  ] as const)('reports a run that ended as $outcome', ({ outcome, text }) => {
    renderPanel([buildRun({ outcome, failure: outcome === 'failed' ? 'The harness is not signed in' : undefined })]);

    expect(screen.getByText(text)).toBeInTheDocument();
  });

  it('shows the agent’s answer', () => {
    renderPanel([buildRun({ outcome: 'answered', message: 'Two items look urgent.' })]);

    expect(screen.getByText('Two items look urgent.')).toBeInTheDocument();
  });

  it('lists each suggestion with its change and reason, selects its item, and discards the run', async () => {
    const user = userEvent.setup();
    const suggestion = {
      itemKey: ITEM_KEY,
      field: 'urgency' as const,
      from: 'medium',
      to: 'high',
      reason: 'Blocks it',
    };
    const { conversation, onSelectItem } = renderPanel([buildRun({ outcome: 'suggested', suggestions: [suggestion] })]);

    const row = screen.getByRole('button', { name: /T12 Score items/ });
    expect(row).toHaveTextContent('Medium → High urgency');
    expect(row).toHaveTextContent('Blocks it');
    await user.click(row);
    await user.click(screen.getByRole('button', { name: 'Discard' }));

    expect(onSelectItem).toHaveBeenCalledWith(ITEM_KEY);
    expect(conversation.discard).toHaveBeenCalledWith(1);
  });

  it('marks a discarded run instead of offering Discard', () => {
    const suggestion = { itemKey: ITEM_KEY, field: 'value' as const, to: 'must-have', reason: 'Core' };
    renderPanel([buildRun({ outcome: 'suggested', suggestions: [suggestion], isDiscarded: true })]);

    expect(screen.getByText('Discarded')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Discard' })).not.toBeInTheDocument();
  });

  it('lists a commanded batch with each change and label, and applies it once the run has ended', async () => {
    const user = userEvent.setup();
    const { conversation, onSelectItem } = renderPanel([buildRun({ outcome: 'proposed', batches: [buildBatch()] })]);

    const row = screen.getByRole('button', { name: /T12 Score items/ });
    expect(row).toHaveTextContent('Medium → Critical urgency');
    expect(row).toHaveTextContent('Adds urgency:critical; removes urgency:medium');
    expect(screen.getByText('Raise the children of #11')).toBeInTheDocument();
    const apply = screen.getByRole('button', { name: 'Apply changes' });
    expect(apply).toHaveAccessibleDescription(
      'Saves each change as a reviewed score and updates the labels at GitHub.',
    );
    await user.click(row);
    await user.click(apply);

    expect(onSelectItem).toHaveBeenCalledWith(ITEM_KEY);
    expect(conversation.apply).toHaveBeenCalledWith(1, 1);
  });

  it.each([{ outcome: undefined }, { outcome: 'cancelled' as const }, { outcome: 'failed' as const }])(
    'offers no Apply on a run whose outcome is $outcome',
    ({ outcome }) => {
      renderPanel([buildRun({ outcome, batches: [buildBatch()] })], { isRunning: outcome === undefined });

      expect(screen.queryByRole('button', { name: 'Apply changes' })).not.toBeInTheDocument();
    },
  );

  it('reports an applied batch’s count and each refused item’s reason', () => {
    renderPanel([
      buildRun({
        outcome: 'proposed',
        batches: [
          buildBatch({
            state: 'applied',
            seconds: 2,
            outcomes: [{ kind: 'refused', itemKey: ITEM_KEY, error: 'label urgency:critical does not exist' }],
          }),
        ],
      }),
    ]);

    expect(screen.getByRole('status')).toHaveTextContent('Applied to 0 of 1 item in 2 s');
    expect(screen.getByText('Not applied: label urgency:critical does not exist')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Apply changes' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Create labels and retry' })).not.toBeInTheDocument();
  });

  it('offers to create the labels that a refused item lacks, and re-applies that item', async () => {
    const user = userEvent.setup();
    const { conversation } = renderPanel([
      buildRun({
        outcome: 'proposed',
        batches: [buildBatch({ state: 'applied', outcomes: [MISSING_LABELS_OUTCOME] })],
      }),
    ]);

    expect(screen.getByText('Not applied: w/r has no label "urgency:critical", "value:must-have"')).toBeInTheDocument();
    const repair = screen.getByRole('button', { name: 'Create labels and retry' });
    expect(repair).toHaveAccessibleDescription('Creates the labels in w/r at GitHub.');

    await user.click(repair);

    expect(conversation.reapply).toHaveBeenCalledWith(1, 1, ITEM_KEY);
  });

  it('disables the control while the item is re-applied, and shows why a re-apply failed', () => {
    renderPanel([
      buildRun({
        outcome: 'proposed',
        batches: [
          buildBatch({ state: 'applied', outcomes: [MISSING_LABELS_OUTCOME], reapplying: [ITEM_KEY] }),
          buildBatch({
            batch: { ...buildBatch().batch, id: 2 },
            state: 'applied',
            outcomes: [MISSING_LABELS_OUTCOME],
            reapplyFailures: { [ITEM_KEY]: 'Labels not created: GitHub is down. Try again.' },
          }),
        ],
      }),
    ]);

    const [running, failed] = screen.getAllByRole('button', { name: 'Create labels and retry' });
    expect(running).toBeDisabled();
    expect(failed).toBeEnabled();
    expect(screen.getByText('Labels not created: GitHub is down. Try again.')).toBeInTheDocument();
  });

  it('keeps Apply after a failed attempt, with the failure', () => {
    renderPanel([buildRun({ outcome: 'proposed', batches: [buildBatch({ failure: 'Not applied: offline.' })] })]);

    expect(screen.getByRole('alert')).toHaveTextContent('Not applied: offline.');
    expect(screen.getByRole('button', { name: 'Apply changes' })).toBeEnabled();
  });

  it('names the repositories that a run shows and hides, and undoes the selection', async () => {
    const user = userEvent.setup();
    const { conversation } = renderPanel([buildRun({ outcome: 'filtered', filter: buildFilter() })]);

    expect(screen.getByText('Showing 1 repository')).toBeInTheDocument();
    expect(screen.getByText('Only the active repositories')).toBeInTheDocument();
    expect(screen.getByText('Hidden: other, quiet')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Undo' }));

    expect(conversation.undoFilter).toHaveBeenCalledWith(1);
  });

  it.each([
    { case: 'every repository', filter: { isAll: true }, line: 'Showing all repositories' },
    {
      case: 'what the chart already shows',
      filter: { applied: undefined },
      line: 'Already showing these repositories',
    },
  ])('names a selection of $case', ({ filter, line }: { filter: Partial<AgentFilter>; line: string }) => {
    renderPanel([buildRun({ outcome: 'filtered', filter: buildFilter(filter) })]);

    expect(screen.getByText(line)).toBeInTheDocument();
  });

  it('withdraws Undo once the selection is no longer the run’s, and marks an undone selection', () => {
    renderPanel(
      [
        buildRun({ id: 1, outcome: 'filtered', filter: buildFilter() }),
        buildRun({ id: 2, outcome: 'filtered', filter: buildFilter({ isUndone: true }) }),
      ],
      { isFilterCurrent: false },
    );

    expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Undone');
  });

  it('returns focus to the toggle on Escape', async () => {
    const user = userEvent.setup();
    renderPanel([]);
    await user.click(screen.getByRole('textbox', { name: 'Instruction' }));

    await user.keyboard('{Escape}');

    expect(screen.getByRole('button', { name: 'Agent' })).toHaveFocus();
  });
});

// region | Helpers
/** Returns a pending batch that raises item 12's urgency from medium to critical, with `overrides` applied. */
function buildBatch(overrides: Partial<AgentBatch> = {}): AgentBatch {
  return {
    batch: {
      type: 'commanded',
      id: 1,
      reason: 'Raise the children of #11',
      entries: [{ itemKey: ITEM_KEY, scores: { urgency: 'critical' } }],
      changes: [{ itemKey: ITEM_KEY, field: 'urgency', from: 'medium', to: 'critical' }],
      labels: { [ITEM_KEY]: { add: ['urgency:critical'], remove: ['urgency:medium'] } },
    },
    state: 'pending',
    appliedAt: undefined,
    seconds: undefined,
    outcomes: [],
    failure: undefined,
    reapplying: [],
    reapplyFailures: {},
    ...overrides,
  };
}

/** Returns a run of a prompt with `overrides` applied. */
function buildRun(overrides: Partial<AgentRun> = {}): AgentRun {
  return {
    id: 1,
    prompt: 'Score the backlog',
    at: '2026-11-08T09:00:00.000Z',
    startedAt: Date.now(),
    activity: undefined,
    message: '',
    suggestions: [],
    batches: [],
    filter: undefined,
    outcome: undefined,
    failure: undefined,
    isDiscarded: false,
    ...overrides,
  };
}

/** Returns a run's selection of the chart's repositories with `overrides` applied. */
function buildFilter(overrides: Partial<AgentFilter> = {}): AgentFilter {
  return {
    shown: ['w/top-right'],
    isAll: false,
    reason: 'Only the active repositories',
    hidden: ['w/other', 'w/quiet'],
    before: { collectionIds: new Set(), repos: new Set() },
    applied: { collectionIds: new Set(), repos: new Set(['w/top-right']) },
    isUndone: false,
    ...overrides,
  };
}

/** Renders the panel over `runs`, beside a stand-in for the header's toggle. */
function renderPanel(runs: AgentRun[], { isRunning = false, isFilterCurrent = true } = {}) {
  const conversation: AgentConversation = {
    runs,
    isRunning,
    start: vi.fn<AgentConversation['start']>(),
    cancel: vi.fn<AgentConversation['cancel']>(),
    discard: vi.fn<AgentConversation['discard']>(),
    apply: vi.fn<AgentConversation['apply']>(),
    reapply: vi.fn<AgentConversation['reapply']>(),
    undoFilter: vi.fn<AgentConversation['undoFilter']>(),
    isFilterCurrent: () => isFilterCurrent,
  };
  const onSelectItem = vi.fn<(itemKey: string) => void>();
  const toggleRef = createRef<HTMLButtonElement>();
  render(
    <>
      <button ref={toggleRef} type="button">
        Agent
      </button>
      <AgentPanel
        conversation={conversation}
        describeItem={(itemKey) => (itemKey === ITEM_KEY ? { label: 'T12', title: 'Score items' } : undefined)}
        nameRepo={(repo) => repo.slice(2)}
        onClose={() => {}}
        onSelectItem={onSelectItem}
        toggleRef={toggleRef}
      />
    </>,
  );
  return { conversation, onSelectItem };
}
// endregion | Helpers
