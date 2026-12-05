import { isDeepStrictEqual } from "node:util";
import {
  projectInlineDefinition,
  resolveInlinePath,
  toAuthoredInlineDefinition,
  findInlinePathStep,
} from "../InlineProjection";
import type {
  AuthoredInlineWorkflowDefinition,
  InlinePath,
  PromptFile,
  RunRef,
  SubWorkflowStep,
  WorkflowKey,
  WorkflowRunAddress,
  WorkflowViewAddress,
} from "../../types/CtrlYokeTypes";
import {
  PREPARE_NEW_RUN_EXECUTING_ERROR,
  STEP_KEY_FORMAT,
  STEP_TYPES,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "../../types/DashboardConstants";
import type { RunSummary } from "../../types/WorkflowTimelineTypes";

type InlineViewAddress = Extract<
  WorkflowViewAddress,
  { kind: typeof WORKFLOW_VIEW_ADDRESS_KIND.INLINE }
>;

/** What the inline path names on screen: an authored inline definition, or a `workflow: <path>` step. */
const ON_SCREEN_KINDS = {
  INLINE_DEFINITION: "inlineDefinition",
  FILE_STEP: "fileStep",
} as const;

/** Why a run cannot be prepared to edit an inline workflow in. */
export const EDIT_IN_NEW_RUN_ERRORS = {
  /** Same wording `RunLifecycleService.prepareNewRun` gives. */
  EXECUTING: PREPARE_NEW_RUN_EXECUTING_ERROR,
  NOT_RUN_BASE:
    "Only an inline workflow opened on a run needs a new run to be edited",
  PATH_GONE: "That step no longer exists in its parent run",
} as const;

/** What the host does to open the inline path editable in a run. */
export interface EditInNewRunPlan {
  /** Reuse this unstarted run, or seed a new one from the base run when absent. */
  reuseRunRef?: RunRef;
  /**
   * The inline path to reopen in the target run. Shorter than the request when
   * the path crosses a file-backed step, which has no definition to open.
   */
  inlinePath: InlinePath;
  /** A file-backed step the view lands on instead: its index among the opened level's steps. */
  selectStepIndex?: number;
}

export interface EditInNewRunDeps {
  isLineageExecuting(workflowKey: WorkflowKey): boolean;
  readRunFile(address: WorkflowRunAddress): Promise<PromptFile>;
  listRunSummaries(workflowKey: WorkflowKey): Promise<RunSummary[]>;
}

interface FileChildLocation {
  /** The inline levels above the file step. */
  prefix: InlinePath;
  /** The file step's index among that level's steps; absent for `finalStep`. */
  stepIndex?: number;
  /** The authored `workflow: <path>` string. */
  workflowPath: string;
}

/** The level's authored definition as the editor shows it (topology restored, runtime stripped). */
function normalizedAuthored(
  authored: AuthoredInlineWorkflowDefinition
): AuthoredInlineWorkflowDefinition {
  return toAuthoredInlineDefinition(
    projectInlineDefinition(authored),
    authored
  );
}

/**
 * Walk `path` through authored definitions; the first segment that names a
 * `workflow: <path>` step is a file child (nothing below it has a projection).
 */
export function locateFileChild(
  definition: PromptFile,
  path: InlinePath
): FileChildLocation | undefined {
  let current = definition;
  for (const [index, segment] of path.entries()) {
    const step = findInlinePathStep(current, segment);
    if (step?.type !== STEP_TYPES.WORKFLOW) return undefined;
    const workflow = (step as SubWorkflowStep).workflow;
    if (typeof workflow === "string") {
      return {
        prefix: path.slice(0, index),
        ...(segment === STEP_KEY_FORMAT.FINAL_STEP
          ? {}
          : {
              stepIndex: current.steps?.findIndex(
                (item) => item._runtime?.stepId === segment
              ),
            }),
        workflowPath: workflow,
      };
    }
    current = projectInlineDefinition(
      workflow as AuthoredInlineWorkflowDefinition
    );
  }
  return undefined;
}

/**
 * The authored inline definition `path` names in `definition`, or the file
 * child it crosses. Undefined when the path no longer resolves.
 */
function resolveOnScreen(
  definition: PromptFile,
  path: InlinePath
):
  | {
      kind: typeof ON_SCREEN_KINDS.INLINE_DEFINITION;
      authored: AuthoredInlineWorkflowDefinition;
    }
  | { kind: typeof ON_SCREEN_KINDS.FILE_STEP; location: FileChildLocation }
  | undefined {
  const file = locateFileChild(definition, path);
  if (file) return { kind: ON_SCREEN_KINDS.FILE_STEP, location: file };
  const wrapper = resolveInlinePath(definition, path);
  return wrapper
    ? {
        kind: ON_SCREEN_KINDS.INLINE_DEFINITION,
        authored: normalizedAuthored(
          wrapper.workflow as AuthoredInlineWorkflowDefinition
        ),
      }
    : undefined;
}

/** The authored levels above a file child, which must match as well as the file step itself. */
function prefixAuthored(
  definition: PromptFile,
  prefix: InlinePath
): AuthoredInlineWorkflowDefinition | undefined {
  const wrapper = prefix.length
    ? resolveInlinePath(definition, prefix)
    : undefined;
  return wrapper
    ? normalizedAuthored(wrapper.workflow as AuthoredInlineWorkflowDefinition)
    : undefined;
}

/** Whether `candidateDefinition` holds, at the same path, what `onScreen` shows. */
function sameOnScreen(
  onScreen: NonNullable<ReturnType<typeof resolveOnScreen>>,
  onScreenDefinition: PromptFile,
  candidateDefinition: PromptFile,
  path: InlinePath
): boolean {
  const there = resolveOnScreen(candidateDefinition, path);
  if (!there) return false;
  if (
    there.kind === ON_SCREEN_KINDS.INLINE_DEFINITION &&
    onScreen.kind === ON_SCREEN_KINDS.INLINE_DEFINITION
  ) {
    return isDeepStrictEqual(there.authored, onScreen.authored);
  }
  if (
    there.kind === ON_SCREEN_KINDS.FILE_STEP &&
    onScreen.kind === ON_SCREEN_KINDS.FILE_STEP
  ) {
    return (
      there.location.workflowPath === onScreen.location.workflowPath &&
      isDeepStrictEqual(there.location.prefix, onScreen.location.prefix) &&
      isDeepStrictEqual(
        prefixAuthored(candidateDefinition, there.location.prefix),
        prefixAuthored(onScreenDefinition, onScreen.location.prefix)
      )
    );
  }
  return false;
}

/**
 * Decide how to open `address` editable (design §2.6): reuse the lineage's
 * newest unstarted run when the wrapper there holds exactly what is on screen,
 * otherwise seed a new run from the base. Reads only; the caller acts on the
 * plan. A path through a file-backed step opens its inline levels above that
 * step and selects the file step, since it has no definition to edit.
 */
export async function planEditInNewRun(
  deps: EditInNewRunDeps,
  address: InlineViewAddress
): Promise<EditInNewRunPlan> {
  const { base, inlinePath } = address;
  if (base.kind !== WORKFLOW_VIEW_ADDRESS_KIND.RUN) {
    throw new Error(EDIT_IN_NEW_RUN_ERRORS.NOT_RUN_BASE);
  }
  if (deps.isLineageExecuting(base.workflowKey)) {
    throw new Error(EDIT_IN_NEW_RUN_ERRORS.EXECUTING);
  }
  const baseFile = await deps.readRunFile({
    workflowKey: base.workflowKey,
    runRef: base.runRef,
  });
  const onScreen = resolveOnScreen(baseFile, inlinePath);
  if (!onScreen) throw new Error(EDIT_IN_NEW_RUN_ERRORS.PATH_GONE);

  const reopenPath =
    onScreen.kind === ON_SCREEN_KINDS.FILE_STEP
      ? onScreen.location.prefix
      : inlinePath;
  const unstarted = (await deps.listRunSummaries(base.workflowKey))
    .filter((run) => run.unstarted === true && run.runRef !== base.runRef)
    .sort((a, b) => b.runId - a.runId)[0];

  if (unstarted) {
    const candidate = await deps
      .readRunFile({
        workflowKey: base.workflowKey,
        runRef: unstarted.runRef,
      })
      .catch(() => undefined);
    if (candidate && sameOnScreen(onScreen, baseFile, candidate, inlinePath)) {
      return {
        reuseRunRef: unstarted.runRef,
        inlinePath: reopenPath,
        ...selectionOf(onScreen),
      };
    }
  }
  return { inlinePath: reopenPath, ...selectionOf(onScreen) };
}

/**
 * The file step to select, as its index among the steps of the level the view
 * opens on (a seeded run keeps the step order, so the base's index holds).
 */
function selectionOf(
  onScreen: NonNullable<ReturnType<typeof resolveOnScreen>>
): Pick<EditInNewRunPlan, "selectStepIndex"> {
  if (onScreen.kind !== ON_SCREEN_KINDS.FILE_STEP) return {};
  const { stepIndex } = onScreen.location;
  return stepIndex === undefined || stepIndex < 0
    ? {}
    : { selectStepIndex: stepIndex };
}
