import { classifySubWorkflowWorktree } from "../../utils/WorktreeConfigShape";
import { isQueuedChildWork } from "../../utils/StepStatusDerivation";
import { mergePresetsPatch } from "../../utils/PresetsPatch";
import type { PresetsPatch } from "../../types/PresetsPatch";
import {
  adoptLinkedSteps,
  linkScopeAfterPatch,
  freezeLinkedStep,
} from "../../types/StepPresetLinks";
import * as fs from "fs/promises";
import { normalizeParsedWorkingFile } from "./RunFileReader";
import { isDeepStrictEqual } from "util";
import type {
  ParallelGroupDefinition,
  RunRef,
  RunnerHostIdentity,
  WorkflowKey,
  WorkflowStep,
  WorkingFile,
} from "../../types/CtrlYokeTypes";
import {
  assertNever,
  getStepType,
  isPromptStep,
  isScriptStep,
  isScriptStepReference,
  emptyStepField,
  isUnfinishedStep,
  isSubWorkflowStep,
  describeInvalidInlineSubWorkflowDefinition,
} from "../../types/CtrlYokeTypes";
import { CTRLYOKE_SETTINGS_DEFAULTS } from "../../types/CtrlYokeSettings";
import {
  isChildRunAddress,
  type ChildRunAddress,
  type RunAddress,
  type SubWorkflowWorktreePlan,
} from "../../types/SubWorkflowTypes";
import { formatChildRunSelector } from "../../utils/ChildRunAddress";
import {
  assertChildRunActionAllowed,
  assertChildRunContinuable,
  ChildRunDirectActionError,
  isDirectContinuation,
  PARENT_RUN_RUNNING_MESSAGE,
  SUB_WORKFLOW_RUNNING_MESSAGE,
} from "./ChildRunDirectAction";
import { classifyRunTreeLock, RUN_TREE_LOCK_STATES } from "./RunTreeLockState";
import {
  ChildDefinitionTransaction,
  type ChildDefinitionCommit,
} from "./ChildDefinitionTransaction";
import { ChildRunStore } from "./ChildRunStore";
import { writeJoinedChildState } from "./ChildRunStateFile";
import {
  RUN_CONTINUATION_ACTIONS,
  type RunContinuationAction,
} from "../../types/DashboardConstants";
import {
  EXECUTION_STATES,
  ACTIVE_EXECUTION_STATES,
  FINAL_STEP_PHASES,
  getEffectiveParallelGroupWidth,
  PARALLEL_GROUP_ADMISSION,
  QUEUE_POSITION,
  STEP_TYPES,
  STEP_CLAIM_OUTCOMES,
  resolveQueueInsertIndex,
  WORKFLOW_LOCK_LIVENESS,
  WORKFLOW_LOCK_LOCALITIES,
  WORKTREE_EDIT_KINDS,
  IN_FLIGHT_EXECUTION_STATES,
  type ExecutionState,
  type QueuePosition,
} from "../../types/DashboardConstants";
import { withFileLock } from "../../utils/FileLockUtils";
import { writeRunFileAtomic } from "./RunFileWriter";
import { WorkingFileManager, withoutChildRunName } from "../WorkingFileManager";
import {
  getEffectiveMaxStepsSource,
  resolveWorkflowMaxSteps,
  resolveEffectiveMaxSteps,
} from "../../utils/QueueLimitUtils";
import { buildQueueSizeLimitAgentMessage } from "../../utils/GuardrailStopMessages";
import { exceedsLimit } from "../../utils/LimitUtils";
import {
  lockCovers,
  readWorkflowLockOwnershipInspection,
} from "../../utils/WorkflowLockInspector";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { WorkflowLineageRepository } from "./WorkflowLineageRepository";
import { assertDefinitionRevision } from "./RevisionPrecondition";
import {
  appendParallelGroupMembers,
  assertNoParallelSiblingReferences,
  deleteParallelGroupSteps,
  insertParallelGroupTopology,
  normalizeParallelGroupTopology,
  reorderParallelGroupPendingSteps,
  type PendingParallelGroupRange,
  replaceParallelGroupStep,
  promoteStepToParallelGroup,
  resolveParallelGroupInsertIndex,
  PARALLEL_GROUP_INSERT_POSITIONS,
  type ParallelGroupInsertPlacement,
  type ParallelGroupTopology,
} from "../ParallelGroupTopology";
import { isActiveQueueWorkRunning } from "../ParallelGroupRuntime";
import {
  mergeIntoSharedRootIssueAmong,
  worktreeCollisionIssueAmong,
  namedWorktreeAdmissionIssue,
  runsInMainCheckout,
  stepParentCheckoutUse,
  type ParallelGroupPreflightIssue,
  type ParentCheckoutUser,
} from "../ParallelGroupPreflight";
import {
  mergeWorkflowStepUpdate,
  buildMergedFinalStepEdit,
  stripStepRuntime,
  stripViewOnlyWorkflowStepFields,
} from "../WorkflowStepSanitizer";
import { carryResolvedWorkflow } from "../ResolvedWorkflowSnapshot";
import {
  assertStartedStepPositionsPreserved,
  assertStepMutable,
  carryQueueSlotRuntime,
  ensureStepIds,
  findStepIndexById,
  resetStepRuntimeForRewind,
  STEP_MUTATION_ERROR_MESSAGES,
} from "../StepIdentity";
import {
  getProtectedTerminalFailure,
  getTerminalFailureRetry,
  hasInFlightStep,
  hasStarted,
  reorderMovesProtectedFailure,
  terminalFailureMutationMessage,
  type ProtectedTerminalFailure,
} from "../../utils/StepStatusDerivation";
import {
  describeShiftedStepReferences,
  describeStepInsertion,
  describeStepRemoval,
  findShiftedStepReferences,
  STEP_REFERENCE_CHANGES,
  withWarning,
} from "../StepReferenceShifts";
import { assertStepIndex } from "./StepIndexValidation";
import type { InlineIdAllocator } from "../InlineIdentity";
import { getErrorMessage } from "../../utils/ErrorUtils";

export { RUN_CONTINUATION_ACTIONS };

/**
 * An import that could not continue (history-only bundle, missing base commit,
 * a patch that does not apply) is a record to read, so every persisted
 * definition or settings edit and every continue refuses it. The message is
 * single-sourced here. Pass the root run file's `_runtime.importedFrom`: a
 * child's root file decides for its whole tree.
 */
export function assertRunNotImportedViewOnly(
  importedFrom?: NonNullable<WorkingFile["_runtime"]>["importedFrom"]
): void {
  if (importedFrom?.viewOnly) {
    throw new Error(
      `This run was imported view-only: ${importedFrom.viewOnly.reason}`
    );
  }
}

/**
 * A completed run has no pending work, so continuing it would only start
 * another final-step pass. Refuse it unless a pending rewind has reopened the
 * run's suffix. Shared by the CLI/MCP and dashboard continuation paths; the
 * dashboard never offers Continue for a completed run either. Appending is the
 * way to add work to a completed run, so this guards `continue` only.
 * `hasQueuedWork` is a joined child's follow-up queued after it completed,
 * which a direct continue runs.
 */
export function assertRunHasWorkToContinue(
  executionState: ExecutionState,
  pendingRewindOnThisRun: boolean,
  importedFrom?: NonNullable<WorkingFile["_runtime"]>["importedFrom"],
  hasQueuedWork: boolean = false
): void {
  assertRunNotImportedViewOnly(importedFrom);
  if (
    executionState === EXECUTION_STATES.COMPLETED &&
    !pendingRewindOnThisRun &&
    !hasQueuedWork
  ) {
    throw new Error(
      "This run has completed and has no pending work to continue; append steps to add work, or re-run the workflow to start a new run"
    );
  }
}

export type RunStepChange =
  | { updates: Partial<WorkflowStep>; clearProperties?: string[] }
  | { replace: WorkflowStep; clearProperties?: string[] };

interface RunDefinitionMutationOptions {
  lineageRepository?: WorkflowLineageRepository;
  allowDuringPendingRewind?: boolean;
  allowInterruptedRun?: boolean;
}

export interface RunContinuationMutationResult {
  workingFile: WorkingFile;
  definitionRevision: number;
  descriptorRevision: number;
  /** Steps whose positional references the change left resolving differently. */
  warning?: string;
}

export interface RunParallelJoinMutationResult {
  workingFile: WorkingFile;
  definitionRevision: number;
  descriptorRevision: number;
  placement: ParallelGroupInsertPlacement;
  insertIndex: number;
  parallelGroupsAdded: ParallelGroupDefinition[];
  stepsAdded: number;
  joinedParallelGroup: {
    id: string;
    startIndex: number;
    endIndex: number;
    promoted: boolean;
  };
  /** Steps whose positional references the change left resolving differently. */
  warning?: string;
}

export type RunStepClaimResult =
  | {
      status: typeof STEP_CLAIM_OUTCOMES.CLAIMED;
      workingFile?: WorkingFile;
      step: WorkflowStep;
      stepIndex: number;
      definitionRevision: number;
    }
  | {
      status:
        | typeof STEP_CLAIM_OUTCOMES.MISSING
        | typeof STEP_CLAIM_OUTCOMES.ALREADY_CLAIMED
        | typeof STEP_CLAIM_OUTCOMES.TERMINAL;
      workingFile?: WorkingFile;
      step?: WorkflowStep;
      stepIndex?: number;
      definitionRevision: number;
    };

export interface RunContinuationTarget {
  definitionRevision: number;
  descriptorRevision: number;
  allowInterruptedRun: boolean;
}

export interface SelfOwnedUntrackedDiagnostic {
  event: "workflow-ownership-invariant";
  workflowKey: WorkflowKey;
  runRef: RunRef;
  locality: "self-owned-but-untracked";
  decision: "preserve-non-mutating";
}

/**
 * Return the pending queue indices that a reorder request may move.
 * `steps` overrides the file's own steps, e.g. a normalized topology a
 * mutation has already rewound a terminal failure in.
 */
export function getReorderableStepIndices(
  workingFile: WorkingFile,
  steps: readonly WorkflowStep[] = workingFile.steps ?? []
): number[] {
  const currentIndex = workingFile._runtime?.currentIndex ?? 0;
  const executionIsInFlight = hasInFlightStep(
    workingFile._runtime?.executionState,
    workingFile._runtime?.finalStep?.phase
  );
  return steps
    .map((_, index) => index)
    .filter(
      (index) =>
        index >= currentIndex &&
        !(executionIsInFlight && index === currentIndex) &&
        !hasStarted(steps[index])
    );
}

/**
 * Node-only continuation transaction used by the extension, CLI, and MCP server.
 * It never binds an executor; callers that own execution do that separately.
 */
export class RunContinuationService {
  static async validateContinuationTarget(
    workspaceRoot: string,
    address: RunAddress,
    lineageRepository: WorkflowLineageRepository = new WorkflowLineageRepository(),
    action: RunContinuationAction = RUN_CONTINUATION_ACTIONS.CONTINUE,
    allowActiveTargetOperation: boolean = false,
    observer?: RunnerHostIdentity,
    onOwnershipDiagnostic?: (diagnostic: SelfOwnedUntrackedDiagnostic) => void,
    caller?: { readonly scopedMcpMutation: true }
  ): Promise<RunContinuationTarget> {
    await assertDefinitionActionAllowed(address, action);
    const { workflowKey } = address;
    const [lockInspection, descriptor] = await Promise.all([
      readWorkflowLockOwnershipInspection(workspaceRoot, workflowKey, observer),
      lineageRepository.readDescriptor(workspaceRoot, workflowKey),
    ]);
    const target = await this.readContinuationTarget(workspaceRoot, address);
    const executionState =
      target._runtime?.executionState ?? EXECUTION_STATES.IDLE;
    const activeLock =
      lockInspection.liveness === WORKFLOW_LOCK_LIVENESS.ACTIVE
        ? lockInspection.lock
        : undefined;
    const lockNamesTarget =
      activeLock !== undefined && lockCovers(activeLock, address);
    // A child continued directly runs under its idle root's tree lock
    // (design §7.2). Starting the root then would take over that lock (Q7);
    // a direct child continue while the root executes is refused (Q6).
    // Kept in step with `RunLifecycleService.validateExplicitContinuationTarget`.
    const treeLock = await classifyRunTreeLock(
      workspaceRoot,
      address,
      activeLock
    );
    if (!address.child && treeLock === RUN_TREE_LOCK_STATES.CHILDREN) {
      throw new Error(SUB_WORKFLOW_RUNNING_MESSAGE);
    }
    if (
      isDirectContinuation(address) &&
      treeLock === RUN_TREE_LOCK_STATES.ROOT
    ) {
      throw new Error(PARENT_RUN_RUNNING_MESSAGE);
    }
    if (
      address.child &&
      (action === RUN_CONTINUATION_ACTIONS.CONTINUE ||
        isDirectContinuation(address)) &&
      !lockNamesTarget
    ) {
      if (treeLock === RUN_TREE_LOCK_STATES.ROOT) {
        throw new Error(PARENT_RUN_RUNNING_MESSAGE);
      }
      if (treeLock === RUN_TREE_LOCK_STATES.CHILDREN) {
        throw new Error(SUB_WORKFLOW_RUNNING_MESSAGE);
      }
    }
    // The executing step of a live run may still shape its own queue. Pause
    // means "let the current step finish, then pause", and queuing follow-up
    // work can be part of that step, so PAUSING keeps the exception: appended
    // steps are merged when the step ends and run on Resume. A PAUSED run
    // whose owner still holds the lock (a worktree run keeps its reservation
    // while paused) has no step in flight; the owner's watcher merges the
    // change, and Resume's first write merges disk under the working-file
    // lock before the next step starts. CANCELLING does not — Stop discards
    // the step's outcome.
    // A scoped MCP caller is attached to this executing tree. A paused
    // descendant may have released its member lease while the root still
    // holds the tree, so exact member coverage is not required for its edit.
    // Joined definition writes serialize through the transaction's file locks,
    // including the gap between a direct child's stop and its lease release.
    const childDefinitionWrite =
      address.child !== undefined && action === RUN_CONTINUATION_ACTIONS.EDIT;
    const activeTreeMutation =
      address.child !== undefined &&
      caller?.scopedMcpMutation === true &&
      activeLock?.runRef === address.runRef;
    const activeTargetOperation =
      allowActiveTargetOperation &&
      (action === RUN_CONTINUATION_ACTIONS.APPEND ||
        action === RUN_CONTINUATION_ACTIONS.EDIT) &&
      activeLock !== undefined &&
      (lockNamesTarget ||
        activeTreeMutation ||
        (childDefinitionWrite && treeLock === RUN_TREE_LOCK_STATES.CHILDREN)) &&
      (executionState === EXECUTION_STATES.RUNNING ||
        executionState === EXECUTION_STATES.PAUSING ||
        executionState === EXECUTION_STATES.PAUSED);

    // A self-owned lock without the resident execution object is an invariant
    // failure, not an orphan. Treating it as external or adoptable would let a
    // continuation create a second owner for an execution this process already
    // holds. Editing a different, idle run remains valid while another run in
    // the lineage executes.
    if (
      lockInspection.liveness === WORKFLOW_LOCK_LIVENESS.ACTIVE &&
      lockInspection.locality === WORKFLOW_LOCK_LOCALITIES.SELF &&
      (action !== RUN_CONTINUATION_ACTIONS.EDIT ||
        (lockNamesTarget && !childDefinitionWrite))
    ) {
      const diagnostic: SelfOwnedUntrackedDiagnostic = {
        event: "workflow-ownership-invariant",
        workflowKey,
        runRef: lockInspection.lock.runRef,
        locality: "self-owned-but-untracked",
        decision: "preserve-non-mutating",
      };
      onOwnershipDiagnostic?.(diagnostic);
      if (!onOwnershipDiagnostic) {
        // eslint-disable-next-line no-console -- Node-only continuation diagnostic.
        console.warn(
          `[RunContinuationService] self-owned but untracked execution: ${JSON.stringify(diagnostic)}`
        );
      }
      throw new Error(
        "Self-owned execution is not tracked by this process; refusing continuation"
      );
    }

    if (
      lockInspection.liveness === WORKFLOW_LOCK_LIVENESS.ACTIVE &&
      !activeTargetOperation
    ) {
      // Editing an idle run is allowed even while a *different* run of the same
      // lineage holds the lock — only starting work (append/continue) is gated by
      // another run executing. For a root run, a lock naming *this* run still
      // blocks a static edit here: the live-executing-run edit path is handled in-place by the
      // orchestrator before it ever reaches this validator, so reaching here with
      // the lock on this run means a non-resident (e.g. CLI) owner.
      if (
        action !== RUN_CONTINUATION_ACTIONS.EDIT ||
        (lockNamesTarget && !childDefinitionWrite)
      ) {
        if (lockNamesTarget) {
          throw new Error(
            executionState === EXECUTION_STATES.PAUSED
              ? `Cannot ${action} while another process holds this paused run (state ${executionState})`
              : `Cannot ${action} while this run is executing (state ${executionState})`
          );
        }
        if (
          lockInspection.locality === WORKFLOW_LOCK_LOCALITIES.INDETERMINATE
        ) {
          throw new Error(
            "Another run in this workflow lineage is executing and ownership is indeterminate"
          );
        }
        throw new Error("Another run in this workflow lineage is executing");
      }
    }
    const pendingRewindOnThisRun =
      descriptor.pendingEdit?.kind === WORKTREE_EDIT_KINDS.REWIND &&
      descriptor.pendingEdit.runRef === address.runRef &&
      !address.child;
    if (
      descriptor.pendingEdit &&
      !(action === RUN_CONTINUATION_ACTIONS.EDIT && pendingRewindOnThisRun)
    ) {
      throw new Error("This workflow has a draft or pending continuation");
    }
    if (action === RUN_CONTINUATION_ACTIONS.CONTINUE) {
      assertRunHasWorkToContinue(
        executionState,
        pendingRewindOnThisRun,
        target._runtime?.importedFrom,
        isDirectContinuation(address) &&
          (target.steps ?? []).some(isQueuedChildWork)
      );
    }

    if (
      (executionState === EXECUTION_STATES.PAUSING && !activeTargetOperation) ||
      executionState === EXECUTION_STATES.CANCELLING
    ) {
      throw new Error(
        `Cannot ${action} while run is in state ${executionState}`
      );
    }
    // Mirrors `RunLifecycleService.validateExplicitContinuationTarget`: an
    // orphaned run (no live lock naming it) can be adopted by a fresh execution
    // owner from its own persisted position, whether it was left RUNNING by a
    // dead process or PAUSED by one. Keep the two in step — this is the same
    // contract reached from the CLI and MCP server instead of the dashboard.
    const isAdoptableState =
      executionState === EXECUTION_STATES.RUNNING ||
      executionState === EXECUTION_STATES.PAUSED;
    const allowInterruptedRun =
      isAdoptableState &&
      lockInspection.liveness !== WORKFLOW_LOCK_LIVENESS.ACTIVE;
    if (isAdoptableState && !allowInterruptedRun && !activeTargetOperation) {
      throw new Error(
        `Cannot ${action} while run is in state ${executionState}`
      );
    }
    return {
      definitionRevision: target.definitionRevision ?? 1,
      descriptorRevision: descriptor.revision,
      allowInterruptedRun: allowInterruptedRun || activeTargetOperation,
    };
  }

  /**
   * The descriptor lock here is pure mutual exclusion against a concurrent
   * draft-seed/rewind (the `pendingEdit` gate) — appending never writes the
   * descriptor, since a run's own steps are not descriptor content. Only
   * `definitionRevision` (the run file's own revision) is checked; coupling
   * this to the lineage-wide descriptor revision would make appending to one
   * run spuriously conflict with unrelated activity elsewhere in the lineage
   * (another run's rewind, a favorite toggle, a second run being promoted).
   * See `core.instructions.md`.
   */
  static async appendStepsToRun(
    workspaceRoot: string,
    address: RunAddress,
    tail: WorkflowStep[] | ParallelGroupTopology,
    expectedDefinitionRevision: number,
    globalMaxSteps: number,
    lineageRepository: WorkflowLineageRepository = new WorkflowLineageRepository(),
    allowInterruptedRun: boolean = false,
    position: QueuePosition | number = QUEUE_POSITION.END,
    /** Presets the tail's steps need, added in the same write. */
    presetsPatch?: PresetsPatch
  ): Promise<{
    workingFile: WorkingFile;
    definitionRevision: number;
    descriptorRevision: number;
    placement: ParallelGroupInsertPlacement;
    /** @deprecated Use placement.insertedIndex. */
    insertIndex: number;
    parallelGroupsAdded: ParallelGroupDefinition[];
    stepsAdded: number;
    /** Steps whose positional references now resolve differently. */
    warning?: string;
  }> {
    if (position === QUEUE_POSITION.PARALLEL_WITH_CURRENT) {
      throw new Error(
        "parallelWithCurrent requires the active parallel-group join transaction"
      );
    }
    const incomingTopology = Array.isArray(tail)
      ? normalizeParallelGroupTopology({ steps: tail })
      : normalizeParallelGroupTopology(tail);
    if (incomingTopology.steps.length === 0) {
      throw new Error("Append continuation requires at least one tail step");
    }
    assertIncomingStepsHaveRequiredContent(incomingTopology.steps);
    await assertDefinitionActionAllowed(
      address,
      RUN_CONTINUATION_ACTIONS.APPEND
    );
    const joinedChild = isChildRunAddress(address) ? address : undefined;
    if (joinedChild) {
      const { result, ...commit } = await ChildDefinitionTransaction.mutate(
        workspaceRoot,
        joinedChild,
        expectedDefinitionRevision,
        (joined, ids) =>
          transformAppend(
            joined,
            incomingTopology,
            position,
            globalMaxSteps,
            allowInterruptedRun,
            ids,
            presetsPatch
          ),
        { action: RUN_CONTINUATION_ACTIONS.APPEND, lineageRepository }
      );
      return { ...commitResultOf(commit), ...result };
    }
    const runFilePath = WorkflowPaths.runStatePath(workspaceRoot, address);
    const descriptorPath = WorkflowPaths.descriptorPath(
      workspaceRoot,
      address.workflowKey
    );
    return withFileLock(descriptorPath, async () => {
      const descriptor = await lineageRepository.readDescriptor(
        workspaceRoot,
        address.workflowKey
      );
      if (descriptor.pendingEdit) {
        throw new Error(
          "Cannot append while this workflow has a draft or pending continuation"
        );
      }
      return withFileLock(runFilePath, async () => {
        const source = await this.readRun(workspaceRoot, address);
        assertRunNotImportedViewOnly(source._runtime?.importedFrom);
        const sourceRevision = source.definitionRevision ?? 1;
        assertDefinitionRevision(expectedDefinitionRevision, sourceRevision);
        const { workingFile: transformed, result } = transformAppend(
          source,
          incomingTopology,
          position,
          globalMaxSteps,
          allowInterruptedRun,
          undefined,
          presetsPatch
        );
        const workingFile: WorkingFile = {
          ...transformed,
          definitionRevision: sourceRevision + 1,
        };
        await writeRunFileAtomic(runFilePath, workingFile);
        return {
          workingFile,
          definitionRevision: sourceRevision + 1,
          descriptorRevision: descriptor.revision,
          ...result,
        };
      });
    });
  }

  /**
   * Atomically admit flat MCP members into the currently executing group.
   *
   * The run-file lock is the cross-process handoff with the executor: a group
   * that has already changed admission to closing wins the race and rejects,
   * while an accepting group is extended before the watcher can reconcile it.
   * The topology transforms are the same pure operations used by PromptQueue;
   * the in-process executor discovers the durable result by step ID.
   */
  static async appendStepsToActiveParallelGroup(
    workspaceRoot: string,
    address: RunAddress,
    steps: WorkflowStep[],
    expectedDefinitionRevision: number,
    globalMaxSteps: number,
    lineageRepository: WorkflowLineageRepository = new WorkflowLineageRepository(),
    position: QueuePosition = QUEUE_POSITION.PARALLEL_WITH_CURRENT,
    configuredParallelWidth = CTRLYOKE_SETTINGS_DEFAULTS.queue.maxParallelSteps,
    executionRoot?: string,
    /**
     * The worktree plan of each incoming step's child, by position in
     * `steps`, when the caller already parsed it (a file child). Lets the
     * merge-lane check see a file child, which it otherwise never parses.
     */
    incomingWorktreePlans?: readonly (SubWorkflowWorktreePlan | undefined)[],
    /** Presets the steps need, added in the same write. */
    presetsPatch?: PresetsPatch
  ): Promise<RunParallelJoinMutationResult> {
    if (position !== QUEUE_POSITION.PARALLEL_WITH_CURRENT) {
      throw new Error(
        "Active parallel-group admission requires position 'parallelWithCurrent'"
      );
    }
    if (steps.length === 0) {
      throw new Error("Parallel-group join requires at least one flat step");
    }
    assertIncomingStepsHaveRequiredContent(steps);

    await assertDefinitionActionAllowed(
      address,
      RUN_CONTINUATION_ACTIONS.APPEND
    );
    const joinedChild = isChildRunAddress(address) ? address : undefined;
    if (joinedChild) {
      const { result, ...commit } = await ChildDefinitionTransaction.mutate(
        workspaceRoot,
        joinedChild,
        expectedDefinitionRevision,
        (joined, ids) =>
          transformJoinActiveGroup(
            joined,
            steps,
            globalMaxSteps,
            {
              configuredParallelWidth,
              workspaceRoot,
              executionRoot,
              incomingWorktreePlans,
              presetsPatch,
            },
            ids
          ),
        { action: RUN_CONTINUATION_ACTIONS.APPEND, lineageRepository }
      );
      return { ...commitResultOf(commit), ...result };
    }
    const runFilePath = WorkflowPaths.runStatePath(workspaceRoot, address);
    const descriptorPath = WorkflowPaths.descriptorPath(
      workspaceRoot,
      address.workflowKey
    );
    return withFileLock(descriptorPath, async () => {
      const descriptor = await lineageRepository.readDescriptor(
        workspaceRoot,
        address.workflowKey
      );
      if (descriptor.pendingEdit) {
        throw new Error(
          "Cannot join while this workflow has a draft or pending continuation"
        );
      }

      return withFileLock(runFilePath, async () => {
        const source = await this.readRun(workspaceRoot, address);
        assertRunNotImportedViewOnly(source._runtime?.importedFrom);
        const sourceRevision = source.definitionRevision ?? 1;
        assertDefinitionRevision(expectedDefinitionRevision, sourceRevision);
        const { workingFile: transformed, result } = transformJoinActiveGroup(
          source,
          steps,
          globalMaxSteps,
          {
            configuredParallelWidth,
            workspaceRoot,
            executionRoot,
            incomingWorktreePlans,
            presetsPatch,
          }
        );
        const workingFile: WorkingFile = {
          ...transformed,
          definitionRevision: sourceRevision + 1,
        };
        await writeRunFileAtomic(runFilePath, workingFile);
        return {
          workingFile,
          definitionRevision: sourceRevision + 1,
          descriptorRevision: descriptor.revision,
          ...result,
        };
      });
    });
  }

  /**
   * Atomically claim one run step for dispatch. The descriptor and run-file
   * locks use the same order as the MCP mutation transactions, so a claim and
   * an external edit/remove have one deterministic winner.
   *
   * A joined child's step is read from its join and its claim lands in its
   * `run.json` (design §5.3), under the descriptor lock and then the child's
   * own lock, the order `ChildDefinitionTransaction` takes them in (holding
   * the descriptor also keeps a transaction from committing a new root in
   * between). This applies at both inline and file-snapshot levels.
   */
  static async claimStepAtRun(
    workspaceRoot: string,
    address: RunAddress,
    stepId: string,
    startedAt: number = Date.now(),
    lineageRepository: WorkflowLineageRepository = new WorkflowLineageRepository()
  ): Promise<RunStepClaimResult> {
    const runFilePath = WorkflowPaths.runStatePath(workspaceRoot, address);
    const descriptorPath = WorkflowPaths.descriptorPath(
      workspaceRoot,
      address.workflowKey
    );
    const joined = isChildRunAddress(address) ? address : undefined;
    const lockPath = joined
      ? WorkflowPaths.childRunStatePath(workspaceRoot, joined)
      : runFilePath;

    return withFileLock(descriptorPath, async () => {
      // Read the descriptor under the same lock as the mutation paths. The
      // claim does not alter it, but taking this lock is what serializes the
      // claim with append/edit/remove/reorder transactions.
      await lineageRepository.readDescriptor(
        workspaceRoot,
        address.workflowKey
      );
      // A joined child's write lock is its `run.json` (design §5.3), the lock
      // the engine's own writes take; its definition is the root's.
      return withFileLock(lockPath, async () => {
        const source = joined
          ? await readJoinedForClaim(workspaceRoot, joined)
          : await this.readRun(workspaceRoot, address);
        const claim = claimStepIn(source, stepId, startedAt);
        if (claim.status === STEP_CLAIM_OUTCOMES.CLAIMED) {
          if (joined) {
            await writeJoinedChildState(lockPath, claim.workingFile, {
              skipLock: true,
            });
          } else {
            await writeRunFileAtomic(runFilePath, claim.workingFile);
          }
        }
        return claim;
      });
    });
  }

  /**
   * Edit one explicitly addressed step without binding an executor. The
   * transaction is usable by Node-only callers while the target run executes;
   * the boundary check keeps the completed prefix and in-flight step stable.
   */
  static async editStepAtRun(
    workspaceRoot: string,
    address: RunAddress,
    index: number,
    change: RunStepChange,
    expectedDefinitionRevision: number,
    lineageRepository: WorkflowLineageRepository = new WorkflowLineageRepository(),
    allowInterruptedRun = false,
    executionRoot?: string
  ): Promise<RunContinuationMutationResult> {
    await assertDefinitionActionAllowed(address);
    const joinedChild = isChildRunAddress(address) ? address : undefined;
    if (joinedChild) {
      const { result: _none, ...commit } =
        await ChildDefinitionTransaction.mutate(
          workspaceRoot,
          joinedChild,
          expectedDefinitionRevision,
          (joined) => {
            assertEditableState(joined, allowInterruptedRun);
            return transformEdit(joined, index, change, {
              workspaceRoot,
              executionRoot,
            });
          },
          { action: RUN_CONTINUATION_ACTIONS.EDIT, lineageRepository }
        );
      void _none;
      return commitResultOf(commit);
    }
    return this.mutateRunDefinition(
      workspaceRoot,
      address,
      expectedDefinitionRevision,
      (source) =>
        transformEdit(source, index, change, { workspaceRoot, executionRoot }),
      {
        lineageRepository,
        allowDuringPendingRewind: true,
        allowInterruptedRun,
      }
    );
  }

  /** Edit the workflow settings of an explicitly addressed, joined child. */
  static async updateChildPropertiesAtRun(
    workspaceRoot: string,
    address: ChildRunAddress,
    properties: Record<string, unknown>,
    expectedDefinitionRevision: number,
    lineageRepository: WorkflowLineageRepository = new WorkflowLineageRepository(),
    allowInterruptedRun = false
  ): Promise<RunContinuationMutationResult> {
    const commit = await WorkingFileManager.updateChildPropertiesAtRun(
      workspaceRoot,
      address,
      properties,
      expectedDefinitionRevision,
      {
        allowDeletes: true,
        resolveProperties: (joined) => {
          assertEditableState(joined, allowInterruptedRun);
          return properties;
        },
      },
      lineageRepository
    );
    return commitResultOf(commit);
  }

  /**
   * Remove explicitly addressed steps. Never refused because another step
   * references them; `warning` names the steps whose references it affected.
   */
  static async removeStepsAtRun(
    workspaceRoot: string,
    address: RunAddress,
    indices: number[],
    expectedDefinitionRevision: number,
    lineageRepository: WorkflowLineageRepository = new WorkflowLineageRepository(),
    allowInterruptedRun = false
  ): Promise<RunContinuationMutationResult> {
    await assertDefinitionActionAllowed(address);
    const joinedChild = isChildRunAddress(address) ? address : undefined;
    if (joinedChild) {
      const { result, ...commit } = await ChildDefinitionTransaction.mutate(
        workspaceRoot,
        joinedChild,
        expectedDefinitionRevision,
        (joined) => {
          assertEditableState(joined, allowInterruptedRun);
          return transformRemove(joined, indices);
        },
        { action: RUN_CONTINUATION_ACTIONS.EDIT, lineageRepository }
      );
      return { ...commitResultOf(commit), ...withWarning(result.warning) };
    }
    let warning: string | undefined;
    const written = await this.mutateRunDefinition(
      workspaceRoot,
      address,
      expectedDefinitionRevision,
      (source) => {
        const { workingFile, result } = transformRemove(source, indices);
        warning = result.warning;
        return { workingFile, result: undefined };
      },
      { lineageRepository, allowInterruptedRun }
    );
    return { ...written, ...withWarning(warning) };
  }

  /** Reorder the pending suffix using absolute workflow step indices. */
  static async reorderStepsAtRun(
    workspaceRoot: string,
    address: RunAddress,
    absoluteOrder: number[],
    expectedDefinitionRevision: number,
    lineageRepository: WorkflowLineageRepository = new WorkflowLineageRepository(),
    pendingGroups?: PendingParallelGroupRange[],
    allowInterruptedRun = false
  ): Promise<RunContinuationMutationResult> {
    await assertDefinitionActionAllowed(address);
    const joinedChild = isChildRunAddress(address) ? address : undefined;
    if (joinedChild) {
      const { result, ...commit } = await ChildDefinitionTransaction.mutate(
        workspaceRoot,
        joinedChild,
        expectedDefinitionRevision,
        (joined) => {
          assertEditableState(joined, allowInterruptedRun);
          return transformReorder(joined, absoluteOrder, pendingGroups);
        },
        { action: RUN_CONTINUATION_ACTIONS.EDIT, lineageRepository }
      );
      return { ...commitResultOf(commit), ...withWarning(result.warning) };
    }
    let warning: string | undefined;
    const written = await this.mutateRunDefinition(
      workspaceRoot,
      address,
      expectedDefinitionRevision,
      (source) => {
        const { workingFile, result } = transformReorder(
          source,
          absoluteOrder,
          pendingGroups
        );
        warning = result.warning;
        return { workingFile, result: undefined };
      },
      { lineageRepository, allowInterruptedRun }
    );
    return { ...written, ...withWarning(warning) };
  }

  private static async mutateRunDefinition(
    workspaceRoot: string,
    address: RunAddress,
    expectedDefinitionRevision: number,
    transform: (source: WorkingFile) => {
      workingFile: WorkingFile;
      result: undefined;
    },
    options: RunDefinitionMutationOptions = {}
  ): Promise<RunContinuationMutationResult> {
    const lineageRepository =
      options.lineageRepository ?? new WorkflowLineageRepository();
    await assertDefinitionActionAllowed(address);
    const runFilePath = WorkflowPaths.runStatePath(workspaceRoot, address);
    const descriptorPath = WorkflowPaths.descriptorPath(
      workspaceRoot,
      address.workflowKey
    );
    return withFileLock(descriptorPath, async () => {
      const descriptor = await lineageRepository.readDescriptor(
        workspaceRoot,
        address.workflowKey
      );
      if (descriptor.pendingEdit) {
        const pendingRewindOnThisRun =
          descriptor.pendingEdit.kind === WORKTREE_EDIT_KINDS.REWIND &&
          descriptor.pendingEdit.runRef === address.runRef &&
          !address.child;
        if (!options.allowDuringPendingRewind || !pendingRewindOnThisRun) {
          throw new Error(
            "Cannot edit while this workflow has a draft or pending continuation"
          );
        }
      }
      return withFileLock(runFilePath, async () => {
        const source = await this.readRun(workspaceRoot, address);
        assertRunNotImportedViewOnly(source._runtime?.importedFrom);
        const sourceRevision = source.definitionRevision ?? 1;
        assertDefinitionRevision(expectedDefinitionRevision, sourceRevision);
        assertEditableState(source, options.allowInterruptedRun);
        const { workingFile, result } = transform(source);
        // A transform that produced the definition already on disk must not
        // bump `definitionRevision`. That revision is the optimistic-concurrency
        // token every client echoes on its next mutation, so bumping it for a
        // write that persists nothing supersedes a revision the client is still
        // legitimately holding and rejects its *next* real action as a
        // conflict — the manufactured half of "Definition revision conflict"
        // during fast editing/undo. Nothing downstream needs a write here: the
        // bytes are identical, so viewers already hold this content.
        if (isDeepStrictEqual(source, workingFile)) {
          return {
            workingFile: source,
            definitionRevision: sourceRevision,
            descriptorRevision: descriptor.revision,
            result,
          };
        }
        const persisted: WorkingFile = {
          ...workingFile,
          definitionRevision: sourceRevision + 1,
        };
        await writeRunFileAtomic(runFilePath, persisted);
        return {
          workingFile: persisted,
          definitionRevision: persisted.definitionRevision,
          descriptorRevision: descriptor.revision,
          result,
        };
      });
    });
  }

  /**
   * The run file's current `definitionRevision`, for an additive caller
   * (the dashboard's "run alongside") that has no revision of its own to
   * assert; the transaction re-checks it under the run-file lock.
   */
  static async readRunDefinitionRevision(
    workspaceRoot: string,
    address: RunAddress
  ): Promise<number> {
    const run = await this.readContinuationTarget(workspaceRoot, address);
    return run.definitionRevision ?? 1;
  }

  /**
   * The run a continuation is validated against. A joined child's definition
   * lives in its root run file, so its revision is the join's (the root's),
   * the one `ChildDefinitionTransaction` checks. A joined child has no file
   * of its own to echo a revision from. Untrusted or orphaned joins are refused before validation.
   */
  /** Read the run (or joined child) a continuation targets; changes nothing. */
  static async readContinuationTarget(
    workspaceRoot: string,
    address: RunAddress
  ): Promise<WorkingFile> {
    if (isChildRunAddress(address)) {
      const joined = await ChildRunStore.readJoined(workspaceRoot, address);
      assertChildRunContinuable(joined);
      return joined.workingFile;
    }
    return this.readRun(workspaceRoot, address);
  }

  private static async readRun(
    workspaceRoot: string,
    address: RunAddress
  ): Promise<WorkingFile> {
    // Every child is read through its store before here: a
    // child's `run.json` is not a run file.
    if (isChildRunAddress(address)) throw new ChildRunDirectActionError();
    try {
      const filePath = WorkflowPaths.runStatePath(workspaceRoot, address);
      // The run file read boundary: linked steps come back expanded, so an
      // edit to one detaches it on the next write (it is never lost).
      return normalizeParsedWorkingFile(
        JSON.parse(await fs.readFile(filePath, "utf8")) as WorkingFile,
        filePath
      );
    } catch (error) {
      throw new Error(
        `Failed to read run ${address.workflowKey}/${address.runRef}: ${getErrorMessage(error)}`
      );
    }
  }
}

function isInFlightExecutionState(state: ExecutionState | undefined): boolean {
  return state !== undefined && IN_FLIGHT_EXECUTION_STATES.has(state);
}

/**
 * Whether this run executes in the workspace's main checkout. The caller
 * passes the run's execution root when it knows it (the MCP server attached
 * to the run does); otherwise the run's own worktree record names it, and a
 * run without one runs where it was started. That fallback is wrong only for
 * an inherited child (D4a), which has no record yet runs in its parent's
 * worktree, so callers that serve a child must pass `executionRoot`.
 */
function runExecutesInMainCheckout(
  source: WorkingFile,
  stateRoot: string,
  executionRoot: string | undefined
): boolean {
  return runsInMainCheckout(
    executionRoot ?? source._runtime?.worktree?.executionRoot ?? stateRoot,
    stateRoot
  );
}

/**
 * D14: the `MERGE_INTO_SHARED_ROOT` issue among the members of a group that
 * is running: a lane whose child merges into this run's checkout beside a
 * member that edits that checkout. Members that already completed, and
 * disabled ones, no longer edit it. Every other member, running or still
 * pending, runs beside the rest. A workflow member with no `worktree` (an
 * inheriting child) runs in this run's root, so it counts as editing it, as
 * in group preflight. A file child is never parsed here and counts as
 * neither, unless its caller parsed it and passed its plan in `plans`.
 * Shared by the `parallelWithCurrent` join and an edit of a running group's
 * member, so both refuse with the preflight's text.
 */
function mergeIntoSharedRootIssueInGroup(
  source: WorkingFile,
  steps: readonly WorkflowStep[],
  group: ParallelGroupDefinition,
  parentRunsInMainCheckout: boolean,
  plans?: ReadonlyMap<string, SubWorkflowWorktreePlan>
): ParallelGroupPreflightIssue | undefined {
  const users: ParentCheckoutUser[] = [];
  for (let index = group.startIndex; index <= group.endIndex; index += 1) {
    const step = steps[index];
    if (
      !step ||
      step.enabled === false ||
      step._runtime?.completedAt !== undefined
    ) {
      continue;
    }
    users.push({
      stepIndex: index,
      use: stepParentCheckoutUse(
        step,
        parentRunsInMainCheckout,
        step._runtime?.stepId ? plans?.get(step._runtime.stepId) : undefined,
        source.worktreePresets
      ),
    });
  }
  return mergeIntoSharedRootIssueAmong({ ...source, steps: [...steps] }, users);
}

/**
 * The parallel group whose members run now: the group holding the execution
 * head while a step is in flight, or once any of its members has started
 * (a run paused or interrupted inside it resumes those members together).
 * A group the head has not reached, or that no member has entered, is
 * decided by its own preflight when it is dispatched.
 */
function runningParallelGroup(
  source: WorkingFile,
  topology: ParallelGroupTopology
): ParallelGroupDefinition | undefined {
  if (!isExecutionActiveState(source._runtime?.executionState))
    return undefined;
  const currentIndex = source._runtime?.currentIndex ?? 0;
  const group = topology.parallelGroups.find(
    (candidate) =>
      currentIndex >= candidate.startIndex && currentIndex <= candidate.endIndex
  );
  if (!group) return undefined;
  const underWay =
    hasInFlightStep(
      source._runtime?.executionState,
      source._runtime?.finalStep?.phase
    ) ||
    source._runtime?.activeParallelGroup?.groupId === group.id ||
    topology.steps
      .slice(group.startIndex, group.endIndex + 1)
      .some((step) => hasStarted(step));
  return underWay ? group : undefined;
}

/**
 * D14: an edit of a member of the running group is refused exactly as a
 * `parallelWithCurrent` join would be, when it puts that member in a
 * `MERGE_INTO_SHARED_ROOT` conflict: making it a merging lane beside a member
 * that edits this run's checkout, or making it such a member beside a
 * merging lane. An edit that leaves the member outside any conflict, or
 * outside the running group, is not checked here.
 */
function assertEditDoesNotMergeIntoSharedRoot(
  source: WorkingFile,
  topology: ParallelGroupTopology,
  nextSteps: readonly WorkflowStep[],
  index: number,
  parentRunsInMainCheckout: boolean
): void {
  const group = runningParallelGroup(source, topology);
  if (!group || index < group.startIndex || index > group.endIndex) return;
  const involves = (issue: ParallelGroupPreflightIssue | undefined) =>
    issue?.memberIndices.includes(index) ?? false;
  const after = mergeIntoSharedRootIssueInGroup(
    source,
    nextSteps,
    group,
    parentRunsInMainCheckout
  );
  if (!involves(after)) return;
  const before = mergeIntoSharedRootIssueInGroup(
    source,
    topology.steps,
    group,
    parentRunsInMainCheckout
  );
  if (involves(before)) return;
  throw new Error(`edit was rejected: ${after!.message}`);
}

/**
 * When `index` is a step that continuation of a settled ERROR run will retry
 * (the failed step, or a failed parallel group's unsuccessful member), apply
 * that retry's rewind now: move the head and reset every step it retries
 * (keeping their step ids), so the mutation guards treat them as the pending
 * steps continuation will run. Mutates `source._runtime` and `steps` in place.
 */
export function rewindTargetedFailure(
  source: WorkingFile,
  steps: WorkflowStep[],
  index: number
): void {
  const retry = getTerminalFailureRetry({
    executionState: source._runtime?.executionState,
    currentIndex: source._runtime?.currentIndex,
    steps,
    parallelGroups: source.parallelGroups,
  });
  if (!retry?.resetIndices.includes(index) || !source._runtime) return;
  source._runtime = { ...source._runtime, currentIndex: retry.headIndex };
  for (const resetIndex of retry.resetIndices) {
    const hadAttempts = hasStarted(steps[resetIndex]);
    steps[resetIndex] = resetStepRuntimeForRewind(steps[resetIndex]);
    if (hadAttempts) {
      steps[resetIndex]._runtime = {
        ...steps[resetIndex]._runtime,
        rewoundFailure: true,
      };
    }
  }
}

/** The protected terminal failure of a persisted run's definition. */
export function protectedTerminalFailureOf(
  source: WorkingFile,
  steps: readonly WorkflowStep[],
  currentIndex = source._runtime?.currentIndex
): ProtectedTerminalFailure {
  return getProtectedTerminalFailure({
    executionState: source._runtime?.executionState,
    currentIndex,
    steps,
    parallelGroups: source.parallelGroups,
  });
}

/** Refuse removing a step whose recorded attempts must stay at its position. */
export function assertRemovableTerminalFailure(
  source: WorkingFile,
  steps: readonly WorkflowStep[],
  index: number
): void {
  const protectedFailure = protectedTerminalFailureOf(source, steps);
  if (protectedFailure.indices.includes(index)) {
    throw new Error(
      terminalFailureMutationMessage("remove", protectedFailure.inParallelGroup)
    );
  }
}

function isExecutionActiveState(state: ExecutionState | undefined): boolean {
  return state !== undefined && ACTIVE_EXECUTION_STATES.has(state);
}

/**
 * Keep addressed Node-only mutations aligned with PromptQueue's execution
 * boundary. The persisted executed prefix and terminal step states remain
 * immutable after execution stops; only the in-flight head check is transient.
 */
export function assertEditableDuringExecution(
  source: WorkingFile,
  steps: WorkflowStep[],
  index: number,
  operation: string
): void {
  const currentIndex = source._runtime?.currentIndex ?? 0;
  const step = steps[index];
  const isExecutedPrefix = index < currentIndex;
  const hasTerminalStatus = step?._runtime?.terminalStatus !== undefined;
  if (isExecutedPrefix || hasTerminalStatus) {
    assertStepMutable(step, operation, "completedPrefix");
    if (!hasStarted(step)) {
      // Older or partial working files may carry the run boundary or terminal
      // status without the timestamps assertStepMutable normally uses as proof.
      throw new Error(STEP_MUTATION_ERROR_MESSAGES.completed(operation));
    }
  }

  if (!isExecutionActiveState(source._runtime?.executionState)) return;
  assertStepMutable(step, operation);
  if (
    index === currentIndex &&
    hasInFlightStep(
      source._runtime?.executionState,
      source._runtime?.finalStep?.phase
    )
  ) {
    // Legacy working files may predate per-step claim metadata. Keep the
    // execution-head boundary as a compatibility backstop until they claim.
    if (!hasStarted(step)) {
      throw new Error(`Cannot ${operation} the currently executing step`);
    }
  }
}

/**
 * Fields an addressed edit may never reach through `clearProperties`.
 * `updates`/`replace` are already sanitized by `stripStepRuntime` and
 * `stripViewOnlyWorkflowStepFields`, but `buildClearUpdates` writes whatever
 * keys it is handed straight onto the merged step. Without this, a caller
 * could clear `_runtime` — erasing `completedAt`, and with it the step's
 * membership in `immutablePrefixLength`, which is the conservative insertion
 * floor retained for numeric cross-process positions and legacy files. The
 * queue's disk merge uses stepId directly; this floor is not a second merge
 * identity rule.
 */
const NON_CLEARABLE_STEP_PROPERTIES = ["_runtime", "status", "details", "type"];

function assertClearablePropertiesAreEditable(
  clearProperties: string[] | undefined
): void {
  const rejected = clearProperties?.filter((property) =>
    NON_CLEARABLE_STEP_PROPERTIES.includes(property)
  );
  if (rejected?.length) {
    throw new Error(
      `Cannot clear internal step ${rejected.length === 1 ? "property" : "properties"}: ${rejected.join(", ")}`
    );
  }
}

/**
 * `allowEmptyText` is for an edit made by the author (dashboard Save): a
 * prompt or inline script may be cleared and comes back as an `EMPTY_STEP`
 * warning. Steps an agent or the CLI adds or rewrites keep the strict rule
 * (see {@link assertEditKeepsStepText}); an empty script `use` is a broken
 * reference and is never allowed.
 */
function assertStepHasRequiredContent(
  step: WorkflowStep,
  options: { allowEmptyText?: boolean } = {}
): void {
  const stepType = getStepType(step);
  switch (stepType) {
    case STEP_TYPES.SCRIPT:
      if (!isScriptStep(step)) {
        throw new Error("A script step must keep a non-empty script");
      }
      if (isScriptStepReference(step)) {
        if (step.use.trim().length === 0) {
          throw new Error("A script step must keep a non-empty script");
        }
      } else if (
        !options.allowEmptyText &&
        (typeof step.script !== "string" || step.script.trim().length === 0)
      ) {
        throw new Error("A script step must keep a non-empty script");
      }
      return;
    case STEP_TYPES.PROMPT:
      if (
        !isPromptStep(step) ||
        (typeof step.prompt !== "string" && !options.allowEmptyText) ||
        (!options.allowEmptyText && step.prompt.trim().length === 0)
      ) {
        throw new Error("A prompt step must keep a non-empty prompt");
      }
      return;
    case STEP_TYPES.WORKFLOW:
      if (!isSubWorkflowStep(step)) {
        throw new Error("A workflow step must keep its workflow kind");
      }
      if (typeof step.workflow === "string") {
        if (step.workflow.trim().length === 0) {
          throw new Error(
            "A workflow step must keep a non-empty workflow path"
          );
        }
      } else {
        const invalid = describeInvalidInlineSubWorkflowDefinition(
          step.workflow
        );
        if (invalid) {
          throw new Error(
            `A workflow step must keep a valid inline workflow: ${invalid}`
          );
        }
      }
      return;
    default:
      return assertNever(stepType);
  }
}

/**
 * The boundary rule for edits that do not come from the dashboard editor: the
 * MCP `edit_step` tool and the CLI `step edit` command may not blank a step's
 * prompt or inline script. An empty step is an unfinished step the author
 * leaves for themselves (see `EMPTY_STEP`); an agent or script has no reason
 * to create one. {@link transformEdit} itself allows it, because dashboard
 * Save does.
 */
export function assertEditKeepsStepText(
  change: RunStepChange,
  caller: string
): void {
  const blank = (value: unknown) =>
    typeof value !== "string" || value.trim().length === 0;
  const fail = (field: string): never => {
    throw new Error(
      `${caller}: a step must keep a non-empty ${field}; write the text, or disable or remove the step instead.`
    );
  };
  if ("replace" in change) {
    const field = isUnfinishedStep(change.replace)
      ? emptyStepField(change.replace)
      : undefined;
    if (field) fail(field);
  } else {
    const updates = change.updates as Record<string, unknown>;
    for (const field of ["prompt", "script"]) {
      if (
        Object.prototype.hasOwnProperty.call(updates, field) &&
        blank(updates[field])
      ) {
        fail(field);
      }
    }
  }
  for (const field of ["prompt", "script"]) {
    if (change.clearProperties?.includes(field)) fail(field);
  }
}

function assertIncomingStepsHaveRequiredContent(
  steps: readonly WorkflowStep[]
): void {
  for (const step of steps) {
    assertStepHasRequiredContent(step, {
      allowEmptyText: step.enabled === false,
    });
  }
}

function assertPendingRewindSuffix(
  source: WorkingFile,
  index: number,
  operation: string
): void {
  const boundary = source._runtime?.pendingRewind?.fromStepIndex;
  if (boundary !== undefined && index < boundary) {
    throw new Error(
      `Cannot ${operation} a preserved prefix step while a continuation is pending`
    );
  }
}

function assertPendingReorderIsSafe(
  source: WorkingFile,
  steps: WorkflowStep[],
  newPendingOrder: number[]
): void {
  if (source._runtime?.pendingRewind) return;
  if (!isExecutionActiveState(source._runtime?.executionState)) return;

  const currentIndex = source._runtime?.currentIndex ?? 0;
  // The topology transform performs the actual structural validation against
  // every started step. This preflight only retains the legacy current-index
  // boundary for files that have not yet been claimed by ID.
  if (
    hasInFlightStep(
      source._runtime?.executionState,
      source._runtime?.finalStep?.phase
    ) &&
    newPendingOrder.length > 0 &&
    !hasStarted(steps[currentIndex]) &&
    newPendingOrder[0] !== 0
  ) {
    throw new Error("Cannot reorder the currently executing step");
  }
}

/**
 * Conservative floor for a numeric cross-process insert. Steps that already
 * recorded a terminal `completedAt` remain index anchors because
 * `manifest.json`/`events.jsonl` address their recorded attempts by position.
 * The actual structural rule is `assertStartedStepPositionsPreserved`; this
 * helper only keeps legacy, ID-less callers from attempting an obviously unsafe
 * prefix splice before that validator runs.
 */
function immutablePrefixLength(steps: WorkflowStep[]): number {
  let boundary = 0;
  steps.forEach((step, index) => {
    if (step._runtime?.completedAt !== undefined) {
      boundary = index + 1;
    }
  });
  return boundary;
}

/** What {@link transformAppend} reports besides the new file. */
export interface RunAppendTransformResult {
  placement: ParallelGroupInsertPlacement;
  /** @deprecated Use placement.insertedIndex. */
  insertIndex: number;
  parallelGroupsAdded: ParallelGroupDefinition[];
  stepsAdded: number;
  /** Steps whose positional references now resolve differently. */
  warning?: string;
}

/**
 * A joined child's commit in the shape a run mutation returns. The revision
 * is the joined one (the root's).
 */
function commitResultOf(
  commit: Omit<ChildDefinitionCommit<unknown>, "result">
): RunContinuationMutationResult {
  return {
    workingFile: commit.workingFile,
    definitionRevision: commit.definitionRevision,
    descriptorRevision: commit.descriptorRevision,
  };
}

function assertEditableState(
  source: WorkingFile,
  allowInterruptedRun: boolean | undefined
): void {
  const sourceState = source._runtime?.executionState;
  if (!allowInterruptedRun && isInFlightExecutionState(sourceState)) {
    throw new Error(`Cannot edit while run is in state ${sourceState}`);
  }
}

/**
 * Append (or insert at `position`) a tail of steps, the pure half of
 * {@link RunContinuationService.appendStepsToRun}: every guard that reads the
 * run is here, so a joined child run's transaction runs the same ones on its
 * joined view (design §6.2). `ids` mints the new steps' ids; omitted, they
 * get random UUIDs as a top-level run's always have. The caller bumps
 * `definitionRevision`.
 */
export function transformAppend(
  source: WorkingFile,
  incomingTopology: ParallelGroupTopology,
  position: QueuePosition | number,
  globalMaxSteps: number,
  allowInterruptedRun: boolean,
  ids?: InlineIdAllocator,
  presetsPatch?: PresetsPatch
): { workingFile: WorkingFile; result: RunAppendTransformResult } {
  // Resolved first: a conflicting name refuses the append before any write.
  const mergedPresets = mergePresetsPatch(source, presetsPatch);
  const sourceState = source._runtime?.executionState;
  if (
    !allowInterruptedRun &&
    sourceState !== undefined &&
    IN_FLIGHT_EXECUTION_STATES.has(sourceState)
  ) {
    throw new Error(`Cannot append while run is in state ${sourceState}`);
  }
  const currentQueueSize = source.steps?.length ?? 0;
  const stepsToAdd = incomingTopology.steps.length;
  // Resolve against the run file read under this lock, so workflow edits
  // take effect at the next append and concurrent appends cannot pass
  // against stale counts.
  const workflowMaxSteps = resolveWorkflowMaxSteps(source);
  const effectiveMaxSteps = resolveEffectiveMaxSteps(
    workflowMaxSteps,
    globalMaxSteps
  );
  if (exceedsLimit(currentQueueSize + stepsToAdd, effectiveMaxSteps)) {
    throw new Error(
      buildQueueSizeLimitAgentMessage(
        currentQueueSize,
        effectiveMaxSteps,
        getEffectiveMaxStepsSource(workflowMaxSteps)
      )
    );
  }
  // Resolve the splice point from the run file read under this same
  // lock. Reading it earlier (or from the caller's snapshot) would let
  // the executing run advance in between and land `next` on the wrong
  // step.
  const sourceTopology = normalizeParallelGroupTopology({
    steps: ensureStepIds(source.steps ?? []),
    parallelGroups: source.parallelGroups,
  });
  const identifiedTail = ensureStepIds(
    [
      ...sourceTopology.steps,
      ...stripStepRuntime(
        adoptLinkedSteps(
          incomingTopology.steps,
          linkScopeAfterPatch(source, mergedPresets)
        )
      ),
    ],
    undefined,
    ids
  ).slice(sourceTopology.steps.length);
  const sanitizedIncomingTopology = {
    steps: identifiedTail.map(stripViewOnlyWorkflowStepFields),
    // A joined child's new groups take the body's id scheme (`inline-<k>`).
    parallelGroups: ids
      ? incomingTopology.parallelGroups.map((group) => ({
          ...group,
          id: ids.groupId(),
        }))
      : incomingTopology.parallelGroups,
  };
  // A paused run's currentIndex already names the next pending step (pause
  // lands on a step boundary), so `next` means "before current" there.
  const effectivePosition =
    position === QUEUE_POSITION.NEXT && sourceState === EXECUTION_STATES.PAUSED
      ? QUEUE_POSITION.BEFORE_CURRENT
      : position;
  const requestedIndex =
    typeof effectivePosition === "number"
      ? effectivePosition
      : Math.max(
          resolveQueueInsertIndex(
            effectivePosition,
            source._runtime?.currentIndex ?? sourceTopology.steps.length,
            sourceTopology.steps.length,
            sourceTopology.parallelGroups
          ),
          immutablePrefixLength(sourceTopology.steps)
        );
  if (
    typeof position === "number" &&
    (!Number.isInteger(requestedIndex) ||
      requestedIndex < 0 ||
      requestedIndex > sourceTopology.steps.length)
  ) {
    throw new Error(`Invalid insert index: ${requestedIndex}`);
  }
  const placement = resolveParallelGroupInsertIndex(
    sourceTopology,
    requestedIndex,
    PARALLEL_GROUP_INSERT_POSITIONS.AFTER
  );
  if (typeof position === "number") {
    assertEditableDuringExecution(
      source,
      sourceTopology.steps,
      placement.insertedIndex,
      "insert"
    );
  }
  const nextTopology = insertParallelGroupTopology(
    sourceTopology,
    requestedIndex,
    sanitizedIncomingTopology
  );
  const shiftedReferences = findShiftedStepReferences(
    sourceTopology.steps,
    nextTopology.steps,
    {
      finalStep: source.finalStep,
      workflowDefaults: source,
    }
  );

  assertNoParallelSiblingReferences(
    {
      steps: nextTopology.steps,
      parallelGroups: nextTopology.parallelGroups,
    },
    source
  );
  const incomingGroupIds = new Set(
    sanitizedIncomingTopology.parallelGroups.map((group) => group.id)
  );
  const parallelGroupsAdded = nextTopology.parallelGroups.filter((group) =>
    incomingGroupIds.has(group.id)
  );
  const workingFile: WorkingFile = {
    ...source,
    ...(mergedPresets ?? {}),
    steps: nextTopology.steps,
    parallelGroups: nextTopology.parallelGroups,
    _runtime: {
      currentIndex: source._runtime?.currentIndex ?? 0,
      executionState: source._runtime?.executionState ?? EXECUTION_STATES.IDLE,
      ...source._runtime,
      lastActivityAt: Date.now(),
    },
  };
  return {
    workingFile,
    result: {
      placement,
      insertIndex: placement.insertedIndex,
      parallelGroupsAdded,
      stepsAdded: stepsToAdd,
      ...withWarning(
        describeShiftedStepReferences(
          describeStepInsertion(stepsToAdd),
          shiftedReferences
        )
      ),
    },
  };
}

/** What {@link transformJoinActiveGroup} reports besides the new file. */
export type RunParallelJoinTransformResult = Omit<
  RunParallelJoinMutationResult,
  "workingFile" | "definitionRevision" | "descriptorRevision"
>;

/**
 * Admit flat members into the running group, or promote the running step into
 * an ad-hoc group (`parallelWithCurrent`): the pure half of
 * {@link RunContinuationService.appendStepsToActiveParallelGroup}. A joined
 * child's transaction runs it on its joined view, whose `activeParallelGroup`
 * is the child's own (design §6.2). `ids` mints the members' ids and a
 * promoted group's; omitted, they are random UUIDs. The caller bumps
 * `definitionRevision`.
 */
export function transformJoinActiveGroup(
  source: WorkingFile,
  steps: WorkflowStep[],
  globalMaxSteps: number,
  options: {
    configuredParallelWidth: number;
    workspaceRoot: string;
    executionRoot?: string;
    incomingWorktreePlans?: readonly (SubWorkflowWorktreePlan | undefined)[];
    /** Presets the steps need, added in the same write. */
    presetsPatch?: PresetsPatch;
  },
  ids?: InlineIdAllocator
): { workingFile: WorkingFile; result: RunParallelJoinTransformResult } {
  const mergedPresets = mergePresetsPatch(source, options.presetsPatch);
  const sourceState = source._runtime?.executionState;
  if (sourceState !== EXECUTION_STATES.RUNNING) {
    throw new Error(
      `parallelWithCurrent requires a running queue step; run is in state ${sourceState ?? EXECUTION_STATES.IDLE}`
    );
  }
  if (source._runtime?.finalStep?.phase === FINAL_STEP_PHASES.FINAL_STEP) {
    throw new Error(
      "The final step cannot run in parallel. parallelWithCurrent was rejected."
    );
  }
  const effectiveWidth = getEffectiveParallelGroupWidth(
    options.configuredParallelWidth
  );
  if (effectiveWidth <= 1) {
    throw new Error(
      "Parallel width is 1. Raise queue.maxParallelSteps to run in parallel."
    );
  }

  const sourceTopology = normalizeParallelGroupTopology({
    steps: ensureStepIds(source.steps ?? []),
    parallelGroups: source.parallelGroups,
  });
  const currentIndex = source._runtime?.currentIndex ?? 0;
  const activeRuntime = source._runtime?.activeParallelGroup;
  const containingGroup = sourceTopology.parallelGroups.find(
    (group) =>
      currentIndex >= group.startIndex && currentIndex <= group.endIndex
  );
  if (
    !isActiveQueueWorkRunning(
      sourceTopology.steps,
      currentIndex,
      containingGroup
    )
  ) {
    throw new Error(
      "No queue step is currently running. parallelWithCurrent was rejected."
    );
  }
  if (activeRuntime) {
    if (activeRuntime.admission !== PARALLEL_GROUP_ADMISSION.ACCEPTING) {
      throw new Error(
        "No parallel group is accepting members. parallelWithCurrent was rejected."
      );
    }
    if (!containingGroup || containingGroup.id !== activeRuntime.groupId) {
      throw new Error(
        "The active parallel group is missing from the current definition. parallelWithCurrent was rejected."
      );
    }
  } else if (containingGroup) {
    throw new Error(
      "No parallel group is accepting members. parallelWithCurrent was rejected."
    );
  }

  const currentQueueSize = sourceTopology.steps.length;
  const workflowMaxSteps = resolveWorkflowMaxSteps(source);
  const effectiveMaxSteps = resolveEffectiveMaxSteps(
    workflowMaxSteps,
    globalMaxSteps
  );
  if (exceedsLimit(currentQueueSize + steps.length, effectiveMaxSteps)) {
    throw new Error(
      buildQueueSizeLimitAgentMessage(
        currentQueueSize,
        effectiveMaxSteps,
        getEffectiveMaxStepsSource(workflowMaxSteps)
      )
    );
  }

  const identifiedSteps = ensureStepIds(
    [
      ...sourceTopology.steps,
      ...stripStepRuntime(
        adoptLinkedSteps(steps, linkScopeAfterPatch(source, mergedPresets))
      ).map(stripViewOnlyWorkflowStepFields),
    ],
    undefined,
    ids
  ).slice(sourceTopology.steps.length);

  let nextTopology: ParallelGroupTopology;
  let joinedGroupId: string;
  let promoted = false;
  const insertionIndex = containingGroup
    ? containingGroup.endIndex + 1
    : currentIndex + 1;
  if (containingGroup) {
    nextTopology = appendParallelGroupMembers(
      sourceTopology,
      containingGroup.id,
      identifiedSteps
    );
    joinedGroupId = containingGroup.id;
  } else {
    nextTopology = promoteStepToParallelGroup(
      sourceTopology,
      currentIndex,
      identifiedSteps[0],
      { failFast: false, ...(ids ? { groupId: ids.groupId() } : {}) }
    );
    const promotedGroup = nextTopology.parallelGroups.find(
      (group) =>
        currentIndex >= group.startIndex && currentIndex <= group.endIndex
    );
    if (!promotedGroup) {
      throw new Error("Failed to create the ad-hoc parallel group");
    }
    joinedGroupId = promotedGroup.id;
    promoted = true;
    if (identifiedSteps.length > 1) {
      nextTopology = appendParallelGroupMembers(
        nextTopology,
        joinedGroupId,
        identifiedSteps.slice(1)
      );
    }
  }

  const shiftedReferences = findShiftedStepReferences(
    sourceTopology.steps,
    nextTopology.steps,
    {
      finalStep: source.finalStep,
      workflowDefaults: source,
    }
  );

  assertNoParallelSiblingReferences(
    {
      steps: nextTopology.steps,
      parallelGroups: nextTopology.parallelGroups,
    },
    source
  );

  const joinedGroup = nextTopology.parallelGroups.find(
    (group) => group.id === joinedGroupId
  );
  if (!joinedGroup) {
    throw new Error(
      `Cannot join parallel group ${joinedGroupId}: group is missing after insertion`
    );
  }
  const plansByStepId = new Map<string, SubWorkflowWorktreePlan>();
  identifiedSteps.forEach((step, index) => {
    const plan = options.incomingWorktreePlans?.[index];
    const stepId = step._runtime?.stepId;
    if (plan && stepId) plansByStepId.set(stepId, plan);
  });
  const mergeIssue = mergeIntoSharedRootIssueInGroup(
    source,
    nextTopology.steps,
    joinedGroup,
    runExecutesInMainCheckout(
      source,
      options.workspaceRoot,
      options.executionRoot
    ),
    plansByStepId
  );
  if (mergeIssue) {
    throw new Error(
      `${QUEUE_POSITION.PARALLEL_WITH_CURRENT} was rejected: ${mergeIssue.message}`
    );
  }
  const collision = worktreeCollisionIssueAmong(
    { ...source, steps: nextTopology.steps },
    nextTopology.steps.flatMap((step, stepIndex) => {
      if (
        stepIndex < joinedGroup.startIndex ||
        stepIndex > joinedGroup.endIndex ||
        step.enabled === false ||
        step._runtime?.completedAt !== undefined ||
        !isSubWorkflowStep(step)
      )
        return [];
      const plan = step._runtime?.stepId
        ? plansByStepId.get(step._runtime.stepId)
        : undefined;
      return [
        {
          stepIndex,
          branch:
            plan?.namedBranch ??
            (typeof step.workflow === "string"
              ? undefined
              : classifySubWorkflowWorktree(
                  step.workflow.worktree,
                  source.worktreePresets
                ).namedBranch),
        },
      ];
    })
  );
  if (collision)
    throw new Error(
      `${QUEUE_POSITION.PARALLEL_WITH_CURRENT} was rejected: ${collision.message}`
    );
  const placement: ParallelGroupInsertPlacement = {
    requestedIndex: insertionIndex,
    insertedIndex: insertionIndex,
  };
  const workingFile: WorkingFile = {
    ...source,
    ...(mergedPresets ?? {}),
    steps: nextTopology.steps,
    parallelGroups: nextTopology.parallelGroups,
    _runtime: {
      ...source._runtime!,
      activeParallelGroup: {
        groupId: joinedGroup.id,
        admission: PARALLEL_GROUP_ADMISSION.ACCEPTING,
      },
      lastActivityAt: Date.now(),
    },
  };
  const parallelGroupsAdded = promoted ? [joinedGroup] : [];
  return {
    workingFile,
    result: {
      placement,
      insertIndex: placement.insertedIndex,
      parallelGroupsAdded,
      stepsAdded: steps.length,
      joinedParallelGroup: {
        id: joinedGroup.id,
        startIndex: joinedGroup.startIndex,
        endIndex: joinedGroup.endIndex,
        promoted,
      },
      ...withWarning(
        describeShiftedStepReferences(
          describeStepInsertion(steps.length),
          shiftedReferences
        )
      ),
    },
  };
}

/**
 * Edit one step in place: the pure half of
 * {@link RunContinuationService.editStepAtRun}, with every guard (executed
 * prefix, running head, required content, sibling references, shared-root
 * merges, started positions). A joined child's transaction runs it on its
 * joined view (design §6.2). The caller bumps `definitionRevision`.
 */
export function transformEdit(
  source: WorkingFile,
  index: number,
  change: RunStepChange,
  options: { workspaceRoot: string; executionRoot?: string }
): { workingFile: WorkingFile; result: undefined } {
  const topology = normalizeParallelGroupTopology({
    steps: source.steps ?? [],
    parallelGroups: source.parallelGroups,
  });
  assertStepIndex(topology.steps.length, index, "edit");
  rewindTargetedFailure(source, topology.steps, index);
  assertEditableDuringExecution(source, topology.steps, index, "edit");
  assertPendingRewindSuffix(source, index, "edit");
  assertClearablePropertiesAreEditable(change.clearProperties);
  const incomingStep = stripViewOnlyWorkflowStepFields(
    stripStepRuntime([
      "replace" in change ? change.replace : (change.updates as WorkflowStep),
    ])[0]
  );
  // The merge keeps the recorded `resolvedWorkflow` of a same-kind edit even
  // when the path changed; the carry drops it then, and never takes one from
  // the client (`stripStepRuntime` already removed any it supplied).
  const mergedStep = carryQueueSlotRuntime(
    topology.steps[index],
    carryResolvedWorkflow(
      topology.steps[index],
      mergeWorkflowStepUpdate(
        topology.steps[index],
        incomingStep,
        change.clearProperties
      )
    )
  );
  assertStepHasRequiredContent(mergedStep, { allowEmptyText: true });
  const nextTopology = replaceParallelGroupStep(topology, index, mergedStep);
  const containingGroup = nextTopology.parallelGroups.find(
    (group) => index >= group.startIndex && index <= group.endIndex
  );
  if (containingGroup) {
    const issue = namedWorktreeAdmissionIssue(
      source,
      nextTopology.steps
        .slice(containingGroup.startIndex, containingGroup.endIndex + 1)
        .map((step, offset) => ({
          stepIndex: containingGroup.startIndex + offset,
          step,
        }))
    );
    if (issue) throw new Error(issue);
  } else {
    const issue = namedWorktreeAdmissionIssue(source, [
      { stepIndex: index, step: mergedStep },
    ]);
    if (issue) throw new Error(issue);
  }
  assertNoParallelSiblingReferences(nextTopology, source);
  assertEditDoesNotMergeIntoSharedRoot(
    source,
    topology,
    nextTopology.steps,
    index,
    runExecutesInMainCheckout(
      source,
      options.workspaceRoot,
      options.executionRoot
    )
  );
  assertStartedStepPositionsPreserved(
    topology.steps,
    nextTopology.steps,
    "edit"
  );
  return {
    workingFile: {
      ...source,
      steps: nextTopology.steps,
      parallelGroups: nextTopology.parallelGroups,
    },
    result: undefined,
  };
}

/** What {@link transformRemove} and {@link transformReorder} report besides the new file. */
export interface RunTopologyEditTransformResult {
  /** Steps whose positional references now resolve differently. */
  warning?: string;
}

/**
 * Remove steps by index: the pure half of
 * {@link RunContinuationService.removeStepsAtRun}, with every guard (protected
 * terminal failures, the executed prefix and running head, started positions
 * while executing). A joined child's transaction runs it on its joined view
 * (design §6.2). The caller bumps `definitionRevision`.
 */
export function transformRemove(
  source: WorkingFile,
  indices: number[]
): { workingFile: WorkingFile; result: RunTopologyEditTransformResult } {
  const topology = normalizeParallelGroupTopology({
    steps: source.steps ?? [],
    parallelGroups: source.parallelGroups,
  });
  const unique = [...new Set(indices)];
  if (unique.length !== indices.length || unique.length === 0) {
    throw new Error("Remove indices must be a non-empty set of unique indices");
  }
  for (const index of unique) {
    assertStepIndex(topology.steps.length, index, "remove");
    assertRemovableTerminalFailure(source, topology.steps, index);
    rewindTargetedFailure(source, topology.steps, index);
    assertEditableDuringExecution(source, topology.steps, index, "remove");
  }
  const nextTopology = deleteParallelGroupSteps(topology, unique);
  const shiftedReferences = findShiftedStepReferences(
    topology.steps,
    nextTopology.steps,
    {
      finalStep: source.finalStep,
      workflowDefaults: source,
    }
  );

  if (isExecutionActiveState(source._runtime?.executionState)) {
    assertStartedStepPositionsPreserved(
      topology.steps,
      nextTopology.steps,
      "remove"
    );
  }
  const warning = describeShiftedStepReferences(
    describeStepRemoval(unique),
    shiftedReferences
  );
  const currentIndex = source._runtime?.currentIndex ?? 0;
  return {
    workingFile: {
      ...source,
      steps: nextTopology.steps,
      parallelGroups: nextTopology.parallelGroups,
      _runtime: source._runtime
        ? {
            ...source._runtime,
            currentIndex:
              currentIndex -
              unique.filter((index) => index < currentIndex).length,
          }
        : source._runtime,
    },
    result: { warning },
  };
}

/**
 * Reorder the pending suffix by absolute step indices: the pure half of
 * {@link RunContinuationService.reorderStepsAtRun}. Started steps and the
 * running head stay fixed, a protected terminal failure may not move, and a
 * running parallel group refuses a reorder that splits it
 * (`assertPendingReorderIsSafe`). A joined child's transaction runs it on its
 * joined view (design §6.2). The caller bumps `definitionRevision`.
 */
export function transformReorder(
  source: WorkingFile,
  absoluteOrder: number[],
  pendingGroups?: PendingParallelGroupRange[]
): { workingFile: WorkingFile; result: RunTopologyEditTransformResult } {
  const topology = normalizeParallelGroupTopology({
    steps: source.steps ?? [],
    parallelGroups: source.parallelGroups,
  });
  const newPendingOrder = resolvePendingReorder(
    source,
    topology,
    source._runtime?.currentIndex ?? 0,
    absoluteOrder
  );
  // Read the head after resolving: a resolver that moves the terminal
  // failure rewinds the head to it, and the order is relative to that.
  const currentIndex = source._runtime?.currentIndex ?? 0;
  assertPendingReorderIsSafe(source, topology.steps, newPendingOrder);
  const nextTopology = reorderParallelGroupPendingSteps(
    topology,
    currentIndex,
    newPendingOrder,
    pendingGroups,
    hasInFlightStep(
      source._runtime?.executionState,
      source._runtime?.finalStep?.phase
    )
  );
  assertStartedStepPositionsPreserved(
    topology.steps,
    nextTopology.steps,
    "reorder"
  );
  const shiftedReferences = findShiftedStepReferences(
    topology.steps,
    nextTopology.steps,
    {
      finalStep: source.finalStep,
      workflowDefaults: source,
    }
  );

  assertNoParallelSiblingReferences(
    {
      steps: nextTopology.steps,
      parallelGroups: nextTopology.parallelGroups,
    },
    source
  );
  return {
    workingFile: {
      ...source,
      steps: nextTopology.steps,
      parallelGroups: nextTopology.parallelGroups,
    },
    result: {
      warning: describeShiftedStepReferences(
        STEP_REFERENCE_CHANGES.REORDER,
        shiftedReferences
      ),
    },
  };
}

/**
 * The new order of the pending suffix, relative to the head, for an absolute
 * reorder request. Rewinds a targeted terminal failure first, which moves the
 * head (`source._runtime.currentIndex`) to it.
 */
function resolvePendingReorder(
  source: WorkingFile,
  topology: ReturnType<typeof normalizeParallelGroupTopology>,
  currentIndex: number,
  absoluteOrder: number[]
): number[] {
  const protectedFailure = protectedTerminalFailureOf(
    source,
    topology.steps,
    currentIndex
  );
  const reordered = protectedFailure.indices.filter((index) =>
    absoluteOrder.includes(index)
  );
  if (
    reorderMovesProtectedFailure(
      protectedFailure.indices,
      Math.min(...absoluteOrder),
      absoluteOrder
    )
  ) {
    throw new Error(
      terminalFailureMutationMessage(
        "reorder",
        protectedFailure.inParallelGroup
      )
    );
  }
  if (reordered.length > 0) {
    rewindTargetedFailure(source, topology.steps, reordered[0]);
    currentIndex = source._runtime?.currentIndex ?? currentIndex;
  }
  if (absoluteOrder.some((index) => !Number.isInteger(index))) {
    throw new Error("Reorder indices must be integers");
  }
  const fixedIndices = new Set<number>();
  const movableIndices = getReorderableStepIndices(source, topology.steps);
  const executionIsInFlight = hasInFlightStep(
    source._runtime?.executionState,
    source._runtime?.finalStep?.phase
  );
  for (let index = currentIndex; index < topology.steps.length; index++) {
    const isRunningHead = executionIsInFlight && index === currentIndex;
    if (isRunningHead || hasStarted(topology.steps[index])) {
      fixedIndices.add(index);
    }
  }

  if (movableIndices.length === 0) {
    throw new Error("No steps are pending, so there is nothing to reorder");
  }

  if (
    absoluteOrder.length !== movableIndices.length ||
    absoluteOrder.some(
      (index) => !Number.isInteger(index) || !movableIndices.includes(index)
    ) ||
    new Set(absoluteOrder).size !== absoluteOrder.length
  ) {
    throw new Error(
      `Reorder indices must contain exactly ${movableIndices.length} not-yet-started step indices (${movableIndices.join(", ")})`
    );
  }

  let nextMovable = 0;
  return Array.from(
    { length: topology.steps.length - currentIndex },
    (_, offset) => {
      const absoluteIndex = currentIndex + offset;
      const sourceIndex = fixedIndices.has(absoluteIndex)
        ? absoluteIndex
        : absoluteOrder[nextMovable++];
      return sourceIndex - currentIndex;
    }
  );
}

/** Definition actions on joined children use the transaction; other child actions retain their origin guard. */
async function assertDefinitionActionAllowed(
  address: RunAddress,
  action?: RunContinuationAction
): Promise<void> {
  if (
    isChildRunAddress(address) &&
    (action === undefined ||
      action === RUN_CONTINUATION_ACTIONS.EDIT ||
      action === RUN_CONTINUATION_ACTIONS.APPEND)
  ) {
    return;
  }
  assertChildRunActionAllowed(address, action);
}

/** Shared final-step transform; the child transaction guards executed passes. */
export function transformFinalStep(
  source: WorkingFile,
  finalStep: WorkflowStep | null,
  clearProperties?: string[]
): { workingFile: WorkingFile; result: undefined } {
  const workingFile = { ...source };
  if (finalStep === null) {
    delete workingFile.finalStep;
    if (workingFile._runtime?.finalStep) {
      const { finalStep: removed, ...rest } = workingFile._runtime;
      void removed;
      workingFile._runtime = rest;
    }
  } else {
    workingFile.finalStep = buildMergedFinalStepEdit(
      source.finalStep,
      finalStep,
      clearProperties
    );
    assertStepHasRequiredContent(workingFile.finalStep, {
      allowEmptyText: true,
    });
  }
  return { workingFile, result: undefined };
}

/**
 * A joined child's run for a step claim: the join of its root's wrapper and
 * its `run.json`. An untrusted child (a rejected
 * launch record, a changed root, an orphan) is never dispatched.
 */
async function readJoinedForClaim(
  workspaceRoot: string,
  address: ChildRunAddress
): Promise<WorkingFile> {
  const joined = await ChildRunStore.readJoined(workspaceRoot, address);
  if (!joined.trusted)
    throw new Error(
      `Cannot run child run ${formatChildRunSelector(address.child)}: ${joined.reason ?? "its definition is not trusted"}`
    );
  // A run file never holds `name` (a child's is its manifest's), so neither
  // does the state its claim writes.
  return withoutChildRunName(joined.workingFile);
}

/** The claim of `stepId` in `source`: the outcome, and the run it leaves. */
function claimStepIn(
  source: WorkingFile,
  stepId: string,
  startedAt: number
): RunStepClaimResult & { workingFile: WorkingFile } {
  const definitionRevision = source.definitionRevision ?? 1;
  const topology = normalizeParallelGroupTopology({
    steps: source.steps ?? [],
    parallelGroups: source.parallelGroups,
  });
  const stepIndex = findStepIndexById(topology.steps, stepId);
  if (stepIndex < 0) {
    return {
      status: STEP_CLAIM_OUTCOMES.MISSING,
      workingFile: source,
      definitionRevision,
    };
  }
  const step = topology.steps[stepIndex];
  if (step._runtime?.completedAt !== undefined) {
    return {
      status: STEP_CLAIM_OUTCOMES.TERMINAL,
      workingFile: source,
      step,
      stepIndex,
      definitionRevision,
    };
  }
  if (step._runtime?.startedAt !== undefined) {
    return {
      status: STEP_CLAIM_OUTCOMES.ALREADY_CLAIMED,
      workingFile: source,
      step,
      stepIndex,
      definitionRevision,
    };
  }
  // A linked step freezes as its first attempt starts: from here the run
  // file keeps its expansion in full (decision 8).
  const frozen = freezeLinkedStep(step);
  const claimedStep: WorkflowStep = {
    ...frozen,
    _runtime: {
      ...frozen._runtime,
      startedAt,
      rewoundFailure: undefined,
    },
  };
  return {
    status: STEP_CLAIM_OUTCOMES.CLAIMED,
    workingFile: {
      ...source,
      // Claiming is runtime persistence. It must never create a new
      // definition revision or invalidate the definition snapshot.
      definitionRevision,
      steps: topology.steps.map((candidate, index) =>
        index === stepIndex ? claimedStep : candidate
      ),
      parallelGroups: topology.parallelGroups,
    },
    step: claimedStep,
    stepIndex,
    definitionRevision,
  };
}
