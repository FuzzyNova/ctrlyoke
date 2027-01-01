import * as os from "os";
import * as assert from "assert";
import { execFileSync } from "child_process";
import { EventEmitter } from "events";
import { PassThrough } from "stream";
import * as fs from "fs";
import { request as httpRequest, type IncomingHttpHeaders } from "http";
import * as path from "path";
import { suite, test } from "mocha";
import { WebSocket } from "ws";
import { DashboardBroadcastHub } from "../../ui/DashboardBroadcastHub";
import { PostMessageDashboardSink } from "../../ui/PostMessageDashboardSink";
import { createHostedHarnessStatusUpdate } from "../../server/HostedServerMessageFactory";
import {
  CtrlYokeHostedServer,
  type HostedServerOptions,
  maskHostedServerUrlToken,
  sanitizeBrowserClientId,
} from "../../server/CtrlYokeHostedServer";
import {
  HARNESS_IDS,
  HOST_KINDS,
  HOSTED_CONNECTION_LIVENESS,
  HOSTED_TOKEN_HEADER,
  HARNESS_STATUS_STRINGS,
  HARNESS_VERSION_STATUSES,
  MESSAGE_TYPES,
  BROWSER_NOTIFICATION_MODES,
  LANGUAGE_SERVER_REQUEST_ORIGINS,
  THEME_KINDS,
  THEME_KIND_CSS_VAR,
  VSCODE_THEME_BODY_CLASSES,
  EXECUTION_STATES,
  SERVER_BIND_ADDRESSES,
  HOSTED_CLIENT_ACCESS,
  HOSTED_LICENSE_GATE,
  type HostedClientAccess,
} from "../../types/DashboardConstants";
import type { WorkflowSummary } from "../../types/CtrlYokeTypes";
import { configService } from "../../config/CtrlYokeConfigService";
import {
  buildHookNotificationEvent,
  buildTestNotificationEvent,
  type CtrlYokeNotificationEvent,
  type HookArtifact,
} from "../../core/notifications/NotificationEventFactory";
import { CompletionNotificationTracker } from "../../ui/notifications/CompletionNotificationTracker";
import { CTRLYOKE_SETTINGS_DEFAULTS } from "../../types/CtrlYokeSettings";
import {
  REDACTION_MARKER,
  RunSecretRedactor,
  secretRedactionService,
} from "../../utils/SecretRedactionService";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";
import { CodexHarnessAdapter } from "../../core/harness/codex/CodexHarnessAdapter";
import { ConfigurationUtils } from "../../utils/ConfigurationUtils";
import { oneTimeFileGrantRegistry } from "../../utils/OneTimeFileGrantRegistry";
import { NoopFileWatcherFactory } from "../helpers/NoopFileWatcherFactory";
import { InMemoryLanguageServerBackend } from "../helpers/InMemoryLanguageServerBackend";
import { LanguageIntelligenceHost } from "../../server/lsp/LanguageIntelligenceHost";
import { RunHistoryCache } from "../../core/orchestration/RunHistoryCache";
import { WorkspaceTreeExpiredError } from "../../server/WorkspaceTreeErrors";
import { CTRLYOKE_VERSION } from "../../utils/BuildConfig";

function hostedServerOptions(
  options: Partial<HostedServerOptions> = {}
): HostedServerOptions {
  return {
    hub: new DashboardBroadcastHub(),
    endpoint: {} as never,
    getOrchestrator: (() => ({})) as never,
    port: 0,
    fallbackPorts: [],
    bindAddress: "127.0.0.1",
    workspaceRoot: process.cwd(),
    namedWorkspaceRoots: [],
    token: "test-token",
    remoteAccess: {
      canUse: async () => false,
      begin: async () => false,
      onBlocked: () => undefined,
    },
    hostKind: HOST_KINDS.VSCODE,
    themeDefaults: {
      dark: ":root { --theme-default: dark; }",
      light: ":root { --theme-default: light; }",
    },
    fileWatcherFactory: new NoopFileWatcherFactory(),
    ...options,
  };
}

function createHostedServer(options: Partial<HostedServerOptions> = {}) {
  return new CtrlYokeHostedServer(hostedServerOptions(options));
}

class TestableHostedServer extends CtrlYokeHostedServer {
  async allowClient(remoteAddress: string | undefined): Promise<boolean> {
    return (
      (await this.resolveClientAccess(remoteAddress)) ===
      HOSTED_CLIENT_ACCESS.FULL
    );
  }
}

/** Treats every request as coming from another device over plain HTTP. */
class RemoteRequestTestHostedServer extends CtrlYokeHostedServer {
  protected override resolveClientAccess(
    _remoteAddress: string | undefined
  ): Promise<HostedClientAccess> {
    return super.resolveClientAccess("192.0.2.1");
  }

  protected override acceptsLicenseCredentials(): boolean {
    return super.acceptsLicenseCredentials("192.0.2.1");
  }
}

class FailedListenHttpServer extends EventEmitter {
  listen(): void {
    queueMicrotask(() => {
      const error = new Error(
        "cannot assign requested address"
      ) as NodeJS.ErrnoException;
      error.code = "EADDRNOTAVAIL";
      this.emit("error", error);
    });
  }

  close(): void {}
}

suite("CtrlYokeHostedServer listen cleanup", () => {
  test("removes its hub client and clears heartbeat when listen rejects", async () => {
    const hub = new DashboardBroadcastHub();
    let clientCount = 0;
    const addClient = hub.addClient.bind(hub);
    const removeClient = hub.removeClient.bind(hub);
    hub.addClient = (client) => {
      clientCount++;
      addClient(client);
    };
    hub.removeClient = (client) => {
      clientCount--;
      removeClient(client);
    };
    const server = createHostedServer({ hub });
    const internals = server as unknown as {
      httpServer: FailedListenHttpServer;
      heartbeatInterval: ReturnType<typeof setInterval> | undefined;
    };
    internals.httpServer = new FailedListenHttpServer();

    assert.strictEqual(clientCount, 1);
    assert.ok(internals.heartbeatInterval);
    await assert.rejects(server.listen(), { code: "EADDRNOTAVAIL" });

    assert.strictEqual(clientCount, 0);
    assert.strictEqual(internals.heartbeatInterval, undefined);
  });
});

suite("CtrlYokeHostedServer dashboard sink parity", () => {
  // The hosted server forwards each IDashboardSink method by hand, and the hub
  // calls optional methods with `?.`, so a missing forwarder silently hides
  // that update from every browser dashboard (headless steer targets and
  // approval cards were lost this way).
  test("forwards every update/notify method the panel sink implements", () => {
    const methodNames = (prototype: object): string[] =>
      Object.getOwnPropertyNames(prototype).filter((name) =>
        /^(update|notify)[A-Z]/.test(name)
      );
    const hostedMethods = new Set(methodNames(CtrlYokeHostedServer.prototype));
    const missing = methodNames(PostMessageDashboardSink.prototype).filter(
      (name) => !hostedMethods.has(name)
    );
    assert.deepStrictEqual(missing, []);
  });
});

suite("CtrlYokeHostedServer authentication", () => {
  test("rejects an empty access token", () => {
    assert.throws(
      () => createHostedServer({ token: "" }),
      /Hosted server access token must not be empty/
    );
  });
});

suite("CtrlYokeHostedServer public URL host", () => {
  test("uses a specific non-loopback bind address and lists it", () => {
    const server = createHostedServer({ bindAddress: "192.0.2.20" });
    const internals = server as unknown as {
      buildPublicUrl(port: number): string;
      resolvePublicHosts(): { host: string; availableIps: string[] };
    };

    assert.strictEqual(
      internals.buildPublicUrl(4312),
      "http://192.0.2.20:4312/?token=test-token"
    );
    assert.deepStrictEqual(internals.resolvePublicHosts().availableIps, [
      "192.0.2.20",
    ]);
    server.dispose();
  });

  test("uses localhost for loopback addresses", () => {
    for (const bindAddress of [
      "127.0.0.2",
      SERVER_BIND_ADDRESSES.IPV6_LOOPBACK,
      SERVER_BIND_ADDRESSES.LOCALHOST_NAME,
      SERVER_BIND_ADDRESSES.ALL_IPV6_INTERFACES,
    ]) {
      const server = createHostedServer({ bindAddress });
      const internals = server as unknown as {
        buildPublicUrl(port: number): string;
      };

      assert.strictEqual(
        internals.buildPublicUrl(4312),
        "http://localhost:4312/?token=test-token"
      );
      server.dispose();
    }
  });

  test("uses a discovered LAN address for all interfaces", () => {
    const server = createHostedServer({
      bindAddress: SERVER_BIND_ADDRESSES.ALL_INTERFACES,
    });
    const internals = server as unknown as {
      buildPublicUrl(port: number): string;
      getLanIps(): string[];
    };
    internals.getLanIps = () => ["192.0.2.21"];

    assert.strictEqual(
      internals.buildPublicUrl(4312),
      "http://192.0.2.21:4312/?token=test-token"
    );
    server.dispose();
  });

  test("brackets a specifically bound IPv6 address", () => {
    const server = createHostedServer({ bindAddress: "2001:db8::20" });
    const internals = server as unknown as {
      buildPublicUrl(port: number): string;
    };

    assert.strictEqual(
      internals.buildPublicUrl(4312),
      "http://[2001:db8::20]:4312/?token=test-token"
    );
    server.dispose();
  });
});

suite("CtrlYokeHostedServer remote access trial", () => {
  test("local dashboard access leaves the trial unused; the first remote client starts it", async () => {
    let trialStarted = false;
    let beginCalls = 0;
    const canUse = async () => true;
    const server = new TestableHostedServer({
      hub: new DashboardBroadcastHub(),
      endpoint: {} as never,
      getOrchestrator: (() => ({})) as never,
      port: 0,
      fallbackPorts: [],
      bindAddress: "0.0.0.0",
      workspaceRoot: process.cwd(),
      namedWorkspaceRoots: [],
      token: "test-token",
      remoteAccess: {
        canUse,
        begin: async () => {
          beginCalls++;
          trialStarted = true;
          return true;
        },
        onBlocked: () => undefined,
      },
      hostKind: HOST_KINDS.VSCODE,
      themeDefaults: {
        dark: ":root { --theme-default: dark; }",
        light: ":root { --theme-default: light; }",
      },
      fileWatcherFactory: new NoopFileWatcherFactory(),
    });

    assert.strictEqual(await canUse(), true);
    assert.strictEqual(trialStarted, false);
    assert.strictEqual(await server.allowClient("127.0.0.1"), true);
    assert.strictEqual(trialStarted, false);
    assert.strictEqual(await server.allowClient("192.0.2.1"), true);
    assert.strictEqual(trialStarted, true);
    assert.strictEqual(beginCalls, 1);
  });

  test("gates token-authenticated HTTP routes on remote access entitlement", async () => {
    for (const [allowed, expectedStatus] of [
      [false, 403],
      [true, 200],
    ] as const) {
      const workspaceRoot = makeTempDir("ctrlyoke-hosted-http-entitlement-");
      const token = "0123456789abcdef0123456789abcdef";
      const server = new RemoteRequestTestHostedServer(
        hostedServerOptions({
          workspaceRoot,
          token,
          remoteAccess: {
            canUse: async () => true,
            begin: async () => allowed,
            onBlocked: () => undefined,
          },
        })
      );
      try {
        const serverUrl = await server.listen();
        if (!serverUrl) throw new Error("Hosted server did not start");
        const response = await sendGetRequest(
          Number(new URL(serverUrl).port),
          `/manifest.webmanifest?token=${token}`
        );
        assert.strictEqual(response.statusCode, expectedStatus);
      } finally {
        server.dispose();
        removeTempDir(workspaceRoot);
      }
    }
  });
});

suite("CtrlYokeHostedServer license activation page", () => {
  const token = "0123456789abcdef0123456789abcdef";

  async function withRemoteServer(
    entitled: boolean,
    testBody: (port: number, blockedCount: () => number) => Promise<void>
  ): Promise<void> {
    const workspaceRoot = makeTempDir("ctrlyoke-hosted-license-gate-");
    let blocked = 0;
    const server = new RemoteRequestTestHostedServer(
      hostedServerOptions({
        workspaceRoot,
        token,
        bindAddress: SERVER_BIND_ADDRESSES.ALL_INTERFACES,
        remoteAccess: {
          canUse: async () => entitled,
          begin: async () => entitled,
          onBlocked: () => blocked++,
        },
      })
    );
    try {
      const serverUrl = await server.listen();
      if (!serverUrl) throw new Error("Hosted server did not start");
      // The server listens where it was asked to, entitled or not.
      assert.strictEqual(server.isBoundToAllInterfaces(), true);
      await testBody(Number(new URL(serverUrl).port), () => blocked);
    } finally {
      server.dispose();
      removeTempDir(workspaceRoot);
    }
  }

  function upgradeStatus(url: string): Promise<number> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      ws.on("error", () => undefined);
      ws.on("unexpected-response", (_request, response) => {
        response.resume();
        resolve(response.statusCode ?? 0);
      });
      ws.on("open", () => {
        ws.terminate();
        resolve(101);
      });
      setTimeout(() => reject(new Error("no upgrade answer")), 3000);
    });
  }

  test("an unentitled remote browser gets only the activation page", async () => {
    await withRemoteServer(false, async (port, blockedCount) => {
      const page = await sendGetRequest(port, `/?token=${token}`);
      assert.strictEqual(page.statusCode, 200);
      assert.ok(page.body.includes(HOSTED_LICENSE_GATE.BOOTSTRAP_GLOBAL));
      assert.ok(page.body.includes('"acceptsCredentials":false'));
      assert.ok(!page.body.includes("standalone-shim.js"));
      assert.ok(!page.body.includes("manifest.webmanifest"));
      const spaPage = await sendGetRequest(port, `/some/route?token=${token}`);
      assert.ok(spaPage.body.includes(HOSTED_LICENSE_GATE.BOOTSTRAP_GLOBAL));

      for (const route of [
        "/manifest.webmanifest",
        "/api/workflow-files",
        "/api/notifications/subscriptions",
      ]) {
        const response = await sendGetRequest(port, `${route}?token=${token}`);
        assert.strictEqual(response.statusCode, 403, route);
      }
      const base = `ws://127.0.0.1:${port}`;
      assert.strictEqual(await upgradeStatus(`${base}/ws?token=${token}`), 403);
      assert.strictEqual(
        await upgradeStatus(`${base}/ws/lsp?server=ts&token=${token}`),
        403
      );
      assert.strictEqual(
        await upgradeStatus(`${base}${HOSTED_LICENSE_GATE.SOCKET_PATH}`),
        401
      );
      assert.strictEqual(
        await upgradeStatus(
          `${base}${HOSTED_LICENSE_GATE.SOCKET_PATH}?token=${token}`
        ),
        101
      );
      // The upsell is reported once, not per request.
      assert.strictEqual(blockedCount(), 1);
    });
  });

  test("the activation page socket never receives dashboard broadcasts", async () => {
    const workspaceRoot = makeTempDir("ctrlyoke-hosted-license-gate-");
    const hub = new DashboardBroadcastHub();
    const server = new RemoteRequestTestHostedServer(
      hostedServerOptions({ workspaceRoot, token, hub })
    );
    try {
      const serverUrl = await server.listen();
      if (!serverUrl) throw new Error("Hosted server did not start");
      const ws = new WebSocket(
        `ws://127.0.0.1:${new URL(serverUrl).port}${HOSTED_LICENSE_GATE.SOCKET_PATH}?token=${token}`
      );
      const received: string[] = [];
      ws.on("message", (data) =>
        received.push(
          String((JSON.parse(data.toString()) as { type: string }).type)
        )
      );
      await new Promise<void>((resolve, reject) => {
        ws.once("open", resolve);
        ws.once("error", reject);
      });
      hub.postMessage({ type: MESSAGE_TYPES.WORKFLOWS_LIST, workflows: [] });
      hub.notifyStartupComplete();
      await new Promise((resolve) => setTimeout(resolve, 200));
      assert.deepStrictEqual(received, [MESSAGE_TYPES.LICENSE_GATE_STATE]);
      ws.close();
    } finally {
      server.dispose();
      removeTempDir(workspaceRoot);
    }
  });

  test("an entitled remote browser, including one starting the trial, gets the dashboard", async () => {
    await withRemoteServer(true, async (port, blockedCount) => {
      const page = await sendGetRequest(port, `/?token=${token}`);
      assert.ok(page.body.includes("standalone-shim.js"));
      assert.ok(!page.body.includes(HOSTED_LICENSE_GATE.BOOTSTRAP_GLOBAL));
      assert.strictEqual(blockedCount(), 0);
    });
  });
});

function sendJsonRequest(
  port: number,
  requestPath: string,
  method: "POST" | "PUT",
  body: unknown,
  headers: Record<string, string> = {}
): Promise<{ statusCode: number | undefined; body: string }> {
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      {
        hostname: "127.0.0.1",
        port,
        path: requestPath,
        method,
        headers: { "content-type": "application/json", ...headers },
      },
      (res) => {
        let responseBody = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          responseBody += chunk;
        });
        res.on("end", () =>
          resolve({ statusCode: res.statusCode, body: responseBody })
        );
      }
    );
    request.on("error", reject);
    request.end(JSON.stringify(body));
  });
}

function sendGetRequest(
  port: number,
  requestPath: string,
  headers: Record<string, string> = {},
  method: "GET" | "DELETE" = "GET"
): Promise<{
  statusCode: number | undefined;
  body: string;
  headers: IncomingHttpHeaders;
}> {
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      {
        hostname: "127.0.0.1",
        port,
        path: requestPath,
        method,
        headers,
      },
      (res) => {
        let responseBody = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          responseBody += chunk;
        });
        res.on("end", () =>
          resolve({
            statusCode: res.statusCode,
            body: responseBody,
            headers: res.headers,
          })
        );
      }
    );
    request.on("error", reject);
    request.end();
  });
}

suite("CtrlYokeHostedServer raw media route", () => {
  async function withServer(
    body: (root: string, port: number, token: string) => Promise<void>,
    workspaceSubdir?: string
  ): Promise<void> {
    const tempDir = makeTempDir("ctrlyoke-hosted-raw-media-");
    const root = workspaceSubdir
      ? path.join(tempDir, workspaceSubdir)
      : tempDir;
    fs.mkdirSync(root, { recursive: true });
    const token = "raw-media-test-token";
    const server = createHostedServer({ workspaceRoot: root, token });
    try {
      const serverUrl = await server.listen();
      if (!serverUrl) throw new Error("Hosted server did not start");
      await body(root, Number(new URL(serverUrl).port), token);
    } finally {
      server.dispose();
      removeTempDir(tempDir);
    }
  }

  // ASCII so the UTF-8 decoded response body compares verbatim; the route
  // only checks the extension, not that the bytes decode as an image.
  const PNG_BYTES = "png-test-bytes";

  test("serves working-tree media inside a dot-directory", async () => {
    await withServer(async (root, port, token) => {
      fs.mkdirSync(path.join(root, ".github"));
      fs.writeFileSync(path.join(root, ".github", "x.png"), PNG_BYTES);
      const response = await sendGetRequest(
        port,
        mediaUrl(".github/x.png", token)
      );
      assert.strictEqual(response.statusCode, 200, response.body);
      assert.strictEqual(response.body, PNG_BYTES);
      assert.strictEqual(response.headers["content-type"], "image/png");

      const unsatisfiable = await sendGetRequest(
        port,
        mediaUrl(".github/x.png", token),
        { Range: "bytes=100-" }
      );
      assert.strictEqual(unsatisfiable.statusCode, 416);
      assert.strictEqual(
        unsatisfiable.headers["content-range"],
        `bytes */${PNG_BYTES.length}`
      );
    });
  });

  test("serves working-tree media when the workspace is under a dot-directory", async () => {
    await withServer(
      async (root, port, token) => {
        fs.writeFileSync(path.join(root, "logo.png"), PNG_BYTES);
        const response = await sendGetRequest(
          port,
          mediaUrl("logo.png", token)
        );
        assert.strictEqual(response.statusCode, 200, response.body);
        assert.strictEqual(response.body, PNG_BYTES);
      },
      path.join(".dotted-parent", "workspace")
    );
  });

  function mediaUrl(pathName: string, token: string, ref?: string): string {
    const query = new URLSearchParams({ path: pathName, token });
    if (ref !== undefined) query.set("ref", ref);
    return `/api/workspace-viewer/raw?${query.toString()}`;
  }

  test("requires the token and rejects non-media extensions", async () => {
    await withServer(async (root, port, token) => {
      const page = await sendGetRequest(
        port,
        `/?token=${encodeURIComponent(token)}`
      );
      assert.strictEqual(page.statusCode, 200);
      assert.match(page.body, /media-src 'self'/);
      assert.match(page.body, /frame-src 'self'/);
      fs.writeFileSync(path.join(root, "sample.mp4"), "media");
      assert.strictEqual(
        (await sendGetRequest(port, mediaUrl("sample.mp4", ""))).statusCode,
        401
      );
      for (const disallowed of ["page.html", "image.svg", "script.js"]) {
        const response = await sendGetRequest(
          port,
          mediaUrl(disallowed, token)
        );
        assert.strictEqual(response.statusCode, 415, disallowed);
      }
    });
  });

  test("streams working-tree ranges and applies the media security headers", async () => {
    await withServer(async (root, port, token) => {
      fs.writeFileSync(path.join(root, "sample.mp4"), "0123456789");
      const response = await sendGetRequest(
        port,
        mediaUrl("sample.mp4", token),
        { Range: "bytes=2-5" }
      );
      assert.strictEqual(response.statusCode, 206);
      assert.strictEqual(response.body, "2345");
      assert.strictEqual(response.headers["content-range"], "bytes 2-5/10");
      assert.strictEqual(response.headers["cache-control"], "no-cache");
      assert.strictEqual(response.headers["content-type"], "video/mp4");
      assert.strictEqual(response.headers["x-content-type-options"], "nosniff");
      assert.strictEqual(response.headers["content-disposition"], "inline");
      assert.strictEqual(
        response.headers["content-security-policy"],
        "sandbox"
      );

      const unsatisfiable = await sendGetRequest(
        port,
        mediaUrl("sample.mp4", token),
        { Range: "bytes=20-" }
      );
      assert.strictEqual(unsatisfiable.statusCode, 416);
      assert.strictEqual(unsatisfiable.headers["content-range"], "bytes */10");

      fs.writeFileSync(path.join(root, "document.pdf"), "%PDF");
      const pdf = await sendGetRequest(port, mediaUrl("document.pdf", token));
      assert.strictEqual(pdf.statusCode, 200);
      assert.strictEqual(pdf.headers["content-type"], "application/pdf");
      assert.strictEqual(pdf.headers["content-disposition"], "inline");
      assert.strictEqual(pdf.headers["x-content-type-options"], "nosniff");
      assert.strictEqual(pdf.headers["content-security-policy"], undefined);
    });
  });

  test("serves immutable Git blobs with range, ETag and conditional caching", async () => {
    await withServer(async (root, port, token) => {
      const runGit = (...args: string[]) =>
        execFileSync("git", ["-C", root, ...args], {
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
        }).trim();
      runGit("init");
      runGit("config", "user.name", "ctrlyoke Test");
      runGit("config", "user.email", "ctrlyoke@example.com");
      fs.writeFileSync(path.join(root, "movie.mp4"), "abcdefghij");
      runGit("add", "movie.mp4");
      runGit("commit", "-m", "Add media");
      const commit = runGit("rev-parse", "HEAD");

      const response = await sendGetRequest(
        port,
        mediaUrl("movie.mp4", token, commit),
        { Range: "bytes=3-6" }
      );
      assert.strictEqual(response.statusCode, 206);
      assert.strictEqual(response.body, "defg");
      assert.strictEqual(response.headers["content-range"], "bytes 3-6/10");
      assert.strictEqual(
        response.headers["cache-control"],
        "private, max-age=31536000, immutable"
      );
      assert.strictEqual(
        response.headers.etag,
        `"${runGit("rev-parse", `${commit}:movie.mp4`)}"`
      );
      assert.strictEqual(
        response.headers["content-security-policy"],
        "sandbox"
      );

      const cached = await sendGetRequest(
        port,
        mediaUrl("movie.mp4", token, commit),
        { "If-None-Match": response.headers.etag ?? "" }
      );
      assert.strictEqual(cached.statusCode, 304);
      assert.strictEqual(
        cached.headers["cache-control"],
        response.headers["cache-control"]
      );

      const unsatisfiable = await sendGetRequest(
        port,
        mediaUrl("movie.mp4", token, commit),
        { Range: "bytes=30-" }
      );
      assert.strictEqual(unsatisfiable.statusCode, 416);
      assert.strictEqual(unsatisfiable.headers["content-range"], "bytes */10");

      fs.writeFileSync(path.join(root, "movie.mp4"), "staged-media");
      runGit("add", "movie.mp4");
      const index = await sendGetRequest(
        port,
        mediaUrl("movie.mp4", token, ":")
      );
      assert.strictEqual(index.statusCode, 200);
      assert.strictEqual(index.body, "staged-media");
      assert.strictEqual(index.headers["cache-control"], "no-cache");
      assert.ok(index.headers.etag);
    });
  });
});

suite("CtrlYokeHostedServer workspace file redaction", () => {
  async function withServer(
    testBody: (
      root: string,
      port: number,
      token: string,
      watcherFactory: NoopFileWatcherFactory
    ) => Promise<void>
  ): Promise<void> {
    const token =
      "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    const workspaceRoot = makeTempDir("ctrlyoke-hosted-file-redaction-");
    const watcherFactory = new NoopFileWatcherFactory();
    const server = createHostedServer({
      workspaceRoot,
      token,
      fileWatcherFactory: watcherFactory,
    });
    try {
      const serverUrl = await server.listen();
      if (!serverUrl) throw new Error("Hosted server did not start");
      await testBody(
        workspaceRoot,
        Number(new URL(serverUrl).port),
        token,
        watcherFactory
      );
    } finally {
      server.dispose();
      removeTempDir(workspaceRoot);
    }
  }

  function openBrowserTab(
    port: number,
    token: string,
    clientId: string
  ): Promise<WebSocket> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(
        `ws://127.0.0.1:${port}/ws?token=${token}&clientId=${clientId}`
      );
      ws.once("open", () => resolve(ws));
      ws.once("error", reject);
    });
  }

  function nextWorkspaceFileChanged(
    ws: WebSocket
  ): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        ws.off("message", handleMessage);
        reject(new Error("Timed out waiting for workspace file change"));
      }, 3000);
      const handleMessage = (raw: Buffer) => {
        const message = JSON.parse(raw.toString()) as Record<string, unknown>;
        if (message.type !== MESSAGE_TYPES.WORKSPACE_FILE_CHANGED) return;
        clearTimeout(timeout);
        ws.off("message", handleMessage);
        resolve(message);
      };
      ws.on("message", handleMessage);
    });
  }

  test("keeps the access token in the hosted page manifest link and start URL", async () => {
    await withServer(async (_root, port, token) => {
      const page = await sendGetRequest(port, `/?token=${token}`);
      assert.strictEqual(page.statusCode, 200);
      assert.ok(
        page.body.includes(
          `<link rel="manifest" href="/manifest.webmanifest?token=${token}" />`
        )
      );

      const manifest = await sendGetRequest(
        port,
        `/manifest.webmanifest?token=${token}`
      );
      assert.strictEqual(manifest.statusCode, 200);
      assert.strictEqual(
        JSON.parse(manifest.body).start_url,
        `/?token=${token}`
      );
    });
  });

  test("rejects unsafe hosted icon colors in HTML, manifest, and SVG", async () => {
    const unsafeColor =
      '#000"><script>alert(document.location)</script><link x="';
    configService.setCliOverlay({
      server: { iconBgColor: unsafeColor } as never,
    } as never);
    try {
      await withServer(async (_root, port, token) => {
        const page = await sendGetRequest(port, `/?token=${token}`);
        assert.strictEqual(page.statusCode, 200);
        assert.ok(!page.body.includes(unsafeColor));
        assert.ok(
          !page.body.includes("<script>alert(document.location)</script>")
        );

        const manifest = await sendGetRequest(
          port,
          `/manifest.webmanifest?token=${token}`
        );
        assert.strictEqual(manifest.statusCode, 200);
        assert.ok(!manifest.body.includes(unsafeColor));
        assert.ok(!manifest.body.includes("<script>"));

        const favicon = await sendGetRequest(port, "/favicon.svg");
        assert.strictEqual(favicon.statusCode, 200);
        assert.ok(!favicon.body.includes(unsafeColor));
        assert.ok(!favicon.body.includes("<script>"));
      });
    } finally {
      configService.setCliOverlay({});
    }
  });

  test("falls back for non-string hosted icon colors", async () => {
    configService.setCliOverlay({
      server: { iconBgColor: 1 } as never,
    } as never);
    try {
      await withServer(async (_root, port, token) => {
        const page = await sendGetRequest(port, `/?token=${token}`);
        assert.strictEqual(page.statusCode, 200);

        const manifest = await sendGetRequest(
          port,
          `/manifest.webmanifest?token=${token}`
        );
        assert.strictEqual(manifest.statusCode, 200);
        assert.ok(JSON.parse(manifest.body));
      });
    } finally {
      configService.setCliOverlay({});
    }
  });

  test("requires a token and patches /index.html as a hosted page", async () => {
    await withServer(async (_root, port, token) => {
      const unauthorized = await sendGetRequest(port, "/index.html");
      assert.strictEqual(unauthorized.statusCode, 401);

      const response = await sendGetRequest(port, `/index.html?token=${token}`);
      assert.strictEqual(response.statusCode, 200);
      assert.match(response.headers["cache-control"] ?? "", /no-store/);
      const rootPage = await sendGetRequest(port, `/?token=${token}`);
      assert.strictEqual(response.body, rootPage.body);
      assert.ok(response.body.includes("/standalone-shim.js"));
      assert.ok(
        response.body.includes(
          `window.__ctrlyokeServerVersion=${JSON.stringify(CTRLYOKE_VERSION)}`
        )
      );
      const shim = await sendGetRequest(port, "/standalone-shim.js");
      assert.strictEqual(shim.statusCode, 200);
      assert.match(shim.headers["cache-control"] ?? "", /max-age=0/);
      assert.strictEqual(
        shim.headers["cross-origin-resource-policy"],
        "same-origin"
      );
      assert.ok(response.body.includes(`/manifest.webmanifest?token=${token}`));
      assert.ok(!response.body.includes("{{cspSource}}"));
      assert.ok(!response.body.includes("{{codiconsUri}}"));
      assert.ok(!response.body.includes("{{customIconsUri}}"));
      assert.ok(!response.body.includes("{{typoUri}}"));
      const serviceWorker = await sendGetRequest(
        port,
        "/ctrlyoke-service-worker.js"
      );
      assert.strictEqual(serviceWorker.statusCode, 200);
      assert.match(serviceWorker.headers["cache-control"] ?? "", /no-store/);
      assert.ok(!serviceWorker.body.includes("caches.open"));
    });
  });

  test("static fallback cannot serve encoded entry HTML or raw favicon", async () => {
    await withServer(async (_root, port, token) => {
      for (const requestPath of [
        "/%69ndex.html",
        "/index%2ehtml",
        "/./index.html",
        "/%5Cindex.html",
        "/.%5Cindex.html",
        "/a%5C..%5Cindex.html",
        "/%5Cfavicon.svg",
      ]) {
        const response = await sendGetRequest(port, requestPath);
        assert.notStrictEqual(response.statusCode, 200, requestPath);
        assert.ok(!response.body.includes("{{cspSource}}"), requestPath);
      }

      const encodedFavicon = await sendGetRequest(port, "/%66avicon.svg");
      assert.notStrictEqual(encodedFavicon.statusCode, 200);

      const authorizedEntry = await sendGetRequest(
        port,
        `/index.html?token=${token}`
      );
      assert.strictEqual(authorizedEntry.statusCode, 200);
      assert.ok(!authorizedEntry.body.includes("{{cspSource}}"));
    });
  });

  test("static fallback blocks NTFS aliases for protected files without a token", async function () {
    if (process.platform !== "win32") this.skip();
    await withServer(async (_root, port) => {
      for (const requestPath of [
        "/index.html::$DATA",
        "/INDEX~1.HTM",
        "/./INDEX~1.HTM",
        "/a/../INDEX~1.HTM",
        "/.%5CINDEX~1.HTM",
        "/./index.html::$DATA",
        "/%5Cindex.html::$DATA",
        "/favicon.svg::$DATA",
        "/./favicon.svg::$DATA",
        "/FAVICO~1.SVG",
        "/./FAVICO~1.SVG",
      ]) {
        const response = await sendGetRequest(port, requestPath);
        assert.strictEqual(response.statusCode, 404, requestPath);
        assert.ok(!response.body.includes("{{cspSource}}"), requestPath);
        assert.ok(!response.body.includes("<html"), requestPath);
      }

      const legitimateAsset = await sendGetRequest(port, "/standalone-shim.js");
      assert.strictEqual(legitimateAsset.statusCode, 200);
      assert.ok(legitimateAsset.body.length > 0);
    });
  });

  test("returns credential files read-only with redacted content", async () => {
    await withServer(async (root, port, token) => {
      fs.writeFileSync(
        path.join(root, "app.env"),
        "# config\nAPI_KEY=sk-live-4f9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c\nPORT=3000\n"
      );
      const response = await sendGetRequest(
        port,
        `/api/workspace-viewer/file?path=app.env&token=${encodeURIComponent(token)}`
      );

      assert.strictEqual(response.statusCode, 200);
      const file = JSON.parse(response.body) as {
        content: string;
        readOnly?: boolean;
        reason?: string;
      };
      assert.strictEqual(file.readOnly, true);
      assert.match(file.reason ?? "", /secret/i);
      assert.ok(file.content.includes(REDACTION_MARKER));
      assert.ok(!file.content.includes("sk-live-"));
    });
  });

  test("redacts credentials in streamed full-diff downloads", async () => {
    await withServer(async (root, port, token) => {
      const filePath = path.join(root, "app.env");
      fs.writeFileSync(filePath, "PORT=3000\n");
      execFileSync("git", ["init", "-q"], { cwd: root });
      execFileSync("git", ["config", "user.email", "test@example.com"], {
        cwd: root,
      });
      execFileSync("git", ["config", "user.name", "Test"], { cwd: root });
      execFileSync("git", ["add", "app.env"], { cwd: root });
      execFileSync("git", ["commit", "-qm", "add env"], { cwd: root });
      const secret = "sk-live-4f9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c";
      fs.appendFileSync(filePath, `API_KEY=${secret}\n`);

      const response = await sendGetRequest(
        port,
        `/api/workspace-viewer/git-ref-diff-download?ref=~diff&token=${encodeURIComponent(token)}`
      );
      assert.strictEqual(response.statusCode, 200);
      assert.ok(response.body.includes(REDACTION_MARKER));
      assert.ok(!response.body.includes(secret));
    });
  });

  test("rejects saving a newly introduced redaction marker without changing the file", async () => {
    await withServer(async (root, port, token) => {
      const original = "PORT=3000\n";
      fs.writeFileSync(path.join(root, "app.env"), original);
      const response = await sendJsonRequest(
        port,
        `/api/workspace-viewer/file?token=${encodeURIComponent(token)}`,
        "PUT",
        {
          path: "app.env",
          content: `API_KEY=${REDACTION_MARKER}\nPORT=4000\n`,
          baseModifiedAt: fs.statSync(path.join(root, "app.env")).mtimeMs,
        }
      );

      assert.strictEqual(response.statusCode, 400);
      assert.strictEqual(
        fs.readFileSync(path.join(root, "app.env"), "utf8"),
        original
      );
    });
  });

  test("returns 400 for a body-less viewer mutation POST", async () => {
    await withServer(async (_root, port, token) => {
      const response = await new Promise<{
        statusCode: number | undefined;
        body: string;
      }>((resolve, reject) => {
        const request = httpRequest(
          {
            hostname: "127.0.0.1",
            port,
            path: `/api/workspace-viewer/copy?token=${encodeURIComponent(token)}`,
            method: "POST",
          },
          (res) => {
            let body = "";
            res.setEncoding("utf8");
            res.on("data", (chunk: string) => {
              body += chunk;
            });
            res.on("end", () => resolve({ statusCode: res.statusCode, body }));
          }
        );
        request.on("error", reject);
        request.end();
      });

      assert.strictEqual(response.statusCode, 400);
      assert.deepStrictEqual(JSON.parse(response.body), {
        error: "sourcePath and destDir are required",
      });
    });
  });

  test("ordinary files still round-trip through GET and PUT", async () => {
    await withServer(async (root, port, token) => {
      const diskPath = path.join(root, "notes.txt");
      fs.writeFileSync(diskPath, "hello\n");
      fs.utimesSync(diskPath, new Date("2020-01-01"), new Date("2020-01-01"));
      const fileUrl = `/api/workspace-viewer/file?path=notes.txt&token=${encodeURIComponent(token)}`;
      const read = await sendGetRequest(port, fileUrl);
      assert.strictEqual(read.statusCode, 200);
      const original = JSON.parse(read.body) as {
        content: string;
        modifiedAt: number;
      };
      assert.strictEqual(original.content, "hello\n");
      assert.strictEqual(original.modifiedAt, fs.statSync(diskPath).mtimeMs);

      const save = await sendJsonRequest(
        port,
        `/api/workspace-viewer/file?token=${encodeURIComponent(token)}`,
        "PUT",
        {
          path: "notes.txt",
          content: "updated\n",
          baseModifiedAt: original.modifiedAt,
        }
      );
      assert.strictEqual(save.statusCode, 200);
      const saved = JSON.parse(save.body) as { modifiedAt: number };
      assert.strictEqual(saved.modifiedAt, fs.statSync(diskPath).mtimeMs);
      assert.strictEqual(fs.readFileSync(diskPath, "utf8"), "updated\n");

      const staleSave = await sendJsonRequest(
        port,
        `/api/workspace-viewer/file?token=${encodeURIComponent(token)}`,
        "PUT",
        {
          path: "notes.txt",
          content: "stale overwrite\n",
          baseModifiedAt: original.modifiedAt,
        }
      );
      assert.strictEqual(staleSave.statusCode, 409);
      assert.strictEqual(fs.readFileSync(diskPath, "utf8"), "updated\n");
    });
  });

  test("two tabs receive file changes and the second stale save returns 409", async () => {
    await withServer(async (root, port, token, watcherFactory) => {
      const diskPath = path.join(root, "notes.txt");
      fs.writeFileSync(diskPath, "hello\n");
      fs.utimesSync(diskPath, new Date("2020-01-01"), new Date("2020-01-01"));
      const tabA = await openBrowserTab(port, token, "tab-a");
      const tabB = await openBrowserTab(port, token, "tab-b");
      try {
        for (const clientId of ["tab-a", "tab-b"]) {
          const watch = await sendJsonRequest(
            port,
            `/api/workspace-viewer/file/watch?token=${token}`,
            "POST",
            { path: "notes.txt" },
            { "x-ctrlyoke-client-id": clientId }
          );
          assert.strictEqual(watch.statusCode, 200);
        }
        assert.strictEqual(watcherFactory.watchers.length, 1);

        const read = await sendGetRequest(
          port,
          `/api/workspace-viewer/file?path=notes.txt&token=${token}`
        );
        const loaded = JSON.parse(read.body) as { modifiedAt: number };
        const tabAChange = nextWorkspaceFileChanged(tabA);
        const tabBChange = nextWorkspaceFileChanged(tabB);
        const saved = await sendJsonRequest(
          port,
          `/api/workspace-viewer/file?token=${token}`,
          "PUT",
          {
            path: "notes.txt",
            content: "tab A\n",
            baseModifiedAt: loaded.modifiedAt,
          },
          { "x-ctrlyoke-client-id": "tab-a" }
        );
        assert.strictEqual(saved.statusCode, 200);
        assert.strictEqual((await tabAChange).clientId, "browser:tab-a");
        assert.strictEqual((await tabBChange).clientId, "browser:tab-a");

        const stale = await sendJsonRequest(
          port,
          `/api/workspace-viewer/file?token=${token}`,
          "PUT",
          {
            path: "notes.txt",
            content: "tab B\n",
            baseModifiedAt: loaded.modifiedAt,
          },
          { "x-ctrlyoke-client-id": "tab-b" }
        );
        assert.strictEqual(stale.statusCode, 409);
        assert.strictEqual(fs.readFileSync(diskPath, "utf8"), "tab A\n");

        const externalTabAChange = nextWorkspaceFileChanged(tabA);
        const externalTabBChange = nextWorkspaceFileChanged(tabB);
        fs.writeFileSync(diskPath, "external\n");
        watcherFactory.fireChange(diskPath);
        assert.strictEqual((await externalTabAChange).path, "notes.txt");
        assert.strictEqual((await externalTabBChange).path, "notes.txt");
      } finally {
        tabA.close();
        tabB.close();
      }
    });
  });

  test("shared file watchers report each subscriber's viewer path", async () => {
    await withServer(async (root, port, token, watcherFactory) => {
      const realPath = path.join(root, "real.ts");
      const linkPath = path.join(root, "link.ts");
      fs.writeFileSync(realPath, "export {};\n");
      try {
        fs.symlinkSync(realPath, linkPath, "file");
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "EPERM" || code === "EACCES" || code === "ENOTSUP") {
          return;
        }
        throw error;
      }

      const linkTab = await openBrowserTab(port, token, "link-tab");
      const realTab = await openBrowserTab(port, token, "real-tab");
      try {
        for (const [clientId, viewerPath] of [
          ["link-tab", "link.ts"],
          ["real-tab", "real.ts"],
        ]) {
          const watch = await sendJsonRequest(
            port,
            `/api/workspace-viewer/file/watch?token=${token}`,
            "POST",
            { path: viewerPath },
            { "x-ctrlyoke-client-id": clientId }
          );
          assert.strictEqual(watch.statusCode, 200);
        }
        assert.strictEqual(watcherFactory.watchers.length, 1);

        const linkChange = nextWorkspaceFileChanged(linkTab);
        const realChange = nextWorkspaceFileChanged(realTab);
        fs.writeFileSync(realPath, "export const changed = true;\n");
        watcherFactory.fireChange(realPath);

        assert.strictEqual((await linkChange).path, "link.ts");
        assert.strictEqual((await realChange).path, "real.ts");
      } finally {
        linkTab.close();
        realTab.close();
      }
    });
  });

  // Runs everywhere, unlike the symlink case above, which Windows skips
  // without symlink privilege.
  test("file watcher changes reach only the tabs watching that file", async () => {
    await withServer(async (root, port, token, watcherFactory) => {
      const aPath = path.join(root, "a.txt");
      const bPath = path.join(root, "b.txt");
      fs.writeFileSync(aPath, "a\n");
      fs.writeFileSync(bPath, "b\n");
      const tabA = await openBrowserTab(port, token, "tab-a");
      const tabB = await openBrowserTab(port, token, "tab-b");
      try {
        for (const [clientId, viewerPath] of [
          ["tab-a", "a.txt"],
          ["tab-b", "b.txt"],
        ]) {
          const watch = await sendJsonRequest(
            port,
            `/api/workspace-viewer/file/watch?token=${token}`,
            "POST",
            { path: viewerPath },
            { "x-ctrlyoke-client-id": clientId }
          );
          assert.strictEqual(watch.statusCode, 200);
        }
        const [aWatcher, bWatcher] = watcherFactory.watchers;

        // Each socket delivers in send order, so had tab B been sent a.txt's
        // change it would arrive ahead of b.txt's.
        const tabBChange = nextWorkspaceFileChanged(tabB);
        const tabAChange = nextWorkspaceFileChanged(tabA);
        aWatcher.fireChange(aPath);
        assert.strictEqual((await tabAChange).path, "a.txt");
        bWatcher.fireChange(bPath);
        assert.strictEqual((await tabBChange).path, "b.txt");
      } finally {
        tabA.close();
        tabB.close();
      }
    });
  });
});

suite("CtrlYokeHostedServer theme defaults", () => {
  async function withThemePage(
    theme: "auto" | "light" | "dark",
    query: string,
    inspect: (html: string, token: string) => void,
    capturedVars?: Record<string, string>
  ): Promise<void> {
    configService.setCliOverlay({ server: { theme } } as never);
    const token = "0123456789abcdef0123456789abcdef";
    const server = createHostedServer({ token });
    if (capturedVars) server.updateThemeVars(capturedVars);
    try {
      const serverUrl = await server.listen();
      if (!serverUrl) throw new Error("Hosted server did not start");
      const port = Number(new URL(serverUrl).port);
      const page = await sendGetRequest(
        port,
        `/?token=${token}${query ? `&${query}` : ""}`
      );
      assert.strictEqual(page.statusCode, 200);
      inspect(page.body, token);
    } finally {
      server.dispose();
      configService.setCliOverlay({});
    }
  }

  test("auto serves both defaults for the browser color preference", async () => {
    await withThemePage("auto", "", (html) => {
      assert.ok(html.includes("@media (prefers-color-scheme: dark)"));
      assert.ok(html.includes("@media (prefers-color-scheme: light)"));
      assert.ok(html.includes("--theme-default: dark"));
      assert.ok(html.includes("--theme-default: light"));
      assert.ok(html.includes('<body class="vscode-dark"'));
    });
  });

  test("light and dark force one default theme", async () => {
    await withThemePage("light", "", (html) => {
      assert.ok(html.includes("--theme-default: light"));
      assert.ok(!html.includes("--theme-default: dark"));
      assert.ok(!html.includes("prefers-color-scheme"));
      assert.ok(html.includes('<body class="vscode-light"'));
    });
    await withThemePage("dark", "", (html) => {
      assert.ok(html.includes("--theme-default: dark"));
      assert.ok(!html.includes("--theme-default: light"));
      assert.ok(!html.includes("prefers-color-scheme"));
      assert.ok(html.includes('<body class="vscode-dark"'));
    });
  });

  test("valid query theme overrides the configured mode", async () => {
    await withThemePage("dark", "theme=light", (html) => {
      assert.ok(html.includes("--theme-default: light"));
      assert.ok(!html.includes("--theme-default: dark"));
      assert.ok(html.includes('<body class="vscode-light"'));
    });
  });

  test("captured vars override defaults and determine the body class", async () => {
    await withThemePage(
      "dark",
      "theme=light",
      (html) => {
        assert.ok(html.includes("--theme-default: light"));
        assert.ok(html.includes("--vscode-editor-background: #123456;"));
        assert.ok(html.includes('<body class="vscode-dark"'));
      },
      {
        "--vscode-editor-background": "#123456",
        "--cy-color-theme-kind": "dark",
      }
    );
  });

  test("high-contrast light emits both high-contrast body classes", async () => {
    await withThemePage(
      "dark",
      "",
      (html) => {
        assert.ok(
          html.includes(
            `<body class="${VSCODE_THEME_BODY_CLASSES.HIGH_CONTRAST} ${VSCODE_THEME_BODY_CLASSES.HIGH_CONTRAST_LIGHT}"`
          )
        );
      },
      { [THEME_KIND_CSS_VAR]: THEME_KINDS.HIGH_CONTRAST_LIGHT }
    );
    await withThemePage(
      "light",
      "",
      (html) => {
        assert.ok(
          html.includes(
            `<body class="${VSCODE_THEME_BODY_CLASSES.HIGH_CONTRAST}"`
          )
        );
      },
      { [THEME_KIND_CSS_VAR]: THEME_KINDS.HIGH_CONTRAST }
    );
  });
});

suite("CtrlYokeHostedServer restart support", () => {
  test("tells a browser it is local, reports what it started with, and announces a restart to dashboard sockets only", async () => {
    const token = "0123456789abcdef0123456789abcdef";
    const workspaceRoot = makeTempDir("ctrlyoke-hosted-restart-");
    const startedWith = {
      port: 0,
      fallbackPorts: [],
      bindAddress: "127.0.0.1",
      tls: { enabled: false, certPath: "", keyPath: "" },
    };
    const server = createHostedServer({
      endpoint: {
        requestThemeCapture: () => undefined,
        disconnectClient: () => undefined,
        routeClientMessage: async () => undefined,
      } as never,
      workspaceRoot,
      token,
      hostKind: HOST_KINDS.STANDALONE,
      startedWith,
    });
    const connect = (socketPath: string) =>
      new Promise<{ ws: WebSocket; received: Array<Record<string, unknown>> }>(
        (resolve, reject) => {
          const ws = new WebSocket(
            `ws://127.0.0.1:${new URL(server.getServerUrl()!).port}${socketPath}?token=${token}`
          );
          const received: Array<Record<string, unknown>> = [];
          ws.on("message", (data) =>
            received.push(JSON.parse(data.toString()))
          );
          ws.once("open", () => resolve({ ws, received }));
          ws.once("error", reject);
        }
      );
    try {
      assert.strictEqual(server.getRunningInfo(), undefined);
      const before = Date.now();
      await server.listen();
      const info = server.getRunningInfo();
      assert.strictEqual(info?.hostKind, HOST_KINDS.STANDALONE);
      assert.deepStrictEqual(info?.settings, startedWith);
      assert.ok(info.startedAt >= before);
      assert.ok(server.usesToken(token));
      assert.ok(!server.usesToken("other"));

      const dashboard = await connect("/ws");
      const gate = await connect(HOSTED_LICENSE_GATE.SOCKET_PATH);
      dashboard.ws.send(JSON.stringify({ type: MESSAGE_TYPES.READY }));
      await new Promise((resolve) => setTimeout(resolve, 100));
      const announcement = {
        port: 4800,
        https: true,
        loopbackOnly: false,
        tokenChanged: false,
      };
      server.announceRestart(announcement);
      await new Promise((resolve) => setTimeout(resolve, 100));

      assert.deepStrictEqual(
        dashboard.received.find(
          (m) => m.type === MESSAGE_TYPES.HOSTED_CLIENT_INFO
        ),
        {
          type: MESSAGE_TYPES.HOSTED_CLIENT_INFO,
          clientIsLocal: true,
          serverVersion: CTRLYOKE_VERSION,
        }
      );
      assert.deepStrictEqual(
        dashboard.received.find(
          (m) => m.type === MESSAGE_TYPES.SERVER_RESTARTING
        ),
        { type: MESSAGE_TYPES.SERVER_RESTARTING, ...announcement }
      );
      assert.ok(
        !gate.received.some((m) => m.type === MESSAGE_TYPES.SERVER_RESTARTING)
      );
      dashboard.ws.close();
      gate.ws.close();
    } finally {
      server.dispose();
      removeTempDir(workspaceRoot);
    }
  });
});

suite("CtrlYokeHostedServer WebSocket security", () => {
  async function withServer(
    testBody: (
      port: number,
      token: string,
      wasConnectionObserved: () => boolean
    ) => Promise<void>,
    routeClientMessage: (
      message: unknown,
      send: (reply: unknown) => void
    ) => Promise<void> = async () => undefined
  ): Promise<void> {
    const token = "0123456789abcdef0123456789abcdef";
    const workspaceRoot = makeTempDir("ctrlyoke-hosted-websocket-");
    let connectionObserved = false;
    const webviewProvider = {
      requestThemeCapture: () => {
        connectionObserved = true;
      },
      disconnectClient: () => undefined,
      routeClientMessage,
    };
    const server = createHostedServer({
      endpoint: webviewProvider as never,
      workspaceRoot,
      token,
    });
    try {
      const serverUrl = await server.listen();
      if (!serverUrl) throw new Error("Hosted server did not start");
      await testBody(
        Number(new URL(serverUrl).port),
        token,
        () => connectionObserved
      );
    } finally {
      server.dispose();
      removeTempDir(workspaceRoot);
    }
  }

  function rejectedUpgradeStatus(url: string): Promise<number | undefined> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      const timeout = setTimeout(() => {
        ws.terminate();
        reject(new Error("WebSocket upgrade was not refused"));
      }, 3000);
      ws.on("error", () => undefined);
      ws.on("unexpected-response", (_request, response) => {
        clearTimeout(timeout);
        response.resume();
        resolve(response.statusCode);
      });
      ws.on("open", () => {
        clearTimeout(timeout);
        ws.terminate();
        reject(new Error("WebSocket upgrade unexpectedly succeeded"));
      });
    });
  }

  test("refuses WebSocket upgrades without the correct token before connection", async () => {
    await withServer(async (port, token, wasConnectionObserved) => {
      const baseUrl = `ws://127.0.0.1:${port}/ws`;
      assert.strictEqual(await rejectedUpgradeStatus(baseUrl), 401);
      assert.strictEqual(
        await rejectedUpgradeStatus(`${baseUrl}?token=wrong-token`),
        401
      );
      assert.strictEqual(wasConnectionObserved(), false);

      const valid = new WebSocket(`${baseUrl}?token=${token}`);
      await new Promise<void>((resolve, reject) => {
        valid.once("open", resolve);
        valid.once("error", reject);
      });
      assert.strictEqual(wasConnectionObserved(), true);
      valid.close();
    });
  });

  test("accepts the token header on WebSocket upgrades, like HTTP routes", async () => {
    await withServer(async (port, token) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, {
        headers: { [HOSTED_TOKEN_HEADER]: token },
      });
      await new Promise<void>((resolve, reject) => {
        ws.once("open", resolve);
        ws.once("error", reject);
      });
      ws.close();
    });
  });

  test("routes LSP sockets separately and applies the same token check", async () => {
    await withServer(async (port, token, wasConnectionObserved) => {
      const baseUrl = `ws://127.0.0.1:${port}/ws/lsp?server=missing`;
      assert.strictEqual(await rejectedUpgradeStatus(baseUrl), 401);
      assert.strictEqual(
        await rejectedUpgradeStatus(`${baseUrl}&token=wrong-token`),
        401
      );
      assert.strictEqual(wasConnectionObserved(), false);

      const lsp = new WebSocket(`${baseUrl}&token=${token}`);
      await new Promise<void>((resolve, reject) => {
        lsp.once("open", resolve);
        lsp.once("error", reject);
      });
      const closeCode = await new Promise<number>((resolve) => {
        lsp.once("close", (code) => resolve(code));
      });
      assert.strictEqual(closeCode, 4404);
      assert.strictEqual(wasConnectionObserved(), false);
    });
  });

  test("closes connected LSP sockets with going-away on server disposal", async () => {
    const workspaceRoot = makeTempDir("ctrlyoke-hosted-lsp-dispose-");
    fs.writeFileSync(
      path.join(workspaceRoot, "example.ts"),
      "const value = 1;\n"
    );
    const backend = new InMemoryLanguageServerBackend(workspaceRoot);
    const languageIntelligenceHost = new LanguageIntelligenceHost({
      backend,
      workspaceRoot,
      namedWorkspaceRoots: [],
      isWorkspaceTrusted: () => true,
    });
    const token = "0123456789abcdef0123456789abcdef";
    const server = createHostedServer({
      workspaceRoot,
      token,
      languageIntelligenceHost,
    });
    try {
      const lookup = await languageIntelligenceHost.lookupSession(
        "example.ts",
        LANGUAGE_SERVER_REQUEST_ORIGINS.EDITOR
      );
      assert.ok(lookup.session);
      const serverUrl = await server.listen();
      if (!serverUrl) throw new Error("Hosted server did not start");
      const lspUrl = new URL(serverUrl);
      lspUrl.protocol = "ws:";
      lspUrl.pathname = "/ws/lsp";
      lspUrl.searchParams.set("server", lookup.session.id);
      lspUrl.searchParams.set("token", token);
      const ws = new WebSocket(lspUrl);
      await new Promise<void>((resolve, reject) => {
        ws.once("open", resolve);
        ws.once("error", reject);
      });
      const closed = new Promise<number>((resolve) => {
        ws.once("close", (code) => resolve(code));
      });
      server.dispose();
      assert.strictEqual(await closed, 1001);
    } finally {
      server.dispose();
      removeTempDir(workspaceRoot);
    }
  });

  test("keeps language-server file access inside the workspace", async () => {
    type CreateProxyArgs = Parameters<LanguageIntelligenceHost["createProxy"]>;
    let captured: ((args: CreateProxyArgs) => void) | undefined;
    const callbacks = new Promise<CreateProxyArgs>((resolve) => {
      captured = resolve;
    });
    class CapturingHost extends LanguageIntelligenceHost {
      override createProxy(...args: CreateProxyArgs) {
        captured?.(args);
        return super.createProxy(...args);
      }
    }
    const workspaceRoot = makeTempDir("ctrlyoke-hosted-lsp-external-");
    const outside = fs.realpathSync(makeTempDir("ctrlyoke-hosted-outside-"));
    const externalFile = path.join(outside, "external.ts");
    fs.writeFileSync(path.join(workspaceRoot, "example.ts"), "const a = 1;\n");
    fs.writeFileSync(externalFile, "const b = 2;\n");
    const resolveRoots = ConfigurationUtils.getUserOpenableExternalRoots;
    ConfigurationUtils.getUserOpenableExternalRoots = () => [outside];
    const languageIntelligenceHost = new CapturingHost({
      backend: new InMemoryLanguageServerBackend(workspaceRoot),
      workspaceRoot,
      namedWorkspaceRoots: [],
      isWorkspaceTrusted: () => true,
    });
    const token = "0123456789abcdef0123456789abcdef";
    const server = createHostedServer({
      workspaceRoot,
      token,
      languageIntelligenceHost,
    });
    let ws: WebSocket | undefined;
    try {
      const lookup = await languageIntelligenceHost.lookupSession(
        "example.ts",
        LANGUAGE_SERVER_REQUEST_ORIGINS.EDITOR
      );
      assert.ok(lookup.session);
      const serverUrl = await server.listen();
      if (!serverUrl) throw new Error("Hosted server did not start");
      const port = new URL(serverUrl).port;
      ws = new WebSocket(
        `ws://127.0.0.1:${port}/ws/lsp?server=${encodeURIComponent(lookup.session.id)}&token=${token}`
      );
      const [, , canOpenPath, operations] = await callbacks;
      assert.ok(operations);

      assert.strictEqual(await canOpenPath("example.ts"), true);
      assert.strictEqual(await canOpenPath(externalFile), false);
      assert.deepStrictEqual(await operations.readFile(externalFile), {
        content: "",
        readOnly: true,
      });
      await assert.rejects(
        operations.writeFile(externalFile, "changed"),
        /read-only/
      );
      assert.strictEqual(
        fs.readFileSync(externalFile, "utf8"),
        "const b = 2;\n"
      );
    } finally {
      ConfigurationUtils.getUserOpenableExternalRoots = resolveRoots;
      ws?.terminate();
      server.dispose();
      removeTempDir(workspaceRoot);
      removeTempDir(outside);
    }
  });

  test("ends one-time file grants only when a running server stops", async () => {
    const granted = path.join(os.tmpdir(), "ctrlyoke-granted-once.txt");
    try {
      oneTimeFileGrantRegistry.grant(granted);
      createHostedServer().dispose();
      assert.strictEqual(oneTimeFileGrantRegistry.has(granted), true);

      const running = createHostedServer();
      await running.listen();
      running.dispose();
      assert.strictEqual(oneTimeFileGrantRegistry.has(granted), false);
    } finally {
      oneTimeFileGrantRegistry.clear();
    }
  });

  test("token-gates language-server session lookup", async () => {
    await withServer(async (port, token) => {
      assert.strictEqual(
        (await sendGetRequest(port, "/api/lsp/session?path=src/main.ts"))
          .statusCode,
        401
      );
      const response = await sendGetRequest(
        port,
        `/api/lsp/session?path=src/main.ts&token=${token}`
      );
      assert.strictEqual(response.statusCode, 200);
      assert.deepStrictEqual(JSON.parse(response.body), {
        session: null,
        reason: "no server",
      });
    });
  });

  test("closes a WebSocket that sends a frame over maxPayload", async () => {
    await withServer(async (port, token) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${token}`);
      await new Promise<void>((resolve, reject) => {
        ws.once("open", resolve);
        ws.once("error", reject);
      });
      const closed = new Promise<number>((resolve) => {
        ws.once("close", (code) => resolve(code));
      });
      ws.send(Buffer.alloc(24 * 1024 * 1024 + 1));
      assert.strictEqual(await closed, 1009);
    });
  });

  test("compresses large dashboard messages with permessage-deflate", async () => {
    // Repetitive like run-view JSON, so a compressed frame is a small
    // fraction of the serialized size; an uncompressed one is the whole of it.
    const payload = JSON.stringify(
      Array.from({ length: 4000 }, (_, index) => ({
        type: "cliOutput",
        index,
        text: "tool call completed",
      }))
    );
    await withServer(
      async (port, token) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?token=${token}`);
        let upgradeSocket: import("net").Socket | undefined;
        ws.once("upgrade", (response) => {
          upgradeSocket = response.socket;
        });
        await new Promise<void>((resolve, reject) => {
          ws.once("open", resolve);
          ws.once("error", reject);
        });
        assert.match(ws.extensions, /permessage-deflate/);

        const reply = new Promise<string>((resolve) => {
          ws.on("message", (data) => {
            const text = String(data);
            if (text.includes("largeReply")) resolve(text);
          });
        });
        ws.send(JSON.stringify({ type: "probe" }));
        const received = await reply;
        ws.close();

        assert.ok(received.length > payload.length);
        assert.ok(upgradeSocket, "upgrade socket was not captured");
        assert.ok(
          upgradeSocket.bytesRead < received.length / 4,
          `expected a compressed frame: read ${upgradeSocket.bytesRead} bytes for a ${received.length}-byte message`
        );
      },
      async (message, send) => {
        if ((message as { type?: unknown }).type === "probe") {
          send({ type: "largeReply", payload });
        }
      }
    );
  });

  test("a reloaded tab's stale socket closing does not disconnect the client that took over its id", async () => {
    // An open inline projection lives in the orchestrator's per-client state,
    // and `disconnectClient` is what drops it. A reload reuses the tab's stable
    // client id, so the stale socket's late close must not reach it.
    const token = "0123456789abcdef0123456789abcdef";
    const workspaceRoot = makeTempDir("ctrlyoke-hosted-dup-socket-");
    const disconnected: string[] = [];
    const server = createHostedServer({
      endpoint: {
        requestThemeCapture: () => undefined,
        disconnectClient: (clientId: string) => disconnected.push(clientId),
        routeClientMessage: async () => undefined,
      } as never,
      workspaceRoot,
      token,
    });
    const open = (clientId: string, port: number) =>
      new Promise<WebSocket>((resolve, reject) => {
        const ws = new WebSocket(
          `ws://127.0.0.1:${port}/ws?token=${token}&clientId=${clientId}`
        );
        ws.once("open", () => resolve(ws));
        ws.once("error", reject);
      });
    const closed = (ws: WebSocket) =>
      new Promise<void>((resolve) => ws.once("close", () => resolve()));
    const settle = () => new Promise((resolve) => setTimeout(resolve, 100));
    try {
      const serverUrl = await server.listen();
      if (!serverUrl) throw new Error("Hosted server did not start");
      const port = Number(new URL(serverUrl).port);
      const stale = await open("tab-1", port);
      const staleClosed = closed(stale);
      const other = await open("tab-2", port);
      const reloaded = await open("tab-1", port);

      // The reconnect takeover terminates the stale socket; its close is late.
      await staleClosed;
      await settle();
      assert.deepStrictEqual(disconnected, []);

      // Another client leaving drops only that client.
      const otherClosed = closed(other);
      other.close();
      await otherClosed;
      await settle();
      assert.deepStrictEqual(disconnected, ["browser:tab-2"]);

      // The last socket for the id closing is a real disconnect.
      const reloadedClosed = closed(reloaded);
      reloaded.close();
      await reloadedClosed;
      await settle();
      assert.deepStrictEqual(disconnected, ["browser:tab-2", "browser:tab-1"]);
    } finally {
      server.dispose();
      removeTempDir(workspaceRoot);
    }
  });
});

suite("hosted server URL logging", () => {
  test("masks the token in a hosted server URL", () => {
    const token = "hosted-server-log-secret";
    const masked = maskHostedServerUrlToken(
      `http://localhost:4747/?token=${token}`
    );

    assert.strictEqual(masked, "http://localhost:4747/?token=…");
    assert.ok(!masked.includes(token));
  });
});

suite("sanitizeBrowserClientId", () => {
  test("passes through a well-formed tabId", () => {
    assert.strictEqual(sanitizeBrowserClientId("k3j4h5abc9"), "k3j4h5abc9");
    assert.strictEqual(sanitizeBrowserClientId("a-b_c-1"), "a-b_c-1");
  });

  test("strips characters outside the allowed charset", () => {
    // Path/scheme/quote characters that could poison a map key or broadcast are removed.
    assert.strictEqual(sanitizeBrowserClientId("a.b/c;d<e>"), "abcde");
    assert.strictEqual(sanitizeBrowserClientId("../../etc"), "etc");
  });

  test("caps length at 64 characters", () => {
    const long = "a".repeat(200);
    assert.strictEqual(sanitizeBrowserClientId(long)?.length, 64);
  });

  test("returns null for absent or fully-stripped ids", () => {
    assert.strictEqual(sanitizeBrowserClientId(null), null);
    assert.strictEqual(sanitizeBrowserClientId(""), null);
    assert.strictEqual(sanitizeBrowserClientId("!@#$%^&*()"), null);
  });
});

suite("CtrlYokeHostedServer file history route", () => {
  test("rejects a missing path before invoking the viewer service", async () => {
    const token = "route-test-token";
    const server = createHostedServer({ workspaceRoot: process.cwd(), token });
    try {
      const serverUrl = await server.listen();
      if (!serverUrl) throw new Error("Hosted server did not start");
      const url = new URL(serverUrl);
      const response = await new Promise<{
        statusCode: number | undefined;
        body: string;
      }>((resolve, reject) => {
        const request = httpRequest(
          {
            hostname: "127.0.0.1",
            port: Number(url.port),
            path: `/api/workspace-viewer/file-history?token=${encodeURIComponent(token)}`,
          },
          (res) => {
            let body = "";
            res.setEncoding("utf8");
            res.on("data", (chunk: string) => {
              body += chunk;
            });
            res.on("end", () => resolve({ statusCode: res.statusCode, body }));
          }
        );
        request.on("error", reject);
        request.end();
      });

      assert.strictEqual(response.statusCode, 400);
      assert.deepStrictEqual(JSON.parse(response.body), {
        error: "path is required",
      });
    } finally {
      server.dispose();
    }
  });

  test("rejects a missing commit before invoking the viewer service", async () => {
    const token = "route-test-token-commit";
    const server = createHostedServer({ workspaceRoot: process.cwd(), token });
    try {
      const serverUrl = await server.listen();
      if (!serverUrl) throw new Error("Hosted server did not start");
      const url = new URL(serverUrl);
      const response = await new Promise<{
        statusCode: number | undefined;
        body: string;
      }>((resolve, reject) => {
        const request = httpRequest(
          {
            hostname: "127.0.0.1",
            port: Number(url.port),
            path: `/api/workspace-viewer/file-history-diff?path=file.txt&token=${encodeURIComponent(token)}`,
          },
          (res) => {
            let body = "";
            res.setEncoding("utf8");
            res.on("data", (chunk: string) => {
              body += chunk;
            });
            res.on("end", () => resolve({ statusCode: res.statusCode, body }));
          }
        );
        request.on("error", reject);
        request.end();
      });

      assert.strictEqual(response.statusCode, 400);
      assert.deepStrictEqual(JSON.parse(response.body), {
        error: "commit is required",
      });
    } finally {
      server.dispose();
    }
  });

  test("rejects a missing ref on the paged git-ref diff route", async () => {
    const token = "route-test-token-diff-page";
    const server = createHostedServer({ workspaceRoot: process.cwd(), token });
    try {
      const serverUrl = await server.listen();
      if (!serverUrl) throw new Error("Hosted server did not start");
      const url = new URL(serverUrl);
      const response = await new Promise<{
        statusCode: number | undefined;
        body: string;
      }>((resolve, reject) => {
        const request = httpRequest(
          {
            hostname: "127.0.0.1",
            port: Number(url.port),
            path: `/api/workspace-viewer/git-ref-diff-page?token=${encodeURIComponent(token)}`,
          },
          (res) => {
            let body = "";
            res.setEncoding("utf8");
            res.on("data", (chunk: string) => {
              body += chunk;
            });
            res.on("end", () => resolve({ statusCode: res.statusCode, body }));
          }
        );
        request.on("error", reject);
        request.end();
      });

      assert.strictEqual(response.statusCode, 400);
      assert.deepStrictEqual(JSON.parse(response.body), {
        error: "ref is required",
      });
    } finally {
      server.dispose();
    }
  });

  test("streams a commit patch larger than Git's default buffer as an attachment", async () => {
    const token = "route-test-token-diff-download";
    const server = createHostedServer({ workspaceRoot: process.cwd(), token });
    const internals = server as unknown as {
      viewerService: {
        spawnGitRefDiffDownload: () => Promise<unknown>;
      };
    };
    internals.viewerService.spawnGitRefDiffDownload = async () => {
      const stdout = new PassThrough();
      const stderr = new PassThrough();
      const child = Object.assign(new EventEmitter(), {
        kill: () => true,
      });
      stdout.once("end", () => child.emit("close", 0));
      setImmediate(async () => {
        const chunk = Buffer.alloc(1024 * 1024, 97);
        chunk[chunk.length - 1] = 10;
        for (let index = 0; index < 51; index++) {
          if (!stdout.write(chunk)) {
            await new Promise<void>((resolve) => stdout.once("drain", resolve));
          }
        }
        stdout.end();
      });
      return { process: child, stdout, stderr };
    };

    try {
      const serverUrl = await server.listen();
      if (!serverUrl) throw new Error("Hosted server did not start");
      const url = new URL(serverUrl);
      const response = await new Promise<{
        statusCode: number | undefined;
        contentDisposition: string | undefined;
        bytes: number;
      }>((resolve, reject) => {
        const request = httpRequest(
          {
            hostname: "127.0.0.1",
            port: Number(url.port),
            path: `/api/workspace-viewer/git-ref-diff-download?ref=abc123&token=${encodeURIComponent(token)}`,
          },
          (res) => {
            let bytes = 0;
            res.on("data", (chunk: Buffer) => {
              bytes += chunk.length;
            });
            res.on("end", () =>
              resolve({
                statusCode: res.statusCode,
                contentDisposition: res.headers["content-disposition"],
                bytes,
              })
            );
            res.on("error", reject);
          }
        );
        request.on("error", reject);
        request.end();
      });

      assert.strictEqual(response.statusCode, 200);
      assert.match(response.contentDisposition ?? "", /^attachment;/);
      assert.ok(response.bytes > 50 * 1024 * 1024);
    } finally {
      server.dispose();
    }
  });
});

suite("CtrlYokeHostedServer workspace viewer route errors", () => {
  async function withStubbedViewerService(
    stubbedMethods: Record<string, (...args: unknown[]) => unknown>,
    callback: (port: number, token: string) => Promise<void>
  ): Promise<void> {
    const token = "viewer-route-error-token";
    const server = createHostedServer({ workspaceRoot: process.cwd(), token });
    const internals = server as unknown as {
      viewerService: Record<string, (...args: unknown[]) => unknown>;
    };
    Object.assign(internals.viewerService, stubbedMethods);
    try {
      const serverUrl = await server.listen();
      if (!serverUrl) throw new Error("Hosted server did not start");
      await callback(Number(new URL(serverUrl).port), token);
    } finally {
      server.dispose();
    }
  }

  const errorBody = (body: string): { error: string } =>
    JSON.parse(body) as { error: string };

  test("maps diff path errors to 403 and hides ordinary errors behind 500", async () => {
    await withStubbedViewerService(
      {
        getDiff: async (filePath) => {
          if (filePath === "../outside.txt")
            throw new Error("Path not allowed");
          throw new Error("private detail");
        },
      },
      async (port, token) => {
        const disallowed = await sendGetRequest(
          port,
          `/api/workspace-viewer/diff?path=..%2Foutside.txt&token=${token}`
        );
        assert.strictEqual(disallowed.statusCode, 403);
        assert.deepStrictEqual(errorBody(disallowed.body), {
          error: "Path not allowed",
        });

        const internal = await sendGetRequest(
          port,
          `/api/workspace-viewer/diff?path=notes.txt&token=${token}`
        );
        assert.strictEqual(internal.statusCode, 500);
        assert.deepStrictEqual(errorBody(internal.body), {
          error: "Internal server error",
        });
      }
    );
  });

  test("maps WorkspaceTreeHttpError from tree listing to its status", async () => {
    await withStubbedViewerService(
      {
        listDirectory: async () => {
          throw new WorkspaceTreeExpiredError();
        },
      },
      async (port, token) => {
        const response = await sendGetRequest(
          port,
          `/api/workspace-viewer/tree?path=src&token=${token}`
        );
        assert.strictEqual(response.statusCode, 410);
        assert.deepStrictEqual(errorBody(response.body), {
          error: "Workspace directory listing has expired",
        });
      }
    );
  });

  test("keeps the git-ref diff download fallback message", async () => {
    await withStubbedViewerService(
      {
        spawnGitRefDiffDownload: async () => {
          throw new Error("private detail");
        },
      },
      async (port, token) => {
        const response = await sendGetRequest(
          port,
          `/api/workspace-viewer/git-ref-diff-download?ref=main&token=${token}`
        );
        assert.strictEqual(response.statusCode, 500);
        assert.deepStrictEqual(errorBody(response.body), {
          error: "Unable to download diff",
        });
      }
    );
  });

  test("keeps raw 400 messages for ordinary move errors", async () => {
    await withStubbedViewerService(
      {
        moveEntry: async () => {
          throw new Error("destination already exists");
        },
      },
      async (port, token) => {
        const response = await sendJsonRequest(
          port,
          `/api/workspace-viewer/move?token=${token}`,
          "POST",
          { sourcePath: "source.txt", destDir: "folder" }
        );
        assert.strictEqual(response.statusCode, 400);
        assert.deepStrictEqual(errorBody(response.body), {
          error: "destination already exists",
        });
      }
    );
  });

  test("keeps raw 500 messages for status errors", async () => {
    await withStubbedViewerService(
      {
        getStatus: async () => {
          throw new Error("git is unavailable");
        },
      },
      async (port, token) => {
        const response = await sendGetRequest(
          port,
          `/api/workspace-viewer/status?token=${token}`
        );
        assert.strictEqual(response.statusCode, 500);
        assert.deepStrictEqual(errorBody(response.body), {
          error: "git is unavailable",
        });
      }
    );
  });

  test("trims the repo query value before calling the status service", async () => {
    let receivedRepo: unknown;
    await withStubbedViewerService(
      {
        getStatus: async (repo) => {
          receivedRepo = repo;
          return {};
        },
      },
      async (port, token) => {
        const response = await sendGetRequest(
          port,
          `/api/workspace-viewer/status?repo=%20repo-id%20&token=${token}`
        );

        assert.strictEqual(response.statusCode, 200);
        assert.strictEqual(receivedRepo, "repo-id");
      }
    );
  });

  test("keeps GET file ordinary errors as generic 500 responses", async () => {
    await withStubbedViewerService(
      {
        readFile: async () => {
          throw new Error("private detail");
        },
      },
      async (port, token) => {
        const response = await sendGetRequest(
          port,
          `/api/workspace-viewer/file?path=outside.txt&token=${token}`
        );
        assert.strictEqual(response.statusCode, 500);
        assert.deepStrictEqual(errorBody(response.body), {
          error: "Internal server error",
        });
      }
    );
  });

  for (const [route, methodName, body] of [
    ["entry", "deleteEntry", undefined],
    ["copy", "copyEntry", { sourcePath: "source.txt", destDir: "../" }],
    ["move", "moveEntry", { sourcePath: "source.txt", destDir: "../" }],
  ] as const) {
    test(`maps disallowed ${route} paths to 403`, async () => {
      await withStubbedViewerService(
        {
          [methodName]: async () => {
            throw new Error("Path not allowed");
          },
        },
        async (port, token) => {
          const url = `/api/workspace-viewer/${route}?token=${token}${route === "entry" ? "&path=../outside.txt" : ""}`;
          const response =
            route === "entry"
              ? await sendGetRequest(port, url, {}, "DELETE")
              : await sendJsonRequest(port, url, "POST", body);
          assert.strictEqual(response.statusCode, 403);
          assert.deepStrictEqual(errorBody(response.body), {
            error: "Path not allowed",
          });
        }
      );
    });
  }

  test("maps git-ref diff snapshot errors to their status", async () => {
    await withStubbedViewerService(
      {
        getGitRefDiff: async () => {
          throw new WorkspaceTreeExpiredError();
        },
      },
      async (port, token) => {
        const response = await sendGetRequest(
          port,
          `/api/workspace-viewer/git-ref-diff?ref=main&token=${token}`
        );
        assert.strictEqual(response.statusCode, 410);
        assert.deepStrictEqual(errorBody(response.body), {
          error: "Workspace directory listing has expired",
        });
      }
    );
  });
});

suite("CtrlYokeHostedServer JSON body limits", () => {
  test("rejects unauthenticated workspace file PUT before the JSON body finishes", async () => {
    const token = "unauthenticated-large-file-token";
    const workspaceRoot = makeTempDir("ctrlyoke-hosted-unauth-save-");
    const server = createHostedServer({ workspaceRoot, token });

    try {
      const serverUrl = await server.listen();
      if (!serverUrl) throw new Error("Hosted server did not start");
      const url = new URL(serverUrl);
      const response = await new Promise<number | undefined>(
        (resolve, reject) => {
          const request = httpRequest(
            {
              hostname: "127.0.0.1",
              port: Number(url.port),
              path: "/api/workspace-viewer/file",
              method: "PUT",
              headers: {
                "content-type": "application/json",
                "content-length": 11 * 1024 * 1024,
              },
            },
            (res) => {
              res.resume();
              res.on("end", () => resolve(res.statusCode));
            }
          );
          const timeout = setTimeout(
            () =>
              reject(new Error("Server waited for the unauthenticated body")),
            5000
          );
          request.on("error", () => {});
          request.on("close", () => clearTimeout(timeout));
          request.write('{"path":"large.txt","content":"');
        }
      );

      assert.strictEqual(response, 401);
      assert.strictEqual(
        fs.existsSync(path.join(workspaceRoot, "large.txt")),
        false
      );
    } finally {
      server.dispose();
      removeTempDir(workspaceRoot);
    }
  });

  test("saves a 1 MB workspace viewer file", async () => {
    const token = "large-file-save-token";
    const workspaceRoot = makeTempDir("ctrlyoke-hosted-large-save-");
    const server = createHostedServer({ workspaceRoot, token });

    try {
      const serverUrl = await server.listen();
      if (!serverUrl) throw new Error("Hosted server did not start");
      const url = new URL(serverUrl);
      const content = "a".repeat(1024 * 1024);
      const response = await sendJsonRequest(
        Number(url.port),
        `/api/workspace-viewer/file?token=${encodeURIComponent(token)}`,
        "PUT",
        { path: "large.txt", content, baseModifiedAt: null }
      );

      assert.strictEqual(response.statusCode, 200);
      assert.strictEqual(
        fs.readFileSync(path.join(workspaceRoot, "large.txt"), "utf8"),
        content
      );
    } finally {
      server.dispose();
      removeTempDir(workspaceRoot);
    }
  });

  test("keeps the default JSON body limit for ordinary routes", async () => {
    const token = "default-json-limit-token";
    const server = createHostedServer({ workspaceRoot: process.cwd(), token });

    try {
      const serverUrl = await server.listen();
      if (!serverUrl) throw new Error("Hosted server did not start");
      const url = new URL(serverUrl);
      const response = await sendJsonRequest(
        Number(url.port),
        `/api/workspace-viewer/stage?token=${encodeURIComponent(token)}`,
        "POST",
        { path: "file.txt", content: "a".repeat(70 * 1024) }
      );

      assert.strictEqual(response.statusCode, 413);
    } finally {
      server.dispose();
    }
  });
});

suite("HostedServerMessageFactory", () => {
  const codexInstallCommand = new CodexHarnessAdapter().config.installCommand;

  test("creates harness updates in the webview message shape", () => {
    assert.deepStrictEqual(
      createHostedHarnessStatusUpdate(HARNESS_IDS.CODEX_CLI, {
        available: true,
        installCommand: codexInstallCommand,
      }),
      {
        type: MESSAGE_TYPES.HARNESS_STATUS_UPDATE,
        data: {
          harnessStatus: {
            [HARNESS_IDS.CODEX_CLI]: {
              available: true,
              status: HARNESS_STATUS_STRINGS.AVAILABLE,
              installCommand: codexInstallCommand,
            },
          },
        },
      }
    );
  });

  test("carries the version assessment so the dashboard can show update guidance", () => {
    const version = {
      status: HARNESS_VERSION_STATUSES.BELOW_MINIMUM,
      installedVersion: "0.100.0",
      minimumVersion: "0.119.0",
      testedWithVersion: "0.157.0",
      updateCommand: "codex update",
    };
    const update = createHostedHarnessStatusUpdate(HARNESS_IDS.CODEX_CLI, {
      available: true,
      installCommand: codexInstallCommand,
      version,
    });
    assert.deepStrictEqual(update.data.harnessStatus[HARNESS_IDS.CODEX_CLI], {
      available: true,
      status: HARNESS_STATUS_STRINGS.AVAILABLE,
      installCommand: codexInstallCommand,
      version,
    });
  });
});

interface FakeHostedSocket {
  readyState: number;
  pingCalls: number;
  sent: string[];
  terminated: boolean;
  ping(): void;
  send(message: string): void;
  terminate(): void;
}

interface HostedServerHeartbeatInternals {
  connections: Set<FakeHostedSocket>;
  socketLiveness: WeakMap<FakeHostedSocket, boolean>;
  socketLastProtocolPongAt: WeakMap<FakeHostedSocket, number>;
  socketLastApplicationAckAt: WeakMap<FakeHostedSocket, number>;
  socketTerminationCauses: WeakMap<FakeHostedSocket, string>;
  socketClientTags: WeakMap<FakeHostedSocket, string>;
  nextApplicationHeartbeatId: number;
  runHeartbeatCycle(): void;
}

interface HostedServerFeedbackInternals {
  connections: Set<FakeHostedSocket>;
  completionTracker: CompletionNotificationTracker;
  publicUrl?: string;
  webPushService: {
    sendNotification(event: unknown): Promise<{
      sent: number;
      removed: number;
      failed: number;
    }>;
  };
  broadcast(message: unknown): void;
  broadcastUserFeedback(message: unknown): void;
  notifyWorkflowSummaryUpdated(summary: WorkflowSummary): void;
  dispatchCompletionNotification(
    event: CtrlYokeNotificationEvent | undefined
  ): Promise<void>;
}

function createHeartbeatHarness(): {
  server: HostedServerHeartbeatInternals;
  socket: FakeHostedSocket;
} {
  const socket: FakeHostedSocket = {
    readyState: 1,
    pingCalls: 0,
    sent: [],
    terminated: false,
    ping() {
      this.pingCalls++;
    },
    send(message) {
      this.sent.push(message);
    },
    terminate() {
      this.terminated = true;
    },
  };
  const server = Object.create(
    CtrlYokeHostedServer.prototype
  ) as HostedServerHeartbeatInternals;
  server.connections = new Set([socket]);
  server.socketLiveness = new WeakMap([[socket, true]]);
  server.socketLastProtocolPongAt = new WeakMap([[socket, Date.now()]]);
  server.socketLastApplicationAckAt = new WeakMap([[socket, Date.now()]]);
  server.socketTerminationCauses = new WeakMap();
  server.socketClientTags = new WeakMap([[socket, "browser:test"]]);
  server.nextApplicationHeartbeatId = 1;
  return { server, socket };
}

suite("CtrlYokeHostedServer connection heartbeat", () => {
  test("sends protocol and application heartbeats on a healthy socket", () => {
    const { server, socket } = createHeartbeatHarness();

    server.runHeartbeatCycle();

    assert.strictEqual(socket.pingCalls, 1);
    const heartbeat = JSON.parse(socket.sent[0]);
    assert.strictEqual(
      heartbeat.type,
      MESSAGE_TYPES.HOSTED_CONNECTION_HEARTBEAT
    );
    assert.strictEqual(heartbeat.id, "server-1");
    assert.strictEqual(typeof heartbeat.sentAt, "number");
    assert.strictEqual(socket.terminated, false);
  });

  test("records an explicit cause before terminating a missed protocol pong", () => {
    const { server, socket } = createHeartbeatHarness();
    server.socketLiveness.set(socket, false);

    server.runHeartbeatCycle();

    assert.strictEqual(socket.terminated, true);
    assert.strictEqual(
      server.socketTerminationCauses.get(socket),
      "protocol-pong-timeout"
    );
  });

  test("terminates a socket whose application heartbeat was never acknowledged", () => {
    const { server, socket } = createHeartbeatHarness();
    server.socketLastApplicationAckAt.set(
      socket,
      Date.now() -
        HOSTED_CONNECTION_LIVENESS.SERVER_APPLICATION_ACK_TIMEOUT_MS -
        1
    );

    server.runHeartbeatCycle();

    assert.strictEqual(socket.terminated, true);
    assert.strictEqual(
      server.socketTerminationCauses.get(socket),
      "application-heartbeat-ack-timeout"
    );
  });
});

suite("CtrlYokeHostedServer feedback transport", () => {
  test("repeats completion notifications after a run resumes", () => {
    const notifications: unknown[] = [];
    const server = Object.create(
      CtrlYokeHostedServer.prototype
    ) as HostedServerFeedbackInternals;
    server.connections = new Set();
    server.completionTracker = new CompletionNotificationTracker();
    server.broadcast = (message) => {
      if (
        (message as { type?: string }).type === MESSAGE_TYPES.NOTIFICATION_EVENT
      ) {
        notifications.push(message);
      }
    };

    const summary = (
      id: string,
      executionState: WorkflowSummary["executionState"]
    ): WorkflowSummary => ({
      id,
      workflowKey: "lineage-1" as WorkflowSummary["workflowKey"],
      runRef: "run-1" as WorkflowSummary["runRef"],
      workflowName: "workflow",
      filePath: "workflow.ctrlyoke.yaml",
      executionState,
      currentStep: 0,
      totalSteps: 1,
    });

    try {
      configService.setCliOverlay({
        notifications: {
          browser: { mode: BROWSER_NOTIFICATION_MODES.CONNECTED_ONLY },
        },
      });
      server.notifyWorkflowSummaryUpdated(
        summary("instance-1", EXECUTION_STATES.RUNNING)
      );
      server.notifyWorkflowSummaryUpdated(
        summary("instance-1", EXECUTION_STATES.COMPLETED)
      );
      server.notifyWorkflowSummaryUpdated(
        summary("instance-1", EXECUTION_STATES.RUNNING)
      );
      server.notifyWorkflowSummaryUpdated(
        summary("instance-1", EXECUTION_STATES.COMPLETED)
      );

      assert.strictEqual(notifications.length, 2);
    } finally {
      configService.setCliOverlay({});
    }
  });

  test("uses the summary failure detail in browser completion notifications", () => {
    const notifications: Array<{ event?: { body?: string } }> = [];
    const server = Object.create(
      CtrlYokeHostedServer.prototype
    ) as HostedServerFeedbackInternals;
    server.connections = new Set();
    server.completionTracker = new CompletionNotificationTracker();
    server.broadcast = (message) => {
      if (
        (message as { type?: string }).type === MESSAGE_TYPES.NOTIFICATION_EVENT
      ) {
        notifications.push(message as { event?: { body?: string } });
      }
    };
    const summary = (
      executionState: WorkflowSummary["executionState"]
    ): WorkflowSummary => ({
      id: "failed-run",
      workflowKey: "lineage-1" as WorkflowSummary["workflowKey"],
      runRef: "run-1" as WorkflowSummary["runRef"],
      workflowName: "workflow",
      filePath: "workflow.ctrlyoke.yaml",
      executionState,
      currentStep: 1,
      totalSteps: 2,
      failure:
        executionState === EXECUTION_STATES.ERROR
          ? {
              stepLabel: "Step 2",
              kind: "harnessError",
              message: "Rate limited",
            }
          : undefined,
    });

    try {
      configService.setCliOverlay({
        notifications: {
          browser: { mode: BROWSER_NOTIFICATION_MODES.CONNECTED_ONLY },
        },
      });
      server.notifyWorkflowSummaryUpdated(summary(EXECUTION_STATES.RUNNING));
      server.notifyWorkflowSummaryUpdated(summary(EXECUTION_STATES.ERROR));

      assert.strictEqual(notifications.length, 1);
      assert.match(
        notifications[0]?.event?.body ?? "",
        /Step 2 - Rate limited/
      );
    } finally {
      configService.setCliOverlay({});
    }
  });

  test("delivers USER_FEEDBACK even when browser notifications are never", () => {
    try {
      configService.setCliOverlay({
        notifications: {
          browser: { mode: BROWSER_NOTIFICATION_MODES.NEVER },
        },
      });
      const socket: FakeHostedSocket = {
        readyState: 1,
        pingCalls: 0,
        sent: [],
        terminated: false,
        ping() {},
        send(message) {
          this.sent.push(message);
        },
        terminate() {},
      };
      const server = Object.create(
        CtrlYokeHostedServer.prototype
      ) as HostedServerFeedbackInternals;
      server.connections = new Set([socket]);

      server.broadcastUserFeedback({
        type: MESSAGE_TYPES.USER_FEEDBACK,
        id: "feedback-1",
        severity: "error",
        message: "Operational failure",
      });

      assert.strictEqual(socket.sent.length, 1);
      assert.strictEqual(
        JSON.parse(socket.sent[0]).type,
        MESSAGE_TYPES.USER_FEEDBACK
      );
    } finally {
      configService.setCliOverlay({});
    }
  });

  test("splices a cached paged history without walking it again", async () => {
    const cache = new RunHistoryCache(undefined, 0);
    const result = await cache.getOrBuild(
      {
        manifestPath: "paged",
        nextSequence: 3,
        lastUpdatedAt: 1,
        sourceFilesStamp: "1",
        importedFromKey: "",
      },
      async () =>
        ({
          workflowId: "paged",
          runId: 1,
          startedAt: 1,
          executionState: "COMPLETED",
          promptOutputs: {},
          orderedEntries: [],
          activityEntries: [],
        }) as never
    );
    assert.ok(result);
    const paged = cache.getDelivery(result.history).paged;
    assert.ok(paged);
    const server = Object.create(CtrlYokeHostedServer.prototype) as {
      getOrchestrator: () => unknown;
      serializeTransportMessage: (message: unknown) => string;
    };
    let lookups = 0;
    server.getOrchestrator = () => ({
      getSerializedRunHistory: (history: object) => {
        lookups++;
        return cache.getSerializedHistory(history);
      },
    });
    const message = {
      type: MESSAGE_TYPES.RUN_VIEW_LOADED,
      history: paged.history,
      pagedHistory: true,
      nextSequence: 3,
      pageTable: paged.pageTable,
      initialPages: {},
    };
    assert.deepStrictEqual(
      JSON.parse(server.serializeTransportMessage(message)),
      message
    );
    assert.strictEqual(lookups, 1);
  });

  test("splices cached histories and falls back when marks are absent or stale", async () => {
    const cache = new RunHistoryCache();
    const raw = { output: "late-secret" };
    const result = await cache.getOrBuild(
      {
        manifestPath: "test",
        nextSequence: 1,
        lastUpdatedAt: 1,
        sourceFilesStamp: "1:1",
        importedFromKey: "",
      },
      async () => raw as never
    );
    assert.ok(result);
    const socket: FakeHostedSocket = {
      readyState: 1,
      pingCalls: 0,
      sent: [],
      terminated: false,
      ping() {},
      send(message) {
        this.sent.push(message);
      },
      terminate() {},
    };
    const server = Object.create(
      CtrlYokeHostedServer.prototype
    ) as HostedServerFeedbackInternals & {
      getOrchestrator: () => unknown;
      sendToSockets: (message: unknown, accepts: () => boolean) => void;
    };
    server.connections = new Set([socket]);
    let lookups = 0;
    server.getOrchestrator = () => ({
      getSerializedRunHistory: (history: object) => {
        lookups++;
        return cache.getSerializedHistory(history);
      },
    });
    const redactor = new RunSecretRedactor();
    redactor.addResolvedValues({ TOKEN: "envelope-secret" });
    const release = secretRedactionService.register(redactor);
    try {
      // Registering changes the generation, so rebuild before testing the splice.
      const current = await cache.getOrBuild(
        {
          manifestPath: "test",
          nextSequence: 1,
          lastUpdatedAt: 1,
          sourceFilesStamp: "1:1",
          importedFromKey: "",
        },
        async () => raw as never
      );
      assert.ok(current);
      const message = {
        type: MESSAGE_TYPES.RUN_VIEW_LOADED,
        history: current.history,
        extra: "envelope-secret",
      };
      server.sendToSockets(message, () => true);
      assert.deepStrictEqual(
        JSON.parse(socket.sent[0]),
        JSON.parse(JSON.stringify(secretRedactionService.redactValue(message)))
      );
      assert.strictEqual(JSON.parse(socket.sent[0]).extra, REDACTION_MARKER);
      assert.strictEqual(lookups, 1);
      server.sendToSockets({ ...message, history: raw }, () => true);
      assert.strictEqual(lookups, 1);
      redactor.addResolvedValues({ LATE: "late-secret" });
      server.sendToSockets(message, () => true);
      assert.strictEqual(lookups, 1);
      assert.strictEqual(
        JSON.parse(socket.sent[2]).history.output,
        REDACTION_MARKER
      );
    } finally {
      release();
    }
  });

  test("redacts exact values before the WebSocket transport", () => {
    const redactor = new RunSecretRedactor();
    redactor.addResolvedValues({ TOKEN: "remote-dashboard-secret" });
    const release = secretRedactionService.register(redactor);
    const socket: FakeHostedSocket = {
      readyState: 1,
      pingCalls: 0,
      sent: [],
      terminated: false,
      ping() {},
      send(message) {
        this.sent.push(message);
      },
      terminate() {},
    };
    const server = Object.create(
      CtrlYokeHostedServer.prototype
    ) as HostedServerFeedbackInternals;
    server.connections = new Set([socket]);

    server.broadcastUserFeedback({
      type: MESSAGE_TYPES.USER_FEEDBACK,
      id: "feedback-secret",
      severity: "error",
      message: "remote-dashboard-secret",
    });
    release();

    assert.ok(!socket.sent[0]?.includes("remote-dashboard-secret"));
    assert.ok(socket.sent[0]?.includes("[REDACTED]"));
  });

  test("suppresses NOTIFICATION_EVENT in never mode but delivers it when connected", async () => {
    try {
      const socket: FakeHostedSocket = {
        readyState: 1,
        pingCalls: 0,
        sent: [],
        terminated: false,
        ping() {},
        send(message) {
          this.sent.push(message);
        },
        terminate() {},
      };
      const server = Object.create(
        CtrlYokeHostedServer.prototype
      ) as HostedServerFeedbackInternals;
      server.connections = new Set([socket]);
      server.completionTracker = new CompletionNotificationTracker();
      const event = buildTestNotificationEvent("http://localhost");

      configService.setCliOverlay({
        notifications: {
          browser: { mode: BROWSER_NOTIFICATION_MODES.NEVER },
        },
      });
      await server.dispatchCompletionNotification(event);
      assert.strictEqual(socket.sent.length, 0);

      configService.setCliOverlay({
        notifications: {
          browser: { mode: BROWSER_NOTIFICATION_MODES.CONNECTED_ONLY },
        },
      });
      await server.dispatchCompletionNotification(event);
      assert.strictEqual(socket.sent.length, 1);
      assert.strictEqual(
        JSON.parse(socket.sent[0]).type,
        MESSAGE_TYPES.NOTIFICATION_EVENT
      );
    } finally {
      configService.setCliOverlay({});
    }
  });

  test("adds the authenticated public URL to hook event broadcast and push", async () => {
    let broadcastPayload: unknown;
    let pushedEvent: unknown;
    const server = Object.create(
      CtrlYokeHostedServer.prototype
    ) as HostedServerFeedbackInternals;
    server.connections = new Set();
    server.completionTracker = new CompletionNotificationTracker();
    server.publicUrl = "http://localhost:4312/?token=secret-token";
    server.broadcast = (message) => {
      broadcastPayload = message;
    };
    server.webPushService = {
      async sendNotification(event) {
        pushedEvent = event;
        return { sent: 1, removed: 0, failed: 0 };
      },
    };

    const artifact: HookArtifact = {
      runId: "run-1",
      timestamp: 123,
      workflowId: "wf-hook",
      workflowName: "Workflow",
      promptIndex: 1,
      promptName: "Prompt",
      hookEvent: "notification",
      nativeHookEvent: "Notification",
      harnessId: "claude-cli",
      rawHookData: {},
    };
    const notificationSettings = {
      ...CTRLYOKE_SETTINGS_DEFAULTS.notifications,
      events: {
        ...CTRLYOKE_SETTINGS_DEFAULTS.notifications.events,
        hookEvents: {
          ...CTRLYOKE_SETTINGS_DEFAULTS.notifications.events.hookEvents,
          notification: true,
        },
      },
    };
    const event = buildHookNotificationEvent(artifact, notificationSettings);
    assert.ok(event);
    assert.strictEqual(event.url, undefined);

    try {
      configService.setCliOverlay({
        notifications: { browser: { mode: BROWSER_NOTIFICATION_MODES.PUSH } },
      });
      await server.dispatchCompletionNotification(event);

      const broadcastEvent = (broadcastPayload as { event: { url?: string } })
        .event;
      assert.strictEqual(broadcastEvent.url, server.publicUrl);
      assert.deepStrictEqual(pushedEvent, broadcastEvent);
    } finally {
      configService.setCliOverlay({});
    }
  });
});
