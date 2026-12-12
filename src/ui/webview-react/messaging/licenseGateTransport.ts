import {
  HOSTED_LICENSE_GATE,
  MESSAGE_TYPES,
} from "@root/types/DashboardConstants";
import type {
  LicenseAccessState,
  LicenseActionResultMessage,
  LicenseGateBootstrap,
  LicenseMachineSummary,
} from "@root/types/WebviewMessageTypes";
import { useSettingsStore } from "@store/settingsStore";

/**
 * Transport for the license activation page, which the hosted server serves
 * to a remote browser without Pro or an active trial. It stands in for the
 * standalone shim: it talks only to `/ws/license`, never to the dashboard
 * socket, and forwards only the license requests that socket accepts.
 */

/** The requests the activation page sends; everything else stays local. */
const OUTBOUND_TYPES: ReadonlySet<string> = new Set([
  MESSAGE_TYPES.ACTIVATE_LICENSE_KEY,
  MESSAGE_TYPES.IMPORT_LICENSE_FILE,
  MESSAGE_TYPES.REQUEST_LICENSE_MACHINES,
  MESSAGE_TYPES.DEACTIVATE_LICENSE_MACHINE,
]);

export interface LicenseGateConnection {
  connected: boolean;
  acceptsCredentials: boolean;
}

/** The page global the hosted server injects, when this is the activation page. */
export function readLicenseGateBootstrap(): LicenseGateBootstrap | undefined {
  if (typeof window === "undefined") return undefined;
  const value: unknown = (window as unknown as Record<string, unknown>)[
    HOSTED_LICENSE_GATE.BOOTSTRAP_GLOBAL
  ];
  if (!value || typeof value !== "object") return undefined;
  const { acceptsCredentials } = value as Partial<LicenseGateBootstrap>;
  return { acceptsCredentials: acceptsCredentials === true };
}

let connection: LicenseGateConnection = {
  connected: false,
  acceptsCredentials: false,
};
const listeners = new Set<() => void>();

function setConnection(next: Partial<LicenseGateConnection>): void {
  connection = { ...connection, ...next };
  for (const listener of listeners) listener();
}

export function subscribeLicenseGateConnection(
  listener: () => void
): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getLicenseGateConnection(): LicenseGateConnection {
  return connection;
}

/** Applies one message from the gate socket to the settings store. */
export function handleLicenseGateMessage(
  message: unknown,
  reload: () => void = () => window.location.reload()
): void {
  if (!message || typeof message !== "object") return;
  const data = message as Record<string, unknown>;
  const store = useSettingsStore.getState();
  switch (data.type) {
    case MESSAGE_TYPES.LICENSE_GATE_STATE:
      store.setLicenseAccess(data.licenseAccess as LicenseAccessState);
      setConnection({ acceptsCredentials: data.acceptsCredentials === true });
      return;
    case MESSAGE_TYPES.LICENSE_GATE_ENTITLED:
      // The server is already listening where it was asked to, so a reload
      // gets the full dashboard without restarting anything.
      reload();
      return;
    case MESSAGE_TYPES.LICENSE_MACHINES_UPDATED:
      store.setLicenseMachines(
        (data.machines as LicenseMachineSummary[] | undefined) ?? []
      );
      return;
    case MESSAGE_TYPES.LICENSE_ACTION_RESULT:
      store.setLicenseActionResult({
        action: String(data.action),
        status: data.status as LicenseActionResultMessage["status"],
        message: String(data.message),
      });
      return;
  }
}

function socketUrl(): string {
  const token = new URLSearchParams(window.location.search).get("token") ?? "";
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${protocol}//${window.location.host}${HOSTED_LICENSE_GATE.SOCKET_PATH}?token=${encodeURIComponent(token)}`;
}

/**
 * Connects to the gate socket and installs `window.vscodeApi` over it, so
 * the shared license UI posts its requests unchanged. Reconnects after a drop.
 */
export function installLicenseGateTransport(
  bootstrap: LicenseGateBootstrap
): void {
  setConnection({ acceptsCredentials: bootstrap.acceptsCredentials });
  let socket: WebSocket | undefined;

  const connect = (): void => {
    const ws = new WebSocket(socketUrl());
    socket = ws;
    ws.addEventListener("open", () => setConnection({ connected: true }));
    ws.addEventListener("message", (event: MessageEvent) => {
      try {
        handleLicenseGateMessage(JSON.parse(String(event.data)));
      } catch {
        // The server sends only JSON; a frame that isn't is ignored. There is
        // no log channel to report it on: this page has no dashboard socket.
      }
    });
    ws.addEventListener("close", () => {
      if (socket !== ws) return;
      setConnection({ connected: false });
      window.setTimeout(connect, HOSTED_LICENSE_GATE.RECONNECT_DELAY_MS);
    });
  };

  window.vscodeApi = {
    postMessage: (message: unknown) => {
      const type = (message as { type?: unknown } | null)?.type;
      if (typeof type !== "string" || !OUTBOUND_TYPES.has(type)) return;
      if (socket?.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify(message));
        return;
      }
      // The page is waiting on this request; answer it rather than leave a
      // button spinning while the socket reconnects.
      handleLicenseGateMessage({
        type: MESSAGE_TYPES.LICENSE_ACTION_RESULT,
        action: type,
        status: "error",
        message: "Not connected to ctrlyoke. Reconnecting…",
      });
    },
    getState: () => undefined,
    setState: () => undefined,
  };
  connect();
}
