/**
 * The "Runs of this step" menu's wire side (design §4.3): what a step's list
 * is asked against, and the two requests. Navigation into an entry goes
 * through `openChildRunAddress` (`OPEN_INLINE_ADDRESS { child }`).
 */
import type {
  StepChildRunEntry,
  StepChildRunsParent,
} from "@root/types/WebviewMessageTypes";
import type {
  WorkflowKey,
  WorkflowViewAddress,
} from "@root/types/CtrlYokeTypes";
import {
  MESSAGE_TYPES,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "@root/types/DashboardConstants";
import type {
  ChildRunAddress,
  ChildRunPath,
} from "@root/types/SubWorkflowTypes";
import type { InlineProjectionViewFrame } from "@root/types/WebviewMessageTypes";
import { sendMessage } from "@messaging/sendMessage";
import { generateId } from "@utils/string";
import { shownRunAddressOfView } from "./inlineAddressNavigation";

/** What one workflow step's menu lists the runs of. */
export interface StepChildRunsMenuInput {
  parent: StepChildRunsParent;
  /** The step's `stepId`, or `finalStep` for the final-step slot. */
  stepKey: string;
  /** Attempts of this step in the run on screen, from the output pane's rows (undefined when none are known). */
  thisRunCount?: number;
  /** The step's display name, for the button's accessible name. */
  stepName?: string;
}

/**
 * What a step list on screen is asked against: the run it shows (a root run,
 * or the child a run-mode frame shows) or its draft lineage. Undefined for a
 * definition-mode frame, whose steps are a projection with no runs of their own.
 */
export function stepChildRunsParentOfView(
  viewed: WorkflowViewAddress | null | undefined,
  frames: readonly InlineProjectionViewFrame[]
): StepChildRunsParent | undefined {
  if (!viewed) return undefined;
  if (viewed.kind === WORKFLOW_VIEW_ADDRESS_KIND.DRAFT) {
    return { workflowKey: viewed.workflowKey, kind: viewed.kind };
  }
  return shownRunAddressOfView(viewed, frames);
}

/** Whether the parent is the root run itself or a draft (level-1 steps, which can list other runs). */
export function isLevelOneParent(parent: StepChildRunsParent): boolean {
  return !("child" in parent && parent.child);
}

/** Ask the host for a step's child runs; the reply lands in `uiStore.stepChildRuns`. */
export function requestStepChildRuns(
  menu: StepChildRunsMenuInput,
  pass?: number
): string {
  const requestId = generateId();
  sendMessage(MESSAGE_TYPES.LIST_STEP_CHILD_RUNS, {
    requestId,
    parent: menu.parent,
    stepKey: menu.stepKey,
    ...(pass === undefined ? {} : { pass }),
  });
  return requestId;
}

/** Ask the host to permanently delete one child attempt. */
export function requestDeleteChildRun(run: ChildRunAddress): string {
  const requestId = generateId();
  sendMessage(MESSAGE_TYPES.DELETE_CHILD_RUN, { requestId, run });
  return requestId;
}

/** The child address an entry names, under the lineage it was listed for. */
export function stepChildRunEntryAddress(
  workflowKey: WorkflowKey,
  entry: Pick<StepChildRunEntry, "runRef" | "child">
): ChildRunAddress {
  const [first, ...rest] = entry.child as ChildRunPath;
  return {
    workflowKey,
    runRef: entry.runRef,
    child: [first, ...rest],
  };
}
