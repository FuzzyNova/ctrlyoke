import * as fs from "fs/promises";
import * as path from "path";
import type {
  RunRef,
  WorkflowKey,
  WorkflowTokenTotals,
} from "../../../../types/CtrlYokeTypes";
import { sumWorkflowTokenTotals } from "../../../orchestration/WorkflowTokenTotalsReducer";
import {
  TIMELINE_STORAGE_FILES,
  type WorkflowRunManifest,
} from "../../../../types/WorkflowTimelineTypes";
import { isRecord } from "../../../../utils/JsonTypeGuards";
import { listChildRunDirs, runDir } from "../../../../utils/WorkflowPaths";

/**
 * Every child run manifest under a root run, at any depth. A child whose
 * manifest is unreadable (not written yet, or being replaced) is skipped.
 * Single source for the usage folds that count a run tree as its root run
 * (lifetime usage, workspace stats, the observed-harness feed).
 */
export async function* readRunTreeChildManifests(
  workspaceRoot: string,
  workflowKey: WorkflowKey,
  runRef: RunRef
): AsyncGenerator<WorkflowRunManifest> {
  for await (const child of listChildRunDirs(
    runDir(workspaceRoot, workflowKey, runRef)
  )) {
    try {
      const manifest: unknown = JSON.parse(
        await fs.readFile(
          path.join(child.dir, TIMELINE_STORAGE_FILES.MANIFEST),
          "utf8"
        )
      );
      if (isRecord(manifest)) yield manifest as unknown as WorkflowRunManifest;
    } catch {
      continue;
    }
  }
}

/**
 * The observed-harness view of a run tree: the root manifest's token totals
 * summed with every descendant's, stamped with the latest `lastUpdatedAt` in
 * the tree so the store's newer-wins guard never rejects a re-feed.
 */
export async function observedTotalsFromRunTree(
  workspaceRoot: string,
  workflowKey: WorkflowKey,
  runRef: RunRef,
  rootManifest: WorkflowRunManifest
): Promise<{
  tokenTotals: WorkflowTokenTotals | undefined;
  updatedAt: number;
}> {
  const parts = [rootManifest.tokenTotals];
  let updatedAt = rootManifest.lastUpdatedAt;
  for await (const child of readRunTreeChildManifests(
    workspaceRoot,
    workflowKey,
    runRef
  )) {
    parts.push(child.tokenTotals);
    if (typeof child.lastUpdatedAt === "number")
      updatedAt = Math.max(updatedAt, child.lastUpdatedAt);
  }
  return { tokenTotals: sumWorkflowTokenTotals(parts), updatedAt };
}
