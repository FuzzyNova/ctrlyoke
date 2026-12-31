import { expandStepPresetReferences } from "../types/StepPresetLinks";
import * as path from "path";
import * as fs from "fs";
import { fileURLToPath } from "url";
import { getErrorMessage, hasErrnoCode } from "../utils/ErrorUtils";
import type {
  DashboardHostActions,
  FileWatcherFactory,
} from "../core/HostPorts";
import {
  ATOMIC_REFERENCE_KINDS,
  DASHBOARD_ACTION_RESULT_STATUSES,
  MESSAGE_TYPES,
  HARNESS_IDS,
  type HarnessId,
  PANEL_CLIENT_ID,
  EXTERNAL_FILE_TRUST_RESULTS,
  PARENT_OUTPUT_PREVIEW_NOTE,
  MAX_PASTED_IMAGE_BYTES,
  NODE_ERROR_CODES,
  mimeTypeToImageExtension,
  imageExtensionToMimeType,
  type AtomicReferenceKind,
  SETTING_SCOPES,
  type SettingWriteScope,
  PROMPT_FILE_RESOLUTION_STATUSES,
  REFERENCE_PATH_BASES,
  COMPLETION_TRIGGERS,
  COMPLETION_ITEM_KINDS,
  WORKSPACE_ENTRY_KINDS,
  WORKSPACE_FILE_INDEX_STATES,
  type WorkflowDocumentIssueSeverity,
} from "../types/DashboardConstants";
import { configService } from "../config/CtrlYokeConfigService";
import { HarnessAdapterUtils } from "../core/harness/shared/HarnessAdapterUtils";
import {
  getHarnessFlagCompletions,
  type HarnessFlagCompletion,
} from "../core/harness/shared/HarnessFlagHelpParser";
import { CopilotHarnessAdapter } from "../core/harness/copilot/CopilotHarnessAdapter";
import { ClaudeHarnessAdapter } from "../core/harness/claude/ClaudeHarnessAdapter";
import { CodexHarnessAdapter } from "../core/harness/codex/CodexHarnessAdapter";
import { OpenCodeHarnessAdapter } from "../core/harness/opencode/OpenCodeHarnessAdapter";
import { QwenHarnessAdapter } from "../core/harness/qwen/QwenHarnessAdapter";
import { AntigravityHarnessAdapter } from "../core/harness/antigravity/AntigravityHarnessAdapter";
import {
  attachmentTooLargeMessage,
  TempFileManager,
} from "../utils/TempFileManager";
import { sanitizeFileName } from "../utils/SafePathSegment";
import { buildPromptFileReferenceValue } from "../utils/ContextReferenceBuilder";
import {
  isPathWithinAnyDirectory,
  RealpathContainmentChecker,
} from "../utils/PathSecurity";
import { isValidLineRange } from "../utils/LineRangeUtils";
import { splitLines } from "../utils/TextLines";
import { createUserFileAccessCheck } from "../utils/UserFileAccess";
import { type FileOpenTarget } from "./ExternalFileTrustPrompt";
import { confirmExternalFileTrust } from "./ExternalRootsApproval";
import { NullUserInteractionPort } from "./UserInteractionPort";
import {
  resolveReferencePath,
  getTrustedSourceDefinitionDir,
  type ResolverWorkspaceFolder,
} from "../platform/WorkspaceRootResolver";
import {
  getLegacyRunHistoryReferenceGuidance,
  PromptFileResolver,
} from "../core/PromptFileResolver";
import { PromptFileWriter } from "../utils/PromptFileWriter";
import type {
  ContextReferenceValidationOptions,
  ContextReferenceValidationResult,
  IdentifiedContextReference,
} from "../utils/PromptDiagnosticRules";
import {
  ConfigurationUtils,
  PATH_CONSTANTS,
} from "../utils/ConfigurationUtils";
import { ExternalRootsTrustStore } from "../config/ExternalRootsTrustStore";
import { runtimeTrustedRootRegistry } from "../utils/RuntimeTrustedRootRegistry";
import { getFrozenRunHistoryLocation } from "../utils/RunHistoryStoragePolicy";
import { projectStateRoot } from "../utils/ProjectStatePaths";
import { Log } from "../utils/Log";
import {
  type PlainCompletionItem,
  type CompletionCore,
} from "../completions/CompletionCore";
import { getCtrlYokeSlashCompletions } from "../completions/SlashTokenCompletionHelpers";
import {
  fromViewerPath,
  toLexicalRootPath,
  toViewerPath,
  viewerRootPaths,
} from "../platform/WorkspaceViewerPath";
import { savePendingOutputCapture } from "./OutputCaptureAttachments";
import {
  getScriptCommandCompletions,
  parseScriptCompletionContext,
} from "../completions/ScriptCommandCompletionHelpers";
import {
  getPermissionListCompletions,
  parsePermissionCompletionContext,
} from "../completions/PermissionListCompletionHelpers";
import { getBranchCompletions } from "../completions/BranchCompletionHelpers";
import { getWorktreeDirectoryCompletions } from "../completions/WorktreeDirectoryCompletionHelpers";
import { getStashList, gitRefExists } from "../utils/GitUtils";
import {
  ContextExpander,
  type ContextExpanderOptions,
} from "../utils/ContextExpander";
import {
  decodePriorContextTokenRef,
  isParentPriorContextRef,
  parseInlinePriorContextBody,
} from "../utils/FileReferenceParser";
import { SkillDiscovery } from "../utils/SkillDiscovery";
import { encode } from "gpt-tokenizer";
import { PriorContextPreviewBuilder } from "../utils/PriorContextPreviewBuilder";
import * as WorkflowPaths from "../utils/WorkflowPaths";
import type {
  RunOutputProjectionOptions,
  RunOutputResolver,
} from "../core/orchestration/RunOutputResolver";
import { PromptFileParser } from "../core/PromptFileParser";
import type { ChildRunAddress, RunAddress } from "../types/SubWorkflowTypes";
import type { WorkflowFileKind } from "../types/DashboardConstants";
import type { WorkflowStep, WorkflowViewAddress } from "../types/CtrlYokeTypes";
import { ChildRunStore } from "../core/orchestration/ChildRunStore";
import type { ViewDefinitionSource } from "../core/orchestration/ViewDefinitionSource";
import type { DashboardClientContext } from "./DashboardClientContext";
import type { SecretRegistryService } from "./SecretRegistryService";

export interface PromptEditorOutputHistoryPort {
  getRunOutputResolver(): RunOutputResolver;
  getHistoryFilePath(address: RunAddress): string;
}

export interface PromptEditorOrchestratorPort extends ViewDefinitionSource {
  getAgentExternalRootsForClient(clientId: string): string[];
  getViewAddress(clientId: string): WorkflowViewAddress | null;
  getShownChildRunAddress(clientId: string): ChildRunAddress | undefined;
  getViewFilePath(clientId: string): string | null;
  getViewSourceDefinitionPath(clientId: string): Promise<string | null>;
  updateWorkflowTrustedExternalRootsForClient(
    clientId: string,
    roots: readonly string[]
  ): Promise<void>;
  getQueueState(clientId: string): { workingFilePath?: string } | undefined;
  getOutputHistoryManager(): PromptEditorOutputHistoryPort;
  getPriorContextProjectionOptions(): RunOutputProjectionOptions;
}

interface CursorArgumentToken {
  prefix: string;
  replacementStart: number;
}

/**
 * Find the argument prefix at a cursor position using parseArgString's quote
 * and whitespace rules. Unlike parseArgString, this retains the replacement
 * offset needed by the editor.
 */
function parseCursorArgumentToken(
  text: string,
  position: number
): CursorArgumentToken {
  const cursor = Math.max(0, Math.min(position, text.length));
  let tokenStart = -1;
  let replacementStart = cursor;
  let current = "";
  let quote: '"' | "'" | undefined;
  let sawQuote = false;

  for (let i = 0; i < cursor; i++) {
    const ch = text[i];

    if (quote === '"') {
      if (ch === "\\" && text[i + 1] === '"') {
        current += '"';
        i++;
      } else if (ch === '"') {
        quote = undefined;
      } else {
        current += ch;
      }
      continue;
    }

    if (quote === "'") {
      if (ch === "'") {
        quote = undefined;
      } else {
        current += ch;
      }
      continue;
    }

    if (/\s/.test(ch)) {
      tokenStart = -1;
      current = "";
      replacementStart = cursor;
      continue;
    }

    if (tokenStart === -1) {
      tokenStart = i;
      replacementStart = i;
    }

    if (ch === '"') {
      quote = '"';
      sawQuote = true;
      if (i === tokenStart) {
        replacementStart = i + 1;
      }
    } else if (ch === "'") {
      quote = "'";
      sawQuote = true;
      if (i === tokenStart) {
        replacementStart = i + 1;
      }
    } else {
      current += ch;
    }
  }

  const prefix = sawQuote ? current : text.slice(replacementStart, cursor);
  return { prefix, replacementStart };
}

function getHarnessHelpCommand(harnessId: HarnessId): string {
  switch (harnessId) {
    case HARNESS_IDS.COPILOT_CLI:
      return CopilotHarnessAdapter.CLI_HELP_COMMAND;
    case HARNESS_IDS.CLAUDE_CLI:
      return ClaudeHarnessAdapter.CLI_HELP_COMMAND;
    case HARNESS_IDS.CODEX_CLI:
      return CodexHarnessAdapter.CLI_HELP_COMMAND;
    case HARNESS_IDS.OPENCODE_CLI:
      return OpenCodeHarnessAdapter.CLI_HELP_COMMAND;
    case HARNESS_IDS.QWEN_CLI:
      return QwenHarnessAdapter.CLI_HELP_COMMAND;
    case HARNESS_IDS.ANTIGRAVITY_CLI:
      return AntigravityHarnessAdapter.CLI_HELP_COMMAND;
  }
}

function filterHarnessFlagCompletions(
  items: HarnessFlagCompletion[],
  prefix: string
): HarnessFlagCompletion[] {
  const normalizedPrefix = prefix.toLocaleLowerCase();
  return items.filter(
    (item) =>
      item.flag.toLocaleLowerCase().startsWith(normalizedPrefix) ||
      item.alias?.toLocaleLowerCase().startsWith(normalizedPrefix)
  );
}

/**
 * The local path a dropped `file:` or `vscode-remote:` URI names. For
 * `vscode-remote:` the extension host runs on that remote, so the URI's path
 * is already local to it. Throws for anything else.
 */
export function droppedUriToPath(uri: string): string {
  const refuse = (reason: string) =>
    new Error(`Cannot attach "${uri}": ${reason}`);
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    throw refuse("it is not a valid file address.");
  }
  if (url.protocol !== "file:" && url.protocol !== "vscode-remote:") {
    throw refuse("only files can be dropped, not links.");
  }
  // An unencoded `?` or `#` would silently cut the file name short.
  if (url.search || url.hash) throw refuse("it is not a valid file address.");
  let filePath: string;
  try {
    filePath = fileURLToPath(
      url.protocol === "file:" ? url : new URL(`file://${url.pathname}`)
    );
  } catch {
    throw refuse("it is not a valid file address.");
  }
  if (filePath.includes("\0")) throw refuse("it is not a valid file address.");
  return filePath;
}

/** What reference validation reads; positions in the text are not needed. */
type ContextReferenceToValidate = Omit<
  IdentifiedContextReference,
  "from" | "to"
>;

/**
 * Editor-support message handlers for the dashboard's CodeMirror prompt editor:
 * completions, reference validation, pasted-image storage, inline image
 * previews, file/prior-context opening, and attachment token counting.
 *
 * These handlers need nothing from `DashboardMessageRouter` beyond "which client
 * am I" (supplied per call as a {@link DashboardClientContext}), the workspace
 * root, and — for the prior-context paths only — the orchestrator. The dispatch
 * table itself stays in the router; entries there are thin delegations to this
 * service.
 */
export class PromptEditorSupportService {
  private readonly workflowTextValidator = new PromptFileParser();
  constructor(
    private readonly getWorkspaceRoot: () => string,
    private readonly getOrchestrator: () =>
      PromptEditorOrchestratorPort | undefined,
    /**
     * Resolve an absolute, workspace-contained image path to a URI the webview
     * can load in an `<img src>` (VS Code panel: `webview.asWebviewUri`).
     * Returns undefined for transports without a webview URI scheme.
     */
    private readonly resolveImageWebviewUri: (
      absolutePath: string
    ) => string | undefined,
    private readonly secretRegistry?: SecretRegistryService,
    private readonly hostActions?: Pick<
      DashboardHostActions,
      "openWorkspaceTarget" | "openContentPreview"
    >,
    private readonly getNamedRoots: () => readonly ResolverWorkspaceFolder[] = () => [],
    private readonly getTrustedRoots: () => readonly string[] = () => [],
    private readonly fileWatcherFactory?: FileWatcherFactory,
    private readonly completionCore?: CompletionCore
  ) {}

  protected readShownChildRunFile(
    root: string,
    address: ChildRunAddress
  ): ReturnType<typeof ChildRunStore.readRunFileForDisplay> {
    return ChildRunStore.readRunFileForDisplay(root, address);
  }

  validateWorkflowDocument(
    text: string,
    kind: WorkflowFileKind
  ): Array<{
    path: string;
    message: string;
    severity: WorkflowDocumentIssueSeverity;
    position?: { line: number; column: number };
  }> {
    return this.workflowTextValidator
      .validateWorkflowText(text, kind, ConfigurationUtils.getGlobalMaxSteps())
      .issues.map(({ instancePath, message, severity, position }) => ({
        path: instancePath,
        message,
        severity,
        position,
      }));
  }

  private getTrustedWorkspaceRoots(): string[] {
    return [
      ...this.getTrustedRoots(),
      ...(this.getWorkspaceRoot() ? [this.getWorkspaceRoot()] : []),
      ...runtimeTrustedRootRegistry.getRoots(),
    ];
  }

  private async openWorkspaceTarget(target: FileOpenTarget): Promise<void> {
    const result = await this.hostActions?.openWorkspaceTarget(target);
    if (
      !result ||
      result.status === DASHBOARD_ACTION_RESULT_STATUSES.UNSUPPORTED
    ) {
      throw new Error("Opening workspace targets is unavailable in this host.");
    }
    if (result.status === DASHBOARD_ACTION_RESULT_STATUSES.FAILED) {
      throw new Error(result.message);
    }
  }

  /**
   * External folders agents may read: the viewed workflow's when `viewer` is
   * given, else the workspace default.
   */
  private getAgentRoots(
    viewer: DashboardClientContext | undefined,
    workspaceRoot: string
  ): string[] {
    const orchestrator = this.getOrchestrator();
    return viewer && orchestrator
      ? orchestrator.getAgentExternalRootsForClient(viewer.clientId)
      : ConfigurationUtils.getAgentExternalRoots(
          ExternalRootsTrustStore.canonicalizeRoot(workspaceRoot)
        );
  }

  private getOwnStateRoots(workspaceRoot: string): string[] {
    return [projectStateRoot(workspaceRoot, getFrozenRunHistoryLocation())];
  }

  async handleCompletionRequest(
    ctx: DashboardClientContext,
    trigger: string,
    prefix: string,
    position: number,
    seq?: number
  ): Promise<void> {
    const signal = ctx.completionAbortSignal;
    const isCurrent = () => !signal?.aborted;
    try {
      // Progressive `#` completion: emit the current editor selection(s)
      // immediately so the dropdown populates instantly, then follow up with
      // the full list once the (potentially slow, on large codebases)
      // workspace-symbol query resolves. Marked `partial` so the editor knows
      // a second, authoritative response is still coming.
      if (trigger === "#") {
        if (!isCurrent()) return;
        const selectionItems =
          this.completionCore?.getHashSelectionCompletions() ?? [];
        if (selectionItems.length > 0) {
          this.emitCompletionsResponse(
            ctx,
            selectionItems,
            position,
            seq,
            true
          );
        }
        const fullItems =
          (await this.completionCore?.getHashCompletions(
            prefix.substring(1),
            signal
          )) ?? [];
        if (!isCurrent()) return;
        this.emitCompletionsResponse(ctx, fullItems, position, seq, false);
        return;
      }

      if (trigger === "@") {
        const query = prefix.substring(1);
        while (isCurrent()) {
          const pollStartedAt = Date.now();
          // No budget: the scan streams snapshots as partials and its
          // complete result is what may be sent as final. Only a build in
          // progress re-runs the query (D20).
          const items = await this.completionCore?.getFileCompletions(query, {
            signal,
            onPartial: (partialItems) => {
              if (!isCurrent()) return;
              const status = this.completionCore?.getFileIndexStatus();
              this.emitCompletionsResponse(
                ctx,
                this.withIndexingStatus(partialItems, status),
                position,
                seq,
                true
              );
            },
          });
          if (!isCurrent()) return;
          const status = this.completionCore?.getFileIndexStatus();
          if (status?.state !== WORKSPACE_FILE_INDEX_STATES.BUILDING) {
            this.emitCompletionsResponse(
              ctx,
              items ?? [],
              position,
              seq,
              false
            );
            return;
          }
          this.emitCompletionsResponse(
            ctx,
            this.withIndexingStatus(items ?? [], status),
            position,
            seq,
            true
          );
          await new Promise<void>((resolve) => {
            if (signal?.aborted) {
              resolve();
              return;
            }
            const timer = setTimeout(
              resolve,
              Math.max(0, 500 - (Date.now() - pollStartedAt))
            );
            signal?.addEventListener(
              "abort",
              () => {
                clearTimeout(timer);
                resolve();
              },
              { once: true }
            );
          });
        }
        return;
      }

      const items = await this.getCompletionItems(trigger, prefix);
      if (!isCurrent()) return;
      this.emitCompletionsResponse(ctx, items, position, seq, false);
    } catch (error) {
      Log.trace("[Dashboard] Failed to get completions:", error);
      if (!isCurrent()) return;
      this.emitCompletionsResponse(ctx, [], position, seq, false);
    }
  }

  async handleScriptCompletionRequest(
    ctx: DashboardClientContext,
    text: string,
    position: number,
    seq: number
  ): Promise<void> {
    try {
      const namedRoots = this.getNamedRoots();
      const fallbackWorkspaceRoot =
        namedRoots.length === 0 ? this.getWorkspaceRoot() : undefined;
      const workspaceRoot =
        namedRoots.length > 0
          ? namedRoots
          : fallbackWorkspaceRoot
            ? [
                {
                  name: path.basename(fallbackWorkspaceRoot),
                  fsPath: fallbackWorkspaceRoot,
                },
              ]
            : [];
      const items = await getScriptCommandCompletions(
        workspaceRoot,
        text,
        position,
        this.fileWatcherFactory
      );
      const from = parseScriptCompletionContext(
        text,
        position
      ).replacementStart;
      ctx.emit({
        type: MESSAGE_TYPES.SCRIPT_COMPLETIONS_RESPONSE,
        items,
        from,
        seq,
      });
    } catch (error) {
      Log.trace("[Dashboard] Failed to get script completions:", error);
      ctx.emit({
        type: MESSAGE_TYPES.SCRIPT_COMPLETIONS_RESPONSE,
        items: [],
        from: position,
        seq,
      });
    }
  }

  async handleHarnessFlagCompletionRequest(
    ctx: DashboardClientContext,
    harnessId: HarnessId,
    text: string,
    position: number,
    seq: number
  ): Promise<void> {
    const token = parseCursorArgumentToken(text, position);
    try {
      const helpText = await HarnessAdapterUtils.runHelpCommand(
        getHarnessHelpCommand(harnessId),
        { retryWindowsFileLockErrors: true }
      );
      const items = filterHarnessFlagCompletions(
        getHarnessFlagCompletions(harnessId, helpText),
        token.prefix
      );
      ctx.emit({
        type: MESSAGE_TYPES.HARNESS_FLAG_COMPLETIONS_RESPONSE,
        items,
        from: token.replacementStart,
        seq,
      });
    } catch (error) {
      Log.trace("[Dashboard] Failed to get harness flag completions:", error);
      ctx.emit({
        type: MESSAGE_TYPES.HARNESS_FLAG_COMPLETIONS_RESPONSE,
        items: [],
        from: token.replacementStart,
        seq,
      });
    }
  }

  async handlePermissionCompletionRequest(
    ctx: DashboardClientContext,
    text: string,
    position: number,
    seq: number
  ): Promise<void> {
    try {
      const items = getPermissionListCompletions(text, position);
      const from = parsePermissionCompletionContext(
        text,
        position
      ).replacementStart;
      ctx.emit({
        type: MESSAGE_TYPES.PERMISSION_COMPLETIONS_RESPONSE,
        items,
        from,
        seq,
      });
    } catch (error) {
      Log.error("[Dashboard] Failed to get permission completions:", error);
      ctx.emit({
        type: MESSAGE_TYPES.PERMISSION_COMPLETIONS_RESPONSE,
        items: [],
        from: position,
        seq,
      });
    }
  }

  async handleBranchListRequest(
    ctx: DashboardClientContext,
    filterText: string,
    seq: number
  ): Promise<void> {
    await this.emitRepositoryListCompletions(
      ctx,
      MESSAGE_TYPES.BRANCH_LIST_RESPONSE,
      getBranchCompletions,
      filterText,
      seq
    );
  }

  async handleWorktreeDirectoryListRequest(
    ctx: DashboardClientContext,
    filterText: string,
    seq: number
  ): Promise<void> {
    await this.emitRepositoryListCompletions(
      ctx,
      MESSAGE_TYPES.WORKTREE_DIRECTORY_LIST_RESPONSE,
      getWorktreeDirectoryCompletions,
      filterText,
      seq
    );
  }

  /** Answer a Git-backed completion request; any failure yields no items. */
  private async emitRepositoryListCompletions(
    ctx: DashboardClientContext,
    type:
      | typeof MESSAGE_TYPES.BRANCH_LIST_RESPONSE
      | typeof MESSAGE_TYPES.WORKTREE_DIRECTORY_LIST_RESPONSE,
    getCompletions: (
      repoRoot: string | undefined,
      filterText: string
    ) => Promise<PlainCompletionItem[]>,
    filterText: string,
    seq: number
  ): Promise<void> {
    let items: PlainCompletionItem[] = [];
    try {
      const repoRoot = this.getWorkspaceRoot() || undefined;
      items = await getCompletions(repoRoot, filterText);
    } catch (error) {
      Log.trace(`[Dashboard] Failed to get ${type} completions:`, error);
    }
    ctx.emit({ type, items, seq });
  }

  private emitCompletionsResponse(
    ctx: DashboardClientContext,
    items: PlainCompletionItem[],
    position: number,
    seq: number | undefined,
    partial: boolean
  ): void {
    Log.trace(
      `[Dashboard] Completion response: position=${position}, partial=${partial} ${items.length} items`
    );

    ctx.emit({
      type: MESSAGE_TYPES.COMPLETIONS_RESPONSE,
      items: items.map((item) => ({
        label: item.label,
        kind: item.kind,
        ...(item.status ? {} : { insertText: item.insertText }),
        detail: item.detail,
        documentation: item.documentation,
        sortText: item.sortText,
        filterText: item.filterText,
        rank: item.rank,
        captureId: item.captureId,
        icon: item.icon,
        status: item.status,
      })),
      from: position,
      seq,
      partial,
    });
  }

  private withIndexingStatus(
    items: PlainCompletionItem[],
    status: { state: string; indexed: number } | undefined
  ): PlainCompletionItem[] {
    if (status?.state !== WORKSPACE_FILE_INDEX_STATES.BUILDING) return items;
    return [
      ...items,
      {
        label: `Indexing workspace files… (${status.indexed} so far)`,
        kind: COMPLETION_ITEM_KINDS.TEXT,
        status: true,
      },
    ];
  }

  /**
   * Get completion items based on trigger (@file, #file, or path)
   */
  private async getCompletionItems(
    trigger: string,
    prefix: string
  ): Promise<any[]> {
    if (trigger === "/") {
      return await getCtrlYokeSlashCompletions(this.getWorkspaceRoot(), prefix);
    } else if (trigger === "@") {
      return this.completionCore?.getFileCompletions(prefix.substring(1)) ?? []; // Remove @
    } else if (trigger === "#") {
      return this.completionCore?.getHashCompletions(prefix.substring(1)) ?? []; // Remove #
    } else if (trigger === "~") {
      const workspaceRoot = this.getWorkspaceRoot();
      return (
        this.completionCore?.getGitChangeCompletions(
          workspaceRoot,
          prefix.substring(1)
        ) ?? []
      ); // Remove ~
    } else if (trigger === "$") {
      return (
        this.completionCore?.getPriorContextCompletions(prefix.substring(1)) ??
        []
      ); // Remove $
    } else if (trigger === "!") {
      if (!this.getWorkspaceRoot() || !this.secretRegistry) {
        return [];
      }
      const names = await this.secretRegistry.getCompletionNames();
      return (
        this.completionCore?.getSecretCompletions(names, prefix.substring(1)) ??
        []
      );
    } else if (trigger === COMPLETION_TRIGGERS.PATH) {
      return this.completionCore?.getPromptFileCompletions(prefix) ?? [];
    }

    Log.warn(`[Dashboard] Unknown trigger: "${trigger}"`);
    return [];
  }

  /**
   * Validate whether a file-ref path typed in the prompt editor resolves to
   * an actual readable file. The source directory comes from the addressed
   * lineage descriptor, never from the run-storage working copy.
   */
  async handleFileRefValidation(
    ctx: DashboardClientContext,
    filePath: string,
    seq?: number,
    _address?: unknown
  ): Promise<void> {
    // Prompt FILES are read by ctrlyoke and use the default folders at execution.
    const workspaceRoot = this.getWorkspaceRoot() || null;
    const trustedRoots = workspaceRoot
      ? this.getTrustedWorkspaceRoots()
      : undefined;
    const workspaceIdentity = workspaceRoot
      ? ExternalRootsTrustStore.canonicalizeRoot(workspaceRoot)
      : undefined;
    const ownStateRoots = workspaceRoot
      ? this.getOwnStateRoots(workspaceRoot)
      : undefined;
    const resolver = new PromptFileResolver({
      workspaceRoot: workspaceRoot ?? undefined,
      namedRoots: workspaceRoot ? this.getNamedRoots() : [],
      trustedRoots,
      ownStateRoots,
      approvedExternalRoots: workspaceIdentity
        ? ConfigurationUtils.getAgentExternalRoots(workspaceIdentity)
        : undefined,
    });
    const sourceDefinitionPath =
      await this.getOrchestrator()?.getViewSourceDefinitionPath(ctx.clientId);
    const resolution = await resolver.resolve(
      filePath.trim(),
      sourceDefinitionPath ?? undefined
    );

    const exists =
      resolution.status === PROMPT_FILE_RESOLUTION_STATUSES.RESOLVED ||
      resolution.status === PROMPT_FILE_RESOLUTION_STATUSES.EMPTY;
    ctx.emit({
      type: MESSAGE_TYPES.FILE_REF_VALIDATION,
      seq,
      filePath,
      exists,
      isEmpty: resolution.status === PROMPT_FILE_RESOLUTION_STATUSES.EMPTY,
      resolvedPath: exists ? resolution.path : undefined,
      // The editor counts tokens for the text execution sends, not the path.
      content: exists ? resolution.content : undefined,
    });
  }

  async handleConvertPromptToFile(
    ctx: DashboardClientContext,
    message: {
      seq?: number;
      text?: string;
      suggestedName?: string;
    }
  ): Promise<void> {
    const { seq } = message;
    try {
      const workspaceRoot = this.getWorkspaceRoot();
      if (!workspaceRoot) {
        throw new Error("No workspace folder open");
      }
      if (typeof message.text !== "string") {
        throw new Error("Missing prompt text");
      }

      const result = await new PromptFileWriter(workspaceRoot).createPromptFile(
        message.text,
        message.suggestedName
      );
      ctx.emit({
        type: MESSAGE_TYPES.PROMPT_FILE_CREATED,
        seq,
        reference: buildPromptFileReferenceValue(
          path.posix.join(
            PATH_CONSTANTS.CTRLYOKE_DIR,
            PATH_CONSTANTS.PROMPTS_DIR,
            result.fileName
          )
        ),
        resolvedPath: result.filePath,
      });
    } catch (error) {
      const errorMessage = getErrorMessage(error);
      Log.error(
        `[PromptEditorSupportService] Failed to create prompt file: ${errorMessage}`
      );
      ctx.emit({
        type: MESSAGE_TYPES.PROMPT_FILE_CREATED,
        seq,
        reference: undefined,
        resolvedPath: undefined,
        error: errorMessage,
      });
    }
  }

  async handleOpenPromptFile(
    ctx: DashboardClientContext,
    filePath: string
  ): Promise<void> {
    try {
      const workspaceRoot = this.getWorkspaceRoot();
      if (!workspaceRoot) {
        throw new Error("No workspace folder open");
      }
      const trustedRoots = this.getTrustedWorkspaceRoots();
      const ownStateRoots = this.getOwnStateRoots(workspaceRoot);
      const approvedExternalRoots =
        ConfigurationUtils.getUserOpenableExternalRoots(
          ExternalRootsTrustStore.canonicalizeRoot(workspaceRoot)
        );
      const checkAccess = createUserFileAccessCheck({
        workspaceRoots: trustedRoots,
        ownStateRoots,
        openableRoots: approvedExternalRoots,
      });
      const resolver = new PromptFileResolver({
        workspaceRoot,
        namedRoots: this.getNamedRoots(),
        trustedRoots,
        ownStateRoots,
        approvedExternalRoots,
        isCandidateAllowed: (candidate) => checkAccess(candidate).allowed,
      });
      const resolution = await resolver.resolve(filePath.trim());
      if (
        resolution.status !== PROMPT_FILE_RESOLUTION_STATUSES.RESOLVED &&
        resolution.status !== PROMPT_FILE_RESOLUTION_STATUSES.EMPTY
      ) {
        throw new Error(`Prompt file could not be found: ${filePath}`);
      }

      const resolvedPath = await fs.promises.realpath(resolution.path);
      const target: FileOpenTarget = {
        path: resolvedPath,
        openAsText: true,
        viewColumn: ConfigurationUtils.shouldOpenPromptsInSecondGroup()
          ? 2
          : undefined,
      };
      if (!checkAccess(resolvedPath).allowed) {
        const approved = await confirmExternalFileTrust(target.path, {
          allowOpenOnce: !target.isDirectory,
          openOnceLabel: "Open once",
          port: ctx.interactionPort ?? new NullUserInteractionPort(),
          workspaceRoot,
        });
        if (approved !== EXTERNAL_FILE_TRUST_RESULTS.DENIED)
          await this.openWorkspaceTarget(target);
        return;
      }
      await this.openWorkspaceTarget(target);
    } catch (error) {
      Log.error(
        "[PromptEditorSupportService] Error opening prompt file:",
        error
      );
      ctx.emit({
        type: MESSAGE_TYPES.WORKFLOW_ACTION_FAILED,
        action: "open prompt file",
        error: `Failed to open: ${filePath}`,
      });
    }
  }

  /** A seam for tests. */
  protected createTempFileManager(): TempFileManager {
    return new TempFileManager(this.getWorkspaceRoot());
  }

  /** The size limit for bytes a client uploads; a seam for tests. */
  protected getMaxUploadBytes(): number {
    return MAX_PASTED_IMAGE_BYTES;
  }

  /**
   * Save a pasted clipboard image to disk and reply with the workspace-relative
   * `@`-reference the editor should insert. Every paste — saved workflow or new
   * unsaved prompt — lands in the flat, content-addressed `.ctrlyoke/attachments/`
   * store, so identical images dedup across all workflows (see
   * TempFileManager.getAttachmentsDir / createPastedImageFile).
   */
  async handleSavePastedImage(
    ctx: DashboardClientContext,
    message: {
      seq?: number;
      dataBase64?: string;
      mimeType?: string;
    }
  ): Promise<void> {
    await this.replyToAttachmentRequest(
      ctx,
      MESSAGE_TYPES.PASTED_IMAGE_SAVED,
      message.seq,
      "save pasted image",
      async () => {
        this.requireWorkspaceRoot();
        const extension = mimeTypeToImageExtension(message.mimeType);
        if (!extension) {
          throw new Error(
            `Unsupported image type: ${message.mimeType ?? "unknown"}`
          );
        }
        const buffer = this.decodeUpload(message.dataBase64, {
          missing: "Missing pasted image data",
          empty: "Pasted image is empty",
          tooLarge: "Pasted image exceeds the maximum allowed size",
        });
        const tempFileManager = this.createTempFileManager();
        const absolutePath = await tempFileManager.createPastedImageFile(
          buffer,
          extension,
          tempFileManager.getAttachmentsDir()
        );
        return {
          relativePath: this.toAttachmentPath(tempFileManager, absolutePath),
        };
      }
    );
  }

  /** Save one file a client read from a drop, keeping its (sanitized) name. */
  async handleSaveDroppedFile(
    ctx: DashboardClientContext,
    message: { seq?: number; name?: string; dataBase64?: string }
  ): Promise<void> {
    await this.replyToAttachmentRequest(
      ctx,
      MESSAGE_TYPES.DROPPED_FILE_SAVED,
      message.seq,
      "save dropped file",
      async () => {
        this.requireWorkspaceRoot();
        if (typeof message.name !== "string" || !message.name) {
          throw new Error("Missing dropped file name");
        }
        const name = sanitizeFileName(message.name);
        const buffer = this.decodeUpload(message.dataBase64, {
          missing: `Cannot attach "${name}": its contents are missing.`,
          empty: `Cannot attach "${name}": the file is empty.`,
          tooLarge: attachmentTooLargeMessage(
            "attach",
            name,
            this.getMaxUploadBytes()
          ),
        });
        const tempFileManager = this.createTempFileManager();
        const absolutePath = await tempFileManager.createAttachmentFile(
          buffer,
          name
        );
        return {
          relativePath: this.toAttachmentPath(tempFileManager, absolutePath),
        };
      }
    );
  }

  /**
   * Turn one dropped URI into a path the editor can reference: the workspace
   * file or folder itself, or a copy of an outside file (panel only).
   */
  async handleResolveDroppedUri(
    ctx: DashboardClientContext,
    message: { seq?: number; uri?: string }
  ): Promise<void> {
    await this.replyToAttachmentRequest(
      ctx,
      MESSAGE_TYPES.DROPPED_URI_RESOLVED,
      message.seq,
      "resolve dropped file",
      () => this.resolveDroppedUri(ctx, message.uri)
    );
  }

  private async resolveDroppedUri(
    ctx: DashboardClientContext,
    uri: string | undefined
  ): Promise<{ relativePath: string; isDirectory: boolean }> {
    const primaryRoot = this.requireWorkspaceRoot();
    if (typeof uri !== "string" || !uri) {
      throw new Error("Missing dropped file address");
    }
    const droppedPath = droppedUriToPath(uri);
    const name = path.basename(droppedPath) || droppedPath;
    const roots = { primaryRoot, namedRoots: this.getNamedRoots() };
    const rootPaths = viewerRootPaths(roots);
    const lexicalPath = path.resolve(toLexicalRootPath(droppedPath, roots));
    const inWorkspace = isPathWithinAnyDirectory(lexicalPath, rootPaths);

    // SECURITY: only the VS Code panel may have the host copy a file from
    // outside the workspace. A web page can put a `file:` URI of its choice
    // into a drag, so a browser client must not be able to pull an arbitrary
    // file into the workspace, directly or through a link inside it. Its one
    // error for every refusal also keeps it from probing which paths exist.
    const isPanel = ctx.clientId === PANEL_CLIENT_ID;
    const unavailable = () =>
      new Error(
        `Cannot attach "${name}": it is not a file or folder in the workspace.`
      );
    if (!inWorkspace && !isPanel) throw unavailable();

    const viewerPath = inWorkspace ? toViewerPath(lexicalPath, roots) : "";
    if (inWorkspace && !viewerPath) {
      throw new Error(
        `Cannot attach "${name}": drop files or folders inside the workspace, not the workspace folder itself.`
      );
    }

    try {
      if (inWorkspace) {
        // The rule `@` references are expanded under: a link may only lead
        // to a folder agents can read.
        const { allowed } = await new RealpathContainmentChecker([
          ...rootPaths,
          ...this.getTrustedWorkspaceRoots(),
          ...this.getAgentRoots(ctx, primaryRoot),
        ]).check(lexicalPath);
        if (allowed) {
          const stat = await fs.promises.stat(lexicalPath);
          return {
            relativePath: viewerPath,
            isDirectory: stat.isDirectory(),
          };
        }
        if (!isPanel) throw unavailable();
      }

      // Only the panel gets here, with a file that is outside the workspace.
      const realPath = await fs.promises.realpath(lexicalPath);
      if ((await fs.promises.stat(realPath)).isDirectory()) {
        throw new Error(
          `Cannot attach "${name}": folders outside the workspace are not supported.`
        );
      }
      const tempFileManager = this.createTempFileManager();
      const copy = await tempFileManager.copyAttachmentFile(realPath, name);
      return {
        relativePath: this.toAttachmentPath(tempFileManager, copy),
        isDirectory: false,
      };
    } catch (error) {
      if (!isPanel) throw unavailable();
      if (hasErrnoCode(error, NODE_ERROR_CODES.ENOENT)) {
        throw new Error(`Cannot attach "${name}": it does not exist.`);
      }
      if (getErrorMessage(error).startsWith("Cannot ")) throw error;
      Log.warn(
        `[PromptEditorSupportService] Failed to read dropped path: ${getErrorMessage(error)}`
      );
      throw new Error(`Cannot attach "${name}": it could not be read.`);
    }
  }

  private requireWorkspaceRoot(): string {
    const workspaceRoot = this.getWorkspaceRoot();
    if (!workspaceRoot) throw new Error("No workspace folder open");
    return workspaceRoot;
  }

  private decodeUpload(
    dataBase64: string | undefined,
    errors: { missing: string; empty: string; tooLarge: string }
  ): Buffer {
    if (typeof dataBase64 !== "string") throw new Error(errors.missing);
    const buffer = Buffer.from(dataBase64, "base64");
    if (buffer.length === 0) throw new Error(errors.empty);
    if (buffer.length > this.getMaxUploadBytes()) {
      throw new Error(errors.tooLarge);
    }
    return buffer;
  }

  /** Workspace-relative with forward slashes, as references are written. */
  private toAttachmentPath(
    tempFileManager: TempFileManager,
    absolutePath: string
  ): string {
    return tempFileManager
      .getRelativePath(absolutePath)
      .split(path.sep)
      .join("/");
  }

  /** Reply to a request that yields one reference, or the reason it cannot. */
  private async replyToAttachmentRequest(
    ctx: DashboardClientContext,
    type:
      | typeof MESSAGE_TYPES.PASTED_IMAGE_SAVED
      | typeof MESSAGE_TYPES.DROPPED_FILE_SAVED
      | typeof MESSAGE_TYPES.DROPPED_URI_RESOLVED,
    seq: number | undefined,
    action: string,
    run: () => Promise<{ relativePath: string; isDirectory?: boolean }>
  ): Promise<void> {
    try {
      ctx.emit({ type, seq, ...(await run()) });
    } catch (error) {
      const errorMessage = getErrorMessage(error);
      Log.error(
        `[PromptEditorSupportService] Failed to ${action}: ${errorMessage}`
      );
      ctx.emit({ type, seq, error: errorMessage });
    }
  }

  /** Save a pending output capture and reply with the workspace-relative reference. */
  async handleSaveOutputSnapshot(
    ctx: DashboardClientContext,
    message: { seq?: number; captureId?: string }
  ): Promise<void> {
    const { seq } = message;
    try {
      if (!message.captureId) {
        throw new Error("Missing output capture id");
      }

      const relativePath = await savePendingOutputCapture(
        this.getWorkspaceRoot,
        message.captureId
      );

      ctx.emit({
        type: MESSAGE_TYPES.OUTPUT_SNAPSHOT_SAVED,
        seq,
        relativePath,
      });
    } catch (error) {
      const errorMessage = getErrorMessage(error);
      Log.error(
        `[PromptEditorSupportService] Failed to save output snapshot: ${errorMessage}`
      );
      ctx.emit({
        type: MESSAGE_TYPES.OUTPUT_SNAPSHOT_SAVED,
        seq,
        error: errorMessage,
      });
    }
  }

  /**
   * Resolve a workspace image path to a displayable URI for an inline thumbnail.
   * Any image anywhere in an open workspace folder is previewable — not just
   * pasted images under `.ctrlyoke/` — so a harness that references an existing
   * repo image (`docs/diagram.png`, `root2/assets/logo.webp`, …) gets a thumbnail
   * too. The path is resolved with the same multi-root logic as `@`-references
   * (`resolveReferencePath` + trusted-root containment), so folder-name
   * prefixes and every folder of a multi-root `.code-workspace` are honored, and
   * any path that escapes every trusted root returns an error so the webview
   * falls back to a plain file-ref rather than leaking arbitrary filesystem
   * paths as images.
   *
   * Transport-aware, so both the VS Code panel and the hosted browser dashboard
   * render thumbnails:
   * - **Panel** → a lightweight `vscode-webview://` resource URI via
   *   `asWebviewUri` (streams from disk, no payload bloat). Every workspace
   *   folder is on `localResourceRoots` (see `getImageResourceRoots`), so the
   *   panel can load a resolved image from anywhere in the workspace.
   * - **Hosted browser** (and panel fallback) → an inline `data:` URI, since a
   *   browser can't load a `vscode-webview://` URI. Both webview CSPs already
   *   allow `img-src data:`.
   */
  async handleFilePreviewUriRequest(
    ctx: DashboardClientContext,
    message: {
      seq?: number;
      relativePath?: string;
    }
  ): Promise<void> {
    const { seq } = message;
    const fail = (error: string): void => {
      ctx.emit({
        type: MESSAGE_TYPES.FILE_PREVIEW_URI_RESPONSE,
        seq,
        error,
      });
    };
    const succeed = (uri: string): void => {
      ctx.emit({
        type: MESSAGE_TYPES.FILE_PREVIEW_URI_RESPONSE,
        seq,
        uri,
      });
    };

    try {
      const workspaceRoot = this.getWorkspaceRoot();
      if (!workspaceRoot) {
        return fail("No workspace folder open");
      }
      if (!message.relativePath) {
        return fail("Missing image path");
      }

      const trustedRoots = this.getTrustedWorkspaceRoots();
      const sourceDefinitionDir = await this.getViewSourceDefinitionDir(
        ctx,
        trustedRoots
      );
      const resolved = resolveReferencePath(message.relativePath, {
        primaryRoot: workspaceRoot,
        namedRoots: this.getNamedRoots(),
        sourceDefinitionDir,
      }).absolutePath;
      if (!isPathWithinAnyDirectory(resolved, trustedRoots)) {
        return fail("Image is not inside an open workspace folder");
      }

      try {
        await fs.promises.access(resolved);
      } catch {
        return fail("Image file no longer exists");
      }

      // Only ever hand back an allowed image type, regardless of transport —
      // the webview requests previews only for image-extension paths, but this
      // is the host-side gate that keeps a non-image workspace file from being
      // surfaced as a thumbnail URI.
      const extension = path.extname(resolved).replace(/^\./, "");
      const mimeType = imageExtensionToMimeType(extension);
      if (!mimeType) {
        return fail("Unsupported image type for inline preview");
      }

      // Panel: prefer the lightweight webview-resource URI.
      if (ctx.clientId === PANEL_CLIENT_ID) {
        const uri = this.resolveImageWebviewUri(resolved);
        if (uri) {
          return succeed(uri);
        }
        // Panel view unavailable (e.g. not resolved yet) — fall through to a
        // data URI, which the panel CSP also permits.
      }

      // Hosted browser (and panel fallback): serve an inline data URI.
      const stats = await fs.promises.stat(resolved);
      if (stats.size > MAX_PASTED_IMAGE_BYTES) {
        return fail("Image is too large to preview inline");
      }
      const bytes = await fs.promises.readFile(resolved);
      return succeed(`data:${mimeType};base64,${bytes.toString("base64")}`);
    } catch (error) {
      fail(getErrorMessage(error));
    }
  }

  async handleContextRefsValidation(
    ctx: DashboardClientContext,
    references: ContextReferenceToValidate[],
    seq?: number
  ): Promise<void> {
    const sourceDefinitionDir = await this.getViewSourceDefinitionDir(
      ctx,
      this.getWorkspaceRoot() ? this.getTrustedWorkspaceRoots() : undefined
    );
    // The dashboard's reference chips show the symbol's kind icon.
    const results = await this.resolveContextReferences(
      references,
      sourceDefinitionDir,
      { resolveSymbolKind: true }
    );

    ctx.emit({
      type: MESSAGE_TYPES.CONTEXT_REFS_VALIDATION,
      results,
      seq,
    });
  }

  /**
   * Validate references for a host that has no webview client (the VS Code
   * diagnostics provider). `sourceDefinitionPath` is the document the text
   * lives in, so `./` references resolve against it when it is trusted.
   */
  validateContextReferences(
    references: IdentifiedContextReference[],
    sourceDefinitionPath: string | undefined,
    options: ContextReferenceValidationOptions
  ): Promise<ContextReferenceValidationResult[]> {
    return this.resolveContextReferences(
      references,
      getTrustedSourceDefinitionDir(
        sourceDefinitionPath,
        this.getWorkspaceRoot() ? this.getTrustedWorkspaceRoots() : undefined
      ),
      options
    );
  }

  private resolveContextReferences(
    references: readonly ContextReferenceToValidate[],
    sourceDefinitionDir: string | undefined,
    options: ContextReferenceValidationOptions
  ): Promise<ContextReferenceValidationResult[]> {
    const workspaceRoot = this.getWorkspaceRoot() || null;
    const namedRoots = [...this.getNamedRoots()];
    return Promise.all(
      references.map(async (reference) => ({
        id: reference.id,
        ...(await this.validateContextReference(
          reference,
          workspaceRoot,
          namedRoots,
          sourceDefinitionDir,
          options
        )),
      }))
    );
  }

  private async validateContextReference(
    reference: {
      type: AtomicReferenceKind;
      path?: string;
      gitRef?: string;
      lineStart?: string;
      lineEnd?: string;
      symbolName?: string;
      secretName?: string;
    },
    workspaceRoot: string | null,
    namedRoots: readonly ResolverWorkspaceFolder[],
    sourceDefinitionDir: string | undefined,
    options: ContextReferenceValidationOptions
  ): Promise<{
    exists: boolean;
    message?: string;
    symbolKind?: number;
    suggestions?: string[];
  }> {
    if (reference.type === ATOMIC_REFERENCE_KINDS.SECRET) {
      const name = reference.secretName ?? "";
      const exists =
        !!this.secretRegistry && (await this.secretRegistry.isResolvable(name));
      return exists
        ? { exists: true }
        : { exists: false, message: "secret not found" };
    }

    if (reference.type === ATOMIC_REFERENCE_KINDS.GIT) {
      return this.validateGitContextReference(reference.gitRef, workspaceRoot);
    }

    if (!reference.path) {
      return { exists: false, message: "context not found" };
    }

    const pathValidation = await this.resolveContextReferencePath(
      reference.path,
      workspaceRoot,
      namedRoots,
      sourceDefinitionDir
    );

    if (!pathValidation.exists || !pathValidation.resolvedPath) {
      if (pathValidation.message) {
        return { exists: false, message: pathValidation.message };
      }
      // Type-agnostic exit (nothing exists on disk at the typed path), so word
      // the message by reference type — a missing directory ref reads "file not
      // found" otherwise. file/lineRange/symbol all point at a file, so they
      // keep "file not found".
      const message =
        reference.type === ATOMIC_REFERENCE_KINDS.DIRECTORY
          ? "directory not found"
          : "file not found";
      return this.notFoundWithSuggestions(reference, message);
    }

    if (reference.type === ATOMIC_REFERENCE_KINDS.DIRECTORY) {
      return pathValidation.isDirectory
        ? { exists: true }
        : this.notFoundWithSuggestions(reference, "directory not found");
    }

    if (!pathValidation.isFile) {
      return this.notFoundWithSuggestions(reference, "file not found");
    }

    if (
      reference.type === ATOMIC_REFERENCE_KINDS.LINE_RANGE ||
      reference.type === ATOMIC_REFERENCE_KINDS.SYMBOL
    ) {
      const startLine = Number.parseInt(reference.lineStart ?? "", 10);
      const endLine = Number.parseInt(reference.lineEnd ?? "", 10);
      const missingSymbolName =
        reference.type === ATOMIC_REFERENCE_KINDS.SYMBOL &&
        !reference.symbolName;
      if (
        missingSymbolName ||
        !isValidLineRange(startLine, endLine, Number.MAX_SAFE_INTEGER)
      ) {
        return {
          exists: false,
          message:
            reference.type === ATOMIC_REFERENCE_KINDS.SYMBOL
              ? "symbol not found"
              : "selection not found",
        };
      }

      try {
        const documentText = await fs.promises.readFile(
          pathValidation.resolvedPath,
          "utf8"
        );
        const lineCount = splitLines(documentText).length;
        if (!isValidLineRange(startLine, endLine, lineCount)) {
          return {
            exists: false,
            message:
              reference.type === ATOMIC_REFERENCE_KINDS.SYMBOL
                ? "symbol not found"
                : "selection not found",
          };
        }
        if (
          options.resolveSymbolKind &&
          reference.type === ATOMIC_REFERENCE_KINDS.SYMBOL &&
          reference.symbolName
        ) {
          // Best-effort: the reference text itself carries no kind, only a
          // live completion item does. A miss here (renamed/moved symbol,
          // no provider) just leaves the icon at its generic fallback.
          const workspaceRoot = this.getWorkspaceRoot();
          const viewerPath = workspaceRoot
            ? toViewerPath(pathValidation.resolvedPath, {
                primaryRoot: workspaceRoot,
                namedRoots: this.getNamedRoots(),
              })
            : pathValidation.resolvedPath;
          const symbolKind =
            await this.completionCore?.findSymbolKindForReference(
              viewerPath,
              reference.symbolName,
              startLine,
              endLine
            );
          return symbolKind === undefined
            ? { exists: true }
            : { exists: true, symbolKind };
        }
        return { exists: true };
      } catch {
        return {
          exists: false,
          message:
            reference.type === ATOMIC_REFERENCE_KINDS.SYMBOL
              ? "symbol not found"
              : "selection not found",
        };
      }
    }

    return { exists: true };
  }

  /**
   * Build a not-found validation result, attaching "did you mean?" path
   * suggestions for @file / @directory references so the editor can offer
   * one-click lint quick-fixes (see getPathSuggestions). Only file/directory
   * refs get suggestions — for symbol/lineRange the file usually resolves and
   * it's the symbol/line-range that's wrong, which a path swap can't fix.
   */
  private async notFoundWithSuggestions(
    reference: { type: string; path?: string },
    message: string
  ): Promise<{ exists: false; message: string; suggestions?: string[] }> {
    if (
      reference.path &&
      (reference.type === ATOMIC_REFERENCE_KINDS.FILE ||
        reference.type === ATOMIC_REFERENCE_KINDS.DIRECTORY)
    ) {
      const suggestions =
        (await this.completionCore?.getPathSuggestions(
          reference.path,
          reference.type === ATOMIC_REFERENCE_KINDS.DIRECTORY
            ? WORKSPACE_ENTRY_KINDS.DIRECTORY
            : WORKSPACE_ENTRY_KINDS.FILE
        )) ?? [];
      if (suggestions.length > 0) {
        return { exists: false, message, suggestions };
      }
    }
    return { exists: false, message };
  }

  private async resolveContextReferencePath(
    filePath: string,
    workspaceRoot: string | null,
    namedRoots: readonly ResolverWorkspaceFolder[],
    sourceDefinitionDir?: string
  ): Promise<{
    exists: boolean;
    resolvedPath?: string;
    isFile?: boolean;
    isDirectory?: boolean;
    message?: string;
  }> {
    if (!workspaceRoot) {
      return { exists: false };
    }

    let resolution;
    try {
      resolution = resolveReferencePath(filePath, {
        primaryRoot: workspaceRoot,
        namedRoots,
        sourceDefinitionDir,
      });
    } catch (error) {
      return { exists: false, message: getErrorMessage(error) };
    }

    const candidates = [resolution.absolutePath];
    if (resolution.base === REFERENCE_PATH_BASES.WORKSPACE) {
      candidates.push(
        resolveReferencePath(
          path.join(
            PATH_CONSTANTS.CTRLYOKE_DIR,
            filePath.replace(/^\.\.?[\\/]/, "")
          ),
          { primaryRoot: workspaceRoot, namedRoots }
        ).absolutePath
      );
    }

    for (const candidate of candidates) {
      try {
        const stat = await fs.promises.stat(candidate);
        return {
          exists: true,
          resolvedPath: candidate,
          isFile: stat.isFile(),
          isDirectory: stat.isDirectory(),
        };
      } catch {
        // try next candidate
      }
    }

    return {
      exists: false,
      message: getLegacyRunHistoryReferenceGuidance(filePath),
    };
  }

  private async validateGitContextReference(
    gitRef: string | undefined,
    workspaceRoot: string | null
  ): Promise<{ exists: boolean; message?: string }> {
    if (!gitRef || !workspaceRoot) {
      return { exists: false, message: "git context not found" };
    }

    const stashMatch = gitRef.match(/^stash:(\d+)$/);
    if (stashMatch) {
      try {
        const stashes = await getStashList(workspaceRoot);
        const stashIndex = Number.parseInt(stashMatch[1], 10);
        return stashes.some((stash) => stash.index === stashIndex)
          ? { exists: true }
          : { exists: false, message: "stash not found" };
      } catch {
        return { exists: false, message: "git context not found" };
      }
    }

    return gitRefExists(workspaceRoot, gitRef);
  }

  async handleOpenFile(
    ctx: DashboardClientContext,
    relativePath: string,
    lineStart?: number,
    lineEnd?: number
  ): Promise<void> {
    try {
      const workspaceRoot = this.getWorkspaceRoot();
      if (!workspaceRoot) {
        Log.warn("[PromptEditorSupportService] No workspace folder open");
        return;
      }
      const trustedRoots = this.getTrustedWorkspaceRoots();
      const namedRoots = this.getNamedRoots();
      const sourceDefinitionDir = await this.getViewSourceDefinitionDir(
        ctx,
        trustedRoots
      );

      const normalizeCodexAbsPath = (rawPath: string): string => {
        const pathWithDrive = rawPath.match(/^\/abs\/path\/([A-Za-z]:)(\/.*)$/);
        if (pathWithDrive) {
          return `${pathWithDrive[1].toUpperCase()}${pathWithDrive[2]}`;
        }

        const slashDrivePath = rawPath.match(/^\/([A-Za-z]:)(\/.*)$/);
        if (slashDrivePath) {
          return `${slashDrivePath[1].toUpperCase()}${slashDrivePath[2]}`;
        }

        return rawPath;
      };

      const normalizedPath = normalizeCodexAbsPath(
        relativePath.replace(/\\/g, "/")
      );
      const isDirectory = normalizedPath.endsWith("/");
      const trimmedPath = isDirectory
        ? normalizedPath.replace(/\/+$/, "")
        : normalizedPath;

      const resolvedFsPath = resolveReferencePath(trimmedPath, {
        primaryRoot: workspaceRoot,
        namedRoots,
        sourceDefinitionDir,
      }).absolutePath;

      const workspaceIdentity =
        ExternalRootsTrustStore.canonicalizeRoot(workspaceRoot);
      // Resolved before any dialog, so a link changed while it is open cannot
      // change what opens.
      const access = createUserFileAccessCheck({
        workspaceRoots: trustedRoots,
        ownStateRoots: this.getOwnStateRoots(workspaceRoot),
        openableRoots:
          ConfigurationUtils.getUserOpenableExternalRoots(workspaceIdentity),
      })(resolvedFsPath);
      const target: FileOpenTarget = {
        path: resolvedFsPath,
        isDirectory,
        startLine: lineStart,
        endLine: lineEnd,
      };

      if (!access.allowed) {
        Log.warn(
          `[PromptEditorSupportService] Blocked dashboard request to open path outside every trusted root: ${relativePath}`
        );
        const approved = await confirmExternalFileTrust(target.path, {
          allowOpenOnce: !target.isDirectory,
          openOnceLabel: "Open once",
          port: ctx.interactionPort ?? new NullUserInteractionPort(),
          workspaceRoot,
        });
        if (approved !== EXTERNAL_FILE_TRUST_RESULTS.DENIED)
          await this.openWorkspaceTarget({ ...target, path: access.openPath });
        return;
      }

      await this.openWorkspaceTarget({ ...target, path: access.openPath });
    } catch (error) {
      Log.error("[PromptEditorSupportService] Error opening file:", error);
      ctx.emit({
        type: MESSAGE_TYPES.WORKFLOW_ACTION_FAILED,
        action: "open file",
        error: `Failed to open: ${relativePath}`,
      });
    }
  }

  /**
   * Open the user- or workspace-scope settings.json directly, bypassing the
   * external-root trust prompt — same rationale as {@link handleOpenSkill}:
   * both paths come from ctrlyoke's own config service, never from
   * user-controlled input, so there's nothing to prompt-trust.
   */
  async handleOpenSettingsFile(
    _ctx: DashboardClientContext,
    scope: SettingWriteScope
  ): Promise<void> {
    const filePath =
      scope === SETTING_SCOPES.WORKSPACE
        ? configService.getWorkspaceFilePath()
        : configService.getUserFilePath();
    if (!filePath) {
      Log.warn(
        `[PromptEditorSupportService] No settings file available to open for scope: ${scope}`
      );
      return;
    }
    await this.openWorkspaceTarget({ path: filePath });
  }

  async handleOpenSkill(
    _ctx: DashboardClientContext,
    skillName: string
  ): Promise<void> {
    const workspaceRoot = this.getWorkspaceRoot();
    const skills = await SkillDiscovery.discoverSkills(workspaceRoot);
    const skill = SkillDiscovery.resolveCtrlYokeSkillInvocation(
      skills,
      skillName
    );
    if (!skill) {
      Log.warn(
        `[PromptEditorSupportService] Unable to resolve ctrlyoke skill link: ${skillName}`
      );
      return;
    }

    await this.openWorkspaceTarget({ path: skill.path });
  }

  private resolveViewedWorkingFilePath(
    orchestrator: PromptEditorOrchestratorPort | undefined,
    clientId: string
  ): string | undefined {
    if (!orchestrator) return undefined;
    // A projection's definition is never a file, and the bound instance's
    // queue is its parent's: neither may answer for it.
    if (orchestrator.viewsInlineProjection(clientId)) {
      const child = orchestrator.getShownChildRunAddress(clientId);
      const root = this.getWorkspaceRoot();
      // A child's state is its `run.json`.
      return child && root
        ? WorkflowPaths.runStatePath(root, child)
        : undefined;
    }
    const viewFilePath = orchestrator.getViewFilePath(clientId);
    if (viewFilePath && fs.existsSync(viewFilePath)) {
      return viewFilePath;
    }
    // Only fall back to the bound instance's queue path for the panel or a
    // client with an addressed view (for example, right after a draft is
    // promoted); an unbound browser client must not borrow the panel's queue.
    if (
      clientId !== PANEL_CLIENT_ID &&
      orchestrator.getViewAddress(clientId) === null
    ) {
      return undefined;
    }
    const queueFilePath = orchestrator.getQueueState(clientId)?.workingFilePath;
    return queueFilePath && fs.existsSync(queueFilePath)
      ? queueFilePath
      : undefined;
  }

  /** Build the prior-context XML preview without opening it in an editor. */
  async buildPriorContextContent(
    ctx: DashboardClientContext,
    ref: string,
    stepCount: number
  ): Promise<string> {
    if (!ref) return "";
    const parsed = parseInlinePriorContextBody(ref);
    const isParentRef = Boolean(parsed && isParentPriorContextRef(parsed.ref));
    const parentNote = `<!-- $${ref}: ${PARENT_OUTPUT_PREVIEW_NOTE} -->`;
    const orchestrator = this.getOrchestrator();
    if (
      orchestrator?.viewsInlineProjection(ctx.clientId) &&
      !orchestrator.getShownChildRunAddress(ctx.clientId)
    ) {
      // A projection has no run of its own and its steps have never executed:
      // local step refs have no output to show, exactly as in a draft.
      // Parent refs keep their note.
      const view = await orchestrator.getViewDefinition(ctx.clientId);
      if (isParentRef) return parentNote;
      return view
        ? `<!-- $${ref}: no executed run output is available for this draft -->`
        : `<!-- Could not read workflow state for $${ref} -->`;
    }
    const workingFilePath = this.resolveViewedWorkingFilePath(
      orchestrator,
      ctx.clientId
    );
    if (workingFilePath && orchestrator) {
      try {
        const parsed =
          WorkflowPaths.parseTreeWorkingFileAddressFromPath(workingFilePath);
        // A joined child has no definition file of its own: its steps are the
        // join of its parent's wrapper and its `run.json` (design §5.2).
        const workingFile =
          parsed?.runRef && parsed.childPath?.length
            ? await this.readShownChildRunFile(this.getWorkspaceRoot(), {
                workflowKey: parsed.workflowKey,
                runRef: parsed.runRef,
                child: parsed.childPath as ChildRunAddress["child"],
              })
            : // The run file read boundary: a pending linked step is expanded.
              expandStepPresetReferences(
                JSON.parse(fs.readFileSync(workingFilePath, "utf-8")) as {
                  steps?: unknown[];
                }
              );
        const steps = (workingFile.steps ?? []) as WorkflowStep[];
        if (!parsed?.runRef) {
          return isParentRef
            ? parentNote
            : `<!-- $${ref}: no executed run output is available for this draft -->`;
        }
        const outputHistoryManager = orchestrator.getOutputHistoryManager();
        return await PriorContextPreviewBuilder.buildPreview(
          ref,
          stepCount,
          steps,
          outputHistoryManager.getRunOutputResolver(),
          outputHistoryManager.getHistoryFilePath({
            workflowKey: parsed.workflowKey,
            runRef: parsed.runRef,
            // A relocated child resolves `$parent:` against its own launch scope.
            ...(parsed.childPath?.length
              ? { child: parsed.childPath as ChildRunAddress["child"] }
              : {}),
          }),
          orchestrator.getPriorContextProjectionOptions()
        );
      } catch {
        return isParentRef
          ? parentNote
          : `<!-- Could not read workflow state for $${ref} -->`;
      }
    }
    return isParentRef
      ? parentNote
      : `<!-- No active workflow — $${ref} will be resolved at execution time -->`;
  }

  /**
   * Open an untitled XML preview showing the exact <priorContext> block that
   * a $prior-context ref will expand to when the prompt runs.
   * Uses the same buildPriorContextXmlFromItems codepath as live harness injection.
   */
  async handleOpenPriorContext(
    ctx: DashboardClientContext,
    ref: string,
    stepCount: number
  ): Promise<void> {
    if (!ref) return;
    const content = await this.buildPriorContextContent(ctx, ref, stepCount);

    try {
      const result = await this.hostActions?.openContentPreview?.({
        content,
        language: "xml",
      });
      if (
        !result ||
        result.status !== DASHBOARD_ACTION_RESULT_STATUSES.OPENED
      ) {
        throw new Error(
          result?.status === DASHBOARD_ACTION_RESULT_STATUSES.FAILED
            ? result.message
            : "Preview is unavailable"
        );
      }
    } catch (error) {
      Log.warn(
        "[PromptEditorSupportService] handleOpenPriorContext: failed to open document",
        error
      );
    }
  }

  /** The expander attachment token counts are estimated with; a seam for tests. */
  protected createContextExpander(
    options: ContextExpanderOptions
  ): ContextExpander {
    return new ContextExpander(options);
  }

  /**
   * Handle request to count tokens for attachment references.
   *
   * `./`/`../` refs resolve against the displayed workflow's source file, as
   * at execution, unless the request names its own `sourceDefinitionPath` (a
   * viewer path). The response echoes it so the webview can key its cache.
   */
  async handleAttachmentTokenCountRequest(
    ctx: DashboardClientContext,
    references: string[],
    sourceDefinitionPath?: string
  ): Promise<void> {
    const requestedReferences = references ?? [];
    const emitCounts = (counts: Record<string, number>) =>
      ctx.emit({
        type: MESSAGE_TYPES.ATTACHMENT_TOKEN_COUNTS_RESPONSE,
        counts,
        ...(sourceDefinitionPath !== undefined && { sourceDefinitionPath }),
      });
    const workspaceRoot = this.getWorkspaceRoot() || undefined;
    if (!workspaceRoot || requestedReferences.length === 0) {
      emitCounts(
        Object.fromEntries(requestedReferences.map((ref) => [ref, 0]))
      );
      return;
    }

    const counts: Record<string, number> = Object.fromEntries(
      requestedReferences.map((ref) => [ref, 0])
    );
    try {
      const agentRoots = this.getAgentRoots(
        sourceDefinitionPath === undefined ? ctx : undefined,
        workspaceRoot
      );
      const trustedRoots = [...this.getTrustedWorkspaceRoots(), ...agentRoots];
      const namedRoots = [...this.getNamedRoots()];
      // A requested base outside the trusted roots yields no base at all (its
      // relative refs count as unresolvable), never the view's base.
      const sourceDefinitionDir =
        sourceDefinitionPath !== undefined
          ? getTrustedSourceDefinitionDir(
              fromViewerPath(sourceDefinitionPath, {
                primaryRoot: workspaceRoot,
                namedRoots,
              }),
              trustedRoots
            )
          : await this.getViewSourceDefinitionDir(ctx, trustedRoots);

      await Promise.all(
        requestedReferences.map(async (rawRef) => {
          try {
            // Prior-context refs ($previous, $step:N …) expand to the actual
            // output of earlier steps — count that exact XML. When no run output
            // exists yet, buildPriorContextContent returns an `<!-- … -->`
            // placeholder; treat that as zero tokens.
            const priorRef = decodePriorContextTokenRef(rawRef);
            if (priorRef) {
              if (sourceDefinitionPath !== undefined) {
                counts[rawRef] = 0;
                return;
              }
              const content = await this.buildPriorContextContent(
                ctx,
                priorRef.body,
                priorRef.stepCount
              );
              counts[rawRef] = content.startsWith("<!--")
                ? 0
                : encode(content).length;
              return;
            }

            const expander = this.createContextExpander({
              workspaceRoot,
              additionalTrustedRoots: trustedRoots,
              namedRoots,
              effectiveAbsolute: false,
              sourceDefinitionDir,
            });

            // Images are billed by pixel area, not raw byte content — estimate
            // them directly instead of tokenizing the binary file as text.
            const imageTokens =
              await expander.estimateImageReferenceTokens(rawRef);
            if (imageTokens !== null) {
              counts[rawRef] = imageTokens;
              return;
            }

            // Bare full-file @refs are capped the same way the dry-run preview
            // caps its Tier 1 file references — see estimateFileReferenceTokens.
            const fileEstimate =
              await expander.estimateFileReferenceTokens(rawRef);
            if (fileEstimate !== null) {
              counts[rawRef] = fileEstimate.tokens;
              return;
            }

            const excerptEstimate =
              await expander.estimateExcerptReferenceTokens(rawRef);
            if (excerptEstimate !== null) {
              counts[rawRef] = excerptEstimate.tokens;
              return;
            }

            const expanded = await expander.expandContext(rawRef);

            if (expanded === rawRef) {
              counts[rawRef] = 0;
              return;
            }

            const attachmentContent = expanded.slice(
              0,
              expanded.lastIndexOf(`\n\n${rawRef}`)
            );
            counts[rawRef] = encode(attachmentContent).length;
          } catch (error) {
            Log.warn(
              `[PromptEditorSupportService] Failed to count tokens for reference "${rawRef}":`,
              error
            );
            counts[rawRef] = 0;
          }
        })
      );
    } catch (error) {
      Log.warn(
        "[PromptEditorSupportService] Failed to prepare attachment token counts:",
        error
      );
    }

    emitCounts(counts);
  }

  private async getViewSourceDefinitionDir(
    ctx: DashboardClientContext,
    trustedRoots: readonly string[] | undefined
  ): Promise<string | undefined> {
    const sourceDefinitionPath =
      await this.getOrchestrator()?.getViewSourceDefinitionPath(ctx.clientId);
    return getTrustedSourceDefinitionDir(
      sourceDefinitionPath ?? undefined,
      trustedRoots
    );
  }
}
