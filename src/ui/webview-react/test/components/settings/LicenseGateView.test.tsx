import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import LicenseGateView from "@components/settings/LicenseGateView";
import {
  HOSTED_LICENSE_GATE,
  LICENSE_UI,
  MESSAGE_TYPES,
} from "@root/types/DashboardConstants";
import {
  handleLicenseGateMessage,
  installLicenseGateTransport,
  readLicenseGateBootstrap,
} from "@messaging/licenseGateTransport";
import { useSettingsStore } from "@store/settingsStore";

/** A WebSocket stand-in that records what the page sends. */
class FakeSocket {
  static readonly OPEN = 1;
  static instances: FakeSocket[] = [];
  readyState = 0;
  readonly sent: string[] = [];
  private readonly listeners = new Map<
    string,
    Array<(event: unknown) => void>
  >();

  constructor(readonly url: string) {
    FakeSocket.instances.push(this);
  }

  addEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  open(): void {
    this.readyState = FakeSocket.OPEN;
    for (const listener of this.listeners.get("open") ?? []) listener({});
  }

  receive(message: unknown): void {
    for (const listener of this.listeners.get("message") ?? [])
      listener({ data: JSON.stringify(message) });
  }
}

const FREE = { isPro: false, hasRemoteAccess: false, trialEndsAt: 1 };

describe("license activation page", () => {
  beforeEach(() => {
    FakeSocket.instances = [];
    vi.stubGlobal("WebSocket", FakeSocket);
    window.history.replaceState(null, "", "/?token=secret");
    useSettingsStore.setState({ licenseAccess: FREE, licenseMachines: [] });
  });

  afterEach(() => {
    delete (window as unknown as Record<string, unknown>)[
      HOSTED_LICENSE_GATE.BOOTSTRAP_GLOBAL
    ];
  });

  it("reads the bootstrap the server injects", () => {
    expect(readLicenseGateBootstrap()).toBeUndefined();
    (window as unknown as Record<string, unknown>)[
      HOSTED_LICENSE_GATE.BOOTSTRAP_GLOBAL
    ] = { acceptsCredentials: true };
    expect(readLicenseGateBootstrap()).toEqual({ acceptsCredentials: true });
  });

  it("forwards only license requests to the gate socket", () => {
    installLicenseGateTransport({ acceptsCredentials: true });
    const socket = FakeSocket.instances[0];
    expect(socket.url).toBe(
      `ws://${window.location.host}${HOSTED_LICENSE_GATE.SOCKET_PATH}?token=secret`
    );
    socket.open();
    window.vscodeApi?.postMessage({ type: MESSAGE_TYPES.LOG_MESSAGE });
    window.vscodeApi?.postMessage({ type: MESSAGE_TYPES.READY });
    window.vscodeApi?.postMessage({
      type: MESSAGE_TYPES.ACTIVATE_LICENSE_KEY,
      key: "PRO-KEY",
    });
    expect(socket.sent.map((data) => JSON.parse(data).type)).toEqual([
      MESSAGE_TYPES.ACTIVATE_LICENSE_KEY,
    ]);
  });

  it("answers a request made while disconnected instead of leaving it pending", () => {
    installLicenseGateTransport({ acceptsCredentials: true });
    window.vscodeApi?.postMessage({
      type: MESSAGE_TYPES.ACTIVATE_LICENSE_KEY,
      key: "PRO-KEY",
    });
    expect(useSettingsStore.getState().licenseActionResult).toMatchObject({
      action: MESSAGE_TYPES.ACTIVATE_LICENSE_KEY,
      status: "error",
    });
    useSettingsStore.getState().clearLicenseActionResult();
  });

  it("reloads into the dashboard once remote access is allowed", () => {
    const reload = vi.fn();
    handleLicenseGateMessage(
      { type: MESSAGE_TYPES.LICENSE_GATE_ENTITLED },
      reload
    );
    expect(reload).toHaveBeenCalledOnce();
  });

  it("over plain HTTP disables license entry and names the secure routes", () => {
    installLicenseGateTransport({ acceptsCredentials: false });
    render(<LicenseGateView />);
    act(() => {
      FakeSocket.instances[0].open();
      FakeSocket.instances[0].receive({
        type: MESSAGE_TYPES.LICENSE_GATE_STATE,
        licenseAccess: FREE,
        acceptsCredentials: false,
      });
    });
    expect(screen.getByText(LICENSE_UI.LICENSE_GATE_INTRO)).toBeInTheDocument();
    expect(
      screen.getByText(LICENSE_UI.LICENSE_GATE_INSECURE)
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Pro license key")).toBeDisabled();
    expect(screen.getByLabelText("Offline license file")).toBeDisabled();
    expect(
      screen.queryByText(LICENSE_UI.REMOTE_ACCESS_TRIAL_AVAILABLE)
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Purchase a License" })
    ).toHaveAttribute("href", LICENSE_UI.PRICING_URL);
  });

  it("over HTTPS takes a license key", () => {
    installLicenseGateTransport({ acceptsCredentials: true });
    render(<LicenseGateView />);
    act(() => {
      FakeSocket.instances[0].open();
      FakeSocket.instances[0].receive({
        type: MESSAGE_TYPES.LICENSE_GATE_STATE,
        licenseAccess: FREE,
        acceptsCredentials: true,
      });
    });
    expect(screen.queryByText(LICENSE_UI.LICENSE_GATE_INSECURE)).toBeNull();
    expect(screen.getByLabelText("Pro license key")).toBeEnabled();
  });
});
