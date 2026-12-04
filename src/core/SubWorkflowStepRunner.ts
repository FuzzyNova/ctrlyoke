import { splitLines } from "../utils/TextLines";
import { getFinalAssistantText } from "../utils/StepOutputText";
import {
  TIMELINE_EVENT_TYPES,
  TIMELINE_STORAGE_FILES,
} from "../types/WorkflowTimelineTypes";
import { runAddressDir } from "../utils/WorkflowPaths";
import { describeRunAddress } from "../utils/ChildRunIdentity";
import { promises as fs } from "fs";
import * as path from "path";
import { PlatformAdapter } from "../platform/PlatformAdapter";
import {
  mapExecutionPathToSourceCheckout,
  mapSourceDefinitionPathToExecution,
} from "../platform/WorkspaceRootResolver";
import type {
  ChildRunRecord,
  SubWorkflowOutput,
  SubWorkflowRuntimeMetadata,
} from "../types/CtrlYokeTypes";
import {
  EXECUTION_STATES,
  SubWorkflowStep,
  getFinalStepPassCount,
  type WorkflowAttemptTarget,
} from "../types/CtrlYokeTypes";
import {
  CONDITION_ACTIONS,
  FINAL_STEP_PHASES,
  PROMPT_TERMINAL_STATUS,
  STEP_STATUS,
  SUB_WORKFLOW_CANCELLATION_SOURCES,
  type SubWorkflowCancellationSource,
} from "../types/DashboardConstants";
import type {
  ChildDefinitionSeed,
  ChildRunAddress,
  ChildRunLaunchContext,
  ChildRunPathEntry,
  PreparedSubWorkflowLaunch,
  RunAddress,
  SubWorkflowHandle,
  SubWorkflowHost,
  SubWorkflowResult,
  SubWorkflowWorktreePlan,
} from "../types/SubWorkflowTypes";
import {
  isChildRunAddress,
  SUB_WORKFLOW_SOURCE_KINDS,
} from "../types/SubWorkflowTypes";
import { childRunAddressOf } from "../utils/ChildRunIdentity";
import {
  childLaunchTargetOf,
  queueRunAddress,
  isSameRunAddress,
  parentAddressOf,
} from "../utils/WorkflowPaths";
import { ChildRunStore } from "./orchestration/ChildRunStore";
import { getErrorMessage, hasErrnoCode } from "../utils/ErrorUtils";
import {
  classifyInlineChildWorktree,
  getInlineSubWorkflowPosition,
  authoredWorkingRoot,
  inheritedParentRootOf,
  materializeInlineSubWorkflow,
  substituteInlineStepName,
} from "../utils/InlineSubWorkflowMaterializer";
import { Log } from "../utils/Log";
import { withInlineDefinitionIdentities } from "./InlineIdentity";
import { tracedAwait } from "../utils/TracedAwait";
import { pathsEqual } from "../utils/PathCasing";
import { RunStartView } from "../utils/RunStartView";
import { VAR_SUBSTITUTION_PHASES } from "../utils/VarSubstitutionPolicy";
import { isolateDescendantWorktree } from "../utils/TestRunPlacement";
import { VarSubstitutor } from "../utils/VarSubstitutor";
import {
  classifySubWorkflowWorktree,
  subWorkflowCreatesWorktree,
} from "../utils/WorktreeConfigShape";
import { computeParentLaunchScope } from "./SubWorkflowLaunchContext";
import { announceSubWorkflowChildLaunch } from "./SubWorkflowChildLaunchNotice";
import { toOutputExecutionTarget as toWorkflowOutputExecutionTarget } from "./orchestration/StatusMessageReporter";
import { SubWorkflowControlRelay } from "./orchestration/SubWorkflowControlRelay";
import { scanTimelineLines } from "../utils/TimelineLineScanner";
import {
  type ParallelGroupPreflightMember,
  type ParallelGroupPreflightResult,
} from "./ParallelGroupPreflight";
import { PromptFileParser } from "./PromptFileParser";
import { type PromptFileResolutionOptions } from "./PromptFileResolutionOptions";
import { PromptQueue } from "./PromptQueue";
import { resolveSubWorkflowReference } from "./SubWorkflowReferenceStep";

import type { WorkflowExecutionContext } from "./WorkflowExecutor";
type ExecutionTarget = WorkflowAttemptTarget;
/** The child file content a sub-workflow preparation parsed. */
interface ParsedSubWorkflowFile {
  readonly path: string;
  readonly content: string;
}

/** A sub-workflow preparation, with the file content a parse read. */
interface SubWorkflowPreparation {
  readonly launch: PreparedSubWorkflowLaunch;
  readonly parsedFile?: ParsedSubWorkflowFile;
}

/** One parallel sub-workflow member's preparation, shared by its preflights. */
interface PreparedSubWorkflowMemberEntry {
  /** The authored `workflow` value the entry was prepared from. */
  readonly fingerprint: string;
  launch: PreparedSubWorkflowLaunch;
  readonly parsedFile?: ParsedSubWorkflowFile;
}

export interface NonHarnessStepSettlement {
  context: WorkflowExecutionContext;
  target: ExecutionTarget;
  stepIndex: number;
  attemptIndex: number;
  shouldContinue?: boolean;
  attemptCompleted?: boolean;
  cancelled?: boolean;
  stopWorkflowOnCancel?: boolean;
  terminalStatus?: (typeof STEP_STATUS)[keyof typeof STEP_STATUS];
  durationSeconds?: number;
  attemptFailureMessage?: string;
  queueFailureMessage?: string;
  runtimeFailureMessage?: string;
  /** `onFail: continue` resolved the failure, so the queue step is not failed. */
  continueResolvesFailure?: boolean;
}

interface SubWorkflowStepRunnerDependencies {
  readonly promptQueue: PromptQueue;
  readonly platform: PlatformAdapter;
  getRunStartView(context: WorkflowExecutionContext): RunStartView;
  settleNonHarnessStep(options: NonHarnessStepSettlement): Promise<boolean>;
  isParallelGroupMemberTarget(target: ExecutionTarget): boolean;
  getRunIndexForTarget(
    context: WorkflowExecutionContext,
    target: ExecutionTarget
  ): number;
  markMemberStoppingWorkflowAtJoin(target: ExecutionTarget): void;
  /** The runtime's admission boundary for a queue step (its group's start, else its own index). */
  getParallelGroupStartBoundary(stepIndex: number): number;
  getPromptFileResolutionOptions(
    context: WorkflowExecutionContext
  ): PromptFileResolutionOptions;
}

export class SubWorkflowStepRunner {
  /**
   * Sub-workflow members prepared by the active group's preflight, by
   * `stepId`. Group preflight and each member's dispatch preflight share one
   * entry, so a child file is parsed once and the D4c result recorded for the
   * group reaches that member's launch. Keyed with the authored `workflow`
   * value, so an edit between the two preflights prepares again, and a child
   * file whose content changed since its parse is parsed again too.
   *
   * Scoped to one group dispatch: cleared on every exit from it, including a
   * group preflight that throws before the group run exists, so a Continue
   * after the author fixed a child never reuses the earlier parse or failure.
   */
  private readonly preparedSubWorkflowMembers = new Map<
    string,
    PreparedSubWorkflowMemberEntry
  >();
  /**
   * The parent scope computed for a parallel group's first launching member,
   * by group start boundary, so every lane of one group records the same
   * timeline cutoff and revision. Cleared with the prepared members.
   */
  private readonly groupParentScopes = new Map<
    number,
    NonNullable<ChildRunLaunchContext["parentScope"]>
  >();
  /** Parses sub-workflow members' child files for group preflight. */
  private subWorkflowParser: PromptFileParser | undefined;

  constructor(private readonly deps: SubWorkflowStepRunnerDependencies) {}

  clearPreparedMembers(): void {
    this.preparedSubWorkflowMembers.clear();
    this.groupParentScopes.clear();
  }

  async executeSubWorkflowStep(
    authoredStep: SubWorkflowStep,
    stepIndex: number,
    context: WorkflowExecutionContext,
    target: ExecutionTarget,
    preflightMember?: ParallelGroupPreflightMember
  ): Promise<boolean> {
    if (context.dashboardProvider && stepIndex >= 0) {
      context.dashboardProvider.updateStepStatus(stepIndex, {
        state: STEP_STATUS.RUNNING,
      });
    }
    const attemptIndex = 0;
    this.deps.promptQueue
      .getRuntimeStateMachine()
      .beginAttempt(target, attemptIndex, Date.now());
    const resolvedStep = VarSubstitutor.substituteStepView(
      authoredStep,
      this.deps.getRunStartView(context).vars,
      VAR_SUBSTITUTION_PHASES.DISPATCH,
      stepIndex
    ) as SubWorkflowStep;
    const onFail = resolvedStep.onFail ?? CONDITION_ACTIONS.STOP_WORKFLOW;

    const settleFailure = async (
      message: string,
      childSettlementRecorded = false
    ): Promise<boolean> => {
      // A failure before any child run exists still has output (D12a): the
      // settled event is written without a child identity, so a later
      // `$previous` sees the failure even under `onFail: continue`. A failure
      // after the child settled already wrote its own event.
      if (!childSettlementRecorded) {
        await this.recordSubWorkflowSettlement(
          context,
          target,
          attemptIndex,
          authoredStep._runtime?.stepId,
          {
            outcome: {
              status: PROMPT_TERMINAL_STATUS.FAILED,
              failedToStart: true,
              failureMessage: message,
            },
          }
        );
      }
      const shouldContinue = onFail === CONDITION_ACTIONS.CONTINUE;
      if (shouldContinue) {
        Log.warn(
          `[WorkflowExecutor] Sub-workflow step failed but onFail=continue, continuing: ${message}`
        );
      }
      const status = shouldContinue
        ? STEP_STATUS.COMPLETED
        : STEP_STATUS.FAILED;
      return this.deps.settleNonHarnessStep({
        context,
        target,
        stepIndex,
        attemptIndex,
        shouldContinue,
        attemptCompleted: false,
        terminalStatus: status,
        attemptFailureMessage: message,
        queueFailureMessage: message,
        runtimeFailureMessage: message,
        continueResolvesFailure: true,
      });
    };

    const host = context.subWorkflowHost;
    if (!host) {
      return settleFailure("Sub-workflow steps are not supported in this host");
    }
    // A sequential step's cancelled child always stops the parent (D9). A
    // parallel member's never requests it itself: a cancel from the group or
    // the parent (fail-fast, a parent stop) is a sibling cancellation the
    // group already handles, and a lane whose child was stopped directly
    // stops the parent only once its siblings settle and the group joins.
    // Membership is read from the step's group when it settles, not from
    // `preflightMember`: an ad-hoc promotion's adopted anchor runs on the
    // sequential path with no preflight, yet is a member like any other.
    const settleCancelled = (
      cancelledBy: SubWorkflowCancellationSource = SUB_WORKFLOW_CANCELLATION_SOURCES.PARENT
    ) => {
      const groupMember = this.deps.isParallelGroupMemberTarget(target);
      if (
        groupMember &&
        cancelledBy === SUB_WORKFLOW_CANCELLATION_SOURCES.CHILD
      ) {
        this.deps.markMemberStoppingWorkflowAtJoin(target);
      }
      return this.deps.settleNonHarnessStep({
        context,
        target,
        stepIndex,
        attemptIndex,
        cancelled: true,
        stopWorkflowOnCancel: !groupMember,
      });
    };
    // Registered before anything awaits, so a stop or pause that arrives
    // while the child is still being resolved or loaded reaches it once its
    // handle exists, and a stop before the launch skips it.
    const control = new SubWorkflowControlRelay();
    context.registerActiveTarget?.(target, attemptIndex, control);
    try {
      return await this.runSubWorkflowStep(authoredStep, stepIndex, context, {
        target,
        attemptIndex,
        host,
        control,
        settleFailure,
        settleCancelled,
        preflightMember,
      });
    } finally {
      context.registerActiveTarget?.(target, attemptIndex, null);
    }
  }

  /** `executeSubWorkflowStep` once its control is registered. */
  private async runSubWorkflowStep(
    authoredStep: SubWorkflowStep,
    stepIndex: number,
    context: WorkflowExecutionContext,
    run: {
      readonly target: ExecutionTarget;
      readonly attemptIndex: number;
      readonly host: SubWorkflowHost;
      readonly control: SubWorkflowControlRelay;
      readonly settleFailure: (
        message: string,
        childSettlementRecorded?: boolean
      ) => Promise<boolean>;
      readonly settleCancelled: (
        cancelledBy?: SubWorkflowCancellationSource
      ) => Promise<boolean>;
      readonly preflightMember: ParallelGroupPreflightMember | undefined;
    }
  ): Promise<boolean> {
    const {
      target,
      attemptIndex,
      host,
      control,
      settleFailure,
      settleCancelled,
      preflightMember,
    } = run;
    // A parallel member arrives prepared by its group's preflight, which
    // already parsed (or materialized) the child once.
    const prepared =
      this.takePreparedSubWorkflowMember(authoredStep, preflightMember) ??
      (await this.prepareSubWorkflowLaunch(
        authoredStep,
        stepIndex,
        target,
        context
      ));
    if (control.wasStopRequested) return settleCancelled();
    if (!prepared.ok) return settleFailure(prepared.failureMessage);
    const { source } = prepared;
    // An inline child has no file, so it records no resolved path.
    const filePath = prepared.resolvedPath;

    const queueState = this.deps.promptQueue.getState();
    const stepId = authoredStep._runtime?.stepId;
    // This run is the child's parent: a root run, or itself a child run.
    const parentAddress = queueRunAddress(queueState);
    if (
      !parentAddress ||
      (target.kind === FINAL_STEP_PHASES.QUEUE && !stepId)
    ) {
      return settleFailure("Sub-workflow parent run identity is unavailable");
    }
    const pass =
      target.kind === FINAL_STEP_PHASES.FINAL_STEP
        ? target.loopIndex + 1
        : undefined;

    let handle: SubWorkflowHandle | undefined;
    let completedChild = false;
    let childSettlementRecorded = false;
    try {
      try {
        const parent = {
          workflowKey: parentAddress.workflowKey,
          runRef: parentAddress.runRef,
          ...(parentAddress.child ? { child: parentAddress.child } : {}),
          ...(target.kind === FINAL_STEP_PHASES.QUEUE
            ? { phase: FINAL_STEP_PHASES.QUEUE, stepId: stepId! }
            : {
                phase: FINAL_STEP_PHASES.FINAL_STEP,
                loopIndex: target.loopIndex,
              }),
        } as const;
        const recorded = await this.resolveRecordedChildRun(
          authoredStep,
          parentAddress,
          pass,
          context,
          filePath
        );
        completedChild = recorded?.completed === true;
        const resumeChildRun =
          recorded && !recorded.completed ? recorded.run : undefined;
        // A continued child keeps the launch context its first launch
        // recorded; only a fresh child run records one.
        const launchContext =
          recorded || control.wasStopRequested
            ? undefined
            : await this.buildLaunchContext(
                context,
                target,
                stepIndex,
                prepared,
                filePath
              );
        if (recorded?.completed) {
          // Settles from the child's run file like a launched child does, so
          // its worktree and ran-with metadata survive the reattach.
          const completedResult: Promise<SubWorkflowResult> =
            host.readCompletedChild
              ? host.readCompletedChild({
                  stateRoot: context.executionWorkspace.stateRoot,
                  address: recorded.run,
                })
              : Promise.resolve({ status: PROMPT_TERMINAL_STATUS.COMPLETED });
          handle = {
            address: recorded.run,
            done: completedResult,
            pause: async () => undefined,
            cancelPause: async () => undefined,
            stop: async () => undefined,
          };
        } else if (control.wasStopRequested) {
          return settleCancelled();
        } else {
          if (!resumeChildRun) childLaunchTargetOf(parent, queueState.steps);
          handle = await host.launch({
            source,
            parent,
            ...(launchContext ? { launchContext } : {}),
            ...(resumeChildRun ? { resumeChildRun } : {}),
            ...(context.getRunTreeLease?.()
              ? { treeLease: context.getRunTreeLease() }
              : {}),
            stateRoot: context.executionWorkspace.stateRoot,
            parentExecution: {
              executionRoot: context.executionWorkspace.executionRoot,
              executionCheckoutRoot:
                context.executionWorkspace.executionCheckoutRoot ??
                context.executionWorkspace.executionRoot,
              // A group that checked the parent's checkout once before
              // fan-out (D4c) does not check it again per member.
              ...(prepared.parentCheckoutPrepared
                ? {}
                : {
                    prepareWorktreeChild:
                      context.prepareSubWorkflowWorktreeChild,
                  }),
            },
            delegationChain: [
              ...(context.delegationChain ?? []),
              ...(context.getExecutionLeaseOwnerToken?.()
                ? [context.getExecutionLeaseOwnerToken()!]
                : []),
            ],
            ancestorPaths: this.ancestorPathsForChild(
              context,
              filePath,
              prepared.worktreePlan
            ),
            // Siblings run beside each other only when the group fans out,
            // at the width its run was preflighted with: lowering the
            // setting mid-group must not hand this child the TTY beside a
            // sibling that is still running.
            concurrent: (preflightMember?.groupEffectiveWidth ?? 1) > 1,
          });
        }
      } catch (error) {
        if (control.wasStopRequested) return settleCancelled();
        // No child run exists yet (e.g. the file failed to load before the
        // child allocated its identity), so this is a start failure.
        return settleFailure(
          `Sub-workflow could not start: ${
            error instanceof Error ? error.message : String(error)
          }`
        );
      }
      await control.attach(handle);
      const launched = handle;
      const childEntry = relativeChildEntry(launched.address, parentAddress);
      const runtimeIndex =
        target.kind === FINAL_STEP_PHASES.QUEUE
          ? target.stepIndex
          : queueState.steps.length;
      const record = this.childRunRecordFor(
        runtimeIndex,
        childEntry,
        pass,
        filePath
      );
      await this.deps.promptQueue.persistRuntimeMetadata(runtimeIndex, {
        ...record,
        // Runtime metadata merges, so an inline launch clears the file an
        // earlier file launch of this step recorded (D6 matches on it).
        resolvedWorkflowPath: filePath,
      });
      announceSubWorkflowChildLaunch(
        context.dashboardProvider,
        target,
        record,
        this.deps.promptQueue.getFinalStepRuntime()
      );
      const result = this.asStepOutcome(await launched.done, control);
      const settlementAlreadyRecorded =
        completedChild && context.historyFilePath && childEntry
          ? await context.outputHistoryManager?.hasSubWorkflowSettlement(
              context.historyFilePath,
              childEntry
            )
          : false;
      if (!settlementAlreadyRecorded) {
        await this.recordSubWorkflowSettlement(
          context,
          target,
          attemptIndex,
          stepId,
          {
            ...(filePath !== undefined
              ? { resolvedWorkflowPath: filePath }
              : {}),
            ...childEntryField(childEntry),
            outcome: {
              status: result.status,
              ...(result.failedToStart !== undefined
                ? { failedToStart: result.failedToStart }
                : {}),
              ...(result.cancelledBy
                ? { cancelledBy: result.cancelledBy }
                : {}),
              ...(result.failureMessage
                ? { failureMessage: result.failureMessage }
                : {}),
            },
            ...(!result.failureMessage && launched.address
              ? {
                  summaryLine: await readChildSummaryLine(
                    context.executionWorkspace.stateRoot,
                    launched.address
                  ),
                }
              : {}),
            ...(result.worktree ? { worktree: result.worktree } : {}),
            ...(result.ranWith ? { ranWith: result.ranWith } : {}),
          },
          launched.address
        );
      }
      childSettlementRecorded = true;
      if (result.status === PROMPT_TERMINAL_STATUS.CANCELLED) {
        return settleCancelled(
          result.cancelledBy ?? SUB_WORKFLOW_CANCELLATION_SOURCES.CHILD
        );
      }
      if (result.status === PROMPT_TERMINAL_STATUS.FAILED) {
        const prefix = result.failedToStart
          ? "Sub-workflow could not start: "
          : "";
        return settleFailure(
          `${prefix}${result.failureMessage ?? "Sub-workflow failed"}`,
          true
        );
      }
      return this.deps.settleNonHarnessStep({
        context,
        target,
        stepIndex,
        attemptIndex,
        shouldContinue: true,
        terminalStatus: STEP_STATUS.COMPLETED,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // A child that exists but never settled (its run threw) still gives
      // the step output, addressed to that child (D12a).
      if (handle !== undefined && !childSettlementRecorded) {
        await this.recordSubWorkflowSettlement(
          context,
          target,
          attemptIndex,
          stepId,
          {
            ...(filePath !== undefined
              ? { resolvedWorkflowPath: filePath }
              : {}),
            ...childEntryField(
              relativeChildEntry(handle.address, parentAddress)
            ),
            outcome: {
              status: PROMPT_TERMINAL_STATUS.FAILED,
              failureMessage: message,
            },
          },
          handle.address
        );
      }
      return settleFailure(message, handle !== undefined);
    }
  }

  /**
   * The launch context a fresh child run records (see `ChildRunLaunchContext`).
   * The parent scope is read once here, at dispatch, and never recomputed from
   * the parent's current file. It is omitted when the parent's timeline cannot
   * be read, which the child's `$parent:` resolution treats as unavailable.
   */
  private async buildLaunchContext(
    context: WorkflowExecutionContext,
    target: ExecutionTarget,
    stepIndex: number,
    prepared: Extract<PreparedSubWorkflowLaunch, { ok: true }>,
    filePath: string | undefined
  ): Promise<ChildRunLaunchContext> {
    const { executionRoot, executionCheckoutRoot } = context.executionWorkspace;
    const checkoutRoot = executionCheckoutRoot ?? executionRoot;
    const inlineParent =
      prepared.source.kind === SUB_WORKFLOW_SOURCE_KINDS.INLINE
        ? prepared.source.parentDefinition
        : undefined;
    return {
      // A file child is its own definition, resolved in the parent's
      // execution checkout; an inline child resolves against its parent's.
      sourceDefinitionPath: filePath ?? inlineParent?.sourceDefinitionPath,
      trustIdentityPath: filePath ?? inlineParent?.trustIdentityPath,
      sourceCheckoutRoot: inlineParent
        ? inlineParent.sourceCheckoutRoot
        : checkoutRoot,
      executionRoot,
      executionCheckoutRoot: checkoutRoot,
      ancestorPaths: this.ancestorPathsForChild(
        context,
        filePath,
        prepared.worktreePlan
      ),
      // A Test run's descendants stay isolated (I11).
      ...(context.testIsolation ? { testIsolation: true as const } : {}),
      ...(await this.resolveParentScope(context, target, stepIndex)),
    };
  }

  private async resolveParentScope(
    context: WorkflowExecutionContext,
    target: ExecutionTarget,
    stepIndex: number
  ): Promise<Pick<ChildRunLaunchContext, "parentScope">> {
    const queueState = this.deps.promptQueue.getState();
    const groupMember = this.deps.isParallelGroupMemberTarget(target);
    const groupStart =
      target.kind === FINAL_STEP_PHASES.QUEUE
        ? this.deps.getParallelGroupStartBoundary(target.stepIndex)
        : queueState.steps.length;
    if (groupMember) {
      const shared = this.groupParentScopes.get(groupStart);
      if (shared) return { parentScope: shared };
    }
    const ownAddress = queueRunAddress(queueState);
    if (!ownAddress) return {};
    let nextSequence: number;
    try {
      nextSequence =
        (await context.outputHistoryManager?.readRunManifest(ownAddress))
          ?.nextSequence ?? Number.NaN;
    } catch {
      return {};
    }
    if (!Number.isFinite(nextSequence)) return {};
    const parentScope = computeParentLaunchScope({
      target,
      groupStartBoundary:
        target.kind === FINAL_STEP_PHASES.QUEUE ? groupStart : stepIndex,
      queueLength: queueState.steps.length,
      completedFinalStepPasses: getFinalStepPassCount(
        this.deps.promptQueue.getFinalStepRuntime()
      ),
      timelineCutoff: nextSequence - 1,
      // The parent's timeline revision: its own definition revision, or for a
      // joined child its own counter (design §5.5), which attempts record.
      definitionRevision: this.deps.promptQueue.getTimelineRevision(),
    });
    if (groupMember) this.groupParentScopes.set(groupStart, parentScope);
    return { parentScope };
  }

  /**
   * Record a workflow step's `subWorkflowSettled` event and push it to the
   * dashboard. A history failure never fails the step: the event is the
   * step's prior-context output, not its outcome.
   */
  private async recordSubWorkflowSettlement(
    context: WorkflowExecutionContext,
    target: ExecutionTarget,
    attemptIndex: number,
    stepId: string | undefined,
    settledOutput: SubWorkflowOutput,
    childAddress?: RunAddress
  ): Promise<void> {
    if (childAddress) {
      try {
        const child = await ChildRunStore.readRunFile(
          context.executionWorkspace.stateRoot,
          childAddress
        );
        settledOutput = {
          ...settledOutput,
          stepCount: child.steps?.length ?? 0,
        };
      } catch (error) {
        // A child that could not be read has no reliable count.
        Log.debug(
          `[SubWorkflowStepRunner] No step count for the settled child: ${getErrorMessage(error)}`
        );
      }
    }
    const failureMessage = settledOutput.outcome.failureMessage;
    if (failureMessage && !settledOutput.summaryLine) {
      settledOutput = {
        ...settledOutput,
        summaryLine: failureMessage.trim().replace(/\s+/g, " ").slice(0, 200),
      };
    }
    if (!context.historyFilePath || !context.outputHistoryManager) return;
    try {
      const { historyFilePath, outputHistoryManager } = context;
      // Traced: a lane settling here while a sibling reads this run's prior
      // context is the suspected overlap of the `$parent:` hang (see
      // dev/bugs/backlog/parallel-workflow-lane-hangs-in-parent-prior-context.md).
      const eventAddress = await tracedAwait(
        "SubWorkflowStepRunner",
        `record settlement of step ${stepId ?? target.kind}`,
        () =>
          outputHistoryManager.recordSubWorkflowSettled(
            historyFilePath,
            toWorkflowOutputExecutionTarget(target),
            this.deps.getRunIndexForTarget(context, target),
            attemptIndex,
            settledOutput,
            context.getDefinitionRevisionContext?.(),
            undefined,
            target.kind === FINAL_STEP_PHASES.QUEUE ? stepId : undefined
          )
      );
      if (eventAddress) {
        context.dashboardProvider?.updateSubWorkflowSettled?.({
          target: toWorkflowOutputExecutionTarget(target),
          runIndex: this.deps.getRunIndexForTarget(context, target),
          attemptIndex,
          ...eventAddress,
          output: settledOutput,
          workflowId: context.instanceId,
        });
      }
    } catch (error) {
      Log.warn(
        `[WorkflowExecutor] Could not record sub-workflow settlement: ${String(error)}`
      );
    }
  }

  /**
   * The child outcome the step settles on, and the one its
   * `subWorkflowSettled` event records. A child stopped while still loading
   * never started, by the parent's request: that is a cancellation (D9),
   * not a start failure.
   */
  private asStepOutcome(
    result: SubWorkflowResult,
    control: SubWorkflowControlRelay
  ): SubWorkflowResult {
    if (!(result.failedToStart && control.wasStopRequested)) return result;
    return {
      status: PROMPT_TERMINAL_STATUS.CANCELLED,
      cancelledBy: SUB_WORKFLOW_CANCELLATION_SOURCES.PARENT,
      ...(result.worktree ? { worktree: result.worktree } : {}),
    };
  }

  /**
   * Resolve a sub-workflow step's child before launch: materialize an inline
   * definition (D13), or resolve a file reference (D5) and check it against
   * the active chain (D10). A file child stays unparsed here; a parallel
   * member parses it through `parseSubWorkflowChild`. Never throws: a failure
   * is the step's start failure.
   */
  protected async prepareSubWorkflowLaunch(
    authoredStep: SubWorkflowStep,
    stepIndex: number,
    target: ExecutionTarget,
    context: WorkflowExecutionContext
  ): Promise<PreparedSubWorkflowLaunch> {
    try {
      if (typeof authoredStep.workflow !== "string") {
        // Materialize from the authored definition: the child substitutes its
        // own fields with its merged vars, exactly once.
        const materialized = materializeInlineSubWorkflow(
          authoredWorkingRoot(this.deps.promptQueue.getWorkflowFile()),
          this.deps.getRunStartView(context).vars,
          authoredStep,
          getInlineSubWorkflowPosition(
            target.kind === FINAL_STEP_PHASES.FINAL_STEP
              ? { isFinalStep: true, passNumber: target.loopIndex + 1 }
              : { isFinalStep: false, stepIndex }
          ),
          this.deps.promptQueue.getState().workflowName,
          substituteInlineStepName(
            authoredStep,
            this.deps.getRunStartView(context).vars,
            target.kind === FINAL_STEP_PHASES.FINAL_STEP ? -1 : stepIndex
          )
        );
        // Inside a Test run's tree the child never gets a real checkout
        // (I11); the plan, and so the preflight, sees the isolated one.
        const definition = context.testIsolation
          ? isolateDescendantWorktree(materialized.definition)
          : materialized.definition;
        const { plan: worktreePlan } = classifyInlineChildWorktree(definition);
        // A joined child's definition is rebuilt from the root run file's
        // wrapper plus the inputs its launch records (design §3.3, §4).
        const definitionSeed: ChildDefinitionSeed | undefined =
          context.joinsInlineChildren
            ? {
                wrapper: {
                  ...authoredStep,
                  workflow: withInlineDefinitionIdentities(
                    authoredStep.workflow
                  ),
                },
                inherited: inheritedParentRootOf(
                  this.deps.promptQueue.getWorkflowFile()
                ),
                displayName: materialized.displayName,
              }
            : undefined;
        return {
          ok: true,
          source: {
            kind: SUB_WORKFLOW_SOURCE_KINDS.INLINE,
            ...materialized,
            ...(definitionSeed ? { definitionSeed } : {}),
            definition,
            // The inline step was authored in, and validated against, the
            // parent's file: the child resolves references and trust from it.
            parentDefinition: {
              ...this.inlineParentReferenceBase(
                context,
                subWorkflowCreatesWorktree(worktreePlan)
              ),
              trustIdentityPath: context.workflowTrustSourcePath,
            },
          },
          worktreePlan,
        };
      }
      // A workflow path is never variable-substituted (D11).
      const workflowPath = authoredStep.workflow;
      const { promptFileResolver, sourceDefinitionPath } =
        this.deps.getPromptFileResolutionOptions(context);
      const resolution = await resolveSubWorkflowReference(
        workflowPath,
        promptFileResolver,
        sourceDefinitionPath
      );
      if (!resolution.ok) {
        return { ok: false, failureMessage: resolution.message };
      }
      const resolvedPath = path.resolve(resolution.path);
      // The ancestors are in this workflow's source checkout (the root's
      // authored file); the resolved path is in its execution checkout.
      const comparable = this.toSourceCheckoutFrame(context, resolvedPath);
      const ancestors = context.ancestorPaths ?? [];
      if (
        ancestors.some((ancestor) =>
          pathsEqual(path.resolve(ancestor), comparable)
        )
      ) {
        const chain = [...ancestors, comparable]
          .map((candidate) => path.basename(candidate))
          .join(" → ");
        return {
          ok: false,
          failureMessage: `Sub-workflow cycle detected: ${chain}`,
        };
      }
      // Unparsed: the launcher parses the file and runs the D4c check itself,
      // unless `parseSubWorkflowChild` parses it first.
      return {
        ok: true,
        source: { kind: SUB_WORKFLOW_SOURCE_KINDS.FILE, resolvedPath },
        resolvedPath,
      };
    } catch (error) {
      return {
        ok: false,
        failureMessage: `Sub-workflow could not start: ${getErrorMessage(error)}`,
      };
    }
  }

  /**
   * Parse and validate a prepared file child, so a parallel member fails alone
   * in preflight and its launch reuses the parse. The content is read before
   * the parse, so comparing it later can only over-detect an edit, never miss
   * one. Never throws: a failure is the step's start failure.
   */
  private async parseSubWorkflowChild(
    launch: PreparedSubWorkflowLaunch,
    testIsolation: boolean
  ): Promise<SubWorkflowPreparation> {
    if (!launch.ok || launch.source.kind !== SUB_WORKFLOW_SOURCE_KINDS.FILE) {
      return { launch };
    }
    const resolvedPath = launch.source.resolvedPath;
    let parsedFile: ParsedSubWorkflowFile | undefined;
    try {
      parsedFile = {
        path: resolvedPath,
        content: await fs.readFile(resolvedPath, "utf8"),
      };
    } catch {
      // Unreadable: the parse below reports it.
    }
    const withFile = (
      prepared: PreparedSubWorkflowLaunch
    ): SubWorkflowPreparation => ({
      launch: prepared,
      ...(parsedFile ? { parsedFile } : {}),
    });
    try {
      this.subWorkflowParser ??= new PromptFileParser(this.deps.platform);
      const parser = this.subWorkflowParser;
      const parsed = await parser.parsePromptFile(resolvedPath);
      const invalid = (detail: string) =>
        withFile({
          ok: false,
          failureMessage: `Sub-workflow could not start: ${path.basename(resolvedPath)} is invalid: ${detail}`,
        });
      if (!parsed?.steps) {
        return invalid(
          parser.lastNewerSchemaError?.message ??
            parser.lastParseError?.message ??
            "it could not be parsed"
        );
      }
      const validation = parser.validateWorkflowSteps(parsed.steps, {
        finalStep: parsed.finalStep,
        parallelGroups: parsed.parallelGroups,
        workflowProperties: parsed,
        outerTemplate: parsed.outerTemplate,
      });
      if (!validation.valid) return invalid(validation.errors.join("; "));
      // Inside a Test run's tree the child never gets a real checkout (I11).
      const placed = testIsolation ? isolateDescendantWorktree(parsed) : parsed;
      return withFile({
        ok: true,
        source: {
          kind: SUB_WORKFLOW_SOURCE_KINDS.FILE,
          resolvedPath,
          parsed: placed,
        },
        resolvedPath,
        worktreePlan: classifySubWorkflowWorktree(placed.worktree),
      });
    } catch (error) {
      return withFile({
        ok: false,
        failureMessage: `Sub-workflow could not start: ${getErrorMessage(error)}`,
      });
    }
  }

  /** Whether a parsed child file's content changed since it was parsed. */
  private async hasSubWorkflowChildChanged(
    parsedFile: ParsedSubWorkflowFile | undefined
  ): Promise<boolean> {
    if (!parsedFile) return false;
    try {
      return (
        (await fs.readFile(parsedFile.path, "utf8")) !== parsedFile.content
      );
    } catch {
      // Gone or unreadable since: prepare again so the launch reports it.
      return true;
    }
  }

  /**
   * The preparation a group shares between its preflight and each member's
   * dispatch preflight (`preparedSubWorkflowMembers`).
   *
   * A member's dispatch preflight runs when it is claimed, which for a member
   * waiting behind `queue.maxParallelSteps` can be long after the group
   * preflight. A child file edited in between is parsed again, so a member
   * launches what its file says when it starts, as a sequential step does.
   * The new preparation carries no group D4c result: its launch runs the
   * launcher's own check, as a late joiner's does.
   */
  async prepareParallelSubWorkflowMember(
    step: SubWorkflowStep,
    stepIndex: number,
    context: WorkflowExecutionContext
  ): Promise<PreparedSubWorkflowLaunch> {
    const stepId = step._runtime?.stepId;
    const fingerprint = JSON.stringify(step.workflow);
    const cached = stepId
      ? this.preparedSubWorkflowMembers.get(stepId)
      : undefined;
    if (cached && cached.fingerprint === fingerprint) {
      if (!(await this.hasSubWorkflowChildChanged(cached.parsedFile))) {
        return cached.launch;
      }
      Log.info(
        `[WorkflowExecutor] Parallel step ${stepIndex + 1}: ${path.basename(
          cached.parsedFile?.path ?? ""
        )} changed since group preflight; parsing it again`
      );
    }
    const { launch, parsedFile } = await this.parseSubWorkflowChild(
      await this.prepareSubWorkflowLaunch(
        step,
        stepIndex,
        { kind: FINAL_STEP_PHASES.QUEUE, stepIndex },
        context
      ),
      context.testIsolation === true
    );
    if (stepId) {
      this.preparedSubWorkflowMembers.set(stepId, {
        fingerprint,
        launch,
        ...(parsedFile ? { parsedFile } : {}),
      });
    }
    return launch;
  }

  /**
   * A member's prepared launch, consumed: a parsed child definition is loaded
   * by exactly one launch.
   */
  private takePreparedSubWorkflowMember(
    step: SubWorkflowStep,
    preflightMember: ParallelGroupPreflightMember | undefined
  ): PreparedSubWorkflowLaunch | undefined {
    const launch = preflightMember?.subWorkflowLaunch;
    const stepId = step._runtime?.stepId;
    if (launch && stepId) this.preparedSubWorkflowMembers.delete(stepId);
    return launch;
  }

  /**
   * D4c once for a group (P6): when the parent's checkout is dirty and any
   * member's child creates a worktree, apply the rule before any member
   * starts, so every lane branches from one commit. Those members then skip
   * the launcher's own check. A refusal fails each of them under its own
   * `onFail`; members without a worktree are unaffected.
   *
   * Only a group that fans out checks once. At width 1 the members run one
   * after another, so an earlier member can dirty the tree before a later
   * lane branches; each worktree member keeps the launcher's per-child check.
   */
  async prepareParentCheckoutForGroup(
    preflight: ParallelGroupPreflightResult,
    context: WorkflowExecutionContext
  ): Promise<void> {
    if (preflight.effectiveWidth <= 1) return;
    const entries = preflight.members.flatMap((member) => {
      const stepId = member.step._runtime?.stepId;
      const entry = stepId
        ? this.preparedSubWorkflowMembers.get(stepId)
        : undefined;
      return entry?.launch.ok &&
        subWorkflowCreatesWorktree(entry.launch.worktreePlan)
        ? [entry]
        : [];
    });
    if (entries.length === 0) return;
    let refusal: string | undefined;
    try {
      await context.prepareSubWorkflowWorktreeChild?.();
    } catch (error) {
      refusal = `Sub-workflow could not start: ${getErrorMessage(error)}`;
    }
    for (const entry of entries) {
      const launch = entry.launch;
      if (!launch.ok) continue;
      entry.launch =
        refusal !== undefined
          ? { ok: false, failureMessage: refusal }
          : { ...launch, parentCheckoutPrepared: true };
    }
  }

  /**
   * D10/D6: a path as this workflow's source checkout names it. A file in a
   * linked worktree and the same repo-relative file in the checkout it
   * branched from are one workflow, so every comparison goes through here.
   */
  private toSourceCheckoutFrame(
    context: WorkflowExecutionContext,
    filePath: string
  ): string {
    const { sourceCheckoutRoot, executionCheckoutRoot } =
      context.executionWorkspace;
    return mapExecutionPathToSourceCheckout(
      filePath,
      sourceCheckoutRoot,
      executionCheckoutRoot
    );
  }

  /** Whether two paths name one workflow file, in one checkout frame. */
  private isSameSubWorkflowFile(
    context: WorkflowExecutionContext,
    recordedPath: string | undefined,
    currentPath: string
  ): boolean {
    return (
      recordedPath !== undefined &&
      pathsEqual(
        path.resolve(this.toSourceCheckoutFrame(context, recordedPath)),
        path.resolve(this.toSourceCheckoutFrame(context, currentPath))
      )
    );
  }

  /**
   * The ancestor chain a child receives, in the frame of the child's own
   * source checkout: that is this run's execution checkout for a file child
   * and for an inline child with its own worktree (D4b), and this run's source
   * checkout for an inline child that inherits it. `ancestorPaths` arrives in
   * this run's source checkout, so the first case maps it onward; the file
   * child's own path is already in the execution checkout.
   */
  private ancestorPathsForChild(
    context: WorkflowExecutionContext,
    filePath: string | undefined,
    worktreePlan: SubWorkflowWorktreePlan | undefined
  ): readonly string[] {
    const ancestors = context.ancestorPaths ?? [];
    const childSourceIsExecutionCheckout =
      filePath !== undefined ||
      (worktreePlan !== undefined && subWorkflowCreatesWorktree(worktreePlan));
    const { sourceCheckoutRoot, executionCheckoutRoot } =
      context.executionWorkspace;
    const inChildFrame = childSourceIsExecutionCheckout
      ? ancestors.map(
          (ancestor) =>
            mapSourceDefinitionPathToExecution(
              ancestor,
              sourceCheckoutRoot,
              executionCheckoutRoot
            ).executionPath ?? ancestor
        )
      : ancestors;
    return filePath === undefined ? inChildFrame : [...inChildFrame, filePath];
  }

  /**
   * D6: the child run attempt this step's record names, under this parent
   * run's own directory for this step (or finalStep pass), so its path is the
   * parent link. A completed attempt settles the step without a launch; any
   * other state is continued. No record, a missing or unreadable attempt, or
   * a file child recorded for a different file than the step now names (its
   * `workflow` path was edited since the stop), or for a file when the step
   * is now an inline definition, launches a new attempt. A legacy child
   * lineage link is never reattached: it launches a new attempt too.
   */
  private async resolveRecordedChildRun(
    authoredStep: SubWorkflowStep,
    parentAddress: RunAddress,
    pass: number | undefined,
    context: WorkflowExecutionContext,
    currentResolvedPath: string | undefined
  ): Promise<{ completed: boolean; run: ChildRunAddress } | undefined> {
    const runtime = this.recordedRuntime(authoredStep, pass);
    const record =
      pass === undefined ? runtime?.childRun : runtime?.childRunsByPass?.[pass];
    if (!record) return undefined;
    const address = childRunAddressOf(runtime, parentAddress, pass);
    if (!address?.child) return undefined;
    const stateRoot = context.executionWorkspace.stateRoot;
    const label = describeRunAddress(address);
    const recordedPath = record.resolvedWorkflowPath;
    // An inline launch records no file, so a recorded file under a step that
    // is now inline means the step was edited from a file into an inline one.
    if (
      currentResolvedPath === undefined
        ? recordedPath !== undefined
        : !this.isSameSubWorkflowFile(
            context,
            recordedPath,
            currentResolvedPath
          )
    ) {
      Log.warn(
        `[WorkflowExecutor] Recorded sub-workflow ${label} ran ${recordedPath ?? "no recorded file"}, not ${currentResolvedPath ?? "an inline definition"}; launching a new attempt`
      );
      return undefined;
    }
    let executionState: string | undefined;
    try {
      const recordedRun = await ChildRunStore.readJoined(
        stateRoot,
        address as ChildRunAddress
      );
      // A legacy inline child (written before phase 4, §3.6) is read-only,
      // and a joined child whose definition cannot be trusted is never
      // continued: both launch a new attempt.
      if (
        recordedRun.legacy ||
        (!recordedRun.selfContained && !recordedRun.trusted)
      ) {
        Log.warn(
          `[WorkflowExecutor] Recorded sub-workflow ${label} cannot be continued (${recordedRun.legacy ? "it predates joined child runs" : recordedRun.reason}); launching a new attempt`
        );
        return undefined;
      }
      executionState = recordedRun.workingFile._runtime?.executionState;
    } catch {
      Log.warn(
        `[WorkflowExecutor] Recorded sub-workflow ${label} is missing or unreadable; launching a new attempt`
      );
      return undefined;
    }
    return {
      completed: executionState === EXECUTION_STATES.COMPLETED,
      run: address as ChildRunAddress,
    };
  }

  /**
   * The runtime a step's child record lives on: the queue step's own, or for
   * a finalStep pass the final step's slot, which holds every pass's record.
   */
  private recordedRuntime(
    authoredStep: SubWorkflowStep,
    pass: number | undefined
  ): SubWorkflowRuntimeMetadata | undefined {
    if (pass === undefined) return authoredStep._runtime;
    const slot = this.deps.promptQueue.getState().steps.length;
    return (
      (this.deps.promptQueue.getRuntimeStepRuntime(slot) as
        SubWorkflowRuntimeMetadata | undefined) ?? authoredStep._runtime
    );
  }

  /**
   * The parent-step record of a launched child (design note §3): `childRun`
   * on a queue step or member, or this pass's entry of the finalStep slot's
   * `childRunsByPass`, merged over the passes already recorded so pass N+1
   * never overwrites pass N.
   */
  private childRunRecordFor(
    runtimeIndex: number,
    entry: ChildRunPathEntry | undefined,
    pass: number | undefined,
    filePath: string | undefined
  ): Pick<SubWorkflowRuntimeMetadata, "childRun" | "childRunsByPass"> {
    if (!entry) return {};
    const record: ChildRunRecord = {
      attempt: entry.attempt,
      ...(filePath !== undefined ? { resolvedWorkflowPath: filePath } : {}),
    };
    if (pass === undefined) return { childRun: record };
    const existing = (
      this.deps.promptQueue.getRuntimeStepRuntime(runtimeIndex) as
        SubWorkflowRuntimeMetadata | undefined
    )?.childRunsByPass;
    return { childRunsByPass: { ...existing, [pass]: record } };
  }

  private inlineParentReferenceBase(
    context: WorkflowExecutionContext,
    createsWorktree: boolean
  ): { sourceDefinitionPath?: string; sourceCheckoutRoot?: string } {
    const { sourceCheckoutRoot, executionCheckoutRoot } =
      context.executionWorkspace;
    const mapped = createsWorktree
      ? mapSourceDefinitionPathToExecution(
          context.sourceDefinitionPath,
          sourceCheckoutRoot,
          executionCheckoutRoot
        ).executionPath
      : undefined;
    return mapped !== undefined && executionCheckoutRoot
      ? {
          sourceDefinitionPath: mapped,
          sourceCheckoutRoot: executionCheckoutRoot,
        }
      : {
          sourceDefinitionPath: context.sourceDefinitionPath,
          sourceCheckoutRoot,
        };
  }
}

/**
 * A launched child's last path entry, relative to the parent run that
 * records it; undefined for a run that is not this parent's child (a legacy
 * child lineage, or a fake host's top-level run).
 */
function relativeChildEntry(
  child: RunAddress,
  parent: RunAddress
): ChildRunPathEntry | undefined {
  if (
    !isChildRunAddress(child) ||
    !isSameRunAddress(parentAddressOf(child), parent)
  )
    return undefined;
  return child.child[child.child.length - 1];
}

/** A settlement's child identity: the relative entry, when there is one. */
function childEntryField(
  entry: ChildRunPathEntry | undefined
): Pick<SubWorkflowOutput, "child"> {
  return entry ? { child: entry } : {};
}

/** Read the last response once, at settlement, rather than during every view load. */
async function readChildSummaryLine(
  stateRoot: string,
  address: RunAddress
): Promise<string | undefined> {
  try {
    let response: string | undefined;
    const handle = await fs.open(
      path.join(
        runAddressDir(stateRoot, address),
        TIMELINE_STORAGE_FILES.EVENTS
      ),
      "r"
    );
    try {
      const { size } = await handle.stat();
      await scanTimelineLines(
        handle,
        0,
        size,
        undefined,
        [Buffer.from(TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED)],
        (line) => {
          try {
            const event = JSON.parse(line);
            if (event.eventType !== TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED)
              return;
            const events = event.payload?.cliOutput?.structured?.events;
            if (Array.isArray(events)) {
              const tail = splitLines(getFinalAssistantText(events))
                .map((part) => part.trim())
                .filter(Boolean)
                .at(-1);
              if (tail) response = tail.replace(/\s+/g, " ").slice(0, 200);
            }
          } catch {
            /* tolerate malformed or incomplete events */
          }
        },
        true
      );
    } finally {
      await handle.close();
    }
    return response;
  } catch (error) {
    if (!hasErrnoCode(error, "ENOENT"))
      Log.warn(
        `[SubWorkflowStepRunner] Could not read child summary: ${getErrorMessage(error)}`
      );
    return undefined;
  }
}
