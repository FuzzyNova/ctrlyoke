import {
  isMultiStepInlineDefinition,
  type AuthoredInlineWorkflowDefinition,
  type InlinePathSegment,
  type InlinePendingWrapper,
  type MultiStepInlineDefinition,
  type PromptFile,
  type RunRef,
  type WorkflowKey,
  type WorkflowStep,
} from "../../types/CtrlYokeTypes";
import {
  INLINE_PROJECTION_READ_ONLY_MESSAGES,
  INLINE_PROJECTION_READ_ONLY_REASONS,
  STEP_KEY_FORMAT,
  STEP_TYPES,
} from "../../types/DashboardConstants";
import type { InlineProjectionReadOnlyState } from "../../types/WebviewMessageTypes";
import {
  FINAL_STEP_LABEL,
  formatStepTargetLabel,
} from "../../utils/FinalStepLabels";
import { summarizeInlineWorkflowDefinition } from "../../utils/InlineWorkflowSummary";
import { hasStarted } from "../../utils/StepStatusDerivation";

/**
 * Pure helpers behind re-resolving a client's projection stack against its
 * base (design §3, "Read-only when the parent step starts" and "Failed or
 * unavailable parents"). Nothing here reads disk.
 */

/**
 * The shape of one definition level as far as a positional segment can tell:
 * per queue position, the step's kind and name, plus the parallel-group
 * boundaries. Content edits (prompt text, settings, a nested definition) leave
 * it unchanged; an insert, delete or reorder changes it.
 */
export interface LevelTopology {
  tokens: string[];
  stepIds: string[];
}

const INLINE_WRAPPER_KIND = "workflow-inline";

function stepKindToken(step: WorkflowStep | undefined): string {
  if (!step) return "";
  const kind =
    step.type === STEP_TYPES.WORKFLOW
      ? typeof step.workflow === "string"
        ? "workflow-file"
        : INLINE_WRAPPER_KIND
      : (step.type ?? STEP_TYPES.PROMPT);
  const name = typeof step.name === "string" ? step.name : "";
  return `${kind}:${name}`;
}

/** The topology of a projected (flat, positionally identified) definition. */
export function levelTopology(definition: PromptFile): LevelTopology {
  const steps = definition.steps ?? [];
  return {
    tokens: steps.map(stepKindToken),
    stepIds: steps.map((step) => step._runtime?.stepId ?? ""),
  };
}

/**
 * Whether the positional `segment` still names the step it named when
 * `previous` was recorded. Every position before the segment's must hold the
 * same kind of step under the same positional key: an insert, delete or
 * reorder there moves the step the segment used to name, and the projection
 * must not silently follow a different step under the same breadcrumb (design
 * §3). Changes after the segment cannot move it. A different inline wrapper at
 * the segment's own position is a move too; no inline wrapper there at all is
 * left to resolution, which reports the wrapper as removed. A `finalStep`
 * segment is not positional.
 */
export function segmentKeptPlace(
  previous: LevelTopology | undefined,
  current: LevelTopology,
  segment: InlinePathSegment
): boolean {
  if (segment === STEP_KEY_FORMAT.FINAL_STEP || !previous) return true;
  const index = previous.stepIds.indexOf(segment);
  if (index < 0) return false;
  for (let position = 0; position < index; position++) {
    if (
      previous.stepIds[position] !== current.stepIds[position] ||
      previous.tokens[position] !== current.tokens[position]
    ) {
      return false;
    }
  }
  const now = current.tokens[index];
  return (
    now === undefined ||
    !now.startsWith(`${INLINE_WRAPPER_KIND}:`) ||
    (current.stepIds[index] === segment && now === previous.tokens[index])
  );
}

/** The step a segment names in a flat definition, inline or not. */
export function stepAtSegment(
  definition: PromptFile,
  segment: InlinePathSegment
): WorkflowStep | undefined {
  return segment === STEP_KEY_FORMAT.FINAL_STEP
    ? definition.finalStep
    : definition.steps?.find((step) => step._runtime?.stepId === segment);
}

/** One-line summary of an authored inline definition ("Inline workflow: 2 steps"). */
export function summarizeAuthoredInline(
  authored: AuthoredInlineWorkflowDefinition
): string {
  return summarizeInlineWorkflowDefinition(
    isMultiStepInlineDefinition(authored)
      ? authored
      : ({ steps: [authored] } as unknown as MultiStepInlineDefinition)
  );
}

/**
 * The breadcrumb label of the wrapper `segment` names in `parent`: its own
 * name, otherwise its position ("Step 3", or "Final Step").
 */
export function wrapperLabel(
  parent: PromptFile,
  segment: InlinePathSegment
): string {
  const step = stepAtSegment(parent, segment);
  if (typeof step?.name === "string" && step.name.trim().length > 0) {
    return step.name;
  }
  if (segment === STEP_KEY_FORMAT.FINAL_STEP) return FINAL_STEP_LABEL;
  const index = (parent.steps ?? []).findIndex(
    (candidate) => candidate._runtime?.stepId === segment
  );
  return index < 0 ? segment : formatStepTargetLabel(false, index);
}

/** The breadcrumb label of an uncommitted frame, from its step-editor draft. */
export function pendingWrapperLabel(pending: InlinePendingWrapper): string {
  const name = pending.wrapperFields.name;
  if (typeof name === "string" && name.trim().length > 0) return name;
  return "finalStep" in pending.placement
    ? FINAL_STEP_LABEL
    : formatStepTargetLabel(false, pending.placement.afterIndex + 1);
}

/** The run a sub-workflow step launched, as its `_runtime` records it. */
export interface LaunchedChildRun {
  workflowKey?: WorkflowKey;
  runRef: RunRef;
}

export function launchedChildRun(
  step: WorkflowStep | undefined
): LaunchedChildRun | undefined {
  const runtime = step?._runtime as
    { childWorkflowKey?: WorkflowKey; childRunRef?: RunRef } | undefined;
  if (!runtime?.childRunRef) return undefined;
  return {
    runRef: runtime.childRunRef,
    ...(runtime.childWorkflowKey
      ? { workflowKey: runtime.childWorkflowKey }
      : {}),
  };
}

/**
 * Whether a level-1 wrapper has started, and so freezes every frame of the
 * stack. Undefined while the wrapper is still editable.
 */
export function wrapperReadOnlyState(
  wrapper: WorkflowStep | undefined,
  childRun: { workflowKey: WorkflowKey; runRef: RunRef } | undefined
): InlineProjectionReadOnlyState | undefined {
  if (!hasStarted(wrapper)) return undefined;
  if (childRun) {
    const reason = INLINE_PROJECTION_READ_ONLY_REASONS.STEP_STARTED;
    return {
      reason,
      message: INLINE_PROJECTION_READ_ONLY_MESSAGES[reason],
      childRun,
    };
  }
  // A step that ended (failed or skipped) without ever launching its child
  // has no run to link to. One that is still starting gets its link on the
  // next re-resolution, once the launch records it.
  const reason =
    wrapper?._runtime?.completedAt !== undefined && !launchedChildRun(wrapper)
      ? INLINE_PROJECTION_READ_ONLY_REASONS.ENDED_BEFORE_CHILD_RUN
      : INLINE_PROJECTION_READ_ONLY_REASONS.STEP_STARTED;
  return { reason, message: INLINE_PROJECTION_READ_ONLY_MESSAGES[reason] };
}
