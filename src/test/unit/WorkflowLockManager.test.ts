import * as assert from "assert";
import * as fs from "fs/promises";
import * as os from "os";
import { setup, suite, teardown, test } from "mocha";
import {
  EXECUTION_STATES,
  PROMPT_TERMINAL_STATUS,
  RUNNER_IDS,
  type ExecutionState,
} from "../../types/DashboardConstants";
import { WorkflowLockManager } from "../../utils/WorkflowLockManager";
import { readWorkflowLock } from "../../utils/WorkflowLockInspector";
import type { ChildRunPath } from "../../types/SubWorkflowTypes";
import { writeTrustedRunFile } from "../helpers/trustedRunFile";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import type { RunRef, WorkflowKey } from "../../types/CtrlYokeTypes";
import * as path from "path";
import { errorWithCode } from "../helpers/errnoError";
import { writeChildRunFixture } from "../helpers/childRunTree";
import { splitChildRun } from "../../core/ChildDefinitionBuilder";
import { deleteChildRunAttempt } from "../../core/orchestration/ChildRunDeleter";
import type { WorkingFile } from "../../types/CtrlYokeTypes";
import { TIMELINE_STORAGE_FILES } from "../../types/WorkflowTimelineTypes";
import {
  CURRENT_SCHEMA_VERSIONS,
  PERSISTED_STORES,
} from "../../utils/PersistedSchemaGuard";

suite("WorkflowLockManager stale-run recovery", () => {
  test("heartbeat retries a transient rename failure and removes its temp file", async () => {
    const workspaceRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-lock-heartbeat-retry-")
    );
    const workflowKey = "heartbeat-retry" as WorkflowKey;
    const ownerToken = "heartbeat-owner";
    const lockPath = WorkflowLockManager.getLockPath(
      workspaceRoot,
      workflowKey
    );
    const fsPromises = require("fs/promises") as typeof import("fs/promises");
    const originalRename = fsPromises.rename;
    let renameAttempts = 0;

    try {
      await WorkflowLockManager.acquireLock(workspaceRoot, workflowKey, {
        schemaVersion: 2,
        workflowKey,
        runRef: "run-2026-01-01T00-00-00-000Z" as RunRef,
        runner: RUNNER_IDS.VSCODE,
        pid: process.pid,
        ownerToken,
        hostInstanceId: "heartbeat-host",
        executionInstanceId: "heartbeat-execution",
        startedAt: Date.now(),
        lastHeartbeat: Date.now(),
      });
      const heartbeatBefore = (
        await readWorkflowLock(workspaceRoot, workflowKey)
      )?.lastHeartbeat;

      Object.defineProperty(fsPromises, "rename", {
        configurable: true,
        value: async (source: string, destination: string) => {
          if (destination === lockPath && renameAttempts++ === 0) {
            throw errorWithCode("EPERM");
          }
          return originalRename(source, destination);
        },
      });

      await WorkflowLockManager.updateHeartbeat(
        workspaceRoot,
        workflowKey,
        ownerToken
      );

      const heartbeatAfter = (
        await readWorkflowLock(workspaceRoot, workflowKey)
      )?.lastHeartbeat;
      assert.ok(
        heartbeatAfter !== undefined && heartbeatAfter > (heartbeatBefore ?? 0),
        "the retried write should publish the updated heartbeat"
      );
      assert.strictEqual(renameAttempts, 2);
      assert.deepStrictEqual(
        (await fs.readdir(path.dirname(lockPath))).filter((name) =>
          name.endsWith(".tmp")
        ),
        [],
        "successful retry must leave no temporary file in the lineage"
      );
    } finally {
      Object.defineProperty(fsPromises, "rename", {
        configurable: true,
        value: originalRename,
      });
      await fs.rm(workspaceRoot, { recursive: true, force: true });
    }
  });

  test("normalization cannot overwrite or remove a successor acquired during run-file rename", async function () {
    this.timeout(15_000);
    const workspaceRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-lock-successor-race-")
    );
    const workflowKey = "successor-race" as WorkflowKey;
    const runRef = "run-2026-01-01T00-00-00-000Z" as RunRef;
    const successorRunRef = "run-2026-01-01T00-00-01-000Z" as RunRef;
    const runFilePath = WorkflowPaths.runFilePath(
      workspaceRoot,
      workflowKey,
      runRef
    );
    const lockPath = WorkflowLockManager.getLockPath(
      workspaceRoot,
      workflowKey
    );
    const fsPromises = require("fs/promises") as typeof import("fs/promises");
    const originalRename = fsPromises.rename;
    let successorAcquire: Promise<void> | undefined;
    let intercepted = false;

    try {
      await fs.mkdir(path.dirname(runFilePath), { recursive: true });
      const successorRunFilePath = WorkflowPaths.runFilePath(
        workspaceRoot,
        workflowKey,
        successorRunRef
      );
      await fs.writeFile(
        runFilePath,
        JSON.stringify({
          steps: [{ prompt: "interrupted" }],
          _runtime: {
            currentIndex: 0,
            executionState: EXECUTION_STATES.RUNNING,
          },
        }),
        "utf8"
      );
      await fs.writeFile(
        lockPath,
        JSON.stringify({
          schemaVersion: 2,
          workflowKey,
          runRef,
          runner: RUNNER_IDS.VSCODE,
          pid: 999_999,
          ownerToken: "stale-owner",
          startedAt: 0,
          lastHeartbeat: 0,
        }),
        "utf8"
      );

      Object.defineProperty(fsPromises, "rename", {
        configurable: true,
        value: async (source: string, destination: string) => {
          if (destination === runFilePath && !intercepted) {
            intercepted = true;
            successorAcquire = WorkflowLockManager.acquireLock(
              workspaceRoot,
              workflowKey,
              {
                schemaVersion: 2,
                workflowKey,
                runRef: successorRunRef,
                runner: RUNNER_IDS.VSCODE,
                pid: process.pid,
                ownerToken: "successor-owner",
                hostInstanceId: "successor-host",
                executionInstanceId: "successor-execution",
                startedAt: Date.now(),
                lastHeartbeat: Date.now(),
              }
            ).then(async () => {
              await fs.mkdir(path.dirname(successorRunFilePath), {
                recursive: true,
              });
              await fs.writeFile(
                successorRunFilePath,
                JSON.stringify({
                  steps: [{ prompt: "successor state" }],
                  _runtime: {
                    currentIndex: 0,
                    executionState: EXECUTION_STATES.RUNNING,
                    successorMarker: "preserved",
                  },
                }),
                "utf8"
              );
            });
            // Give the successor time to acquire while stale run recovery is
            // still writing the old run file.
            await new Promise((resolve) => setTimeout(resolve, 20));
          }
          return originalRename(source, destination);
        },
      });

      await WorkflowLockManager.normalizeStaleLocks(workspaceRoot, [
        workflowKey,
      ]);
      await successorAcquire;

      assert.ok(
        intercepted,
        "normalization should atomically rename the run file"
      );
      assert.strictEqual(
        (await readWorkflowLock(workspaceRoot, workflowKey))?.ownerToken,
        "successor-owner"
      );
      assert.strictEqual(
        JSON.parse(await fs.readFile(successorRunFilePath, "utf8"))._runtime
          .successorMarker,
        "preserved"
      );
      await assert.rejects(
        WorkflowLockManager.acquireLock(workspaceRoot, workflowKey, {
          schemaVersion: 2,
          workflowKey,
          runRef: successorRunRef,
          runner: RUNNER_IDS.VSCODE,
          pid: process.pid,
          ownerToken: "third-owner",
          hostInstanceId: "third-host",
          executionInstanceId: "third-execution",
          startedAt: Date.now(),
          lastHeartbeat: Date.now(),
        }),
        /Timed out waiting for runner lock/
      );
    } finally {
      Object.defineProperty(fsPromises, "rename", {
        configurable: true,
        value: originalRename,
      });
      await fs.rm(workspaceRoot, { recursive: true, force: true });
    }
  });

  test("normalization settles the run before a same-run successor acquires its lock", async () => {
    const workspaceRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-lock-same-run-successor-")
    );
    const workflowKey = "same-run-successor" as WorkflowKey;
    const runRef = "run-2026-01-01T00-00-00-000Z" as RunRef;
    const runFilePath = WorkflowPaths.runFilePath(
      workspaceRoot,
      workflowKey,
      runRef
    );
    const lockPath = WorkflowLockManager.getLockPath(
      workspaceRoot,
      workflowKey
    );
    const fsPromises = require("fs/promises") as typeof import("fs/promises");
    const originalReadFile = fsPromises.readFile;
    let successorAcquire: Promise<void> | undefined;
    let runFileReadCount = 0;

    try {
      await fs.mkdir(path.dirname(runFilePath), { recursive: true });
      await fs.writeFile(
        runFilePath,
        JSON.stringify({
          steps: [{ prompt: "interrupted" }],
          _runtime: {
            currentIndex: 0,
            executionState: EXECUTION_STATES.RUNNING,
          },
        }),
        "utf8"
      );
      await fs.writeFile(
        lockPath,
        JSON.stringify({
          schemaVersion: 2,
          workflowKey,
          runRef,
          runner: RUNNER_IDS.VSCODE,
          pid: 999_999,
          ownerToken: "stale-owner",
          startedAt: 0,
          lastHeartbeat: 0,
        }),
        "utf8"
      );

      Object.defineProperty(fsPromises, "readFile", {
        configurable: true,
        value: async (filePath: string, encoding: BufferEncoding) => {
          if (filePath === runFilePath && runFileReadCount++ === 1) {
            successorAcquire = WorkflowLockManager.acquireLock(
              workspaceRoot,
              workflowKey,
              {
                schemaVersion: 2,
                workflowKey,
                runRef,
                runner: RUNNER_IDS.VSCODE,
                pid: process.pid,
                ownerToken: "same-run-successor",
                hostInstanceId: "successor-host",
                executionInstanceId: "successor-execution",
                startedAt: Date.now(),
                lastHeartbeat: Date.now(),
              }
            ).then(async () => {
              await fs.writeFile(
                runFilePath,
                JSON.stringify({
                  steps: [{ prompt: "successor state" }],
                  _runtime: {
                    currentIndex: 0,
                    executionState: EXECUTION_STATES.RUNNING,
                    successorMarker: "preserved",
                  },
                }),
                "utf8"
              );
            });
          }
          return originalReadFile(filePath, encoding);
        },
      });

      await WorkflowLockManager.normalizeStaleLocks(workspaceRoot, [
        workflowKey,
      ]);
      await successorAcquire;

      const successorRun = JSON.parse(await fs.readFile(runFilePath, "utf8"));
      assert.strictEqual(
        successorRun._runtime.executionState,
        EXECUTION_STATES.RUNNING
      );
      assert.strictEqual(successorRun._runtime.successorMarker, "preserved");
      assert.strictEqual(
        (await readWorkflowLock(workspaceRoot, workflowKey))?.ownerToken,
        "same-run-successor"
      );
    } finally {
      Object.defineProperty(fsPromises, "readFile", {
        configurable: true,
        value: originalReadFile,
      });
      await fs.rm(workspaceRoot, { recursive: true, force: true });
    }
  });

  test("a successor waits for the stale run-file write before acquiring the runner lock", async function () {
    this.timeout(15_000);
    const workspaceRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-lock-slow-normalize-")
    );
    const workflowKey = "slow-normalize" as WorkflowKey;
    const staleRunRef = "run-2026-01-01T00-00-00-000Z" as RunRef;
    const successorRunRef = "run-2026-01-01T00-00-01-000Z" as RunRef;
    const staleRunPath = WorkflowPaths.runFilePath(
      workspaceRoot,
      workflowKey,
      staleRunRef
    );
    const lockPath = WorkflowLockManager.getLockPath(
      workspaceRoot,
      workflowKey
    );
    const fsPromises = require("fs/promises") as typeof import("fs/promises");
    const originalRename = fsPromises.rename;
    let signalWriteStarted!: () => void;
    let finishWrite!: () => void;
    const writeStarted = new Promise<void>((resolve) => {
      signalWriteStarted = resolve;
    });
    const waitForWrite = new Promise<void>((resolve) => {
      finishWrite = resolve;
    });
    let intercepted = false;

    try {
      await fs.mkdir(path.dirname(staleRunPath), { recursive: true });
      await fs.writeFile(
        staleRunPath,
        JSON.stringify({
          steps: [{ prompt: "interrupted" }],
          _runtime: {
            currentIndex: 0,
            executionState: EXECUTION_STATES.RUNNING,
          },
        }),
        "utf8"
      );
      await fs.writeFile(
        lockPath,
        JSON.stringify({
          schemaVersion: 2,
          workflowKey,
          runRef: staleRunRef,
          runner: RUNNER_IDS.VSCODE,
          pid: 999_999,
          ownerToken: "slow-stale-owner",
          startedAt: 0,
          lastHeartbeat: 0,
        }),
        "utf8"
      );
      Object.defineProperty(fsPromises, "rename", {
        configurable: true,
        value: async (source: string, destination: string) => {
          if (destination === staleRunPath && !intercepted) {
            intercepted = true;
            signalWriteStarted();
            await waitForWrite;
          }
          return originalRename(source, destination);
        },
      });

      const normalization = WorkflowLockManager.normalizeStaleLocks(
        workspaceRoot,
        [workflowKey]
      );
      await writeStarted;
      const successorLock = {
        schemaVersion: 2 as const,
        workflowKey,
        runRef: successorRunRef,
        runner: RUNNER_IDS.VSCODE,
        pid: process.pid,
        ownerToken: "slow-write-successor",
        hostInstanceId: "successor-host",
        executionInstanceId: "successor-execution",
        startedAt: Date.now(),
        lastHeartbeat: Date.now(),
      };
      let successorAcquired = false;
      const acquisition = WorkflowLockManager.acquireLock(
        workspaceRoot,
        workflowKey,
        successorLock
      ).then(() => {
        successorAcquired = true;
      });
      await new Promise((resolve) => setTimeout(resolve, 100));
      assert.strictEqual(
        successorAcquired,
        false,
        "successor acquisition must wait for the stale run-file write"
      );

      finishWrite();
      await normalization;
      await acquisition;
      assert.strictEqual(
        (await readWorkflowLock(workspaceRoot, workflowKey))?.ownerToken,
        successorLock.ownerToken
      );
    } finally {
      finishWrite?.();
      Object.defineProperty(fsPromises, "rename", {
        configurable: true,
        value: originalRename,
      });
      await fs.rm(workspaceRoot, { recursive: true, force: true });
    }
  });

  test("reads legacy lock objects without requiring schema-v2 identity fields", async () => {
    const workspaceRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-lock-legacy-read-")
    );
    const workflowKey = "legacy-read-2026-01-01T00-00-00" as WorkflowKey;
    try {
      const lockPath = WorkflowLockManager.getLockPath(
        workspaceRoot,
        workflowKey
      );
      const legacyLock = {
        workflowKey,
        runRef: "run-2026-01-01T00-00-00-000Z",
        runner: RUNNER_IDS.VSCODE,
        pid: process.pid,
        ownerToken: "legacy-owner",
        startedAt: Date.now(),
        lastHeartbeat: Date.now(),
      };
      await fs.mkdir(path.dirname(lockPath), { recursive: true });
      await fs.writeFile(lockPath, JSON.stringify(legacyLock), "utf8");

      assert.deepStrictEqual(
        await readWorkflowLock(workspaceRoot, workflowKey),
        legacyLock
      );
    } finally {
      await fs.rm(workspaceRoot, { recursive: true, force: true });
    }
  });

  test("skips a malformed lock and still recovers later stale lineages", async () => {
    const workspaceRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-lock-malformed-")
    );
    const malformedKey = "a-bad" as WorkflowKey;
    const recoverableKey = "b-good" as WorkflowKey;
    const runRef = "run-2026-01-01T00-00-00-000Z" as RunRef;
    const runFilePath = WorkflowPaths.runFilePath(
      workspaceRoot,
      recoverableKey,
      runRef
    );
    const malformedLockPath = WorkflowLockManager.getLockPath(
      workspaceRoot,
      malformedKey
    );

    try {
      await fs.mkdir(path.dirname(malformedLockPath), { recursive: true });
      await fs.writeFile(
        malformedLockPath,
        JSON.stringify({ workflowKey: malformedKey }),
        "utf8"
      );

      await fs.mkdir(path.dirname(runFilePath), { recursive: true });
      await fs.writeFile(
        runFilePath,
        JSON.stringify({
          steps: [{ prompt: "recover this run" }],
          _runtime: {
            currentIndex: 0,
            executionState: EXECUTION_STATES.RUNNING,
          },
        }),
        "utf8"
      );
      await fs.writeFile(
        WorkflowLockManager.getLockPath(workspaceRoot, recoverableKey),
        JSON.stringify({
          workflowKey: recoverableKey,
          runRef,
          pid: 999_999,
          lastHeartbeat: 0,
        }),
        "utf8"
      );

      const result = await WorkflowLockManager.normalizeStaleLocks(
        workspaceRoot,
        [malformedKey, recoverableKey]
      );
      const recoveredRun = JSON.parse(
        await fs.readFile(runFilePath, "utf8")
      ) as {
        _runtime: { executionState: string };
      };

      assert.deepStrictEqual(result.activeRunFiles, []);
      assert.deepStrictEqual(result.recoveredRunFiles, [runFilePath]);
      assert.strictEqual(
        recoveredRun._runtime.executionState,
        EXECUTION_STATES.STOPPED
      );
      assert.deepStrictEqual(
        JSON.parse(await fs.readFile(malformedLockPath, "utf8")),
        { workflowKey: malformedKey }
      );
    } finally {
      await fs.rm(workspaceRoot, { recursive: true, force: true });
    }
  });

  test("leaves live VS Code-owned runs and locks untouched", async () => {
    const workspaceRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-lock-live-vscode-")
    );
    const cases = [
      EXECUTION_STATES.RUNNING,
      EXECUTION_STATES.PAUSING,
      EXECUTION_STATES.CANCELLING,
    ].map((executionState, index) => ({
      executionState,
      workflowKey: `live-vscode-${index}` as WorkflowKey,
      runRef: `run-2026-01-01T00-00-0${index}-000Z` as RunRef,
    }));

    try {
      const expectedRuntimes = new Map<string, Record<string, unknown>>();
      const expectedLocks = new Map<string, Record<string, unknown>>();

      for (const { executionState, workflowKey, runRef } of cases) {
        const runFilePath = WorkflowPaths.runFilePath(
          workspaceRoot,
          workflowKey,
          runRef
        );
        const runtime = {
          currentIndex: 0,
          executionState,
          sessionId: "session-survives",
          customRuntimeValue: "preserve-me",
        };
        const lock = {
          schemaVersion: 2 as const,
          workflowKey,
          runRef,
          runner: RUNNER_IDS.VSCODE,
          pid: process.pid,
          ownerToken: `live-owner-${executionState}`,
          hostInstanceId: "live-extension-host",
          executionInstanceId: "live-execution",
          startedAt: Date.now(),
          lastHeartbeat: Date.now(),
        };

        await fs.mkdir(path.dirname(runFilePath), { recursive: true });
        await fs.writeFile(
          runFilePath,
          JSON.stringify({
            steps: [{ prompt: "keep this run" }],
            _runtime: runtime,
          }),
          "utf8"
        );
        await fs.writeFile(
          WorkflowLockManager.getLockPath(workspaceRoot, workflowKey),
          JSON.stringify(lock),
          "utf8"
        );
        expectedRuntimes.set(runFilePath, runtime);
        expectedLocks.set(workflowKey, lock);
      }

      const result = await WorkflowLockManager.normalizeStaleLocks(
        workspaceRoot,
        cases.map(({ workflowKey }) => workflowKey)
      );

      assert.deepStrictEqual(result.activeRunFiles, [
        ...expectedRuntimes.keys(),
      ]);
      assert.deepStrictEqual(result.recoveredRunFiles, []);
      for (const { workflowKey, runRef } of cases) {
        const runFilePath = WorkflowPaths.runFilePath(
          workspaceRoot,
          workflowKey,
          runRef
        );
        const unchangedRun = JSON.parse(
          await fs.readFile(runFilePath, "utf8")
        ) as {
          _runtime: Record<string, unknown>;
        };
        assert.deepStrictEqual(
          unchangedRun._runtime,
          expectedRuntimes.get(runFilePath)
        );
        assert.deepStrictEqual(
          JSON.parse(
            await fs.readFile(
              WorkflowLockManager.getLockPath(workspaceRoot, workflowKey),
              "utf8"
            )
          ),
          expectedLocks.get(workflowKey)
        );
      }
    } finally {
      await fs.rm(workspaceRoot, { recursive: true, force: true });
    }
  });

  test("marks the interrupted step cancelled and removes a stale VS Code lock", async () => {
    const workspaceRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-lock-recovery-")
    );
    const workflowKey = "interrupted-2026-01-01T00-00-00" as WorkflowKey;
    const runRef = "run-2026-01-01T00-00-00-000Z" as RunRef;
    const runFilePath = WorkflowPaths.runFilePath(
      workspaceRoot,
      workflowKey,
      runRef
    );

    try {
      await fs.mkdir(path.dirname(runFilePath), { recursive: true });
      await fs.writeFile(
        runFilePath,
        JSON.stringify({
          steps: [
            {
              prompt: "continue later",
              _runtime: {
                startedAt: 100,
                sessionId: "session-survives",
              },
            },
          ],
          _runtime: {
            currentIndex: 0,
            executionState: EXECUTION_STATES.RUNNING,
          },
        }),
        "utf8"
      );
      // A stale lock: dead PID (impossible on a live system) and a long-expired heartbeat.
      await WorkflowLockManager.acquireLock(workspaceRoot, workflowKey, {
        schemaVersion: 2,
        workflowKey,
        runRef,
        runner: RUNNER_IDS.VSCODE,
        pid: 999_999,
        ownerToken: "old-owner-token",
        hostInstanceId: "old-extension-host",
        executionInstanceId: "old-execution",
        startedAt: 0,
        lastHeartbeat: 0,
      });

      const result = await WorkflowLockManager.normalizeStaleLocks(
        workspaceRoot,
        [workflowKey]
      );
      const recovered = JSON.parse(await fs.readFile(runFilePath, "utf8")) as {
        steps: Array<{
          _runtime: {
            sessionId: string;
            completedAt?: number;
            terminalStatus?: string;
          };
        }>;
        _runtime: { currentIndex: number; executionState: string };
      };

      assert.deepStrictEqual(result.activeRunFiles, []);
      assert.deepStrictEqual(result.recoveredRunFiles, [runFilePath]);
      assert.strictEqual(
        recovered._runtime.executionState,
        EXECUTION_STATES.STOPPED
      );
      assert.strictEqual(recovered._runtime.currentIndex, 1);
      assert.strictEqual(
        recovered.steps[0]._runtime.terminalStatus,
        PROMPT_TERMINAL_STATUS.CANCELLED
      );
      assert.strictEqual(
        typeof recovered.steps[0]._runtime.completedAt,
        "number"
      );
      assert.strictEqual(
        recovered.steps[0]._runtime.sessionId,
        "session-survives"
      );
      await assert.rejects(
        fs.access(WorkflowLockManager.getLockPath(workspaceRoot, workflowKey))
      );
    } finally {
      await fs.rm(workspaceRoot, { recursive: true, force: true });
    }
  });

  test("keeps a paused run paused and removes its stale lock", async () => {
    // A user pause must survive a host restart: the paused owner exits with its
    // lock still on disk, and startup must not rewrite the run to STOPPED.
    const workspaceRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-lock-paused-")
    );
    const workflowKey = "paused-2026-01-01T00-00-00" as WorkflowKey;
    const runRef = "run-2026-01-01T00-00-00-000Z" as RunRef;
    const runFilePath = WorkflowPaths.runFilePath(
      workspaceRoot,
      workflowKey,
      runRef
    );
    const pausedRun = {
      steps: [
        {
          prompt: "done before pause",
          _runtime: { startedAt: 100, completedAt: 200 },
        },
        { prompt: "next after resume" },
      ],
      _runtime: {
        currentIndex: 1,
        executionState: EXECUTION_STATES.PAUSED,
      },
    };

    try {
      await fs.mkdir(path.dirname(runFilePath), { recursive: true });
      await fs.writeFile(runFilePath, JSON.stringify(pausedRun), "utf8");
      await WorkflowLockManager.acquireLock(workspaceRoot, workflowKey, {
        schemaVersion: 2,
        workflowKey,
        runRef,
        runner: RUNNER_IDS.VSCODE,
        pid: 999_999,
        ownerToken: "paused-owner-token",
        hostInstanceId: "old-extension-host",
        executionInstanceId: "old-execution",
        startedAt: 0,
        lastHeartbeat: 0,
      });

      const result = await WorkflowLockManager.normalizeStaleLocks(
        workspaceRoot,
        [workflowKey]
      );

      assert.deepStrictEqual(result.activeRunFiles, []);
      assert.deepStrictEqual(result.recoveredRunFiles, []);
      assert.deepStrictEqual(
        JSON.parse(await fs.readFile(runFilePath, "utf8")),
        pausedRun
      );
      await assert.rejects(
        fs.access(WorkflowLockManager.getLockPath(workspaceRoot, workflowKey))
      );
    } finally {
      await fs.rm(workspaceRoot, { recursive: true, force: true });
    }
  });

  test("preserves a live active-CLI run and lock", async () => {
    const workspaceRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-lock-live-cli-")
    );
    const workflowKey = "live-cli-2026-01-01T00-00-00" as WorkflowKey;
    const runRef = "run-2026-01-01T00-00-00-000Z" as RunRef;
    const runFilePath = WorkflowPaths.runFilePath(
      workspaceRoot,
      workflowKey,
      runRef
    );
    const runtime = {
      currentIndex: 0,
      executionState: EXECUTION_STATES.RUNNING,
      sessionId: "cli-session-survives",
    };
    const lock = {
      schemaVersion: 2 as const,
      workflowKey,
      runRef,
      runner: RUNNER_IDS.CLI,
      pid: process.pid,
      ownerToken: "live-cli-owner-token",
      hostInstanceId: "cli-process",
      executionInstanceId: "cli-execution",
      startedAt: Date.now(),
      lastHeartbeat: Date.now(),
    };

    try {
      await fs.mkdir(path.dirname(runFilePath), { recursive: true });
      await fs.writeFile(
        runFilePath,
        JSON.stringify({
          steps: [{ prompt: "keep this CLI run" }],
          _runtime: runtime,
        }),
        "utf8"
      );
      const lockPath = WorkflowLockManager.getLockPath(
        workspaceRoot,
        workflowKey
      );
      await fs.writeFile(lockPath, JSON.stringify(lock), "utf8");

      const result = await WorkflowLockManager.normalizeStaleLocks(
        workspaceRoot,
        [workflowKey]
      );

      assert.deepStrictEqual(result.activeRunFiles, [runFilePath]);
      assert.deepStrictEqual(result.recoveredRunFiles, []);
      assert.deepStrictEqual(
        JSON.parse(await fs.readFile(runFilePath, "utf8")),
        { steps: [{ prompt: "keep this CLI run" }], _runtime: runtime }
      );
      assert.deepStrictEqual(
        JSON.parse(await fs.readFile(lockPath, "utf8")),
        lock
      );
    } finally {
      await fs.rm(workspaceRoot, { recursive: true, force: true });
    }
  });
});

suite("WorkflowLockManager exclusive acquire / ownerToken", () => {
  let workspaceRoot: string;
  const workflowKey = "exclusive-2026-01-01T00-00-00" as WorkflowKey;
  const runRef = "run-2026-01-01T00-00-00-000Z" as RunRef;

  function makeLock(overrides: { pid?: number; ownerToken?: string } = {}) {
    return {
      schemaVersion: 2 as const,
      workflowKey,
      runRef,
      runner: RUNNER_IDS.VSCODE,
      pid: overrides.pid ?? process.pid,
      ownerToken:
        overrides.ownerToken ?? WorkflowLockManager.generateOwnerToken(),
      hostInstanceId: "host-1",
      executionInstanceId: "execution-1",
      startedAt: Date.now(),
      lastHeartbeat: Date.now(),
    };
  }

  test("a live, fresh-heartbeat lock cannot be acquired by a second owner", async function () {
    workspaceRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-lock-exclusive-")
    );
    try {
      const firstLock = makeLock();
      await WorkflowLockManager.acquireLock(
        workspaceRoot,
        workflowKey,
        firstLock
      );

      await assert.rejects(
        WorkflowLockManager.acquireLock(workspaceRoot, workflowKey, makeLock()),
        /Timed out waiting for runner lock/
      );

      const stillOwned = await readWorkflowLock(workspaceRoot, workflowKey);
      assert.strictEqual(stillOwned?.ownerToken, firstLock.ownerToken);
    } finally {
      await fs.rm(workspaceRoot, { recursive: true, force: true });
    }
  });

  test("a release issued while an acquire is spinning hands the lock over", async function () {
    // Regression: `acquireLock` used to hold the `runner.json` file mutex for
    // its entire retry window, so the outgoing owner's `releaseLock` — which
    // takes that same mutex — could not run until the acquire had already
    // thrown. Every legitimate hand-off (a Re-run while the previous run is
    // still tearing down its retained PTY) therefore failed with "held by a
    // live owner", with the release landing milliseconds after the rejection.
    this.timeout(15_000);
    workspaceRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-lock-handover-")
    );
    try {
      const outgoing = makeLock();
      await WorkflowLockManager.acquireLock(
        workspaceRoot,
        workflowKey,
        outgoing
      );

      const incoming = makeLock();
      const acquire = WorkflowLockManager.acquireLock(
        workspaceRoot,
        workflowKey,
        incoming
      );
      // Well inside the acquire's 5s retry window, and long enough that the
      // spin is definitely under way.
      await new Promise((resolve) => setTimeout(resolve, 300));
      await WorkflowLockManager.releaseLock(
        workspaceRoot,
        workflowKey,
        outgoing.ownerToken
      );

      await acquire;
      const owner = await readWorkflowLock(workspaceRoot, workflowKey);
      assert.strictEqual(owner?.ownerToken, incoming.ownerToken);
    } finally {
      await fs.rm(workspaceRoot, { recursive: true, force: true });
    }
  });

  test("a stale owner cannot heartbeat or release a successor's lock", async () => {
    workspaceRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-lock-ownertoken-")
    );
    try {
      const staleToken = "stale-owner-token";
      // Seed a stale lock directly (dead pid), then let a successor take it over.
      const staleLockPath = WorkflowLockManager.getLockPath(
        workspaceRoot,
        workflowKey
      );
      await fs.mkdir(path.dirname(staleLockPath), { recursive: true });
      await fs.writeFile(
        staleLockPath,
        JSON.stringify(
          makeLock({ pid: 999_999, ownerToken: staleToken }),
          null,
          2
        ),
        "utf8"
      );

      const successorLock = makeLock();
      await WorkflowLockManager.acquireLock(
        workspaceRoot,
        workflowKey,
        successorLock
      );

      // The stale owner's token can no longer heartbeat or release.
      await WorkflowLockManager.updateHeartbeat(
        workspaceRoot,
        workflowKey,
        staleToken
      );
      const afterStaleHeartbeat = await readWorkflowLock(
        workspaceRoot,
        workflowKey
      );
      assert.strictEqual(
        afterStaleHeartbeat?.ownerToken,
        successorLock.ownerToken
      );
      assert.strictEqual(
        afterStaleHeartbeat?.lastHeartbeat,
        successorLock.lastHeartbeat
      );

      await WorkflowLockManager.releaseLock(
        workspaceRoot,
        workflowKey,
        staleToken
      );
      const stillPresent = await readWorkflowLock(workspaceRoot, workflowKey);
      assert.ok(stillPresent, "successor's lock must survive a stale release");
      assert.strictEqual(stillPresent?.ownerToken, successorLock.ownerToken);

      // The real owner can still release its own lock.
      await WorkflowLockManager.releaseLock(
        workspaceRoot,
        workflowKey,
        successorLock.ownerToken
      );
      await assert.rejects(fs.access(staleLockPath));
    } finally {
      await fs.rm(workspaceRoot, { recursive: true, force: true });
    }
  });
});

suite("WorkflowLockManager executing children", () => {
  const runRef = "run-2026-01-01T00-00-00-000Z" as RunRef;
  const pathA: ChildRunPath = [{ segment: "step-a", attempt: 1 }];
  const pathB: ChildRunPath = [
    { segment: "step-a", attempt: 1 },
    { segment: "p2", attempt: 1 },
  ];
  let workspaceRoot = "";
  let workflowKey: WorkflowKey;

  async function acquire(
    ownerToken: string,
    pid = process.pid,
    acquiringRunRef: RunRef = runRef
  ) {
    await WorkflowLockManager.acquireLock(workspaceRoot, workflowKey, {
      schemaVersion: 2,
      workflowKey,
      runRef: acquiringRunRef,
      runner: RUNNER_IDS.VSCODE,
      pid,
      ownerToken,
      hostInstanceId: "host",
      executionInstanceId: "execution",
      startedAt: Date.now(),
      lastHeartbeat: Date.now(),
    });
  }

  setup(async () => {
    workspaceRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-lock-children-")
    );
    workflowKey = await WorkflowPaths.allocateWorkflowKey(
      workspaceRoot,
      "children"
    );
  });
  teardown(async () => {
    await fs.rm(workspaceRoot, { recursive: true, force: true });
  });

  test("register dedupes, unregister removes, and the rest of the record survives", async () => {
    await acquire("owner");
    const before = await readWorkflowLock(workspaceRoot, workflowKey);
    assert.strictEqual(
      await WorkflowLockManager.registerExecutingChild(
        workspaceRoot,
        workflowKey,
        "owner",
        pathA
      ),
      true
    );
    await WorkflowLockManager.registerExecutingChild(
      workspaceRoot,
      workflowKey,
      "owner",
      pathA
    );
    await WorkflowLockManager.registerExecutingChild(
      workspaceRoot,
      workflowKey,
      "owner",
      pathB
    );
    const registered = await readWorkflowLock(workspaceRoot, workflowKey);
    assert.deepStrictEqual(registered?.executingChildren, [pathA, pathB]);
    assert.strictEqual(registered?.startedAt, before?.startedAt);
    assert.strictEqual(registered?.executionInstanceId, "execution");

    await WorkflowLockManager.unregisterExecutingChild(
      workspaceRoot,
      workflowKey,
      "owner",
      pathA
    );
    assert.deepStrictEqual(
      (await readWorkflowLock(workspaceRoot, workflowKey))?.executingChildren,
      [pathB]
    );
    await WorkflowLockManager.unregisterExecutingChild(
      workspaceRoot,
      workflowKey,
      "owner",
      pathB
    );
    assert.strictEqual(
      (await readWorkflowLock(workspaceRoot, workflowKey))?.executingChildren,
      undefined
    );
  });

  test("a non-array executingChildren reads as empty and is replaced by a registration", async () => {
    await acquire("owner");
    const lockPath = WorkflowLockManager.getLockPath(
      workspaceRoot,
      workflowKey
    );
    const lock = JSON.parse(await fs.readFile(lockPath, "utf8"));
    await fs.writeFile(
      lockPath,
      JSON.stringify({ ...lock, executingChildren: "junk" }),
      "utf8"
    );
    assert.strictEqual(
      await WorkflowLockManager.unregisterExecutingChild(
        workspaceRoot,
        workflowKey,
        "owner",
        pathA
      ),
      true
    );
    assert.strictEqual(
      await WorkflowLockManager.registerExecutingChild(
        workspaceRoot,
        workflowKey,
        "owner",
        pathA
      ),
      true
    );
    assert.deepStrictEqual(
      (await readWorkflowLock(workspaceRoot, workflowKey))?.executingChildren,
      [pathA]
    );
  });

  test("one malformed entry neither throws nor blocks registering and unregistering the others", async () => {
    await acquire("owner");
    const lockPath = WorkflowLockManager.getLockPath(
      workspaceRoot,
      workflowKey
    );
    const lock = JSON.parse(await fs.readFile(lockPath, "utf8"));
    await fs.writeFile(
      lockPath,
      JSON.stringify({
        ...lock,
        executingChildren: [[{ segment: 7 }], "junk", pathA],
      }),
      "utf8"
    );
    assert.strictEqual(
      await WorkflowLockManager.registerExecutingChild(
        workspaceRoot,
        workflowKey,
        "owner",
        pathB
      ),
      true
    );
    assert.strictEqual(
      await WorkflowLockManager.unregisterExecutingChild(
        workspaceRoot,
        workflowKey,
        "owner",
        pathA
      ),
      true
    );
    const after = (await readWorkflowLock(workspaceRoot, workflowKey))
      ?.executingChildren;
    assert.ok(
      after?.some(
        (entry) =>
          entry === (pathB as unknown) ||
          JSON.stringify(entry) === JSON.stringify(pathB)
      )
    );
    assert.ok(
      !after?.some((entry) => JSON.stringify(entry) === JSON.stringify(pathA))
    );
  });

  test("a token mismatch or a missing lock is refused and changes nothing", async () => {
    assert.strictEqual(
      await WorkflowLockManager.registerExecutingChild(
        workspaceRoot,
        workflowKey,
        "owner",
        pathA
      ),
      false
    );
    await acquire("owner");
    assert.strictEqual(
      await WorkflowLockManager.registerExecutingChild(
        workspaceRoot,
        workflowKey,
        "someone-else",
        pathA
      ),
      false
    );
    assert.strictEqual(
      await WorkflowLockManager.unregisterExecutingChild(
        workspaceRoot,
        workflowKey,
        "someone-else",
        pathA
      ),
      false
    );
    assert.strictEqual(
      (await readWorkflowLock(workspaceRoot, workflowKey))?.executingChildren,
      undefined
    );
  });

  test("heartbeats keep the list", async () => {
    await acquire("owner");
    await WorkflowLockManager.registerExecutingChild(
      workspaceRoot,
      workflowKey,
      "owner",
      pathA
    );
    await WorkflowLockManager.updateHeartbeat(
      workspaceRoot,
      workflowKey,
      "owner"
    );
    assert.deepStrictEqual(
      (await readWorkflowLock(workspaceRoot, workflowKey))?.executingChildren,
      [pathA]
    );
  });

  test("concurrent registrations from parallel promises all land", async () => {
    await acquire("owner");
    const paths: ChildRunPath[] = Array.from({ length: 6 }, (_, i) => [
      { segment: `member-${i}`, attempt: 1 },
    ]);
    const results = await Promise.all(
      paths.map((childPath) =>
        WorkflowLockManager.registerExecutingChild(
          workspaceRoot,
          workflowKey,
          "owner",
          childPath
        )
      )
    );
    assert.deepStrictEqual(
      results,
      paths.map(() => true)
    );
    const registered =
      (await readWorkflowLock(workspaceRoot, workflowKey))?.executingChildren ??
      [];
    assert.strictEqual(registered.length, paths.length);
    assert.deepStrictEqual(
      registered.map((entry) => entry[0].segment).sort(),
      paths.map((entry) => entry[0].segment).sort()
    );
  });

  test("stale reclaim stops active children, keeps a paused one, and reports them", async () => {
    const rootRun = WorkflowPaths.runFilePath(
      workspaceRoot,
      workflowKey,
      runRef
    );
    const rootDir = WorkflowPaths.runDir(workspaceRoot, workflowKey, runRef);
    const runningStep = {
      prompt: "in flight",
      _runtime: { startedAt: 1 },
    };
    const run = (executionState: string) => ({
      steps: [runningStep],
      _runtime: { currentIndex: 0, executionState },
    });
    await writeTrustedRunFile(rootRun, run(EXECUTION_STATES.RUNNING));
    const activeChild = await writeChildState(pathA, EXECUTION_STATES.RUNNING);
    const nestedChild = await writeChildState(pathB, EXECUTION_STATES.RUNNING);
    const pausedChild = await writeChildState(
      [{ segment: "step-paused", attempt: 1 }],
      EXECUTION_STATES.PAUSED
    );
    // A legacy self-contained child (design §8) is display-only: a stale
    // RUNNING copy is neither settled nor reported.
    const legacyChild = (
      await writeChildRunFixture({
        stateRoot: workspaceRoot,
        workflowKey,
        runRef,
        child: [{ segment: "step-legacy", attempt: 1 }],
        state: EXECUTION_STATES.RUNNING,
        runFileOnly: true,
      })
    ).runFilePath;
    assert.ok(rootDir);

    // A dead owner (pid 999999) with a stale heartbeat holds the tree.
    const lockPath = WorkflowLockManager.getLockPath(
      workspaceRoot,
      workflowKey
    );
    await fs.writeFile(
      lockPath,
      JSON.stringify({
        schemaVersion: 2,
        workflowKey,
        runRef,
        runner: RUNNER_IDS.VSCODE,
        pid: 999999,
        hostInstanceId: "dead",
        executionInstanceId: "dead",
        ownerToken: "dead-owner",
        startedAt: Date.now() - 120_000,
        lastHeartbeat: Date.now() - 120_000,
        executingChildren: [pathA, pathB],
      })
    );

    const result = await WorkflowLockManager.normalizeStaleLocks(
      workspaceRoot,
      [workflowKey]
    );
    const state = executionStateOf;
    assert.strictEqual(await state(rootRun), EXECUTION_STATES.STOPPED);
    assert.strictEqual(await state(legacyChild), EXECUTION_STATES.RUNNING);
    assert.strictEqual(await state(activeChild), EXECUTION_STATES.STOPPED);
    assert.strictEqual(await state(nestedChild), EXECUTION_STATES.STOPPED);
    assert.strictEqual(await state(pausedChild), EXECUTION_STATES.PAUSED);
    assert.deepStrictEqual(
      [...result.recoveredRunFiles].sort(),
      [rootRun, activeChild, nestedChild].sort()
    );
    assert.strictEqual(
      await readWorkflowLock(workspaceRoot, workflowKey),
      null
    );
    // The in-flight child step was settled, not left claimable.
    const settled = JSON.parse(await fs.readFile(activeChild, "utf8"));
    assert.ok(settled.stepRuntime.s1.completedAt !== undefined);
  });

  /** A run file's `_runtime` or a joined child's `run.json` runtime. */
  const executionStateOf = async (file: string) => {
    const parsed = JSON.parse(await fs.readFile(file, "utf8"));
    return (parsed._runtime ?? parsed.runtime).executionState;
  };

  /** A joined child's `run.json` with one in-flight step (`s1`). */
  async function writeChildState(
    child: ChildRunPath,
    executionState: ExecutionState
  ): Promise<string> {
    const statePath = WorkflowPaths.childRunStatePath(
      workspaceRoot,
      WorkflowPaths.childAddressOf({ workflowKey, runRef }, child)
    );
    await fs.mkdir(path.dirname(statePath), { recursive: true });
    await fs.writeFile(
      statePath,
      JSON.stringify(
        splitChildRun(
          {
            steps: [
              { prompt: "in flight", _runtime: { stepId: "s1", startedAt: 1 } },
            ],
            startedAt: 1,
            definitionRevision: 1,
            _runtime: { currentIndex: 0, executionState },
          },
          "hash"
        )
      )
    );
    return statePath;
  }

  /**
   * A direct continue's tree (design §7.2): an idle root, one running child
   * and one paused child, under a lock that lists the running child.
   */
  async function writeDirectContinueTree(lock: {
    pid: number;
    lastHeartbeat: number;
    ownerToken: string;
  }) {
    const rootRun = WorkflowPaths.runFilePath(
      workspaceRoot,
      workflowKey,
      runRef
    );
    await writeTrustedRunFile(rootRun, {
      steps: [{ prompt: "root" }],
      _runtime: { currentIndex: 1, executionState: EXECUTION_STATES.COMPLETED },
    });
    const runningChild = await writeChildState(pathA, EXECUTION_STATES.RUNNING);
    const pausedChild = await writeChildState(
      [{ segment: "step-paused", attempt: 1 }],
      EXECUTION_STATES.PAUSED
    );
    const lockPath = WorkflowLockManager.getLockPath(
      workspaceRoot,
      workflowKey
    );
    await fs.mkdir(path.dirname(lockPath), { recursive: true });
    await fs.writeFile(
      lockPath,
      JSON.stringify({
        schemaVersion: CURRENT_SCHEMA_VERSIONS[PERSISTED_STORES.RUNNER_LOCK],
        workflowKey,
        runRef,
        runner: RUNNER_IDS.CLI,
        hostInstanceId: "direct-continue",
        executionInstanceId: "direct-continue",
        startedAt: lock.lastHeartbeat,
        executingChildren: [pathA],
        ...lock,
      })
    );
    return {
      rootRun,
      runningChild,
      pausedChild,
    };
  }

  test("stale reclaim stops a dead direct continue's children although its root is idle", async () => {
    const tree = await writeDirectContinueTree({
      pid: 999999,
      lastHeartbeat: Date.now() - 120_000,
      ownerToken: "dead-direct-continue",
    });
    const result = await WorkflowLockManager.normalizeStaleLocks(
      workspaceRoot,
      [workflowKey]
    );
    assert.strictEqual(
      await executionStateOf(tree.runningChild),
      EXECUTION_STATES.STOPPED
    );
    assert.strictEqual(
      await executionStateOf(tree.pausedChild),
      EXECUTION_STATES.PAUSED
    );
    // The root's own state is not the dead owner's to settle.
    assert.strictEqual(
      await executionStateOf(tree.rootRun),
      EXECUTION_STATES.COMPLETED
    );
    assert.deepStrictEqual(result.recoveredRunFiles, [tree.runningChild]);
    assert.deepStrictEqual(result.activeRunFiles, []);
    assert.strictEqual(
      await readWorkflowLock(workspaceRoot, workflowKey),
      null
    );
  });

  test("a live direct continue is left alone and its idle root is not reported active", async () => {
    const tree = await writeDirectContinueTree({
      pid: process.pid,
      lastHeartbeat: Date.now(),
      ownerToken: "live-direct-continue",
    });
    const result = await WorkflowLockManager.normalizeStaleLocks(
      workspaceRoot,
      [workflowKey]
    );
    assert.deepStrictEqual(result, {
      activeRunFiles: [],
      recoveredRunFiles: [],
    });
    assert.strictEqual(
      await executionStateOf(tree.runningChild),
      EXECUTION_STATES.RUNNING
    );
    assert.strictEqual(
      (await readWorkflowLock(workspaceRoot, workflowKey))?.ownerToken,
      "live-direct-continue"
    );
  });

  test("acquiring over a dead direct continue's lock stops its children first", async () => {
    const tree = await writeDirectContinueTree({
      pid: 999999,
      lastHeartbeat: Date.now() - 120_000,
      ownerToken: "dead-direct-continue",
    });
    await acquire("successor");
    assert.strictEqual(
      (await readWorkflowLock(workspaceRoot, workflowKey))?.ownerToken,
      "successor"
    );
    assert.strictEqual(
      await executionStateOf(tree.runningChild),
      EXECUTION_STATES.STOPPED
    );
    assert.strictEqual(
      await executionStateOf(tree.pausedChild),
      EXECUTION_STATES.PAUSED
    );
    assert.strictEqual(
      await executionStateOf(tree.rootRun),
      EXECUTION_STATES.COMPLETED
    );
  });

  async function assertDeadRootTreeSettled(
    acquiringRunRef: RunRef,
    expectedRootState: string
  ) {
    const tree = await writeDirectContinueTree({
      pid: 999999,
      lastHeartbeat: Date.now() - 120_000,
      ownerToken: "dead-root-holder",
    });
    await writeTrustedRunFile(tree.rootRun, {
      steps: [{ prompt: "root" }],
      _runtime: { currentIndex: 0, executionState: EXECUTION_STATES.RUNNING },
    });
    const rootManifestPath = path.join(
      path.dirname(tree.rootRun),
      TIMELINE_STORAGE_FILES.MANIFEST
    );
    const childManifestPath = path.join(
      path.dirname(tree.runningChild),
      TIMELINE_STORAGE_FILES.MANIFEST
    );
    await fs.writeFile(
      rootManifestPath,
      JSON.stringify({ executionState: EXECUTION_STATES.RUNNING })
    );
    await fs.writeFile(
      childManifestPath,
      JSON.stringify({ executionState: EXECUTION_STATES.RUNNING })
    );
    // Joined children may have only run.json. Reclaim must settle that state,
    // including descendants, rather than relying on a derived working copy.
    const nestedPath = [pathA[0], { segment: "nested", attempt: 1 }] as const;
    const nestedAddress = { workflowKey, runRef, child: nestedPath };
    const nestedStatePath = WorkflowPaths.childRunStatePath(
      workspaceRoot,
      nestedAddress
    );
    const nestedFile: WorkingFile = {
      startedAt: 1,
      definitionRevision: 1,
      steps: [
        {
          prompt: "interrupted",
          _runtime: { stepId: "nested-step", startedAt: 1 },
        },
      ],
      _runtime: { currentIndex: 0, executionState: EXECUTION_STATES.RUNNING },
    };
    await fs.mkdir(path.dirname(nestedStatePath), { recursive: true });
    await fs.writeFile(
      nestedStatePath,
      JSON.stringify(splitChildRun(nestedFile, "hash"))
    );
    await acquire("successor", process.pid, acquiringRunRef);
    assert.strictEqual(await executionStateOf(tree.rootRun), expectedRootState);
    const rootManifest = JSON.parse(await fs.readFile(rootManifestPath, "utf8"));
    const childManifest = JSON.parse(await fs.readFile(childManifestPath, "utf8"));
    assert.strictEqual(
      rootManifest.executionState,
      expectedRootState === EXECUTION_STATES.STOPPED
        ? EXECUTION_STATES.STOPPED
        : EXECUTION_STATES.RUNNING
    );
    assert.strictEqual(childManifest.executionState, EXECUTION_STATES.STOPPED);
    assert.strictEqual(
      await executionStateOf(tree.runningChild),
      EXECUTION_STATES.STOPPED
    );
    assert.strictEqual(
      await executionStateOf(tree.pausedChild),
      EXECUTION_STATES.PAUSED
    );
    const nestedState = JSON.parse(await fs.readFile(nestedStatePath, "utf8"));
    assert.strictEqual(
      nestedState.runtime.executionState,
      EXECUTION_STATES.STOPPED
    );
    assert.strictEqual(
      nestedState.stepRuntime["nested-step"].terminalStatus,
      PROMPT_TERMINAL_STATUS.CANCELLED
    );
    if (expectedRootState === EXECUTION_STATES.STOPPED) {
      assert.strictEqual(
        await deleteChildRunAttempt(
          { stateRoot: workspaceRoot, isTreeExecuting: async () => false },
          { workflowKey, runRef, child: [pathA[0]] }
        ),
        true
      );
    }
  }

  test("acquiring over a dead root holder's lock for another run settles its tree", async () => {
    await assertDeadRootTreeSettled(
      "run-2026-01-02T00-00-00-000Z" as RunRef,
      EXECUTION_STATES.STOPPED
    );
  });

  test("resuming the dead holder's own run settles its children but not that run", async () => {
    // A resume commits RUNNING to its run file before it takes the lock; the
    // reclaim must not stop the run the acquirer is about to execute.
    await assertDeadRootTreeSettled(runRef, EXECUTION_STATES.RUNNING);
  });

  test("a released holder is not refused from the pre-reclaim snapshot", async () => {
    await acquire("holder");
    const lockPath = WorkflowLockManager.getLockPath(
      workspaceRoot,
      workflowKey
    );
    const originalRead = fs.readFile;
    const fsPromises = require("fs/promises") as typeof import("fs/promises");
    let released = false;
    Object.defineProperty(fsPromises, "readFile", {
      configurable: true,
      value: async (...args: Parameters<typeof fs.readFile>) => {
        const value = await originalRead(...args);
        if (args[0] === lockPath && !released) {
          released = true;
          await fs.unlink(lockPath);
        }
        return value;
      },
    });
    try {
      await WorkflowLockManager.acquireLock(
        workspaceRoot,
        workflowKey,
        {
          schemaVersion: CURRENT_SCHEMA_VERSIONS[PERSISTED_STORES.RUNNER_LOCK],
          workflowKey,
          runRef,
          runner: RUNNER_IDS.CLI,
          pid: process.pid,
          ownerToken: "successor",
          hostInstanceId: "host",
          executionInstanceId: "execution",
          startedAt: Date.now(),
          lastHeartbeat: Date.now(),
        },
        { refuseLiveHolder: async () => new Error("refused released snapshot") }
      );
      assert.ok(released);
      assert.strictEqual(
        (await readWorkflowLock(workspaceRoot, workflowKey))?.ownerToken,
        "successor"
      );
    } finally {
      Object.defineProperty(fsPromises, "readFile", {
        configurable: true,
        value: originalRead,
      });
    }
  });

  test("a live holder refused by the caller fails the acquire at once", async () => {
    await acquire("holder");
    const refusal = new Error("refused for the holder");
    const seen: string[] = [];
    const started = Date.now();
    await assert.rejects(
      WorkflowLockManager.acquireLock(
        workspaceRoot,
        workflowKey,
        {
          schemaVersion: CURRENT_SCHEMA_VERSIONS[PERSISTED_STORES.RUNNER_LOCK],
          workflowKey,
          runRef,
          runner: RUNNER_IDS.VSCODE,
          pid: process.pid,
          ownerToken: "contender",
          hostInstanceId: "host",
          executionInstanceId: "execution",
          startedAt: Date.now(),
          lastHeartbeat: Date.now(),
        },
        {
          refuseLiveHolder: async (holder) => {
            seen.push(holder.ownerToken);
            return refusal;
          },
        }
      ),
      (error) => error === refusal
    );
    assert.ok(Date.now() - started < 2_000, "refused before the timeout");
    assert.deepStrictEqual(seen, ["holder"]);
    assert.strictEqual(
      (await readWorkflowLock(workspaceRoot, workflowKey))?.ownerToken,
      "holder"
    );
  });

  test("a live owner's tree is left alone", async () => {
    const rootRun = WorkflowPaths.runFilePath(
      workspaceRoot,
      workflowKey,
      runRef
    );
    const child = path.join(
      WorkflowPaths.childRunDir(workspaceRoot, workflowKey, runRef, pathA),
      WorkflowPaths.WORKING_FILE_NAME
    );
    const running = {
      steps: [{ prompt: "p" }],
      _runtime: { currentIndex: 0, executionState: EXECUTION_STATES.RUNNING },
    };
    await writeTrustedRunFile(rootRun, running);
    await writeTrustedRunFile(child, running);
    await acquire("live");
    await WorkflowLockManager.registerExecutingChild(
      workspaceRoot,
      workflowKey,
      "live",
      pathA
    );
    const result = await WorkflowLockManager.normalizeStaleLocks(
      workspaceRoot,
      [workflowKey]
    );
    assert.deepStrictEqual(result.recoveredRunFiles, []);
    assert.strictEqual(
      JSON.parse(await fs.readFile(child, "utf8"))._runtime.executionState,
      EXECUTION_STATES.RUNNING
    );
  });
});
