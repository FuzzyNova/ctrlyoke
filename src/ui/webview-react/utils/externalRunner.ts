import { RUNNER_IDS } from "@root/types/DashboardConstants";
import type { ExternalExecutionOwnerSummary } from "@root/types/CtrlYokeTypes";

export function getExternalRunnerLabel(
  externalOwner: ExternalExecutionOwnerSummary | undefined
): string | undefined {
  switch (externalOwner?.runner) {
    case RUNNER_IDS.CLI:
      return "ctrlyoke CLI";
    case RUNNER_IDS.VSCODE:
      return "another ctrlyoke window";
    case RUNNER_IDS.SERVER:
      return "ctrlyoke server";
    default:
      return undefined;
  }
}

export function getExternalReadOnlyLabel(
  externalOwner: ExternalExecutionOwnerSummary | undefined
): string | undefined {
  const runner = getExternalRunnerLabel(externalOwner);
  return runner ? `Read-only — workflow is running via ${runner}` : undefined;
}

/** Tooltip for the Stop button while another process owns the run. */
export function getExternalStopTitle(
  externalOwner: ExternalExecutionOwnerSummary | undefined
): string {
  switch (externalOwner?.runner) {
    case RUNNER_IDS.CLI:
      return "Stop CLI run";
    case RUNNER_IDS.SERVER:
      return "Stop run in ctrlyoke server";
    default:
      return "Stop run in another ctrlyoke window";
  }
}

/**
 * Short label for the compact ownership badge on a running-workflow row.
 * "Other VS Code Window" (rather than bare "VS Code") because the badge is
 * seen from inside VS Code — an unqualified "VS Code" reads as a no-op label
 * to a user already in that editor.
 */
export function getExternalOwnerBadgeLabel(
  externalOwner: ExternalExecutionOwnerSummary | undefined
): string | undefined {
  switch (externalOwner?.runner) {
    case RUNNER_IDS.CLI:
      return "CLI";
    case RUNNER_IDS.VSCODE:
      return "Other VS Code Window";
    case RUNNER_IDS.SERVER:
      return "Server";
    default:
      return undefined;
  }
}
