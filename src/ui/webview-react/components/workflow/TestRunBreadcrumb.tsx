import React from "react";
import { INLINE_PROJECTION_UI_TEXT } from "@root/types/DashboardConstants";
import { testRunCrumbLabel } from "@root/utils/TestRunLabels";
import { useUiStore } from "@store/uiStore";
import { useInlineTestRunStore } from "@store/inlineTestRunStore";
import { returnFromTestRun } from "@utils/inlineTestRunNavigation";
import { inlineRootLabel } from "@utils/inlineUndoStash";
import { useOpenedTestRun } from "@hooks/useOpenedTestRun";
import { BreadcrumbTrail, type BreadcrumbCrumb } from "./BreadcrumbTrail";

interface TestRunBreadcrumbProps {
  className?: string;
}

/**
 * The header's title while an opened Test run is on screen: `Parent › Step 3 ›
 * Test run #2`. A Test run is a run of its own lineage, so this is the client's
 * trail, not a host frame stack. Back returns to the inline workflow it tests;
 * a level jumps to that level of the tested path.
 */
export const TestRunBreadcrumb: React.FC<TestRunBreadcrumbProps> = ({
  className = "",
}) => {
  const opened = useOpenedTestRun();
  const runId = useUiStore((s) =>
    opened
      ? s.runSummaries.find((summary) => summary.runRef === opened.runRef)
          ?.runId
      : undefined
  );
  const hostCrumb = useInlineTestRunStore((s) => s.opened?.crumbLabel);
  // The tested workflow's own name; the inline stash that names a projection's
  // root is gone once the Test run's view has loaded.
  const parentName = useUiStore((s) =>
    opened
      ? s.recentWorkflows.find(
          (workflow) => workflow.address.workflowKey === opened.base.workflowKey
        )?.workflowName
      : undefined
  );
  if (!opened) return null;
  const rootLabel = parentName ?? inlineRootLabel();

  const testRunLabel =
    runId !== undefined
      ? testRunCrumbLabel(runId)
      : (hostCrumb ?? INLINE_PROJECTION_UI_TEXT.TEST_RUN_LABEL);
  const levels: BreadcrumbCrumb[] = opened.frameLabels.map((label, index) => ({
    key: `level-${index}`,
    label,
    onSelect: () => returnFromTestRun(opened, index + 1),
  }));
  // Levels below the labelled ones are not named here; they still lead to the tested workflow.
  if (opened.frameLabels.length < opened.inlinePath.length) {
    levels.push({
      key: "ellipsis",
      label: INLINE_PROJECTION_UI_TEXT.TEST_RUN_CRUMB_ELLIPSIS,
    });
  }
  const testedLabel =
    opened.frameLabels[opened.frameLabels.length - 1] ?? rootLabel;

  return (
    <BreadcrumbTrail
      className={className}
      navLabel="Test run breadcrumb"
      rootLabel={rootLabel}
      rootTitle={rootLabel}
      onSelectRoot={() => returnFromTestRun(opened, 0)}
      crumbs={[
        ...levels,
        { key: "test-run", label: testRunLabel, title: testRunLabel },
      ]}
      backLabel={testedLabel}
      onBack={() => returnFromTestRun(opened, opened.inlinePath.length)}
    />
  );
};
