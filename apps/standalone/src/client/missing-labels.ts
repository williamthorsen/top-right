import { z } from 'zod';

import { createLabelsResponseSchema, type MissingLabels, missingLabelsSchema } from '#src/shared/write-requests.ts';

import { HostResponseError, postJson } from './host-requests.ts';

/** Creates the labels that a refused write needed in its repository, through the host's `/api/labels`. */
export async function createMissingLabels({ repo, labels }: MissingLabels): Promise<void> {
  await postJson('/api/labels', { repo, labels }, createLabelsResponseSchema);
}

/** Returns the labels that the host refused a write for, or undefined when the failure has another cause. */
export function readMissingLabels(error: unknown): MissingLabels | undefined {
  if (!(error instanceof HostResponseError)) return undefined;
  const parsed = refusalSchema.safeParse(error.body);
  return parsed.success ? parsed.data.missingLabels : undefined;
}

// region | Helpers
const refusalSchema = z.object({ missingLabels: missingLabelsSchema });
// endregion | Helpers
