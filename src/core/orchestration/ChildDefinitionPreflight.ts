import type {
  WorkingFile,
  WorkflowLineageDescriptor,
} from "../../types/CtrlYokeTypes";
import type {
  RunAddress,
  ChildRunAddress,
  ChildRunLaunchContext,
} from "../../types/SubWorkflowTypes";
import {
  assertWritableSchema,
  PERSISTED_STORES,
} from "../../utils/PersistedSchemaGuard";
import {
  isUntrustedRunDefinition,
  verifyRunDefinitionFile,
} from "../../utils/RunDefinitionAnchor";
import { expandStepPresetReferences } from "../../types/StepPresetLinks";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { ChildRunStore } from "./ChildRunStore";
import { migrateRootUnderLock } from "./RunSettingsSnapshotMigrator";
import { WorkflowLineageRepository } from "./WorkflowLineageRepository";

export interface RootDefinitionRefusals {
  readonly pending: string;
  readonly missing: string;
  readonly untrusted: string;
}

/**
 * Verified root read; callers hold the descriptor and root run-file locks. A
 * root a v0.13.0 ctrlyoke started gets its settings snapshot written here
 * first (`migrateRootUnderLock`), so the child write that follows resolves,
 * and writes the root, with the snapshot every later read sees.
 */
export async function readRootDefinitionForChildWrite(
  stateRoot: string,
  root: RunAddress,
  repository: WorkflowLineageRepository,
  messages: RootDefinitionRefusals
): Promise<{ descriptor: WorkflowLineageDescriptor; rootFile: WorkingFile }> {
  const descriptor = await repository.readDescriptor(
    stateRoot,
    root.workflowKey
  );
  if (descriptor.pendingEdit) throw new Error(messages.pending);
  const rootPath = WorkflowPaths.runStatePath(stateRoot, root);
  const verified = await verifyRunDefinitionFile(rootPath);
  if (!verified) throw new Error(messages.missing);
  if (isUntrustedRunDefinition(verified.verdict))
    throw new Error(messages.untrusted);
  const rootFile = expandStepPresetReferences(verified.workingFile);
  assertWritableSchema(PERSISTED_STORES.RUN_FILE, rootFile._runtime, rootPath);
  return {
    descriptor,
    rootFile: await migrateRootUnderLock(stateRoot, root, rootFile),
  };
}

export interface JoinedChainRefusals {
  /** A launch record without the inputs needed to rebuild the child. */
  readonly missingInputs: string;
  readonly rejected: (reason: string) => string;
  readonly missingLaunch: string;
}

/** Read joined launch claims without taking runtime locks. */
export async function readJoinedLaunches(
  stateRoot: string,
  address: ChildRunAddress,
  messages: JoinedChainRefusals
): Promise<ChildRunLaunchContext[]> {
  const chain = await ChildRunStore.readLaunchChain(stateRoot, address);
  if (chain.levels.some((level) => !level.claimsJoined))
    throw new Error(messages.missingInputs);
  const rejected = chain.levels.find((level) => level.rejection);
  if (rejected?.rejection)
    throw new Error(messages.rejected(rejected.rejection));
  return chain.levels.map((level) => {
    if (!level.launch) throw new Error(messages.missingLaunch);
    return level.launch;
  });
}
