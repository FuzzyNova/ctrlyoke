import { beforeEach, describe, expect, it, vi } from "vitest";
import { MESSAGE_TYPES } from "@root/types/DashboardConstants";
import { SERVER_UPDATE_PREFLIGHT_REASONS } from "@root/types/ServerUpdateTypes";
import { SERVER_UPDATE_OPERATIONS } from "@root/types/ServerUpdateTypes";
import { useUpdateCheckStore } from "@store/updateCheckStore";
import { sendMessage } from "@messaging/sendMessage";

vi.mock("@messaging/sendMessage", () => ({ sendMessage: vi.fn() }));

beforeEach(() => {
  useUpdateCheckStore.setState(useUpdateCheckStore.getInitialState(), true);
  vi.mocked(sendMessage).mockClear();
});

describe("update check and server update store", () => {
  it("keeps update state absent until a server with the service reports it", () => {
    expect(useUpdateCheckStore.getState().serverUpdateState).toBeNull();
    useUpdateCheckStore.getState().setServerUpdateState({ status: "idle" });
    expect(useUpdateCheckStore.getState().serverUpdateState).toEqual({
      status: "idle",
    });
  });

  it("matches details to the pending request and clears pending state", () => {
    vi.spyOn(globalThis.crypto, "randomUUID").mockReturnValue(
      "00000000-0000-4000-8000-000000000001"
    );
    useUpdateCheckStore.getState().requestServerUpdateDetails();
    expect(useUpdateCheckStore.getState().serverUpdateDetailsPending).toBe(
      true
    );
    expect(sendMessage).toHaveBeenCalledWith(
      MESSAGE_TYPES.REQUEST_SERVER_UPDATE_DETAILS,
      { requestId: "00000000-0000-4000-8000-000000000001" }
    );
    useUpdateCheckStore.getState().setServerUpdateDetails("other-request", {
      possible: false,
      reason: SERVER_UPDATE_PREFLIGHT_REASONS.NOT_WRITABLE,
      canRestart: true,
      runningWorkflows: 3,
      openTerminals: 2,
    });
    expect(useUpdateCheckStore.getState().serverUpdateDetailsPending).toBe(
      true
    );
    useUpdateCheckStore
      .getState()
      .setServerUpdateDetails("00000000-0000-4000-8000-000000000001", {
        possible: false,
        reason: SERVER_UPDATE_PREFLIGHT_REASONS.NOT_WRITABLE,
        canRestart: true,
        runningWorkflows: 3,
        openTerminals: 2,
      });
    expect(useUpdateCheckStore.getState().serverUpdateDetailsPending).toBe(
      false
    );
    expect(
      useUpdateCheckStore.getState().serverUpdateDetails?.openTerminals
    ).toBe(2);
  });

  it("forgets a pending answer after reconnect", () => {
    vi.spyOn(globalThis.crypto, "randomUUID").mockReturnValue(
      "00000000-0000-4000-8000-000000000002"
    );
    useUpdateCheckStore.getState().requestServerUpdateDetails();
    useUpdateCheckStore.getState().clearServerUpdateRequest();
    expect(useUpdateCheckStore.getState().serverUpdateDetailsPending).toBe(
      false
    );
    expect(useUpdateCheckStore.getState().serverUpdateRequestId).toBeNull();
  });

  it("sends the declared operation and wait choice, cancel and dismiss requests", () => {
    const store = useUpdateCheckStore.getState();
    store.startServerUpdate(SERVER_UPDATE_OPERATIONS.UPDATE, true);
    store.cancelServerUpdateWait();
    store.dismissServerUpdateFailure();
    expect(sendMessage).toHaveBeenNthCalledWith(
      1,
      MESSAGE_TYPES.START_SERVER_UPDATE,
      { operation: SERVER_UPDATE_OPERATIONS.UPDATE, whenIdle: true }
    );
    expect(sendMessage).toHaveBeenNthCalledWith(
      2,
      MESSAGE_TYPES.CANCEL_SERVER_UPDATE_WAIT
    );
    expect(sendMessage).toHaveBeenNthCalledWith(
      3,
      MESSAGE_TYPES.DISMISS_SERVER_UPDATE_FAILURE
    );
  });

  it("starts once until the host says something", () => {
    const { startServerUpdate } = useUpdateCheckStore.getState();
    startServerUpdate(SERVER_UPDATE_OPERATIONS.UPDATE, false);
    startServerUpdate(SERVER_UPDATE_OPERATIONS.UPDATE, true);
    expect(sendMessage).toHaveBeenCalledOnce();
    useUpdateCheckStore.getState().setServerUpdateState({ status: "idle" });
    startServerUpdate(SERVER_UPDATE_OPERATIONS.UPDATE, true);
    expect(sendMessage).toHaveBeenCalledTimes(2);
  });

  it("refreshes the counts one request at a time", () => {
    const { refreshServerUpdateDetails } = useUpdateCheckStore.getState();
    refreshServerUpdateDetails();
    refreshServerUpdateDetails();
    expect(sendMessage).toHaveBeenCalledOnce();
    expect(sendMessage).toHaveBeenCalledWith(
      MESSAGE_TYPES.REQUEST_SERVER_UPDATE_DETAILS,
      expect.objectContaining({ reusePreflight: true })
    );
  });
});
