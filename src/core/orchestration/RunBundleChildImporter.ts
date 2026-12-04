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
import { childRunRelativeDir } from "../../utils/ChildRunAddress";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { WorkingFileManager } from "../WorkingFileManager";
import { writeChildRunStateFile } from "./ChildRunStateFile";
import type { ChildRunState } from "../../types/SubWorkflowTypes";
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
  stagingRunDir: string;
  rootRunId: number;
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
  const { header } = input;
  if (!header.children.length) return 0;
  const recorder = new TimelineRecorder();

  for (const child of header.children) {
    await importChild(input, child, input.rootRunId, recorder);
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
  const dir = path.join(input.stagingRunDir, childRunRelativeDir(child.path));
  const runFilePath = WorkflowPaths.runAddressFilePath(
    input.workspaceRoot,
    address
  );
  // A joined child restores its `run.json` and no definition: that is the
  // imported root's wrapper (design §3.7). It still anchors its launch context
  // at its final path, vouching for `definitionInputs`, over an empty
  // definition: there is no file of its own to verify.
  const joinedState = child.state
    ? normalizeChildState(child.state)
    : undefined;
  const runFile: WorkingFile = joinedState
    ? { steps: [], startedAt: joinedState.startedAt, definitionRevision: 1 }
    : normalizeChildRunFile(child.runFile!);
  const state =
    (joinedState ? joinedState.runtime : runFile._runtime)?.executionState ??
    EXECUTION_STATES.STOPPED;
  const { launchContext } = child.runManifest;

  await writeAnchoredRunDefinition(
    runFilePath,
    runFile,
    async () => {
      await fs.promises.mkdir(dir, { recursive: true });
      if (joinedState) {
        await writeChildRunStateFile(
          path.join(dir, WorkflowPaths.CHILD_RUN_STATE_FILE_NAME),
          joinedState
        );
      } else {
        await WorkingFileManager.writeWorkingFileAtomic(
          path.join(dir, WorkflowPaths.WORKING_FILE_NAME),
          runFile
        );
      }
      const manifestPath = await recorder.initializeRunAt(
        dir,
        input.root.workflowKey,
        rootRunId,
        child.runManifest.startedAt,
        state,
        child.runManifest.definitionRevision ?? 1,
        child.runManifest.initialDefinition,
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

/** A joined child's imported state, settled as {@link normalizeChildRunFile} settles a file. */
function normalizeChildState(state: ChildRunState): ChildRunState {
  const runtime = { ...state.runtime } as ChildRunState["runtime"];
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
  return { ...state, runtime };
}

/** An imported child is settled and never resumes a worktree it did not create. */
function normalizeChildRunFile(file: WorkingFile): WorkingFile {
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
