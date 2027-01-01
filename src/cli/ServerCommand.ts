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
import { PATH_CONSTANTS } from "../utils/ConfigurationUtils";
import type { CtrlYokeGlobalSettings } from "../types/CtrlYokeSettings";
import {
  createUserConfigBackend,
  createWorkspaceConfigBackend,
} from "../config/FileConfigBackend";
import {
  createNodeHostedServer,
  type NodeHostedServerRuntime,
} from "../platform/NodeHostServices";
import {
  createNodeSecretStore,
  type NodeSecretStore,
} from "../platform/NodeSecretStore";
import type { LicenseService } from "../license/LicenseService";
import { createNodeLicenseService } from "../license/CliTrialState";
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
  type BeginShutdown,
  type ShutdownSignal,
  type ShutdownSignalSource,
  type ShutdownTimers,
} from "./SignalShutdown";
import {
  findExecve,
  replaceServerProcess,
  type ReplaceableServerRuntime,
} from "./ServerProcessReplacement";
import { rebuildServerCommandLine } from "./ServerCommandLine";
import type { ServerProcessReplacer } from "../platform/ServerUpdateService";
import { canExecServerUpdate } from "../utils/ServerUpdateExecveCheck";
import { packageRootOfEntry } from "../utils/ServerUpdatePreflight";
import { removeStaleServerUpdateStaging } from "../utils/ServerUpdateStaging";
import { takeReplacedHostInstanceId } from "../utils/LockSafetyPrimitives";
import { CTRLYOKE_VERSION } from "../utils/BuildConfig";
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

/** Facts about this server that change what the remote-access line says. */
export interface RemoteAccessLineContext {
  /** Whether the server speaks HTTPS, so the activation page takes a license. */
  https: boolean;
  /** Why a license this machine had activated may not have been kept. */
  licenseStorageProblem?: string;
}

/** The line `ctrlyoke server` prints when other devices get the activation page. */
export function formatRemoteAccessBlocked(
  context: RemoteAccessLineContext
): string {
  const line = context.https
    ? LICENSE_UI.SERVER_REMOTE_ACCESS_BLOCKED
    : LICENSE_UI.SERVER_REMOTE_ACCESS_BLOCKED_HTTP;
  return context.licenseStorageProblem
    ? `${context.licenseStorageProblem} ${line}`
    : line;
}

/** The startup line for a remote-access status, or undefined for none. */
export function formatRemoteAccessStatus(
  status: RemoteAccessStatus,
  context: RemoteAccessLineContext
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
      return formatRemoteAccessBlocked(context);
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
): BeginShutdown {
  const platform = process.platform;
  const signalNames = dependencies.signalNames ?? [
    PROCESS_SIGNALS.INTERRUPT,
    PROCESS_SIGNALS.TERMINATE,
    PROCESS_SIGNALS.HANGUP,
    ...(platform === "win32" ? ([PROCESS_SIGNALS.BREAK] as const) : []),
  ];
  return installTwoStageShutdown({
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
 * Why this machine may have no usable license although one was activated, or
 * undefined when its secret storage is fine. Remote access being unavailable
 * reads as "you have no license" otherwise, which misleads someone whose
 * license was activated but could not be kept.
 */
export async function describeLicenseStorageProblem(
  secretStore: NodeSecretStore
): Promise<string | undefined> {
  try {
    await secretStore.keys();
  } catch (error) {
    return `The stored license could not be read: ${getErrorMessage(error)}`;
  }
  if (secretStore.isUsingFallback) {
    return `No Pro license is saved in ${secretStore.fileStore.filePath}, which holds this machine's secrets because it has no OS credential store. Set ${LICENSE_KEY_FILE_ENV} to activate a license at startup.`;
  }
  return undefined;
}

export const SERVER_REPLACEMENT_CHECK_FAILED =
  "The Node.js program or ctrlyoke's entry script is missing or can't be run.";

export interface ServerProcessReplacerDependencies {
  findExecve: typeof findExecve;
  canExec: typeof canExecServerUpdate;
  commandLine: typeof rebuildServerCommandLine;
  replace: typeof replaceServerProcess;
}

/**
 * How the server command replaces its own process. `server` is read only when
 * replacing, so it can be created after this.
 */
export function createServerProcessReplacer(
  server: () => {
    runtime: ReplaceableServerRuntime & { readonly hostInstanceId: string };
    shutdown: BeginShutdown;
  },
  overrides: Partial<ServerProcessReplacerDependencies> = {}
): ServerProcessReplacer {
  const dependencies: ServerProcessReplacerDependencies = {
    findExecve,
    canExec: canExecServerUpdate,
    commandLine: rebuildServerCommandLine,
    replace: replaceServerProcess,
    ...overrides,
  };
  const check = (): string | undefined =>
    dependencies.canExec() ? undefined : SERVER_REPLACEMENT_CHECK_FAILED;
  return {
    isSupported: () => dependencies.findExecve() !== undefined,
    print: (message) => console.log(message),
    check,
    replace: () => {
      const { runtime, shutdown } = server();
      const { executable, args, environment } = dependencies.commandLine({
        replacedHostInstanceId: runtime.hostInstanceId,
      });
      return dependencies.replace({
        runtime,
        shutdown,
        command: { executable, args, env: environment },
        check,
      });
    },
  };
}

/** The line a server prints after it has replaced an earlier process. */
export function formatRestartedVersionLine(version: string): string {
  return `ctrlyoke restarted and is now running version ${version}.`;
}

/**
 * Removes what updating left beside an npm install, the replaced server's old
 * package included. Runs in the background and never rejects.
 */
export function removeUpdateLeftovers(
  replacedHostInstanceId: string,
  packageRoot: string = packageRootOfEntry(process.argv[1] ?? "")
): Promise<void> {
  const globalRoot = path.dirname(packageRoot);
  // Only an installed package has staging folders beside it.
  return path.basename(globalRoot) === PATH_CONSTANTS.NODE_MODULES_DIR
    ? removeStaleServerUpdateStaging(globalRoot, { replacedHostInstanceId })
    : Promise.resolve();
}

async function serverCommand(options: ServerOptions): Promise<void> {
  // Before anything can start a process that would inherit it.
  const replacedHostInstanceId = takeReplacedHostInstanceId();
  // Taken first, before anything can spawn a process that would inherit it.
  const environmentLicense = await takeEnvironmentLicenseKey();
  const cwd = path.resolve(options.cwd ?? process.cwd());
  configService.setUserBackend(createUserConfigBackend());
  configService.setWorkspaceBackend(createWorkspaceConfigBackend(cwd));
  await ensureServerWorkspaceSettingsDecided(cwd, createCliTrustIo());
  const initial = resolveServerSettings(options, cwd);
  // A flag only picks a starting value. Changing that setting in the
  // dashboard releases the flag, so a restart from the dashboard applies the
  // saved setting for the rest of this process.
  configService.setCliOverlay({
    diagnostics: { verboseLogging: initial.verbose },
  });
  configService.seedCliOverlayValues(serverFlagValues(options));

  const warn = (message: string): void => console.warn(message);
  const secretStore = createNodeSecretStore({ warn });
  if (environmentLicense) {
    const service = createNodeLicenseService(secretStore);
    try {
      await provisionEnvironmentLicense(service, environmentLicense, warn);
    } finally {
      service.dispose();
    }
  }
  await ensureServerCertificate();

  // The startup banner reports remote access. The first gated request after
  // startup prints the blocked line, unless the banner already said it; a
  // trial that ends while the server runs is reported that way.
  let bannerStatus: RemoteAccessStatus | undefined;
  let lineContext: RemoteAccessLineContext = { https: initial.https };
  const printBanner = async (
    runtime: NodeHostedServerRuntime
  ): Promise<void> => {
    const settings = configService.getAll().server;
    const lanIps = runtime.server.getAvailableIps();
    const allInterfaces = runtime.server.isBoundToAllInterfaces();
    const status = await resolveRemoteAccessStatus(
      runtime.services.licenseService,
      settings.bindAddress
    ).catch((): RemoteAccessStatus => ({
      kind: REMOTE_ACCESS_STATUSES.BLOCKED,
    }));
    lineContext = {
      https: runtime.url.startsWith("https:"),
      ...(status.kind === REMOTE_ACCESS_STATUSES.BLOCKED
        ? {
            licenseStorageProblem:
              await describeLicenseStorageProblem(secretStore),
          }
        : {}),
    };
    // The public hostname applies only when the server listens on all
    // interfaces. It is a Pro feature, so it is listed only with remote access.
    const publicUrl =
      status.kind === REMOTE_ACCESS_STATUSES.BLOCKED
        ? null
        : resolvePublicHostnameUrl(
            runtime.url,
            normalizePublicHostname(settings.publicHostname),
            allInterfaces
          );
    const qr = await QRCode.toString(publicUrl ?? runtime.url, {
      type: "terminal",
      small: true,
    });
    const remoteAccessNotice = formatRemoteAccessStatus(status, lineContext);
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
    bannerStatus = status;
  };
  let shutdown: BeginShutdown;
  const runtime: NodeHostedServerRuntime = await createNodeHostedServer({
    cwd,
    mode: EXECUTION_MODES.HEADLESS,
    secretStore,
    regenerateToken: options.regenerateToken,
    strictPort: options.strictPort,
    onRemoteAccessBlocked: () => {
      if (
        bannerStatus &&
        bannerStatus.kind !== REMOTE_ACCESS_STATUSES.BLOCKED
      ) {
        warn(formatRemoteAccessBlocked(lineContext));
      }
    },
    beforeRestart: ensureServerCertificate,
    processReplacer: createServerProcessReplacer(() => ({
      runtime,
      shutdown,
    })),
    onRestarted: (restarted) => {
      console.log(SERVER_RESTARTED_LINE);
      void printBanner(restarted);
    },
    // The failure itself reaches the terminal as user feedback.
    onRestartFailed: (restored) => {
      void printBanner(restored);
    },
  });
  shutdown = installServerShutdown(runtime, {
    countRunningWorkflows: () => runtime.orchestrator.countRunningWorkflows(),
  });
  await printBanner(runtime);
  if (replacedHostInstanceId) {
    console.log(formatRestartedVersionLine(CTRLYOKE_VERSION));
    void removeUpdateLeftovers(replacedHostInstanceId);
  }
  if (options.open) {
    await openUrl(runtime.url);
  }
}

export const SERVER_RESTARTED_LINE =
  "Server restarted with the saved settings.";

/**
 * The server settings passed as flags, keyed by setting path. Only flags
 * actually passed are listed, so an unset flag never hides a saved setting.
 */
export function serverFlagValues(
  options: ServerOptions
): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  if (options.port !== undefined)
    values[SETTING_PATHS.SERVER_PORT] = options.port;
  if (options.bind !== undefined)
    values[SETTING_PATHS.SERVER_BIND_ADDRESS] = options.bind;
  if (options.https !== undefined)
    values[SETTING_PATHS.SERVER_TLS_ENABLED] = options.https;
  if (options.cert !== undefined)
    values[SETTING_PATHS.SERVER_TLS_CERT_PATH] = options.cert;
  if (options.key !== undefined)
    values[SETTING_PATHS.SERVER_TLS_KEY_PATH] = options.key;
  if (options.theme !== undefined)
    values[SETTING_PATHS.SERVER_THEME] = options.theme;
  return values;
}

/**
 * With HTTPS on but no certificate set, generates one and uses it while the
 * process runs. Generating needs no license: it leaves an unused trial unused
 * (LICENSE 2.5 §2(d)), and without Pro or a trial it encrypts the license
 * activation page, which is free (§2(e)).
 */
async function ensureServerCertificate(): Promise<void> {
  const server = configService.getAll().server;
  if (!server.tls.enabled || (server.tls.certPath && server.tls.keyPath))
    return;
  const generated = await new ServerCertificateService().generate(
    path.join(ctrlyokeStateHome(), "certs"),
    server.bindAddress,
    normalizePublicHostname(server.publicHostname)
  );
  configService.seedCliOverlayValues({
    [SETTING_PATHS.SERVER_TLS_CERT_PATH]: generated.certPath,
    [SETTING_PATHS.SERVER_TLS_KEY_PATH]: generated.keyPath,
  });
}

export function registerServerCommand(program: Command): void {
  registerDefinition(program, { server: serverCommand });
}
