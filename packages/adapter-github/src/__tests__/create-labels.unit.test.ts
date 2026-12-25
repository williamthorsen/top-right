import { describe, expect, it } from 'vitest';

import { createLabels } from '../create-labels.ts';
import { GitHubAdapterError, type GraphqlRequest } from '../fetch-issues.ts';

describe(createLabels, () => {
  it('creates each label that the repository lacks, in order, and skips the ones that it has', async () => {
    const github = createFakeRepository(['urgency:high', 'effort:13']);

    const created = await createLabels(github.request, 'owner/repo', ['value:must-have', 'urgency:high', 'effort:5']);

    expect(created).toEqual(['value:must-have', 'effort:5']);
    expect(github.creations).toEqual([
      { repositoryId: 'R_1', name: 'value:must-have', color: 'ededed' },
      { repositoryId: 'R_1', name: 'effort:5', color: 'ededed' },
    ]);
  });

  it('if the repository has every label, in any case, creates none', async () => {
    const github = createFakeRepository(['Urgency:High', 'effort:13']);

    expect(await createLabels(github.request, 'owner/repo', ['urgency:high', 'Effort:13'])).toEqual([]);
    expect(github.creations).toEqual([]);
  });

  it('if GitHub refuses a creation, rejects with its message and creates no later label', async () => {
    const github = createFakeRepository([], 'Resource not accessible by integration');

    const creation = createLabels(github.request, 'owner/repo', ['urgency:high', 'value:must-have']);

    await expect(creation).rejects.toThrow(GitHubAdapterError);
    await expect(creation).rejects.toThrow(/Resource not accessible/);
    expect(github.creations).toHaveLength(1);
  });

  it('if the repository is not found, rejects naming it', async () => {
    const request: GraphqlRequest = () => Promise.resolve({ data: { repository: null } });

    await expect(createLabels(request, 'owner/repo', ['urgency:high'])).rejects.toThrow(
      /owner\/repo: repository not found/,
    );
  });

  it('if the repository is not owner/name, rejects without a request', async () => {
    const request: GraphqlRequest = () => Promise.reject(new Error('unexpected request'));

    await expect(createLabels(request, 'repo', ['urgency:high'])).rejects.toThrow(
      /expected a repository as owner\/name/,
    );
  });
});

// region | Helpers
/**
 * Returns a fake GraphQL endpoint for repository `R_1`, which has `existing` labels, and the variables of each creation
 * that it receives; with `creationError`, every creation fails with that message.
 */
function createFakeRepository(existing: readonly string[], creationError?: string) {
  const creations: Array<Record<string, unknown>> = [];
  const request: GraphqlRequest = (query, variables) => {
    if (query.startsWith('query')) {
      const lookups = Object.fromEntries(
        Object.entries(variables)
          .filter(([key]) => key.startsWith('label'))
          .map(([key, text]) => {
            const query = typeof text === 'string' ? text.toLowerCase() : '';
            const nodes = existing
              .filter((name) => name.toLowerCase().includes(query))
              .map((name) => ({ id: `L_${name}`, name }));
            return [key, { nodes }];
          }),
      );
      return Promise.resolve({ data: { repository: { id: 'R_1', ...lookups } } });
    }
    creations.push(variables);
    if (creationError !== undefined) return Promise.resolve({ data: null, errors: [{ message: creationError }] });
    return Promise.resolve({ data: { createLabel: { label: { name: variables['name'] } } } });
  };
  return { creations, request };
}
// endregion | Helpers
