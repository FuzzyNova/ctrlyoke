import * as assert from "assert";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { execFileSync, spawnSync } from "child_process";
import { suite, suiteSetup, suiteTeardown, teardown, test } from "mocha";
import {
  MANAGED_PATH_VERDICTS,
  STOPPED_WAITING_FOR_MERGE_MESSAGE,
  STOPPED_WAITING_FOR_SETTLEMENT_MESSAGE,
  WorktreeManager,
  WorktreeSetupError,
  buildManagedAutoCommitMessage,
  dirtyParentWorktreeChildMessage,
  prepareParentCheckoutForWorktreeChild,
  type ManagedPathVerdict,
  type WorktreeMergeOperations,
  type WorktreeMergeResult,
  type WorktreeSetupRunner,
} from "../../core/orchestration/WorktreeManager";
import {
  ExecutionRootLeaseManager,
  type ExecutionLeaseHandle,
} from "../../core/orchestration/ExecutionRootLeaseManager";
import { summarizeStatusError } from "../../core/orchestration/ScriptExecutionReporter";
import type { ScriptProcessResult } from "../../core/orchestration/ScriptProcessRunner";
import type { RunRef, WorkflowKey } from "../../types/CtrlYokeTypes";
import {
  gitCommonDir,
  listWorktrees,
  mergeFastForward,
  switchBranch,
  setGitTimeoutOverridesForTests,
  type GitWorktreeEntry,
} from "../../utils/GitUtils";
import {
  bareNameDirectoryRoot,
  previewWorktreePlacement,
  createWorktreeDirectoryName,
  withWorktreeMutationLock,
} from "../../utils/WorktreeUtils";
import {
  EXECUTION_LEASE_PURPOSES,
  WORKTREE_IDENTITY_KINDS,
  WORKTREE_MERGE_LEASE_WAIT_MS,
  WORKTREE_ROOT_TIERS,
} from "../../types/DashboardConstants";
import { classifyWorktreeComparison } from "../../utils/WorktreeComparison";
import { VarSubstitutor } from "../../utils/VarSubstitutor";
import { Log } from "../../utils/Log";
import { snapshotProperty } from "../helpers/propertySnapshot";
import {
  WORKTREE_MANAGEMENT_ACTIONS,
  WORKTREE_LIFECYCLE_STATES,
  WORKTREE_SETUP_OUTCOMES,
} from "../../types/DashboardConstants";

class RecordingWorktreeSetupRunner implements WorktreeSetupRunner {
  readonly calls: Array<Parameters<WorktreeSetupRunner["run"]>[0]> = [];

  constructor(private readonly result: ScriptProcessResult) {}

  async run(
    args: Parameters<WorktreeSetupRunner["run"]>[0]
  ): Promise<ScriptProcessResult> {
    this.calls.push(args);
    return this.result;
  }
}

suite("WorktreeManager", function () {
  // Raised above the 30s harness default: every case builds real repositories
  // and worktrees, dozens of `git` spawns each. Idle, the heaviest case takes
  // ~3s; beside the Vitest pool alone it was measured at 15.6s, and a full
  // `npm test` (six extension hosts plus Vitest) pushed it past 30s.
  this.timeout(120_000);
  const temporaryDirectories: string[] = [];

  // The same load stalls individual `git` spawns, not just whole cases: under
  // `npm test` one case took 37s and a lone `rev-parse --git-common-dir` ran
  // past the production 10s short-command timeout. The location lookups
  // swallow that failure as null, so it surfaced as "Cannot resolve the
  // repository Git common directory" rather than as a timeout. Lift the Git
  // timeouts to the suite budget so the cases measure behaviour, not load.
  let restoreGitTimeouts: (() => void) | undefined;
  suiteSetup(() => {
    restoreGitTimeouts = setGitTimeoutOverridesForTests({
      shortTimeoutMs: 60_000,
      mutationTimeoutMs: 120_000,
    });
  });
  suiteTeardown(() => {
    restoreGitTimeouts?.();
  });

  teardown(async () => {
    await Promise.all(
      temporaryDirectories.splice(0).map((directory) =>
        // These are real git repositories with worktrees attached, and Windows
        // holds transient locks on pack files as git's own processes exit —
        // `rm` then fails with EBUSY/EPERM. Retry those, and never let residual
        // cleanup of an OS temp directory fail an otherwise green run.
        fs
          .rm(directory, {
            recursive: true,
            force: true,
            maxRetries: 10,
            retryDelay: 100,
          })
          .catch(() => {})
      )
    );
  });

  async function makeRepository(name: string): Promise<{
    parent: string;
    repository: string;
  }> {
    const parent = await fs.mkdtemp(
      path.join(os.tmpdir(), `ctrlyoke-${name}-`)
    );
    temporaryDirectories.push(parent);
    const repository = path.join(parent, "repository");
    await fs.mkdir(repository);
    execFileSync("git", ["init", repository], { stdio: "ignore" });
    execFileSync("git", [
      "-C",
      repository,
      "config",
      "user.email",
      "test@example.com",
    ]);
    execFileSync("git", [
      "-C",
      repository,
      "config",
      "user.name",
      "ctrlyoke test",
    ]);
    await fs.writeFile(path.join(repository, "README.md"), "base\n");
    execFileSync("git", ["-C", repository, "add", "README.md"]);
    execFileSync("git", ["-C", repository, "commit", "-m", "base"], {
      stdio: "ignore",
    });
    return { parent, repository };
  }

  function identity(): { workflowKey: WorkflowKey; runRef: RunRef } {
    return {
      workflowKey: "manager-test" as WorkflowKey,
      runRef: "run-1" as RunRef,
    };
  }

  function manager(
    parent: string,
    updates: string[] = [],
    mergeOperations?: Partial<WorktreeMergeOperations>
  ): WorktreeManager {
    return new WorktreeManager({
      worktreeRoot: path.join(parent, "worktrees"),
      mergeOperations,
      updateWorktreeRuntime: async (patch) => {
        updates.push(
          `${patch.lifecycleState ?? "unknown"}:${patch.dirty ?? false}`
        );
      },
    });
  }

  test("parent worktree child preflight handles clean, owned and user-owned checkouts", async () => {
    let fileCount = 0;
    const commits: Array<[string, string]> = [];
    const operations = {
      getFileCount: async () => fileCount,
      commit: async (dir: string, message: string) => {
        commits.push([dir, message]);
        return true;
      },
    };
    await prepareParentCheckoutForWorktreeChild({
      checkoutRoot: "/repo",
      managed: false,
      operations,
    });
    assert.deepStrictEqual(commits, []);

    fileCount = 2;
    await assert.rejects(
      prepareParentCheckoutForWorktreeChild({
        checkoutRoot: "/repo",
        managed: false,
        operations,
      }),
      (error: Error) => error.message === dirtyParentWorktreeChildMessage(2)
    );
    await prepareParentCheckoutForWorktreeChild({
      checkoutRoot: "/repo",
      managed: true,
      managedLabel: "parent run",
      operations,
    });
    assert.deepStrictEqual(commits, [
      ["/repo", buildManagedAutoCommitMessage("parent run")],
    ]);
  });

  test("real git parent check rejects dirty main checkouts and checkpoints managed ones", async () => {
    const { repository } = await makeRepository("d4c-parent");
    await fs.writeFile(path.join(repository, "README.md"), "parent edits\n");
    await assert.rejects(
      prepareParentCheckoutForWorktreeChild({
        checkoutRoot: repository,
        managed: false,
      }),
      (error: Error) =>
        error.message ===
        "Commit or stash the parent's changes before starting worktree sub-workflows (dirty: 1 files)"
    );
    await prepareParentCheckoutForWorktreeChild({
      checkoutRoot: repository,
      managed: true,
      managedLabel: "managed parent",
    });
    const message = execFileSync(
      "git",
      ["-C", repository, "log", "-1", "--pretty=%s"],
      {
        encoding: "utf8",
      }
    ).trim();
    assert.strictEqual(
      message,
      buildManagedAutoCommitMessage("managed parent")
    );
  });

  test("classifies an inherited D4a checkout from its managed ownership record", async () => {
    const { parent, repository } = await makeRepository("d4a-inherited-d4c");
    const worktrees = manager(parent);
    const managed = await ensureManaged(worktrees, repository);
    try {
      await fs.writeFile(
        path.join(managed.worktreePath, "README.md"),
        "child edits\n"
      );
      const owner = await worktrees.findManagedWorktreeRecordForCheckout(
        managed.worktreePath,
        managed.worktreePath
      );
      assert.ok(owner, "inherited checkout must resolve to its managed owner");
      assert.strictEqual(owner.workflowKey, managed.workflowKey);
      await prepareParentCheckoutForWorktreeChild({
        checkoutRoot: managed.worktreePath,
        managed: true,
        managedLabel: "Managed Test Workflow",
      });
      assert.strictEqual(
        execFileSync(
          "git",
          ["-C", managed.worktreePath, "log", "-1", "--pretty=%s"],
          { encoding: "utf8" }
        ).trim(),
        buildManagedAutoCommitMessage("Managed Test Workflow")
      );
    } finally {
      await managed.lease.release();
    }
  });

  /** A manager that places worktrees beside the main checkout, as by default. */
  function siblingRootManager(): WorktreeManager {
    return new WorktreeManager({
      worktreeRoot: "",
      updateWorktreeRuntime: async () => undefined,
    });
  }

  function gitOutput(directory: string, ...args: string[]): string {
    return execFileSync("git", ["-C", directory, ...args], {
      encoding: "utf8",
    }).trim();
  }

  test("D4b: a child of a managed worktree branches from it, merges into it, and is placed beside it", async () => {
    const { repository } = await makeRepository("d4b-child-of-managed");
    const worktrees = siblingRootManager();
    const siblingRoot = path.join(
      await fs.realpath(path.dirname(repository)),
      "repository.worktrees"
    );
    const parentRun = await ensureManaged(worktrees, repository);
    const child = await (async () => {
      try {
        // A top-level run resolves the same root as before.
        assert.strictEqual(path.dirname(parentRun.worktreePath), siblingRoot);
        await fs.writeFile(
          path.join(parentRun.worktreePath, "parent.txt"),
          "parent\n"
        );
        execFileSync("git", [
          "-C",
          parentRun.worktreePath,
          "add",
          "parent.txt",
        ]);
        execFileSync(
          "git",
          ["-C", parentRun.worktreePath, "commit", "-m", "parent work"],
          { stdio: "ignore" }
        );
        return await ensureManaged(worktrees, parentRun.worktreePath, {
          runRef: "run-2" as RunRef,
          stateRoot: repository,
          workspaceCheckoutRoot: repository,
          delegationChain: [parentRun.lease.ownerToken],
        });
      } catch (error) {
        await parentRun.lease.release();
        throw error;
      }
    })();
    let childLeaseReleased = false;
    try {
      assert.strictEqual(
        path.dirname(child.worktreePath),
        siblingRoot,
        "not nested under <parent-worktree>.worktrees"
      );
      assert.strictEqual(
        child.baseCommit,
        gitOutput(parentRun.worktreePath, "rev-parse", "HEAD")
      );
      assert.strictEqual(child.targetBranch, parentRun.branchName);
      assert.strictEqual(
        await fs.realpath(child.sourceCheckoutRoot),
        await fs.realpath(parentRun.worktreePath)
      );
      // The window's workspace folder maps into the child's worktree.
      assert.deepStrictEqual(
        child.executionWorkspace.namedWorkspaceRoots.map((root) => root.fsPath),
        [child.worktreePath]
      );
      assert.strictEqual(
        child.executionWorkspace.executionRoot,
        child.worktreePath
      );

      await fs.writeFile(path.join(child.worktreePath, "child.txt"), "child\n");
      execFileSync("git", ["-C", child.worktreePath, "add", "child.txt"]);
      execFileSync(
        "git",
        ["-C", child.worktreePath, "commit", "-m", "child work"],
        { stdio: "ignore" }
      );

      // D4d: without the chain, the parent's exclusive lease refuses it.
      const unchained = await worktrees.mergeManagedWorktree({
        ...child,
        delegationChain: undefined,
      });
      assert.strictEqual(unchained.mergeOutcome, "blocked");

      // Rule 2 does not apply to merges: an inheriting sibling still editing
      // the parent's checkout blocks it.
      const sibling = await ExecutionRootLeaseManager.acquire({
        mode: "shared-native",
        stateRoot: repository,
        executionRoot: parentRun.worktreePath,
        workflowKey: "sibling" as WorkflowKey,
        runRef: "sibling-run" as RunRef,
        runner: "vscode",
        instanceId: "sibling-instance",
        delegationChain: [parentRun.lease.ownerToken],
      });
      try {
        const besideSibling = await worktrees.mergeManagedWorktree(child);
        assert.strictEqual(besideSibling.mergeOutcome, "blocked");
        assert.match(besideSibling.message ?? "", /sibling/);
      } finally {
        await sibling.release();
      }

      const result = await worktrees.completeManagedRun(child, {
        merge: true,
      });
      childLeaseReleased = true;
      assert.strictEqual(result.mergeOutcome, "fast-forward");
      assert.strictEqual(
        gitOutput(parentRun.worktreePath, "log", "-1", "--format=%s"),
        "child work"
      );
      assert.strictEqual(
        gitOutput(repository, "log", "--format=%s"),
        "base",
        "the main checkout is untouched"
      );
    } finally {
      if (!childLeaseReleased) await child.lease.release();
      await parentRun.lease.release();
    }
  });

  test("D4d: a child's merge into the main checkout its parent holds a shared lease on fast-forwards", async () => {
    const { parent, repository } = await makeRepository("d4d-merge-main");
    const worktrees = manager(parent);
    const parentLease = await ExecutionRootLeaseManager.acquire({
      mode: "shared-native",
      stateRoot: repository,
      executionRoot: repository,
      workflowKey: "parent" as WorkflowKey,
      runRef: "parent-run" as RunRef,
      runner: "vscode",
      instanceId: "parent-instance",
    });
    try {
      const child = await ensureManaged(worktrees, repository, {
        delegationChain: [parentLease.ownerToken],
      });
      await fs.writeFile(path.join(child.worktreePath, "lane.txt"), "lane\n");
      const result = await worktrees.completeManagedRun(child, {
        merge: true,
      });
      assert.strictEqual(result.mergeOutcome, "fast-forward");
      assert.strictEqual(
        (await fs.readFile(path.join(repository, "lane.txt"), "utf8")).replace(
          /\r\n/g,
          "\n"
        ),
        "lane\n"
      );
    } finally {
      await parentLease.release();
    }
  });

  /** A PID that no process holds: one that just exited. */
  function deadPid(): number {
    const exited = spawnSync(process.execPath, ["-e", ""]);
    assert.ok(exited.pid, "spawned a process to take a dead PID from");
    return exited.pid;
  }

  function commitFile(directory: string, name: string, message: string) {
    execFileSync("git", ["-C", directory, "add", name]);
    execFileSync("git", ["-C", directory, "commit", "-m", message], {
      stdio: "ignore",
    });
  }

  const CHILD_RUN = "run-2" as RunRef;
  const CHILD_BRANCH = "ctrlyoke/managed-test-workflow/run-2";

  /**
   * A managed parent run with one commit of its own, and the options that
   * start its managed child from the parent's worktree as a launcher does
   * (D4b): the parent's checkout is the source, the window's is the state
   * root.
   */
  async function managedParent(worktrees: WorktreeManager, repository: string) {
    const parentRun = await ensureManaged(worktrees, repository);
    try {
      await fs.writeFile(
        path.join(parentRun.worktreePath, "parent.txt"),
        "parent\n"
      );
      commitFile(parentRun.worktreePath, "parent.txt", "parent work");
    } catch (error) {
      await parentRun.lease.release();
      throw error;
    }
    const childOptions = (delegator: string) => ({
      runRef: CHILD_RUN,
      stateRoot: repository,
      workspaceCheckoutRoot: repository,
      delegationChain: [delegator],
    });
    return { parentRun, childOptions };
  }

  test("a child continued directly from the main checkout keeps its record's source checkout, base and target, and merges into the parent's branch", async () => {
    const { parent, repository } = await makeRepository("direct-resume");
    const worktrees = manager(parent);
    const { parentRun, childOptions } = await managedParent(
      worktrees,
      repository
    );
    let resumedReleased = false;
    let resumed: Awaited<ReturnType<typeof ensureManaged>> | undefined;
    try {
      const child = await ensureManaged(
        worktrees,
        parentRun.worktreePath,
        childOptions(parentRun.lease.ownerToken)
      );
      await fs.writeFile(path.join(child.worktreePath, "child.txt"), "child\n");
      commitFile(child.worktreePath, "child.txt", "child work");
      const recordBefore = await worktrees.readManagedWorktreeRecord(
        repository,
        child.branchName
      );
      // The child and its parent stop, so neither holds a lease.
      await child.lease.release();
      await parentRun.lease.release();

      // Continued from its own row: no parent link, so the caller passes the
      // window's checkout as the source.
      resumed = await ensureManaged(worktrees, repository, {
        runRef: CHILD_RUN,
      });
      assert.strictEqual(resumed.origin, "recovered");
      assert.strictEqual(resumed.worktreePath, child.worktreePath);
      assert.strictEqual(
        await fs.realpath(resumed.sourceCheckoutRoot),
        await fs.realpath(parentRun.worktreePath)
      );
      assert.strictEqual(resumed.baseCommit, child.baseCommit);
      assert.strictEqual(resumed.targetBranch, parentRun.branchName);
      const recordAfter = await worktrees.readManagedWorktreeRecord(
        repository,
        child.branchName
      );
      assert.strictEqual(
        recordAfter?.sourceCheckoutRoot,
        recordBefore?.sourceCheckoutRoot
      );
      assert.strictEqual(recordAfter?.baseCommit, recordBefore?.baseCommit);
      assert.strictEqual(recordAfter?.targetBranch, parentRun.branchName);
      // The window's workspace folder still maps into the child's worktree.
      assert.strictEqual(
        resumed.executionWorkspace.executionRoot,
        child.worktreePath
      );

      const result = await worktrees.completeManagedRun(resumed, {
        merge: true,
      });
      resumedReleased = true;
      assert.strictEqual(
        result.mergeOutcome,
        "fast-forward",
        String(result.message)
      );
      assert.strictEqual(
        gitOutput(parentRun.worktreePath, "log", "-1", "--format=%s"),
        "child work"
      );
      assert.strictEqual(
        gitOutput(repository, "log", "--format=%s"),
        "base",
        "the main checkout gets no commit"
      );
    } finally {
      if (resumed && !resumedReleased) await resumed.lease.release();
      await parentRun.lease.release();
    }
  });

  test("a top-level managed run resumes from its unchanged record", async () => {
    const { parent, repository } = await makeRepository("top-level-resume");
    const worktrees = manager(parent);
    const first = await ensureManaged(worktrees, repository);
    await first.lease.release();
    const before = await worktrees.readManagedWorktreeRecord(
      repository,
      first.branchName
    );
    execFileSync(
      "git",
      ["-C", repository, "commit", "--allow-empty", "-m", "later"],
      {
        stdio: "ignore",
      }
    );

    const resumed = await ensureManaged(worktrees, repository);
    try {
      assert.strictEqual(resumed.origin, "recovered");
      assert.strictEqual(resumed.worktreePath, first.worktreePath);
      assert.strictEqual(resumed.baseCommit, first.baseCommit);
      assert.strictEqual(resumed.targetBranch, first.targetBranch);
      const after = await worktrees.readManagedWorktreeRecord(
        repository,
        first.branchName
      );
      assert.strictEqual(after?.sourceCheckoutRoot, before?.sourceCheckoutRoot);
      assert.strictEqual(after?.baseCommit, before?.baseCommit);
      assert.strictEqual(after?.createdAt, before?.createdAt);
    } finally {
      await resumed.lease.release();
    }
  });

  test("a resumed child whose parent's worktree was removed fails to start and names it", async () => {
    const { parent, repository } = await makeRepository("removed-parent");
    const worktrees = manager(parent);
    const { parentRun, childOptions } = await managedParent(
      worktrees,
      repository
    );
    const child = await ensureManaged(
      worktrees,
      parentRun.worktreePath,
      childOptions(parentRun.lease.ownerToken)
    ).finally(() => parentRun.lease.release());
    await child.lease.release();
    const parentWorktree = await fs.realpath(parentRun.worktreePath);
    execFileSync("git", [
      "-C",
      repository,
      "worktree",
      "remove",
      "--force",
      parentWorktree,
    ]);

    await assert.rejects(
      ensureManaged(worktrees, repository, { runRef: CHILD_RUN }),
      (error: Error) =>
        error.message.includes(child.branchName) &&
        error.message.includes(parentWorktree) &&
        /no longer a checkout of this repository/.test(error.message)
    );
    const record = await worktrees.readManagedWorktreeRecord(
      repository,
      child.branchName
    );
    assert.strictEqual(
      record?.sourceCheckoutRoot,
      child.sourceCheckoutRoot,
      "the record is not retargeted"
    );
  });

  /**
   * A child of a managed parent whose setup fails leaves a blocked record
   * naming the parent's worktree as its source checkout.
   */
  async function failedSetupChild(name: string, removeParent: boolean) {
    const { parent, repository } = await makeRepository(name);
    const worktrees = new WorktreeManager({
      worktreeRoot: path.join(parent, "worktrees"),
      worktreeSetupRunner: new RecordingWorktreeSetupRunner({
        success: false,
        result: "setup failed",
        error: "setup failed",
        stdout: "",
        stderr: "setup failed",
        exitCode: 1,
      }),
    });
    const { parentRun, childOptions } = await managedParent(
      worktrees,
      repository
    );
    try {
      await assert.rejects(
        ensureManaged(worktrees, parentRun.worktreePath, {
          ...childOptions(parentRun.lease.ownerToken),
          setup: "npm ci",
        }),
        (error: unknown) => error instanceof WorktreeSetupError
      );
    } finally {
      await parentRun.lease.release();
    }
    const record = await worktrees.readManagedWorktreeRecord(
      repository,
      CHILD_BRANCH
    );
    assert.strictEqual(record?.lifecycleState, "blocked");
    assert.strictEqual(record?.setupOutcome, WORKTREE_SETUP_OUTCOMES.FAILED);
    if (removeParent) {
      execFileSync("git", [
        "-C",
        repository,
        "worktree",
        "remove",
        "--force",
        await fs.realpath(parentRun.worktreePath),
      ]);
    }
    return { worktrees, repository, childPath: record!.worktreePath };
  }

  for (const removeParent of [false, true]) {
    test(`a failed-setup child record is reclaimed from the main checkout ${removeParent ? "once its parent's worktree is gone" : "while its parent's worktree remains"}`, async () => {
      const { worktrees, repository, childPath } = await failedSetupChild(
        removeParent ? "reclaim-orphaned-child" : "reclaim-child",
        removeParent
      );

      // Any managed start in the repository reconciles failed setups.
      const next = await ensureManaged(worktrees, repository, {
        runRef: "run-3" as RunRef,
      });
      await next.lease.release();

      assert.ok(
        !(await listWorktrees(repository)).some(
          (entry) => entry.branchName === CHILD_BRANCH
        ),
        "the failed child checkout is removed"
      );
      await assert.rejects(fs.access(childPath));
      // The branch starts at the parent's commit, which main does not have.
      // It is still untouched, so it is deleted anyway and its record goes
      // with it.
      assert.strictEqual(
        await worktrees.readManagedWorktreeRecord(repository, CHILD_BRANCH),
        undefined
      );
      assert.strictEqual(
        gitOutput(repository, "branch", "--list", CHILD_BRANCH),
        ""
      );
    });
  }

  test("a failed-setup record of a run started in a user's linked worktree is left to that checkout", async () => {
    const { parent, repository } = await makeRepository("reclaim-user-linked");
    const linked = path.join(parent, "linked");
    execFileSync(
      "git",
      ["-C", repository, "worktree", "add", "-b", "user/linked", linked],
      { stdio: "ignore" }
    );
    const worktrees = new WorktreeManager({
      worktreeRoot: path.join(parent, "worktrees"),
      worktreeSetupRunner: new RecordingWorktreeSetupRunner({
        success: false,
        result: "setup failed",
        error: "setup failed",
        stdout: "",
        stderr: "setup failed",
        exitCode: 1,
      }),
    });
    await assert.rejects(
      ensureManaged(worktrees, linked, {
        stateRoot: linked,
        namedWorkspaceRoots: [{ name: "linked", fsPath: linked }],
        runRef: CHILD_RUN,
        setup: "npm ci",
      }),
      (error: unknown) => error instanceof WorktreeSetupError
    );

    const next = await ensureManaged(worktrees, repository, {
      runRef: "run-3" as RunRef,
    });
    await next.lease.release();

    assert.strictEqual(
      (await worktrees.readManagedWorktreeRecord(repository, CHILD_BRANCH))
        ?.lifecycleState,
      "blocked"
    );
  });

  test("activation discovery from the main checkout lists a stopped child of a managed parent as recoverable", async () => {
    const { parent, repository } = await makeRepository("discover-child");
    const worktrees = manager(parent);
    const { parentRun, childOptions } = await managedParent(
      worktrees,
      repository
    );
    const child = await ensureManaged(
      worktrees,
      parentRun.worktreePath,
      childOptions(parentRun.lease.ownerToken)
    ).finally(() => parentRun.lease.release());
    await child.lease.release();

    const report = await worktrees.discoverActivationState({
      sourceCheckoutRoot: repository,
    });
    const recoverable = report.recoverableManagedWorktrees.map(
      (info) => info.branchName
    );
    assert.ok(recoverable.includes(child.branchName), recoverable.join(", "));
    assert.ok(recoverable.includes(parentRun.branchName));
    const recovered = report.recoverableManagedWorktrees.find(
      (info) => info.branchName === child.branchName
    );
    assert.strictEqual(
      await fs.realpath(recovered!.sourceCheckoutRoot),
      await fs.realpath(parentRun.worktreePath)
    );
    assert.strictEqual(
      recovered!.executionWorkspace.executionRoot,
      child.worktreePath
    );
  });

  test("a managed-parent merge lane resumed after a crash reclaims the dead leases and merges into the parent's branch", async () => {
    const { parent, repository } = await makeRepository("crash-merge-lane");
    const worktrees = manager(parent);
    const { parentRun, childOptions } = await managedParent(
      worktrees,
      repository
    );
    const child = await ensureManaged(
      worktrees,
      parentRun.worktreePath,
      childOptions(parentRun.lease.ownerToken)
    ).finally(() => parentRun.lease.release());
    try {
      await fs.writeFile(path.join(child.worktreePath, "lane.txt"), "lane\n");
      commitFile(child.worktreePath, "lane.txt", "lane work");
    } finally {
      await child.lease.release();
    }
    // The crashed process's leases stay on disk with a dead owner.
    const crashedPid = deadPid();
    for (const [executionRoot, runRef] of [
      [parentRun.worktreePath, identity().runRef],
      [child.worktreePath, CHILD_RUN],
    ] as const) {
      await ExecutionRootLeaseManager.acquire({
        mode: "exclusive-worktree",
        stateRoot: repository,
        executionRoot,
        workflowKey: identity().workflowKey,
        runRef,
        runner: "vscode",
        instanceId: "crashed-instance",
        pid: crashedPid,
      });
      const inspections =
        await ExecutionRootLeaseManager.inspectLeases(executionRoot);
      assert.deepStrictEqual(
        inspections.map((inspection) => inspection.stale),
        [true]
      );
    }

    // The restarted host continues the parent, which reattaches its child (D6).
    const resumedParent = await ensureManaged(worktrees, repository);
    let childReleased = false;
    let resumedChild: Awaited<ReturnType<typeof ensureManaged>> | undefined;
    try {
      assert.strictEqual(resumedParent.origin, "recovered");
      resumedChild = await ensureManaged(
        worktrees,
        resumedParent.worktreePath,
        childOptions(resumedParent.lease.ownerToken)
      );
      assert.strictEqual(resumedChild.origin, "recovered");
      assert.strictEqual(resumedChild.worktreePath, child.worktreePath);
      assert.strictEqual(resumedChild.baseCommit, child.baseCommit);
      assert.strictEqual(resumedChild.targetBranch, parentRun.branchName);

      const result = await worktrees.completeManagedRun(resumedChild, {
        merge: true,
      });
      childReleased = true;
      assert.strictEqual(
        result.mergeOutcome,
        "fast-forward",
        String(result.message)
      );
      assert.strictEqual(
        gitOutput(parentRun.worktreePath, "log", "-1", "--format=%s"),
        "lane work"
      );
      assert.strictEqual(gitOutput(repository, "log", "--format=%s"), "base");
    } finally {
      if (resumedChild && !childReleased) await resumedChild.lease.release();
      await resumedParent.lease.release();
    }
  });

  test("a top-level run in a linked user worktree places its managed worktree under the main checkout's worktrees folder", async () => {
    const { parent, repository } = await makeRepository("linked-top-level");
    const linked = path.join(parent, "linked");
    execFileSync(
      "git",
      ["-C", repository, "worktree", "add", "-b", "user/linked", linked],
      { stdio: "ignore" }
    );
    const run = await ensureManaged(siblingRootManager(), linked, {
      stateRoot: linked,
      namedWorkspaceRoots: [{ name: "linked", fsPath: linked }],
    });
    try {
      assert.strictEqual(
        path.dirname(run.worktreePath),
        path.join(await fs.realpath(parent), "repository.worktrees")
      );
      await assert.rejects(fs.access(`${linked}.worktrees`));
      assert.strictEqual(
        await fs.realpath(run.sourceCheckoutRoot),
        await fs.realpath(linked)
      );
      assert.strictEqual(run.targetBranch, "user/linked");
    } finally {
      await run.lease.release();
    }
  });

  test("a child whose window state root is a repository subfolder runs in that subfolder of its worktree", async () => {
    const { parent, repository } = await makeRepository("subfolder-state");
    const subfolder = path.join(repository, "packages", "app");
    await fs.mkdir(subfolder, { recursive: true });
    await fs.writeFile(path.join(subfolder, "index.js"), "\n");
    commitFile(repository, "packages", "add app");
    const worktrees = manager(parent);
    const parentRun = await ensureManaged(worktrees, repository, {
      stateRoot: subfolder,
      namedWorkspaceRoots: [{ name: "app", fsPath: subfolder }],
    });
    try {
      assert.strictEqual(
        parentRun.executionWorkspace.executionRoot,
        path.join(parentRun.worktreePath, "packages", "app")
      );
      // As WorkflowInstance passes it: the window's state root, a subfolder.
      const child = await ensureManaged(worktrees, parentRun.worktreePath, {
        runRef: CHILD_RUN,
        stateRoot: subfolder,
        workspaceCheckoutRoot: subfolder,
        namedWorkspaceRoots: [{ name: "app", fsPath: subfolder }],
        delegationChain: [parentRun.lease.ownerToken],
      });
      try {
        const childApp = path.join(child.worktreePath, "packages", "app");
        assert.strictEqual(child.executionWorkspace.executionRoot, childApp);
        assert.deepStrictEqual(
          child.executionWorkspace.namedWorkspaceRoots.map(
            (root) => root.fsPath
          ),
          [childApp]
        );
        assert.strictEqual(
          child.executionWorkspace.stateRoot,
          path.resolve(subfolder),
          "history stays under the window's state root"
        );
      } finally {
        await child.lease.release();
      }
    } finally {
      await parentRun.lease.release();
    }
  });

  /** D4d: a parent's shared lease on its main checkout and its two lanes. */
  async function parentWithTwoLanes(name: string): Promise<{
    parent: string;
    repository: string;
    parentLease: Awaited<ReturnType<typeof ExecutionRootLeaseManager.acquire>>;
    laneA: Awaited<ReturnType<typeof ensureManaged>>;
    laneB: Awaited<ReturnType<typeof ensureManaged>>;
    release: () => Promise<void>;
  }> {
    const { parent, repository } = await makeRepository(name);
    const parentLease = await ExecutionRootLeaseManager.acquire({
      mode: "shared-native",
      stateRoot: repository,
      executionRoot: repository,
      workflowKey: "parent" as WorkflowKey,
      runRef: "parent-run" as RunRef,
      runner: "vscode",
      instanceId: "parent-instance",
    });
    const handles: Array<{ release(): Promise<void> }> = [parentLease];
    const release = async () => {
      for (const handle of handles.splice(0).reverse()) {
        await handle.release().catch(() => undefined);
      }
    };
    try {
      const lanes = manager(parent);
      const laneA = await ensureManaged(lanes, repository, {
        runRef: "run-lane-a" as RunRef,
        workflowName: "Lane A",
        delegationChain: [parentLease.ownerToken],
      });
      handles.push(laneA.lease);
      const laneB = await ensureManaged(lanes, repository, {
        runRef: "run-lane-b" as RunRef,
        workflowName: "Lane B",
        delegationChain: [parentLease.ownerToken],
      });
      handles.push(laneB.lease);
      return { parent, repository, parentLease, laneA, laneB, release };
    } catch (error) {
      await release();
      throw error;
    }
  }

  /** A sibling merge lease on `executionRoot`, as another lane's merge holds. */
  function siblingMergeLease(
    executionRoot: string,
    delegationChain: string[] | undefined
  ) {
    return ExecutionRootLeaseManager.acquire({
      mode: "exclusive-worktree",
      purpose: EXECUTION_LEASE_PURPOSES.MERGE,
      stateRoot: executionRoot,
      executionRoot,
      workflowKey: "sibling" as WorkflowKey,
      runRef: "sibling-run" as RunRef,
      runner: "vscode",
      instanceId: "sibling-instance",
      ...(delegationChain ? { delegationChain } : {}),
    });
  }

  /**
   * Merge lane A, then lane B while A still holds its merge lease: A's
   * fast-forward waits on a gate that B's first backoff sleep opens, so B's
   * wait is certain rather than a race.
   */
  async function mergeLanesOverlapping(
    parent: string,
    laneA: Awaited<ReturnType<typeof ensureManaged>>,
    laneB: Awaited<ReturnType<typeof ensureManaged>>
  ) {
    let openGate!: () => void;
    const gate = new Promise<void>((resolve) => (openGate = resolve));
    let signalHolding!: () => void;
    const holding = new Promise<void>((resolve) => (signalHolding = resolve));
    const first = new WorktreeManager({
      worktreeRoot: path.join(parent, "worktrees"),
      updateWorktreeRuntime: async () => undefined,
      mergeOperations: {
        fastForward: async (dir, ref) => {
          signalHolding();
          await gate;
          await mergeFastForward(dir, ref);
        },
      },
    });
    const sleeps: number[] = [];
    let firstMerge: Promise<WorktreeMergeResult> | undefined;
    const second = new WorktreeManager({
      worktreeRoot: path.join(parent, "worktrees"),
      updateWorktreeRuntime: async () => undefined,
      sleep: async (ms) => {
        sleeps.push(ms);
        openGate();
        await firstMerge;
      },
    });
    firstMerge = first.mergeManagedWorktree(laneA);
    await holding;
    const secondResult = await second.mergeManagedWorktree(laneB);
    return { firstResult: await firstMerge, secondResult, sleeps };
  }

  test("D4d: two lanes merging into their parent's checkout at once both land, the later on top of the earlier", async () => {
    const { parent, repository, laneA, laneB, release } =
      await parentWithTwoLanes("d4d-sibling-merge");
    try {
      await fs.writeFile(path.join(laneA.worktreePath, "a.txt"), "a\n");
      commitFile(laneA.worktreePath, "a.txt", "lane a");
      await fs.writeFile(path.join(laneB.worktreePath, "b.txt"), "b\n");
      commitFile(laneB.worktreePath, "b.txt", "lane b");

      const { firstResult, secondResult, sleeps } = await mergeLanesOverlapping(
        parent,
        laneA,
        laneB
      );

      assert.strictEqual(firstResult.mergeOutcome, "fast-forward");
      assert.strictEqual(
        secondResult.mergeOutcome,
        "merge-commit",
        String(secondResult.message)
      );
      assert.deepStrictEqual(sleeps, [250], "the later lane waited once");
      const laneACommit = gitOutput(laneA.worktreePath, "rev-parse", "HEAD");
      execFileSync("git", [
        "-C",
        repository,
        "merge-base",
        "--is-ancestor",
        laneACommit,
        "HEAD",
      ]);
      assert.ok(
        gitOutput(repository, "ls-files").split("\n").includes("a.txt")
      );
      assert.ok(
        gitOutput(repository, "ls-files").split("\n").includes("b.txt")
      );
      assert.strictEqual(gitOutput(repository, "status", "--porcelain"), "");
    } finally {
      await release();
    }
  });

  test("D4d: a real conflict between two waiting lanes ends conflict for the later one", async () => {
    const { parent, repository, laneA, laneB, release } =
      await parentWithTwoLanes("d4d-sibling-conflict");
    try {
      await fs.writeFile(path.join(laneA.worktreePath, "shared.txt"), "a\n");
      commitFile(laneA.worktreePath, "shared.txt", "lane a");
      await fs.writeFile(path.join(laneB.worktreePath, "shared.txt"), "b\n");
      commitFile(laneB.worktreePath, "shared.txt", "lane b");

      const { firstResult, secondResult, sleeps } = await mergeLanesOverlapping(
        parent,
        laneA,
        laneB
      );

      assert.strictEqual(firstResult.mergeOutcome, "fast-forward");
      assert.strictEqual(
        secondResult.mergeOutcome,
        "conflict",
        String(secondResult.message)
      );
      assert.deepStrictEqual(secondResult.conflictFiles, ["shared.txt"]);
      assert.strictEqual(sleeps.length, 1);
      assert.strictEqual(
        (
          await fs.readFile(path.join(repository, "shared.txt"), "utf8")
        ).replace(/\r\n/g, "\n"),
        "a\n"
      );
      assert.strictEqual(gitOutput(repository, "status", "--porcelain"), "");
    } finally {
      await release();
    }
  });

  test("D4d: a waiter whose sibling holds the merge lease past the budget ends blocked", async () => {
    const { parent, parentLease, repository, laneB, release } =
      await parentWithTwoLanes("d4d-sibling-budget");
    const sibling = await siblingMergeLease(repository, [
      parentLease.ownerToken,
    ]);
    try {
      await fs.writeFile(path.join(laneB.worktreePath, "b.txt"), "b\n");
      commitFile(laneB.worktreePath, "b.txt", "lane b");
      // A fake clock: each backoff sleep advances it, so the full default
      // budget is spent without waiting for it.
      let clock = Date.now();
      const sleeps: number[] = [];
      const waiter = new WorktreeManager({
        worktreeRoot: path.join(parent, "worktrees"),
        updateWorktreeRuntime: async () => undefined,
        now: () => clock,
        sleep: async (ms) => {
          sleeps.push(ms);
          clock += ms;
        },
      });
      const result = await waiter.mergeManagedWorktree(laneB);
      assert.strictEqual(result.mergeOutcome, "blocked");
      assert.match(result.message ?? "", /sibling lane's merge/);
      assert.match(result.message ?? "", /sibling-run/);
      assert.deepStrictEqual(sleeps.slice(0, 5), [250, 500, 1000, 2000, 2000]);
      assert.ok(sleeps.every((ms) => ms > 0 && ms <= 2000));
      assert.strictEqual(
        sleeps.reduce((total, ms) => total + ms, 0),
        WORKTREE_MERGE_LEASE_WAIT_MS
      );
      assert.strictEqual(gitOutput(repository, "log", "--format=%s"), "base");
    } finally {
      await sibling.release();
      await release();
    }
  });

  test("D4d: an editing lease, another delegator's merge or a non-conflict error ends blocked at once", async () => {
    const { parent, parentLease, repository, laneB, release } =
      await parentWithTwoLanes("d4d-no-wait");
    try {
      await fs.writeFile(path.join(laneB.worktreePath, "b.txt"), "b\n");
      commitFile(laneB.worktreePath, "b.txt", "lane b");
      const sleeps: number[] = [];
      const options = {
        worktreeRoot: path.join(parent, "worktrees"),
        updateWorktreeRuntime: async () => undefined,
        sleep: async (ms: number) => {
          sleeps.push(ms);
        },
      };
      const waiter = new WorktreeManager(options);

      // A sibling inheriting the parent's checkout is editing it (rule 2
      // does not apply to merges, and its lease is not a merge lease).
      const editing = await ExecutionRootLeaseManager.acquire({
        mode: "shared-native",
        stateRoot: repository,
        executionRoot: repository,
        workflowKey: "editing" as WorkflowKey,
        runRef: "editing-run" as RunRef,
        runner: "vscode",
        instanceId: "editing-instance",
        delegationChain: [parentLease.ownerToken],
      });
      try {
        const result = await waiter.mergeManagedWorktree(laneB);
        assert.strictEqual(result.mergeOutcome, "blocked");
        assert.match(result.message ?? "", /editing-run/);
      } finally {
        await editing.release();
      }

      // A lane of a different parent (here a sibling lane's own child), so
      // its immediate delegator is not lane B's.
      const otherDelegator = await siblingMergeLease(repository, [
        parentLease.ownerToken,
        "another-parent",
      ]);
      try {
        const result = await waiter.mergeManagedWorktree(laneB);
        assert.strictEqual(result.mergeOutcome, "blocked");
        assert.match(result.message ?? "", /sibling-run/);
      } finally {
        await otherDelegator.release();
      }

      class UnavailableLeaseManager extends ExecutionRootLeaseManager {
        override async acquire(): Promise<ExecutionLeaseHandle> {
          throw new Error("lease storage is unavailable");
        }
      }
      const failing = new WorktreeManager({
        ...options,
        leaseManager: new UnavailableLeaseManager(),
      });
      const result = await failing.mergeManagedWorktree(laneB);
      assert.strictEqual(result.mergeOutcome, "blocked");
      assert.match(result.message ?? "", /lease storage is unavailable/);

      assert.deepStrictEqual(sleeps, [], "none of them waited");
      assert.strictEqual(gitOutput(repository, "log", "--format=%s"), "base");
    } finally {
      await release();
    }
  });

  test("D4d: a top-level managed run's merge keeps fail-fast against a merge lease", async () => {
    const { parent, repository } = await makeRepository("d4d-chainless");
    const worktrees = manager(parent);
    const run = await ensureManaged(worktrees, repository);
    const sibling = await siblingMergeLease(repository, undefined);
    try {
      await fs.writeFile(path.join(run.worktreePath, "run.txt"), "run\n");
      commitFile(run.worktreePath, "run.txt", "run");
      const sleeps: number[] = [];
      const result = await new WorktreeManager({
        worktreeRoot: path.join(parent, "worktrees"),
        updateWorktreeRuntime: async () => undefined,
        sleep: async (ms) => {
          sleeps.push(ms);
        },
      }).mergeManagedWorktree(run);
      assert.strictEqual(result.mergeOutcome, "blocked");
      assert.deepStrictEqual(sleeps, []);
    } finally {
      await sibling.release();
      await run.lease.release();
    }
  });

  test("D4d: two lanes settling with merge: true at the same moment both land", async () => {
    const { parent, repository, laneA, laneB, release } =
      await parentWithTwoLanes("d4d-sibling-settle");
    try {
      await fs.writeFile(path.join(laneA.worktreePath, "a.txt"), "a\n");
      await fs.writeFile(path.join(laneB.worktreePath, "b.txt"), "b\n");
      const settle = manager(parent);
      const results = await Promise.all([
        settle.completeManagedRun(laneA, { merge: true }),
        settle.completeManagedRun(laneB, { merge: true }),
      ]);
      for (const result of results) {
        assert.ok(
          result.mergeOutcome === "fast-forward" ||
            result.mergeOutcome === "merge-commit",
          `${result.mergeOutcome}: ${result.message}`
        );
      }
      assert.deepStrictEqual(
        results.map((result) => result.mergeOutcome).sort(),
        ["fast-forward", "merge-commit"]
      );
      const files = gitOutput(repository, "ls-files").split("\n");
      assert.ok(files.includes("a.txt") && files.includes("b.txt"));
      assert.strictEqual(gitOutput(repository, "status", "--porcelain"), "");
    } finally {
      await release();
    }
  });

  /**
   * Hold the repository-wide worktree mutation lock, as a sibling lane's
   * settlement does, until `release()`.
   */
  async function holdMutationLock(repository: string): Promise<{
    release: () => Promise<void>;
  }> {
    const commonDirectory = await gitCommonDir(repository);
    assert.ok(commonDirectory, "the repository has a Git common directory");
    let openGate!: () => void;
    const gate = new Promise<void>((resolve) => (openGate = resolve));
    let signalHeld!: () => void;
    const held = new Promise<void>((resolve) => (signalHeld = resolve));
    const holder = withWorktreeMutationLock(commonDirectory, async () => {
      signalHeld();
      await gate;
    });
    await held;
    return {
      release: async () => {
        openGate();
        await holder;
      },
    };
  }

  /**
   * A manager whose short mutation-lock timeout is 200 ms, so "longer than
   * the short timeout" costs a second, not the 5 s default. `mergeLeaseWaitMs`
   * is far past the suite timeout, so a wait that should have been short, or
   * should have been stopped, fails the case instead of passing late.
   */
  function shortLockManager(
    parent: string,
    mutationLockOpen?: (lockPath: string, flags: "wx") => Promise<fs.FileHandle>
  ): WorktreeManager {
    return new WorktreeManager({
      worktreeRoot: path.join(parent, "worktrees"),
      updateWorktreeRuntime: async () => undefined,
      mutationLockTimeoutMs: SHORT_LOCK_TIMEOUT_MS,
      mergeLeaseWaitMs: 600_000,
      ...(mutationLockOpen ? { mutationLockOpen } : {}),
    });
  }
  const SHORT_LOCK_TIMEOUT_MS = 200;

  /**
   * A mutation-lock open that resolves `contended` the first time it finds
   * the lock held, so a wait is timed from when the waiter actually queued.
   */
  function observeLockContention(): {
    open: (lockPath: string, flags: "wx") => Promise<fs.FileHandle>;
    contended: Promise<void>;
  } {
    let signalContended!: () => void;
    const contended = new Promise<void>(
      (resolve) => (signalContended = resolve)
    );
    return {
      contended,
      open: async (lockPath, flags) => {
        try {
          return await fs.open(lockPath, flags);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "EEXIST") {
            signalContended();
          }
          throw error;
        }
      },
    };
  }

  test("D4d: a merging lane queued behind a sibling holding the mutation lock past the short timeout still lands", async () => {
    const { parent, repository, laneB, release } =
      await parentWithTwoLanes("d4d-lock-wait");
    const lock = await holdMutationLock(repository);
    try {
      await fs.writeFile(path.join(laneB.worktreePath, "b.txt"), "b\n");
      commitFile(laneB.worktreePath, "b.txt", "lane b");
      let settled = false;
      const lockOpen = observeLockContention();
      const settlement = shortLockManager(parent, lockOpen.open)
        .completeManagedRun(laneB, { merge: true })
        .finally(() => (settled = true));
      // Timed from the waiter's first look at the held lock, not from the
      // call: Git work before the lock can take seconds under load. Five
      // times the short timeout: with it, the settlement would already have
      // ended blocked ("Timed out waiting for lock").
      await lockOpen.contended;
      await new Promise((resolve) =>
        setTimeout(resolve, SHORT_LOCK_TIMEOUT_MS * 5)
      );
      assert.strictEqual(settled, false, "still queued on the sibling's lock");
      await lock.release();
      const result = await settlement;
      assert.strictEqual(
        result.landingOutcome,
        "landed",
        String(result.message)
      );
      assert.strictEqual(
        result.mergeOutcome,
        "fast-forward",
        String(result.message)
      );
      assert.ok(
        gitOutput(repository, "ls-files").split("\n").includes("b.txt")
      );
    } finally {
      await lock.release();
      await release();
    }
  });

  test("D4d: a chained settlement without merge keeps the short mutation-lock timeout", async () => {
    const { parent, repository, laneA, release } =
      await parentWithTwoLanes("d4d-lock-no-merge");
    const lock = await holdMutationLock(repository);
    try {
      const result = await shortLockManager(parent).completeManagedRun(laneA, {
        merge: false,
      });
      assert.strictEqual(result.landingOutcome, "blocked");
      assert.strictEqual(result.mergeOutcome, undefined);
      assert.match(result.message ?? "", /Timed out waiting for lock/);
    } finally {
      await lock.release();
      await release();
    }
  });

  test("D4d: a top-level settlement with merge keeps the short mutation-lock timeout", async () => {
    const { parent, repository } = await makeRepository("d4d-lock-chainless");
    const run = await ensureManaged(manager(parent), repository);
    const lock = await holdMutationLock(repository);
    try {
      const result = await shortLockManager(parent).completeManagedRun(run, {
        merge: true,
      });
      assert.strictEqual(result.landingOutcome, "blocked");
      assert.strictEqual(
        result.mergeOutcome,
        "blocked",
        "a merge that never got its turn is recorded as blocked"
      );
      assert.match(result.message ?? "", /Timed out waiting for lock/);
    } finally {
      await lock.release();
      await run.lease.release().catch(() => undefined);
    }
  });

  test("D4d: stopping a lane queued on the mutation lock ends its wait with the merge blocked", async () => {
    const { parent, repository, laneB, release } =
      await parentWithTwoLanes("d4d-lock-abort");
    const lock = await holdMutationLock(repository);
    try {
      await fs.writeFile(path.join(laneB.worktreePath, "b.txt"), "b\n");
      commitFile(laneB.worktreePath, "b.txt", "lane b");
      const updates: string[] = [];
      const stop = new AbortController();
      const settlement = new WorktreeManager({
        worktreeRoot: path.join(parent, "worktrees"),
        updateWorktreeRuntime: async (patch) => {
          updates.push(`${patch.lifecycleState}:${patch.mergeOutcome}`);
        },
        mergeLeaseWaitMs: 600_000,
      }).completeManagedRun(laneB, { merge: true, signal: stop.signal });
      await new Promise((resolve) => setTimeout(resolve, 200));
      stop.abort();
      // Awaited while the lock is still held: only the abort can end it.
      const result = await settlement;
      assert.strictEqual(result.landingOutcome, "blocked");
      assert.strictEqual(result.mergeOutcome, "blocked");
      assert.strictEqual(result.directoryOutcome, "kept");
      assert.strictEqual(
        result.message,
        STOPPED_WAITING_FOR_SETTLEMENT_MESSAGE
      );
      assert.ok(updates.includes("blocked:blocked"), updates.join(", "));
      assert.strictEqual(gitOutput(repository, "log", "--format=%s"), "base");
      assert.strictEqual(
        gitOutput(laneB.worktreePath, "log", "-1", "--format=%s"),
        "lane b",
        "the lane's work stays on its branch"
      );
    } finally {
      await lock.release();
      await release();
    }
  });

  test("D4d: stopping a merge waiting on a sibling's merge lease ends the backoff", async () => {
    const { parent, parentLease, repository, laneB, release } =
      await parentWithTwoLanes("d4d-lease-abort");
    const sibling = await siblingMergeLease(repository, [
      parentLease.ownerToken,
    ]);
    try {
      await fs.writeFile(path.join(laneB.worktreePath, "b.txt"), "b\n");
      commitFile(laneB.worktreePath, "b.txt", "lane b");
      const stop = new AbortController();
      // The real backoff sleep: it must wake on the abort, not finish its
      // delay, and the budget is far past the suite timeout.
      const merge = new WorktreeManager({
        worktreeRoot: path.join(parent, "worktrees"),
        updateWorktreeRuntime: async () => undefined,
        mergeLeaseWaitMs: 600_000,
      }).mergeManagedWorktree(laneB, { signal: stop.signal });
      await new Promise((resolve) => setTimeout(resolve, 300));
      stop.abort();
      const result = await merge;
      assert.strictEqual(result.mergeOutcome, "blocked");
      assert.strictEqual(result.message, STOPPED_WAITING_FOR_MERGE_MESSAGE);
      assert.strictEqual(gitOutput(repository, "log", "--format=%s"), "base");
    } finally {
      await sibling.release();
      await release();
    }
  });

  // On this path the lane has already landed, so settlement goes on to
  // remove the worktree as for any blocked merge; the message must not
  // claim the worktree is kept.
  test("D4d: a settlement stopped in the merge-lease wait reports its work on the branch, not a kept worktree", async () => {
    const { parent, parentLease, repository, laneB, release } =
      await parentWithTwoLanes("d4d-settle-lease-abort");
    const sibling = await siblingMergeLease(repository, [
      parentLease.ownerToken,
    ]);
    try {
      await fs.writeFile(path.join(laneB.worktreePath, "b.txt"), "b\n");
      commitFile(laneB.worktreePath, "b.txt", "lane b");
      const laneCommit = gitOutput(laneB.worktreePath, "rev-parse", "HEAD");
      const stop = new AbortController();
      const messages: string[] = [];
      const result = await new WorktreeManager({
        worktreeRoot: path.join(parent, "worktrees"),
        updateWorktreeRuntime: async (patch) => {
          // Stop once the lane has landed: the merge that follows meets the
          // sibling's lease and must end its backoff rather than wait.
          if (patch.landingOutcome === "landed") stop.abort();
          if (patch.message) messages.push(patch.message);
        },
        mergeLeaseWaitMs: 600_000,
      }).completeManagedRun(laneB, { merge: true, signal: stop.signal });
      assert.strictEqual(result.landingOutcome, "landed");
      assert.strictEqual(result.mergeOutcome, "blocked");
      assert.strictEqual(result.directoryOutcome, "removed");
      assert.strictEqual(result.message, STOPPED_WAITING_FOR_MERGE_MESSAGE);
      assert.ok(
        messages.includes(STOPPED_WAITING_FOR_MERGE_MESSAGE),
        messages.join(" | ")
      );
      await assert.rejects(fs.stat(laneB.worktreePath), /ENOENT/);
      assert.strictEqual(
        gitOutput(repository, "rev-parse", laneB.branchName),
        laneCommit,
        "the lane's work stays on its branch"
      );
      assert.strictEqual(gitOutput(repository, "log", "--format=%s"), "base");
    } finally {
      await sibling.release();
      await release();
    }
  });

  test("D4d: a merging settlement that cannot create the mutation lock file records the merge blocked", async () => {
    const { parent, repository } = await makeRepository("d4d-lock-unavailable");
    const run = await ensureManaged(manager(parent), repository);
    try {
      // The Windows delete-pending shape: the name cannot be created though
      // nobody holds the lock.
      const result = await shortLockManager(parent, async () => {
        throw Object.assign(new Error("EPERM: operation not permitted"), {
          code: "EPERM",
        });
      }).completeManagedRun(run, { merge: true });
      assert.strictEqual(result.landingOutcome, "blocked");
      assert.strictEqual(
        result.mergeOutcome,
        "blocked",
        "a merge that never got its turn is recorded as blocked"
      );
      assert.strictEqual(result.directoryOutcome, "kept");
      assert.match(result.message ?? "", /Cannot create lock file/);
      assert.strictEqual(gitOutput(repository, "log", "--format=%s"), "base");
    } finally {
      await run.lease.release().catch(() => undefined);
    }
  });

  test("D4c classification: a stale record whose path now holds a user worktree on another branch is not managed", async () => {
    const { parent, repository } = await makeRepository("d4c-stale-record");
    const worktrees = manager(parent);
    const managed = await ensureManaged(worktrees, repository);
    await managed.lease.release();
    execFileSync(
      "git",
      ["-C", repository, "worktree", "remove", "--force", managed.worktreePath],
      { stdio: "ignore" }
    );
    execFileSync(
      "git",
      [
        "-C",
        repository,
        "worktree",
        "add",
        "-b",
        "user/reused-path",
        managed.worktreePath,
      ],
      { stdio: "ignore" }
    );
    assert.ok(
      await worktrees.readManagedWorktreeRecord(repository, managed.branchName),
      "the stale ownership record must still exist for this case to mean anything"
    );
    assert.strictEqual(
      await worktrees.findManagedWorktreeRecordForCheckout(
        repository,
        managed.worktreePath
      ),
      undefined
    );
  });

  test("D4c classification: a prunable managed entry is not managed", async () => {
    const { parent, repository } = await makeRepository("d4c-prunable");
    const worktrees = manager(parent);
    const managed = await ensureManaged(worktrees, repository);
    await managed.lease.release();
    // The directory stays (so realpath succeeds and the path still matches),
    // but Git now lists the entry as prunable.
    await fs.rm(path.join(managed.worktreePath, ".git"), { force: true });
    const entry = (await listWorktrees(repository)).find(
      (candidate) => candidate.branchName === managed.branchName
    );
    assert.strictEqual(entry?.prunable, true, "fixture must be prunable");
    assert.strictEqual(
      await worktrees.findManagedWorktreeRecordForCheckout(
        repository,
        managed.worktreePath
      ),
      undefined
    );
  });

  test("D4c classification: the main checkout and a user-created named worktree are not managed", async () => {
    const { parent, repository } = await makeRepository("d4c-user-owned");
    const worktrees = manager(parent);
    const managed = await ensureManaged(worktrees, repository);
    try {
      const named = path.join(parent, "named");
      execFileSync(
        "git",
        ["-C", repository, "worktree", "add", "-b", "user/named", named],
        { stdio: "ignore" }
      );
      assert.strictEqual(
        await worktrees.findManagedWorktreeRecordForCheckout(
          repository,
          repository
        ),
        undefined
      );
      assert.strictEqual(
        await worktrees.findManagedWorktreeRecordForCheckout(named, named),
        undefined
      );
    } finally {
      await managed.lease.release();
    }
  });

  test("D4c classification: a managed worktree reached through a non-canonical path is managed", async () => {
    const { parent, repository } = await makeRepository("d4c-realpath");
    const worktrees = manager(parent);
    const managed = await ensureManaged(worktrees, repository);
    try {
      const alias = path.join(parent, "alias-to-managed");
      await fs.symlink(
        managed.worktreePath,
        alias,
        process.platform === "win32" ? "junction" : "dir"
      );
      assert.notStrictEqual(
        alias,
        await fs.realpath(alias),
        "fixture must exercise a non-canonical path"
      );
      const owner = await worktrees.findManagedWorktreeRecordForCheckout(
        alias,
        alias
      );
      assert.strictEqual(owner?.branchName, managed.branchName);
      // Unlink before the recursive teardown: Electron's recursive rm follows
      // a Windows junction into its target.
      await fs.unlink(alias);
    } finally {
      await managed.lease.release();
    }
  });

  test("D4c classification: an unresolvable repository is not managed, does not throw, and warns once", async () => {
    const { parent } = await makeRepository("d4c-no-repository");
    const outside = path.join(parent, "not-a-repository");
    await fs.mkdir(outside);
    const warnings: string[] = [];
    const restoreWarn = snapshotProperty(Log, "warn");
    Log.warn = (message: string) => {
      warnings.push(message);
    };
    try {
      assert.strictEqual(
        await manager(parent).findManagedWorktreeRecordForCheckout(
          outside,
          outside
        ),
        undefined
      );
    } finally {
      restoreWarn();
    }
    assert.strictEqual(warnings.length, 1, JSON.stringify(warnings));
    assert.ok(warnings[0].includes(outside), warnings[0]);
  });

  function localBranchExists(repository: string, branchName: string): boolean {
    try {
      execFileSync(
        "git",
        ["-C", repository, "rev-parse", "--verify", `refs/heads/${branchName}`],
        { stdio: "ignore" }
      );
      return true;
    } catch {
      return false;
    }
  }

  async function managedRecordFiles(repository: string): Promise<string[]> {
    const commonDirectory = path.resolve(
      repository,
      execFileSync("git", ["-C", repository, "rev-parse", "--git-common-dir"], {
        encoding: "utf8",
      }).trim()
    );
    try {
      return await fs.readdir(
        path.join(commonDirectory, "ctrlyoke", "managed-worktrees")
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
  }

  async function resolve(
    instance: WorktreeManager,
    repository: string,
    branchName: string,
    overrides: Partial<
      Parameters<WorktreeManager["resolveNamedWorktree"]>[0]
    > = {}
  ) {
    const ids = identity();
    return instance.resolveNamedWorktree({
      sourceCheckoutRoot: repository,
      branchName,
      stateRoot: repository,
      namedWorkspaceRoots: [{ name: "repository", fsPath: repository }],
      ...ids,
      ...overrides,
    });
  }

  async function ensureManaged(
    instance: WorktreeManager,
    repository: string,
    overrides: Partial<
      Parameters<WorktreeManager["ensureManagedWorktree"]>[0]
    > = {}
  ) {
    const ids = identity();
    return instance.ensureManagedWorktree({
      sourceCheckoutRoot: repository,
      stateRoot: repository,
      namedWorkspaceRoots: [{ name: "repository", fsPath: repository }],
      workflowName: "Managed Test Workflow",
      ...ids,
      ...overrides,
    });
  }

  test("discovers a branch checkout and rejects the initiating checkout", async () => {
    const { parent, repository } = await makeRepository("discover");
    const currentBranch = execFileSync(
      "git",
      ["-C", repository, "branch", "--show-current"],
      { encoding: "utf8" }
    ).trim();
    await assert.rejects(
      resolve(manager(parent), repository, currentBranch),
      /initiating source checkout/
    );

    const linked = path.join(parent, "linked");
    execFileSync(
      "git",
      ["-C", repository, "worktree", "add", "-b", "feature/discovered", linked],
      {
        stdio: "ignore",
      }
    );
    const info = await resolve(
      manager(parent),
      repository,
      "feature/discovered"
    );
    assert.strictEqual(info.origin, "discovered");
    assert.strictEqual(info.worktreePath, linked);
    await info.lease.release();
  });

  test("switches a clean named directory to a new branch and records its directory", async () => {
    const { parent, repository } = await makeRepository("checkout-switch");
    const namedDirectoryPath = path.join(parent, "bug-fix");
    execFileSync(
      "git",
      [
        "-C",
        repository,
        "worktree",
        "add",
        "-b",
        "old-dir-branch",
        namedDirectoryPath,
      ],
      { stdio: "ignore" }
    );
    const updates: Array<{ directory?: string; previousBranch?: string }> = [];
    const instance = new WorktreeManager({
      worktreeRoot: path.join(parent, "worktrees"),
      updateWorktreeRuntime: async (patch) => {
        updates.push(patch);
      },
    });
    const info = await resolve(instance, repository, "feature/new-dir-branch", {
      directory: "bug-fix",
    });
    assert.strictEqual(info.worktreePath, namedDirectoryPath);
    assert.strictEqual(
      execFileSync(
        "git",
        ["-C", namedDirectoryPath, "branch", "--show-current"],
        {
          encoding: "utf8",
        }
      ).trim(),
      "feature/new-dir-branch"
    );
    assert.ok(
      updates.some(
        (patch) =>
          patch.directory === "bug-fix" &&
          patch.previousBranch === "old-dir-branch"
      )
    );
    await info.lease.release();

    const continued = await resolve(instance, repository, "old-dir-branch", {
      directory: namedDirectoryPath,
    });
    assert.strictEqual(
      execFileSync(
        "git",
        ["-C", namedDirectoryPath, "branch", "--show-current"],
        {
          encoding: "utf8",
        }
      ).trim(),
      "old-dir-branch",
      "a clean directory switches back to the branch recorded by the continued run"
    );
    await continued.lease.release();
  });

  test("refuses to switch a dirty named directory", async () => {
    const { parent, repository } = await makeRepository("checkout-dirty");
    const namedDirectoryPath = path.join(parent, "bug-fix");
    execFileSync(
      "git",
      [
        "-C",
        repository,
        "worktree",
        "add",
        "-b",
        "old-dir-branch",
        namedDirectoryPath,
      ],
      { stdio: "ignore" }
    );
    await fs.writeFile(path.join(namedDirectoryPath, "README.md"), "changed\n");
    await assert.rejects(
      resolve(manager(parent), repository, "feature/new-dir-branch", {
        directory: "bug-fix",
      }),
      /has uncommitted changes on branch "old-dir-branch"/
    );
    assert.strictEqual(
      execFileSync(
        "git",
        ["-C", namedDirectoryPath, "branch", "--show-current"],
        {
          encoding: "utf8",
        }
      ).trim(),
      "old-dir-branch"
    );
  });

  function currentBranchOf(checkout: string): string {
    return execFileSync("git", ["-C", checkout, "branch", "--show-current"], {
      encoding: "utf8",
    }).trim();
  }

  async function makeNamedDirectory(name: string): Promise<{
    parent: string;
    repository: string;
    namedDirectoryPath: string;
  }> {
    const { parent, repository } = await makeRepository(name);
    const namedDirectoryPath = path.join(parent, "bug-fix");
    execFileSync(
      "git",
      [
        "-C",
        repository,
        "worktree",
        "add",
        "-b",
        "old-dir-branch",
        namedDirectoryPath,
      ],
      { stdio: "ignore" }
    );
    return { parent, repository, namedDirectoryPath };
  }

  test("switches a clean named directory to an existing branch", async () => {
    const { parent, repository, namedDirectoryPath } =
      await makeNamedDirectory("checkout-existing");
    execFileSync("git", ["-C", repository, "branch", "feature/existing"]);
    const info = await resolve(
      manager(parent),
      repository,
      "feature/existing",
      {
        directory: "bug-fix",
      }
    );
    assert.strictEqual(info.worktreePath, namedDirectoryPath);
    assert.strictEqual(info.origin, "discovered");
    assert.strictEqual(currentBranchOf(namedDirectoryPath), "feature/existing");
    await info.lease.release();
  });

  test("refuses to switch a named directory with only an untracked file", async () => {
    const { parent, repository, namedDirectoryPath } =
      await makeNamedDirectory("checkout-untracked");
    await fs.writeFile(path.join(namedDirectoryPath, "notes.txt"), "draft\n");
    await assert.rejects(
      resolve(manager(parent), repository, "feature/next", {
        directory: "bug-fix",
      }),
      /has uncommitted changes on branch "old-dir-branch"/
    );
    assert.strictEqual(currentBranchOf(namedDirectoryPath), "old-dir-branch");
  });

  test("refuses to switch a named directory with a merge in progress", async () => {
    const { parent, repository, namedDirectoryPath } =
      await makeNamedDirectory("checkout-merge");
    const gitDir = execFileSync(
      "git",
      ["-C", namedDirectoryPath, "rev-parse", "--absolute-git-dir"],
      { encoding: "utf8" }
    ).trim();
    const head = execFileSync(
      "git",
      ["-C", namedDirectoryPath, "rev-parse", "HEAD"],
      {
        encoding: "utf8",
      }
    ).trim();
    await fs.writeFile(path.join(gitDir, "MERGE_HEAD"), `${head}\n`);
    await assert.rejects(
      resolve(manager(parent), repository, "feature/next", {
        directory: "bug-fix",
      }),
      /in progress/
    );
    assert.strictEqual(currentBranchOf(namedDirectoryPath), "old-dir-branch");
  });

  test("refuses a branch checked out in a different named directory", async () => {
    const { parent, repository, namedDirectoryPath } =
      await makeNamedDirectory("checkout-elsewhere");
    const other = path.join(parent, "feature-dir");
    execFileSync(
      "git",
      ["-C", repository, "worktree", "add", "-b", "feature/taken", other],
      { stdio: "ignore" }
    );
    await assert.rejects(
      resolve(manager(parent), repository, "feature/taken", {
        directory: "bug-fix",
      }),
      /Branch "feature\/taken" is checked out in .*not in directory "bug-fix"/
    );
    assert.strictEqual(currentBranchOf(namedDirectoryPath), "old-dir-branch");
  });

  test("refuses to use a managed run's checkout as a named directory", async () => {
    const { parent, repository } = await makeRepository("checkout-managed");
    const managed = await ensureManaged(manager(parent), repository);
    await managed.lease.release();
    await assert.rejects(
      resolve(manager(parent), repository, "feature/next", {
        directory: managed.worktreePath,
      }),
      /managed/
    );
    assert.strictEqual(
      currentBranchOf(managed.worktreePath),
      managed.branchName
    );
  });

  test("lists linked worktrees as named directories, never the source or a managed checkout", async () => {
    const { parent, repository, namedDirectoryPath } =
      await makeNamedDirectory("checkout-list");
    const managed = await ensureManaged(manager(parent), repository);
    await managed.lease.release();
    const detached = path.join(parent, "detached-dir");
    execFileSync(
      "git",
      ["-C", repository, "worktree", "add", "--detach", detached],
      { stdio: "ignore" }
    );

    const directories =
      await manager(parent).listWorktreeDirectories(repository);

    assert.deepStrictEqual(
      directories
        .map(({ name, branchName, detached }) => ({
          name,
          branchName,
          detached,
        }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      [
        { name: "bug-fix", branchName: "old-dir-branch", detached: false },
        { name: "detached-dir", branchName: undefined, detached: true },
      ]
    );
    const fromLinkedCheckout =
      await manager(parent).listWorktreeDirectories(namedDirectoryPath);
    assert.deepStrictEqual(
      fromLinkedCheckout.map(({ name }) => name),
      ["detached-dir"]
    );
    assert.ok(
      fromLinkedCheckout.every(
        ({ worktreePath }) =>
          path.basename(worktreePath) !== path.basename(repository)
      ),
      "the main checkout is not offered when the source is a linked worktree"
    );
  });

  test("a held directory lease leaves the directory branch and run file untouched, and is not leaked", async () => {
    const { parent, repository, namedDirectoryPath } =
      await makeNamedDirectory("checkout-lease");
    const ids = identity();
    const nativeLease = await ExecutionRootLeaseManager.acquire({
      mode: "shared-native",
      stateRoot: repository,
      executionRoot: namedDirectoryPath,
      ...ids,
      runner: "vscode",
      instanceId: "native-test",
    });
    const updates: string[] = [];
    try {
      await assert.rejects(
        resolve(manager(parent, updates), repository, "feature/next", {
          directory: "bug-fix",
        }),
        /Execution root is in use/
      );
      assert.deepStrictEqual(updates, []);
      assert.strictEqual(currentBranchOf(namedDirectoryPath), "old-dir-branch");
    } finally {
      await nativeLease.release();
    }
    // A refused attempt must not keep the directory locked.
    const info = await resolve(manager(parent), repository, "feature/next", {
      directory: "bug-fix",
    });
    assert.strictEqual(currentBranchOf(namedDirectoryPath), "feature/next");
    await info.lease.release();
  });

  test("releases the directory lease when resolution fails after the switch", async () => {
    const { parent, repository } = await makeRepository("checkout-late-fail");
    const failingSetup = new WorktreeManager({
      worktreeRoot: path.join(parent, "worktrees"),
      worktreeSetupRunner: new RecordingWorktreeSetupRunner({
        success: false,
        result: "",
        stdout: "",
        stderr: "setup failed",
        exitCode: 1,
      }),
    });
    const first = await resolve(failingSetup, repository, "feature/one", {
      directory: "bug-fix",
      setup: "npm ci",
    }).catch(() => undefined);
    await first?.lease.release();
    const namedDirectoryPath = path.join(
      parent,
      "worktrees",
      (await fs.readdir(path.join(parent, "worktrees")))[0]!
    );
    // The recorded setup failed, so resolving without a setup command fails
    // after the directory has already been switched and its lease taken.
    await assert.rejects(
      resolve(manager(parent), repository, "feature/two", {
        directory: "bug-fix",
      }),
      /setup is failed/
    );
    assert.deepStrictEqual(
      await ExecutionRootLeaseManager.inspectLeases(namedDirectoryPath),
      []
    );
  });

  /** Where a new bare-name directory lands under the explicit root {@link manager} configures. */
  async function bareNamePath(
    parent: string,
    repository: string,
    name: string
  ): Promise<string> {
    const common = await gitCommonDir(repository);
    assert.ok(common);
    return path.join(
      bareNameDirectoryRoot(
        {
          root: path.join(parent, "worktrees"),
          tier: WORKTREE_ROOT_TIERS.EXPLICIT,
        },
        common!
      ),
      name
    );
  }

  test("creates a missing named directory at <root>/<repository>-<hash>/<name>, not the branch path", async () => {
    const { parent, repository } = await makeRepository("directory-create");
    const info = await resolve(manager(parent), repository, "feature/fresh", {
      directory: "bug-fix",
    });
    assert.strictEqual(
      info.worktreePath,
      await bareNamePath(parent, repository, "bug-fix")
    );
    assert.match(
      path.relative(path.join(parent, "worktrees"), info.worktreePath),
      new RegExp(`^repository-[0-9a-f]{12}\\${path.sep}bug-fix$`)
    );
    assert.strictEqual(currentBranchOf(info.worktreePath), "feature/fresh");
    await info.lease.release();

    // The created directory resolves again by its bare name.
    execFileSync(
      "git",
      ["-C", info.worktreePath, "switch", "-c", "feature/later"],
      {
        stdio: "ignore",
      }
    );
    const again = await resolve(manager(parent), repository, "feature/fresh", {
      directory: "bug-fix",
    });
    assert.strictEqual(again.worktreePath, info.worktreePath);
    assert.strictEqual(currentBranchOf(info.worktreePath), "feature/fresh");
    await again.lease.release();
  });

  test("creates a hash-free directory and a new branch when both share a name", async () => {
    const { parent, repository } = await makeRepository("directory-research");
    const info = await resolve(manager(parent), repository, "research", {
      directory: "research",
    });
    assert.strictEqual(
      info.worktreePath,
      await bareNamePath(parent, repository, "research")
    );
    assert.strictEqual(currentBranchOf(info.worktreePath), "research");
    assert.ok(localBranchExists(repository, "research"));
    await info.lease.release();
  });

  test("refuses to adopt an unregistered folder at the planned bare-name path", async () => {
    const { parent, repository } = await makeRepository("directory-occupied");
    const occupied = await bareNamePath(parent, repository, "research");
    await fs.mkdir(occupied, { recursive: true });
    await assert.rejects(
      resolve(manager(parent), repository, "research", {
        directory: "research",
      }),
      /already exists but is not a registered worktree/
    );
    assert.ok(!localBranchExists(repository, "research"));
  });

  test("runs setup once per run across a named directory switch", async () => {
    const { parent, repository } = await makeRepository("checkout-setup");
    const counter = path.join(parent, "setup-count.txt");
    // Single-quoted JS string inside a double-quoted shell argument: the only
    // quoting that survives sh, cmd and PowerShell alike (PowerShell does not
    // unescape `\"`).
    const setup = `node -e "require('fs').appendFileSync('${counter.replace(
      /\\/g,
      "/"
    )}', 'x')"`;
    const first = await resolve(manager(parent), repository, "feature/one", {
      directory: "bug-fix",
      setup,
    });
    assert.strictEqual(first.setupOutcome, "succeeded");
    await first.lease.release();
    const second = await resolve(manager(parent), repository, "feature/two", {
      directory: "bug-fix",
      runRef: "run-2" as RunRef,
      setup,
    });
    assert.strictEqual(second.worktreePath, first.worktreePath);
    assert.strictEqual(currentBranchOf(second.worktreePath), "feature/two");
    assert.strictEqual(await fs.readFile(counter, "utf8"), "xx");
    await second.lease.release();
    // Resuming the same run in the switched directory keeps its setup.
    const resumed = await resolve(manager(parent), repository, "feature/two", {
      directory: "bug-fix",
      runRef: "run-2" as RunRef,
      setup,
    });
    assert.strictEqual(await fs.readFile(counter, "utf8"), "xx");
    await resumed.lease.release();
  });

  test("attaches an existing local branch", async () => {
    const first = await makeRepository("attach");
    execFileSync("git", ["-C", first.repository, "branch", "feature/existing"]);
    const attached = await resolve(
      manager(first.parent),
      first.repository,
      "feature/existing"
    );
    assert.strictEqual(attached.origin, "created");
    assert.strictEqual(
      execFileSync(
        "git",
        ["-C", attached.worktreePath, "branch", "--show-current"],
        {
          encoding: "utf8",
        }
      ).trim(),
      "feature/existing"
    );
    await attached.lease.release();
  });

  test("switchBranch switches to existing and non-tracking new branches", async () => {
    const { repository } = await makeRepository("switch-branch");
    execFileSync("git", ["-C", repository, "branch", "feature/existing"]);
    await switchBranch(repository, "feature/existing");
    assert.strictEqual(
      execFileSync("git", ["-C", repository, "branch", "--show-current"], {
        encoding: "utf8",
      }).trim(),
      "feature/existing"
    );
    execFileSync("git", [
      "-C",
      repository,
      "remote",
      "add",
      "origin",
      "https://example.invalid/repo.git",
    ]);
    execFileSync("git", [
      "-C",
      repository,
      "update-ref",
      "refs/remotes/origin/main",
      "HEAD",
    ]);
    await switchBranch(repository, "feature/new", {
      createFrom: "origin/main",
    });
    assert.strictEqual(
      execFileSync(
        "git",
        [
          "-C",
          repository,
          "for-each-ref",
          "--format=%(upstream)",
          "refs/heads/feature/new",
        ],
        { encoding: "utf8" }
      ).trim(),
      ""
    );
  });

  test("previews checkout switches, blockers, and new directory paths", async () => {
    const { parent, repository } = await makeRepository("checkout-preview");
    const namedDirectoryPath = path.join(parent, "worktrees", "bug-fix");
    await fs.mkdir(path.dirname(namedDirectoryPath), { recursive: true });
    execFileSync(
      "git",
      [
        "-C",
        repository,
        "worktree",
        "add",
        "-b",
        "old-branch",
        namedDirectoryPath,
      ],
      { stdio: "ignore" }
    );
    const switchPreview = await previewWorktreePlacement({
      sourceCheckoutRoot: repository,
      mode: "named",
      branch: "new-branch",
      directory: "bug-fix",
    });
    assert.strictEqual(switchPreview.directory, namedDirectoryPath);
    assert.strictEqual(switchPreview.directoryCurrentBranch, "old-branch");
    assert.strictEqual(switchPreview.switchBlocker, undefined);
    await fs.writeFile(path.join(namedDirectoryPath, "dirty.txt"), "dirty\n");
    const dirtyPreview = await previewWorktreePlacement({
      sourceCheckoutRoot: repository,
      mode: "named",
      branch: "new-branch",
      directory: "bug-fix",
    });
    assert.match(dirtyPreview.switchBlocker ?? "", /uncommitted changes/);
    await fs.rm(path.join(namedDirectoryPath, "dirty.txt"));
    const mergeHead = execFileSync(
      "git",
      ["-C", namedDirectoryPath, "rev-parse", "--git-path", "MERGE_HEAD"],
      { encoding: "utf8" }
    ).trim();
    await fs.mkdir(path.dirname(mergeHead), { recursive: true });
    await fs.writeFile(mergeHead, "deadbeef\n");
    const mergePreview = await previewWorktreePlacement({
      sourceCheckoutRoot: repository,
      mode: "named",
      branch: "new-branch",
      directory: "bug-fix",
    });
    assert.match(mergePreview.switchBlocker ?? "", /Git operation in progress/);
    await fs.rm(mergeHead);
    const newPreview = await previewWorktreePlacement({
      sourceCheckoutRoot: repository,
      mode: "named",
      branch: "new-branch",
      directory: "new-dir",
    });
    assert.strictEqual(
      newPreview.directory,
      path.join(parent, "repository.worktrees", "new-dir"),
      "a new named directory is previewed at exactly <root>/<name>"
    );
  });

  test("reports when a branch-derived path now belongs to a named directory", async () => {
    const { parent, repository } = await makeRepository("directory-collision");
    const common = path.resolve(
      repository,
      execFileSync("git", ["-C", repository, "rev-parse", "--git-common-dir"], {
        encoding: "utf8",
      }).trim()
    );
    const derivedPath = path.join(
      parent,
      "worktrees",
      createWorktreeDirectoryName("new-branch", common, {
        kind: WORKTREE_IDENTITY_KINDS.NAMED,
        branchRef: "new-branch",
      })
    );
    await fs.mkdir(path.dirname(derivedPath), { recursive: true });
    execFileSync(
      "git",
      ["-C", repository, "worktree", "add", "-b", "old-branch", derivedPath],
      { stdio: "ignore" }
    );
    await assert.rejects(
      resolve(manager(parent), repository, "new-branch"),
      new RegExp(
        `now holds branch \\"old-branch\\". Add directory: ${path.basename(derivedPath)}`
      )
    );
  });

  test("creates a missing branch", async () => {
    const second = await makeRepository("create");
    const created = await resolve(
      manager(second.parent),
      second.repository,
      "feature/missing",
      { base: "HEAD" }
    );
    assert.strictEqual(created.origin, "created");
    assert.strictEqual(created.dirty, false);
    assert.strictEqual(
      execFileSync(
        "git",
        ["-C", created.worktreePath, "branch", "--show-current"],
        {
          encoding: "utf8",
        }
      ).trim(),
      "feature/missing"
    );
    assert.strictEqual(
      await fs
        .stat(path.join(created.worktreePath, ".ctrlyoke", ".gitignore"))
        .then((stat) => stat.isFile()),
      true
    );
    await created.lease.release();
  });

  test("resolves a variable branch and rejects unresolved input before Git mutation", async () => {
    const { parent, repository } = await makeRepository("variable-branch");
    const workflow = {
      worktree: { mode: "named" as const, branch: "{{b}}" },
      vars: { b: "feature/from-var" },
    };
    const substituted = VarSubstitutor.applyToRunStartWorktree(
      workflow,
      false,
      workflow.vars
    ).workflow.worktree;
    assert.ok(substituted && typeof substituted === "object");
    const created = await resolve(
      manager(parent),
      repository,
      (substituted as { branch: string }).branch
    );
    assert.strictEqual(created.branchName, "feature/from-var");

    const branchListBefore = execFileSync(
      "git",
      ["-C", repository, "branch", "--list"],
      { encoding: "utf8" }
    );
    assert.throws(
      () =>
        VarSubstitutor.applyToRunStartWorktree(
          { worktree: { mode: "named", branch: "{{missing}}" } },
          false,
          {}
        ),
      /worktree\.branch.*missing/
    );
    assert.strictEqual(
      execFileSync("git", ["-C", repository, "branch", "--list"], {
        encoding: "utf8",
      }),
      branchListBefore
    );
  });

  test("reports dirty named worktrees and persists provisioning then ready", async () => {
    const { parent, repository } = await makeRepository("dirty");
    const linked = path.join(parent, "dirty-linked");
    execFileSync(
      "git",
      ["-C", repository, "worktree", "add", "-b", "feature/dirty", linked],
      {
        stdio: "ignore",
      }
    );
    await fs.writeFile(path.join(linked, "dirty.txt"), "user change\n");
    const updates: string[] = [];
    const info = await resolve(
      manager(parent, updates),
      repository,
      "feature/dirty"
    );
    assert.strictEqual(info.dirty, true);
    assert.deepStrictEqual(
      updates.map((value) => value.split(":")[0]),
      ["provisioning", "ready"]
    );
    await info.lease.release();
  });

  test("blocks an exclusive target while a native run owns the same worktree", async () => {
    const { parent, repository } = await makeRepository("lease-conflict");
    const linked = path.join(parent, "lease-linked");
    execFileSync(
      "git",
      ["-C", repository, "worktree", "add", "-b", "feature/lease", linked],
      {
        stdio: "ignore",
      }
    );
    const ids = identity();
    const nativeLease = await ExecutionRootLeaseManager.acquire({
      mode: "shared-native",
      stateRoot: repository,
      executionRoot: linked,
      ...ids,
      runner: "vscode",
      instanceId: "native-test",
    });
    try {
      const updates: string[] = [];
      await assert.rejects(
        resolve(manager(parent, updates), repository, "feature/lease"),
        /Execution root is in use/
      );
      // An existing checkout records nothing until its lease is held, so a
      // refused continue leaves the run's previous worktree runtime intact.
      assert.deepStrictEqual(updates, []);
    } finally {
      await nativeLease.release();
    }
  });

  test("remaps monorepo roots and keeps outside state outside the worktree", async () => {
    const { parent, repository } = await makeRepository("mapping");
    const monorepoSubdirectory = path.join(repository, "packages", "app");
    await fs.mkdir(monorepoSubdirectory, { recursive: true });
    const state = path.join(parent, "workspace-state");
    await fs.mkdir(state);
    const ids = identity();
    const updates: string[] = [];
    const info = await new WorktreeManager({
      worktreeRoot: path.join(parent, "worktrees"),
      updateWorktreeRuntime: async () => {
        updates.push("updated");
      },
    }).resolveNamedWorktree({
      sourceCheckoutRoot: repository,
      branchName: "feature/mapping",
      stateRoot: monorepoSubdirectory,
      namedWorkspaceRoots: [{ name: "app", fsPath: monorepoSubdirectory }],
      ...ids,
    });
    assert.strictEqual(
      info.executionWorkspace.executionRoot,
      path.join(info.worktreePath, "packages", "app")
    );
    assert.deepStrictEqual(info.executionWorkspace.workspaceRoots, [
      path.join(info.worktreePath, "packages", "app"),
    ]);
    assert.strictEqual(
      info.executionWorkspace.namedWorkspaceRoots[0]?.fsPath,
      path.join(info.worktreePath, "packages", "app")
    );
    assert.strictEqual(
      await fs
        .stat(
          path.join(
            info.executionWorkspace.executionRoot,
            ".ctrlyoke",
            ".gitignore"
          )
        )
        .then((stat) => stat.isFile()),
      true
    );
    await info.lease.release();

    const outside = await resolve(
      manager(parent),
      repository,
      "feature/outside-state",
      {
        stateRoot: state,
        namedWorkspaceRoots: [{ name: "repository", fsPath: repository }],
      }
    );
    assert.strictEqual(outside.executionWorkspace.stateRoot, state);
    assert.strictEqual(
      outside.executionWorkspace.executionRoot,
      outside.worktreePath
    );
    assert.deepStrictEqual(outside.executionWorkspace.workspaceRoots, [
      outside.worktreePath,
    ]);
    await outside.lease.release();
  });

  test("rejects trust roots that overlap the source checkout", async () => {
    const { parent, repository } = await makeRepository("trust");
    await assert.rejects(
      resolve(manager(parent), repository, "feature/trust", {
        approvedExternalRoots: [repository],
      }),
      /overlaps the source checkout/
    );
    await assert.rejects(
      resolve(manager(parent), repository, "feature/trust-2", {
        additionalRoots: [path.dirname(repository)],
      }),
      /overlaps the source checkout/
    );
  });

  test("runs setup once for a newly created worktree", async () => {
    const { parent, repository } = await makeRepository("setup-once");
    const setup = `node -e "require('fs').writeFileSync('setup-marker.txt', process.env.CTRLYOKE_VAR_MESSAGE)"`;
    const updates: string[] = [];
    const info = await resolve(
      manager(parent, updates),
      repository,
      "feature/setup",
      {
        setup,
        vars: { message: "created" },
      }
    );
    assert.strictEqual(info.setupOutcome, "succeeded");
    assert.strictEqual(
      await fs.readFile(
        path.join(info.worktreePath, "setup-marker.txt"),
        "utf8"
      ),
      "created"
    );
    await info.lease.release();
    assert.deepStrictEqual(
      updates.filter((value) => value.startsWith("provisioning")),
      ["provisioning:false", "provisioning:false", "provisioning:false"]
    );
  });

  test("delegates setup to the injected runner with substituted variables", async () => {
    const { parent, repository } = await makeRepository("setup-runner");
    const runner = new RecordingWorktreeSetupRunner({
      success: true,
      result: "",
      stdout: "",
      stderr: "",
      exitCode: 0,
    });
    const instance = new WorktreeManager({
      worktreeRoot: path.join(parent, "worktrees"),
      worktreeSetupRunner: runner,
    });

    const info = await resolve(instance, repository, "feature/setup-runner", {
      setup: "echo {{message}}",
      vars: { message: "created" },
      setupAttemptIndex: 3,
    });

    assert.strictEqual(runner.calls.length, 1);
    assert.deepStrictEqual(runner.calls[0], {
      executionRoot: info.worktreePath,
      command: "echo created",
      vars: { message: "created" },
      timeoutMs: runner.calls[0]!.timeoutMs,
      attemptIndex: 3,
    });
    assert.ok(runner.calls[0]!.timeoutMs > 0);
    await info.lease.release();
  });

  test("leaves unresolved setup variables literal and reports an advisory", async () => {
    const { parent, repository } = await makeRepository(
      "setup-unresolved-variable"
    );
    const runner = new RecordingWorktreeSetupRunner({
      success: true,
      result: "",
      stdout: "",
      stderr: "",
      exitCode: 0,
    });
    const unresolved: string[][] = [];
    const instance = new WorktreeManager({
      worktreeRoot: path.join(parent, "worktrees"),
      worktreeSetupRunner: runner,
    });

    const info = await resolve(
      instance,
      repository,
      "feature/setup-unresolved-variable",
      {
        setup: "echo {{unknown}}",
        vars: { known: "value" },
        reportUnresolvedVariables: (placeholders) =>
          unresolved.push([...placeholders]),
      }
    );

    assert.deepStrictEqual(unresolved, [["{{unknown}}"]]);
    assert.strictEqual(runner.calls[0]!.command, "echo {{unknown}}");
    await info.lease.release();
  });

  test("reports unresolved setup variables when workflow vars are absent", async () => {
    const { parent, repository } = await makeRepository(
      "setup-unresolved-variable-without-vars"
    );
    const runner = new RecordingWorktreeSetupRunner({
      success: true,
      result: "",
      stdout: "",
      stderr: "",
      exitCode: 0,
    });
    const unresolved: string[][] = [];
    const instance = new WorktreeManager({
      worktreeRoot: path.join(parent, "worktrees"),
      worktreeSetupRunner: runner,
    });

    const info = await resolve(instance, repository, "feature/setup-no-vars", {
      setup: "echo {{unknown}}",
      reportUnresolvedVariables: (placeholders) =>
        unresolved.push([...placeholders]),
    });

    assert.deepStrictEqual(unresolved, [["{{unknown}}"]]);
    assert.strictEqual(runner.calls[0]!.command, "echo {{unknown}}");
    await info.lease.release();
  });

  test("reports unresolved setup variables inside fenced text", async () => {
    const { parent, repository } = await makeRepository(
      "setup-fenced-unresolved-variable"
    );
    const runner = new RecordingWorktreeSetupRunner({
      success: true,
      result: "",
      stdout: "",
      stderr: "",
      exitCode: 0,
    });
    const unresolved: string[][] = [];
    const instance = new WorktreeManager({
      worktreeRoot: path.join(parent, "worktrees"),
      worktreeSetupRunner: runner,
    });
    const info = await resolve(
      instance,
      repository,
      "feature/setup-fenced-unresolved",
      {
        setup: "cat <<'MD'\n```\n{{unknown}}\n```\nMD",
        reportUnresolvedVariables: (placeholders) =>
          unresolved.push([...placeholders]),
      }
    );
    assert.deepStrictEqual(unresolved, [["{{unknown}}"]]);
    assert.match(runner.calls[0]!.command, /\{\{unknown\}\}/);
    await info.lease.release();
  });

  test("persists failed setup durably, leaves the directory, and throws", async () => {
    const { parent, repository } = await makeRepository("setup-failed");
    const updates: string[] = [];
    const instance = manager(parent, updates);
    const setup = `node -e "process.exit(7)"`;
    await assert.rejects(
      resolve(instance, repository, "feature/setup-failed", {
        setup,
      }),
      (error: unknown) => error instanceof WorktreeSetupError
    );
    const worktrees = await fs.readdir(path.join(parent, "worktrees"));
    assert.strictEqual(worktrees.length, 1);
    assert.ok(updates.some((value) => value.startsWith("blocked")));
    const worktree = (await listWorktrees(repository)).find(
      (entry) => entry.branchName === "feature/setup-failed"
    );
    assert.ok(worktree);
    const commonDirectory = path.resolve(
      repository,
      execFileSync("git", ["-C", repository, "rev-parse", "--git-common-dir"], {
        encoding: "utf8",
      }).trim()
    );
    const [setupRecordFile] = await fs.readdir(
      path.join(commonDirectory, "ctrlyoke", "named-worktrees")
    );
    const record = JSON.parse(
      await fs.readFile(
        path.join(
          commonDirectory,
          "ctrlyoke",
          "named-worktrees",
          setupRecordFile!
        ),
        "utf8"
      )
    ) as { setupOutcome: string; worktreePath: string };
    assert.strictEqual(record.worktreePath, worktree!.worktreePath);
    assert.strictEqual(record?.setupOutcome, "failed");
  });

  test("runs concurrent managed setup outside the mutation lock", async () => {
    const { parent, repository } = await makeRepository(
      "managed-concurrent-setup"
    );
    let releaseFirstSetup!: () => void;
    let markFirstSetupStarted!: () => void;
    const firstSetupStarted = new Promise<void>(
      (resolve) => (markFirstSetupStarted = resolve)
    );
    const firstSetupGate = new Promise<void>(
      (resolve) => (releaseFirstSetup = resolve)
    );
    let firstSetupFinished = false;
    let setupCalls = 0;
    const runner: WorktreeSetupRunner = {
      async run() {
        setupCalls += 1;
        if (setupCalls === 1) {
          markFirstSetupStarted();
          await firstSetupGate;
          firstSetupFinished = true;
        }
        return {
          success: true,
          result: "",
          stdout: "",
          stderr: "",
          exitCode: 0,
        };
      },
    };
    const instance = new WorktreeManager({
      worktreeRoot: path.join(parent, "worktrees"),
      worktreeSetupRunner: runner,
    });

    const firstCreation = ensureManaged(instance, repository, {
      setup: "npm ci",
      runRef: "run-concurrent-1" as RunRef,
    });
    try {
      await firstSetupStarted;
      const secondInfo = await ensureManaged(instance, repository, {
        setup: "npm ci",
        runRef: "run-concurrent-2" as RunRef,
      });
      assert.strictEqual(firstSetupFinished, false);
      assert.strictEqual(secondInfo.setupOutcome, "succeeded");
      assert.strictEqual(
        (
          await instance.readManagedWorktreeRecord(
            repository,
            secondInfo.branchName
          )
        )?.lifecycleState,
        "ready"
      );
      assert.strictEqual(
        (await ExecutionRootLeaseManager.inspectLeases(secondInfo.worktreePath))
          .length,
        1
      );
      releaseFirstSetup();
      const firstInfo = await firstCreation;
      assert.strictEqual(firstInfo.setupOutcome, "succeeded");
      assert.strictEqual(
        (
          await instance.readManagedWorktreeRecord(
            repository,
            firstInfo.branchName
          )
        )?.lifecycleState,
        "ready"
      );
      assert.strictEqual(
        (await ExecutionRootLeaseManager.inspectLeases(firstInfo.worktreePath))
          .length,
        1
      );
      await Promise.all([
        firstInfo.lease.release(),
        secondInfo.lease.release(),
      ]);
    } finally {
      releaseFirstSetup();
      await firstCreation.catch(() => {});
    }
  });

  test("releases a managed lease after setup failure", async () => {
    const { parent, repository } = await makeRepository(
      "managed-setup-failure-lease"
    );
    const instance = manager(parent);
    await assert.rejects(
      ensureManaged(instance, repository, {
        setup: `node -e "process.exit(7)"`,
      }),
      (error: unknown) => error instanceof WorktreeSetupError
    );
    const worktree = (await listWorktrees(repository)).find((entry) =>
      entry.branchName?.includes("managed-test-workflow")
    );
    assert.ok(worktree);
    assert.strictEqual(
      (await ExecutionRootLeaseManager.inspectLeases(worktree!.worktreePath))
        .length,
      0
    );
    const record = await instance.readManagedWorktreeRecord(
      repository,
      worktree!.branchName!
    );
    assert.strictEqual(record?.lifecycleState, "blocked");
    assert.strictEqual(record?.setupOutcome, WORKTREE_SETUP_OUTCOMES.FAILED);
  });

  test("records contended setup failure, releases its lease, and retries setup", async () => {
    const { parent, repository } = await makeRepository(
      "managed-contended-setup-failure"
    );
    const commonDirectory = path.resolve(
      repository,
      execFileSync("git", ["-C", repository, "rev-parse", "--git-common-dir"], {
        encoding: "utf8",
      }).trim()
    );
    const mutationLock = path.join(
      commonDirectory,
      "ctrlyoke-worktree-mutation.lock"
    );
    let setupCalls = 0;
    const runner: WorktreeSetupRunner = {
      async run() {
        setupCalls += 1;
        if (setupCalls === 1) {
          await fs.writeFile(mutationLock, "held by another process");
          setTimeout(() => void fs.rm(mutationLock, { force: true }), 150);
          return {
            success: false,
            result: "setup failed",
            error: "original setup failure",
            stdout: "",
            stderr: "original setup failure",
            exitCode: 1,
          };
        }
        return {
          success: true,
          result: "",
          stdout: "",
          stderr: "",
          exitCode: 0,
        };
      },
    };
    const instance = new WorktreeManager({
      worktreeRoot: path.join(parent, "worktrees"),
      worktreeSetupRunner: runner,
    });
    const options = { setup: "npm ci" };

    await assert.rejects(
      ensureManaged(instance, repository, options),
      (error: unknown) => {
        assert.ok(error instanceof WorktreeSetupError);
        assert.match(error.message, /original setup failure/);
        return true;
      }
    );
    const worktree = (await listWorktrees(repository)).find((entry) =>
      entry.branchName?.includes("managed-test-workflow")
    );
    assert.ok(worktree);
    assert.deepStrictEqual(
      await ExecutionRootLeaseManager.inspectLeases(worktree!.worktreePath),
      []
    );
    const failedRecord = await instance.readManagedWorktreeRecord(
      repository,
      worktree!.branchName!
    );
    assert.strictEqual(failedRecord?.lifecycleState, "blocked");
    assert.strictEqual(
      failedRecord?.setupOutcome,
      WORKTREE_SETUP_OUTCOMES.FAILED
    );

    const retry = await ensureManaged(instance, repository, options);
    assert.strictEqual(setupCalls, 2);
    assert.strictEqual(retry.setupOutcome, "succeeded");
    await retry.lease.release();
  });

  // A user who sets spec-driven-loop's `lane` preset to `setup: ""` (a blank
  // laneSetup falls back to its default) means "no setup", not a failure.
  test("treats a blank managed setup command as no setup", async () => {
    const { parent, repository } = await makeRepository("managed-blank-setup");
    const runner = new RecordingWorktreeSetupRunner({
      success: true,
      result: "",
      stdout: "",
      stderr: "",
      exitCode: 0,
    });
    const instance = new WorktreeManager({
      worktreeRoot: path.join(parent, "worktrees"),
      worktreeSetupRunner: runner,
    });

    const info = await ensureManaged(instance, repository, { setup: "" });
    try {
      assert.deepStrictEqual(runner.calls, []);
      assert.strictEqual(info.setupOutcome, undefined);
      assert.strictEqual(
        (await instance.readManagedWorktreeRecord(repository, info.branchName))
          ?.lifecycleState,
        "ready"
      );
    } finally {
      await info.lease.release();
    }
  });

  test("releases the managed lease when final runtime persistence fails", async () => {
    const { parent, repository } = await makeRepository(
      "managed-final-runtime-write-failure"
    );
    const instance = new WorktreeManager({
      worktreeRoot: path.join(parent, "worktrees"),
      worktreeSetupRunner: new RecordingWorktreeSetupRunner({
        success: true,
        result: "",
        stdout: "",
        stderr: "",
        exitCode: 0,
      }),
      updateWorktreeRuntime: async (patch) => {
        if (patch.lifecycleState === WORKTREE_LIFECYCLE_STATES.READY) {
          throw new Error("runtime persistence failed");
        }
      },
    });

    await assert.rejects(
      ensureManaged(instance, repository, { setup: "npm ci" }),
      /runtime persistence failed/
    );
    const worktree = (await listWorktrees(repository)).find((entry) =>
      entry.branchName?.includes("managed-test-workflow")
    );
    assert.ok(worktree);
    assert.deepStrictEqual(
      await ExecutionRootLeaseManager.inspectLeases(worktree!.worktreePath),
      []
    );
  });

  test("summarizes setup errors instead of duplicating the raw output", async () => {
    const { parent, repository } = await makeRepository("setup-error-summary");
    const rawError = `\u001b[31mfirst line\u001b[0m\r\nsecond line ${"details ".repeat(40)}`;
    const runner = new RecordingWorktreeSetupRunner({
      success: false,
      result: "",
      error: rawError,
      stdout: "",
      stderr: rawError,
      exitCode: 1,
    });
    const instance = new WorktreeManager({
      worktreeRoot: path.join(parent, "worktrees"),
      worktreeSetupRunner: runner,
    });

    await assert.rejects(
      resolve(instance, repository, "feature/setup-error-summary", {
        setup: "npm ci",
      }),
      (error: unknown) => {
        assert.ok(error instanceof WorktreeSetupError);
        const setupError = error as WorktreeSetupError;
        assert.strictEqual(
          setupError.message,
          `Worktree setup failed in ${setupError.worktreePath}: ${summarizeStatusError(rawError)}`
        );
        return true;
      }
    );
  });

  test("re-runs failed setup on the next resolve", async () => {
    const { parent, repository } = await makeRepository("setup-retry");
    const instance = manager(parent);
    await assert.rejects(
      resolve(instance, repository, "feature/retry", {
        setup: `node -e "process.exit(7)"`,
      }),
      /Worktree setup failed/
    );
    const setup = `node -e "require('fs').writeFileSync('retry-marker.txt', 'ok')"`;
    const retried = await resolve(instance, repository, "feature/retry", {
      setup,
    });
    assert.strictEqual(retried.setupOutcome, "succeeded");
    assert.strictEqual(
      await fs.readFile(
        path.join(retried.worktreePath, "retry-marker.txt"),
        "utf8"
      ),
      "ok"
    );
    await retried.lease.release();
  });

  test("re-runs a succeeded setup at the start of a new run", async () => {
    const { parent, repository } = await makeRepository("setup-new-run");
    const instance = manager(parent);
    const first = await resolve(instance, repository, "feature/new-run", {
      setup: `node -e "require('fs').writeFileSync('setup-marker.txt', 'first')"`,
    });
    await first.lease.release();

    const second = await resolve(instance, repository, "feature/new-run", {
      runRef: "run-2" as RunRef,
      setup: `node -e "require('fs').writeFileSync('setup-marker.txt', 'second')"`,
    });
    assert.strictEqual(second.origin, "discovered");
    assert.strictEqual(second.setupOutcome, "succeeded");
    assert.strictEqual(
      await fs.readFile(
        path.join(second.worktreePath, "setup-marker.txt"),
        "utf8"
      ),
      "second"
    );
    await second.lease.release();
  });

  test("does not re-run a succeeded setup when the same run resumes", async () => {
    const { parent, repository } = await makeRepository("setup-succeeded");
    const instance = manager(parent);
    const first = await resolve(instance, repository, "feature/succeeded", {
      setup: `node -e "require('fs').writeFileSync('setup-marker.txt', 'first')"`,
    });
    await first.lease.release();

    const second = await resolve(instance, repository, "feature/succeeded", {
      setup: `node -e "process.exit(13)"`,
    });
    assert.strictEqual(second.setupOutcome, "succeeded");
    assert.strictEqual(
      await fs.readFile(
        path.join(second.worktreePath, "setup-marker.txt"),
        "utf8"
      ),
      "first"
    );
    await second.lease.release();
  });

  test("re-runs setup when a removed named checkout is recreated", async () => {
    const { parent, repository } = await makeRepository("setup-recreated");
    const instance = manager(parent);
    const first = await resolve(instance, repository, "feature/recreated", {
      setup: `node -e "require('fs').writeFileSync('setup-marker.txt', 'first')"`,
    });
    await first.lease.release();

    // Named worktree paths are derived deterministically from the branch, so
    // the recreated checkout reuses the succeeded record's key.
    execFileSync("git", [
      "-C",
      repository,
      "worktree",
      "remove",
      "--force",
      first.worktreePath,
    ]);

    const recreated = await resolve(instance, repository, "feature/recreated", {
      setup: `node -e "require('fs').writeFileSync('setup-marker.txt', 'second')"`,
    });
    assert.strictEqual(recreated.worktreePath, first.worktreePath);
    assert.strictEqual(recreated.setupOutcome, "succeeded");
    assert.strictEqual(
      await fs.readFile(
        path.join(recreated.worktreePath, "setup-marker.txt"),
        "utf8"
      ),
      "second"
    );
    await recreated.lease.release();
  });

  test("re-runs setup after a crash-shaped running record", async () => {
    const { parent, repository } = await makeRepository("setup-running");
    const instance = manager(parent);
    await assert.rejects(
      resolve(instance, repository, "feature/running", {
        setup: `node -e "process.exit(7)"`,
      }),
      /Worktree setup failed/
    );
    const worktree = (await listWorktrees(repository)).find(
      (entry) => entry.branchName === "feature/running"
    );
    assert.ok(worktree);
    const commonDirectory = path.resolve(
      repository,
      execFileSync("git", ["-C", repository, "rev-parse", "--git-common-dir"], {
        encoding: "utf8",
      }).trim()
    );
    const recordDirectory = path.join(
      commonDirectory,
      "ctrlyoke",
      "named-worktrees"
    );
    const [recordFile] = await fs.readdir(recordDirectory);
    const recordPath = path.join(recordDirectory, recordFile);
    const record = JSON.parse(await fs.readFile(recordPath, "utf8")) as {
      setupOutcome: string;
      updatedAt: number;
    };
    await fs.writeFile(
      recordPath,
      JSON.stringify({
        ...record,
        setupOutcome: "running",
        updatedAt: Date.now(),
      })
    );

    const resolved = await resolve(instance, repository, "feature/running", {
      setup: `node -e "require('fs').writeFileSync('running-marker.txt', 'ok')"`,
    });
    assert.strictEqual(resolved.setupOutcome, "succeeded");
    assert.strictEqual(
      await fs.readFile(
        path.join(resolved.worktreePath, "running-marker.txt"),
        "utf8"
      ),
      "ok"
    );
    await resolved.lease.release();
  });

  test("does not rewrite a newer named worktree setup record", async () => {
    const { parent, repository } = await makeRepository("setup-newer-schema");
    const instance = manager(parent);
    const resolved = await resolve(
      instance,
      repository,
      "feature/newer-setup",
      {
        setup: `node -e "require('fs').writeFileSync('setup-marker.txt', 'ok')"`,
      }
    );
    await resolved.lease.release();
    const commonDirectory = path.resolve(
      repository,
      execFileSync("git", ["-C", repository, "rev-parse", "--git-common-dir"], {
        encoding: "utf8",
      }).trim()
    );
    const recordDirectory = path.join(
      commonDirectory,
      "ctrlyoke",
      "named-worktrees"
    );
    const [recordFile] = await fs.readdir(recordDirectory);
    const recordPath = path.join(recordDirectory, recordFile);
    const original = JSON.parse(await fs.readFile(recordPath, "utf8"));
    const newer = { ...original, schemaVersion: 2 };
    const serialized = JSON.stringify(newer, null, 2);
    await fs.writeFile(recordPath, serialized);

    await assert.rejects(
      resolve(instance, repository, "feature/newer-setup", {
        setup: `node -e "require('fs').writeFileSync('setup-marker.txt', 'changed')"`,
      }),
      /newer version of ctrlyoke/
    );
    assert.strictEqual(await fs.readFile(recordPath, "utf8"), serialized);
    assert.strictEqual(
      await fs.readFile(
        path.join(resolved.worktreePath, "setup-marker.txt"),
        "utf8"
      ),
      "ok"
    );
  });

  test("creates an atomic ownership record and re-enters idempotently", async () => {
    const { parent, repository } = await makeRepository("managed-create");
    const instance = manager(parent);
    const first = await ensureManaged(instance, repository);
    const record = await instance.readManagedWorktreeRecord(
      repository,
      first.branchName
    );
    assert.ok(record);
    assert.strictEqual(record?.schemaVersion, 1);
    assert.strictEqual(record?.baseCommit, first.baseCommit);
    assert.strictEqual(record?.lastVerifiedBranchTip, first.baseCommit);
    assert.strictEqual(record?.directoryState, "present");
    assert.strictEqual(record?.branchState, "present");
    assert.ok(record?.worktreePath.endsWith(path.basename(first.worktreePath)));
    await first.lease.release();

    const second = await ensureManaged(instance, repository);
    assert.strictEqual(second.branchName, first.branchName);
    assert.strictEqual(second.worktreePath, first.worktreePath);
    assert.strictEqual(second.origin, "recovered");
    await second.lease.release();
  });

  test("activation discovery reports live leases and prunable entries without pruning", async () => {
    const { parent, repository } = await makeRepository("activation-discovery");
    const instance = manager(parent);
    const managed = await ensureManaged(instance, repository);

    const userWorktreePath = path.join(parent, "user-prunable");
    execFileSync(
      "git",
      [
        "-C",
        repository,
        "worktree",
        "add",
        "-b",
        "user/prunable",
        userWorktreePath,
      ],
      { stdio: "ignore" }
    );
    await fs.rm(userWorktreePath, { recursive: true, force: true });

    const before = execFileSync(
      "git",
      ["-C", repository, "worktree", "list", "--porcelain", "-z"],
      { encoding: "utf8" }
    );
    const report = await instance.discoverActivationState({
      sourceCheckoutRoot: repository,
    });
    const managedEntry = report.worktrees.find(
      (entry) => entry.branchName === managed.branchName
    );
    const prunableEntry = report.worktrees.find(
      (entry) => entry.branchName === "user/prunable"
    );

    assert.strictEqual(managedEntry?.inUse, true);
    assert.strictEqual(
      managedEntry?.leaseOwners[0]?.lease.workflowKey,
      identity().workflowKey
    );
    assert.strictEqual(
      managedEntry?.leaseOwners[0]?.lease.runRef,
      identity().runRef
    );
    assert.strictEqual(prunableEntry?.stale, true);
    const after = execFileSync(
      "git",
      ["-C", repository, "worktree", "list", "--porcelain", "-z"],
      { encoding: "utf8" }
    );
    assert.strictEqual(
      after,
      before,
      "read-only discovery must not prune Git entries"
    );

    await managed.lease.release();
  });

  test("activation discovery surfaces ownership when opened inside a managed worktree", async () => {
    const { parent, repository } = await makeRepository(
      "activation-current-worktree"
    );
    const managed = await ensureManaged(manager(parent), repository);

    const report = await manager(parent).discoverActivationState({
      sourceCheckoutRoot: managed.worktreePath,
    });

    assert.deepStrictEqual(report.currentManagedWorktree, {
      branchName: managed.branchName,
      worktreePath: managed.worktreePath,
      sourceCheckoutRoot: repository,
    });
    await managed.lease.release();
  });

  test("seeds .ctrlyoke/.gitignore in a newly created managed worktree", async () => {
    const { parent, repository } = await makeRepository("managed-gitignore");
    const info = await ensureManaged(manager(parent), repository);

    assert.strictEqual(
      await fs
        .stat(path.join(info.worktreePath, ".ctrlyoke", ".gitignore"))
        .then((stat) => stat.isFile()),
      true
    );
    await info.lease.release();
  });

  test("seeds .ctrlyoke/.gitignore at a nested managed execution root", async () => {
    const { parent, repository } = await makeRepository(
      "managed-nested-gitignore"
    );
    const stateRoot = path.join(repository, "packages", "app");
    await fs.mkdir(stateRoot, { recursive: true });
    const info = await ensureManaged(manager(parent), repository, {
      stateRoot,
      namedWorkspaceRoots: [{ name: "app", fsPath: stateRoot }],
    });

    assert.strictEqual(
      await fs
        .stat(
          path.join(
            info.executionWorkspace.executionRoot,
            ".ctrlyoke",
            ".gitignore"
          )
        )
        .then((stat) => stat.isFile()),
      true
    );
    await info.lease.release();
  });

  test("runs setup before returning a newly created managed worktree", async () => {
    const { parent, repository } = await makeRepository("managed-setup");
    const setup = `node -e "require('fs').writeFileSync('managed-setup-marker.txt', 'created')"`;
    const info = await ensureManaged(manager(parent), repository, { setup });

    assert.strictEqual(info.setupOutcome, "succeeded");
    assert.strictEqual(
      await fs.readFile(
        path.join(info.worktreePath, "managed-setup-marker.txt"),
        "utf8"
      ),
      "created"
    );
    await info.lease.release();
  });

  test("reruns setup when a managed append recreates a removed directory", async () => {
    const { parent, repository } = await makeRepository(
      "managed-setup-recreate"
    );
    const instance = manager(parent);
    const setup = `node -e "require('fs').appendFileSync('managed-setup-marker.txt', 'setup\\n')"`;

    const first = await ensureManaged(instance, repository, { setup });
    await instance.completeManagedRun(first);
    const recordAfterRemoval = await instance.readManagedWorktreeRecord(
      repository,
      first.branchName
    );
    assert.strictEqual(recordAfterRemoval?.directoryState, "removed");

    const append = await ensureManaged(instance, repository, { setup });
    assert.strictEqual(append.origin, "recovered");
    assert.strictEqual(append.setupOutcome, "succeeded");
    assert.strictEqual(
      (
        await fs.readFile(
          path.join(append.worktreePath, "managed-setup-marker.txt"),
          "utf8"
        )
      ).replaceAll("\r\n", "\n"),
      "setup\nsetup\n"
    );
    await append.lease.release();
  });

  test("does not rerun setup when a managed append keeps its directory", async () => {
    const { parent, repository } = await makeRepository("managed-setup-keep");
    const instance = manager(parent);
    const setup = `node -e "require('fs').appendFileSync('managed-setup-marker.txt', 'setup\\n')"`;

    const first = await ensureManaged(instance, repository, { setup });
    await instance.completeManagedRun(first, { keep: true });

    const append = await ensureManaged(instance, repository, { setup });
    assert.strictEqual(append.origin, "recovered");
    assert.strictEqual(append.setupOutcome, undefined);
    assert.strictEqual(
      await fs.readFile(
        path.join(append.worktreePath, "managed-setup-marker.txt"),
        "utf8"
      ),
      "setup\n"
    );
    await append.lease.release();
  });

  test("persists failed setup and throws when a managed append recreate fails", async () => {
    const { parent, repository } = await makeRepository(
      "managed-setup-recreate-failed"
    );
    const runtimePatches: Array<{
      lifecycleState?: string;
      setupOutcome?: string;
    }> = [];
    const instance = new WorktreeManager({
      worktreeRoot: path.join(parent, "worktrees"),
      updateWorktreeRuntime: async (patch) => {
        runtimePatches.push(patch);
      },
    });

    const first = await ensureManaged(instance, repository, {
      setup: `node -e "require('fs').writeFileSync('managed-setup-marker.txt', 'setup')"`,
    });
    await instance.completeManagedRun(first);

    await assert.rejects(
      ensureManaged(instance, repository, {
        setup: `node -e "process.exit(7)"`,
      }),
      (error: unknown) => {
        assert.ok(error instanceof WorktreeSetupError);
        return true;
      }
    );
    assert.ok(
      runtimePatches.some(
        (patch) =>
          patch.lifecycleState === "blocked" &&
          patch.setupOutcome === WORKTREE_SETUP_OUTCOMES.FAILED
      )
    );
  });

  test("reclaims a blocked managed setup attempt on the next managed run", async () => {
    const { parent, repository } = await makeRepository(
      "managed-setup-reclaim"
    );
    const instance = manager(parent);
    await assert.rejects(
      ensureManaged(instance, repository, {
        runRef: "run-1" as RunRef,
        setup: `node -e "process.exit(7)"`,
      }),
      /Worktree setup failed/
    );

    const blocked = (await listWorktrees(repository)).find(
      (entry) => entry.worktreePath !== repository
    );
    assert.ok(blocked?.branchName);

    const retried = await ensureManaged(instance, repository, {
      runRef: "run-2" as RunRef,
      setup: `node -e "require('fs').writeFileSync('retry-marker.txt', 'ok')"`,
    });
    assert.strictEqual(
      (await listWorktrees(repository)).some(
        (entry) => entry.branchName === blocked!.branchName
      ),
      false
    );
    assert.strictEqual(
      localBranchExists(repository, blocked!.branchName!),
      false
    );
    assert.strictEqual(
      await instance.readManagedWorktreeRecord(
        repository,
        blocked!.branchName!
      ),
      undefined
    );
    await retried.lease.release();
  });

  test("leaves a blocked managed attempt alone while its worktree has a live lease", async () => {
    const { parent, repository } = await makeRepository(
      "managed-setup-reclaim-lease"
    );
    const instance = manager(parent);
    await assert.rejects(
      ensureManaged(instance, repository, {
        runRef: "run-1" as RunRef,
        setup: `node -e "process.exit(7)"`,
      }),
      /Worktree setup failed/
    );
    const blocked = (await listWorktrees(repository)).find(
      (entry) => entry.worktreePath !== repository
    );
    assert.ok(blocked?.branchName);
    const liveLease = await ExecutionRootLeaseManager.acquire({
      mode: "exclusive-worktree",
      stateRoot: repository,
      executionRoot: blocked!.worktreePath,
      workflowKey: "live-blocked" as WorkflowKey,
      runRef: "run-live" as RunRef,
      runner: "vscode",
      instanceId: "live-blocked-instance",
    });
    try {
      const retried = await ensureManaged(instance, repository, {
        runRef: "run-2" as RunRef,
      });
      assert.strictEqual(
        (await listWorktrees(repository)).some(
          (entry) => entry.branchName === blocked!.branchName
        ),
        true
      );
      assert.strictEqual(
        localBranchExists(repository, blocked!.branchName!),
        true
      );
      assert.ok(
        await instance.readManagedWorktreeRecord(
          repository,
          blocked!.branchName!
        )
      );
      await retried.lease.release();
    } finally {
      await liveLease.release();
    }
  });

  test("does not accumulate ownership records across repeated failed managed attempts", async () => {
    const { parent, repository } = await makeRepository(
      "managed-setup-reclaim-repeat"
    );
    const instance = manager(parent);
    for (const runNumber of [1, 2, 3]) {
      await assert.rejects(
        ensureManaged(instance, repository, {
          runRef: `run-${runNumber}` as RunRef,
          setup: `node -e "process.exit(7)"`,
        }),
        /Worktree setup failed/
      );
      assert.strictEqual((await managedRecordFiles(repository)).length, 1);
    }
  });

  test("ensureManagedWorktree reattaches missing managed directories", async () => {
    for (const scenario of ["no-changes", "landed", "orphaned"] as const) {
      const { parent, repository } = await makeRepository(
        `managed-recovery-${scenario}`
      );
      const instance = manager(parent);
      const initial = await ensureManaged(instance, repository);
      if (scenario !== "no-changes") {
        const fileName = `${scenario}.txt`;
        await fs.writeFile(
          path.join(initial.worktreePath, fileName),
          `${scenario}\n`
        );
        execFileSync("git", ["-C", initial.worktreePath, "add", fileName]);
        execFileSync(
          "git",
          ["-C", initial.worktreePath, "commit", "-m", scenario],
          { stdio: "ignore" }
        );
      }
      await initial.lease.release();
      execFileSync(
        "git",
        [
          "-C",
          repository,
          "worktree",
          "remove",
          "--force",
          "--",
          initial.worktreePath,
        ],
        { stdio: "ignore" }
      );

      const recovered = await ensureManaged(instance, repository);
      assert.strictEqual(recovered.origin, "recovered");
      assert.strictEqual(recovered.worktreePath, initial.worktreePath);
      assert.ok(await fs.stat(recovered.worktreePath));
      await recovered.lease.release();
    }
  });

  test("removes only runtime leftovers before recreating an unregistered managed worktree", async () => {
    const { parent, repository } = await makeRepository(
      "managed-runtime-leftovers"
    );
    const instance = manager(parent);
    const initial = await ensureManaged(instance, repository);
    await initial.lease.release();
    execFileSync(
      "git",
      [
        "-C",
        repository,
        "worktree",
        "remove",
        "--force",
        "--",
        initial.worktreePath,
      ],
      { stdio: "ignore" }
    );
    await fs.mkdir(path.join(initial.worktreePath, ".ctrlyoke", "temp"), {
      recursive: true,
    });
    await fs.mkdir(path.join(initial.worktreePath, ".ctrlyoke", "dev"), {
      recursive: true,
    });
    await fs.mkdir(path.join(initial.worktreePath, ".ctrlyoke", "logs"), {
      recursive: true,
    });
    await fs.mkdir(path.join(initial.worktreePath, ".vscode-test"), {
      recursive: true,
    });
    await fs.writeFile(
      path.join(initial.worktreePath, ".ctrlyoke", "temp", "mcp-config.json"),
      "{}"
    );
    await fs.writeFile(
      path.join(
        initial.worktreePath,
        ".vscode-test",
        "ctrlyoke-test-timings.json"
      ),
      "{}"
    );

    const recreated = await ensureManaged(instance, repository);
    assert.strictEqual(recreated.worktreePath, initial.worktreePath);
    assert.ok(await fs.stat(recreated.worktreePath));
    await recreated.lease.release();
  });

  test("classifyManagedPath treats a directory removed between lstat and readdir as free", async () => {
    const { parent, repository } = await makeRepository(
      "managed-path-vanishes-before-readdir"
    );
    const racingPath = path.join(parent, "vanishing-dir");
    await fs.mkdir(racingPath, { recursive: true });
    await fs.writeFile(path.join(racingPath, "note.txt"), "gone soon\n");

    class RacingWorktreeManager extends WorktreeManager {
      protected override async listManagedWorktrees(
        repositoryRoot: string
      ): Promise<GitWorktreeEntry[]> {
        await fs.rm(racingPath, { recursive: true, force: true });
        return super.listManagedWorktrees(repositoryRoot);
      }
    }

    const instance = new RacingWorktreeManager({
      worktreeRoot: path.join(parent, "worktrees"),
      updateWorktreeRuntime: async () => {},
    });
    const verdict = await instance.classifyManagedPath(repository, racingPath);
    assert.strictEqual(verdict.kind, MANAGED_PATH_VERDICTS.FREE);
  });

  test("classifyManagedPath treats a spawn ENOENT from listGitWorktrees as free", async () => {
    const { parent, repository } = await makeRepository(
      "managed-path-git-enoent"
    );
    const existingDir = path.join(parent, "occupied-dir");
    await fs.mkdir(existingDir, { recursive: true });

    class SpawnEnoentWorktreeManager extends WorktreeManager {
      protected override async listManagedWorktrees(): Promise<
        GitWorktreeEntry[]
      > {
        const error: NodeJS.ErrnoException = new Error("spawn git ENOENT");
        error.code = "ENOENT";
        throw error;
      }
    }

    const instance = new SpawnEnoentWorktreeManager({
      worktreeRoot: path.join(parent, "worktrees"),
      updateWorktreeRuntime: async () => {},
    });
    const verdict = await instance.classifyManagedPath(repository, existingDir);
    assert.strictEqual(verdict.kind, MANAGED_PATH_VERDICTS.FREE);
  });

  test("ensureManagedWorktree tolerates ENOENT when leftover cleanup races a removal", async () => {
    const { parent, repository } = await makeRepository(
      "managed-leftover-rmdir-enoent"
    );
    const baseInstance = manager(parent);
    const initial = await ensureManaged(baseInstance, repository);
    await initial.lease.release();
    execFileSync(
      "git",
      [
        "-C",
        repository,
        "worktree",
        "remove",
        "--force",
        "--",
        initial.worktreePath,
      ],
      { stdio: "ignore" }
    );
    await fs.mkdir(path.join(initial.worktreePath, ".ctrlyoke", "temp"), {
      recursive: true,
    });
    await fs.writeFile(
      path.join(initial.worktreePath, ".ctrlyoke", "temp", "mcp.json"),
      "{}"
    );

    class VanishingLeftoverManager extends WorktreeManager {
      public override async classifyManagedPath(
        repositoryRoot: string,
        worktreePath: string
      ): Promise<ManagedPathVerdict> {
        const verdict = await super.classifyManagedPath(
          repositoryRoot,
          worktreePath
        );
        if (verdict.kind === MANAGED_PATH_VERDICTS.RUNTIME_LEFTOVERS) {
          // Simulate another process finishing directory removal before rmdir.
          await fs.rm(worktreePath, { recursive: true, force: true });
        }
        return verdict;
      }
    }

    const racingInstance = new VanishingLeftoverManager({
      worktreeRoot: path.join(parent, "worktrees"),
      updateWorktreeRuntime: async () => {},
    });
    const recreated = await ensureManaged(racingInstance, repository);
    assert.strictEqual(recreated.worktreePath, initial.worktreePath);
    assert.ok(await fs.stat(recreated.worktreePath));
    await recreated.lease.release();
  });

  test("reports user entries in an unregistered managed path and leaves it intact", async () => {
    const { parent, repository } = await makeRepository(
      "managed-user-directory-collision"
    );
    const instance = manager(parent);
    const initial = await ensureManaged(instance, repository);
    await initial.lease.release();
    execFileSync(
      "git",
      [
        "-C",
        repository,
        "worktree",
        "remove",
        "--force",
        "--",
        initial.worktreePath,
      ],
      { stdio: "ignore" }
    );
    await fs.mkdir(path.join(initial.worktreePath, ".ctrlyoke", "temp"), {
      recursive: true,
    });
    await fs.writeFile(
      path.join(initial.worktreePath, ".ctrlyoke", "temp", "leftover.json"),
      "{}"
    );
    await fs.writeFile(
      path.join(initial.worktreePath, "user-data.txt"),
      "keep\n"
    );

    await assert.rejects(
      ensureManaged(instance, repository),
      (error: Error) => {
        assert.match(error.message, /^Managed worktree path collision:/);
        assert.match(
          error.message,
          /Top-level entries: \.ctrlyoke, user-data\.txt/
        );
        assert.match(error.message, /Remove the directory and continue again/);
        return true;
      }
    );
    assert.strictEqual(
      await fs.readFile(
        path.join(initial.worktreePath, "user-data.txt"),
        "utf8"
      ),
      "keep\n"
    );
  });

  test("treats a .ctrlyoke file at an unregistered managed path as user content", async () => {
    const { parent, repository } = await makeRepository(
      "managed-ctrlyoke-file-collision"
    );
    const instance = manager(parent);
    const initial = await ensureManaged(instance, repository);
    await initial.lease.release();
    execFileSync(
      "git",
      [
        "-C",
        repository,
        "worktree",
        "remove",
        "--force",
        "--",
        initial.worktreePath,
      ],
      { stdio: "ignore" }
    );
    await fs.mkdir(initial.worktreePath, { recursive: true });
    await fs.writeFile(path.join(initial.worktreePath, ".ctrlyoke"), "keep\n");

    await assert.rejects(
      ensureManaged(instance, repository),
      (error: Error) => {
        assert.match(error.message, /Top-level entries: \.ctrlyoke/);
        return true;
      }
    );
    assert.strictEqual(
      await fs.readFile(path.join(initial.worktreePath, ".ctrlyoke"), "utf8"),
      "keep\n"
    );
  });

  test("does not treat a symlink at a managed path as a stale directory", async () => {
    const { parent, repository } = await makeRepository(
      "managed-symlink-collision"
    );
    const instance = manager(parent);
    const initial = await ensureManaged(instance, repository);
    await initial.lease.release();
    execFileSync(
      "git",
      [
        "-C",
        repository,
        "worktree",
        "remove",
        "--force",
        "--",
        initial.worktreePath,
      ],
      { stdio: "ignore" }
    );
    const target = path.join(parent, "symlink-target");
    await fs.mkdir(target);
    await fs.symlink(
      target,
      initial.worktreePath,
      process.platform === "win32" ? "junction" : "dir"
    );

    await assert.rejects(
      ensureManaged(instance, repository),
      /Managed worktree path is not an available directory/
    );
    assert.strictEqual(
      (await fs.lstat(initial.worktreePath)).isSymbolicLink(),
      true
    );
    assert.ok(await fs.stat(target));
  });

  test("auto-commits managed changes, records the landing, and removes the worktree", async () => {
    const { parent, repository } = await makeRepository("managed-complete");
    const instance = manager(parent);
    const info = await ensureManaged(instance, repository);
    await fs.writeFile(
      path.join(info.worktreePath, "landed-by-ctrlyoke.txt"),
      "landed\n"
    );

    const result = await instance.completeManagedRun(info);

    assert.strictEqual(result.landingOutcome, "landed");
    assert.strictEqual(result.directoryOutcome, "removed");
    assert.strictEqual(result.branchState, "present");
    assert.strictEqual(result.branchName, info.branchName);
    assert.strictEqual(result.autoCommitted, true);
    assert.strictEqual(
      (await instance.readManagedWorktreeRecord(repository, info.branchName))
        ?.directoryState,
      "removed"
    );
    assert.strictEqual(
      execFileSync(
        "git",
        [
          "-C",
          repository,
          "show",
          "--format=%s",
          "--no-patch",
          info.branchName,
        ],
        {
          encoding: "utf8",
        }
      ).trim(),
      'chore(ctrlyoke): auto-commit changes for "Managed Test Workflow"'
    );
  });

  test("lands agent commits from a clean tree and merges when requested", async () => {
    const { parent, repository } = await makeRepository(
      "managed-agent-commit-clean"
    );
    const instance = manager(parent);
    const info = await ensureManaged(instance, repository);
    await fs.writeFile(path.join(info.worktreePath, "agent.txt"), "agent\n");
    execFileSync("git", ["-C", info.worktreePath, "add", "agent.txt"]);
    execFileSync(
      "git",
      ["-C", info.worktreePath, "commit", "-m", "agent commit"],
      { stdio: "ignore" }
    );

    const result = await instance.completeManagedRun(info, { merge: true });

    assert.strictEqual(result.landingOutcome, "landed");
    assert.strictEqual(result.autoCommitted, false);
    assert.strictEqual(result.changedFileCount, 1);
    assert.strictEqual(result.mergeOutcome, "fast-forward");
    assert.strictEqual(
      (await fs.readFile(path.join(repository, "agent.txt"), "utf8")).replace(
        /\r\n/g,
        "\n"
      ),
      "agent\n"
    );
  });

  test("lands agent commits and auto-commits remaining uncommitted work", async () => {
    const { parent, repository } = await makeRepository(
      "managed-agent-commit-partial"
    );
    const instance = manager(parent);
    const info = await ensureManaged(instance, repository);
    await fs.writeFile(path.join(info.worktreePath, "agent.txt"), "agent\n");
    execFileSync("git", ["-C", info.worktreePath, "add", "agent.txt"]);
    execFileSync(
      "git",
      ["-C", info.worktreePath, "commit", "-m", "agent commit"],
      { stdio: "ignore" }
    );
    await fs.writeFile(
      path.join(info.worktreePath, "remaining.txt"),
      "remaining\n"
    );

    const result = await instance.completeManagedRun(info, { keep: true });

    assert.strictEqual(result.landingOutcome, "landed");
    assert.strictEqual(result.autoCommitted, true);
    assert.strictEqual(result.changedFileCount, 2);
    assert.strictEqual(
      await fs.readFile(path.join(info.worktreePath, "remaining.txt"), "utf8"),
      "remaining\n"
    );
  });

  test("blocks landing when the managed branch is reset outside its watermark", async () => {
    const { parent, repository } = await makeRepository(
      "managed-agent-commit-rewrite"
    );
    const instance = manager(parent);
    const info = await ensureManaged(instance, repository);
    const tree = execFileSync(
      "git",
      ["-C", info.worktreePath, "rev-parse", "HEAD^{tree}"],
      { encoding: "utf8" }
    ).trim();
    const unrelatedCommit = execFileSync(
      "git",
      ["-C", info.worktreePath, "commit-tree", tree, "-m", "unrelated root"],
      { encoding: "utf8" }
    ).trim();
    execFileSync(
      "git",
      ["-C", info.worktreePath, "reset", "--hard", unrelatedCommit],
      { stdio: "ignore" }
    );

    const result = await instance.completeManagedRun(info);

    assert.strictEqual(result.landingOutcome, "blocked");
    assert.match(result.message ?? "", /reset or rewritten/);
  });

  for (const checkoutState of ["another branch", "detached HEAD"] as const) {
    test(`blocks landing when the managed worktree is on ${checkoutState}`, async () => {
      const { parent, repository } = await makeRepository(
        `managed-agent-${checkoutState.replaceAll(" ", "-")}`
      );
      const instance = manager(parent);
      const info = await ensureManaged(instance, repository);
      if (checkoutState === "another branch") {
        execFileSync(
          "git",
          ["-C", info.worktreePath, "switch", "-c", "other-branch"],
          { stdio: "ignore" }
        );
      } else {
        execFileSync("git", ["-C", info.worktreePath, "switch", "--detach"], {
          stdio: "ignore",
        });
      }

      const result = await instance.completeManagedRun(info);

      assert.strictEqual(result.landingOutcome, "blocked");
      assert.match(result.message ?? "", /expected|detached HEAD/);
    });
  }

  test("lands copied runtime artifacts without treating them as blocked paths", async () => {
    const { parent, repository } = await makeRepository("managed-runtime-copy");
    const instance = manager(parent);
    const info = await ensureManaged(instance, repository);
    const copiedRuntimePath = path.join(
      info.worktreePath,
      ".ctrlyoke",
      "logs",
      "source.log"
    );
    await fs.mkdir(path.dirname(copiedRuntimePath), { recursive: true });
    await fs.writeFile(copiedRuntimePath, "source runtime\n");
    await fs.writeFile(path.join(info.worktreePath, "landed.txt"), "landed\n");

    const result = await instance.completeManagedRun(info, { keep: true });

    assert.strictEqual(result.landingOutcome, "landed");
    assert.strictEqual(result.directoryOutcome, "kept");
    assert.strictEqual(
      execFileSync("git", ["-C", info.worktreePath, "status", "--porcelain"], {
        encoding: "utf8",
      }).trim(),
      ""
    );
  });

  test("settles a no-change append after a landed turn without deleting its branch", async () => {
    const { parent, repository } = await makeRepository(
      "managed-no-change-append"
    );
    const instance = manager(parent);
    const firstInfo = await ensureManaged(instance, repository);
    await fs.writeFile(
      path.join(firstInfo.worktreePath, "first-turn.txt"),
      "first\n"
    );

    const firstResult = await instance.completeManagedRun(firstInfo, {
      keep: true,
    });
    assert.strictEqual(firstResult.landingOutcome, "landed");

    const appendInfo = await ensureManaged(instance, repository);
    const appendResult = await instance.completeManagedRun(appendInfo);

    assert.strictEqual(appendResult.landingOutcome, "no-changes");
    assert.strictEqual(appendResult.directoryOutcome, "removed");
    assert.strictEqual(appendResult.branchState, "present");
    assert.strictEqual(
      (
        await instance.readManagedWorktreeRecord(
          repository,
          appendInfo.branchName
        )
      )?.finalBranchTip,
      execFileSync(
        "git",
        ["-C", repository, "rev-parse", appendInfo.branchName],
        { encoding: "utf8" }
      ).trim()
    );
  });

  test("lands a changed append after a kept no-change turn", async () => {
    const { parent, repository } = await makeRepository(
      "managed-kept-no-change-append"
    );
    const instance = manager(parent);
    const firstInfo = await ensureManaged(instance, repository);

    const firstResult = await instance.completeManagedRun(firstInfo, {
      keep: true,
    });

    assert.strictEqual(firstResult.landingOutcome, "no-changes");
    assert.strictEqual(firstResult.directoryOutcome, "kept");

    const appendInfo = await ensureManaged(instance, repository);
    await fs.writeFile(
      path.join(appendInfo.worktreePath, "second-turn.txt"),
      "second\n"
    );

    const appendResult = await instance.completeManagedRun(appendInfo, {});
    const record = await instance.readManagedWorktreeRecord(
      repository,
      appendInfo.branchName
    );

    assert.strictEqual(appendResult.landingOutcome, "landed");
    assert.strictEqual(
      localBranchExists(repository, appendInfo.branchName),
      true
    );
    assert.ok(!appendResult.message?.includes("Managed no-change branch"));
    assert.ok(record);
    assert.strictEqual(record.recoveryOutcome, undefined);
  });

  test("counts only the files changed by a landed append", async () => {
    const { parent, repository } = await makeRepository(
      "managed-landed-append-count"
    );
    const instance = manager(parent);
    const firstInfo = await ensureManaged(instance, repository);
    await fs.writeFile(
      path.join(firstInfo.worktreePath, "first-turn.txt"),
      "first\n"
    );
    const firstResult = await instance.completeManagedRun(firstInfo, {
      keep: true,
    });
    assert.strictEqual(firstResult.landingOutcome, "landed");

    const appendInfo = await ensureManaged(instance, repository);
    await fs.writeFile(
      path.join(appendInfo.worktreePath, "second-turn.txt"),
      "second\n"
    );
    const appendResult = await instance.completeManagedRun(appendInfo, {
      keep: true,
    });

    assert.strictEqual(appendResult.landingOutcome, "landed");
    assert.strictEqual(appendResult.changedFileCount, 1);
  });

  test("blocks merge when the source checkout changed branches", async () => {
    const { parent, repository } = await makeRepository("merge-target-branch");
    const instance = manager(parent);
    const info = await ensureManaged(instance, repository);
    await fs.writeFile(
      path.join(info.worktreePath, "managed.txt"),
      "managed\n"
    );
    execFileSync("git", ["-C", repository, "checkout", "-b", "other"], {
      stdio: "ignore",
    });

    const result = await instance.completeManagedRun(info, { merge: true });

    assert.strictEqual(result.landingOutcome, "landed");
    assert.strictEqual(result.mergeOutcome, "blocked");
    assert.match(result.message ?? "", /expected/);
    assert.strictEqual(result.branchState, "present");
  });

  test("blocks merge when the source checkout is dirty without copying it", async () => {
    const { parent, repository } = await makeRepository("merge-dirty-source");
    await fs.writeFile(path.join(repository, "source-only.txt"), "source\n");
    const instance = manager(parent);
    const info = await ensureManaged(instance, repository);
    assert.strictEqual(info.sourceCheckoutDirty, true);
    await fs.writeFile(
      path.join(info.worktreePath, "managed.txt"),
      "managed\n"
    );

    const result = await instance.completeManagedRun(info, { merge: true });

    assert.strictEqual(result.landingOutcome, "landed");
    assert.strictEqual(result.mergeOutcome, "blocked");
    assert.match(result.message ?? "", /working tree or index is dirty/);
    assert.strictEqual(
      await fs.readFile(path.join(repository, "source-only.txt"), "utf8"),
      "source\n"
    );
  });

  test("fast-forwards the captured source branch", async () => {
    const { parent, repository } = await makeRepository("merge-fast-forward");
    const instance = manager(parent);
    const info = await ensureManaged(instance, repository);
    await fs.writeFile(
      path.join(info.worktreePath, "managed.txt"),
      "managed\n"
    );

    const result = await instance.completeManagedRun(info, { merge: true });

    assert.strictEqual(result.mergeOutcome, "fast-forward");
    assert.strictEqual(
      (
        await fs.readFile(path.join(repository, "managed.txt"), "utf8")
      ).replaceAll("\r\n", "\n"),
      "managed\n"
    );
  });

  test("creates a merge commit when the captured source branch diverged", async () => {
    const { parent, repository } = await makeRepository("merge-commit");
    const instance = manager(parent);
    const info = await ensureManaged(instance, repository);
    await fs.writeFile(
      path.join(info.worktreePath, "managed.txt"),
      "managed\n"
    );
    await fs.writeFile(path.join(repository, "source.txt"), "source\n");
    execFileSync("git", ["-C", repository, "add", "source.txt"]);
    execFileSync("git", ["-C", repository, "commit", "-m", "source change"], {
      stdio: "ignore",
    });

    const result = await instance.completeManagedRun(info, { merge: true });

    assert.strictEqual(result.mergeOutcome, "merge-commit");
    assert.strictEqual(
      execFileSync(
        "git",
        ["-C", repository, "show", "-s", "--format=%P", "HEAD"],
        {
          encoding: "utf8",
        }
      )
        .trim()
        .split(/\s+/).length,
      2
    );
  });

  test("captures conflict paths before aborting and preserves the managed branch", async () => {
    const { parent, repository } = await makeRepository("merge-conflict");
    const instance = manager(parent);
    const info = await ensureManaged(instance, repository);
    await fs.writeFile(path.join(info.worktreePath, "README.md"), "managed\n");
    await fs.writeFile(path.join(repository, "README.md"), "source\n");
    execFileSync("git", ["-C", repository, "add", "README.md"]);
    execFileSync("git", ["-C", repository, "commit", "-m", "source conflict"], {
      stdio: "ignore",
    });

    const result = await instance.completeManagedRun(info, { merge: true });

    assert.strictEqual(result.mergeOutcome, "conflict");
    assert.deepStrictEqual(result.conflictFiles, ["README.md"]);
    assert.strictEqual(
      execFileSync("git", ["-C", repository, "status", "--porcelain"], {
        encoding: "utf8",
      }).trim(),
      ""
    );
    assert.strictEqual(
      execFileSync("git", ["-C", repository, "rev-parse", "--verify", "HEAD"], {
        encoding: "utf8",
      }).trim().length,
      40
    );
  });

  test("reports abort-failed distinctly when conflict recovery cannot abort", async () => {
    const { parent, repository } = await makeRepository("merge-abort-failed");
    const instance = manager(parent, [], {
      abort: async () => {
        throw new Error("simulated abort failure");
      },
    });
    const info = await ensureManaged(instance, repository);
    await fs.writeFile(path.join(info.worktreePath, "README.md"), "managed\n");
    await fs.writeFile(path.join(repository, "README.md"), "source\n");
    execFileSync("git", ["-C", repository, "add", "README.md"]);
    execFileSync("git", ["-C", repository, "commit", "-m", "source conflict"], {
      stdio: "ignore",
    });

    const result = await instance.completeManagedRun(info, { merge: true });

    assert.strictEqual(result.mergeOutcome, "abort-failed");
    assert.deepStrictEqual(result.conflictFiles, ["README.md"]);
    assert.match(result.message ?? "", /simulated abort failure/);
  });

  test("fails merge immediately with source lease owner details", async () => {
    const { parent, repository } = await makeRepository("merge-lease-conflict");
    const instance = manager(parent);
    const info = await ensureManaged(instance, repository);
    await fs.writeFile(
      path.join(info.worktreePath, "managed.txt"),
      "managed\n"
    );
    const sourceLease = await ExecutionRootLeaseManager.acquire({
      mode: "exclusive-worktree",
      stateRoot: repository,
      executionRoot: repository,
      workflowKey: "source-owner" as WorkflowKey,
      runRef: "source-run" as RunRef,
      runner: "vscode",
      instanceId: "source-owner-instance",
    });

    try {
      const result = await instance.completeManagedRun(info, { merge: true });
      assert.strictEqual(result.mergeOutcome, "blocked");
      assert.match(result.message ?? "", /source-owner/);
      assert.match(result.message ?? "", /source-owner-instance/);
    } finally {
      await sourceLease.release();
    }
  });

  test("refuses merge for a managed worktree captured from a detached source checkout", async () => {
    const { parent, repository } = await makeRepository(
      "merge-detached-source"
    );
    execFileSync("git", ["-C", repository, "checkout", "--detach"], {
      stdio: "ignore",
    });
    const instance = manager(parent);
    const info = await ensureManaged(instance, repository);
    await fs.writeFile(
      path.join(info.worktreePath, "managed.txt"),
      "managed\n"
    );

    const result = await instance.completeManagedRun(info, { merge: true });

    assert.strictEqual(result.mergeOutcome, "blocked");
    assert.match(result.message ?? "", /detached/);
  });

  test("keeps a landed managed directory when keep is true", async () => {
    const { parent, repository } = await makeRepository("managed-keep");
    const instance = manager(parent);
    const info = await ensureManaged(instance, repository);
    await fs.writeFile(path.join(info.worktreePath, "kept.txt"), "kept\n");

    const result = await instance.completeManagedRun(info, { keep: true });

    assert.strictEqual(result.landingOutcome, "landed");
    assert.strictEqual(result.directoryOutcome, "kept");
    assert.strictEqual(result.branchState, "present");
    assert.strictEqual(
      await fs.readFile(path.join(info.worktreePath, "kept.txt"), "utf8"),
      "kept\n"
    );
  });

  test("handles no-change runs independently from directory retention", async () => {
    const removed = await makeRepository("managed-no-change-remove");
    const removedManager = manager(removed.parent);
    const removedInfo = await ensureManaged(removedManager, removed.repository);
    const removedResult = await removedManager.completeManagedRun(removedInfo);
    assert.strictEqual(removedResult.landingOutcome, "no-changes");
    assert.strictEqual(removedResult.directoryOutcome, "removed");
    assert.strictEqual(removedResult.branchState, "deleted");
    assert.strictEqual(
      await removedManager.readManagedWorktreeRecord(
        removed.repository,
        removedInfo.branchName
      ),
      undefined
    );

    const kept = await makeRepository("managed-no-change-keep");
    const keptManager = manager(kept.parent);
    const keptInfo = await ensureManaged(keptManager, kept.repository);
    const keptResult = await keptManager.completeManagedRun(keptInfo, {
      keep: true,
    });
    assert.strictEqual(keptResult.landingOutcome, "no-changes");
    assert.strictEqual(keptResult.directoryOutcome, "kept");
    assert.strictEqual(keptResult.branchState, "present");
    assert.ok(await fs.stat(keptInfo.worktreePath));
  });

  test("deletes an untouched no-change branch when its base is not merged into source HEAD", async () => {
    const { parent, repository } = await makeRepository(
      "managed-no-change-unmerged-base"
    );
    const main = execFileSync(
      "git",
      ["-C", repository, "branch", "--show-current"],
      { encoding: "utf8" }
    ).trim();
    execFileSync("git", ["-C", repository, "checkout", "-b", "feature"], {
      stdio: "ignore",
    });
    execFileSync("git", ["-C", repository, "checkout", main], {
      stdio: "ignore",
    });
    await fs.writeFile(path.join(repository, "main-only.txt"), "main\n");
    execFileSync("git", ["-C", repository, "add", "main-only.txt"]);
    execFileSync("git", ["-C", repository, "commit", "-m", "advance main"], {
      stdio: "ignore",
    });
    execFileSync("git", ["-C", repository, "checkout", "feature"], {
      stdio: "ignore",
    });

    const instance = manager(parent);
    const info = await ensureManaged(instance, repository, { base: main });
    const result = await instance.completeManagedRun(info);

    assert.strictEqual(result.landingOutcome, "no-changes");
    assert.strictEqual(result.branchState, "deleted");
    assert.throws(() =>
      execFileSync(
        "git",
        [
          "-C",
          repository,
          "show-ref",
          "--verify",
          `refs/heads/${info.branchName}`,
        ],
        {
          stdio: "ignore",
        }
      )
    );
  });

  test("deletes a failed-setup branch when its base is not merged into source HEAD", async () => {
    const { parent, repository } = await makeRepository(
      "managed-failed-setup-unmerged-base"
    );
    const main = execFileSync(
      "git",
      ["-C", repository, "branch", "--show-current"],
      { encoding: "utf8" }
    ).trim();
    execFileSync("git", ["-C", repository, "checkout", "-b", "feature"], {
      stdio: "ignore",
    });
    execFileSync("git", ["-C", repository, "checkout", main], {
      stdio: "ignore",
    });
    await fs.writeFile(path.join(repository, "main-only.txt"), "main\n");
    execFileSync("git", ["-C", repository, "add", "main-only.txt"]);
    execFileSync("git", ["-C", repository, "commit", "-m", "advance main"], {
      stdio: "ignore",
    });
    execFileSync("git", ["-C", repository, "checkout", "feature"], {
      stdio: "ignore",
    });

    const instance = manager(parent);
    await assert.rejects(
      ensureManaged(instance, repository, {
        base: main,
        setup: `node -e "process.exit(7)"`,
      }),
      (error: unknown) => error instanceof WorktreeSetupError
    );
    const failedSetupBranch = (await listWorktrees(repository)).find((entry) =>
      entry.branchName?.startsWith("ctrlyoke/")
    )?.branchName;
    assert.ok(failedSetupBranch);
    const nextRun = await ensureManaged(instance, repository, {
      base: main,
      workflowName: "Separate cleanup trigger",
    });
    await nextRun.lease.release();

    assert.throws(() =>
      execFileSync(
        "git",
        [
          "-C",
          repository,
          "show-ref",
          "--verify",
          `refs/heads/${failedSetupBranch}`,
        ],
        {
          stdio: "ignore",
        }
      )
    );
  });

  test("blocks a detached or switched managed checkout before staging", async () => {
    const { parent, repository } = await makeRepository("managed-identity");
    const instance = manager(parent);
    const info = await ensureManaged(instance, repository);
    execFileSync("git", ["-C", info.worktreePath, "checkout", "--detach"], {
      stdio: "ignore",
    });
    await fs.writeFile(
      path.join(info.worktreePath, "must-remain.txt"),
      "safe\n"
    );

    const result = await instance.completeManagedRun(info);

    assert.strictEqual(result.landingOutcome, "blocked");
    assert.strictEqual(result.directoryOutcome, "kept");
    assert.strictEqual(
      await fs.readFile(
        path.join(info.worktreePath, "must-remain.txt"),
        "utf8"
      ),
      "safe\n"
    );
  });

  test("blocks strict cleanup failure without touching the managed checkout", async () => {
    const { parent, repository } = await makeRepository(
      "managed-cleanup-block"
    );
    const instance = manager(parent);
    const info = await ensureManaged(instance, repository);
    await fs.writeFile(
      path.join(info.worktreePath, "must-remain.txt"),
      "safe\n"
    );

    const result = await instance.completeManagedRun(info, {
      artifactsClean: false,
      cleanupMessage: "hook artifact remains",
    });

    assert.strictEqual(result.landingOutcome, "blocked");
    assert.strictEqual(result.message, "hook artifact remains");
    assert.ok(await fs.stat(info.worktreePath));
    assert.strictEqual(
      execFileSync("git", ["-C", info.worktreePath, "status", "--porcelain"], {
        encoding: "utf8",
      }).trim(),
      "?? must-remain.txt"
    );
  });

  test("lands deliberately tracked prompts and attachments", async () => {
    const { parent, repository } = await makeRepository(
      "managed-tracked-assets"
    );
    const instance = manager(parent);
    const info = await ensureManaged(instance, repository);
    const ctrlyokeRoot = path.join(info.worktreePath, ".ctrlyoke");
    const trackedPaths = [
      ".ctrlyoke/prompts/tracked.prompt.md",
      ".ctrlyoke/attachments/tracked.txt",
    ];
    for (const relativePath of trackedPaths) {
      const absolutePath = path.join(info.worktreePath, relativePath);
      await fs.mkdir(path.dirname(absolutePath), { recursive: true });
      await fs.writeFile(absolutePath, "tracked\n");
    }
    execFileSync(
      "git",
      ["-C", info.worktreePath, "add", "-f", "--", ...trackedPaths],
      { stdio: "ignore" }
    );

    const result = await instance.completeManagedRun(info, { keep: true });

    assert.strictEqual(result.landingOutcome, "landed");
    assert.strictEqual(result.directoryOutcome, "kept");
    assert.deepStrictEqual(
      execFileSync("git", ["-C", info.worktreePath, "ls-files", ".ctrlyoke"], {
        encoding: "utf8",
      })
        .trim()
        .split(/\r?\n/)
        .sort(),
      trackedPaths.map((trackedPath) => trackedPath.replace(/\\/g, "/")).sort()
    );
    assert.ok(await fs.stat(ctrlyokeRoot));
  });

  test("blocks unsafe runtime paths even when deliberately tracked", async () => {
    const { parent, repository } = await makeRepository(
      "managed-unsafe-runtime"
    );
    const instance = manager(parent);
    const info = await ensureManaged(instance, repository);
    const unsafePaths = [
      ".ctrlyoke/certs/server.key",
      ".ctrlyoke/notifications/subscription.json",
      ".ctrlyoke/temp/prompt.txt",
      ".ctrlyoke/logs/session.log",
    ];
    for (const relativePath of unsafePaths) {
      const absolutePath = path.join(info.worktreePath, relativePath);
      await fs.mkdir(path.dirname(absolutePath), { recursive: true });
      await fs.writeFile(absolutePath, "unsafe\n");
    }
    execFileSync(
      "git",
      ["-C", info.worktreePath, "add", "-f", "--", ...unsafePaths],
      { stdio: "ignore" }
    );

    const result = await instance.completeManagedRun(info);

    assert.strictEqual(result.landingOutcome, "blocked");
    assert.match(
      result.message ?? "",
      /unsafe or non-ignored untracked runtime paths/
    );
    for (const relativePath of unsafePaths) {
      assert.match(
        result.message ?? "",
        new RegExp(path.basename(relativePath))
      );
    }
    assert.ok(await fs.stat(info.worktreePath));
  });

  test("blocks untracked prompt output after .gitignore becomes user-owned", async () => {
    const { parent, repository } = await makeRepository(
      "managed-untracked-prompt"
    );
    const instance = manager(parent);
    const info = await ensureManaged(instance, repository);
    const ctrlyokeRoot = path.join(info.worktreePath, ".ctrlyoke");
    const gitignorePath = path.join(ctrlyokeRoot, ".gitignore");
    const generatedGitignore = await fs.readFile(gitignorePath, "utf8");
    await fs.writeFile(
      gitignorePath,
      generatedGitignore.replace("prompts/\n", "").replace(".gitignore\n", "")
    );
    const promptPath = path.join(
      ctrlyokeRoot,
      "prompts",
      "untracked.prompt.md"
    );
    await fs.mkdir(path.dirname(promptPath), { recursive: true });
    await fs.writeFile(promptPath, "untracked\n");

    const result = await instance.completeManagedRun(info);

    assert.strictEqual(result.landingOutcome, "blocked");
    assert.match(result.message ?? "", /untracked runtime paths/);
    assert.match(result.message ?? "", /untracked\.prompt\.md/);
    assert.ok(await fs.stat(info.worktreePath));
  });

  test("rejects untracked nested execution-root runtime paths when its ignore file is absent", async () => {
    const { parent, repository } = await makeRepository(
      "managed-runtime-guard"
    );
    const instance = manager(parent);
    const stateRoot = path.join(repository, "packages", "app");
    await fs.mkdir(stateRoot, { recursive: true });
    const info = await ensureManaged(instance, repository, {
      stateRoot,
      namedWorkspaceRoots: [{ name: "app", fsPath: stateRoot }],
    });
    const runtimeRoot = path.join(
      info.executionWorkspace.executionRoot,
      ".ctrlyoke"
    );
    await fs.rm(path.join(runtimeRoot, ".gitignore"));
    await fs.mkdir(path.join(runtimeRoot, ".runs"), { recursive: true });
    await fs.writeFile(
      path.join(runtimeRoot, ".runs", "runtime.json"),
      "runtime\n"
    );

    const result = await instance.completeManagedRun(info);

    assert.strictEqual(result.landingOutcome, "blocked");
    assert.match(result.message ?? "", /runtime paths/);
    assert.ok(await fs.stat(info.worktreePath));
  });

  test("auto-reconciles a record whose worktree Git has already fully forgotten, on plain state load", async () => {
    const { parent, repository } = await makeRepository("management-remove");
    const instance = manager(parent);
    const info = await ensureManaged(instance, repository);
    await info.lease.release();

    // Simulate what the dashboard showed: the directory is gone and `git
    // worktree prune` has already erased Git's own admin entry, but
    // ctrlyoke's ownership record was never reconciled (e.g. a prior
    // `removeWorktree` attempt recorded "remove-failed"). Neither
    // `git worktree list` nor a plain `git worktree remove` can do anything
    // further with this branch's admin entry.
    await fs.rm(info.worktreePath, { recursive: true, force: true });
    execFileSync("git", ["-C", repository, "worktree", "prune"], {
      stdio: "ignore",
    });

    // A plain, read-oriented state load (mirroring what the dashboard fires
    // on mount and on every Refresh) must reconcile this automatically —
    // the user should never have to click a button just to make a ghost
    // entry that Git itself has already forgotten disappear.
    const stateAfterLoad = await instance.getManagementState(repository);
    const reconciledOnLoad = stateAfterLoad.entries.find(
      (entry) => entry.branchName === info.branchName
    );
    // The branch still exists (only the directory was cleared), so the
    // record is retained for branch cleanup, but it must no longer read as
    // a stale admin entry needing repair.
    assert.ok(reconciledOnLoad, "the reconciled record stays visible");
    assert.strictEqual(reconciledOnLoad?.stale, false);
    assert.strictEqual(reconciledOnLoad?.directoryState, "removed");

    const record = await instance.readManagedWorktreeRecord(
      repository,
      info.branchName
    );
    assert.strictEqual(record?.directoryState, "removed");

    // A subsequent explicit Remove on the now-reconciled record must still
    // be a safe no-op rather than throwing.
    await instance.applyManagementAction({
      sourceCheckoutRoot: repository,
      action: WORKTREE_MANAGEMENT_ACTIONS.REMOVE,
      branchName: info.branchName,
      confirmed: true,
    });

    const stateAfterRemove = await instance.getManagementState(repository);
    const reconciledAfterRemove = stateAfterRemove.entries.find(
      (entry) => entry.branchName === info.branchName
    );
    assert.ok(reconciledAfterRemove, "the reconciled record stays visible");
    assert.strictEqual(reconciledAfterRemove?.stale, false);
    assert.strictEqual(reconciledAfterRemove?.directoryState, "removed");
  });

  test("preserves a dirty detached managed worktree on non-force Remove", async () => {
    const { parent, repository } = await makeRepository(
      "management-detached-dirty"
    );
    const instance = manager(parent);
    const info = await ensureManaged(instance, repository);
    await info.lease.release();
    const preciousPath = path.join(info.worktreePath, "precious.txt");
    await fs.writeFile(preciousPath, "keep this work\n");
    execFileSync("git", ["-C", info.worktreePath, "switch", "--detach"], {
      stdio: "ignore",
    });

    await assert.rejects(
      instance.applyManagementAction({
        sourceCheckoutRoot: repository,
        action: WORKTREE_MANAGEMENT_ACTIONS.REMOVE,
        branchName: info.branchName,
      })
    );

    assert.strictEqual(
      await fs.readFile(preciousPath, "utf8"),
      "keep this work\n"
    );
  });

  test("refuses Remove for a detached managed worktree with a live lease", async () => {
    const { parent, repository } = await makeRepository(
      "management-detached-live-lease"
    );
    const instance = manager(parent);
    const info = await ensureManaged(instance, repository);
    execFileSync("git", ["-C", info.worktreePath, "switch", "--detach"], {
      stdio: "ignore",
    });

    for (const action of [
      WORKTREE_MANAGEMENT_ACTIONS.REMOVE,
      WORKTREE_MANAGEMENT_ACTIONS.FORCE_REMOVE,
    ]) {
      await assert.rejects(
        instance.applyManagementAction({
          sourceCheckoutRoot: repository,
          action,
          branchName: info.branchName,
          confirmed: true,
        }),
        /Worktree is in use by workflow manager-test, run run-1/
      );
    }

    const recordPath = await instance.managedWorktreeRecordPath(
      repository,
      info.branchName
    );
    const record = await instance.readManagedWorktreeRecord(
      repository,
      info.branchName
    );
    assert.ok(record);
    await fs.writeFile(
      recordPath,
      JSON.stringify({ ...record, directoryState: "removed" }, null, 2)
    );

    const state = await instance.getManagementState(repository);
    const entry = state.entries.find(
      (candidate) => candidate.worktreePath === info.worktreePath
    );
    assert.strictEqual(entry?.ownership, "managed");
    assert.strictEqual(entry?.directoryState, "present");
    assert.strictEqual(entry?.inUse, true);
    await info.lease.release();
  });

  test("keeps a newer managed record listed and untouched when Git forgets its worktree", async () => {
    const { parent, repository } = await makeRepository(
      "management-newer-schema"
    );
    const instance = manager(parent);
    const info = await ensureManaged(instance, repository);
    await info.lease.release();
    const recordPath = await instance.managedWorktreeRecordPath(
      repository,
      info.branchName
    );
    const record = JSON.parse(await fs.readFile(recordPath, "utf8"));
    const newerRecord = { ...record, schemaVersion: 2 };
    await fs.writeFile(recordPath, JSON.stringify(newerRecord, null, 2));

    await fs.rm(info.worktreePath, { recursive: true, force: true });
    execFileSync("git", ["-C", repository, "worktree", "prune"], {
      stdio: "ignore",
    });

    const state = await instance.getManagementState(repository);
    const listed = state.entries.find(
      (entry) => entry.branchName === info.branchName
    );
    assert.ok(listed, "newer ownership remains visible");
    assert.strictEqual(listed?.ownership, "managed");
    assert.strictEqual(listed?.branchCleanupEligible, false);
    await assert.rejects(
      instance.applyManagementAction({
        sourceCheckoutRoot: repository,
        action: WORKTREE_MANAGEMENT_ACTIONS.CLEANUP_BRANCH,
        branchName: info.branchName,
        confirmed: true,
      }),
      /newer version of ctrlyoke/
    );
    assert.deepStrictEqual(
      JSON.parse(await fs.readFile(recordPath, "utf8")),
      newerRecord
    );
    assert.ok(localBranchExists(repository, info.branchName));
  });

  test("reconciles and force-removes a worktree whose directory survives its Git admin entry", async () => {
    const { parent, repository } = await makeRepository(
      "management-orphan-dir"
    );
    const instance = manager(parent);
    const info = await ensureManaged(instance, repository);
    await info.lease.release();

    // Simulate a Windows-style remove-behind: Git's own admin dir for this
    // worktree disappears (e.g. a prior removal unregistered it before a
    // locked file blocked deleting the directory), but the worktree
    // directory itself - including its now-orphaned `.git` file - survives
    // on disk. `git worktree repair` can never fix this: with no admin dir
    // left to reconnect to, it can only report "unable to locate repository".
    const gitFileContents = await fs.readFile(
      path.join(info.worktreePath, ".git"),
      "utf8"
    );
    const gitdirMatch = gitFileContents.match(/^gitdir:\s*(.+)$/m);
    assert.ok(gitdirMatch, "the worktree's .git file names its admin dir");
    await fs.rm(path.resolve(info.worktreePath, gitdirMatch![1].trim()), {
      recursive: true,
      force: true,
    });

    const listed = execFileSync(
      "git",
      ["-C", repository, "worktree", "list", "--porcelain"],
      { encoding: "utf8" }
    );
    assert.ok(
      !listed
        .replace(/\\/g, "/")
        .includes(info.worktreePath.replace(/\\/g, "/")),
      "Git no longer lists this worktree at all"
    );
    await assert.doesNotReject(
      fs.access(info.worktreePath),
      "the leftover directory still exists on disk"
    );

    // A plain refresh must reconcile it without ever requiring "repair" -
    // and without touching the leftover directory itself.
    const state = await instance.getManagementState(repository);
    const entry = state.entries.find(
      (candidate) => candidate.branchName === info.branchName
    );
    assert.ok(entry, "the reconciled record stays visible for branch cleanup");
    assert.strictEqual(entry?.stale, false);
    assert.strictEqual(entry?.directoryState, "removed");
    await assert.doesNotReject(fs.access(info.worktreePath));

    // Force remove must actually clear the leftover directory instead of
    // dead-ending on a "repair it first" refusal that can never be resolved.
    await instance.applyManagementAction({
      sourceCheckoutRoot: repository,
      action: WORKTREE_MANAGEMENT_ACTIONS.FORCE_REMOVE,
      branchName: info.branchName,
      confirmed: true,
    });
    await assert.rejects(fs.access(info.worktreePath));
  });

  test("drops the ownership record once both directory and branch are gone", async () => {
    const { parent, repository } = await makeRepository("management-tombstone");
    const instance = manager(parent);
    const info = await ensureManaged(instance, repository);
    await info.lease.release();

    await fs.rm(info.worktreePath, { recursive: true, force: true });
    execFileSync("git", ["-C", repository, "worktree", "prune"], {
      stdio: "ignore",
    });
    execFileSync("git", ["-C", repository, "branch", "-D", info.branchName], {
      stdio: "ignore",
    });

    await instance.applyManagementAction({
      sourceCheckoutRoot: repository,
      action: WORKTREE_MANAGEMENT_ACTIONS.REMOVE,
      branchName: info.branchName,
      confirmed: true,
    });

    const state = await instance.getManagementState(repository);
    assert.strictEqual(
      state.entries.some((entry) => entry.branchName === info.branchName),
      false
    );
    assert.strictEqual((await managedRecordFiles(repository)).length, 0);
  });

  test("re-verifies branch state on every load instead of trusting an already-reconciled directoryState, and lets cleanup-branch settle a branch deleted outside ctrlyoke", async () => {
    const { parent, repository } = await makeRepository(
      "management-tombstone-late-branch-delete"
    );
    const instance = manager(parent);
    const info = await ensureManaged(instance, repository);
    await info.lease.release();

    // The worktree directory and Git's admin entry disappear first, while the
    // branch itself is still present — this reconciles `directoryState` to
    // "removed" but leaves `branchState: "present"`, exactly like the
    // dashboard card the bug report described.
    await fs.rm(info.worktreePath, { recursive: true, force: true });
    execFileSync("git", ["-C", repository, "worktree", "prune"], {
      stdio: "ignore",
    });
    const firstLoad = await instance.getManagementState(repository);
    const firstEntry = firstLoad.entries.find(
      (entry) => entry.branchName === info.branchName
    );
    assert.ok(firstEntry, "the worktree-only reconciliation stays visible");
    assert.strictEqual(firstEntry?.directoryState, "removed");
    assert.strictEqual(firstEntry?.branchState, "present");

    // Only afterward does the branch itself disappear — e.g. deleted by hand,
    // or by a `cleanup-branch` attempt that succeeded in Git but failed
    // before its record write landed.
    execFileSync("git", ["-C", repository, "branch", "-D", info.branchName], {
      stdio: "ignore",
    });

    // A plain refresh must catch the now-deleted branch and drop the
    // tombstone, even though `directoryState` was already "removed" —
    // it must never keep serving a cached, stale "present" branchState.
    const secondLoad = await instance.getManagementState(repository);
    assert.strictEqual(
      secondLoad.entries.some((entry) => entry.branchName === info.branchName),
      false
    );
    assert.strictEqual((await managedRecordFiles(repository)).length, 0);
  });

  test("cleanup-branch settles instead of throwing when the branch is already gone", async () => {
    const { parent, repository } = await makeRepository(
      "management-cleanup-already-deleted"
    );
    const instance = manager(parent);
    const info = await ensureManaged(instance, repository);
    await info.lease.release();

    await fs.rm(info.worktreePath, { recursive: true, force: true });
    execFileSync("git", ["-C", repository, "worktree", "prune"], {
      stdio: "ignore",
    });
    // Reconcile the directory first so the record's directoryState is
    // already "removed" before the branch disappears — matching the
    // sequence from the bug report — then delete the branch out from under
    // the still-cached record.
    await instance.getManagementState(repository);
    execFileSync("git", ["-C", repository, "branch", "-D", info.branchName], {
      stdio: "ignore",
    });

    // Retrying "Delete branch" on an already-gone branch must settle
    // cleanly instead of repeating the raw `git rev-parse` failure forever.
    await assert.doesNotReject(
      instance.applyManagementAction({
        sourceCheckoutRoot: repository,
        action: WORKTREE_MANAGEMENT_ACTIONS.CLEANUP_BRANCH,
        branchName: info.branchName,
        confirmed: true,
      })
    );

    const state = await instance.getManagementState(repository);
    assert.strictEqual(
      state.entries.some((entry) => entry.branchName === info.branchName),
      false
    );
  });

  test("force-deletes an eligible managed branch when HEAD is on a third branch", async () => {
    const { parent, repository } = await makeRepository(
      "cleanup-branch-third-head"
    );
    const targetBranch = execFileSync(
      "git",
      ["-C", repository, "branch", "--show-current"],
      { encoding: "utf8" }
    ).trim();
    const thirdBranch = "unrelated-third-branch";
    execFileSync("git", ["-C", repository, "branch", thirdBranch]);

    const instance = manager(parent);
    const info = await ensureManaged(instance, repository);
    await info.lease.release();
    await fs.writeFile(
      path.join(info.worktreePath, "managed-change.txt"),
      "merged change\n"
    );
    execFileSync("git", ["-C", info.worktreePath, "add", "managed-change.txt"]);
    execFileSync(
      "git",
      ["-C", info.worktreePath, "commit", "-m", "managed change"],
      { stdio: "ignore" }
    );
    const verifiedTip = execFileSync(
      "git",
      ["-C", repository, "rev-parse", `refs/heads/${info.branchName}`],
      { encoding: "utf8" }
    ).trim();
    const recordPath = await instance.managedWorktreeRecordPath(
      repository,
      info.branchName
    );
    const record = JSON.parse(await fs.readFile(recordPath, "utf8"));
    await fs.writeFile(
      recordPath,
      JSON.stringify({ ...record, lastVerifiedBranchTip: verifiedTip })
    );
    execFileSync(
      "git",
      [
        "-C",
        repository,
        "merge",
        "--no-ff",
        info.branchName,
        "-m",
        "merge managed branch",
      ],
      { stdio: "ignore" }
    );
    execFileSync("git", ["-C", repository, "switch", thirdBranch], {
      stdio: "ignore",
    });
    execFileSync(
      "git",
      ["-C", repository, "worktree", "remove", info.worktreePath],
      {
        stdio: "ignore",
      }
    );
    execFileSync("git", ["-C", repository, "worktree", "prune"], {
      stdio: "ignore",
    });
    assert.strictEqual(
      execFileSync("git", ["-C", repository, "branch", "--show-current"], {
        encoding: "utf8",
      }).trim(),
      thirdBranch
    );
    assert.notStrictEqual(targetBranch, thirdBranch);
    const state = await instance.getManagementState(repository);
    const entry = state.entries.find(
      (candidate) => candidate.branchName === info.branchName
    );
    assert.strictEqual(entry?.branchCleanupEligible, true);

    await instance.applyManagementAction({
      sourceCheckoutRoot: repository,
      action: WORKTREE_MANAGEMENT_ACTIONS.CLEANUP_BRANCH,
      branchName: info.branchName,
    });

    assert.strictEqual(localBranchExists(repository, info.branchName), false);
  });

  test("reports each worktree's uncommitted changes and commits relative to the source branch", async () => {
    const { parent, repository } = await makeRepository("management-status");
    const instance = manager(parent);
    execFileSync("git", ["-C", repository, "branch", "feature/status"]);
    const info = await resolve(instance, repository, "feature/status");
    await info.lease.release();

    // Two commits ahead on the branch, one behind on the source checkout.
    for (const name of ["one.txt", "two.txt"]) {
      await fs.writeFile(path.join(info.worktreePath, name), `${name}\n`);
      execFileSync("git", ["-C", info.worktreePath, "add", name]);
      execFileSync("git", ["-C", info.worktreePath, "commit", "-m", name], {
        stdio: "ignore",
      });
    }
    await fs.writeFile(path.join(repository, "source.txt"), "source\n");
    execFileSync("git", ["-C", repository, "add", "source.txt"]);
    execFileSync("git", ["-C", repository, "commit", "-m", "source"], {
      stdio: "ignore",
    });

    // One staged add, one unstaged modification, one untracked file.
    await fs.writeFile(path.join(info.worktreePath, "staged.txt"), "new\n");
    execFileSync("git", ["-C", info.worktreePath, "add", "staged.txt"]);
    await fs.writeFile(path.join(info.worktreePath, "one.txt"), "changed\n");
    await fs.writeFile(path.join(info.worktreePath, "untracked.txt"), "u\n");

    const state = await instance.getManagementState(repository);
    const entry = state.entries.find(
      (candidate) => candidate.branchName === "feature/status"
    );
    assert.deepStrictEqual(entry?.sourceComparison, { ahead: 2, behind: 1 });
    assert.strictEqual(entry?.upstream, undefined);
    assert.deepStrictEqual(entry?.workingTree, {
      staged: { added: 1, modified: 0, deleted: 0 },
      unstaged: { added: 1, modified: 1, deleted: 0 },
      conflicted: 0,
    });

    const source = state.entries.find(
      (candidate) => candidate.branchName === state.sourceCheckoutBranch
    );
    assert.strictEqual(source?.sourceComparison, undefined);
    assert.deepStrictEqual(source?.workingTree, {
      staged: { added: 0, modified: 0, deleted: 0 },
      unstaged: { added: 0, modified: 0, deleted: 0 },
      conflicted: 0,
    });
  });

  test("reports upstream counts and marks a deleted remote branch gone", async () => {
    const { parent, repository } = await makeRepository("management-upstream");
    const remote = path.join(parent, "remote.git");
    execFileSync("git", ["init", "--bare", remote], { stdio: "ignore" });
    execFileSync("git", ["-C", repository, "remote", "add", "origin", remote]);
    execFileSync("git", ["-C", repository, "branch", "feature/upstream"]);
    execFileSync(
      "git",
      ["-C", repository, "push", "-u", "origin", "feature/upstream"],
      { stdio: "ignore" }
    );
    const info = await resolve(manager(parent), repository, "feature/upstream");
    await info.lease.release();

    let state = await manager(parent).getManagementState(repository);
    let entry = state.entries.find(
      (candidate) => candidate.branchName === "feature/upstream"
    );
    assert.deepStrictEqual(entry?.upstream, {
      label: "origin/feature/upstream",
      gone: false,
      ahead: 0,
      behind: 0,
    });
    assert.strictEqual(
      classifyWorktreeComparison({
        upstream: entry?.upstream,
        sourceBranch: "main",
        sourceUpstream: "origin/main",
      }),
      "pr"
    );

    execFileSync(
      "git",
      ["-C", repository, "push", "origin", ":feature/upstream"],
      { stdio: "ignore" }
    );
    execFileSync("git", ["-C", repository, "fetch", "--prune", "origin"], {
      stdio: "ignore",
    });
    state = await manager(parent).getManagementState(repository);
    entry = state.entries.find(
      (candidate) => candidate.branchName === "feature/upstream"
    );
    assert.deepStrictEqual(entry?.upstream, {
      label: "origin/feature/upstream",
      gone: true,
    });

    assert.strictEqual(
      classifyWorktreeComparison({
        upstream: entry?.upstream,
        sourceBranch: "main",
        sourceUpstream: "origin/main",
      }),
      "pr"
    );
    assert.strictEqual(
      classifyWorktreeComparison({
        upstream: { label: "origin/main", gone: false },
        sourceBranch: "main",
        sourceUpstream: "origin/main",
      }),
      "local"
    );
    assert.strictEqual(
      classifyWorktreeComparison({ upstream: undefined, sourceBranch: "main" }),
      "local"
    );
  });

  test("syncs a named worktree with the source checkout in both directions", async () => {
    const { parent, repository } = await makeRepository("sync-basic");
    const instance = manager(parent);
    const sourceBranchName = execFileSync(
      "git",
      ["-C", repository, "branch", "--show-current"],
      { encoding: "utf8" }
    ).trim();
    execFileSync("git", ["-C", repository, "branch", "feature/sync"]);
    const info = await resolve(instance, repository, "feature/sync");
    await info.lease.release();

    await fs.writeFile(
      path.join(info.worktreePath, "worktree-file.txt"),
      "from worktree\n"
    );
    execFileSync("git", ["-C", info.worktreePath, "add", "worktree-file.txt"]);
    execFileSync(
      "git",
      ["-C", info.worktreePath, "commit", "-m", "worktree change"],
      { stdio: "ignore" }
    );

    await fs.writeFile(
      path.join(repository, "source-file.txt"),
      "from source\n"
    );
    execFileSync("git", ["-C", repository, "add", "source-file.txt"]);
    execFileSync("git", ["-C", repository, "commit", "-m", "source change"], {
      stdio: "ignore",
    });

    const result = await instance.syncNamedWorktree({
      sourceCheckoutRoot: repository,
      worktreePath: info.worktreePath,
    });

    assert.strictEqual(result.sourceBranch, sourceBranchName);
    assert.strictEqual(result.worktreeBranch, "feature/sync");
    assert.strictEqual(result.intoSource.mergeOutcome, "merge-commit");
    // By the time this direction runs, `intoSource` has already landed a
    // merge commit on main containing both branches' changes, so bringing
    // main back into the worktree branch is a trivial fast-forward rather
    // than a second merge commit.
    assert.strictEqual(result.intoWorktree.mergeOutcome, "fast-forward");

    const exists = async (target: string) =>
      fs.stat(target).then(
        () => true,
        () => false
      );
    assert.strictEqual(
      await exists(path.join(repository, "worktree-file.txt")),
      true
    );
    assert.strictEqual(
      await exists(path.join(info.worktreePath, "source-file.txt")),
      true
    );
  });

  test("refuses two-way sync for a PR branch", async () => {
    const { parent, repository } = await makeRepository("sync-pr-refusal");
    const remote = path.join(parent, "remote.git");
    execFileSync("git", ["init", "--bare", remote], { stdio: "ignore" });
    execFileSync("git", ["-C", repository, "remote", "add", "origin", remote]);
    execFileSync("git", ["-C", repository, "branch", "feature/pr"]);
    execFileSync(
      "git",
      ["-C", repository, "push", "-u", "origin", "feature/pr"],
      { stdio: "ignore" }
    );
    const instance = manager(parent);
    const info = await resolve(instance, repository, "feature/pr");
    await info.lease.release();
    await assert.rejects(
      instance.syncNamedWorktree({
        sourceCheckoutRoot: repository,
        worktreePath: info.worktreePath,
      }),
      /Cannot sync PR branch.*Use Update from/
    );
  });

  test("refuses two-way sync for a PR branch without a tracking ref", async () => {
    const { parent, repository } = await makeRepository("sync-pr-unresolved");
    execFileSync("git", ["-C", repository, "branch", "feature/pr-unresolved"]);
    execFileSync("git", [
      "-C",
      repository,
      "config",
      "branch.feature/pr-unresolved.remote",
      "https://github.com/fork/repo.git",
    ]);
    execFileSync("git", [
      "-C",
      repository,
      "config",
      "branch.feature/pr-unresolved.merge",
      "refs/heads/feature",
    ]);
    const instance = manager(parent);
    const info = await resolve(instance, repository, "feature/pr-unresolved");
    await info.lease.release();
    await assert.rejects(
      instance.syncNamedWorktree({
        sourceCheckoutRoot: repository,
        worktreePath: info.worktreePath,
      }),
      /Cannot sync PR branch.*Use Update from/
    );
  });

  test("updates a named worktree from source without changing the source branch", async () => {
    const { parent, repository } = await makeRepository("update-from-source");
    const instance = manager(parent);
    const sourceBranch = execFileSync(
      "git",
      ["-C", repository, "branch", "--show-current"],
      { encoding: "utf8" }
    ).trim();
    execFileSync("git", ["-C", repository, "branch", "feature/update"]);
    const info = await resolve(instance, repository, "feature/update");
    await info.lease.release();
    await fs.writeFile(path.join(repository, "source-update.txt"), "source\n");
    execFileSync("git", ["-C", repository, "add", "source-update.txt"]);
    execFileSync("git", ["-C", repository, "commit", "-m", "source update"], {
      stdio: "ignore",
    });

    const outcome = await instance.updateNamedWorktreeFromSource({
      sourceCheckoutRoot: repository,
      worktreePath: info.worktreePath,
    });
    assert.strictEqual(outcome.mergeOutcome, "fast-forward");
    assert.strictEqual(
      await fs.readFile(
        path.join(info.worktreePath, "source-update.txt"),
        "utf8"
      ),
      "source\n"
    );
    assert.strictEqual(
      execFileSync("git", ["-C", repository, "branch", "--show-current"], {
        encoding: "utf8",
      }).trim(),
      sourceBranch
    );
  });

  test("blocks sync when the named worktree has uncommitted changes", async () => {
    const { parent, repository } = await makeRepository("sync-dirty");
    const instance = manager(parent);
    execFileSync("git", ["-C", repository, "branch", "feature/dirty"]);
    const info = await resolve(instance, repository, "feature/dirty");
    await info.lease.release();

    await fs.writeFile(
      path.join(info.worktreePath, "dirty.txt"),
      "uncommitted\n"
    );

    const result = await instance.syncNamedWorktree({
      sourceCheckoutRoot: repository,
      worktreePath: info.worktreePath,
    });

    assert.strictEqual(result.intoWorktree.mergeOutcome, "blocked");
    assert.match(result.intoWorktree.message ?? "", /uncommitted changes/);
  });

  test("refuses to sync a managed worktree", async () => {
    const { parent, repository } = await makeRepository("sync-managed-guard");
    const instance = manager(parent);
    const info = await ensureManaged(instance, repository);
    await info.lease.release();

    await assert.rejects(
      instance.syncNamedWorktree({
        sourceCheckoutRoot: repository,
        worktreePath: info.worktreePath,
      }),
      /workflow's own merge action/
    );
  });
});
