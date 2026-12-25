import { describe, expect, it } from 'vitest';

import { GitHubAdapterError, GitHubNotFoundError, GitHubScopeError, type GraphqlRequest } from '../fetch-issues.ts';
import { fetchRepositoryName } from '../fetch-repository-name.ts';

describe(fetchRepositoryName, () => {
  it('returns the canonical name that GitHub reports', async () => {
    const requests: Array<Record<string, unknown>> = [];
    const request: GraphqlRequest = (_query, variables) => {
      requests.push(variables);
      return Promise.resolve({ data: { repository: { nameWithOwner: 'WilliamThorsen/Top-Right' } } });
    };

    expect(await fetchRepositoryName(request, 'williamthorsen/top-right')).toBe('WilliamThorsen/Top-Right');
    expect(requests).toEqual([{ owner: 'williamthorsen', name: 'top-right' }]);
  });

  it('if GitHub cannot resolve the repository, rejects with a not-found error naming it', async () => {
    const request: GraphqlRequest = () =>
      Promise.resolve({
        data: { repository: null },
        errors: [{ type: 'NOT_FOUND', message: "Could not resolve to a Repository with the name 'owner/missing'." }],
      });

    const read = fetchRepositoryName(request, 'owner/missing');

    await expect(read).rejects.toThrow(GitHubNotFoundError);
    await expect(read).rejects.toThrow(/owner\/missing: repository not found/);
  });

  it('if the token lacks a scope, rejects with a scope error', async () => {
    const request: GraphqlRequest = () =>
      Promise.resolve({ data: null, errors: [{ type: 'INSUFFICIENT_SCOPES', message: 'Your token lacks a scope.' }] });

    await expect(fetchRepositoryName(request, 'owner/repo')).rejects.toThrow(GitHubScopeError);
  });

  it('if GitHub reports another error, rejects with its message', async () => {
    const request: GraphqlRequest = () =>
      Promise.resolve({ data: null, errors: [{ message: 'Something went wrong' }] });

    const read = fetchRepositoryName(request, 'owner/repo');

    await expect(read).rejects.toThrow(GitHubAdapterError);
    await expect(read).rejects.not.toThrow(GitHubNotFoundError);
    await expect(read).rejects.toThrow(/Something went wrong/);
  });

  it('if the repository is not owner/name, rejects without a request', async () => {
    const request: GraphqlRequest = () => Promise.reject(new Error('unexpected request'));

    await expect(fetchRepositoryName(request, 'repo')).rejects.toThrow(/expected a repository as owner\/name/);
  });
});
