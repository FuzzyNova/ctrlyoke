/**
 * Hooks index - exports all React hooks
 */

export { useVsCodeApi, getVsCodeApi, isStandalone } from "./useVsCodeApi";
export {
  useOutputBookmarkActions,
  useResolvedOutputBookmarks,
  type ResolvedOutputBookmarks,
} from "./useOutputBookmarks";
export { useInboundMessageRouter } from "@messaging/inboundMessageRouter";
export { sendMessage } from "@messaging/sendMessage";
export {
  useCompatibilityDiagnostics,
  type UseCompatibilityDiagnosticsResult,
  type UseCompatibilityDiagnosticsOptions,
} from "./useCompatibilityDiagnostics";
export { useMediaQuery, useIsMobile, useIsNarrowMobile } from "./useMediaQuery";
export { useIosVisualViewportRootStyle } from "./useIosVisualViewportRootStyle";
export {
  useElementNarrow,
  useElementResizeActivity,
  useElementTier,
} from "./useElementNarrow";
export {
  useScrollOverflowEdges,
  type ScrollOverflowEdges,
} from "./useScrollOverflowEdges";
export { useUndoRedoKeyHandler } from "./useUndoRedoKeyHandler";
export { useNewWorkflowKeyHandler } from "./useNewWorkflowKeyHandler";
export { useAppPanelShortcuts, usePanelShortcuts } from "./usePanelShortcuts";
export { useScopedSelectAll } from "./useScopedSelectAll";
export { useLanguageIntelligence } from "./useLanguageIntelligence";
export { usePropertiesTabOverrides } from "./usePropertiesTabOverrides";
export { useSettingsDrawerTabOverrides } from "./useSettingsDrawerTabOverrides";
export { useStepStatus } from "./useStepStatus";
export {
  useStepProgress,
  useStepTotalIncreaseCount,
  type StepProgress,
} from "./useStepProgress";
export { useContextPct } from "./useContextPct";
export { useStepClickHandler } from "./useStepClickHandler";
export {
  useBulkSelectionGates,
  useStepCapabilityContext,
} from "./useBulkSelectionGates";
export {
  useStepContextMenu,
  usePasteToEndContextMenu,
} from "./useStepContextMenu";
export { useFinalStepContextMenu } from "./useFinalStepContextMenu";
export { useStepListContextMenus } from "./useStepListContextMenus";
export {
  useWorkflowContextMenu,
  type WorkflowContextMenuTarget,
} from "./useWorkflowContextMenu";
export { useLongPress } from "./useLongPress";
export { useSortableDndSensors } from "./useSortableDndSensors";
export {
  useLatestStepOutput,
  useFinalStepLatestOutput,
  useLatestStepPrompt,
  useFinalStepLatestPrompt,
} from "./useLatestStepOutput";
export { useIsViewingDeletedWorkflow } from "./useIsViewingDeletedWorkflow";
export { useIsSystemGeneratedWorkflow } from "./useIsSystemGeneratedWorkflow";
export { useActiveWorkflowExternalOwner } from "./useActiveWorkflowExternalOwner";
export { useSteerTargets } from "./useSteerTargets";
export {
  useRunDispatchTargets,
  type RunDispatchTarget,
  type RunDispatchTargets,
  type SteerDispatchTarget,
} from "./useRunDispatchTargets";
export {
  useHideableOptions,
  type HideablePartition,
} from "./useHideableOptions";
