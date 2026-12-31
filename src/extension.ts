import { ensureMinFsThreadpoolSize } from "./utils/ThreadPoolBootstrap";
ensureMinFsThreadpoolSize(64);

import * as vscode from "vscode";
import * as path from "path";
import { WorkflowOrchestrator } from "./core/WorkflowOrchestrator";
import { AntigravityHarnessAdapter } from "./core/harness/antigravity/AntigravityHarnessAdapter";
import { PromptCompletionProvider } from "./completions/PromptCompletionProvider";
import { WorkflowFileCompletionProvider } from "./completions/WorkflowFileCompletionProvider";
import { getCtrlYokeFileGlobs } from "./utils/WorkflowFileKind";
import { PromptLinkProvider } from "./completions/PromptLinkProvider";
import { PromptDiagnosticsProvider } from "./completions/PromptDiagnosticsProvider";
import { PromptFileParser } from "./core/PromptFileParser";
import {
  getCompletionCore,
  initializeCompletionHelpers,
} from "./completions/CompletionHelpers";
import { ContextMenuReferenceCommands } from "./completions/ContextMenuReferenceCommands";
import { createPanelWorkflowFolders } from "./ui/PanelWorkflowFolders";
import { CtrlYokeWebviewProvider } from "./ui/CtrlYokeWebviewProvider";
import { DashboardApplication } from "./ui/DashboardApplication";
import {
  getVsCodeWorkspaceRoot,
  getVsCodeNamedWorkspaceRoots,
  getVsCodeTrustedWorkspaceRoots,
  getVsCodeRequestedExternalWorkspaceRoot,
  getVsCodeFileAccessWorkspaceRoot,
} from "./platform/VsCodeWorkspaceRoot";
import { ServerTokenStore } from "./platform/ServerTokenStore";
import { VsCodeAdapter } from "./platform/VsCodeAdapter";
import { NO_WORKSPACE_FOLDER_MESSAGE } from "./platform/PlatformAdapter";
import { VsCodeDashboardHostActions } from "./platform/VsCodeDashboardHostActions";
import {
  QUIET_SERVER_COMMAND,
  VsCodeHostedServerControl,
  type ServerCommandOptions,
} from "./platform/VsCodeHostedServerControl";
import { VsCodeKeyValueStore } from "./platform/VsCodeKeyValueStore";
import { VsCodeTerminalFontFamily } from "./platform/VsCodeTerminalFontFamily";
import { TemplateManager } from "./core/TemplateManager";
import { VsCodeFileWatcherFactory } from "./platform/VsCodeFileWatcher";
import {
  initializeVsCodeLogging,
  showLogOutputChannel,
} from "./platform/VsCodeLogOutputChannel";
import { VsCodeSecretStore } from "./platform/VsCodeSecretStore";
import { OsCredentialStore } from "./platform/OsCredentialStore";
import { FallbackSecretStore } from "./platform/FallbackSecretStore";
import type { SecretStore } from "./platform/SecretStore";
import { migrateManagedSecrets } from "./platform/ManagedSecretMigration";
import {
  CtrlYokeHostedServer,
  maskHostedServerUrlToken,
} from "./server/CtrlYokeHostedServer";
import {
  buildServerRestartAnnouncement,
  createHostedServerOptions,
} from "./server/HostedServerOptionsFactory";
import { LanguageIntelligenceHost } from "./server/lsp/LanguageIntelligenceHost";
import { ManagedLanguageServerBackend } from "./server/lsp/ManagedLanguageServerBackend";
import { createLanguageServerSettingsReaders } from "./server/lsp/LanguageServerSettingsAccess";
import {
  GIT_CHANGE_KINDS,
  HOST_KINDS,
  MESSAGE_TYPES,
  NO_UNSTAGED_CHANGES_MESSAGE,
  RUNNER_IDS,
  USER_FEEDBACK_SEVERITY,
  VSCODE_YAML_EXTENSION_ID,
  VSCODE_COMMANDS,
  VSCODE_GIT_COMMANDS,
  RUN_CANCEL_CAUSES,
  type UserFeedbackSeverity,
} from "./types/DashboardConstants";
import type { RunnerHostIdentity } from "./types/CtrlYokeTypes";
import {
  getCommitDiff,
  getDiffBetweenRefs,
  getDiffFilesBetweenRefs,
  getWorkingTreeDiff,
  getStagedDiff,
  getStashDiff,
  getStashFiles,
  listWorktrees,
  repoToplevel,
} from "./utils/GitUtils";
import { initializeModelRegistry } from "./utils/ModelRegistry";
import { TempFileManager } from "./utils/TempFileManager";
import { sweepOrphanedScopeStorage } from "./core/orchestration/ExecutionRootScope";
import { pathsEqual } from "./utils/PathCasing";
import { IS_DEV_MODE, BUILD_DATE } from "./utils/BuildConfig";
import { disposeTelemetry } from "./utils/TelemetryReporter";
import { initVsCodeTelemetry } from "./platform/VsCodeTelemetry";
import {
  reportExtensionActivationFailed,
  getErrorTypeName,
} from "./utils/TelemetryEvents";
import { Log } from "./utils/Log";
import { secretRedactionService } from "./utils/SecretRedactionService";
import { saveIfDirty } from "./platform/VsCodeDocuments";
import { queueAsSubWorkflowFromContext } from "./platform/QueueAsSubWorkflowCommand";
import { getErrorMessage } from "./utils/ErrorUtils";
import { findWorkflowFilesInWorkspace } from "./utils/WorkflowFileDiscovery";
import { WorkspaceInitializer } from "./core/orchestration/WorkspaceInitializer";
import { ConfigurationUtils, PATH_CONSTANTS } from "./utils/ConfigurationUtils";
import {
  heapSnapshotThresholdFromEnv,
  MemoryWatchdog,
} from "./utils/MemoryWatchdog";
import { EventLoopStallMonitor } from "./utils/EventLoopStallMonitor";
import {
  createPtyDimensionsPersistence,
  initPtyProcessManager,
  getPtyProcessManager,
} from "./core/harness/PtyProcessManager";
import { configService } from "./config/CtrlYokeConfigService";
import {
  ExternalRootsTrustStore,
  externalRootsTrustStore,
} from "./config/ExternalRootsTrustStore";
import {
  createUserConfigBackend,
  createWorkspaceConfigBackend,
} from "./config/FileConfigBackend";
import { NotificationManager } from "./ui/NotificationManager";
import { promptBatchApprovalForPendingRoots } from "./ui/ExternalRootsApproval";
import {
  confirmExternalFileTrustAndOpen,
  openResolvedTarget,
  type FileOpenTarget,
} from "./ui/ExternalFileTrustPrompt";
import { ScmCommitCommand } from "./scm/ScmCommitCommand";
import { CompositeUserFeedbackSink } from "./core/CompositeUserFeedbackSink";
import { notifyUserFeedback } from "./core/UserFeedbackSink";
import { VsCodeUserFeedbackSink } from "./platform/VsCodeUserFeedbackSink";
import {
  showErrorMessageFor,
  showWarningMessage,
} from "./platform/VsCodeMessages";
import { HostedWebSocketUserFeedbackSink } from "./server/HostedWebSocketUserFeedbackSink";
import {
  ProjectStateRegistry,
  getStateHomeWarning,
} from "./utils/ProjectStateRegistry";
import { ctrlyokeStateHome } from "./utils/ProjectStatePaths";
import { initializeRunHistoryLocation } from "./utils/RunHistoryStoragePolicy";
import { scheduleTrashPurge } from "./core/orchestration/HistoryTrashRepository";
import { LicenseService, LICENSE_TIERS } from "./license/LicenseService";
import { registerNativeOutputCaptureCommand } from "./ui/NativeOutputCaptureCommand";
import { StatusBarManager } from "./ui/StatusBarManager";
import {
  exposeBundledCli,
  noteExtensionInstallation,
  registerInstallCliCommand,
} from "./ui/CtrlyokeCliCommands";

import {
  WORKSPACE_SETTINGS_TRUST_PROMPT_RESULTS,
  WorkspaceSettingsTrustPrompter,
} from "./ui/WorkspaceSettingsTrustPrompt";
import { workspaceSettingsTrustStore } from "./config/WorkspaceSettingsTrustStore";

interface ScmSourceControlCommandArgument {
  rootUri?: { fsPath: string };
}

let workflowOrchestrator: WorkflowOrchestrator;
let webviewProvider: CtrlYokeWebviewProvider;
let dashboardApplication: DashboardApplication;
let licenseService: LicenseService;
// OS-credential-store-first secrets shared by every VS Code profile, the dev
// host, the CLI, and `ctrlyoke server`; set during activation.
let machineSecretStore: FallbackSecretStore;
let hostedServer: CtrlYokeHostedServer | undefined;
let memoryWatchdog: MemoryWatchdog | undefined;
let eventLoopStallMonitor: EventLoopStallMonitor | undefined;
let notificationManager: NotificationManager | undefined;
let workspaceSettingsTrustPrompter: WorkspaceSettingsTrustPrompter | undefined;
// Exempts the running server's own connection token from heuristic secret
// redaction (see secretRedactionService.protectValue) for as long as the
// server is up; cleared on stop/regenerate/deactivate.
let unprotectServerToken: (() => void) | undefined;

// Publisher/name must match package.json; walkthrough id must match contributes.walkthroughs.
const GETTING_STARTED_WALKTHROUGH_ID =
  "fuzzynova.ctrlyoke#ctrlyoke.gettingStarted";
const GETTING_STARTED_SHOWN_KEY = "ctrlyoke.gettingStartedShown";

// Re-run periodically (not just once at activation) so a long-lived VS Code
// session doesn't accumulate orphaned temp/notification files past their 24h
// age threshold for days between restarts.
const TEMP_CLEANUP_INTERVAL_MS = 6 * 60 * 60 * 1000; // 6 hours

/**
 * Sweep orphaned `.ctrlyoke/temp/` files for the primary workspace root AND
 * every git worktree of that repo. Workflows executed against a managed or
 * named worktree (see WorktreeManager) write their own notification/prompt
 * temp files under `<worktree>/.ctrlyoke/temp/` — a directory tree that is
 * never opened as its own VS Code workspace, so it would otherwise never be
 * swept, and kept/named worktrees can persist indefinitely.
 */
async function sweepOrphanedTempFiles(primaryWorkspaceRoot: string) {
  const roots = new Set<string>([primaryWorkspaceRoot]);
  try {
    const gitToplevel = await repoToplevel(primaryWorkspaceRoot);
    if (gitToplevel) {
      const worktrees = await listWorktrees(gitToplevel);
      for (const worktree of worktrees) {
        if (
          ![...roots].some((root) => pathsEqual(root, worktree.worktreePath))
        ) {
          roots.add(worktree.worktreePath);
        }
      }
    }
  } catch (err) {
    Log.trace(
      `[Extension] ctrlyoke: Worktree discovery for temp cleanup failed: ${err}`
    );
  }

  let totalCleaned = 0;
  for (const root of roots) {
    try {
      const count = await new TempFileManager(root).cleanupOrphanedFiles();
      totalCleaned += count;
    } catch (err) {
      Log.warn(`[Extension] ctrlyoke: Temp cleanup failed for ${root}: ${err}`);
    }
  }
  if (totalCleaned > 0) {
    Log.info(
      `[Extension] ctrlyoke: Cleaned up ${totalCleaned} orphaned temp file(s) across ${roots.size} root(s)`
    );
  }
}

/**
 * The periodic orphan sweep: temp files, then the coordination boards and
 * execution leases of worktrees removed outside ctrlyoke (a plain
 * `git worktree remove`), which no managed removal path ever sees.
 */
async function sweepOrphanedState(workspaceRoot: string) {
  await sweepOrphanedTempFiles(workspaceRoot);
  const removed = await sweepOrphanedScopeStorage(workspaceRoot);
  if (removed.length > 0) {
    Log.info(
      `[Extension] ctrlyoke: Removed ${removed.length} coordination/lease scope(s) left by deleted worktrees`
    );
  }
}

function openGettingStartedWalkthrough(): void {
  void vscode.commands.executeCommand(
    "workbench.action.openWalkthrough",
    GETTING_STARTED_WALKTHROUGH_ID
  );
}

export async function activate(context: vscode.ExtensionContext) {
  Log.info("[Extension] ctrlyoke: Extension activating...");
  if (IS_DEV_MODE) {
    Log.debug(`[Extension] Development mode enabled (Build: ${BUILD_DATE})`);
  }

  initVsCodeTelemetry();

  const runnerHostIdentity: RunnerHostIdentity = {
    runner: RUNNER_IDS.VSCODE,
    hostInstanceId: crypto.randomUUID(),
    pid: process.pid,
  };
  let platform: VsCodeAdapter;

  try {
    // Initialize config service with file-based backends BEFORE
    // initializeVsCodeLogging() so isDiagnosticLogsEnabled() reads the correct
    // user/workspace value when deciding whether to open the log file.
    // Window-stable: the first folder change restarts the extension host.
    // `undefined` means the window has no folder open, so there is no
    // workspace and the dashboard shows its "Open a folder" screen.
    const windowWorkspaceRoot = getVsCodeWorkspaceRoot();
    const userConfigBackend = createUserConfigBackend();
    configService.setUserBackend(userConfigBackend);
    const workspaceConfigBackend = windowWorkspaceRoot
      ? createWorkspaceConfigBackend(windowWorkspaceRoot)
      : undefined;
    if (workspaceConfigBackend) {
      configService.setWorkspaceBackend(workspaceConfigBackend);
    }
    const promptPendingExternalRoots = async (): Promise<void> => {
      const stateRoot = getVsCodeWorkspaceRoot();
      if (!vscode.workspace.isTrusted || !stateRoot) return;
      const workspaceIdentity =
        ExternalRootsTrustStore.canonicalizeRoot(stateRoot);
      const requestedStateRoot = getVsCodeRequestedExternalWorkspaceRoot();
      const configuredRoots =
        ConfigurationUtils.getTrustedExternalRootsByScope().workspace;
      const seenRoots = new Set<string>();
      const requestedRoots = [
        ...configuredRoots,
        ...(requestedStateRoot ? [requestedStateRoot] : []),
      ].filter((root) => {
        const canonical = ExternalRootsTrustStore.canonicalizeRoot(root);
        if (seenRoots.has(canonical)) return false;
        seenRoots.add(canonical);
        return true;
      });
      const pendingRoots = externalRootsTrustStore.getPendingRoots(
        workspaceIdentity,
        requestedRoots
      );
      await promptBatchApprovalForPendingRoots(
        workspaceIdentity,
        pendingRoots,
        `This workspace requests ${pendingRoots.length} external file root(s)`,
        webviewProvider.getUserInteractionPort()
      );
    };
    context.subscriptions.push(
      vscode.workspace.onDidGrantWorkspaceTrust(() => {
        if (windowWorkspaceRoot) {
          void webviewProvider
            .awaitPanelReady()
            .then(promptPendingExternalRoots)
            .catch((error) => {
              Log.warn(
                `[Extension] ctrlyoke: Workspace external-root approval failed: ${getErrorMessage(error)}`
              );
            });
        }
      })
    );

    // Initialize logging system early (creates output channel)
    initializeVsCodeLogging(context, windowWorkspaceRoot);
    // Reclaim groups left by killed Antigravity runs without delaying startup.
    void AntigravityHarnessAdapter.sweepOrphanedGlobalHooks();
    // Samples heap growth into the session log. The one-time heap snapshot is
    // opt-in (CTRLYOKE_HEAP_SNAPSHOT_MB) and only written while a session log
    // file exists (dev or verbose logging).
    memoryWatchdog = new MemoryWatchdog({
      snapshotThresholdBytes: heapSnapshotThresholdFromEnv(),
      getSnapshotDirectory: () => {
        const logFilePath = Log.getLogFilePath();
        return logFilePath ? path.dirname(logFilePath) : undefined;
      },
    });
    memoryWatchdog.start();
    eventLoopStallMonitor = new EventLoopStallMonitor();
    eventLoopStallMonitor.start();

    // Bundled CLI on PATH for integrated terminals and, before any harness
    // can spawn, for the processes the orchestrator launches.
    exposeBundledCli(context);

    // Managed secrets, license data, and server tokens share one OS-first
    // store across VS Code profiles, the CLI, and `ctrlyoke server`. VS Code's
    // per-profile secret storage is the fallback for hosts without an
    // accessible OS credential store.
    const profileSecretStore = new VsCodeSecretStore(context.secrets);
    // Dev builds started by the media capture host keep secrets out of the
    // real credential store (see ISOLATED_SECRETS_ENV).
    let devIsolatedSecretStore: SecretStore | undefined;
    if (IS_DEV_MODE) {
      const {
        isolatedSecretStoreFromEnvironment,
      } = require("./dev/IsolatedSecrets");
      devIsolatedSecretStore = isolatedSecretStoreFromEnvironment();
    }
    machineSecretStore = new FallbackSecretStore(
      devIsolatedSecretStore ?? new OsCredentialStore(),
      profileSecretStore,
      (error) =>
        Log.warn(
          `[Extension] ctrlyoke: OS credential store unavailable, falling back to VS Code secret storage: ${error.message}`
        )
    );
    platform = new VsCodeAdapter(context, machineSecretStore);
    const migrationResult = await migrateManagedSecrets(
      profileSecretStore,
      machineSecretStore,
      (key, error) =>
        Log.warn(
          `[Extension] ctrlyoke: Failed to migrate managed secret${key ? ` ${key}` : "s"}: ${getErrorMessage(error)}`
        ),
      (key) =>
        Log.warn(
          `[Extension] ctrlyoke: Conflicting managed secret ${key} has no usable lastUpdated metadata; profile value was kept.`
        )
    );
    if (migrationResult.migrated > 0) {
      Log.info(
        `[Extension] ctrlyoke: Migrated ${migrationResult.migrated} managed secret entr${migrationResult.migrated === 1 ? "y" : "ies"} to the shared credential store.`
      );
    }
    if (migrationResult.alreadyPresent > 0) {
      Log.info(
        `[Extension] ctrlyoke: Found ${migrationResult.alreadyPresent} managed secret entr${migrationResult.alreadyPresent === 1 ? "y" : "ies"} already present in the shared credential store.`
      );
    }
    if (migrationResult.conflicts > 0) {
      Log.info(
        `[Extension] ctrlyoke: Resolved ${migrationResult.conflicts} managed secret conflict${migrationResult.conflicts === 1 ? "" : "s"}.`
      );
    }
    if (migrationResult.skipped) {
      Log.info(
        "[Extension] ctrlyoke: Managed secret migration left profile storage in place because the OS credential store is unavailable."
      );
    }
    // License state is extension-host-owned so commands and the status bar
    // share one service instance and update immediately after activation.
    // The extension is its own installation for the trial (LICENSE §2(d)), so
    // its trial lives in globalState, apart from the CLI's trial file.
    licenseService = new LicenseService(machineSecretStore, {
      trialState: context.globalState,
    });
    context.subscriptions.push(licenseService);
    void licenseService.refresh();

    // Freeze storage placement before any history consumer is initialized.
    const runHistoryLocation = configService.get("storage").runHistoryLocation;
    initializeRunHistoryLocation(runHistoryLocation);
    const resolvedStateRoot = windowWorkspaceRoot;
    const gitToplevel = resolvedStateRoot
      ? await repoToplevel(resolvedStateRoot)
      : null;
    const stateHomeWarning = getStateHomeWarning(
      ctrlyokeStateHome(),
      resolvedStateRoot ? [resolvedStateRoot] : [],
      gitToplevel ? [gitToplevel] : []
    );
    if (stateHomeWarning) {
      Log.warn(`[Extension] ctrlyoke: ${stateHomeWarning}`);
    }
    if (resolvedStateRoot) {
      await new ProjectStateRegistry().initialize(
        resolvedStateRoot,
        gitToplevel ?? undefined
      );
    }

    // Initialize model registry (queries available Copilot models)
    // Run this early so models are available for IntelliSense
    initializeModelRegistry().catch((err) => {
      Log.warn(
        "[Extension] ctrlyoke: Model registry initialization failed:",
        err
      );
    });

    // Initialize workspace and clean up orphaned temp files.
    // If ctrlyoke has not yet been initialized in this workspace, defer
    // initialization until the user approves via the "Initialize ctrlyoke"
    // prompt in the dashboard.
    let pendingInitWorkspaceRoot: string | undefined;
    if (windowWorkspaceRoot) {
      const workspaceRoot = windowWorkspaceRoot;

      if (WorkspaceInitializer.isInitialized(workspaceRoot)) {
        // Already initialized — idempotently ensure scaffold is up to date
        WorkspaceInitializer.initializeIfNeeded(workspaceRoot).catch((err) => {
          Log.warn(
            "[Extension] ctrlyoke: Workspace initialization failed:",
            err
          );
        });

        // Clean up orphaned temp prompt files (from previous sessions), across
        // the primary workspace root and any git worktrees of it, and keep
        // sweeping periodically for the rest of this VS Code session.
        void sweepOrphanedState(workspaceRoot);
        const tempCleanupTimer = setInterval(() => {
          void sweepOrphanedState(workspaceRoot);
        }, TEMP_CLEANUP_INTERVAL_MS);
        context.subscriptions.push({
          dispose: () => clearInterval(tempCleanupTimer),
        });

        // Recently deleted run history expires after storage.trashRetentionDays.
        context.subscriptions.push(
          scheduleTrashPurge(workspaceRoot, () =>
            ConfigurationUtils.getTrashRetentionDays()
          )
        );
      } else {
        // Not yet initialized — remember the root so we can set the pending
        // flag on the orchestrator once it is created below.
        pendingInitWorkspaceRoot = workspaceRoot;
      }
    }

    // Register React webview provider (Phase 4 - unified provider)
    const vscodeUserFeedbackSink = new VsCodeUserFeedbackSink();
    const dashboardHostActions = new VsCodeDashboardHostActions(
      vscodeUserFeedbackSink
    );
    const fileWatcherFactory = new VsCodeFileWatcherFactory();
    const settingsFilePaths = [
      userConfigBackend.filePath,
      ...(workspaceConfigBackend ? [workspaceConfigBackend.filePath] : []),
    ];
    for (const settingsFilePath of new Set(settingsFilePaths)) {
      const settingsWatcher =
        fileWatcherFactory.createForFile(settingsFilePath);
      const notifySettingsChanged = (): void => configService.notify();
      settingsWatcher.onDidCreate(notifySettingsChanged);
      settingsWatcher.onDidChange(notifySettingsChanged);
      settingsWatcher.onDidDelete(notifySettingsChanged);
      context.subscriptions.push(settingsWatcher);
    }
    const templateManager = new TemplateManager(
      context.extensionPath,
      getVsCodeWorkspaceRoot,
      platform,
      (scope) => configService.getScoped("templates", scope)?.variableDefaults
    );
    const webviewHostDependencies = {
      actions: dashboardHostActions,
      serverControl: new VsCodeHostedServerControl(),
      getWorkspaceRoot: getVsCodeWorkspaceRoot,
      getTrustedRoots: getVsCodeTrustedWorkspaceRoots,
      fileWatcherFactory,
      completionCore: getCompletionCore(),
      getNamedRoots: () => {
        const roots = getVsCodeNamedWorkspaceRoots();
        const workspaceRoot = getVsCodeWorkspaceRoot();
        if (!workspaceRoot) return [];
        const primary = roots.find((root) => root.fsPath === workspaceRoot);
        return [
          {
            name: primary?.name ?? path.basename(workspaceRoot),
            fsPath: workspaceRoot,
          },
          ...roots.filter((root) => root.fsPath !== workspaceRoot),
        ];
      },
    };
    dashboardApplication = new DashboardApplication({
      templateManager,
      postMessage: (message) => webviewProvider.postMessage(message),
      isPanelReady: () => webviewProvider.isPanelReady(),
      resolveImageWebviewUri: (absolutePath) =>
        webviewProvider.resolveImageWebviewUri(absolutePath),
      getServerUrl: () => webviewProvider.getRunningServerUrl(),
      getAvailableIps: () => webviewProvider.getRunningServerAvailableIps(),
      getAllInterfaces: () => webviewProvider.getRunningServerAllInterfaces(),
      getPortFallback: () => webviewProvider.getRunningServerPortFallback(),
      getServerRunningInfo: () => hostedServer?.getRunningInfo(),
      keyValueStore: new VsCodeKeyValueStore(context.workspaceState),
      secretStore: platform.getSecretStore(),
      getWorkspaceRoot: webviewHostDependencies.getWorkspaceRoot,
      getNamedRoots: webviewHostDependencies.getNamedRoots,
      getTrustedRoots: getVsCodeTrustedWorkspaceRoots,
      actions: dashboardHostActions,
      serverControl: webviewHostDependencies.serverControl,
      terminalFontFamily: new VsCodeTerminalFontFamily(),
      nativeFeedbackSink: vscodeUserFeedbackSink,
      licenseService,
      hostDependencies: {
        fileWatcherFactory,
        completionCore: getCompletionCore(),
        getExtensionPath: () => platform.getExtensionPath(),
      },
      onPanelReady: (pageLoadId) =>
        webviewProvider.handlePanelReady(pageLoadId),
      handleClearWorkflow: () => webviewProvider.handleClearWorkflow(),
      updateWorkflowName: (name) => webviewProvider.updateWorkflowName(name),
      handleDevAction: (action, post) =>
        webviewProvider.handleDevAction(action, post),
      sendDevStatus: (post) => webviewProvider.sendDevStatus(post),
      handleUxSnapshot: (payload, root, post) =>
        webviewProvider.handleUxSnapshot(payload, root, post),
      getDevStatus: () => webviewProvider.getDevStatus(),
      notifyActiveWorkflowChanged: (workflowId) =>
        webviewProvider.notifyActiveWorkflowChanged(workflowId),
    });
    webviewProvider = new CtrlYokeWebviewProvider(
      context,
      dashboardApplication
    );
    dashboardApplication.start();
    context.subscriptions.push(
      vscode.window.registerWebviewViewProvider(
        "ctrlyoke.dashboard",
        webviewProvider,
        { webviewOptions: { retainContextWhenHidden: true } }
      )
    );
    Log.debug("[Extension] ctrlyoke: React webview provider registered");
    void noteExtensionInstallation(context, async () => {
      await webviewProvider.awaitPanelReady();
      return webviewProvider.getUserInteractionPort();
    });
    if (windowWorkspaceRoot) {
      void webviewProvider
        .awaitPanelReady()
        .then(promptPendingExternalRoots)
        .catch((error) => {
          Log.warn(
            `[Extension] ctrlyoke: Workspace external-root approval failed: ${getErrorMessage(error)}`
          );
        });
    }

    // Workspace settings that pick a program to run (shell, hooks, MCP
    // servers, harness flags, default scripts) are withheld until approved.
    // Ask once the dashboard can show the prompt, again when VS Code grants
    // workspace trust, and whenever a settings read meets a new value.
    const trustPrompter = new WorkspaceSettingsTrustPrompter(
      getVsCodeWorkspaceRoot,
      async () => {
        await webviewProvider.awaitPanelReady();
        return webviewProvider.getUserInteractionPort();
      },
      () => vscode.workspace.isTrusted
    );
    workspaceSettingsTrustPrompter = trustPrompter;
    const promptForWorkspaceSettingsTrust = (): void => {
      void trustPrompter
        .prompt()
        .then((result) => {
          if (result === "decided") configService.notify();
        })
        .catch((error) => {
          Log.warn(
            `[Extension] ctrlyoke: Workspace settings approval failed: ${getErrorMessage(error)}`
          );
        });
    };
    promptForWorkspaceSettingsTrust();
    context.subscriptions.push(
      vscode.workspace.onDidGrantWorkspaceTrust(
        promptForWorkspaceSettingsTrust
      ),
      {
        dispose: workspaceSettingsTrustStore.onUndecided(
          promptForWorkspaceSettingsTrust
        ),
      }
    );

    // Initialize PTY process manager (must be after webviewProvider is created).
    // The globalState-backed persistence seeds the cold-start fallback size so new
    // PTYs spawn near the real xterm width (instead of the 220-col default) even on
    // the first run after a restart — see PtyProcessManager.clientSpawnDimensions.
    const ptyManager = initPtyProcessManager(
      (msg) => webviewProvider.postMessagePublic(msg),
      createPtyDimensionsPersistence(
        new VsCodeKeyValueStore(context.globalState)
      )
    );
    context.subscriptions.push(ptyManager);
    Log.debug("[Extension] ctrlyoke: PTY process manager initialized");

    // Initialize ctrlyoke orchestrator with React webview provider
    const browserUserFeedbackSink = new HostedWebSocketUserFeedbackSink(
      (message) => hostedServer?.broadcastUserFeedback(message)
    );
    const userFeedbackSink = new CompositeUserFeedbackSink([
      vscodeUserFeedbackSink,
      browserUserFeedbackSink,
    ]);
    // The orchestrator only ever calls the StatusBarSink surface, so disposal
    // stays with the composition root that constructed the implementation.
    const statusBarSink = new StatusBarManager(context, licenseService);
    context.subscriptions.push(statusBarSink);
    workflowOrchestrator = new WorkflowOrchestrator({
      platform,
      dashboardHostActions,
      workspaceFolderPathResolver: getVsCodeWorkspaceRoot,
      dashboardProvider: dashboardApplication,
      userFeedbackSink,
      runnerHostIdentity,
      fileWatcherFactory,
      statusBarSink,
      disposableRegistry: {
        add: (disposable) => context.subscriptions.push(disposable),
      },
      workspaceState: new VsCodeKeyValueStore(context.workspaceState),
      isWorkspaceTrusted: () => vscode.workspace.isTrusted,
      userInteractionPort: webviewProvider.getUserInteractionPort(),
    });

    // Dev-only run replay for the media capture host. Must be armed before
    // any workflow instance exists (see armRunReplayFromEnvironment).
    if (IS_DEV_MODE && windowWorkspaceRoot) {
      const { armRunReplayFromEnvironment } = require("./dev/replay/RunReplay");
      armRunReplayFromEnvironment(
        workflowOrchestrator,
        platform,
        windowWorkspaceRoot
      );
    }

    // With no folder open, or ctrlyoke not yet initialized in this workspace,
    // gate startup behind the matching prompt. Must be set before initialize()
    // so the check is in place when READY arrives.
    if (!windowWorkspaceRoot) {
      workflowOrchestrator.setWorkspaceFolderRequired();
    } else if (pendingInitWorkspaceRoot) {
      workflowOrchestrator.setWorkspaceInitPending(pendingInitWorkspaceRoot);
    }

    // Set orchestrator reference in webview provider (for getting current state)
    webviewProvider.setWorkflowOrchestrator(workflowOrchestrator);
    // Give the provider the hub so config-change broadcasts reach browser tabs too
    webviewProvider.setHub(workflowOrchestrator.getDashboardBroadcastHub());

    // initPtyProcessManager only had the panel reference; now that the hub
    // exists, broadcast terminal messages to browser tabs as well.
    workflowOrchestrator.routePtyMessagesToDashboard();

    // Register notification manager as a dashboard client so it observes
    // workflow state transitions and fires VS Code toasts as configured.
    notificationManager = new NotificationManager(() => workflowOrchestrator);
    workflowOrchestrator
      .getDashboardBroadcastHub()
      .addClient(notificationManager);

    // Share OutputHistoryManager with webview provider (single instance)
    webviewProvider.setOutputHistoryManager(
      workflowOrchestrator.getOutputHistoryManager()
    );

    // Fire-and-forget: don't block activate() on initialization.
    // This lets VS Code call resolveWebviewView() immediately so the
    // dashboard renders in <1s instead of waiting ~8s for CLI checks.
    // WorkflowOrchestrator.setDashboardReady() handles the race: if READY
    // arrives before init completes, auto-load is deferred until init finishes.
    workflowOrchestrator.initialize().catch((err) => {
      void showErrorMessageFor(err, `ctrlyoke: Initialization failed: ${err}`);
    });

    // Re-capture theme vars when VS Code theme changes
    context.subscriptions.push(
      vscode.window.onDidChangeActiveColorTheme(() => {
        webviewProvider.postMessage({ type: MESSAGE_TYPES.CAPTURE_THEME_VARS });
      })
    );

    // React to runtime workspace-folder changes. The resolved `.ctrlyoke`
    // root is window-stable: the orchestrator, history, settings, and session
    // stack are all built against it at activation. The *first* folder change
    // restarts the extension host (VS Code does not fire this event in that
    // case), so this handler only ever sees non-first changes. When the
    // resolved root is unchanged (the common case — a sibling folder was
    // added/removed) we no-op; when it changed (e.g. the resolver was falling
    // back to folder [0] and [0] was removed) we offer a window reload rather
    // than hot-swapping the singleton stack mid-session.
    let resolvedWorkspaceRoot = windowWorkspaceRoot;
    context.subscriptions.push(
      vscode.workspace.onDidChangeWorkspaceFolders(() => {
        const nextRoot = getVsCodeWorkspaceRoot();
        if (nextRoot === resolvedWorkspaceRoot) {
          return;
        }
        const previousRoot = resolvedWorkspaceRoot;
        resolvedWorkspaceRoot = nextRoot;
        // The warning toast below is logged without the paths; keep them.
        Log.info(
          `[Extension] ctrlyoke: Resolved workspace root changed from "${previousRoot}" to "${nextRoot}".`
        );
        void showWarningMessage(
          "ctrlyoke: The workspace root changed. Reload the window to relocate the .ctrlyoke directory.",
          "Reload Window"
        ).then((choice) => {
          if (choice === "Reload Window") {
            vscode.commands.executeCommand("workbench.action.reloadWindow");
          }
        });
      })
    );

    // Register completion provider for prompt files (JSON, YAML, and Markdown)
    const promptCompletionProvider = new PromptCompletionProvider(() =>
      webviewProvider.getSecretRegistryService()
    );
    const promptFilePatterns = [
      ...getCtrlYokeFileGlobs().map((pattern) => ({ pattern })),
      { language: "prompt" }, // VS Code's prompt language (used by Copilot)
    ];

    // One registration for every trigger: VS Code calls each registration on
    // Ctrl+Space, so separate ones would return the same items several times.
    //   @ file references    # snippets (line ranges, selections)
    //   ~ git changes        $ prior-context references
    //   ! secret names (names only; managed values never enter the payload)
    //   / ctrlyoke /skill: and /mcp: tokens
    context.subscriptions.push(
      vscode.languages.registerCompletionItemProvider(
        promptFilePatterns,
        promptCompletionProvider,
        "@",
        "#",
        "~",
        "$",
        "!",
        "/"
      )
    );
    Log.debug(
      "[Extension] ctrlyoke: Registered completion provider for prompt files (.json, .yaml, .md, and prompt language) with @, #, ~, $, /, and ! triggers"
    );

    // Register key and value completions for ctrlyoke workflow files (YAML, JSON and
    // .prompt.md frontmatter). Space and quote re-trigger so a value list opens right
    // after `key: ` or `"key": "`; elsewhere VS Code invokes it on Ctrl+Space or typing.
    const workflowFileCompletionProvider = new WorkflowFileCompletionProvider(
      () => webviewProvider.getSecretRegistryService()
    );
    context.subscriptions.push(
      vscode.languages.registerCompletionItemProvider(
        getCtrlYokeFileGlobs().map((pattern) => ({ pattern })),
        workflowFileCompletionProvider,
        " ",
        '"'
      )
    );
    Log.debug(
      "[Extension] ctrlyoke: Registered key and value completion provider for ctrlyoke workflow files"
    );

    // Register link provider for prompt files (enables Ctrl+Click navigation)
    const promptLinkProvider = new PromptLinkProvider();
    context.subscriptions.push(
      vscode.languages.registerDocumentLinkProvider(
        promptFilePatterns,
        promptLinkProvider
      )
    );
    Log.debug(
      "[Extension] ctrlyoke: Registered link provider for prompt files"
    );

    // Prompt-text diagnostics (broken references, prior-context and condition
    // misuse) in ctrlyoke files, using the dashboard editor's rules and resolver.
    // Squiggles never show a symbol's kind, so skip that per-reference lookup.
    // Trust decisions and settings decide which roots resolve, so either
    // changing re-lints the open files.
    const workflowTextValidator = new PromptFileParser();
    context.subscriptions.push(
      new PromptDiagnosticsProvider(
        (references, documentPath) =>
          webviewProvider.validateContextReferences(references, documentPath, {
            resolveSymbolKind: false,
          }),
        {
          refreshTriggers: [
            (listener) => configService.subscribe(listener),
            (listener) => externalRootsTrustStore.subscribe(listener),
          ],
          isYamlSchemaValidationSuppressed: () =>
            vscode.extensions.getExtension(VSCODE_YAML_EXTENSION_ID) !==
            undefined,
          validateWorkflowText: (text, kind, globalMaxSteps) =>
            workflowTextValidator.validateWorkflowText(
              text,
              kind,
              globalMaxSteps
            ),
          getGlobalMaxSteps: () => ConfigurationUtils.getGlobalMaxSteps(),
          getSettingsPreCondition: () =>
            ConfigurationUtils.getDefaultPreCondition(),
        }
      )
    );

    // Initialize completion helpers with config watcher
    initializeCompletionHelpers(context);
    Log.debug(
      "[Extension] ctrlyoke: Initialized completion helpers with config watcher"
    );

    // Register commands
    registerCommands(context, runnerHostIdentity);

    // Show the Getting Started walkthrough once, on first activation after install.
    if (!context.globalState.get<boolean>(GETTING_STARTED_SHOWN_KEY)) {
      openGettingStartedWalkthrough();
      void context.globalState.update(GETTING_STARTED_SHOWN_KEY, true);
    }

    if (IS_DEV_MODE) {
      const { shouldRevealDashboard } = require("./dev/RevealDashboard");
      if (shouldRevealDashboard()) {
        void vscode.commands.executeCommand("ctrlyoke.dashboard.focus");
      }
    }

    Log.info("[Extension] ctrlyoke: Extension activated successfully!");
  } catch (error) {
    void showErrorMessageFor(error, `ctrlyoke: Activation failed: ${error}`);
    reportExtensionActivationFailed(getErrorTypeName(error));
  }
}

function registerCommands(
  context: vscode.ExtensionContext,
  runnerHostIdentity: RunnerHostIdentity
) {
  // Commands run after activation, so the orchestrator exists and its sink
  // honors the user's toast level. notifyUserFeedback logs the message.
  const reportCommandFeedback = (
    severity: UserFeedbackSeverity,
    message: string,
    error?: unknown
  ): void => {
    notifyUserFeedback(
      workflowOrchestrator.getUserFeedbackSink(),
      severity,
      message,
      undefined,
      error
    );
  };
  const reportCommandError = (message: string, error?: unknown): void =>
    reportCommandFeedback(USER_FEEDBACK_SEVERITY.ERROR, message, error);
  const reportCommandWarning = (message: string): void =>
    reportCommandFeedback(USER_FEEDBACK_SEVERITY.WARNING, message);
  const reportCommandInfo = (message: string): void =>
    reportCommandFeedback(USER_FEEDBACK_SEVERITY.INFO, message);
  const reportCommandSuccess = (message: string): void =>
    reportCommandFeedback(USER_FEEDBACK_SEVERITY.SUCCESS, message);
  const getWorkspaceRoot = () => getVsCodeWorkspaceRoot() ?? "";
  const contextMenuReferenceCommands = new ContextMenuReferenceCommands(
    webviewProvider,
    getWorkspaceRoot,
    undefined,
    async () => {
      await vscode.commands.executeCommand(VSCODE_COMMANDS.OPEN_PANEL);
      await webviewProvider.awaitPanelReady();
      return webviewProvider.getUserInteractionPort();
    },
    undefined,
    createPanelWorkflowFolders(workflowOrchestrator, webviewProvider)
  );

  const resolveOutputCaptureCommand = registerNativeOutputCaptureCommand(
    getWorkspaceRoot,
    (message) => reportCommandError(message)
  );

  context.subscriptions.push(
    workflowOrchestrator.registerActiveQueueContextKey()
  );

  // Open Panel command
  const openPanelCommand = vscode.commands.registerCommand(
    VSCODE_COMMANDS.OPEN_PANEL,
    async () => {
      await workflowOrchestrator.openPanel();
    }
  );

  // Status bar click while a run that failed this session is still unseen
  const openUnseenFailedRunCommand = vscode.commands.registerCommand(
    VSCODE_COMMANDS.OPEN_UNSEEN_FAILED_RUN,
    async () => {
      await workflowOrchestrator.openUnseenFailedRun();
    }
  );

  // Status bar click while the default harness is unavailable
  const retryHarnessDetectionCommand = vscode.commands.registerCommand(
    VSCODE_COMMANDS.RETRY_HARNESS_DETECTION,
    async () => {
      await workflowOrchestrator.retryHarnessDetection();
    }
  );

  const openSecretsSettingsCommand = vscode.commands.registerCommand(
    VSCODE_COMMANDS.OPEN_SECRETS_SETTINGS,
    async () => {
      await workflowOrchestrator.openPanel();
      webviewProvider.openGlobalSettingsTab("secrets");
    }
  );

  const reviewWorkspaceSettingsTrustCommand = vscode.commands.registerCommand(
    VSCODE_COMMANDS.REVIEW_WORKSPACE_SETTINGS_TRUST,
    async () => {
      if (!vscode.workspace.workspaceFolders?.length) {
        reportCommandInfo("Open a workspace folder to review its settings.");
        return;
      }
      if (!vscode.workspace.isTrusted) {
        reportCommandInfo(
          "Trust this workspace in VS Code first; its ctrlyoke settings are not read until then."
        );
        return;
      }
      await workflowOrchestrator.openPanel();
      const result = await workspaceSettingsTrustPrompter?.prompt({
        includeDecided: true,
      });
      if (
        result === WORKSPACE_SETTINGS_TRUST_PROMPT_RESULTS.NOTHING_TO_REVIEW
      ) {
        reportCommandInfo(
          "This workspace's settings don't choose any programs to run."
        );
      }
    }
  );

  // Show Getting Started walkthrough command (manual reopen affordance)
  const showGettingStartedCommand = vscode.commands.registerCommand(
    "ctrlyoke.showGettingStarted",
    () => {
      openGettingStartedWalkthrough();
    }
  );

  const openLicensePanel = async () => {
    await workflowOrchestrator.openPanel();
    await webviewProvider.awaitPanelReady();
    webviewProvider.openGlobalSettingsTab("license");
  };

  const activateProCommand = vscode.commands.registerCommand(
    VSCODE_COMMANDS.ACTIVATE_PRO,
    openLicensePanel
  );

  const activateOfflineProCommand = vscode.commands.registerCommand(
    VSCODE_COMMANDS.ACTIVATE_OFFLINE_PRO,
    async () => {
      // Intentionally no isPro() precheck: this command is how a Pro/
      // Enterprise customer's offline license file gets imported in the
      // first place, so gating it on isPro() would make it impossible to
      // ever use for a first-time air-gapped activation. importLicenseFile()
      // itself is the source of truth for whether the imported file grants
      // Pro (see PRO_LICENSE_PLAN.md §1.5, §1.8).
      try {
        const files = await vscode.window.showOpenDialog({
          canSelectFiles: true,
          canSelectFolders: false,
          canSelectMany: false,
          openLabel: "Import Pro License File",
          filters: {
            "ctrlyoke License": ["license", "txt", "json", "lic"],
            "All Files": ["*"],
          },
        });
        if (!files?.[0]) {
          return;
        }
        const blob = new TextDecoder().decode(
          await vscode.workspace.fs.readFile(files[0])
        );
        if (!blob) {
          return;
        }

        const entitlement = await licenseService.importLicenseFile(blob);
        if (entitlement.tier !== LICENSE_TIERS.PRO) {
          reportCommandError(
            "ctrlyoke: The offline license file could not be imported."
          );
          return;
        }
        reportCommandSuccess(
          "ctrlyoke: Offline Pro license activated successfully."
        );
      } catch (error) {
        reportCommandError(
          `ctrlyoke: Offline license activation failed — ${getErrorMessage(error)}`,
          error
        );
      }
    }
  );

  const deactivateProCommand = vscode.commands.registerCommand(
    VSCODE_COMMANDS.DEACTIVATE_PRO,
    openLicensePanel
  );

  const manageLicenseCommand = vscode.commands.registerCommand(
    VSCODE_COMMANDS.MANAGE_LICENSE,
    openLicensePanel
  );

  // Pause execution command
  const pauseCommand = vscode.commands.registerCommand(
    "ctrlyoke.pause",
    async () => {
      await workflowOrchestrator.pause();
    }
  );

  // Resume execution command
  const resumeCommand = vscode.commands.registerCommand(
    "ctrlyoke.resume",
    async () => {
      await workflowOrchestrator.resume();
    }
  );

  // Stop execution command
  const stopCommand = vscode.commands.registerCommand(
    "ctrlyoke.stop",
    async () => {
      await workflowOrchestrator.stop();
    }
  );

  // New Workflow command (opens modal in dashboard)
  const newWorkflowCommand = vscode.commands.registerCommand(
    "ctrlyoke.newWorkflow",
    async () => {
      // Focus the dashboard panel first
      await vscode.commands.executeCommand("ctrlyoke.dashboard.focus");
      // Then open the modal
      await webviewProvider.openNewWorkflowModal();
    }
  );

  // Create New Template command (opens the dashboard's inline form)
  const createNewTemplateCommand = vscode.commands.registerCommand(
    "ctrlyoke.createNewTemplate",
    async () => {
      await vscode.commands.executeCommand("ctrlyoke.dashboard.focus");
      await webviewProvider.openNewWorkflowModal({
        openCreateTemplateForm: true,
      });
    }
  );

  // Queue with ctrlyoke command (context menu) - appends prompts to end of queue
  const queueFromContextCommand = vscode.commands.registerCommand(
    "ctrlyoke.queueFromContext",
    async (uri: vscode.Uri) => {
      if (!uri) {
        reportCommandError("No file selected");
        return;
      }
      await saveIfDirty(uri.fsPath, workflowOrchestrator.getUserFeedbackSink());
      await workflowOrchestrator.appendFromFile(uri.fsPath, "end");
    }
  );

  // Append as Sub-workflow (context menu) - appends one workflow step that runs the file as a child run
  const queueAsSubWorkflowFromContextCommand = vscode.commands.registerCommand(
    "ctrlyoke.queueAsSubWorkflowFromContext",
    (uri: vscode.Uri) =>
      queueAsSubWorkflowFromContext(uri, workflowOrchestrator, (message) =>
        reportCommandError(message)
      )
  );

  // Insert Steps Next (context menu) - inserts the file's steps after the current position
  const queueNextFromContextCommand = vscode.commands.registerCommand(
    "ctrlyoke.queueNextFromContext",
    async (uri: vscode.Uri) => {
      if (!uri) {
        reportCommandError("No file selected");
        return;
      }
      await saveIfDirty(uri.fsPath, workflowOrchestrator.getUserFeedbackSink());
      await workflowOrchestrator.appendFromFile(uri.fsPath, "next");
    }
  );

  // Run with ctrlyoke command (context menu) - runs using current harness
  const runFromContextCommand = vscode.commands.registerCommand(
    "ctrlyoke.runFromContext",
    async (uri: vscode.Uri) => {
      if (!uri) {
        reportCommandError(
          "No file selected. Please right-click on a prompt file."
        );
        return;
      }

      try {
        await saveIfDirty(
          uri.fsPath,
          workflowOrchestrator.getUserFeedbackSink()
        );
        await workflowOrchestrator.executePromptFile(uri.fsPath);
      } catch (error) {
        reportCommandError(
          `Failed to execute ctrlyoke workflow: ${error}`,
          error
        );
      }
    }
  );

  // Load in ctrlyoke command (context menu) - loads without executing
  const loadFromContextCommand = vscode.commands.registerCommand(
    "ctrlyoke.loadFromContext",
    async (uri: vscode.Uri) => {
      if (!uri) {
        reportCommandError(
          "No file selected. Please right-click on a prompt file."
        );
        return;
      }

      try {
        await saveIfDirty(
          uri.fsPath,
          workflowOrchestrator.getUserFeedbackSink()
        );
        await workflowOrchestrator.loadPromptFile(uri.fsPath);
        // Open the ctrlyoke panel to show the loaded file
        await vscode.commands.executeCommand("ctrlyoke.dashboard.focus");
      } catch (error) {
        reportCommandError(
          `Failed to load ctrlyoke prompt file: ${error}`,
          error
        );
      }
    }
  );

  const pickWorkflowFile = async (
    placeHolder: string
  ): Promise<string | undefined> => {
    const workspaceRoot = getVsCodeWorkspaceRoot();
    if (!workspaceRoot) {
      reportCommandError(NO_WORKSPACE_FOLDER_MESSAGE);
      return undefined;
    }

    let promptFiles: Awaited<ReturnType<typeof findWorkflowFilesInWorkspace>>;
    try {
      promptFiles = await findWorkflowFilesInWorkspace(workspaceRoot, {
        includeGitIgnored:
          ConfigurationUtils.shouldIncludeGitIgnoredWorkflowFiles(),
      });
    } catch (error) {
      reportCommandError(
        `Failed to list workflow files: ${getErrorMessage(error)}`,
        error
      );
      return undefined;
    }

    if (promptFiles.length === 0) {
      reportCommandWarning("No prompt files found in workspace");
      return undefined;
    }

    const selected = await vscode.window.showQuickPick(
      promptFiles.map((file) => ({
        label: file.relativePath,
        filePath: file.path,
      })),
      { placeHolder }
    );

    return selected?.filePath;
  };

  // Select Prompt File command (for dashboard)
  const selectPromptFileCommand = vscode.commands.registerCommand(
    VSCODE_COMMANDS.SELECT_PROMPT_FILE,
    async () => {
      const selectedPath = await pickWorkflowFile(
        "Select a prompt file to load"
      );

      if (selectedPath) {
        await workflowOrchestrator.loadPromptFile(selectedPath);
      }
    }
  );

  // Append Prompt File command (for dashboard Append button)
  const appendFromDashboardCommand = vscode.commands.registerCommand(
    "ctrlyoke.appendFromDashboard",
    async () => {
      const selectedPath = await pickWorkflowFile(
        "Select a prompt file to append to queue"
      );

      if (selectedPath) {
        // Append to end of queue (dashboard button always uses "end" position)
        await workflowOrchestrator.appendFromFile(selectedPath, "end");
      }
    }
  );

  // Resume Session command - shows list of previous sessions from run storage
  const resumeSessionCommand = vscode.commands.registerCommand(
    "ctrlyoke.resumeSession",
    async () => {
      try {
        const sessions = await workflowOrchestrator.listResumableSessions();
        if (sessions.length === 0) {
          return;
        }

        const selected = await vscode.window.showQuickPick(sessions, {
          placeHolder: "Select a session to resume",
          matchOnDescription: true,
          matchOnDetail: true,
        });

        if (selected) {
          await workflowOrchestrator.resumeSessionFromWorkingFile(
            selected.filePath
          );
        }
      } catch (error) {
        reportCommandError(
          `Failed to resume session: ${getErrorMessage(error)}`,
          error
        );
      }
    }
  );

  // Edit Current Prompt File command (for dashboard)
  const editCurrentPromptFileCommand = vscode.commands.registerCommand(
    "ctrlyoke.editCurrentPromptFile",
    async () => {
      await workflowOrchestrator.openCurrentPromptFile();
    }
  );

  // Run command (for dashboard) - executes currently loaded file
  const runCommand = vscode.commands.registerCommand(
    "ctrlyoke.run",
    async () => {
      // Execute the currently loaded prompt file
      await workflowOrchestrator.executeLoadedPromptFile();
    }
  );

  // Show Output Panel command
  const showOutputPanelCommand = vscode.commands.registerCommand(
    VSCODE_COMMANDS.SHOW_OUTPUT_PANEL,
    () => {
      showLogOutputChannel();
    }
  );

  // Clear Workflow command (keyboard shortcut: Ctrl+Shift+N when ctrlyoke panel focused)
  const clearWorkflowCommand = vscode.commands.registerCommand(
    "ctrlyoke.clearWorkflow",
    () => {
      webviewProvider.handleClearWorkflow();
    }
  );

  // Open File with Selection command (for clickable links in prompt files)
  const openFileWithSelectionCommand = vscode.commands.registerCommand(
    VSCODE_COMMANDS.OPEN_FILE_WITH_SELECTION,
    async (args: { uri: string; startLine: number; endLine: number }) => {
      try {
        const fileUri = vscode.Uri.parse(args.uri);
        const document = await vscode.workspace.openTextDocument(fileUri);
        const editor = await vscode.window.showTextDocument(document);

        // Select the line range (convert to 0-based)
        const selection = new vscode.Range(
          args.startLine - 1,
          0,
          args.endLine - 1,
          Number.MAX_SAFE_INTEGER
        );

        editor.selection = new vscode.Selection(selection.start, selection.end);
        editor.revealRange(selection, vscode.TextEditorRevealType.InCenter);
      } catch (error) {
        reportCommandError(
          `Failed to open file: ${getErrorMessage(error)}`,
          error
        );
      }
    }
  );

  // Reveal Directory command (for directory links in prompt files). Takes a
  // path rather than a URI: `revealInExplorer` needs a real `Uri`, and a
  // command link can only pass JSON, which VS Code ignores in favor of the
  // active editor's file.
  const revealDirectoryCommand = vscode.commands.registerCommand(
    VSCODE_COMMANDS.REVEAL_DIRECTORY,
    async (args: { path: string }) => {
      await openResolvedTarget({ path: args.path, isDirectory: true });
    }
  );

  // Confirm External File Trust command — the "Open external file" dialog for
  // editor Ctrl+click on a link that resolves outside the workspace and outside
  // every currently trusted external root. See dev/backlog/ALLOWED_EXTERNAL_FILE_ROOTS_PLAN.md.
  const confirmExternalFileTrustCommand = vscode.commands.registerCommand(
    VSCODE_COMMANDS.CONFIRM_EXTERNAL_FILE_TRUST,
    async (target: FileOpenTarget) => {
      await vscode.commands.executeCommand(VSCODE_COMMANDS.OPEN_PANEL);
      await webviewProvider.awaitPanelReady();
      await confirmExternalFileTrustAndOpen(target, {
        port: webviewProvider.getUserInteractionPort(),
        workspaceRoot: getWorkspaceRoot(),
      });
    }
  );

  // Open Git Change command — opens a git change (diff/staged/stash:N/<hash>) in
  // VS Code's native diff UI: the multi-file commit viewer for a hash, the changes
  // views for working-tree/staged, and the generic multi-file diff editor for a
  // stash (built from per-file git URIs). Any failure (e.g. Git extension disabled)
  // falls back to a generated diff document.
  const openGitChangeCommand = vscode.commands.registerCommand(
    VSCODE_COMMANDS.OPEN_GIT_CHANGE,
    async (args: { ref: string; workspaceRoot?: string }) => {
      const workspaceRoot = args.workspaceRoot ?? getVsCodeWorkspaceRoot();
      if (!workspaceRoot) {
        reportCommandError(NO_WORKSPACE_FOLDER_MESSAGE);
        return;
      }

      const repoUri = vscode.Uri.file(workspaceRoot);
      const ref = args.ref.toLowerCase();
      const stashIndex = ref.startsWith(`${GIT_CHANGE_KINDS.STASH}:`)
        ? parseInt(ref.slice(GIT_CHANGE_KINDS.STASH.length + 1), 10)
        : null;

      // Fallback: render the unified diff text in an untitled `diff` document.
      const openGeneratedDiff = async (): Promise<void> => {
        let content: string;
        if (ref === GIT_CHANGE_KINDS.DIFF) {
          content =
            (await getWorkingTreeDiff(workspaceRoot)).trim() ||
            NO_UNSTAGED_CHANGES_MESSAGE;
        } else if (ref === GIT_CHANGE_KINDS.STAGED) {
          content =
            (await getStagedDiff(workspaceRoot)).trim() || "No staged changes.";
        } else if (stashIndex !== null) {
          content = await getStashDiff(workspaceRoot, stashIndex);
        } else {
          content = await getCommitDiff(workspaceRoot, args.ref);
        }
        const doc = await vscode.workspace.openTextDocument({
          content,
          language: "diff",
        });
        await vscode.window.showTextDocument(doc, { preview: true });
      };

      // Stash: no built-in command opens a specific stash by index, so build the
      // native multi-file diff editor ourselves via `vscode.changes` + the git
      // extension's `toGitUri` (stash@{N}^ vs stash@{N} per changed file).
      const openNativeStashDiff = async (index: number): Promise<void> => {
        const gitApi = vscode.extensions
          .getExtension<{
            getAPI(version: 1): {
              toGitUri(uri: vscode.Uri, ref: string): vscode.Uri;
            };
          }>("vscode.git")
          ?.exports.getAPI(1);
        const files = gitApi ? await getStashFiles(workspaceRoot, index) : [];
        if (!gitApi || files.length === 0) {
          // No git API, or nothing tracked in the stash — the generated diff
          // still surfaces untracked-only stashes as text.
          await openGeneratedDiff();
          return;
        }
        const stashRef = `stash@{${index}}`;
        const resources = files.map((rel) => {
          const fileUri = vscode.Uri.joinPath(repoUri, rel);
          return [
            fileUri,
            gitApi.toGitUri(fileUri, `${stashRef}^`),
            gitApi.toGitUri(fileUri, stashRef),
          ];
        });
        await vscode.commands.executeCommand(
          VSCODE_GIT_COMMANDS.CHANGES,
          `Git Stash #${index}`,
          resources
        );
      };

      try {
        if (ref === GIT_CHANGE_KINDS.DIFF) {
          await vscode.commands.executeCommand(
            VSCODE_GIT_COMMANDS.VIEW_CHANGES,
            repoUri
          );
        } else if (ref === GIT_CHANGE_KINDS.STAGED) {
          await vscode.commands.executeCommand(
            VSCODE_GIT_COMMANDS.VIEW_STAGED_CHANGES,
            repoUri
          );
        } else if (stashIndex !== null) {
          await openNativeStashDiff(stashIndex);
        } else {
          // Commit hash → native multi-file commit viewer. `git.viewCommit`
          // resolves its first arg to a repository, then opens the commit.
          await vscode.commands.executeCommand(
            VSCODE_GIT_COMMANDS.VIEW_COMMIT,
            repoUri,
            args.ref
          );
        }
      } catch (error) {
        // Native command unavailable (older VS Code / Git extension disabled) —
        // fall back to the generated diff document.
        try {
          await openGeneratedDiff();
        } catch (fallbackError) {
          reportCommandError(
            `ctrlyoke: Failed to open git change: ${getErrorMessage(fallbackError)}`,
            fallbackError
          );
        }
      }
    }
  );

  const openWorktreeCommand = vscode.commands.registerCommand(
    VSCODE_COMMANDS.OPEN_WORKTREE,
    async (args: { worktreePath?: string }) => {
      const worktreePath = args?.worktreePath;
      if (!worktreePath || !path.isAbsolute(worktreePath)) {
        reportCommandError(
          "ctrlyoke: The recorded worktree path is unavailable."
        );
        return;
      }
      await vscode.commands.executeCommand(
        "vscode.openFolder",
        vscode.Uri.file(worktreePath),
        true
      );
    }
  );

  const viewWorktreeDiffCommand = vscode.commands.registerCommand(
    VSCODE_COMMANDS.VIEW_WORKTREE_DIFF,
    async (args: {
      sourceCheckoutRoot?: string;
      baseCommit?: string;
      branchName?: string;
    }) => {
      const sourceCheckoutRoot = args?.sourceCheckoutRoot;
      const baseCommit = args?.baseCommit;
      const branchName = args?.branchName;
      if (
        !sourceCheckoutRoot ||
        !path.isAbsolute(sourceCheckoutRoot) ||
        !baseCommit ||
        !branchName
      ) {
        reportCommandError(
          "ctrlyoke: The recorded worktree diff information is unavailable."
        );
        return;
      }

      const repoUri = vscode.Uri.file(sourceCheckoutRoot);
      const targetRef = `refs/heads/${branchName}`;
      const openGeneratedDiff = async (): Promise<void> => {
        const content =
          (
            await getDiffBetweenRefs(sourceCheckoutRoot, baseCommit, targetRef)
          ).trim() || "No changes between the recorded base and branch.";
        const document = await vscode.workspace.openTextDocument({
          content,
          language: "diff",
        });
        await vscode.window.showTextDocument(document, { preview: true });
      };

      try {
        const files = await getDiffFilesBetweenRefs(
          sourceCheckoutRoot,
          baseCommit,
          targetRef
        );
        const gitApi = vscode.extensions
          .getExtension<{
            getAPI(version: 1): {
              toGitUri(uri: vscode.Uri, ref: string): vscode.Uri;
            };
          }>("vscode.git")
          ?.exports.getAPI(1);
        if (!gitApi || files.length === 0) {
          await openGeneratedDiff();
          return;
        }

        const resources = files.map((relativePath) => {
          const fileUri = vscode.Uri.joinPath(repoUri, relativePath);
          return [
            fileUri,
            gitApi.toGitUri(fileUri, baseCommit),
            gitApi.toGitUri(fileUri, targetRef),
          ];
        });
        await vscode.commands.executeCommand(
          VSCODE_GIT_COMMANDS.CHANGES,
          `Managed branch diff: ${branchName}`,
          resources
        );
      } catch (error) {
        try {
          await openGeneratedDiff();
        } catch (fallbackError) {
          reportCommandError(
            `ctrlyoke: Failed to open worktree diff: ${getErrorMessage(
              fallbackError
            )}`,
            fallbackError
          );
        }
      }
    }
  );

  const mergeWorktreeCommand = vscode.commands.registerCommand(
    VSCODE_COMMANDS.MERGE_WORKTREE,
    async (args: { address?: { workflowKey?: string; runRef?: string } }) => {
      const address = args?.address;
      if (!address?.workflowKey || !address.runRef) {
        reportCommandError(
          "ctrlyoke: The managed worktree merge target is unavailable."
        );
        return;
      }
      try {
        await workflowOrchestrator.mergeManagedWorktreeAtRun(
          address as Parameters<
            typeof workflowOrchestrator.mergeManagedWorktreeAtRun
          >[0]
        );
      } catch (error) {
        reportCommandError(
          `ctrlyoke: Managed worktree merge failed: ${getErrorMessage(error)}`,
          error
        );
      }
    }
  );

  const addFileToPromptEditorCommand = vscode.commands.registerCommand(
    "ctrlyoke.addFileToPromptEditor",
    async (uri: vscode.Uri) => {
      if (uri) {
        await saveIfDirty(
          uri.fsPath,
          workflowOrchestrator.getUserFeedbackSink()
        );
      }
      await contextMenuReferenceCommands.addFileToPromptEditor(uri);
    }
  );

  const addDirectoryToPromptEditorCommand = vscode.commands.registerCommand(
    "ctrlyoke.addDirectoryToPromptEditor",
    async (uri: vscode.Uri) => {
      await contextMenuReferenceCommands.addDirectoryToPromptEditor(uri);
    }
  );

  const addSelectionToPromptEditorCommand = vscode.commands.registerCommand(
    "ctrlyoke.addSelectionToPromptEditor",
    async (uri: vscode.Uri) => {
      if (uri) {
        await saveIfDirty(
          uri.fsPath,
          workflowOrchestrator.getUserFeedbackSink()
        );
      }
      await contextMenuReferenceCommands.addSelectionToPromptEditor(uri);
    }
  );

  const addSymbolToPromptEditorCommand = vscode.commands.registerCommand(
    "ctrlyoke.addSymbolToPromptEditor",
    async (uri: vscode.Uri, lineNumber?: number) => {
      if (uri) {
        await saveIfDirty(
          uri.fsPath,
          workflowOrchestrator.getUserFeedbackSink()
        );
      }
      await contextMenuReferenceCommands.addSymbolToPromptEditor(
        uri,
        lineNumber
      );
    }
  );

  const addOutputSelectionToPromptEditorCommand =
    vscode.commands.registerCommand(
      "ctrlyoke.addOutputSelectionToPromptEditor",
      async (uri?: vscode.Uri) => {
        await contextMenuReferenceCommands.addOutputSelectionToPromptEditor(
          uri
        );
      }
    );

  const addOutputChannelToPromptEditorCommand = vscode.commands.registerCommand(
    "ctrlyoke.addOutputChannelToPromptEditor",
    async (uri?: vscode.Uri) => {
      await contextMenuReferenceCommands.addOutputChannelToPromptEditor(uri);
    }
  );

  const addScmResourcesToPromptEditorCommand = vscode.commands.registerCommand(
    "ctrlyoke.addScmResourcesToPromptEditor",
    async (...args: unknown[]) => {
      await contextMenuReferenceCommands.addScmResourcesToPromptEditor(...args);
    }
  );

  const addTimelineCommitToPromptEditorCommand =
    vscode.commands.registerCommand(
      "ctrlyoke.addTimelineCommitToPromptEditor",
      async (item: unknown) => {
        await contextMenuReferenceCommands.addTimelineCommitToPromptEditor(
          item
        );
      }
    );

  const addEditorCommitToPromptEditorCommand = vscode.commands.registerCommand(
    VSCODE_COMMANDS.ADD_EDITOR_COMMIT_TO_PROMPT_EDITOR,
    async (uri?: vscode.Uri) => {
      await contextMenuReferenceCommands.addEditorCommitToPromptEditor(uri);
    }
  );

  const searchHistoryCommand = vscode.commands.registerCommand(
    VSCODE_COMMANDS.SEARCH_HISTORY,
    async () => {
      await vscode.commands.executeCommand("ctrlyoke.dashboard.focus");
      webviewProvider.postMessage({
        type: MESSAGE_TYPES.OPEN_HISTORY_SEARCH,
      });
    }
  );

  // Generate Commit Message command (SCM panel button)
  const scmCommitCommand = new ScmCommitCommand(
    {
      createWorkflowInstance: () =>
        workflowOrchestrator.createExternalWorkflowInstance(),
    },
    runnerHostIdentity
  );
  const generateCommitMessageCommand = vscode.commands.registerCommand(
    VSCODE_COMMANDS.GENERATE_COMMIT_MESSAGE,
    (sourceControl?: ScmSourceControlCommandArgument) =>
      scmCommitCommand.execute(context, sourceControl?.rootUri?.fsPath)
  );
  const cancelCommitMessageGenerationCommand = vscode.commands.registerCommand(
    VSCODE_COMMANDS.CANCEL_COMMIT_MESSAGE_GENERATION,
    () => scmCommitCommand.cancel()
  );

  // Initialize Workspace command (manual reinit for existing users)
  const initWorkspaceCommand = vscode.commands.registerCommand(
    "ctrlyoke.initWorkspace",
    async () => {
      const workspaceRoot = getVsCodeWorkspaceRoot();
      if (!workspaceRoot) {
        reportCommandError(NO_WORKSPACE_FOLDER_MESSAGE);
        return;
      }
      try {
        await WorkspaceInitializer.reinitialize(workspaceRoot);
        reportCommandInfo(
          `ctrlyoke: Workspace initialized — ${PATH_CONSTANTS.CTRLYOKE_DIR}/ and its .gitignore are up to date.`
        );
      } catch (err) {
        reportCommandError(
          `ctrlyoke: Workspace initialization failed: ${err}`,
          err
        );
      }
    }
  );

  // Server commands
  const confirmServerRunning = (url: string): void =>
    reportCommandSuccess(
      `ctrlyoke: Hosted dashboard server running at ${maskHostedServerUrlToken(url)}. The full URL and access token are in the dashboard's Server settings.`
    );
  const enableServerCommand = vscode.commands.registerCommand(
    VSCODE_COMMANDS.ENABLE_SERVER,
    async (options?: ServerCommandOptions) => {
      if (hostedServer) {
        const runningUrl = hostedServer.getServerUrl();
        if (!options?.quiet && runningUrl) confirmServerRunning(runningUrl);
        return;
      }
      const stateRoot = getVsCodeWorkspaceRoot();
      if (!stateRoot) {
        // The server's token and file access are both scoped to a workspace.
        if (!options?.quiet) reportCommandError(NO_WORKSPACE_FOLDER_MESSAGE);
        return;
      }
      const hub = workflowOrchestrator.getDashboardBroadcastHub();
      const workspaceRoot = getVsCodeFileAccessWorkspaceRoot() ?? stateRoot;
      const namedWorkspaceRoots = getVsCodeNamedWorkspaceRoots();
      const token = await new ServerTokenStore(
        machineSecretStore,
        stateRoot
      ).getOrCreate();
      unprotectServerToken?.();
      unprotectServerToken = secretRedactionService.protectValue(token);
      const languageServerSettings =
        createLanguageServerSettingsReaders(configService);
      const languageIntelligenceHost = new LanguageIntelligenceHost({
        backend: new ManagedLanguageServerBackend({
          workspaceRoot,
          ...languageServerSettings,
          approvalStore: new VsCodeKeyValueStore(context.globalState),
          interactionPort: webviewProvider.getUserInteractionPort(),
          isWorkspaceTrusted: () => workflowOrchestrator.isWorkspaceTrusted(),
        }),
        workspaceRoot,
        namedWorkspaceRoots,
        isWorkspaceTrusted: () => workflowOrchestrator.isWorkspaceTrusted(),
      });
      dashboardApplication.setLanguageIntelligenceHost(
        languageIntelligenceHost
      );
      let server: CtrlYokeHostedServer;
      try {
        server = new CtrlYokeHostedServer(
          createHostedServerOptions({
            hub,
            endpoint: dashboardApplication,
            getOrchestrator: () => workflowOrchestrator,
            workspaceRoot,
            namedWorkspaceRoots,
            token,
            licenseService,
            getUserFeedbackSink: () =>
              workflowOrchestrator.getUserFeedbackSink(),
            onSiblingServerDetected: (existingServerUrl) =>
              reportCommandWarning(
                `ctrlyoke: A sibling ctrlyoke server is already running for this workspace at ${existingServerUrl}. This window is starting its own server on a different port.`
              ),
            runnerHostIdentity,
            hostKind: HOST_KINDS.VSCODE,
            fileWatcherFactory: new VsCodeFileWatcherFactory(),
            languageIntelligenceHost,
          })
        );
        hostedServer = server;
      } catch (err) {
        unprotectServerToken?.();
        unprotectServerToken = undefined;
        reportCommandError(
          `ctrlyoke: Failed to start server — ${getErrorMessage(err)}`,
          err
        );
        return;
      }
      const cleanupServer = (): void => {
        server.dispose();
        if (hostedServer === server) {
          hostedServer = undefined;
          unprotectServerToken?.();
          unprotectServerToken = undefined;
        }
      };
      let url: string;
      try {
        const serverUrl = await server.listen();
        if (hostedServer !== server) {
          server.dispose();
          return;
        }
        if (!serverUrl) {
          cleanupServer();
          return;
        }
        url = serverUrl;
      } catch (err) {
        if (hostedServer !== server) {
          server.dispose();
          return;
        }
        cleanupServer();
        reportCommandError(
          `ctrlyoke: Failed to bind server — ${getErrorMessage(err)}`,
          err
        );
        return;
      }
      const availableIps = server.getAvailableIps();
      const allInterfaces = server.isBoundToAllInterfaces();
      const portFallback = server.getPortFallbackInfo() ?? undefined;
      webviewProvider.setRunningServerUrl(
        url,
        availableIps,
        allInterfaces,
        portFallback
      );
      const running = server.getRunningInfo();
      webviewProvider.postMessage({
        type: MESSAGE_TYPES.SERVER_STARTED,
        url,
        availableIps,
        allInterfaces,
        ...(portFallback ? { portFallback } : {}),
        ...(running ? { running } : {}),
      });
      webviewProvider.setThemeVarsCapturedCallback((vars) =>
        hostedServer?.updateThemeVars(vars)
      );
      webviewProvider.postMessage({ type: MESSAGE_TYPES.CAPTURE_THEME_VARS });
      Log.info(
        `[Extension] ctrlyoke: Hosted server started at ${maskHostedServerUrlToken(url)}`
      );
      if (portFallback) {
        reportCommandWarning(
          `ctrlyoke: Port ${portFallback.requestedPort} was already in use by another process. The server started on port ${portFallback.actualPort} instead — restart the server to try binding to ${portFallback.requestedPort} again.`
        );
      }
      if (!options?.quiet) confirmServerRunning(url);
    }
  );

  const disableServerCommand = vscode.commands.registerCommand(
    VSCODE_COMMANDS.DISABLE_SERVER,
    (options?: ServerCommandOptions) => {
      if (!options?.quiet) {
        reportCommandSuccess(
          hostedServer
            ? "ctrlyoke: Hosted dashboard server stopped."
            : "ctrlyoke: Hosted dashboard server is not running."
        );
      }
      hostedServer?.dispose();
      hostedServer = undefined;
      unprotectServerToken?.();
      unprotectServerToken = undefined;
      webviewProvider.setRunningServerUrl(undefined);
      webviewProvider.setThemeVarsCapturedCallback(undefined);
      webviewProvider.postMessage({ type: MESSAGE_TYPES.SERVER_STOPPED });
      Log.info("[Extension] ctrlyoke: Hosted server stopped");
    }
  );

  // Stop, then start with the saved settings. Browsers are told first where
  // the server is coming back, since their address may change.
  const restartServerCommand = vscode.commands.registerCommand(
    VSCODE_COMMANDS.RESTART_SERVER,
    async (options?: ServerCommandOptions) => {
      const running = hostedServer;
      const stateRoot = getVsCodeWorkspaceRoot();
      if (running && stateRoot) {
        const nextToken = await new ServerTokenStore(
          machineSecretStore,
          stateRoot
        ).getOrCreate();
        running.announceRestart(
          buildServerRestartAnnouncement(!running.usesToken(nextToken))
        );
      }
      await vscode.commands.executeCommand(
        VSCODE_COMMANDS.DISABLE_SERVER,
        QUIET_SERVER_COMMAND
      );
      await vscode.commands.executeCommand(
        VSCODE_COMMANDS.ENABLE_SERVER,
        options
      );
    }
  );

  const regenerateServerTokenCommand = vscode.commands.registerCommand(
    VSCODE_COMMANDS.REGENERATE_SERVER_TOKEN,
    async () => {
      const stateRoot = getVsCodeWorkspaceRoot();
      if (!stateRoot) {
        reportCommandError(NO_WORKSPACE_FOLDER_MESSAGE);
        return;
      }
      await new ServerTokenStore(machineSecretStore, stateRoot).regenerate();
      // Every client, browsers included: each needs the new link after the
      // restart, and a browser may be the one that asked.
      workflowOrchestrator.getDashboardBroadcastHub().postMessage({
        type: MESSAGE_TYPES.SERVER_TOKEN_REGENERATED,
      });
      Log.info("[Extension] ctrlyoke: Server token regenerated");
    }
  );

  const refreshHarnessUsageCommand = vscode.commands.registerCommand(
    VSCODE_COMMANDS.REFRESH_HARNESS_USAGE,
    async () => {
      await workflowOrchestrator.refreshHarnessUsage();
    }
  );

  const refreshWorkspaceStatsCommand = vscode.commands.registerCommand(
    VSCODE_COMMANDS.REFRESH_WORKSPACE_STATS,
    async () => {
      await workflowOrchestrator.refreshWorkspaceStats();
    }
  );

  const manageWorktreesCommand = vscode.commands.registerCommand(
    VSCODE_COMMANDS.MANAGE_WORKTREES,
    async () => {
      await vscode.commands.executeCommand(VSCODE_COMMANDS.OPEN_PANEL);
    }
  );

  const openWorktreeOwnerCommand = vscode.commands.registerCommand(
    VSCODE_COMMANDS.OPEN_WORKTREE_OWNER,
    async (args: { stateRoot?: string }) => {
      if (!args?.stateRoot || !path.isAbsolute(args.stateRoot)) {
        reportCommandError(
          "ctrlyoke: The owning workspace path is unavailable."
        );
        return;
      }
      await vscode.commands.executeCommand(
        "vscode.openFolder",
        vscode.Uri.file(args.stateRoot),
        true
      );
    }
  );

  // Add all production commands to subscriptions
  context.subscriptions.push(
    openPanelCommand,
    openUnseenFailedRunCommand,
    retryHarnessDetectionCommand,
    openSecretsSettingsCommand,
    reviewWorkspaceSettingsTrustCommand,
    showGettingStartedCommand,
    registerInstallCliCommand(context),
    activateProCommand,
    activateOfflineProCommand,
    deactivateProCommand,
    manageLicenseCommand,
    pauseCommand,
    resumeCommand,
    stopCommand,
    newWorkflowCommand,
    createNewTemplateCommand,
    runFromContextCommand,
    queueFromContextCommand,
    queueAsSubWorkflowFromContextCommand,
    queueNextFromContextCommand,
    loadFromContextCommand,
    selectPromptFileCommand,
    appendFromDashboardCommand,
    resumeSessionCommand,
    editCurrentPromptFileCommand,
    runCommand,
    showOutputPanelCommand,
    openFileWithSelectionCommand,
    revealDirectoryCommand,
    confirmExternalFileTrustCommand,
    clearWorkflowCommand,
    openGitChangeCommand,
    openWorktreeCommand,
    viewWorktreeDiffCommand,
    mergeWorktreeCommand,
    manageWorktreesCommand,
    openWorktreeOwnerCommand,
    addFileToPromptEditorCommand,
    addDirectoryToPromptEditorCommand,
    addSelectionToPromptEditorCommand,
    addSymbolToPromptEditorCommand,
    addOutputSelectionToPromptEditorCommand,
    addOutputChannelToPromptEditorCommand,
    addScmResourcesToPromptEditorCommand,
    addTimelineCommitToPromptEditorCommand,
    addEditorCommitToPromptEditorCommand,
    searchHistoryCommand,
    initWorkspaceCommand,
    enableServerCommand,
    disableServerCommand,
    restartServerCommand,
    regenerateServerTokenCommand,
    refreshHarnessUsageCommand,
    refreshWorkspaceStatsCommand,
    generateCommitMessageCommand,
    cancelCommitMessageGenerationCommand,
    resolveOutputCaptureCommand
  );

  // Auto-start hosted server if enabled in config (must be after command registration)
  if (configService.get("server")?.autoStart) {
    void vscode.commands.executeCommand(
      VSCODE_COMMANDS.ENABLE_SERVER,
      QUIET_SERVER_COMMAND
    );
  }

  // Register development commands (only in dev mode)
  if (IS_DEV_MODE) {
    const { registerDevCommands } = require("./dev/DevCommands");
    registerDevCommands(context, {
      sendTestNotification: async () => {
        notificationManager?.sendTestNotification();
        await hostedServer?.sendTestNotification();
      },
    });
  }

  Log.debug("[Extension] ctrlyoke: Commands registered successfully");
}

export async function deactivate(): Promise<void> {
  Log.debug("[Extension] ctrlyoke: Extension deactivating...");

  try {
    // Run concurrently: the Ctrl+C sweep tells every AI CLI session to stop while
    // workflow instances cancel and flush their durable state. Sequencing these
    // would put the full settle window in front of the terminal shutdown for no
    // benefit — each signals a different layer of the same exit.
    await Promise.all([
      getPtyProcessManager()?.gracefulShutdownAllAiCliSessions(),
      workflowOrchestrator?.shutdown(RUN_CANCEL_CAUSES.HOST_SHUTDOWN),
    ]);

    hostedServer?.dispose();
    hostedServer = undefined;
    unprotectServerToken?.();
    unprotectServerToken = undefined;

    if (workflowOrchestrator) {
      workflowOrchestrator.dispose();
    }

    disposeTelemetry();
    memoryWatchdog?.dispose();
    memoryWatchdog = undefined;
    eventLoopStallMonitor?.dispose();
    eventLoopStallMonitor = undefined;

    Log.debug("[Extension] ctrlyoke: Extension deactivated");
  } finally {
    // Last, and not via context.subscriptions: VS Code disposes those as soon
    // as this function hits its first await, so everything above would
    // otherwise be logging to a closed channel.
    Log.dispose();
  }
}
