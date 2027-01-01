import { fireEvent, render, renderHook, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AboutSection } from "@components/settings/AboutSection";
import { searchSettingsCatalog } from "@components/settings/settingsSearch";
import { UpdateCheckQuestion } from "@components/shared/UpdateCheckQuestion";
import { useInboundMessageRouter } from "@messaging/inboundMessageRouter";
import { useAboutStore } from "@store/aboutStore";
import { useSettingsStore } from "@store/settingsStore";
import { useUiStore } from "@store/uiStore";
import { useUpdateCheckStore } from "@store/updateCheckStore";
import {
  SERVER_UPDATE_OPERATIONS,
  SERVER_UPDATE_STAGES,
  SERVER_UPDATE_STATUSES,
} from "@root/types/ServerUpdateTypes";
import { MESSAGE_TYPES } from "@root/types/DashboardConstants";
import {
  UPDATE_AUTOMATIC_SETTINGS,
  UPDATE_CHECK_ACTIONS,
  UPDATE_CHECK_STATUSES,
  type UpdateCheckEvaluation,
} from "@root/types/UpdateCheckTypes";
import { formatTimestamp } from "@utils/time";
import {
  receive,
  receiveStatus,
  resetUpdateCheckStore,
} from "../../fixtures/updateCheck";

const postMessage = vi.fn();

const sent = (type: string) =>
  postMessage.mock.calls
    .map(([message]) => message)
    .filter((message) => message.type === type);

const toggle = () =>
  screen.getByRole("checkbox", { name: /Check for updates automatically/ });
const checkButton = () =>
  screen.getByRole("button", { name: /Check for updates|Checking/ });
const question = () =>
  screen.queryByRole("dialog", { name: "Check for updates automatically?" });

function mount() {
  renderHook(() => useInboundMessageRouter());
  render(
    <>
      <AboutSection />
      <UpdateCheckQuestion />
    </>
  );
}

const off = {
  askConsent: false,
  automaticSetting: UPDATE_AUTOMATIC_SETTINGS.OFF,
};

describe("About tab updates", () => {
  beforeEach(() => {
    postMessage.mockReset();
    window.vscodeApi = {
      postMessage,
      getState: () => undefined,
      setState: () => undefined,
    };
    resetUpdateCheckStore();
    useAboutStore.setState({ info: null, isOpen: false });
    useUiStore.setState({
      startupReady: true,
      workspaceFolderRequired: false,
      workspaceInitRequired: false,
      showLayoutPreference: false,
    });
    useSettingsStore.setState({
      serverRestart: null,
      globalSettingsReadOnly: false,
    });
  });

  it("shows no update UI, and search finds none, without a status", () => {
    mount();

    expect(screen.queryByText("Updates")).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
    const ids = (updateCheckAvailable: boolean) => [
      ...searchSettingsCatalog("update", {
        devEnabled: false,
        updateCheckAvailable,
      }).matchIds,
    ];
    expect(ids(false)).not.toContain("updates.checkAutomatically");
    expect(ids(true)).toContain("updates.checkAutomatically");
    expect(ids(true)).toContain("landmark:about:updates");
  });

  it.each<[UpdateCheckEvaluation, string]>([
    [
      { status: UPDATE_CHECK_STATUSES.NOT_CHECKED },
      "Not checked for updates yet.",
    ],
    [
      { status: UPDATE_CHECK_STATUSES.UP_TO_DATE, latestVersion: "1.0.0" },
      "ctrlyoke is up to date.",
    ],
    [
      {
        status: UPDATE_CHECK_STATUSES.UPDATE_AVAILABLE,
        latestVersion: "1.1.0",
      },
      "A newer version is available: 1.1.0.",
    ],
    [
      {
        status: UPDATE_CHECK_STATUSES.NODE_UNSUPPORTED,
        latestVersion: "2.0.0",
        requiredNodeRange: ">=24",
      },
      "Version 2.0.0 is available, but it needs Node.js >=24. Update Node.js first.",
    ],
    [
      {
        status: UPDATE_CHECK_STATUSES.INSTALLED_NOT_RUNNING,
        installedVersion: "1.1.0",
        runningVersion: "1.0.0",
      },
      "Version 1.1.0 is installed, but 1.0.0 is still running. To finish updating, stop ctrlyoke server and start it again, or restart its service.",
    ],
  ])("describes the %o result", (evaluation, text) => {
    mount();
    receiveStatus({ ...off, evaluation });

    expect(screen.getByText(text)).toBeInTheDocument();
  });

  it("shows the server's progress and opens the dialog", () => {
    mount();
    receiveStatus({
      ...off,
      evaluation: {
        status: UPDATE_CHECK_STATUSES.UPDATE_AVAILABLE,
        latestVersion: "1.1.0",
      },
    });
    fireEvent.click(screen.getByRole("button", { name: "View update" }));
    expect(useUpdateCheckStore.getState().dialogOpen).toBe(true);

    receive({
      type: MESSAGE_TYPES.SERVER_UPDATE_STATE_UPDATED,
      state: {
        status: SERVER_UPDATE_STATUSES.INSTALLING,
        operation: SERVER_UPDATE_OPERATIONS.UPDATE,
        version: "1.1.0",
      },
    });
    expect(
      screen.getByText("Installing version 1.1.0. The server is still running.")
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "View details" })).toBeVisible();

    receive({
      type: MESSAGE_TYPES.SERVER_UPDATE_STATE_UPDATED,
      state: {
        status: SERVER_UPDATE_STATUSES.FAILED,
        operation: SERVER_UPDATE_OPERATIONS.UPDATE,
        stage: SERVER_UPDATE_STAGES.CHECK,
        message: "no",
      },
    });
    expect(
      screen.getByText("The update failed while checking the new version.")
    ).toBeInTheDocument();
  });

  it("leaves the restart steps to the dialog on a host with the service", () => {
    mount();
    receiveStatus({
      ...off,
      evaluation: {
        status: UPDATE_CHECK_STATUSES.INSTALLED_NOT_RUNNING,
        installedVersion: "1.1.0",
        runningVersion: "1.0.0",
      },
    });
    receive({
      type: MESSAGE_TYPES.SERVER_UPDATE_STATE_UPDATED,
      state: { status: SERVER_UPDATE_STATUSES.IDLE },
    });
    expect(
      screen.getByText(
        "Version 1.1.0 is installed, but 1.0.0 is still running."
      )
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "View update" })).toBeVisible();
  });

  it("has no button to the dialog when there is nothing to show", () => {
    mount();
    receiveStatus(off);
    expect(screen.queryByRole("button", { name: /View / })).toBeNull();
  });

  it("shows when the last check ran", () => {
    mount();
    receiveStatus(off);
    expect(screen.queryByText(/Last checked/)).toBeNull();

    const lastCheckedAt = Date.UTC(2026, 11, 31, 12);
    receiveStatus({ ...off, lastCheckedAt });
    expect(
      screen.getByText(`Last checked: ${formatTimestamp(lastCheckedAt)}`)
    ).toBeInTheDocument();
  });

  it("checks on request, shows the busy state, and shows a failure", () => {
    mount();
    receiveStatus(off);

    fireEvent.click(checkButton());
    expect(sent(MESSAGE_TYPES.CHECK_FOR_UPDATES)).toHaveLength(1);

    receiveStatus({ ...off, checking: true });
    expect(checkButton()).toBeDisabled();
    expect(checkButton()).toHaveTextContent("Checking…");

    receiveStatus(off);
    receive({
      type: MESSAGE_TYPES.UPDATE_CHECK_ACTION_FAILED,
      action: UPDATE_CHECK_ACTIONS.CHECK,
      error: "npm did not answer",
    });
    expect(checkButton()).toBeEnabled();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Couldn’t check for updates. npm did not answer"
    );

    fireEvent.click(checkButton());
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("asks the same question before turning checks on", () => {
    mount();
    receiveStatus(off);
    expect(question()).toBeNull();

    fireEvent.click(toggle());
    expect(question()).not.toBeNull();
    expect(toggle()).not.toBeChecked();
    expect(sent(MESSAGE_TYPES.ANSWER_UPDATE_CHECK_CONSENT)).toEqual([]);

    fireEvent.click(
      screen.getByRole("button", { name: "Yes, check automatically" })
    );
    expect(sent(MESSAGE_TYPES.ANSWER_UPDATE_CHECK_CONSENT)).toEqual([
      { type: MESSAGE_TYPES.ANSWER_UPDATE_CHECK_CONSENT, enabled: true },
    ]);
    receiveStatus({
      askConsent: false,
      automaticSetting: UPDATE_AUTOMATIC_SETTINGS.ON,
    });
    expect(toggle()).toBeChecked();
    expect(question()).toBeNull();
  });

  it("turns checks off at once, without a question", () => {
    mount();
    receiveStatus({
      askConsent: false,
      automaticSetting: UPDATE_AUTOMATIC_SETTINGS.ON,
    });

    fireEvent.click(toggle());

    expect(question()).toBeNull();
    expect(sent(MESSAGE_TYPES.ANSWER_UPDATE_CHECK_CONSENT)).toEqual([
      { type: MESSAGE_TYPES.ANSWER_UPDATE_CHECK_CONSENT, enabled: false },
    ]);
  });

  it("shows why a choice couldn't be saved", () => {
    mount();
    receiveStatus(off);

    receive({
      type: MESSAGE_TYPES.UPDATE_CHECK_ACTION_FAILED,
      action: UPDATE_CHECK_ACTIONS.CONSENT,
      error: "invalid JSON",
    });

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Couldn’t save your choice. invalid JSON"
    );
  });

  it("locks the setting, not the check, for newer settings files", () => {
    useSettingsStore.setState({ globalSettingsReadOnly: true });
    mount();
    receiveStatus(off);

    expect(toggle()).toBeDisabled();
    expect(checkButton()).toBeEnabled();
  });
});
