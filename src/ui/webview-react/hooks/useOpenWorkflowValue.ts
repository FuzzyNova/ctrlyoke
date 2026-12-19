import { useCallback } from "react";
import { useUiStore } from "@store/uiStore";
import type { DrawerPage } from "../types/drawerPages";
import { useIsMobile } from "./useMediaQuery";
import { useIsWorkflowPropertiesReadOnly } from "./useIsWorkflowPropertiesReadOnly";
import {
  EDIT_WORKFLOW_VALUE_TITLE,
  SHOW_WORKFLOW_VALUE_TITLE,
} from "@components/shared/InheritEditButton";

/**
 * Props for a select's Inherit-row pencil: `close` runs first (the footer
 * popup), then Workflow Properties opens on `page`. The layout flag is the
 * same `useIsMobile` breakpoint App uses to choose between the mobile overlay
 * and the side panel, never a footer's own width.
 */
export function useOpenWorkflowValue(page: DrawerPage, close?: () => void) {
  const open = useUiStore((s) => s.openWorkflowPropertiesPage);
  const mobile = useIsMobile();
  const readOnly = useIsWorkflowPropertiesReadOnly();
  const onEditInherited = useCallback(() => {
    close?.();
    open(page, { mobile });
  }, [close, open, page, mobile]);
  return {
    onEditInherited,
    editInheritedTitle: readOnly
      ? SHOW_WORKFLOW_VALUE_TITLE
      : EDIT_WORKFLOW_VALUE_TITLE,
  };
}
