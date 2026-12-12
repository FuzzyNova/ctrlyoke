import type { IncomingMessage } from "http";
import type { Duplex } from "stream";
import { WebSocketServer, WebSocket, type RawData } from "ws";
import type { Disposable } from "../core/HostPorts";
import type { Entitlement } from "../license/LicenseService";
import {
  readLicenseAccessState,
  type LicenseAccessReader,
} from "../license/LicenseAccess";
import {
  HOSTED_LICENSE_GATE,
  LICENSE_UI,
  MESSAGE_TYPES,
} from "../types/DashboardConstants";
import type {
  ActivateLicenseKeyMessage,
  DeactivateLicenseMachineMessage,
  ImportLicenseFileMessage,
  LicenseAccessState,
  LicenseActionResultMessage,
  LicenseGateEntitledMessage,
  LicenseGateStateMessage,
} from "../types/WebviewMessageTypes";
import {
  createDashboardClientContext,
  type DashboardClientContext,
} from "../ui/DashboardClientContext";
import {
  LicenseSettingsHandlers,
  type LicenseActionService,
} from "../ui/LicenseSettingsHandlers";
import { getErrorMessage } from "../utils/ErrorUtils";
import { Log } from "../utils/Log";

/** What the license activation page needs from the license service. */
export interface HostedLicenseGateService
  extends LicenseActionService, LicenseAccessReader {
  onDidChangeEntitlement(
    listener: (entitlement: Entitlement) => void
  ): Disposable;
}

/**
 * The only requests the activation page accepts: the License Activation Page
 * functions of LICENSE 2.5 §1. Anything else is refused, so a gated client can
 * never reach a workflow, workspace or settings handler through this socket.
 */
const GATE_REQUEST_TYPES = [
  MESSAGE_TYPES.ACTIVATE_LICENSE_KEY,
  MESSAGE_TYPES.IMPORT_LICENSE_FILE,
  MESSAGE_TYPES.REQUEST_LICENSE_MACHINES,
  MESSAGE_TYPES.DEACTIVATE_LICENSE_MACHINE,
] as const;

type GateRequestType = (typeof GATE_REQUEST_TYPES)[number];

type GateRequest =
  | ActivateLicenseKeyMessage
  | ImportLicenseFileMessage
  | { type: typeof MESSAGE_TYPES.REQUEST_LICENSE_MACHINES }
  | DeactivateLicenseMachineMessage;

/** Requests that carry a license key or license file. */
const CREDENTIAL_REQUEST_TYPES: ReadonlySet<GateRequestType> = new Set([
  MESSAGE_TYPES.ACTIVATE_LICENSE_KEY,
  MESSAGE_TYPES.IMPORT_LICENSE_FILE,
]);

const FREE_ACCESS: LicenseAccessState = {
  isPro: false,
  hasRemoteAccess: false,
  trialEndsAt: null,
};

interface GateSocket {
  readonly acceptsCredentials: boolean;
  readonly context: DashboardClientContext;
  /** Times of this socket's recent license requests, oldest first. */
  readonly requestTimes: number[];
}

function isGateRequestType(type: unknown): type is GateRequestType {
  return GATE_REQUEST_TYPES.some((allowed) => allowed === type);
}

function parseMessage(data: RawData): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(data.toString());
    return parsed && typeof parsed === "object"
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

function parseGateRequest(
  message: Record<string, unknown>
): GateRequest | undefined {
  if (!isGateRequestType(message.type)) return undefined;
  switch (message.type) {
    case MESSAGE_TYPES.ACTIVATE_LICENSE_KEY:
      return typeof message.key === "string"
        ? { type: message.type, key: message.key }
        : undefined;
    case MESSAGE_TYPES.IMPORT_LICENSE_FILE:
      return typeof message.blob === "string"
        ? { type: message.type, blob: message.blob }
        : undefined;
    case MESSAGE_TYPES.REQUEST_LICENSE_MACHINES:
      return { type: message.type };
    case MESSAGE_TYPES.DEACTIVATE_LICENSE_MACHINE:
      return typeof message.machineId === "string"
        ? { type: message.type, machineId: message.machineId }
        : undefined;
  }
}

/**
 * Serves the license activation page's socket (`/ws/license`). It owns its own
 * WebSocketServer and is never registered with the dashboard broadcast hub,
 * so no workflow, terminal or workspace message can reach a gated client
 * through a forgotten filter. License actions go through the same
 * {@link LicenseSettingsHandlers} the dashboard uses.
 */
export class HostedLicenseGateEndpoint {
  private readonly wss: WebSocketServer;
  private readonly sockets = new Map<WebSocket, GateSocket>();
  private readonly handlers: LicenseSettingsHandlers;
  private readonly entitlementSubscription: Disposable | undefined;
  private nextSocketId = 1;

  constructor(
    private readonly service: HostedLicenseGateService | undefined,
    private readonly now: () => number = Date.now
  ) {
    this.handlers = new LicenseSettingsHandlers(service);
    this.wss = new WebSocketServer({
      noServer: true,
      maxPayload: HOSTED_LICENSE_GATE.MAX_PAYLOAD_BYTES,
    });
    this.wss.on("error", (error: Error) => {
      Log.warn(`[HostedLicenseGate] WebSocket server error: ${error.message}`);
    });
    this.entitlementSubscription = service?.onDidChangeEntitlement(() => {
      for (const ws of this.sockets.keys()) void this.publishState(ws);
    });
  }

  /**
   * Accepts an already-authenticated upgrade. `acceptsCredentials` is false
   * for a remote client over plain HTTP: such a page shows license status but
   * never receives a license key or file.
   */
  handleUpgrade(
    req: IncomingMessage,
    socket: Duplex,
    head: Buffer,
    acceptsCredentials: boolean
  ): void {
    this.wss.handleUpgrade(req, socket, head, (ws) =>
      this.accept(ws, acceptsCredentials)
    );
  }

  get connectionCount(): number {
    return this.sockets.size;
  }

  dispose(): void {
    this.entitlementSubscription?.dispose();
    for (const ws of this.sockets.keys()) ws.terminate();
    this.sockets.clear();
    this.wss.close();
  }

  private accept(ws: WebSocket, acceptsCredentials: boolean): void {
    const send = (message: unknown): void => {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
    };
    this.sockets.set(ws, {
      acceptsCredentials,
      context: createDashboardClientContext(
        `license-gate:${this.nextSocketId++}`,
        send
      ),
      requestTimes: [],
    });
    ws.on("message", (data) => void this.handleMessage(ws, data));
    ws.on("close", () => this.sockets.delete(ws));
    ws.on("error", (error: Error) => {
      Log.warn(`[HostedLicenseGate] socket error: ${error.message}`);
      this.sockets.delete(ws);
    });
    void this.publishState(ws);
  }

  private async handleMessage(ws: WebSocket, data: RawData): Promise<void> {
    const gate = this.sockets.get(ws);
    if (!gate) return;
    const message = parseMessage(data);
    const request = message ? parseGateRequest(message) : undefined;
    if (!request) {
      const action = typeof message?.type === "string" ? message.type : "";
      this.refuse(gate, action, LICENSE_UI.LICENSE_GATE_UNSUPPORTED);
      return;
    }
    if (
      CREDENTIAL_REQUEST_TYPES.has(request.type) &&
      !gate.acceptsCredentials
    ) {
      this.refuse(gate, request.type, LICENSE_UI.LICENSE_GATE_HTTPS_REQUIRED);
      return;
    }
    if (!this.admitRequest(gate)) {
      this.refuse(gate, request.type, LICENSE_UI.LICENSE_GATE_RATE_LIMITED);
      return;
    }
    try {
      await this.dispatch(request, gate.context);
    } catch (error) {
      Log.warn(
        `[HostedLicenseGate] ${request.type} failed: ${getErrorMessage(error)}`
      );
    }
    await this.publishState(ws);
  }

  private dispatch(
    request: GateRequest,
    ctx: DashboardClientContext
  ): Promise<void> {
    switch (request.type) {
      case MESSAGE_TYPES.ACTIVATE_LICENSE_KEY:
        return this.handlers.handleActivateLicenseKey(request, ctx);
      case MESSAGE_TYPES.IMPORT_LICENSE_FILE:
        return this.handlers.handleImportLicenseFile(request, ctx);
      case MESSAGE_TYPES.REQUEST_LICENSE_MACHINES:
        return this.handlers.handleRequestLicenseMachines(ctx);
      case MESSAGE_TYPES.DEACTIVATE_LICENSE_MACHINE:
        return this.handlers.handleDeactivateLicenseMachine(request, ctx);
    }
  }

  /** Sliding-window limit: a leaked token must not let anyone hammer Keygen. */
  private admitRequest(gate: GateSocket): boolean {
    const now = this.now();
    const windowStart = now - HOSTED_LICENSE_GATE.RATE_WINDOW_MS;
    while (
      gate.requestTimes.length > 0 &&
      gate.requestTimes[0] <= windowStart
    ) {
      gate.requestTimes.shift();
    }
    if (
      gate.requestTimes.length >= HOSTED_LICENSE_GATE.MAX_REQUESTS_PER_WINDOW
    ) {
      return false;
    }
    gate.requestTimes.push(now);
    return true;
  }

  private refuse(gate: GateSocket, action: string, message: string): void {
    const result: LicenseActionResultMessage = {
      type: MESSAGE_TYPES.LICENSE_ACTION_RESULT,
      action,
      status: "error",
      message,
    };
    gate.context.postMessage(result);
  }

  /**
   * Sends the page its license state, or tells it to load the dashboard once
   * remote access is allowed. Reading the state never starts the trial.
   */
  private async publishState(ws: WebSocket): Promise<void> {
    const gate = this.sockets.get(ws);
    if (!gate) return;
    let licenseAccess = FREE_ACCESS;
    if (this.service) {
      try {
        licenseAccess = await readLicenseAccessState(this.service);
      } catch (error) {
        Log.warn(
          `[HostedLicenseGate] could not read license state: ${getErrorMessage(error)}`
        );
      }
    }
    if (licenseAccess.hasRemoteAccess) {
      const entitled: LicenseGateEntitledMessage = {
        type: MESSAGE_TYPES.LICENSE_GATE_ENTITLED,
      };
      gate.context.postMessage(entitled);
      return;
    }
    const state: LicenseGateStateMessage = {
      type: MESSAGE_TYPES.LICENSE_GATE_STATE,
      licenseAccess,
      acceptsCredentials: gate.acceptsCredentials,
    };
    gate.context.postMessage(state);
  }
}
