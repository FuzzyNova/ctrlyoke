import React from "react";
import {
  SUB_WORKFLOW_DASHBOARD_LABELS,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "@root/types/DashboardConstants";
import {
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

/**
 * Where a sub-workflow's child run sits, built from the view address (an
 * address with a `child` path). Nothing renders when the client is not on a
 * child run.
 */
export const ChildRunBreadcrumb: React.FC<ChildRunBreadcrumbProps> = (
  props
) => {
  const address = useDisplayedChildRunAddress();
  return address ? (
    <AddressChildRunBreadcrumb address={address} {...props} />
  ) : null;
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
