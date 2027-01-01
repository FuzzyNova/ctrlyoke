import express from "express";
import type { OutputAttemptRef } from "../types/OutputHistoryTypes";
import { createHmac, randomBytes, timingSafeEqual } from "crypto";
import { WebSocketServer, WebSocket } from "ws";
import {
  createServer as createHttpServer,
  request as httpRequest,
  Server,
} from "http";
import {
  createServer as createHttpsServer,
  request as httpsRequest,
} from "https";
import * as path from "path";
import { resolvedPathKey } from "../utils/PathCasing";
import * as fs from "fs";
import * as os from "os";
import { StringDecoder } from "string_decoder";
import { Transform, type TransformCallback } from "stream";
import type { WorkflowOrchestrator } from "../core/WorkflowOrchestrator";
import type { FileWatcher, FileWatcherFactory } from "../core/HostPorts";
import type { DashboardClientEndpoint } from "../ui/DashboardClientEndpoint";
import type { IDashboardRegistryEvents } from "../types/IDashboardRegistryEvents";
import type { IDashboardSink } from "../types/IDashboardSink";
import type { HarnessUsageSnapshot } from "../types/UsageTypes";
import type {
  WorkflowViewAddress,
  ParallelGroupDefinition,
  WorktreeRunProjection,
  RunnerHostIdentity,
  CoordinationScopeSnapshot,
} from "../types/CtrlYokeTypes";
import type { WorkflowSummary, WorkflowStep } from "../types/CtrlYokeTypes";
import type {
  CliEvent,
  FinalStepStatusDetails,
  CliOutput,
  HeadlessApprovalRequestMessage,
  HeadlessControlTargetMessage,
  HostedClientInfoMessage,
  HostedServerRunningInfo,
  LicenseGateBootstrap,
  RunningServerSettings,
  ServerPortFallbackInfo,
  ServerRestartingMessage,
  UndoExecutionTarget,
  UserFeedbackMessage,
} from "../types/WebviewMessageTypes";
import { DashboardBroadcastHub } from "../ui/DashboardBroadcastHub";
import {
  cliPromptsExtendedMessage,
  cliWatchOutputMessage,
  coordinationScopeUpdatedMessage,
  workflowAddedMessage,
  workflowDismissedMessage,
  workflowSummaryUpdatedMessage,
} from "../ui/DashboardProviderMessages";
import {
  BROWSER_NOTIFICATION_MODES,
  HOSTED_CLIENT_ACCESS,
  HOSTED_LICENSE_GATE,
  type HostedClientAccess,
  LICENSE_UI,
  HOSTED_ICON_FILES,
  HOSTED_ICON_PATHS,
  HOSTED_CERT_DOWNLOAD,
  HOSTED_CONNECTION_LIVENESS,
  MESSAGE_TYPES,
  BROWSER_CLIENT_PREFIX,
  LANGUAGE_SERVER_REQUEST_ORIGINS,
  type FinalStepPhase,
  type ExecutionPhase,
  type HarnessId,
  type ExecutionMode,
  type StepStatus,
  type StatusMessageSeverity,
  BOOLEAN_STRING_VALUES,
  WORKSPACE_SEARCH_SCOPES,
  NETWORK_INTERFACE_FAMILIES,
  THEME_KIND_BODY_CLASSES,
  THEME_KIND_CSS_VAR,
  VSCODE_THEME_BODY_CLASSES,
  isThemeKind,
  SERVER_THEME_MODES,
  type HostKind,
  type ServerThemeMode,
  SERVER_BIND_ADDRESSES,
  WORKSPACE_MEDIA_GIT_INDEX_REF,
  WORKSPACE_MEDIA_KINDS,
  NODE_ERROR_CODES,
  HOSTED_TOKEN_HEADER,
} from "../types/DashboardConstants";
import type { WorkspaceSnapshot } from "../types/OutputHistoryTypes";
import { PostMessageDashboardSink } from "../ui/PostMessageDashboardSink";
import { findWorkflowFilesInWorkspace } from "../utils/WorkflowFileDiscovery";
import { workspaceGitRoot } from "../utils/GitUtils";
import { Log } from "../utils/Log";
import { configService } from "../config/CtrlYokeConfigService";
import { createHostedHarnessStatusUpdate } from "./HostedServerMessageFactory";
import {
  buildPromptCompletionNotification,
  buildTestNotificationEvent,
  buildWorkflowCompletionNotification,
  isWorkflowCompletionTransition,
  type CtrlYokeNotificationEvent,
} from "../core/notifications/NotificationEventFactory";
import { CompletionNotificationTracker } from "../ui/notifications/CompletionNotificationTracker";
import { buildHostedServiceWorkerScript } from "./HostedServiceWorkerScript";
import { buildHostedStandaloneShimScript } from "./HostedStandaloneShimScript";
import { projectKey } from "../utils/ProjectStatePaths";
import { colorizeSvg, resolveHostedIconColors } from "./IconColorizer";
import {
  WebPushService,
  PushAccessDeniedError,
  type WebPushSubscriptionPayload,
} from "./WebPushService";
import { pngIconService } from "./PngIconService";
import {
  HostedWorkspaceViewerService,
  WorkspaceViewerRefusedError,
  MAX_FILE_SIZE,
  RedactionMarkerSaveError,
  WorkspaceFileConflictError,
  WorkspaceMediaError,
  WORKSPACE_RAW_MEDIA_SOURCE_KINDS,
  WORKSPACE_VIEWER_PATH_NOT_ALLOWED,
} from "./HostedWorkspaceViewerService";
import {
  HTTP_BYTE_RANGE_RESULT_KINDS,
  parseHttpByteRange,
} from "./HttpByteRange";
import { parseWorkspaceTreeQuery } from "./WorkspaceTreeRoute";
import {
  optionalNonEmptyQueryString,
  optionalTrimmedQueryString,
  parseHostedRoutePagingParams,
} from "./HostedRouteParams";
import { WorkspaceTreeHttpError } from "./WorkspaceTreeErrors";
import type {
  WorkspaceDeleteRequest,
  WorkspaceCopyRequest,
  WorkspaceMoveRequest,
  WorkspaceGenerateCommitMessageResponse,
  WorkspaceFileHistoryDiffResponse,
  WorkspaceGitRefDiffPageResponse,
  WorkspaceGitRefDiffResponse,
  WorkspaceSearchScope,
} from "../types/HostedWorkspaceViewerTypes";
import type { ResolverWorkspaceFolder } from "../platform/WorkspaceRootResolver";
import { secretRedactionService } from "../utils/SecretRedactionService";
import { installSecretRedactionMiddleware } from "./SecretRedactionMiddleware";

import { buildHostedErrorPage } from "./HostedErrorPageTemplate";
import {
  HostedLicenseGateEndpoint,
  type HostedLicenseGateService,
} from "./HostedLicenseGateEndpoint";
import type { HostedThemeDefaults } from "./HostedThemeDefaults";
import { CTRLYOKE_VERSION, IS_DEV_MODE } from "../utils/BuildConfig";
import {
  bytesToMb,
  noteMemoryActivity,
  registerMemoryContext,
} from "../utils/MemoryDiagnostics";
import {
  ConfigurationUtils,
  PATH_CONSTANTS,
} from "../utils/ConfigurationUtils";
import { ExternalRootsTrustStore } from "../config/ExternalRootsTrustStore";
import type { WorkspaceFileResponse } from "../types/HostedWorkspaceViewerTypes";
import { oneTimeFileGrantRegistry } from "../utils/OneTimeFileGrantRegistry";
import {
  isLoopbackBindAddress,
  isLoopbackClientAddress,
} from "../utils/NetworkUtils";
import type { HarnessAvailabilityReport } from "../types/WebviewMessageTypes";
import { LanguageIntelligenceHost } from "./lsp/LanguageIntelligenceHost";
import { EmptyLanguageServerBackend } from "./lsp/LanguageServerBackend";
import type { JsonRpcMessage } from "./lsp/LspProtocol";
import { getErrorMessage, hasErrnoCode } from "../utils/ErrorUtils";

const THEME_VAR_KEY_PATTERN = /^--[A-Za-z0-9_-]+$/;
const SIBLING_SERVER_PROBE_TIMEOUT_MS = 1000;
const DEFAULT_JSON_BODY_LIMIT = "64kb";
// SAVE_PASTED_IMAGE and SAVE_DROPPED_FILE allow 15 MiB of decoded data. The base64 JSON
// message is about 20 MiB; 24 MiB leaves room for the message envelope while
// bounding inbound WebSocket buffering well below ws's 100 MiB default.
const HOSTED_WEBSOCKET_MAX_PAYLOAD_BYTES = 24 * 1024 * 1024;
/**
 * permessage-deflate for the dashboard socket. `ws` leaves it off by default,
 * which shipped multi-megabyte RUN_VIEW_LOADED snapshots and the ~1 MB
 * RECENT_WORKFLOWS list raw — over a phone's cellular link that alone took
 * 20–100 s per connect. Run-view JSON compresses ~4x; level 3 gets nearly
 * all of level 6's ratio for half its CPU (measured on a 7.9 MB timeline:
 * 1.83 MB in 80 ms vs 1.63 MB in 163 ms). Frames under the threshold
 * (heartbeats, terminal keystrokes) are sent uncompressed.
 */
const HOSTED_WEBSOCKET_PER_MESSAGE_DEFLATE = {
  threshold: 1024,
  zlibDeflateOptions: { level: 3 },
} as const;
const JSON_STRING_MAX_BYTE_EXPANSION_FACTOR = 6;
const WORKSPACE_FILE_JSON_METADATA_HEADROOM_BYTES = 4 * 1024;
const WORKSPACE_FILE_JSON_BODY_LIMIT_BYTES =
  MAX_FILE_SIZE * JSON_STRING_MAX_BYTE_EXPANSION_FACTOR +
  WORKSPACE_FILE_JSON_METADATA_HEADROOM_BYTES;
const WORKSPACE_FILE_ROUTE_PATH = "/api/workspace-viewer/file";
const SERVER_IDENTITY_ROUTE_PATH = "/api/server-identity";
const WORKSPACE_RAW_MEDIA_ROUTE_PATH = "/api/workspace-viewer/raw";
const HTTP_HEADERS = {
  RANGE: "range",
  CONTENT_TYPE: "Content-Type",
  CONTENT_RANGE: "Content-Range",
  CONTENT_LENGTH: "Content-Length",
  CACHE_CONTROL: "Cache-Control",
  ETAG: "ETag",
  ACCEPT_RANGES: "Accept-Ranges",
  CONTENT_DISPOSITION: "Content-Disposition",
  CONTENT_SECURITY_POLICY: "Content-Security-Policy",
  CONTENT_TYPE_OPTIONS: "X-Content-Type-Options",
} as const;
const RAW_MEDIA_CACHE_POLICIES = {
  WORKING_TREE: "no-cache",
  INDEX: "no-cache",
  COMMIT: "private, max-age=31536000, immutable",
} as const;
const RAW_MEDIA_NOT_MODIFIED_STATUS = 304;
const RAW_MEDIA_PARTIAL_STATUS = 206;
const RAW_MEDIA_RANGE_NOT_SATISFIABLE_STATUS = 416;
const RAW_MEDIA_SANDBOX_POLICY = "sandbox";
const RAW_MEDIA_INLINE_DISPOSITION = "inline";
const RAW_MEDIA_NOSNIFF = "nosniff";

function escapeHtmlAttribute(value: string): string {
  return value.replace(/[&"'<>]/g, (character) => {
    switch (character) {
      case "&":
        return "&amp;";
      case '"':
        return "&quot;";
      case "'":
        return "&#39;";
      case "<":
        return "&lt;";
      default:
        return "&gt;";
    }
  });
}

function createServerIdentityProof(
  token: string,
  nonce: string,
  workspaceRoot: string,
  port: number
): string {
  return createHmac("sha256", token)
    .update(`${nonce}\n${resolvedPathKey(workspaceRoot)}\n${port}`)
    .digest("hex");
}

function timingSafeStringEqual(left: unknown, right: string): boolean {
  if (typeof left !== "string") return false;
  const leftBytes = Buffer.from(left);
  const rightBytes = Buffer.from(right);
  return (
    leftBytes.length === rightBytes.length &&
    timingSafeEqual(leftBytes, rightBytes)
  );
}

export function maskHostedServerUrlToken(url: string): string {
  return url.replace(/([?&]token=)[^&#]*/i, "$1…");
}

function redactHostedTransportMessage(message: unknown): unknown {
  return secretRedactionService.redactValue(message);
}

/** Hosted sends at least this large are noted for the memory watchdog. */
const LARGE_HOSTED_SEND_BYTES = 1024 * 1024;

/**
 * Theme vars are spliced verbatim into a server-rendered `<style>` block
 * served to every hosted-dashboard visitor (see buildThemeStyleBlock). Only
 * well-formed CSS custom-property names are kept, and any value containing
 * `<`/`>` is dropped — that's the only way to break out of a `<style>`
 * element's raw-text content model into a new tag/script.
 */
export function sanitizeThemeVars(
  vars: Record<string, string>
): Record<string, string> {
  const safe: Record<string, string> = {};
  for (const [key, value] of Object.entries(vars)) {
    if (
      typeof value === "string" &&
      THEME_VAR_KEY_PATTERN.test(key) &&
      !/[<>]/.test(value)
    ) {
      safe[key] = value;
    }
  }
  return safe;
}

/**
 * Sanitize a client-supplied stable clientId (the browser's persisted tabId) before
 * it is adopted as a server-side client identity. The id is used as a map key and
 * broadcast to every connected client, so it is restricted to a conservative
 * charset and length. Returns null when nothing usable remains (caller then mints a
 * per-connection fallback id).
 */
export function sanitizeBrowserClientId(
  supplied: string | null
): string | null {
  const sanitized = supplied
    ? supplied.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64)
    : "";
  return sanitized || null;
}

export interface HostedServerOptions {
  hub: DashboardBroadcastHub;
  endpoint: DashboardClientEndpoint;
  getOrchestrator: () => WorkflowOrchestrator;
  port: number;
  fallbackPorts: number[];
  strictPort?: boolean;
  bindAddress: string;
  tls?: { certPath: string; keyPath: string };
  workspaceRoot: string;
  namedWorkspaceRoots: ResolverWorkspaceFolder[];
  token: string;
  remoteAccess: {
    canUse: () => Promise<boolean>;
    begin: () => Promise<boolean>;
    onBlocked: () => void;
    /**
     * Serves the license activation page that a remote client without Pro
     * or an active trial gets in place of the dashboard. Without it the page
     * still loads, but it can only show the Free tier.
     */
    licenseService?: HostedLicenseGateService;
  };
  runnerHostIdentity?: RunnerHostIdentity;
  onSiblingServerDetected?: (url: string) => void;
  hostKind: HostKind;
  themeDefaults: HostedThemeDefaults;
  fileWatcherFactory: FileWatcherFactory;
  languageIntelligenceHost?: LanguageIntelligenceHost;
  /**
   * The saved server settings these options were built from, reported to the
   * dashboard so it can list the changes a restart would apply.
   */
  startedWith?: RunningServerSettings;
}

function createSecretRedactingLineTransform(): Transform {
  const decoder = new StringDecoder("utf8");
  let pending = "";
  const redactCompleteLines = (text: string): string => {
    const lines = text.split("\n");
    pending = lines.pop() ?? "";
    return lines
      .map((line) => secretRedactionService.redactText(`${line}\n`))
      .join("");
  };
  return new Transform({
    transform(
      chunk: Buffer,
      _encoding: BufferEncoding,
      callback: TransformCallback
    ) {
      callback(null, redactCompleteLines(decoder.write(chunk)));
    },
    flush(callback: TransformCallback) {
      const finalText = `${pending}${decoder.end()}`;
      if (finalText)
        callback(null, secretRedactionService.redactText(finalText));
      else callback();
    },
  });
}

export class CtrlYokeHostedServer
  implements IDashboardRegistryEvents, IDashboardSink
{
  /**
   * When a new client connects we probe all existing sockets for liveness and
   * reap any that don't respond within this grace window — far faster than the
   * 30s steady-state heartbeat. This is what lets a freshly opened tab take over
   * control quickly after the previous tab closed: iOS Safari often fails to send
   * a WebSocket close (or run `pagehide`) on tab close, so without this the dead
   * tab lingers as the recorded controller for up to ~60s and the new tab is
   * stuck in view-only mode. Generous enough to tolerate high mobile RTT; a
   * backgrounded tab that gets reaped simply reconnects when it returns.
   */
  private static readonly NEW_CONNECTION_LIVENESS_PROBE_GRACE_MS = 3000;

  private app = express();
  private httpServer: Server;
  private wss: WebSocketServer;
  private lspWss: WebSocketServer;
  private readonly licenseGate: HostedLicenseGateEndpoint;
  private connections = new Set<WebSocket>();
  private readonly unregisterMemoryContext: () => void;
  private readonly socketLiveness = new WeakMap<WebSocket, boolean>();
  private readonly socketLastProtocolPongAt = new WeakMap<WebSocket, number>();
  private readonly socketLastApplicationAckAt = new WeakMap<
    WebSocket,
    number
  >();
  private readonly socketTerminationCauses = new WeakMap<WebSocket, string>();
  /**
   * Per-socket clientId (the stable browser tag). Multiple sockets can briefly
   * share a tag when a reopened PWA/tab reconnects before the stale socket's close
   * is detected; this lets the close handler tell "last socket for this client
   * left" from "a stale duplicate closed while the client is still connected".
   */
  private readonly socketClientTags = new WeakMap<WebSocket, string>();
  private heartbeatInterval: ReturnType<typeof setInterval> | undefined;
  private nextApplicationHeartbeatId = 1;
  private readonly completionTracker = new CompletionNotificationTracker();
  private cachedThemeVars: Record<string, string> = {};
  private nextConnectionId = 1;
  private readonly sink: PostMessageDashboardSink;
  private readonly webPushService: WebPushService;
  private readonly isTls: boolean;
  private readonly tlsCertPath: string | undefined;
  private publicUrl?: string;
  private readonly startedWith?: RunningServerSettings;
  private startedAt?: number;
  private availableIps: string[] = [];
  private requestedPort?: number;
  private portFellBack = false;
  private devServerUrlFileOwned = false;
  private readonly viewerService: HostedWorkspaceViewerService;
  private readonly languageIntelligenceHost: LanguageIntelligenceHost;
  private readonly fileWatcherFactory: FileWatcherFactory;
  private readonly fileWatchers = new Map<
    string,
    { watcher: FileWatcher; clients: Map<string, string> }
  >();
  private readonly watchedFilesByClient = new Map<string, string>();
  private readonly canUseRemoteAccess: (() => Promise<boolean>) | undefined;
  private readonly beginRemoteAccess: (() => Promise<boolean>) | undefined;
  private readonly onRemoteAccessBlocked: (() => void) | undefined;
  private remoteAccessUpsellShown = false;
  private disposed = false;
  private readonly hub: DashboardBroadcastHub;
  private readonly dashboardClient: DashboardClientEndpoint;
  private readonly getOrchestrator: () => WorkflowOrchestrator;
  private port: number;
  private readonly workspaceRoot: string;
  private readonly workspaceKey: string;
  private readonly token: string;
  private bindAddress: string;
  private readonly fallbackPorts: number[];
  private readonly strictPort: boolean;
  private readonly onSiblingServerDetected?: (url: string) => void;
  private readonly hostKind: HostKind;
  private readonly themeDefaults: HostedThemeDefaults;

  constructor(options: HostedServerOptions) {
    const {
      hub,
      endpoint,
      getOrchestrator,
      port,
      fallbackPorts,
      strictPort,
      bindAddress,
      tls,
      workspaceRoot,
      namedWorkspaceRoots,
      token,
      remoteAccess,
      runnerHostIdentity,
      onSiblingServerDetected,
      hostKind,
      themeDefaults,
      fileWatcherFactory,
      languageIntelligenceHost,
      startedWith,
    } = options;
    if (token.length === 0) {
      throw new Error("Hosted server access token must not be empty.");
    }
    this.hub = hub;
    this.dashboardClient = endpoint;
    this.getOrchestrator = getOrchestrator;
    this.port = port;
    this.fallbackPorts = fallbackPorts;
    this.strictPort = strictPort ?? false;
    this.bindAddress = bindAddress;
    this.workspaceRoot = workspaceRoot;
    this.workspaceKey = projectKey(workspaceRoot);
    this.token = token;
    this.onSiblingServerDetected = onSiblingServerDetected;
    this.hostKind = hostKind;
    this.startedWith = startedWith;
    this.themeDefaults = themeDefaults;
    this.fileWatcherFactory = fileWatcherFactory;
    this.languageIntelligenceHost =
      languageIntelligenceHost ??
      new LanguageIntelligenceHost({
        backend: new EmptyLanguageServerBackend(),
        workspaceRoot,
        namedWorkspaceRoots,
        isWorkspaceTrusted: () => true,
      });
    this.canUseRemoteAccess = remoteAccess.canUse;
    this.beginRemoteAccess = remoteAccess.begin;
    this.onRemoteAccessBlocked = remoteAccess.onBlocked;
    this.licenseGate = new HostedLicenseGateEndpoint(
      remoteAccess.licenseService
    );
    this.sink = new PostMessageDashboardSink((msg) => this.broadcast(msg));
    this.webPushService = new WebPushService({
      workspaceKey: this.workspaceKey,
      canUseRemoteAccess: () => this.resolveRemoteAccess(),
      onAccessBlocked: () => this.notifyRemoteAccessBlocked(),
    });
    this.viewerService = new HostedWorkspaceViewerService(
      workspaceRoot,
      namedWorkspaceRoots,
      runnerHostIdentity,
      () =>
        ConfigurationUtils.getUserOpenableExternalRoots(
          ExternalRootsTrustStore.canonicalizeRoot(workspaceRoot)
        )
    );
    if (tls) {
      const cert = fs.readFileSync(tls.certPath);
      const key = fs.readFileSync(tls.keyPath);
      this.httpServer = createHttpsServer({ cert, key }, this.app);
      this.isTls = true;
      this.tlsCertPath = tls.certPath;
    } else {
      this.httpServer = createHttpServer(this.app);
      this.isTls = false;
    }
    // Prevent unhandled 'error' crashes before listen() registers its handler.
    // listen() adds its own once-handler on top of this permanent fallback.
    this.httpServer.on("error", (err: NodeJS.ErrnoException) => {
      Log.warn(`[CtrlYokeHostedServer] ctrlyoke server error: ${err.message}`);
    });
    this.wss = new WebSocketServer({
      noServer: true,
      maxPayload: HOSTED_WEBSOCKET_MAX_PAYLOAD_BYTES,
      perMessageDeflate: HOSTED_WEBSOCKET_PER_MESSAGE_DEFLATE,
    });
    this.lspWss = new WebSocketServer({
      noServer: true,
      maxPayload: 1024 * 1024,
    });
    this.httpServer.on("upgrade", (req, socket, head) => {
      const handleUpgrade = async (): Promise<void> => {
        const url = new URL(req.url ?? "", "http://localhost");
        if (
          url.pathname !== "/ws" &&
          url.pathname !== "/ws/lsp" &&
          url.pathname !== HOSTED_LICENSE_GATE.SOCKET_PATH
        ) {
          socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
          socket.destroy();
          return;
        }
        if (
          !this.tokenMatches(
            req.headers[HOSTED_TOKEN_HEADER],
            url.searchParams.get("token")
          )
        ) {
          socket.write(
            "HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n"
          );
          socket.destroy();
          return;
        }
        // The activation page's socket needs only the token: it is the Free
        // License Activation Page (LICENSE 2.5 §2(e)), and connecting to it
        // must leave an unused remote-access trial unused.
        if (url.pathname === HOSTED_LICENSE_GATE.SOCKET_PATH) {
          this.licenseGate.handleUpgrade(
            req,
            socket,
            head,
            this.acceptsLicenseCredentials(req.socket.remoteAddress)
          );
          return;
        }
        if (
          (await this.resolveClientAccess(req.socket.remoteAddress)) !==
          HOSTED_CLIENT_ACCESS.FULL
        ) {
          socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
          socket.destroy();
          return;
        }
        if (url.pathname === "/ws/lsp") {
          const serverId = url.searchParams.get("server");
          if (!serverId) {
            socket.write(
              "HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n"
            );
            socket.destroy();
            return;
          }
          this.lspWss.handleUpgrade(req, socket, head, (ws) => {
            this.lspWss.emit("connection", ws, req, serverId);
          });
          return;
        }
        this.wss.handleUpgrade(req, socket, head, (ws) => {
          this.wss.emit("connection", ws, req);
        });
      };
      void handleUpgrade().catch((error: unknown) => {
        Log.warn(
          `[CtrlYokeHostedServer] WebSocket admission failed: ${String(error)}`
        );
        socket.destroy();
      });
    });
    // ws server errors are handled to prevent unhandled error crashes.
    this.wss.on("error", (err: Error) => {
      Log.warn(
        `[CtrlYokeHostedServer] ctrlyoke WebSocket server error: ${err.message}`
      );
    });
    this.lspWss.on("error", (err: Error) => {
      Log.warn(
        `[CtrlYokeHostedServer] LSP WebSocket server error: ${err.message}`
      );
    });
    this.lspWss.on(
      "connection",
      (
        ws: WebSocket,
        _req: import("http").IncomingMessage,
        serverId: string
      ) => {
        let proxy: import("./lsp/LspSessionProxy").LspSessionProxy | undefined;
        let socketClosed = false;
        const pendingMessages: JsonRpcMessage[] = [];
        ws.on("message", (data) => {
          try {
            const message = JSON.parse(data.toString()) as JsonRpcMessage;
            if (proxy) {
              void proxy.handleMessage(message).catch((error: unknown) => {
                Log.warn(
                  `[CtrlYokeHostedServer] LSP message failed: ${String(error)}`
                );
              });
            } else pendingMessages.push(message);
          } catch {
            ws.close(4400, "Invalid JSON-RPC message");
          }
        });
        ws.on("close", () => {
          socketClosed = true;
          proxy?.dispose();
        });
        // Registered before the proxy exists: an unhandled 'error' event on a
        // socket would crash the process.
        ws.on("error", (error: Error) => {
          Log.warn(`[CtrlYokeHostedServer] LSP socket error: ${error.message}`);
          proxy?.dispose();
        });
        void this.languageIntelligenceHost
          .createProxy(
            serverId,
            (message) => {
              if (ws.readyState === WebSocket.OPEN) {
                ws.send(JSON.stringify(message));
              }
            },
            async (viewerPath) => {
              const file = await this.readLanguageServerFile(viewerPath);
              return file.readOnly !== true;
            },
            {
              readFile: async (viewerPath) => {
                const file = await this.readLanguageServerFile(viewerPath);
                return { content: file.content, readOnly: file.readOnly };
              },
              writeFile: async (viewerPath, content) => {
                const file = await this.readLanguageServerFile(viewerPath);
                if (file.readOnly)
                  throw new Error(
                    `Workspace edit targets a read-only file: ${viewerPath}`
                  );
                await this.viewerService.saveFile({
                  path: viewerPath,
                  content,
                  baseModifiedAt: file.modifiedAt ?? null,
                });
              },
              notifyFileChanged: (viewerPath) =>
                this.languageIntelligenceHost.notifyWorkspaceFileChanged(
                  viewerPath
                ),
            },
            (code, reason) => {
              if (ws.readyState === WebSocket.OPEN) {
                ws.close(code, reason);
              }
            }
          )
          .then((created) => {
            proxy = created;
            if (!created) {
              if (!socketClosed)
                ws.close(4404, "Language server session not found");
              return;
            }
            if (socketClosed || ws.readyState !== WebSocket.OPEN) {
              created.dispose();
              return;
            }
            for (const message of pendingMessages.splice(0)) {
              void created.handleMessage(message).catch((error: unknown) => {
                Log.warn(
                  `[CtrlYokeHostedServer] LSP message failed: ${String(error)}`
                );
              });
            }
          })
          .catch((error: unknown) => {
            Log.warn(
              `[CtrlYokeHostedServer] Failed to open LSP session: ${String(error)}`
            );
            ws.close(1011, "Language server unavailable");
          });
      }
    );
    const defaultJsonParser = express.json({ limit: DEFAULT_JSON_BODY_LIMIT });
    const workspaceFileJsonParser = express.json({
      limit: WORKSPACE_FILE_JSON_BODY_LIMIT_BYTES,
    });
    this.app.use((req, res, next) => {
      // Skip parsing until the route's normal auth middleware can reject an
      // unauthenticated request. Public endpoints do not consume JSON bodies.
      if (!this.requestHasValidToken(req)) {
        next();
        return;
      }
      const parser =
        req.method === "PUT" && req.path === WORKSPACE_FILE_ROUTE_PATH
          ? workspaceFileJsonParser
          : defaultJsonParser;
      parser(req, res, next);
    });
    this.app.use((req, _res, next) => {
      // Express 5 leaves req.body undefined when no JSON body was parsed.
      // Routes can then validate a consistent empty object before accessing
      // any fields.
      req.body ??= {};
      next();
    });
    installSecretRedactionMiddleware(this.app);
    this.setupRoutes();
    this.app.use(
      (
        error: unknown,
        _req: express.Request,
        res: express.Response,
        next: express.NextFunction
      ) => {
        if (res.headersSent) {
          next(error);
          return;
        }
        const status =
          typeof error === "object" && error !== null && "status" in error
            ? (error as { status?: unknown }).status
            : undefined;
        const statusCode =
          typeof status === "number" && status >= 400 && status < 600
            ? status
            : 500;
        if (statusCode >= 500) {
          Log.error(
            `[CtrlYokeHostedServer] Unhandled request error: ${String(error)}`
          );
        }
        res.status(statusCode).json({
          error:
            statusCode >= 500
              ? "Internal server error"
              : error instanceof Error
                ? error.message
                : "Request failed",
        });
      }
    );
    this.setupWebSocket();
    this.unregisterMemoryContext = registerMemoryContext("hosted", () =>
      this.hostedMemoryContext()
    );
    this.setupHeartbeat();
    hub.addClient(this);
  }

  // ── IDashboardRegistryEvents — broadcast all orchestrator events ────────────────

  postMessage(message: unknown): void {
    // STARTUP_COMPLETE from DashboardBroadcastHub.notifyStartupComplete() fires
    // the instant the PANEL's own auto-load settles, with no regard for whether
    // any given browser client's READY has made it through the extension's
    // serialized routeQueue yet. Forwarding it here races ahead of that
    // client's own replay (SESSION_RESTORED/WORKFLOWS_LIST) — useInboundMessageRouter's
    // STARTUP_COMPLETE handler then sees no fileName/activeWorkflowWorkingFilePath
    // and creates a blank workflow. Every browser client already gets its own
    // correctly-sequenced STARTUP_COMPLETE from DashboardMessageRouter's
    // completeBrowserReadyAfterStartup() once ITS replay finishes, so the
    // broadcast copy is both redundant and unsafe for browser sockets — drop it.
    if (
      message &&
      typeof message === "object" &&
      (message as { type?: unknown }).type === MESSAGE_TYPES.STARTUP_COMPLETE
    ) {
      return;
    }
    this.broadcast(message);
  }

  /**
   * Delivers operational feedback to browser sockets only.
   * The VS Code panel uses the separate DashboardBroadcastHub path and is not
   * part of this connection set, so it cannot receive an in-app duplicate.
   */
  broadcastUserFeedback(message: UserFeedbackMessage): void {
    this.broadcast(message);
  }

  notifyWorkflowAdded(summary: WorkflowSummary): void {
    this.completionTracker.workflowAdded(summary);
    this.broadcast(workflowAddedMessage(summary));
  }

  notifyWorkflowDismissed(workflowId: string): void {
    this.completionTracker.workflowDismissed(workflowId);
    this.broadcast(workflowDismissedMessage(workflowId));
  }

  notifyWorkflowSummaryUpdated(summary: WorkflowSummary): void {
    const previousSummary = this.completionTracker.summaryUpdated(summary);
    this.broadcast(workflowSummaryUpdatedMessage(summary));

    if (!isWorkflowCompletionTransition(previousSummary, summary)) {
      return;
    }

    void this.dispatchCompletionNotification(
      buildWorkflowCompletionNotification({
        summary,
        settings: configService.getAll().notifications,
        url: this.publicUrl,
      })
    );
  }

  notifyActiveWorkflowChanged(_workflowId: string): void {
    // Intentional no-op. ACTIVE_WORKFLOW_CHANGED must never be broadcast to
    // browser clients — each browser client's active workflow is driven exclusively
    // by replayWorkflowStateTo(), which sends directly via the client's scoped
    // postMessage.
  }

  notifyCoordinationScopeUpdated(scope: CoordinationScopeSnapshot): void {
    this.broadcast(coordinationScopeUpdatedMessage(scope));
  }

  notifyCliWatchOutput(
    workflowId: string,
    stepIndex: number,
    output: CliOutput,
    prompt?: string
  ): void {
    this.broadcast(
      cliWatchOutputMessage(workflowId, stepIndex, output, prompt)
    );
  }

  notifyCliPromptsExtended(
    workflowId: string,
    steps: any[],
    definitionRevision?: number,
    parallelGroups?: ParallelGroupDefinition[]
  ): void {
    this.broadcast(
      cliPromptsExtendedMessage(
        workflowId,
        steps,
        definitionRevision,
        parallelGroups
      )
    );
  }

  notifyHarnessAvailability(
    harnessId: HarnessId,
    report: HarnessAvailabilityReport
  ): void {
    this.broadcast(createHostedHarnessStatusUpdate(harnessId, report));
    void this.publishHarnessCapabilitySnapshot(harnessId);
  }

  /** Broadcast the same registry snapshot used by the VS Code panel. */
  private async publishHarnessCapabilitySnapshot(
    harnessId?: HarnessId
  ): Promise<void> {
    try {
      const registry = this.getOrchestrator().getCompatibilityRegistry();
      if (harnessId) {
        await registry.refresh(harnessId);
      }
      this.broadcast({
        type: MESSAGE_TYPES.HARNESS_CAPABILITY_SNAPSHOT,
        data: { snapshot: await registry.getSnapshot() },
      });
    } catch (error) {
      Log.warn(
        "[CtrlYokeHostedServer] Failed to publish hosted harness capability snapshot:",
        error
      );
    }
  }

  // ── IDashboardSink — delegate to PostMessageDashboardSink ────────────────
  // Message shapes are single-sourced in PostMessageDashboardSink. Add new
  // methods there first, then add a one-liner delegate here.

  async updateFileSelected(
    fileName: string,
    steps: any[],
    workflowName?: string,
    finalStep?: WorkflowStep | null,
    finalStepRuntime?: {
      status?: StepStatus;
      loopCount: number;
      phase: FinalStepPhase;
    },
    workflowId?: string,
    workflowProperties?: Record<string, unknown>,
    parallelGroups?: import("../types/CtrlYokeTypes").ParallelGroupDefinition[],
    activeStepIndices?: number[],
    schemaWarnings?: import("../types/CtrlYokeTypes").WorkflowValidationWarning[]
  ): Promise<void> {
    return this.sink.updateFileSelected(
      fileName,
      steps,
      workflowName,
      finalStep,
      finalStepRuntime,
      workflowId,
      workflowProperties,
      parallelGroups,
      activeStepIndices,
      schemaWarnings
    );
  }
  async updateSessionRestored(
    fileName: string,
    steps: any[],
    results: any[],
    executionState: string,
    currentIndex: number,
    workflowName?: string,
    finalStep?: WorkflowStep | null,
    finalStepRuntime?: {
      status?: StepStatus;
      loopCount: number;
      phase: FinalStepPhase;
    },
    workflowId?: string,
    workflowProperties?: Record<string, unknown>,
    parallelGroups?: ParallelGroupDefinition[],
    activeStepIndices?: number[],
    definitionRevision?: number,
    schemaWarnings?: import("../types/CtrlYokeTypes").WorkflowValidationWarning[]
  ): Promise<void> {
    return this.sink.updateSessionRestored(
      fileName,
      steps,
      results,
      executionState,
      currentIndex,
      workflowName,
      finalStep,
      finalStepRuntime,
      workflowId,
      workflowProperties,
      parallelGroups,
      activeStepIndices,
      definitionRevision,
      schemaWarnings
    );
  }
  updateExecutionStarted(
    workflowId: string,
    fileName: string,
    totalSteps: number,
    isContinuation?: boolean,
    preserveStepCount?: number,
    reusesRunningTerminal?: boolean,
    executionMode?: ExecutionMode
  ): void {
    this.sink.updateExecutionStarted(
      workflowId,
      fileName,
      totalSteps,
      isContinuation,
      preserveStepCount,
      reusesRunningTerminal,
      executionMode
    );
  }
  updateProgress(current: number, total: number, workflowId?: string): void {
    this.sink.updateProgress(current, total, workflowId);
  }
  public updateExecutionState(
    state: string,
    workflowId?: string,
    activeStepIndices?: number[],
    stopReason?: import("../types/CtrlYokeTypes").WorkflowStopReason,
    pauseReason?: import("../types/CtrlYokeTypes").WorkflowPauseReason
  ): void {
    this.sink.updateExecutionState(
      state,
      workflowId,
      activeStepIndices,
      stopReason,
      pauseReason
    );
  }
  public updateActiveStepIndices(
    activeStepIndices: number[],
    workflowId?: string
  ): void {
    this.sink.updateActiveStepIndices?.(activeStepIndices, workflowId);
  }
  updateExecutionCompleted(workflowId?: string): void {
    this.sink.updateExecutionCompleted(workflowId);
  }
  updateStepStatus(
    stepIndex: number,
    status: {
      state: string;
      duration?: number;
      message?: string;
      endConditionResult?: unknown;
    },
    details?: Record<string, unknown>,
    workflowId?: string
  ): void {
    this.sink.updateStepStatus(stepIndex, status, details, workflowId);
    if (!workflowId) {
      return;
    }

    const summary = this.completionTracker.stepStatusChanged(
      workflowId,
      status.state
    );
    if (!summary) {
      return;
    }

    const steps = this.getOrchestrator()
      .getWorkflow(workflowId)
      ?.getQueueState().steps;
    void this.dispatchCompletionNotification(
      buildPromptCompletionNotification({
        summary,
        steps,
        stepIndex,
        stepStatus: {
          state: status.state as StepStatus,
          duration: status.duration,
          message: status.message,
        },
        settings: configService.getAll().notifications,
        url: this.publicUrl,
      })
    );
  }
  updateRetryAttempt(
    stepIndex: number,
    currentRetry: number,
    maxRetries: number,
    workflowId?: string
  ): void {
    this.sink.updateRetryAttempt(
      stepIndex,
      currentRetry,
      maxRetries,
      workflowId
    );
  }
  updateCliOutput(
    stepIndex: number,
    output: unknown,
    workflowId?: string,
    prompt?: string
  ): void {
    this.sink.updateCliOutput(stepIndex, output, workflowId, prompt);
  }
  updateSubWorkflowSettled(
    data: Parameters<NonNullable<IDashboardSink["updateSubWorkflowSettled"]>>[0]
  ): void {
    this.sink.updateSubWorkflowSettled?.(data);
  }
  updateCliStreamingChunk(
    stepIndex: number,
    chunk: string,
    phase?: ExecutionPhase,
    workflowId?: string,
    timestampMs?: number,
    sequence?: number,
    attemptIndex?: number,
    runIndex?: number
  ): void {
    this.sink.updateCliStreamingChunk(
      stepIndex,
      chunk,
      phase,
      workflowId,
      timestampMs,
      sequence,
      attemptIndex,
      runIndex
    );
  }
  updateCliStreamingEvents(
    stepIndex: number,
    events: CliEvent[],
    attemptIndex?: number,
    runIndex?: number,
    workflowId?: string,
    phase?: ExecutionPhase,
    timestampMs?: number,
    sequence?: number
  ): void {
    this.sink.updateCliStreamingEvents(
      stepIndex,
      events,
      attemptIndex,
      runIndex,
      workflowId,
      phase,
      timestampMs,
      sequence
    );
  }
  updateHeadlessControlTarget(target: HeadlessControlTargetMessage): void {
    this.sink.updateHeadlessControlTarget(target);
  }
  /**
   * Report delivery only when a browser is connected, so the approval policy
   * service still falls back to an immediate deny when nobody can answer.
   */
  updateHeadlessApprovalRequest(
    request: HeadlessApprovalRequestMessage
  ): boolean {
    this.sink.updateHeadlessApprovalRequest(request);
    return [...this.connections].some((ws) => ws.readyState === WebSocket.OPEN);
  }
  updateContextWindow(
    stepIndex: number,
    used: number,
    size: number,
    workflowId?: string
  ): void {
    this.sink.updateContextWindow(stepIndex, used, size, workflowId);
  }
  updateFinalStepContextWindow(
    loopIndex: number,
    used: number,
    size: number,
    workflowId?: string
  ): void {
    this.sink.updateFinalStepContextWindow(loopIndex, used, size, workflowId);
  }
  updateStatusMessage(
    stepIndex: number,
    message: string,
    severity?: StatusMessageSeverity,
    workflowId?: string,
    timestampMs?: number,
    attempt?: OutputAttemptRef
  ): void {
    this.sink.updateStatusMessage(
      stepIndex,
      message,
      severity,
      workflowId,
      timestampMs,
      attempt
    );
  }
  updateStepsExtended(
    steps: any[],
    finalStep?: WorkflowStep | null,
    executionState?: string,
    definitionRevision?: number,
    workflowId?: string,
    parallelGroups?: ParallelGroupDefinition[],
    runtimePromotionUndoSuppressed?: boolean
  ): void {
    this.sink.updateStepsExtended(
      steps,
      finalStep,
      executionState,
      definitionRevision,
      workflowId,
      parallelGroups,
      runtimePromotionUndoSuppressed
    );
  }
  updateStepColor(
    indices: number[],
    color: string | null,
    definitionRevision?: number,
    workflowId?: string
  ): void {
    this.sink.updateStepColor(indices, color, definitionRevision, workflowId);
  }
  updatePromptDeleted(
    fileName: string,
    steps: any[],
    finalStep?: WorkflowStep | null,
    parallelGroups?: ParallelGroupDefinition[],
    definitionRevision?: number,
    workflowId?: string
  ): void {
    this.sink.updatePromptDeleted(
      fileName,
      steps,
      finalStep,
      parallelGroups,
      definitionRevision,
      workflowId
    );
  }
  updateFinalStep(
    finalStep: WorkflowStep | null,
    workflowId?: string,
    definitionRevision?: number
  ): void {
    this.sink.updateFinalStep(finalStep, workflowId, definitionRevision);
  }
  updateFinalStepStatus(
    status: StepStatus | null,
    loopCount: number,
    phase: FinalStepPhase | null,
    workflowId?: string,
    details?: FinalStepStatusDetails
  ): void {
    this.sink.updateFinalStepStatus(
      status,
      loopCount,
      phase,
      workflowId,
      details
    );
  }
  updateFinalStepOutput(
    loopIndex: number,
    output: unknown,
    workflowId?: string,
    prompt?: string
  ): void {
    this.sink.updateFinalStepOutput(loopIndex, output, workflowId, prompt);
  }
  updateFinalStepStreamingChunk(
    loopIndex: number,
    chunk: string,
    phase?: ExecutionPhase,
    workflowId?: string,
    timestampMs?: number,
    sequence?: number,
    attemptIndex?: number,
    runIndex?: number
  ): void {
    this.sink.updateFinalStepStreamingChunk(
      loopIndex,
      chunk,
      phase,
      workflowId,
      timestampMs,
      sequence,
      attemptIndex,
      runIndex
    );
  }
  updateFinalStepStreamingEvents(
    loopIndex: number,
    events: CliEvent[],
    attemptIndex?: number,
    runIndex?: number,
    workflowId?: string,
    phase?: ExecutionPhase,
    timestampMs?: number,
    sequence?: number
  ): void {
    this.sink.updateFinalStepStreamingEvents(
      loopIndex,
      events,
      attemptIndex,
      runIndex,
      workflowId,
      phase,
      timestampMs,
      sequence
    );
  }
  async sendTestNotification(): Promise<void> {
    await this.dispatchCompletionNotification(
      buildTestNotificationEvent(this.publicUrl)
    );
  }

  notifyPromptsReordered(
    steps: WorkflowStep[],
    workflowId?: string,
    parallelGroups?: ParallelGroupDefinition[],
    definitionRevision?: number
  ): void {
    this.sink.notifyPromptsReordered(
      steps,
      workflowId,
      parallelGroups,
      definitionRevision
    );
  }
  notifyUndoRedoSynced(): void {
    this.sink.notifyUndoRedoSynced();
  }
  updateWorkflowName(
    name: string,
    workflowId?: string,
    definitionRevision?: number
  ): void {
    this.sink.updateWorkflowName(name, workflowId, definitionRevision);
  }
  sendStepUndoDataUpdated(
    target: UndoExecutionTarget,
    workspaceSnapshot?: WorkspaceSnapshot,
    workflowId?: string
  ): void {
    this.sink.sendStepUndoDataUpdated(target, workspaceSnapshot, workflowId);
  }

  notifyNotificationEvent(event: CtrlYokeNotificationEvent): void {
    void this.dispatchCompletionNotification(event);
  }

  updateHarnessUsage(snapshots: HarnessUsageSnapshot[]): void {
    this.sink.updateHarnessUsage(snapshots);
  }

  updateWorktreeMerge(
    address: Extract<WorkflowViewAddress, { kind: "run" }>,
    worktree: WorktreeRunProjection
  ): void {
    this.sink.updateWorktreeMerge(address, worktree);
  }

  // ── Theme var snapshot (fed from VS Code webview capture) ─────────────────

  updateThemeVars(vars: Record<string, string>): void {
    this.cachedThemeVars = sanitizeThemeVars(vars);
    this.broadcast({
      type: MESSAGE_TYPES.THEME_VARS_UPDATED,
      vars: this.cachedThemeVars,
    });
  }

  // ── HTTP routes ───────────────────────────────────────────────────────────

  private setupRoutes(): void {
    const webviewDist = this.resolveWebviewDist();
    this.app.get(SERVER_IDENTITY_ROUTE_PATH, (req, res) => {
      const nonce = req.query["nonce"];
      if (typeof nonce !== "string" || nonce.length > 128) {
        res.status(400).json({ error: "nonce is required" });
        return;
      }
      res.json({
        proof: createServerIdentityProof(
          this.token,
          nonce,
          this.workspaceRoot,
          this.port
        ),
      });
    });
    // Serve static assets (CSS/JS/fonts) without token — they are not sensitive and
    // the browser fetches them without query params after loading the entry HTML.
    this.app.get("/standalone-shim.js", (_req, res) => {
      this.setNoStore(res);
      res.locals.skipSecretRedaction = true;
      res
        .type("application/javascript")
        .set("Cross-Origin-Resource-Policy", "same-origin")
        .send(buildHostedStandaloneShimScript(this.workspaceKey));
    });
    // Cert download — no token required so iOS users can fetch and install it
    // before the WebSocket handshake can succeed. The cert is a public key only.
    this.app.get(HOSTED_CERT_DOWNLOAD.PATH, (_req, res) => {
      if (!this.tlsCertPath) {
        this.sendNotFoundPage(
          res,
          "This ctrlyoke server isn't running with TLS enabled, so there's no certificate to download.",
          [
            "Enable TLS in your ctrlyoke server settings, or connect using the non-HTTPS link instead.",
          ],
          this.getThemeOverride(_req)
        );
        return;
      }
      try {
        const cert = fs.readFileSync(this.tlsCertPath);
        this.setNoStore(res);
        res.setHeader("Content-Type", HOSTED_CERT_DOWNLOAD.CONTENT_TYPE);
        res.setHeader(
          "Content-Disposition",
          `attachment; filename="${HOSTED_CERT_DOWNLOAD.FILENAME}"`
        );
        res.send(cert);
      } catch {
        this.sendNotFoundPage(
          res,
          "The ctrlyoke TLS certificate could not be read from disk.",
          undefined,
          this.getThemeOverride(_req)
        );
      }
    });
    this.app.get("/ctrlyoke-service-worker.js", (_req, res) => {
      this.setNoStore(res);
      res.locals.skipSecretRedaction = true;
      res.type("application/javascript").send(buildHostedServiceWorkerScript());
    });
    // Dynamic SVG icon routes — apply configurable background/foreground colors to the
    // SVG templates on each request. PNG files continue to be served as static assets.
    this.app.get("/favicon.svg", (_req, res) => {
      const svgPath = path.join(webviewDist, HOSTED_ICON_FILES.FAVICON_SVG);
      this.serveColorizedSvg(svgPath, res);
    });
    this.app.get("/app-icon.svg", (_req, res) => {
      const svgPath = path.join(webviewDist, HOSTED_ICON_FILES.APP_ICON_SVG);
      this.serveColorizedSvg(svgPath, res);
    });
    // Dynamic PNG routes — generated via resvg-wasm with configurable colors. Cached in memory
    // and regenerated only when colors change (on settings save). These override the static PNG
    // files in webviewDist so that color changes apply to iOS < 26 homescreen icons.
    this.app.get(HOSTED_ICON_PATHS.APPLE_TOUCH_ICON_PNG, (_req, res) => {
      const svgPath = path.join(webviewDist, HOSTED_ICON_FILES.APP_ICON_SVG);
      void this.serveColorizedPng(svgPath, "small", res);
    });
    this.app.get(HOSTED_ICON_PATHS.APP_ICON_PNG, (_req, res) => {
      const svgPath = path.join(webviewDist, HOSTED_ICON_FILES.APP_ICON_SVG);
      void this.serveColorizedPng(svgPath, "large", res);
    });
    // Remote-access entitlement gate shared by every token-checked route (the
    // WebSocket upgrade path applies the same resolveClientAccess check). A
    // gated client's page routes get the license activation page; everything
    // else refuses it.
    const continueIfClientAllowed = (
      req: express.Request,
      res: express.Response,
      next: express.NextFunction,
      onGated: () => void = () => res.status(403).send("Forbidden")
    ): void => {
      void this.resolveClientAccess(req.socket.remoteAddress).then((access) => {
        if (access === HOSTED_CLIENT_ACCESS.FULL) next();
        else onGated();
      });
    };
    // Token is required for the HTML entry point and all API routes.
    const requireToken: express.RequestHandler = (req, res, next) => {
      if (!this.requestHasValidToken(req)) {
        res.status(401).send("Unauthorized");
        return;
      }
      continueIfClientAllowed(req, res, next);
    };
    // Same check, but for browser-navigated page routes (entry HTML, SPA fallback)
    // rather than JSON API routes — these get the themed landing page instead of a
    // bare "Unauthorized" string, since a human is looking at this in a browser tab.
    const requireTokenForPage: express.RequestHandler = (req, res, next) => {
      if (!this.requestHasValidToken(req)) {
        this.sendUnauthorizedPage(res, this.getThemeOverride(req));
        return;
      }
      continueIfClientAllowed(req, res, next, () => {
        this.setNoStore(res);
        res.locals.skipSecretRedaction = true;
        res.send(
          this.buildHtml(
            webviewDist,
            req.get("host"),
            this.getThemeOverride(req),
            {
              acceptsCredentials: this.acceptsLicenseCredentials(
                req.socket.remoteAddress
              ),
            }
          )
        );
      });
    };
    this.app.get("/manifest.webmanifest", requireToken, (_req, res) => {
      this.setNoStore(res);
      res.locals.skipSecretRedaction = true;
      res
        .type("application/manifest+json")
        .send(JSON.stringify(this.buildManifest()));
    });
    this.app.get(
      "/api/notifications/vapid-public-key",
      requireToken,
      async (_req, res) => {
        try {
          res.json({ publicKey: await this.webPushService.getPublicKey() });
        } catch (error) {
          if (!this.sendPushAccessError(res, error)) throw error;
        }
      }
    );
    this.app.get(
      "/api/notifications/subscriptions",
      requireToken,
      async (_req, res) => {
        try {
          res.json(await this.webPushService.listSubscriptions());
        } catch (error) {
          if (!this.sendPushAccessError(res, error)) throw error;
        }
      }
    );
    this.app.post(
      "/api/notifications/subscriptions",
      requireToken,
      async (req, res) => {
        const body = req.body as {
          subscription?: WebPushSubscriptionPayload;
          label?: string;
        };
        if (!isValidPushSubscription(body?.subscription)) {
          res.status(400).json({ error: "Invalid push subscription payload" });
          return;
        }
        try {
          const subscription = await this.webPushService.upsertSubscription(
            body.subscription,
            {
              userAgent: req.get("user-agent") ?? undefined,
              label: body.label,
            }
          );
          res.status(201).json({ id: subscription.id });
        } catch (error) {
          if (!this.sendPushAccessError(res, error)) throw error;
        }
      }
    );
    this.app.delete(
      "/api/notifications/subscriptions/:id",
      requireToken,
      async (req, res) => {
        const id =
          typeof req.params.id === "string" ? req.params.id : req.params.id[0];
        const removed = await this.webPushService.removeSubscription(id);
        res.json({ removed });
      }
    );
    // Serve index.html through buildHtml so all placeholders are patched first.
    this.app.get(["/", "/index.html"], requireTokenForPage, (req, res) => {
      this.setNoStore(res);
      res.locals.skipSecretRedaction = true;
      res.send(
        this.buildHtml(webviewDist, req.get("host"), this.getThemeOverride(req))
      );
    });
    // Register static files after the explicit HTML entry route so /index.html
    // receives the same token check and hosted-page patching as /.
    const isWindows = process.platform === "win32";
    const protectedStaticPaths = new Set(
      [
        path.resolve(webviewDist, "index.html"),
        path.resolve(webviewDist, "favicon.svg"),
      ].map((protectedPath) =>
        isWindows ? protectedPath.toLowerCase() : protectedPath
      )
    );
    this.app.use(
      (req, res, next) => {
        let decodedPath = req.path;
        try {
          while (true) {
            const nextPath = decodeURIComponent(decodedPath);
            if (nextPath === decodedPath) break;
            decodedPath = nextPath;
          }
        } catch {
          return next();
        }
        // express.static resolves the decoded request path with the platform
        // path implementation. Mirror that resolution here so separators and
        // dot segments cannot make a protected file look like another path.
        const resolvedPath = path.resolve(webviewDist, `.${decodedPath}`);
        const comparisonPath = isWindows
          ? resolvedPath.toLowerCase()
          : resolvedPath;
        const protectsResolvedPath = protectedStaticPaths.has(comparisonPath);
        const resolvedDirectory = path.dirname(resolvedPath);
        const comparisonDirectory = isWindows
          ? resolvedDirectory.toLowerCase()
          : resolvedDirectory;
        const comparisonWebviewDist = isWindows
          ? webviewDist.toLowerCase()
          : webviewDist;
        const isWebviewRootFile = comparisonDirectory === comparisonWebviewDist;
        const staticPath = path.basename(resolvedPath).toLowerCase();
        const isProtectedHtmlPath =
          isWebviewRootFile &&
          /^index(?:~\d+)?\.html?(?::.*)?$/.test(staticPath);
        const isProtectedFaviconPath =
          isWebviewRootFile &&
          /^(?:favicon|favico~\d+)\.svg(?::.*)?$/.test(staticPath);
        if (
          protectsResolvedPath ||
          isProtectedHtmlPath ||
          isProtectedFaviconPath
        ) {
          return res.sendStatus(404);
        }
        return next();
      },
      express.static(webviewDist, { index: false })
    );
    this.app.get("/api/workflow-files", requireToken, async (req, res) => {
      try {
        const [files, gitRoot] = await Promise.all([
          findWorkflowFilesInWorkspace(this.workspaceRoot, {
            includeGitIgnored:
              req.query.includeGitIgnored === BOOLEAN_STRING_VALUES.TRUE,
          }),
          workspaceGitRoot(this.workspaceRoot),
        ]);
        res.json({
          workspaceRoot: this.workspaceRoot,
          isGitRepo: gitRoot !== null,
          files,
        });
      } catch (error) {
        Log.warn(
          `[CtrlYokeHostedServer] Workflow file listing failed for ${this.workspaceRoot}: ${String(error)}`
        );
        res.status(500).json({ error: "Workflow file listing failed" });
      }
    });

    // ── Workspace Viewer API ────────────────────────────────────────────────

    this.app.get(
      "/api/workspace-viewer/tree",
      requireToken,
      async (req, res) => {
        try {
          const request = parseWorkspaceTreeQuery(
            req.query as Record<string, unknown>
          );
          res.json(await this.viewerService.listDirectory(request));
        } catch (err) {
          if (this.sendKnownWorkspaceViewerError(res, err)) return;
          this.sendWorkspaceViewerInternalError(res, "/tree", err);
        }
      }
    );

    this.app.get(
      "/api/workspace-viewer/search",
      requireToken,
      async (req, res) => {
        const query =
          typeof req.query.query === "string" ? req.query.query.trim() : "";
        if (query.length < 2) {
          res
            .status(400)
            .json({ error: "query must be at least 2 characters" });
          return;
        }

        const rawScope =
          typeof req.query.scope === "string" ? req.query.scope : "";
        const scope: WorkspaceSearchScope =
          rawScope === WORKSPACE_SEARCH_SCOPES.FILES ||
          rawScope === WORKSPACE_SEARCH_SCOPES.CONTENT ||
          rawScope === WORKSPACE_SEARCH_SCOPES.BOTH
            ? rawScope
            : WORKSPACE_SEARCH_SCOPES.BOTH;
        const includeGitIgnored =
          req.query.includeGitIgnored === BOOLEAN_STRING_VALUES.TRUE;
        const repo = optionalTrimmedQueryString(req.query.repo);
        const rawLimit =
          typeof req.query.limit === "string"
            ? Number.parseInt(req.query.limit, 10)
            : NaN;
        const limit =
          Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : undefined;
        const rawOffset =
          typeof req.query.offset === "string"
            ? Number.parseInt(req.query.offset, 10)
            : NaN;
        const offset =
          Number.isFinite(rawOffset) && rawOffset > 0 ? rawOffset : undefined;
        const searchId = optionalNonEmptyQueryString(req.query.searchId);

        try {
          res.json(
            await this.viewerService.searchWorkspace({
              query,
              scope,
              includeGitIgnored,
              repo,
              searchId,
              offset,
              limit,
            })
          );
        } catch (err) {
          if (this.sendKnownWorkspaceViewerError(res, err)) return;
          this.sendWorkspaceViewerInternalError(res, "/search", err);
        }
      }
    );

    this.app.get("/api/lsp/session", requireToken, async (req, res) => {
      const viewerPath =
        typeof req.query.path === "string" ? req.query.path : "";
      if (!viewerPath) {
        res.status(400).json({ error: "path is required" });
        return;
      }
      try {
        res.json(
          await this.languageIntelligenceHost.lookupSession(
            viewerPath,
            LANGUAGE_SERVER_REQUEST_ORIGINS.EDITOR
          )
        );
      } catch (error) {
        Log.warn(
          `[CtrlYokeHostedServer] LSP session lookup failed: ${String(error)}`
        );
        res.status(500).json({ error: "Internal server error" });
      }
    });

    this.app.get(WORKSPACE_FILE_ROUTE_PATH, requireToken, async (req, res) => {
      const filePath = typeof req.query.path === "string" ? req.query.path : "";
      if (!filePath) {
        res.status(400).json({ error: "path is required" });
        return;
      }
      try {
        const file = await this.viewerService.readFile(filePath);
        res.locals.skipSecretRedaction = true;
        res.json(file);
      } catch (err) {
        if (this.sendKnownWorkspaceViewerError(res, err)) return;
        this.sendWorkspaceViewerInternalError(res, "GET /file", err);
      }
    });

    this.app.get(
      WORKSPACE_RAW_MEDIA_ROUTE_PATH,
      requireToken,
      async (req, res) => {
        const filePath =
          typeof req.query.path === "string" ? req.query.path : "";
        if (
          (req.query.repo !== undefined &&
            typeof req.query.repo !== "string") ||
          (req.query.ref !== undefined && typeof req.query.ref !== "string")
        ) {
          res.status(400).json({ error: "repo and ref must be single values" });
          return;
        }
        const repoId =
          typeof req.query.repo === "string" ? req.query.repo : undefined;
        const ref =
          typeof req.query.ref === "string" ? req.query.ref : undefined;
        if (!filePath) {
          res.status(400).json({ error: "path is required" });
          return;
        }
        try {
          const media = await this.viewerService.getRawMedia(
            filePath,
            repoId,
            ref
          );
          res.setHeader(HTTP_HEADERS.CONTENT_TYPE, media.mediaInfo.mimeType);
          res.setHeader(HTTP_HEADERS.CONTENT_TYPE_OPTIONS, RAW_MEDIA_NOSNIFF);
          res.setHeader(
            HTTP_HEADERS.CONTENT_DISPOSITION,
            RAW_MEDIA_INLINE_DISPOSITION
          );
          if (media.mediaInfo.mediaKind !== WORKSPACE_MEDIA_KINDS.PDF) {
            res.setHeader(
              HTTP_HEADERS.CONTENT_SECURITY_POLICY,
              RAW_MEDIA_SANDBOX_POLICY
            );
          }

          if (media.kind === WORKSPACE_RAW_MEDIA_SOURCE_KINDS.WORKING_TREE) {
            res.setHeader(
              HTTP_HEADERS.CACHE_CONTROL,
              RAW_MEDIA_CACHE_POLICIES.WORKING_TREE
            );
            res.sendFile(
              media.absolutePath,
              {
                acceptRanges: true,
                cacheControl: false,
                // getRawMedia() has already confined the path to what the
                // viewer may open and to the media allowlist. Without a `root`, send checks every
                // segment of the absolute path for a leading dot, including
                // ones above the workspace, and 404s on any match.
                dotfiles: "allow",
              },
              (error) => {
                if (!error || res.headersSent) return;
                const sendError = error as Error & {
                  statusCode?: number;
                  headers?: Record<string, string>;
                };
                const statusCode = sendError.statusCode;
                // When a callback is given, send hands error-specific headers
                // (Content-Range on a 416) to it on the error instead of
                // writing its own error response, so apply them here.
                for (const [name, value] of Object.entries(
                  sendError.headers ?? {}
                )) {
                  res.setHeader(name, value);
                }
                if (statusCode !== RAW_MEDIA_RANGE_NOT_SATISFIABLE_STATUS) {
                  Log.error(
                    `[CtrlYokeHostedServer] workspace-viewer GET /raw error: ${String(error)}`
                  );
                }
                res.status(statusCode ?? 500).json({
                  error: "Unable to serve media file",
                });
              }
            );
            return;
          }

          const isIndex = ref === WORKSPACE_MEDIA_GIT_INDEX_REF;
          res.setHeader(
            HTTP_HEADERS.CACHE_CONTROL,
            isIndex
              ? RAW_MEDIA_CACHE_POLICIES.INDEX
              : RAW_MEDIA_CACHE_POLICIES.COMMIT
          );
          res.setHeader(HTTP_HEADERS.ETAG, `"${media.blobId}"`);
          res.setHeader(HTTP_HEADERS.ACCEPT_RANGES, "bytes");
          res.status(200);
          if (req.fresh) {
            res.status(RAW_MEDIA_NOT_MODIFIED_STATUS).end();
            return;
          }

          const range = parseHttpByteRange(
            req.header(HTTP_HEADERS.RANGE),
            media.bytes.length
          );
          if (range.kind === HTTP_BYTE_RANGE_RESULT_KINDS.UNSATISFIABLE) {
            res.setHeader(
              HTTP_HEADERS.CONTENT_RANGE,
              `bytes */${media.bytes.length}`
            );
            res.status(RAW_MEDIA_RANGE_NOT_SATISFIABLE_STATUS).end();
            return;
          }
          if (range.kind === HTTP_BYTE_RANGE_RESULT_KINDS.RANGE) {
            const chunk = media.bytes.subarray(range.start, range.end + 1);
            res.setHeader(
              HTTP_HEADERS.CONTENT_RANGE,
              `bytes ${range.start}-${range.end}/${media.bytes.length}`
            );
            res.setHeader(HTTP_HEADERS.CONTENT_LENGTH, chunk.length);
            res.status(RAW_MEDIA_PARTIAL_STATUS).end(chunk);
            return;
          }

          res.setHeader(HTTP_HEADERS.CONTENT_LENGTH, media.bytes.length);
          res.end(media.bytes);
        } catch (error) {
          if (error instanceof WorkspaceMediaError) {
            Log.error(
              `[CtrlYokeHostedServer] workspace-viewer GET /raw error: ${error.message}`
            );
            res.status(error.statusCode).json({ error: error.message });
            return;
          }
          Log.error(
            `[CtrlYokeHostedServer] workspace-viewer GET /raw error: ${String(error)}`
          );
          res.status(500).json({ error: "Internal server error" });
        }
      }
    );

    this.app.post(
      `${WORKSPACE_FILE_ROUTE_PATH}/watch`,
      requireToken,
      (req, res) => {
        const clientId = sanitizeBrowserClientId(
          req.header("x-ctrlyoke-client-id") ?? null
        );
        if (!clientId) {
          res.status(400).json({ error: "client id is required" });
          return;
        }
        const body = req.body as { path?: unknown };
        if (body.path !== null && typeof body.path !== "string") {
          res.status(400).json({ error: "path must be a string or null" });
          return;
        }
        if (typeof body.path === "string" && body.path.length > 0) {
          this.watchWorkspaceFile(
            `${BROWSER_CLIENT_PREFIX}${clientId}`,
            body.path
          );
        } else {
          this.unwatchWorkspaceFile(`${BROWSER_CLIENT_PREFIX}${clientId}`);
        }
        res.json({});
      }
    );

    this.app.put(WORKSPACE_FILE_ROUTE_PATH, requireToken, async (req, res) => {
      const body = req.body as {
        path?: unknown;
        content?: unknown;
        baseModifiedAt?: unknown;
      };
      if (typeof body.path !== "string" || typeof body.content !== "string") {
        res.status(400).json({ error: "path and content are required" });
        return;
      }
      if (
        body.baseModifiedAt !== undefined &&
        body.baseModifiedAt !== null &&
        typeof body.baseModifiedAt !== "number"
      ) {
        res
          .status(400)
          .json({ error: "baseModifiedAt must be a number or null" });
        return;
      }
      if (body.baseModifiedAt === undefined) {
        res.status(400).json({ error: "baseModifiedAt is required" });
        return;
      }
      try {
        const modifiedAt = await this.viewerService.saveFile({
          path: body.path,
          content: body.content,
          baseModifiedAt: body.baseModifiedAt,
        });
        const clientId = sanitizeBrowserClientId(
          req.header("x-ctrlyoke-client-id") ?? null
        );
        this.broadcastWorkspaceFileChanged(
          body.path,
          modifiedAt,
          clientId ? `${BROWSER_CLIENT_PREFIX}${clientId}` : undefined
        );
        res.json({ modifiedAt });
      } catch (err) {
        const message = getErrorMessage(err);
        if (this.sendKnownWorkspaceViewerError(res, err)) return;
        if (err instanceof WorkspaceFileConflictError) {
          res.status(409).json({ error: message, modifiedAt: err.modifiedAt });
        } else if (err instanceof RedactionMarkerSaveError) {
          res.status(400).json({ error: message });
        } else {
          this.sendWorkspaceViewerInternalError(res, "PUT /file", err);
        }
      }
    });

    this.app.delete(
      "/api/workspace-viewer/entry",
      requireToken,
      async (req, res) => {
        if (typeof req.query["path"] !== "string" || req.query["path"] === "") {
          res.status(400).json({ error: "path is required" });
          return;
        }
        const deleteRequest: WorkspaceDeleteRequest = {
          path: req.query["path"],
        };
        try {
          await this.viewerService.deleteEntry(deleteRequest.path);
          res.status(204).send();
        } catch (err) {
          if (this.sendKnownWorkspaceViewerError(res, err)) return;
          const message = getErrorMessage(err);
          Log.warn(
            `[CtrlYokeHostedServer] workspace-viewer DELETE /entry error: ${message}`
          );
          res.status(400).json({ error: message });
        }
      }
    );

    this.app.post(
      "/api/workspace-viewer/copy",
      requireToken,
      async (req, res) => {
        const body = req.body as Partial<WorkspaceCopyRequest>;
        if (
          typeof body.sourcePath !== "string" ||
          typeof body.destDir !== "string" ||
          (body.newName !== undefined && typeof body.newName !== "string")
        ) {
          res
            .status(400)
            .json({ error: "sourcePath and destDir are required" });
          return;
        }
        try {
          await this.viewerService.copyEntry({
            sourcePath: body.sourcePath,
            destDir: body.destDir,
            newName: body.newName,
          });
          res.status(204).send();
        } catch (err) {
          if (this.sendKnownWorkspaceViewerError(res, err)) return;
          const message = getErrorMessage(err);
          Log.warn(
            `[CtrlYokeHostedServer] workspace-viewer POST /copy error: ${message}`
          );
          res.status(400).json({ error: message });
        }
      }
    );

    this.app.post(
      "/api/workspace-viewer/move",
      requireToken,
      async (req, res) => {
        const body = req.body as Partial<WorkspaceMoveRequest>;
        if (
          typeof body.sourcePath !== "string" ||
          body.sourcePath === "" ||
          typeof body.destDir !== "string" ||
          (body.newName !== undefined && typeof body.newName !== "string")
        ) {
          res
            .status(400)
            .json({ error: "sourcePath and destDir are required" });
          return;
        }
        try {
          await this.viewerService.moveEntry({
            sourcePath: body.sourcePath,
            destDir: body.destDir,
            newName: body.newName,
          });
          res.status(204).send();
        } catch (err) {
          if (this.sendKnownWorkspaceViewerError(res, err)) return;
          const message = getErrorMessage(err);
          Log.warn(
            `[CtrlYokeHostedServer] workspace-viewer POST /move error: ${message}`
          );
          res.status(400).json({ error: message });
        }
      }
    );

    this.app.get(
      "/api/workspace-viewer/repos",
      requireToken,
      async (_req, res) => {
        try {
          res.json(await this.viewerService.getRepos());
        } catch (err) {
          if (this.sendKnownWorkspaceViewerError(res, err)) return;
          this.sendWorkspaceViewerInternalError(res, "/repos", err);
        }
      }
    );

    this.app.get(
      "/api/workspace-viewer/status",
      requireToken,
      async (req, res) => {
        const repo = optionalTrimmedQueryString(req.query.repo);
        try {
          res.json(await this.viewerService.getStatus(repo));
        } catch (err) {
          if (this.sendKnownWorkspaceViewerError(res, err)) return;
          // The message is shown in the SCM pane in place of a file list.
          this.sendWorkspaceViewerInternalError(
            res,
            "/status",
            err,
            getErrorMessage(err)
          );
        }
      }
    );

    this.app.get(
      "/api/workspace-viewer/diff",
      requireToken,
      async (req, res) => {
        const filePath =
          typeof req.query.path === "string" ? req.query.path : "";
        if (!filePath) {
          res.status(400).json({ error: "path is required" });
          return;
        }
        try {
          res.json(await this.viewerService.getDiff(filePath));
        } catch (err) {
          if (this.sendKnownWorkspaceViewerError(res, err)) return;
          this.sendWorkspaceViewerInternalError(res, "/diff", err);
        }
      }
    );

    this.app.get(
      "/api/workspace-viewer/file-history",
      requireToken,
      async (req, res) => {
        const filePath =
          typeof req.query.path === "string" ? req.query.path : "";
        if (!filePath) {
          res.status(400).json({ error: "path is required" });
          return;
        }
        const { offset, pageSize } = parseHostedRoutePagingParams(
          req.query.offset,
          req.query.pageSize
        );
        const rawNextOffset =
          typeof req.query.nextOffset === "string"
            ? Number.parseInt(req.query.nextOffset, 10)
            : undefined;
        const nextCursor =
          typeof req.query.nextCursor === "string"
            ? req.query.nextCursor
            : undefined;
        const historyId = optionalNonEmptyQueryString(req.query.historyId);
        const repo = optionalTrimmedQueryString(req.query.repo);
        try {
          res.json(
            await this.viewerService.getFileHistory(
              filePath,
              offset,
              pageSize,
              historyId,
              repo,
              rawNextOffset,
              nextCursor
            )
          );
        } catch (err) {
          if (this.sendKnownWorkspaceViewerError(res, err)) return;
          this.sendWorkspaceViewerInternalError(res, "/file-history", err);
        }
      }
    );

    this.app.get(
      "/api/workspace-viewer/file-history-diff",
      requireToken,
      async (req, res) => {
        const filePath =
          typeof req.query.path === "string" ? req.query.path : "";
        if (!filePath) {
          res.status(400).json({ error: "path is required" });
          return;
        }
        const commit =
          typeof req.query.commit === "string" ? req.query.commit : "";
        if (!commit) {
          res.status(400).json({ error: "commit is required" });
          return;
        }
        const repo = optionalTrimmedQueryString(req.query.repo);
        try {
          const result = await this.viewerService.getFileHistoryDiff(
            filePath,
            commit,
            repo
          );
          res.json(result satisfies WorkspaceFileHistoryDiffResponse);
        } catch (err) {
          if (this.sendKnownWorkspaceViewerError(res, err)) return;
          this.sendWorkspaceViewerInternalError(res, "/file-history-diff", err);
        }
      }
    );

    this.app.post(
      "/api/workspace-viewer/stage",
      requireToken,
      async (req, res) => {
        const body = req.body as { path?: unknown };
        if (typeof body.path !== "string") {
          res.status(400).json({ error: "path is required" });
          return;
        }
        try {
          await this.viewerService.stageFile(body.path);
          res.json({});
        } catch (err) {
          this.sendWorkspaceGitActionError(res, "/stage", err);
        }
      }
    );

    this.app.post(
      "/api/workspace-viewer/unstage",
      requireToken,
      async (req, res) => {
        const body = req.body as { path?: unknown };
        if (typeof body.path !== "string") {
          res.status(400).json({ error: "path is required" });
          return;
        }
        try {
          await this.viewerService.unstageFile(body.path);
          res.json({});
        } catch (err) {
          this.sendWorkspaceGitActionError(res, "/unstage", err);
        }
      }
    );

    this.app.post(
      "/api/workspace-viewer/discard",
      requireToken,
      async (req, res) => {
        const body = req.body as { path?: unknown };
        if (typeof body.path !== "string") {
          res.status(400).json({ error: "path is required" });
          return;
        }
        try {
          await this.viewerService.discardFile(body.path);
          res.json({});
        } catch (err) {
          this.sendWorkspaceGitActionError(res, "/discard", err);
        }
      }
    );

    this.app.post(
      "/api/workspace-viewer/commit",
      requireToken,
      async (req, res) => {
        const body = req.body as { message?: unknown; repo?: unknown };
        if (typeof body.message !== "string" || !body.message.trim()) {
          res.status(400).json({ error: "message is required" });
          return;
        }
        const repo = typeof body.repo === "string" ? body.repo : undefined;
        try {
          await this.viewerService.commit(body.message, repo);
          res.json({});
        } catch (err) {
          this.sendWorkspaceGitActionError(res, "/commit", err);
        }
      }
    );

    this.app.post(
      "/api/workspace-viewer/push",
      requireToken,
      async (req, res) => {
        const repo =
          typeof req.body?.repo === "string" ? req.body.repo : undefined;
        try {
          res.json(await this.viewerService.push(repo));
        } catch (err) {
          this.sendWorkspaceGitActionError(res, "/push", err);
        }
      }
    );

    this.app.post(
      "/api/workspace-viewer/pull",
      requireToken,
      async (req, res) => {
        const repo =
          typeof req.body?.repo === "string" ? req.body.repo : undefined;
        try {
          res.json(await this.viewerService.pull(repo));
        } catch (err) {
          this.sendWorkspaceGitActionError(res, "/pull", err);
        }
      }
    );

    this.app.post(
      "/api/workspace-viewer/generate-commit-message",
      requireToken,
      async (req, res) => {
        try {
          const instructions =
            typeof req.body?.instructions === "string"
              ? req.body.instructions
              : undefined;
          const repo =
            typeof req.body?.repo === "string" ? req.body.repo : undefined;
          const result = await this.viewerService.generateCommitMessage(
            instructions,
            repo
          );
          if (!result) {
            res.status(422).json({
              error: "No changes detected. Stage or modify files first.",
            });
            return;
          }
          res.json({
            message: result.message,
            staged: result.staged,
            truncated: result.truncated,
          } satisfies WorkspaceGenerateCommitMessageResponse);
        } catch (err) {
          if (this.sendKnownWorkspaceViewerError(res, err)) return;
          const message = getErrorMessage(err);
          this.sendWorkspaceViewerInternalError(
            res,
            "/generate-commit-message",
            err,
            message
          );
        }
      }
    );

    this.app.get(
      "/api/workspace-viewer/commit-log",
      requireToken,
      async (req, res) => {
        const skip = parseInt(String(req.query.skip ?? "0"), 10);
        const limit = parseInt(String(req.query.limit ?? "30"), 10);
        const branch = optionalTrimmedQueryString(req.query.branch);
        const historyId = optionalNonEmptyQueryString(req.query.historyId);
        const repo = optionalTrimmedQueryString(req.query.repo);
        try {
          res.json(
            await this.viewerService.getCommitLog(
              Number.isFinite(skip) ? skip : 0,
              Number.isFinite(limit) && limit > 0 ? limit : 30,
              branch,
              repo,
              historyId
            )
          );
        } catch (err) {
          if (this.sendKnownWorkspaceViewerError(res, err)) return;
          this.sendWorkspaceViewerInternalError(res, "/commit-log", err);
        }
      }
    );

    this.app.get(
      "/api/workspace-viewer/git-ref-diff-page",
      requireToken,
      async (req, res) => {
        const ref = req.query.ref;
        if (typeof ref !== "string" || !ref) {
          res.status(400).json({ error: "ref is required" });
          return;
        }
        const { offset, pageSize } = parseHostedRoutePagingParams(
          req.query.offset,
          req.query.pageSize
        );
        const diffId = optionalNonEmptyQueryString(req.query.diffId);
        const repo = optionalTrimmedQueryString(req.query.repo);
        try {
          res.json(
            (await this.viewerService.getGitRefDiffPage(
              ref,
              offset,
              pageSize,
              diffId,
              repo
            )) satisfies WorkspaceGitRefDiffPageResponse
          );
        } catch (err) {
          if (this.sendKnownWorkspaceViewerError(res, err)) return;
          this.sendWorkspaceViewerInternalError(res, "/git-ref-diff-page", err);
        }
      }
    );

    this.app.get(
      "/api/workspace-viewer/git-ref-diff-download",
      requireToken,
      async (req, res) => {
        const ref = req.query.ref;
        if (typeof ref !== "string" || !ref) {
          res.status(400).json({ error: "ref is required" });
          return;
        }
        const repo = optionalTrimmedQueryString(req.query.repo);
        try {
          const download = await this.viewerService.spawnGitRefDiffDownload(
            ref,
            repo
          );
          if (download && (req.aborted || res.destroyed)) {
            download.process.kill();
            return;
          }
          const safeRef = ref.replace(/[^a-z0-9_-]/gi, "-").toLowerCase();
          res.setHeader(
            "Content-Disposition",
            `attachment; filename="ctrlyoke-${safeRef}.diff"`
          );
          if (!download) {
            res.end();
            return;
          }

          let stderr = "";
          download.stderr.setEncoding("utf8");
          download.stderr.on("data", (chunk: string) => {
            stderr = `${stderr}${chunk}`.slice(-8_000);
          });
          res.on("close", () => {
            if (!res.writableEnded) download.process.kill();
          });
          download.process.once("error", (err) => {
            Log.error(
              `[CtrlYokeHostedServer] workspace-viewer /git-ref-diff-download spawn error: ${String(err)}`
            );
            if (!res.headersSent) {
              res.status(500).json({ error: "Unable to download diff" });
            } else {
              res.destroy(err);
            }
          });
          download.process.once("close", (code) => {
            if (res.writableEnded || res.destroyed) return;
            if (code !== 0) {
              Log.error(
                `[CtrlYokeHostedServer] workspace-viewer /git-ref-diff-download git exited ${code}: ${stderr.trim()}`
              );
              if (!res.headersSent) {
                res.status(500).json({ error: "Unable to download diff" });
              } else {
                res.destroy(new Error("Git diff download failed"));
              }
              return;
            }
          });
          const redactingStream = createSecretRedactingLineTransform();
          redactingStream.once("end", () => {
            if (!res.writableEnded && !res.destroyed) res.end();
          });
          download.stdout.pipe(redactingStream).pipe(res, { end: false });
        } catch (err) {
          if (this.sendKnownWorkspaceViewerError(res, err)) return;
          this.sendWorkspaceViewerInternalError(
            res,
            "/git-ref-diff-download",
            err,
            "Unable to download diff"
          );
        }
      }
    );

    this.app.get(
      "/api/workspace-viewer/git-ref-diff",
      requireToken,
      async (req, res) => {
        const ref = req.query.ref;
        if (typeof ref !== "string" || !ref) {
          res.status(400).json({ error: "ref is required" });
          return;
        }
        const repo = optionalTrimmedQueryString(req.query.repo);
        try {
          const result = await this.viewerService.getGitRefDiff(ref, repo);
          res.json(result satisfies WorkspaceGitRefDiffResponse);
        } catch (err) {
          if (this.sendKnownWorkspaceViewerError(res, err)) return;
          this.sendWorkspaceViewerInternalError(res, "/git-ref-diff", err);
        }
      }
    );

    this.app.get(
      "/api/workspace-viewer/worktree-diff-page",
      requireToken,
      async (req, res) => {
        const sourceCheckoutRoot = req.query.sourceCheckoutRoot;
        const baseCommit = req.query.baseCommit;
        const branchName = req.query.branchName;
        const offset =
          typeof req.query.offset === "string" ? Number(req.query.offset) : 0;
        const pageSize =
          typeof req.query.pageSize === "string"
            ? Number(req.query.pageSize)
            : undefined;
        const diffId =
          typeof req.query.diffId === "string" ? req.query.diffId : undefined;
        if (
          typeof sourceCheckoutRoot !== "string" ||
          !sourceCheckoutRoot ||
          typeof baseCommit !== "string" ||
          !baseCommit ||
          typeof branchName !== "string" ||
          !branchName
        ) {
          res.status(400).json({
            error:
              "sourceCheckoutRoot, baseCommit, and branchName are required",
          });
          return;
        }
        try {
          const result = await this.viewerService.getWorktreeDiffPage(
            sourceCheckoutRoot,
            baseCommit,
            branchName,
            offset,
            pageSize,
            diffId
          );
          res.json(result satisfies WorkspaceGitRefDiffPageResponse);
        } catch (err) {
          if (this.sendKnownWorkspaceViewerError(res, err)) return;
          this.sendWorkspaceViewerInternalError(
            res,
            "/worktree-diff-page",
            err
          );
        }
      }
    );

    this.app.post(
      "/api/workspace-viewer/checkout-commit",
      requireToken,
      async (req, res) => {
        const body = req.body as { hash?: unknown; repo?: unknown };
        if (typeof body.hash !== "string" || !body.hash.trim()) {
          res.status(400).json({ error: "hash is required" });
          return;
        }
        const repo = typeof body.repo === "string" ? body.repo : undefined;
        try {
          res.json(
            await this.viewerService.checkoutCommit(body.hash.trim(), repo)
          );
        } catch (err) {
          if (this.sendKnownWorkspaceViewerError(res, err)) return;
          const message = getErrorMessage(err);
          this.sendWorkspaceViewerInternalError(
            res,
            "/checkout-commit",
            err,
            message
          );
        }
      }
    );

    this.app.post(
      "/api/workspace-viewer/checkout-branch",
      requireToken,
      async (req, res) => {
        const body = req.body as { branch?: unknown; repo?: unknown };
        if (typeof body.branch !== "string" || !body.branch.trim()) {
          res.status(400).json({ error: "branch is required" });
          return;
        }
        const repo = typeof body.repo === "string" ? body.repo : undefined;
        try {
          res.json(
            await this.viewerService.checkoutBranch(body.branch.trim(), repo)
          );
        } catch (err) {
          if (this.sendKnownWorkspaceViewerError(res, err)) return;
          const message = getErrorMessage(err);
          this.sendWorkspaceViewerInternalError(
            res,
            "/checkout-branch",
            err,
            message
          );
        }
      }
    );

    // SPA fallback: any unmatched route gets the patched index.html (token required).
    this.app.use(requireTokenForPage, (req, res) => {
      this.setNoStore(res);
      res.locals.skipSecretRedaction = true;
      res.send(this.buildHtml(webviewDist, req.get("host")));
    });
  }

  private setNoStore(res: express.Response): void {
    res.set("Cache-Control", "no-store, max-age=0");
    res.set("Pragma", "no-cache");
  }

  /**
   * Builds the hosted page. With `licenseGate` it is the license activation
   * page: the same bundle, booted without the standalone shim (so it never
   * opens the dashboard socket) and told to render only the activation view.
   */
  private buildHtml(
    webviewDist: string,
    requestHost?: string,
    themeOverride?: Exclude<ServerThemeMode, typeof SERVER_THEME_MODES.AUTO>,
    licenseGate?: LicenseGateBootstrap
  ): string {
    const indexPath = path.join(webviewDist, "index.html");
    let html = fs.readFileSync(indexPath, "utf8");

    // Replace VS Code URI placeholders with server-relative paths.
    // typo.js is copied to webview-react/ by Vite and served as a static asset.
    html = html.replace(/\{\{typoUri\}\}/g, "/typo.js");
    html = html.replace(/\{\{codiconsUri\}\}/g, "/codicons/codicon.css");
    html = html.replace(/\{\{customIconsUri\}\}/g, "/custom-icons.css");
    html = html.replace(/\{\{logoUri\}\}/g, "/ctrlyoke-icon.svg");
    // Vite adds crossorigin to module scripts; remove it for same-origin serving.
    html = html.replace(
      /<script type="module" crossorigin/g,
      '<script type="module"'
    );

    // Add spell-checker dictionary paths as data attributes on <body>.
    // Also inject the VS Code theme body classes (THEME_KIND_BODY_CLASSES) from
    // the cached theme vars so that CSS rules that gate on body class (e.g.
    // harness-icon-adaptive inversion, the --cy-syntax-* palette) work
    // correctly on first render, before the WebSocket THEME_VARS_UPDATED
    // message arrives.
    const themeBodyClass = this.resolveThemeBodyClass(themeOverride);
    const lightClass = JSON.stringify(VSCODE_THEME_BODY_CLASSES.LIGHT);
    const darkClass = JSON.stringify(VSCODE_THEME_BODY_CLASSES.DARK);
    const themeClassScript =
      this.resolveThemeSelection(themeOverride) === SERVER_THEME_MODES.AUTO
        ? `<script>(()=>{const c=window.matchMedia("(prefers-color-scheme: light)").matches?${lightClass}:${darkClass};document.body.classList.remove(${lightClass},${darkClass});document.body.classList.add(c)})()</script>`
        : "";
    html = html.replace(
      "<body>",
      `<body class="${themeBodyClass}" data-aff-uri="/dictionaries/en_US/en_US.aff" data-dic-uri="/dictionaries/en_US/en_US.dic" data-logo-uri="/ctrlyoke-icon.svg">${themeClassScript}`
    );

    // Replace the VS Code-specific CSP with a browser-compatible policy.
    // connect-src must explicitly allow the WebSocket endpoint.
    const normalizedHost = requestHost?.trim();
    const host =
      normalizedHost && this.isSafeRequestHost(normalizedHost)
        ? normalizedHost
        : `localhost:${this.port}`;
    const websocketSources = [
      `ws://${host}`,
      `wss://${host}`,
      `ws://localhost:${this.port}`,
      `ws://127.0.0.1:${this.port}`,
    ];
    const connectSources = Array.from(new Set(["'self'", ...websocketSources]));
    const csp = [
      "default-src 'self'",
      "style-src 'self' 'unsafe-inline'",
      "font-src 'self'",
      "img-src 'self' data: https:",
      "script-src 'self' 'unsafe-inline'",
      "worker-src 'self'",
      "media-src 'self'",
      "frame-src 'self'",
      "manifest-src 'self'",
      `connect-src ${connectSources.join(" ")}`,
    ].join("; ");
    html = html.replace(
      /<meta\s+http-equiv="Content-Security-Policy"[^>]*>/,
      `<meta http-equiv="Content-Security-Policy" content="${csp}" />`
    );

    // Inject theme vars and standalone shim before </head>.
    const themeBlock = this.buildThemeStyleBlock(themeOverride);
    // Append current colors as query params to SVG icon URLs so that browsers (which cache
    // favicon/icon resources aggressively and often ignore Cache-Control headers) pick up the
    // new icon as soon as colors change. The server-side route ignores these params — they exist
    // solely to bust the browser's icon cache. PNG icons are static and need no versioning.
    const { bg, fg } = resolveHostedIconColors(configService.getAll().server);
    const iconColorParam = `?bg=${bg.replace("#", "")}&fg=${fg.replace("#", "")}`;
    const escapedIconColorParam = escapeHtmlAttribute(iconColorParam);
    const hostedIconLinks = [
      // sizes="any" signals this is a scalable SVG — browsers that support SVG will prefer it
      // without fetching the PNG at all. Without this attribute browsers fetch both and show
      // whichever responds first (a race condition).  The PNG fallback is removed; all modern
      // browsers that display favicons support SVG. A default /favicon.ico request will 404
      // gracefully, which is fine.
      `<link rel="icon" type="image/svg+xml" sizes="any" href="${HOSTED_ICON_PATHS.FAVICON_SVG}${escapedIconColorParam}" />`,
      // SVG apple-touch-icon — delivers custom background/foreground colors dynamically.
      // No `sizes` attribute makes it the highest-priority default. iOS SpringBoard fetches
      // this independently from Safari; it requires the server cert to be trusted at the
      // system level (Settings → General → About → Certificate Trust Settings). Once trusted,
      // iOS 15+ will use the SVG for the homescreen icon. PNG is kept as a sized fallback because
      // iOS Safari does not support SVG for homescreen icons — only PNG.
      `<link rel="apple-touch-icon" type="image/svg+xml" sizes="any" href="${HOSTED_ICON_PATHS.APP_ICON_SVG}${escapedIconColorParam}" />`,
      `<link rel="apple-touch-icon" sizes="180x180" href="${HOSTED_ICON_PATHS.APPLE_TOUCH_ICON_PNG}${escapedIconColorParam}" />`,
      // Enable standalone PWA mode and set the title shown under the home screen icon.
      `<meta name="apple-mobile-web-app-capable" content="yes" />`,
      `<meta name="apple-mobile-web-app-title" content="ctrlyoke" />`,
    ].join("");
    if (licenseGate) {
      const bootstrap = JSON.stringify(licenseGate).replace(/</g, "\\u003c");
      return html.replace(
        "</head>",
        `${themeBlock}${hostedIconLinks}<script>window.__ctrlyokeStandalone=true;window.${HOSTED_LICENSE_GATE.BOOTSTRAP_GLOBAL}=${bootstrap};</script></head>`
      );
    }
    const serverVersionScript = `<script>window.__ctrlyokeServerVersion=${JSON.stringify(CTRLYOKE_VERSION)};</script>`;
    return html.replace(
      "</head>",
      `${themeBlock}${hostedIconLinks}${serverVersionScript}<link rel="manifest" href="/manifest.webmanifest?token=${encodeURIComponent(this.token)}" /><script src="/standalone-shim.js"></script></head>`
    );
  }

  private getThemeOverride(
    req: express.Request
  ): Exclude<ServerThemeMode, typeof SERVER_THEME_MODES.AUTO> | undefined {
    const value = req.query.theme;
    return value === SERVER_THEME_MODES.LIGHT ||
      value === SERVER_THEME_MODES.DARK
      ? value
      : undefined;
  }

  private resolveThemeSelection(
    themeOverride?: Exclude<ServerThemeMode, typeof SERVER_THEME_MODES.AUTO>
  ): ServerThemeMode {
    if (themeOverride) return themeOverride;
    const configuredTheme = configService.getAll().server.theme;
    return configuredTheme === SERVER_THEME_MODES.LIGHT ||
      configuredTheme === SERVER_THEME_MODES.DARK
      ? configuredTheme
      : SERVER_THEME_MODES.AUTO;
  }

  private buildThemeStyleBlock(
    themeOverride?: Exclude<ServerThemeMode, typeof SERVER_THEME_MODES.AUTO>
  ): string {
    const selection = this.resolveThemeSelection(themeOverride);
    const defaults =
      selection === SERVER_THEME_MODES.AUTO
        ? `@media (prefers-color-scheme: dark) {\n${this.themeDefaults.dark}\n}\n@media (prefers-color-scheme: light) {\n${this.themeDefaults.light}\n}`
        : selection === SERVER_THEME_MODES.LIGHT
          ? this.themeDefaults.light
          : this.themeDefaults.dark;
    const vars = Object.entries(this.cachedThemeVars)
      .map(([k, v]) => `  ${k}: ${v};`)
      .join("\n");
    const captured = vars ? `\n:root {\n${vars}\n}` : "";
    return `<style>${defaults}${captured}</style>\n`;
  }

  private resolveThemeBodyClass(
    themeOverride?: Exclude<ServerThemeMode, typeof SERVER_THEME_MODES.AUTO>
  ): string {
    const themeKind = this.cachedThemeVars[THEME_KIND_CSS_VAR];
    if (isThemeKind(themeKind)) {
      return THEME_KIND_BODY_CLASSES[themeKind].join(" ");
    }
    return this.resolveThemeSelection(themeOverride) ===
      SERVER_THEME_MODES.LIGHT
      ? VSCODE_THEME_BODY_CLASSES.LIGHT
      : VSCODE_THEME_BODY_CLASSES.DARK;
  }

  /**
   * Themed 401 landing page shown to a human in a browser tab (wrong/missing
   * token). Reuses the same theme vars/body class as the main app shell so it
   * never flashes an unstyled background before the user has a valid session.
   */
  private sendUnauthorizedPage(
    res: express.Response,
    themeOverride?: Exclude<ServerThemeMode, typeof SERVER_THEME_MODES.AUTO>
  ): void {
    this.setNoStore(res);
    res
      .status(401)
      .type("html")
      .send(
        buildHostedErrorPage({
          statusCode: 401,
          message: "You need a valid ctrlyoke access token to view this page.",
          hints: [
            "Did you recently regenerate your ctrlyoke token? Old links stop working once the server restarts with the new token.",
          ],
          themeBodyClass: this.resolveThemeBodyClass(themeOverride),
          themeStyleBlock: this.buildThemeStyleBlock(themeOverride),
          hostKind: this.hostKind,
        })
      );
  }

  /** Themed 404 landing page for a browser-navigated public route (e.g. `/cert`). */
  private sendNotFoundPage(
    res: express.Response,
    message: string,
    hints?: string[],
    themeOverride?: Exclude<ServerThemeMode, typeof SERVER_THEME_MODES.AUTO>
  ): void {
    this.setNoStore(res);
    res
      .status(404)
      .type("html")
      .send(
        buildHostedErrorPage({
          statusCode: 404,
          message,
          hints,
          themeBodyClass: this.resolveThemeBodyClass(themeOverride),
          themeStyleBlock: this.buildThemeStyleBlock(themeOverride),
          hostKind: this.hostKind,
        })
      );
  }

  private serveColorizedSvg(svgPath: string, res: express.Response): void {
    try {
      const { bg, fg } = resolveHostedIconColors(configService.getAll().server);
      const svg = colorizeSvg(fs.readFileSync(svgPath, "utf8"), bg, fg);
      this.setNoStore(res);
      res.type("image/svg+xml").send(svg);
    } catch {
      res.status(404).send("Not found");
    }
  }

  private async serveColorizedPng(
    svgPath: string,
    size: "small" | "large",
    res: express.Response
  ): Promise<void> {
    try {
      const { bg, fg } = resolveHostedIconColors(configService.getAll().server);
      const buffer =
        size === "small"
          ? await pngIconService.getSmall(svgPath, bg, fg)
          : await pngIconService.getLarge(svgPath, bg, fg);
      if (!buffer) {
        res.status(404).send("Not found");
        return;
      }
      this.setNoStore(res);
      res.type("image/png").send(buffer);
    } catch {
      res.status(500).send("Error");
    }
  }

  private requestHasValidToken(req: express.Request): boolean {
    return this.tokenMatches(req.get(HOSTED_TOKEN_HEADER), req.query["token"]);
  }

  /**
   * The one access-token check for HTTP routes and WebSocket upgrades: the
   * `x-ctrlyoke-token` header or the `?token=` query. Browsers cannot set
   * headers on a WebSocket, so dashboard sockets always use the query.
   */
  private tokenMatches(headerToken: unknown, queryToken: unknown): boolean {
    return (
      timingSafeStringEqual(headerToken, this.token) ||
      timingSafeStringEqual(queryToken, this.token)
    );
  }

  private buildManifest(): Record<string, unknown> {
    const { bg, fg } = resolveHostedIconColors(configService.getAll().server);
    const iconColorParam = `?bg=${bg.replace("#", "")}&fg=${fg.replace("#", "")}`;
    return {
      name: "ctrlyoke",
      short_name: "ctrlyoke",
      display: "standalone",
      start_url: `/?token=${this.token}`,
      scope: "/",
      icons: [
        {
          src: `${HOSTED_ICON_PATHS.APPLE_TOUCH_ICON_PNG}${iconColorParam}`,
          sizes: "180x180",
          type: "image/png",
          purpose: "any",
        },
        {
          src: `${HOSTED_ICON_PATHS.APP_ICON_PNG}${iconColorParam}`,
          sizes: "512x512",
          type: "image/png",
          purpose: "any",
        },
        {
          src: `${HOSTED_ICON_PATHS.APP_ICON_SVG}${iconColorParam}`,
          sizes: "any",
          type: "image/svg+xml",
          purpose: "any",
        },
      ],
      theme_color: "#1f1f1f",
      background_color: "#1f1f1f",
    };
  }

  private isSafeRequestHost(host: string): boolean {
    return /^(?:[A-Za-z0-9.-]+|\[[0-9A-Fa-f:.]+\])(?::\d{1,5})?$/.test(host);
  }

  private async dispatchCompletionNotification(
    event: CtrlYokeNotificationEvent | undefined
  ): Promise<void> {
    if (!event) {
      return;
    }

    const notificationSettings = configService.getAll().notifications;
    if (
      notificationSettings.browser.mode === BROWSER_NOTIFICATION_MODES.NEVER
    ) {
      return;
    }
    if (!this.completionTracker.markShown(event.id)) {
      return;
    }

    const notificationEvent = {
      ...event,
      url: event.url ?? this.publicUrl,
    };

    this.broadcast({
      type: MESSAGE_TYPES.NOTIFICATION_EVENT,
      event: notificationEvent,
    });

    if (notificationSettings.browser.mode === BROWSER_NOTIFICATION_MODES.PUSH) {
      try {
        const result =
          await this.webPushService.sendNotification(notificationEvent);
        if (result.sent || result.removed || result.failed) {
          Log.debug(
            `[hosted-server] push notification ${event.id} sent=${result.sent} removed=${result.removed} failed=${result.failed}`
          );
        }
      } catch (error) {
        if (error instanceof PushAccessDeniedError) return;
        Log.warn(
          `[hosted-server] push notification dispatch failed for ${event.id}: ${error}`
        );
      }
    }
  }

  private sendPushAccessError(res: express.Response, error: unknown): boolean {
    if (!(error instanceof PushAccessDeniedError)) return false;
    res.status(403).json({
      error: error.message,
      pricingUrl: LICENSE_UI.PRICING_URL,
    });
    return true;
  }

  /**
   * Report a failed SCM action (stage, commit, push, ...) to the browser with
   * the reason git gave, so a rejected push or failing hook reads as such
   * instead of a generic server error.
   */
  private sendWorkspaceGitActionError(
    res: express.Response,
    route: string,
    error: unknown
  ): void {
    if (this.sendKnownWorkspaceViewerError(res, error)) return;
    this.sendWorkspaceViewerInternalError(
      res,
      route,
      error,
      getErrorMessage(error)
    );
  }

  private sendKnownWorkspaceViewerError(
    res: express.Response,
    error: unknown
  ): boolean {
    if (error instanceof WorkspaceTreeHttpError) {
      res.status(error.statusCode).json({ error: error.message });
      return true;
    }
    const message = getErrorMessage(error);
    if (
      message !== WORKSPACE_VIEWER_PATH_NOT_ALLOWED &&
      !(error instanceof WorkspaceViewerRefusedError)
    ) {
      return false;
    }
    res.status(403).json({ error: message });
    return true;
  }

  private sendWorkspaceViewerInternalError(
    res: express.Response,
    route: string,
    error: unknown,
    publicMessage = "Internal server error"
  ): void {
    Log.error(
      `[CtrlYokeHostedServer] workspace-viewer ${route} error: ${getErrorMessage(error)}`
    );
    res.status(500).json({ error: publicMessage });
  }

  // ── WebSocket ─────────────────────────────────────────────────────────────

  private setupWebSocket(): void {
    // Only the upgrade handler emits `connection`, after it has checked the
    // token and the client allowlist, so no auth check is repeated here.
    this.wss.on("connection", (ws, req) => {
      const url = new URL(req.url ?? "", `http://localhost`);
      const clientTag = this.resolveClientTag(url);
      const connectedAt = Date.now();
      this.connections.add(ws);
      this.socketLiveness.set(ws, true);
      this.socketLastProtocolPongAt.set(ws, connectedAt);
      this.socketLastApplicationAckAt.set(ws, connectedAt);
      this.socketClientTags.set(ws, clientTag);
      // A reopened PWA/tab presents the same stable id while a stale socket for it
      // may still linger (iOS often never reports the old close). Terminate that
      // stale socket so identity and controller status transfer cleanly to this
      // connection; its close handler is id-aware and won't release the controller
      // we're inheriting. Register this socket first so that check sees it.
      this.takeoverStaleSocketsForTag(clientTag, ws);
      // A new connection is the moment we most need to know whether previously
      // recorded clients (e.g. a phone tab that was just closed) are actually
      // still alive — so the new tab can take over an orphaned controller slot
      // without waiting for the slow steady-state heartbeat.
      this.probeExistingConnectionsForLiveness(ws, clientTag);
      let sawReady = false;
      Log.debug(
        `[hosted-server] WebSocket connected clientId=${clientTag} connectedCount=${this.connections.size} ip=${req.socket.remoteAddress ?? ""} ua=${req.headers["user-agent"] ?? ""} origin=${req.headers.origin ?? ""}`
      );
      const send = (reply: unknown): void => {
        if (ws.readyState === WebSocket.OPEN) {
          const json = this.serializeTransportMessage(reply);
          ws.send(json);
          this.noteLargeSend(reply, json, ws, clientTag);
        }
      };
      this.sendInitialState(ws);
      ws.on("message", (raw) => {
        try {
          const msg = JSON.parse(raw.toString());
          if (msg?.type === MESSAGE_TYPES.HOSTED_CONNECTION_HEARTBEAT) {
            const heartbeatId = this.getHeartbeatId(msg);
            if (heartbeatId) {
              this.socketLastApplicationAckAt.set(ws, Date.now());
              send({
                type: MESSAGE_TYPES.HOSTED_CONNECTION_HEARTBEAT_ACK,
                id: heartbeatId,
              });
            }
            return;
          }
          if (msg?.type === MESSAGE_TYPES.HOSTED_CONNECTION_HEARTBEAT_ACK) {
            if (this.getHeartbeatId(msg)) {
              this.socketLastApplicationAckAt.set(ws, Date.now());
            }
            return;
          }
          if (msg?.type === MESSAGE_TYPES.READY) {
            sawReady = true;
            const clientInfo: HostedClientInfoMessage = {
              type: MESSAGE_TYPES.HOSTED_CLIENT_INFO,
              clientIsLocal: isLoopbackClientAddress(req.socket.remoteAddress),
              serverVersion: CTRLYOKE_VERSION,
            };
            send(clientInfo);
            Log.debug(
              `[hosted-server] WebSocket READY clientId=${clientTag} afterMs=${Date.now() - connectedAt} preferredViewAddress=${JSON.stringify(msg.preferredViewAddress ?? null)}`
            );
          }
          void this.dashboardClient
            .routeClientMessage(msg, send, clientTag)
            .catch((error) => {
              Log.warn(
                `[hosted-server] routeExternalMessage failed for ${clientTag}: ${error}`
              );
            });
        } catch (error) {
          Log.warn(
            `[hosted-server] ignored malformed WebSocket message from ${clientTag}: ${error}`
          );
        }
      });
      ws.on("pong", () => {
        this.socketLiveness.set(ws, true);
        this.socketLastProtocolPongAt.set(ws, Date.now());
      });
      ws.on("close", (code, reason) => {
        const terminationCause = this.socketTerminationCauses.get(ws);
        this.connections.delete(ws);
        this.socketLiveness.delete(ws);
        this.socketLastProtocolPongAt.delete(ws);
        this.socketLastApplicationAckAt.delete(ws);
        this.socketTerminationCauses.delete(ws);
        this.socketClientTags.delete(ws);
        // Only unregister the client (releasing its controller slot + remembered
        // terminal viewport) if no OTHER live socket still holds this id. With
        // stable ids a reopened tab briefly overlaps the stale socket, so the late
        // close of that stale socket must not strip control from the socket that
        // just inherited it.
        const clientStillConnected = this.hasLiveSocketForTag(clientTag);
        if (!clientStillConnected) this.unwatchWorkspaceFile(clientTag);
        Log.debug(
          `[hosted-server] WebSocket closed clientId=${clientTag} ready=${sawReady} lifetimeMs=${Date.now() - connectedAt} code=${code} reason=${reason.toString()} terminationCause=${terminationCause ?? "peer-or-network"} remainingCount=${this.connections.size} clientStillConnected=${clientStillConnected}`
        );
        if (!clientStillConnected) {
          this.dashboardClient.disconnectClient?.(clientTag);
        }
      });
      ws.on("error", (error) => {
        Log.warn(
          `[hosted-server] WebSocket error clientId=${clientTag}: ${error}`
        );
      });
    });
  }

  /**
   * Resolve the clientId for a new WebSocket from its `clientId` query param — the
   * client's stable, persisted tabId. Sanitized (identity is used as a map key and
   * broadcast to all clients) and namespaced with BROWSER_CLIENT_PREFIX so it can
   * never collide with the panel id. Falls back to a per-connection counter when
   * absent (older clients / stripped param) so the id is at least unique.
   */
  private resolveClientTag(url: URL): string {
    const id = sanitizeBrowserClientId(url.searchParams.get("clientId"));
    return id
      ? `${BROWSER_CLIENT_PREFIX}${id}`
      : `${BROWSER_CLIENT_PREFIX}${this.nextConnectionId++}`;
  }

  /**
   * Terminate any already-registered socket that shares `tag` with a just-connected
   * socket (`keep`). This is the reconnect path: the same logical client returned,
   * so the stale socket is abandoned. The stale socket's id-aware close handler
   * sees `keep` and skips unregister, so the controller slot survives the handoff.
   */
  private takeoverStaleSocketsForTag(tag: string, keep: WebSocket): void {
    for (const ws of this.connections) {
      if (ws === keep) continue;
      if (this.socketClientTags.get(ws) !== tag) continue;
      Log.debug(
        `[hosted-server] reconnect takeover: terminating stale socket for ${tag}`
      );
      this.terminateSocket(ws, "same-client-reconnect-takeover");
    }
  }

  /** True if any still-connected socket carries `tag` (see id-aware close). */
  private hasLiveSocketForTag(tag: string): boolean {
    for (const ws of this.connections) {
      if (
        ws.readyState !== WebSocket.OPEN &&
        ws.readyState !== WebSocket.CONNECTING
      ) {
        continue;
      }
      if (this.socketClientTags.get(ws) === tag) return true;
    }
    return false;
  }

  /**
   * Ping every currently-open socket except the one that just connected, then
   * terminate any that fail to pong within the grace window. Terminating a dead
   * socket fires its `close` handler → `unregisterBrowserClient` → the orphaned
   * controller slot is released and broadcast as CONTROLLER_CHANGED(undefined),
   * which the surviving client auto-claims. Live clients pong and keep control,
   * so this never steals control from an active controller.
   */
  private probeExistingConnectionsForLiveness(
    newlyConnected: WebSocket,
    newClientTag: string
  ): void {
    const probed: WebSocket[] = [];
    for (const ws of this.connections) {
      if (ws === newlyConnected) continue;
      if (ws.readyState !== WebSocket.OPEN) continue;
      this.socketLiveness.set(ws, false);
      try {
        ws.ping();
        probed.push(ws);
      } catch (error) {
        this.terminateSocket(
          ws,
          "new-connection-probe-send-failed",
          `triggeredBy=${newClientTag} error=${getErrorMessage(error)}`
        );
      }
    }
    if (probed.length === 0) return;
    Log.debug(
      `[hosted-server] new connection ${newClientTag} probing ${probed.length} existing socket(s) for liveness`
    );
    setTimeout(() => {
      for (const ws of probed) {
        if (ws.readyState !== WebSocket.OPEN) continue;
        if (this.socketLiveness.get(ws) === false) {
          this.terminateSocket(
            ws,
            "new-connection-protocol-pong-timeout",
            `triggeredBy=${newClientTag}`
          );
        }
      }
    }, CtrlYokeHostedServer.NEW_CONNECTION_LIVENESS_PROBE_GRACE_MS);
  }

  private setupHeartbeat(): void {
    this.heartbeatInterval = setInterval(() => {
      this.runHeartbeatCycle();
    }, HOSTED_CONNECTION_LIVENESS.HEARTBEAT_INTERVAL_MS);
  }

  private runHeartbeatCycle(): void {
    const now = Date.now();
    for (const ws of this.connections) {
      if (ws.readyState !== WebSocket.OPEN) continue;

      if (this.socketLiveness.get(ws) === false) {
        const lastPongAt = this.socketLastProtocolPongAt.get(ws) ?? now;
        this.terminateSocket(
          ws,
          "protocol-pong-timeout",
          `lastPongAgoMs=${now - lastPongAt}`
        );
        continue;
      }

      const lastApplicationAckAt =
        this.socketLastApplicationAckAt.get(ws) ?? now;
      if (
        now - lastApplicationAckAt >
        HOSTED_CONNECTION_LIVENESS.SERVER_APPLICATION_ACK_TIMEOUT_MS
      ) {
        this.terminateSocket(
          ws,
          "application-heartbeat-ack-timeout",
          `lastApplicationAckAgoMs=${now - lastApplicationAckAt}`
        );
        continue;
      }

      this.socketLiveness.set(ws, false);
      try {
        ws.ping();
        ws.send(
          JSON.stringify({
            type: MESSAGE_TYPES.HOSTED_CONNECTION_HEARTBEAT,
            id: `server-${this.nextApplicationHeartbeatId++}`,
            sentAt: now,
          })
        );
      } catch (error) {
        this.terminateSocket(
          ws,
          "heartbeat-send-failed",
          `error=${getErrorMessage(error)}`
        );
      }
    }
  }

  private getHeartbeatId(message: unknown): string | undefined {
    if (!message || typeof message !== "object") return undefined;
    const id = (message as { id?: unknown }).id;
    return typeof id === "string" && id.length > 0 && id.length <= 128
      ? id
      : undefined;
  }

  private terminateSocket(ws: WebSocket, cause: string, detail?: string): void {
    if (this.socketTerminationCauses.has(ws)) return;
    this.socketTerminationCauses.set(ws, cause);
    const clientTag = this.socketClientTags.get(ws) ?? "browser:unknown";
    Log.warn(
      `[hosted-server] terminating WebSocket clientId=${clientTag} cause=${cause}${detail ? ` ${detail}` : ""}`
    );
    try {
      ws.terminate();
    } catch {
      // Best-effort; close/error handlers own the rest of cleanup.
    }
  }

  private sendInitialState(ws: WebSocket): void {
    // Push cached theme vars immediately so the client can style itself without waiting
    // for a CAPTURE_THEME_VARS round-trip. The shim applies themeVarsUpdated directly
    // to :root before React mounts, so this is safe to send at connection time.
    if (
      Object.keys(this.cachedThemeVars).length > 0 &&
      ws.readyState === WebSocket.OPEN
    ) {
      ws.send(
        JSON.stringify({
          type: MESSAGE_TYPES.THEME_VARS_UPDATED,
          vars: this.cachedThemeVars,
        })
      );
    }
    // Request a fresh capture so any theme-change since last capture is picked up.
    this.dashboardClient.requestThemeCapture?.();
    // NOTE: We intentionally do NOT inject a server-side synthetic READY here.
    // Browser-client registration belongs to standalone-shim.js: it sends READY
    // when the socket opens, buffers replay messages, then flushes them only
    // after React posts its own READY and useInboundMessageRouter is listening.
  }

  private broadcast(message: unknown): void {
    this.sendToSockets(message, () => true);
  }

  /** Sends only to the sockets registered under one browser client tag. */
  private sendToClient(clientTag: string, message: unknown): void {
    this.sendToSockets(
      message,
      (ws) => this.socketClientTags.get(ws) === clientTag
    );
  }

  private serializeTransportMessage(message: unknown): string {
    if (message && typeof message === "object" && !Array.isArray(message)) {
      const envelope = message as Record<string, unknown>;
      const history = envelope.history;
      if (
        envelope.type === MESSAGE_TYPES.RUN_VIEW_LOADED &&
        history &&
        typeof history === "object" &&
        secretRedactionService.isRedactedAtCurrentGeneration(history)
      ) {
        const serialized =
          this.getOrchestrator().getSerializedRunHistory(history);
        if (serialized !== undefined) {
          const { history: _history, ...rest } = envelope;
          const json = JSON.stringify(redactHostedTransportMessage(rest));
          return `${json.slice(0, -1)},"history":${serialized}}`;
        }
      }
    }
    return JSON.stringify(redactHostedTransportMessage(message));
  }

  private sendToSockets(
    message: unknown,
    accepts: (ws: WebSocket) => boolean
  ): void {
    const json = this.serializeTransportMessage(message);
    for (const ws of this.connections) {
      if (ws.readyState === WebSocket.OPEN && accepts(ws)) {
        ws.send(json);
        this.noteLargeSend(message, json, ws);
      }
    }
  }

  /**
   * Language servers stay inside the workspace, although the viewer can open
   * trusted files outside it: those read here as empty and read-only.
   */
  private async readLanguageServerFile(
    viewerPath: string
  ): Promise<WorkspaceFileResponse> {
    const file = await this.viewerService.readFile(viewerPath);
    return file.external ? { ...file, content: "", readOnly: true } : file;
  }

  private watchWorkspaceFile(clientId: string, viewerPath: string): void {
    const absolutePath = this.viewerService.resolveWatchablePath(viewerPath);
    if (!absolutePath) {
      this.unwatchWorkspaceFile(clientId);
      return;
    }
    const normalizedPath = path.resolve(absolutePath);
    const currentPath = this.watchedFilesByClient.get(clientId);
    if (currentPath === normalizedPath) {
      this.fileWatchers.get(normalizedPath)?.clients.set(clientId, viewerPath);
      return;
    }
    this.unwatchWorkspaceFile(clientId);

    let subscription = this.fileWatchers.get(normalizedPath);
    if (!subscription) {
      const watcher = this.fileWatcherFactory.createForFile(normalizedPath);
      subscription = { watcher, clients: new Map() };
      this.fileWatchers.set(normalizedPath, subscription);
      const subscribedClients = subscription.clients;
      const notify = async (type = 2) => {
        let modifiedAt: number | undefined;
        try {
          modifiedAt = (await fs.promises.stat(normalizedPath)).mtimeMs;
        } catch {
          // A delete event has no current modification time.
        }
        // Each subscriber hears the change under its own viewer path, so a tab
        // that opened a symlink is not told its alias's path changed.
        for (const [subscriberTag, subscribedViewerPath] of subscribedClients) {
          this.sendToClient(
            subscriberTag,
            this.workspaceFileChangedMessage(subscribedViewerPath, modifiedAt)
          );
          void this.languageIntelligenceHost.notifyWorkspaceFileChanged(
            subscribedViewerPath,
            type
          );
        }
      };
      watcher.onDidChange(() => void notify(2));
      watcher.onDidCreate(() => void notify(1));
      watcher.onDidDelete(() => void notify(3));
    }
    subscription.clients.set(clientId, viewerPath);
    this.watchedFilesByClient.set(clientId, normalizedPath);
  }

  private unwatchWorkspaceFile(clientId: string): void {
    const currentPath = this.watchedFilesByClient.get(clientId);
    if (!currentPath) return;
    this.watchedFilesByClient.delete(clientId);
    const subscription = this.fileWatchers.get(currentPath);
    if (!subscription) return;
    subscription.clients.delete(clientId);
    if (subscription.clients.size > 0) return;
    subscription.watcher.dispose();
    this.fileWatchers.delete(currentPath);
  }

  private broadcastWorkspaceFileChanged(
    filePath: string,
    modifiedAt: number | undefined,
    clientId?: string
  ): void {
    this.broadcast(
      this.workspaceFileChangedMessage(filePath, modifiedAt, clientId)
    );
  }

  private workspaceFileChangedMessage(
    filePath: string,
    modifiedAt: number | undefined,
    clientId?: string
  ) {
    return {
      type: MESSAGE_TYPES.WORKSPACE_FILE_CHANGED,
      path: filePath.replace(/\\/g, "/"),
      ...(modifiedAt === undefined ? {} : { modifiedAt }),
      ...(clientId ? { clientId } : {}),
    };
  }

  /**
   * Large sends and per-socket queue depth (`bufferedAmount`, which nothing
   * here bounds) are reported to the memory watchdog so a heap jump can be
   * tied to the hosted delivery that caused it.
   */
  private noteLargeSend(
    message: unknown,
    json: string,
    ws: WebSocket,
    clientTag?: string
  ): void {
    if (json.length < LARGE_HOSTED_SEND_BYTES) return;
    const tag = clientTag ?? this.socketClientTags.get(ws);
    const type = (message as { type?: unknown } | null)?.type;
    noteMemoryActivity(
      `hosted send ${typeof type === "string" ? type : "unknown"} ${bytesToMb(json.length)}MB client=${tag ?? "?"} queued=${bytesToMb(ws.bufferedAmount)}MB`
    );
  }

  private hostedMemoryContext(): Record<string, number> {
    let totalQueued = 0;
    let maxQueued = 0;
    for (const ws of this.connections) {
      totalQueued += ws.bufferedAmount;
      maxQueued = Math.max(maxQueued, ws.bufferedAmount);
    }
    return {
      connections: this.connections.size,
      queuedMB: bytesToMb(totalQueued),
      maxSocketQueuedMB: bytesToMb(maxQueued),
    };
  }

  // ── Lifecycle ─────────────────────────────────────────────────────────────

  async listen(): Promise<string | undefined> {
    this.requestedPort = this.port;
    this.portFellBack = false;
    if (this.disposed) return undefined;
    try {
      // In strict mode, try only the requested port. Otherwise try configured
      // fallbacks in order, then an OS-assigned port.
      const candidatePorts = this.strictPort
        ? [this.port]
        : [
            this.port,
            ...this.fallbackPorts.filter((port) => port !== this.port),
            0,
          ];
      let candidateIndex = 0;
      return await new Promise((resolve, reject) => {
        const attemptListen = (port: number) => {
          if (this.disposed) {
            resolve(undefined);
            return;
          }
          const onError = (err: NodeJS.ErrnoException) => {
            this.httpServer.removeListener("listening", onListening);
            if (hasErrnoCode(err, NODE_ERROR_CODES.EADDRINUSE)) {
              if (candidateIndex >= candidatePorts.length - 1) {
                reject(err);
                return;
              }
              const tryNextCandidate = () => {
                this.portFellBack = true;
                candidateIndex += 1;
                const nextPort = candidatePorts[candidateIndex] ?? 0;
                setImmediate(() => attemptListen(nextPort));
              };
              void this.probeExistingServer(port)
                .then((existingServer) => {
                  if (existingServer) {
                    this.onSiblingServerDetected?.(this.buildPublicUrl(port));
                  }
                  tryNextCandidate();
                })
                .catch(tryNextCandidate);
            } else {
              reject(err);
            }
          };
          const onListening = () => {
            this.httpServer.removeListener("error", onError);
            if (this.disposed) {
              this.httpServer.close();
              resolve(undefined);
              return;
            }
            const addr = this.httpServer.address() as import("net").AddressInfo;
            this.port = addr.port;
            const scheme = this.isTls ? "https" : "http";
            const publicHosts = this.resolvePublicHosts();
            this.availableIps = publicHosts.availableIps;
            const host = publicHosts.host;
            this.publicUrl = `${scheme}://${host}:${this.port}/?token=${this.token}`;
            this.startedAt = Date.now();
            this.writeDevServerUrlFile(this.publicUrl);
            resolve(this.publicUrl);
          };
          this.httpServer.once("error", onError);
          this.httpServer.once("listening", onListening);
          this.httpServer.listen(port, this.bindAddress);
        };
        attemptListen(candidatePorts[0]);
      });
    } catch (error) {
      // Constructor-time hub, heartbeat and memory registrations must not
      // survive a failed bind for CLI or MCP callers that have no extension
      // command to clean them up.
      this.dispose();
      throw error;
    }
  }

  private notifyRemoteAccessBlocked(): void {
    if (this.remoteAccessUpsellShown) return;
    this.remoteAccessUpsellShown = true;
    this.onRemoteAccessBlocked?.();
  }

  private async resolveRemoteAccess(): Promise<boolean> {
    // Fail closed to Free/localhost-only when no entitlement callback is
    // wired, consistent with LicenseService's fail-open-to-free contract
    // (PRO_LICENSE_PLAN.md §1.4/§1.8) — a caller that omits the callback
    // must never be granted remote reach or push access by default.
    if (!this.canUseRemoteAccess) return false;
    try {
      return await this.canUseRemoteAccess();
    } catch {
      return false;
    }
  }

  /**
   * What a token-holding client gets. A loopback client always gets the full
   * Free dashboard. A remote one gets it with Pro or the trial, and its first
   * request starts an unused trial (LICENSE 2.5 §2(d)). Otherwise, with no Pro
   * License and a trial that has ended or cannot be verified, it gets only the
   * license activation page.
   */
  protected async resolveClientAccess(
    remoteAddress: string | undefined
  ): Promise<HostedClientAccess> {
    if (isLoopbackClientAddress(remoteAddress))
      return HOSTED_CLIENT_ACCESS.FULL;
    let allowed = false;
    try {
      allowed = (await this.beginRemoteAccess?.()) ?? false;
    } catch {
      allowed = false;
    }
    if (allowed) return HOSTED_CLIENT_ACCESS.FULL;
    this.notifyRemoteAccessBlocked();
    return HOSTED_CLIENT_ACCESS.LICENSE_GATE;
  }

  /**
   * The activation page accepts a license key or file only over an encrypted
   * connection, or from this machine, where nothing crosses the network.
   */
  protected acceptsLicenseCredentials(
    remoteAddress: string | undefined
  ): boolean {
    return this.isTls || isLoopbackClientAddress(remoteAddress);
  }

  getAvailableIps(): string[] {
    return this.availableIps;
  }

  /** Whether this server was started with `token`. */
  usesToken(token: string): boolean {
    return token === this.token;
  }

  /** What is running, once `listen()` has succeeded; sent with SERVER_STARTED. */
  getRunningInfo(): HostedServerRunningInfo | undefined {
    if (this.startedAt === undefined || !this.startedWith) return undefined;
    return {
      hostKind: this.hostKind,
      startedAt: this.startedAt,
      settings: this.startedWith,
    };
  }

  /**
   * Tells every dashboard socket where the server is about to come back, so
   * a browser whose address changes can say so instead of retrying forever.
   * Never sent to the license activation page, which has nothing to keep.
   */
  announceRestart(next: Omit<ServerRestartingMessage, "type">): void {
    const message: ServerRestartingMessage = {
      type: MESSAGE_TYPES.SERVER_RESTARTING,
      ...next,
    };
    this.broadcast(message);
  }

  isBoundToAllInterfaces(): boolean {
    return this.bindAddress === SERVER_BIND_ADDRESSES.ALL_INTERFACES;
  }

  getServerUrl(): string | undefined {
    return this.publicUrl;
  }

  hasConnectedClients(): boolean {
    return this.connections.size > 0;
  }

  /**
   * Non-null only when the configured `server.port` was already taken
   * (EADDRINUSE) and listen() fell back to an OS-assigned port instead.
   * Callers use this to warn the user, since the running URL silently
   * differs from what they configured until the server is restarted.
   */
  getPortFallbackInfo(): ServerPortFallbackInfo | null {
    if (!this.portFellBack || this.requestedPort === undefined) {
      return null;
    }
    return { requestedPort: this.requestedPort, actualPort: this.port };
  }

  private buildPublicUrl(port: number): string {
    const scheme = this.isTls ? "https" : "http";
    const { host } = this.resolvePublicHosts();
    return `${scheme}://${host}:${port}/?token=${this.token}`;
  }

  private resolvePublicHosts(): { host: string; availableIps: string[] } {
    if (this.bindAddress === SERVER_BIND_ADDRESSES.ALL_INTERFACES) {
      const availableIps = this.getLanIps();
      const host = availableIps[0] ?? SERVER_BIND_ADDRESSES.LOCALHOST_NAME;
      return { host, availableIps };
    }

    if (
      this.bindAddress === SERVER_BIND_ADDRESSES.ALL_IPV6_INTERFACES ||
      isLoopbackBindAddress(this.bindAddress)
    ) {
      return { host: SERVER_BIND_ADDRESSES.LOCALHOST_NAME, availableIps: [] };
    }

    const host = this.bindAddress.includes(":")
      ? `[${this.bindAddress}]`
      : this.bindAddress;
    return { host, availableIps: [this.bindAddress] };
  }

  private probeExistingServer(port: number): Promise<boolean> {
    return new Promise((resolve) => {
      const nonce = randomBytes(32).toString("hex");
      const request = (this.isTls ? httpsRequest : httpRequest)(
        {
          hostname: this.getProbeHost(),
          port,
          path: `${SERVER_IDENTITY_ROUTE_PATH}?nonce=${nonce}`,
          method: "GET",
          timeout: SIBLING_SERVER_PROBE_TIMEOUT_MS,
          ...(this.isTls ? { rejectUnauthorized: false } : {}),
        },
        (response) => {
          let body = "";
          response.setEncoding("utf8");
          response.on("data", (chunk: string) => {
            body += chunk;
          });
          response.on("end", () => {
            if (response.statusCode !== 200) {
              resolve(false);
              return;
            }
            try {
              const payload: unknown = JSON.parse(body);
              const proof =
                payload && typeof payload === "object"
                  ? (payload as { proof?: unknown }).proof
                  : undefined;
              resolve(
                timingSafeStringEqual(
                  proof,
                  createServerIdentityProof(
                    this.token,
                    nonce,
                    this.workspaceRoot,
                    port
                  )
                )
              );
            } catch {
              resolve(false);
            }
          });
          response.on("error", () => resolve(false));
        }
      );
      request.on("error", () => resolve(false));
      request.on("timeout", () => request.destroy());
      request.end();
    });
  }

  private getProbeHost(): string {
    if (this.bindAddress === SERVER_BIND_ADDRESSES.ALL_INTERFACES)
      return SERVER_BIND_ADDRESSES.LOCALHOST;
    if (this.bindAddress === SERVER_BIND_ADDRESSES.ALL_IPV6_INTERFACES)
      return SERVER_BIND_ADDRESSES.IPV6_LOOPBACK;
    return this.bindAddress;
  }

  private getLanIps(): string[] {
    const ips: string[] = [];
    for (const ifaces of Object.values(os.networkInterfaces())) {
      if (!ifaces) continue;
      for (const iface of ifaces) {
        if (
          iface.family === NETWORK_INTERFACE_FAMILIES.IPV4 &&
          !iface.internal
        ) {
          ips.push(iface.address);
        }
      }
    }
    return ips;
  }

  /**
   * Dev-only convenience: mirrors the active workspace server URL (including
   * its token) to `.ctrlyoke/dev/server-url.txt` so external tooling can read it directly
   * instead of a human pasting it. Best-effort — a write failure must never
   * block the server from starting.
   */
  private writeDevServerUrlFile(url: string): void {
    if (!IS_DEV_MODE) return;
    try {
      const devDir = path.join(
        this.workspaceRoot,
        PATH_CONSTANTS.CTRLYOKE_DIR,
        PATH_CONSTANTS.DEV_DIR
      );
      fs.mkdirSync(devDir, { recursive: true });
      fs.writeFileSync(
        path.join(devDir, PATH_CONSTANTS.SERVER_URL_FILE),
        `${url}\n`,
        "utf8"
      );
      this.devServerUrlFileOwned = true;
    } catch (err) {
      Log.warn(
        `[CtrlYokeHostedServer] ctrlyoke: Failed to write dev server-url file: ${err}`
      );
    }
  }

  private clearDevServerUrlFile(): void {
    if (!IS_DEV_MODE) return;
    try {
      fs.rmSync(
        path.join(
          this.workspaceRoot,
          PATH_CONSTANTS.CTRLYOKE_DIR,
          PATH_CONSTANTS.DEV_DIR,
          PATH_CONSTANTS.SERVER_URL_FILE
        ),
        { force: true }
      );
    } catch (err) {
      Log.warn(
        `[CtrlYokeHostedServer] ctrlyoke: Failed to clear dev server-url file: ${err}`
      );
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.unregisterMemoryContext();
    if (this.devServerUrlFileOwned) this.clearDevServerUrlFile();
    this.viewerService.dispose();
    // Grants last until the running server stops. An instance that never
    // listened must leave another server's grants alone.
    if (this.startedAt !== undefined) oneTimeFileGrantRegistry.clear();
    void this.languageIntelligenceHost.dispose().catch((error: unknown) => {
      Log.warn(
        `[CtrlYokeHostedServer] Failed to stop language servers: ${String(error)}`
      );
    });
    for (const { watcher } of this.fileWatchers.values()) watcher.dispose();
    this.fileWatchers.clear();
    this.watchedFilesByClient.clear();
    this.hub.removeClient(this);
    if (this.heartbeatInterval !== undefined) {
      clearInterval(this.heartbeatInterval);
      this.heartbeatInterval = undefined;
    }
    for (const ws of this.connections) ws.close();
    this.connections.clear();
    this.wss.close();
    for (const ws of this.lspWss.clients) {
      if (ws.readyState === WebSocket.OPEN) ws.close(1001, "going away");
    }
    this.lspWss.close();
    this.licenseGate.dispose();
    this.httpServer.close();
  }

  private resolveWebviewDist(): string {
    // Vite outputs to out/ui/webview-react/ relative to the extension root.
    // Bundled entrypoints resolve __dirname to out/, while plain tsc output
    // (including extension-host tests) resolves it to out/server/.
    const bundledDist = path.join(__dirname, "ui", "webview-react");
    if (fs.existsSync(path.join(bundledDist, "index.html"))) return bundledDist;
    return path.join(__dirname, "..", "ui", "webview-react");
  }
}

function isValidPushSubscription(
  value: unknown
): value is WebPushSubscriptionPayload {
  if (!value || typeof value !== "object") {
    return false;
  }

  const candidate = value as Partial<WebPushSubscriptionPayload>;
  return Boolean(
    candidate.endpoint &&
    candidate.keys &&
    candidate.keys.auth &&
    candidate.keys.p256dh
  );
}
