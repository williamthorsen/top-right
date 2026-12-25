import { readFile } from 'node:fs/promises';

import { parseProjectUrl, type ProjectStatusOptions } from '@top-right/adapter-github';
import { z } from 'zod';

import { StartupError } from './startup-error.ts';

/** How many days back the host reads closed issues when the config file does not say. */
const DEFAULT_CLOSED_WINDOW_DAYS = 30;

const MS_PER_DAY = 24 * 60 * 60 * 1000;

const PROJECT_URL_MESSAGE = 'expected a project URL, such as https://github.com/users/LOGIN/projects/1';

const optionListSchema = z.array(z.string().trim().min(1)).min(1);

const agentSchema = z
  .object({
    harness: z.enum(['antigravity', 'claude-code']),
    model: z.string().trim().min(1).optional(),
    command: z.string().trim().min(1).optional(),
  })
  .strict()
  .refine((agent) => agent.harness === 'claude-code' || agent.model === undefined, {
    path: ['model'],
    error: 'only the claude-code harness takes a model',
  });

const configSchema = z
  .object({
    repos: z
      .array(
        z.object({
          repo: z.string().regex(/^[\w.-]+\/[\w.-]+$/, 'expected owner/name'),
          abbreviation: z.unknown().optional(),
          project: z
            .string()
            .refine((url) => parseProjectUrl(url) !== undefined, PROJECT_URL_MESSAGE)
            .optional(),
        }),
      )
      .min(1),
    closedWindowDays: z.number().int().min(0).default(DEFAULT_CLOSED_WINDOW_DAYS),
    projects: z
      .record(
        z.string(),
        z.object({
          backlog: optionListSchema.optional().default([]),
          toDo: optionListSchema,
          inProgress: optionListSchema,
        }),
      )
      .default({}),
    agent: agentSchema.optional(),
  })
  .superRefine((config, context) => {
    const named = new Set(config.repos.map((entry) => entry.project && canonicalizeProjectUrl(entry.project)));
    for (const url of Object.keys(config.projects)) {
      const canonical = canonicalizeProjectUrl(url);
      if (canonical === undefined)
        context.addIssue({ code: 'custom', path: ['projects', url], message: PROJECT_URL_MESSAGE });
      else if (!named.has(canonical)) {
        context.addIssue({ code: 'custom', path: ['projects', url], message: 'no repository names this project' });
      }
    }
  });

// Keeps every field that the edit does not touch, including fields that `configSchema` drops or defaults.
const rawConfigSchema = z.looseObject({
  repos: z.array(z.looseObject({ repo: z.string(), project: z.string().optional() })),
});

/**
 * The host's config: the repositories to read, as `owner/name`, how far back to read closed issues, and the GitHub
 * Project whose Status field supplies a repository's status.
 */
export interface HostConfig {
  /** The agent that the author instructs from the page; without one, the page offers no agent. */
  agent: AgentConfig | undefined;
  /** The number of days back from each refresh within which a closed issue is read; 0 reads none. */
  closedWindowDays: number;
  /** The canonical URL of the project that each repository names, for the repositories that name one. */
  projectOf: Record<string, string>;
  /** The Status options that the config lists for a project, by its canonical URL. */
  projectOptions: Record<string, ProjectStatusOptions>;
  repos: string[];
  /** The repositories whose entry still sets `abbreviation`, which the host ignores. */
  reposWithAbbreviation: string[];
}

/** The harness that runs the author's agent, with the model and the command that start it. */
export interface AgentConfig {
  harness: 'antigravity' | 'claude-code';
  /** The model for a Claude Code session; the adapter chooses when it is absent. */
  model?: string | undefined;
  /** The command that starts the harness; each harness has a default. */
  command?: string | undefined;
}

/** One change to the config file's repository list: a repository to add, or one to remove. */
export type ReposEdit = { add: string } | { remove: string };

/** A refused edit of the config file, with a message for the author that names the repository and the fix. */
export class ConfigEditRefusal extends Error {
  override name = 'ConfigEditRefusal';
}

/**
 * Applies `edit` to the repository list in `text`, the config file at `path`, keeping every other field, and returns
 * the new text with the config that it parses to. Throws a `ConfigEditRefusal` when the edit or the file is invalid.
 */
export function applyReposEdit(text: string, path: string, edit: ReposEdit): { text: string; config: HostConfig } {
  const current = parseForEdit(text, path);
  const raw = rawConfigSchema.parse(JSON.parse(text));
  if ('add' in edit) {
    if (findEntryIndex(raw.repos, edit.add) !== -1) throw new ConfigEditRefusal(`${edit.add} is already listed.`);
    raw.repos.push({ repo: edit.add });
  } else {
    const index = findEntryIndex(raw.repos, edit.remove);
    if (index === -1) throw new ConfigEditRefusal(`${edit.remove} is not listed in the config file.`);
    if (raw.repos.length === 1) {
      throw new ConfigEditRefusal(`${edit.remove} is the only repository, and the config file must list one.`);
    }
    const [removed] = raw.repos.splice(index, 1);
    const project = removed && current.projectOf[removed.repo];
    const stillNamed = raw.repos.some((entry) => entry.project && canonicalizeProjectUrl(entry.project) === project);
    if (project !== undefined && current.projectOptions[project] !== undefined && !stillNamed) {
      throw new ConfigEditRefusal(
        `${edit.remove} names a GitHub Project whose status options the config file lists. Remove the repository and the project's options in ${path}.`,
      );
    }
  }
  const nextText = `${JSON.stringify(raw, null, 2)}\n`;
  return { text: nextText, config: parseForEdit(nextText, path) };
}

/** Returns the moment from which a refresh at `now` reads closed issues, or undefined when it reads none. */
export function computeClosedSince(now: Date, closedWindowDays: number): Date | undefined {
  return closedWindowDays === 0 ? undefined : new Date(now.getTime() - closedWindowDays * MS_PER_DAY);
}

/** Reads and validates the host's config file. */
export async function readConfig(path: string): Promise<HostConfig> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch {
    throw new StartupError(
      `Config file not found: ${path}. Copy config.example.json to config.local.json and list your repositories.`,
    );
  }
  return parseConfig(text, path);
}

/** Returns the startup notice for config entries that still set `abbreviation`, or undefined when none does. */
export function formatAbbreviationNotice(config: Pick<HostConfig, 'reposWithAbbreviation'>): string | undefined {
  if (config.reposWithAbbreviation.length === 0) return undefined;
  return `The config file's "abbreviation" is ignored (${config.reposWithAbbreviation.join(', ')}). Set abbreviations in Settings and remove the field.`;
}

/** Parses the text of a config file, naming the file in any error. */
export function parseConfig(text: string, path: string): HostConfig {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new StartupError(`Config file is not valid JSON: ${path}.`);
  }
  const parsed = configSchema.safeParse(json);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ');
    throw new StartupError(`Config file is invalid: ${path}. ${issues}.`);
  }
  const { agent, closedWindowDays, projects, repos } = parsed.data;
  const projectOf: Record<string, string> = {};
  for (const entry of repos) {
    const url = entry.project && canonicalizeProjectUrl(entry.project);
    if (url !== undefined) projectOf[entry.repo] = url;
  }
  const projectOptions: Record<string, ProjectStatusOptions> = {};
  for (const [url, options] of Object.entries(projects)) {
    const canonical = canonicalizeProjectUrl(url);
    if (canonical !== undefined) projectOptions[canonical] = options;
  }
  return {
    agent,
    closedWindowDays,
    projectOf,
    projectOptions,
    repos: repos.map((entry) => entry.repo),
    reposWithAbbreviation: repos.filter((entry) => entry.abbreviation !== undefined).map((entry) => entry.repo),
  };
}

// region | Helpers
/** Returns the canonical form of a project URL, or undefined when `url` is not one. */
function canonicalizeProjectUrl(url: string): string | undefined {
  return parseProjectUrl(url)?.url;
}

/** Returns the index of the entry for `repo`, compared case-insensitively as GitHub compares names, or -1. */
function findEntryIndex(entries: ReadonlyArray<{ repo: string }>, repo: string): number {
  const wanted = repo.toLowerCase();
  return entries.findIndex((entry) => entry.repo.toLowerCase() === wanted);
}

/** Parses `text` as `parseConfig` does, refusing an edit of a file that is invalid. */
function parseForEdit(text: string, path: string): HostConfig {
  try {
    return parseConfig(text, path);
  } catch (error) {
    if (error instanceof StartupError) throw new ConfigEditRefusal(error.message, { cause: error });
    throw error;
  }
}
// endregion | Helpers
