import type { ChildRunPathEntry } from "../../types/SubWorkflowTypes";
import {
  FINAL_STEP_PHASES,
  type ExecutionPhase,
} from "../../types/DashboardConstants";
import type {
  OutputExecutionTarget,
  UndoRecord,
  WorkspaceSnapshot,
} from "../../types/OutputHistoryTypes";
import { TIMELINE_EVENT_TYPES } from "../../types/WorkflowTimelineTypes";
import { TimelineRecorder } from "./TimelineRecorder";
import {
  createEmptyRunWarningFacts,
  foldTimelineEventIntoRunWarningFacts,
  type MutableRunWarningFacts,
} from "../../utils/RunWarningDerivation";
import { outputTargetKey } from "../../utils/OutputTargetKeys";
import {
  toSubWorkflowSettlement,
  type SubWorkflowSettlement,
} from "./SubWorkflowSettlements";

/**
 * Narrow, streaming reads of a run's timeline for bookkeeping checks that only
 * need one small field (a snapshot, an undo record, a max index) rather than a
 * full `OutputHistoryTimelineAdapter.loadHistory()` projection. Each method
 * streams `events.jsonl` once via `TimelineRecorder.streamEvents` and never
 * materializes CLI response text, so repeated per-step bookkeeping checks on a
 * long-running workflow stay proportional to that run's event count instead of
 * re-parsing and re-hydrating the whole run on every call.
 */
export class RunMetadataScanner {
  constructor(
    private readonly recorder: TimelineRecorder = new TimelineRecorder()
  ) {}

  /** Latest workspace snapshot recorded for `target`, or undefined if none. */
  async findLatestWorkspaceSnapshot(
    manifestPath: string,
    target: OutputExecutionTarget
  ): Promise<WorkspaceSnapshot | undefined> {
    const targetKey = outputTargetKey(target);
    let snapshot: WorkspaceSnapshot | undefined;
    for await (const event of this.recorder.streamEvents(manifestPath)) {
      if (
        (event.eventType === TIMELINE_EVENT_TYPES.WORKSPACE_SNAPSHOT_CAPTURED ||
          event.eventType ===
            TIMELINE_EVENT_TYPES.WORKSPACE_SNAPSHOT_UPDATED) &&
        outputTargetKey(event.target) === targetKey
      ) {
        snapshot = event.payload.workspaceSnapshot;
      }
    }
    return snapshot;
  }

  /**
   * Latest workspace snapshot for every target the run recorded, in one
   * streaming pass, keyed by `outputTargetKey`. Callers that answer several
   * per-target lookups against one run use this instead of one
   * `findLatestWorkspaceSnapshot` scan per target.
   */
  async scanLatestWorkspaceSnapshots(
    manifestPath: string
  ): Promise<
    Map<string, { target: OutputExecutionTarget; snapshot: WorkspaceSnapshot }>
  > {
    const latest = new Map<
      string,
      { target: OutputExecutionTarget; snapshot: WorkspaceSnapshot }
    >();
    for await (const event of this.recorder.streamEvents(manifestPath)) {
      if (
        event.eventType === TIMELINE_EVENT_TYPES.WORKSPACE_SNAPSHOT_CAPTURED ||
        event.eventType === TIMELINE_EVENT_TYPES.WORKSPACE_SNAPSHOT_UPDATED
      ) {
        latest.set(outputTargetKey(event.target), {
          target: event.target,
          snapshot: event.payload.workspaceSnapshot,
        });
      }
    }
    return latest;
  }

  /**
   * What `workflow_status` needs from the timeline, in one streaming pass:
   * the latest workspace snapshot per queue step and every sub-workflow
   * settlement in event order.
   */
  async scanQueueStatusMetadata(manifestPath: string): Promise<{
    workspaceSnapshots: Map<number, WorkspaceSnapshot>;
    subWorkflowSettlements: SubWorkflowSettlement[];
  }> {
    const workspaceSnapshots = new Map<number, WorkspaceSnapshot>();
    const subWorkflowSettlements: SubWorkflowSettlement[] = [];
    for await (const event of this.recorder.streamEvents(manifestPath)) {
      if (
        (event.eventType === TIMELINE_EVENT_TYPES.WORKSPACE_SNAPSHOT_CAPTURED ||
          event.eventType ===
            TIMELINE_EVENT_TYPES.WORKSPACE_SNAPSHOT_UPDATED) &&
        event.target.kind === FINAL_STEP_PHASES.QUEUE
      ) {
        workspaceSnapshots.set(
          event.target.stepIndex,
          event.payload.workspaceSnapshot
        );
      } else if (
        event.eventType === TIMELINE_EVENT_TYPES.SUB_WORKFLOW_SETTLED
      ) {
        subWorkflowSettlements.push(toSubWorkflowSettlement(event));
      }
    }
    return { workspaceSnapshots, subWorkflowSettlements };
  }

  /** Latest undo record recorded for `target`, or undefined if none. */
  async findLatestUndoRecord(
    manifestPath: string,
    target: OutputExecutionTarget
  ): Promise<UndoRecord | undefined> {
    const targetKey = outputTargetKey(target);
    let undoRecord: UndoRecord | undefined;
    for await (const event of this.recorder.streamEvents(manifestPath)) {
      if (
        (event.eventType === TIMELINE_EVENT_TYPES.UNDO_APPLIED ||
          event.eventType === TIMELINE_EVENT_TYPES.REDO_APPLIED ||
          event.eventType === TIMELINE_EVENT_TYPES.UNDO_RECORD_UPDATED) &&
        outputTargetKey(event.target) === targetKey
      ) {
        undoRecord = event.payload.undoRecord;
      }
    }
    return undoRecord;
  }

  /** Next attempt index: one past the highest recorded CLI attempt in `phase` (0 if none). */
  async findNextAttemptIndexForPhase(
    manifestPath: string,
    phase: ExecutionPhase
  ): Promise<number> {
    let nextAttemptIndex = 0;
    for await (const event of this.recorder.streamEvents(manifestPath)) {
      if (
        event.eventType === TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED &&
        event.phase === phase
      ) {
        nextAttemptIndex = Math.max(nextAttemptIndex, event.attemptIndex + 1);
      }
    }
    return nextAttemptIndex;
  }

  /**
   * Next run index (one past the highest recorded CLI `runIndex`) for each
   * target named in `targetKeys`. Keys use the shared output-target format.
   */
  async findNextRunIndexByTarget(
    manifestPath: string,
    targetKeys: ReadonlySet<string>
  ): Promise<Map<string, number>> {
    const maxRunIndexByTarget = new Map<string, number>();
    for await (const event of this.recorder.streamEvents(manifestPath)) {
      if (event.eventType !== TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED) {
        continue;
      }
      const key = outputTargetKey(event.target);
      if (!targetKeys.has(key)) {
        continue;
      }
      const runIndex = event.runIndex ?? event.payload.cliOutput.runIndex ?? 0;
      maxRunIndexByTarget.set(
        key,
        Math.max(maxRunIndexByTarget.get(key) ?? -1, runIndex)
      );
    }

    const nextRunIndexByTarget = new Map<string, number>();
    for (const [key, maxRunIndex] of maxRunIndexByTarget) {
      nextRunIndexByTarget.set(key, maxRunIndex + 1);
    }
    return nextRunIndexByTarget;
  }

  /**
   * What run warnings are derived from, in one streaming pass: every refused
   * ctrlyoke MCP mutation, the last final-step pass any event targeted, and
   * the next sequence immediately after the highest event actually read.
   */
  async findRunWarningFacts(manifestPath: string): Promise<{
    facts: MutableRunWarningFacts;
    nextSequence?: number;
    uncommittedThrough?: number;
  }> {
    const manifest = await this.recorder.readManifest(manifestPath);
    const facts = createEmptyRunWarningFacts();
    let maxSequence = 0;
    let sawEventWithoutSequence = false;
    let uncommittedThrough: number | undefined;
    for await (const event of this.recorder.streamEvents(manifestPath)) {
      if (
        typeof event.sequence === "number" &&
        event.sequence >= manifest.nextSequence
      ) {
        uncommittedThrough = Math.max(uncommittedThrough ?? 0, event.sequence);
        continue;
      }
      foldTimelineEventIntoRunWarningFacts(facts, event);
      if (
        typeof event.sequence === "number" &&
        Number.isFinite(event.sequence)
      ) {
        if (event.sequence > maxSequence) {
          maxSequence = event.sequence;
        }
      } else {
        sawEventWithoutSequence = true;
      }
    }
    return {
      facts,
      nextSequence: sawEventWithoutSequence ? undefined : maxSequence + 1,
      ...(uncommittedThrough !== undefined ? { uncommittedThrough } : {}),
    };
  }

  /** Every sub-workflow settlement the run recorded, in event order. */
  async findSubWorkflowSettlements(
    manifestPath: string
  ): Promise<SubWorkflowSettlement[]> {
    const settlements: SubWorkflowSettlement[] = [];
    for await (const event of this.recorder.streamEvents(manifestPath)) {
      if (event.eventType === TIMELINE_EVENT_TYPES.SUB_WORKFLOW_SETTLED)
        settlements.push(toSubWorkflowSettlement(event));
    }
    return settlements;
  }

  /** Whether the run already recorded the settlement of this exact child run. */
  async hasSubWorkflowSettlement(
    manifestPath: string,
    child: ChildRunPathEntry
  ): Promise<boolean> {
    for await (const event of this.recorder.streamEvents(manifestPath)) {
      if (
        event.eventType === TIMELINE_EVENT_TYPES.SUB_WORKFLOW_SETTLED &&
        event.payload.child?.segment === child.segment &&
        event.payload.child.attempt === child.attempt
      ) {
        return true;
      }
    }
    return false;
  }
}
