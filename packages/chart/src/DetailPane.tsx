import {
  classifyWorkType,
  findTrailOrigin,
  formatItemKey,
  isAgentScored,
  type OpenStatus,
  type Relation,
  type RelationKind,
  type ResolvedItemScores,
  type ScoreField,
  type Scores,
  type StatusOverride,
  WORK_TYPE_NAMES,
  type WorkItem,
  type WorkTypeMapping,
} from '@top-right/model';
import { type ReactElement, useEffect, useLayoutEffect, useRef } from 'react';

import { ExternalLinkIcon } from './ExternalLinkIcon.tsx';
import { type Abbreviations, labelItem } from './item-label.ts';
import { LEVEL_NAMES } from './level-names.ts';
import { PaneScores } from './PaneScores.tsx';
import { listShownLabels } from './shown-labels.ts';

/** Why the pane shows its item: a hover or focus, or a selection. */
export type PaneMode = 'preview' | 'selected';

export interface DetailPaneProps {
  item: WorkItem | undefined;
  mode: PaneMode;
  abbreviations: Abbreviations;
  workTypeMapping: WorkTypeMapping;
  /** The keys of the open items that an open item blocks, for tagging relation rows. */
  blockedKeys: ReadonlySet<string>;
  scores: ResolvedItemScores | undefined;
  override: StatusOverride | undefined;
  /** Whether a review queue is running, in which Enter keeps the selected item. */
  isReviewing: boolean;
  onClose: () => void;
  /** Keeps the item's agent scores as the author's; Keep is shown only when the host passes it. */
  onKeep: ((itemKey: string) => void) | undefined;
  onScoresChange: (itemKey: string, scores: Scores) => void;
  /** Clears scores of the item; the rows offer a clear button only when the host passes it. */
  onScoresClear: ((itemKey: string, fields: readonly ScoreField[]) => void) | undefined;
  onStatusChange: (itemKey: string, status: OpenStatus) => void;
  /** Reports the relation row under the pointer or focus, by item key, so that the chart can ring its circle. */
  onRelationHighlight?: (itemKey: string | undefined) => void;
  /** Selects a related item; a row offers it only for an item that `isGiven` accepts. */
  onRelationSelect?: (itemKey: string) => void;
  /** Whether the chart was given the item, so that its relation row selects it rather than linking to its source. */
  isGiven?: (itemKey: string) => boolean;
}

const MODE_HEADINGS: Readonly<Record<PaneMode, string>> = {
  preview: 'Preview',
  selected: 'Selected',
};

const RELATION_HEADINGS: ReadonlyArray<[RelationKind, string]> = [
  ['blocked-by', 'Blocked by'],
  ['blocking', 'Blocking'],
  ['parent', 'Parent'],
  ['sub-issue', 'Sub-issues'],
];

/** Returns the pane's mode: a preview of another item than the selection, or else the selection. */
export function choosePaneMode(previewKey: string | undefined, selectedKey: string | undefined): PaneMode {
  return previewKey !== undefined && previewKey !== selectedKey ? 'preview' : 'selected';
}

/** The side pane (a bottom sheet at phone width) that shows the previewed or selected item. */
export function DetailPane({
  item,
  mode,
  abbreviations,
  workTypeMapping,
  blockedKeys,
  scores,
  override,
  isReviewing,
  onClose,
  onKeep,
  onScoresChange,
  onScoresClear,
  onStatusChange,
  onRelationHighlight,
  onRelationSelect,
  isGiven,
}: DetailPaneProps): ReactElement {
  const titleRef = useRef<HTMLHeadingElement>(null);
  // The activated row unmounts once the pane shows its item, so focus moves to that item's title.
  const isFocusPendingRef = useRef(false);
  const itemKey = item === undefined ? undefined : formatItemKey(item);
  useEffect(() => {
    if (!isFocusPendingRef.current) return;
    isFocusPendingRef.current = false;
    titleRef.current?.focus();
  }, [itemKey]);

  const bodyRef = useRef<HTMLDivElement>(null);
  const shownKeyRef = useRef(itemKey);
  const fadeRef = useRef<Animation | undefined>(undefined);
  useLayoutEffect(() => {
    if (itemKey === shownKeyRef.current) return;
    shownKeyRef.current = itemKey;
    fadeRef.current?.cancel();
    fadeRef.current = bodyRef.current ? playItemChange(bodyRef.current) : undefined;
  }, [itemKey]);
  useEffect(() => () => fadeRef.current?.cancel(), []);

  if (!item) {
    return (
      <aside aria-label="Item detail" className="tr-pane" data-empty="true">
        <p className="tr-pane-empty">No item selected</p>
      </aside>
    );
  }

  const shownLabels = listShownLabels(item, scores, workTypeMapping);
  return (
    <aside aria-label="Item detail" className="tr-pane" data-empty="false">
      <div className="tr-pane-body" ref={bodyRef}>
        <div className="tr-pane-head">
          <p className="tr-pane-mode">{MODE_HEADINGS[mode]}</p>
          {mode === 'selected' ? (
            <button className="tr-pane-close" onClick={onClose} type="button">
              Close
            </button>
          ) : null}
        </div>
        <a className="tr-pane-id" href={item.url} rel="noreferrer" target="_blank">
          {labelItem(item, abbreviations)}
          <ExternalLinkIcon />
          <span className="tr-visually-hidden">(opens in a new tab)</span>
        </a>
        <h2 className="tr-pane-title" ref={titleRef} tabIndex={-1}>
          {item.title}
        </h2>
        {onKeep && isAgentScored(scores) ? (
          <AgentReview isReviewing={isReviewing} onKeep={() => onKeep(formatItemKey(item))} scores={scores} />
        ) : null}
        <PaneScores
          item={item}
          onScoresChange={(changed) => onScoresChange(formatItemKey(item), changed)}
          onScoresClear={onScoresClear ? (field) => onScoresClear(formatItemKey(item), [field]) : undefined}
          onStatusChange={(status) => onStatusChange(formatItemKey(item), status)}
          override={override}
          scores={scores}
        />
        <dl className="tr-pane-facts">
          <dt>Type</dt>
          <dd>{WORK_TYPE_NAMES[classifyWorkType(item.labels, workTypeMapping)]}</dd>
          <dt>Labels</dt>
          <dd>
            {shownLabels.length > 0 ? (
              <ul aria-label="Labels" className="tr-chips">
                {shownLabels.map((label) => (
                  <li className="tr-chip" key={label}>
                    {label}
                  </li>
                ))}
              </ul>
            ) : (
              'None'
            )}
          </dd>
        </dl>
        <RelationLists
          abbreviations={abbreviations}
          blockedKeys={blockedKeys}
          isGiven={isGiven}
          onHighlight={onRelationHighlight}
          onSelect={
            onRelationSelect
              ? (key) => {
                  isFocusPendingRef.current = true;
                  onRelationSelect(key);
                }
              : undefined
          }
          relations={item.relations}
        />
      </div>
    </aside>
  );
}

// region | Helpers
/** The agent's mark on the item: the cell that the agent moved it from, and the Keep button. */
function AgentReview({
  scores,
  isReviewing,
  onKeep,
}: {
  scores: ResolvedItemScores | undefined;
  isReviewing: boolean;
  onKeep: () => void;
}) {
  const origin = findTrailOrigin(scores);
  return (
    <div className="tr-agent-review">
      <button className="tr-button" onClick={onKeep} type="button">
        Keep
        {isReviewing ? (
          <kbd aria-hidden="true" className="tr-kbd">
            Enter
          </kbd>
        ) : null}
      </button>
      {origin ? (
        <p className="tr-pane-note">
          Moved by the agent from {LEVEL_NAMES[origin.urgency]} urgency, {LEVEL_NAMES[origin.value]} value
        </p>
      ) : null}
      {listAgentReasons(scores).map((reason) => (
        <p className="tr-pane-note" key={reason}>
          {reason}
        </p>
      ))}
    </div>
  );
}

/** Returns each distinct reason that the agent gave for the item's unreviewed scores. */
function listAgentReasons(scores: ResolvedItemScores | undefined): string[] {
  const entries = [scores?.urgency, scores?.value, scores?.effort, scores?.progress];
  const reasons = new Set<string>();
  for (const entry of entries) if (entry?.by === 'agent' && entry.reason !== undefined) reasons.add(entry.reason);
  return [...reasons];
}

/** Fades the pane body in, unless the browser lacks the Web Animations API or the reader prefers reduced motion. */
function playItemChange(body: HTMLElement): Animation | undefined {
  if (typeof body.animate !== 'function') return undefined;
  if ('matchMedia' in globalThis && globalThis.matchMedia('(prefers-reduced-motion: reduce)').matches) return undefined;
  return body.animate([{ opacity: 0.5 }, { opacity: 1 }], { duration: 150, easing: 'ease-out' });
}

function RelationLists({
  relations,
  abbreviations,
  blockedKeys,
  isGiven,
  onHighlight,
  onSelect,
}: {
  relations: readonly Relation[];
  abbreviations: Abbreviations;
  blockedKeys: ReadonlySet<string>;
  isGiven: ((itemKey: string) => boolean) | undefined;
  onHighlight: ((itemKey: string | undefined) => void) | undefined;
  onSelect: ((itemKey: string) => void) | undefined;
}) {
  if (relations.length === 0) return <p className="tr-pane-empty">No relations</p>;

  return (
    <div className="tr-relations">
      {RELATION_HEADINGS.map(([kind, heading]) => {
        const refs = relations.filter((relation) => relation.kind === kind).map((relation) => relation.ref);
        if (refs.length === 0) return null;
        return (
          <section aria-label={heading} key={kind}>
            <h3>{heading}</h3>
            <ul>
              {refs.map((ref) => {
                const key = formatItemKey(ref);
                const highlightHandlers = {
                  onBlur: () => onHighlight?.(undefined),
                  onFocus: () => onHighlight?.(key),
                  onPointerEnter: () => onHighlight?.(key),
                  onPointerLeave: () => onHighlight?.(undefined),
                };
                const isSelectable = onSelect !== undefined && isGiven?.(key) === true;
                const content = (
                  <>
                    <span className="tr-relation-id">
                      {labelItem(ref, abbreviations)}
                      {isSelectable ? null : <ExternalLinkIcon />}
                    </span>{' '}
                    <span className="tr-relation-title">{ref.title}</span>
                    {ref.state === 'closed' ? (
                      <>
                        {' '}
                        <span className="tr-tag tr-tag-closed">closed</span>
                      </>
                    ) : null}
                    {blockedKeys.has(key) ? (
                      <>
                        {' '}
                        <span className="tr-tag tr-tag-blocked">blocked</span>
                      </>
                    ) : null}
                  </>
                );
                return (
                  <li key={key}>
                    {isSelectable ? (
                      <button
                        className="tr-relation"
                        onClick={() => onSelect(key)}
                        type="button"
                        {...highlightHandlers}
                      >
                        {content}
                      </button>
                    ) : (
                      <a className="tr-relation" href={ref.url} rel="noreferrer" target="_blank" {...highlightHandlers}>
                        {content}
                        <span className="tr-visually-hidden">(opens in a new tab)</span>
                      </a>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
// endregion | Helpers
