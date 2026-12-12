import type {
  RunningServerSettings,
  ServerRestartingMessage,
} from "@root/types/WebviewMessageTypes";
import {
  SERVER_BIND_ADDRESSES,
  SERVER_RESTART_OUTCOMES,
} from "@root/types/DashboardConstants";

/** One saved setting that differs from what the running server uses. */
export interface PendingServerChange {
  label: string;
  /**
   * What the restart does to this browser, shown only when it applies. A
   * lockout means this browser can't reconnect at all, not just elsewhere.
   */
  warning?: { text: string; lockout: boolean };
}

export interface PendingRestartInput {
  running: RunningServerSettings;
  saved: RunningServerSettings;
  /** The running server started before the newest generated certificate. */
  certificateGeneratedSinceStart: boolean;
  tokenRegenerated: boolean;
  /** The browser dashboard, whose own address a restart can change. */
  isBrowser: boolean;
  /** A browser on the machine running ctrlyoke. */
  clientIsLocal: boolean;
}

const LOOPBACK_HOSTS = new Set(["localhost", "::1", "[::1]"]);

/** Mirrors `isLoopbackBindAddress`, which the webview can't import (net). */
export function isLoopbackAddress(address: string): boolean {
  const normalized = address.trim().toLowerCase().replace(/\.$/, "");
  return (
    LOOPBACK_HOSTS.has(normalized) || /^127(\.\d{1,3}){3}$/.test(normalized)
  );
}

const sameList = (a: readonly number[], b: readonly number[]): boolean =>
  a.length === b.length && a.every((value, index) => value === b[index]);

/** The settings a restart would change, each with what it does to this client. */
export function describePendingRestart(
  input: PendingRestartInput
): PendingServerChange[] {
  const { running, saved, isBrowser, clientIsLocal } = input;
  const changes: PendingServerChange[] = [];
  const addressWarning = (text: string): PendingServerChange["warning"] =>
    isBrowser ? { text, lockout: false } : undefined;

  if (saved.port !== running.port) {
    changes.push({
      label: "Port",
      warning: addressWarning(
        `The address changes to port ${saved.port}. Bookmarks and the installed app on every device stop working until they use the new address.`
      ),
    });
  }
  if (!sameList(saved.fallbackPorts, running.fallbackPorts)) {
    changes.push({ label: "Fallback ports" });
  }
  if (saved.bindAddress !== running.bindAddress) {
    const cutsOffThisDevice =
      isBrowser &&
      !clientIsLocal &&
      isLoopbackAddress(saved.bindAddress) &&
      !isLoopbackAddress(running.bindAddress);
    changes.push({
      label: "Bind address",
      ...(cutsOffThisDevice
        ? {
            warning: {
              text: "This device can't reconnect after the restart. Only a browser on the computer running ctrlyoke can, until the bind address is set back to all interfaces there.",
              lockout: true,
            },
          }
        : {}),
    });
  }
  if (saved.tls.enabled !== running.tls.enabled) {
    changes.push({
      label: "HTTPS",
      warning: addressWarning(
        saved.tls.enabled
          ? "The address changes to https. Each device must trust the server's certificate first, and an app installed from the http address stops working."
          : "The address changes to http, and an app installed from the https address stops working."
      ),
    });
  } else if (
    saved.tls.enabled &&
    (saved.tls.certPath !== running.tls.certPath ||
      saved.tls.keyPath !== running.tls.keyPath ||
      input.certificateGeneratedSinceStart)
  ) {
    changes.push({ label: "Certificate" });
  }
  if (input.tokenRegenerated) {
    changes.push({
      label: "Access token",
      warning: addressWarning(
        "Every device, including this one, needs the new link after the restart. Get it from the terminal running ctrlyoke server, or from this tab on the computer running ctrlyoke."
      ),
    });
  }
  return changes;
}

/** The saved settings in the shape the running server reports. */
export function toRunningServerSettings(server: {
  port: number;
  fallbackPorts?: number[];
  bindAddress?: string;
  tls?: { enabled?: boolean; certPath?: string; keyPath?: string };
}): RunningServerSettings {
  return {
    port: server.port,
    fallbackPorts: server.fallbackPorts ?? [],
    bindAddress: server.bindAddress ?? SERVER_BIND_ADDRESSES.LOCALHOST,
    tls: {
      enabled: server.tls?.enabled ?? false,
      certPath: server.tls?.certPath ?? "",
      keyPath: server.tls?.keyPath ?? "",
    },
  };
}

/**
 * Where a browser should go after a restart, or null when its own address
 * still works and it only has to wait for the reconnect.
 */
export type ServerRestartOutcome =
  | { kind: typeof SERVER_RESTART_OUTCOMES.RECONNECT }
  | { kind: typeof SERVER_RESTART_OUTCOMES.MOVED; url: string }
  | { kind: typeof SERVER_RESTART_OUTCOMES.LOCKED_OUT }
  | { kind: typeof SERVER_RESTART_OUTCOMES.NEW_TOKEN };

export function resolveServerRestartOutcome(
  restart: Omit<ServerRestartingMessage, "type">,
  location: Pick<Location, "href">,
  clientIsLocal: boolean
): ServerRestartOutcome {
  if (restart.loopbackOnly && !clientIsLocal)
    return { kind: SERVER_RESTART_OUTCOMES.LOCKED_OUT };
  if (restart.tokenChanged) return { kind: SERVER_RESTART_OUTCOMES.NEW_TOKEN };
  const current = new URL(location.href);
  const protocol = restart.https ? "https:" : "http:";
  const currentPort =
    current.port || (current.protocol === "https:" ? "443" : "80");
  if (current.protocol === protocol && currentPort === String(restart.port)) {
    return { kind: SERVER_RESTART_OUTCOMES.RECONNECT };
  }
  const next = new URL(current.href);
  next.protocol = protocol;
  next.port = String(restart.port);
  next.pathname = "/";
  const token = current.searchParams.get("token");
  next.search = token ? `?token=${encodeURIComponent(token)}` : "";
  next.hash = "";
  return { kind: SERVER_RESTART_OUTCOMES.MOVED, url: next.toString() };
}
