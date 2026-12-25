import { DEFAULT_SCORE_LABEL_MAPPING, listScoreLabels } from '@top-right/model';
import type { Store } from '@top-right/store';
import { describeError } from '@williamthorsen/toolbelt.errors';

import { createLabelsRequestSchema } from '#src/shared/write-requests.ts';

import { readRequest, sendJson } from './http-json.ts';
import type { RouteTable } from './route-table.ts';

export const LABELS_PATH = '/api/labels';

/** Creates each of `labels` that repository `repo` lacks, and resolves to the labels that it created. */
export type LabelCreator = (repo: string, labels: readonly string[]) => Promise<string[]>;

export interface LabelRoutesOptions {
  labelCreator: LabelCreator;
  /** Returns the configured repositories (`owner/name`), the only ones in which the route creates a label. */
  repos: () => readonly string[];
  store: Store;
  /** The user whose score-label mapping decides which labels the route creates. */
  userId: string;
}

/**
 * Returns the route that creates score labels in a configured repository, refusing any label that the user's
 * score-label mapping does not list, so that the host creates only a label that a score write needs.
 */
export function createLabelRoutes({ labelCreator, repos, store, userId }: LabelRoutesOptions): RouteTable {
  return {
    [LABELS_PATH]: {
      method: 'POST',
      handle: async (request, response) => {
        const body = await readRequest(request, response, createLabelsRequestSchema);
        if (!body) return;
        if (!repos().includes(body.repo)) {
          sendJson(response, 400, { error: `${body.repo} is not a configured repository.` });
          return;
        }
        const mapping = (await store.readUserState(userId)).scoreLabelMapping ?? DEFAULT_SCORE_LABEL_MAPPING;
        const mapped = new Map(listScoreLabels(mapping).map((label) => [label.toLowerCase(), label]));
        const unmapped = body.labels.filter((label) => !mapped.has(label.toLowerCase()));
        if (unmapped.length > 0) {
          const names = unmapped.map((label) => `"${label}"`).join(', ');
          sendJson(response, 400, { error: `The score-label mapping does not list ${names}.` });
          return;
        }
        // Create each label once, in the mapping's spelling.
        const labels = [...new Set(body.labels.map((label) => mapped.get(label.toLowerCase()) ?? label))];
        try {
          sendJson(response, 200, { repo: body.repo, created: await labelCreator(body.repo, labels) });
        } catch (error) {
          sendJson(response, 502, { error: describeError(error) });
        }
      },
    },
  };
}
