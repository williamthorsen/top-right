import { type ReactElement, useState } from 'react';

import type { LabelRepair } from './request-failure.ts';

/** Returns the consequence of a label repair, which the helper line beside its button states. */
export function describeLabelRepair(repair: LabelRepair): string {
  return `Creates the labels in ${repair.missingLabels.repo} at GitHub.`;
}

/** The button that creates the labels that a refused write lacks and repeats the write, disabled while it runs. */
export function LabelRepairButton({ describedBy, repair }: { describedBy: string; repair: LabelRepair }): ReactElement {
  // A new repair, such as the one that a failed creation leaves, starts enabled.
  const [running, setRunning] = useState<LabelRepair>();
  const isRunning = running === repair;
  return (
    <button
      aria-describedby={describedBy}
      className="host-button"
      disabled={isRunning}
      onClick={() => {
        setRunning(repair);
        void repair.run().finally(() => setRunning((current) => (current === repair ? undefined : current)));
      }}
      type="button"
    >
      Create labels and retry
    </button>
  );
}
