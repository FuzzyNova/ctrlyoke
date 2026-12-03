import * as fs from "fs/promises";
import { createReadStream } from "fs";
import { createInterface } from "readline";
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
import { sumWorkflowTokenTotals } from "./WorkflowTokenTotalsReducer";

const MAX_ATTEMPTS_PER_SEGMENT = 50;

type Settlement = { eventType: string; payload: SubWorkflowOutput };

/** Reads child rows without replaying child output. File stamps include descendants. */
export class ChildRunRowReader {
  private readonly cache = new Map<
    string,
    { stamp: string; row: ChildRunRowData }
  >();

  private readonly settlementCache = new Map<
    string,
    { stamp: string; values: Map<string, SubWorkflowOutput> }
  >();

  async read(
    stateRoot: string,
    run: RunAddress,
    parent: WorkingFile
  ): Promise<ChildRunRowData[]> {
    const dir = WorkflowPaths.runAddressDir(stateRoot, run);
    const settlements = await this.readSettlements(dir);
    const direct = new Map<string, { attempt: number; dir: string }[]>();
    try {
      const childrenDir = WorkflowPaths.childRunsDir(dir);
      for (const entry of await fs.readdir(childrenDir, {
        withFileTypes: true,
      })) {
        if (!entry.isDirectory() || !parseChildRunSegment(entry.name)) continue;
        const attempts = await WorkflowPaths.listChildAttempts(dir, entry.name);
        direct.set(
          entry.name,
          attempts.slice(-MAX_ATTEMPTS_PER_SEGMENT).map((attempt) => ({
            attempt,
            dir: path.join(childrenDir, entry.name, String(attempt)),
          }))
        );
      }
    } catch {
      /* no children have been published */
    }
    const rows: ChildRunRowData[] = [];
    for (const [segment, attempts] of direct) {
      attempts.sort((a, b) => b.attempt - a.attempt);
      for (const attempt of attempts.slice(0, MAX_ATTEMPTS_PER_SEGMENT)) {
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
        const settlement = settlements.get(`${segment}#${attempt.attempt}`);
        const row = await this.readAttempt(
          attempt.dir,
          { segment, attempt: attempt.attempt },
          stepId,
          parsed?.pass,
          step?.name,
          settlement
        );
        if (row) rows.push(row);
      }
    }
    return rows;
  }

  private async readSettlements(
    dir: string
  ): Promise<Map<string, SubWorkflowOutput>> {
    const file = path.join(dir, TIMELINE_STORAGE_FILES.EVENTS);
    let stamp: string;
    try {
      const stat = await fs.stat(file);
      stamp = `${stat.mtimeMs}:${stat.size}`;
    } catch {
      return new Map();
    }
    const cached = this.settlementCache.get(file);
    if (cached?.stamp === stamp) return cached.values;
    const settlements = new Map<string, SubWorkflowOutput>();
    try {
      const events = await fs.readFile(file, "utf8");
      for (const line of events.split("\n")) {
        if (!line.includes(TIMELINE_EVENT_TYPES.SUB_WORKFLOW_SETTLED)) continue;
        try {
          const event = JSON.parse(line) as Settlement;
          if (
            event.eventType === TIMELINE_EVENT_TYPES.SUB_WORKFLOW_SETTLED &&
            event.payload?.child
          ) {
            const { segment, attempt } = event.payload.child;
            settlements.set(`${segment}#${attempt}`, event.payload);
          }
        } catch {
          /* tolerate an incomplete timeline line */
        }
      }
    } catch {
      /* a new run need not have a timeline yet */
    }
    this.settlementCache.set(file, { stamp, values: settlements });
    return settlements;
  }

  private async readAttempt(
    dir: string,
    child: ChildRunRowData["child"],
    stepId: string,
    pass: number | undefined,
    wrapperName: string | undefined,
    settlement: SubWorkflowOutput | undefined
  ): Promise<ChildRunRowData | undefined> {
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
            return [file, stat.mtimeMs, stat.size];
          } catch {
            return [file];
          }
        })
      ),
      settlement,
      stepId,
      pass,
      wrapperName,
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
      const row: ChildRunRowData = {
        child,
        stepId,
        ...(pass === undefined ? {} : { pass }),
        name: working.name || wrapperName || stepId,
        executionState: manifest.executionState,
        stepsRun: Math.min(
          index +
            (manifest.executionState === EXECUTION_STATES.RUNNING && current
              ? 1
              : 0),
          steps.length
        ),
        stepCount: steps.length,
        ...(manifest.executionState === EXECUTION_STATES.RUNNING && current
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
      this.cache.set(dir, { stamp, row });
      return row;
    } catch {
      return undefined;
    }
  }

  private async readChanges(
    file: string
  ): Promise<ChildRunRowData["changeCount"]> {
    const changed = new Set<string>();
    const undone = new Set<string>();
    try {
      const lines = createInterface({
        input: createReadStream(file),
        crlfDelay: Infinity,
      });
      for await (const line of lines) {
        if (
          !line.includes(TIMELINE_EVENT_TYPES.WORKSPACE_SNAPSHOT_CAPTURED) &&
          !line.includes(TIMELINE_EVENT_TYPES.UNDO_APPLIED) &&
          !line.includes(TIMELINE_EVENT_TYPES.REDO_APPLIED)
        )
          continue;
        try {
          const event = JSON.parse(line);
          if (
            event.eventType === TIMELINE_EVENT_TYPES.WORKSPACE_SNAPSHOT_CAPTURED
          ) {
            for (const change of event.payload.workspaceSnapshot.changedFiles ??
              [])
              if (typeof change.path === "string") changed.add(change.path);
          } else if (
            event.eventType === TIMELINE_EVENT_TYPES.UNDO_APPLIED ||
            event.eventType === TIMELINE_EVENT_TYPES.REDO_APPLIED
          ) {
            for (const filePath of event.payload.undoRecord.restoredFiles ??
              []) {
              if (event.eventType === TIMELINE_EVENT_TYPES.UNDO_APPLIED)
                undone.add(filePath);
              else undone.delete(filePath);
            }
          }
        } catch {
          /* tolerate an incomplete timeline line */
        }
      }
    } catch {
      return undefined;
    }
    return {
      total: changed.size,
      undone: [...undone].filter((filePath) => changed.has(filePath)).length,
    };
  }
}
