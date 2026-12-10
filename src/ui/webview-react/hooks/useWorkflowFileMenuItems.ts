import { useCallback } from "react";
import { type ContextMenuEntry } from "@components/shared/ContextMenu";
import { sendMessage } from "@messaging/sendMessage";
import { useVsCodeApi } from "@hooks/useVsCodeApi";
import { useIsViewingInlineProjection } from "./useIsViewingInlineProjection";
import { MESSAGE_TYPES } from "@/types/messages";
import {
  postSubWorkflowAppend,
  postWorkflowDefinitionMutation,
} from "../utils/workflowMutation";
import { getCtrlYokeFileKind } from "@root/utils/WorkflowFileKind";
import {
  APPEND_STEPS_FROM_FILE_LABELS,
  SUB_WORKFLOW_QUEUE_LABELS,
} from "@root/types/DashboardConstants";

/**
 * Builds the Run/Load/Append Steps/Append-as-sub-workflow actions shared by the
 * workspace editor and explorer context menus. Returns no entries for a non-workflow file, so
 * callers can splice the result in unconditionally. Returns none inside an
 * inline projection either: each action loads, runs or appends to the parent.
 */
export function useWorkflowFileMenuItems(): (
  filePath: string | null
) => ContextMenuEntry[] {
  const vscode = useVsCodeApi();
  const isInlineProjection = useIsViewingInlineProjection();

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
          label: APPEND_STEPS_FROM_FILE_LABELS.fileMenuItem,
          icon: "codicon-list-ordered",
          disabled: false,
          title: APPEND_STEPS_FROM_FILE_LABELS.title,
          onClick: () =>
            postWorkflowDefinitionMutation(vscode, {
              type: MESSAGE_TYPES.APPEND_FILE,
              filePath,
            }),
        },
        {
          // Like Append Steps to Workflow, it never starts the run.
          label: SUB_WORKFLOW_QUEUE_LABELS.appendFileAsSubWorkflow,
          icon: "codicon-list-tree",
          disabled: false,
          title: SUB_WORKFLOW_QUEUE_LABELS.appendFileAsSubWorkflowTitle,
          onClick: () => postSubWorkflowAppend(vscode, { filePath }),
        },
      ];
    },
    [vscode, isInlineProjection]
  );
}
