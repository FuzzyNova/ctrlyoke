import type { PanelWorkflowFolders } from "../completions/ContextMenuReferenceCommands";
import type { WorkflowOrchestrator } from "../core/WorkflowOrchestrator";
import { PANEL_CLIENT_ID } from "../types/DashboardConstants";

export type PanelWorkflowOrchestrator = Pick<
  WorkflowOrchestrator,
  | "getAgentExternalRootsForClient"
  | "getWorkflowExternalRootsForClient"
  | "viewsInlineProjection"
  | "getQueueState"
  | "updateWorkflowTrustedExternalRootsForClient"
  | "publishViewIdentityToViewers"
  | "publishWorkflowExternalRootsApprovalState"
>;

/** The panel's workflow, for the "Add … to prompt" commands. */
export function createPanelWorkflowFolders(
  orchestrator: PanelWorkflowOrchestrator,
  panel: {
    refreshAfterDefinitionWrite(viewIdentity: unknown): Promise<void>;
  }
): PanelWorkflowFolders {
  const workflow = () =>
    orchestrator.getWorkflowExternalRootsForClient(PANEL_CLIENT_ID);
  return {
    getAgentRoots: () =>
      orchestrator.getAgentExternalRootsForClient(PANEL_CLIENT_ID),
    getDeclaredRoots: () => workflow()?.declaredRoots,
    // An inline sub-workflow view is read-only. A workflow with no identity
    // yet gets one from the file the first write creates.
    canGrantToWorkflow: () => {
      if (orchestrator.viewsInlineProjection(PANEL_CLIENT_ID)) return false;
      const current = workflow();
      return (
        current !== undefined &&
        (current.sourcePath !== undefined ||
          !orchestrator.getQueueState(PANEL_CLIENT_ID)?.workingFilePath)
      );
    },
    getGrantSourcePath: () => workflow()?.sourcePath,
    setDeclaredRoots: async (roots) => {
      await orchestrator.updateWorkflowTrustedExternalRootsForClient(
        PANEL_CLIENT_ID,
        roots
      );
      await panel.refreshAfterDefinitionWrite(
        await orchestrator.publishViewIdentityToViewers(PANEL_CLIENT_ID)
      );
    },
    onFolderApproved: () =>
      orchestrator.publishWorkflowExternalRootsApprovalState(PANEL_CLIENT_ID),
  };
}
