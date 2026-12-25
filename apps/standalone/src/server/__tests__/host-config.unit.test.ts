import type { StatusStrategy } from '@top-right/adapter-github';
import { describe, expect, it, vi } from 'vitest';

import { parseConfig } from '../config.ts';
import { createHostConfigHolder, type StrategySources } from '../host-config.ts';
import { StartupError } from '../startup-error.ts';

const PATH = '/repo/apps/standalone/config.local.json';
const PROJECT_URL = 'https://github.com/users/w/projects/1';

describe(createHostConfigHolder, () => {
  it('reads the repositories and strategies of the initial config', async () => {
    const sources = createSources();

    const holder = await createHostConfigHolder(
      buildConfig({ repos: [{ repo: 'w/a' }, projectEntry('w/b')] }),
      sources,
    );

    expect(holder.repos()).toStrictEqual(['w/a', 'w/b']);
    expect(holder.statusStrategyFor('w/a')).toBe(sources.issueStatus);
    expect(holder.statusStrategyFor('w/b')).toBe(sources.created.get(PROJECT_URL));
    expect(holder.statusStrategyFor('w/z')).toBeUndefined();
  });

  it('after a commit, answers from the new config', async () => {
    const holder = await createHostConfigHolder(buildConfig({ repos: [{ repo: 'w/a' }] }), createSources());

    const commit = await holder.prepare(buildConfig({ repos: [{ repo: 'w/b' }], closedWindowDays: 7 }));
    expect(holder.repos()).toStrictEqual(['w/a']);
    commit();

    expect(holder.repos()).toStrictEqual(['w/b']);
    expect(holder.statusStrategyFor('w/a')).toBeUndefined();
    expect(holder.config().closedWindowDays).toBe(7);
  });

  it('resolves only a project that no earlier config named, and again when its options change', async () => {
    const sources = createSources();
    const holder = await createHostConfigHolder(buildConfig({ repos: [projectEntry('w/a')] }), sources);

    (await holder.prepare(buildConfig({ repos: [projectEntry('w/a'), { repo: 'w/b' }] })))();
    expect(sources.resolveStrategies).toHaveBeenCalledTimes(2);
    expect(sources.resolveStrategies).toHaveBeenLastCalledWith({ projectOf: {}, projectOptions: {} });

    const options = { toDo: ['Todo'], inProgress: ['Doing'] };
    (await holder.prepare(buildConfig({ repos: [projectEntry('w/a')], projects: { [PROJECT_URL]: options } })))();
    expect(sources.resolveStrategies).toHaveBeenLastCalledWith({
      projectOf: { 'w/a': PROJECT_URL },
      projectOptions: { [PROJECT_URL]: { backlog: [], ...options } },
    });
  });

  it('if a project cannot be resolved, rejects and keeps the current config', async () => {
    const sources = createSources();
    const holder = await createHostConfigHolder(buildConfig({ repos: [{ repo: 'w/a' }] }), sources);
    sources.resolveStrategies.mockRejectedValueOnce(new StartupError('The GitHub token cannot read the project.'));

    await expect(holder.prepare(buildConfig({ repos: [projectEntry('w/b')] }))).rejects.toThrow(StartupError);

    expect(holder.repos()).toStrictEqual(['w/a']);
    expect(holder.statusStrategyFor('w/a')).toBeDefined();
  });
});

// region | Helpers
function buildConfig(json: unknown) {
  return parseConfig(JSON.stringify(json), PATH);
}

/** Returns sources whose resolved strategies are kept in `created` by URL, so that a test can tell them apart. */
function createSources() {
  const created = new Map<string, StatusStrategy>();
  const resolveStrategies = vi.fn<StrategySources['resolveStrategies']>(({ projectOf }) => {
    const resolved = new Map(Object.values(projectOf).map((url) => [url, buildStrategy()]));
    for (const [url, strategy] of resolved) created.set(url, strategy);
    return Promise.resolve(resolved);
  });
  return { created, issueStatus: buildStrategy(), resolveStrategies };
}

/** Returns a strategy that neither reads nor writes. */
function buildStrategy(): StatusStrategy {
  return {
    issueFields: '',
    read: () => {
      throw new Error('unexpected read');
    },
    write: () => Promise.reject(new Error('unexpected write')),
  };
}

function projectEntry(repo: string) {
  return { repo, project: PROJECT_URL };
}
// endregion | Helpers
