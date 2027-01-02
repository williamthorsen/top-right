import type { ReactElement } from 'react';

import type { AgentFilter } from './agent-filter.ts';

/**
 * The repositories that a run asked the chart to show: how many it shows, the agent's reason, the repositories that it
 * hid, and Undo while the run's selection is still the chart's.
 */
export function FilterEntry({
  filter,
  isCurrent,
  nameRepo,
  onUndo,
}: {
  filter: AgentFilter;
  isCurrent: boolean;
  nameRepo: (repo: string) => string;
  onUndo: () => void;
}): ReactElement {
  return (
    <div className="host-agent-suggestions">
      <p className="host-agent-outcome">{describeShown(filter)}</p>
      <p className="host-agent-note">{filter.reason}</p>
      {filter.applied !== undefined && filter.hidden.length > 0 ? (
        <p className="host-agent-note">Hidden: {filter.hidden.map(nameRepo).join(', ')}</p>
      ) : null}
      {filter.isUndone ? (
        <p className="host-agent-note" role="status">
          Undone
        </p>
      ) : null}
      {isCurrent && !filter.isUndone ? (
        <div>
          <button className="host-button" onClick={onUndo} type="button">
            Undo
          </button>
        </div>
      ) : null}
    </div>
  );
}

// region | Helpers
/** Returns the entry's outcome line, such as `Showing 2 repositories`. */
function describeShown({ applied, isAll, shown }: AgentFilter): string {
  if (applied === undefined) return 'Already showing these repositories';
  if (isAll) return 'Showing all repositories';
  return shown.length === 1 ? 'Showing 1 repository' : `Showing ${shown.length} repositories`;
}
// endregion | Helpers
