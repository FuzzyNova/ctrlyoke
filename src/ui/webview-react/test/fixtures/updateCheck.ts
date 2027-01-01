import { act } from "@testing-library/react";
import { MESSAGE_TYPES } from "@root/types/DashboardConstants";
import {
  UPDATE_AUTOMATIC_SETTINGS,
  UPDATE_CHECK_STATUSES,
} from "@root/types/UpdateCheckTypes";
import type { ServerUpdateState } from "@root/types/ServerUpdateTypes";
import {
  useUpdateCheckStore,
  type ServerUpdateDetails,
  type UpdateCheckHostStatus,
} from "@store/updateCheckStore";

export function updateStatus(
  overrides: Partial<UpdateCheckHostStatus> = {}
): UpdateCheckHostStatus {
  return {
    evaluation: { status: UPDATE_CHECK_STATUSES.NOT_CHECKED },
    checking: false,
    runningVersion: "1.0.0",
    automaticSetting: UPDATE_AUTOMATIC_SETTINGS.UNSET,
    askConsent: true,
    ...overrides,
  };
}

/** Delivers a host message to the mounted inbound router. */
export function receive(data: Record<string, unknown>): void {
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { data }));
  });
}

export function receiveStatus(
  overrides: Partial<UpdateCheckHostStatus> = {}
): void {
  receive({
    type: MESSAGE_TYPES.UPDATE_CHECK_STATUS_UPDATED,
    ...updateStatus(overrides),
  });
}

export function resetUpdateCheckStore(): void {
  useUpdateCheckStore.setState(useUpdateCheckStore.getInitialState(), true);
}

export function availableStatus(
  overrides: Partial<UpdateCheckHostStatus> = {}
): UpdateCheckHostStatus {
  return updateStatus({
    runningVersion: "1.2.3",
    evaluation: {
      status: UPDATE_CHECK_STATUSES.UPDATE_AVAILABLE,
      latestVersion: "2.0.0",
    },
    ...overrides,
  });
}

export function installedStatus(): UpdateCheckHostStatus {
  return updateStatus({
    runningVersion: "1.2.3",
    evaluation: {
      status: UPDATE_CHECK_STATUSES.INSTALLED_NOT_RUNNING,
      installedVersion: "2.0.0",
      runningVersion: "1.2.3",
    },
  });
}

/** What the host broadcasts to every browser. */
export function pushServerState(state: ServerUpdateState): void {
  act(() => useUpdateCheckStore.getState().setServerUpdateState(state));
}

/** Answers the dialog's outstanding request for details. */
export function answerDetails(
  overrides: Partial<ServerUpdateDetails> = {}
): void {
  const { serverUpdateRequestId, setServerUpdateDetails } =
    useUpdateCheckStore.getState();
  if (!serverUpdateRequestId) throw new Error("No details were requested");
  act(() =>
    setServerUpdateDetails(serverUpdateRequestId, {
      possible: true,
      npmPath: "npm",
      packageRoot: "package",
      binDir: "bin",
      canRestart: true,
      runningWorkflows: 0,
      openTerminals: 0,
      ...overrides,
    } as ServerUpdateDetails)
  );
}
