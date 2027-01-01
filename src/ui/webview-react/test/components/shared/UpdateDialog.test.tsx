import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  UpdateDialog,
  UPDATE_COUNTS_REFRESH_MS,
} from "@components/shared/UpdateDialog";
import { useSettingsStore } from "@store/settingsStore";
import { useUpdateCheckStore } from "@store/updateCheckStore";
import {
  MESSAGE_TYPES,
  UPDATE_CHANGELOG_URL,
} from "@root/types/DashboardConstants";
import {
  SERVER_UPDATE_OPERATIONS,
  SERVER_UPDATE_PREFLIGHT_REASONS,
  SERVER_UPDATE_STAGES,
  SERVER_UPDATE_STATUSES,
  type ServerUpdateFailure,
} from "@root/types/ServerUpdateTypes";
import { UPDATE_CHECK_STATUSES } from "@root/types/UpdateCheckTypes";
import {
  answerDetails,
  availableStatus,
  installedStatus,
  pushServerState,
  resetUpdateCheckStore,
  updateStatus,
} from "../../fixtures/updateCheck";

const postMessage = vi.fn();
const sent = (type: string) =>
  postMessage.mock.calls
    .map(([message]) => message)
    .filter((message) => message.type === type);
const starts = () => sent(MESSAGE_TYPES.START_SERVER_UPDATE);
const button = (name: string) => screen.getByRole("button", { name });
const queryButton = (name: string) => screen.queryByRole("button", { name });
const announced = () => screen.getByRole("status");

const NOT_WRITABLE = {
  possible: false as const,
  reason: SERVER_UPDATE_PREFLIGHT_REASONS.NOT_WRITABLE,
};

/** Opens the dialog, on a host with the update service unless told not. */
function open(status = availableStatus(), service = true) {
  useUpdateCheckStore.getState().setStatus(status);
  if (service) {
    useUpdateCheckStore
      .getState()
      .setServerUpdateState({ status: SERVER_UPDATE_STATUSES.IDLE });
  }
  useUpdateCheckStore.getState().openDialog();
  return render(<UpdateDialog />);
}

const failure = (
  overrides: Partial<ServerUpdateFailure> = {}
): ServerUpdateFailure => ({
  status: SERVER_UPDATE_STATUSES.FAILED,
  operation: SERVER_UPDATE_OPERATIONS.UPDATE,
  stage: SERVER_UPDATE_STAGES.INSTALL,
  message: "npm couldn't install the new version.",
  ...overrides,
});

describe("UpdateDialog", () => {
  beforeEach(() => {
    resetUpdateCheckStore();
    useSettingsStore.setState({ serverRestart: null });
    postMessage.mockReset();
    window.vscodeApi = {
      postMessage,
      getState: () => undefined,
      setState: () => undefined,
    };
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    resetUpdateCheckStore();
    useSettingsStore.setState({ serverRestart: null });
  });

  describe("update available", () => {
    it("asks for details and shows that it is checking", () => {
      open();
      expect(sent(MESSAGE_TYPES.REQUEST_SERVER_UPDATE_DETAILS)).toHaveLength(1);
      expect(announced()).toHaveTextContent(
        "Checking whether ctrlyoke can update itself…"
      );
      expect(queryButton("Update and restart")).toBeNull();
      expect(screen.queryByText(/npm install/)).toBeNull();
    });

    it("offers one button, without warnings, when nothing would stop", () => {
      open();
      answerDetails();
      expect(
        screen.getByText("Current version:").nextSibling
      ).toHaveTextContent("1.2.3");
      expect(screen.getByText("New version:").nextSibling).toHaveTextContent(
        "2.0.0"
      );
      expect(screen.getByRole("link", { name: "What's new" })).toHaveAttribute(
        "href",
        UPDATE_CHANGELOG_URL
      );
      expect(button("Update and restart")).toBeVisible();
      expect(queryButton("Update when idle")).toBeNull();
      expect(screen.queryByText(/running now|will close/)).toBeNull();
      expect(screen.queryByText(/npm install/)).toBeNull();
    });

    it("starts once for a double click, and shows that it is starting", () => {
      open();
      answerDetails();
      const update = button("Update and restart");
      fireEvent.click(update);
      fireEvent.click(update);
      expect(starts()).toEqual([
        {
          type: MESSAGE_TYPES.START_SERVER_UPDATE,
          operation: SERVER_UPDATE_OPERATIONS.UPDATE,
          whenIdle: false,
        },
      ]);
      expect(announced()).toHaveTextContent("Starting the update…");
      expect(queryButton("Update and restart")).toBeNull();
    });

    it("says what stops and closes, and offers to wait", () => {
      open();
      answerDetails({ runningWorkflows: 2, openTerminals: 1 });
      expect(announced()).toHaveTextContent(
        "2 workflows are running now. “Update and restart” stops them."
      );
      expect(announced()).toHaveTextContent("1 open terminal will close.");
      fireEvent.click(button("Update when idle"));
      expect(starts()[0]).toMatchObject({ whenIdle: true });
    });

    it("refreshes the counts while open, without running the preflight again", () => {
      vi.useFakeTimers();
      open();
      answerDetails({ runningWorkflows: 1, openTerminals: 2 });
      expect(announced()).toHaveTextContent(
        "1 workflow is running now. “Update and restart” stops it."
      );
      button("Update when idle").focus();

      act(() => vi.advanceTimersByTime(UPDATE_COUNTS_REFRESH_MS));
      expect(
        sent(MESSAGE_TYPES.REQUEST_SERVER_UPDATE_DETAILS).pop()
      ).toMatchObject({ reusePreflight: true });
      // The old answer stays up while the new one is on its way.
      expect(button("Update and restart")).toBeVisible();
      answerDetails();

      expect(queryButton("Update when idle")).toBeNull();
      expect(screen.queryByText(/running now|will close/)).toBeNull();
      expect(screen.getByRole("dialog")).toContainElement(
        document.activeElement as HTMLElement
      );
    });
  });

  describe("one-click update not possible", () => {
    it("shows the host's reason, then the command and how to restart", () => {
      open();
      answerDetails(NOT_WRITABLE);
      expect(announced()).toHaveTextContent(NOT_WRITABLE.reason);
      expect(
        screen.getByText("npm install -g ctrlyoke@2.0.0")
      ).toBeInTheDocument();
      expect(button("Copy install command")).toBeVisible();
      expect(
        screen.getByText(/After installing, stop ctrlyoke server/)
      ).toBeInTheDocument();
      expect(screen.getByText(/put sudo in front/)).toBeInTheDocument();
      expect(queryButton("Update and restart")).toBeNull();
    });

    it("says when the command isn't how this copy was installed", () => {
      open();
      answerDetails({
        possible: false,
        reason: SERVER_UPDATE_PREFLIGHT_REASONS.NOT_GLOBAL_INSTALL,
      });
      expect(screen.getByText(/update it that way instead/)).toBeVisible();
      expect(screen.queryByText(/put sudo in front/)).toBeNull();
    });

    it("shows the command on a host without the service, and asks nothing", () => {
      open(availableStatus(), false);
      expect(
        screen.getByText("npm install -g ctrlyoke@2.0.0")
      ).toBeInTheDocument();
      expect(
        screen.getByText(/After installing, stop ctrlyoke server/)
      ).toBeInTheDocument();
      expect(queryButton("Update and restart")).toBeNull();
      expect(postMessage).not.toHaveBeenCalled();
    });
  });

  describe("restart to finish updating", () => {
    it("restarts even when npm is missing, and installs nothing", () => {
      open(installedStatus());
      expect(announced()).toHaveTextContent(
        "Checking whether the server can restart itself…"
      );
      answerDetails({
        possible: false,
        reason: SERVER_UPDATE_PREFLIGHT_REASONS.NPM_NOT_FOUND,
        canRestart: true,
        runningWorkflows: 1,
      });
      expect(
        screen.getByRole("dialog", { name: "Restart to finish updating" })
      ).toBeVisible();
      expect(
        screen.getByText("Installed version:").nextSibling
      ).toHaveTextContent("2.0.0");
      expect(announced()).toHaveTextContent("“Restart now” stops it.");
      expect(screen.queryByText(/npm/)).toBeNull();
      fireEvent.click(button("Restart when idle"));
      expect(starts()).toEqual([
        {
          type: MESSAGE_TYPES.START_SERVER_UPDATE,
          operation: SERVER_UPDATE_OPERATIONS.RESTART,
          whenIdle: true,
        },
      ]);
    });

    it("restarts now", () => {
      open(installedStatus());
      answerDetails();
      fireEvent.click(button("Restart now"));
      expect(starts()[0]).toMatchObject({
        operation: SERVER_UPDATE_OPERATIONS.RESTART,
        whenIdle: false,
      });
    });

    it.each([
      ["the host can't restart itself", true],
      ["there is no service", false],
    ])("keeps the instructions when %s", (_name, service) => {
      open(installedStatus(), service);
      if (service) answerDetails({ canRestart: false });
      expect(announced()).toHaveTextContent(
        "To finish updating, stop ctrlyoke server and start it again"
      );
      expect(queryButton("Restart now")).toBeNull();
      expect(screen.queryByText(/npm install/)).toBeNull();
    });
  });

  it("offers no update button when Node.js is too old", () => {
    open(
      availableStatus({
        evaluation: {
          status: UPDATE_CHECK_STATUSES.NODE_UNSUPPORTED,
          latestVersion: "2.0.0",
          requiredNodeRange: ">=24",
        },
      })
    );
    expect(announced()).toHaveTextContent(
      "This version requires Node.js >=24. Update Node.js first."
    );
    expect(queryButton("Update and restart")).toBeNull();
    expect(screen.queryByText(/npm install/)).toBeNull();
    expect(postMessage).not.toHaveBeenCalled();
  });

  describe("while it runs", () => {
    const update = { operation: SERVER_UPDATE_OPERATIONS.UPDATE };

    it("follows a wait started in another browser, and can cancel it", () => {
      open();
      answerDetails();
      button("Update and restart").focus();
      pushServerState({
        status: SERVER_UPDATE_STATUSES.WAITING,
        ...update,
        version: "2.0.0",
        installed: false,
        runningWorkflows: 2,
      });
      expect(announced()).toHaveTextContent(
        "Waiting for 2 workflows to finish. ctrlyoke then updates to version 2.0.0 and restarts."
      );
      expect(queryButton("Update and restart")).toBeNull();
      expect(screen.getByRole("dialog")).toContainElement(
        document.activeElement as HTMLElement
      );
      fireEvent.click(button("Cancel"));
      expect(sent(MESSAGE_TYPES.CANCEL_SERVER_UPDATE_WAIT)).toHaveLength(1);

      pushServerState({ status: SERVER_UPDATE_STATUSES.IDLE });
      answerDetails();
      expect(button("Update and restart")).toBeVisible();
    });

    it.each([
      [
        {
          status: SERVER_UPDATE_STATUSES.WAITING,
          ...update,
          version: "2.0.0",
          installed: true,
          runningWorkflows: 1,
        },
        "Waiting for 1 workflow to finish. Version 2.0.0 is downloaded.",
      ],
      [
        {
          status: SERVER_UPDATE_STATUSES.WAITING,
          operation: SERVER_UPDATE_OPERATIONS.RESTART,
          version: "2.0.0",
          installed: true,
          runningWorkflows: 1,
        },
        "The server then restarts into version 2.0.0.",
      ],
      [
        {
          status: SERVER_UPDATE_STATUSES.INSTALLING,
          ...update,
          version: "2.0.0",
        },
        "Installing version 2.0.0. The server is still running.",
      ],
      [
        { status: SERVER_UPDATE_STATUSES.INSTALLING, ...update },
        "Installing the update.",
      ],
      [
        {
          status: SERVER_UPDATE_STATUSES.CHECKING,
          ...update,
          version: "2.0.0",
        },
        "Checking version 2.0.0 before the restart.",
      ],
      [
        {
          status: SERVER_UPDATE_STATUSES.RESTARTING,
          ...update,
          version: "2.0.0",
        },
        "Restarting the server with version 2.0.0.",
      ],
    ])("shows %o without a way to start again", (state, text) => {
      open();
      pushServerState(state);
      expect(announced()).toHaveTextContent(text);
      expect(queryButton("Update and restart")).toBeNull();
      expect(queryButton("Restart now")).toBeNull();
      expect(queryButton("Cancel") !== null).toBe(
        state.status === SERVER_UPDATE_STATUSES.WAITING
      );
    });

    it("closing stops nothing", () => {
      open();
      pushServerState({
        status: SERVER_UPDATE_STATUSES.WAITING,
        ...update,
        version: "2.0.0",
        installed: false,
        runningWorkflows: 1,
      });
      fireEvent.click(button("Close"));
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(sent(MESSAGE_TYPES.CANCEL_SERVER_UPDATE_WAIT)).toHaveLength(0);
      expect(sent(MESSAGE_TYPES.DISMISS_SERVER_UPDATE_FAILURE)).toHaveLength(0);
    });

    it("gets out of the way of the restart notice and stays shut", () => {
      open();
      pushServerState({
        status: SERVER_UPDATE_STATUSES.RESTARTING,
        ...update,
        version: "2.0.0",
      });
      act(() =>
        useSettingsStore.setState({
          serverRestart: { updatingToVersion: "2.0.0" } as never,
        })
      );
      expect(screen.queryByRole("dialog")).toBeNull();
      act(() => useSettingsStore.setState({ serverRestart: null }));
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(useUpdateCheckStore.getState().dialogOpen).toBe(false);
    });
  });

  describe("failed", () => {
    it("says where, that the server runs, and shows the output and command", () => {
      open();
      pushServerState(
        failure({
          output: "npm error code E404",
          repairCommand: "npm install -g ctrlyoke@2.0.0",
        })
      );
      expect(
        screen.getByRole("dialog", { name: "Update failed" })
      ).toBeVisible();
      expect(announced()).toHaveTextContent(
        "The update failed while installing the new version."
      );
      expect(
        screen.getByText("The server is still running.")
      ).toBeInTheDocument();
      expect(
        screen.getByRole("region", { name: "Output from the failed step" })
      ).toHaveTextContent("npm error code E404");
      expect(
        screen.getByText("npm install -g ctrlyoke@2.0.0")
      ).toBeInTheDocument();
      expect(button("Try again")).toBeVisible();
    });

    it("has no output block or command without them", () => {
      open();
      pushServerState(failure({ stage: SERVER_UPDATE_STAGES.PREFLIGHT }));
      expect(
        screen.queryByRole("region", { name: "Output from the failed step" })
      ).toBeNull();
      expect(screen.queryByText(/npm install/)).toBeNull();
    });

    it("says when the server has stopped", () => {
      open();
      pushServerState(
        failure({
          operation: SERVER_UPDATE_OPERATIONS.RESTART,
          stage: SERVER_UPDATE_STAGES.RESTART,
          serverStopped: true,
        })
      );
      expect(
        screen.getByRole("dialog", { name: "Restart failed" })
      ).toBeVisible();
      expect(screen.getByText("The server has stopped.")).toBeInTheDocument();
      expect(screen.queryByText("The server is still running.")).toBeNull();
    });

    it("tries again from the offer, which says what would stop", () => {
      open();
      pushServerState(failure());
      fireEvent.click(button("Try again"));
      expect(sent(MESSAGE_TYPES.DISMISS_SERVER_UPDATE_FAILURE)).toHaveLength(1);
      expect(starts()).toHaveLength(0);
      pushServerState({ status: SERVER_UPDATE_STATUSES.IDLE });
      answerDetails({ runningWorkflows: 1 });
      expect(button("Update and restart")).toBeVisible();
      expect(button("Update when idle")).toBeVisible();
    });

    it("dismisses the failure when closed", () => {
      open();
      pushServerState(failure());
      fireEvent.click(button("Close"));
      expect(sent(MESSAGE_TYPES.DISMISS_SERVER_UPDATE_FAILURE)).toHaveLength(1);
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("stays up when the check no longer offers anything", () => {
      useUpdateCheckStore.getState().setStatus(updateStatus());
      useUpdateCheckStore.getState().setServerUpdateState(failure());
      useUpdateCheckStore.getState().openDialog();
      render(<UpdateDialog />);
      expect(
        screen.getByRole("dialog", { name: "Update failed" })
      ).toBeVisible();
    });
  });

  it("closes when the current status no longer needs an action", () => {
    open();
    act(() =>
      useUpdateCheckStore.getState().setStatus(
        updateStatus({
          evaluation: {
            status: UPDATE_CHECK_STATUSES.UP_TO_DATE,
            latestVersion: "2.0.0",
          },
        })
      )
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(useUpdateCheckStore.getState().dialogOpen).toBe(false);
  });

  it("returns focus to its opener when closed", () => {
    useUpdateCheckStore.getState().setStatus(availableStatus());
    render(
      <>
        <button type="button">opener</button>
        <UpdateDialog />
      </>
    );
    button("opener").focus();
    act(() => useUpdateCheckStore.getState().openDialog());
    fireEvent.click(button("Close"));
    expect(button("opener")).toHaveFocus();
  });
});
