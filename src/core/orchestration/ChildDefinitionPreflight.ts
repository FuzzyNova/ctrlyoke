import type { RunAddress, ChildRunAddress } from "../../types/SubWorkflowTypes";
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
import { ChildRunStore } from "./ChildRunStore";
import { WorkflowLineageRepository } from "./WorkflowLineageRepository";

export interface RootDefinitionRefusals {
  readonly pending: string;
  readonly missing: string;
  readonly untrusted: string;
}

/** Verified root read; callers hold the descriptor and root run-file locks. */
export async function readRootDefinitionForChildWrite(
  stateRoot: string,
  root: RunAddress,
  repository: WorkflowLineageRepository,
  messages: RootDefinitionRefusals
) {
  const descriptor = await repository.readDescriptor(
    stateRoot,
    root.workflowKey
  );
  if (descriptor.pendingEdit) throw new Error(messages.pending);
  const rootPath = WorkflowPaths.runAddressFilePath(stateRoot, root);
  const verified = await verifyRunDefinitionFile(rootPath);
  if (!verified) throw new Error(messages.missing);
  if (isUntrustedRunDefinition(verified.verdict))
    throw new Error(messages.untrusted);
  const rootFile = verified.workingFile;
  if (isNewerRunFile(rootFile))
    refuseNewerSchema(
      PERSISTED_STORES.RUN_FILE,
      rootFile._runtime?.schemaVersion as number,
      rootPath
    );
  return { descriptor, rootFile };
}

export interface JoinedChainRefusals {
  readonly selfContained: string;
  readonly rejected: (reason: string) => string;
  readonly missingLaunch: string;
}

/** Read joined launch claims without taking runtime locks. */
export async function readJoinedLaunches(
  stateRoot: string,
  address: ChildRunAddress,
  messages: JoinedChainRefusals
) {
  const chain = await ChildRunStore.readLaunchChain(stateRoot, address);
  if (chain.levels.some((level) => !level.claimsJoined))
    throw new Error(messages.selfContained);
  const rejected = chain.levels.find((level) => level.rejection);
  if (rejected?.rejection)
    throw new Error(messages.rejected(rejected.rejection));
  return chain.levels.map((level) => {
    if (!level.launch) throw new Error(messages.missingLaunch);
    return level.launch;
  });
}
