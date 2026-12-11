import * as fs from "fs";
import * as path from "path";
import {
  TIMELINE_EVENT_TYPES,
  TIMELINE_SCHEMA_VERSION,
  TIMELINE_STORAGE_FILES,
  TIMELINE_STORAGE_KIND,
  type WorkflowDefinitionSnapshot,
  type WorkflowRunManifest,
  type WorkflowTimelineEvent,
  type WorkflowTimelineEventDraft,
} from "../../types/WorkflowTimelineTypes";
import type { ExecutionState } from "../../types/DashboardConstants";
import { NODE_ERROR_CODES } from "../../types/DashboardConstants";
import { withFileLock } from "../../utils/FileLockUtils";
import { streamFileLines } from "../../utils/TextLines";
import { invalidateRunSummaryFor } from "./RunSummaryCache";
import {
  invalidateRunWarningsFor,
  recordCommittedTimelineEvents,
  seedInitializedRunWarnings,
  stampEventsFile,
} from "./RunWarningsCache";
import { secretRedactionService } from "../../utils/SecretRedactionService";
import {
  assertWritableSchema,
  CURRENT_SCHEMA_VERSIONS,
  PERSISTED_STORES,
} from "../../utils/PersistedSchemaGuard";
import { migrateToCurrent } from "../../utils/FormatMigrations";
import { truncateCliEventTextFields } from "../../utils/CliEventText";
import { writeFileAtomic } from "../../utils/AtomicFileUtils";
import { runStateWriteOptions } from "../../utils/RunStateWrites";
import { eventsPathFromManifestPath } from "../../utils/WorkflowPaths";
import { Log } from "../../utils/Log";
import { hasErrnoCode, getErrnoCode } from "../../utils/ErrorUtils";
import type { ChildRunLaunchContext } from "../../types/SubWorkflowTypes";

export class TimelineRecorder {
  static readonly MANIFEST_FILE_NAME = TIMELINE_STORAGE_FILES.MANIFEST;
  static readonly EVENTS_FILE_NAME = TIMELINE_STORAGE_FILES.EVENTS;
  private static readonly TAIL_SCAN_CHUNK_BYTES = 64 * 1024;
  private static readonly manifestOperationQueues = new Map<
    string,
    Promise<void>
  >();

  static getManifestPathForRunDirectory(runDirectoryPath: string): string {
    return path.join(runDirectoryPath, this.MANIFEST_FILE_NAME);
  }

  static getEventsPathFromManifestPath(manifestPath: string): string {
    return eventsPathFromManifestPath(manifestPath);
  }

  /**
   * Initializes manifest.json/events.jsonl inside an already-allocated run directory.
   * The directory itself is created (exclusively) by `WorkflowLineageRepository.allocateRun`;
   * this only populates the two timeline files within it.
   */
  async initializeRunAt(
    runDirectoryPath: string,
    workflowId: string,
    runId: number,
    startedAt: number,
    executionState: ExecutionState,
    definitionRevision: number = 1,
    initialDefinition?: WorkflowDefinitionSnapshot,
    launchContext?: ChildRunLaunchContext
  ): Promise<string> {
    const manifestPath =
      TimelineRecorder.getManifestPathForRunDirectory(runDirectoryPath);
    const eventsPath =
      TimelineRecorder.getEventsPathFromManifestPath(manifestPath);
    try {
      const manifestStat = await fs.promises.lstat(manifestPath);
      if (manifestStat.isFile() && !manifestStat.isSymbolicLink()) {
        assertWritableSchema(
          PERSISTED_STORES.TIMELINE,
          await this.readManifest(manifestPath),
          manifestPath
        );
      }
      const eventsStat = await fs.promises.lstat(eventsPath);
      if (
        manifestStat.isFile() &&
        !manifestStat.isSymbolicLink() &&
        eventsStat.isFile() &&
        !eventsStat.isSymbolicLink()
      ) {
        return manifestPath;
      }
    } catch (error) {
      if (!hasErrnoCode(error, NODE_ERROR_CODES.ENOENT)) throw error;
    }
    const manifest: WorkflowRunManifest = {
      schemaVersion: TIMELINE_SCHEMA_VERSION,
      storageKind: TIMELINE_STORAGE_KIND,
      workflowId,
      runId,
      startedAt,
      executionState,
      definitionRevision,
      ...(initialDefinition ? { initialDefinition } : {}),
      ...(launchContext ? { launchContext } : {}),
      stepCount: 0,
      eventCount: 0,
      nextSequence: 1,
      lastUpdatedAt: startedAt,
    };

    await fs.promises.mkdir(runDirectoryPath, { recursive: true });
    await this.writeManifestDirect(manifestPath, manifest);
    await fs.promises.writeFile(eventsPath, "", "utf8");
    seedInitializedRunWarnings(
      manifestPath,
      await stampEventsFile(manifestPath),
      manifest.nextSequence
    );

    return manifestPath;
  }

  async readManifest(manifestPath: string): Promise<WorkflowRunManifest> {
    const content = await fs.promises.readFile(manifestPath, "utf8");
    return migrateToCurrent(PERSISTED_STORES.TIMELINE, JSON.parse(content))
      .doc as WorkflowRunManifest;
  }

  /**
   * Roll back everything after the last committed JSONL record before the next
   * append. The manifest write is the commit point, so this removes a crash-torn
   * final line (no trailing newline) and any complete lines whose `sequence` the
   * manifest never counted (`>= nextSequence`): a crash between the append and the
   * manifest write leaves those behind, and keeping them would make the next append
   * reuse their sequence numbers. Runs on every append, so it reads backwards from
   * the end in fixed-size chunks and stops at the first committed record rather
   * than loading the whole (potentially very large) events file.
   */
  private async truncateTornEventsTail(
    manifestPath: string,
    nextSequence: number
  ): Promise<void> {
    const eventsPath =
      TimelineRecorder.getEventsPathFromManifestPath(manifestPath);
    let handle: fs.promises.FileHandle;
    try {
      handle = await fs.promises.open(eventsPath, "r+");
    } catch (error) {
      if (hasErrnoCode(error, NODE_ERROR_CODES.ENOENT)) {
        return;
      }
      throw error;
    }

    try {
      const { size } = await handle.stat();
      let truncateAt = size;
      let isTail = true;
      for await (const { start, bytes } of TimelineRecorder.readLinesBackward(
        handle,
        size
      )) {
        if (isTail) {
          // The bytes after the final newline: empty for a healthy file,
          // otherwise a record whose write was cut off.
          isTail = false;
          if (bytes.length > 0) truncateAt = start;
          continue;
        }
        const text = bytes.toString("utf8").trim();
        if (!text) continue;
        if (TimelineRecorder.isCommittedRecord(text, nextSequence)) break;
        truncateAt = start;
      }
      if (truncateAt < size) {
        await handle.truncate(truncateAt);
        invalidateRunWarningsFor(manifestPath);
      }
    } finally {
      await handle.close();
    }
  }

  private static isCommittedRecord(
    text: string,
    nextSequence: number
  ): boolean {
    try {
      const parsed = JSON.parse(text) as { sequence?: unknown };
      return (
        typeof parsed.sequence === "number" && parsed.sequence < nextSequence
      );
    } catch {
      // A malformed record at the tail cannot have been committed.
      return false;
    }
  }

  /**
   * Yield the file's newline-separated segments from last to first, each with its
   * starting byte offset. The first segment yielded is whatever follows the final
   * newline (empty when the file ends with one). A segment spanning several chunks
   * is collected as parts and joined once, so a long line costs linear time.
   */
  private static async *readLinesBackward(
    handle: fs.promises.FileHandle,
    size: number
  ): AsyncGenerator<{ start: number; bytes: Buffer }, void, undefined> {
    const chunk = Buffer.alloc(TimelineRecorder.TAIL_SCAN_CHUNK_BYTES);
    let parts: Buffer[] = [];
    let end = size;
    while (end > 0) {
      const start = Math.max(0, end - chunk.length);
      const length = end - start;
      await handle.read(chunk, 0, length, start);
      let segmentEnd = length;
      let newline = chunk.subarray(0, segmentEnd).lastIndexOf(0x0a);
      while (newline >= 0) {
        parts.push(Buffer.from(chunk.subarray(newline + 1, segmentEnd)));
        yield {
          start: start + newline + 1,
          bytes: Buffer.concat(parts.reverse()),
        };
        parts = [];
        segmentEnd = newline;
        newline =
          segmentEnd > 0 ? chunk.subarray(0, segmentEnd).lastIndexOf(0x0a) : -1;
      }
      if (segmentEnd > 0) {
        parts.push(Buffer.from(chunk.subarray(0, segmentEnd)));
      }
      end = start;
    }
    if (parts.length > 0) {
      yield { start: 0, bytes: Buffer.concat(parts.reverse()) };
    }
  }

  private async writeManifestDirect(
    manifestPath: string,
    manifest: WorkflowRunManifest
  ): Promise<void> {
    assertWritableSchema(PERSISTED_STORES.TIMELINE, manifest, manifestPath);
    try {
      await writeFileAtomic(
        manifestPath,
        JSON.stringify(
          secretRedactionService.redactValue({
            ...manifest,
            schemaVersion: CURRENT_SCHEMA_VERSIONS[PERSISTED_STORES.TIMELINE],
          }),
          null,
          2
        ),
        // The manifest's `nextSequence` is what keeps events.jsonl ordered, and
        // a history-index rebuild or antivirus pass can hold it well past the
        // default rename window; ride that out like the run's working file.
        runStateWriteOptions(manifestPath, "TimelineRecorder")
      );
    } finally {
      // The single writer of the manifest half of a run summary. In `finally`
      // because a failed atomic replacement can leave the old manifest in
      // place, while a successful replacement changes the cached summary.
      invalidateRunSummaryFor(manifestPath);
    }
  }

  /**
   * Append events and publish the manifest that counts them, as one unit.
   *
   * The events go first so a reader that trusts the manifest never sees a
   * sequence it cannot find. If the manifest write then fails, the append is
   * cut back off: otherwise events.jsonl holds events the manifest does not
   * count, and the next append reuses their sequence numbers, which is how a
   * transient `EPERM` on the manifest rename produced duplicate sequences.
   * Callers must already hold this manifest's queue slot and file lock.
   */
  private async appendEventLinesAndCommitManifest(
    manifestPath: string,
    events: readonly WorkflowTimelineEvent[],
    nextManifest: WorkflowRunManifest
  ): Promise<void> {
    const eventsPath =
      TimelineRecorder.getEventsPathFromManifestPath(manifestPath);
    const sizeBeforeAppend = await fs.promises
      .stat(eventsPath)
      .then((stats) => stats.size)
      .catch((error: NodeJS.ErrnoException) => {
        if (hasErrnoCode(error, NODE_ERROR_CODES.ENOENT)) return 0;
        throw error;
      });
    await fs.promises.appendFile(
      eventsPath,
      `${events.map((event) => JSON.stringify(event)).join("\n")}\n`,
      "utf8"
    );
    try {
      await this.writeManifestDirect(manifestPath, nextManifest);
    } catch (error) {
      invalidateRunWarningsFor(manifestPath);
      await fs.promises
        .truncate(eventsPath, sizeBeforeAppend)
        .catch((truncateError) =>
          // The next append's torn-tail scan cannot help here: these are whole
          // lines. Say so, because duplicate sequences will follow.
          Log.error(
            `[TimelineRecorder] Could not roll back ${events.length} event(s) after the manifest write failed; ${eventsPath} may now repeat sequence numbers:`,
            truncateError
          )
        );
      throw error;
    }
    recordCommittedTimelineEvents(
      manifestPath,
      nextManifest.nextSequence - events.length,
      nextManifest.nextSequence,
      events,
      await stampEventsFile(manifestPath)
    );
  }

  async readEvents(manifestPath: string): Promise<WorkflowTimelineEvent[]> {
    // Collected from the stream, never `readFile` + split: a large run's
    // events.jsonl read whole is one string (twice its size once any line holds
    // a non-Latin-1 character) plus every line as a slice, all alive while the
    // parsed events are being added. On the 218 MB reproduction run that
    // transient was ~430 MB on top of the ~780 MB the events themselves keep.
    // A malformed final line is tolerated and any other is an error, exactly as
    // before; `streamEvents` owns that rule.
    const events: WorkflowTimelineEvent[] = [];
    for await (const event of this.streamEvents(manifestPath)) {
      events.push(event);
    }
    return events;
  }

  /**
   * Streams timeline events in their append/sequence order without first
   * materializing events.jsonl. A partially written final JSONL line is
   * ignored, matching `readEvents` crash-recovery semantics.
   */
  async *streamEvents(
    manifestPath: string
  ): AsyncGenerator<WorkflowTimelineEvent, void, undefined> {
    const eventsPath =
      TimelineRecorder.getEventsPathFromManifestPath(manifestPath);
    let pendingParseError: unknown;

    try {
      for await (const rawLine of streamFileLines(eventsPath)) {
        const line = rawLine.trim();
        if (!line) {
          continue;
        }
        if (pendingParseError) {
          throw pendingParseError;
        }
        try {
          yield JSON.parse(line) as WorkflowTimelineEvent;
        } catch (error) {
          // Keep consuming so only a malformed trailing line is tolerated.
          pendingParseError = error;
        }
      }
    } catch (error) {
      const code = getErrnoCode(error);
      if (code === NODE_ERROR_CODES.ENOENT) {
        return;
      }
      throw error;
    }
  }

  /**
   * Streams the event projection needed by history indexing. Candidate text is
   * capped before the event is handed to the indexer, so processed event data
   * is not retained in the run's shard beyond the configured limit.
   * `readEvents` remains the lossless reader used by replay/history callers.
   */
  async *streamEventsForHistorySearch(
    manifestPath: string,
    maxTextLength: number,
    onStringTruncated?: () => void
  ): AsyncGenerator<WorkflowTimelineEvent, void, undefined> {
    for await (const event of this.streamEvents(manifestPath)) {
      yield truncateHistorySearchEvent(event, maxTextLength, onStringTruncated);
    }
  }

  async appendEvents(
    manifestPath: string,
    drafts: WorkflowTimelineEventDraft[]
  ): Promise<WorkflowTimelineEvent[]> {
    if (drafts.length === 0) {
      return [];
    }

    return this.runSerializedManifestOperation(manifestPath, async () =>
      withFileLock(manifestPath, async () => {
        const manifest = await this.readManifest(manifestPath);
        assertWritableSchema(PERSISTED_STORES.TIMELINE, manifest, manifestPath);
        await this.truncateTornEventsTail(manifestPath, manifest.nextSequence);
        let nextSequence = manifest.nextSequence;

        const events: WorkflowTimelineEvent[] = drafts.map(
          (draft) =>
            ({
              ...draft,
              workflowId: manifest.workflowId,
              runId: manifest.runId,
              sequence: nextSequence++,
            }) as WorkflowTimelineEvent
        );
        const redactedEvents = secretRedactionService.redactValue(events);

        const lastEventTimestamp = events[events.length - 1].timestampMs;
        await this.appendEventLinesAndCommitManifest(
          manifestPath,
          redactedEvents,
          {
            ...manifest,
            eventCount: manifest.eventCount + events.length,
            nextSequence,
            lastUpdatedAt: Math.max(manifest.lastUpdatedAt, lastEventTimestamp),
          }
        );

        return redactedEvents;
      })
    );
  }

  /**
   * Commit a `DEFINITION_REVISION_COMMITTED` snapshot for `definitionRevision`, but only
   * if it is newer than the manifest's currently recorded revision. No-ops (returns
   * `committed: false`) for a revision the manifest already reflects, so repeated calls
   * from every output-writing call site for the same revision are cheap and race-safe —
   * the read-decide-write happens atomically under this manifest's serialized queue+lock,
   * the same guarantee `appendEvents`/`updateManifest` rely on individually.
   *
   * `initializeRunAt` seeds the manifest at the run's actual starting `definitionRevision`
   * (1 for a fresh run), so the initial revision never gets a redundant event here — the
   * run's own `workflow.ctrlyoke.json`, written at promotion, is already the exact record of
   * what that revision is. Only later revisions (definition changes after the run started)
   * need a timeline event, because those are the ones a reader scanning only events.jsonl
   * would otherwise have no durable record of.
   */
  async commitDefinitionRevisionIfNewer(
    manifestPath: string,
    definitionRevision: number,
    definition: WorkflowDefinitionSnapshot,
    timestampMs: number
  ): Promise<{ committed: boolean; event?: WorkflowTimelineEvent }> {
    return this.runSerializedManifestOperation(manifestPath, async () =>
      withFileLock(manifestPath, async () => {
        const manifest = await this.readManifest(manifestPath);
        assertWritableSchema(PERSISTED_STORES.TIMELINE, manifest, manifestPath);
        if (definitionRevision <= manifest.definitionRevision) {
          return { committed: false };
        }

        await this.truncateTornEventsTail(manifestPath, manifest.nextSequence);

        const event: WorkflowTimelineEvent = {
          eventType: TIMELINE_EVENT_TYPES.DEFINITION_REVISION_COMMITTED,
          timestampMs,
          workflowId: manifest.workflowId,
          runId: manifest.runId,
          sequence: manifest.nextSequence,
          payload: {
            definitionRevision,
            priorDefinitionRevision: manifest.definitionRevision,
            definition,
          },
        };

        const redactedEvent = secretRedactionService.redactValue(event);
        await this.appendEventLinesAndCommitManifest(
          manifestPath,
          [redactedEvent],
          {
            ...manifest,
            definitionRevision,
            eventCount: manifest.eventCount + 1,
            nextSequence: manifest.nextSequence + 1,
            lastUpdatedAt: Math.max(manifest.lastUpdatedAt, timestampMs),
          }
        );

        return { committed: true, event: redactedEvent };
      })
    );
  }

  async updateManifest(
    manifestPath: string,
    updater: (manifest: WorkflowRunManifest) => WorkflowRunManifest
  ): Promise<WorkflowRunManifest> {
    return this.runSerializedManifestOperation(manifestPath, async () =>
      withFileLock(manifestPath, async () => {
        const manifest = await this.readManifest(manifestPath);
        const updatedManifest = updater(manifest);
        await this.writeManifestDirect(manifestPath, updatedManifest);
        return updatedManifest;
      })
    );
  }

  /**
   * Reopen an existing run for an explicit continuation.  Unlike
   * {@link initializeRunAt}, this deliberately retains the run's identity and
   * append-only timeline counters: a continuation is another execution of the
   * same durable run, not a new run.
   */
  async reopenRun(
    manifestPath: string,
    executionState: ExecutionState,
    definitionRevision: number,
    stepCount: number,
    timestampMs: number = Date.now()
  ): Promise<WorkflowRunManifest> {
    return this.updateManifest(manifestPath, (manifest) => ({
      ...manifest,
      completedAt: undefined,
      executionState,
      definitionRevision,
      stepCount,
      lastUpdatedAt: Math.max(manifest.lastUpdatedAt, timestampMs),
    }));
  }

  async flushPendingOperations(manifestPath?: string): Promise<void> {
    if (manifestPath) {
      await (TimelineRecorder.manifestOperationQueues.get(
        path.resolve(manifestPath)
      ) ?? Promise.resolve());
      return;
    }
    await Promise.all(TimelineRecorder.manifestOperationQueues.values());
  }

  private async runSerializedManifestOperation<T>(
    manifestPath: string,
    operation: () => Promise<T>
  ): Promise<T> {
    const queueKey = path.resolve(manifestPath);
    const previousOperation =
      TimelineRecorder.manifestOperationQueues.get(queueKey) ??
      Promise.resolve();
    const operationPromise = previousOperation.then(operation);
    const settledOperation = operationPromise.then(
      () => undefined,
      () => undefined
    );

    TimelineRecorder.manifestOperationQueues.set(queueKey, settledOperation);

    try {
      return await operationPromise;
    } finally {
      if (
        TimelineRecorder.manifestOperationQueues.get(queueKey) ===
        settledOperation
      ) {
        TimelineRecorder.manifestOperationQueues.delete(queueKey);
      }
    }
  }
}

function truncateHistorySearchEvent(
  event: WorkflowTimelineEvent,
  maxTextLength: number,
  onStringTruncated?: () => void
): WorkflowTimelineEvent {
  if (event.eventType === TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED) {
    const cliOutput = event.payload.cliOutput;
    cliOutput.cliCommand = truncateString(
      cliOutput.cliCommand,
      maxTextLength,
      onStringTruncated
    );
    for (const structuredEvent of cliOutput.structured?.events ?? []) {
      truncateCliEventTextFields(
        structuredEvent,
        maxTextLength,
        onStringTruncated
      );
    }
  } else if (
    event.eventType === TIMELINE_EVENT_TYPES.SCRIPT_EXECUTION_RECORDED
  ) {
    event.payload.stdout = truncateRequiredString(
      event.payload.stdout,
      maxTextLength,
      onStringTruncated
    );
    event.payload.stderr = truncateRequiredString(
      event.payload.stderr,
      maxTextLength,
      onStringTruncated
    );
  } else if (
    event.eventType === TIMELINE_EVENT_TYPES.CLI_OUTPUT_EVENTS_APPENDED
  ) {
    for (const structuredEvent of event.payload.events) {
      truncateCliEventTextFields(
        structuredEvent,
        maxTextLength,
        onStringTruncated
      );
    }
  } else if (event.eventType === TIMELINE_EVENT_TYPES.STATUS_MESSAGE_RECORDED) {
    event.payload.statusMessage.message = truncateRequiredString(
      event.payload.statusMessage.message,
      maxTextLength,
      onStringTruncated
    );
  }

  return event;
}

function truncateString(
  value: string | undefined,
  maxTextLength: number,
  onStringTruncated?: () => void
): string | undefined {
  if (value && value.length > maxTextLength) {
    onStringTruncated?.();
    return value.slice(0, maxTextLength);
  }
  return value;
}

function truncateRequiredString(
  value: string,
  maxTextLength: number,
  onStringTruncated?: () => void
): string {
  if (value.length > maxTextLength) {
    onStringTruncated?.();
    return value.slice(0, maxTextLength);
  }
  return value;
}
