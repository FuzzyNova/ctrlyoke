import { useCallback } from "react";
import { useUiStore } from "@store/uiStore";
import type { DrawerPage } from "../types/drawerPages";
import { useIsViewingDeletedWorkflow } from "./useIsViewingDeletedWorkflow";
import { useIsSystemGeneratedWorkflow } from "./useIsSystemGeneratedWorkflow";
import {
  useIsInlineProjectionReadOnly,
  useIsViewingRunModeFrame,
  useIsEditableRunModeFrame,
} from "./useIsViewingInlineProjection";
import { useUiStore as useUI } from "@store/uiStore";
import {
  EDIT_WORKFLOW_VALUE_TITLE,
  SHOW_WORKFLOW_VALUE_TITLE,
} from "@components/shared/InheritEditButton";

export function useOpenWorkflowValue(
  page: DrawerPage,
  mobile: boolean,
  close: () => void
) {
  const open = useUiStore((s) => s.openWorkflowPropertiesPage);
  const activeId = useUI((s) => s.activeWorkflowId);
  const readWorkflow = useUI(
    (s) =>
      s.loadedWorkflows.find((w) => w.id === activeId)?.externalOwner != null
  );
  const readOnly =
    readWorkflow ||
    useIsViewingDeletedWorkflow() ||
    useIsSystemGeneratedWorkflow() ||
    useIsInlineProjectionReadOnly() ||
    (useIsViewingRunModeFrame() && !useIsEditableRunModeFrame());
  const onEditInherited = useCallback(() => {
    close();
    open(page, { mobile });
  }, [close, open, page, mobile]);
  return {
    onEditInherited,
    editInheritedTitle: readOnly
      ? SHOW_WORKFLOW_VALUE_TITLE
      : EDIT_WORKFLOW_VALUE_TITLE,
  };
}
