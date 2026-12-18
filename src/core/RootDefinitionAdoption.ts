import { isDeepStrictEqual } from "util";
import type { PromptFile } from "../types/CtrlYokeTypes";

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
 * The definition `memory` becomes once it adopts `disk`'s root settings keys,
 * and the keys that changed. A key absent from disk is removed. Returns
 * `memory` itself, unchanged, when no adoptable key differs.
 */
export function adoptDiskRootKeys(
  memory: PromptFile,
  diskDefinition: object
): { definition: PromptFile; changedKeys: string[] } {
  const disk = diskDefinition as Record<string, unknown>;
  const next: Record<string, unknown> = { ...memory };
  const changedKeys: string[] = [];
  const adoptable = (key: string) =>
    !ROOT_KEYS_NOT_ADOPTED_DURING_EXECUTION.has(key);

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
