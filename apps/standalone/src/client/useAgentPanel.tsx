import { abbreviate, formatIdLabel, formatItemKey } from '@top-right/model';
import { type ReactElement, type RefObject, useRef, useState } from 'react';

import type { ItemsResponse } from '#src/shared/items-response.ts';

import type { RepoFilterBinding } from './agent-filter.ts';
import { AgentPanel } from './AgentPanel.tsx';
import type { AgentToggle } from './AppHeader.tsx';
import { type ItemWritten, useAgentRun } from './useAgentRun.ts';

/** The header's toggle and the panel, both absent until the page knows that the host runs an agent. */
export interface AgentPanelBinding {
  toggle: AgentToggle | undefined;
  toggleRef: RefObject<HTMLButtonElement | null>;
  /** The panel while it is open, else null. */
  panel: ReactElement | null;
}

/**
 * Holds whether the agent's panel is open and the conversation in it, and returns the toggle and the panel for the
 * page's `data`, undefined while it loads. What the host wrote for each item that a suggestion, a discard, or an
 * applied batch changed goes to `applyWrittenItem`, a listed item selects its item through `selectKey`, and a run sets
 * the Repos filter through `repoFilter`.
 */
export function useAgentPanel(
  data: ItemsResponse | undefined,
  applyWrittenItem: (itemKey: string, written: ItemWritten) => void,
  selectKey: (key: string, options: { push: boolean }) => void,
  repoFilter: RepoFilterBinding | undefined,
): AgentPanelBinding {
  const [isOpen, setIsOpen] = useState(false);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const conversation = useAgentRun(applyWrittenItem, repoFilter);
  if (!data?.agent) return { toggle: undefined, toggleRef, panel: null };

  const { abbreviations, items } = data;
  return {
    toggle: { isOpen, onToggle: () => setIsOpen((current) => !current) },
    toggleRef,
    panel: isOpen ? (
      <AgentPanel
        conversation={conversation}
        describeItem={(itemKey) => {
          const item = items.find((candidate) => formatItemKey(candidate) === itemKey);
          return item && { label: formatIdLabel(item, abbreviations[item.repo] ?? item.repo), title: item.title };
        }}
        nameRepo={(repo) => `${repo.slice(repo.indexOf('/') + 1)} (${abbreviations[repo] ?? abbreviate(repo)})`}
        onClose={() => setIsOpen(false)}
        onSelectItem={(itemKey) => selectKey(itemKey, { push: true })}
        toggleRef={toggleRef}
      />
    ) : null,
  };
}
