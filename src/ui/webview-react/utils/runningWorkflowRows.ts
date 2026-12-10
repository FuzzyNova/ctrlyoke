import type { WorkflowSummary } from "@root/types/CtrlYokeTypes";

type RunRowSummary = Pick<
  WorkflowSummary,
  "workflowKey" | "runRef" | "rootRun"
>;

function runKey(workflowKey: string, runRef: string): string {
  return `${workflowKey}\u0000${runRef}`;
}

/**
 * The summaries that get a running row of their own. A sub-workflow child is
 * part of its root run, so it folds into that run's row whenever the root is
 * in `summaries` too; the root's row already carries the child's step and its
 * attention badge. A child whose root is not there (one continued directly)
 * keeps a row, so a running indicator never lights without one.
 *
 * A Test run is not a child (it has no `rootRun`), so it always keeps its row.
 */
export function withoutFoldedChildRuns<T extends RunRowSummary>(
  summaries: readonly T[]
): T[] {
  const rootRows = new Set<string>();
  for (const summary of summaries) {
    if (!summary.rootRun && summary.workflowKey && summary.runRef) {
      rootRows.add(runKey(summary.workflowKey, summary.runRef));
    }
  }
  return summaries.filter(
    (summary) =>
      !summary.rootRun ||
      !rootRows.has(runKey(summary.rootRun.workflowKey, summary.rootRun.runRef))
  );
}
