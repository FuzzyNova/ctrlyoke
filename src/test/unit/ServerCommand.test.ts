import * as assert from "assert";
import * as path from "path";
import { suite, test } from "mocha";
import { Command } from "commander";
import {
  describeLicenseStorageProblem,
  formatRemoteAccessStatus,
  formatServerBanner,
  resolveRemoteAccessStatus,
  getUrlOpener,
  installServerShutdown,
  provisionEnvironmentLicense,
  resolveServerSettings,
  resolvePublicHostnameUrl,
  serverFlagValues,
  type ServerSignalSource,
} from "../../cli/ServerCommand";
import {
  LICENSE_KEY_FILE_ENV,
  LICENSE_KEY_ENV,
} from "../../license/LicenseEnvironment";
import {
  LICENSE_KEY_SECRET_KEY,
  LICENSE_TIERS,
  type Entitlement,
  type LicenseService,
} from "../../license/LicenseService";
import { FileSecretStore } from "../../platform/FileSecretStore";
import {
  createNodeSecretStore,
  type NodeSecretStore,
} from "../../platform/NodeSecretStore";
import {
  SecretStoreUnavailableError,
  type SecretStore,
} from "../../platform/SecretStore";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";
import type { ShutdownSignal, ShutdownTimers } from "../../cli/SignalShutdown";
import {
  LICENSE_UI,
  PROCESS_SIGNALS,
  REMOTE_ACCESS_STATUSES,
} from "../../types/DashboardConstants";
import { registerServerCommand } from "../../cli/ServerCommandDefinitions";

const settings = {
  autoStart: false,
  port: 4747,
  fallbackPorts: [4748],
  bindAddress: "127.0.0.1",
  theme: "dark" as const,
  tls: { enabled: false, certPath: "saved-cert", keyPath: "saved-key" },
  iconBgColor: "#000000",
  iconFgColor: "#ffffff",
};

class FakeSignals implements ServerSignalSource {
  private readonly handlers = new Map<ShutdownSignal, Set<() => void>>();

  once(signal: ShutdownSignal, listener: () => void): void {
    const listeners = this.handlers.get(signal) ?? new Set<() => void>();
    listeners.add(listener);
    this.handlers.set(signal, listeners);
  }

  off(signal: ShutdownSignal, listener: () => void): void {
    this.handlers.get(signal)?.delete(listener);
  }

  emit(signal: ShutdownSignal): void {
    const listeners = [...(this.handlers.get(signal) ?? [])];
    for (const listener of listeners) {
      this.handlers.get(signal)?.delete(listener);
      listener();
    }
  }
}

class FakeTimers implements ShutdownTimers {
  private now = 0;
  private nextId = 0;
  private readonly pending = new Map<
    number,
    { at: number; callback: () => void }
  >();

  setTimeout(
    callback: () => void,
    delayMs: number
  ): ReturnType<typeof setTimeout> {
    const id = ++this.nextId;
    this.pending.set(id, { at: this.now + delayMs, callback });
    return id as unknown as ReturnType<typeof setTimeout>;
  }

  clearTimeout(timer: ReturnType<typeof setTimeout>): void {
    this.pending.delete(timer as unknown as number);
  }

  advance(delayMs: number): void {
    this.now += delayMs;
    while (true) {
      const next = [...this.pending.entries()]
        .filter(([, timer]) => timer.at <= this.now)
        .sort((left, right) => left[1].at - right[1].at)[0];
      if (!next) return;
      this.pending.delete(next[0]);
      next[1].callback();
    }
  }
}

/** A machine with no OS keyring, as in a container. */
class UnavailableSecretStore implements SecretStore {
  get(): Promise<string | undefined> {
    return Promise.reject(new SecretStoreUnavailableError("linux"));
  }
  store(): Promise<void> {
    return Promise.reject(new SecretStoreUnavailableError("linux"));
  }
  delete(): Promise<void> {
    return Promise.reject(new SecretStoreUnavailableError("linux"));
  }
  keys(): Promise<string[]> {
    return Promise.reject(new SecretStoreUnavailableError("linux"));
  }
}

/**
 * Entitled exactly when a license key is stored, standing in for the signed
 * license file `LicenseService` verifies; activation stores the key.
 */
class StoreBackedLicenseService implements Pick<
  LicenseService,
  "getStoredLicenseKey" | "activateWithKey" | "canUseRemoteAccess"
> {
  readonly activations: string[] = [];
  activationError: Error | undefined;

  constructor(private readonly secretStore: SecretStore) {}

  async getStoredLicenseKey(): Promise<string | undefined> {
    return this.secretStore.get(LICENSE_KEY_SECRET_KEY);
  }

  async activateWithKey(key: string): Promise<Entitlement> {
    if (this.activationError) throw this.activationError;
    this.activations.push(key);
    await this.secretStore.store(LICENSE_KEY_SECRET_KEY, key);
    return { tier: LICENSE_TIERS.PRO, features: new Set(), expiresAt: null };
  }

  async canUseRemoteAccess(): Promise<boolean> {
    return (await this.getStoredLicenseKey()) !== undefined;
  }
}

function createKeyringlessStore(filePath: string): NodeSecretStore {
  return createNodeSecretStore({
    primary: new UnavailableSecretStore(),
    fallback: new FileSecretStore({ filePath }),
    warn: () => undefined,
  });
}

const flushPromises = async (): Promise<void> => {
  await Promise.resolve();
  await Promise.resolve();
};

suite("ServerCommand", () => {
  test("resolves command flags over server settings and keeps setting defaults", () => {
    const resolved = resolveServerSettings(
      {
        cwd: "workspace",
        port: 5010,
        bind: "0.0.0.0",
        https: true,
        theme: "light",
      },
      "C:/repo",
      settings
    );
    assert.strictEqual(resolved.cwd, require("path").resolve("workspace"));
    assert.strictEqual(resolved.port, 5010);
    assert.strictEqual(resolved.bindAddress, "0.0.0.0");
    assert.strictEqual(resolved.https, true);
    assert.strictEqual(resolved.theme, "light");
    assert.deepStrictEqual(resolved.fallbackPorts, [4748]);
    assert.strictEqual(
      resolveServerSettings({ strictPort: true }, "C:/repo", settings)
        .fallbackPorts.length,
      0
    );
  });

  test("leaves the theme to the live server.theme setting unless --theme is passed", () => {
    assert.strictEqual(
      resolveServerSettings({}, "C:/repo", settings).theme,
      undefined
    );
  });

  test("lists only the server flags actually passed, so the rest come from saved settings", () => {
    assert.deepStrictEqual(serverFlagValues({}), {});
    assert.deepStrictEqual(
      serverFlagValues({ strictPort: true, open: true }),
      {}
    );
    assert.deepStrictEqual(
      serverFlagValues({
        port: 5010,
        bind: "0.0.0.0",
        https: false,
        cert: "/c.pem",
        key: "/k.pem",
        theme: "dark",
      }),
      {
        "server.port": 5010,
        "server.bindAddress": "0.0.0.0",
        "server.tls.enabled": false,
        "server.tls.certPath": "/c.pem",
        "server.tls.keyPath": "/k.pem",
        "server.theme": "dark",
      }
    );
  });

  test("uses a parsed port value directly", () => {
    assert.strictEqual(
      resolveServerSettings({ port: 5010 }, "C:/repo", settings).port,
      5010
    );
  });

  test("server --port accepts only safe decimal ports and uses commander errors", async () => {
    const calls: number[] = [];
    const makeProgram = () => {
      const program = new Command();
      program.exitOverride();
      program.configureOutput({ writeErr: () => undefined });
      registerServerCommand(program, {
        server: async (options) => {
          if (options.port !== undefined) calls.push(options.port);
        },
      });
      return program;
    };
    for (const value of [
      "1e3",
      "0x10",
      " 5 ",
      "",
      "-1",
      "65536",
      "9007199254740992",
    ]) {
      await assert.rejects(
        makeProgram().parseAsync(["server", "--port", value], { from: "user" }),
        (error: Error & { code?: string; exitCode?: number }) => {
          assert.match(error.message, /--port/);
          assert.strictEqual(error.code, "commander.invalidArgument");
          assert.strictEqual(error.exitCode, 1);
          return true;
        },
        `--port ${JSON.stringify(value)}`
      );
    }
    await makeProgram().parseAsync(["server", "--port", "65535"], {
      from: "user",
    });
    assert.deepStrictEqual(calls, [65535]);
  });

  test("prints the stop hint last in the banner", () => {
    const plain = formatServerBanner(
      "http://localhost:4747/?token=secret",
      [],
      false,
      "QR",
      false
    );
    assert.ok(plain.endsWith("Press Ctrl+C to stop the server."));
    assert.ok(plain.includes("http://localhost:4747/?token=secret"));
    assert.ok(!plain.includes("\u001b]8;"));
    const tty = formatServerBanner(
      "https://localhost:4747/?token=secret",
      ["192.168.1.4"],
      true,
      "QR",
      true
    );
    assert.ok(
      tty.includes("\u001b]8;;https://localhost:4747/?token=secret\u001b\\")
    );
    assert.ok(tty.includes("https://192.168.1.4:4747/?token=secret"));
    assert.ok(tty.includes("/cert"));
    assert.ok(tty.endsWith("Press Ctrl+C to stop the server."));
  });

  test("puts the remote-access line just above the stop hint", () => {
    const lines = formatServerBanner(
      "http://localhost:4747/?token=secret",
      [],
      false,
      "QR",
      false,
      null,
      LICENSE_UI.SERVER_REMOTE_ACCESS_BLOCKED
    ).split("\n");
    assert.deepStrictEqual(lines.slice(-2), [
      LICENSE_UI.SERVER_REMOTE_ACCESS_BLOCKED,
      "Press Ctrl+C to stop the server.",
    ]);
  });

  suite("remote-access status", () => {
    const HTTPS = { https: true };
    const DAY = 24 * 60 * 60 * 1000;
    const NOW = Date.parse("2026-12-12T12:00:00.000Z");
    const license = (state: {
      pro?: boolean;
      canUse?: boolean;
      trialEndsAt?: number | null;
    }) => {
      let reads = 0;
      return {
        get reads() {
          return reads;
        },
        isPro: async () => (reads++, state.pro ?? false),
        canUseRemoteAccess: async () => (reads++, state.canUse ?? false),
        getRemoteAccessTrialEndsAt: async () => (
          reads++,
          state.trialEndsAt ?? null
        ),
      };
    };

    test("never reads the license for a loopback bind", async () => {
      const service = license({ pro: true });
      const status = await resolveRemoteAccessStatus(service, "127.0.0.1", NOW);
      assert.strictEqual(status.kind, REMOTE_ACCESS_STATUSES.NOT_REQUESTED);
      assert.strictEqual(service.reads, 0);
      assert.strictEqual(formatRemoteAccessStatus(status, HTTPS), undefined);
    });

    test("says nothing for Pro", async () => {
      const status = await resolveRemoteAccessStatus(
        license({ pro: true }),
        "0.0.0.0",
        NOW
      );
      assert.strictEqual(status.kind, REMOTE_ACCESS_STATUSES.PRO);
      assert.strictEqual(formatRemoteAccessStatus(status, HTTPS), undefined);
    });

    test("explains when the trial will start", async () => {
      const status = await resolveRemoteAccessStatus(
        license({ canUse: true, trialEndsAt: null }),
        "192.168.1.4",
        NOW
      );
      assert.strictEqual(status.kind, REMOTE_ACCESS_STATUSES.TRIAL_AVAILABLE);
      assert.strictEqual(
        formatRemoteAccessStatus(status, HTTPS),
        LICENSE_UI.SERVER_REMOTE_TRIAL_AVAILABLE
      );
    });

    test("counts down an active trial", async () => {
      const status = await resolveRemoteAccessStatus(
        license({ canUse: true, trialEndsAt: NOW + 3 * DAY }),
        "0.0.0.0",
        NOW
      );
      assert.deepStrictEqual(status, {
        kind: REMOTE_ACCESS_STATUSES.TRIAL_ACTIVE,
        daysLeft: 3,
      });
      assert.strictEqual(
        formatRemoteAccessStatus(status, HTTPS),
        "Remote access trial: 3 days left."
      );
      assert.strictEqual(
        formatRemoteAccessStatus(
          { kind: REMOTE_ACCESS_STATUSES.TRIAL_ACTIVE, daysLeft: 1 },
          HTTPS
        ),
        "Remote access trial: 1 day left."
      );
    });

    test("names the free ways to activate once remote access is unavailable", async () => {
      const status = await resolveRemoteAccessStatus(
        license({ canUse: false, trialEndsAt: NOW - DAY }),
        "0.0.0.0",
        NOW
      );
      assert.strictEqual(status.kind, REMOTE_ACCESS_STATUSES.BLOCKED);
      for (const https of [true, false]) {
        const line: string = formatRemoteAccessStatus(status, { https }) ?? "";
        assert.ok(line.includes("Other devices that open this URL"), line);
        assert.ok(line.includes("ctrlyoke license activate"));
        assert.ok(line.includes(LICENSE_KEY_FILE_ENV));
        assert.ok(line.includes(LICENSE_UI.PRICING_URL));
      }
      // Over plain HTTP the activation page takes no license, and says how to fix that.
      assert.ok(
        (formatRemoteAccessStatus(status, { https: false }) ?? "").includes(
          "--https"
        )
      );
    });

    test("puts a license storage problem ahead of the blocked line", () => {
      const line = formatRemoteAccessStatus(
        { kind: REMOTE_ACCESS_STATUSES.BLOCKED },
        {
          https: true,
          licenseStorageProblem: "The stored license could not be read.",
        }
      );
      assert.strictEqual(
        line,
        `The stored license could not be read. ${LICENSE_UI.SERVER_REMOTE_ACCESS_BLOCKED}`
      );
    });
  });

  test("lists the public hostname URL ahead of the LAN URLs", () => {
    const banner = formatServerBanner(
      "https://localhost:4747/?token=secret",
      ["192.168.1.4"],
      false,
      "QR",
      true,
      "https://my-pc.example.ts.net:4747/?token=secret"
    );
    const lines = banner.split("\n");
    const publicLine = lines.indexOf(
      "Public: https://my-pc.example.ts.net:4747/?token=secret"
    );
    assert.ok(publicLine > 0);
    assert.ok(publicLine < lines.findIndex((line) => line.startsWith("LAN:")));
    assert.ok(
      !formatServerBanner("http://localhost:4747/", [], false, "QR", false)
        .split("\n")
        .some((line) => line.startsWith("Public:"))
    );
  });

  test("normalizes the public hostname setting and drops invalid values", () => {
    assert.strictEqual(
      resolveServerSettings({}, "C:/repo", {
        ...settings,
        publicHostname: " My-PC.Example.ts.net ",
      }).publicHostname,
      "my-pc.example.ts.net"
    );
    assert.strictEqual(
      resolveServerSettings({}, "C:/repo", {
        ...settings,
        publicHostname: "https://my-pc.example.ts.net",
      }).publicHostname,
      null
    );
    assert.strictEqual(
      resolveServerSettings({}, "C:/repo", settings).publicHostname,
      null
    );
  });

  test("does not replace a specific bind IP with the public hostname", () => {
    const url = "https://192.168.1.20:4747/?token=secret";
    assert.strictEqual(
      resolvePublicHostnameUrl(url, "myhost.example", false),
      null
    );
    assert.strictEqual(
      resolvePublicHostnameUrl(url, "myhost.example", true),
      "https://myhost.example:4747/?token=secret"
    );
  });

  test("selects the platform URL handler without shell interpolation", () => {
    const url = "https://localhost/?token=secret&theme=dark";
    assert.deepStrictEqual(getUrlOpener(url, "win32"), {
      command: "rundll32.exe",
      args: ["url.dll,FileProtocolHandler", url],
    });
    assert.deepStrictEqual(getUrlOpener(url, "darwin"), {
      command: "open",
      args: [url],
    });
    assert.deepStrictEqual(getUrlOpener(url, "linux"), {
      command: "xdg-open",
      args: [url],
    });
  });

  test("one Ctrl+C with no running workflows starts graceful shutdown", async () => {
    const signals = new FakeSignals();
    const timers = new FakeTimers();
    const exits: number[] = [];
    const messages: string[] = [];
    let disposeCount = 0;
    installServerShutdown(
      {
        dispose: () => {
          disposeCount += 1;
        },
      },
      {
        signals,
        timers,
        exit: (code) => exits.push(code),
        isInteractive: true,
        countRunningWorkflows: () => 0,
        onMessage: (message) => messages.push(message),
      }
    );

    signals.emit(PROCESS_SIGNALS.INTERRUPT);
    await flushPromises();
    assert.strictEqual(disposeCount, 1);
    assert.deepStrictEqual(exits, [0]);
    assert.deepStrictEqual(messages, [
      "Stopping 0 workflow(s) and shutting down… (press Ctrl+C again to force quit)",
    ]);
  });

  test("running workflows require a second Ctrl+C within the confirmation window", async () => {
    const signals = new FakeSignals();
    const timers = new FakeTimers();
    const messages: string[] = [];
    let disposeCount = 0;
    installServerShutdown(
      {
        dispose: () => {
          disposeCount += 1;
        },
      },
      {
        signals,
        timers,
        exit: () => undefined,
        isInteractive: true,
        countRunningWorkflows: () => 2,
        onMessage: (message) => messages.push(message),
      }
    );

    signals.emit(PROCESS_SIGNALS.INTERRUPT);
    assert.strictEqual(disposeCount, 0);
    assert.deepStrictEqual(messages, [
      "2 workflows are still running. Press Ctrl+C again within 3s to stop them and shut down the server.",
    ]);
    timers.advance(2999);
    signals.emit(PROCESS_SIGNALS.INTERRUPT);
    await flushPromises();
    assert.strictEqual(disposeCount, 1);
    assert.ok(messages[1].startsWith("Stopping 2 workflow(s)"));
  });

  test("confirmation expires and a later Ctrl+C warns again", () => {
    const signals = new FakeSignals();
    const timers = new FakeTimers();
    const messages: string[] = [];
    let disposeCount = 0;
    installServerShutdown(
      {
        dispose: () => {
          disposeCount += 1;
        },
      },
      {
        signals,
        timers,
        exit: () => undefined,
        isInteractive: true,
        countRunningWorkflows: () => 1,
        onMessage: (message) => messages.push(message),
      }
    );
    signals.emit(PROCESS_SIGNALS.INTERRUPT);
    timers.advance(3000);
    signals.emit(PROCESS_SIGNALS.INTERRUPT);
    assert.strictEqual(disposeCount, 0);
    assert.strictEqual(messages.length, 2);
    assert.ok(
      messages.every((message) =>
        message.includes("Press Ctrl+C again within 3s")
      )
    );
  });

  test("recounts workflows on the confirming press", async () => {
    const signals = new FakeSignals();
    const timers = new FakeTimers();
    const messages: string[] = [];
    const exits: number[] = [];
    let count = 1;
    let disposeCount = 0;
    installServerShutdown(
      {
        dispose: () => {
          disposeCount += 1;
        },
      },
      {
        signals,
        timers,
        exit: (code) => exits.push(code),
        isInteractive: true,
        countRunningWorkflows: () => count,
        onMessage: (message) => messages.push(message),
      }
    );
    signals.emit(PROCESS_SIGNALS.INTERRUPT);
    count = 0;
    signals.emit(PROCESS_SIGNALS.INTERRUPT);
    await flushPromises();
    assert.strictEqual(disposeCount, 1);
    assert.ok(messages[1].startsWith("Stopping 0 workflow(s)"));
    assert.deepStrictEqual(exits, [0]);
  });

  test("termination signals and non-interactive Ctrl+C skip the confirmation gate", async () => {
    for (const signal of [
      PROCESS_SIGNALS.TERMINATE,
      PROCESS_SIGNALS.HANGUP,
      PROCESS_SIGNALS.BREAK,
    ] as const) {
      const signals = new FakeSignals();
      const exits: number[] = [];
      let disposeCount = 0;
      installServerShutdown(
        {
          dispose: () => {
            disposeCount += 1;
          },
        },
        {
          signals,
          timers: new FakeTimers(),
          signalNames: [
            PROCESS_SIGNALS.INTERRUPT,
            PROCESS_SIGNALS.TERMINATE,
            PROCESS_SIGNALS.HANGUP,
            PROCESS_SIGNALS.BREAK,
          ],
          exit: (code) => exits.push(code),
          isInteractive: true,
          countRunningWorkflows: () => 1,
          onMessage: () => undefined,
        }
      );
      signals.emit(signal);
      await flushPromises();
      assert.strictEqual(
        disposeCount,
        1,
        `${signal} should dispose immediately`
      );
      assert.deepStrictEqual(exits, [0]);
    }

    const signals = new FakeSignals();
    let disposeCount = 0;
    installServerShutdown(
      {
        dispose: () => {
          disposeCount += 1;
        },
      },
      {
        signals,
        timers: new FakeTimers(),
        exit: () => undefined,
        isInteractive: false,
        countRunningWorkflows: () => 1,
        onMessage: () => undefined,
      }
    );
    signals.emit(PROCESS_SIGNALS.INTERRUPT);
    await flushPromises();
    assert.strictEqual(disposeCount, 1);
  });

  test("a signal during shutdown force exits with the signal's conventional code", async () => {
    const signals = new FakeSignals();
    const messages: string[] = [];
    const exits: number[] = [];
    installServerShutdown(
      { dispose: () => new Promise<void>(() => undefined) },
      {
        signals,
        timers: new FakeTimers(),
        exit: (code) => exits.push(code),
        isInteractive: true,
        countRunningWorkflows: () => 0,
        onMessage: (message) => messages.push(message),
      }
    );
    signals.emit(PROCESS_SIGNALS.INTERRUPT);
    await flushPromises();
    signals.emit(PROCESS_SIGNALS.INTERRUPT);
    assert.deepStrictEqual(exits, [130]);
    assert.strictEqual(messages.at(-1), "Force quitting.");

    const terminateSignals = new FakeSignals();
    const terminateExits: number[] = [];
    const terminateMessages: string[] = [];
    installServerShutdown(
      { dispose: () => new Promise<void>(() => undefined) },
      {
        signals: terminateSignals,
        timers: new FakeTimers(),
        exit: (code) => terminateExits.push(code),
        isInteractive: false,
        countRunningWorkflows: () => 0,
        onMessage: (message) => terminateMessages.push(message),
      }
    );
    terminateSignals.emit(PROCESS_SIGNALS.TERMINATE);
    await flushPromises();
    terminateSignals.emit(PROCESS_SIGNALS.TERMINATE);
    assert.deepStrictEqual(terminateExits, [143]);
    assert.strictEqual(terminateMessages.at(-1), "Force quitting.");
  });

  test("the overall deadline reports pending shutdown and exits non-zero", async () => {
    const signals = new FakeSignals();
    const timers = new FakeTimers();
    const messages: string[] = [];
    const exits: number[] = [];
    installServerShutdown(
      { dispose: () => new Promise<void>(() => undefined) },
      {
        signals,
        timers,
        exit: (code) => exits.push(code),
        isInteractive: false,
        countRunningWorkflows: () => 1,
        onMessage: (message) => messages.push(message),
      }
    );
    signals.emit(PROCESS_SIGNALS.TERMINATE);
    await flushPromises();
    timers.advance(5000);
    assert.deepStrictEqual(exits, [1]);
    assert.ok(messages.at(-1)?.includes("timed out"));
    assert.ok(messages.at(-1)?.includes("pending"));
  });

  suite("pre-start license check", () => {
    test("a license saved by an earlier run on a keyringless machine survives a restart", async () => {
      const tempDir = makeTempDir("ctrlyoke-server-license-");
      try {
        const filePath = path.join(tempDir, "secrets.json");
        const firstRun = createKeyringlessStore(filePath);
        await provisionEnvironmentLicense(
          new StoreBackedLicenseService(firstRun),
          { key: "PRO-KEY", source: LICENSE_KEY_ENV },
          (message) => assert.fail(message)
        );

        const restarted = createKeyringlessStore(filePath);
        assert.strictEqual(
          await new StoreBackedLicenseService(restarted).canUseRemoteAccess(),
          true
        );
      } finally {
        removeTempDir(tempDir);
      }
    });

    test("names the secret file when a keyringless machine keeps its secrets there", async () => {
      const tempDir = makeTempDir("ctrlyoke-server-license-");
      try {
        const filePath = path.join(tempDir, "secrets.json");
        const message = await describeLicenseStorageProblem(
          createKeyringlessStore(filePath)
        );

        assert.ok(message);
        assert.ok(message.includes(filePath), message);
        assert.ok(message.includes("no OS credential store"), message);
        assert.ok(message.includes(LICENSE_KEY_FILE_ENV), message);
      } finally {
        removeTempDir(tempDir);
      }
    });

    test("a failed environment activation warns without stopping the server", async () => {
      const tempDir = makeTempDir("ctrlyoke-server-license-");
      try {
        const store = createKeyringlessStore(
          path.join(tempDir, "secrets.json")
        );
        const service = new StoreBackedLicenseService(store);
        service.activationError = new Error("network unreachable");
        const warnings: string[] = [];

        await provisionEnvironmentLicense(
          service,
          { key: "PRO-KEY", source: LICENSE_KEY_FILE_ENV },
          (message) => warnings.push(message)
        );

        assert.strictEqual(warnings.length, 1);
        assert.ok(warnings[0].includes(LICENSE_KEY_FILE_ENV), warnings[0]);
        assert.ok(warnings[0].includes("network unreachable"), warnings[0]);
      } finally {
        removeTempDir(tempDir);
      }
    });
  });
});
