import type { WorkingFile } from "../../types/CtrlYokeTypes";
import type {
  ChildRunLaunchContext,
  RunAddress,
} from "../../types/SubWorkflowTypes";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { resolveWorkflowTrustSourcePath } from "../../utils/WorkflowTrustIdentity";
import { readRunLaunchContext } from "./RunLaunchContextReader";
import type { WorkflowLineageRepository } from "./WorkflowLineageRepository";

/** The authored file a run resolves references from, and its trust identity. */
export interface RunDefinitionSource {
  sourceDefinitionPath?: string;
  trustIdentityPath?: string;
}

/**
 * A run's own launch context wins over its lineage's latest file. A child run
 * never uses the descriptor, which describes its root.
 */
export function runDefinitionSourceOf(
  address: Partial<Pick<RunAddress, "child">>,
  launchContext: ChildRunLaunchContext | undefined,
  descriptor: { readonly originalFile?: string | null } | null | undefined
): RunDefinitionSource {
  if (launchContext) {
    return {
      sourceDefinitionPath: launchContext.sourceDefinitionPath,
      trustIdentityPath: launchContext.trustIdentityPath,
    };
  }
  return address.child
    ? {}
    : { sourceDefinitionPath: descriptor?.originalFile ?? undefined };
}

/**
 * The path a recorded run's folder approvals are keyed by, for a check made
 * before any instance loads the run. It matches the loaded run's
 * `WorkflowInstance.getWorkflowTrustSourcePath`.
 */
export async function readRunTrustSourcePath(
  stateRoot: string,
  address: RunAddress,
  definition: Pick<WorkingFile, "_runtime">,
  lineages: Pick<WorkflowLineageRepository, "tryReadDescriptor">
): Promise<string | undefined> {
  const descriptor = address.child
    ? undefined
    : await lineages.tryReadDescriptor(stateRoot, address.workflowKey);
  const launchContext = await readRunLaunchContext(stateRoot, address, {
    imported: Boolean(
      descriptor?.importedFrom ||
      (!address.child && definition._runtime?.importedFrom)
    ),
  });
  const source = runDefinitionSourceOf(address, launchContext, descriptor);
  return resolveWorkflowTrustSourcePath({
    workflowTrustSourcePath: source.trustIdentityPath,
    sourceDefinitionPath: source.sourceDefinitionPath,
    filePath: WorkflowPaths.runFilePath(
      stateRoot,
      address.workflowKey,
      address.runRef
    ),
  });
}
