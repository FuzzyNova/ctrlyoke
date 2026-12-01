import { useMemo } from "react";
import { useTerminalStore } from "@store/terminalStore";
import { useWorkflowStore } from "@store/workflowStore";
import { useIsViewingInlineProjection } from "./useIsViewingInlineProjection";
import { buildSteerTargets, type SteerTarget } from "@utils/steerTargets";

/**
 * Every live steer destination for a workflow (see `buildSteerTargets`). The
 * Run menu's steer items, Send Steer to Step and End Step Early all read this
 * one selector, so they always agree on which sessions exist. Inside an inline
 * projection there are none: the sessions belong to the parent's executor, and
 * the host refuses steering from there.
 */
export function useSteerTargets(workflowId: string | null): SteerTarget[] {
  const isInlineProjection = useIsViewingInlineProjection();
  const targetWorkflowId = isInlineProjection ? null : workflowId;
  const headlessControlTargets = useTerminalStore((state) =>
    targetWorkflowId
      ? state.headlessControlTargets[targetWorkflowId]
      : undefined
  );
  const sessions = useTerminalStore((state) =>
    targetWorkflowId ? state.sessions[targetWorkflowId] : undefined
  );
  const activeStepIndices = useWorkflowStore(
    (state) => state.activeStepIndices
  );

  return useMemo(
    () =>
      buildSteerTargets(headlessControlTargets, sessions, activeStepIndices),
    [activeStepIndices, headlessControlTargets, sessions]
  );
}
