import type { MissingLabels } from '#src/shared/write-requests.ts';

/** The last failed request that the page's alert reports: a read of repositories' issues, or a write of an item. */
export interface Failure {
  kind: 'read' | 'write';
  message: string;
  /** For a write refused because its repository lacks labels, creates them and repeats the write. */
  repair?: LabelRepair | undefined;
}

/** The labels that a refused write lacks, with the action that creates them and repeats the write. */
export interface LabelRepair {
  missingLabels: MissingLabels;
  run: () => Promise<void>;
}

/** Returns the updater that drops a failure of `kind`, which the next success of that kind answers. */
export function clearFailureOf(kind: Failure['kind']): (current: Failure | undefined) => Failure | undefined {
  return (current) => (current?.kind === kind ? undefined : current);
}
