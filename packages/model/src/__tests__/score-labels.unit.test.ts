import { describe, expect, it } from 'vitest';

import { findTrailOrigin } from '../review.ts';
import {
  DEFAULT_SCORE_LABEL_MAPPING,
  describeDuplicateScoreLabel,
  findDuplicateScoreLabels,
  listScoreLabels,
  normalizeScoreLabelMapping,
  planLabelChange,
  removeDimensionLabels,
  resolveItemScores,
  type ScoreLabelMapping,
} from '../score-labels.ts';
import type { ItemScores } from '../scores.ts';

const AT = '2026-11-10T09:00:00.000Z';

describe(planLabelChange, () => {
  it("adds the level's label and removes the labels of the dimension's other levels", () => {
    expect(planLabelChange({ urgency: 'high' }, DEFAULT_SCORE_LABEL_MAPPING)).toEqual({
      kind: 'change',
      add: ['urgency:high'],
      remove: ['urgency:low', 'urgency:medium', 'urgency:critical'],
    });
  });

  it('when several dimensions are set, plans each and leaves an absent one alone', () => {
    const plan = planLabelChange({ value: 'must-have', effort: 5 }, DEFAULT_SCORE_LABEL_MAPPING);

    expect(plan).toEqual({
      kind: 'change',
      add: ['value:must-have', 'effort:5'],
      remove: [
        'value:questionable',
        'value:nice-to-have',
        'value:should-have',
        'effort:1',
        'effort:2',
        'effort:3',
        'effort:8',
        'effort:13',
      ],
    });
  });

  it('adds the first label that the mapping lists for the level, and removes every other listed one', () => {
    const mapping: ScoreLabelMapping = {
      ...emptyMapping(),
      urgency: { ...emptyMapping().urgency, high: ['p1', 'hot'], low: ['p3'] },
    };

    expect(planLabelChange({ urgency: 'high' }, mapping)).toEqual({ kind: 'change', add: ['p1'], remove: ['p3'] });
  });

  it('for a null dimension, removes every label listed under it and adds none', () => {
    expect(planLabelChange({ urgency: null }, DEFAULT_SCORE_LABEL_MAPPING)).toEqual({
      kind: 'change',
      add: [],
      remove: ['urgency:low', 'urgency:medium', 'urgency:high', 'urgency:critical'],
    });
  });

  it('plans a cleared dimension beside a set one', () => {
    const mapping: ScoreLabelMapping = { ...emptyMapping(), effort: { ...emptyMapping().effort, 3: ['effort:3'] } };

    expect(planLabelChange({ value: null, effort: 3 }, mapping)).toEqual({
      kind: 'change',
      add: ['effort:3'],
      remove: [],
    });
  });

  it('clears a dimension even when the mapping lists no label for its levels', () => {
    expect(planLabelChange({ urgency: null }, emptyMapping())).toEqual({ kind: 'change', add: [], remove: [] });
  });

  it('if the mapping lists no label for a level, refuses the write and points to Settings', () => {
    const plan = planLabelChange({ urgency: 'high', value: 'must-have' }, emptyMapping());

    expect(plan).toEqual({ kind: 'refused', message: expect.stringContaining('urgency high') });
    expect(plan.kind === 'refused' && plan.message).toContain('Settings');
  });

  it('if the effort is not on the scale, refuses the write', () => {
    expect(planLabelChange({ effort: 4 }, DEFAULT_SCORE_LABEL_MAPPING)).toMatchObject({ kind: 'refused' });
  });
});

describe(removeDimensionLabels, () => {
  it("drops the dimensions' mapped labels, compared case-insensitively, and keeps every other label", () => {
    const labels = ['Urgency:High', 'value:must-have', 'effort:3', 'bug'];

    expect(removeDimensionLabels(labels, ['urgency', 'effort'], DEFAULT_SCORE_LABEL_MAPPING)).toEqual([
      'value:must-have',
      'bug',
    ]);
  });
});

describe(resolveItemScores, () => {
  it('takes each dimension from its mapped label when nothing is stored', () => {
    expect(resolveItemScores(undefined, ['urgency:high', 'value:must-have'], DEFAULT_SCORE_LABEL_MAPPING)).toEqual({
      urgency: { score: 'high', by: 'label', label: 'urgency:high' },
      value: { score: 'must-have', by: 'label', label: 'value:must-have' },
    });
  });

  it('keeps a stored score over the label, and fills only the dimension without one', () => {
    const stored: ItemScores = {
      value: { score: 'nice-to-have', by: 'author', at: AT },
      effort: { score: 3, by: 'author', at: AT },
    };

    expect(resolveItemScores(stored, ['urgency:low', 'value:must-have'], DEFAULT_SCORE_LABEL_MAPPING)).toEqual({
      ...stored,
      urgency: { score: 'low', by: 'label', label: 'urgency:low' },
    });
  });

  it('when labels name two levels of one dimension, takes the higher', () => {
    expect(
      resolveItemScores(undefined, ['value:nice-to-have', 'value:should-have'], DEFAULT_SCORE_LABEL_MAPPING),
    ).toEqual({
      value: { score: 'should-have', by: 'label', label: 'value:should-have' },
    });
  });

  it('matches labels case-insensitively and reports the label as written at the source', () => {
    expect(resolveItemScores(undefined, ['Urgency:Critical'], DEFAULT_SCORE_LABEL_MAPPING)).toEqual({
      urgency: { score: 'critical', by: 'label', label: 'Urgency:Critical' },
    });
  });

  it('takes the effort from its mapped label when none is stored, and the larger of two', () => {
    expect(resolveItemScores(undefined, ['effort:5'], DEFAULT_SCORE_LABEL_MAPPING)).toEqual({
      effort: { score: 5, by: 'label', label: 'effort:5' },
    });
    expect(resolveItemScores(undefined, ['effort:8', 'Effort:3'], DEFAULT_SCORE_LABEL_MAPPING)).toEqual({
      effort: { score: 8, by: 'label', label: 'effort:8' },
    });
  });

  it('keeps a stored effort over the label', () => {
    const stored: ItemScores = { effort: { score: 2, by: 'author', at: AT } };

    expect(resolveItemScores(stored, ['effort:13'], DEFAULT_SCORE_LABEL_MAPPING)).toEqual(stored);
  });

  it("gives an agent entry without a previous score the label's level as its previous one", () => {
    const stored: ItemScores = {
      urgency: { score: 'critical', by: 'agent', at: AT },
      value: { score: 'must-have', by: 'agent', at: AT, previous: 'questionable' },
      effort: { score: 8, by: 'agent', at: AT },
    };

    expect(
      resolveItemScores(stored, ['urgency:low', 'value:should-have', 'effort:2'], DEFAULT_SCORE_LABEL_MAPPING),
    ).toEqual({
      urgency: { ...stored.urgency, previous: 'low' },
      value: stored.value,
      effort: { ...stored.effort, previous: 2 },
    });
  });

  it('when an agent moved an item off its labelled cell, draws the trail from that cell', () => {
    const stored: ItemScores = {
      urgency: { score: 'critical', by: 'agent', at: AT },
      value: { score: 'must-have', by: 'agent', at: AT },
    };

    const resolved = resolveItemScores(stored, ['urgency:low', 'value:nice-to-have'], DEFAULT_SCORE_LABEL_MAPPING);

    expect(findTrailOrigin(resolved)).toEqual({ urgency: 'low', value: 'nice-to-have' });
    expect(findTrailOrigin(resolveItemScores(stored, [], DEFAULT_SCORE_LABEL_MAPPING))).toBeUndefined();
  });

  it('ignores an unmapped label', () => {
    expect(resolveItemScores(undefined, ['priority:high', 'bug', 'effort:4'], DEFAULT_SCORE_LABEL_MAPPING)).toEqual({});
  });

  it('reads labels through the mapping that it is given', () => {
    const mapping: ScoreLabelMapping = {
      ...emptyMapping(),
      urgency: { ...emptyMapping().urgency, high: ['priority:high'] },
    };

    expect(resolveItemScores(undefined, ['priority:high', 'urgency:low'], mapping)).toEqual({
      urgency: { score: 'high', by: 'label', label: 'priority:high' },
    });
    expect(resolveItemScores(undefined, ['urgency:high'], emptyMapping())).toEqual({});
  });
});

describe(findDuplicateScoreLabels, () => {
  it('finds nothing in the default mapping', () => {
    expect(findDuplicateScoreLabels(DEFAULT_SCORE_LABEL_MAPPING)).toEqual([]);
  });

  it('finds a label under two levels of one dimension, case-insensitively', () => {
    const mapping: ScoreLabelMapping = {
      ...emptyMapping(),
      urgency: { ...emptyMapping().urgency, high: ['Hot'], low: ['hot'] },
    };

    expect(findDuplicateScoreLabels(mapping)).toEqual([
      {
        label: 'hot',
        levels: [
          { dimension: 'urgency', level: 'high' },
          { dimension: 'urgency', level: 'low' },
        ],
      },
    ]);
  });

  it('finds a label under one urgency and one value level', () => {
    const mapping: ScoreLabelMapping = {
      ...emptyMapping(),
      urgency: { ...emptyMapping().urgency, critical: ['p0'] },
      value: { ...emptyMapping().value, 'must-have': ['p0'] },
    };

    expect(findDuplicateScoreLabels(mapping)).toEqual([
      {
        label: 'p0',
        levels: [
          { dimension: 'urgency', level: 'critical' },
          { dimension: 'value', level: 'must-have' },
        ],
      },
    ]);
  });

  it('finds a label under an effort and a value level', () => {
    const mapping: ScoreLabelMapping = {
      ...emptyMapping(),
      value: { ...emptyMapping().value, 'must-have': ['big'] },
      effort: { ...emptyMapping().effort, 13: ['Big'] },
    };

    expect(findDuplicateScoreLabels(mapping)).toEqual([
      {
        label: 'big',
        levels: [
          { dimension: 'value', level: 'must-have' },
          { dimension: 'effort', level: 13 },
        ],
      },
    ]);
  });
});

describe(describeDuplicateScoreLabel, () => {
  it('names the label, its levels, and the fix', () => {
    expect(
      describeDuplicateScoreLabel({
        label: 'p0',
        levels: [
          { dimension: 'urgency', level: 'critical' },
          { dimension: 'value', level: 'must-have' },
        ],
      }),
    ).toBe('"p0" is under urgency critical and value must-have. Keep it under one level.');
  });
});

describe(listScoreLabels, () => {
  it('lists every mapped label once, in its first spelling', () => {
    const mapping: ScoreLabelMapping = {
      ...emptyMapping(),
      urgency: { ...emptyMapping().urgency, critical: ['P0', 'urgent'], low: ['p0'] },
      effort: { ...emptyMapping().effort, 1: ['tiny'] },
    };

    expect(listScoreLabels(mapping)).toEqual(['P0', 'urgent', 'tiny']);
  });

  it('lists every label of the default mapping', () => {
    expect(listScoreLabels(DEFAULT_SCORE_LABEL_MAPPING)).toHaveLength(14);
  });
});

describe(normalizeScoreLabelMapping, () => {
  it('trims each label and drops the empty ones', () => {
    const mapping: ScoreLabelMapping = {
      ...emptyMapping(),
      value: { ...emptyMapping().value, questionable: [' maybe ', '', '  '] },
      effort: { ...emptyMapping().effort, 3: [' medium ', ''] },
    };

    expect(normalizeScoreLabelMapping(mapping).value.questionable).toEqual(['maybe']);
    expect(normalizeScoreLabelMapping(mapping).effort[3]).toEqual(['medium']);
  });
});

// region | Helpers
function emptyMapping(): ScoreLabelMapping {
  return {
    urgency: { critical: [], high: [], low: [], medium: [] },
    value: { 'must-have': [], 'nice-to-have': [], questionable: [], 'should-have': [] },
    effort: { 1: [], 2: [], 3: [], 5: [], 8: [], 13: [] },
  };
}
// endregion | Helpers
