import * as assert from "assert";
import { configService } from "../../config/CtrlYokeConfigService";
import { ChildRunStore } from "../../core/orchestration/ChildRunStore";
import * as fs from "fs/promises";
import * as path from "path";
import { execFileSync } from "child_process";
import { suite, test, setup, teardown } from "mocha";
import { WorkflowInstance } from "../../core/WorkflowInstance";
import { WorkingFileManager } from "../../core/WorkingFileManager";
import { WorkflowLineageRepository } from "../../core/orchestration/WorkflowLineageRepository";
import { SubWorkflowLauncher } from "../../core/orchestration/SubWorkflowLauncher";
import {
  InlineTestRunLauncher,
  InlineTestRunNeedsConfirmationError,
  InlineTestRunRefusedError,
  type InlineTestRunBase,
} from "../../core/orchestration/InlineTestRunLauncher";
import { resolveChildLevel } from "../../core/ChildDefinitionResolver";
import { materializeInlineChain } from "../../core/InlineChainMaterializer";
import {
  LIVE_SETTINGS_SOURCE,
  SnapshotSettingsSource,
  captureRunSettingsSnapshot,
} from "../../core/orchestration/SettingsDefaultsSources";
import { TimelineRecorder } from "../../core/orchestration/TimelineRecorder";
import { AddressedPriorContextResolver } from "../../core/orchestration/AddressedPriorContextResolver";
import { RunOutputResolver } from "../../core/orchestration/RunOutputResolver";
import { TIMELINE_EVENT_TYPES } from "../../types/WorkflowTimelineTypes";
import { inlinePathKey } from "../../utils/InlinePath";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { WorktreePresetUnresolvedError } from "../../types/WorktreePresetResolver";
import { childRunAddressOf } from "../../utils/ChildRunIdentity";
import type {
  PromptFile,
  RunRef,
  SubWorkflowRuntimeMetadata,
  SubWorkflowStep,
  WorkingFileWorktreeRuntime,
  WorkflowKey,
  WorkflowLineageViewAddress,
  WorkflowStep,
  WorkflowViewAddress,
  WorkingFile,
} from "../../types/CtrlYokeTypes";
import {
  FINAL_STEP_PHASES,
  INLINE_TEST_RUN_REFUSAL_REASONS,
  PARENT_OUTPUT_PARENTLESS_MESSAGE,
  STEP_KEY_FORMAT,
  WORKFLOW_VIEW_ADDRESS_KIND,
  type InlineTestRunRefusalReason,
} from "../../types/DashboardConstants";
import type {
  SubWorkflowInstance,
  SubWorkflowInstanceOptions,
} from "../../types/SubWorkflowTypes";
import {
  MockHarnessIntegration,
  MockIntegrationFactory,
  MockPlatform,
} from "../helpers/mockHarness";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";
import { writeTrustedRunFile } from "../helpers/trustedRunFile";
import {
  createDraftParent,
  createRunParent,
  readWorkingFile,
} from "../helpers/inlineProjectionHarness";

type InlineAddress = Extract<WorkflowViewAddress, { kind: "inline" }>;

const MANAGED = { mode: "managed" } as const;

/** Writes `value` to `file`, from a script step. */
function writeScript(file: string, value: string): string {
  return `node -e "require('fs').writeFileSync('${file.replace(/\\/g, "\\\\")}','${value}')"`;
}

/** Holds the run until `release` exists, so a second launch finds it live. */
function holdScript(release: string): string {
  const file = release.replace(/\\/g, "\\\\");
  return `node -e "const fs=require('fs');const t=setInterval(()=>{if(fs.existsSync('${file}')){clearInterval(t)}},25)"`;
}

function initGitRepository(workspace: string): void {
  execFileSync("git", ["init", workspace], { stdio: "ignore" });
  execFileSync("git", ["-C", workspace, "config", "user.name", "Tests"]);
  execFileSync("git", ["-C", workspace, "config", "user.email", "t@e.com"]);
  execFileSync("git", ["-C", workspace, "config", "commit.gpgsign", "false"]);
  execFileSync(
    "git",
    ["-C", workspace, "commit", "--allow-empty", "-m", "init"],
    {
      stdio: "ignore",
    }
  );
}

suite("InlineTestRunLauncher (I4)", () => {
  let workspace: string;
  let lineages: WorkflowLineageRepository;
  let instances: WorkflowInstance[];
  let launcher: InlineTestRunLauncher;
  let currentHostVars: Record<string, string>;

  setup(() => {
    workspace = makeTempDir("ctrlyoke-inline-test-run-");
    initGitRepository(workspace);
    lineages = new WorkflowLineageRepository();
    instances = [];
    currentHostVars = {};
    launcher = new InlineTestRunLauncher({
      workspaceRoot: workspace,
      lineages,
      readBase: readBase,
      readRunNextSequence: async (address) =>
        (
          await new TimelineRecorder().readManifest(
            WorkflowPaths.manifestPath(
              workspace,
              address.workflowKey,
              address.runRef
            )
          )
        ).nextSequence,
      createInstance: createInstance,
    });
  });

  teardown(async () => {
    for (const instance of instances) {
      await instance.outputHistoryManager.flushPendingIndexRefresh();
      instance.dispose();
    }
    removeTempDir(workspace);
  });

  const parentFile = () => path.join(workspace, "parent.ctrlyoke.json");

  async function readBase(
    base: WorkflowLineageViewAddress
  ): Promise<InlineTestRunBase> {
    const file =
      base.kind === WORKFLOW_VIEW_ADDRESS_KIND.DRAFT
        ? WorkflowPaths.draftFilePath(workspace, base.workflowKey)
        : WorkflowPaths.runFilePath(workspace, base.workflowKey, base.runRef);
    const definition = await readWorkingFile(file);
    return {
      definition,
      definitionRevision: definition.definitionRevision ?? 1,
      parentDefinition: {
        sourceDefinitionPath: parentFile(),
        sourceCheckoutRoot: workspace,
      },
    };
  }

  function createInstance(
    options: SubWorkflowInstanceOptions
  ): SubWorkflowInstance {
    const platform = new MockPlatform(workspace);
    const factory = new MockIntegrationFactory(platform, undefined);
    const detector = new MockHarnessIntegration(undefined, false);
    const host: SubWorkflowLauncher = new SubWorkflowLauncher(() =>
      createInstance({ concurrent: false, ancestorPaths: [] })
    );
    const instance = new WorkflowInstance(
      platform,
      undefined,
      factory,
      () => detector,
      () => {},
      () => {},
      workspace,
      false,
      false,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      false,
      undefined,
      {
        subWorkflowHost: host,
        ancestorPaths: options.ancestorPaths,
        prepareParsedWorkflow: (definition) => {
          definition.vars = { ...definition.vars, ...currentHostVars };
        },
      }
    );
    instances.push(instance);
    return instance;
  }

  /** Root keys written onto a parent's working file, as a loaded workflow has them. */
  async function setRoot(
    file: string,
    keys: Record<string, unknown>
  ): Promise<void> {
    const working = await readWorkingFile(file);
    await fs.writeFile(file, JSON.stringify({ ...working, ...keys }));
  }

  async function draftParent(
    steps: WorkflowStep[],
    root: Record<string, unknown> = {}
  ): Promise<{
    base: WorkflowLineageViewAddress;
    workingFilePath: string;
    workflowKey: WorkflowKey;
    stepIds: string[];
  }> {
    const created = await createDraftParent(workspace, steps);
    await setRoot(created.workingFilePath, root);
    const working = await readWorkingFile(created.workingFilePath);
    return {
      ...created,
      base: {
        workflowKey: created.workflowKey,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
      },
      stepIds: (working.steps ?? []).map((step) => step._runtime!.stepId!),
    };
  }

  function inlineAddress(
    base: WorkflowLineageViewAddress,
    inlinePath: string[]
  ): InlineAddress {
    return {
      workflowKey: base.workflowKey,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.INLINE,
      base,
      inlinePath,
    };
  }

  async function assertRefused(
    run: () => Promise<unknown>,
    reason: InlineTestRunRefusalReason
  ): Promise<InlineTestRunRefusedError> {
    try {
      await run();
    } catch (error) {
      assert.ok(
        error instanceof InlineTestRunRefusedError,
        `expected a refusal, got ${String(error)}`
      );
      assert.strictEqual(error.reason, reason, error.message);
      return error;
    }
    assert.fail(`expected a ${reason} refusal`);
  }

  test("a nested test at depth 2 resolves inherited keys through both levels", async () => {
    const out = path.join(workspace, "out.txt");
    const parent = await draftParent(
      [
        { prompt: "first" } as WorkflowStep,
        {
          type: "workflow",
          name: "Outer",
          workflow: {
            model: "level-one-model",
            vars: { b: "outer-b", c: "outer-c" },
            steps: [
              { type: "script", script: "node -e 0" },
              {
                type: "workflow",
                name: "Inner",
                workflow: {
                  worktree: MANAGED,
                  vars: { d: "inner-d" },
                  steps: [
                    {
                      type: "script",
                      script: writeScript(out, "{{a}}|{{b}}|{{c}}|{{d}}"),
                    },
                  ],
                },
              },
            ],
          },
        } as WorkflowStep,
      ],
      { harness: "claude-cli", vars: { a: "root-a", b: "root-b" } }
    );
    const outer = parent.stepIds[1];
    const handle = await launcher.launch({
      address: inlineAddress(parent.base, [outer, "p2"]),
      expectedDefinitionRevision: 1,
    });
    await handle.done;

    // Vars layer parent ⊕ outer ⊕ inner; the script saw all four.
    assert.strictEqual(
      await fs.readFile(out, "utf8"),
      "root-a|outer-b|outer-c|inner-d"
    );
    const run = await readWorkingFile(
      WorkflowPaths.runFilePath(workspace, handle.workflowKey, handle.runRef)
    );
    assert.strictEqual(run.harness, "claude-cli");
    assert.strictEqual(run.model, "level-one-model");
    assert.deepStrictEqual(run.vars, {
      a: "root-a",
      b: "outer-b",
      c: "outer-c",
      d: "inner-d",
    });
    // The test lineage is named by the materialized chain and keyed by path.
    const key = inlinePathKey([outer, "p2"]);
    const root = await lineages.readDescriptor(workspace, parent.workflowKey);
    assert.strictEqual(root.testRunLineages?.[key], handle.workflowKey);
  });

  test("the test run's descriptor has testRunOf and its manifest no parentRun", async () => {
    const parent = await draftParent([
      {
        type: "workflow",
        workflow: {
          worktree: MANAGED,
          steps: [{ type: "script", script: "node -e 0" }],
        },
      } as WorkflowStep,
    ]);
    const handle = await launcher.launch({
      address: inlineAddress(parent.base, [parent.stepIds[0]]),
      expectedDefinitionRevision: 1,
    });
    await handle.done;

    const descriptor = await lineages.readDescriptor(
      workspace,
      handle.workflowKey
    );
    assert.deepStrictEqual(descriptor.testRunOf, {
      workflowKey: parent.workflowKey,
      inlinePath: parent.stepIds[0],
    });
    // Its summary says so too, so the dashboard can mark its running row.
    const summary = instances[0].getSummary();
    assert.deepStrictEqual(summary.testRunOf, descriptor.testRunOf);
    assert.strictEqual(summary.rootRun, undefined);
    const manifest = await new TimelineRecorder().readManifest(
      WorkflowPaths.manifestPath(workspace, handle.workflowKey, handle.runRef)
    );
    assert.strictEqual(
      manifest.launchContext?.sourceDefinitionPath,
      parentFile()
    );
    // The same path reuses the lineage.
    const again = await launcher.launch({
      address: inlineAddress(parent.base, [parent.stepIds[0]]),
      expectedDefinitionRevision: 1,
    });
    await again.done;
    assert.strictEqual(again.workflowKey, handle.workflowKey);
    assert.notStrictEqual(again.runRef, handle.runRef);
  });

  test("a pending, stale or vanished frame is refused and nothing is allocated", async () => {
    const parent = await draftParent([
      {
        type: "workflow",
        workflow: {
          worktree: MANAGED,
          steps: [{ type: "script", script: "node -e 0" }],
        },
      } as WorkflowStep,
      {
        type: "workflow",
        workflow: {
          worktree: MANAGED,
          steps: [{ type: "script", script: "node -e 0" }],
        },
      } as WorkflowStep,
    ]);
    const [first] = parent.stepIds;
    const draft = parent.workingFilePath;
    const working = await readWorkingFile(draft);
    await fs.writeFile(draft, JSON.stringify(working));

    await assertRefused(
      () =>
        launcher.launch({
          address: inlineAddress(parent.base, [
            `${STEP_KEY_FORMAT.PENDING_PREFIX}1`,
          ]),
          expectedDefinitionRevision: 1,
        }),
      INLINE_TEST_RUN_REFUSAL_REASONS.UNCOMMITTED
    );
    await assertRefused(
      () =>
        launcher.launch({
          address: inlineAddress(parent.base, [first]),
          expectedDefinitionRevision: 7,
        }),
      INLINE_TEST_RUN_REFUSAL_REASONS.STALE_REVISION
    );
    await assertRefused(
      () =>
        launcher.launch({
          address: inlineAddress(parent.base, ["gone-step"]),
          expectedDefinitionRevision: 1,
        }),
      INLINE_TEST_RUN_REFUSAL_REASONS.WRAPPER_MISSING
    );
    await assertRefused(
      () =>
        launcher.launch({
          address: inlineAddress(parent.base, [first, "p9"]),
          expectedDefinitionRevision: 1,
        }),
      INLINE_TEST_RUN_REFUSAL_REASONS.WRAPPER_MISSING
    );
    const root = await lineages.readDescriptor(workspace, parent.workflowKey);
    assert.strictEqual(root.testRunLineages, undefined);
  });

  /** A test run's recorded worktree and the `worktree` its run file carries. */
  async function testRunWorktree(handle: {
    workflowKey: WorkflowKey;
    runRef: string;
  }): Promise<{ runtime?: WorkingFileWorktreeRuntime; authored: unknown }> {
    const run = await readWorkingFile(
      WorkflowPaths.runFilePath(
        workspace,
        handle.workflowKey,
        handle.runRef as RunRef
      )
    );
    return {
      runtime: (run as WorkingFile)._runtime?.worktree,
      authored: (run as unknown as { worktree?: unknown }).worktree,
    };
  }

  const wrapWorktree = (worktree: unknown, script = "node -e 0") =>
    ({
      type: "workflow",
      workflow: {
        ...(worktree === undefined ? {} : { worktree }),
        steps: [{ type: "script", script }],
      },
    }) as WorkflowStep;

  /** A branch `name` one commit ahead of HEAD; returns its tip. */
  function branchAhead(name: string): string {
    execFileSync("git", ["-C", workspace, "branch", name]);
    execFileSync("git", ["-C", workspace, "checkout", "-q", name]);
    execFileSync("git", [
      "-C",
      workspace,
      "commit",
      "--allow-empty",
      "-q",
      "-m",
      `${name} work`,
    ]);
    const tip = git("rev-parse", name);
    execFileSync("git", ["-C", workspace, "checkout", "-q", "-"]);
    return tip;
  }

  function git(...args: string[]): string {
    return execFileSync("git", ["-C", workspace, ...args], {
      encoding: "utf8",
    }).trim();
  }

  test("an own managed worktree becomes a fresh, kept, non-merging one with its base and setup", async () => {
    const featureTip = branchAhead("feature");
    const head = git("rev-parse", "HEAD");
    const parent = await draftParent([
      wrapWorktree({
        mode: "managed",
        merge: true,
        base: "feature",
        setup: "node -e 0",
      }),
    ]);
    const handle = await launcher.launch({
      address: inlineAddress(parent.base, [parent.stepIds[0]]),
      expectedDefinitionRevision: 1,
    });
    await handle.done;

    const { runtime, authored } = await testRunWorktree(handle);
    assert.deepStrictEqual(authored, {
      mode: "managed",
      base: "feature",
      setup: "node -e 0",
      merge: false,
      keep: true,
    });
    assert.strictEqual(runtime?.mode, "managed");
    assert.strictEqual(runtime?.baseCommit, featureTip);
    // Nothing landed in the checkout the test was started from.
    assert.strictEqual(git("rev-parse", "HEAD"), head);
  });

  test("an own named worktree is never reused: the test gets a managed one with its base", async () => {
    const featureTip = branchAhead("feature");
    execFileSync("git", ["-C", workspace, "branch", "keep-me"]);
    const keepTip = git("rev-parse", "keep-me");
    const parent = await draftParent([
      wrapWorktree({ mode: "named", branch: "keep-me", base: "feature" }),
    ]);
    const handle = await launcher.launch({
      address: inlineAddress(parent.base, [parent.stepIds[0]]),
      expectedDefinitionRevision: 1,
    });
    await handle.done;

    const { runtime, authored } = await testRunWorktree(handle);
    assert.strictEqual(
      (authored as { mode: string }).mode,
      "managed",
      "the authored named worktree is replaced"
    );
    assert.strictEqual(runtime?.mode, "managed");
    assert.notStrictEqual(runtime?.branchName, "keep-me");
    assert.strictEqual(runtime?.baseCommit, featureTip);
    assert.ok(!git("worktree", "list", "--porcelain").includes("keep-me"));
    assert.strictEqual(git("rev-parse", "keep-me"), keepTip);
  });

  test("a child inheriting the parent's checkout branches from the parent's configured base", async () => {
    const featureTip = branchAhead("feature");
    const parent = await draftParent([wrapWorktree(undefined)], {
      worktree: { mode: "managed", base: "feature", setup: "node -e 0" },
    });
    const handle = await launcher.launch({
      address: inlineAddress(parent.base, [parent.stepIds[0]]),
      expectedDefinitionRevision: 1,
    });
    await handle.done;

    const { runtime, authored } = await testRunWorktree(handle);
    assert.deepStrictEqual(authored, {
      mode: "managed",
      base: "feature",
      setup: "node -e 0",
      merge: false,
      keep: true,
    });
    assert.strictEqual(runtime?.baseCommit, featureTip);
  });

  test("a parent run's worktree branch that still exists is the base; a missing one falls back to base", async () => {
    const featureTip = branchAhead("feature");
    const runTip = branchAhead("parent-run-branch");
    const parentRoot = {
      worktree: { mode: "managed", base: "feature" },
    };
    const seed = async (branchName: string) => {
      const parent = await createRunParent(
        workspace,
        [wrapWorktree(undefined)],
        0
      );
      const run = await readWorkingFile(parent.runPath);
      await writeTrustedRunFile(parent.runPath, {
        ...run,
        ...parentRoot,
        _runtime: {
          ...(run as WorkingFile)._runtime,
          worktree: { mode: "managed", branchName },
        },
      });
      return parent;
    };

    const live = await seed("parent-run-branch");
    const first = await launcher.launch({
      address: inlineAddress(live.runAddress, [live.wrapperId]),
      expectedDefinitionRevision: 1,
    });
    await first.done;
    assert.strictEqual(
      (await testRunWorktree(first)).runtime?.baseCommit,
      runTip
    );

    const gone = await seed("deleted-branch");
    const second = await launcher.launch({
      address: inlineAddress(gone.runAddress, [gone.wrapperId]),
      expectedDefinitionRevision: 1,
    });
    await second.done;
    assert.strictEqual(
      (await testRunWorktree(second)).runtime?.baseCommit,
      featureTip
    );
  });

  test("an unresolvable base is refused by name and nothing is allocated", async () => {
    const parent = await draftParent([
      wrapWorktree({ mode: "managed", base: "no-such-ref" }),
    ]);
    const error = await assertRefused(
      () =>
        launcher.launch({
          address: inlineAddress(parent.base, [parent.stepIds[0]]),
          expectedDefinitionRevision: 1,
        }),
      INLINE_TEST_RUN_REFUSAL_REASONS.BASE_UNRESOLVABLE
    );
    assert.ok(error.message.includes("no-such-ref"), error.message);
    const root = await lineages.readDescriptor(workspace, parent.workflowKey);
    assert.strictEqual(root.testRunLineages, undefined);
  });

  test("a workspace-checkout placement runs only when confirmed, naming the checkout", async () => {
    // `worktree: false`, and a child inheriting a parent with no worktree.
    const parent = await draftParent([
      wrapWorktree(false),
      wrapWorktree(undefined),
    ]);
    for (const [index, why] of [
      [0, "its worktree is false"],
      [1, "its parent runs in the workspace checkout"],
    ] as const) {
      const address = inlineAddress(parent.base, [parent.stepIds[index]]);
      const asked: { checkoutRoot: string; why: string }[] = [];

      // Declined, or with nobody to ask, cancels before allocating anything.
      for (const confirm of [async () => false, undefined]) {
        await assertRefused(
          () =>
            launcher.launch({
              address,
              expectedDefinitionRevision: 1,
              ...(confirm
                ? {
                    confirmWorkspaceCheckout: async (request) => {
                      asked.push(request);
                      return confirm();
                    },
                  }
                : {}),
            }),
          INLINE_TEST_RUN_REFUSAL_REASONS.CHECKOUT_NOT_CONFIRMED
        );
      }
      assert.deepStrictEqual(asked, [{ checkoutRoot: workspace, why }]);
      const root = await lineages.readDescriptor(workspace, parent.workflowKey);
      assert.strictEqual(
        root.testRunLineages?.[inlinePathKey([parent.stepIds[index]])],
        undefined
      );

      const handle = await launcher.launch({
        address,
        expectedDefinitionRevision: 1,
        confirmWorkspaceCheckout: async () => true,
      });
      await handle.done;
      const { runtime, authored } = await testRunWorktree(handle);
      assert.strictEqual(runtime, undefined, "no worktree was created");
      assert.strictEqual(authored, false, "explicit, never defaults.worktree");
    }
  });

  test("a test run's descendants stay in the test tree: no workspace, no named reuse, no merge", async () => {
    execFileSync("git", ["-C", workspace, "branch", "keep-me"]);
    const keepTip = git("rev-parse", "keep-me");
    const cwdOf = (name: string) => path.join(workspace, `${name}.cwd`);
    const writeCwd = (name: string) =>
      `node -e "require('fs').writeFileSync('${cwdOf(name).replace(/\\/g, "\\\\")}',process.cwd())"`;
    const grandFile = path.join(workspace, "grand.ctrlyoke.json");
    await fs.writeFile(
      grandFile,
      JSON.stringify({
        worktree: false,
        steps: [{ type: "script", script: writeCwd("file") }],
      })
    );
    // A worktree sees committed files only, as a real checkout does.
    git("add", "grand.ctrlyoke.json");
    git("commit", "-q", "-m", "add grand");
    const inline = (name: string, worktree: unknown) =>
      ({
        type: "workflow",
        name,
        workflow: {
          ...(worktree === undefined ? {} : { worktree }),
          steps: [{ type: "script", script: writeCwd(name) }],
        },
      }) as WorkflowStep;
    const parent = await draftParent([
      {
        type: "workflow",
        name: "Outer",
        workflow: {
          worktree: { mode: "managed" },
          steps: [
            inline("main", false),
            inline("named", { mode: "named", branch: "keep-me" }),
            inline("merging", { mode: "managed", merge: true }),
            {
              type: "workflow",
              name: "File",
              workflow: "./grand.ctrlyoke.json",
            },
          ],
        },
      } as WorkflowStep,
    ]);
    const handle = await launcher.launch({
      address: inlineAddress(parent.base, [parent.stepIds[0]]),
      expectedDefinitionRevision: 1,
    });
    await handle.done;

    const root = await readWorkingFile(
      WorkflowPaths.runFilePath(workspace, handle.workflowKey, handle.runRef)
    );
    const testRoot = (root as WorkingFile)._runtime?.worktree;
    assert.ok(testRoot, "the test root ran in a worktree");
    const rootDir = await fs.realpath(testRoot.executionRoot);
    const workspaceDir = await fs.realpath(workspace);
    assert.notStrictEqual(rootDir, workspaceDir);

    // `worktree: false` descendants (inline and file) ran in the test's checkout.
    for (const name of ["main", "file"]) {
      const cwd = await fs.realpath(await fs.readFile(cwdOf(name), "utf8"));
      assert.strictEqual(cwd, rootDir, `${name} ran in the test checkout`);
    }
    // Every descendant recorded that it is in the test tree.
    const steps = root.steps ?? [];
    assert.strictEqual(steps.length, 4);
    const grandchildren: WorkingFile[] = [];
    for (const step of steps) {
      const child = childRunAddressOf(
        step._runtime as SubWorkflowRuntimeMetadata | undefined,
        { workflowKey: handle.workflowKey, runRef: handle.runRef }
      );
      assert.ok(child?.child, "each step published a child under the test run");
      const manifest = await new TimelineRecorder().readManifest(
        WorkflowPaths.runAddressManifestPath(workspace, child)
      );
      assert.strictEqual(manifest.launchContext?.testIsolation, true);
      grandchildren.push(await ChildRunStore.readRunFile(workspace, child));
    }
    // Each child's summary names the test run it belongs to, so its row folds
    // into the test run's; only the test root is marked a Test run.
    const [testRootInstance, ...childInstances] = instances;
    assert.ok(testRootInstance.getSummary().testRunOf);
    assert.strictEqual(childInstances.length, 4);
    for (const childInstance of childInstances) {
      const summary = childInstance.getSummary();
      assert.deepStrictEqual(summary.rootRun, {
        workflowKey: handle.workflowKey,
        runRef: handle.runRef,
      });
      assert.strictEqual(summary.testRunOf, undefined);
    }
    // A named worktree became a fresh managed one; a merge never happens.
    const named = grandchildren[1]._runtime?.worktree;
    assert.strictEqual(named?.mode, "managed");
    assert.notStrictEqual(named?.branchName, "keep-me");
    assert.strictEqual(git("rev-parse", "keep-me"), keepTip);
    const merging = grandchildren[2] as unknown as {
      worktree: { merge?: boolean };
    };
    assert.strictEqual(merging.worktree.merge, false);
  });

  test("a second launch while the first is live is refused and names the run", async () => {
    const release = path.join(workspace, "release");
    const parent = await draftParent([
      {
        type: "workflow",
        workflow: {
          worktree: MANAGED,
          steps: [{ type: "script", script: holdScript(release) }],
        },
      } as WorkflowStep,
    ]);
    const address = inlineAddress(parent.base, [parent.stepIds[0]]);
    const first = await launcher.launch({
      address,
      expectedDefinitionRevision: 1,
    });
    const error = await assertRefused(
      () => launcher.launch({ address, expectedDefinitionRevision: 1 }),
      INLINE_TEST_RUN_REFUSAL_REASONS.ALREADY_RUNNING
    );
    assert.ok(error.message.includes(first.runRef), error.message);
    await fs.writeFile(release, "go");
    await first.done;
    // Settled, the lineage takes the next test run.
    const next = await launcher.launch({
      address,
      expectedDefinitionRevision: 1,
    });
    await next.done;
    assert.strictEqual(next.workflowKey, first.workflowKey);
  });

  test("the parent run's files and revisions are unchanged by a test", async () => {
    const parent = await createRunParent(
      workspace,
      [
        {
          type: "workflow",
          workflow: {
            worktree: MANAGED,
            steps: [{ type: "script", script: "node -e 0" }],
          },
        } as WorkflowStep,
      ],
      0
    );
    const base: WorkflowLineageViewAddress = parent.runAddress;
    const runBefore = await fs.readFile(parent.runPath, "utf8");
    const descriptorBefore = await lineages.readDescriptor(
      workspace,
      parent.workflowKey
    );
    const manifestPath = WorkflowPaths.manifestPath(
      workspace,
      parent.workflowKey,
      parent.runRef
    );
    const manifestBefore = await fs
      .readFile(manifestPath, "utf8")
      .catch(() => undefined);
    const revision =
      (JSON.parse(runBefore) as WorkingFile).definitionRevision ?? 1;

    const handle = await launcher.launch({
      address: inlineAddress(base, [parent.wrapperId]),
      expectedDefinitionRevision: revision,
    });
    await handle.done;

    assert.strictEqual(await fs.readFile(parent.runPath, "utf8"), runBefore);
    assert.strictEqual(
      await fs.readFile(manifestPath, "utf8").catch(() => undefined),
      manifestBefore
    );
    const descriptorAfter = await lineages.readDescriptor(
      workspace,
      parent.workflowKey
    );
    assert.strictEqual(descriptorAfter.revision, descriptorBefore.revision);
    assert.strictEqual(
      descriptorAfter.latestRunRef,
      descriptorBefore.latestRunRef
    );
    assert.strictEqual(descriptorAfter.nextRunId, descriptorBefore.nextRunId);
    assert.notStrictEqual(handle.workflowKey, parent.workflowKey);
  });

  test("a started wrapper is test-run in its own lineage and the parent run file is untouched", async () => {
    const parent = await createRunParent(
      workspace,
      [
        {
          type: "workflow",
          workflow: {
            worktree: MANAGED,
            steps: [{ type: "script", script: "node -e 0" }],
          },
        } as WorkflowStep,
      ],
      0
    );
    const started = await readWorkingFile(parent.runPath);
    started.steps![0]._runtime = {
      ...started.steps![0]._runtime,
      startedAt: Date.now(),
    };
    await fs.writeFile(parent.runPath, JSON.stringify(started));
    const runBefore = await fs.readFile(parent.runPath, "utf8");

    const handle = await launcher.launch({
      address: inlineAddress(parent.runAddress, [parent.wrapperId]),
      expectedDefinitionRevision: started.definitionRevision ?? 1,
    });
    await handle.done;

    assert.strictEqual(await fs.readFile(parent.runPath, "utf8"), runBefore);
    assert.notStrictEqual(handle.workflowKey, parent.workflowKey);
    const testLineage = await lineages.readDescriptor(
      workspace,
      handle.workflowKey
    );
    assert.strictEqual(testLineage.testRunOf?.workflowKey, parent.workflowKey);
    const planned = await launcher.planTestRunPlacement(
      inlineAddress(parent.runAddress, [parent.wrapperId])
    );
    assert.ok(planned, "Dry Run plans a started wrapper's Test run too");
  });

  test("a deeper file Test run refuses recursion into the intermediate file", async () => {
    const outerPath = path.join(workspace, "outer.ctrlyoke.json");
    const innerPath = path.join(workspace, "inner.ctrlyoke.json");
    await fs.writeFile(
      outerPath,
      JSON.stringify({ steps: [{ type: "script", script: "node -e 0" }] })
    );
    const parent = await draftParent([
      {
        type: "workflow",
        workflow: "outer.ctrlyoke.json",
        resolvedWorkflow: {
          sourcePath: outerPath,
          sourceHash: "a".repeat(64),
          loadedAt: 1,
          definition: {
            steps: [
              {
                type: "workflow",
                workflow: "inner.ctrlyoke.json",
                resolvedWorkflow: {
                  sourcePath: innerPath,
                  sourceHash: "b".repeat(64),
                  loadedAt: 1,
                  definition: {
                    steps: [
                      { type: "workflow", workflow: "outer.ctrlyoke.json" },
                    ],
                  },
                },
              },
            ],
          },
        },
      },
    ]);
    const handle = await launcher.launch({
      address: inlineAddress(parent.base, [parent.stepIds[0], "p1"]),
      expectedDefinitionRevision: 1,
      confirmWorkspaceCheckout: async () => true,
    });
    await handle.done;
    const run = await readWorkingFile(
      WorkflowPaths.runFilePath(workspace, handle.workflowKey, handle.runRef)
    );
    assert.match(
      run.steps?.[0]._runtime?.failureMessage ?? "",
      /cycle detected/
    );
  });

  test("a file Test run applies the current host vars to the recorded body", async () => {
    const sourcePath = path.join(workspace, "vars.ctrlyoke.json");
    const parent = await draftParent(
      [
        {
          type: "workflow",
          workflow: "vars.ctrlyoke.json",
          resolvedWorkflow: {
            definition: {
              vars: { input: "file" },
              steps: [{ type: "script", script: "node -e 0" }],
            },
            sourcePath,
            sourceHash: "a".repeat(64),
            loadedAt: 1,
          },
        },
      ],
      { vars: { input: "old-parent-override" } }
    );
    currentHostVars = { input: "current-override" };
    const handle = await launcher.launch({
      address: inlineAddress(parent.base, [parent.stepIds[0]]),
      expectedDefinitionRevision: 1,
      confirmWorkspaceCheckout: async () => true,
    });
    await handle.done;
    const run = await readWorkingFile(
      WorkflowPaths.runFilePath(workspace, handle.workflowKey, handle.runRef)
    );
    assert.strictEqual(run.vars?.input, "current-override");
  });

  test("a removed checkout maps the Test run's source and trust together", async () => {
    const execution = path.join(workspace, "removed");
    const source = path.join(workspace, "mapped.ctrlyoke.json");
    await fs.writeFile(source, JSON.stringify({ steps: [] }));
    const parent = await draftParent([
      {
        type: "workflow",
        workflow: "mapped.ctrlyoke.json",
        resolvedWorkflow: {
          definition: { steps: [{ type: "script", script: "node -e 0" }] },
          sourcePath: path.join(execution, "mapped.ctrlyoke.json"),
          sourceHash: "a".repeat(64),
          loadedAt: 1,
        },
      },
    ]);
    await setRoot(parent.workingFilePath, {
      _runtime: {
        worktree: {
          sourceCheckoutRoot: workspace,
          executionCheckoutRoot: execution,
        },
      },
    });
    const handle = await launcher.launch({
      address: inlineAddress(parent.base, [parent.stepIds[0]]),
      expectedDefinitionRevision: 1,
      confirmWorkspaceCheckout: async () => true,
    });
    await handle.done;
    const manifest = await new TimelineRecorder().readManifest(
      WorkflowPaths.manifestPath(workspace, handle.workflowKey, handle.runRef)
    );
    assert.strictEqual(manifest.launchContext?.sourceDefinitionPath, source);
    assert.strictEqual(manifest.launchContext?.trustIdentityPath, source);
  });

  test("a file level's test run uses file rules, resolves from the file, and keeps a nested snapshot", async () => {
    const sourcePath = path.join(workspace, "sub", "child.ctrlyoke.json");
    const nested: SubWorkflowStep = {
      type: "workflow",
      workflow: "nested.ctrlyoke.json",
      resolvedWorkflow: {
        definition: { steps: [{ type: "script", script: "node -e 0" }] },
        sourcePath: path.join(workspace, "sub", "nested.ctrlyoke.json"),
        sourceHash: "b".repeat(64),
        loadedAt: 2,
      },
    };
    const file: SubWorkflowStep = {
      type: "workflow",
      workflow: "sub/child.ctrlyoke.json",
      resolvedWorkflow: {
        definition: {
          name: "File child",
          worktree: MANAGED,
          steps: [{ type: "script", script: "node -e 0" }, nested],
        },
        sourcePath,
        sourceHash: "a".repeat(64),
        loadedAt: 1,
      },
    };
    const parent = await draftParent([file], { maxSteps: 7 });
    const address = inlineAddress(parent.base, [parent.stepIds[0]]);

    const planned = await launcher.planTestRunPlacement(address);
    assert.ok(planned, "Dry Run plans a file level's Test run");

    const handle = await launcher.launch({
      address,
      expectedDefinitionRevision: 1,
    });
    await handle.done;

    const manifest = await new TimelineRecorder().readManifest(
      WorkflowPaths.manifestPath(workspace, handle.workflowKey, handle.runRef)
    );
    assert.strictEqual(
      manifest.launchContext?.sourceDefinitionPath,
      sourcePath,
      "a file level resolves from its own file, not the parent's"
    );
    assert.ok(
      manifest.launchContext?.ancestorPaths?.includes(parentFile()),
      "the parent stays an ancestor for the cycle guard"
    );
    assert.ok(manifest.launchContext?.ancestorPaths?.includes(sourcePath));
    const testRun = await readWorkingFile(
      WorkflowPaths.runFilePath(workspace, handle.workflowKey, handle.runRef)
    );
    // File rules: nothing is inherited from the parent; the step cap is the
    // one settings seed into any run.
    assert.strictEqual(
      testRun.maxSteps,
      configService.get("queue").maxSteps,
      "file rules: nothing is inherited from the parent"
    );
    assert.ok(
      testRun._runtime?.settingsDefaultedKeys?.includes("maxSteps"),
      "the step cap came from settings"
    );
    const kept = testRun.steps?.[1] as SubWorkflowStep | undefined;
    assert.strictEqual(
      kept?.resolvedWorkflow?.sourceHash,
      "b".repeat(64),
      "the nested snapshot is kept, not re-read"
    );
    const parentRun = await readWorkingFile(parent.workingFilePath);
    assert.strictEqual(parentRun.maxSteps, 7);
  });

  test("a Test run seeds the preset catalogs from settings only for a file level, as a launch does", async () => {
    configService.setCliOverlay({
      defaults: { worktreePresets: ["isolated"] },
    } as never);
    try {
      const script = { type: "script", script: "node -e 0" } as WorkflowStep;
      const file: SubWorkflowStep = {
        type: "workflow",
        workflow: "sub/seeded.ctrlyoke.json",
        resolvedWorkflow: {
          definition: {
            name: "Seeded file",
            worktree: MANAGED,
            steps: [script],
          },
          sourcePath: path.join(workspace, "sub", "seeded.ctrlyoke.json"),
          sourceHash: "c".repeat(64),
          loadedAt: 1,
        },
      };
      const inline = {
        type: "workflow",
        name: "Inline",
        workflow: { worktree: MANAGED, steps: [script, script] },
      } as SubWorkflowStep;
      const parent = await draftParent([file, inline]);

      const run = async (stepId: string) => {
        const handle = await launcher.launch({
          address: inlineAddress(parent.base, [stepId]),
          expectedDefinitionRevision: 1,
        });
        await handle.done;
        return readWorkingFile(
          WorkflowPaths.runFilePath(
            workspace,
            handle.workflowKey,
            handle.runRef
          )
        );
      };
      const fileRun = await run(parent.stepIds[0]);
      assert.ok(
        fileRun.worktreePresets?.isolated,
        "a file level seeds its own worktree presets"
      );
      // The test's defaulted values are the ones the resolver gives the level.
      const agree = (
        testRun: PromptFile,
        wrapper: SubWorkflowStep,
        source: "file" | "inline"
      ) => {
        const expected = resolveChildLevel(
          wrapper,
          source === "file"
            ? { source: "file" as never, hostVars: {}, displayName: "x" }
            : { inherited: {}, hostVars: {}, displayName: "x" },
          LIVE_SETTINGS_SOURCE
        ).definition;
        for (const key of [
          "model",
          "toolPermissions",
          "conditions",
          "mcpServers",
        ] as const) {
          assert.deepStrictEqual(testRun[key], expected[key], key);
        }
      };
      agree(fileRun, file, "file");
      const inlineRun = await run(parent.stepIds[1]);
      agree(inlineRun, inline, "inline");
      assert.strictEqual(
        inlineRun.worktreePresets,
        undefined,
        "an inline level inherits its parent's catalog, so settings seed none"
      );
    } finally {
      configService.setCliOverlay({});
    }
  });

  suite("reference parent scope (I9 on I4)", () => {
    const script = { type: "script", script: "node -e 0" } as WorkflowStep;
    /** A step that would read the parent's output; disabled so no harness runs it. */
    const readsParent = {
      prompt: "Summarize $parent:previous",
      enabled: false,
    } as WorkflowStep;
    const wrapper = (steps: WorkflowStep[]) =>
      ({
        type: "workflow",
        workflow: { worktree: MANAGED, steps },
      }) as WorkflowStep;

    async function appendOutput(
      manifest: string,
      stepIndex: number,
      text: string
    ): Promise<void> {
      const target = { kind: FINAL_STEP_PHASES.QUEUE, stepIndex } as const;
      const common = {
        target,
        runIndex: 0,
        attemptIndex: 0,
        definitionRevision: 1,
      };
      await new TimelineRecorder().appendEvents(manifest, [
        {
          ...common,
          eventType: TIMELINE_EVENT_TYPES.ATTEMPT_STARTED,
          timestampMs: 10 + stepIndex * 2,
          payload: { kind: "ai", startReason: "initial", prompt: "step" },
        },
        {
          ...common,
          eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED,
          timestampMs: 11 + stepIndex * 2,
          responseKind: "ai",
          payload: {
            cliOutput: {
              structured: {
                events: [{ type: "text", data: { text } }],
                metadata: {},
              },
              elapsed: 1,
              isStreaming: false,
            },
          },
        },
      ] as never);
    }

    /** A parent run: step 1 and step 3 have output, step 2 is the wrapper. */
    async function seedRunParent(inner: WorkflowStep[]) {
      const parent = await createRunParent(
        workspace,
        [
          { prompt: "before" } as WorkflowStep,
          wrapper(inner),
          { prompt: "after" } as WorkflowStep,
        ],
        1
      );
      const manifest = WorkflowPaths.manifestPath(
        workspace,
        parent.workflowKey,
        parent.runRef
      );
      await appendOutput(manifest, 0, "plan output");
      await appendOutput(manifest, 2, "after output");
      return parent;
    }

    async function readFiles(dir: string): Promise<Record<string, string>> {
      const files: Record<string, string> = {};
      for (const name of (await fs.readdir(dir)).sort()) {
        files[name] = await fs.readFile(path.join(dir, name), "utf8");
      }
      return files;
    }

    const testManifestPath = (handle: {
      workflowKey: WorkflowKey;
      runRef: RunRef;
    }) =>
      WorkflowPaths.manifestPath(workspace, handle.workflowKey, handle.runRef);

    /** Reads `$parent:all` the way the test run's own steps do. */
    const readParentAs = (handle: {
      workflowKey: WorkflowKey;
      runRef: RunRef;
    }) =>
      new AddressedPriorContextResolver(
        workspace,
        new RunOutputResolver(new TimelineRecorder()),
        { workspaceRoot: workspace },
        undefined,
        testManifestPath(handle)
      ).resolve([{ parent: "all" }], async () => []);

    test("a level-1 test on a run reads the parent up to the wrapper, not after, and leaves the run untouched", async () => {
      const parent = await seedRunParent([script, readsParent]);
      const parentRunDir = WorkflowPaths.runDir(
        workspace,
        parent.workflowKey,
        parent.runRef
      );
      const parentManifest = await new TimelineRecorder().readManifest(
        WorkflowPaths.manifestPath(workspace, parent.workflowKey, parent.runRef)
      );
      const before = await readFiles(parentRunDir);

      // The step reads the parent, but a parent run serves it: no warning.
      const handle = await launcher.launch({
        address: inlineAddress(parent.runAddress, [parent.wrapperId]),
        expectedDefinitionRevision: 1,
      });
      await handle.done;

      const manifest = await new TimelineRecorder().readManifest(
        testManifestPath(handle)
      );
      assert.deepStrictEqual(manifest.launchContext?.referenceParent, {
        workflowKey: parent.workflowKey,
        runRef: parent.runRef,
        scope: {
          queueBoundary: 1,
          finalStepPassesVisible: 0,
          timelineCutoff: parentManifest.nextSequence - 1,
          definitionRevision: 1,
        },
      });
      assert.strictEqual(manifest.launchContext?.testIsolation, true);

      const items = await readParentAs(handle);
      assert.ok(items.length > 0, "the parent's earlier output is served");
      const text = JSON.stringify(items);
      assert.match(text, /plan output/);
      assert.doesNotMatch(text, /after output/);
      assert.ok(items.every((item) => item.fromParent));

      assert.deepStrictEqual(
        await readFiles(parentRunDir),
        before,
        "the parent run's files are byte-identical"
      );
    });

    test("a seeded re-run of a test run reads the same parent run and scope", async () => {
      const parent = await seedRunParent([script, readsParent]);
      const handle = await launcher.launch({
        address: inlineAddress(parent.runAddress, [parent.wrapperId]),
        expectedDefinitionRevision: 1,
      });
      await handle.done;
      const original = JSON.stringify(await readParentAs(handle));

      const seeded = await WorkingFileManager.seedNewRun(
        workspace,
        handle.workflowKey,
        handle.runRef
      );
      const rerun = { workflowKey: handle.workflowKey, runRef: seeded.runRef };
      const manifest = await new TimelineRecorder().readManifest(
        testManifestPath(rerun)
      );
      assert.strictEqual(manifest.launchContext?.testIsolation, true);
      const items = await readParentAs(rerun);
      assert.ok(items.length > 0);
      assert.strictEqual(JSON.stringify(items), original);
      assert.doesNotMatch(JSON.stringify(items), /after output/);
    });

    test("a draft base and a level-2 frame have no scope: a $parent: read fails parentless, after a warning", async () => {
      const draft = await draftParent([wrapper([script, readsParent])]);
      await assert.rejects(
        launcher.launch({
          address: inlineAddress(draft.base, [draft.stepIds[0]]),
          expectedDefinitionRevision: 1,
        }),
        InlineTestRunNeedsConfirmationError
      );
      const accepted = await launcher.launch({
        address: inlineAddress(draft.base, [draft.stepIds[0]]),
        expectedDefinitionRevision: 1,
        acknowledgeParentOutputReads: true,
      });
      await accepted.done;
      const draftManifest = await new TimelineRecorder().readManifest(
        testManifestPath(accepted)
      );
      assert.strictEqual(
        draftManifest.launchContext?.referenceParent,
        undefined
      );
      await assert.rejects(
        readParentAs(accepted),
        new Error(PARENT_OUTPUT_PARENTLESS_MESSAGE)
      );

      // A run base too, one level down: its immediate parent is not a run.
      const parent = await seedRunParent([
        script,
        {
          type: "workflow",
          workflow: { worktree: MANAGED, steps: [script, readsParent] },
        } as WorkflowStep,
      ]);
      const address = inlineAddress(parent.runAddress, [
        parent.wrapperId,
        "p2",
      ]);
      await assert.rejects(
        launcher.launch({ address, expectedDefinitionRevision: 1 }),
        InlineTestRunNeedsConfirmationError
      );
      const nested = await launcher.launch({
        address,
        expectedDefinitionRevision: 1,
        acknowledgeParentOutputReads: true,
      });
      await nested.done;
      const nestedManifest = await new TimelineRecorder().readManifest(
        testManifestPath(nested)
      );
      assert.strictEqual(
        nestedManifest.launchContext?.referenceParent,
        undefined
      );
      await assert.rejects(
        readParentAs(nested),
        new Error(PARENT_OUTPUT_PARENTLESS_MESSAGE)
      );
    });

    test("a finalStep wrapper has a scope only while a final-step pass is under way", async () => {
      const parent = await seedRunParent([script]);
      const run = await readWorkingFile(parent.runPath);
      const withFinal = async (finalStep: unknown) =>
        writeTrustedRunFile(parent.runPath, {
          ...run,
          finalStep: wrapper([script]),
          _runtime: { ...(run as WorkingFile)._runtime, finalStep },
        });
      const address = () =>
        inlineAddress(parent.runAddress, [STEP_KEY_FORMAT.FINAL_STEP]);
      const referenceOf = async (handle: {
        workflowKey: WorkflowKey;
        runRef: RunRef;
      }) =>
        (await new TimelineRecorder().readManifest(testManifestPath(handle)))
          .launchContext?.referenceParent;

      await withFinal({ phase: "queue", loopCount: 0 });
      const none = await launcher.launch({
        address: address(),
        expectedDefinitionRevision: 1,
      });
      await none.done;
      assert.strictEqual(await referenceOf(none), undefined);

      await withFinal({ phase: "finalStep", loopCount: 1 });
      const some = await launcher.launch({
        address: address(),
        expectedDefinitionRevision: 1,
      });
      await some.done;
      const reference = await referenceOf(some);
      assert.strictEqual(reference?.scope.queueBoundary, 3);
      assert.strictEqual(reference?.scope.finalStepPassesVisible, 1);
    });

    test("a referenceParent edited into the manifest reads as absent", async () => {
      const parent = await seedRunParent([script]);
      const handle = await launcher.launch({
        address: inlineAddress(parent.runAddress, [parent.wrapperId]),
        expectedDefinitionRevision: 1,
      });
      await handle.done;
      assert.ok((await readParentAs(handle)).length > 0);

      // Widen what the wrapper could see, as a sandboxed harness might.
      const file = testManifestPath(handle);
      const manifest = JSON.parse(await fs.readFile(file, "utf8"));
      manifest.launchContext.referenceParent.scope.queueBoundary = 3;
      await fs.writeFile(file, JSON.stringify(manifest));
      await assert.rejects(
        readParentAs(handle),
        new Error(PARENT_OUTPUT_PARENTLESS_MESSAGE)
      );
    });
  });
});

suite("materializeInlineChain", () => {
  const base = {
    harness: "claude-cli",
    maxSteps: 9,
    vars: { a: "1" },
    _runtime: { settingsDefaultedKeys: ["maxSteps"] },
    steps: [
      {
        type: "workflow",
        name: "Outer",
        _runtime: { stepId: "s-outer" },
        workflow: {
          model: "level-one-model",
          steps: [
            { prompt: "a" },
            {
              type: "workflow",
              workflow: { vars: { b: "2" }, steps: [{ prompt: "deep" }] },
            },
          ],
        },
      },
    ],
  } as unknown as PromptFile;

  test("applies root host variables over child variables", () => {
    const root = structuredClone(base) as PromptFile & {
      _runtime: { cliVarNames: string[]; settingsDefaultedKeys: string[] };
    };
    root.vars = { a: "host" };
    root._runtime.cliVarNames = ["a"];
    const outer = root.steps![0] as unknown as {
      workflow: { steps: { workflow?: { vars: Record<string, string> } }[] };
    };
    outer.workflow.steps[1].workflow!.vars.a = "child";
    const chain = materializeInlineChain(root, ["s-outer", "p2"], "Parent");
    assert.strictEqual(chain.definition.vars?.a, "host");
  });

  test("layers the authored root only, and labels each level by position", () => {
    const chain = materializeInlineChain(base, ["s-outer", "p2"], "Parent");
    const definition = chain.definition as unknown as Record<string, unknown>;
    assert.strictEqual(definition.harness, "claude-cli");
    assert.strictEqual(definition.model, "level-one-model");
    // A settings-backfilled key is not "from the parent".
    assert.strictEqual("maxSteps" in definition, false);
    assert.deepStrictEqual(chain.definition.vars, { a: "1", b: "2" });
    assert.strictEqual(chain.displayName, "Outer · step 2");
  });

  test("a file level resolves its seeded worktree presets for a grandchild's reference", () => {
    const settings = new SnapshotSettingsSource({
      ...captureRunSettingsSnapshot(LIVE_SETTINGS_SOURCE),
      worktreePresets: { lane: { mode: "managed", keep: true } },
      defaultWorktreePresets: ["lane"],
    });
    const root = {
      steps: [
        {
          type: "workflow",
          workflow: "sub/lane.ctrlyoke.json",
          _runtime: { stepId: "s-file" },
          resolvedWorkflow: {
            definition: {
              steps: [
                { prompt: "a" },
                {
                  type: "workflow",
                  workflow: {
                    worktree: { use: "lane" },
                    steps: [{ prompt: "x" }, { prompt: "y" }],
                  },
                },
              ],
            },
            sourcePath: "/repo/sub/lane.ctrlyoke.json",
            sourceHash: "d".repeat(64),
            loadedAt: 1,
          },
        },
      ],
    } as unknown as PromptFile;
    const chain = materializeInlineChain(root, ["s-file", "p2"], "Parent", {
      settings,
    });
    assert.deepStrictEqual(chain.definition.worktree, {
      mode: "managed",
      keep: true,
    });
    assert.strictEqual(chain.innermostIsFile, false);
  });

  test("a nested child's worktree reference resolves against the middle definition's catalog, not the top-level one", () => {
    const nested = {
      worktreePresets: {
        lane: { mode: "named", branch: "top-lane" },
        top: { mode: "named", branch: "top-only" },
      },
      steps: [
        {
          type: "workflow",
          _runtime: { stepId: "s-middle" },
          workflow: {
            worktreePresets: { lane: { mode: "named", branch: "middle-lane" } },
            steps: [
              { prompt: "a" },
              {
                type: "workflow",
                _runtime: { stepId: "s-inner" },
                workflow: {
                  worktree: { use: "lane" },
                  steps: [{ prompt: "x" }, { prompt: "y" }],
                },
              },
            ],
          },
        },
      ],
    } as unknown as PromptFile;
    const chain = materializeInlineChain(nested, ["s-middle", "s-inner"]);
    assert.deepStrictEqual(chain.definition.worktree, {
      mode: "named",
      branch: "middle-lane",
    });

    // A name only the top-level catalog defines is not visible to the
    // nested child: the middle definition is its parent.
    const middleLacksIt = structuredClone(nested);
    (
      middleLacksIt.steps![0] as unknown as {
        workflow: {
          worktreePresets?: unknown;
          steps: Array<{ workflow?: { worktree?: unknown } }>;
        };
      }
    ).workflow.steps[1].workflow!.worktree = { use: "top" };
    assert.throws(
      () => materializeInlineChain(middleLacksIt, ["s-middle", "s-inner"]),
      (error: Error) =>
        error instanceof WorktreePresetUnresolvedError &&
        error.message ===
          "worktree: Preset 'top' isn't defined in this workflow."
    );
  });
});
