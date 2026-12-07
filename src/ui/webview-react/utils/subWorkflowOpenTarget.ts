/**
 * Where a workflow step's one-click drill-in goes. Shared by the step row's
 * chevron, the final-step card, both step context menus and the step editor's
 * **Edit inline workflow →** / **View run** pair, so they cannot disagree:
 *
 * - once the step has started and its child run is recorded under the run on
 *   screen, the child run (its latest attempt, or the final step's latest pass);
 * - otherwise its definition, opened as a projection by its segment. A started
 *   wrapper whose child is not recorded yet opens read-only, and the host turns
 *   it into the run frame once the launch records the child.
 */
import {
  isSubWorkflowStep,
  type InlinePathSegment,
  type SubWorkflowRuntimeMetadata,
  type WorkflowViewAddress,
} from "@root/types/CtrlYokeTypes";
import {
  SUB_WORKFLOW_DASHBOARD_LABELS,
  SUB_WORKFLOW_OPEN_TARGET_KINDS,
  type StepStatus,
} from "@root/types/DashboardConstants";
import type { ChildRunAddress } from "@root/types/SubWorkflowTypes";
import type { InlineProjectionViewFrame } from "@root/types/WebviewMessageTypes";
import { hasStartedLive } from "@root/utils/StepStatusDerivation";
import type { WorkflowStep } from "@store/workflowStore";
import {
  openChildRunAddress,
  stepChildRunAddress,
} from "./inlineAddressNavigation";
import { openInlineWorkflowStep } from "./inlineWrapperEditor";

interface PostsMessages {
  postMessage: (message: unknown) => void;
}

export type SubWorkflowOpenTarget =
  | {
      kind: typeof SUB_WORKFLOW_OPEN_TARGET_KINDS.RUN;
      address: ChildRunAddress;
      /** The opened attempt, 1-based (the innermost level's). */
      attempt: number;
    }
  | {
      kind: typeof SUB_WORKFLOW_OPEN_TARGET_KINDS.DEFINITION;
      segment: InlinePathSegment;
    };

/**
 * The runtime of a workflow step that has started, live status included (a
 * run's status pushes do not carry `startedAt`, so `_runtime` alone lags until
 * a run view reloads). Undefined for any other step or a step not started.
 */
export function startedSubWorkflowRuntime(
  step: WorkflowStep | null | undefined,
  status: StepStatus | null | undefined
): SubWorkflowRuntimeMetadata | undefined {
  if (!step || !isSubWorkflowStep(step)) return undefined;
  const started = hasStartedLive({
    ...step,
    status: status ?? step.status,
  });
  return started ? (step._runtime ?? {}) : undefined;
}

export interface SubWorkflowOpenTargetInput {
  step: WorkflowStep | null | undefined;
  /** The status the step is shown with (the final step's lives beside it). */
  status: StepStatus | null | undefined;
  /** The step's segment: its `stepId`, or `finalStep`. */
  segment: InlinePathSegment | undefined;
  viewed: WorkflowViewAddress | null | undefined;
  frames: readonly InlineProjectionViewFrame[];
}

export function resolveSubWorkflowOpenTarget({
  step,
  status,
  segment,
  viewed,
  frames,
}: SubWorkflowOpenTargetInput): SubWorkflowOpenTarget | undefined {
  if (!step || !isSubWorkflowStep(step)) return undefined;
  const address = stepChildRunAddress(
    startedSubWorkflowRuntime(step, status),
    viewed,
    frames
  );
  if (address) {
    return {
      kind: SUB_WORKFLOW_OPEN_TARGET_KINDS.RUN,
      address,
      attempt: address.child[address.child.length - 1].attempt,
    };
  }
  return segment === undefined
    ? undefined
    : { kind: SUB_WORKFLOW_OPEN_TARGET_KINDS.DEFINITION, segment };
}

/** Navigate to the target: the child run's frame, or the definition's projection. */
export function openSubWorkflowTarget(
  vscode: PostsMessages,
  target: SubWorkflowOpenTarget
): void {
  switch (target.kind) {
    case SUB_WORKFLOW_OPEN_TARGET_KINDS.RUN:
      openChildRunAddress(vscode, target.address);
      return;
    case SUB_WORKFLOW_OPEN_TARGET_KINDS.DEFINITION:
      openInlineWorkflowStep(vscode, target.segment);
      return;
  }
}

/** "Attempt 2": the attempt a run target opens. */
export function subWorkflowRunTargetLabel(
  target: Extract<
    SubWorkflowOpenTarget,
    { kind: typeof SUB_WORKFLOW_OPEN_TARGET_KINDS.RUN }
  >
): string {
  return `${SUB_WORKFLOW_DASHBOARD_LABELS.runsAttemptPrefix} ${target.attempt}`;
}

/** The target's button label, its context-menu label and its tooltip. */
export function describeSubWorkflowOpenTarget(target: SubWorkflowOpenTarget): {
  label: string;
  menuLabel: string;
  title: string;
} {
  const LABELS = SUB_WORKFLOW_DASHBOARD_LABELS;
  switch (target.kind) {
    case SUB_WORKFLOW_OPEN_TARGET_KINDS.RUN:
      return {
        label: LABELS.openRun,
        menuLabel: LABELS.openRunMenu,
        title: `${LABELS.openRunTitle} (${subWorkflowRunTargetLabel(target)})`,
      };
    case SUB_WORKFLOW_OPEN_TARGET_KINDS.DEFINITION:
      return {
        label: LABELS.openDefinition,
        menuLabel: LABELS.openDefinitionMenu,
        title: LABELS.openDefinitionTitle,
      };
  }
}
