import type { WorkflowTrustSource } from "../types/WorkflowContextTypes";
import { lineageDirOfWorkingFile } from "./WorkflowPaths";

/**
 * The path a workflow's `trustedExternalRoots` approvals are keyed by: an
 * explicit identity, else the authored file, else the loaded file. The single
 * source of this rule for everything that records, checks, or uses an approval.
 *
 * A workflow with no authored file is identified by its lineage folder. Its
 * loaded file is a working copy, and the draft and each run have their own.
 * Undefined means there is no identity.
 */
export function resolveWorkflowTrustSourcePath(
  source: WorkflowTrustSource
): string | undefined {
  const explicit = source.workflowTrustSourcePath;
  const authored = explicit === undefined && source.sourceDefinitionPath;
  if (authored) return authored;
  const candidate = explicit ?? source.filePath;
  if (!candidate || candidate.startsWith("<")) return undefined;
  return lineageDirOfWorkingFile(candidate) ?? candidate;
}
