import React from "react";
import {
  SUB_WORKFLOW_DASHBOARD_LABELS,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "@root/types/DashboardConstants";
import type { RunAncestor } from "@root/types/WorkflowTimelineTypes";
import {
  useDisplayedChildRun,
  useDisplayedChildRunAddress,
  type ChildRunViewAddress,
} from "@hooks/useDisplayedChildRun";
import { useVsCodeApi } from "@hooks/useVsCodeApi";
import { useUiStore } from "@store/uiStore";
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
 * Where a sub-workflow's child run sits. A relocated child (an address with a
 * `child` path) builds its trail from that address; a legacy child lineage
 * reads it from the run's own `ancestorRuns`.
 */
export const ChildRunBreadcrumb: React.FC<ChildRunBreadcrumbProps> = (
  props
) => {
  const address = useDisplayedChildRunAddress();
  return address ? (
    <AddressChildRunBreadcrumb address={address} {...props} />
  ) : (
    <LegacyChildRunBreadcrumb {...props} />
  );
};

/**
 * `Root run › step › nested step`, one crumb per entry of the address and
 * each a link to that level. The label is the launching step's name in its
 * parent run (published by the host with the snapshot); `#attempt` is added
 * only when that step has more than one attempt. Back goes up one level.
 */
const AddressChildRunBreadcrumb: React.FC<
  ChildRunBreadcrumbProps & { address: ChildRunViewAddress }
> = ({ address, className = "" }) => {
  const vscode = useVsCodeApi();
  const workflowName = useWorkflowStore((s) => s.workflowName);
  const crumbs = useUiStore((s) => s.childRunCrumbs);
  const runId = useUiStore(
    (s) => s.runSummaries.find((run) => run.runRef === address.runRef)?.runId
  );
  const rootLabel = workflowName || address.workflowKey;
  const openLevel = (depth: number) =>
    navigateToWorkflowAddress(vscode, {
      workflowKey: address.workflowKey,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
      runRef: address.runRef,
      ...(depth > 0 ? { child: address.child.slice(0, depth) } : {}),
    });
  const levels = address.child.map((entry, index) => {
    const crumb = crumbs[index];
    const label = crumb?.label ?? entry.segment;
    return {
      key: `${entry.segment}#${entry.attempt}`,
      label: (crumb?.attempts ?? 1) > 1 ? `${label} #${entry.attempt}` : label,
    };
  });
  const last = levels.length - 1;
  return (
    <BreadcrumbTrail
      className={className}
      navLabel={SUB_WORKFLOW_DASHBOARD_LABELS.breadcrumbNav}
      rootLabel={rootLabel}
      rootTitle={
        runId !== undefined ? `${rootLabel} — Run ${runId}` : rootLabel
      }
      onSelectRoot={() => openLevel(0)}
      crumbs={levels.map((level, index) => ({
        ...level,
        title: level.label,
        ...(index < last ? { onSelect: () => openLevel(index + 1) } : {}),
      }))}
      backLabel={last > 0 ? levels[last - 1].label : rootLabel}
      onBack={() => openLevel(last)}
    />
  );
};

/**
 * Where a legacy child lineage run sits: `Root › Child › Grandchild`, each
 * ancestor a link to the exact run that launched the level below it, with
 * Back to the direct parent. Built from the run's own `ancestorRuns`, so it
 * reads the same however the run was reached. When even the direct parent is
 * gone the root says so and nothing above it is a link.
 */
const LegacyChildRunBreadcrumb: React.FC<ChildRunBreadcrumbProps> = ({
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
