import * as fs from "fs";
import * as path from "path";
import type {
  RunRef,
  WorkflowKey,
  WorkingFile,
} from "../../types/CtrlYokeTypes";
import {
  ACTIVE_EXECUTION_STATES,
  EXECUTION_STATES,
} from "../../types/DashboardConstants";
import type { RunBundleEvent } from "../../types/RunBundleTypes";
import {
  TIMELINE_STORAGE_FILES,
  type WorkflowTimelineEventDraft,
} from "../../types/WorkflowTimelineTypes";
import {
  launchContextHashFor,
  writeAnchoredRunDefinition,
} from "../../utils/RunDefinitionAnchor";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { WorkingFileManager } from "../WorkingFileManager";
import {
  streamRunBundleChildEvents,
  type ReadRunBundleOptions,
  type RunBundleChildHeader,
  type RunBundleHeader,
} from "./RunBundleReader";
import { TimelineRecorder } from "./TimelineRecorder";

/** Events are appended in batches, like the root import. */
const EVENT_BATCH_SIZE = 250;

/** Manifest fields the exporter carried over verbatim from the source child. */
const RESTORED_MANIFEST_FIELDS = [
  "completedAt",
  "activeExecutionMs",
  "stopReason",
  "definitionRevision",
  "initialDefinition",
  "stepCount",
  "lastUpdatedAt",
  "tokenTotals",
] as const;

export interface BundleChildImportInput {
  workspaceRoot: string;
  header: RunBundleHeader;
  /** The imported run the children belong to. */
  root: { workflowKey: WorkflowKey; runRef: RunRef };
  /** Where imported outputs record their working directory. */
  executionRoot: string;
  options?: ReadRunBundleOptions;
}

/**
 * Restores a bundle's `children/` tree under the imported run. Each child is
 * written through the definition anchor at its final path, so its run file is
 * trusted exactly like the root's (the importing ctrlyoke wrote both). A child
 * carries no run identity of its own: its manifest names the root key and the
 * root's `runId`, and ancestry is the path.
 */
export async function importBundleChildren(
  input: BundleChildImportInput
): Promise<number> {
  const { header, root } = input;
  if (!header.children.length) return 0;
  const recorder = new TimelineRecorder();
  const rootManifest = await recorder.readManifest(
    WorkflowPaths.manifestPath(
      input.workspaceRoot,
      root.workflowKey,
      root.runRef
    )
  );
  for (const child of header.children) {
    await importChild(input, child, rootManifest.runId, recorder);
  }
  return header.children.length;
}

async function importChild(
  input: BundleChildImportInput,
  child: RunBundleChildHeader,
  rootRunId: number,
  recorder: TimelineRecorder
): Promise<void> {
  const address = WorkflowPaths.childAddressOf(input.root, child.path);
  const dir = WorkflowPaths.runAddressDir(input.workspaceRoot, address);
  const runFilePath = WorkflowPaths.runAddressFilePath(
    input.workspaceRoot,
    address
  );
  const runFile = normalizeChildRunFile(child.runFile);
  const state = runFile._runtime?.executionState ?? EXECUTION_STATES.STOPPED;
  const { launchContext } = child.runManifest;

  await writeAnchoredRunDefinition(
    runFilePath,
    runFile,
    async () => {
      await fs.promises.mkdir(dir, { recursive: true });
      await WorkingFileManager.writeWorkingFileAtomic(runFilePath, runFile);
      const manifestPath = await recorder.initializeRunAt(
        dir,
        input.root.workflowKey,
        rootRunId,
        child.runManifest.startedAt,
        state,
        child.runManifest.definitionRevision ?? 1,
        child.runManifest.initialDefinition,
        undefined,
        launchContext
      );
      let batch: WorkflowTimelineEventDraft[] = [];
      for await (const event of streamRunBundleChildEvents(
        input.header,
        child,
        input.options
      )) {
        batch.push(toDraft(event, input.executionRoot));
        if (batch.length === EVENT_BATCH_SIZE) {
          await recorder.appendEvents(manifestPath, batch);
          batch = [];
        }
      }
      await recorder.appendEvents(manifestPath, batch);
      await recorder.updateManifest(manifestPath, (manifest) => ({
        ...manifest,
        ...Object.fromEntries(
          RESTORED_MANIFEST_FIELDS.flatMap((field) =>
            child.runManifest[field] === undefined
              ? []
              : [[field, child.runManifest[field]]]
          )
        ),
        executionState: state,
      }));
      if (child.liveUsage) {
        await fs.promises.writeFile(
          path.join(dir, TIMELINE_STORAGE_FILES.LIVE_USAGE),
          `${JSON.stringify(child.liveUsage, null, 2)}\n`,
          "utf8"
        );
      }
    },
    {
      overwriteChangedDefinition: true,
      launchContextHash: launchContextHashFor(launchContext),
    }
  );
}

/** An imported child is settled and never resumes a worktree it did not create. */
function normalizeChildRunFile(source: Record<string, unknown>): WorkingFile {
  const file = source as unknown as WorkingFile;
  const runtime = { ...(file._runtime ?? {}) } as NonNullable<
    WorkingFile["_runtime"]
  >;
  delete runtime.worktree;
  delete runtime.stopReason;
  delete runtime.worktreeNotice;
  delete runtime.pendingRewind;
  if (
    !runtime.executionState ||
    ACTIVE_EXECUTION_STATES.has(runtime.executionState)
  ) {
    runtime.executionState = EXECUTION_STATES.STOPPED;
  }
  return { ...file, _runtime: runtime };
}

function toDraft(
  event: RunBundleEvent,
  executionRoot: string
): WorkflowTimelineEventDraft {
  const { sequence: _sequence, ...draft } = event as RunBundleEvent & {
    sequence?: number;
  };
  return rewriteWorkingDirectories(
    draft,
    executionRoot
  ) as WorkflowTimelineEventDraft;
}

/** Imported outputs record the importing checkout, never the bundle's (§5.5). */
export function rewriteWorkingDirectories(
  value: unknown,
  executionRoot: string
): unknown {
  if (Array.isArray(value))
    return value.map((item) => rewriteWorkingDirectories(item, executionRoot));
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => [
      key,
      key === "workingDirectory"
        ? executionRoot
        : rewriteWorkingDirectories(child, executionRoot),
    ])
  );
}
