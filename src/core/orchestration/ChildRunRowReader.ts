import * as fs from "fs/promises";
import type { FileHandle } from "fs/promises";
import { childAttemptKey } from "../../utils/ChildRunIdentity";
import * as path from "path";
import type { WorkingFile, SubWorkflowOutput } from "../../types/CtrlYokeTypes";
import {
  EXECUTION_STATES,
  STEP_KEY_FORMAT,
  STEP_STATUS,
} from "../../types/DashboardConstants";
import type { RunAddress } from "../../types/SubWorkflowTypes";
import type { ChildRunRowData } from "../../types/WebviewMessageTypes";
import {
  TIMELINE_EVENT_TYPES,
  TIMELINE_STORAGE_FILES,
  type WorkflowRunManifest,
} from "../../types/WorkflowTimelineTypes";
import {
  parseChildRunSegment,
  stepMatchesChildSegment,
} from "../../utils/ChildRunSelector";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { formatStepTargetLabel } from "../../utils/FinalStepLabels";
import { getErrorMessage, hasErrnoCode } from "../../utils/ErrorUtils";
import { Log } from "../../utils/Log";
import { sumWorkflowTokenTotals } from "./WorkflowTokenTotalsReducer";

const MAX_ATTEMPTS_PER_SEGMENT = 50;

type Settlement = { eventType: string; payload: SubWorkflowOutput };

interface LineTail {
  parts: Buffer[];
  length: number;
  skipLf: boolean;
}

interface TimelineCursor {
  offset: number;
  dev: number;
  ino: number;
  mtimeMs: number;
  tail: LineTail;
}

const EMPTY_TAIL = (): LineTail => ({ parts: [], length: 0, skipLf: false });
const SETTLEMENT_BYTES = Buffer.from(TIMELINE_EVENT_TYPES.SUB_WORKFLOW_SETTLED);
const CHANGE_BYTES = [
  TIMELINE_EVENT_TYPES.WORKSPACE_SNAPSHOT_CAPTURED,
  TIMELINE_EVENT_TYPES.UNDO_APPLIED,
  TIMELINE_EVENT_TYPES.REDO_APPLIED,
].map((type) => Buffer.from(type));

/**
 * Scan a byte range, retaining an unfinished line without decoding it. CRLF,
 * lone CR and lone LF match TextLines' line boundaries.
 */
export async function scanTimelineLines(
  handle: FileHandle,
  start: number,
  end: number,
  tail: LineTail | undefined,
  needles: readonly Buffer[],
  onLine: (line: string) => void,
  flushTail = false
): Promise<LineTail> {
  const pending: LineTail = {
    parts: [...(tail?.parts ?? [])],
    length: tail?.length ?? 0,
    skipLf: tail?.skipLf ?? false,
  };
  const emit = () => {
    const line =
      pending.parts.length === 1
        ? pending.parts[0]
        : Buffer.concat(pending.parts, pending.length);
    pending.parts = [];
    pending.length = 0;
    if (needles.some((needle) => line.includes(needle)))
      onLine(line.toString("utf8"));
  };
  if (end > start) {
    let bytesRead = 0;
    const stream = handle.createReadStream({
      start,
      end: end - 1,
      autoClose: false,
    });
    for await (const chunk of stream) {
      const buffer = chunk as Buffer;
      bytesRead += buffer.length;
      let from = 0;
      if (pending.skipLf) {
        if (buffer[0] === 10) from = 1;
        pending.skipLf = false;
      }
      let lf = buffer.indexOf(10, from);
      let cr = buffer.indexOf(13, from);
      while (lf >= 0 || cr >= 0) {
        const next = lf < 0 ? cr : cr < 0 ? lf : Math.min(lf, cr);
        if (next > from) {
          pending.parts.push(buffer.subarray(from, next));
          pending.length += next - from;
        }
        emit();
        from = next + 1;
        if (buffer[next] === 13) {
          if (from === buffer.length) pending.skipLf = true;
          else if (buffer[from] === 10) from++;
        }
        if (lf >= 0 && lf < from) lf = buffer.indexOf(10, from);
        if (cr >= 0 && cr < from) cr = buffer.indexOf(13, from);
      }
      if (from < buffer.length) {
        pending.parts.push(buffer.subarray(from));
        pending.length += buffer.length - from;
      }
    }
    if (bytesRead !== end - start)
      throw new Error("Timeline changed while reading");
  }
  if (flushTail && pending.length) emit();
  return pending;
}

/** Reads child rows without replaying child output. File stamps include descendants. */
export class ChildRunRowReader {
  private readonly cache = new Map<
    string,
    { stamp: string; row: ChildRunRowData }
  >();

  private readonly changeCache = new Map<
    string,
    { cursor: TimelineCursor; changed: Set<string>; undone: Set<string> }
  >();

  private readonly settlementCache = new Map<
    string,
    { cursor: TimelineCursor; values: Map<string, SubWorkflowOutput> }
  >();

  private readonly fileQueues = new Map<string, Promise<void>>();
  private generation = 0;

  /** Evict all cached rows and timeline projections. */
  clear(): void {
    this.generation++;
    this.cache.clear();
    this.settlementCache.clear();
    this.changeCache.clear();
  }

  /** Evict a run and its descendants without discarding unrelated runs. */
  clearRun(runDir: string): void {
    this.generation++;
    const contains = (file: string) => {
      const relative = path.relative(runDir, file);
      return (
        relative === "" ||
        (!relative.startsWith(`..${path.sep}`) &&
          relative !== ".." &&
          !path.isAbsolute(relative))
      );
    };
    for (const cache of [this.cache, this.settlementCache, this.changeCache])
      for (const key of cache.keys()) if (contains(key)) cache.delete(key);
  }

  private async withTimeline<T>(
    file: string,
    previous: TimelineCursor | undefined,
    project: (
      cursor: TimelineCursor,
      reset: boolean,
      handle: FileHandle,
      size: number
    ) => Promise<T>
  ): Promise<T> {
    const handle = await fs.open(file, "r");
    try {
      const stat = await handle.stat();
      const reset =
        !previous ||
        previous.dev !== stat.dev ||
        previous.ino !== stat.ino ||
        stat.size < previous.offset ||
        (stat.size === previous.offset && stat.mtimeMs !== previous.mtimeMs);
      const cursor: TimelineCursor = reset
        ? {
            offset: 0,
            dev: stat.dev,
            ino: stat.ino,
            mtimeMs: stat.mtimeMs,
            tail: EMPTY_TAIL(),
          }
        : { ...previous };
      cursor.mtimeMs = stat.mtimeMs;
      return await project(cursor, reset, handle, stat.size);
    } finally {
      await handle.close();
    }
  }

  private async serialize<T>(file: string, task: () => Promise<T>): Promise<T> {
    const previous = this.fileQueues.get(file);
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.fileQueues.set(file, next);
    if (previous) await previous;
    try {
      return await task();
    } finally {
      release();
      if (this.fileQueues.get(file) === next) this.fileQueues.delete(file);
    }
  }

  async read(
    stateRoot: string,
    run: RunAddress,
    parent: WorkingFile
  ): Promise<ChildRunRowData[]> {
    const dir = WorkflowPaths.runAddressDir(stateRoot, run);
    const childrenDir = WorkflowPaths.childRunsDir(dir);
    try {
      if (!(await fs.stat(childrenDir)).isDirectory()) return [];
    } catch {
      return [];
    }
    const settlements = await this.readSettlements(dir);
    const direct = new Map<
      string,
      { attempts: { attempt: number; dir: string }[]; truncated: boolean }
    >();
    try {
      for (const entry of await fs.readdir(childrenDir, {
        withFileTypes: true,
      })) {
        if (!entry.isDirectory() || !parseChildRunSegment(entry.name)) continue;
        const attempts = await WorkflowPaths.listChildAttempts(dir, entry.name);
        direct.set(entry.name, {
          truncated: attempts.length > MAX_ATTEMPTS_PER_SEGMENT,
          attempts: attempts
            .sort((a, b) => a - b)
            .slice(-MAX_ATTEMPTS_PER_SEGMENT)
            .map((attempt) => ({
              attempt,
              dir: path.join(childrenDir, entry.name, String(attempt)),
            })),
        });
      }
    } catch {
      /* no children have been published */
    }
    const rows: ChildRunRowData[] = [];
    for (const [segment, { attempts, truncated }] of direct) {
      for (const attempt of attempts) {
        const parsed = parseChildRunSegment(segment);
        const step =
          parsed?.pass === undefined
            ? (parent.steps ?? []).find(
                (item) =>
                  item._runtime?.stepId &&
                  stepMatchesChildSegment(item._runtime.stepId, segment)
              )
            : parent.finalStep;
        const stepId =
          parsed?.pass === undefined
            ? (step?._runtime?.stepId ?? segment)
            : STEP_KEY_FORMAT.FINAL_STEP;
        const settlement = settlements.get(
          childAttemptKey(segment, attempt.attempt)
        );
        const row = await this.readAttempt(
          attempt.dir,
          { segment, attempt: attempt.attempt },
          stepId,
          parsed?.pass,
          step?.name,
          settlement,
          truncated
        );
        if (row) rows.push(row);
      }
    }
    const order = new Map(
      (parent.steps ?? []).map((step, index) => [step._runtime?.stepId, index])
    );
    rows.sort(
      (a, b) =>
        (order.get(a.stepId) ?? Number.MAX_SAFE_INTEGER) -
          (order.get(b.stepId) ?? Number.MAX_SAFE_INTEGER) ||
        (a.pass ?? 0) - (b.pass ?? 0) ||
        a.child.attempt - b.child.attempt
    );
    return rows;
  }

  private async readSettlements(
    dir: string
  ): Promise<Map<string, SubWorkflowOutput>> {
    const file = path.join(dir, TIMELINE_STORAGE_FILES.EVENTS);
    return this.serialize(file, async () => {
      const generation = this.generation;
      const cached = this.settlementCache.get(file);
      try {
        return await this.withTimeline(
          file,
          cached?.cursor,
          async (cursor, reset, handle, size) => {
            const values = reset
              ? new Map<string, SubWorkflowOutput>()
              : new Map(cached?.values);
            cursor.tail = await scanTimelineLines(
              handle,
              cursor.offset,
              size,
              cursor.tail,
              [SETTLEMENT_BYTES],
              (line) => {
                try {
                  const event = JSON.parse(line) as Settlement;
                  if (
                    event.eventType ===
                      TIMELINE_EVENT_TYPES.SUB_WORKFLOW_SETTLED &&
                    event.payload?.child
                  ) {
                    const { segment, attempt } = event.payload.child;
                    values.set(
                      childAttemptKey(segment, attempt),
                      event.payload
                    );
                  }
                } catch {
                  /* tolerate malformed timeline lines */
                }
              }
            );
            cursor.offset = size;
            if (generation === this.generation)
              this.settlementCache.set(file, { cursor, values });
            return values;
          }
        );
      } catch (error) {
        if (!hasErrnoCode(error, "ENOENT"))
          Log.warn(
            `[ChildRunRowReader] Could not read settlements: ${getErrorMessage(error)}`
          );
        this.settlementCache.delete(file);
        return new Map();
      }
    });
  }

  private async readAttempt(
    dir: string,
    child: ChildRunRowData["child"],
    stepId: string,
    pass: number | undefined,
    wrapperName: string | undefined,
    settlement: SubWorkflowOutput | undefined,
    attemptsTruncated: boolean
  ): Promise<ChildRunRowData | undefined> {
    const generation = this.generation;
    const descendants: string[] = [];
    for await (const entry of WorkflowPaths.listChildRunDirs(dir))
      descendants.push(entry.dir);
    descendants.sort();
    const files = [
      path.join(dir, WorkflowPaths.WORKING_FILE_NAME),
      path.join(dir, TIMELINE_STORAGE_FILES.MANIFEST),
      path.join(dir, TIMELINE_STORAGE_FILES.EVENTS),
      ...descendants.map((entry) =>
        path.join(entry, TIMELINE_STORAGE_FILES.MANIFEST)
      ),
    ];
    const stamp = JSON.stringify([
      await Promise.all(
        files.map(async (file) => {
          try {
            const stat = await fs.stat(file);
            return [file, stat.dev, stat.ino, stat.mtimeMs, stat.size];
          } catch {
            return [file];
          }
        })
      ),
      settlement,
      stepId,
      pass,
      wrapperName,
      attemptsTruncated,
    ]);
    const cached = this.cache.get(dir);
    if (cached?.stamp === stamp) return cached.row;
    try {
      const working = JSON.parse(
        await fs.readFile(files[0], "utf8")
      ) as WorkingFile;
      const manifest = JSON.parse(
        await fs.readFile(files[1], "utf8")
      ) as WorkflowRunManifest;
      const totals = [manifest.tokenTotals];
      for (const file of files.slice(3)) {
        try {
          totals.push(
            (JSON.parse(await fs.readFile(file, "utf8")) as WorkflowRunManifest)
              .tokenTotals
          );
        } catch {
          /* child may be launching */
        }
      }
      const index = working._runtime?.currentIndex ?? 0;
      const steps = working.steps ?? [];
      const current = steps[index];
      const changeCount = await this.readChanges(files[2]);
      const active =
        manifest.executionState !== EXECUTION_STATES.COMPLETED &&
        manifest.executionState !== EXECUTION_STATES.ERROR &&
        manifest.executionState !== EXECUTION_STATES.STOPPED &&
        manifest.executionState !== EXECUTION_STATES.IDLE;
      const row: ChildRunRowData = {
        attemptsTruncated,
        child,
        stepId,
        ...(pass === undefined ? {} : { pass }),
        name: working.name || wrapperName || stepId,
        executionState: manifest.executionState,
        stepsRun: Math.min(index + (active && current ? 1 : 0), steps.length),
        stepCount: steps.length,
        ...(active && current
          ? {
              currentStep: {
                label: current.name || formatStepTargetLabel(false, index),
                status: current._runtime?.terminalStatus ?? STEP_STATUS.RUNNING,
              },
            }
          : {}),
        startedAt: manifest.startedAt,
        completedAt: manifest.completedAt,
        activeExecutionMs: manifest.activeExecutionMs,
        tokenTotals: sumWorkflowTokenTotals(totals),
        summaryLine: settlement?.summaryLine,
        failureMessage: settlement?.outcome.failureMessage,
        worktree: settlement?.worktree,
        descendantCount: descendants.length,
        changeCount,
      };
      if (generation === this.generation) this.cache.set(dir, { stamp, row });
      return row;
    } catch {
      return undefined;
    }
  }

  private async readChanges(
    file: string
  ): Promise<ChildRunRowData["changeCount"]> {
    return this.serialize(file, async () => {
      const generation = this.generation;
      const cached = this.changeCache.get(file);
      try {
        return await this.withTimeline(
          file,
          cached?.cursor,
          async (cursor, reset, handle, size) => {
            const changed = reset
              ? new Set<string>()
              : new Set(cached?.changed);
            const undone = reset ? new Set<string>() : new Set(cached?.undone);
            cursor.tail = await scanTimelineLines(
              handle,
              cursor.offset,
              size,
              cursor.tail,
              CHANGE_BYTES,
              (line) => {
                try {
                  const event = JSON.parse(line);
                  if (
                    event.eventType ===
                    TIMELINE_EVENT_TYPES.WORKSPACE_SNAPSHOT_CAPTURED
                  ) {
                    for (const change of event.payload.workspaceSnapshot
                      .changedFiles ?? [])
                      if (typeof change.path === "string")
                        changed.add(change.path);
                  } else if (
                    event.eventType === TIMELINE_EVENT_TYPES.UNDO_APPLIED ||
                    event.eventType === TIMELINE_EVENT_TYPES.REDO_APPLIED
                  ) {
                    for (const filePath of event.payload.undoRecord
                      .restoredFiles ?? []) {
                      if (event.eventType === TIMELINE_EVENT_TYPES.UNDO_APPLIED)
                        undone.add(filePath);
                      else undone.delete(filePath);
                    }
                  }
                } catch {
                  /* tolerate malformed timeline lines */
                }
              }
            );
            cursor.offset = size;
            if (generation === this.generation)
              this.changeCache.set(file, { cursor, changed, undone });
            return {
              total: changed.size,
              undone: [...undone].filter((item) => changed.has(item)).length,
            };
          }
        );
      } catch (error) {
        if (!hasErrnoCode(error, "ENOENT"))
          Log.warn(
            `[ChildRunRowReader] Could not read changes: ${getErrorMessage(error)}`
          );
        this.changeCache.delete(file);
        return undefined;
      }
    });
  }
}
