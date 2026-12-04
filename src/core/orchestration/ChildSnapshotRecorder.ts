import { isDeepStrictEqual } from "util";
import type {
  ResolvedWorkflowSnapshot,
  WorkingFile,
} from "../../types/CtrlYokeTypes";
import { STEP_KEY_FORMAT, STEP_TYPES } from "../../types/DashboardConstants";
import {
  isChildRunAddress,
  type RunAddress,
} from "../../types/SubWorkflowTypes";
import { withFileLock } from "../../utils/FileLockUtils";
import { isRecord } from "../../utils/JsonTypeGuards";
import {
  isNewerRunFile,
  PERSISTED_STORES,
  refuseNewerSchema,
} from "../../utils/PersistedSchemaGuard";
import {
  isUntrustedRunDefinition,
  verifyRunDefinitionFile,
} from "../../utils/RunDefinitionAnchor";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { ChildDefinitionTransaction } from "./ChildDefinitionTransaction";
import { ChildRunStore, rebuildChildChain } from "./ChildRunStore";
import { writeRunFileAtomic } from "./RunFileWriter";
import { WorkflowLineageRepository } from "./WorkflowLineageRepository";

export interface ChildSnapshotEntry {
  readonly selector: { readonly stepId: string } | { readonly finalStep: true };
  readonly workflowRef: string;
  readonly snapshot: ResolvedWorkflowSnapshot;
}

type Node = Record<string, unknown>;

/** Find a step in either a flat run queue or an authored parallel queue. */
function stepAt(container: Node, segment: string): Node | undefined {
  if (segment === STEP_KEY_FORMAT.FINAL_STEP)
    return isRecord(container.finalStep) ? container.finalStep : undefined;
  if (!Array.isArray(container.steps)) return undefined;
  for (const item of container.steps) {
    if (!isRecord(item)) continue;
    const candidates = Array.isArray(item.parallel) ? item.parallel : [item];
    for (const candidate of candidates) {
      if (
        isRecord(candidate) &&
        isRecord(candidate._runtime) &&
        candidate._runtime.stepId === segment
      )
        return candidate;
    }
  }
  return undefined;
}

function containerAt(root: unknown, path: readonly string[]): Node {
  if (!isRecord(root)) throw new Error("Cannot record snapshot: invalid root");
  let container = root;
  for (const segment of path) {
    const wrapper = stepAt(container, segment);
    if (!wrapper || wrapper.type !== STEP_TYPES.WORKFLOW)
      throw new Error("Cannot record snapshot: parent wrapper is missing");
    const body =
      typeof wrapper.workflow === "string"
        ? isRecord(wrapper.resolvedWorkflow)
          ? wrapper.resolvedWorkflow.definition
          : undefined
        : wrapper.workflow;
    if (!isRecord(body))
      throw new Error("Cannot record snapshot: parent definition is missing");
    container = body;
  }
  return container;
}

/** Refuse any change except adding snapshots at the named wrapper paths. */
export function assertOnlySnapshotsAdded(
  before: WorkingFile,
  after: WorkingFile,
  paths: readonly (readonly string[])[]
): void {
  const restored = structuredClone(after);
  for (const path of paths) {
    const wrapper = stepAt(
      containerAt(restored, path.slice(0, -1)),
      path[path.length - 1]
    );
    const old = stepAt(
      containerAt(before, path.slice(0, -1)),
      path[path.length - 1]
    );
    if (
      !wrapper ||
      !old ||
      "resolvedWorkflow" in old ||
      !("resolvedWorkflow" in wrapper)
    )
      throw new Error("Cannot record snapshot: invalid snapshot change");
    delete wrapper.resolvedWorkflow;
  }
  if (!isDeepStrictEqual(before, restored))
    throw new Error("Cannot record snapshot: change reaches outside snapshots");
}

export class ChildSnapshotRecorder {
  static async record(
    stateRoot: string,
    parent: RunAddress,
    entries: readonly ChildSnapshotEntry[]
  ): Promise<ResolvedWorkflowSnapshot[]> {
    const root: RunAddress = {
      workflowKey: parent.workflowKey,
      runRef: parent.runRef,
    };
    const rootPath = WorkflowPaths.runAddressFilePath(stateRoot, root);
    const operation = async () => {
      const descriptor = await new WorkflowLineageRepository().readDescriptor(
        stateRoot,
        parent.workflowKey
      );
      if (descriptor.pendingEdit)
        throw new Error(
          "Cannot record snapshot while this workflow has a draft or pending continuation"
        );
      const verified = await verifyRunDefinitionFile(rootPath);
      if (!verified)
        throw new Error("Cannot record snapshot: parent run is missing");
      if (isUntrustedRunDefinition(verified.verdict))
        throw new Error(
          "Cannot record snapshot: root run definition changed outside ctrlyoke"
        );
      const before = verified.workingFile;
      if (isNewerRunFile(before))
        refuseNewerSchema(
          PERSISTED_STORES.RUN_FILE,
          before._runtime?.schemaVersion as number,
          rootPath
        );
      let path: string[] = [];
      if (isChildRunAddress(parent)) {
        const chain = await ChildRunStore.readLaunchChain(stateRoot, parent);
        if (
          chain.levels.some(
            (level) => !level.claimsJoined || level.rejection || !level.launch
          )
        )
          throw new Error(
            "Cannot record snapshot: parent launch chain is not trusted and joined"
          );
        const levels = rebuildChildChain(
          before,
          parent,
          chain.levels.map((level) => level.launch!)
        );
        if (!levels)
          throw new Error("Cannot record snapshot: parent wrapper is missing");
        path = levels.map((level) => level.pathSegment);
      }
      const after = structuredClone(before);
      const container = containerAt(after, path);
      const added: string[][] = [];
      const snapshots = entries.map((entry) => {
        const segment =
          "stepId" in entry.selector
            ? entry.selector.stepId
            : STEP_KEY_FORMAT.FINAL_STEP;
        const wrapper = stepAt(container, segment);
        if (
          !wrapper ||
          wrapper.type !== STEP_TYPES.WORKFLOW ||
          wrapper.workflow !== entry.workflowRef
        )
          throw new Error(
            "Cannot record snapshot: the step changed since it was dispatched"
          );
        if (wrapper.resolvedWorkflow !== undefined)
          return wrapper.resolvedWorkflow as ResolvedWorkflowSnapshot;
        wrapper.resolvedWorkflow = structuredClone(entry.snapshot);
        added.push([...path, segment]);
        return wrapper.resolvedWorkflow as ResolvedWorkflowSnapshot;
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
      () =>
        withFileLock(rootPath, () =>
          isChildRunAddress(parent)
            ? withFileLock(
                WorkflowPaths.childRunStatePath(stateRoot, parent),
                operation
              )
            : operation()
        )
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
