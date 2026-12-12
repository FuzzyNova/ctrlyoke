import * as path from "node:path";
import { spawn } from "node:child_process";
import { Command } from "commander";
import QRCode from "qrcode";
import {
  EXECUTION_MODES,
  LICENSE_UI,
  REMOTE_ACCESS_STATUSES,
  type ServerThemeMode,
  SETTING_PATHS,
} from "../types/DashboardConstants";
import { configService } from "../config/CtrlYokeConfigService";
import type { CtrlYokeGlobalSettings } from "../types/CtrlYokeSettings";
import {
  createUserConfigBackend,
  createWorkspaceConfigBackend,
} from "../config/FileConfigBackend";
import { createNodeHostedServer } from "../platform/NodeHostServices";
import {
  createNodeSecretStore,
  type NodeSecretStore,
} from "../platform/NodeSecretStore";
import type { LicenseService } from "../license/LicenseService";
import { createNodeLicenseService } from "../license/MachineTrialState";
import { remoteAccessTrialDaysLeft } from "../license/RemoteAccessTrial";
import {
  applyEnvironmentLicenseKey,
  LICENSE_KEY_FILE_ENV,
  takeEnvironmentLicenseKey,
  type EnvironmentLicenseKey,
} from "../license/LicenseEnvironment";
import { getErrorMessage } from "../utils/ErrorUtils";
import { ServerCertificateService } from "../server/ServerCertificateService";
import { ctrlyokeStateHome } from "../utils/ProjectStatePaths";
import { isLoopbackBindAddress } from "../utils/NetworkUtils";
import {
  normalizePublicHostname,
  withUrlHostname,
} from "../utils/ServerPublicHostname";
import { PROCESS_SIGNALS } from "../types/DashboardConstants";
import {
  defaultShutdownTimers,
  installTwoStageShutdown,
  type ShutdownSignal,
  type ShutdownSignalSource,
  type ShutdownTimers,
} from "./SignalShutdown";
import { createCliTrustIo } from "./CliTrustGate";
import { ensureServerWorkspaceSettingsDecided } from "./WorkspaceSettingsTrustCommands";
import {
  registerServerCommand as registerDefinition,
  type ServerOptions,
} from "./ServerCommandDefinitions";

export interface ResolvedServerSettings {
  cwd: string;
  port: number;
  fallbackPorts: number[];
  bindAddress: string;
  /** Normalized `server.publicHostname`, or null when unset or invalid. */
  publicHostname: string | null;
  https: boolean;
  certPath: string;
  keyPath: string;
  /**
   * Set only when `--theme` was passed, and then only as the starting value:
   * the hosted server reads `server.theme` on every page load, so a change
   * made in the dashboard's settings applies without restarting the server.
   */
  theme?: ServerThemeMode;
  verbose: boolean;
}

type ServerSettingValues = Pick<
  CtrlYokeGlobalSettings["server"],
  "port" | "fallbackPorts" | "bindAddress" | "tls"
> &
  Partial<Pick<CtrlYokeGlobalSettings["server"], "publicHostname">>;

export function resolveServerSettings(
  options: ServerOptions,
  cwd = process.cwd(),
  settings: ServerSettingValues = configService.getAll().server
): ResolvedServerSettings {
  const port = options.port ?? settings.port;
  return {
    cwd: path.resolve(options.cwd ?? cwd),
    port,
    fallbackPorts: options.strictPort ? [] : settings.fallbackPorts,
    bindAddress: options.bind ?? settings.bindAddress,
    publicHostname: normalizePublicHostname(settings.publicHostname),
    https: options.https ?? settings.tls.enabled,
    certPath: options.cert ?? settings.tls.certPath,
    keyPath: options.key ?? settings.tls.keyPath,
    theme: options.theme,
    verbose: options.verbose ?? configService.get("diagnostics").verboseLogging,
  };
}

export function resolvePublicHostnameUrl(
  serverUrl: string,
  publicHostname: string | null,
  allInterfaces: boolean
): string | null {
  return publicHostname && allInterfaces
    ? withUrlHostname(serverUrl, publicHostname)
    : null;
}

export type RemoteAccessStatus =
  | { kind: typeof REMOTE_ACCESS_STATUSES.NOT_REQUESTED }
  | { kind: typeof REMOTE_ACCESS_STATUSES.PRO }
  | { kind: typeof REMOTE_ACCESS_STATUSES.TRIAL_AVAILABLE }
  | { kind: typeof REMOTE_ACCESS_STATUSES.TRIAL_ACTIVE; daysLeft: number }
  | { kind: typeof REMOTE_ACCESS_STATUSES.BLOCKED };

type RemoteAccessLicense = Pick<
  LicenseService,
  "isPro" | "canUseRemoteAccess" | "getRemoteAccessTrialEndsAt"
>;

/**
 * What the startup output says about remote access. A loopback bind never
 * reads the license: on the Node host that spawns a credential-store process
 * per read, for an answer a loopback server does not need.
 */
export async function resolveRemoteAccessStatus(
  license: RemoteAccessLicense,
  requestedBindAddress: string,
  now: number = Date.now()
): Promise<RemoteAccessStatus> {
  if (isLoopbackBindAddress(requestedBindAddress)) {
    return { kind: REMOTE_ACCESS_STATUSES.NOT_REQUESTED };
  }
  if (await license.isPro()) return { kind: REMOTE_ACCESS_STATUSES.PRO };
  if (!(await license.canUseRemoteAccess())) {
    return { kind: REMOTE_ACCESS_STATUSES.BLOCKED };
  }
  const daysLeft = remoteAccessTrialDaysLeft(
    await license.getRemoteAccessTrialEndsAt(),
    now
  );
  return daysLeft === null
    ? { kind: REMOTE_ACCESS_STATUSES.TRIAL_AVAILABLE }
    : { kind: REMOTE_ACCESS_STATUSES.TRIAL_ACTIVE, daysLeft };
}

/** The startup line for a remote-access status, or undefined for none. */
export function formatRemoteAccessStatus(
  status: RemoteAccessStatus
): string | undefined {
  switch (status.kind) {
    case REMOTE_ACCESS_STATUSES.NOT_REQUESTED:
    case REMOTE_ACCESS_STATUSES.PRO:
      return undefined;
    case REMOTE_ACCESS_STATUSES.TRIAL_AVAILABLE:
      return LICENSE_UI.SERVER_REMOTE_TRIAL_AVAILABLE;
    case REMOTE_ACCESS_STATUSES.TRIAL_ACTIVE:
      return `Remote access trial: ${status.daysLeft} ${status.daysLeft === 1 ? "day" : "days"} left.`;
    case REMOTE_ACCESS_STATUSES.BLOCKED:
      return LICENSE_UI.SERVER_REMOTE_ACCESS_BLOCKED;
  }
}

export function formatServerBanner(
  url: string,
  lanIps: readonly string[],
  isTty: boolean,
  qr: string,
  https: boolean,
  publicUrl: string | null = null,
  remoteAccessNotice?: string
): string {
  const link = isTty ? `\u001b]8;;${url}\u001b\\${url}\u001b]8;;\u001b\\` : url;
  const lines = [`ctrlyoke dashboard: ${link}`];
  if (publicUrl) lines.push(`Public: ${publicUrl}`);
  for (const ip of lanIps) {
    const lanUrl = url.replace(/\/\/[^/:]+(?=:|\/)/, `//${ip}`);
    lines.push(`LAN: ${lanUrl}`);
  }
  lines.push(qr);
  if (https)
    lines.push("Install the HTTPS certificate on your phone from /cert.");
  if (remoteAccessNotice) lines.push(remoteAccessNotice);
  lines.push("Press Ctrl+C to stop the server.");
  return lines.join("\n");
}

export function getUrlOpener(
  url: string,
  platform: NodeJS.Platform = process.platform
): { command: string; args: string[] } {
  if (platform === "win32") {
    return {
      command: "rundll32.exe",
      args: ["url.dll,FileProtocolHandler", url],
    };
  }
  return {
    command: platform === "darwin" ? "open" : "xdg-open",
    args: [url],
  };
}

async function openUrl(url: string): Promise<void> {
  const { command, args } = getUrlOpener(url);
  const child = spawn(command, args, {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  });
  await new Promise<void>((resolve, reject) => {
    child.once("error", reject);
    child.once("spawn", resolve);
  });
  child.unref();
}

export type ServerSignalSource = ShutdownSignalSource;

export interface ServerShutdownDependencies {
  signals?: ServerSignalSource;
  exit?: (code: number) => void;
  timers?: ShutdownTimers;
  isInteractive?: boolean;
  countRunningWorkflows?: () => number;
  signalNames?: readonly ShutdownSignal[];
  deadlineMs?: number;
  onMessage?: (message: string) => void;
}

export function installServerShutdown(
  runtime: { dispose(): void | Promise<void> },
  dependencies: ServerShutdownDependencies = {}
): void {
  const platform = process.platform;
  const signalNames = dependencies.signalNames ?? [
    PROCESS_SIGNALS.INTERRUPT,
    PROCESS_SIGNALS.TERMINATE,
    PROCESS_SIGNALS.HANGUP,
    ...(platform === "win32" ? ([PROCESS_SIGNALS.BREAK] as const) : []),
  ];
  installTwoStageShutdown({
    signals: dependencies.signals ?? process,
    signalNames,
    exit: dependencies.exit ?? process.exit,
    timers: dependencies.timers ?? defaultShutdownTimers,
    isInteractive:
      dependencies.isInteractive ??
      Boolean(process.stdin.isTTY && process.stdout.isTTY),
    countRunningWorkflows: dependencies.countRunningWorkflows ?? (() => 0),
    dispose: () => runtime.dispose(),
    deadlineMs: dependencies.deadlineMs ?? 5000,
    confirmationMessage: (count) =>
      `${count} workflow${count === 1 ? " is" : "s are"} still running. Press Ctrl+C again within 3s to stop them and shut down the server.`,
    shutdownMessage: (count) =>
      `Stopping ${count} workflow(s) and shutting down… (press Ctrl+C again to force quit)`,
    forceMessage: "Force quitting.",
    timeoutMessage: () =>
      "Shutdown timed out; runtime.dispose() is still pending, so workflow state, terminals, or child processes may remain.",
    onMessage: dependencies.onMessage ?? ((message) => console.error(message)),
    exitCodeForSignal: (signal) =>
      signal === PROCESS_SIGNALS.INTERRUPT
        ? 130
        : 128 +
          (signal === PROCESS_SIGNALS.TERMINATE
            ? 15
            : signal === PROCESS_SIGNALS.HANGUP
              ? 1
              : 21),
    successExitCode: 0,
    timeoutExitCode: 1,
  });
}

type ServerLicenseService = Pick<
  LicenseService,
  "getStoredLicenseKey" | "activateWithKey" | "canUseRemoteAccess"
>;

/**
 * Activates a license key supplied through the environment. A failure (most
 * often no network at boot) is reported but does not stop the server: a
 * license activated on an earlier start is still stored and still valid.
 */
export async function provisionEnvironmentLicense(
  licenseService: ServerLicenseService,
  environmentLicense: EnvironmentLicenseKey,
  warn: (message: string) => void
): Promise<void> {
  try {
    if (
      await applyEnvironmentLicenseKey(licenseService, environmentLicense.key)
    ) {
      console.log(
        `Activated the Pro license from ${environmentLicense.source}.`
      );
    }
  } catch (error) {
    warn(
      `Could not activate the Pro license from ${environmentLicense.source}: ${getErrorMessage(error)}`
    );
  }
}

/**
 * Decides whether `--https` may generate a LAN certificate. Returns the
 * message explaining why not, or undefined when it may. The message names the
 * storage problem when there is one, because "Pro feature" alone reads as
 * "you have no license" to someone whose license was activated but could not
 * be kept.
 */
export async function checkHttpsRemoteAccess(
  secretStore: NodeSecretStore,
  licenseService: ServerLicenseService,
  bindAddress: string
): Promise<string | undefined> {
  if (
    isLoopbackBindAddress(bindAddress) ||
    (await licenseService.canUseRemoteAccess())
  ) {
    return undefined;
  }
  const skipped = "HTTPS LAN certificate generation was skipped.";
  try {
    await secretStore.keys();
  } catch (error) {
    return `Remote access is a Pro feature, and the stored license could not be read: ${getErrorMessage(error)} ${skipped}`;
  }
  if (secretStore.isUsingFallback) {
    return `Remote access is a Pro feature, and no Pro license is saved in ${secretStore.fileStore.filePath}, which holds this machine's secrets because it has no OS credential store. Set ${LICENSE_KEY_FILE_ENV} to activate a license at startup. ${skipped}`;
  }
  return `Remote access is a Pro feature. ${skipped}`;
}

async function serverCommand(options: ServerOptions): Promise<void> {
  // Taken first, before anything can spawn a process that would inherit it.
  const environmentLicense = await takeEnvironmentLicenseKey();
  const cwd = path.resolve(options.cwd ?? process.cwd());
  configService.setUserBackend(createUserConfigBackend());
  configService.setWorkspaceBackend(createWorkspaceConfigBackend(cwd));
  await ensureServerWorkspaceSettingsDecided(cwd, createCliTrustIo());
  const initial = resolveServerSettings(options, cwd);
  let certPath = initial.certPath;
  let keyPath = initial.keyPath;
  const serverSettings = {
    port: initial.port,
    fallbackPorts: initial.fallbackPorts,
    bindAddress: initial.bindAddress,
    ...(initial.theme ? { theme: initial.theme } : {}),
    tls: { enabled: initial.https, certPath, keyPath },
  };
  // `--theme` only picks the starting theme; changing it in the dashboard's
  // settings releases the override.
  const applyOverlay = (tls: typeof serverSettings.tls): void =>
    configService.setCliOverlay(
      {
        diagnostics: { verboseLogging: initial.verbose },
        server: { ...serverSettings, tls },
      },
      [SETTING_PATHS.SERVER_THEME]
    );
  applyOverlay(serverSettings.tls);

  const warn = (message: string): void => console.warn(message);
  const secretStore = createNodeSecretStore({ warn });
  const needsCertificate = initial.https && (!certPath || !keyPath);
  if (environmentLicense || needsCertificate) {
    const service = createNodeLicenseService(secretStore);
    try {
      if (environmentLicense) {
        await provisionEnvironmentLicense(service, environmentLicense, warn);
      }
      if (needsCertificate) {
        const skippedMessage = await checkHttpsRemoteAccess(
          secretStore,
          service,
          initial.bindAddress
        );
        if (skippedMessage) {
          warn(skippedMessage);
        } else {
          const generated = await new ServerCertificateService().generate(
            path.join(ctrlyokeStateHome(), "certs"),
            initial.bindAddress,
            initial.publicHostname
          );
          certPath = generated.certPath;
          keyPath = generated.keyPath;
          applyOverlay({ enabled: true, certPath, keyPath });
        }
      }
    } finally {
      service.dispose();
    }
  }

  // The startup banner reports remote access, so a refusal while starting
  // (the bind falling back to localhost) is not printed twice. A refusal
  // after startup, such as a trial that ends while the server runs, is.
  let bannerPrinted = false;
  const runtime = await createNodeHostedServer({
    cwd,
    mode: EXECUTION_MODES.HEADLESS,
    secretStore,
    regenerateToken: options.regenerateToken,
    strictPort: options.strictPort,
    onRemoteAccessBlocked: () => {
      if (bannerPrinted) warn(LICENSE_UI.SERVER_REMOTE_ACCESS_BLOCKED);
    },
  });
  installServerShutdown(runtime, {
    countRunningWorkflows: () => runtime.orchestrator.countRunningWorkflows(),
  });

  const lanIps = runtime.server.getAvailableIps();
  const allInterfaces = runtime.server.isBoundToAllInterfaces();
  // LAN addresses are reported only when the server really listens on all
  // interfaces, which is also the only case where the public hostname applies.
  // The server falls back to localhost without Pro or a trial, so this also
  // keeps the public hostname behind the remote-access license gate.
  const publicUrl = resolvePublicHostnameUrl(
    runtime.url,
    initial.publicHostname,
    allInterfaces
  );
  const qr = await QRCode.toString(publicUrl ?? runtime.url, {
    type: "terminal",
    small: true,
  });
  const remoteAccessNotice = formatRemoteAccessStatus(
    await resolveRemoteAccessStatus(
      runtime.services.licenseService,
      initial.bindAddress
    ).catch((): RemoteAccessStatus => ({
      kind: REMOTE_ACCESS_STATUSES.BLOCKED,
    }))
  );
  console.log(
    formatServerBanner(
      runtime.url,
      lanIps,
      !!process.stdout.isTTY,
      qr,
      runtime.url.startsWith("https:"),
      publicUrl,
      remoteAccessNotice
    )
  );
  bannerPrinted = true;
  if (options.open) {
    await openUrl(runtime.url);
  }
}

export function registerServerCommand(program: Command): void {
  registerDefinition(program, { server: serverCommand });
}
