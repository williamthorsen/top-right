import { z } from 'zod';

import { GitHubAdapterError, type GraphqlRequest } from './fetch-issues.ts';
import { buildLabelLookups, describeErrors, type LabelNode, readLabelLookups } from './graphql-helpers.ts';

/** The labels to add to an issue and the labels to remove from it, by name. */
export interface LabelChange {
  add: readonly string[];
  remove: readonly string[];
}

/** A label write that a repository refuses because it lacks labels to add; names the repository and every such label. */
export class MissingLabelsError extends GitHubAdapterError {
  override name = 'MissingLabelsError';
  readonly repo: string;
  /** The labels to add that the repository lacks, as the write spelled them and in its order. */
  readonly labels: readonly string[];

  constructor(repo: string, labels: readonly string[]) {
    super(`${repo} has no label ${labels.map((label) => `"${label}"`).join(', ')}`);
    this.repo = repo;
    this.labels = labels;
  }
}

/** The most labels that a label write reads per issue. */
const ISSUE_LABEL_LIMIT = 100;

const labelsSchema = z.object({ nodes: z.array(z.object({ name: z.string() })) });

const errorsSchema = z.array(z.object({ message: z.string() })).optional();

/** The response to the read query; each label lookup is an extra field of the repository, parsed separately. */
const readResponseSchema = z.object({
  data: z
    .object({
      repository: z
        .looseObject({
          issue: z
            .object({
              id: z.string(),
              labels: z.object({ nodes: z.array(z.object({ id: z.string(), name: z.string() })) }),
            })
            .nullable(),
        })
        .nullable(),
    })
    .nullish(),
  errors: errorsSchema,
});

/**
 * Adds and removes labels on issue `number` of `repo` (`owner/name`), and resolves to the issue's resulting labels.
 * Names compare case-insensitively: A label that the issue already has is not added, and one that it lacks is not
 * removed. Labels to add that the repository lacks reject the whole write with a `MissingLabelsError`; a label write
 * never creates a label.
 */
export async function updateIssueLabels(
  request: GraphqlRequest,
  repo: string,
  number: number,
  change: LabelChange,
): Promise<string[]> {
  const [owner, name, extra] = repo.split('/', 3);
  if (!owner || !name || extra !== undefined) {
    throw new GitHubAdapterError(`${repo}: expected a repository as owner/name`);
  }
  const issue = await readIssueLabels(request, repo, { owner, name, number, add: change.add });
  const carried = new Map(issue.labels.map((label) => [label.name.toLowerCase(), label]));
  const removing = new Set(change.remove.map((label) => label.toLowerCase()));
  const addIds = issue.labelsToAdd.filter((label) => !carried.has(label.name.toLowerCase())).map((label) => label.id);
  const removeIds = issue.labels.filter((label) => removing.has(label.name.toLowerCase())).map((label) => label.id);
  if (addIds.length === 0 && removeIds.length === 0) return issue.labels.map((label) => label.name);
  return writeLabels(request, `${repo}#${number}`, issue.id, addIds, removeIds);
}

// region | Helpers
interface IssueLabels {
  id: string;
  labels: LabelNode[];
  /** The repository's labels for each name to add, in the order given. */
  labelsToAdd: LabelNode[];
}

/** Returns the GraphQL query that reads an issue's labels and the repository's label for each of `add`. */
function buildReadQuery(add: readonly string[]): { query: string; variables: Record<string, string> } {
  const { declarations, fields, variables } = buildLabelLookups(add);
  const query = `query IssueLabels($owner: String!, $name: String!, $number: Int!${declarations}) {
  repository(owner: $owner, name: $name) {
    issue(number: $number) { id labels(first: ${ISSUE_LABEL_LIMIT}) { nodes { id name } } }
    ${fields}
  }
}`;
  return { query, variables };
}

/** Returns the GraphQL mutation that adds and removes labels, each field only when it has labels to change. */
function buildWriteMutation(isAdding: boolean, isRemoving: boolean): string {
  const result = `labelable { labels(first: ${ISSUE_LABEL_LIMIT}) { nodes { name } } }`;
  const fields = [
    isAdding && `added: addLabelsToLabelable(input: { labelableId: $id, labelIds: $add }) { ${result} }`,
    isRemoving && `removed: removeLabelsFromLabelable(input: { labelableId: $id, labelIds: $remove }) { ${result} }`,
  ].filter((field) => field !== false);
  const variables = [isAdding && '$add: [ID!]!', isRemoving && '$remove: [ID!]!'].filter((field) => field !== false);
  return `mutation UpdateLabels($id: ID!, ${variables.join(', ')}) {\n  ${fields.join('\n  ')}\n}`;
}

/** Reads the issue's id and labels, and the id of each label to add, throwing when the repository lacks any. */
async function readIssueLabels(
  request: GraphqlRequest,
  repo: string,
  variables: { owner: string; name: string; number: number; add: readonly string[] },
): Promise<IssueLabels> {
  const { add, ...rest } = variables;
  const key = `${repo}#${variables.number}`;
  const read = buildReadQuery(add);
  const parsed = readResponseSchema.safeParse(await request(read.query, { ...rest, ...read.variables }));
  if (!parsed.success) throw new GitHubAdapterError(`${key}: unexpected response from GitHub`, { cause: parsed.error });
  const { data, errors } = parsed.data;
  if (errors?.length) throw new GitHubAdapterError(`${key}: ${describeErrors(errors)}`);
  const repository = data?.repository;
  if (!repository) throw new GitHubAdapterError(`${repo}: repository not found, or the token cannot read it`);
  if (!repository.issue) throw new GitHubAdapterError(`${key}: issue not found`);
  const found = readLabelLookups(repository, add, key);
  const missing = add.filter((_, index) => found[index] === null);
  if (missing.length > 0) throw new MissingLabelsError(repo, missing);
  const labelsToAdd = found.filter((label) => label !== null);
  return { id: repository.issue.id, labels: repository.issue.labels.nodes, labelsToAdd };
}

/** Adds and removes labels by id, and returns the issue's labels after the write. */
async function writeLabels(
  request: GraphqlRequest,
  key: string,
  id: string,
  add: readonly string[],
  remove: readonly string[],
): Promise<string[]> {
  const isAdding = add.length > 0;
  const isRemoving = remove.length > 0;
  const payloadSchema = z.object({ labelable: z.object({ labels: labelsSchema }) }).nullable();
  const schema = z.object({
    data: z.object({ added: payloadSchema.optional(), removed: payloadSchema.optional() }).nullish(),
    errors: errorsSchema,
  });
  const parsed = schema.safeParse(
    await request(buildWriteMutation(isAdding, isRemoving), {
      id,
      ...(isAdding && { add }),
      ...(isRemoving && { remove }),
    }),
  );
  if (!parsed.success) throw new GitHubAdapterError(`${key}: unexpected response from GitHub`, { cause: parsed.error });
  const { data, errors } = parsed.data;
  if (errors?.length)
    throw new GitHubAdapterError(`${key}: GitHub refused the label change: ${describeErrors(errors)}`);
  // The removal runs after the addition, so its payload holds the labels after both.
  const result = data?.removed ?? data?.added;
  if (!result) throw new GitHubAdapterError(`${key}: GitHub returned no labels after the change`);
  return result.labelable.labels.nodes.map((label) => label.name);
}
// endregion | Helpers
