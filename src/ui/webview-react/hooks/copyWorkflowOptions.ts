import type { RecentWorkflow } from "@store/uiStore";

/** Authored project lineages available as inline copy sources. */
export function copyWorkflowOptions(
  workflows: RecentWorkflow[],
  viewedKey?: string
) {
  const seen = new Set<string>();
  return workflows.flatMap((workflow) => {
    const key = workflow.address.workflowKey;
    if (
      key === viewedKey ||
      workflow.parentLineage !== undefined ||
      seen.has(key)
    )
      return [];
    seen.add(key);
    return [{ value: key, label: workflow.workflowName || key }];
  });
}
