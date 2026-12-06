import React from "react";
import type {
  AuthoredInlineWorkflowDefinition,
  WorktreePresets,
} from "@root/types/CtrlYokeTypes";
import {
  INLINE_WORKFLOW_CARD_TEXT,
  INLINE_WORKFLOW_CARD_WORKTREE_LABELS,
  FILE_WORKFLOW_TEXT,
} from "@root/types/DashboardConstants";
import { describeInlineWorkflowDefinition } from "@root/utils/InlineWorkflowSummary";
import { Button } from "../shared/Button";
import { fileSourceMarker } from "@utils/subWorkflowDisplay";
import type { ResolvedWorkflowSourceState } from "@root/types/DashboardConstants";

type InlineWorkflowSummaryCardProps = {
  definition: AuthoredInlineWorkflowDefinition;
  presets?: Readonly<WorktreePresets>;
  filePath?: string;
  sourceState?: ResolvedWorkflowSourceState;
  /** Opens the inline workflow's projection. */
  onEdit: () => void;
  /**
   * Replaces Edit once the step has started: a link to its child run, or the
   * note that it has none yet.
   */
  started?: {
    /** The step launched a child run (the card then shows no note). */
    hasChildRun: boolean;
    /** Opens that run; null when no run on screen can name it (a draft). */
    onViewRun?: (() => void) | null;
    /** The step is still running, so its child has not launched yet (not "never launched"). */
    childRunPending?: boolean;
  };
  /** Room for further actions beside Edit (Extract, Copy, Refresh). */
  children?: React.ReactNode;
} & (
  | { disabled: true; disabledReason: string }
  | { disabled?: false; disabledReason?: never }
);

/** Control ids, kept as literals in webview source (see `SUB_WORKFLOW_EDITOR_CONTROL_IDS`). */
export const INLINE_WORKFLOW_CARD_CONTROL_IDS = {
  edit: "inline-workflow-edit",
} as const;

const ROW_CLASS = "flex items-baseline gap-2 text-xs";
const LABEL_CLASS = "w-20 shrink-0 text-description-fg";

/**
 * What an inline workflow step holds, with the way into editing it (design §6):
 * its step count, harness, worktree and final step, and **Edit inline
 * workflow →**. A step that has started shows its child run's link instead.
 */
export const InlineWorkflowSummaryCard: React.FC<
  InlineWorkflowSummaryCardProps
> = ({
  definition,
  presets,
  filePath,
  sourceState,
  onEdit,
  disabled = false,
  disabledReason,
  started,
  children,
}) => {
  const summary = describeInlineWorkflowDefinition(definition, presets);
  const sourceMarker = fileSourceMarker(sourceState);
  const worktree =
    summary.worktreeWarning ??
    (summary.worktreePlacement
      ? INLINE_WORKFLOW_CARD_WORKTREE_LABELS[summary.worktreePlacement]
      : "");
  return (
    <div
      className="flex flex-col gap-2 rounded-sm border border-panel-border p-3"
      data-testid="inline-workflow-summary-card"
    >
      <div className="text-xs font-medium text-foreground">
        {filePath ? FILE_WORKFLOW_TEXT.TITLE : INLINE_WORKFLOW_CARD_TEXT.TITLE}
      </div>
      <dl className="m-0 flex flex-col gap-1">
        <div className={ROW_CLASS}>
          <dt className={LABEL_CLASS}>
            {INLINE_WORKFLOW_CARD_TEXT.STEPS_LABEL}
          </dt>
          <dd className="m-0">
            {summary.stepCount}
            {sourceMarker && ` · ${sourceMarker}`}
          </dd>
        </div>
        <div className={ROW_CLASS}>
          <dt className={LABEL_CLASS}>
            {INLINE_WORKFLOW_CARD_TEXT.HARNESS_LABEL}
          </dt>
          <dd className="m-0">
            {summary.harness ?? INLINE_WORKFLOW_CARD_TEXT.HARNESS_INHERITED}
          </dd>
        </div>
        <div className={ROW_CLASS}>
          <dt className={LABEL_CLASS}>
            {INLINE_WORKFLOW_CARD_TEXT.WORKTREE_LABEL}
          </dt>
          <dd className="m-0">
            {summary.worktreeBranch
              ? `${worktree}: ${summary.worktreeBranch}`
              : worktree}
          </dd>
        </div>
        <div className={ROW_CLASS}>
          <dt className={LABEL_CLASS}>
            {INLINE_WORKFLOW_CARD_TEXT.FINAL_STEP_LABEL}
          </dt>
          <dd className="m-0">
            {summary.hasFinalStep
              ? INLINE_WORKFLOW_CARD_TEXT.FINAL_STEP_YES
              : INLINE_WORKFLOW_CARD_TEXT.FINAL_STEP_NO}
          </dd>
        </div>
      </dl>
      <div className="flex flex-wrap items-center gap-2">
        {started ? (
          started.hasChildRun ? (
            started.onViewRun ? (
              <Button
                variant="secondary"
                size="sm"
                onClick={started.onViewRun}
                title={INLINE_WORKFLOW_CARD_TEXT.VIEW_RUN_TITLE}
              >
                {INLINE_WORKFLOW_CARD_TEXT.VIEW_RUN}{" "}
                {INLINE_WORKFLOW_CARD_TEXT.EDIT_ARROW}
              </Button>
            ) : null
          ) : (
            <span
              className="text-xs text-description-fg"
              title={INLINE_WORKFLOW_CARD_TEXT.STARTED_TITLE}
            >
              {started.childRunPending
                ? INLINE_WORKFLOW_CARD_TEXT.CHILD_RUN_PENDING
                : INLINE_WORKFLOW_CARD_TEXT.NO_CHILD_RUN}
            </span>
          )
        ) : (
          <Button
            id={INLINE_WORKFLOW_CARD_CONTROL_IDS.edit}
            variant="secondary"
            size="sm"
            onClick={onEdit}
            disabled={disabled}
            title={disabled ? disabledReason : undefined}
          >
            {filePath
              ? FILE_WORKFLOW_TEXT.EDIT
              : INLINE_WORKFLOW_CARD_TEXT.EDIT}{" "}
            {INLINE_WORKFLOW_CARD_TEXT.EDIT_ARROW}
          </Button>
        )}
        {children}
      </div>
    </div>
  );
};
