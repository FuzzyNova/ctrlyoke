import * as assert from "assert";
import * as fs from "fs/promises";
import * as path from "path";
import { execFileSync } from "child_process";
import { suite, test, setup, teardown } from "mocha";
import { WorkflowInstance } from "../../core/WorkflowInstance";
import { WorkflowLineageRepository } from "../../core/orchestration/WorkflowLineageRepository";
import { SubWorkflowLauncher } from "../../core/orchestration/SubWorkflowLauncher";
import {
  InlineTestRunLauncher,
  InlineTestRunRefusedError,
  type InlineTestRunBase,
} from "../../core/orchestration/InlineTestRunLauncher";
import { materializeInlineChain } from "../../core/InlineChainMaterializer";
import { TimelineRecorder } from "../../core/orchestration/TimelineRecorder";
import { inlinePathKey } from "../../utils/InlinePath";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import type {
  PromptFile,
  WorkflowKey,
  WorkflowLineageViewAddress,
  WorkflowStep,
  WorkflowViewAddress,
  WorkingFile,
} from "../../types/CtrlYokeTypes";
import {
  INLINE_TEST_RUN_REFUSAL_REASONS,
  STEP_KEY_FORMAT,
  TEST_LINEAGE_EDIT_REFUSED_MESSAGE,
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
import {
  createDraftParent,
  createInlineTestOrchestrator,
  createRunParent,
  inlineMutation,
  readWorkingFile,
  viewClientsAs,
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

  setup(() => {
    workspace = makeTempDir("ctrlyoke-inline-test-run-");
    initGitRepository(workspace);
    lineages = new WorkflowLineageRepository();
    instances = [];
    launcher = new InlineTestRunLauncher({
      workspaceRoot: workspace,
      lineages,
      readBase: readBase,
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
      { subWorkflowHost: host, ancestorPaths: options.ancestorPaths }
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
    assert.strictEqual(descriptor.parentLineage, undefined);
    const manifest = await new TimelineRecorder().readManifest(
      WorkflowPaths.manifestPath(workspace, handle.workflowKey, handle.runRef)
    );
    assert.strictEqual(manifest.parentRun, undefined);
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

  test("a pending, started, stale or vanished frame is refused and nothing is allocated", async () => {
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
    const [first, second] = parent.stepIds;
    const draft = parent.workingFilePath;
    const working = await readWorkingFile(draft);
    working.steps![1]._runtime = {
      ...working.steps![1]._runtime,
      startedAt: Date.now(),
    };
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
          address: inlineAddress(parent.base, [second]),
          expectedDefinitionRevision: 1,
        }),
      INLINE_TEST_RUN_REFUSAL_REASONS.READ_ONLY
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

  test("a placement that would touch a real checkout or merge is refused", async () => {
    const wrap = (worktree: unknown) =>
      ({
        type: "workflow",
        workflow: {
          ...(worktree === undefined ? {} : { worktree }),
          steps: [{ type: "script", script: "node -e 0" }],
        },
      }) as WorkflowStep;
    const parent = await draftParent([
      wrap(undefined),
      wrap(false),
      wrap({ mode: "named", branch: "keep-me" }),
      wrap({ mode: "managed", merge: true }),
    ]);
    for (const stepId of parent.stepIds) {
      const error = await assertRefused(
        () =>
          launcher.launch({
            address: inlineAddress(parent.base, [stepId]),
            expectedDefinitionRevision: 1,
          }),
        INLINE_TEST_RUN_REFUSAL_REASONS.UNSUPPORTED_PLACEMENT
      );
      assert.ok(error.message.includes("cannot be test-run yet"));
    }
    const root = await lineages.readDescriptor(workspace, parent.workflowKey);
    assert.strictEqual(root.testRunLineages, undefined);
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

  test("a definition edit addressed to a test lineage is refused", async () => {
    const parent = await draftParent([
      { type: "workflow", workflow: { prompt: "x" } } as WorkflowStep,
    ]);
    const test = await lineages.resolveTestLineage(
      workspace,
      parent.workflowKey,
      parent.stepIds[0],
      { nameHint: "t", workflowName: "T" }
    );
    const orchestrator = createInlineTestOrchestrator(workspace, "host-test");
    const address: WorkflowViewAddress = {
      workflowKey: test.workflowKey,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
    };
    viewClientsAs(orchestrator, [["browser:test", address]]);
    await assert.rejects(
      orchestrator.prepareDefinitionMutation(
        inlineMutation(address, 1),
        "browser:test"
      ),
      (error: Error) => error.message === TEST_LINEAGE_EDIT_REFUSED_MESSAGE
    );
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

  test("layers the authored root only, and labels each level by position", () => {
    const chain = materializeInlineChain(base, ["s-outer", "p2"], "Parent");
    const definition = chain.definition as unknown as Record<string, unknown>;
    assert.strictEqual(definition.harness, "claude-cli");
    assert.strictEqual(definition.model, "level-one-model");
    // A settings-backfilled key is not "from the parent".
    assert.strictEqual("maxSteps" in definition, false);
    assert.deepStrictEqual(chain.definition.vars, { a: "1", b: "2" });
    assert.strictEqual(chain.displayName, "Outer · step 2");
    assert.strictEqual(chain.levelOneWrapper.name, "Outer");
  });
});
