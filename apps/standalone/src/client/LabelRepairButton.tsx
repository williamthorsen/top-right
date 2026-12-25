import type { ReactElement } from 'react';

import type { MissingLabels } from '#src/shared/write-requests.ts';

/** Returns the consequence of creating `missingLabels`, which the helper line beside the button states. */
export function describeLabelRepair({ repo }: MissingLabels): string {
  return `Creates the labels in ${repo} at GitHub.`;
}

/** The button that creates the labels that a refused write lacks and repeats the write, disabled while that runs. */
export function LabelRepairButton({
  describedBy,
  isRunning,
  onRun,
}: {
  describedBy: string;
  isRunning: boolean;
  onRun: () => void;
}): ReactElement {
  return (
    <button aria-describedby={describedBy} className="host-button" disabled={isRunning} onClick={onRun} type="button">
      Create labels and retry
    </button>
  );
}
