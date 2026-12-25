import { LEVEL_NAMES } from '@top-right/chart';
import { type ReactElement, useEffect, useState } from 'react';

import type { SuggestedChange } from './useAgentRun.ts';

const LEVEL_NAME_OF = new Map<unknown, string>(Object.entries(LEVEL_NAMES));

/** The seconds since `startedAt`, updated each second. */
export function Elapsed({ startedAt }: { startedAt: number }): ReactElement {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return <span className="host-agent-note">{Math.max(0, Math.round((now - startedAt) / 1000))} s</span>;
}

/** Returns the change as the author reads it, such as `High → Critical urgency`. */
export function formatChange({ field, from, to }: Pick<SuggestedChange, 'field' | 'from' | 'to'>): string {
  return `${formatScore(field, from)} → ${formatScore(field, to)} ${field}`;
}

/** The triangle that marks a failure. */
export function WarningIcon(): ReactElement {
  return (
    <svg aria-hidden="true" height="14" viewBox="0 0 16 16" width="14">
      <path d="M8 1 15 14H1Z" fill="none" stroke="currentColor" strokeLinejoin="round" strokeWidth="1.5" />
      <path d="M8 6v4M8 11.5v1" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  );
}

// region | Helpers
/** Returns a score as the pane names it: a level's name, a progress as a percentage, or an effort's points. */
function formatScore(field: SuggestedChange['field'], value: string | number | undefined): string {
  if (value === undefined) return 'Unscored';
  if (field === 'progress' && typeof value === 'number') return `${Math.round(value * 100)} %`;
  return LEVEL_NAME_OF.get(value) ?? String(value);
}

// endregion | Helpers
