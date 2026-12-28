import * as vscode from "vscode";
import * as path from "path";
import type {
  ActionResult,
  DashboardHostActions,
  ContentPreview,
  GitDiffRequest,
  PathSelectionRequest,
  WorkspaceOpenTarget,
} from "../core/HostPorts";
import { openResolvedTarget } from "../ui/ExternalFileTrustPrompt";
import {
  DASHBOARD_ACTION_RESULT_STATUSES,
  PATH_SELECTION_KINDS,
  PATH_SELECTION_TITLES,
  USER_FEEDBACK_SEVERITY,
  VSCODE_COMMANDS,
  WORKSPACE_FOLDER_PICKERS,
  type WorkspaceFolderPicker,
} from "../types/DashboardConstants";
import { findWorkflowFilesInWorkspace } from "../utils/WorkflowFileDiscovery";
import { ConfigurationUtils } from "../utils/ConfigurationUtils";
import { getVsCodeWorkspaceRoot } from "./VsCodeWorkspaceRoot";
import {
  notifyUserFeedback,
  type UserFeedbackSink,
} from "../core/UserFeedbackSink";
import { getErrorMessage } from "../utils/ErrorUtils";

/** VS Code implementations of the dashboard's host-native actions. */
export class VsCodeDashboardHostActions implements DashboardHostActions {
  constructor(private readonly feedbackSink?: UserFeedbackSink) {}

  async chooseRunBundleLoad(): Promise<"import" | "workflow" | undefined> {
    const choice = await vscode.window.showQuickPick(
      [
        "Import this run (continue where it stopped)",
        "Load its workflow only (start over)",
      ],
      { title: "This workflow belongs to a ctrlyoke run bundle" }
    );
    if (!choice) return undefined;
    return choice.startsWith("Import") ? "import" : "workflow";
  }

  async openWorkspaceTarget(
    target: WorkspaceOpenTarget
  ): Promise<ActionResult> {
    try {
      await openResolvedTarget(target);
      return { status: DASHBOARD_ACTION_RESULT_STATUSES.OPENED };
    } catch (error) {
      return {
        status: DASHBOARD_ACTION_RESULT_STATUSES.FAILED,
        message: getErrorMessage(error),
      };
    }
  }

  focusDashboard(): void {
    void vscode.commands.executeCommand("ctrlyoke.dashboard.focus");
  }

  async openContentPreview(content: ContentPreview): Promise<ActionResult> {
    try {
      const document = await vscode.workspace.openTextDocument(content);
      await vscode.window.showTextDocument(document, { preview: true });
      return { status: DASHBOARD_ACTION_RESULT_STATUSES.OPENED };
    } catch (error) {
      return this.failed(error);
    }
  }

  async selectWorkspacePath(
    request: PathSelectionRequest
  ): Promise<string | undefined> {
    if (
      request.title === PATH_SELECTION_TITLES.LOAD_WORKFLOW ||
      request.title === PATH_SELECTION_TITLES.APPEND_WORKFLOW
    ) {
      const workspaceRoot = getVsCodeWorkspaceRoot();
      if (!workspaceRoot) {
        await vscode.commands.executeCommand(
          VSCODE_COMMANDS.SELECT_PROMPT_FILE
        );
        return undefined;
      }
      let files: Awaited<ReturnType<typeof findWorkflowFilesInWorkspace>>;
      try {
        files = await findWorkflowFilesInWorkspace(workspaceRoot, {
          includeGitIgnored:
            ConfigurationUtils.shouldIncludeGitIgnoredWorkflowFiles(),
        });
      } catch (error) {
        notifyUserFeedback(
          this.feedbackSink,
          USER_FEEDBACK_SEVERITY.ERROR,
          `Failed to list workflow files: ${getErrorMessage(error)}`,
          undefined,
          error
        );
        return undefined;
      }
      if (files.length === 0) {
        await vscode.commands.executeCommand(
          VSCODE_COMMANDS.SELECT_PROMPT_FILE
        );
        return undefined;
      }
      const selected = await vscode.window.showQuickPick(
        files.map((file) => ({
          label: file.relativePath,
          filePath: file.path,
        })),
        { placeHolder: request.title }
      );
      return selected?.filePath;
    }
    const pickerOptions = {
      title: request.title,
      defaultUri: request.defaultPath
        ? vscode.Uri.file(request.defaultPath)
        : undefined,
      filters: request.fileExtensions?.length
        ? {
            "ctrlyoke License": request.fileExtensions.filter(
              (extension) => extension !== "*"
            ),
            ...(request.fileExtensions.includes("*")
              ? { "All Files": ["*"] }
              : {}),
          }
        : request.filters
          ? Object.fromEntries(
              Object.entries(request.filters).map(([label, extensions]) => [
                label,
                [...extensions],
              ])
            )
          : undefined,
    };
    if (request.kind === PATH_SELECTION_KINDS.SAVE) {
      const selected = await vscode.window.showSaveDialog({
        ...pickerOptions,
        saveLabel: request.openLabel,
      });
      return selected?.fsPath;
    }
    const selected = await vscode.window.showOpenDialog({
      ...pickerOptions,
      canSelectFiles: request.kind === PATH_SELECTION_KINDS.FILE,
      canSelectFolders: request.kind === PATH_SELECTION_KINDS.FOLDER,
      canSelectMany: false,
      openLabel: request.openLabel,
    });
    return selected?.[0]?.fsPath;
  }

  async revealOutput(): Promise<void> {
    await vscode.commands.executeCommand(VSCODE_COMMANDS.SHOW_OUTPUT_PANEL);
  }

  async openFolderWindow(absolutePath: string): Promise<ActionResult> {
    if (!path.isAbsolute(absolutePath)) {
      return this.failed(new Error("The recorded folder path is unavailable."));
    }
    try {
      await vscode.commands.executeCommand(
        "vscode.openFolder",
        vscode.Uri.file(absolutePath),
        true
      );
      return { status: DASHBOARD_ACTION_RESULT_STATUSES.OPENED };
    } catch (error) {
      return this.failed(error);
    }
  }

  async pickWorkspaceFolder(
    picker: WorkspaceFolderPicker
  ): Promise<ActionResult> {
    try {
      // `vscode.openFolder` with no URI shows the native folder dialog and
      // opens the choice in this window, restarting the extension host.
      await vscode.commands.executeCommand(
        picker === WORKSPACE_FOLDER_PICKERS.RECENT
          ? "workbench.action.openRecent"
          : "vscode.openFolder"
      );
      return { status: DASHBOARD_ACTION_RESULT_STATUSES.OPENED };
    } catch (error) {
      return this.failed(error);
    }
  }

  async openGitDiff(request: GitDiffRequest): Promise<ActionResult> {
    try {
      const command =
        request.kind === "worktree"
          ? VSCODE_COMMANDS.VIEW_WORKTREE_DIFF
          : VSCODE_COMMANDS.OPEN_GIT_CHANGE;
      await vscode.commands.executeCommand(
        command,
        request.kind === "worktree"
          ? {
              sourceCheckoutRoot: request.sourceCheckoutRoot,
              baseCommit: request.baseCommit,
              branchName: request.branchName,
            }
          : { workspaceRoot: request.workspaceRoot, ref: request.ref }
      );
      return { status: DASHBOARD_ACTION_RESULT_STATUSES.OPENED };
    } catch (error) {
      return this.failed(error);
    }
  }

  async revealInOs(absolutePath: string): Promise<ActionResult> {
    try {
      await vscode.commands.executeCommand(
        "revealFileInOS",
        vscode.Uri.file(absolutePath)
      );
      return { status: DASHBOARD_ACTION_RESULT_STATUSES.OPENED };
    } catch (error) {
      return this.failed(error);
    }
  }

  async browseMcpGallery(): Promise<void> {
    await vscode.commands.executeCommand("workbench.mcp.browseServers");
  }

  async reloadHost(): Promise<void> {
    await vscode.commands.executeCommand(VSCODE_COMMANDS.RELOAD_WINDOW);
  }

  async openWebLink(href: string): Promise<ActionResult> {
    try {
      // `vscode.open` takes a web address as a string, which keeps its
      // encoding; a round trip through `Uri` can change the query. Other
      // schemes have to be a `Uri`.
      await vscode.commands.executeCommand(
        "vscode.open",
        /^https?:/i.test(href) ? href : vscode.Uri.parse(href)
      );
      return { status: DASHBOARD_ACTION_RESULT_STATUSES.OPENED };
    } catch (error) {
      notifyUserFeedback(
        this.feedbackSink,
        USER_FEEDBACK_SEVERITY.ERROR,
        `Failed to open link: ${getErrorMessage(error)}`,
        undefined,
        error
      );
      return this.failed(error);
    }
  }

  private failed(error: unknown): ActionResult {
    return {
      status: DASHBOARD_ACTION_RESULT_STATUSES.FAILED,
      message: getErrorMessage(error),
    };
  }
}
