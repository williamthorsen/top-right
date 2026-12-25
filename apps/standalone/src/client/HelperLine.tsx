import type { ReactElement, ReactNode } from 'react';

/**
 * One line of secondary text beside a control, stating the consequence of its action; the control names it through
 * `aria-describedby` with `id`.
 */
export function HelperLine({ children, id }: { children: ReactNode; id: string }): ReactElement {
  return (
    <p className="host-helper" id={id}>
      {children}
    </p>
  );
}
