import { getEmptyStepLabel } from "@utils/stepLabels";
import { dropdownBorderClass } from "@utils/dropdownValidation";
import { useLinkedPreset } from "@hooks/useLinkedPreset";
import { LinkedPresetChip } from "./LinkedPresetChip";
import { InlineTestRunBadge } from "./InlineTestRunBadge";
import {
  SubWorkflowChipFooter,
  SubWorkflowStatsRow,
  SubWorkflowSubtitleLine,
} from "./SubWorkflowStepDetails";
import { SubWorkflowOpenButton } from "./SubWorkflowOpenButton";
import { openSubWorkflowTarget } from "@utils/subWorkflowOpenTarget";
import { matchesAltShortcut } from "@utils/altShortcuts";
import { getVsCodeApi } from "@hooks/useVsCodeApi";
import {
  useDisplayedStepName,
  useSubWorkflowStepCard,
} from "@hooks/useSubWorkflowStepCard";
import { useInlineTestRunBadge } from "@hooks/useInlineTestRunBadge";
import React from "react";
import { useLongPress } from "../../hooks/useLongPress";
import { StatusIcon } from "./StatusIcon";
import { ExecutingStepHighlight } from "./ExecutingStepHighlight";
import { StepDetailRows } from "./StepDetailRows";
import { ContextWindowBar } from "./ContextWindowBar";
import { resolveEffectiveContextWindow } from "@utils/tokenUtils";
import { resolveDisplayedAttemptTokens } from "@root/utils/TokenUsage";
import type { StepOverrideChip } from "./StepDetailRows";
import {
  FINAL_STEP_PHASES,
  STEP_STATUS,
  type HarnessId,
  type StepStatus,
  type FinalStepPhase,
} from "../../types/messages";
import type { CliOutput, WorkflowStep } from "../../store/workflowStore";
import {
  KEYBOARD_KEYS,
  STEP_KEY_FORMAT,
  STEP_TYPES,
  SUB_WORKFLOW_OPEN_SHORTCUT,
} from "@root/types/DashboardConstants";
import {
  assertNever,
  getExecutionRuntime,
  getStepType,
  isPromptStep,
  isScriptStep,
  isSubWorkflowStep,
  type PromptStep,
  type AuthoredScriptStep,
  getScriptStepDisplayText,
  type RunWarning,
} from "@root/types/CtrlYokeTypes";
import { Icon } from "../shared/Icon";
import { truncateNormalized } from "@utils/string";
import {
  formatFinalPassBadge,
  formatFinalPassRangeBadge,
  formatFinalPassRangeCompact,
} from "@root/utils/FinalStepLabels";
import {
  describeFinalPassesInView,
  InOutputViewBar,
  useFinalStepPassesInOutputView,
} from "./InOutputView";
import type { OutputAttemptRef } from "@root/types/OutputHistoryTypes";
import { useFinalStepAttemptList } from "@hooks/useFinalStepAttemptList";
import { useRowContextMenu } from "@hooks/useRowContextMenu";
import { StepAttemptList } from "./StepAttemptList";

function getStepDisplayText(
  step: WorkflowStep,
  workflowTitle: string | undefined
): string {
  const emptyLabel = getEmptyStepLabel(step);
  if (emptyLabel) return step.name?.trim() || emptyLabel;
  const stepType = getStepType(step);
  switch (stepType) {
    case STEP_TYPES.PROMPT:
      return step.name ?? (step as PromptStep).prompt;
    case STEP_TYPES.SCRIPT:
      return getScriptStepDisplayText(step as AuthoredScriptStep);
    case STEP_TYPES.WORKFLOW:
      // Titled exactly as its queue card is (`useSubWorkflowStepCard`).
      return workflowTitle ?? "";
    default:
      return assertNever(stepType);
  }
}

interface FinalStepFooterProps {
  finalStep: WorkflowStep | null;
  /** Resolved identity color for the final step, when identity colors are on. */
  stepColor?: string;
  status: StepStatus | null;
  loopCount: number;
  phase: FinalStepPhase | null;
  /**
   * Whether a final-step pass is executing right now (`isFinalStepExecuting`).
   * Draws the same running outline as the queue rows, around the whole footer
   * (expanded details included) — the footer sits apart from the queue, so
   * without it a running final step reads as a finished workflow.
   */
  isExecuting?: boolean;
  isExpanded: boolean;
  isSelected: boolean;
  /** Whether the footer is narrow enough for compact status labels. */
  isNarrow?: boolean;
  isReadOnly: boolean;
  isDisabled: boolean;
  onSelect: () => void;
  /** A click on a row of the passes (or attempts) list. */
  onSelectPass: (loopIndex: number, attempt?: OutputAttemptRef) => void;
  onToggleExpanded: () => void;
  onToggleEnabled: () => void;
  /** Harness ID for the icon shown before the harness label */
  harnessId?: HarnessId;
  /** Resolved harness display name (accounting for workflow/global defaults) */
  harnessLabel?: string;
  /** True when harness is inherited (not set at prompt level) */
  harnessIsDefault?: boolean;
  /** Resolved model display name (accounting for workflow/global defaults) */
  modelLabel?: string;
  /** True when model is inherited (not set at prompt level) */
  modelIsDefault?: boolean;
  /** Latest CLI output of the final step's most recent pass */
  latestOutput?: CliOutput | null;
  /** Live context usage for the current final-step pass. */
  liveContextWindow?: { used: number; size: number };
  /** Prompt-level property overrides to display as compact chips */
  overrides?: StepOverrideChip[];
  /** Right-click context menu handler */
  onContextMenu?: (x: number, y: number) => void;
  /** Warnings the run finished with, shown above the footer's status row. */
  warnings?: readonly RunWarning[];
}

export const FinalStepFooter: React.FC<FinalStepFooterProps> = ({
  finalStep,
  stepColor,
  status,
  loopCount,
  phase,
  isExecuting = false,
  isExpanded,
  isSelected,
  isReadOnly,
  isNarrow = false,
  isDisabled,
  onSelect,
  onSelectPass,
  onToggleExpanded,
  onToggleEnabled,
  harnessId,
  harnessLabel,
  harnessIsDefault,
  modelLabel,
  modelIsDefault,
  latestOutput,
  liveContextWindow,
  overrides,
  onContextMenu,
  warnings = [],
}) => {
  const testRunBadge = useInlineTestRunBadge(
    finalStep && isSubWorkflowStep(finalStep)
      ? STEP_KEY_FORMAT.FINAL_STEP
      : undefined,
    "Final Step"
  );
  const displayedName = useDisplayedStepName(finalStep);
  const subWorkflowCard = useSubWorkflowStepCard(
    finalStep,
    status,
    displayedName,
    true
  );
  const linkedPreset = useLinkedPreset(finalStep);
  const emptyLabel = finalStep ? getEmptyStepLabel(finalStep) : undefined;
  const hasFinalStep = !!finalStep;
  const effectiveStatus: StepStatus = hasFinalStep
    ? (status ?? "pending")
    : "pending";
  const longPressHandlers = useLongPress(onContextMenu);
  const attemptList = useFinalStepAttemptList({
    finalStep,
    status: effectiveStatus,
    loopCount,
    isSelected,
    onSelectPass,
  });
  const attemptListMenu = useRowContextMenu(onContextMenu);
  const dimmedClass = isDisabled && !isSelected ? "opacity-85" : "";
  const contextWindow = resolveEffectiveContextWindow({
    isCurrent: isWorkflowRunningForFinalStep(status, phase),
    liveContextWindow,
    latestOutput,
    runtimeContextWindow: getExecutionRuntime(finalStep ?? undefined),
  });
  // The details panel and the bar are one selectable unit, so hovering either
  // highlights both (matching how selection already highlights both).
  const rowStateClass = isSelected
    ? "bg-list-active-bg text-list-active-fg"
    : "group-hover/final-step:bg-list-hover-bg text-foreground";
  const passesInView = useFinalStepPassesInOutputView(loopCount + 1);
  const finalStepTooltip = hasFinalStep
    ? `Final Step — ${isDisabled ? "Disabled" : "Enabled"}${
        loopCount > 0 ? ` — ${formatFinalPassBadge(loopCount + 1)}` : ""
      }${passesInView ? `\n${describeFinalPassesInView(passesInView)}` : ""}`
    : "Final Step — Not set";

  return (
    <div
      className={`group/final-step relative border-t border-panel-border bg-sidebar-bg shrink-0 cy-no-select ${emptyLabel && !isDisabled ? `border ${dropdownBorderClass(true)}` : ""}`}
    >
      <div
        data-final-step-identity-bar
        className={`absolute left-0 top-0 bottom-0 w-[2px] ${stepColor ? "" : "bg-transparent"}`}
        style={stepColor ? { backgroundColor: stepColor } : undefined}
        aria-hidden="true"
      />
      {/* Just inside the identity bar: the footer has no number column for
          the queue rows' bar to sit beside. */}
      {passesInView && <InOutputViewBar className="left-[2px] w-[3px]" />}
      {/* Sized from this root, so it wraps the expanded details too. */}
      {hasFinalStep && isExecuting && (
        <ExecutingStepHighlight testId="final-step-executing-highlight" />
      )}
      {hasFinalStep && warnings.length > 0 && (
        <div
          role="status"
          data-testid="final-step-warnings"
          className="flex flex-col gap-0.5 border-b border-panel-border px-3 py-1.5 text-xxs text-warning-fg"
        >
          {warnings.map((warning, index) => (
            <div key={index} className="flex items-start gap-1.5">
              <Icon name="codicon-warning" className="mt-px" />
              <span className="min-w-0">{warning.message}</span>
            </div>
          ))}
        </div>
      )}
      {hasFinalStep && isExpanded && finalStep && (
        <div
          className={`px-3 py-2 ${attemptList ? "" : "border-b border-panel-border"} ${rowStateClass} cursor-pointer ${dimmedClass}`}
          role="button"
          tabIndex={0}
          aria-label="Final step"
          onClick={onSelect}
          onKeyDown={(e) => {
            if (
              subWorkflowCard.openTarget &&
              e.target === e.currentTarget &&
              matchesAltShortcut(e, SUB_WORKFLOW_OPEN_SHORTCUT)
            ) {
              e.preventDefault();
              openSubWorkflowTarget(getVsCodeApi(), subWorkflowCard.openTarget);
              return;
            }
            if (e.key === KEYBOARD_KEYS.ENTER || e.key === " ") {
              e.preventDefault();
              onSelect();
            }
          }}
          onContextMenu={
            onContextMenu
              ? (e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  onContextMenu(e.clientX, e.clientY);
                }
              : undefined
          }
          {...longPressHandlers}
        >
          {/* Layout: content column | (context bar) — matches WorkflowStep */}
          <div className="flex items-start gap-2">
            <div className="flex-1 min-w-0">
              {/* Prompt name / text — pl-5 matches StepDetailRows indent */}
              <div
                className={`text-xs leading-relaxed ${emptyLabel && !finalStep.name?.trim() ? "italic text-description-fg" : ""}`}
              >
                {truncateNormalized(
                  getStepDisplayText(finalStep, subWorkflowCard.workflowTitle),
                  72
                )}
              </div>

              {/* Phase badge */}
              {phase && (
                <div className="mt-0.5 text-xxs opacity-75">
                  {phase === FINAL_STEP_PHASES.FINAL_STEP
                    ? "Final Step"
                    : "Queue"}
                </div>
              )}

              {/* Shared metadata rows: harness/model (prompt only), stats, end condition, overrides */}
              <StepDetailRows
                status={effectiveStatus}
                harnessId={isPromptStep(finalStep) ? harnessId : undefined}
                harnessLabel={
                  isPromptStep(finalStep) ? harnessLabel : undefined
                }
                harnessIsDefault={
                  isPromptStep(finalStep) ? harnessIsDefault : undefined
                }
                modelLabel={isPromptStep(finalStep) ? modelLabel : undefined}
                modelIsDefault={
                  isPromptStep(finalStep) ? modelIsDefault : undefined
                }
                latestOutput={latestOutput}
                runtimeMeta={
                  isPromptStep(finalStep)
                    ? {
                        reasoningEffort: finalStep._runtime?.reasoningEffort,
                        sentReasoningEffort:
                          finalStep._runtime?.sentReasoningEffort,
                        reasoningEffortPlanRecorded:
                          finalStep._runtime?.reasoningEffortPlanRecorded,
                        effectiveReasoningEffort:
                          finalStep._runtime?.effectiveReasoningEffort,
                      }
                    : undefined
                }
                isSelected={isSelected}
                hasAttemptList={attemptList !== undefined}
                overrides={isPromptStep(finalStep) ? overrides : undefined}
              />
              {isSubWorkflowStep(finalStep) && (
                <>
                  <SubWorkflowSubtitleLine
                    subtitle={subWorkflowCard.workflowSubtitle}
                    isSelected={isSelected}
                  />
                  <SubWorkflowStatsRow
                    stats={subWorkflowCard.childRunStats}
                    isSelected={isSelected}
                  />
                  <SubWorkflowChipFooter
                    childExecutionState={subWorkflowCard.childExecutionState}
                    worktreeBadge={subWorkflowCard.worktreeBadge}
                    showFailureWarning={subWorkflowCard.showFailureWarning}
                    mergeWarning={subWorkflowCard.mergeWarning}
                    overrides={overrides}
                    childRunsMenu={subWorkflowCard.childRunsMenu}
                  />
                </>
              )}
            </div>
            {subWorkflowCard.openTarget && (
              <SubWorkflowOpenButton target={subWorkflowCard.openTarget} />
            )}
            <ContextWindowBar
              contextWindow={contextWindow}
              attemptTokens={resolveDisplayedAttemptTokens(latestOutput)}
              harnessId={harnessId}
            />
          </div>
        </div>
      )}

      {/* A sibling of the details and the bar, which are `role="button"`s
          and so must not contain other buttons. */}
      {isExpanded && attemptList && (
        <div
          className={`border-b border-panel-border px-3 pb-1.5 ${rowStateClass} ${dimmedClass}`}
          data-testid="final-step-attempts"
          {...attemptListMenu.handlers}
          onClickCapture={(event) => {
            if (attemptListMenu.consumeLongPressClick()) {
              event.stopPropagation();
            }
          }}
        >
          <StepAttemptList {...attemptList} />
        </div>
      )}

      <div
        // Never wider than the panel: an overflowing row would give the
        // whole steps panel a horizontal scrollbar.
        className={`h-[39px] min-w-0 overflow-hidden px-2 flex items-center gap-2 ${rowStateClass} cursor-pointer`}
        role="button"
        tabIndex={0}
        title={finalStepTooltip}
        aria-label="Final step"
        onClick={onSelect}
        onKeyDown={(e) => {
          if (e.key === KEYBOARD_KEYS.ENTER || e.key === " ") {
            e.preventDefault();
            onSelect();
          }
        }}
        onContextMenu={
          onContextMenu
            ? (e) => {
                e.preventDefault();
                e.stopPropagation();
                onContextMenu(e.clientX, e.clientY);
              }
            : undefined
        }
        {...longPressHandlers}
      >
        {hasFinalStep ? (
          <StatusIcon status={effectiveStatus} disabled={isDisabled} />
        ) : (
          // Nothing configured is not the same as configured-but-off, so the
          // empty state shows no status icon (the spacer keeps label alignment).
          <span className="w-4 shrink-0" aria-hidden="true" />
        )}
        <span className="text-xs font-semibold uppercase tracking-wide">
          {"Final Step"}
        </span>
        {hasFinalStep && finalStep && isScriptStep(finalStep) && (
          <span
            className="ml-1 px-1 py-px rounded-sm text-xxs bg-badge-bg text-badge-fg opacity-75 shrink-0"
            title="Script step — runs a shell command"
          >
            script
          </span>
        )}
        {/* Disabled needs no label: the status icon and the warning-colored
            toggle show it, and the tooltip names it. */}
        {!hasFinalStep && (
          <span className="text-xs italic text-description-fg">not set</span>
        )}
        {loopCount > 0 && (
          <span className="ml-1 shrink-0 whitespace-nowrap rounded-sm bg-badge-bg px-1.5 py-px text-xxs text-badge-fg">
            {isNarrow ? loopCount + 1 : formatFinalPassBadge(loopCount + 1)}
          </span>
        )}
        {/* With several passes, name the one being read: the bar alone can't
            tell an earlier pass from the latest. */}
        {loopCount > 0 && passesInView && (
          <span
            className="flex shrink-0 items-center gap-0.5 whitespace-nowrap text-xxs text-foreground"
            data-testid="final-step-passes-in-view"
            title={describeFinalPassesInView(passesInView)}
          >
            <Icon name="codicon-eye" />
            {isNarrow
              ? formatFinalPassRangeCompact(
                  passesInView.first,
                  passesInView.last
                )
              : formatFinalPassRangeBadge(
                  passesInView.first,
                  passesInView.last
                )}
          </span>
        )}
        {hasFinalStep && linkedPreset && (
          <LinkedPresetChip link={linkedPreset} />
        )}
        {testRunBadge && (
          <InlineTestRunBadge
            crumbLabel={testRunBadge.run.crumbLabel}
            onOpen={testRunBadge.open}
          />
        )}
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {hasFinalStep && !isReadOnly && (
            <button
              type="button"
              className={`icon-btn cy-section-header-btn ${isDisabled ? "text-warning-fg hover:text-warning-fg" : ""}`}
              onClick={(e) => {
                e.stopPropagation();
                onToggleEnabled();
              }}
              // Shows the current state, like the editor header's toggle.
              title={
                isDisabled
                  ? "Final step is disabled — click to enable"
                  : "Final step is enabled — click to disable"
              }
              aria-label={
                isDisabled ? "Enable final step" : "Disable final step"
              }
              aria-pressed={isDisabled}
            >
              <Icon
                name={isDisabled ? "codicon-circle-slash" : "codicon-check"}
              />
            </button>
          )}
          {hasFinalStep && (
            <button
              type="button"
              className="icon-btn cy-section-header-btn"
              onClick={(e) => {
                e.stopPropagation();
                onToggleExpanded();
              }}
              title={
                isExpanded
                  ? "Collapse final step details"
                  : "Expand final step details"
              }
              aria-label={
                isExpanded
                  ? "Collapse final step details"
                  : "Expand final step details"
              }
            >
              <Icon
                name={
                  isExpanded ? "codicon-chevron-down" : "codicon-chevron-up"
                }
              />
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

function isWorkflowRunningForFinalStep(
  status: StepStatus | null,
  phase: FinalStepPhase | null
): boolean {
  return (
    status === STEP_STATUS.RUNNING && phase === FINAL_STEP_PHASES.FINAL_STEP
  );
}
