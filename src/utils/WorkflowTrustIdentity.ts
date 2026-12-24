import type { WorkflowTrustSource } from "../types/WorkflowContextTypes";
import { lineageDirOfWorkingFile } from "./WorkflowPaths";

/**
 * The path a workflow's `trustedExternalRoots` approvals are keyed by: an
 * explicit identity, else the authored file, else the loaded file. The single
 * source of this rule for everything that records, checks, or uses an approval.
 *
 * A working copy in run storage stands for its lineage folder, since the draft
 * and each run have their own copy. That holds for all three facts, so a copy
 * run by its path (`ctrlyoke run <working copy>`) keeps one identity, and
 * resolving a result again returns it. Undefined means there is no identity.
 */
export function resolveWorkflowTrustSourcePath(
  source: WorkflowTrustSource
): string | undefined {
  const candidate =
    source.workflowTrustSourcePath ??
    (source.sourceDefinitionPath || source.filePath);
  if (!candidate || candidate.startsWith("<")) return undefined;
  return lineageDirOfWorkingFile(candidate) ?? candidate;
}
