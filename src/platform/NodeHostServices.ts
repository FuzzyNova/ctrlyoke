import * as path from "node:path";
import { randomUUID } from "node:crypto";
import type { ExecutionMode } from "../types/DashboardConstants";
import {
  HOST_KINDS,
  INTERACTIVE_TERMINAL_MODES,
  MESSAGE_TYPES,
  RUN_CANCEL_CAUSES,
  RUNNER_IDS,
  USER_FEEDBACK_SEVERITY,
  WORKSPACE_FILE_CHANGE_KINDS,
} from "../types/DashboardConstants";
import type { HostedServerControl } from "../core/HostPorts";
import { notifyUserFeedback } from "../core/UserFeedbackSink";
import { getErrorMessage } from "../utils/ErrorUtils";
import {
  NodePlatformAdapter,
  type ResolvedCliConfig,
} from "./NodePlatformAdapter";
import { NodeFileWatcherFactory } from "./NodeFileWatcher";
import { FileKeyValueStore } from "./FileKeyValueStore";
import { NodeDashboardHostActions } from "./NodeDashboardHostActions";
import { createNodeSecretStore } from "./NodeSecretStore";
import type { SecretStore } from "./SecretStore";
import { ConsoleUserFeedbackSink } from "./ConsoleUserFeedbackSink";
import { CompositeUserFeedbackSink } from "../core/CompositeUserFeedbackSink";
import { HostedWebSocketUserFeedbackSink } from "../server/HostedWebSocketUserFeedbackSink";
import { resolveServerToken, ServerTokenStore } from "./ServerTokenStore";
import type { LicenseService } from "../license/LicenseService";
import { createNodeLicenseService } from "../license/CliTrialState";
import { CompletionCore } from "../completions/CompletionCore";
import {
  WorkspaceFileIndex,
  type WorkspaceFileChange,
} from "../completions/WorkspaceFileIndex";
import { RegexSymbolIndex } from "../completions/RegexSymbolIndex";
import { LspSymbolIndex } from "../completions/LspSymbolIndex";
import { FallbackSymbolIndex } from "../completions/FallbackSymbolIndex";
import type { EditorContextSource } from "../completions/EditorContextSource";
import {
  cacheSourceFiles,
  getSourceFiles,
} from "../utils/CompletionFileDiscovery";
import { getGitTrackedFiles } from "../utils/GitUtils";
import { Log } from "../utils/Log";
import { secretRedactionService } from "../utils/SecretRedactionService";
import { configService } from "../config/CtrlYokeConfigService";
import { initializeRunHistoryLocation } from "../utils/RunHistoryStoragePolicy";
import { ProjectStateRegistry } from "../utils/ProjectStateRegistry";
import { getFrozenRunHistoryLocation } from "../utils/RunHistoryStoragePolicy";
import { DashboardBroadcastHub } from "../ui/DashboardBroadcastHub";
import { DashboardApplication } from "../ui/DashboardApplication";
import { TemplateManager } from "../core/TemplateManager";
import { WorkflowOrchestrator } from "../core/WorkflowOrchestrator";
import { WorkspaceInitializer } from "../core/orchestration/WorkspaceInitializer";
import {
  createPtyDimensionsPersistence,
  initPtyProcessManager,
} from "../core/harness/PtyProcessManager";
import {
  CtrlYokeHostedServer,
  type HostedServerOptions,
} from "../server/CtrlYokeHostedServer";
import {
  buildServerRestartAnnouncement,
  createHostedServerOptions,
} from "../server/HostedServerOptionsFactory";
import { LanguageIntelligenceHost } from "../server/lsp/LanguageIntelligenceHost";
import { ManagedLanguageServerBackend } from "../server/lsp/ManagedLanguageServerBackend";
import { createLanguageServerSettingsReaders } from "../server/lsp/LanguageServerSettingsAccess";
import { ctrlyokeStateHome } from "../utils/ProjectStatePaths";
import { LANGUAGE_SERVER_CATALOG } from "../server/lsp/LanguageServerCatalog";
import { setRuntimeMode } from "../utils/RuntimeMode";
import {
  assertNewWorkAllowed,
  ServerUpdateRunningError,
} from "../utils/ProcessReplacementGate";
import { initializeModelRegistry } from "../utils/ModelRegistry";
import { IS_DEV_MODE } from "../utils/BuildConfig";
import {
  ServerUpdateService,
  type ServerProcessReplacer,
  type ServerUpdateServiceOptions,
} from "./ServerUpdateService";
import { CLI_DISTRIBUTIONS, getCliDistribution } from "../utils/CliAboutInfo";
import {
  HostedUpdateCheck,
  type HostedUpdateCheckOptions,
} from "./HostedUpdateCheck";

export interface NodeHostServices {
  cwd: string;
  hub: DashboardBroadcastHub;
  setDashboardHub(hub: DashboardBroadcastHub): void;
  platform: NodePlatformAdapter;
  fileWatcherFactory: NodeFileWatcherFactory;
  workspaceState: FileKeyValueStore;
  userFeedbackSink: CompositeUserFeedbackSink;
  dashboardHostActions: NodeDashboardHostActions;
  secretStore: SecretStore;
  tokenStore: ServerTokenStore;
  licenseService: LicenseService;
  completionCore: CompletionCore;
  regexSymbolIndex: RegexSymbolIndex;
  getSourceFiles(): Promise<string[]>;
  startCompletionIndexBuild(): void;
  disposableRegistry: {
    add(disposable: { dispose(): void }): void;
    dispose(): void;
  };
  dispose(): void;
}

/** Construct the Node equivalents of the host-owned services used by the dashboard. */
async function createNodeHostServices(options: {
  cwd: string;
  mode: ExecutionMode;
  /** Shared with the caller's pre-start license check; built here otherwise. */
  secretStore?: SecretStore;
}): Promise<NodeHostServices> {
  const cwd = path.resolve(options.cwd);
  if (!isRunHistoryInitialized()) {
    initializeRunHistoryLocation(
      configService.get("storage").runHistoryLocation
    );
  }
  await new ProjectStateRegistry().initialize(cwd);
  const disposables: Array<{ dispose(): void }> = [];
  const disposableRegistry = {
    add: (disposable: { dispose(): void }) => disposables.push(disposable),
    dispose: () => {
      for (const disposable of disposables.splice(0)) disposable.dispose();
    },
  };
  const secretStore = options.secretStore ?? createNodeSecretStore();
  const config: ResolvedCliConfig = {
    cwd,
    verbose: configService.get("diagnostics").verboseLogging,
    quiet: false,
    json: false,
    vars: {},
    cliExecutionMode: options.mode,
    interactiveTerminal: INTERACTIVE_TERMINAL_MODES.EMBEDDED_PTY,
  };
  const platform = new NodePlatformAdapter(config, secretStore);
  const licenseService = createNodeLicenseService(secretStore);
  disposables.push(licenseService);
  void licenseService.refresh();
  // Starting the server is an explicit choice to use ctrlyoke here, so it
  // initializes without the dashboard's "Initialize ctrlyoke here?" prompt.
  await WorkspaceInitializer.initializeForCli(cwd, config.verbose);

  let hub = new DashboardBroadcastHub();
  const userFeedbackSink = new CompositeUserFeedbackSink([
    new ConsoleUserFeedbackSink(),
    new HostedWebSocketUserFeedbackSink((message) => hub.postMessage(message)),
  ]);
  const respectGitignore =
    configService.get("ui").respectGitignoreForCompletions;
  const workspaceFileIndex = new WorkspaceFileIndex(
    [{ path: cwd, name: path.basename(cwd) }],
    respectGitignore,
    undefined,
    { userFeedbackSink }
  );
  disposableRegistry.add(workspaceFileIndex);
  const fileWatcherFactory = new NodeFileWatcherFactory();
  const completionWatcher = fileWatcherFactory.create(cwd, "**/*");
  disposableRegistry.add(completionWatcher);
  const addCompletionChange =
    (kind: WorkspaceFileChange["kind"]) =>
    (filePath: string): void => {
      const relative = path.relative(cwd, filePath).split(path.sep).join("/");
      if (!relative || relative === "." || relative.startsWith("../")) return;
      void workspaceFileIndex.applyChanges([
        { root: cwd, path: relative, kind },
      ]);
    };
  disposableRegistry.add(
    completionWatcher.onDidCreate(
      addCompletionChange(WORKSPACE_FILE_CHANGE_KINDS.CREATE)
    )
  );
  disposableRegistry.add(
    completionWatcher.onDidChange(
      addCompletionChange(WORKSPACE_FILE_CHANGE_KINDS.CHANGE)
    )
  );
  disposableRegistry.add(
    completionWatcher.onDidDelete(
      addCompletionChange(WORKSPACE_FILE_CHANGE_KINDS.DELETE)
    )
  );
  const getSourceFilesForSymbols = cacheSourceFiles(() => getSourceFiles(cwd));
  const editorContext: EditorContextSource = {
    getSelections: () => [],
    getVisibleOutputChannels: () => [],
  };
  const regexSymbolIndex = new RegexSymbolIndex(cwd, getSourceFilesForSymbols);
  const completionCore = new CompletionCore({
    isMultiRoot: () => false,
    files: workspaceFileIndex,
    symbols: regexSymbolIndex,
    editorContext,
  });
  let previousRespectGitignore = respectGitignore;
  disposables.push({
    dispose: configService.subscribe(() => {
      const nextRespectGitignore =
        configService.get("ui").respectGitignoreForCompletions;
      if (nextRespectGitignore === previousRespectGitignore) return;
      previousRespectGitignore = nextRespectGitignore;
      void workspaceFileIndex.build({ respectGitignore: nextRespectGitignore });
    }),
  });

  return {
    cwd,
    hub,
    setDashboardHub: (nextHub) => {
      hub = nextHub;
    },
    platform,
    fileWatcherFactory,
    workspaceState: new FileKeyValueStore(cwd),
    userFeedbackSink,
    dashboardHostActions: new NodeDashboardHostActions(),
    secretStore,
    tokenStore: new ServerTokenStore(secretStore, cwd),
    licenseService,
    completionCore,
    regexSymbolIndex,
    getSourceFiles: getSourceFilesForSymbols,
    startCompletionIndexBuild: () => {
      void workspaceFileIndex.build();
    },
    disposableRegistry,
    dispose: () => disposableRegistry.dispose(),
  };
}

function isRunHistoryInitialized(): boolean {
  try {
    getFrozenRunHistoryLocation();
    return true;
  } catch {
    return false;
  }
}

export interface NodeHostedServerRuntime {
  readonly services: NodeHostServices;
  readonly orchestrator: WorkflowOrchestrator;
  /** This server's identity in the run locks it holds. */
  readonly hostInstanceId: string;
  /** Updates and restarts the server; only an npm install has it. */
  readonly serverUpdate?: ServerUpdateService;
  readonly dashboardApplication: DashboardApplication;
  /** The running server; a restart replaces it. */
  readonly server: CtrlYokeHostedServer;
  readonly url: string;
  /** Restarts the server with the saved settings, as the dashboard does. */
  restart(): Promise<void>;
  dispose(): Promise<void>;
  // For replacing the process (`ServerProcessReplacement`), where `dispose()`
  // may be stuck halfway: each works on its own and may be repeated.
  /** Stops the server listening. */
  closeServer(): void;
  /** Kills every terminal's processes. */
  killTerminals(): void;
  /** False if a terminal process has not exited within `timeoutMs`. */
  waitForTerminalExits(timeoutMs: number): Promise<boolean>;
  /** Closes the descriptors of terminals that never reported an exit. */
  closeTerminalDescriptors(): void;
}

const SLOW_STARTUP_PHASE_MS = 3_000;

/**
 * Logs how long one startup phase took and returns the next phase's start.
 * Startup is ~1s idle but has taken over 60s under heavy machine load; these
 * lines show which phase absorbed the time.
 */
function logStartupPhase(phase: string, startedAt: number): number {
  const now = Date.now();
  const message = `[NodeHostServices] startup phase "${phase}" took ${now - startedAt}ms`;
  if (now - startedAt >= SLOW_STARTUP_PHASE_MS) {
    Log.warn(message);
  } else {
    Log.debug(message);
  }
  return now;
}

/** Compose and start the complete dashboard server in a plain Node process. */
export async function createNodeHostedServer(options: {
  cwd: string;
  mode: ExecutionMode;
  secretStore?: SecretStore;
  regenerateToken?: boolean;
  strictPort?: boolean;
  /**
   * Replaces the default "remote access is a Pro feature" notification, so
   * `ctrlyoke server` can report it in its own startup output instead.
   */
  onRemoteAccessBlocked?: () => void;
  /** Replaces parts of the update check (tests only). */
  updateCheckOverrides?: Partial<HostedUpdateCheckOptions>;
  /** How to replace this process; without it the server can't update itself. */
  processReplacer?: ServerProcessReplacer;
  /** Replaces parts of the server update (tests only). */
  serverUpdateOverrides?: Partial<ServerUpdateServiceOptions>;
  /** Runs before a restart reads the saved settings, e.g. to make a certificate. */
  beforeRestart?: () => Promise<void>;
  /** After a restart, with the runtime's new `server` and `url`. */
  onRestarted?: (runtime: NodeHostedServerRuntime) => void;
  /** After a failed restart brought the previous settings back up. */
  onRestartFailed?: (runtime: NodeHostedServerRuntime) => void;
}): Promise<NodeHostedServerRuntime> {
  let phaseStartedAt = Date.now();
  const services = await createNodeHostServices(options);
  phaseStartedAt = logStartupPhase("host services", phaseStartedAt);
  const { cwd } = services;
  setRuntimeMode(RUNNER_IDS.SERVER);
  let hub = services.hub;
  let server: CtrlYokeHostedServer | undefined;
  // Filled in once the server exists; the dashboard reaches it through this.
  const serverControl: HostedServerControl = {};
  const actions = services.dashboardHostActions;
  const namedRoots = [{ name: path.basename(cwd), fsPath: cwd }];
  const postMessage = (_message: unknown): void => undefined;
  const interactionPostMessage = (message: unknown): void =>
    hub.postMessage(message);
  const templateManager = new TemplateManager(
    services.platform.getExtensionPath(),
    () => cwd,
    services.platform,
    (scope) => configService.getScoped("templates", scope)?.variableDefaults
  );
  // One per process: a restart replaces only the server object.
  const updateCheckOptions: HostedUpdateCheckOptions = {
    packageRoot: services.platform.getExtensionPath(),
    isDevBuild: IS_DEV_MODE,
    postMessage: (message) => hub.postMessage(message),
    ...options.updateCheckOverrides,
  };
  // npm can't update the CLI inside the VS Code extension or a source checkout.
  const updateCheck =
    getCliDistribution(updateCheckOptions.packageRoot) === CLI_DISTRIBUTIONS.NPM
      ? new HostedUpdateCheck(updateCheckOptions)
      : undefined;
  if (updateCheck) services.disposableRegistry.add(updateCheck);
  const hostInstanceId = randomUUID();
  const serverUpdate =
    updateCheck && options.processReplacer
      ? new ServerUpdateService({
          updateCheck,
          replacer: options.processReplacer,
          packageRoot: updateCheckOptions.packageRoot,
          hostInstanceId,
          isDevBuild: updateCheckOptions.isDevBuild,
          countRunningWorkflows: () => orchestrator.countRunningWorkflows(),
          prepareRestart: (version) => prepareUpdateRestart(version),
          ...options.serverUpdateOverrides,
        })
      : undefined;
  if (serverUpdate) services.disposableRegistry.add(serverUpdate);
  const dashboardApplication = new DashboardApplication({
    updateCheck,
    serverUpdate,
    templateManager,
    postMessage,
    isPanelReady: () => false,
    interactionPostMessage,
    isInteractionClientReady: () => server?.hasConnectedClients() === true,
    resolveImageWebviewUri: () => undefined,
    getServerUrl: () => server?.getServerUrl(),
    getAvailableIps: () => server?.getAvailableIps() ?? [],
    getPortFallback: () => server?.getPortFallbackInfo() ?? undefined,
    getServerRunningInfo: () => server?.getRunningInfo(),
    serverControl,
    keyValueStore: services.workspaceState,
    secretStore: services.secretStore,
    getWorkspaceRoot: () => cwd,
    getNamedRoots: () => namedRoots,
    getTrustedRoots: () => [cwd],
    actions,
    licenseService: services.licenseService,
    hostDependencies: {
      fileWatcherFactory: services.fileWatcherFactory,
      completionCore: services.completionCore,
      getExtensionPath: () => services.platform.getExtensionPath(),
    },
    onPanelReady: () => false,
    handleClearWorkflow: async () => undefined,
    updateWorkflowName: () => undefined,
    getDevStatus: async () => undefined,
    notifyActiveWorkflowChanged: () => undefined,
  });
  // The server's NodePlatformAdapter selects the embedded-PTY terminal mode, so
  // interactive steps need this manager exactly as they do in VS Code.
  const ptyManager = initPtyProcessManager(
    (message) => hub.postMessage(message),
    createPtyDimensionsPersistence(services.workspaceState)
  );
  services.disposableRegistry.add(ptyManager);
  let orchestrator!: WorkflowOrchestrator;
  orchestrator = new WorkflowOrchestrator({
    platform: services.platform,
    dashboardHostActions: actions,
    workspaceFolderPathResolver: () => cwd,
    dashboardProvider: dashboardApplication,
    userFeedbackSink: services.userFeedbackSink,
    runnerHostIdentity: {
      runner: RUNNER_IDS.SERVER,
      hostInstanceId,
      pid: process.pid,
    },
    fileWatcherFactory: services.fileWatcherFactory,
    disposableRegistry: services.disposableRegistry,
    workspaceState: services.workspaceState,
    isWorkspaceTrusted: () => true,
    userInteractionPort: dashboardApplication.interactionPort,
  });
  hub = orchestrator.getDashboardBroadcastHub();
  services.setDashboardHub(hub);
  orchestrator.routePtyMessagesToDashboard();
  dashboardApplication.setWorkflowOrchestrator(orchestrator);
  dashboardApplication.setHub(hub);
  orchestrator.getDashboardBroadcastHub().addClient(dashboardApplication);
  dashboardApplication.start();
  // Discover the dynamic model lists (Copilot, OpenCode, Qwen, Antigravity)
  // after start() subscribes to onModelsLoaded, so connected tabs get the
  // refreshed dropdowns when discovery finishes.
  initializeModelRegistry().catch((error: unknown) => {
    Log.warn(
      `[NodeHostServices] Model registry initialization failed: ${String(error)}`
    );
  });
  // There is no VS Code panel to send the READY that starts the startup
  // auto-load, and browser tabs only get STARTUP_COMPLETE once it settles.
  // Browser tabs are this host's only dashboard, so it is ready immediately.
  void orchestrator.setDashboardReady();
  void orchestrator.initialize().catch((error: unknown) => {
    Log.error(
      `[NodeHostServices] Orchestrator initialization failed: ${String(error)}`
    );
  });

  phaseStartedAt = logStartupPhase("orchestrator composition", phaseStartedAt);
  // Read once: a restart must keep using a token pinned by the environment.
  const configuredToken = process.env.CTRLYOKE_SERVER_TOKEN;
  let token = await resolveServerToken(
    services.tokenStore,
    configuredToken,
    options.regenerateToken
  );
  phaseStartedAt = logStartupPhase("server token", phaseStartedAt);
  // Exempt the connection token from heuristic redaction while the server is
  // up, as the VS Code host does, so dashboard URLs and QR codes stay intact.
  let unprotectToken = secretRedactionService.protectValue(token);
  const languageServerSettings =
    createLanguageServerSettingsReaders(configService);
  // A hosted server disposes its language intelligence host with it, so each
  // server, including one started by a restart, gets a new one.
  const createLanguageIntelligence = (): LanguageIntelligenceHost => {
    const host = new LanguageIntelligenceHost({
      backend: new ManagedLanguageServerBackend({
        workspaceRoot: cwd,
        ...languageServerSettings,
        // Approval hashes are machine/user trust decisions, never workspace data.
        approvalStore: new FileKeyValueStore(ctrlyokeStateHome()),
        interactionPort: dashboardApplication.interactionPort,
        isWorkspaceTrusted: () => orchestrator.isWorkspaceTrusted(),
      }),
      workspaceRoot: cwd,
      namedWorkspaceRoots: namedRoots,
      isWorkspaceTrusted: () => true,
    });
    const lspSymbolIndex = new LspSymbolIndex(
      cwd,
      services.getSourceFiles,
      host
    );
    services.completionCore.setSymbolIndex(
      new FallbackSymbolIndex(
        lspSymbolIndex,
        services.regexSymbolIndex,
        (symbol) => lspSymbolIndex.shouldUseRegexFallback(symbol)
      )
    );
    dashboardApplication.setLanguageIntelligenceHost(host);
    return host;
  };
  const startDetectedLanguageServers = async (
    host: LanguageIntelligenceHost
  ): Promise<void> => {
    if (!configService.get("languageServers").startOnLaunch) return;
    const files = await getGitTrackedFiles(cwd).catch(() => []);
    const extensions = new Set(
      files.map((file) => path.extname(file).slice(1).toLowerCase())
    );
    const detectedLanguages = [
      ...new Set(
        LANGUAGE_SERVER_CATALOG.filter((entry) =>
          entry.extensions.some((extension) =>
            extensions.has(extension.toLowerCase())
          )
        ).flatMap((entry) => entry.languages)
      ),
    ];
    void host.startLanguages(detectedLanguages).catch((error: unknown) => {
      Log.warn(
        "[NodeHostServices] Could not start detected language servers:",
        error
      );
    });
  };
  /** Builds a server from the saved settings as they are now. */
  const buildServerOptions = (serverToken: string): HostedServerOptions =>
    createHostedServerOptions({
      hub: orchestrator.getDashboardBroadcastHub(),
      endpoint: dashboardApplication,
      getOrchestrator: () => orchestrator,
      workspaceRoot: cwd,
      namedWorkspaceRoots: namedRoots,
      token: serverToken,
      licenseService: services.licenseService,
      getUserFeedbackSink: () => orchestrator.getUserFeedbackSink(),
      hostKind: HOST_KINDS.STANDALONE,
      fileWatcherFactory: services.fileWatcherFactory,
      strictPort: options.strictPort,
      onRemoteAccessBlocked: options.onRemoteAccessBlocked,
    });
  /** Starts a server; on failure it is disposed and the error rethrown. */
  const startServer = async (
    serverOptions: HostedServerOptions
  ): Promise<{
    server: CtrlYokeHostedServer;
    url: string;
    languageIntelligenceHost: LanguageIntelligenceHost;
  }> => {
    const languageIntelligenceHost = createLanguageIntelligence();
    let started: CtrlYokeHostedServer | undefined;
    try {
      started = new CtrlYokeHostedServer({
        ...serverOptions,
        languageIntelligenceHost,
      });
      const url = await started.listen();
      if (!url) throw new Error("The hosted server did not start.");
      return { server: started, url, languageIntelligenceHost };
    } catch (error) {
      if (started) started.dispose();
      else void languageIntelligenceHost.dispose().catch(() => undefined);
      throw error;
    }
  };

  let serverOptions = buildServerOptions(token);
  let runningUrl: string;
  try {
    const started = await startServer(serverOptions);
    logStartupPhase("listen", phaseStartedAt);
    await startDetectedLanguageServers(started.languageIntelligenceHost);
    server = started.server;
    runningUrl = started.url;
    updateCheck?.start();
    const completionBuildTimer = setTimeout(
      () => services.startCompletionIndexBuild(),
      2000
    );
    services.disposableRegistry.add({
      dispose: () => clearTimeout(completionBuildTimer),
    });
  } catch (error) {
    unprotectToken();
    dashboardApplication.dispose();
    orchestrator.dispose();
    services.dispose();
    throw error;
  }

  /**
   * Stops the server and starts it with the saved settings and token. If the
   * new server can't start, the previous settings are started again, so a
   * headless machine is never left with no server to reach.
   */
  let restarting: Promise<void> | undefined;
  /** Readies what a restart reads and returns what it tells the browsers. */
  const prepareRestartAnnouncement = async (current: CtrlYokeHostedServer) => {
    await options.beforeRestart?.();
    const nextToken = await resolveServerToken(
      services.tokenStore,
      configuredToken
    );
    return {
      nextToken,
      announcement: buildServerRestartAnnouncement(
        !current.usesToken(nextToken)
      ),
    };
  };
  const prepareUpdateRestart = async (version: string): Promise<() => void> => {
    await restarting?.catch(() => undefined);
    const current = server;
    if (!current) throw new Error("The server isn't running.");
    const { announcement } = await prepareRestartAnnouncement(current);
    return () =>
      current.announceRestart({
        ...announcement,
        updatingToVersion: version,
      });
  };
  const restartServer = async (): Promise<void> => {
    const previous = server;
    if (!previous) return;
    const { nextToken, announcement } =
      await prepareRestartAnnouncement(previous);
    previous.announceRestart(announcement);
    previous.dispose();
    server = undefined;
    const nextOptions = buildServerOptions(nextToken);
    try {
      const started = await startServer(nextOptions);
      void startDetectedLanguageServers(started.languageIntelligenceHost);
      unprotectToken();
      unprotectToken = secretRedactionService.protectValue(nextToken);
      token = nextToken;
      serverOptions = nextOptions;
      server = started.server;
      runningUrl = started.url;
      options.onRestarted?.(runtime);
    } catch (error) {
      Log.warn(
        `[NodeHostServices] Restart failed; starting the previous settings again: ${getErrorMessage(error)}`
      );
      const restored = await startServer(serverOptions);
      void startDetectedLanguageServers(restored.languageIntelligenceHost);
      server = restored.server;
      runningUrl = restored.url;
      options.onRestartFailed?.(runtime);
      notifyUserFeedback(
        orchestrator.getUserFeedbackSink(),
        USER_FEEDBACK_SEVERITY.ERROR,
        "ctrlyoke: The server couldn't restart with the saved settings, so it started again with the previous ones. Fix the setting, then restart again.",
        getErrorMessage(error),
        error
      );
    }
  };
  serverControl.restart = async () => {
    assertNewWorkAllowed();
    if (serverUpdate?.isApplying()) throw new ServerUpdateRunningError();
    await (restarting ??= restartServer().finally(() => {
      restarting = undefined;
    }));
  };
  serverControl.regenerateToken = async () => {
    await services.tokenStore.regenerate();
    hub.postMessage({ type: MESSAGE_TYPES.SERVER_TOKEN_REGENERATED });
  };

  const runtime: NodeHostedServerRuntime = {
    services,
    orchestrator,
    hostInstanceId,
    serverUpdate,
    dashboardApplication,
    get server() {
      // Set again before a restart resolves, and on its rollback.
      return server!;
    },
    get url() {
      return runningUrl;
    },
    restart: () => serverControl.restart!(),
    closeServer: () => server?.dispose(),
    killTerminals: () => ptyManager.dispose(),
    waitForTerminalExits: (timeoutMs) =>
      ptyManager.waitForProcessExits(timeoutMs),
    closeTerminalDescriptors: () => ptyManager.closeUnexitedDescriptors(),
    dispose: async () => {
      // Nothing waiting or installing may go on to restart a stopping server.
      serverUpdate?.dispose();
      await restarting?.catch(() => undefined);
      updateCheck?.dispose();
      server?.dispose();
      dashboardApplication.dispose();
      // Concurrent, as in the extension's deactivate(): Ctrl+C every AI CLI
      // session while the workflow instances flush their durable state.
      await Promise.all([
        ptyManager.gracefulShutdownAllAiCliSessions(),
        orchestrator.shutdown(RUN_CANCEL_CAUSES.HOST_SHUTDOWN),
      ]);
      await orchestrator.disposeAsync();
      services.dispose();
      unprotectToken();
    },
  };
  return runtime;
}
