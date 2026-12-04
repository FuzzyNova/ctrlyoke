import { isDeepStrictEqual } from "util";
import { Log } from "../../utils/Log";
import type {
  SubWorkflowStep,
  ResolvedWorkflowSnapshot,
  WorkingFile,
} from "../../types/CtrlYokeTypes";
import { STEP_KEY_FORMAT, STEP_TYPES } from "../../types/DashboardConstants";
import {
  isChildRunAddress,
  type RunAddress,
} from "../../types/SubWorkflowTypes";
import { withFileLock } from "../../utils/FileLockUtils";
import {
  findInlinePathStep,
  findAuthoredInlinePathStep,
  wrapperBodyOf,
} from "../InlineProjection";
import {
  readRootDefinitionForChildWrite,
  readJoinedLaunches,
} from "./ChildDefinitionPreflight";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { ChildDefinitionTransaction } from "./ChildDefinitionTransaction";
import { ChildRunStore, rebuildChildChain } from "./ChildRunStore";
import { writeRunFileAtomic } from "./RunFileWriter";
import { WorkflowLineageRepository } from "./WorkflowLineageRepository";

/** Warn about flush cost without limiting the recorded definition. */
export const CHILD_SNAPSHOT_WARNING_BYTES = 256 * 1024;

export interface ChildSnapshotEntry {
  readonly selector: { readonly stepId: string } | { readonly finalStep: true };
  readonly workflowRef: string;
  readonly snapshot: ResolvedWorkflowSnapshot;
}

/** Per-wrapper admission result; shared storage failures still reject the batch. */
export type ChildSnapshotOutcome =
  | { readonly ok: true; readonly snapshot: ResolvedWorkflowSnapshot }
  | { readonly ok: false; readonly failureMessage: string };

/** Follow shared projection navigation while retaining the stored authored nodes. */
function snapshotWrapperAt(
  root: WorkingFile,
  path: readonly string[]
): SubWorkflowStep | undefined {
  let step = findInlinePathStep(root, path[0]);
  for (const segment of path.slice(1)) {
    const body = wrapperBodyOf(step);
    if (!body)
      throw new Error("Cannot record snapshot: parent definition is missing");
    step = findAuthoredInlinePathStep(body.body, segment);
  }
  return step?.type === STEP_TYPES.WORKFLOW ? step : undefined;
}

/** Refuse any change except adding snapshots at the named wrapper paths. */
export function assertOnlySnapshotsAdded(
  before: WorkingFile,
  after: WorkingFile,
  paths: readonly (readonly string[])[]
): void {
  const restored = structuredClone(after);
  for (const path of paths) {
    const wrapper = snapshotWrapperAt(restored, path);
    const old = snapshotWrapperAt(before, path);
    if (
      !wrapper ||
      !old ||
      old.resolvedWorkflow !== undefined ||
      wrapper.resolvedWorkflow === undefined
    )
      throw new Error("Cannot record snapshot: invalid snapshot change");
    if ("resolvedWorkflow" in old) wrapper.resolvedWorkflow = undefined;
    else delete wrapper.resolvedWorkflow;
  }
  if (!isDeepStrictEqual(before, restored))
    throw new Error("Cannot record snapshot: change reaches outside snapshots");
}

/** The inline path of the wrappers a launching `parent` holds (empty for a root run). */
async function parentWrapperPath(
  stateRoot: string,
  parent: RunAddress,
  rootFile: WorkingFile
): Promise<string[]> {
  if (!isChildRunAddress(parent)) return [];
  const refusal =
    "Cannot record snapshot: parent launch chain is not trusted and joined";
  const launches = await readJoinedLaunches(stateRoot, parent, {
    selfContained: refusal,
    rejected: () => refusal,
    missingLaunch: refusal,
  });
  const levels = rebuildChildChain(rootFile, parent, launches);
  if (!levels)
    throw new Error("Cannot record snapshot: parent wrapper is missing");
  return levels.map((level) => level.pathSegment);
}

/**
 * What a launch needs of a parent's recorded snapshots. The production
 * implementation is {@link childSnapshotAccess}; a host that has no run files
 * (a unit test's in-memory queue) supplies its own.
 */
export interface ChildSnapshotAccess {
  /**
   * The snapshot the root run file holds on `parent`'s wrapper, or undefined
   * when it has none or no longer names `workflowRef`. Reads disk, never the
   * dispatching queue's memory, which can lag another launch's record.
   */
  read(
    stateRoot: string,
    parent: RunAddress,
    selector: ChildSnapshotEntry["selector"],
    workflowRef: string
  ): Promise<ResolvedWorkflowSnapshot | undefined>;
  record(
    stateRoot: string,
    parent: RunAddress,
    entries: readonly ChildSnapshotEntry[]
  ): Promise<ChildSnapshotOutcome[]>;
}

export class ChildSnapshotRecorder {
  /** See {@link ChildSnapshotAccess.read}; takes no lock (writes are atomic). */
  static async read(
    stateRoot: string,
    parent: RunAddress,
    selector: ChildSnapshotEntry["selector"],
    workflowRef: string
  ): Promise<ResolvedWorkflowSnapshot | undefined> {
    const root: RunAddress = {
      workflowKey: parent.workflowKey,
      runRef: parent.runRef,
    };
    const { workingFile, untrusted } = await ChildRunStore.readRoot(
      stateRoot,
      root
    );
    if (untrusted)
      throw new Error(
        "Cannot read snapshot: root run definition changed outside ctrlyoke"
      );
    const path = await parentWrapperPath(stateRoot, parent, workingFile);
    const segment =
      "stepId" in selector ? selector.stepId : STEP_KEY_FORMAT.FINAL_STEP;
    const wrapper = snapshotWrapperAt(workingFile, [...path, segment]);
    return wrapper?.workflow === workflowRef
      ? wrapper.resolvedWorkflow
      : undefined;
  }

  static async record(
    stateRoot: string,
    parent: RunAddress,
    entries: readonly ChildSnapshotEntry[],
    options: { readonly lineageRepository?: WorkflowLineageRepository } = {}
  ): Promise<ChildSnapshotOutcome[]> {
    const root: RunAddress = {
      workflowKey: parent.workflowKey,
      runRef: parent.runRef,
    };
    const rootPath = WorkflowPaths.runAddressFilePath(stateRoot, root);
    const operation = async () => {
      const { rootFile: before } = await readRootDefinitionForChildWrite(
        stateRoot,
        root,
        options.lineageRepository ?? new WorkflowLineageRepository(),
        {
          pending:
            "Cannot record snapshot while this workflow has a draft or pending continuation",
          missing: "Cannot record snapshot: parent run is missing",
          untrusted:
            "Cannot record snapshot: root run definition changed outside ctrlyoke",
        }
      );
      let path: string[] = [];
      if (isChildRunAddress(parent)) {
        path = await parentWrapperPath(stateRoot, parent, before);
      }
      const after = structuredClone(before);
      const added: string[][] = [];
      const snapshots = entries.map((entry): ChildSnapshotOutcome => {
        const segment =
          "stepId" in entry.selector
            ? entry.selector.stepId
            : STEP_KEY_FORMAT.FINAL_STEP;
        const wrapper = snapshotWrapperAt(after, [...path, segment]);
        if (
          !wrapper ||
          wrapper.type !== STEP_TYPES.WORKFLOW ||
          wrapper.workflow !== entry.workflowRef
        )
          return {
            ok: false,
            failureMessage:
              "Cannot record snapshot: the step changed since it was dispatched",
          };
        if (wrapper.resolvedWorkflow !== undefined)
          return { ok: true, snapshot: wrapper.resolvedWorkflow };
        const bytes = Buffer.byteLength(JSON.stringify(entry.snapshot), "utf8");
        if (bytes > CHILD_SNAPSHOT_WARNING_BYTES)
          Log.warn(
            `[ChildSnapshotRecorder] Snapshot ${entry.snapshot.sourcePath} is ${bytes} bytes (above ${CHILD_SNAPSHOT_WARNING_BYTES}); large snapshots increase run-file flush cost`
          );
        wrapper.resolvedWorkflow = structuredClone(entry.snapshot);
        added.push([...path, segment]);
        return { ok: true, snapshot: wrapper.resolvedWorkflow };
      });
      if (added.length) {
        assertOnlySnapshotsAdded(before, after, added);
        after.definitionRevision = (before.definitionRevision ?? 1) + 1;
        await writeRunFileAtomic(rootPath, after);
      }
      return { snapshots, changed: added.length > 0 };
    };
    const result = await withFileLock(
      WorkflowPaths.descriptorPath(stateRoot, parent.workflowKey),
      () => withFileLock(rootPath, operation)
    );
    if (result.changed)
      await ChildDefinitionTransaction.notifyCommit({
        stateRoot,
        address: parent,
        root,
      });
    return result.snapshots;
  }
}

/** The production {@link ChildSnapshotAccess}: the root run file. */
export const childSnapshotAccess: ChildSnapshotAccess = {
  read: (stateRoot, parent, selector, workflowRef) =>
    ChildSnapshotRecorder.read(stateRoot, parent, selector, workflowRef),
  record: (stateRoot, parent, entries) =>
    ChildSnapshotRecorder.record(stateRoot, parent, entries),
};
