import { isDeepStrictEqual } from "util";
import type { PromptFile } from "../types/CtrlYokeTypes";
import { PROMPT_PROPERTIES } from "../types/DashboardConstants";
import {
  SUB_WORKFLOW_SOURCE_KINDS,
  type SubWorkflowSourceKind,
} from "../types/SubWorkflowTypes";

/**
 * Root keys a running queue never takes from a disk definition. Steps,
 * groups and the final step have their own merge, `_runtime` and the revision
 * counters belong to the queue, `worktree` is fixed once the run's checkout
 * exists, and `name` is the run's identity. Everything else on the root is a
 * workflow setting that the next dispatch reads live.
 */
export const ROOT_KEYS_NOT_ADOPTED_DURING_EXECUTION: ReadonlySet<string> =
  new Set([
    "steps",
    "parallelGroups",
    "finalStep",
    "_runtime",
    "definitionRevision",
    "startedAt",
    "schemaVersion",
    "outerTemplate",
    "worktree",
    "name",
  ]);

/**
 * Root keys an already-started child run never changes: what a running
 * top-level run locks, plus a file child's `trustedExternalRoots` (trust
 * approvals are keyed by the file's identity). The settings transaction
 * refuses edits to them, and a running child's queue never adopts them.
 */
export function lockedStartedChildRootKeys(
  kind: SubWorkflowSourceKind
): ReadonlySet<string> {
  return kind === SUB_WORKFLOW_SOURCE_KINDS.FILE
    ? new Set([
        ...ROOT_KEYS_NOT_ADOPTED_DURING_EXECUTION,
        PROMPT_PROPERTIES.TRUSTED_EXTERNAL_ROOTS,
      ])
    : ROOT_KEYS_NOT_ADOPTED_DURING_EXECUTION;
}

/**
 * The definition `memory` becomes once it adopts `disk`'s root settings keys,
 * and the keys that changed. A key absent from disk is removed. Returns
 * `memory` itself, unchanged, when no adoptable key differs. `locked` names
 * the keys never adopted (a joined child passes its own).
 */
export function adoptDiskRootKeys(
  memory: PromptFile,
  diskDefinition: object,
  locked: ReadonlySet<string> = ROOT_KEYS_NOT_ADOPTED_DURING_EXECUTION
): { definition: PromptFile; changedKeys: string[] } {
  const disk = diskDefinition as Record<string, unknown>;
  const next: Record<string, unknown> = { ...memory };
  const changedKeys: string[] = [];
  const adoptable = (key: string) => !locked.has(key);

  for (const key of Object.keys(disk).filter(adoptable)) {
    if (disk[key] === undefined) continue;
    if (!isDeepStrictEqual(next[key], disk[key])) {
      next[key] = disk[key];
      changedKeys.push(key);
    }
  }
  for (const key of Object.keys(next).filter(adoptable)) {
    if (disk[key] === undefined && next[key] !== undefined) {
      delete next[key];
      changedKeys.push(key);
    }
  }
  if (changedKeys.length === 0) return { definition: memory, changedKeys };
  return { definition: next as PromptFile, changedKeys: changedKeys.sort() };
}
