import { describe, expect, it } from 'vitest';

import { applyReposEdit, ConfigEditRefusal } from '../config.ts';

const PATH = '/repo/apps/standalone/config.local.json';
const PROJECT_URL = 'https://github.com/users/w/projects/1';

describe(applyReposEdit, () => {
  it('adds an entry for the repository and keeps every other field of the file', () => {
    const text = JSON.stringify({
      repos: [{ repo: 'w/a', project: PROJECT_URL, note: 'kept' }],
      agent: { harness: 'claude-code' },
      extra: true,
    });

    const result = applyReposEdit(text, PATH, { add: 'w/b' });

    expect(JSON.parse(result.text)).toStrictEqual({
      repos: [{ repo: 'w/a', project: PROJECT_URL, note: 'kept' }, { repo: 'w/b' }],
      agent: { harness: 'claude-code' },
      extra: true,
    });
    expect(result.text.endsWith('}\n')).toBe(true);
    expect(result.config.repos).toStrictEqual(['w/a', 'w/b']);
  });

  it('removes the entry that matches the repository in any case', () => {
    const text = JSON.stringify({ repos: [{ repo: 'w/a' }, { repo: 'W/B' }] });

    const result = applyReposEdit(text, PATH, { remove: 'w/b' });

    expect(JSON.parse(result.text)).toStrictEqual({ repos: [{ repo: 'w/a' }] });
    expect(result.config.repos).toStrictEqual(['w/a']);
  });

  it('removes a repository whose project another repository still names', () => {
    const text = JSON.stringify({
      repos: [
        { repo: 'w/a', project: PROJECT_URL },
        { repo: 'w/b', project: PROJECT_URL },
      ],
      projects: { [PROJECT_URL]: { toDo: ['Todo'], inProgress: ['Doing'] } },
    });

    expect(applyReposEdit(text, PATH, { remove: 'w/a' }).config.repos).toStrictEqual(['w/b']);
  });

  it.each([
    ['a repository that is already listed, in any case', { add: 'W/A' }, /W\/A is already listed/],
    ['a repository that is not listed', { remove: 'w/z' }, /w\/z is not listed/],
  ])('refuses %s', (_case, edit, message) => {
    const text = JSON.stringify({ repos: [{ repo: 'w/a' }, { repo: 'w/b' }] });

    expect(() => applyReposEdit(text, PATH, edit)).toThrow(ConfigEditRefusal);
    expect(() => applyReposEdit(text, PATH, edit)).toThrow(message);
  });

  it('refuses to remove the last repository', () => {
    const text = JSON.stringify({ repos: [{ repo: 'w/a' }] });

    expect(() => applyReposEdit(text, PATH, { remove: 'w/a' })).toThrow(/w\/a is the only repository/);
  });

  it('refuses to remove the last repository that names a project whose options the file lists, naming the file', () => {
    const text = JSON.stringify({
      repos: [{ repo: 'w/a', project: PROJECT_URL }, { repo: 'w/b' }],
      projects: { [PROJECT_URL]: { toDo: ['Todo'], inProgress: ['Doing'] } },
    });

    const edit = () => applyReposEdit(text, PATH, { remove: 'w/a' });

    expect(edit).toThrow(ConfigEditRefusal);
    expect(edit).toThrow(`w/a names a GitHub Project whose status options the config file lists`);
    expect(edit).toThrow(PATH);
  });

  it('refuses an edit of a file that is already invalid, with the reason', () => {
    const text = JSON.stringify({ repos: [{ repo: 'not-a-repo' }] });

    expect(() => applyReposEdit(text, PATH, { add: 'w/b' })).toThrow(ConfigEditRefusal);
    expect(() => applyReposEdit(text, PATH, { add: 'w/b' })).toThrow(/expected owner\/name/);
  });
});
