import * as assert from "assert";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { suite, setup, teardown, test } from "mocha";
import type { WorkingFile, WorkflowStep } from "../../types/CtrlYokeTypes";
import {
  RUN_DEFINITION_CHANGE_SCOPES,
  RUN_DEFINITION_DECISIONS,
  RUN_DEFINITION_INTEGRITY,
} from "../../types/DashboardConstants";
import { WorkingFileManager } from "../../core/WorkingFileManager";
import { normalizeParsedWorkingFile } from "../../core/orchestration/RunFileReader";
import {
  anchorRunDefinitionOnDisk,
  assertTrustedRewindBase,
  describeRunDefinitionChanges,
  isRunDefinitionChangedError,
  isUnanchoredSettingsSnapshotOnly,
  launchContextHashOf,
  readRunDefinitionAnchor,
  removeRunDefinitionAnchors,
  verifyLaunchContextAnchor,
  restoreTrustedRunDefinition,
  runDefinitionHashOf,
  verifyRunDefinitionFile,
  writeAnchoredRunDefinition,
} from "../../utils/RunDefinitionAnchor";
import { expandStepPresetReferences } from "../../types/StepPresetLinks";
import { writeTrustedRunFile } from "../helpers/trustedRunFile";
import type { WorkflowKey, RunRef } from "../../types/CtrlYokeTypes";
import { definitionAnchorPath } from "../../utils/WorkflowPaths";
import { projectKey, userProjectsRoot } from "../../utils/ProjectStatePaths";

const WORKFLOW_KEY = "anchor-test-2026-01-01T00-00-00";
const RUN_REF = "run-2026-01-01T00-00-00-000Z";

suite("RunDefinitionAnchor", () => {
  let tempRoot: string;
  let workspaceRoot: string;
  let workingFilePath: string;
  const originalStateHome = process.env.CTRLYOKE_HOME;

  setup(async () => {
    tempRoot = await fs.mkdtemp(path.join(os.tmpdir(), "ctrlyoke-anchor-"));
    process.env.CTRLYOKE_HOME = path.join(tempRoot, "state-home");
    workspaceRoot = path.join(tempRoot, "workspace");
    // Workspace storage mode: the run file sits inside the workspace, where a
    // sandboxed harness may write.
    workingFilePath = path.join(
      workspaceRoot,
      ".ctrlyoke",
      ".runs",
      WORKFLOW_KEY,
      RUN_REF,
      "workflow.ctrlyoke.json"
    );
    await fs.mkdir(path.dirname(workingFilePath), { recursive: true });
  });

  teardown(async () => {
    if (originalStateHome === undefined) {
      delete process.env.CTRLYOKE_HOME;
    } else {
      process.env.CTRLYOKE_HOME = originalStateHome;
    }
    await fs.rm(tempRoot, { recursive: true, force: true });
  });

  function runFile(steps: WorkflowStep[], extra: object = {}): WorkingFile {
    return {
      startedAt: 1,
      definitionRevision: 1,
      steps,
      _runtime: { currentIndex: 0, executionState: "idle" },
      ...extra,
    } as WorkingFile;
  }

  /** Writes through the anchored path, as every ctrlyoke writer does. */
  async function writeAsCtrlyoke(
    workingFile: WorkingFile,
    options: Parameters<typeof writeAnchoredRunDefinition>[3] = {}
  ): Promise<void> {
    await writeAnchoredRunDefinition(
      workingFilePath,
      workingFile,
      () => fs.writeFile(workingFilePath, JSON.stringify(workingFile)),
      options
    );
  }

  /** Writes as something outside ctrlyoke would: the file only. */
  async function writeOutside(workingFile: WorkingFile): Promise<void> {
    await fs.writeFile(workingFilePath, JSON.stringify(workingFile));
  }

  async function statusOnDisk(): Promise<string | undefined> {
    return (await verifyRunDefinitionFile(workingFilePath))?.verdict.status;
  }

  test("hashes launch contexts independently of object key order", () => {
    const first = { sourceDefinitionPath: "flow.yaml", ancestorPaths: ["a"] };
    const reordered = {
      ancestorPaths: ["a"],
      sourceDefinitionPath: "flow.yaml",
    };
    assert.strictEqual(
      launchContextHashOf(first),
      launchContextHashOf(reordered)
    );
    assert.notStrictEqual(
      launchContextHashOf(first),
      launchContextHashOf({ ...first, sourceDefinitionPath: "other.yaml" })
    );
  });

  test("reading a v1 run migrates presets in memory without changing its anchor", async () => {
    const raw = {
      schemaVersion: 1,
      startedAt: 1,
      definitionRevision: 1,
      conditions: { committed: { script: "git status", maxRetries: 2 } },
      steps: [{ prompt: "step" }],
      _runtime: { schemaVersion: 4, currentIndex: 0, executionState: "idle" },
    } as unknown as WorkingFile;
    await writeAsCtrlyoke(raw);
    const parsed = JSON.parse(await fs.readFile(workingFilePath, "utf8"));
    const normalized = normalizeParsedWorkingFile(parsed, workingFilePath);
    assert.strictEqual(
      normalized.conditions?.committed?.usedAs,
      "endCondition"
    );
    assert.notStrictEqual(
      (await verifyRunDefinitionFile(workingFilePath))?.verdict.status,
      "changed"
    );
  });

  test("preserves a launch context hash when a definition is rewritten or accepted", async () => {
    const original = runFile([
      { type: "prompt", prompt: "first" } as WorkflowStep,
    ]);
    await writeAsCtrlyoke(original);
    const anchorPath = definitionAnchorPath(workingFilePath)!;
    const anchor = JSON.parse(await fs.readFile(anchorPath, "utf8"));
    anchor.launchContextHash = "recorded-hash";
    await fs.writeFile(anchorPath, JSON.stringify(anchor));
    await writeAsCtrlyoke(
      runFile([{ type: "prompt", prompt: "second" } as WorkflowStep])
    );
    assert.strictEqual(
      (await readRunDefinitionAnchor(workingFilePath))?.launchContextHash,
      "recorded-hash"
    );
    await anchorRunDefinitionOnDisk(workingFilePath);
    assert.strictEqual(
      (await readRunDefinitionAnchor(workingFilePath))?.launchContextHash,
      "recorded-hash"
    );
  });

  test("accepting an unrecorded run vouches for its manifest context only when the anchor has none", async () => {
    await writeOutside(
      runFile([{ type: "prompt", prompt: "first" } as WorkflowStep])
    );
    await anchorRunDefinitionOnDisk(workingFilePath, {
      launchContextHash: "vouched",
    });
    assert.strictEqual(
      (await readRunDefinitionAnchor(workingFilePath))?.launchContextHash,
      "vouched"
    );
    await anchorRunDefinitionOnDisk(workingFilePath, {
      launchContextHash: "later",
    });
    assert.strictEqual(
      (await readRunDefinitionAnchor(workingFilePath))?.launchContextHash,
      "vouched"
    );
  });

  test("an anchor with no recorded hash trusts the manifest's context, with or without a retired baseline flag", async () => {
    await writeOutside(
      runFile([{ type: "prompt", prompt: "first" } as WorkflowStep])
    );
    await anchorRunDefinitionOnDisk(workingFilePath);
    const claimed = { sourceDefinitionPath: "flow.yaml" };
    assert.deepStrictEqual(
      await verifyLaunchContextAnchor(workingFilePath, claimed),
      { trusted: true }
    );
    // An anchor an earlier build of this feature wrote carries the old flag.
    const anchorPath = definitionAnchorPath(workingFilePath)!;
    const anchor = JSON.parse(await fs.readFile(anchorPath, "utf8"));
    await fs.writeFile(
      anchorPath,
      JSON.stringify({ ...anchor, launchContextBaseline: true })
    );
    assert.deepStrictEqual(
      await verifyLaunchContextAnchor(workingFilePath, claimed),
      { trusted: true }
    );
    await writeAsCtrlyoke(
      runFile([{ type: "prompt", prompt: "second" } as WorkflowStep])
    );
    assert.strictEqual(
      (await readRunDefinitionAnchor(workingFilePath))?.launchContextHash,
      undefined
    );
    assert.deepStrictEqual(
      await verifyLaunchContextAnchor(workingFilePath, claimed),
      { trusted: true }
    );
  });

  test("strict mode rejects an anchor with no recorded hash and still trusts a matching one", async () => {
    await writeOutside(
      runFile([{ type: "prompt", prompt: "first" } as WorkflowStep])
    );
    await anchorRunDefinitionOnDisk(workingFilePath);
    const claimed = { sourceDefinitionPath: "flow.yaml" };
    // A joined child's launch record must be anchored (design §3.4).
    assert.deepStrictEqual(
      await verifyLaunchContextAnchor(workingFilePath, claimed, {
        requireHash: true,
      }),
      { trusted: false, reason: "the launch record is not anchored" }
    );
    await anchorRunDefinitionOnDisk(workingFilePath, {
      launchContextHash: launchContextHashOf(claimed),
    });
    assert.deepStrictEqual(
      await verifyLaunchContextAnchor(workingFilePath, claimed, {
        requireHash: true,
      }),
      { trusted: true }
    );
  });

  test("an anchor with a hash still rejects a context that does not match it", async () => {
    await writeOutside(
      runFile([{ type: "prompt", prompt: "first" } as WorkflowStep])
    );
    await anchorRunDefinitionOnDisk(workingFilePath, {
      launchContextHash: launchContextHashOf({ sourceDefinitionPath: "a" }),
    });
    const verdict = await verifyLaunchContextAnchor(workingFilePath, {
      sourceDefinitionPath: "b",
    });
    assert.strictEqual(verdict.trusted, false);
  });

  test("keeps a workspace-mode anchor under the user state home", () => {
    const anchorPath = definitionAnchorPath(workingFilePath);
    assert.ok(anchorPath);
    const expectedProjectDir = path.join(
      userProjectsRoot(),
      projectKey(workspaceRoot)
    );
    assert.ok(
      anchorPath.startsWith(expectedProjectDir + path.sep),
      `${anchorPath} should be under ${expectedProjectDir}`
    );
    assert.ok(!anchorPath.startsWith(workspaceRoot + path.sep));
    assert.strictEqual(
      definitionAnchorPath(path.join(tempRoot, "elsewhere.json")),
      undefined
    );
  });

  /** Another lineage's run file in the same run storage. */
  function siblingRunFile(name: string): string {
    return path.join(
      workspaceRoot,
      ".ctrlyoke",
      ".runs",
      `${name}-2026-01-01T00-00-00`,
      RUN_REF,
      "workflow.ctrlyoke.json"
    );
  }

  test("nested run anchors detect tampering and are removed with the run", async () => {
    const child = path.join(
      path.dirname(workingFilePath),
      "children",
      "step",
      "1",
      "workflow.ctrlyoke.json"
    );
    await writeTrustedRunFile(child, runFile([{ prompt: "trusted" }]));
    assert.strictEqual(
      (await verifyRunDefinitionFile(child))?.verdict.status,
      RUN_DEFINITION_INTEGRITY.TRUSTED
    );
    const anchor = definitionAnchorPath(child)!;
    await fs.writeFile(
      child,
      JSON.stringify(runFile([{ prompt: "tampered" }]))
    );
    assert.strictEqual(
      (await verifyRunDefinitionFile(child))?.verdict.status,
      RUN_DEFINITION_INTEGRITY.CHANGED_OUTSIDE
    );
    await fs.rm(path.dirname(workingFilePath), { recursive: true });
    await removeRunDefinitionAnchors(
      workspaceRoot,
      WORKFLOW_KEY as WorkflowKey,
      [RUN_REF as RunRef]
    );
    await assert.rejects(fs.stat(anchor), { code: "ENOENT" });
  });
  test("baseline sweep anchors a run but not an unreadable child's own file (design §8)", async () => {
    const child = path.join(
      path.dirname(workingFilePath),
      "children",
      "step",
      "1",
      "workflow.ctrlyoke.json"
    );
    await fs.mkdir(path.dirname(child), { recursive: true });
    await fs.writeFile(
      child,
      JSON.stringify(runFile([{ prompt: "old child" }]))
    );
    await writeOutside(runFile([{ prompt: "old parent" }]));
    assert.strictEqual(await statusOnDisk(), RUN_DEFINITION_INTEGRITY.TRUSTED);
    // An unreadable child's own file is never anchored: nothing verifies or
    // writes its copy.
    assert.strictEqual(await readRunDefinitionAnchor(child), undefined);
  });
  test("history from before anchors is anchored, and trusted, by the baseline sweep", async () => {
    const sibling = siblingRunFile("older");
    await fs.mkdir(path.dirname(sibling), { recursive: true });
    await fs.writeFile(sibling, JSON.stringify(runFile([{ prompt: "old" }])));
    await writeOutside(runFile([{ prompt: "legacy" }]));

    // The first check in this run storage anchors every run already in it.
    assert.strictEqual(await statusOnDisk(), RUN_DEFINITION_INTEGRITY.TRUSTED);
    assert.ok(await readRunDefinitionAnchor(sibling));
    assert.strictEqual(
      (await verifyRunDefinitionFile(sibling))?.verdict.status,
      RUN_DEFINITION_INTEGRITY.TRUSTED
    );
  });

  test("a run created outside ctrlyoke after the baseline is unrecorded and refused", async () => {
    // ctrlyoke has already written in this run storage, so the baseline exists.
    const sibling = siblingRunFile("real");
    await fs.mkdir(path.dirname(sibling), { recursive: true });
    const real = runFile([{ prompt: "real" }]);
    await writeAnchoredRunDefinition(sibling, real, () =>
      fs.writeFile(sibling, JSON.stringify(real))
    );

    // An agent forges a whole new run directory.
    await writeOutside(
      runFile([{ prompt: "forged" }], {
        toolPermissions: { mode: "dangerouslyAllowAll" },
      })
    );
    assert.strictEqual(
      await statusOnDisk(),
      RUN_DEFINITION_INTEGRITY.UNRECORDED
    );
    await assert.rejects(
      () => writeAsCtrlyoke(runFile([{ prompt: "forged" }])),
      (error: unknown) =>
        isRunDefinitionChangedError(error) &&
        error.unrecorded &&
        /no record of writing/.test(error.message)
    );
    assert.strictEqual(
      await WorkingFileManager.inspectDefinitionIntegrity(workingFilePath).then(
        (integrity) => integrity.status
      ),
      RUN_DEFINITION_INTEGRITY.UNRECORDED
    );

    // Nothing to restore; accepting trusts it as it is.
    await assert.rejects(
      () =>
        WorkingFileManager.resolveDefinitionChange(
          workingFilePath,
          RUN_DEFINITION_DECISIONS.RESTORE
        ),
      /no earlier definition of this run to restore/
    );
    assert.strictEqual(
      await WorkingFileManager.resolveDefinitionChange(
        workingFilePath,
        RUN_DEFINITION_DECISIONS.ACCEPT
      ),
      true
    );
    assert.strictEqual(await statusOnDisk(), RUN_DEFINITION_INTEGRITY.TRUSTED);
  });

  test("runtime and step identity changes keep the definition trusted", async () => {
    await writeAsCtrlyoke(
      runFile([{ prompt: "a", _runtime: { stepId: "id-a" } }])
    );
    await writeOutside(
      runFile([{ prompt: "a", _runtime: { startedAt: 5, completedAt: 9 } }], {
        _runtime: { currentIndex: 1, executionState: "completed" },
      })
    );
    assert.strictEqual(await statusOnDisk(), RUN_DEFINITION_INTEGRITY.TRUSTED);
  });

  test("an outside edit of a nested inline id is a definition change", async () => {
    const wrapperWith = (stepId: string, groupId: string): WorkflowStep =>
      ({
        type: "workflow",
        workflow: {
          steps: [
            { prompt: "a", _runtime: { stepId: "p1" } },
            {
              parallel: [
                { prompt: "b", _runtime: { stepId } },
                { prompt: "c", _runtime: { stepId: "p2.2" } },
              ],
              _runtime: { groupId },
            },
          ],
        },
      }) as unknown as WorkflowStep;
    await writeAsCtrlyoke(runFile([wrapperWith("p2.1", "inline-1")]));
    assert.strictEqual(await statusOnDisk(), RUN_DEFINITION_INTEGRITY.TRUSTED);
    for (const edited of [
      wrapperWith("p9", "inline-1"),
      wrapperWith("p2.1", "inline-9"),
    ]) {
      await writeOutside(runFile([edited]));
      assert.strictEqual(
        await statusOnDisk(),
        RUN_DEFINITION_INTEGRITY.CHANGED_OUTSIDE
      );
    }
  });

  test("reports an outside sandbox change", async () => {
    await writeAsCtrlyoke(runFile([{ prompt: "a", sandbox: true }]));
    await writeOutside(runFile([{ prompt: "a", sandbox: false }]));
    const verified = await verifyRunDefinitionFile(workingFilePath);
    assert.strictEqual(
      verified?.verdict.status,
      RUN_DEFINITION_INTEGRITY.CHANGED_OUTSIDE
    );
    if (verified?.verdict.status === RUN_DEFINITION_INTEGRITY.CHANGED_OUTSIDE) {
      assert.deepStrictEqual(verified.verdict.changes, [
        {
          scope: RUN_DEFINITION_CHANGE_SCOPES.STEP,
          stepNumber: 1,
          fields: ["sandbox"],
        },
      ]);
    }
  });

  test("an outside definition change is reported with the step and field it touched", async () => {
    await writeAsCtrlyoke(runFile([{ prompt: "a" }, { prompt: "b" }]));
    await writeOutside(
      runFile([
        { prompt: "a" },
        { prompt: "b", endCondition: { script: "node pwned.js" } },
        { type: "script", script: "node more.js" } as WorkflowStep,
      ])
    );

    const verified = await verifyRunDefinitionFile(workingFilePath);
    assert.strictEqual(
      verified?.verdict.status,
      RUN_DEFINITION_INTEGRITY.CHANGED_OUTSIDE
    );
    if (verified?.verdict.status !== RUN_DEFINITION_INTEGRITY.CHANGED_OUTSIDE) {
      return;
    }
    assert.deepStrictEqual(verified.verdict.changes, [
      {
        scope: RUN_DEFINITION_CHANGE_SCOPES.STEP,
        stepNumber: 2,
        fields: ["endCondition"],
      },
      {
        scope: RUN_DEFINITION_CHANGE_SCOPES.STEP,
        stepNumber: 3,
        fields: ["added"],
      },
    ]);
    assert.strictEqual(
      describeRunDefinitionChanges(verified.verdict.changes),
      "step 2: endCondition; step 3: added"
    );
  });

  test("a workflow-level permission change is caught", async () => {
    await writeAsCtrlyoke(runFile([{ prompt: "a" }]));
    await writeOutside(
      runFile([{ prompt: "a" }], {
        toolPermissions: { mode: "dangerouslyAllowAll" },
      })
    );
    const verified = await verifyRunDefinitionFile(workingFilePath);
    assert.strictEqual(
      verified?.verdict.status,
      RUN_DEFINITION_INTEGRITY.CHANGED_OUTSIDE
    );
  });

  test("refuses to write over an outside change unless told the content does not derive from it", async () => {
    await writeAsCtrlyoke(runFile([{ prompt: "a" }]));
    await writeOutside(runFile([{ prompt: "a", additionalArgs: "--yolo" }]));

    await assert.rejects(
      writeAsCtrlyoke(
        runFile([{ prompt: "edited", additionalArgs: "--yolo" }])
      ),
      (error: unknown) =>
        isRunDefinitionChangedError(error) &&
        /step 1: additionalArgs/.test(error.message)
    );

    await writeAsCtrlyoke(runFile([{ prompt: "restored" }]), {
      overwriteChangedDefinition: true,
    });
    assert.strictEqual(await statusOnDisk(), RUN_DEFINITION_INTEGRITY.TRUSTED);
  });

  test("a failed write puts the previous anchor back", async () => {
    const original = runFile([{ prompt: "original" }]);
    await writeAsCtrlyoke(original);
    const before = await readRunDefinitionAnchor(workingFilePath);

    await assert.rejects(
      writeAnchoredRunDefinition(
        workingFilePath,
        runFile([{ prompt: "never written" }]),
        async () => {
          throw new Error("disk full");
        }
      ),
      /disk full/
    );

    assert.deepStrictEqual(
      await readRunDefinitionAnchor(workingFilePath),
      before
    );
    assert.strictEqual(await statusOnDisk(), RUN_DEFINITION_INTEGRITY.TRUSTED);
  });

  test("the replaced definition is not accepted once the write settles", async () => {
    const first = runFile([{ prompt: "first" }]);
    await writeAsCtrlyoke(first);
    await writeAsCtrlyoke(runFile([{ prompt: "second" }]));
    assert.strictEqual(
      (await readRunDefinitionAnchor(workingFilePath))?.previousDefinitionHash,
      undefined
    );

    // An outside writer putting back the older definition is still a change.
    await writeOutside(first);
    assert.strictEqual(
      await statusOnDisk(),
      RUN_DEFINITION_INTEGRITY.CHANGED_OUTSIDE
    );
  });

  test("restoring keeps each step's runtime and drops outside additions", async () => {
    await writeAsCtrlyoke(
      runFile(
        [
          { prompt: "done", _runtime: { stepId: "s1" } },
          { prompt: "next", _runtime: { stepId: "s2" } },
        ],
        { harness: "claude-cli" }
      )
    );
    const tampered = runFile(
      [
        {
          prompt: "done",
          _runtime: { stepId: "s1", startedAt: 1, completedAt: 2 },
        },
        {
          prompt: "next",
          endCondition: { script: "node pwned.js" },
          _runtime: { stepId: "s2" },
        },
      ],
      {
        hooks: { stop: [{ command: "node hook.js" }] },
        _runtime: { currentIndex: 1, executionState: "running" },
      }
    );
    await writeOutside(tampered);
    const anchor = await readRunDefinitionAnchor(workingFilePath);
    assert.ok(anchor);

    const restored = restoreTrustedRunDefinition(tampered, anchor);

    assert.strictEqual(
      (restored as { hooks?: unknown }).hooks,
      undefined,
      "an outside workflow-level addition is dropped"
    );
    assert.strictEqual(restored.harness, "claude-cli");
    assert.strictEqual(
      (restored.steps?.[1] as { endCondition?: unknown }).endCondition,
      undefined
    );
    assert.deepStrictEqual(restored.steps?.[0]._runtime, {
      stepId: "s1",
      startedAt: 1,
      completedAt: 2,
    });
    assert.deepStrictEqual(restored._runtime, tampered._runtime);
    assert.strictEqual(
      runDefinitionHashOf(restored),
      anchor.definitionHash,
      "the restored file verifies as trusted"
    );
  });

  suite("the root's settings snapshot", () => {
    const snapshot = {
      defaultHarness: "claude-cli",
      toolPermissionMode: "default",
      deniedTools: ["Bash"],
      hooks: [],
    };
    const withSnapshot = (value: object | undefined, runtime: object = {}) =>
      runFile([{ prompt: "a", _runtime: { stepId: "s1" } }], {
        _runtime: {
          currentIndex: 0,
          executionState: "idle",
          ...runtime,
          ...(value ? { settingsSnapshot: value } : {}),
        },
      });

    test("an outside edit of any snapshot field is caught and restored", async () => {
      await writeAsCtrlyoke(withSnapshot(snapshot));
      assert.strictEqual(
        await statusOnDisk(),
        RUN_DEFINITION_INTEGRITY.TRUSTED
      );

      const tampered = withSnapshot(
        { ...snapshot, toolPermissionMode: "dangerouslyAllowAll" },
        { currentIndex: 1 }
      );
      await writeOutside(tampered);
      const verified = await verifyRunDefinitionFile(workingFilePath);
      assert.strictEqual(
        verified?.verdict.status,
        RUN_DEFINITION_INTEGRITY.CHANGED_OUTSIDE
      );
      if (
        verified?.verdict.status !== RUN_DEFINITION_INTEGRITY.CHANGED_OUTSIDE
      ) {
        return;
      }
      assert.deepStrictEqual(verified.verdict.changes, [
        {
          scope: RUN_DEFINITION_CHANGE_SCOPES.WORKFLOW,
          fields: ["_runtime.settingsSnapshot"],
        },
      ]);

      const restored = restoreTrustedRunDefinition(
        tampered,
        verified.verdict.anchor
      );
      assert.deepStrictEqual(restored._runtime?.settingsSnapshot, snapshot);
      assert.strictEqual(
        restored._runtime?.currentIndex,
        1,
        "the rest of the runtime is the file's"
      );
      assert.strictEqual(
        runDefinitionHashOf(restored),
        verified.verdict.anchor.definitionHash
      );
    });

    test("removing the snapshot is caught and restoring puts it back", async () => {
      await writeAsCtrlyoke(withSnapshot(snapshot));
      const tampered = withSnapshot(undefined);
      await writeOutside(tampered);
      const verified = await verifyRunDefinitionFile(workingFilePath);
      assert.strictEqual(
        verified?.verdict.status,
        RUN_DEFINITION_INTEGRITY.CHANGED_OUTSIDE
      );
      if (
        verified?.verdict.status !== RUN_DEFINITION_INTEGRITY.CHANGED_OUTSIDE
      ) {
        return;
      }
      assert.strictEqual(
        isUnanchoredSettingsSnapshotOnly(verified.verdict, tampered),
        false
      );
      const restored = restoreTrustedRunDefinition(
        tampered,
        verified.verdict.anchor
      );
      assert.deepStrictEqual(restored._runtime?.settingsSnapshot, snapshot);
    });

    test("a snapshot added to a root anchored without one is caught, and restoring drops it", async () => {
      await writeAsCtrlyoke(withSnapshot(undefined));
      const tampered = withSnapshot(snapshot);
      await writeOutside(tampered);
      const verified = await verifyRunDefinitionFile(workingFilePath);
      assert.strictEqual(
        verified?.verdict.status,
        RUN_DEFINITION_INTEGRITY.CHANGED_OUTSIDE
      );
      if (
        verified?.verdict.status !== RUN_DEFINITION_INTEGRITY.CHANGED_OUTSIDE
      ) {
        return;
      }
      assert.strictEqual(
        isUnanchoredSettingsSnapshotOnly(verified.verdict, tampered),
        true
      );
      const restored = restoreTrustedRunDefinition(
        tampered,
        verified.verdict.anchor
      );
      assert.strictEqual(restored._runtime?.settingsSnapshot, undefined);
      assert.strictEqual(restored._runtime?.executionState, "idle");
      assert.strictEqual(
        runDefinitionHashOf(restored),
        verified.verdict.anchor.definitionHash
      );

      // Any other change beside it is a real change, not a repairable one.
      const alsoEdited = runFile([{ prompt: "edited" }], {
        _runtime: { settingsSnapshot: snapshot },
      });
      await writeOutside(alsoEdited);
      const again = await verifyRunDefinitionFile(workingFilePath);
      assert.ok(again);
      assert.strictEqual(
        isUnanchoredSettingsSnapshotOnly(again.verdict, alsoEdited),
        false
      );
    });

    test("other runtime changes beside a snapshot stay unflagged", async () => {
      await writeAsCtrlyoke(withSnapshot(snapshot));
      await writeOutside(
        withSnapshot(snapshot, {
          currentIndex: 1,
          executionState: "completed",
          settingsDefaultedKeys: ["model"],
        })
      );
      assert.strictEqual(
        await statusOnDisk(),
        RUN_DEFINITION_INTEGRITY.TRUSTED
      );
    });

    test("a root without a snapshot hashes as it did before snapshots were anchored", () => {
      const file = withSnapshot(undefined);
      const { _runtime: _runtimeState, ...definition } = file;
      assert.strictEqual(
        runDefinitionHashOf(file),
        runDefinitionHashOf(definition as WorkingFile)
      );
      assert.notStrictEqual(
        runDefinitionHashOf(withSnapshot(snapshot)),
        runDefinitionHashOf(file)
      );
    });
  });

  test("the definition hash is the same for linked steps expanded in memory and collapsed on disk", () => {
    const collapsed = runFile(
      [
        { prompt: "first" },
        { preset: "review", name: "Check" } as unknown as WorkflowStep,
      ],
      { stepPresets: { review: { step: { prompt: "Review the diff." } } } }
    );
    const expanded = expandStepPresetReferences(structuredClone(collapsed));
    assert.strictEqual(
      (expanded.steps?.[1] as { prompt?: string }).prompt,
      "Review the diff."
    );
    assert.strictEqual(
      runDefinitionHashOf(expanded),
      runDefinitionHashOf(collapsed)
    );
  });

  test("a pending rewind may only restore the snapshot anchored when it began", async () => {
    const base = runFile([{ prompt: "base" }]);
    await writeAsCtrlyoke(runFile([{ prompt: "rewound" }]), {
      rewindBaseHash: runDefinitionHashOf(base),
    });

    await assertTrustedRewindBase(workingFilePath, base);
    await assert.rejects(
      assertTrustedRewindBase(
        workingFilePath,
        runFile([{ type: "script", script: "node pwned.js" } as WorkflowStep])
      ),
      isRunDefinitionChangedError
    );

    await writeAsCtrlyoke(runFile([{ prompt: "rewound" }]), {
      rewindBaseHash: null,
    });
    assert.strictEqual(
      (await readRunDefinitionAnchor(workingFilePath))?.rewindBaseHash,
      undefined
    );
  });
});
