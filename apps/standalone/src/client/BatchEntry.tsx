import { type ReactElement, useId } from 'react';

import { Elapsed, formatChange, WarningIcon } from './agent-panel-parts.tsx';
import type { ItemDescription } from './AgentPanel.tsx';
import { HelperLine } from './HelperLine.tsx';
import { describeLabelRepair, LabelRepairButton } from './LabelRepairButton.tsx';
import type { AgentBatch, BatchOutcome, CommandedBatch } from './useAgentRun.ts';

/** Returns how the panel names an item, or undefined for an item that the page has not loaded. */
type DescribeItem = (itemKey: string) => ItemDescription | undefined;

/**
 * A batch of scores that the author commanded: its reason and its items with their changes and labels, then Apply
 * changes while the batch can be applied, its progress, or how many items it changed.
 */
export function BatchEntry({
  canApply,
  describeItem,
  entry,
  onApply,
  onReapply,
  onSelectItem,
}: {
  canApply: boolean;
  describeItem: DescribeItem;
  entry: AgentBatch;
  onApply: () => void;
  /** Creates the labels that a refused item lacked, then re-applies the item. */
  onReapply: (itemKey: string) => void;
  onSelectItem: (itemKey: string) => void;
}): ReactElement {
  const helperId = useId();
  const { batch, state, outcomes } = entry;
  const itemCount = batch.entries.length;
  const outcomeOf = new Map(outcomes.map((outcome) => [outcome.itemKey, outcome]));
  const writtenCount = outcomes.filter((outcome) => outcome.kind === 'written').length;
  return (
    <div className="host-agent-suggestions">
      <p className="host-agent-outcome">
        <span className="host-agent-badge">{itemCount}</span> {itemCount === 1 ? 'item to change' : 'items to change'}
      </p>
      <p className="host-agent-note">{batch.reason}</p>
      <ul className="host-agent-rows">
        {batch.entries.map(({ itemKey }) => {
          const outcome = outcomeOf.get(itemKey);
          return (
            <li key={itemKey}>
              <BatchRow batch={batch} describeItem={describeItem} itemKey={itemKey} onSelectItem={onSelectItem} />
              {outcome?.kind === 'refused' ? (
                <RefusalLine
                  failure={entry.reapplyFailures[itemKey]}
                  isReapplying={entry.reapplying.includes(itemKey)}
                  onReapply={() => onReapply(itemKey)}
                  outcome={outcome}
                />
              ) : null}
            </li>
          );
        })}
      </ul>
      {state === 'applying' && entry.appliedAt !== undefined ? (
        <div className="host-agent-progress">
          <span aria-hidden="true" className="host-agent-spinner" />
          <span role="status">Applying</span>
          <Elapsed startedAt={entry.appliedAt} />
        </div>
      ) : null}
      {state === 'pending' && canApply ? (
        <div className="host-agent-apply">
          <button aria-describedby={helperId} className="host-button" onClick={onApply} type="button">
            Apply changes
          </button>
          <HelperLine id={helperId}>
            {batch.labels === undefined
              ? 'Saves each change as a reviewed score.'
              : 'Saves each change as a reviewed score and updates the labels at GitHub.'}
          </HelperLine>
        </div>
      ) : null}
      {state === 'applied' ? (
        <p className="host-agent-note" role="status">
          Applied to {writtenCount} of {itemCount} {itemCount === 1 ? 'item' : 'items'} in {entry.seconds ?? 0} s
        </p>
      ) : null}
      {entry.failure === undefined ? null : (
        <p className="host-agent-failure" role="alert">
          <WarningIcon />
          {entry.failure}
        </p>
      )}
    </div>
  );
}

// region | Helpers
/** An item of a commanded batch, with its changes and its labels; selects its item. */
function BatchRow({
  batch,
  describeItem,
  itemKey,
  onSelectItem,
}: {
  batch: CommandedBatch;
  describeItem: DescribeItem;
  itemKey: string;
  onSelectItem: (itemKey: string) => void;
}): ReactElement {
  const item = describeItem(itemKey);
  const changes = batch.changes.filter((change) => change.itemKey === itemKey);
  const labels = batch.labels?.[itemKey];
  return (
    <button className="host-agent-row" onClick={() => onSelectItem(itemKey)} type="button">
      <span className="host-agent-row-head">
        <code className="host-agent-id">{item?.label ?? itemKey}</code>{' '}
        <span className="host-agent-row-title">{item?.title}</span>
      </span>{' '}
      <span>{changes.map(formatChange).join(', ')}</span>{' '}
      {labels && (labels.add.length > 0 || labels.remove.length > 0) ? (
        <span className="host-agent-note">{formatLabelChange(labels)}</span>
      ) : null}
    </button>
  );
}

/**
 * Why a batch item's write was refused, or why its re-apply failed, with the control that creates the labels that the
 * item lacked and re-applies it.
 */
function RefusalLine({
  failure,
  isReapplying,
  onReapply,
  outcome,
}: {
  failure: string | undefined;
  isReapplying: boolean;
  onReapply: () => void;
  outcome: Extract<BatchOutcome, { kind: 'refused' }>;
}): ReactElement {
  const helperId = useId();
  const { missingLabels } = outcome;
  return (
    <div className="host-agent-refusal">
      <p className="host-agent-failure">
        <WarningIcon />
        {failure ?? `Not applied: ${outcome.error}`}
      </p>
      {missingLabels === undefined ? null : (
        <div className="host-agent-apply">
          <LabelRepairButton describedBy={helperId} isRunning={isReapplying} onRun={onReapply} />
          <HelperLine id={helperId}>{describeLabelRepair(missingLabels)}</HelperLine>
        </div>
      )}
    </div>
  );
}

/** Returns the labels that a write adds and removes, such as `Adds urgency:high; removes urgency:low`. */
function formatLabelChange({ add, remove }: { add: readonly string[]; remove: readonly string[] }): string {
  const parts = [
    ...(add.length > 0 ? [`Adds ${add.join(', ')}`] : []),
    ...(remove.length > 0 ? [`${add.length > 0 ? 'removes' : 'Removes'} ${remove.join(', ')}`] : []),
  ];
  return parts.join('; ');
}

// endregion | Helpers
