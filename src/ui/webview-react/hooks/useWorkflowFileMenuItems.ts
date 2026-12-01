import { useCallback } from "react";
import { type ContextMenuEntry } from "@components/shared/ContextMenu";
import { sendMessage } from "@messaging/sendMessage";
import { useVsCodeApi } from "@hooks/useVsCodeApi";
import { useUiStore } from "@store/uiStore";
import { useIsViewingInlineProjection } from "./useIsViewingInlineProjection";
import { MESSAGE_TYPES } from "@/types/messages";
import {
  postSubWorkflowAppend,
  postWorkflowDefinitionMutation,
} from "../utils/workflowMutation";
import { getCtrlYokeFileKind } from "@root/utils/WorkflowFileKind";
import {
  SUB_WORKFLOW_QUEUE_LABELS,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "@root/types/DashboardConstants";

/**
 * Builds the Run/Load/Queue/Queue-as-sub-workflow actions shared by the
 * workspace editor and explorer context menus. Returns no entries for a non-workflow file, so
 * callers can splice the result in unconditionally. Returns none inside an
 * inline projection either: each action loads, runs or appends to the parent.
 */
export function useWorkflowFileMenuItems(): (
  filePath: string | null
) => ContextMenuEntry[] {
  const vscode = useVsCodeApi();
  const isInlineProjection = useIsViewingInlineProjection();
  const isRunView = useUiStore(
    (state) =>
      state.displayedViewAddress?.kind === WORKFLOW_VIEW_ADDRESS_KIND.RUN
  );

  return useCallback(
    (filePath) => {
      if (isInlineProjection) return [];
      if (!filePath || !getCtrlYokeFileKind(filePath)) return [];
      const loadWorkflow = () =>
        vscode.postMessage({ type: MESSAGE_TYPES.LOAD_WORKFLOW, filePath });
      return [
        { type: "divider" },
        {
          label: "Run Workflow",
          icon: "codicon-play",
          disabled: false,
          onClick: () => {
            loadWorkflow();
            sendMessage(MESSAGE_TYPES.RUN);
          },
        },
        {
          label: "Load Workflow",
          icon: "codicon-folder-opened",
          disabled: false,
          onClick: loadWorkflow,
        },
        {
          label: isRunView ? "Append and Continue Workflow" : "Queue Workflow",
          icon: "codicon-list-ordered",
          disabled: false,
          onClick: () =>
            postWorkflowDefinitionMutation(vscode, {
              type: MESSAGE_TYPES.APPEND_FILE,
              filePath,
            }),
        },
        {
          // A run continues with the step, as it does with the inline sibling's.
          label: isRunView
            ? SUB_WORKFLOW_QUEUE_LABELS.appendAndContinueFileAsSubWorkflow
            : SUB_WORKFLOW_QUEUE_LABELS.queueFileAsSubWorkflow,
          icon: "codicon-list-tree",
          disabled: false,
          title: SUB_WORKFLOW_QUEUE_LABELS.queueFileAsSubWorkflowTitle,
          onClick: () => postSubWorkflowAppend(vscode, { filePath }),
        },
      ];
    },
    [vscode, isRunView, isInlineProjection]
  );
}
