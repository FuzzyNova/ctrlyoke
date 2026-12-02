import React from "react";
import {
  SUB_WORKFLOW_DASHBOARD_LABELS,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "@root/types/DashboardConstants";
import type { RunAncestor } from "@root/types/WorkflowTimelineTypes";
import { useDisplayedChildRun } from "@hooks/useDisplayedChildRun";
import { useVsCodeApi } from "@hooks/useVsCodeApi";
import { useWorkflowStore } from "@store/workflowStore";
import { navigateToWorkflowAddress } from "@utils/runNavigation";
import { BreadcrumbTrail } from "./BreadcrumbTrail";

interface ChildRunBreadcrumbProps {
  className?: string;
}

function ancestorTitle(run: RunAncestor): string {
  return run.runId !== undefined
    ? `${run.workflowName} — Run ${run.runId}`
    : run.workflowName;
}

/**
 * Where a sub-workflow's child run sits: `Root › Child › Grandchild`, each
 * ancestor a link to the exact run that launched the level below it, with
 * Back to the direct parent. Built from the run's own `ancestorRuns`, so it
 * reads the same however the run was reached. When even the direct parent is
 * gone the root says so and nothing above it is a link.
 */
export const ChildRunBreadcrumb: React.FC<ChildRunBreadcrumbProps> = ({
  className = "",
}) => {
  const run = useDisplayedChildRun();
  const workflowName = useWorkflowStore((s) => s.workflowName);
  const vscode = useVsCodeApi();
  if (!run) return null;

  const open = (ancestor: RunAncestor) =>
    navigateToWorkflowAddress(
      vscode,
      {
        workflowKey: ancestor.workflowKey,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: ancestor.runRef,
      },
      ancestor.workflowName
    );

  const ancestors = run.ancestorRuns ?? [];
  const currentLabel = workflowName || run.workflowKey;
  const current = {
    key: "current",
    label: currentLabel,
    title: `${currentLabel} — Run ${run.runId}`,
  };
  const [root, ...below] = ancestors;
  const parent = ancestors[ancestors.length - 1];

  if (!root || !parent) {
    return (
      <BreadcrumbTrail
        className={className}
        navLabel={SUB_WORKFLOW_DASHBOARD_LABELS.breadcrumbNav}
        rootLabel={SUB_WORKFLOW_DASHBOARD_LABELS.parentRunUnavailable}
        rootTitle={SUB_WORKFLOW_DASHBOARD_LABELS.parentRunUnavailable}
        crumbs={[current]}
        backLabel={SUB_WORKFLOW_DASHBOARD_LABELS.parentRunUnavailable}
      />
    );
  }

  return (
    <BreadcrumbTrail
      className={className}
      navLabel={SUB_WORKFLOW_DASHBOARD_LABELS.breadcrumbNav}
      rootLabel={root.workflowName}
      rootTitle={ancestorTitle(root)}
      onSelectRoot={() => open(root)}
      crumbs={[
        ...below.map((ancestor) => ({
          key: `${ancestor.workflowKey}/${ancestor.runRef}`,
          label: ancestor.workflowName,
          title: ancestorTitle(ancestor),
          onSelect: () => open(ancestor),
        })),
        current,
      ]}
      backLabel={parent.workflowName}
      onBack={() => open(parent)}
    />
  );
};
