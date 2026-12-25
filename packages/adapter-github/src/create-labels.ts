import { z } from 'zod';

import { GitHubAdapterError, type GraphqlRequest } from './fetch-issues.ts';
import { buildLabelLookups, readLabelLookups, type RequestSubject, sendStrictRequest } from './graphql-helpers.ts';

/** The colour of a label that the adapter creates, GitHub's neutral grey. */
const LABEL_COLOR = 'ededed';

const CREATE_MUTATION = `mutation CreateLabel($repositoryId: ID!, $name: String!, $color: String!) {
  createLabel(input: { repositoryId: $repositoryId, name: $name, color: $color }) { label { name } }
}`;

/**
 * Creates each of `labels` that `repo` (`owner/name`) lacks, in order, and resolves to the names that it created; a
 * label that the repository already has is skipped. Creation stops at the first failure, so that a later call creates
 * only what is still missing.
 */
export async function createLabels(
  request: GraphqlRequest,
  repo: string,
  labels: readonly string[],
): Promise<string[]> {
  const [owner, name, extra] = repo.split('/', 3);
  if (!owner || !name || extra !== undefined) {
    throw new GitHubAdapterError(`${repo}: expected a repository as owner/name`);
  }
  const subject: RequestSubject = { key: repo, need: 'label writes' };
  const lookups = buildLabelLookups(labels);
  const data = await sendStrictRequest(
    request,
    subject,
    `query RepositoryLabels($owner: String!, $name: String!${lookups.declarations}) {
  repository(owner: $owner, name: $name) {
    id
    ${lookups.fields}
  }
}`,
    { owner, name, ...lookups.variables },
    z.object({ repository: z.looseObject({ id: z.string() }).nullable() }),
  );
  if (!data.repository) throw new GitHubAdapterError(`${repo}: repository not found, or the token cannot read it`);
  const found = readLabelLookups(data.repository, labels, repo);
  const created: string[] = [];
  for (const [index, label] of labels.entries()) {
    if (found[index] !== null) continue;
    await sendStrictRequest(
      request,
      subject,
      CREATE_MUTATION,
      { repositoryId: data.repository.id, name: label, color: LABEL_COLOR },
      z.object({ createLabel: z.object({ label: z.object({ name: z.string() }) }) }),
    );
    created.push(label);
  }
  return created;
}
