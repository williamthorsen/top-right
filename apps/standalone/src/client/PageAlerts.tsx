import { StatusIcon } from '@top-right/chart';
import { type AbbreviationClash, describeAbbreviationClash } from '@top-right/model';
import { type ReactElement, useId, useState } from 'react';

import { HelperLine } from './HelperLine.tsx';
import { describeLabelRepair, LabelRepairButton } from './LabelRepairButton.tsx';
import type { Failure, LabelRepair } from './request-failure.ts';

export interface PageAlertsProps {
  clashes: readonly AbbreviationClash[];
  /** The Settings page, where the author resolves a clash. */
  settingsHref: string;
  failure: Failure | undefined;
  onDismiss: () => void;
}

/** The chart page's alerts: a warning for each abbreviation clash, and the last failed request until it is dismissed. */
export function PageAlerts({ clashes, settingsHref, failure, onDismiss }: PageAlertsProps): ReactElement {
  const helperId = useId();
  const repair = failure?.repair;
  // A new repair, such as the one that a repeated refusal leaves, starts enabled.
  const [running, setRunning] = useState<LabelRepair>();
  return (
    <>
      {clashes.map((clash) => (
        <div className="host-alert host-alert-warning" key={clash.abbreviation} role="alert">
          <StatusIcon kind="warning" />
          <span className="host-alert-text">{describeAbbreviationClash(clash)}</span>
          <a href={settingsHref}>Settings</a>
        </div>
      ))}
      {failure === undefined ? null : (
        <div className="host-alert host-alert-failure" role="alert">
          <StatusIcon kind="danger" />
          <div className="host-alert-text">
            {failure.message}
            {repair === undefined ? null : (
              <HelperLine id={helperId}>{describeLabelRepair(repair.missingLabels)}</HelperLine>
            )}
          </div>
          {repair === undefined ? null : (
            <LabelRepairButton
              describedBy={helperId}
              isRunning={running === repair}
              onRun={() => {
                setRunning(repair);
                void repair.run().finally(() => setRunning((current) => (current === repair ? undefined : current)));
              }}
            />
          )}
          <button className="host-button" onClick={onDismiss} type="button">
            Dismiss
          </button>
        </div>
      )}
    </>
  );
}
