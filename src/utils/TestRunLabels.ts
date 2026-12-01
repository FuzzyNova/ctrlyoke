import { INLINE_PROJECTION_UI_TEXT } from "../types/DashboardConstants";

/** What the run panel calls every run of a test lineage. */
export const TEST_RUN_LABEL = INLINE_PROJECTION_UI_TEXT.TEST_RUN_LABEL;

/** The breadcrumb text of an opened Test run: "Test run #3" (`runId` is its display ID). */
export function testRunCrumbLabel(runId: number): string {
  return `${TEST_RUN_LABEL} #${runId}`;
}
