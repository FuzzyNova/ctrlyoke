import { act } from "@testing-library/react";
import { MESSAGE_TYPES } from "@root/types/DashboardConstants";
import {
  UPDATE_AUTOMATIC_SETTINGS,
  UPDATE_CHECK_STATUSES,
} from "@root/types/UpdateCheckTypes";
import {
  useUpdateCheckStore,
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
