import * as fs from "fs/promises";
import {
  isSubWorkflowStep,
  type FinalStepRuntimeState,
} from "../../types/CtrlYokeTypes";
import type {
  WorkflowPauseReason,
  WorkflowStep,
  WorkingFile,
  WorkingFileWorktreeRuntime,
  RunRef,
  WorkflowKey,
  WorkflowLineageDescriptor,
} from "../../types/CtrlYokeTypes";
import {
  ACTIVE_EXECUTION_STATES,
  EXECUTION_STATES,
  FINAL_STEP_PHASES,
  STEP_KEY_FORMAT,
  WORKFLOW_LOCK_LIVENESS,
  type ExecutionState,
} from "../../types/DashboardConstants";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import {
  stripLegacyWorkingFileLineageMetadata,
  getLineageLastModifiedAt,
} from "../../utils/WorkingFileMetadata";
import {
  isActiveLock,
  lockCovers,
  executingChildPaths,
  readWorkflowLockInspection,
} from "../../utils/WorkflowLockInspector";
import type { ChildRunPath } from "../../types/SubWorkflowTypes";
import { ChildRunStore } from "./ChildRunStore";
import { WorkflowLineageRepository } from "./WorkflowLineageRepository";
import { getErrorMessage } from "../../utils/ErrorUtils";

import {
  isLiveDescendant,
  listActiveDescendants,
  type ActiveDescendant,
} from "./ActiveDescendantScanner";
import {
  elapsedSecondsOf,
  isStepRunning,
  CHILD_ROLLUP_SCOPES,
  lastOutputOf,
  liveEntryTokens,
  readRunActivity,
  recordedHarnessModel,
  rollupChildRunProgress,
  type RunProgress,
} from "./RunProgressRollup";
import {
  finalPassLiveUsageKey,
  queueLiveUsageKey,
} from "../../utils/LiveUsageFile";
import {
  ChildRunSegmentCollisionError,
  formatChildRunSelector,
  parseChildRunSegment,
  resolveChildSegmentStep,
} from "../../utils/ChildRunSelector";

export interface GlobalWorkflowChildStatusRow {
  child: string;
  stepName: string;
  executionState: ExecutionState;
  pauseReason?: WorkflowPauseReason;
  currentStep: number | null;
  totalSteps: number;
  /**
   * What the lane is doing now (harness, model, elapsed, tokens, last output);
   * present only when the service was asked for progress.
   */
  progress?: RunProgress;
  children?: GlobalWorkflowChildStatusRow[];
}

/** A prompt or script step of the run that is executing now. */
export interface GlobalWorkflowRunningStepRow extends RunProgress {
  /** 1-based queue position, or null for a final-step pass. */
  step: number | null;
  /** 1-based final-step pass, or null for a queue step. */
  finalStepPass: number | null;
  name: string | null;
}

export const MAX_GLOBAL_STATUS_RESULTS = 100;

export interface GlobalWorkflowStatusSelector {
  workflowKey?: WorkflowKey;
  runRef?: RunRef;
}

/** One executing workflow, as both MCP `global_status` and `ctrlyoke status` report it. */
export interface GlobalWorkflowStatusRow {
  workflowKey: WorkflowKey;
  children?: GlobalWorkflowChildStatusRow[];
  runRef: RunRef | null;
  workflowName: string;
  executionState: ExecutionState;
  pauseReason?: WorkflowPauseReason;
  harness: string | null;
  model: string | null;
  /** 1-based position of the step being executed, or null while finalStep runs. */
  currentStep: number | null;
  /** 1-based final-step pass when finalStep is running; otherwise null. */
  finalStepPass: number | null;
  totalSteps: number;
  completedSteps: number;
  startedAt: number | null;
  lastModifiedAt: number | null;
  workingFile: string;
  runDirectory: string;
  worktree?: Pick<
    WorkingFileWorktreeRuntime,
    "mode" | "branchName" | "worktreePath" | "lifecycleState" | "directoryState"
  >;
  worktreeNotice?: string;
  /**
   * The run's own executing prompt and script steps (more than one in a
   * parallel group). Sub-workflow steps appear as `children` instead.
   * Present only when the service was asked for progress.
   */
  runningSteps?: GlobalWorkflowRunningStepRow[];
  /**
   * Set on a test run's row (I4): the root lineage and inline path it tests,
   * and the label `wording.testRunLabel` built for them.
   */
  testRunOf?: {
    workflowKey: WorkflowKey;
    inlinePath: string;
    label: string;
  };
}

export interface GlobalWorkflowStatusResult {
  workspaceRoot: string;
  workflowCount: number;
  workflows: GlobalWorkflowStatusRow[];
  truncated: boolean;
  omittedCount: number;
  note?: string;
}

/**
 * Surface-specific wording for the errors this service raises. The service is
 * shared, but each caller names its own inputs: MCP tool arguments are
 * `workflowKey`/`runRef`, while the CLI's are `--workflow`/`--run`.
 */
export interface GlobalWorkflowStatusWording {
  /** Prefix naming the surface, e.g. the MCP tool name. */
  surface: string;
  /** Error when a run is selected without its workflow. */
  runRequiresWorkflow: string;
  /** Sentence telling the caller how to list the workflow keys that exist. */
  listWorkflowsHint: string;
  /**
   * Label for a test run's row. `breadcrumb` is the inline path's segments
   * joined by " › "; the host has no step names for them, so the raw segments
   * (carried step ids and positional keys) stand in for the dashboard's crumbs.
   */
  testRunLabel(rootName: string, breadcrumb: string): string;
}

/** The shared "Test run of <root name> › <breadcrumb>" wording. */
export function formatTestRunLabel(
  rootName: string,
  breadcrumb: string
): string {
  return `Test run of ${rootName}${breadcrumb ? ` › ${breadcrumb}` : ""}`;
}

/** MCP `global_status` wording; its strings are part of the tool's contract. */
export const MCP_GLOBAL_STATUS_WORDING: GlobalWorkflowStatusWording = {
  surface: "global_status",
  runRequiresWorkflow: "runRef requires workflowKey",
  listWorkflowsHint:
    "Call global_status with no arguments to see the workflow keys that exist.",
  testRunLabel: formatTestRunLabel,
};

export interface GlobalWorkflowStatusOptions {
  /**
   * Add per-step and per-lane progress (`runningSteps`, `children[].progress`).
   * Off by default: it costs extra reads per row, and MCP `global_status`
   * keeps its minimal shape.
   */
  includeProgress?: boolean;
  now?: () => number;
}

/** Collects the read-only executing-workflow projection shared by MCP and CLI. */
export class GlobalWorkflowStatusService {
  constructor(
    private readonly workspaceRoot: string,
    private readonly lineageRepository = new WorkflowLineageRepository(),
    private readonly wording: GlobalWorkflowStatusWording = MCP_GLOBAL_STATUS_WORDING,
    private readonly inspectLock = readWorkflowLockInspection,
    private readonly options: GlobalWorkflowStatusOptions = {}
  ) {}

  private async describeTestRun(
    link: NonNullable<WorkflowLineageDescriptor["testRunOf"]>
  ): Promise<NonNullable<GlobalWorkflowStatusRow["testRunOf"]>> {
    const root = await this.lineageRepository.tryReadDescriptor(
      this.workspaceRoot,
      link.workflowKey
    );
    const breadcrumb = link.inlinePath
      .split(STEP_KEY_FORMAT.INLINE_PATH_SEPARATOR)
      .join(" › ");
    return {
      workflowKey: link.workflowKey,
      inlinePath: link.inlinePath,
      label: this.wording.testRunLabel(
        root?.workflowName || link.workflowKey,
        breadcrumb
      ),
    };
  }

  /**
   * The run's own executing prompt and script steps with their live facts.
   * Sub-workflow steps are skipped: their lane is a `children` row.
   */
  private async describeRunningSteps(
    address: { workflowKey: WorkflowKey; runRef: RunRef },
    data: WorkingFile,
    finalStep: FinalStepRuntimeState | undefined,
    now: number
  ): Promise<GlobalWorkflowRunningStepRow[]> {
    type Candidate = {
      step: WorkflowStep;
      index: number | null;
      pass: number | null;
      key: string | undefined;
      runtime: Parameters<typeof elapsedSecondsOf>[0];
    };
    const candidates: Candidate[] = (data.steps ?? []).flatMap((step, index) =>
      !isSubWorkflowStep(step) && isStepRunning(step)
        ? [
            {
              step,
              index,
              pass: null,
              key: step._runtime?.stepId
                ? queueLiveUsageKey(step._runtime.stepId)
                : undefined,
              runtime: step._runtime,
            },
          ]
        : []
    );
    if (
      finalStep?.phase === FINAL_STEP_PHASES.FINAL_STEP &&
      data.finalStep &&
      !isSubWorkflowStep(data.finalStep)
    ) {
      const pass = finalStep.loopCount + 1;
      candidates.push({
        step: data.finalStep,
        index: null,
        pass,
        key: finalPassLiveUsageKey(pass),
        runtime: {
          startedAt: finalStep.startedAt ?? data.finalStep._runtime?.startedAt,
        },
      });
    }
    if (candidates.length === 0) return [];
    const activity = await readRunActivity(this.workspaceRoot, address);
    return candidates.map(({ step, index, pass, key, runtime }) => {
      const live = key ? activity.liveUsage[key] : undefined;
      const tokens = live ? liveEntryTokens(live) : undefined;
      return {
        step: index === null ? null : index + 1,
        finalStepPass: pass,
        name: step.name?.trim() || null,
        harness: recordedHarnessModel(step).harness ?? data.harness ?? null,
        model: recordedHarnessModel(step).model ?? data.model ?? null,
        elapsedSeconds: elapsedSecondsOf(runtime, now),
        ...(tokens !== undefined ? { tokens } : {}),
        ...lastOutputOf(activity, key ? [key] : [], now),
      };
    });
  }

  async getStatus(
    selector: GlobalWorkflowStatusSelector = {}
  ): Promise<GlobalWorkflowStatusResult> {
    const { surface } = this.wording;
    if (selector.runRef !== undefined && selector.workflowKey === undefined) {
      throw new Error(`${surface}: ${this.wording.runRequiresWorkflow}`);
    }
    if (selector.workflowKey !== undefined) {
      WorkflowPaths.assertValidWorkflowKey(selector.workflowKey);
    }
    if (selector.runRef !== undefined) {
      WorkflowPaths.assertValidRunRef(selector.runRef);
    }

    const workflowKeys = selector.workflowKey
      ? [selector.workflowKey]
      : await this.lineageRepository.listLineageKeys(this.workspaceRoot);
    const narrowed = selector.workflowKey !== undefined;
    const notes: string[] = [];
    const workflows = await Promise.all(
      workflowKeys.map(async (workflowKey) => {
        let filePath: string;
        let runRef: RunRef | null;
        const lockInspection = await this.inspectLock(
          this.workspaceRoot,
          workflowKey
        );
        try {
          if (selector.runRef) {
            filePath = WorkflowPaths.runFilePath(
              this.workspaceRoot,
              workflowKey,
              selector.runRef
            );
            runRef = selector.runRef;
          } else {
            const descriptor = await this.lineageRepository.readDescriptor(
              this.workspaceRoot,
              workflowKey
            );
            runRef = descriptor.latestRunRef ?? null;
            if (
              lockInspection.liveness !== WORKFLOW_LOCK_LIVENESS.ABSENT &&
              lockInspection.lock.workflowKey === workflowKey
            ) {
              try {
                WorkflowPaths.assertValidRunRef(lockInspection.lock.runRef);
                const lockedRunPath = WorkflowPaths.runFilePath(
                  this.workspaceRoot,
                  workflowKey,
                  lockInspection.lock.runRef
                );
                await fs.access(lockedRunPath);
                runRef = lockInspection.lock.runRef;
              } catch {
                // An invalid or orphaned lock must not hide the latest run.
              }
            }
            filePath = runRef
              ? WorkflowPaths.runFilePath(
                  this.workspaceRoot,
                  workflowKey,
                  runRef
                )
              : WorkflowPaths.draftFilePath(this.workspaceRoot, workflowKey);
          }
        } catch (error) {
          if (narrowed) {
            throw new Error(
              `${surface}: no workflow '${workflowKey}' was found under ${this.workspaceRoot} (${getErrorMessage(error)}). ${this.wording.listWorkflowsHint}`
            );
          }
          return null;
        }
        try {
          const content = await fs.readFile(filePath, "utf8");
          const data = stripLegacyWorkingFileLineageMetadata(
            JSON.parse(content) as WorkingFile
          );
          const runtime = data._runtime || {
            currentIndex: 0,
            executionState: EXECUTION_STATES.IDLE,
          };
          // A child continued directly runs under an idle root (design
          // §7.3): the root is reported, in its own state, for the live
          // lock that lists its executing children.
          const hostsChildren =
            runRef !== null &&
            isActiveLock(lockInspection) &&
            lockInspection.lock.runRef === runRef &&
            executingChildPaths(lockInspection.lock).length > 0;
          if (
            !ACTIVE_EXECUTION_STATES.has(runtime.executionState) &&
            !hostsChildren
          ) {
            if (narrowed) {
              notes.push(
                `${workflowKey}${runRef ? `/${runRef}` : " (never run)"} exists but is not executing (state: ${runtime.executionState}), so it is not listed here.`
              );
            }
            return null;
          }
          const allSteps = (data.steps || []) as WorkflowStep[];
          const descriptor = await this.lineageRepository.readDescriptor(
            this.workspaceRoot,
            workflowKey
          );
          const completedCount = allSteps.filter(
            (step) => step._runtime?.completedAt !== undefined
          ).length;
          const finalStepRunning =
            runtime.finalStep?.phase === FINAL_STEP_PHASES.FINAL_STEP;
          const totalSteps = allSteps.length;
          const row: GlobalWorkflowStatusRow = {
            workflowKey,
            runRef,
            workflowName: descriptor.workflowName,
            executionState: runtime.executionState,
            ...(runtime.executionState === EXECUTION_STATES.PAUSED &&
            runtime.pauseReason
              ? { pauseReason: runtime.pauseReason }
              : {}),
            harness: data.harness ?? null,
            model: data.model ?? null,
            currentStep: finalStepRunning
              ? null
              : Math.min((runtime.currentIndex ?? 0) + 1, totalSteps),
            finalStepPass: finalStepRunning
              ? (runtime.finalStep?.loopCount ?? 0) + 1
              : null,
            totalSteps,
            completedSteps: completedCount,
            startedAt: data.startedAt ?? null,
            lastModifiedAt: await getLineageLastModifiedAt(
              this.workspaceRoot,
              workflowKey,
              descriptor.lastModifiedAt
            ),
            workingFile: filePath,
            runDirectory: WorkflowPaths.runDirectoryForWorkingFile(filePath),
            ...(runtime.worktree
              ? {
                  worktree: {
                    mode: runtime.worktree.mode,
                    branchName: runtime.worktree.branchName,
                    worktreePath: runtime.worktree.worktreePath,
                    lifecycleState: runtime.worktree.lifecycleState,
                    directoryState: runtime.worktree.directoryState,
                  },
                }
              : {}),
            ...(runtime.worktreeNotice
              ? { worktreeNotice: runtime.worktreeNotice }
              : {}),
            ...(descriptor.testRunOf
              ? { testRunOf: await this.describeTestRun(descriptor.testRunOf) }
              : {}),
          };
          const now = (this.options.now ?? Date.now)();
          if (runRef && this.options.includeProgress) {
            const runningSteps = await this.describeRunningSteps(
              { workflowKey, runRef },
              data,
              runtime.finalStep,
              now
            );
            if (runningSteps.length) row.runningSteps = runningSteps;
          }
          if (runRef) {
            const lock =
              isActiveLock(lockInspection) &&
              lockCovers(lockInspection.lock, { workflowKey, runRef })
                ? lockInspection.lock
                : undefined;
            const descendants =
              lock || runtime.executionState === EXECUTION_STATES.PAUSED
                ? await listActiveDescendants(
                    row.runDirectory,
                    lock ? executingChildPaths(lock) : []
                  )
                : [];
            /** A joined child's steps come through the store, only for rows reported. */
            const readJoinedFile = (path: ChildRunPath) =>
              ChildRunStore.readRunFileForDisplay(
                this.workspaceRoot,
                WorkflowPaths.childAddressOf({ workflowKey, runRef }, path)
              ).catch(() => undefined);
            const project = async (
              nodes: readonly ActiveDescendant[]
            ): Promise<GlobalWorkflowChildStatusRow[]> => {
              const rows: GlobalWorkflowChildStatusRow[] = [];
              for (const node of nodes) {
                const childRuntime = node.file?._runtime;
                const state = node.executionState;
                const nested = await project(node.children ?? []);
                const covered =
                  !!lock &&
                  lockCovers(
                    lock,
                    WorkflowPaths.childAddressOf(
                      { workflowKey, runRef },
                      node.path
                    )
                  );
                if (
                  !isLiveDescendant(
                    state,
                    runtime.executionState === EXECUTION_STATES.PAUSED,
                    !!lock,
                    covered
                  )
                ) {
                  rows.push(...nested);
                  continue;
                }
                const segment = node.path[node.path.length - 1].segment;
                let wrapper: WorkflowStep | undefined;
                const parent =
                  node.path.length === 1
                    ? data
                    : await readJoinedFile(node.path.slice(0, -1));
                let stepName = segment;
                try {
                  const step =
                    parseChildRunSegment(segment)?.pass !== undefined
                      ? parent?.finalStep
                      : resolveChildSegmentStep(parent?.steps ?? [], segment);
                  wrapper = step;
                  stepName = step?.name ?? segment;
                } catch (error) {
                  if (!(error instanceof ChildRunSegmentCollisionError))
                    throw error;
                }
                const joined = await readJoinedFile(node.path);
                const totalSteps = joined?.steps?.length ?? 0;
                const progress =
                  this.options.includeProgress && joined
                    ? await rollupChildRunProgress({
                        workspaceRoot: this.workspaceRoot,
                        address: WorkflowPaths.childAddressOf(
                          { workflowKey, runRef },
                          node.path
                        ),
                        file: joined,
                        wrapperRuntime: wrapper?._runtime,
                        attempt: node.path[node.path.length - 1].attempt,
                        scope: CHILD_ROLLUP_SCOPES.RUNNING,
                        includeLastOutput: true,
                        now,
                      }).catch(() => undefined)
                    : undefined;
                rows.push({
                  child: formatChildRunSelector(node.path),
                  stepName,
                  executionState: state,
                  ...(childRuntime?.pauseReason
                    ? { pauseReason: childRuntime.pauseReason }
                    : {}),
                  currentStep:
                    childRuntime?.finalStep?.phase ===
                    FINAL_STEP_PHASES.FINAL_STEP
                      ? null
                      : Math.min(
                          (childRuntime?.currentIndex ?? 0) + 1,
                          totalSteps
                        ),
                  totalSteps,
                  ...(progress ? { progress } : {}),
                  ...(nested.length ? { children: nested } : {}),
                });
              }
              return rows;
            };
            const children = await project(descendants);
            if (children.length) row.children = children;
          }
          return row;
        } catch (error) {
          if (narrowed) {
            throw new Error(
              `${surface}: workflow '${workflowKey}'${runRef ? ` run '${runRef}'` : ""} could not be read from ${filePath} (${getErrorMessage(error)}).`
            );
          }
          return null;
        }
      })
    );
    const validWorkflows = workflows.filter(
      (workflow): workflow is GlobalWorkflowStatusRow => workflow !== null
    );
    const omittedCount = Math.max(
      0,
      validWorkflows.length - MAX_GLOBAL_STATUS_RESULTS
    );
    const limitedWorkflows = validWorkflows.slice(0, MAX_GLOBAL_STATUS_RESULTS);
    return {
      workspaceRoot: this.workspaceRoot,
      workflowCount: limitedWorkflows.length,
      workflows: limitedWorkflows,
      truncated: omittedCount > 0,
      omittedCount,
      ...(notes.length > 0 ? { note: notes.join(" ") } : {}),
    };
  }
}
