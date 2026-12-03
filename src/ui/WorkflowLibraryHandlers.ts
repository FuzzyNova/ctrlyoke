import * as path from "path";
import * as fs from "fs/promises";
import {
  MESSAGE_TYPES,
  PANEL_CLIENT_ID,
  CLEAR_HISTORY_CONFIRMATION_PHRASE,
  EMPTY_TRASH_CONFIRMATION_PHRASE,
  HISTORY_TRASH_ACTIONS,
  type HistoryTrashAction,
  type WorkflowFileFormat,
  SETTING_SCOPES,
  type SettingWriteScope,
  WORKFLOW_VIEW_ADDRESS_KIND,
  PATH_SELECTION_KINDS,
  DASHBOARD_ACTION_RESULT_STATUSES,
  NODE_ERROR_CODES,
} from "../types/DashboardConstants";
import {
  isLineageViewAddress,
  sameViewAddress,
} from "../utils/WorkflowViewAddress";
import {
  ConfigurationUtils,
  PATH_CONSTANTS,
} from "../utils/ConfigurationUtils";
import { configService } from "../config/CtrlYokeConfigService";
import { ExternalRootsTrustStore } from "../config/ExternalRootsTrustStore";
import { AsyncWriteQueue } from "../config/AsyncWriteQueue";
import { Log } from "../utils/Log";
import { readJsonFile } from "../utils/FileSystemUtils";
import { getErrorMessage, hasErrnoCode } from "../utils/ErrorUtils";
import type {
  TemplateManager,
  TemplateInfo,
  TemplateScope,
} from "../core/TemplateManager";
import type { WorkflowOrchestrator } from "../core/WorkflowOrchestrator";
import { requireTopLevelRunView } from "../core/orchestration/ChildRunDirectAction";
import { OutputHistoryManager } from "../core/orchestration/OutputHistoryManager";
import { WorkflowLineageRepository } from "../core/orchestration/WorkflowLineageRepository";
import {
  RecentWorkflowCatalog,
  nextRecentWorkflowsSequence,
} from "../core/orchestration/RecentWorkflowCatalog";
import {
  HistoryTrashRepository,
  toHistoryTrashedMessage,
} from "../core/orchestration/HistoryTrashRepository";
import {
  describeRestoreResult,
  TRASH_ENTRY_GONE_MESSAGE,
} from "../utils/HistoryTrashDescriptions";
import * as WorkflowPaths from "../utils/WorkflowPaths";
import type { PostMessageFn } from "./DashboardClientEndpoint";
import type {
  WorkflowViewAddress,
  WorkflowKey,
  WorkflowSchedule,
} from "../types/CtrlYokeTypes";
import { validateWorkflowSchedule } from "../utils/WorkflowSchedule";
import { currentScheduleHostId } from "../utils/WorkflowScheduleHost";
import { localTimeZone } from "../utils/ScheduleCalendar";
import { extractExtensionsFromGlobs } from "../utils/fileFilterUtils";
import { isPathWithinDirectory } from "../utils/PathSecurity";
import { pathsEqual } from "../utils/PathCasing";
import {
  analyzeWorkflowBundle,
  getBundlePlanFingerprint,
  type WorkflowBundleAnalysis,
} from "../utils/WorkflowBundleAnalyzer";
import type { SaveWorkflowBundlePreview } from "../types/WebviewMessageTypes";
import { writeWorkflowBundle } from "../utils/WorkflowBundleWriter";
import { buildAuthoredWorkflow } from "../core/WorkflowStepSanitizer";
import { serializeWorkflowDocument } from "../core/WorkflowYamlSchema";
import type {
  DashboardHostActions,
  KeyValueStore,
  NamedRoot,
} from "../core/HostPorts";

/**
 * WorkflowLibraryHandlers
 *
 * Handles all workflow persistence operations:
 * - Save workflow to disk (YAML/JSON)
 * - Export output as markdown
 * - New workflow creation (template modal)
 * - Workflow history (recent workflows, load, clear, remove)
 * - Run history (load, clear)
 * - Workflow name updates
 */
/** workspaceState key for the last directory a durable workflow was exported to (Save As). */
const LAST_EXPORT_DIR_KEY = "ctrlyoke.lastWorkflowExportDir";
/** workspaceState key for the last directory used by a template variable picker. */
const LAST_TEMPLATE_BROWSE_DIR_KEY = "ctrlyoke.lastTemplateBrowseDir";

const NO_WORKFLOW_KEYS: ReadonlySet<WorkflowKey> = new Set();

export class WorkflowLibraryHandlers {
  private readonly lineageRepository = new WorkflowLineageRepository();
  private readonly recentWorkflowCatalog = new RecentWorkflowCatalog(
    this.lineageRepository,
    {
      getWorkflowSummaries: () =>
        this.getManager()?.getWorkflowSummaries() ?? [],
      ensureExternalRunWatchSession: async (filePath) =>
        (await this.getManager()?.ensureExternalRunWatchSession(filePath)) ??
        false,
      getOutputHistoryManager: (workspaceRoot) =>
        this.getOutputHistoryManager() ??
        new OutputHistoryManager(workspaceRoot),
    }
  );

  private readonly hostActions: Pick<
    DashboardHostActions,
    "selectWorkspacePath" | "openWorkspaceTarget" | "openContentPreview"
  >;
  private readonly getWorkspaceRoot: () => string | undefined;
  private readonly getNamedRoots: () => readonly NamedRoot[];
  private readonly getTrustedRoots: () => readonly string[];
  private readonly templateVariableDefaultsQueue = new AsyncWriteQueue();

  constructor(
    private readonly postMessage: PostMessageFn,
    private readonly templateManager: TemplateManager,
    private readonly getManager: () => WorkflowOrchestrator | undefined,
    private readonly getOutputHistoryManager: () =>
      OutputHistoryManager | undefined,
    private readonly workspaceState: KeyValueStore,
    hostServices: {
      actions: Pick<
        DashboardHostActions,
        "selectWorkspacePath" | "openWorkspaceTarget" | "openContentPreview"
      >;
      getWorkspaceRoot: () => string | undefined;
      getNamedRoots: () => readonly NamedRoot[];
      getTrustedRoots: () => readonly string[];
    } = {
      actions: {
        openWorkspaceTarget: async () => ({
          status: DASHBOARD_ACTION_RESULT_STATUSES.UNSUPPORTED,
        }),
      },
      getWorkspaceRoot: () => undefined,
      getNamedRoots: () => [],
      getTrustedRoots: () => [],
    }
  ) {
    this.hostActions = hostServices.actions;
    this.getWorkspaceRoot = hostServices.getWorkspaceRoot;
    this.getNamedRoots = hostServices.getNamedRoots;
    this.getTrustedRoots = hostServices.getTrustedRoots;
  }

  private get workspaceRoot(): string | undefined {
    return this.getWorkspaceRoot();
  }

  // ============================================================================
  // Save Workflow
  // ============================================================================

  private static addressesEqual(
    left: WorkflowViewAddress,
    right: WorkflowViewAddress
  ): boolean {
    return sameViewAddress(left, right);
  }

  /** Resolve the caller's displayed address, never the lineage's mutable/latest run. */
  private getViewedWorkingFilePath(
    clientId: string,
    expectedAddress?: WorkflowViewAddress
  ): string | undefined {
    const manager = this.getManager();
    const registeredAddress =
      typeof manager?.getViewAddress === "function"
        ? manager.getViewAddress(clientId)
        : null;
    // Inside an inline projection the caller addresses the workflow the
    // projection belongs to (Save); every inline edit is already committed to
    // that lineage's working file. The projection itself has no file.
    const viewedAddress =
      registeredAddress?.kind === WORKFLOW_VIEW_ADDRESS_KIND.INLINE
        ? registeredAddress.base
        : registeredAddress;
    if (
      expectedAddress &&
      (!viewedAddress ||
        !WorkflowLibraryHandlers.addressesEqual(viewedAddress, expectedAddress))
    ) {
      return undefined;
    }
    // Unaddressed callers mean the view itself, which a projection never is.
    const address = expectedAddress ?? registeredAddress;
    const workspaceRoot = this.workspaceRoot;
    // An inline projection has no file of its own and must never read as its base.
    if (address && !isLineageViewAddress(address)) return undefined;
    if (address && workspaceRoot) {
      return address.kind === WORKFLOW_VIEW_ADDRESS_KIND.DRAFT
        ? WorkflowPaths.draftFilePath(workspaceRoot, address.workflowKey)
        : WorkflowPaths.runFilePath(
            workspaceRoot,
            address.workflowKey,
            address.runRef
          );
    }
    // Lightweight unit-test/CLI shims may not expose VS Code workspace folders;
    // their queue path is still an already-resolved internal snapshot path.
    return manager?.getQueueState(clientId).workingFilePath;
  }

  /**
   * Resolve an export path under the workspace and reject symlink escapes.
   * This is shared by path checks and the final write so the advisory warning
   * cannot have weaker security rules than the commit path.
   */
  private async resolveSafeExportPath(filePath: string): Promise<string> {
    if (!filePath || !filePath.trim()) {
      throw new Error("A save destination is required.");
    }

    const workspaceRoot = this.workspaceRoot;
    const resolved = workspaceRoot
      ? path.resolve(workspaceRoot, filePath)
      : path.resolve(filePath);

    if (!workspaceRoot) {
      return resolved;
    }

    const root = path.resolve(workspaceRoot);
    if (!isPathWithinDirectory(resolved, root) || pathsEqual(resolved, root)) {
      throw new Error("Save location must be inside the open workspace.");
    }

    const rootRealPath = await fs.realpath(root).catch(() => root);
    let ancestor = path.dirname(resolved);
    while (true) {
      try {
        await fs.lstat(ancestor);
        break;
      } catch (error: any) {
        if (!hasErrnoCode(error, NODE_ERROR_CODES.ENOENT)) throw error;
        const parent = path.dirname(ancestor);
        if (parent === ancestor) {
          throw new Error("Save location has no existing ancestor.");
        }
        ancestor = parent;
      }
    }
    const realAncestor = await fs.realpath(ancestor);
    if (!isPathWithinDirectory(realAncestor, rootRealPath)) {
      throw new Error(
        "Save location escapes the open workspace through a symlink."
      );
    }

    try {
      const destination = await fs.lstat(resolved);
      if (destination.isSymbolicLink()) {
        throw new Error("Save destination cannot be a symbolic link.");
      }
      if (destination.isDirectory()) {
        throw new Error("Save destination must be a file.");
      }
    } catch (error: any) {
      if (!hasErrnoCode(error, NODE_ERROR_CODES.ENOENT)) throw error;
    }
    return resolved;
  }

  /**
   * The authored workflow Save writes for `address`: the working file's
   * definition plus the lineage descriptor's name as the root `name`, which
   * the working file never holds.
   */
  private async readAuthoredWorkflowForSave(
    workingFilePath: string,
    address: WorkflowViewAddress
  ): Promise<Record<string, unknown>> {
    const workingFile = await readJsonFile(workingFilePath);
    const workspaceRoot = this.workspaceRoot;
    const descriptor = workspaceRoot
      ? await this.lineageRepository.tryReadDescriptor(
          workspaceRoot,
          address.workflowKey
        )
      : undefined;
    return buildAuthoredWorkflow(workingFile, descriptor?.workflowName);
  }

  private async pathExists(filePath: string): Promise<boolean> {
    try {
      await fs.access(filePath);
      return true;
    } catch {
      return false;
    }
  }

  private async analyzeSaveBundle(
    cleanWorkflow: Record<string, unknown>,
    destinationPath: string | undefined,
    templateMode: boolean,
    clientId: string,
    manager: WorkflowOrchestrator
  ): Promise<WorkflowBundleAnalysis> {
    const workspaceRoot = this.workspaceRoot;
    const sourceDefinitionPath =
      typeof manager.getViewSourceDefinitionPath === "function"
        ? ((await manager.getViewSourceDefinitionPath(clientId)) ?? undefined)
        : undefined;

    return analyzeWorkflowBundle(cleanWorkflow, {
      workspaceRoot,
      trustedRoots: workspaceRoot ? [...this.getTrustedRoots()] : undefined,
      approvedExternalRoots: workspaceRoot
        ? ConfigurationUtils.getEffectiveApprovedExternalFileRoots(
            ExternalRootsTrustStore.canonicalizeRoot(workspaceRoot)
          )
        : undefined,
      namedRoots: workspaceRoot ? [...this.getNamedRoots()] : undefined,
      sourceDefinitionPath,
      ...(destinationPath ? { destinationPath } : {}),
      templateMode,
    });
  }

  private getBundleBlockerMessage(
    blockers: readonly { message: string; fieldPath?: string; token?: string }[]
  ): string {
    return blockers
      .map((blocker) => {
        const location = blocker.fieldPath
          ? ` (${blocker.fieldPath}${blocker.token ? `, ${blocker.token}` : ""})`
          : "";
        return `${blocker.message}${location}`;
      })
      .join("\n");
  }

  private getBundlePreview(
    analysis: WorkflowBundleAnalysis
  ): SaveWorkflowBundlePreview {
    const toDiagnostic = (diagnostic: {
      code: string;
      message: string;
      fieldPath?: string;
      token?: string;
    }) => ({
      code: diagnostic.code,
      message: diagnostic.message,
      ...(diagnostic.fieldPath ? { fieldPath: diagnostic.fieldPath } : {}),
      ...(diagnostic.token ? { token: diagnostic.token } : {}),
    });
    return {
      copyCount: analysis.plan.copies.length,
      inlineCount: analysis.plan.inlines.length,
      pruneCount: analysis.plan.pruneCandidates.length,
      ...(analysis.plan.assetsDirectory
        ? { assetsDirectoryName: path.basename(analysis.plan.assetsDirectory) }
        : {}),
      warnings: analysis.plan.warnings.map(toDiagnostic),
      blockers: analysis.plan.blockers.map(toDiagnostic),
      planFingerprint: getBundlePlanFingerprint(analysis.plan),
    };
  }

  private sendSavePathChecked(
    postMessage: PostMessageFn,
    requestId: string,
    filePath: string,
    address: WorkflowViewAddress,
    exists: boolean,
    options: {
      error?: string;
      bundlePreview?: SaveWorkflowBundlePreview;
      planChanged?: boolean;
    } = {}
  ): void {
    postMessage({
      type: MESSAGE_TYPES.SAVE_PATH_CHECKED,
      requestId,
      path: filePath,
      address,
      exists,
      ...(options.bundlePreview
        ? { bundlePreview: options.bundlePreview }
        : {}),
      ...(options.planChanged ? { planChanged: true } : {}),
      ...(options.error ? { error: options.error } : {}),
    });
  }

  private sendSaveFailure(
    postMessage: PostMessageFn,
    error: string,
    requestId?: string
  ): void {
    postMessage({
      type: MESSAGE_TYPES.WORKFLOW_SAVE_FAILED,
      ...(requestId ? { requestId } : {}),
      error,
    });
  }

  private sendActionFailure(
    postMessage: PostMessageFn,
    action: string,
    error: string
  ): void {
    postMessage({
      type: MESSAGE_TYPES.WORKFLOW_ACTION_FAILED,
      action,
      error,
    });
  }

  /**
   * Handle SAVE_WORKFLOW_REQUEST from the webview.
   * Determines the default save path and format from the working file and
   * sends SAVE_WORKFLOW_DIALOG_DATA back so the webview can open the dialog.
   */
  async handleSaveWorkflowRequest(
    requestId: string,
    address: WorkflowViewAddress,
    postMessage?: PostMessageFn,
    clientId: string = PANEL_CLIENT_ID
  ): Promise<void> {
    const pm = postMessage ?? this.postMessage;
    const manager = this.getManager();
    if (!manager) {
      this.sendSaveFailure(pm, "No workflow manager available.", requestId);
      return;
    }

    const workingFilePath = this.getViewedWorkingFilePath(clientId, address);

    if (!workingFilePath) {
      this.sendSaveFailure(
        pm,
        "The viewed workflow changed before Save could open.",
        requestId
      );
      return;
    }

    // Unsaved workflows default to the last directory the user exported a
    // durable workflow to, then to the repo root on the very first export —
    // ctrlyoke doesn't own a durable "workflows" folder; the user decides.
    const repoRoot = this.workspaceRoot ?? "";
    const defaultDir =
      this.workspaceState.get<string>(LAST_EXPORT_DIR_KEY) || repoRoot;

    try {
      const rawContent = await fs.readFile(workingFilePath, "utf-8");
      const workingFile = JSON.parse(rawContent);
      const workspaceRoot = this.workspaceRoot;
      const descriptor = workspaceRoot
        ? await this.lineageRepository.readDescriptor(
            workspaceRoot,
            address.workflowKey
          )
        : undefined;

      const workflowDisplayName =
        descriptor?.workflowName ||
        path
          .basename(workingFilePath)
          .replace(/\.ctrlyoke\.(ya?ml|json)$/i, "");

      let defaultPath: string;
      if (descriptor?.originalFile) {
        defaultPath = descriptor.originalFile;
      } else {
        const name =
          workflowDisplayName
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "-")
            .replace(/^-+|-+$/g, "") || "workflow";
        defaultPath = path.join(defaultDir, `${name}.ctrlyoke.yaml`);
      }

      const defaultFormat: "yaml" | "json" = defaultPath
        .toLowerCase()
        .endsWith(".json")
        ? "json"
        : "yaml";

      const title = `Save ${workflowDisplayName}`;
      let subtitle: string | undefined;
      if (address.kind === WORKFLOW_VIEW_ADDRESS_KIND.RUN) {
        const summary = workspaceRoot
          ? await new OutputHistoryManager(workspaceRoot)
              .getRunSummaries(address.workflowKey)
              .then((summaries) =>
                summaries.find(
                  (candidate) => candidate.runRef === address.runRef
                )
              )
          : undefined;
        const runId = summary?.runId ?? address.runRef;
        if (workingFile._runtime?.pendingRewind) {
          subtitle = `Run ${runId} — pending continuation`;
        } else {
          const date = summary
            ? new Date(summary.startedAt).toISOString().slice(0, 10)
            : "unknown date";
          subtitle = `Run ${runId} (${date})`;
        }
      }

      pm({
        type: MESSAGE_TYPES.SAVE_WORKFLOW_DIALOG_DATA,
        requestId,
        address,
        title,
        subtitle,
        defaultPath,
        defaultFormat,
      });
    } catch (error) {
      const msg = getErrorMessage(error);
      this.sendSaveFailure(pm, `Failed to read workflow: ${msg}`, requestId);
    }
  }

  /** Return an addressed, non-mutating overwrite/security preflight result. */
  async handleCheckSavePath(
    requestId: string,
    filePath: string,
    address: WorkflowViewAddress,
    postMessage?: PostMessageFn,
    clientId: string = PANEL_CLIENT_ID
  ): Promise<void> {
    const pm = postMessage ?? this.postMessage;
    const manager = this.getManager();
    const workingFilePath = this.getViewedWorkingFilePath(clientId, address);
    if (!manager || !workingFilePath) {
      this.sendSavePathChecked(pm, requestId, filePath, address, false, {
        error: "The viewed workflow changed.",
      });
      return;
    }
    try {
      const absolutePath = await this.resolveSafeExportPath(filePath);
      const clean = await this.readAuthoredWorkflowForSave(
        workingFilePath,
        address
      );
      const analysis = await this.analyzeSaveBundle(
        clean,
        absolutePath,
        false,
        clientId,
        manager
      );
      this.sendSavePathChecked(
        pm,
        requestId,
        filePath,
        address,
        await this.pathExists(absolutePath),
        { bundlePreview: this.getBundlePreview(analysis) }
      );
    } catch (error) {
      this.sendSavePathChecked(pm, requestId, filePath, address, false, {
        error: getErrorMessage(error),
      });
    }
  }

  /**
   * Handle SAVE_WORKFLOW from the webview.
   * Strips runtime metadata from the working file and serializes it to the
   * requested format and path.
   */
  async handleSaveWorkflow(
    requestId: string,
    address: WorkflowViewAddress,
    filePath: string,
    format: WorkflowFileFormat,
    postMessage?: PostMessageFn,
    clientId: string = PANEL_CLIENT_ID,
    planFingerprint?: string,
    pathCheckRequestId?: string
  ): Promise<void> {
    const pm = postMessage ?? this.postMessage;
    const manager = this.getManager();
    if (!manager) {
      this.sendSaveFailure(pm, "No workflow manager available.", requestId);
      return;
    }

    const workingFilePath = this.getViewedWorkingFilePath(clientId, address);

    if (!workingFilePath) {
      this.sendSaveFailure(
        pm,
        "The viewed workflow changed before Save completed.",
        requestId
      );
      return;
    }

    try {
      const clean = await this.readAuthoredWorkflowForSave(
        workingFilePath,
        address
      );
      const absolutePath = await this.resolveSafeExportPath(filePath);
      const analysis = await this.analyzeSaveBundle(
        clean,
        absolutePath,
        false,
        clientId,
        manager
      );
      const actualFingerprint = getBundlePlanFingerprint(analysis.plan);
      const requiresBundleApproval =
        analysis.plan.copies.length > 0 ||
        analysis.plan.inlines.length > 0 ||
        analysis.plan.pruneCandidates.length > 0 ||
        analysis.plan.blockers.length > 0;
      if (
        (planFingerprint !== undefined &&
          planFingerprint !== actualFingerprint) ||
        (planFingerprint === undefined && requiresBundleApproval)
      ) {
        this.sendSavePathChecked(
          pm,
          pathCheckRequestId ?? requestId,
          filePath,
          address,
          await this.pathExists(absolutePath),
          {
            bundlePreview: this.getBundlePreview(analysis),
            ...(planFingerprint !== undefined
              ? { planChanged: true }
              : { error: "A current bundle preview is required." }),
          }
        );
        return;
      }
      if (analysis.plan.blockers.length > 0) {
        throw new Error(this.getBundleBlockerMessage(analysis.plan.blockers));
      }

      const serialized = serializeWorkflowDocument(analysis.workflow, format);

      // Re-run the exact preflight immediately before the write. The dialog's
      // warning is advisory and may now be stale; this remains the authority.
      await this.resolveSafeExportPath(filePath);
      if (!this.getViewedWorkingFilePath(clientId, address)) {
        throw new Error("The viewed workflow changed before Save completed.");
      }
      const writeResult = await writeWorkflowBundle({
        workflowPath: absolutePath,
        serializedWorkflow: serialized,
        plan: analysis.plan,
      });
      for (const warning of writeResult.warnings) {
        Log.warn(
          `[WorkflowLibraryHandlers] Save As bundle warning: ${warning}`
        );
      }

      Log.info(`[WorkflowLibraryHandlers] Saved workflow to: ${absolutePath}`);

      // Remember this directory so the next unsaved workflow's Save As
      // defaults here instead of the repo root.
      await this.workspaceState.update(
        LAST_EXPORT_DIR_KEY,
        path.dirname(absolutePath)
      );

      pm({
        type: MESSAGE_TYPES.WORKFLOW_SAVED,
        requestId,
        filePath: absolutePath,
        ...(writeResult.warnings.length > 0
          ? { warnings: writeResult.warnings }
          : {}),
      });
    } catch (error) {
      const msg = getErrorMessage(error);
      Log.error("[WorkflowLibraryHandlers] Failed to save workflow:", error);
      this.sendSaveFailure(pm, msg, requestId);
    }
  }

  /**
   * Handle SAVE_WORKFLOW_AS_TEMPLATE from the webview.
   * Snapshots the current working file's values (same field allowlist as
   * `handleSaveWorkflow`) into a new custom template.
   */
  async handleSaveWorkflowAsTemplate(
    requestId: string,
    address: WorkflowViewAddress,
    name: string,
    scope: TemplateScope,
    format: WorkflowFileFormat,
    postMessage?: PostMessageFn,
    clientId: string = PANEL_CLIENT_ID
  ): Promise<void> {
    const pm = postMessage ?? this.postMessage;
    const manager = this.getManager();
    if (!manager) {
      this.sendSaveFailure(pm, "No workflow manager available.", requestId);
      return;
    }

    const workingFilePath = this.getViewedWorkingFilePath(clientId, address);

    if (!workingFilePath) {
      this.sendSaveFailure(
        pm,
        "The viewed workflow changed before template export completed.",
        requestId
      );
      return;
    }

    try {
      const workingFile = await readJsonFile(workingFilePath);
      const clean = buildAuthoredWorkflow(workingFile);
      const analysis = await this.analyzeSaveBundle(
        clean,
        undefined,
        true,
        clientId,
        manager
      );
      if (analysis.plan.blockers.length > 0) {
        throw new Error(this.getBundleBlockerMessage(analysis.plan.blockers));
      }

      const templatePath = await this.templateManager.saveWorkflowAsTemplate(
        name,
        scope,
        analysis.workflow,
        format
      );

      for (const warning of analysis.plan.warnings) {
        Log.warn(
          `[WorkflowLibraryHandlers] Template export warning: ${warning.message}`
        );
      }

      const templates = await this.templateManager.getAvailableTemplates();
      const created = templates.find((t) => t.path === templatePath);

      pm({
        type: MESSAGE_TYPES.WORKFLOW_SAVED_AS_TEMPLATE,
        requestId,
        templates: this.toWireTemplates(templates),
        templateId: created?.id,
      });
    } catch (error) {
      const msg = getErrorMessage(error);
      Log.error(
        "[WorkflowLibraryHandlers] Failed to save workflow as template:",
        error
      );
      this.sendSaveFailure(pm, msg, requestId);
    }
  }

  // ============================================================================
  // Export Output
  // ============================================================================

  async handleExportOutput(
    content: string,
    fileName?: string,
    postMessage?: PostMessageFn
  ): Promise<void> {
    const pm = postMessage ?? this.postMessage;
    try {
      let baseName = fileName || "ctrlyoke-output";
      baseName = baseName
        .replace(/\.ctrlyoke\.(ya?ml|json)$/i, "")
        .replace(/\.prompt\.md$/i, "");
      if (!baseName.endsWith(".md")) {
        baseName += ".md";
      }

      const workspaceRoot = this.workspaceRoot;
      let defaultPath: string;
      if (workspaceRoot) {
        const outputDir = path.join(
          workspaceRoot,
          PATH_CONSTANTS.CTRLYOKE_DIR,
          "output"
        );
        await fs.mkdir(outputDir, { recursive: true });
        defaultPath = path.join(outputDir, baseName);
      } else {
        defaultPath = path.resolve(baseName);
      }

      Log.debug(
        `[WorkflowLibraryHandlers] handleExportOutput: requesting save path, defaultPath=${defaultPath}, contentLength=${content.length}`
      );

      const selectedPath = await this.hostActions.selectWorkspacePath?.({
        kind: PATH_SELECTION_KINDS.SAVE,
        title: "Export Output",
        defaultPath,
        filters: {
          "Markdown Files": ["md"],
          "Text Files": ["txt"],
          "All Files": ["*"],
        },
      });

      if (selectedPath) {
        await fs.writeFile(selectedPath, content, "utf-8");
      } else {
        Log.debug(
          "[WorkflowLibraryHandlers] handleExportOutput: save dialog cancelled by user"
        );
      }
    } catch (error) {
      const msg = getErrorMessage(error);
      Log.error("[WorkflowLibraryHandlers] Failed to export output:", error);
      this.sendActionFailure(
        pm,
        "export output",
        `Failed to export output: ${msg}`
      );
    }
  }

  // ============================================================================
  // New Workflow / Template Modal
  // ============================================================================

  /** Wire shape sent to the webview for each template — shared by every message that lists templates. */
  private toWireTemplates(templates: TemplateInfo[]) {
    return templates.map((t) => ({
      id: t.id,
      name: t.name,
      description: t.description,
      variables: t.variables,
      isBuiltIn: t.isBuiltIn,
      source: t.source,
      ...(t.communityInstallFile
        ? { communityInstallFile: t.communityInstallFile }
        : {}),
    }));
  }

  async handleNewWorkflow(postMessage?: PostMessageFn): Promise<void> {
    const pm = postMessage ?? this.postMessage;
    try {
      const templates = await this.templateManager.getAvailableTemplates();
      const defaultTemplateId = ConfigurationUtils.getDefaultWorkflowTemplate();
      const defaultTemplateSource =
        ConfigurationUtils.getDefaultWorkflowTemplateSource();

      pm({
        type: MESSAGE_TYPES.OPEN_NEW_WORKFLOW_MODAL,
        templates: this.toWireTemplates(templates),
        defaultTemplateId,
        defaultTemplateSource,
      });
    } catch (error) {
      const errorMsg = getErrorMessage(error);
      this.sendActionFailure(
        pm,
        "load templates",
        `Failed to load templates: ${errorMsg}`
      );
    }
  }

  /** Check whether a scope contains a legacy copy that could be marked. */
  hasUnmarkedCommunityInstallCandidate(
    templateName: string,
    scope: TemplateScope,
    expectedFile: string
  ): Promise<boolean> {
    return this.templateManager.hasUnmarkedCommunityInstallCandidate(
      templateName,
      scope,
      expectedFile
    );
  }

  /** Install downloaded template content as a custom template. */
  installTemplateContent(
    templateName: string,
    scope: TemplateScope,
    format: WorkflowFileFormat,
    content: string,
    communityInstallFile?: string
  ): Promise<{ path: string; templateId: string }> {
    return this.templateManager.installTemplateContent(
      templateName,
      scope,
      format,
      content,
      communityInstallFile
    );
  }

  markLegacyCommunityInstall(
    templateName: string,
    scope: TemplateScope,
    format: WorkflowFileFormat,
    expectedFile: string,
    libraryContent: string
  ): Promise<boolean> {
    return this.templateManager.markLegacyCommunityInstall(
      templateName,
      scope,
      format,
      expectedFile,
      libraryContent
    );
  }

  /** Delete one installed custom template; returns the deleted file's path. */
  uninstallCustomTemplate(
    templateName: string,
    scope: TemplateScope
  ): Promise<string> {
    return this.templateManager.uninstallCustomTemplate(templateName, scope);
  }

  uninstallCommunityTemplate(
    name: string,
    scope: TemplateScope
  ): Promise<string> {
    return this.templateManager.uninstallCommunityTemplate(name, scope);
  }

  /**
   * Clear every saved variable value for one template, in both User and
   * Workspace settings. Only a scope that holds values is written, so a
   * missing workspace never fails the call.
   */
  async clearTemplateVariableDefaults(
    templateId: string,
    postMessage?: PostMessageFn
  ): Promise<void> {
    for (const scope of [SETTING_SCOPES.USER, SETTING_SCOPES.WORKSPACE]) {
      const saved = configService.getScoped("templates", scope)
        ?.variableDefaults?.[templateId];
      const names = Object.keys(saved ?? {});
      if (names.length === 0) continue;
      await this.handleSetTemplateVariableDefaults(
        templateId,
        Object.fromEntries(names.map((name) => [name, null])),
        scope,
        postMessage
      );
    }
  }

  /** Load template metadata without opening the New Workflow modal. */
  async handleTemplateCatalogRequest(
    postMessage?: PostMessageFn
  ): Promise<void> {
    const pm = postMessage ?? this.postMessage;
    try {
      const templates = await this.templateManager.getAvailableTemplates();
      pm({
        type: MESSAGE_TYPES.TEMPLATE_CATALOG_LOADED,
        templates: this.toWireTemplates(templates),
      });
    } catch (error) {
      Log.error(
        "[WorkflowLibraryHandlers] Failed to load template catalog:",
        error
      );
      this.sendActionFailure(
        pm,
        "load templates",
        `Failed to load templates: ${getErrorMessage(error)}`
      );
    }
  }

  async handleTemplateSelected(
    templateId: string,
    postMessage?: PostMessageFn
  ): Promise<void> {
    const pm = postMessage ?? this.postMessage;
    try {
      const template = await this.templateManager.getTemplateInfo(templateId);
      pm({
        type: MESSAGE_TYPES.TEMPLATE_INFO,
        template,
      });
    } catch (error) {
      Log.error("[WorkflowLibraryHandlers] Failed to load template:", error);
    }
  }

  async handleSetDefaultTemplate(
    templateId: string,
    scope: SettingWriteScope,
    postMessage?: PostMessageFn
  ): Promise<void> {
    const pm = postMessage ?? this.postMessage;
    try {
      await ConfigurationUtils.setDefaultWorkflowTemplate(templateId, scope);
      const defaultTemplateId = ConfigurationUtils.getDefaultWorkflowTemplate();
      const defaultTemplateSource =
        ConfigurationUtils.getDefaultWorkflowTemplateSource();

      pm({
        type: MESSAGE_TYPES.DEFAULT_TEMPLATE_SET,
        templateId,
        defaultTemplateId,
        defaultTemplateSource,
        scope,
      });
    } catch (error) {
      Log.error(
        "[WorkflowLibraryHandlers] Failed to set default template:",
        error
      );
    }
  }

  async handleSetTemplateVariableDefaults(
    templateId: string,
    values: Record<string, string | null>,
    scope: SettingWriteScope,
    postMessage?: PostMessageFn
  ): Promise<void> {
    const pm = postMessage ?? this.postMessage;
    // Each write reads the scope's current values and writes them back, so two
    // messages in flight (a text field's blur plus a click) must not interleave.
    return this.templateVariableDefaultsQueue.enqueue(() =>
      this.writeTemplateVariableDefaults(templateId, values, scope, pm)
    );
  }

  private async writeTemplateVariableDefaults(
    templateId: string,
    values: Record<string, string | null>,
    scope: SettingWriteScope,
    pm: PostMessageFn
  ): Promise<void> {
    try {
      const template = await this.templateManager.getTemplateInfo(templateId);
      const clearsOnly = Object.values(values).every((value) => value === null);
      // Saved values for a template that no longer exists can still be cleared.
      if (!template && !clearsOnly) {
        throw new Error(`Unknown template: ${templateId}`);
      }

      const userSettings = configService.getScoped(
        "templates",
        SETTING_SCOPES.USER
      );
      const workspaceSettings = configService.getScoped(
        "templates",
        SETTING_SCOPES.WORKSPACE
      );
      // A pin is kept even when it equals the template's current default: the
      // template can change later, and the user asked for this value.
      const nextValues = {
        ...(scope === SETTING_SCOPES.USER
          ? userSettings?.variableDefaults?.[templateId]
          : workspaceSettings?.variableDefaults?.[templateId]),
      };
      for (const [name, value] of Object.entries(values)) {
        if (value === null) {
          delete nextValues[name];
        } else {
          nextValues[name] = value;
        }
      }

      const variableDefaults = {
        ...(scope === SETTING_SCOPES.USER
          ? userSettings?.variableDefaults
          : workspaceSettings?.variableDefaults),
      };
      if (Object.keys(nextValues).length === 0) {
        delete variableDefaults[templateId];
      } else {
        variableDefaults[templateId] = nextValues;
      }
      await configService.set(
        "templates.variableDefaults",
        variableDefaults,
        scope
      );

      const templates = await this.templateManager.getAvailableTemplates();
      pm({
        type: MESSAGE_TYPES.TEMPLATE_VARIABLE_DEFAULTS_SET,
        templates: this.toWireTemplates(templates),
        templateId,
        variableNames: Object.keys(values),
        scope,
      });
    } catch (error) {
      Log.error(
        "[WorkflowLibraryHandlers] Failed to set template variable defaults:",
        error
      );
    }
  }

  async handleCreateWorkflow(
    message: any,
    clientId: string,
    postMessage?: PostMessageFn
  ): Promise<boolean> {
    const pm = postMessage ?? this.postMessage;
    const { templateId, variables, filename, runAfter } = message;

    try {
      const promptFile = await this.templateManager.createWorkflow(
        templateId,
        variables || {}
      );

      const orchestrator = this.getManager();
      if (!orchestrator) {
        throw new Error("No active workspace");
      }

      const instance = await orchestrator.createWorkflowFromTemplateForClient(
        promptFile,
        filename,
        pm,
        clientId
      );

      pm({
        type: MESSAGE_TYPES.WORKFLOW_CREATED,
        filePath: instance.getSummary().workingFilePath,
      });

      if (runAfter) {
        await orchestrator.executeWorkflow(instance.id);
      }

      return true;
    } catch (error) {
      const errorMsg = getErrorMessage(error);
      pm({
        type: MESSAGE_TYPES.WORKFLOW_CREATED,
        error: errorMsg,
      });
      return false;
    }
  }

  /**
   * Create a custom template entirely from webview-supplied input — no native VS
   * Code dialogs. This is what the "New template..." accordion in TemplateModal
   * posts; it must work identically for the VS Code webview and hosted browser
   * clients, including the Command Palette's `ctrlyoke.createNewTemplate`
   * command, which opens this same modal path.
   */
  async handleCreateCustomTemplate(
    name: string,
    scope: TemplateScope,
    format: WorkflowFileFormat,
    baseTemplateId: string,
    postMessage?: PostMessageFn
  ): Promise<void> {
    const pm = postMessage ?? this.postMessage;
    try {
      const templatePath = await this.templateManager.createCustomTemplate(
        name,
        scope,
        format,
        baseTemplateId
      );

      // Best-effort editor convenience for desktop VS Code users; irrelevant to
      // (and safely ignored by) hosted browser clients.
      try {
        await this.hostActions.openWorkspaceTarget({ path: templatePath });
      } catch (openError) {
        Log.warn(
          `[WorkflowLibraryHandlers] Failed to open newly created template: ${openError}`
        );
      }

      const templates = await this.templateManager.getAvailableTemplates();
      const created = templates.find((t) => t.path === templatePath);

      pm({
        type: MESSAGE_TYPES.CUSTOM_TEMPLATE_CREATED,
        templates: this.toWireTemplates(templates),
        templateId: created?.id,
      });
    } catch (error) {
      const errorMsg = getErrorMessage(error);
      pm({
        type: MESSAGE_TYPES.CUSTOM_TEMPLATE_CREATED,
        error: errorMsg,
      });
    }
  }

  /**
   * Resolve a native picker result into a workspace-relative,
   * forward-slash-normalized path (portable across platforms and valid in
   * prompt file @path references). Returns undefined when the dialog was
   * cancelled. Shared by `handleBrowseTemplateFile` and
   * `handleBrowseSaveLocation` so the two native dialogs normalize identically.
   */
  private resolveDialogSelection(
    selectedPath: string | undefined,
    workspaceRoot: string | undefined
  ): string | undefined {
    if (!selectedPath) {
      return undefined;
    }
    let resolvedPath = selectedPath;
    // `isPathWithinDirectory` rather than a raw `startsWith`: the dialog returns
    // a VS Code `fsPath` (lowercase drive letter) while `workspaceRoot` may carry
    // OS-native casing, and the shared helper also rejects sibling-prefix matches
    // like `C:\dev\ctrlyoke-evil`. Case-folding preserves length, so the slice
    // below stays correct.
    if (workspaceRoot && isPathWithinDirectory(resolvedPath, workspaceRoot)) {
      resolvedPath = resolvedPath
        .slice(workspaceRoot.length)
        .replace(/^[\\/]/, "");
    }
    return resolvedPath.replace(/\\/g, "/");
  }

  async handleBrowseTemplateFile(
    variable: string,
    fileFilter?: string[],
    postMessage?: PostMessageFn,
    selectFolder?: boolean
  ): Promise<void> {
    const pm = postMessage ?? this.postMessage;
    const workspaceRoot = this.workspaceRoot;
    const fileExtensions =
      !selectFolder && fileFilter?.length
        ? extractExtensionsFromGlobs(fileFilter)
        : undefined;

    const lastBrowseDirectory = this.workspaceState.get<string>(
      LAST_TEMPLATE_BROWSE_DIR_KEY
    );

    const selectPath = this.hostActions.selectWorkspacePath;
    if (!selectPath) {
      const unsupported = {
        status: DASHBOARD_ACTION_RESULT_STATUSES.UNSUPPORTED,
      } as const;
      Log.debug(
        `[WorkflowLibraryHandlers] Native template picker unavailable (${unsupported.status}); browser picker remains active.`
      );
      return;
    }
    const selectedPath = await selectPath({
      kind: selectFolder
        ? PATH_SELECTION_KINDS.FOLDER
        : PATH_SELECTION_KINDS.FILE,
      title: selectFolder
        ? `Select folder for {${variable}}`
        : `Select file for {${variable}}`,
      defaultPath: lastBrowseDirectory ?? workspaceRoot,
      filters: selectFolder
        ? undefined
        : {
            ...(fileExtensions?.length
              ? { "Spec / Design Files": fileExtensions }
              : {}),
            "All Files": ["*"],
          },
    });

    const filePath = this.resolveDialogSelection(selectedPath, workspaceRoot);
    if (selectedPath && filePath !== undefined) {
      await this.workspaceState.update(
        LAST_TEMPLATE_BROWSE_DIR_KEY,
        selectFolder ? selectedPath : path.dirname(selectedPath)
      );
      pm({
        type: MESSAGE_TYPES.TEMPLATE_FILE_SELECTED,
        variable,
        path: filePath,
      });
    }
  }

  /**
   * Handle BROWSE_SAVE_LOCATION from the webview (VS Code panel only — the
   * hosted browser client opens the web FileBrowserModal instead, since a
   * native dialog would open invisibly on the host's screen).
   */
  async handleBrowseSaveLocation(
    postMessage?: PostMessageFn,
    defaultDir?: string
  ): Promise<void> {
    const pm = postMessage ?? this.postMessage;
    const workspaceRoot = this.workspaceRoot;

    let defaultPath: string | undefined;
    if (defaultDir) {
      defaultPath =
        path.isAbsolute(defaultDir) || !workspaceRoot
          ? defaultDir
          : path.join(workspaceRoot, defaultDir);
    } else if (workspaceRoot) {
      defaultPath = workspaceRoot;
    }

    const selectPath = this.hostActions.selectWorkspacePath;
    if (!selectPath) {
      const unsupported = {
        status: DASHBOARD_ACTION_RESULT_STATUSES.UNSUPPORTED,
      } as const;
      Log.debug(
        `[WorkflowLibraryHandlers] Native save-location picker unavailable (${unsupported.status}); browser picker remains active.`
      );
      return;
    }
    const selectedPath = await selectPath({
      kind: PATH_SELECTION_KINDS.FOLDER,
      defaultPath,
      title: "Select Save Location",
    });

    const dirPath = this.resolveDialogSelection(selectedPath, workspaceRoot);
    if (dirPath !== undefined) {
      pm({
        type: MESSAGE_TYPES.SAVE_LOCATION_SELECTED,
        path: dirPath,
      });
    }
  }

  // ============================================================================
  // Workflow Name
  // ============================================================================

  async handleUpdateWorkflowName(
    message: any,
    updateWorkflowNameFn: (name: string) => void,
    clientId: string = PANEL_CLIENT_ID
  ): Promise<void> {
    const manager = this.getManager();
    if (!manager) {
      Log.error(
        "[WorkflowLibraryHandlers] WorkflowOrchestrator not initialized"
      );
      return;
    }

    const { workflowName } = message;
    await manager.updateWorkflowName(
      message.mutation as
        | import("../types/WebviewMessageTypes").WorkflowDefinitionMutation
        | undefined,
      workflowName,
      clientId
    );
    updateWorkflowNameFn(workflowName);
  }

  // ============================================================================
  // Recent Workflows
  // ============================================================================

  /**
   * @param joinInFlight Share a scan already under way (a client asking). A
   * resend after this serializer's own history mutation leaves it false: a
   * scan begun before that write would put the deleted row back.
   */
  async handleGetRecentWorkflows(
    replyPostMessage?: PostMessageFn,
    joinInFlight = false
  ): Promise<void> {
    const pm = replyPostMessage ?? this.postMessage;
    try {
      const workspaceRoot = this.workspaceRoot;
      const list = workspaceRoot
        ? await this.recentWorkflowCatalog.list(workspaceRoot, {
            fresh: !joinInFlight,
          })
        : { workflows: [], seq: nextRecentWorkflowsSequence() };
      pm({
        type: MESSAGE_TYPES.RECENT_WORKFLOWS,
        ...list,
        hostTimeZone: localTimeZone(),
      });
    } catch (error) {
      Log.error(
        "[WorkflowLibraryHandlers] Failed to get recent workflows:",
        error
      );
      pm({
        type: MESSAGE_TYPES.RECENT_WORKFLOWS,
        workflows: [],
        hostTimeZone: localTimeZone(),
      });
    }
  }

  async handleLoadWorkflow(
    message: any,
    postMessage?: PostMessageFn
  ): Promise<void> {
    const pm = postMessage ?? this.postMessage;
    const { filePath } = message;

    try {
      await this.getManager()?.loadWorkingFile(filePath);
    } catch (error) {
      Log.error("[WorkflowLibraryHandlers] Failed to load workflow:", error);
      this.sendActionFailure(
        pm,
        "load workflow",
        `Failed to load workflow: ${getErrorMessage(error)}`
      );
    }
  }

  async handleToggleFavorite(address: WorkflowViewAddress): Promise<void> {
    try {
      const workspaceRoot = this.workspaceRoot;
      if (!workspaceRoot) return;
      await this.lineageRepository.updateDescriptorMetadata(
        workspaceRoot,
        address.workflowKey,
        (descriptor) => ({ ...descriptor, isFavorite: !descriptor.isFavorite })
      );
    } catch (error) {
      Log.error(
        "[WorkflowLibraryHandlers] Failed to toggle workflow favorite:",
        error
      );
    }
  }

  async handleSetSchedule(
    address: WorkflowViewAddress,
    input: {
      enabled: boolean;
      trigger: WorkflowSchedule["trigger"];
      until?: string;
      timeZone?: string;
    },
    postMessage: PostMessageFn = this.postMessage
  ): Promise<void> {
    const workspaceRoot = this.workspaceRoot;
    if (!workspaceRoot) return;
    const validation = validateWorkflowSchedule({
      ...input,
      hostId: currentScheduleHostId(),
      timeZone: input.timeZone ?? localTimeZone(),
    });
    if (typeof validation === "string") {
      this.sendActionFailure(postMessage, "set workflow schedule", validation);
      return;
    }
    try {
      await this.lineageRepository.updateDescriptor(
        workspaceRoot,
        address.workflowKey,
        (descriptor) => {
          const updated = { ...descriptor, schedule: validation };
          delete updated.scheduleNextRunAt;
          delete updated.scheduleLastMissedAt;
          return updated;
        }
      );
      await this.getManager()?.refreshSchedule(address.workflowKey);
      await this.handleGetRecentWorkflows(postMessage);
    } catch (error) {
      Log.error(
        "[WorkflowLibraryHandlers] Failed to set workflow schedule:",
        error
      );
      this.sendActionFailure(
        postMessage,
        "set workflow schedule",
        `Failed to set workflow schedule: ${getErrorMessage(error)}`
      );
    }
  }

  async handleClearSchedule(
    address: WorkflowViewAddress,
    postMessage: PostMessageFn = this.postMessage
  ): Promise<void> {
    const workspaceRoot = this.workspaceRoot;
    if (!workspaceRoot) return;
    try {
      await this.lineageRepository.updateDescriptor(
        workspaceRoot,
        address.workflowKey,
        (descriptor) => {
          const {
            schedule: _schedule,
            scheduleNextRunAt: _next,
            scheduleLastMissedAt: _missed,
            ...rest
          } = descriptor;
          return rest;
        }
      );
      await this.getManager()?.refreshSchedule(address.workflowKey);
      await this.handleGetRecentWorkflows(postMessage);
    } catch (error) {
      Log.error(
        "[WorkflowLibraryHandlers] Failed to clear workflow schedule:",
        error
      );
      this.sendActionFailure(
        postMessage,
        "clear workflow schedule",
        `Failed to clear workflow schedule: ${getErrorMessage(error)}`
      );
    }
  }

  private resolveHistoryWorkspaceRoot(): string | undefined {
    return this.workspaceRoot;
  }

  private readonly isLineageExecuting = (workflowKey: WorkflowKey): boolean =>
    this.getManager()?.isLineageExecuting(workflowKey) ?? false;

  /**
   * Clear all history: moves every lineage that is not live into one Recently
   * deleted entry. Refused without the typed confirmation phrase, so no client
   * can wipe history with a single untyped message.
   */
  async handleClearWorkflowHistory(
    confirmation: unknown,
    postMessage: PostMessageFn = this.postMessage,
    clientId: string = PANEL_CLIENT_ID
  ): Promise<ReadonlySet<WorkflowKey>> {
    if (confirmation !== CLEAR_HISTORY_CONFIRMATION_PHRASE) {
      Log.warn(
        `[WorkflowLibraryHandlers] Refused Clear all history from ${clientId}: confirmation phrase missing`
      );
      this.sendActionFailure(
        postMessage,
        "clear workflow history",
        "Clear all history needs its confirmation phrase. Use Settings → General → Run History."
      );
      return NO_WORKFLOW_KEYS;
    }
    const workspaceRoot = this.resolveHistoryWorkspaceRoot();
    if (!workspaceRoot) {
      return NO_WORKFLOW_KEYS;
    }
    Log.info(
      `[WorkflowLibraryHandlers] Clear all history requested by ${clientId}`
    );
    try {
      const { entry, skippedLive, failed } = await new HistoryTrashRepository(
        workspaceRoot
      ).trashAllLineages(clientId, this.isLineageExecuting);
      if (entry) {
        postMessage(toHistoryTrashedMessage(entry));
        for (const item of entry.items) {
          this.getManager()?.forgetRunActivity?.(item.workflowKey);
        }
      }
      if (failed.length > 0) {
        this.sendActionFailure(
          postMessage,
          "clear workflow history",
          `${failed.length} ${failed.length === 1 ? "workflow was" : "workflows were"} in use and left in place.`
        );
      }
      if (skippedLive.length > 0) {
        Log.info(
          `[WorkflowLibraryHandlers] Clear all history kept live workflows: ${skippedLive.join(", ")}`
        );
      }
      await this.handleGetRecentWorkflows(postMessage);
      return new Set(entry?.items.map((item) => item.workflowKey));
    } catch (error) {
      Log.error(
        "[WorkflowLibraryHandlers] Failed to clear workflow history:",
        error
      );
      this.sendActionFailure(
        postMessage,
        "clear workflow history",
        `Failed to clear workflow history: ${getErrorMessage(error)}`
      );
      return NO_WORKFLOW_KEYS;
    }
  }

  /** Counts what Clear all history would move, for its confirmation dialog. */
  async handleHistoryClearPreview(
    requestId: string,
    postMessage: PostMessageFn = this.postMessage
  ): Promise<void> {
    const workspaceRoot = this.resolveHistoryWorkspaceRoot();
    try {
      if (!workspaceRoot) {
        throw new Error("Open a workspace to manage its run history.");
      }
      const preview = await new HistoryTrashRepository(
        workspaceRoot
      ).previewClearAll(this.isLineageExecuting);
      postMessage({
        type: MESSAGE_TYPES.HISTORY_CLEAR_PREVIEW,
        requestId,
        preview,
      });
    } catch (error) {
      postMessage({
        type: MESSAGE_TYPES.HISTORY_CLEAR_PREVIEW,
        requestId,
        error: getErrorMessage(error),
      });
    }
  }

  /**
   * Handle REMOVE_WORKFLOW_HISTORY: moves one addressed lineage to Recently
   * deleted, refusing a live one. Returns whether it was moved.
   */
  async handleRemoveWorkflowHistory(
    address: WorkflowViewAddress,
    postMessage: PostMessageFn = this.postMessage,
    clientId: string = PANEL_CLIENT_ID
  ): Promise<boolean> {
    const workspaceRoot = this.resolveHistoryWorkspaceRoot();
    if (!workspaceRoot) {
      return false;
    }
    try {
      const entry = await new HistoryTrashRepository(
        workspaceRoot
      ).trashLineage(address.workflowKey, clientId, this.isLineageExecuting);
      if (entry) {
        postMessage(toHistoryTrashedMessage(entry));
        this.getManager()?.forgetRunActivity?.(address.workflowKey);
      }
      return entry !== undefined;
    } catch (error) {
      Log.warn(
        `[WorkflowLibraryHandlers] handleRemoveWorkflowHistory: could not delete ${address.workflowKey}: ${getErrorMessage(error)}`
      );
      this.sendActionFailure(
        postMessage,
        "delete workflow history",
        getErrorMessage(error)
      );
      // The client removed the row optimistically; send the real list back.
      await this.handleGetRecentWorkflows(postMessage);
      return false;
    }
  }

  /** Recently deleted, newest first, for the settings view. */
  async handleHistoryTrashList(
    postMessage: PostMessageFn = this.postMessage
  ): Promise<void> {
    const workspaceRoot = this.resolveHistoryWorkspaceRoot();
    const retentionDays = ConfigurationUtils.getTrashRetentionDays();
    const entries = workspaceRoot
      ? await new HistoryTrashRepository(workspaceRoot).list(retentionDays)
      : [];
    postMessage({
      type: MESSAGE_TYPES.HISTORY_TRASH_LIST,
      entries,
      retentionDays,
      totalBytes: entries.reduce((total, entry) => total + entry.bytes, 0),
    });
  }

  /** Restores, purges, or empties Recently deleted, then resends the list. */
  async handleHistoryTrashAction(
    action: HistoryTrashAction,
    request: { entryId?: unknown; confirmation?: unknown },
    postMessage: PostMessageFn = this.postMessage,
    clientId: string = PANEL_CLIENT_ID
  ): Promise<void> {
    const entryId =
      typeof request.entryId === "string" &&
      WorkflowPaths.isValidTrashEntryId(request.entryId)
        ? request.entryId
        : undefined;
    const reply = (
      ok: boolean,
      message: string,
      workflowKeys?: WorkflowKey[]
    ) =>
      postMessage({
        type: MESSAGE_TYPES.HISTORY_TRASH_RESULT,
        action,
        ...(entryId ? { entryId } : {}),
        ok,
        message,
        ...(workflowKeys ? { workflowKeys } : {}),
      });
    try {
      const workspaceRoot = this.resolveHistoryWorkspaceRoot();
      if (!workspaceRoot) {
        throw new Error("Open a workspace to manage its run history.");
      }
      const trash = new HistoryTrashRepository(workspaceRoot);
      switch (action) {
        case HISTORY_TRASH_ACTIONS.RESTORE: {
          if (!entryId) throw new Error(TRASH_ENTRY_GONE_MESSAGE);
          const restored = await trash.restore(entryId);
          reply(
            true,
            describeRestoreResult(restored),
            restored.restoredWorkflowKeys
          );
          await this.getManager()?.refreshRunViewsForLineages?.(
            restored.restoredWorkflowKeys,
            postMessage,
            clientId,
            true
          );
          await this.handleGetRecentWorkflows(postMessage);
          break;
        }
        case HISTORY_TRASH_ACTIONS.PURGE:
          if (!entryId) throw new Error(TRASH_ENTRY_GONE_MESSAGE);
          await trash.purge(entryId, `requested by ${clientId}`);
          reply(true, "Permanently deleted");
          break;
        case HISTORY_TRASH_ACTIONS.EMPTY: {
          if (request.confirmation !== EMPTY_TRASH_CONFIRMATION_PHRASE) {
            throw new Error(
              "Emptying Recently deleted needs its confirmation phrase."
            );
          }
          const count = await trash.purgeAll(`emptied by ${clientId}`);
          reply(
            true,
            `Permanently deleted ${count} ${count === 1 ? "item" : "items"}`
          );
          break;
        }
      }
    } catch (error) {
      Log.warn(
        `[WorkflowLibraryHandlers] Recently deleted ${action} failed: ${getErrorMessage(error)}`
      );
      reply(false, getErrorMessage(error));
    }
    await this.handleHistoryTrashList(postMessage);
  }

  // ============================================================================
  // Run History
  // ============================================================================

  /** Stable-address deletion with deterministic client fallback. */
  async handleDeleteRunByAddress(
    address: Extract<WorkflowViewAddress, { kind: "run" }>,
    postMessage?: PostMessageFn,
    clientId: string = PANEL_CLIENT_ID
  ): Promise<void> {
    const pm = postMessage ?? this.postMessage;
    const manager = this.getManager();
    if (!manager) return;
    // Deleting a child run is not a direct action yet; refuse it rather
    // than delete the root run its address hangs from.
    await manager.deleteRunAtAddress(
      requireTopLevelRunView(address, "delete"),
      pm,
      clientId
    );
  }

  /** Deletes every non-executing run of an explicit lineage (run-navigation panel). */
  async handleDeleteAllRunsForLineage(
    workflowKey: WorkflowKey,
    postMessage?: PostMessageFn,
    clientId: string = PANEL_CLIENT_ID
  ): Promise<void> {
    const pm = postMessage ?? this.postMessage;
    const manager = this.getManager();
    if (!manager) return;
    await manager.deleteAllRunsForLineage(workflowKey, pm, clientId);
  }
}
