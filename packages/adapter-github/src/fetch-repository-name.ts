import { z } from 'zod';

import { GitHubAdapterError, GitHubNotFoundError, type GraphqlRequest } from './fetch-issues.ts';
import { describeErrors, sendRequest } from './graphql-helpers.ts';

const REPOSITORY_QUERY = `query RepositoryName($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) { nameWithOwner }
}`;

/**
 * Reads the canonical `owner/name` of `repo`, which GitHub matches case-insensitively. Rejects with a
 * `GitHubNotFoundError` when the repository does not exist or the token cannot read it.
 */
export async function fetchRepositoryName(request: GraphqlRequest, repo: string): Promise<string> {
  const [owner, name, extra] = repo.split('/', 3);
  if (!owner || !name || extra !== undefined) {
    throw new GitHubAdapterError(`${repo}: expected a repository as owner/name`);
  }
  const { data, errors } = await sendRequest(
    request,
    { key: repo, need: 'repository reads' },
    REPOSITORY_QUERY,
    { owner, name },
    z.object({ repository: z.object({ nameWithOwner: z.string().min(1) }).nullable() }),
  );
  const notFound = errors.some((error) => error.type === 'NOT_FOUND');
  if (errors.length > 0 && !notFound) {
    throw new GitHubAdapterError(`${repo}: GitHub refused the request: ${describeErrors(errors)}`);
  }
  if (!data?.repository) throw new GitHubNotFoundError(`${repo}: repository not found, or the token cannot read it`);
  return data.repository.nameWithOwner;
}
