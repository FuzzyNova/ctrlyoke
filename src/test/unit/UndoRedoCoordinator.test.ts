import * as assert from "assert";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import * as Diff from "diff";
import { execFileSync } from "child_process";
import { suite, test } from "mocha";
import { UndoRedoCoordinator } from "../../ui/UndoRedoCoordinator";
import type { WorkflowOrchestrator } from "../../core/WorkflowOrchestrator";
import {
  FINAL_STEP_PHASES,
  MESSAGE_TYPES,
  UNDO_FILE_ACTIONS,
  OUTPUT_HISTORY_KINDS,
} from "../../types/DashboardConstants";
import type { PostMessageFn } from "../../ui/DashboardClientEndpoint";
import type { UnifiedDiffHunk } from "../../types/CliOutputTypes";
import type {
  RunRef,
  WorkflowKey,
  WorkingFileWorktreeRuntime,
} from "../../types/CtrlYokeTypes";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { IN_FLIGHT_RUN_UNDO_BLOCKED_MESSAGE } from "../../utils/InFlightRunUndo";
import { IMPORTED_OUTPUT_READ_ONLY_MESSAGE } from "../../utils/ImportedRunUndo";
import type { ChildRunPath } from "../../types/SubWorkflowTypes";
import { childRunFilePath } from "../helpers/childRunTree";

suite("UndoRedoCoordinator", function () {
  function git(cwd: string, ...args: string[]): string {
    return execFileSync("git", ["-C", cwd, ...args], {
      encoding: "utf8",
    }).trim();
  }

  async function createGitWorkspace(): Promise<string> {
    const root = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-undo-worktree-")
    );
    git(root, "init", "-q");
    git(root, "config", "user.email", "test@example.com");
    git(root, "config", "user.name", "Test User");
    await fs.writeFile(path.join(root, "shared.txt"), "base\n", "utf8");
    git(root, "add", "shared.txt");
    git(root, "commit", "-qm", "initial");
    return root;
  }

  async function writeRunFile(
    stateRoot: string,
    worktree: WorkingFileWorktreeRuntime,
    workflowKey: WorkflowKey,
    runRef: RunRef
  ): Promise<void> {
    const runFilePath = WorkflowPaths.runFilePath(
      stateRoot,
      workflowKey,
      runRef
    );
    await fs.mkdir(path.dirname(runFilePath), { recursive: true });
    await fs.writeFile(
      runFilePath,
      JSON.stringify({ _runtime: { worktree } }),
      "utf8"
    );
  }

  test("refuses undo and redo while the run has a step in flight", async () => {
    const workspaceRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-undo-in-flight-")
    );
    try {
      const filePath = path.join(workspaceRoot, "live.txt");
      await fs.writeFile(filePath, "written by the live step\n", "utf8");
      const workflowKey = "undo-in-flight" as WorkflowKey;
      const runRef = "run-2026-11-15T00-00-00-000Z" as RunRef;
      const inFlightAddresses: unknown[] = [];
      const orchestrator = {
        getOutputHistoryManager: () => undefined,
        getWorkspaceSnapshotFileContent: async () => undefined,
        isRunInFlight: async (address: unknown) => {
          inFlightAddresses.push(address);
          return true;
        },
      } as unknown as WorkflowOrchestrator;
      const coordinator = new UndoRedoCoordinator(
        () => orchestrator,
        () => ({ executionRoot: workspaceRoot, namedWorkspaceRoots: [] })
      );
      const messages: Record<string, unknown>[] = [];
      const postMessage = ((message: Record<string, unknown>) => {
        messages.push(message);
      }) as PostMessageFn;
      const target = { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 } as const;
      const files = [{ path: "live.txt", action: UNDO_FILE_ACTIONS.DELETE }];

      await coordinator.handleUndoPromptChanges(
        {
          type: MESSAGE_TYPES.UNDO_PROMPT_CHANGES,
          data: { requestId: "undo-live", target, workflowKey, runRef, files },
        },
        postMessage
      );
      await coordinator.handleRedoWorkflowChanges(
        {
          type: MESSAGE_TYPES.REDO_WORKFLOW_CHANGES,
          data: {
            requestId: "redo-live",
            workflowKey,
            runRef,
            entries: [{ target, files }],
          },
        },
        postMessage
      );

      assert.strictEqual(
        await fs.readFile(filePath, "utf8"),
        "written by the live step\n"
      );
      assert.deepStrictEqual(inFlightAddresses, [
        { workflowKey, runRef },
        { workflowKey, runRef },
      ]);
      const results = messages.filter(
        (message) => message.type === MESSAGE_TYPES.UNDO_PROMPT_RESULT
      ) as Array<{
        data: {
          restoredFiles: string[];
          failedFiles: Array<{ path: string; error: string }>;
        };
      }>;
      assert.strictEqual(results.length, 2);
      for (const result of results) {
        assert.deepStrictEqual(result.data.restoredFiles, []);
        assert.deepStrictEqual(result.data.failedFiles, [
          { path: "live.txt", error: IN_FLIGHT_RUN_UNDO_BLOCKED_MESSAGE },
        ]);
      }
      assert.ok(
        !messages.some(
          (message) => message.type === MESSAGE_TYPES.UNDO_RECORD_UPDATED
        )
      );
    } finally {
      await fs.rm(workspaceRoot, { recursive: true, force: true });
    }
  });

  test("undoes two edits to one file and redoes them as a round trip", async () => {
    const workspaceRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-undo-coordinator-")
    );
    try {
      const filePath = path.join(workspaceRoot, "shared.txt");
      const beforeWorkflow = "base\n";
      const afterFirstStep = "first\n";
      const afterSecondStep = "second\n";
      await fs.writeFile(filePath, afterSecondStep, "utf8");

      const firstPatch = Diff.structuredPatch(
        "shared.txt",
        "shared.txt",
        beforeWorkflow,
        afterFirstStep
      ).hunks as UnifiedDiffHunk[];
      const secondPatch = Diff.structuredPatch(
        "shared.txt",
        "shared.txt",
        afterFirstStep,
        afterSecondStep
      ).hunks as UnifiedDiffHunk[];
      const targetOne = {
        kind: FINAL_STEP_PHASES.QUEUE,
        stepIndex: 0,
      } as const;
      const targetTwo = {
        kind: FINAL_STEP_PHASES.QUEUE,
        stepIndex: 1,
      } as const;
      const workflowKey = "undo-test" as WorkflowKey;
      const runRef = "run-2026-08-11T00-00-00-000Z" as RunRef;
      const runFilePath = WorkflowPaths.runFilePath(
        workspaceRoot,
        workflowKey,
        runRef
      );
      await fs.mkdir(path.dirname(runFilePath), { recursive: true });
      await fs.writeFile(runFilePath, JSON.stringify({}), "utf8");
      const postMessage = (() => undefined) as PostMessageFn;
      const coordinator = new UndoRedoCoordinator(
        () => undefined,
        () => ({
          executionRoot: workspaceRoot,
          namedWorkspaceRoots: [],
        })
      );

      await coordinator.handleUndoWorkflowChanges(
        {
          type: MESSAGE_TYPES.UNDO_WORKFLOW_CHANGES,
          data: {
            requestId: "undo-round-trip",
            workflowKey,
            runRef,
            entries: [
              {
                target: targetTwo,
                files: [
                  {
                    path: "shared.txt",
                    action: UNDO_FILE_ACTIONS.REVERSE_PATCH,
                    structuredPatch: secondPatch,
                  },
                ],
              },
              {
                target: targetOne,
                files: [
                  {
                    path: "shared.txt",
                    action: UNDO_FILE_ACTIONS.REVERSE_PATCH,
                    structuredPatch: firstPatch,
                  },
                ],
              },
            ],
          },
        },
        postMessage
      );
      assert.strictEqual(await fs.readFile(filePath, "utf8"), beforeWorkflow);

      await coordinator.handleRedoWorkflowChanges(
        {
          type: MESSAGE_TYPES.REDO_WORKFLOW_CHANGES,
          data: {
            requestId: "redo-round-trip",
            workflowKey,
            runRef,
            entries: [
              {
                target: targetOne,
                files: [
                  {
                    path: "shared.txt",
                    action: UNDO_FILE_ACTIONS.RESTORE_CONTENT,
                    contentToRestore: afterFirstStep,
                    structuredPatch: firstPatch,
                  },
                ],
              },
              {
                target: targetTwo,
                files: [
                  {
                    path: "shared.txt",
                    action: UNDO_FILE_ACTIONS.RESTORE_CONTENT,
                    contentToRestore: afterSecondStep,
                    structuredPatch: secondPatch,
                  },
                ],
              },
            ],
          },
        },
        postMessage
      );
      assert.strictEqual(await fs.readFile(filePath, "utf8"), afterSecondStep);
    } finally {
      await fs.rm(workspaceRoot, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 50,
      });
    }
  });

  test("re-reads restore-content from run history instead of trusting the webview", async () => {
    const workspaceRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-undo-authoritative-content-")
    );
    try {
      const filePath = path.join(workspaceRoot, "deleted.txt");
      await fs.writeFile(filePath, "post-run", "utf8");
      const workflowKey = "undo-authoritative" as WorkflowKey;
      const runRef = "run-2026-08-11T00-00-00-000Z" as RunRef;
      const runFilePath = WorkflowPaths.runFilePath(
        workspaceRoot,
        workflowKey,
        runRef
      );
      await fs.mkdir(path.dirname(runFilePath), { recursive: true });
      await fs.writeFile(runFilePath, JSON.stringify({}), "utf8");
      const target = {
        kind: FINAL_STEP_PHASES.QUEUE,
        stepIndex: 0,
      } as const;
      const orchestrator = {
        getWorkspaceSnapshotFileContent: async () => ({
          contentToRestore: "authoritative history content",
        }),
        getOutputHistoryManager: () => undefined,
        isRunInFlight: async () => false,
      } as unknown as WorkflowOrchestrator;
      const coordinator = new UndoRedoCoordinator(
        () => orchestrator,
        () => ({ executionRoot: workspaceRoot, namedWorkspaceRoots: [] })
      );

      const messages: Record<string, unknown>[] = [];
      const postMessage = ((message: Record<string, unknown>) => {
        messages.push(message);
      }) as PostMessageFn;
      await coordinator.handleUndoPromptChanges(
        {
          type: MESSAGE_TYPES.UNDO_PROMPT_CHANGES,
          data: {
            requestId: "undo-authoritative-content",
            target,
            workflowKey,
            runRef,
            files: [
              {
                path: "deleted.txt",
                action: UNDO_FILE_ACTIONS.RESTORE_CONTENT,
                contentToRestore: "forged webview content",
              },
            ],
          },
        },
        postMessage
      );

      assert.strictEqual(
        await fs.readFile(filePath, "utf8"),
        "authoritative history content"
      );
      assert.strictEqual(
        messages.some(
          (message) => message.type === MESSAGE_TYPES.UNDO_RECORD_UPDATED
        ),
        false,
        "without history, the coordinator must not replace dashboard state with an unmerged undo batch"
      );
    } finally {
      await fs.rm(workspaceRoot, { recursive: true, force: true });
    }
  });

  test("refuses pre-import undo while allowing post-import and native outputs", async () => {
    const workspaceRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-undo-import-boundary-")
    );
    try {
      const workflowKey = "undo-import-boundary" as WorkflowKey;
      const runRef = "run-2026-08-11T00-00-00-000Z" as RunRef;
      const runFilePath = WorkflowPaths.runFilePath(
        workspaceRoot,
        workflowKey,
        runRef
      );
      await fs.mkdir(path.dirname(runFilePath), { recursive: true });
      await fs.writeFile(runFilePath, JSON.stringify({}), "utf8");
      const filePath = path.join(workspaceRoot, "bundle.txt");
      const target = {
        kind: FINAL_STEP_PHASES.QUEUE,
        stepIndex: 0,
      } as const;
      const makeOrchestrator = (
        importedSequenceBoundary: number | undefined,
        outputSequence: number | undefined
      ) =>
        ({
          getWorkspaceSnapshotFileContent: async () => ({
            contentToRestore: "bundle supplied content",
          }),
          getOutputHistoryManager: () => ({
            getHistoryFilePath: () => "history.json",
            loadHistory: async () => ({
              importedSequenceBoundary,
              orderedEntries: [
                {
                  kind: OUTPUT_HISTORY_KINDS.CLI,
                  target,
                  sequence: outputSequence ?? 2,
                },
              ],
            }),
          }),
          isRunInFlight: async () => false,
        }) as unknown as WorkflowOrchestrator;

      const undo = async (
        importedSequenceBoundary: number | undefined,
        outputSequence: number | undefined,
        requestId: string
      ) => {
        await fs.writeFile(filePath, "workspace content", "utf8");
        const messages: Record<string, unknown>[] = [];
        const coordinator = new UndoRedoCoordinator(
          () => makeOrchestrator(importedSequenceBoundary, outputSequence),
          () => ({ executionRoot: workspaceRoot, namedWorkspaceRoots: [] })
        );
        await coordinator.handleUndoPromptChanges(
          {
            type: MESSAGE_TYPES.UNDO_PROMPT_CHANGES,
            data: {
              requestId,
              target,
              workflowKey,
              runRef,
              files: [
                {
                  path: "bundle.txt",
                  action: UNDO_FILE_ACTIONS.RESTORE_CONTENT,
                  contentToRestore: "bundle supplied content",
                },
              ],
            },
          },
          ((message: Record<string, unknown>) =>
            messages.push(message)) as PostMessageFn
        );
        return {
          content: await fs.readFile(filePath, "utf8"),
          messages,
        };
      };

      const preImport = await undo(10, 2, "pre-import");
      assert.strictEqual(preImport.content, "workspace content");
      assert.ok(
        JSON.stringify(preImport.messages).includes("imported"),
        "the refusal should explain that imported history is read-only"
      );

      const postImport = await undo(10, 12, "post-import");
      assert.strictEqual(postImport.content, "bundle supplied content");

      const native = await undo(undefined, 2, "native");
      assert.strictEqual(native.content, "bundle supplied content");
    } finally {
      await fs.rm(workspaceRoot, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 50,
      });
    }
  });

  test("posts the merged undo record returned by history", async () => {
    const workspaceRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-undo-merged-post-")
    );
    try {
      await fs.writeFile(path.join(workspaceRoot, "B.ts"), "after\n", "utf8");
      const workflowKey = "undo-merged-post" as WorkflowKey;
      const runRef = "run-2026-08-11T00-00-00-000Z" as RunRef;
      const runFilePath = WorkflowPaths.runFilePath(
        workspaceRoot,
        workflowKey,
        runRef
      );
      await fs.mkdir(path.dirname(runFilePath), { recursive: true });
      await fs.writeFile(runFilePath, JSON.stringify({}), "utf8");
      const target = {
        kind: FINAL_STEP_PHASES.QUEUE,
        stepIndex: 0,
      } as const;
      const mergedRecord = {
        appliedAt: 200,
        restoredFiles: ["A.ts", "B.ts"],
        redoInstructions: [
          {
            path: "A.ts",
            action: UNDO_FILE_ACTIONS.RESTORE_CONTENT,
            contentToRestore: "redo A",
          },
          {
            path: "B.ts",
            action: UNDO_FILE_ACTIONS.RESTORE_CONTENT,
            contentToRestore: "after\n",
          },
        ],
      };
      const remainingRecord = {
        appliedAt: 200,
        restoredFiles: ["A.ts"],
        redoInstructions: [
          {
            path: "A.ts",
            action: UNDO_FILE_ACTIONS.RESTORE_CONTENT,
            contentToRestore: "redo A",
          },
        ],
        isRedone: false,
      };
      const saveUndoRecord = async () => mergedRecord;
      const loadHistory = () => {
        throw new Error("Redo should use the record returned by history");
      };
      const outputHistoryManager = {
        getHistoryFilePath: () => "history/events.jsonl",
        saveUndoRecord,
        markUndoRecordRedone: async () => remainingRecord,
        loadHistory,
      };
      const orchestrator = {
        getOutputHistoryManager: () => outputHistoryManager,
        getWorkspaceSnapshotFileContent: async () => ({
          contentToRestore: "before\n",
        }),
        isRunInFlight: async () => false,
      } as unknown as WorkflowOrchestrator;
      const coordinator = new UndoRedoCoordinator(
        () => orchestrator,
        () => ({ executionRoot: workspaceRoot, namedWorkspaceRoots: [] })
      );
      const messages: Record<string, unknown>[] = [];
      const postMessage = ((message: Record<string, unknown>) => {
        messages.push(message);
      }) as PostMessageFn;

      await coordinator.handleUndoPromptChanges(
        {
          type: MESSAGE_TYPES.UNDO_PROMPT_CHANGES,
          data: {
            requestId: "undo-merged-post",
            target,
            workflowKey,
            runRef,
            files: [
              {
                path: "B.ts",
                action: UNDO_FILE_ACTIONS.RESTORE_CONTENT,
                contentToRestore: "untrusted",
              },
            ],
          },
        },
        postMessage
      );

      const update = messages.find(
        (message) => message.type === MESSAGE_TYPES.UNDO_RECORD_UPDATED
      );
      assert.deepStrictEqual(
        update && (update as { undoRecord: unknown }).undoRecord,
        mergedRecord
      );
      assert.deepStrictEqual(
        (update as { undoRecord: { restoredFiles: string[] } }).undoRecord
          .restoredFiles,
        ["A.ts", "B.ts"]
      );

      await coordinator.handleRedoPromptChanges(
        {
          type: MESSAGE_TYPES.REDO_PROMPT_CHANGES,
          data: {
            requestId: "redo-merged-post",
            target,
            workflowKey,
            runRef,
            files: [
              {
                path: "B.ts",
                action: UNDO_FILE_ACTIONS.RESTORE_CONTENT,
                contentToRestore: "after\n",
              },
            ],
          },
        },
        postMessage
      );
      const updates = messages.filter(
        (message) => message.type === MESSAGE_TYPES.UNDO_RECORD_UPDATED
      );
      assert.deepStrictEqual(
        (updates[1] as { undoRecord: unknown }).undoRecord,
        remainingRecord
      );
    } finally {
      await fs.rm(workspaceRoot, { recursive: true, force: true });
    }
  });

  test("restores a named worktree without touching the source checkout", async () => {
    const sourceRoot = await createGitWorkspace();
    const executionRoot = path.join(
      path.dirname(sourceRoot),
      `${path.basename(sourceRoot)}-linked`
    );
    const workflowKey = "worktree-undo" as WorkflowKey;
    const runRef = "run-2026-08-11T00-00-01-000Z" as RunRef;
    try {
      git(
        sourceRoot,
        "worktree",
        "add",
        "-q",
        "-b",
        "feature/undo",
        executionRoot
      );
      await fs.writeFile(
        path.join(executionRoot, "shared.txt"),
        "agent\n",
        "utf8"
      );
      const runtime: WorkingFileWorktreeRuntime = {
        schemaVersion: 1,
        mode: "named",
        origin: "created",
        branchName: "feature/undo",
        worktreePath: executionRoot,
        executionRoot,
        executionCheckoutRoot: executionRoot,
        sourceCheckoutRoot: sourceRoot,
        namedWorkspaceRoots: [{ name: "repo", fsPath: executionRoot }],
        baseCommit: git(sourceRoot, "rev-parse", "HEAD"),
        lifecycleOwner: "user",
        lifecycleState: "ready",
        directoryState: "present",
        branchState: "present",
        updatedAt: Date.now(),
      };
      await writeRunFile(sourceRoot, runtime, workflowKey, runRef);

      const orchestrator = {
        getWorkspaceSnapshotFileContent: async () => ({
          contentToRestore: "base\n",
        }),
        isRunInFlight: async () => false,
      } as unknown as WorkflowOrchestrator;
      const coordinator = new UndoRedoCoordinator(
        () => orchestrator,
        () => ({
          executionRoot: sourceRoot,
          namedWorkspaceRoots: [{ name: "repo", fsPath: sourceRoot }],
        })
      );
      await coordinator.handleUndoPromptChanges(
        {
          type: MESSAGE_TYPES.UNDO_PROMPT_CHANGES,
          data: {
            requestId: "worktree-undo",
            workflowKey,
            runRef,
            target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
            files: [
              {
                path: "shared.txt",
                action: UNDO_FILE_ACTIONS.RESTORE_CONTENT,
                contentToRestore: "base\n",
              },
            ],
          },
        },
        (() => undefined) as PostMessageFn
      );

      assert.strictEqual(
        await fs.readFile(path.join(sourceRoot, "shared.txt"), "utf8"),
        "base\n"
      );
      assert.strictEqual(
        await fs.readFile(path.join(executionRoot, "shared.txt"), "utf8"),
        "base\n"
      );

      runtime.branchName = "feature/not-the-checked-out-branch";
      await fs.writeFile(
        path.join(executionRoot, "shared.txt"),
        "agent-again\n",
        "utf8"
      );
      await writeRunFile(sourceRoot, runtime, workflowKey, runRef);
      await coordinator.handleUndoPromptChanges(
        {
          type: MESSAGE_TYPES.UNDO_PROMPT_CHANGES,
          data: {
            requestId: "mismatched-worktree-undo",
            workflowKey,
            runRef,
            target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
            files: [
              {
                path: "shared.txt",
                action: UNDO_FILE_ACTIONS.RESTORE_CONTENT,
                contentToRestore: "must-not-apply\n",
              },
            ],
          },
        },
        (() => undefined) as PostMessageFn
      );
      assert.strictEqual(
        await fs.readFile(path.join(executionRoot, "shared.txt"), "utf8"),
        "agent-again\n"
      );
    } finally {
      await fs.rm(sourceRoot, { recursive: true, force: true });
      await fs.rm(executionRoot, { recursive: true, force: true });
    }
  });

  test("refuses a missing recorded worktree even when called directly", async () => {
    const sourceRoot = await createGitWorkspace();
    const missingRoot = path.join(path.dirname(sourceRoot), "missing-worktree");
    const workflowKey = "missing-worktree-undo" as WorkflowKey;
    const runRef = "run-2026-08-11T00-00-02-000Z" as RunRef;
    try {
      const runtime: WorkingFileWorktreeRuntime = {
        schemaVersion: 1,
        mode: "named",
        origin: "recovered",
        branchName: "feature/missing",
        worktreePath: missingRoot,
        executionRoot: missingRoot,
        executionCheckoutRoot: missingRoot,
        sourceCheckoutRoot: sourceRoot,
        namedWorkspaceRoots: [{ name: "repo", fsPath: missingRoot }],
        baseCommit: git(sourceRoot, "rev-parse", "HEAD"),
        lifecycleOwner: "user",
        lifecycleState: "ready",
        directoryState: "present",
        branchState: "present",
        updatedAt: Date.now(),
      };
      await writeRunFile(sourceRoot, runtime, workflowKey, runRef);
      const coordinator = new UndoRedoCoordinator(
        () => undefined,
        () => ({ executionRoot: sourceRoot, namedWorkspaceRoots: [] })
      );

      await coordinator.handleUndoPromptChanges(
        {
          type: MESSAGE_TYPES.UNDO_PROMPT_CHANGES,
          data: {
            requestId: "missing-worktree-undo",
            workflowKey,
            runRef,
            target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
            files: [
              {
                path: "shared.txt",
                action: UNDO_FILE_ACTIONS.RESTORE_CONTENT,
                contentToRestore: "overwritten\n",
              },
            ],
          },
        },
        (() => undefined) as PostMessageFn
      );

      assert.strictEqual(
        await fs.readFile(path.join(sourceRoot, "shared.txt"), "utf8"),
        "base\n"
      );
    } finally {
      await fs.rm(sourceRoot, { recursive: true, force: true });
    }
  });

  test("still undoes a settled managed run whose kept directory is present", async () => {
    const sourceRoot = await createGitWorkspace();
    const executionRoot = path.join(
      path.dirname(sourceRoot),
      `${path.basename(sourceRoot)}-kept`
    );
    const workflowKey = "kept-managed-undo" as WorkflowKey;
    const runRef = "run-2026-08-11T00-00-04-000Z" as RunRef;
    try {
      git(
        sourceRoot,
        "worktree",
        "add",
        "-q",
        "-b",
        "ctrlyoke/kept",
        executionRoot
      );
      await fs.writeFile(
        path.join(executionRoot, "shared.txt"),
        "agent\n",
        "utf8"
      );
      // `keep: true` settles the run without removing the checkout. Settlement
      // alone must not disable undo — only losing the directory does.
      await writeRunFile(
        sourceRoot,
        {
          schemaVersion: 1,
          mode: "managed",
          origin: "created",
          branchName: "ctrlyoke/kept",
          worktreePath: executionRoot,
          executionRoot,
          executionCheckoutRoot: executionRoot,
          sourceCheckoutRoot: sourceRoot,
          namedWorkspaceRoots: [{ name: "repo", fsPath: executionRoot }],
          baseCommit: git(sourceRoot, "rev-parse", "HEAD"),
          lifecycleOwner: "ctrlyoke",
          lifecycleState: "settled",
          landingOutcome: "landed",
          directoryState: "present",
          branchState: "present",
          updatedAt: Date.now(),
        },
        workflowKey,
        runRef
      );

      const orchestrator = {
        getWorkspaceSnapshotFileContent: async () => ({
          contentToRestore: "base\n",
        }),
        isRunInFlight: async () => false,
      } as unknown as WorkflowOrchestrator;
      const coordinator = new UndoRedoCoordinator(
        () => orchestrator,
        () => ({
          executionRoot: sourceRoot,
          namedWorkspaceRoots: [{ name: "repo", fsPath: sourceRoot }],
        })
      );
      await coordinator.handleUndoPromptChanges(
        {
          type: MESSAGE_TYPES.UNDO_PROMPT_CHANGES,
          data: {
            requestId: "kept-managed-undo",
            workflowKey,
            runRef,
            target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
            files: [
              {
                path: "shared.txt",
                action: UNDO_FILE_ACTIONS.RESTORE_CONTENT,
                contentToRestore: "base\n",
              },
            ],
          },
        },
        (() => undefined) as PostMessageFn
      );

      assert.strictEqual(
        await fs.readFile(path.join(executionRoot, "shared.txt"), "utf8"),
        "base\n"
      );
    } finally {
      await fs.rm(sourceRoot, { recursive: true, force: true });
      await fs.rm(executionRoot, { recursive: true, force: true });
    }
  });

  test("refuses filesystem undo for a landed managed run with a clear explanation", async () => {
    const sourceRoot = await createGitWorkspace();
    const workflowKey = "landed-managed-undo" as WorkflowKey;
    const runRef = "run-2026-08-11T00-00-03-000Z" as RunRef;
    const messages: Array<{
      type?: string;
      data?: { failedFiles?: Array<{ error: string }> };
    }> = [];
    try {
      await writeRunFile(
        sourceRoot,
        {
          schemaVersion: 1,
          mode: "managed",
          origin: "created",
          branchName: "ctrlyoke/landed",
          worktreePath: path.join(sourceRoot, "missing-managed-worktree"),
          executionRoot: path.join(sourceRoot, "missing-managed-worktree"),
          executionCheckoutRoot: path.join(
            sourceRoot,
            "missing-managed-worktree"
          ),
          sourceCheckoutRoot: sourceRoot,
          namedWorkspaceRoots: [],
          baseCommit: git(sourceRoot, "rev-parse", "HEAD"),
          lifecycleOwner: "ctrlyoke",
          lifecycleState: "settled",
          landingOutcome: "landed",
          directoryState: "removed",
          branchState: "present",
          updatedAt: Date.now(),
        },
        workflowKey,
        runRef
      );
      const coordinator = new UndoRedoCoordinator(
        () => undefined,
        () => ({ executionRoot: sourceRoot, namedWorkspaceRoots: [] })
      );

      await coordinator.handleUndoPromptChanges(
        {
          type: MESSAGE_TYPES.UNDO_PROMPT_CHANGES,
          data: {
            requestId: "landed-managed-undo",
            workflowKey,
            runRef,
            target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
            files: [
              {
                path: "shared.txt",
                action: UNDO_FILE_ACTIONS.RESTORE_CONTENT,
                contentToRestore: "must-not-apply\n",
              },
            ],
          },
        },
        ((message) =>
          messages.push(message as (typeof messages)[number])) as PostMessageFn
      );

      const result = messages.find(
        (message) => message.type === MESSAGE_TYPES.UNDO_PROMPT_RESULT
      );
      assert.match(
        result?.data?.failedFiles?.[0]?.error ?? "",
        /landed as a branch/
      );
      assert.strictEqual(
        await fs.readFile(path.join(sourceRoot, "shared.txt"), "utf8"),
        "base\n"
      );
    } finally {
      await fs.rm(sourceRoot, { recursive: true, force: true });
    }
  });

  suite("child attempts", function () {
    const CHILD: ChildRunPath = [{ segment: "abcdef012345", attempt: 1 }];
    const workflowKey = "child-undo" as WorkflowKey;
    const runRef = "run-2026-12-03T00-00-00-000Z" as RunRef;

    async function writeChildRunFile(
      stateRoot: string,
      child: ChildRunPath,
      runtime: Record<string, unknown> = {}
    ): Promise<void> {
      const filePath = childRunFilePath(stateRoot, workflowKey, runRef, child);
      await fs.mkdir(path.dirname(filePath), { recursive: true });
      await fs.writeFile(
        path.join(
          path.dirname(filePath),
          WorkflowPaths.CHILD_RUN_STATE_FILE_NAME
        ),
        JSON.stringify({ runtime })
      );
    }

    async function writeRootRunFile(stateRoot: string): Promise<void> {
      const filePath = WorkflowPaths.runFilePath(
        stateRoot,
        workflowKey,
        runRef
      );
      await fs.mkdir(path.dirname(filePath), { recursive: true });
      await fs.writeFile(filePath, "{}");
    }

    async function addWorktree(
      sourceRoot: string,
      suffix: string,
      branch: string,
      overrides: Partial<WorkingFileWorktreeRuntime> = {}
    ): Promise<{ root: string; runtime: WorkingFileWorktreeRuntime }> {
      const root = path.join(
        path.dirname(sourceRoot),
        `${path.basename(sourceRoot)}-${suffix}`
      );
      git(sourceRoot, "worktree", "add", "-q", "-b", branch, root);
      const runtime: WorkingFileWorktreeRuntime = {
        schemaVersion: 1,
        mode: "named",
        origin: "created",
        branchName: branch,
        worktreePath: root,
        executionRoot: root,
        executionCheckoutRoot: root,
        sourceCheckoutRoot: sourceRoot,
        namedWorkspaceRoots: [{ name: "repo", fsPath: root }],
        baseCommit: git(sourceRoot, "rev-parse", "HEAD"),
        lifecycleOwner: "user",
        lifecycleState: "ready",
        directoryState: "present",
        branchState: "present",
        updatedAt: Date.now(),
        ...overrides,
      };
      return { root, runtime };
    }

    interface Harness {
      coordinator: UndoRedoCoordinator;
      messages: Array<Record<string, any>>;
      postMessage: PostMessageFn;
      inFlight: unknown[];
      snapshotAddresses: unknown[];
      historyAddresses: unknown[];
      notified: unknown[];
    }

    function createHarness(
      stateRoot: string,
      options: {
        running?: boolean;
        importedSequenceBoundary?: number;
      } = {}
    ): Harness {
      const inFlight: unknown[] = [];
      const snapshotAddresses: unknown[] = [];
      const historyAddresses: unknown[] = [];
      const notified: unknown[] = [];
      const historyManager = {
        getHistoryFilePath: (address: unknown) => {
          historyAddresses.push(address);
          return "history/events.jsonl";
        },
        loadHistory: async () => ({
          orderedEntries: [],
          importedSequenceBoundary: options.importedSequenceBoundary,
        }),
        saveUndoRecord: async (_file: string, _target: unknown, record: any) =>
          record,
        markUndoRecordRedone: async () => ({
          appliedAt: 1,
          restoredFiles: [],
          redoInstructions: [],
          isRedone: true,
        }),
      };
      const orchestrator = {
        getOutputHistoryManager: () => historyManager,
        getWorkspaceSnapshotFileContent: async (address: unknown) => {
          snapshotAddresses.push(address);
          return { contentToRestore: "restored\n" };
        },
        isRunInFlight: async (address: unknown) => {
          inFlight.push(address);
          return options.running === true;
        },
        notifyChildRunChangesRecorded: (address: unknown) =>
          notified.push(address),
      } as unknown as WorkflowOrchestrator;
      const messages: Array<Record<string, any>> = [];
      const postMessage = ((message: Record<string, any>) => {
        messages.push(message);
      }) as PostMessageFn;
      return {
        coordinator: new UndoRedoCoordinator(
          () => orchestrator,
          () => ({ executionRoot: stateRoot, namedWorkspaceRoots: [] })
        ),
        messages,
        postMessage,
        inFlight,
        snapshotAddresses,
        historyAddresses,
        notified,
      };
    }

    const target = { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 } as const;
    const restoreShared = [
      {
        path: "shared.txt",
        action: UNDO_FILE_ACTIONS.RESTORE_CONTENT,
        contentToRestore: "untrusted\n",
      },
    ];

    function resultOf(harness: Harness) {
      return harness.messages.find(
        (message) => message.type === MESSAGE_TYPES.UNDO_PROMPT_RESULT
      )!.data as {
        restoredFiles: string[];
        failedFiles: Array<{ path: string; error: string }>;
      };
    }

    test("undoes into the parent's worktree when the child records none, reading the child's own history", async () => {
      const sourceRoot = await createGitWorkspace();
      let linked: string | undefined;
      try {
        const worktree = await addWorktree(sourceRoot, "inherit", "feature/in");
        linked = worktree.root;
        await fs.writeFile(path.join(linked, "shared.txt"), "agent\n", "utf8");
        await writeRunFile(sourceRoot, worktree.runtime, workflowKey, runRef);
        await writeChildRunFile(sourceRoot, CHILD);
        const harness = createHarness(sourceRoot);

        await harness.coordinator.handleUndoPromptChanges(
          {
            type: MESSAGE_TYPES.UNDO_PROMPT_CHANGES,
            data: {
              requestId: "child-undo",
              target,
              workflowKey,
              runRef,
              child: CHILD,
              files: restoreShared,
            },
          },
          harness.postMessage
        );

        assert.strictEqual(
          await fs.readFile(path.join(linked, "shared.txt"), "utf8"),
          "restored\n"
        );
        assert.strictEqual(
          await fs.readFile(path.join(sourceRoot, "shared.txt"), "utf8"),
          "base\n"
        );
        const childAddress = { workflowKey, runRef, child: CHILD };
        assert.deepStrictEqual(harness.snapshotAddresses, [childAddress]);
        assert.deepStrictEqual(harness.historyAddresses[0], {
          workflowKey,
          runRef,
        });
        assert.deepStrictEqual(harness.historyAddresses.at(-1), childAddress);
        assert.deepStrictEqual(harness.inFlight, [{ workflowKey, runRef }]);
        const update = harness.messages.find(
          (message) => message.type === MESSAGE_TYPES.UNDO_RECORD_UPDATED
        );
        assert.deepStrictEqual(update?.child, CHILD);
        assert.deepStrictEqual(harness.notified, [childAddress]);
        assert.deepStrictEqual(resultOf(harness).restoredFiles, ["shared.txt"]);
      } finally {
        await fs.rm(sourceRoot, { recursive: true, force: true });
        if (linked) await fs.rm(linked, { recursive: true, force: true });
      }
    });

    test("prefers the child's own recorded worktree over its ancestor's", async () => {
      const sourceRoot = await createGitWorkspace();
      const created: string[] = [];
      try {
        const parent = await addWorktree(sourceRoot, "parent", "feature/p");
        const own = await addWorktree(sourceRoot, "own", "feature/own");
        created.push(parent.root, own.root);
        await fs.writeFile(path.join(parent.root, "shared.txt"), "p\n", "utf8");
        await fs.writeFile(path.join(own.root, "shared.txt"), "c\n", "utf8");
        await writeRunFile(sourceRoot, parent.runtime, workflowKey, runRef);
        await writeChildRunFile(sourceRoot, CHILD, { worktree: own.runtime });
        const harness = createHarness(sourceRoot);

        await harness.coordinator.handleUndoPromptChanges(
          {
            type: MESSAGE_TYPES.UNDO_PROMPT_CHANGES,
            data: {
              requestId: "child-own",
              target,
              workflowKey,
              runRef,
              child: CHILD,
              files: restoreShared,
            },
          },
          harness.postMessage
        );

        assert.strictEqual(
          await fs.readFile(path.join(own.root, "shared.txt"), "utf8"),
          "restored\n"
        );
        assert.strictEqual(
          await fs.readFile(path.join(parent.root, "shared.txt"), "utf8"),
          "p\n"
        );
      } finally {
        await fs.rm(sourceRoot, { recursive: true, force: true });
        for (const dir of created) {
          await fs.rm(dir, { recursive: true, force: true });
        }
      }
    });

    test("walks past an intermediate child that records no worktree", async () => {
      const sourceRoot = await createGitWorkspace();
      let linked: string | undefined;
      try {
        const worktree = await addWorktree(sourceRoot, "deep", "feature/deep");
        linked = worktree.root;
        await fs.writeFile(path.join(linked, "shared.txt"), "agent\n", "utf8");
        const grandchild: ChildRunPath = [
          ...CHILD,
          { segment: "p1", attempt: 2 },
        ];
        await writeRunFile(sourceRoot, worktree.runtime, workflowKey, runRef);
        await writeChildRunFile(sourceRoot, CHILD);
        await writeChildRunFile(sourceRoot, grandchild);
        const harness = createHarness(sourceRoot);

        await harness.coordinator.handleUndoPromptChanges(
          {
            type: MESSAGE_TYPES.UNDO_PROMPT_CHANGES,
            data: {
              requestId: "grandchild",
              target,
              workflowKey,
              runRef,
              child: grandchild,
              files: restoreShared,
            },
          },
          harness.postMessage
        );

        assert.strictEqual(
          await fs.readFile(path.join(linked, "shared.txt"), "utf8"),
          "restored\n"
        );
        assert.deepStrictEqual(harness.inFlight, [{ workflowKey, runRef }]);
      } finally {
        await fs.rm(sourceRoot, { recursive: true, force: true });
        if (linked) await fs.rm(linked, { recursive: true, force: true });
      }
    });

    test("refuses undo and redo while the root tree executes, asking about the root", async () => {
      const root = await fs.mkdtemp(
        path.join(os.tmpdir(), "ctrlyoke-child-live-")
      );
      try {
        await fs.writeFile(path.join(root, "shared.txt"), "live\n", "utf8");
        await writeChildRunFile(root, CHILD);
        const harness = createHarness(root, { running: true });
        const files = [
          { path: "shared.txt", action: UNDO_FILE_ACTIONS.DELETE },
        ];

        await harness.coordinator.handleUndoPromptChanges(
          {
            type: MESSAGE_TYPES.UNDO_PROMPT_CHANGES,
            data: {
              requestId: "undo-live",
              target,
              workflowKey,
              runRef,
              child: CHILD,
              files,
            },
          },
          harness.postMessage
        );
        await harness.coordinator.handleRedoWorkflowChanges(
          {
            type: MESSAGE_TYPES.REDO_WORKFLOW_CHANGES,
            data: {
              requestId: "redo-live",
              workflowKey,
              runRef,
              child: CHILD,
              entries: [{ target, files }],
            },
          },
          harness.postMessage
        );

        assert.strictEqual(
          await fs.readFile(path.join(root, "shared.txt"), "utf8"),
          "live\n"
        );
        assert.deepStrictEqual(harness.inFlight, [
          { workflowKey, runRef },
          { workflowKey, runRef },
        ]);
        for (const message of harness.messages) {
          assert.strictEqual(message.type, MESSAGE_TYPES.UNDO_PROMPT_RESULT);
          assert.deepStrictEqual(message.data.failedFiles, [
            { path: "shared.txt", error: IN_FLIGHT_RUN_UNDO_BLOCKED_MESSAGE },
          ]);
        }
        assert.deepStrictEqual(harness.notified, []);
      } finally {
        await fs.rm(root, { recursive: true, force: true });
      }
    });

    test("reports a conflict when a later parent step changed the same lines", async () => {
      const sourceRoot = await createGitWorkspace();
      let linked: string | undefined;
      try {
        const worktree = await addWorktree(sourceRoot, "conflict", "feature/c");
        linked = worktree.root;
        // The child changed `base` to `child`; a later parent step then made it `parent`.
        await fs.writeFile(path.join(linked, "shared.txt"), "parent\n", "utf8");
        await writeRunFile(sourceRoot, worktree.runtime, workflowKey, runRef);
        await writeChildRunFile(sourceRoot, CHILD);
        const harness = createHarness(sourceRoot);
        const structuredPatch = Diff.structuredPatch(
          "shared.txt",
          "shared.txt",
          "base\n",
          "child\n"
        ).hunks as UnifiedDiffHunk[];

        await harness.coordinator.handleUndoPromptChanges(
          {
            type: MESSAGE_TYPES.UNDO_PROMPT_CHANGES,
            data: {
              requestId: "child-conflict",
              target,
              workflowKey,
              runRef,
              child: CHILD,
              files: [
                {
                  path: "shared.txt",
                  action: UNDO_FILE_ACTIONS.REVERSE_PATCH,
                  structuredPatch,
                },
              ],
            },
          },
          harness.postMessage
        );

        const result = resultOf(harness);
        assert.deepStrictEqual(result.restoredFiles, []);
        assert.match(result.failedFiles[0].error, /did not apply cleanly/);
        assert.strictEqual(
          await fs.readFile(path.join(linked, "shared.txt"), "utf8"),
          "parent\n"
        );
        assert.ok(
          !harness.messages.some(
            (message) => message.type === MESSAGE_TYPES.UNDO_RECORD_UPDATED
          )
        );
      } finally {
        await fs.rm(sourceRoot, { recursive: true, force: true });
        if (linked) await fs.rm(linked, { recursive: true, force: true });
      }
    });

    test("refuses a child whose inherited managed worktree directory was removed", async () => {
      const sourceRoot = await createGitWorkspace();
      try {
        const gone = path.join(sourceRoot, "removed-managed-worktree");
        await writeRunFile(
          sourceRoot,
          {
            schemaVersion: 1,
            mode: "managed",
            origin: "created",
            branchName: "ctrlyoke/landed-child",
            worktreePath: gone,
            executionRoot: gone,
            executionCheckoutRoot: gone,
            sourceCheckoutRoot: sourceRoot,
            namedWorkspaceRoots: [],
            baseCommit: git(sourceRoot, "rev-parse", "HEAD"),
            lifecycleOwner: "ctrlyoke",
            lifecycleState: "settled",
            landingOutcome: "landed",
            directoryState: "removed",
            branchState: "present",
            updatedAt: Date.now(),
          },
          workflowKey,
          runRef
        );
        await writeChildRunFile(sourceRoot, CHILD);
        const harness = createHarness(sourceRoot);

        await harness.coordinator.handleUndoPromptChanges(
          {
            type: MESSAGE_TYPES.UNDO_PROMPT_CHANGES,
            data: {
              requestId: "child-landed",
              target,
              workflowKey,
              runRef,
              child: CHILD,
              files: restoreShared,
            },
          },
          harness.postMessage
        );

        assert.match(
          resultOf(harness).failedFiles[0].error,
          /landed as a branch/
        );
        assert.strictEqual(
          await fs.readFile(path.join(sourceRoot, "shared.txt"), "utf8"),
          "base\n"
        );
      } finally {
        await fs.rm(sourceRoot, { recursive: true, force: true });
      }
    });

    test("redoes a child's changes and records the redo against the child", async () => {
      const root = await fs.mkdtemp(
        path.join(os.tmpdir(), "ctrlyoke-child-redo-")
      );
      try {
        await fs.writeFile(path.join(root, "shared.txt"), "undone\n", "utf8");
        await writeRootRunFile(root);
        await writeChildRunFile(root, CHILD);
        const harness = createHarness(root);

        await harness.coordinator.handleRedoPromptChanges(
          {
            type: MESSAGE_TYPES.REDO_PROMPT_CHANGES,
            data: {
              requestId: "child-redo",
              target,
              workflowKey,
              runRef,
              child: CHILD,
              files: [
                {
                  path: "shared.txt",
                  action: UNDO_FILE_ACTIONS.RESTORE_CONTENT,
                  contentToRestore: "redone\n",
                },
              ],
            },
          },
          harness.postMessage
        );

        assert.strictEqual(
          await fs.readFile(path.join(root, "shared.txt"), "utf8"),
          "redone\n"
        );
        const update = harness.messages.find(
          (message) => message.type === MESSAGE_TYPES.UNDO_RECORD_UPDATED
        );
        assert.deepStrictEqual(update?.child, CHILD);
        assert.strictEqual(update?.runRef, runRef);
        assert.deepStrictEqual(harness.historyAddresses.at(-1), {
          workflowKey,
          runRef,
          child: CHILD,
        });
      } finally {
        await fs.rm(root, { recursive: true, force: true });
      }
    });

    test("a top-level undo names no child and notifies no row", async () => {
      const root = await fs.mkdtemp(
        path.join(os.tmpdir(), "ctrlyoke-top-undo-")
      );
      try {
        await fs.writeFile(path.join(root, "shared.txt"), "x\n", "utf8");
        await fs.mkdir(
          path.dirname(WorkflowPaths.runFilePath(root, workflowKey, runRef)),
          {
            recursive: true,
          }
        );
        await fs.writeFile(
          WorkflowPaths.runFilePath(root, workflowKey, runRef),
          "{}"
        );
        const harness = createHarness(root);

        await harness.coordinator.handleUndoPromptChanges(
          {
            type: MESSAGE_TYPES.UNDO_PROMPT_CHANGES,
            data: {
              requestId: "top",
              target,
              workflowKey,
              runRef,
              files: restoreShared,
            },
          },
          harness.postMessage
        );

        const update = harness.messages.find(
          (message) => message.type === MESSAGE_TYPES.UNDO_RECORD_UPDATED
        );
        assert.ok(update && !("child" in update));
        assert.deepStrictEqual(harness.notified, []);
      } finally {
        await fs.rm(root, { recursive: true, force: true });
      }
    });

    test("an imported root makes every child entry read-only", async () => {
      const root = await fs.mkdtemp(
        path.join(os.tmpdir(), "ctrlyoke-child-imp-")
      );
      try {
        await fs.writeFile(path.join(root, "shared.txt"), "x\n", "utf8");
        await writeChildRunFile(root, CHILD);
        const harness = createHarness(root, { importedSequenceBoundary: 5 });

        await harness.coordinator.handleUndoPromptChanges(
          {
            type: MESSAGE_TYPES.UNDO_PROMPT_CHANGES,
            data: {
              requestId: "child-imported",
              target,
              workflowKey,
              runRef,
              child: CHILD,
              files: restoreShared,
            },
          },
          harness.postMessage
        );

        assert.strictEqual(
          resultOf(harness).failedFiles[0].error,
          IMPORTED_OUTPUT_READ_ONLY_MESSAGE
        );
        assert.strictEqual(
          await fs.readFile(path.join(root, "shared.txt"), "utf8"),
          "x\n"
        );
        // The boundary is read from the root's timeline, not the child's.
        assert.deepStrictEqual(harness.historyAddresses[0], {
          workflowKey,
          runRef,
        });
      } finally {
        await fs.rm(root, { recursive: true, force: true });
      }
    });

    test("refuses a malformed child path instead of reading it as the root", async () => {
      const root = await fs.mkdtemp(
        path.join(os.tmpdir(), "ctrlyoke-child-bad-")
      );
      try {
        await fs.writeFile(path.join(root, "shared.txt"), "keep\n", "utf8");
        const harness = createHarness(root);

        await harness.coordinator.handleUndoPromptChanges(
          {
            type: MESSAGE_TYPES.UNDO_PROMPT_CHANGES,
            data: {
              requestId: "child-bad",
              target,
              workflowKey,
              runRef,
              child: [{ segment: "../escape", attempt: 1 }],
              files: restoreShared,
            },
          },
          harness.postMessage
        );

        assert.match(resultOf(harness).failedFiles[0].error, /not valid/);
        assert.strictEqual(
          await fs.readFile(path.join(root, "shared.txt"), "utf8"),
          "keep\n"
        );
        assert.deepStrictEqual(harness.inFlight, []);
      } finally {
        await fs.rm(root, { recursive: true, force: true });
      }
    });
  });
});
