import os from "node:os";
import type { Page, WebSocketRoute } from "playwright";

/**
 * The Server tab shows this machine's real network addresses (Connect via, the
 * server link, the QR code, the certificate's address list) and gates HTTPS and
 * LAN access on a Pro license the capture home never has. The shot's pages go
 * through this proxy instead: it forwards everything to the real host and
 * rewrites what the dashboard receives, so no real address, token or hostname
 * ever reaches the page, and the tab shows Pro as active.
 *
 * It also stands in for a restart. The hosted dashboard is served by the
 * server, so a real restart on all interfaces over HTTPS would cut the capture
 * off from its own host; "Restart server" is answered with the server-started
 * message a restart would send.
 */

/** Documentation addresses are reserved for examples; these are private-range stand-ins. */
export const DEMO_IPS = ["192.168.1.42", "10.0.0.15"] as const;
/** The access token shown in the link and encoded in the QR code. */
export const DEMO_TOKEN =
  "3f8c2a91d47e60b5a1c9e8d27f4b36a0c5d19e7482b3f6a09d5c1e7b84a2f630";
/** Everything a self-signed certificate lists: loopback, then the demo addresses. */
export const DEMO_CERT_SANS = ["localhost", "127.0.0.1", ...DEMO_IPS];

const PORT = 4749;
/** The settings a restart picks up, which the capture reads off the page. */
export interface RestartedServer {
  certPath: string;
  keyPath: string;
}

export interface ServerDemo {
  /**
   * Makes the next "Restart server" start the server on all interfaces over
   * HTTPS with this certificate, as it would after the steps the shot took.
   */
  armRestart(server: RestartedServer): void;
}

type Json = Record<string, unknown>;

const PRO_ACCESS = {
  isPro: true,
  hasRemoteAccess: true,
  trialEndsAt: null,
  source: "key",
  expiresAt: null,
  isEnterprise: false,
};

/**
 * Replaces every `licenseAccess` object in a message with an active Pro one,
 * and every certificate address list (`sans`, which the host also sends with
 * the saved settings, not only when a certificate is generated) with the demo
 * addresses.
 */
function scrub(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(scrub);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [
        key,
        key === "licenseAccess"
          ? { ...PRO_ACCESS }
          : key === "sans"
            ? [...DEMO_CERT_SANS]
            : scrub(inner),
      ])
    );
  }
  return value;
}

/** The capturer's Windows user folder name, which some host paths carry. */
const USER_FOLDER = new RegExp(`(Users\\W+)${os.userInfo().username}`, "gi");

function demoUrl(scheme: "http" | "https"): string {
  return `${scheme}://localhost:${PORT}/?token=${DEMO_TOKEN}`;
}

/** What the server reports to the dashboard once it is up. */
function serverStarted(
  restarted: RestartedServer | undefined
): Json {
  if (!restarted) {
    return {
      type: "serverStarted",
      url: demoUrl("http"),
      availableIps: [],
      allInterfaces: false,
      running: {
        hostKind: "vscode",
        startedAt: Date.now(),
        settings: {
          port: PORT,
          fallbackPorts: [],
          bindAddress: "127.0.0.1",
          tls: { enabled: false, certPath: "", keyPath: "" },
        },
      },
    };
  }
  return {
    type: "serverStarted",
    url: demoUrl("https"),
    availableIps: [...DEMO_IPS],
    allInterfaces: true,
    running: {
      hostKind: "vscode",
      startedAt: Date.now(),
      settings: {
        port: PORT,
        fallbackPorts: [],
        bindAddress: "0.0.0.0",
        tls: { enabled: true, ...restarted },
      },
    },
  };
}

function rewriteFromHost(
  raw: string,
  restarted: RestartedServer | undefined
): string {
  let message: unknown;
  try {
    message = JSON.parse(raw);
  } catch {
    return raw;
  }
  const type = (message as Json | null)?.type;
  if (type === "serverStarted") {
    return JSON.stringify(serverStarted(restarted));
  }
  return JSON.stringify(scrub(message)).replace(USER_FOLDER, "$1demo");
}

function isRestart(raw: string): boolean {
  try {
    return (JSON.parse(raw) as Json | null)?.type === "restartServer";
  } catch {
    return false;
  }
}

/** Installs the proxy; call before `page.goto`. */
export async function installServerDemo(page: Page): Promise<ServerDemo> {
  let restarted: RestartedServer | undefined;
  let armed: RestartedServer | undefined;
  await page.routeWebSocket(/\/ws\b/, (route: WebSocketRoute) => {
    const host = route.connectToServer();
    route.onMessage((message) => {
      if (typeof message === "string" && isRestart(message)) {
        if (!armed) throw new Error("Restart server before armRestart()");
        restarted = armed;
        route.send(JSON.stringify(serverStarted(restarted)));
        return;
      }
      host.send(message);
    });
    host.onMessage((message) => {
      route.send(
        typeof message === "string"
          ? rewriteFromHost(message, restarted)
          : message
      );
    });
  });
  return {
    armRestart(server) {
      armed = server;
    },
  };
}
