import React, { useEffect, useMemo, useRef } from "react";
import {
  EXECUTION_STATES,
  KEYBOARD_KEYS,
  OUTPUT_SUBAGENT_SCOPES,
  SUBAGENT_SPAWN_STATES,
  type ExecutionState,
  type OutputSubagentScope,
  type SubagentSpawnState,
} from "@root/types/DashboardConstants";
import type { HistoryEventKind } from "@root/types/WorkflowTimelineTypes";
import { useOutputEventKindFilter } from "@hooks/useOutputEventKindFilter";
import { formatSubagentShortHandle } from "@root/utils/SubagentAttribution";
import {
  countActiveOutputFilterDimensions,
  getOutputFilterEntry,
  useUiStore,
} from "@store/uiStore";
import { EDITOR_SECTION_ID } from "@utils/focusMode";
import {
  subagentAncestorKeys,
  type OutputFilterFacets,
} from "@utils/outputFilterFacets";
import { EVENT_KIND_OPTIONS } from "@utils/historyEventKindOptions";
import { ExitButton } from "@components/shared";
import { Icon } from "../shared/Icon";

/** One present step target, as the minimap lists it. */
export interface OutputFilterDrawerStep {
  key: string;
  label: string;
  hidden: boolean;
  stepHidden?: boolean;
  attempts?: readonly { key: string; label: string; hidden: boolean }[];
}

export interface OutputFilterDrawerProps {
  /** `workflowViewAddressKey()` of the run being shown. */
  addressKey: string;
  facets: OutputFilterFacets;
  steps: readonly OutputFilterDrawerStep[];
  /** From the row builder; hidden steps' rows are never built, so left out. */
  contentRowCount: number;
  visibleContentRowCount: number;
  /** The output header is narrow: take the whole pane width. */
  isNarrow: boolean;
  onClose: () => void;
  /** Playing its exit animation: inert, and gone when the animation ends. */
  closing?: boolean;
  /** From `usePresence`: unmounts the drawer when its exit animation ends. */
  onAnimationEnd?: React.AnimationEventHandler<HTMLElement>;
  /** Scroll to a subagent's spawn card. */
  onScrollToSubagent: (groupKey: string) => void;
}

const SCOPE_OPTIONS: ReadonlyArray<{
  value: OutputSubagentScope;
  label: string;
}> = [
  { value: OUTPUT_SUBAGENT_SCOPES.ALL, label: "All" },
  { value: OUTPUT_SUBAGENT_SCOPES.MAIN, label: "Main agent" },
  { value: OUTPUT_SUBAGENT_SCOPES.SUBAGENTS, label: "Subagents" },
];

const STATE_DOT_CLASS: Record<SubagentSpawnState, string> = {
  [SUBAGENT_SPAWN_STATES.RUNNING]: "bg-(--status-info)",
  [SUBAGENT_SPAWN_STATES.COMPLETED]: "bg-(--status-success)",
  [SUBAGENT_SPAWN_STATES.FAILED]: "bg-(--status-error)",
};

const SUBAGENT_STATE_LABELS: Record<SubagentSpawnState, string> = {
  [SUBAGENT_SPAWN_STATES.RUNNING]: "Running",
  [SUBAGENT_SPAWN_STATES.COMPLETED]: "Completed",
  [SUBAGENT_SPAWN_STATES.FAILED]: "Failed",
};

/** A child attempt's state in the subagents' vocabulary: dot colour and label. */
function childStateDisplay(state: ExecutionState): {
  label: string;
  dotClass: string;
} {
  switch (state) {
    case EXECUTION_STATES.COMPLETED:
      return {
        label: "Completed",
        dotClass: STATE_DOT_CLASS[SUBAGENT_SPAWN_STATES.COMPLETED],
      };
    case EXECUTION_STATES.ERROR:
      return {
        label: "Failed",
        dotClass: STATE_DOT_CLASS[SUBAGENT_SPAWN_STATES.FAILED],
      };
    case EXECUTION_STATES.RUNNING:
    case EXECUTION_STATES.PAUSING:
    case EXECUTION_STATES.CANCELLING:
      return {
        label: state === EXECUTION_STATES.RUNNING ? "Running" : "Stopping",
        dotClass: STATE_DOT_CLASS[SUBAGENT_SPAWN_STATES.RUNNING],
      };
    case EXECUTION_STATES.PAUSED:
      return { label: "Paused", dotClass: "bg-description-fg" };
    case EXECUTION_STATES.STOPPED:
      return { label: "Stopped", dotClass: "bg-description-fg" };
    default:
      return { label: "Idle", dotClass: "bg-description-fg" };
  }
}

/**
 * An Escape that belongs to the drawer: one not pressed inside a dialog, the
 * output find bar or the step editor, which keep their own Escape.
 */
function isDrawerEscape(event: KeyboardEvent): boolean {
  if (event.key !== KEYBOARD_KEYS.ESCAPE || event.defaultPrevented) {
    return false;
  }
  const target = event.target;
  return !(
    target instanceof Element &&
    target.closest(
      `[role="dialog"], [aria-modal="true"], [role="search"], #${EDITOR_SECTION_ID}`
    )
  );
}

// Touchscreens (pointer: coarse) get taller rows and always-visible
// Only buttons: a hover-revealed button only appears there
// after a first tap on its row. The drawer is a `cy-touch-text` scope, so its
// text is already one size larger.
const ROW_CLASS =
  "flex min-h-6 items-center gap-1.5 pointer-coarse:min-h-(--cy-touch-target) pointer-coarse:gap-2.5";

const SECONDARY_BUTTON_CLASS =
  "shrink-0 rounded-sm border border-btn-border bg-btn-secondary-bg text-btn-secondary-fg hover:bg-btn-secondary-hover";

const ONLY_BUTTON_CLASS = `${SECONDARY_BUTTON_CLASS} px-1.5 text-xxs leading-5 opacity-0 focus-visible:opacity-100 group-hover:opacity-100 group-focus-within:opacity-100 pointer-coarse:h-8 pointer-coarse:px-3 pointer-coarse:opacity-100`;

const SECTION_HEADING_CLASS =
  "text-xs font-semibold uppercase tracking-wide text-description-fg";

function CheckRow({
  id,
  checked,
  label,
  onChange,
  children,
  indent = 0,
  disabled = false,
  title,
}: {
  id: string;
  checked: boolean;
  label: string;
  onChange: () => void;
  children?: React.ReactNode;
  indent?: number;
  disabled?: boolean;
  title?: string;
}) {
  return (
    <div
      className={`group ${ROW_CLASS}`}
      style={indent > 0 ? { paddingLeft: `${indent * 12}px` } : undefined}
    >
      <input
        id={id}
        type="checkbox"
        checked={checked}
        onChange={onChange}
        aria-label={label}
        disabled={disabled}
        title={title}
      />
      {children}
    </div>
  );
}

function GroupCheckbox({
  id,
  label,
  checkedCount,
  total,
  onChange,
}: {
  id?: string;
  label: string;
  checkedCount: number;
  total: number;
  onChange: () => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) {
      ref.current.indeterminate = checkedCount > 0 && checkedCount < total;
    }
  }, [checkedCount, total]);
  return (
    <input
      id={id}
      ref={ref}
      type="checkbox"
      checked={checkedCount === total}
      onChange={onChange}
      aria-label={label}
    />
  );
}

/**
 * The Output pane's Filter drawer. It docks inside the output section, so the
 * rows turn into stubs beside it as boxes are ticked. Kinds are saved as the
 * `ui.outputHiddenEventKinds` setting; every other dimension is per run and
 * lives in `uiStore`'s output filters.
 */
export const OutputFilterDrawer: React.FC<OutputFilterDrawerProps> = ({
  addressKey,
  facets,
  steps,
  contentRowCount,
  visibleContentRowCount,
  isNarrow,
  onClose,
  closing = false,
  onAnimationEnd,
  onScrollToSubagent,
}) => {
  const entry = useUiStore((s) =>
    getOutputFilterEntry(s.outputFilters, addressKey)
  );
  const toggleHiddenOutputTarget = useUiStore(
    (s) => s.toggleHiddenOutputTarget
  );
  const setOutputAttemptHidden = useUiStore((s) => s.setOutputAttemptHidden);
  const setSubagentScope = useUiStore((s) => s.setSubagentScope);
  const toggleHiddenSubagent = useUiStore((s) => s.toggleHiddenSubagent);
  const soloSubagent = useUiStore((s) => s.soloSubagent);
  const setHiddenChildOutputs = useUiStore((s) => s.setHiddenChildOutputs);
  const toggleHiddenChildOutput = useUiStore((s) => s.toggleHiddenChildOutput);
  const { hiddenEventKinds, toggle, set, solo, clear, clearAll } =
    useOutputEventKindFilter();

  // Capture phase and preventDefault: focus mode's own Escape handler runs on
  // the same document and skips a key already claimed, so Escape closes the
  // drawer first and a second press leaves focus mode.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (closing || !isDrawerEscape(event)) return;
      event.preventDefault();
      onClose();
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [closing, onClose]);

  const drawerRef = useRef<HTMLElement>(null);
  useEffect(() => {
    drawerRef.current?.focus({ preventScroll: true });
  }, []);

  const hiddenKinds = useMemo(
    () => new Set<HistoryEventKind>(hiddenEventKinds),
    [hiddenEventKinds]
  );
  const kindGroups = useMemo(() => {
    const groups = new Map<string, HistoryEventKind[]>();
    for (const option of EVENT_KIND_OPTIONS) {
      const list = groups.get(option.group) ?? [];
      list.push(option.value);
      groups.set(option.group, list);
    }
    return groups;
  }, []);
  const toggleKindGroup = (kinds: readonly HistoryEventKind[]) => {
    const allShown = kinds.every((kind) => !hiddenKinds.has(kind));
    set(
      allShown
        ? [
            ...hiddenEventKinds,
            ...kinds.filter((kind) => !hiddenKinds.has(kind)),
          ]
        : hiddenEventKinds.filter((kind) => !kinds.includes(kind))
    );
  };

  const hiddenSubagents = useMemo(
    () => new Set(entry.hiddenSubagentKeys),
    [entry.hiddenSubagentKeys]
  );
  const allSubagentKeys = useMemo(
    () => facets.subagents.map((subagent) => subagent.groupKey),
    [facets.subagents]
  );
  const subagentsByStep = useMemo(() => {
    const groups = new Map<string, typeof facets.subagents>();
    for (const subagent of facets.subagents) {
      const list = groups.get(subagent.targetKey) ?? [];
      groups.set(subagent.targetKey, [...list, subagent]);
    }
    return [...groups.values()];
  }, [facets]);

  const hiddenChildKeys = useMemo(
    () => new Set(entry.hiddenChildOutputKeys),
    [entry.hiddenChildOutputKeys]
  );
  const childKeys = useMemo(
    () => facets.childAttempts.map((attempt) => attempt.key),
    [facets.childAttempts]
  );
  const shownChildCount = childKeys.filter(
    (key) => !hiddenChildKeys.has(key)
  ).length;

  const hiddenStepCount = steps.filter((step) => step.hidden).length;
  const hiddenAttemptCount = steps.reduce(
    (count, step) =>
      count +
      (step.hidden
        ? 0
        : (step.attempts ?? []).filter((attempt) => attempt.hidden).length),
    0
  );
  const hiddenSummary = [
    hiddenStepCount > 0
      ? `${hiddenStepCount} ${hiddenStepCount === 1 ? "step" : "steps"}`
      : undefined,
    hiddenAttemptCount > 0
      ? `${hiddenAttemptCount} ${hiddenAttemptCount === 1 ? "attempt" : "attempts"}`
      : undefined,
  ]
    .filter(Boolean)
    .join(" and ");
  const hasActiveFilter =
    countActiveOutputFilterDimensions(entry, hiddenEventKinds.length) > 0;

  // The outer box holds the drawer's place and clips it, so the slide down
  // from above (the workspace viewer's modal-enter/-exit) never paints over
  // the output header.
  return (
    <div
      className={`absolute inset-y-0 z-drawer overflow-hidden ${
        isNarrow ? "inset-x-0" : "right-(--cy-output-minimap-width) w-70"
      }`}
    >
      <aside
        ref={drawerRef}
        tabIndex={-1}
        aria-label="Output filters"
        inert={closing}
        onAnimationEnd={onAnimationEnd}
        className={`cy-touch-text flex h-full flex-col border-l border-panel-border bg-panel-bg outline-hidden ${
          closing
            ? "animate-modal-exit motion-reduce:invisible"
            : "motion-safe:animate-modal-enter"
        }`}
      >
        <div className="cy-panel-header justify-between px-2">
          <div className="flex items-center gap-1 text-description-fg">
            <Icon name="filter" />
            <span className="ml-0.5 text-sm font-semibold uppercase tracking-wide">
              Filter output
            </span>
          </div>
          <ExitButton
            onClick={onClose}
            title="Close output filters"
            aria-label="Close output filters"
          />
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2 text-sm">
          <section aria-labelledby="output-filter-kinds" className="mb-3">
            <div className="flex items-center justify-between">
              <h3 id="output-filter-kinds" className={SECTION_HEADING_CLASS}>
                Event types
              </h3>
              {hiddenEventKinds.length > 0 && (
                <button
                  type="button"
                  onClick={clear}
                  className="cy-touch-hit text-xxs text-link-fg hover:underline"
                >
                  Reset
                </button>
              )}
            </div>
            <p className="mb-1 text-xxs text-description-fg">
              These apply to every run. They are saved as the
              ui.outputHiddenEventKinds setting.
            </p>
            {[...kindGroups].map(([group, kinds]) => {
              const shown = kinds.filter((kind) => !hiddenKinds.has(kind));
              return (
                <div key={group} className="mb-1.5">
                  <label
                    className={`${ROW_CLASS} text-xs font-medium text-description-fg`}
                  >
                    <GroupCheckbox
                      label={`${group} events`}
                      checkedCount={shown.length}
                      total={kinds.length}
                      onChange={() => toggleKindGroup(kinds)}
                    />
                    {group}
                  </label>
                  {EVENT_KIND_OPTIONS.filter(
                    (option) => option.group === group
                  ).map((option) => {
                    const count = facets.kinds.get(option.value)?.total ?? 0;
                    const id = `output-filter-kind-${option.value}`;
                    return (
                      <div
                        key={option.value}
                        className={`group ${ROW_CLASS} pl-4 ${count === 0 ? "opacity-50" : ""}`}
                        data-dimmed={count === 0 ? "true" : undefined}
                      >
                        <input
                          id={id}
                          type="checkbox"
                          checked={!hiddenKinds.has(option.value)}
                          onChange={() => toggle(option.value)}
                          aria-label={option.label}
                          aria-describedby={`${id}-count`}
                        />
                        <label
                          htmlFor={id}
                          className={`min-w-0 flex-1 truncate rounded-full px-2 py-0.5 text-xxs font-medium pointer-coarse:py-1 ${option.badgeClassName}`}
                        >
                          {option.label}
                        </label>
                        <span
                          id={`${id}-count`}
                          className="text-xxs tabular-nums text-description-fg"
                          title={`${count} ${count === 1 ? "event" : "events"}`}
                        >
                          {count}
                        </span>
                        <button
                          type="button"
                          onClick={() => solo(option.value)}
                          aria-label={`Show only ${option.label}`}
                          className={ONLY_BUTTON_CLASS}
                        >
                          Only
                        </button>
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </section>

          {facets.subagents.length > 0 && (
            <section aria-labelledby="output-filter-subagents" className="mb-3">
              <h3
                id="output-filter-subagents"
                className={SECTION_HEADING_CLASS}
              >
                Subagents
              </h3>
              <div
                role="radiogroup"
                aria-label="Subagent scope"
                className="my-1 flex overflow-hidden rounded-sm border border-btn-border"
              >
                {SCOPE_OPTIONS.map((option) => {
                  const selected = entry.subagentScope === option.value;
                  return (
                    <button
                      key={option.value}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      onClick={() => setSubagentScope(addressKey, option.value)}
                      className={`flex-1 px-2 py-0.5 text-xs pointer-coarse:min-h-8 ${
                        selected
                          ? "bg-btn-bg text-btn-fg"
                          : "bg-btn-secondary-bg text-btn-secondary-fg hover:bg-btn-secondary-hover"
                      }`}
                    >
                      {option.label}
                    </button>
                  );
                })}
              </div>
              {subagentsByStep.map((group) => (
                <div key={group[0].targetKey} className="mb-1">
                  <div className="text-xs font-medium text-description-fg pointer-coarse:pt-1">
                    {group[0].stepLabel}
                  </div>
                  {group.map((subagent) => {
                    const id = `output-filter-subagent-${subagent.groupKey}`;
                    // Hiding a subagent hides its descendants (Decision 2).
                    const hiddenWithParent = subagentAncestorKeys(
                      facets.subagents,
                      subagent
                    ).some((key) => hiddenSubagents.has(key));
                    return (
                      <CheckRow
                        key={subagent.groupKey}
                        id={id}
                        checked={
                          !hiddenWithParent &&
                          !hiddenSubagents.has(subagent.groupKey)
                        }
                        disabled={hiddenWithParent}
                        title={
                          hiddenWithParent
                            ? "Hidden with its parent subagent"
                            : undefined
                        }
                        label={`Show output of subagent ${subagent.name}`}
                        onChange={() =>
                          toggleHiddenSubagent(addressKey, subagent.groupKey)
                        }
                        indent={subagent.depth}
                      >
                        <span
                          role="img"
                          aria-label={
                            SUBAGENT_STATE_LABELS[
                              subagent.state ?? SUBAGENT_SPAWN_STATES.RUNNING
                            ]
                          }
                          title={
                            SUBAGENT_STATE_LABELS[
                              subagent.state ?? SUBAGENT_SPAWN_STATES.RUNNING
                            ]
                          }
                          className={`h-2 w-2 shrink-0 rounded-full ${
                            STATE_DOT_CLASS[
                              subagent.state ?? SUBAGENT_SPAWN_STATES.RUNNING
                            ]
                          }`}
                        />
                        <button
                          type="button"
                          onClick={() => onScrollToSubagent(subagent.groupKey)}
                          title={`Go to ${subagent.name}`}
                          aria-label={`Go to subagent ${subagent.name}`}
                          className="min-w-0 flex-1 self-stretch truncate text-left hover:underline"
                        >
                          {subagent.name}
                          <span className="ml-1 text-xxs text-description-fg">
                            {formatSubagentShortHandle(subagent.ordinal)}
                          </span>
                        </button>
                        <span
                          className="text-xxs tabular-nums text-description-fg"
                          title={`${subagent.rowCount} events`}
                        >
                          {subagent.rowCount}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            soloSubagent(
                              addressKey,
                              subagent.groupKey,
                              allSubagentKeys
                            )
                          }
                          aria-label={`Show only subagent ${subagent.name}`}
                          className={ONLY_BUTTON_CLASS}
                        >
                          Only
                        </button>
                      </CheckRow>
                    );
                  })}
                </div>
              ))}
            </section>
          )}

          {facets.childAttempts.length > 0 && (
            <section aria-labelledby="output-filter-children" className="mb-3">
              <div className={ROW_CLASS}>
                <GroupCheckbox
                  label="All sub-workflow output"
                  checkedCount={shownChildCount}
                  total={childKeys.length}
                  onChange={() =>
                    setHiddenChildOutputs(
                      addressKey,
                      childKeys,
                      shownChildCount === childKeys.length
                    )
                  }
                />
                <h3
                  id="output-filter-children"
                  className={SECTION_HEADING_CLASS}
                >
                  Sub-workflows
                </h3>
              </div>
              {facets.childAttempts.map((attempt) => {
                const state = childStateDisplay(attempt.state);
                return (
                  <div key={attempt.key} className={ROW_CLASS}>
                    <input
                      id={`output-filter-child-${attempt.key}`}
                      type="checkbox"
                      checked={!hiddenChildKeys.has(attempt.key)}
                      onChange={() =>
                        toggleHiddenChildOutput(addressKey, attempt.key)
                      }
                      aria-label={`Show output of ${attempt.name}, ${attempt.stepHandle}, attempt ${attempt.attempt}`}
                    />
                    <span
                      role="img"
                      aria-label={state.label}
                      title={state.label}
                      className={`h-2 w-2 shrink-0 rounded-full ${state.dotClass}`}
                    />
                    <label
                      htmlFor={`output-filter-child-${attempt.key}`}
                      className="min-w-0 flex-1 truncate pointer-coarse:py-2"
                    >
                      {attempt.stepHandle} · {attempt.name}
                      <span className="ml-1 text-xxs text-description-fg">
                        attempt {attempt.attempt} · {state.label}
                      </span>
                    </label>
                  </div>
                );
              })}
            </section>
          )}

          {steps.length > 0 && (
            <section aria-labelledby="output-filter-steps" className="mb-3">
              <h3 id="output-filter-steps" className={SECTION_HEADING_CLASS}>
                Steps
              </h3>
              {steps.map((step) => {
                const id = `output-filter-step-${step.key}`;
                const attempts = step.attempts ?? [];
                const visibleAttempts = attempts.filter(
                  (attempt) => !attempt.hidden
                ).length;
                return (
                  <React.Fragment key={step.key}>
                    <div className={ROW_CLASS}>
                      {attempts.length > 1 ? (
                        <GroupCheckbox
                          id={id}
                          label={`Show ${step.label}`}
                          checkedCount={step.hidden ? 0 : visibleAttempts}
                          total={attempts.length}
                          onChange={() => {
                            if (step.stepHidden) {
                              toggleHiddenOutputTarget(addressKey, step.key);
                            } else if (visibleAttempts === attempts.length) {
                              toggleHiddenOutputTarget(addressKey, step.key);
                            } else {
                              attempts.forEach((attempt) =>
                                setOutputAttemptHidden(
                                  addressKey,
                                  step.key,
                                  attempt.key,
                                  attempts.map(({ key }) => key),
                                  false
                                )
                              );
                            }
                          }}
                        />
                      ) : (
                        <input
                          id={id}
                          type="checkbox"
                          checked={!step.hidden}
                          onChange={() =>
                            toggleHiddenOutputTarget(addressKey, step.key)
                          }
                          aria-label={`Show ${step.label}`}
                        />
                      )}
                      <label
                        htmlFor={id}
                        className="min-w-0 flex-1 truncate pointer-coarse:py-2"
                      >
                        {step.label}
                      </label>
                    </div>
                    {attempts.length > 1 &&
                      attempts.map((attempt) => (
                        <div
                          key={attempt.key}
                          className={ROW_CLASS}
                          style={{ paddingLeft: "12px" }}
                        >
                          <input
                            id={`output-filter-attempt-${attempt.key}`}
                            type="checkbox"
                            checked={!step.hidden && !attempt.hidden}
                            onChange={() =>
                              setOutputAttemptHidden(
                                addressKey,
                                step.key,
                                attempt.key,
                                attempts.map(({ key }) => key),
                                !attempt.hidden
                              )
                            }
                            aria-label={`Show ${attempt.label} for ${step.label}`}
                          />
                          <label
                            htmlFor={`output-filter-attempt-${attempt.key}`}
                            className="min-w-0 flex-1 truncate pointer-coarse:py-2"
                          >
                            {attempt.label}
                          </label>
                        </div>
                      ))}
                  </React.Fragment>
                );
              })}
            </section>
          )}
        </div>

        <div className="flex shrink-0 items-center justify-between gap-2 border-t border-panel-border px-3 py-2 text-xs text-description-fg">
          <span>
            Showing {visibleContentRowCount} of {contentRowCount} events
            {hiddenSummary ? ` · ${hiddenSummary} hidden` : ""}
          </span>
          <button
            type="button"
            onClick={() => clearAll(addressKey)}
            disabled={!hasActiveFilter}
            className={`${SECONDARY_BUTTON_CLASS} px-2 py-0.5 disabled:cursor-default disabled:opacity-50 pointer-coarse:h-8 pointer-coarse:px-3`}
          >
            Clear all
          </button>
        </div>
      </aside>
    </div>
  );
};
