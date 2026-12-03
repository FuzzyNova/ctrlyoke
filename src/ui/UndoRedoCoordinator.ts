import * as fs from "fs/promises";
import * as path from "path";
import { getErrorMessage } from "../utils/ErrorUtils";
import {
  FINAL_STEP_PHASES,
  MESSAGE_TYPES,
  PANEL_CLIENT_ID,
  WORKTREE_DIRECTORY_STATES,
  WORKTREE_LIFECYCLE_STATES,
  WORKTREE_MODES,
  UNDO_FILE_ACTIONS,
  OUTPUT_HISTORY_KINDS,
} from "../types/DashboardConstants";
import type { WorkflowOrchestrator } from "../core/WorkflowOrchestrator";
import type { PostMessageFn } from "./DashboardClientEndpoint";
import type { ChildRunPath, RunAddress } from "../types/SubWorkflowTypes";
import { isChildRunAddress } from "../types/SubWorkflowTypes";
import { childRunRelativeDir } from "../utils/ChildRunAddress";
import type {
  RunRef,
  WorkflowKey,
  WorkingFile,
  WorkingFileWorktreeRuntime,
} from "../types/CtrlYokeTypes";
import type {
  UndoFileInstruction,
  UndoPromptChangesMessage,
  RedoPromptChangesMessage,
  UndoWorkflowChangesMessage,
  RedoWorkflowChangesMessage,
  UndoRecord,
  UndoResult,
} from "../types/WebviewMessageTypes";
import type { OutputExecutionTarget } from "../types/OutputHistoryTypes";
import { WorkspaceSnapshotService } from "../utils/WorkspaceSnapshotService";
import type { ResolverWorkspaceFolder } from "../platform/WorkspaceRootResolver";
import * as WorkflowPaths from "../utils/WorkflowPaths";
import {
  currentBranch,
  gitCommonDir,
  listWorktrees,
  repoToplevel,
} from "../utils/GitUtils";
import { isPathWithinDirectory } from "../utils/PathSecurity";
import { pathsEqual } from "../utils/PathCasing";
import {
  IMPORTED_OUTPUT_READ_ONLY_MESSAGE,
  isPreImportOutput,
} from "../utils/ImportedRunUndo";
import { IN_FLIGHT_RUN_UNDO_BLOCKED_MESSAGE } from "../utils/InFlightRunUndo";

type SnapshotEntry = {
  target: OutputExecutionTarget;
  files: UndoFileInstruction[];
};

function targetKey(target: OutputExecutionTarget): string {
  return target.kind === FINAL_STEP_PHASES.QUEUE
    ? `${target.kind}:${target.stepIndex}`
    : `${target.kind}:${target.loopIndex}`;
}

/** The top-level run a (possibly child) address belongs to. */
function rootRunAddressOf(address: RunAddress): RunAddress {
  return { workflowKey: address.workflowKey, runRef: address.runRef };
}

interface UndoExecutionWorkspace {
  executionRoot: string;
  namedWorkspaceRoots: ResolverWorkspaceFolder[];
}

interface CurrentWorkspaceRoots {
  executionRoot: string;
  namedWorkspaceRoots: ResolverWorkspaceFolder[];
}

/**
 * UndoRedoCoordinator
 *
 * Handles workspace snapshot undo/redo for prompt- and workflow-level file
 * changes: restoring files via WorkspaceSnapshotService, persisting undo
 * records to output history, and notifying the webview of results.
 */
export class UndoRedoCoordinator {
  constructor(
    private readonly getOrchestrator: () => WorkflowOrchestrator | undefined,
    private readonly getCurrentWorkspaceRoots: () => CurrentWorkspaceRoots
  ) {}

  async handleUndoPromptChanges(
    message: UndoPromptChangesMessage,
    postMessage: PostMessageFn,
    _clientId: string = PANEL_CLIENT_ID
  ): Promise<void> {
    const { requestId, target, files } = message.data;
    const address = this.addressOfMessage(message.data);
    if (!address) {
      this.emitInvalidAddress(postMessage, requestId, target, files);
      return;
    }
    const authoritativeFiles = await this.loadSnapshotRestoreContents(
      target,
      files,
      address
    );
    const result = await this.applyUndoEntries(
      [{ target, files: authoritativeFiles }],
      address,
      postMessage
    );
    this.emitUndoPromptResult(postMessage, requestId, target, result);
  }

  async handleRedoPromptChanges(
    message: RedoPromptChangesMessage,
    postMessage: PostMessageFn,
    _clientId: string = PANEL_CLIENT_ID
  ): Promise<void> {
    const { requestId, target, files } = message.data;
    const address = this.addressOfMessage(message.data);
    if (!address) {
      this.emitInvalidAddress(postMessage, requestId, target, files);
      return;
    }
    const result = await this.applyRedoEntries(
      [{ target, files }],
      address,
      postMessage
    );
    this.emitUndoPromptResult(postMessage, requestId, target, result);
  }

  async handleUndoWorkflowChanges(
    message: UndoWorkflowChangesMessage,
    postMessage: PostMessageFn,
    _clientId: string = PANEL_CLIENT_ID
  ): Promise<void> {
    const { requestId, entries } = message.data;
    const firstTarget = entries[0]?.target ?? {
      kind: FINAL_STEP_PHASES.QUEUE,
      stepIndex: 0,
    };
    const address = this.addressOfMessage(message.data);
    if (!address) {
      this.emitInvalidAddress(
        postMessage,
        requestId,
        firstTarget,
        entries.flatMap((entry) => entry.files)
      );
      return;
    }
    const authoritativeEntries = await Promise.all(
      entries.map(async (entry) => ({
        ...entry,
        files: await this.loadSnapshotRestoreContents(
          entry.target,
          entry.files,
          address
        ),
      }))
    );
    const result = await this.applyUndoEntries(
      authoritativeEntries,
      address,
      postMessage
    );
    this.emitUndoPromptResult(postMessage, requestId, firstTarget, result);
  }

  /**
   * The one run a changes message addresses: the root run, or the child
   * attempt its `child` path names. Undefined for a malformed path, which the
   * handlers refuse rather than resolve against the root.
   */
  private addressOfMessage(data: {
    workflowKey: WorkflowKey;
    runRef: RunRef;
    child?: ChildRunPath;
  }): RunAddress | undefined {
    const { workflowKey, runRef, child } = data;
    if (child === undefined) return { workflowKey, runRef };
    try {
      childRunRelativeDir(child);
      return WorkflowPaths.childAddressOf({ workflowKey, runRef }, child);
    } catch {
      return undefined;
    }
  }

  private emitInvalidAddress(
    postMessage: PostMessageFn,
    requestId: string,
    target: OutputExecutionTarget,
    files: UndoFileInstruction[]
  ): void {
    this.emitUndoPromptResult(postMessage, requestId, target, {
      restoredFiles: [],
      failedFiles: this.createFailedUndoFiles(
        files,
        "Undo refused: the sub-workflow run is not valid"
      ),
    });
  }

  /** Restore-content undo bodies always come from the addressed run history. */
  private async loadSnapshotRestoreContents(
    target: OutputExecutionTarget,
    files: UndoFileInstruction[],
    address: RunAddress
  ): Promise<UndoFileInstruction[]> {
    const orchestrator = this.getOrchestrator();
    return Promise.all(
      files.map(async (file) => {
        if (file.action !== UNDO_FILE_ACTIONS.RESTORE_CONTENT) return file;
        let content:
          | Awaited<
              ReturnType<
                WorkflowOrchestrator["getWorkspaceSnapshotFileContent"]
              >
            >
          | undefined;
        try {
          content = await orchestrator?.getWorkspaceSnapshotFileContent(
            address,
            target,
            file.path
          );
        } catch {
          content = undefined;
        }
        return {
          ...file,
          ...(content?.contentToRestore !== undefined
            ? { contentToRestore: content.contentToRestore }
            : { contentToRestore: undefined }),
        };
      })
    );
  }

  async handleRedoWorkflowChanges(
    message: RedoWorkflowChangesMessage,
    postMessage: PostMessageFn,
    _clientId: string = PANEL_CLIENT_ID
  ): Promise<void> {
    const { requestId, entries } = message.data;
    const firstTarget = entries[0]?.target ?? {
      kind: FINAL_STEP_PHASES.QUEUE,
      stepIndex: 0,
    };
    const address = this.addressOfMessage(message.data);
    if (!address) {
      this.emitInvalidAddress(
        postMessage,
        requestId,
        firstTarget,
        entries.flatMap((entry) => entry.files)
      );
      return;
    }
    const result = await this.applyRedoEntries(entries, address, postMessage);
    this.emitUndoPromptResult(postMessage, requestId, firstTarget, result);
  }

  private async applyUndoEntries(
    entries: SnapshotEntry[],
    address: RunAddress,
    postMessage: PostMessageFn
  ): Promise<UndoResult> {
    return this.applySnapshotEntries(
      entries,
      address,
      async (entry, result) => {
        await this.recordUndoApplied(
          entry.target,
          result,
          postMessage,
          address
        );
      }
    );
  }

  private async applyRedoEntries(
    entries: SnapshotEntry[],
    address: RunAddress,
    postMessage: PostMessageFn
  ): Promise<UndoResult> {
    return this.applySnapshotEntries(
      entries,
      address,
      async (entry, result) => {
        await this.recordRedoApplied(
          entry.target,
          result.restoredFiles,
          postMessage,
          address
        );
      }
    );
  }

  private async applySnapshotEntries(
    entries: SnapshotEntry[],
    address: RunAddress,
    afterRestore: (entry: SnapshotEntry, result: UndoResult) => Promise<void>
  ): Promise<UndoResult> {
    const snapshotService = new WorkspaceSnapshotService();
    const restoredFiles: string[] = [];
    const failedFiles: Array<{ path: string; error: string }> = [];
    const redoInstructions: UndoFileInstruction[] = [];

    const preImportTargets = await this.findPreImportTargets(entries, address);
    const writableEntries = entries.filter(
      (entry) => !preImportTargets.has(targetKey(entry.target))
    );
    failedFiles.push(
      ...this.createFailedUndoFiles(
        entries
          .filter((entry) => preImportTargets.has(targetKey(entry.target)))
          .flatMap((entry) => entry.files),
        IMPORTED_OUTPUT_READ_ONLY_MESSAGE
      )
    );
    if (writableEntries.length === 0)
      return { restoredFiles, failedFiles, redoInstructions };

    // The dashboard already disables the action mid-run; this keeps a stale
    // dialog or another client from restoring files under a live step.
    // The tree executing is what matters: a child attempt runs under its root
    // run's lock, and its files may be written by any step of the tree.
    if (
      await this.getOrchestrator()?.isRunInFlight(rootRunAddressOf(address))
    ) {
      failedFiles.push(
        ...this.createFailedUndoFiles(
          writableEntries.flatMap((entry) => entry.files),
          IN_FLIGHT_RUN_UNDO_BLOCKED_MESSAGE
        )
      );
      return { restoredFiles, failedFiles, redoInstructions };
    }

    let workspace: UndoExecutionWorkspace;
    try {
      workspace = await this.resolveUndoExecutionWorkspace(address);
    } catch (error) {
      failedFiles.push(
        ...this.createFailedUndoFiles(
          writableEntries.flatMap((entry) => entry.files),
          `Undo refused: ${getErrorMessage(error)}`
        )
      );
      return { restoredFiles, failedFiles, redoInstructions };
    }

    for (const entry of writableEntries) {
      if (entry.files.length === 0) continue;
      const filesWithContent = entry.files.filter((file) => {
        if (
          file.action !== UNDO_FILE_ACTIONS.RESTORE_CONTENT ||
          file.contentToRestore !== undefined
        ) {
          return true;
        }
        failedFiles.push({
          path: file.path,
          error: "Snapshot restore content is unavailable in run history",
        });
        return false;
      });
      if (filesWithContent.length === 0) continue;
      try {
        const result = await snapshotService.undoFiles(
          filesWithContent,
          workspace.executionRoot,
          workspace.namedWorkspaceRoots
        );
        restoredFiles.push(...result.restoredFiles);
        failedFiles.push(...result.failedFiles);
        redoInstructions.push(...result.redoInstructions);
        if (result.restoredFiles.length > 0) {
          await afterRestore(entry, result);
        }
      } catch (error) {
        const errorMessage = getErrorMessage(error);
        failedFiles.push(
          ...this.createFailedUndoFiles(filesWithContent, errorMessage)
        );
      }
    }

    return { restoredFiles, failedFiles, redoInstructions };
  }

  /**
   * Targets whose output predates an import and so may not be restored. The
   * boundary belongs to the root run's timeline (a bundle imports the whole
   * tree), so for a child attempt the root decides: an imported root makes
   * every child entry read-only, since the child's own sequence numbers are
   * not comparable with the root's boundary.
   */
  private async findPreImportTargets(
    entries: SnapshotEntry[],
    address: RunAddress
  ): Promise<Set<string>> {
    const root = rootRunAddressOf(address);
    const denyImportedTargets = async (): Promise<Set<string>> => {
      try {
        const current = this.getCurrentWorkspaceRoots();
        const runFilePath = WorkflowPaths.runFilePath(
          current.executionRoot,
          root.workflowKey,
          root.runRef
        );
        const workingFile = JSON.parse(
          await fs.readFile(runFilePath, "utf8")
        ) as WorkingFile;
        return workingFile._runtime?.importedFrom
          ? new Set(entries.map((entry) => targetKey(entry.target)))
          : new Set();
      } catch {
        return new Set();
      }
    };
    try {
      const historyManager = this.getOrchestrator()?.getOutputHistoryManager();
      if (!historyManager) return denyImportedTargets();
      const historyPath = historyManager.getHistoryFilePath(root);
      if (!historyPath) return denyImportedTargets();
      const history = await historyManager.loadHistory(historyPath);
      const boundary = history.importedSequenceBoundary;
      if (boundary === undefined) return denyImportedTargets();
      if (address.child) {
        return new Set(entries.map((entry) => targetKey(entry.target)));
      }

      const latestSequenceByTarget = new Map<string, number>();
      for (const historyEntry of history.orderedEntries) {
        if (historyEntry.kind !== OUTPUT_HISTORY_KINDS.CLI) continue;
        const key = targetKey(historyEntry.target);
        latestSequenceByTarget.set(
          key,
          Math.max(latestSequenceByTarget.get(key) ?? -1, historyEntry.sequence)
        );
      }

      return new Set(
        entries
          .filter((entry) => {
            const sequence = latestSequenceByTarget.get(
              targetKey(entry.target)
            );
            // An imported run with no matching output cannot authorize a write.
            return (
              sequence === undefined || isPreImportOutput(sequence, boundary)
            );
          })
          .map((entry) => targetKey(entry.target))
      );
    } catch {
      // Preserve native-run behavior while failing closed for imported runs.
      return denyImportedTargets();
    }
  }

  /**
   * Resolve the only workspace an addressed run may write to: the run's own
   * recorded worktree, else the nearest ancestor's (a child that inherits its
   * parent's checkout records none of its own), else the current workspace.
   */
  private async resolveUndoExecutionWorkspace(
    address: RunAddress
  ): Promise<UndoExecutionWorkspace> {
    const current = this.getCurrentWorkspaceRoots();
    let candidate: RunAddress = address;
    for (;;) {
      const runFilePath = WorkflowPaths.runAddressFilePath(
        current.executionRoot,
        candidate
      );
      const workingFile = JSON.parse(
        await fs.readFile(runFilePath, "utf8")
      ) as WorkingFile;
      const recordedWorktree = workingFile._runtime?.worktree;
      if (recordedWorktree) {
        return this.validateRecordedWorktree(recordedWorktree);
      }
      if (!isChildRunAddress(candidate)) return current;
      candidate = WorkflowPaths.parentAddressOf(candidate);
    }
  }

  private async validateRecordedWorktree(
    recorded: WorkingFileWorktreeRuntime
  ): Promise<UndoExecutionWorkspace> {
    // Settlement alone does not end undo — losing the directory does. A managed
    // run with `keep: true` settles with its checkout still present, and content
    // restore keeps working there (Settled Decision 9 disables undo on directory
    // *removal*). Keying this on `lifecycleState === "settled"` would silently
    // take undo away from the users who asked to keep the directory.
    const directoryGone =
      recorded.directoryState !== WORKTREE_DIRECTORY_STATES.PRESENT;
    if (recorded.mode === WORKTREE_MODES.MANAGED && directoryGone) {
      throw new Error(
        "the managed worktree landed as a branch; filesystem undo is unavailable once its directory is removed (Git can show the recorded diff but cannot apply this undo)"
      );
    }
    if (
      directoryGone ||
      recorded.lifecycleState === WORKTREE_LIFECYCLE_STATES.ORPHANED ||
      recorded.lifecycleState === WORKTREE_LIFECYCLE_STATES.BLOCKED
    ) {
      throw new Error("the recorded worktree is no longer an active checkout");
    }

    const [
      sourceCheckoutRoot,
      worktreePath,
      executionCheckoutRoot,
      executionRoot,
    ] = await Promise.all([
      this.realpathOrRefuse(recorded.sourceCheckoutRoot, "source checkout"),
      this.realpathOrRefuse(recorded.worktreePath, "worktree"),
      this.realpathOrRefuse(
        recorded.executionCheckoutRoot,
        "execution checkout"
      ),
      this.realpathOrRefuse(recorded.executionRoot, "execution root"),
    ]);

    if (!pathsEqual(worktreePath, executionCheckoutRoot)) {
      throw new Error("the recorded checkout identity does not match");
    }
    if (!isPathWithinDirectory(executionRoot, executionCheckoutRoot)) {
      throw new Error("the recorded execution root is outside its checkout");
    }

    const [
      sourceToplevel,
      executionToplevel,
      sourceCommonDir,
      executionCommonDir,
      branch,
      worktrees,
    ] = await Promise.all([
      repoToplevel(sourceCheckoutRoot),
      repoToplevel(executionCheckoutRoot),
      gitCommonDir(sourceCheckoutRoot),
      gitCommonDir(executionCheckoutRoot),
      currentBranch(executionCheckoutRoot),
      listWorktrees(sourceCheckoutRoot),
    ]);
    if (
      !sourceToplevel ||
      !executionToplevel ||
      !sourceCommonDir ||
      !executionCommonDir ||
      !pathsEqual(sourceToplevel, sourceCheckoutRoot) ||
      !pathsEqual(sourceCommonDir, executionCommonDir) ||
      !pathsEqual(executionToplevel, executionCheckoutRoot) ||
      branch !== recorded.branchName
    ) {
      throw new Error(
        "the recorded repository or branch identity does not match"
      );
    }

    const matchingWorktree = worktrees.find(
      (entry) =>
        pathsEqual(entry.worktreePath, executionCheckoutRoot) &&
        entry.branchName === recorded.branchName
    );
    if (!matchingWorktree) {
      throw new Error("the recorded checkout is not the registered worktree");
    }

    const namedWorkspaceRoots = await Promise.all(
      recorded.namedWorkspaceRoots.map(async (root) => {
        const fsPath = await this.realpathOrRefuse(
          root.fsPath,
          `workspace root "${root.name}"`
        );
        if (!isPathWithinDirectory(fsPath, executionCheckoutRoot)) {
          throw new Error(
            `recorded workspace root "${root.name}" is outside the checkout`
          );
        }
        return { ...root, fsPath };
      })
    );

    return { executionRoot, namedWorkspaceRoots };
  }

  private async realpathOrRefuse(
    value: string,
    label: string
  ): Promise<string> {
    if (!value || !path.isAbsolute(value)) {
      throw new Error(`recorded ${label} is invalid`);
    }
    try {
      return path.normalize(await fs.realpath(value));
    } catch {
      throw new Error(`recorded ${label} is missing`);
    }
  }

  private createFailedUndoFiles(
    files: UndoFileInstruction[],
    error: string
  ): Array<{ path: string; error: string }> {
    return files.map((file) => ({ path: file.path, error }));
  }

  private emitUndoPromptResult(
    postMessage: PostMessageFn,
    requestId: string,
    target: OutputExecutionTarget,
    result: Pick<UndoResult, "restoredFiles" | "failedFiles">
  ): void {
    postMessage({
      type: MESSAGE_TYPES.UNDO_PROMPT_RESULT,
      data: {
        requestId,
        target,
        restoredFiles: result.restoredFiles,
        failedFiles: result.failedFiles,
      },
    });
  }

  private async recordUndoApplied(
    target: OutputExecutionTarget,
    result: UndoResult,
    postMessage: PostMessageFn,
    address: RunAddress
  ): Promise<void> {
    const undoRecord: UndoRecord = {
      appliedAt: Date.now(),
      restoredFiles: result.restoredFiles,
      redoInstructions: result.redoInstructions,
    };
    const historyFilePath = await this.resolveHistoryFilePath(address);
    const outputHistoryManager =
      this.getOrchestrator()?.getOutputHistoryManager();
    if (historyFilePath && outputHistoryManager) {
      const mergedUndoRecord = await outputHistoryManager.saveUndoRecord(
        historyFilePath,
        target,
        undoRecord
      );
      if (mergedUndoRecord) {
        this.emitUndoRecordUpdated(
          postMessage,
          target,
          mergedUndoRecord,
          address
        );
      }
      return;
    }

    // Without history there is no authoritative merged record to post. Keep
    // any existing dashboard redo state intact rather than replacing it with
    // only this undo batch.
  }

  private async recordRedoApplied(
    target: OutputExecutionTarget,
    redoneFiles: readonly string[],
    postMessage: PostMessageFn,
    address: RunAddress
  ): Promise<void> {
    const historyFilePath = await this.resolveHistoryFilePath(address);
    const outputHistoryManager =
      this.getOrchestrator()?.getOutputHistoryManager();
    if (!historyFilePath || !outputHistoryManager) {
      return;
    }

    const redoneAt = Date.now();
    const updatedUndoRecord = await outputHistoryManager.markUndoRecordRedone(
      historyFilePath,
      target,
      redoneAt,
      redoneFiles
    );
    if (updatedUndoRecord) {
      this.emitUndoRecordUpdated(
        postMessage,
        target,
        updatedUndoRecord,
        address
      );
    }
  }

  private emitUndoRecordUpdated(
    postMessage: PostMessageFn,
    target: OutputExecutionTarget,
    undoRecord: UndoRecord,
    address: RunAddress
  ): void {
    if (isChildRunAddress(address)) {
      this.getOrchestrator()?.notifyChildRunChangesRecorded(address);
    }
    postMessage({
      type: MESSAGE_TYPES.UNDO_RECORD_UPDATED,
      target,
      undoRecord,
      workflowKey: address.workflowKey,
      runRef: address.runRef,
      ...(address.child ? { child: address.child } : {}),
    });
  }

  /**
   * Resolve the history file path of the addressed run.
   * Returns empty string if unavailable.
   */
  private async resolveHistoryFilePath(address: RunAddress): Promise<string> {
    try {
      const orchestrator = this.getOrchestrator();
      if (!orchestrator) return "";
      return orchestrator.getOutputHistoryManager().getHistoryFilePath(address);
    } catch {
      return "";
    }
  }
}
