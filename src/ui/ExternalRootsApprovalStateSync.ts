import { configService } from "../config/CtrlYokeConfigService";
import { externalRootsTrustStore } from "../config/ExternalRootsTrustStore";
import type { WorkflowOrchestrator } from "../core/WorkflowOrchestrator";
import { Log } from "../utils/Log";
import { getErrorMessage } from "../utils/ErrorUtils";

/**
 * Keep every client's **Run** button in step with the folders that wait for
 * approval. Settings changes cover edits made in any window or in the file
 * itself; approvals are recorded after the write they belong to, so they are
 * followed separately. Publishing never asks. Returns the unsubscribers.
 */
export function followExternalRootsApprovalInputs(
  getOrchestrator: () =>
    | Pick<WorkflowOrchestrator, "publishWorkflowExternalRootsApprovalStates">
    | undefined
): Array<() => void> {
  const publish = (): void => {
    // A failure here must not fail the write that notified.
    try {
      getOrchestrator()?.publishWorkflowExternalRootsApprovalStates();
    } catch (error) {
      Log.warn(
        `[ExternalRootsApprovalStateSync] Could not publish approval state: ${getErrorMessage(error)}`
      );
    }
  };
  return [
    configService.subscribe(publish),
    externalRootsTrustStore.subscribe(publish),
  ];
}
