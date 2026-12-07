import { INLINE_PROJECTION_UI_TEXT } from "../types/DashboardConstants";

/** What the run panel calls every run of a test lineage. */
export const TEST_RUN_LABEL = INLINE_PROJECTION_UI_TEXT.TEST_RUN_LABEL;

/** The breadcrumb text of an opened Test run: "Test run #3" (`runId` is its display ID). */
export function testRunCrumbLabel(runId: number): string {
  return `${TEST_RUN_LABEL} #${runId}`;
}

/**
 * The header's run segment inside an inline workflow's definition: "Test runs"
 * with the count once it is known and not zero ("Test runs · 4"), or the
 * narrow "Tests · 4".
 */
export function testRunsSegmentLabel(
  count: number | undefined,
  isNarrow: boolean
): string {
  const label = isNarrow
    ? INLINE_PROJECTION_UI_TEXT.TEST_RUNS_NARROW
    : INLINE_PROJECTION_UI_TEXT.TEST_RUNS_BUTTON;
  return count ? `${label} · ${count}` : label;
}

/** The run panel's title for one inline workflow's Test runs: "Test runs · Build". */
export function testRunsPanelTitle(workflowLabel: string): string {
  return `${INLINE_PROJECTION_UI_TEXT.TEST_RUNS_BUTTON} · ${workflowLabel}`;
}
