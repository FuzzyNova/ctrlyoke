import {
  FINAL_STEP_PHASES,
  IN_FLIGHT_EXECUTION_STATES,
  OUTPUT_ACTIVITY_KINDS,
  OUTPUT_HISTORY_KINDS,
  RUN_OUTPUT_RESOLVER_EVENT_KINDS,
  type ExecutionPhase,
} from "../../types/DashboardConstants";
import { pickOutputAttempt } from "../../utils/OutputAttemptIdentity";
import type {
  OrderedHistoryEntry,
  OutputActivityEntry,
  OutputExecutionTarget,
  StepOutput,
  WorkflowOutputHistory,
} from "../../types/OutputHistoryTypes";
import type { OrderedCliHistoryEntry } from "../../types/OutputHistoryTypes";
import type { SubWorkflowOutput } from "../../types/CtrlYokeTypes";
import {
  readSubWorkflowRanWith,
  type RunAddress,
} from "../../types/SubWorkflowTypes";
import {
  childAddressOf,
  runAddressOfManifestPath,
} from "../../utils/WorkflowPaths";
import type { CliOutput } from "../../types/WebviewMessageTypes";
import { StreamingCliOutputAccumulator } from "../../utils/StreamingCliOutputAccumulator";
import { outputAttemptKey } from "../../utils/OutputTargetKeys";
import {
  hasRecordedContextWindow,
  withFollowUpContextWindow,
  type OutputContextWindow,
} from "../../utils/OutputContextWindow";
import {
  TIMELINE_EVENT_TYPES,
  type CliOutputChunkAppendedEvent,
  type CliOutputEventsAppendedEvent,
  type WorkflowRunManifest,
  type WorkflowTimelineEvent,
} from "../../types/WorkflowTimelineTypes";
import { TimelineRecorder } from "./TimelineRecorder";
import { RunOutputResolver } from "./RunOutputResolver";

export class OutputHistoryTimelineAdapter {
  private readonly outputResolver: RunOutputResolver;

  constructor(
    private readonly recorder: TimelineRecorder = new TimelineRecorder()
  ) {
    this.outputResolver = new RunOutputResolver(recorder);
  }

  async loadHistory(manifestPath: string): Promise<WorkflowOutputHistory> {
    const [manifest, events] = await Promise.all([
      this.recorder.readManifest(manifestPath),
      this.recorder.readEvents(manifestPath),
    ]);

    const history = this.project(
      manifest,
      events,
      runAddressOfManifestPath(manifestPath)
    );
    await this.hydrateCliOutputsFromResolver(manifest, events, history);
    return history;
  }

  /**
   * History retains its ordered snapshot/undo projection, while every CLI
   * response and preview is replaced with the resolver's append-order view.
   * This removes the adapter's separate response reconstruction path.
   *
   * Takes the manifest/events already read by `loadHistory` and hands them to
   * `streamFromEvents` rather than `RunOutputResolver.stream`, so the run's
   * `events.jsonl` is parsed once per load instead of twice.
   */
  private async hydrateCliOutputsFromResolver(
    manifest: WorkflowRunManifest,
    events: WorkflowTimelineEvent[],
    history: WorkflowOutputHistory
  ): Promise<void> {
    const outputs = new Map<string, CliOutput>();
    const scriptOutputs = new Map<
      string,
      NonNullable<CliOutput["scriptOutput"]>
    >();
    // Deltas are buffered rather than folded in per batch; see
    // `StreamingCliOutputAccumulator` for why that matters on a large run.
    const deltas = new StreamingCliOutputAccumulator();
    // Applied after the walk: the attempt's own aggregate can be recorded
    // after its follow-up (Stop fired before the harness flushed the turn).
    const followUpContextWindows = new Map<string, OutputContextWindow>();
    for await (const event of this.outputResolver.streamFromEvents(
      manifest,
      events
    )) {
      if (event.kind === RUN_OUTPUT_RESOLVER_EVENT_KINDS.OUTPUT) {
        const key = getCliEntryKey(
          event.attempt.target,
          event.attempt.runIndex,
          event.attempt.attemptIndex,
          event.attempt.phase
        );
        // A fresh aggregate replaces the attempt's output wholesale, so every
        // delta buffered before it is superseded.
        deltas.discard(key);
        outputs.set(key, event.attempt.output);
        // ...and its own context window is newer than an earlier follow-up's.
        if (hasRecordedContextWindow(event.attempt.output)) {
          followUpContextWindows.delete(key);
        }
      } else if (
        event.kind ===
          RUN_OUTPUT_RESOLVER_EVENT_KINDS.FOLLOW_UP_RESPONSE_APPENDED &&
        event.contextWindow
      ) {
        followUpContextWindows.set(
          getCliEntryKey(
            event.attempt.target,
            event.attempt.runIndex,
            event.attempt.attemptIndex,
            event.attempt.phase
          ),
          event.contextWindow
        );
      } else if (
        event.kind === RUN_OUTPUT_RESOLVER_EVENT_KINDS.SCRIPT_EXECUTION
      ) {
        scriptOutputs.set(
          getCliEntryKey(
            event.attempt.target,
            event.attempt.runIndex,
            event.attempt.attemptIndex,
            event.attempt.phase
          ),
          event.scriptOutput
        );
      } else if (
        event.kind === RUN_OUTPUT_RESOLVER_EVENT_KINDS.STREAMING_CHUNK
      ) {
        deltas.appendChunk(
          getCliEntryKey(
            event.attempt.target,
            event.attempt.runIndex,
            event.attempt.attemptIndex,
            event.attempt.phase
          ),
          event.chunk
        );
      } else if (
        event.kind === RUN_OUTPUT_RESOLVER_EVENT_KINDS.STREAMING_EVENTS
      ) {
        deltas.appendEvents(
          getCliEntryKey(
            event.attempt.target,
            event.attempt.runIndex,
            event.attempt.attemptIndex,
            event.attempt.phase
          ),
          event.events
        );
      }
    }
    for (const key of [...deltas.keys()]) {
      const output = outputs.get(key);
      if (output?.isStreaming) {
        outputs.set(key, deltas.flush(key, output));
      } else {
        deltas.discard(key);
      }
    }
    for (const [key, contextWindow] of followUpContextWindows) {
      const output = outputs.get(key);
      if (output) {
        outputs.set(key, withFollowUpContextWindow(output, contextWindow));
      }
    }
    for (const entry of history.orderedEntries) {
      if (entry.kind !== OUTPUT_HISTORY_KINDS.CLI) continue;
      const output = outputs.get(
        getCliEntryKey(
          entry.target,
          entry.runIndex ?? 0,
          entry.attemptIndex,
          entry.phase
        )
      );
      if (output) entry.cliOutput = output;
      const scriptOutput = scriptOutputs.get(
        getCliEntryKey(
          entry.target,
          entry.runIndex ?? 0,
          entry.attemptIndex,
          entry.phase
        )
      );
      if (scriptOutput && output) {
        entry.cliOutput = { ...output, scriptOutput };
      }
      if (
        output &&
        !IN_FLIGHT_EXECUTION_STATES.has(history.executionState) &&
        output.isStreaming
      ) {
        entry.cliOutput = { ...output, isStreaming: false };
      }
    }
  }

  project(
    manifest: WorkflowRunManifest,
    events: WorkflowTimelineEvent[],
    runAddress?: RunAddress
  ): WorkflowOutputHistory {
    const history: WorkflowOutputHistory = {
      workflowId: manifest.workflowId,
      runId: manifest.runId,
      startedAt: manifest.startedAt,
      completedAt: manifest.completedAt,
      executionState: manifest.executionState,
      promptOutputs: {},
      orderedEntries: [],
      activityEntries: [],
    };
    const orderedEntries: OrderedHistoryEntry[] = [];
    const activityEntries: OutputActivityEntry[] = [];
    const cliEntriesByKey = new Map<string, OrderedCliHistoryEntry>();
    const scriptOutputs = new Map<
      string,
      NonNullable<CliOutput["scriptOutput"]>
    >();
    /**
     * Each attempt's prompt, keyed like its CLI entry. `ATTEMPT_STARTED` is
     * the only record of it; the latest start of an attempt wins, matching
     * `RunOutputResolver`.
     */
    const attemptPrompts = new Map<string, string>();
    /**
     * Attempts whose completed aggregate has already been projected. The final
     * `cliOutputRecorded` carries the attempt's *start* timestamp, so it sorts
     * ahead of the streamed deltas it supersedes. Without this seal those
     * deltas would be appended a second time onto an already-complete response.
     */
    const sealedCliKeys = new Set<string>();

    /**
     * Deltas are buffered per attempt and folded into their entry once, after
     * the event walk; see `StreamingCliOutputAccumulator`.
     */
    const deltas = new StreamingCliOutputAccumulator();

    /** The key of the still-streaming entry a delta belongs to, or undefined once sealed. */
    const resolveStreamingKey = (
      event: CliOutputChunkAppendedEvent | CliOutputEventsAppendedEvent
    ): string | undefined => {
      const key = getCliEntryKey(
        event.target,
        event.runIndex ?? 0,
        event.attemptIndex,
        event.phase
      );
      return sealedCliKeys.has(key) || !cliEntriesByKey.has(key)
        ? undefined
        : key;
    };

    for (const event of [...events].sort(compareTimelineEvents)) {
      switch (event.eventType) {
        case TIMELINE_EVENT_TYPES.RUN_IMPORTED:
          history.importedSequenceBoundary = event.sequence;
          break;
        case TIMELINE_EVENT_TYPES.WORKFLOW_RUNTIME_TRANSITION_RECORDED:
          orderedEntries.push({
            kind: OUTPUT_HISTORY_KINDS.RUNTIME,
            timestampMs: event.timestampMs,
            sequence: event.sequence,
            transition: event.payload.transition,
          });
          break;
        case TIMELINE_EVENT_TYPES.ATTEMPT_STARTED:
          if (event.payload.prompt) {
            attemptPrompts.set(
              getCliEntryKey(
                event.target,
                event.runIndex,
                event.attemptIndex,
                event.phase
              ),
              event.payload.prompt
            );
          }
          break;
        case TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED: {
          const runIndex = event.runIndex ?? 0;
          const attemptIndex = event.attemptIndex;
          const key = getCliEntryKey(
            event.target,
            runIndex,
            attemptIndex,
            event.phase
          );
          cliEntriesByKey.set(key, {
            kind: OUTPUT_HISTORY_KINDS.CLI,
            target: event.target,
            runIndex,
            attemptIndex,
            phase: event.phase,
            cliOutput: event.payload.cliOutput,
            timestampMs: event.timestampMs,
            sequence: event.sequence,
          });
          // The replacement entry supersedes every delta buffered before it.
          deltas.discard(key);
          // A completed aggregate supersedes every streamed delta for this
          // attempt; a fresh streaming placeholder re-opens it (append/retry).
          if (event.payload.cliOutput.isStreaming) {
            sealedCliKeys.delete(key);
          } else {
            sealedCliKeys.add(key);
          }
          break;
        }
        case TIMELINE_EVENT_TYPES.CLI_OUTPUT_CHUNK_APPENDED: {
          activityEntries.push({
            timestampMs: event.timestampMs,
            sequence: event.sequence,
            target: event.target,
            runIndex: event.runIndex ?? 0,
            attemptIndex: event.attemptIndex,
            phase: event.phase,
            kind: OUTPUT_ACTIVITY_KINDS.TEXT,
            text: event.payload.chunk,
          });
          const key = resolveStreamingKey(event);
          if (key) {
            deltas.appendChunk(key, event.payload.chunk);
          }
          break;
        }
        case TIMELINE_EVENT_TYPES.CLI_OUTPUT_EVENTS_APPENDED: {
          activityEntries.push({
            timestampMs: event.timestampMs,
            sequence: event.sequence,
            target: event.target,
            runIndex: event.runIndex ?? 0,
            attemptIndex: event.attemptIndex,
            phase: event.phase,
            kind: OUTPUT_ACTIVITY_KINDS.STRUCTURED,
            events: event.payload.events,
          });
          const key = resolveStreamingKey(event);
          if (key) {
            deltas.appendEvents(key, event.payload.events);
          }
          break;
        }
        case TIMELINE_EVENT_TYPES.STATUS_MESSAGE_RECORDED: {
          // Absent for run-level messages and older timelines.
          const attempt = pickOutputAttempt(event);
          activityEntries.push({
            timestampMs: event.timestampMs,
            sequence: event.sequence,
            target: event.target,
            ...attempt,
            kind: OUTPUT_ACTIVITY_KINDS.STATUS,
            text: event.payload.statusMessage.message,
            severity: event.payload.statusMessage.severity,
          });
          orderedEntries.push({
            kind: OUTPUT_HISTORY_KINDS.STATUS,
            target: event.target,
            statusMessage: event.payload.statusMessage,
            ...attempt,
            timestampMs: event.timestampMs,
            sequence: event.sequence,
          });
          break;
        }
        case TIMELINE_EVENT_TYPES.SCRIPT_EXECUTION_RECORDED:
          scriptOutputs.set(
            getCliEntryKey(
              event.target,
              event.runIndex,
              event.attemptIndex,
              event.phase
            ),
            event.payload
          );
          break;
        case TIMELINE_EVENT_TYPES.SUB_WORKFLOW_SETTLED:
          orderedEntries.push({
            kind: OUTPUT_HISTORY_KINDS.SUB_WORKFLOW,
            target: event.target,
            subWorkflowOutput: withValidatedRanWith(event.payload),
            ...(runAddress && event.payload.child
              ? {
                  childRun: childAddressOf(runAddress, [
                    ...(runAddress.child ?? []),
                    event.payload.child,
                  ]),
                }
              : {}),
            timestampMs: event.timestampMs,
            sequence: event.sequence,
          });
          break;
        // SCRIPT_EXECUTION_RECORDED carries display output on read but is not
        // projected into activityEntries: the same text was already streamed
        // as chunk deltas, which would duplicate it on every history reload.
        case TIMELINE_EVENT_TYPES.WORKSPACE_SNAPSHOT_CAPTURED:
        case TIMELINE_EVENT_TYPES.WORKSPACE_SNAPSHOT_UPDATED:
          this.ensureStepOutput(history, event.target).workspaceSnapshot =
            event.payload.workspaceSnapshot;
          break;
        case TIMELINE_EVENT_TYPES.UNDO_APPLIED:
        case TIMELINE_EVENT_TYPES.REDO_APPLIED:
        case TIMELINE_EVENT_TYPES.UNDO_RECORD_UPDATED:
          this.ensureStepOutput(history, event.target).undoRecord =
            event.payload.undoRecord;
          break;
      }
    }

    for (const [key, entry] of cliEntriesByKey) {
      entry.cliOutput = deltas.flush(key, entry.cliOutput);
      const scriptOutput = scriptOutputs.get(key);
      if (scriptOutput) {
        entry.cliOutput = { ...entry.cliOutput, scriptOutput };
      }
      const prompt = attemptPrompts.get(key);
      if (prompt) {
        entry.prompt = prompt;
      }
    }

    history.orderedEntries = [
      ...orderedEntries,
      ...cliEntriesByKey.values(),
    ].sort(compareOrderedHistoryEntries);
    history.activityEntries = activityEntries.sort(compareActivityEntries);

    // PAUSING and CANCELLING still have a live step whose output keeps
    // streaming; sealing it here makes every later batch read as a follow-up.
    if (!IN_FLIGHT_EXECUTION_STATES.has(manifest.executionState)) {
      for (const entry of history.orderedEntries) {
        if (
          entry.kind === OUTPUT_HISTORY_KINDS.CLI &&
          entry.cliOutput.isStreaming
        ) {
          entry.cliOutput = { ...entry.cliOutput, isStreaming: false };
        }
      }
    }

    if (
      history.finalStepOutputs &&
      Object.keys(history.finalStepOutputs).length === 0
    ) {
      delete history.finalStepOutputs;
    }

    return history;
  }

  private ensureStepOutput(
    history: WorkflowOutputHistory,
    target: OutputExecutionTarget
  ): StepOutput {
    if (target.kind === FINAL_STEP_PHASES.QUEUE) {
      history.promptOutputs[target.stepIndex] ??= {};
      return history.promptOutputs[target.stepIndex];
    }

    history.finalStepOutputs ??= {};
    history.finalStepOutputs[target.loopIndex] ??= {};
    return history.finalStepOutputs[target.loopIndex];
  }
}

function compareTimelineEvents(
  left: WorkflowTimelineEvent,
  right: WorkflowTimelineEvent
): number {
  return left.timestampMs - right.timestampMs || left.sequence - right.sequence;
}

export function getCliEntryKey(
  target: OutputExecutionTarget,
  runIndex: number,
  attemptIndex: number,
  phase?: ExecutionPhase
): string {
  return outputAttemptKey(target, runIndex, attemptIndex, phase);
}

function compareOrderedHistoryEntries(
  left: OrderedHistoryEntry,
  right: OrderedHistoryEntry
): number {
  return left.timestampMs - right.timestampMs || left.sequence - right.sequence;
}

function compareActivityEntries(
  left: OutputActivityEntry,
  right: OutputActivityEntry
): number {
  return left.timestampMs - right.timestampMs || left.sequence - right.sequence;
}

/**
 * A persisted settlement with its untrusted `ranWith` validated: an unknown
 * harness id is dropped (see `readSubWorkflowRanWith`).
 */
function withValidatedRanWith(output: SubWorkflowOutput): SubWorkflowOutput {
  if (output.ranWith === undefined) return output;
  const { ranWith: persisted, ...rest } = output;
  const ranWith = readSubWorkflowRanWith(persisted);
  return ranWith ? { ...rest, ranWith } : rest;
}
