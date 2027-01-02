import { type Outcome, OutcomeMessage, SettingsSection, StatusIcon } from '@top-right/chart';
import { type ReactElement, type SubmitEvent, useEffect, useId, useRef, useState } from 'react';

import { repoNameSchema, type ReposEditRequest } from '#src/shared/write-requests.ts';

export interface RepositoriesSectionProps {
  /** The configured repositories, as `owner/name`. */
  repos: readonly string[];
  /** The absolute path of the config file from which the host read `repos` and to which it writes edits. */
  configPath: string;
  /** Adds or removes one repository, and returns the reason that the edit failed, or undefined when it succeeded. */
  onEdit: (edit: ReposEditRequest) => Promise<string | undefined>;
}

/**
 * The Settings section that lists the repositories that the host reads, removes one, and adds one through a form
 * that opens from its action.
 */
export function RepositoriesSection({ repos, configPath, onEdit }: RepositoriesSectionProps): ReactElement {
  // Where focus goes once the section renders after an edit.
  type FocusTarget = { kind: 'add-button' } | { kind: 'field' } | { kind: 'remove'; repo: string };

  const consequenceId = useId();
  const fieldHintId = useId();
  const fieldErrorId = useId();
  const [isAdding, setIsAdding] = useState(false);
  const [value, setValue] = useState('');
  const [fieldError, setFieldError] = useState<string>();
  const [outcome, setOutcome] = useState<Outcome>();
  const [isEditing, setIsEditing] = useState(false);
  const addButtonRef = useRef<HTMLButtonElement>(null);
  const fieldRef = useRef<HTMLInputElement>(null);
  const removeButtonsRef = useRef(new Map<string, HTMLButtonElement>());
  const focusTargetRef = useRef<FocusTarget>(undefined);

  // Move focus once the element that an edit targets is rendered; a removed row's button no longer is.
  useEffect(() => {
    const target = focusTargetRef.current;
    if (target === undefined) return;
    const element = findFocusElement(target);
    if (element === null || element === undefined) return;
    focusTargetRef.current = undefined;
    element.focus();
  });

  /**
   * Sends one edit and shows its refusal, if any; a disabled button loses focus, so a refusal returns focus to the
   * control that sent the edit.
   */
  async function edit(request: ReposEditRequest, onRefusal: FocusTarget, afterSuccess: () => void): Promise<void> {
    setOutcome(undefined);
    setIsEditing(true);
    const failure = await onEdit(request);
    setIsEditing(false);
    if (failure !== undefined) {
      setOutcome({ kind: 'error', message: failure });
      focusTargetRef.current = onRefusal;
      return;
    }
    afterSuccess();
  }

  /** Adds the typed repository, or reports a malformed name at the field without sending it. */
  async function add(event: SubmitEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const parsed = repoNameSchema.safeParse(value);
    if (!parsed.success) {
      setFieldError('Enter the repository as owner/name.');
      fieldRef.current?.focus();
      return;
    }
    await edit({ add: parsed.data }, { kind: 'field' }, closeForm);
  }

  /** Removes `repo`, and moves focus to the row after it, or before it when it was the last. */
  async function remove(repo: string): Promise<void> {
    const index = repos.indexOf(repo);
    const neighbour = repos[index + 1] ?? repos[index - 1];
    await edit({ remove: repo }, { kind: 'remove', repo }, () => {
      focusTargetRef.current = neighbour === undefined ? { kind: 'add-button' } : { kind: 'remove', repo: neighbour };
    });
  }

  /** Opens the add form and focuses its field. */
  function openForm(): void {
    setIsAdding(true);
    focusTargetRef.current = { kind: 'field' };
  }

  /** Closes the add form, clears it, and returns focus to its action. */
  function closeForm(): void {
    setIsAdding(false);
    setValue('');
    setFieldError(undefined);
    focusTargetRef.current = { kind: 'add-button' };
  }

  /** Returns the rendered element that `target` names, if it is rendered. */
  function findFocusElement(target: FocusTarget): HTMLElement | null | undefined {
    if (target.kind === 'add-button') return addButtonRef.current;
    if (target.kind === 'field') return fieldRef.current;
    return removeButtonsRef.current.get(target.repo);
  }

  return (
    <SettingsSection
      heading="Repositories"
      hint={
        <>
          Edits are written to <code>{configPath}</code>.
        </>
      }
    >
      <p className="tr-settings-hint" id={consequenceId}>
        Remove deletes the repository&apos;s entry from the config file, its project link included.
      </p>
      <ul className="host-repo-list">
        {repos.map((repo) => (
          <li key={repo}>
            <span>{repo}</span>
            <button
              aria-describedby={consequenceId}
              aria-label={`Remove ${repo}`}
              className="tr-button"
              disabled={isEditing}
              onClick={() => void remove(repo)}
              ref={(element) => {
                if (element === null) removeButtonsRef.current.delete(repo);
                else removeButtonsRef.current.set(repo, element);
              }}
              type="button"
            >
              Remove
            </button>
          </li>
        ))}
      </ul>
      {isAdding ? (
        <form aria-label="Add repository" className="host-repo-add" noValidate onSubmit={(event) => void add(event)}>
          <label className="tr-settings-field">
            <span>Repository</span>
            <input
              aria-describedby={fieldError === undefined ? fieldHintId : `${fieldHintId} ${fieldErrorId}`}
              aria-invalid={fieldError !== undefined}
              className="tr-input"
              onChange={(event) => {
                setValue(event.target.value);
                setFieldError(undefined);
              }}
              ref={fieldRef}
              value={value}
            />
          </label>
          <p className="tr-settings-hint" id={fieldHintId}>
            owner/name
          </p>
          {fieldError === undefined ? null : (
            <p className="tr-settings-hint host-field-error" id={fieldErrorId}>
              <StatusIcon kind="danger" />
              {fieldError}
            </p>
          )}
          <div className="tr-settings-actions">
            <button className="tr-button" disabled={isEditing} type="submit">
              Add
            </button>
            <button className="tr-button" disabled={isEditing} onClick={closeForm} type="button">
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <div className="tr-settings-actions">
          <button className="tr-button" disabled={isEditing} onClick={openForm} ref={addButtonRef} type="button">
            Add repository
          </button>
        </div>
      )}
      <OutcomeMessage outcome={outcome} />
    </SettingsSection>
  );
}
