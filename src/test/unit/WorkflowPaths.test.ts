import * as assert from "assert";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { suite, test } from "mocha";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { validateBranchName } from "../../utils/GitUtils";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";
import type { RunRef, WorkflowKey } from "../../types/CtrlYokeTypes";
import {
  FINAL_STEP_PHASES,
  RUN_HISTORY_LOCATIONS,
} from "../../types/DashboardConstants";
import {
  initializeRunHistoryLocation,
  resetRunHistoryLocationForTests,
} from "../../utils/RunHistoryStoragePolicy";
import { projectStateRoot } from "../../utils/ProjectStatePaths";
import { childRunFilePath, runAddressFilePath } from "../helpers/childRunTree";

suite("WorkflowPaths", () => {
  test("child launch refuses colliding segments", () => {
    const link = {
      workflowKey: "root" as WorkflowKey,
      runRef: "run-2026-01-01T00-00-00-000Z" as RunRef,
      phase: FINAL_STEP_PHASES.QUEUE,
      stepId: "12345678-1234-0000-0000-000000000001",
    } as const;
    const steps = [
      { _runtime: { stepId: link.stepId } },
      { _runtime: { stepId: "12345678-1234-0000-0000-000000000002" } },
    ];
    assert.throws(
      () => WorkflowPaths.childLaunchTargetOf(link, steps),
      (error: Error) =>
        error.message.includes(link.stepId) &&
        error.message.includes(steps[1]._runtime.stepId)
    );
  });

  test("execution identities are stable and distinguish child paths", async () => {
    const root = {
      workflowKey: "root" as WorkflowKey,
      runRef: "run-2026-01-01T00-00-00-000Z" as RunRef,
    };
    const first = WorkflowPaths.childAddressOf(root, [
      { segment: "step", attempt: 1 },
    ]);
    const second = WorkflowPaths.childAddressOf(root, [
      { segment: "step", attempt: 2 },
    ]);
    assert.deepStrictEqual(WorkflowPaths.runExecutionIdentity(root), root);
    const identity = WorkflowPaths.runExecutionIdentity(first);
    assert.deepStrictEqual(identity, WorkflowPaths.runExecutionIdentity(first));
    assert.notDeepStrictEqual(
      identity,
      WorkflowPaths.runExecutionIdentity(second)
    );
    await validateBranchName(identity.runRef);
  });

  test("bookmarks resolve inside the addressed root or child run directory", () => {
    const root = {
      workflowKey: "root" as WorkflowKey,
      runRef: "run-2026-01-01T00-00-00-000Z" as RunRef,
    };
    const child = WorkflowPaths.childAddressOf(root, [
      { segment: "step", attempt: 1 },
    ]);
    const rootPath = WorkflowPaths.runAddressBookmarksPath("/state", root);
    const childPath = WorkflowPaths.runAddressBookmarksPath("/state", child);
    assert.ok(
      rootPath.endsWith(
        path.join("run-2026-01-01T00-00-00-000Z", "bookmarks.json")
      )
    );
    assert.ok(childPath.includes(path.join("children", "step")));
    assert.ok(childPath.endsWith("bookmarks.json"));
    assert.notStrictEqual(path.dirname(rootPath), path.dirname(childPath));
  });

  suite("assertValidWorkflowKey / assertValidRunRef", () => {
    test("accepts a well-formed workflowKey", () => {
      assert.doesNotThrow(() =>
        WorkflowPaths.assertValidWorkflowKey("my-workflow-2026-07-20T10-30-00")
      );
    });

    test("rejects traversal, separators, and dot segments", () => {
      for (const bad of ["..", ".", "a/b", "a\\b", "../escape", ""]) {
        assert.throws(() => WorkflowPaths.assertValidWorkflowKey(bad));
      }
    });

    test("rejects Windows-reserved device names", () => {
      for (const bad of ["con", "CON", "nul", "com1", "lpt9"]) {
        assert.throws(() => WorkflowPaths.assertValidWorkflowKey(bad));
      }
    });

    test("accepts a well-formed runRef and round-trips its timestamp", () => {
      const runRef = WorkflowPaths.formatRunRef(1_753_000_000_000);
      assert.doesNotThrow(() => WorkflowPaths.assertValidRunRef(runRef));
      assert.strictEqual(
        WorkflowPaths.parseRunRefTimestamp(runRef),
        1_753_000_000_000
      );
    });

    test("rejects a runRef with the wrong grammar", () => {
      for (const bad of ["run-not-a-timestamp", "runrun-2026", "run-"]) {
        assert.throws(() => WorkflowPaths.assertValidRunRef(bad));
      }
    });
  });

  suite("path construction and containment", () => {
    const workspaceRoot = path.join("C:", "dev", "some-workspace");
    const workflowKey = "my-workflow-2026-07-20T10-30-00" as WorkflowKey;
    const runRef = "run-2026-07-20T10-30-00-000Z" as RunRef;

    test("builds the expected layout paths", () => {
      const runsRoot = WorkflowPaths.runsRoot(workspaceRoot);
      assert.strictEqual(
        WorkflowPaths.lineageDir(workspaceRoot, workflowKey),
        path.join(runsRoot, workflowKey)
      );
      assert.strictEqual(
        WorkflowPaths.descriptorPath(workspaceRoot, workflowKey),
        path.join(runsRoot, workflowKey, "workflow.json")
      );
      assert.strictEqual(
        WorkflowPaths.draftFilePath(workspaceRoot, workflowKey),
        path.join(runsRoot, workflowKey, "draft", "workflow.ctrlyoke.json")
      );
      assert.strictEqual(
        WorkflowPaths.runFilePath(workspaceRoot, workflowKey, runRef),
        path.join(runsRoot, workflowKey, runRef, "workflow.ctrlyoke.json")
      );
      assert.strictEqual(
        WorkflowPaths.manifestPath(workspaceRoot, workflowKey, runRef),
        path.join(runsRoot, workflowKey, runRef, "manifest.json")
      );
      assert.strictEqual(
        WorkflowPaths.eventsPath(workspaceRoot, workflowKey, runRef),
        path.join(runsRoot, workflowKey, runRef, "events.jsonl")
      );
      assert.strictEqual(
        WorkflowPaths.runnerLockPath(workspaceRoot, workflowKey),
        path.join(runsRoot, workflowKey, "runner.json")
      );
    });

    test("rejects a workflowKey that would escape the runs root", () => {
      assert.throws(() =>
        WorkflowPaths.lineageDir(workspaceRoot, "../../escape" as WorkflowKey)
      );
    });
  });

  suite("runArtifactStem", () => {
    const workspaceRoot = path.join("C:", "dev", "some-workspace");
    const workflowKey = "my-workflow-2026-07-20T10-30-00" as WorkflowKey;
    const firstRun = "run-2026-07-20T10-30-00-000Z" as RunRef;
    const secondRun = "run-2026-07-20T10-31-00-000Z" as RunRef;

    test("distinguishes run files and the draft working file", () => {
      const first = WorkflowPaths.runArtifactStem(
        WorkflowPaths.runFilePath(workspaceRoot, workflowKey, firstRun)
      );
      const second = WorkflowPaths.runArtifactStem(
        WorkflowPaths.runFilePath(workspaceRoot, workflowKey, secondRun)
      );
      const draft = WorkflowPaths.runArtifactStem(
        WorkflowPaths.draftFilePath(workspaceRoot, workflowKey)
      );

      assert.strictEqual(first, `${workflowKey}-${firstRun}`);
      assert.strictEqual(second, `${workflowKey}-${secondRun}`);
      assert.strictEqual(draft, `${workflowKey}-draft`);
      assert.strictEqual(new Set([first, second, draft]).size, 3);
    });

    test("returns a stable safe stem for nonstandard working-file paths", () => {
      const first = WorkflowPaths.runArtifactStem(
        path.join(workspaceRoot, "workflow.ctrlyoke.json")
      );
      assert.strictEqual(
        first,
        WorkflowPaths.runArtifactStem(
          path.join(workspaceRoot, ".", "workflow.ctrlyoke.json")
        )
      );
      assert.match(first, /^[a-f0-9]{16}$/);
    });
  });

  suite("parseRunFilePath / parseRunArtifactPath", () => {
    const workspaceRoot = path.join("C:", "dev", "some-workspace");
    const workflowKey = "my-workflow-2026-07-20T10-30-00" as WorkflowKey;
    const runRef = "run-2026-07-20T10-30-00-000Z" as RunRef;

    test("round-trips a run definition file path", () => {
      const filePath = WorkflowPaths.runFilePath(
        workspaceRoot,
        workflowKey,
        runRef
      );
      const parsed = WorkflowPaths.parseRunFilePath(workspaceRoot, filePath);
      assert.deepStrictEqual(parsed, { workflowKey, runRef });
    });

    test("round-trips a run artifact (manifest) path", () => {
      const filePath = WorkflowPaths.manifestPath(
        workspaceRoot,
        workflowKey,
        runRef
      );
      const parsed = WorkflowPaths.parseRunArtifactPath(
        workspaceRoot,
        filePath
      );
      assert.deepStrictEqual(parsed, {
        workflowKey,
        runRef,
        fileName: "manifest.json",
      });
    });

    test("returns undefined for a draft file path (not parseRunFilePath's shape)", () => {
      const filePath = WorkflowPaths.draftFilePath(workspaceRoot, workflowKey);
      assert.strictEqual(
        WorkflowPaths.parseRunFilePath(workspaceRoot, filePath),
        undefined
      );
    });

    test("returns undefined for a path outside the runs root", () => {
      const outside = path.join(workspaceRoot, "somewhere-else", "file.json");
      assert.strictEqual(
        WorkflowPaths.parseRunFilePath(workspaceRoot, outside),
        undefined
      );
      assert.strictEqual(
        WorkflowPaths.parseRunArtifactPath(workspaceRoot, outside),
        undefined
      );
    });

    test("returns undefined for a symlink-style traversal attempt", () => {
      const traversal = path.join(
        workspaceRoot,
        ".ctrlyoke",
        ".runs",
        "..",
        "..",
        "outside.json"
      );
      assert.strictEqual(
        WorkflowPaths.parseRunArtifactPath(workspaceRoot, traversal),
        undefined
      );
    });
  });

  suite("allocateWorkflowKey", () => {
    let workspaceRoot: string;

    setup(async () => {
      workspaceRoot = await fs.mkdtemp(
        path.join(os.tmpdir(), "ctrlyoke-workflow-paths-")
      );
    });

    teardown(async () => {
      await fs.rm(workspaceRoot, { recursive: true, force: true });
    });

    test("mints a slugified key and exclusively creates its lineage directory", async () => {
      const key = await WorkflowPaths.allocateWorkflowKey(
        workspaceRoot,
        "My Cool Workflow.ctrlyoke.json"
      );
      assert.match(key, /^my-cool-workflow-\d{4}-\d{2}-\d{2}T[\d-]+$/);
      const stat = await fs.stat(WorkflowPaths.lineageDir(workspaceRoot, key));
      assert.ok(stat.isDirectory());
    });

    test("retries with an advancing timestamp on collision", async () => {
      const fixedNow = () => 1_753_000_000_000;
      const first = await WorkflowPaths.allocateWorkflowKey(
        workspaceRoot,
        "same-name",
        fixedNow
      );
      const second = await WorkflowPaths.allocateWorkflowKey(
        workspaceRoot,
        "same-name",
        fixedNow
      );
      assert.notStrictEqual(first, second);
      const firstStat = await fs.stat(
        WorkflowPaths.lineageDir(workspaceRoot, first)
      );
      const secondStat = await fs.stat(
        WorkflowPaths.lineageDir(workspaceRoot, second)
      );
      assert.ok(firstStat.isDirectory());
      assert.ok(secondStat.isDirectory());
    });
  });

  suite("run-history location", () => {
    const stateRoot = path.join("C:", "dev", "some-workspace");

    setup(() => {
      resetRunHistoryLocationForTests();
    });

    teardown(() => {
      resetRunHistoryLocationForTests();
      initializeRunHistoryLocation(RUN_HISTORY_LOCATIONS.USER);
    });

    test("uses the project directory in user mode", () => {
      initializeRunHistoryLocation(RUN_HISTORY_LOCATIONS.USER);
      assert.strictEqual(
        WorkflowPaths.runsRoot(stateRoot),
        path.join(
          projectStateRoot(stateRoot, RUN_HISTORY_LOCATIONS.USER),
          ".runs"
        )
      );
    });

    test("preserves today's workspace layout in workspace mode", () => {
      initializeRunHistoryLocation(RUN_HISTORY_LOCATIONS.WORKSPACE);
      assert.strictEqual(
        WorkflowPaths.runsRoot(stateRoot),
        path.join(stateRoot, ".ctrlyoke", ".runs")
      );
    });
  });
});

suite("child run paths", () => {
  const key = "workflow" as WorkflowKey;
  const ref = "run-2026-07-20T10-30-00-000Z" as RunRef;
  const childPath = [
    { segment: "final-2", attempt: 1 },
    { segment: "p3.2", attempt: 2 },
  ];
  test("builds nested artifacts and keeps old parsers isolated", () => {
    const root = path.join(os.tmpdir(), "child-path-test");
    const file = childRunFilePath(root, key, ref, childPath);
    assert.deepStrictEqual(WorkflowPaths.parseRunTreeArtifactPath(root, file), {
      workflowKey: key,
      runRef: ref,
      childPath,
      fileName: WorkflowPaths.WORKING_FILE_NAME,
    });
    assert.deepStrictEqual(
      WorkflowPaths.parseTreeWorkingFileAddressFromPath(file),
      { workflowKey: key, runRef: ref, childPath }
    );
    assert.strictEqual(
      WorkflowPaths.parseRunArtifactPath(root, file),
      undefined
    );
    assert.strictEqual(WorkflowPaths.parseRunFilePath(root, file), undefined);
    assert.strictEqual(
      WorkflowPaths.parseWorkingFileAddressFromPath(file),
      undefined
    );
    assert.deepStrictEqual(
      WorkflowPaths.definitionAnchorLayout(file),
      WorkflowPaths.childDefinitionAnchorLayout(file)
    );
    const anchor = WorkflowPaths.childDefinitionAnchorLayout(file);
    assert.ok(anchor);
    assert.ok(
      anchor.anchorPath.endsWith(
        path.join(
          key,
          ref,
          "children",
          "final-2",
          "1",
          "children",
          "p3.2",
          "2.json"
        )
      )
    );
    assert.notStrictEqual(
      anchor.anchorPath,
      WorkflowPaths.definitionAnchorLayout(
        WorkflowPaths.runFilePath(root, key, ref)
      )?.anchorPath
    );
    const malformed = path.join(
      WorkflowPaths.runDir(root, key, ref),
      "children",
      "p3",
      "0",
      WorkflowPaths.WORKING_FILE_NAME
    );
    assert.strictEqual(
      WorkflowPaths.parseRunTreeArtifactPath(root, malformed),
      undefined
    );
    assert.strictEqual(
      WorkflowPaths.parseTreeWorkingFileAddressFromPath(malformed),
      undefined
    );

    assert.strictEqual(
      path.basename(WorkflowPaths.childManifestPath(root, key, ref, childPath)),
      "manifest.json"
    );
    assert.strictEqual(
      path.basename(WorkflowPaths.childEventsPath(root, key, ref, childPath)),
      "events.jsonl"
    );
    assert.strictEqual(
      path.basename(
        WorkflowPaths.childLiveUsagePath(root, key, ref, childPath)
      ),
      "live-usage.json"
    );
    for (const segment of ["..", "a/b", "a\\b", "final-0"])
      assert.throws(() =>
        WorkflowPaths.childRunDir(root, key, ref, [{ segment, attempt: 1 }])
      );
  });
  test("addresses nested runs and rejects untrusted paths", () => {
    const root = path.join(os.tmpdir(), "address-root");
    const address = {
      workflowKey: key,
      runRef: ref,
      child: [childPath[0], childPath[1]] as const,
    };
    const file = runAddressFilePath(root, address);
    assert.deepStrictEqual(
      WorkflowPaths.parseRunAddressFromWorkingFile(root, file),
      address
    );
    assert.strictEqual(
      WorkflowPaths.runAddressDir(root, address),
      path.dirname(file)
    );
    assert.strictEqual(
      WorkflowPaths.runAddressManifestPath(root, address),
      WorkflowPaths.childManifestPath(root, key, ref, childPath)
    );
    assert.strictEqual(
      WorkflowPaths.runAddressEventsPath(root, address),
      WorkflowPaths.childEventsPath(root, key, ref, childPath)
    );
    assert.strictEqual(
      WorkflowPaths.runAddressLiveUsagePath(root, address),
      WorkflowPaths.childLiveUsagePath(root, key, ref, childPath)
    );
    assert.deepStrictEqual(WorkflowPaths.parentAddressOf(address), {
      workflowKey: key,
      runRef: ref,
      child: [childPath[0]],
    });
    assert.deepStrictEqual(WorkflowPaths.parentLinkOf(address), {
      workflowKey: key,
      runRef: ref,
      child: [childPath[0]],
      phase: "queue",
      stepId: "p3.2",
    });
    const first = {
      workflowKey: key,
      runRef: ref,
      child: [childPath[0]] as const,
    };
    assert.deepStrictEqual(WorkflowPaths.parentAddressOf(first), {
      workflowKey: key,
      runRef: ref,
    });
    assert.deepStrictEqual(WorkflowPaths.parentLinkOf(first), {
      workflowKey: key,
      runRef: ref,
      phase: "finalStep",
      loopIndex: 1,
    });
    assert.strictEqual(
      WorkflowPaths.parseRunAddressFromWorkingFile(
        path.join(root, "other"),
        file
      ),
      undefined
    );
    assert.strictEqual(
      WorkflowPaths.parseRunAddressFromWorkingFile(
        root,
        path
          .join(path.dirname(file), "..", "2", WorkflowPaths.WORKING_FILE_NAME)
          .replace(
            `${path.sep}2${path.sep}${WorkflowPaths.WORKING_FILE_NAME}`,
            `${path.sep}..${path.sep}2${path.sep}${WorkflowPaths.WORKING_FILE_NAME}`
          )
      ),
      undefined
    );
    const top = { workflowKey: key, runRef: ref };
    assert.deepStrictEqual(
      WorkflowPaths.parseRunAddressFromWorkingFile(
        root,
        runAddressFilePath(root, top)
      ),
      top
    );
  });
  test("tolerates a segment disappearing during a scan", async () => {
    const root = makeTempDir("ctrlyoke-child-vanish-");
    try {
      const first = path.join(root, "children", "p1", "1");
      const second = path.join(root, "children", "p2", "1");
      await fs.mkdir(first, { recursive: true });
      await fs.mkdir(second, { recursive: true });
      const iterator = WorkflowPaths.listChildRunDirs(root);
      const item = await iterator.next();
      assert.strictEqual(item.done, false);
      await fs.rm(path.join(root, "children"), {
        recursive: true,
        force: true,
      });
      assert.strictEqual((await iterator.next()).done, true);
    } finally {
      removeTempDir(root);
    }
  });
  test("enumerates only valid nested attempt directories", async () => {
    const root = makeTempDir("ctrlyoke-child-path-");
    try {
      const parent = path.join(root, "run");
      const empty = [];
      for await (const entry of WorkflowPaths.listChildRunDirs(parent))
        empty.push(entry);
      assert.deepStrictEqual(empty, []);
      const first = path.join(parent, "children", "p3", "1");
      const nested = path.join(first, "children", "final-2", "2");
      await fs.mkdir(nested, { recursive: true });
      await fs.mkdir(path.join(parent, "children", "final-0", "1"), {
        recursive: true,
      });
      await fs.mkdir(path.join(parent, "children", "p3", "01"), {
        recursive: true,
      });
      const entries = [];
      for await (const entry of WorkflowPaths.listChildRunDirs(parent))
        entries.push(entry);
      assert.deepStrictEqual(entries, [
        { path: [{ segment: "p3", attempt: 1 }], dir: first },
        {
          path: [
            { segment: "p3", attempt: 1 },
            { segment: "final-2", attempt: 2 },
          ],
          dir: nested,
        },
      ]);
    } finally {
      removeTempDir(root);
    }
  });
});
