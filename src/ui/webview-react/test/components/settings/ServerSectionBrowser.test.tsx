import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ServerSection } from "@components/settings/ServerSection";
import { ServerRestartOverlay } from "@components/layout/ServerRestartOverlay";
import {
  HOST_KINDS,
  MESSAGE_TYPES,
  SETTING_SCOPES,
  type HostKind,
} from "@root/types/DashboardConstants";
import { CTRLYOKE_SETTINGS_DEFAULTS } from "@root/types/CtrlYokeSettings";
import type {
  FullGlobalSettings,
  RunningServerSettings,
} from "@root/types/WebviewMessageTypes";
import { useSettingsStore } from "@store/settingsStore";

const postMessage = vi.fn();

// The browser dashboard, which `isStandalone` decides at module load.
vi.mock("@hooks/useVsCodeApi", () => ({
  isStandalone: true,
  useVsCodeApi: () => ({ postMessage }),
}));

const RUNNING: RunningServerSettings = {
  port: 4747,
  fallbackPorts: [],
  bindAddress: "0.0.0.0",
  tls: { enabled: false, certPath: "", keyPath: "" },
};

function settings(
  server: Partial<FullGlobalSettings["settings"]["server"]> = {}
): FullGlobalSettings {
  return {
    settings: {
      ...CTRLYOKE_SETTINGS_DEFAULTS,
      server: {
        ...CTRLYOKE_SETTINGS_DEFAULTS.server,
        port: RUNNING.port,
        fallbackPorts: RUNNING.fallbackPorts,
        bindAddress: RUNNING.bindAddress,
        ...server,
      },
    },
    sources: {},
    isMultiRoot: false,
  };
}

function renderTab(
  server: Partial<FullGlobalSettings["settings"]["server"]> = {}
) {
  return render(
    <ServerSection
      activeScope={SETTING_SCOPES.USER}
      settings={settings(server)}
      onUpdate={vi.fn()}
      onReset={vi.fn()}
    />
  );
}

function running(hostKind: HostKind, clientIsLocal = false): void {
  useSettingsStore.setState({
    serverRunning: true,
    serverUrl: "http://192.168.1.5:4747/?token=test",
    serverRunningInfo: { hostKind, startedAt: Date.now(), settings: RUNNING },
    clientIsLocal,
    lastTokenRegenerated: null,
  });
}

describe("ServerSection in the browser dashboard", () => {
  beforeEach(() => {
    postMessage.mockClear();
    useSettingsStore.setState({
      licenseAccess: {
        isPro: false,
        hasRemoteAccess: false,
        trialEndsAt: null,
      },
      serverRestart: null,
    });
  });

  it("shows every server setting and Restart, but no Start or Stop", () => {
    running(HOST_KINDS.STANDALONE);
    const { container } = renderTab();
    expect(container.querySelector("#server-port")).not.toBeNull();
    expect(
      screen.getByRole("button", { name: /property server\.bindAddress/ })
    ).toBeInTheDocument();
    expect(screen.getByLabelText(/^Public hostname/)).toBeEnabled();
    expect(screen.getByText("HTTPS / TLS")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Restart server" })
    ).toBeEnabled();
    expect(screen.queryByRole("button", { name: "Stop server" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Start server" })).toBeNull();
  });

  it("hides Enable on launch on the CLI host, which never reads it", () => {
    running(HOST_KINDS.STANDALONE);
    const { unmount } = renderTab();
    expect(
      screen.queryByRole("checkbox", { name: /server\.autoStart/ })
    ).toBeNull();
    unmount();
    running(HOST_KINDS.VSCODE);
    renderTab();
    expect(
      screen.getByRole("checkbox", { name: /server\.autoStart/ })
    ).toBeInTheDocument();
  });

  it("restarts without asking when nothing changes this browser's address", () => {
    running(HOST_KINDS.STANDALONE);
    renderTab({ fallbackPorts: [4748] });
    expect(screen.getByTestId("server-pending-restart")).toHaveTextContent(
      "Restart the server to apply: Fallback ports."
    );
    fireEvent.click(screen.getByRole("button", { name: "Restart server" }));
    expect(postMessage).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.RESTART_SERVER,
    });
  });

  it("confirms a restart that would lock this remote browser out", () => {
    running(HOST_KINDS.STANDALONE);
    renderTab({ bindAddress: "127.0.0.1" });
    expect(
      screen.getByText(/this device can't reconnect: only a browser/i)
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Restart server" }));
    expect(postMessage).not.toHaveBeenCalled();
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveTextContent("This device can't reconnect");
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Restart server" })
    );
    expect(postMessage).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.RESTART_SERVER,
    });
  });

  it("compares the running server with the merged settings, not the selected scope", () => {
    running(HOST_KINDS.STANDALONE);
    // The User tab shows its own 4800 while a workspace value keeps 4747.
    render(
      <ServerSection
        activeScope={SETTING_SCOPES.USER}
        settings={settings({ port: 4800 })}
        effectiveSettings={settings()}
        onUpdate={vi.fn()}
        onReset={vi.fn()}
      />
    );
    expect(screen.queryByTestId("server-pending-restart")).toBeNull();
  });

  it("doesn't call a loopback bind a lockout for a browser on the same machine", () => {
    running(HOST_KINDS.STANDALONE, true);
    renderTab({ bindAddress: "127.0.0.1" });
    expect(screen.queryByText(/can't reconnect/i)).toBeNull();
  });
});

describe("ServerRestartOverlay", () => {
  beforeEach(() => {
    window.history.replaceState(null, "", "/?token=abc");
  });

  it("says where the server moved, and nothing once it is back", () => {
    useSettingsStore.setState({
      clientIsLocal: false,
      serverRestart: {
        port: 4800,
        https: false,
        loopbackOnly: false,
        tokenChanged: false,
      },
    });
    const { rerender } = render(<ServerRestartOverlay />);
    expect(
      screen.getByText("The server restarted at a new address")
    ).toBeInTheDocument();
    expect(screen.getByRole("link")).toHaveAttribute(
      "href",
      `http://${window.location.hostname}:4800/?token=abc`
    );
    useSettingsStore.setState({ serverRestart: null });
    rerender(<ServerRestartOverlay />);
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("tells a remote browser cut off by a loopback bind where to go", () => {
    useSettingsStore.setState({
      clientIsLocal: false,
      serverRestart: {
        port: 4747,
        https: false,
        loopbackOnly: true,
        tokenChanged: false,
      },
    });
    render(<ServerRestartOverlay />);
    expect(
      screen.getByText("The server now accepts only its own computer")
    ).toBeInTheDocument();
  });

  it("says an update will reload the page when the server is back", () => {
    useSettingsStore.setState({
      serverRestart: {
        port: Number(
          window.location.port ||
            (window.location.protocol === "https:" ? 443 : 80)
        ),
        https: false,
        loopbackOnly: false,
        tokenChanged: false,
        updatingToVersion: "2.0.0",
      },
    });
    render(<ServerRestartOverlay />);
    expect(
      screen.getByText(
        "Updating ctrlyoke to 2.0.0. This page reloads when it’s back."
      )
    ).toBeInTheDocument();
  });
});
