import { z } from 'zod';

import { GitHubAdapterError, GitHubScopeError, type GraphqlRequest } from './fetch-issues.ts';

/**
 * The most labels that one label search reads; a search matches every name that contains its text, as `effort:13` does
 * for `effort:1`.
 */
const LABEL_SEARCH_LIMIT = 100;

/** A repository's label, as a label lookup returns it. */
export interface LabelNode {
  id: string;
  name: string;
}

/**
 * The GraphQL parts that look up a repository's label for each of a list of names, one aliased field per name. Each
 * field searches the repository's labels, because `label(name:)` matches case-sensitively and GitHub's label names are
 * unique case-insensitively.
 */
export interface LabelLookups {
  /** The variable declarations, each led by a comma, for the operation's signature. */
  declarations: string;
  /** The aliased `labels(query:)` fields, for the repository's selection. */
  fields: string;
  variables: Record<string, string>;
}

/** Names the item that a request concerns, and what the token's scope must cover for it, for error messages. */
export interface RequestSubject {
  /** The item that the request concerns, such as `owner/repo#7` or a project URL. */
  key: string;
  /** What a missing scope prevents, such as "projects". */
  need: string;
}

/** Returns the GraphQL parts that look up a repository's label for each of `names`. */
export function buildLabelLookups(names: readonly string[]): LabelLookups {
  const aliases = names.map((_, index) => `label${index}`);
  return {
    declarations: aliases.map((alias) => `, $${alias}: String!`).join(''),
    fields: aliases
      .map((alias) => `${alias}: labels(first: ${LABEL_SEARCH_LIMIT}, query: $${alias}) { nodes { id name } }`)
      .join('\n    '),
    variables: Object.fromEntries(names.map((name, index) => [`label${index}`, name])),
  };
}

/** Joins the messages of GraphQL errors into one line. */
export function describeErrors(errors: ReadonlyArray<{ message: string }>): string {
  return errors.map((error) => error.message).join('; ');
}

/**
 * Returns the repository's label for each of `names`, in order, compared case-insensitively, or `null` for one that the
 * repository lacks, reading the fields that `buildLabelLookups` named; rejects, naming `key`, when they are malformed.
 */
export function readLabelLookups(repository: unknown, names: readonly string[], key: string): Array<LabelNode | null> {
  const searchSchema = z.object({ nodes: z.array(z.object({ id: z.string(), name: z.string() })) });
  const schema = z.object(Object.fromEntries(names.map((_, index) => [`label${index}`, searchSchema])));
  const parsed = schema.safeParse(repository);
  if (!parsed.success) throw new GitHubAdapterError(`${key}: unexpected response from GitHub`, { cause: parsed.error });
  return names.map((name, index) => {
    const matches = parsed.data[`label${index}`]?.nodes ?? [];
    return matches.find((label) => label.name.toLowerCase() === name.toLowerCase()) ?? null;
  });
}

/**
 * Sends a query or a mutation and returns its parsed data and errors. Rejects, naming the subject's key, on a
 * malformed response, and with a `GitHubScopeError` when the token lacks a scope that the request needs.
 */
export async function sendRequest<T extends z.ZodType>(
  request: GraphqlRequest,
  { key, need }: RequestSubject,
  query: string,
  variables: Record<string, unknown>,
  dataSchema: T,
): Promise<{ data: z.output<T> | undefined; errors: Array<{ message: string; type?: string | undefined }> }> {
  const schema = z.object({
    data: dataSchema.nullish(),
    errors: z.array(z.object({ message: z.string(), type: z.string().optional() })).optional(),
  });
  const parsed = schema.safeParse(await request(query, variables));
  if (!parsed.success) throw new GitHubAdapterError(`${key}: unexpected response from GitHub`, { cause: parsed.error });
  const { data, errors = [] } = parsed.data;
  if (errors.some((error) => error.type === 'INSUFFICIENT_SCOPES')) {
    throw new GitHubScopeError(`${key}: the token lacks the scope that ${need} need`);
  }
  return { data: data ?? undefined, errors };
}

/** Sends a query or a mutation as `sendRequest` does, and also rejects on any error or on a response without data. */
export async function sendStrictRequest<T extends z.ZodType>(
  request: GraphqlRequest,
  subject: RequestSubject,
  query: string,
  variables: Record<string, unknown>,
  dataSchema: T,
): Promise<z.output<T>> {
  const { data, errors } = await sendRequest(request, subject, query, variables, dataSchema);
  if (errors.length > 0) {
    throw new GitHubAdapterError(`${subject.key}: GitHub refused the request: ${describeErrors(errors)}`);
  }
  if (data === undefined) throw new GitHubAdapterError(`${subject.key}: GitHub returned no data`);
  return data;
}
