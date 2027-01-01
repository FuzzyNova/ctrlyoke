import * as fs from "fs";
import {
  ACTIVE_EXECUTION_STATES,
  EXECUTION_STATES,
  FINAL_STEP_PHASES,
  NO_TURN_STARTED_STATUS,
  PROMPT_TERMINAL_STATUS,
  type ExecutionState,
} from "../../types/DashboardConstants";
import type {
  RunRef,
  WorkflowKey,
  WorkflowLineageDescriptor,
  WorkingFile,
  WorkingFileRuntime,
} from "../../types/CtrlYokeTypes";
import {
  TIMELINE_EVENT_TYPES,
  TIMELINE_ATTEMPT_TERMINAL_STATES,
  type WorkflowTimelineEventDraft,
  type WorkflowTimelineEvent,
  type WorkflowDefinitionSnapshot,
  type TimelineAttemptTerminalState,
} from "../../types/WorkflowTimelineTypes";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { removeRunDefinitionAnchors } from "../../utils/RunDefinitionAnchor";
import { WorkflowLineageRepository } from "./WorkflowLineageRepository";
import { OutputHistoryManager } from "./OutputHistoryManager";
import { TimelineRecorder } from "./TimelineRecorder";
import { WorkingFileManager } from "../WorkingFileManager";
import { getErrorMessage } from "../../utils/ErrorUtils";
import type { ChildRunLaunchContext } from "../../types/SubWorkflowTypes";

export interface RunMaterializationInput {
  workspaceRoot: string;
  workflowName: string;
  definition: Record<string, unknown>;
  /** Full run working file when the source contains runtime step state. */
  workingFile?: WorkingFile;
  events: AsyncIterable<WorkflowTimelineEventDraft>;
  /** Receives each source batch and the events with their assigned sequences. */
  onEventsAppended?: (
    drafts: readonly WorkflowTimelineEventDraft[],
    events: readonly WorkflowTimelineEvent[]
  ) => void;
  executionState?: ExecutionState;
  currentIndex?: number;
  runtimeState?: Partial<WorkingFileRuntime>;
  startedAt?: number;
  activeExecutionMs?: number;
  /** Kept for display only; an imported run never acts on it. */
  launchContext?: ChildRunLaunchContext;
  provenance: NonNullable<WorkflowLineageDescriptor["importedFrom"]>;
  /**
   * Writes additional run files into staging before publication.
   */
  beforePublish?: (identity: {
    workflowKey: WorkflowKey;
    runRef: RunRef;
    stagingRunDir: string;
    rootRunId: number;
  }) => Promise<void>;
  beforeEvents?: (identity: {
    workflowKey: WorkflowKey;
    runRef: RunRef;
  }) => Promise<{
    runtimeState?: Partial<WorkingFileRuntime>;
    rollback?: () => Promise<void>;
  }>;
}

export interface MaterializedRun {
  workflowKey: WorkflowKey;
  runRef: RunRef;
  runFilePath: string;
  manifestPath: string;
}

/** Shared disk pipeline for imported run sources. */
export class RunMaterializer {
  constructor(
    private readonly lineageRepository = new WorkflowLineageRepository(),
    private readonly timelineRecorder = new TimelineRecorder()
  ) {}

  async materialize(input: RunMaterializationInput): Promise<MaterializedRun> {
    const executionState =
      input.runtimeState?.executionState ??
      input.workingFile?._runtime?.executionState ??
      input.executionState ??
      EXECUTION_STATES.COMPLETED;
    if (ACTIVE_EXECUTION_STATES.has(executionState)) {
      throw new Error("Imported runs must have a settled execution state.");
    }
    const startedAt = input.startedAt ?? Date.now();
    const created = await this.lineageRepository.createLineage(
      input.workspaceRoot,
      input.workflowName,
      input.workflowName,
      undefined,
      undefined,
      { importedFrom: input.provenance }
    );
    let allocation:
      Awaited<ReturnType<WorkflowLineageRepository["allocateRun"]>> | undefined;
    let rollback: (() => Promise<void>) | undefined;
    try {
      allocation = await this.lineageRepository.allocateRun(
        input.workspaceRoot,
        created.workflowKey
      );
      const prepared = await input.beforeEvents?.({
        workflowKey: created.workflowKey,
        runRef: allocation.runRef,
      });
      rollback = prepared?.rollback;
      const descriptor = await this.lineageRepository.readDescriptor(
        input.workspaceRoot,
        created.workflowKey
      );
      const sourceFile = input.workingFile
        ? { ...input.definition, ...input.workingFile }
        : input.definition;
      const steps = Array.isArray(sourceFile.steps) ? sourceFile.steps : [];
      const definition = {
        ...sourceFile,
        startedAt,
        definitionRevision: 1,
        steps,
      } as WorkingFile;
      const workingFile: WorkingFile = {
        ...definition,
        _runtime: {
          ...(prepared?.runtimeState ??
            input.runtimeState ??
            input.workingFile?._runtime),
          currentIndex:
            prepared?.runtimeState?.currentIndex ??
            input.runtimeState?.currentIndex ??
            input.workingFile?._runtime?.currentIndex ??
            input.currentIndex ??
            steps.length,
          executionState:
            prepared?.runtimeState?.executionState ?? executionState,
          executionEndTime: Date.now(),
        },
      };
      await WorkingFileManager.writeWorkingFileAtomic(
        allocation.stagingRunFilePath,
        workingFile
      );
      const initialDefinition: WorkflowDefinitionSnapshot = {
        workflowName: descriptor.workflowName,
        steps: workingFile.steps ?? [],
        finalStep: workingFile.finalStep,
        worktree: workingFile.worktree,
        parallelGroups: workingFile.parallelGroups,
      };
      const history = new OutputHistoryManager(input.workspaceRoot);
      const initialized = await history.initializeRunAt(
        created.workflowKey,
        allocation.runRef,
        allocation.stagingRunDir,
        allocation.runId,
        startedAt,
        [],
        initialDefinition,
        input.launchContext
      );
      const manifestPath = initialized.filePath;
      if (!manifestPath)
        throw new Error("Could not initialize imported run history.");
      let batch: WorkflowTimelineEventDraft[] = [];
      const flushEvents = async (): Promise<void> => {
        const events = await this.timelineRecorder.appendEvents(
          manifestPath,
          batch
        );
        input.onEventsAppended?.(batch, events);
        batch = [];
      };
      let terminalTimestamp: number | undefined;
      for await (const event of input.events) {
        if (event.eventType === TIMELINE_EVENT_TYPES.RUN_TERMINATED) {
          terminalTimestamp = event.timestampMs;
        }
        batch.push(event);
        if (batch.length === 250) await flushEvents();
      }
      if (batch.length) await flushEvents();
      await history.finalizeRun(
        manifestPath,
        executionState,
        steps.length,
        input.activeExecutionMs,
        terminalTimestamp === undefined
          ? {}
          : {
              appendTerminationEvent: false,
              completedAt: terminalTimestamp,
            }
      );
      await this.timelineRecorder.appendEvents(manifestPath, [
        {
          eventType: TIMELINE_EVENT_TYPES.RUN_IMPORTED,
          timestampMs: Date.now(),
          payload: {},
        },
      ]);
      await input.beforePublish?.({
        workflowKey: created.workflowKey,
        runRef: allocation.runRef,
        stagingRunDir: allocation.stagingRunDir,
        rootRunId: allocation.runId,
      });
      await WorkingFileManager.publishAnchoredRun(
        input.workspaceRoot,
        created.workflowKey,
        allocation,
        workingFile,
        this.lineageRepository,
        // An imported run anchors the context it recorded exactly as it
        // anchors its definition: the importing ctrlyoke wrote both. The
        // reader still only displays it (`LAUNCH_CONTEXT_PURPOSES.DISPLAY`).
        input.launchContext
      );
      // Nothing after the publish rename can fail, so a published run is always
      // complete and the catch below never has a published run to clean up:
      // `refreshSearchIndex` swallows its own failures (the index is derived
      // and rebuilt on demand) and the rest of this block only builds paths.
      await history.refreshSearchIndex();
      return {
        workflowKey: created.workflowKey,
        runRef: allocation.runRef,
        runFilePath: WorkflowPaths.runFilePath(
          input.workspaceRoot,
          created.workflowKey,
          allocation.runRef
        ),
        manifestPath: WorkflowPaths.manifestPath(
          input.workspaceRoot,
          created.workflowKey,
          allocation.runRef
        ),
      };
    } catch (error) {
      let rollbackError: unknown;
      try {
        await rollback?.();
      } catch (cleanupError) {
        rollbackError = cleanupError;
      }
      if (allocation)
        await removeRunDefinitionAnchors(
          input.workspaceRoot,
          created.workflowKey,
          [allocation.runRef],
          { includeDraft: true }
        ).catch(() => undefined);
      if (allocation)
        await fs.promises
          .rm(allocation.stagingRunDir, { recursive: true, force: true })
          .catch(() => undefined);
      await this.lineageRepository
        .removeIncompleteLineage(input.workspaceRoot, created.workflowKey)
        .catch(() => undefined);
      if (rollbackError) {
        throw new Error(
          `${getErrorMessage(error)}; imported workspace rollback failed: ${getErrorMessage(rollbackError)}`
        );
      }
      throw error;
    }
  }
}

/** Event types {@link projectAttemptRuntime} reads; callers collect only these. */
export const ATTEMPT_RUNTIME_EVENT_TYPES: ReadonlySet<string> = new Set([
  TIMELINE_EVENT_TYPES.ATTEMPT_STARTED,
  TIMELINE_EVENT_TYPES.ATTEMPT_TERMINATED,
]);

/**
 * Rebuilds per-step `_runtime` for a history-only bundle (which carries no
 * working file) from its durable attempt events. Callers pass only events in
 * {@link ATTEMPT_RUNTIME_EVENT_TYPES} so a large timeline is never buffered.
 */
export function projectAttemptRuntime(
  definition: Record<string, unknown>,
  events: Iterable<WorkflowTimelineEventDraft>
): Record<string, unknown> {
  const queue = Array.isArray(definition.steps)
    ? (definition.steps as Array<Record<string, unknown>>)
    : [];
  const finalStep = definition.finalStep as Record<string, unknown> | undefined;
  const projections = new Map<string, Record<string, unknown>>();
  const keyOf = (target: unknown): string | undefined => {
    if (!target || typeof target !== "object") return undefined;
    const record = target as {
      kind?: string;
      stepIndex?: number;
      loopIndex?: number;
    };
    if (
      record.kind === FINAL_STEP_PHASES.QUEUE &&
      Number.isInteger(record.stepIndex)
    )
      return `queue:${record.stepIndex}`;
    if (
      record.kind === FINAL_STEP_PHASES.FINAL_STEP &&
      Number.isInteger(record.loopIndex)
    )
      return FINAL_STEP_PHASES.FINAL_STEP;
    return undefined;
  };
  const terminalStatus = (state: TimelineAttemptTerminalState) => {
    switch (state) {
      case TIMELINE_ATTEMPT_TERMINAL_STATES.COMPLETED:
        return PROMPT_TERMINAL_STATUS.COMPLETED;
      case TIMELINE_ATTEMPT_TERMINAL_STATES.FAILED:
        return PROMPT_TERMINAL_STATUS.FAILED;
      case TIMELINE_ATTEMPT_TERMINAL_STATES.CANCELLED:
      case TIMELINE_ATTEMPT_TERMINAL_STATES.STOPPED:
        return PROMPT_TERMINAL_STATUS.CANCELLED;
      case NO_TURN_STARTED_STATUS:
        return PROMPT_TERMINAL_STATUS.NO_TURN_STARTED;
      default:
        return undefined;
    }
  };
  for (const event of events) {
    const key = keyOf((event as { target?: unknown }).target);
    if (!key) continue;
    if (event.eventType === TIMELINE_EVENT_TYPES.ATTEMPT_STARTED) {
      const projection = projections.get(key) ?? {};
      projection.startedAt = event.timestampMs;
      delete projection.completedAt;
      delete projection.terminalStatus;
      projections.set(key, projection);
    } else if (event.eventType === TIMELINE_EVENT_TYPES.ATTEMPT_TERMINATED) {
      const projection = projections.get(key) ?? {};
      projection.completedAt = event.timestampMs;
      if (typeof projection.startedAt === "number") {
        projection.elapsed =
          Math.max(0, event.timestampMs - projection.startedAt) / 1000;
      }
      projection.terminalStatus = terminalStatus(event.payload.terminalState);
      projections.set(key, projection);
    }
  }
  const withRuntime = (step: Record<string, unknown>, key: string) => {
    const runtime = projections.get(key);
    return runtime ? { ...step, _runtime: { ...runtime } } : step;
  };
  return {
    ...definition,
    steps: queue.map((step, index) => withRuntime(step, `queue:${index}`)),
    ...(finalStep
      ? { finalStep: withRuntime(finalStep, FINAL_STEP_PHASES.FINAL_STEP) }
      : {}),
  };
}
