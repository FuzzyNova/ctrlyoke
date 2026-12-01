import { suite, test, setup, teardown } from "mocha";
import * as assert from "assert";
import * as fs from "fs/promises";
import * as path from "path";
import { execFileSync } from "child_process";
import { WorkflowOrchestrator } from "../../core/WorkflowOrchestrator";
import type {
  RunRef,
  WorkflowKey,
  WorkflowStep,
  WorkflowViewAddress,
  WorkingFile,
} from "../../types/CtrlYokeTypes";
import {
  ACTION_TYPES,
  EXECUTION_STATES,
  INLINE_TEST_RUN_CONFIRMATION_KINDS,
  INLINE_TEST_RUN_REFUSAL_REASONS,
  INLINE_TEST_RUN_RESULT_STATUSES,
  MESSAGE_TYPES,
  STEP_KEY_FORMAT,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "../../types/DashboardConstants";
import type {
  InlineTestRunBadgesMessage,
  InlineTestRunResultMessage,
  RunInlineTestMessage,
} from "../../types/WebviewMessageTypes";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { inlinePathKey } from "../../utils/InlinePath";
import {
  isActiveLock,
  readWorkflowLockInspection,
} from "../../utils/WorkflowLockInspector";
import { WorkflowLineageRepository } from "../../core/orchestration/WorkflowLineageRepository";
import { SubWorkflowLauncher } from "../../core/orchestration/SubWorkflowLauncher";
import { WorkflowInstance } from "../../core/WorkflowInstance";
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
import { TimelineRecorder } from "../../core/orchestration/TimelineRecorder";
import {
  createDraftParent,
  createInlineTestOrchestrator,
  createRunParent,
  inlineMutation,
  readWorkingFile,
  viewClientsAs,
} from "../helpers/inlineProjectionHarness";

type InlineAddress = Extract<WorkflowViewAddress, { kind: "inline" }>;

const CLIENT = "browser:test-run";
const OTHER = "browser:other-viewer";
const LAUNCHER = "browser:launcher";
const MANAGED = { mode: "managed" } as const;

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
    { stdio: "ignore" }
  );
}

async function waitFor(
  condition: () => boolean | Promise<boolean>,
  what: string
): Promise<void> {
  for (let attempt = 0; attempt < 400; attempt++) {
    if (await condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.fail(`timed out waiting for ${what}`);
}

function scriptWrapper(
  script: string,
  worktree: unknown = MANAGED,
  extra: Record<string, unknown> = {}
): WorkflowStep {
  return {
    type: "workflow",
    workflow: { worktree, steps: [{ type: "script", script }] },
    ...extra,
  } as WorkflowStep;
}

suite("Inline workflow Test run: host wiring (RUN_INLINE_TEST)", () => {
  let workspace: string;
  let orchestrator: WorkflowOrchestrator;
  let messages: Map<string, any[]>;
  let instances: WorkflowInstance[];

  /**
   * The instance a launched test executes in: script steps on a mock harness,
   * as the launcher suite builds them. The registry's real instances also run
   * the workspace-trust gate, which is not what these tests are about.
   */
  function createInstance(
    options: SubWorkflowInstanceOptions
  ): SubWorkflowInstance {
    const platform = new MockPlatform(workspace);
    const detector = new MockHarnessIntegration(undefined, false);
    const host: SubWorkflowLauncher = new SubWorkflowLauncher(() =>
      createInstance({ concurrent: false, ancestorPaths: [] })
    );
    const instance = new WorkflowInstance(
      platform,
      undefined,
      new MockIntegrationFactory(platform, undefined),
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

  setup(async () => {
    workspace = await makeTempDir("ctrlyoke-inline-test-host-");
    initGitRepository(workspace);
    instances = [];
    orchestrator = createInlineTestOrchestrator(workspace, "inline-test-host");
    const registry = (orchestrator as any).workflowInstanceRegistry;
    registry.createLauncherOwnedInstance = createInstance;
    registry.releaseLauncherOwnedInstance = () => undefined;
  });

  teardown(async () => {
    for (const instance of instances) {
      await instance.outputHistoryManager.flushPendingIndexRefresh();
      instance.dispose();
    }
    await removeTempDir(workspace);
  });

  async function draftParent(steps: WorkflowStep[]) {
    const created = await createDraftParent(workspace, steps);
    const working = await readWorkingFile(created.workingFilePath);
    return {
      ...created,
      base: {
        workflowKey: created.workflowKey,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
      } as const,
      stepIds: (working.steps ?? []).map((step) => step._runtime!.stepId!),
      revision: working.definitionRevision ?? 1,
    };
  }

  function inlineAddress(
    parent: { workflowKey: WorkflowKey },
    inlinePath: string[]
  ): InlineAddress {
    return {
      workflowKey: parent.workflowKey,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.INLINE,
      base: {
        workflowKey: parent.workflowKey,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
      },
      inlinePath,
    };
  }

  function request(
    address: InlineAddress,
    expectedDefinitionRevision: number,
    extra: Partial<RunInlineTestMessage> = {}
  ): RunInlineTestMessage {
    return {
      type: MESSAGE_TYPES.RUN_INLINE_TEST,
      requestId: "req-1",
      address,
      expectedDefinitionRevision,
      ...extra,
    };
  }

  async function launched(
    result: InlineTestRunResultMessage
  ): Promise<{ workflowKey: WorkflowKey; runRef: RunRef }> {
    assert.strictEqual(
      result.status,
      INLINE_TEST_RUN_RESULT_STATUSES.LAUNCHED,
      JSON.stringify(result)
    );
    if (result.status !== INLINE_TEST_RUN_RESULT_STATUSES.LAUNCHED) {
      throw new Error("unreachable");
    }
    return result.testRun;
  }

  /** The path's latest test run has ended and let go of its lineage's runner lock. */
  async function settled(address: InlineAddress): Promise<void> {
    await waitFor(async () => {
      const listed = await orchestrator.loadInlineTestRuns({
        type: MESSAGE_TYPES.LOAD_INLINE_TEST_RUNS,
        requestId: "poll",
        address,
      });
      const latest = listed.runs[0]?.summary.executionState;
      return (
        listed.workflowKey !== undefined &&
        latest !== undefined &&
        latest !== EXECUTION_STATES.RUNNING &&
        latest !== EXECUTION_STATES.IDLE &&
        !isActiveLock(
          await readWorkflowLockInspection(workspace, listed.workflowKey)
        )
      );
    }, "the test run to settle");
  }

  function badgeMessages(clientId: string): InlineTestRunBadgesMessage[] {
    return (messages.get(clientId) ?? []).filter(
      (message): message is InlineTestRunBadgesMessage =>
        message.type === MESSAGE_TYPES.INLINE_TEST_RUN_BADGES
    );
  }

  test("launches the committed version, answers with the run to open, and leaves the parent alone", async () => {
    const parent = await draftParent([
      { prompt: "first" } as WorkflowStep,
      scriptWrapper("node -e 0"),
    ]);
    const address = inlineAddress(parent, [parent.stepIds[1]]);
    messages = viewClientsAs(orchestrator, [[CLIENT, address]]);
    const before = await fs.readFile(parent.workingFilePath, "utf8");

    const result = await orchestrator.runInlineTest(
      CLIENT,
      request(address, parent.revision)
    );
    assert.strictEqual(result.requestId, "req-1");
    assert.deepStrictEqual(result.address, address);
    const testRun = await launched(result);
    await settled(address);

    assert.notStrictEqual(testRun.workflowKey, parent.workflowKey);
    const runFile = await readWorkingFile(
      WorkflowPaths.runFilePath(workspace, testRun.workflowKey, testRun.runRef)
    );
    assert.strictEqual(
      runFile._runtime?.executionState,
      EXECUTION_STATES.COMPLETED
    );
    const descriptor = await new WorkflowLineageRepository().readDescriptor(
      workspace,
      testRun.workflowKey
    );
    assert.deepStrictEqual(descriptor.testRunOf, {
      workflowKey: parent.workflowKey,
      inlinePath: inlinePathKey([parent.stepIds[1]]),
    });
    assert.strictEqual(
      await fs.readFile(parent.workingFilePath, "utf8"),
      before,
      "the parent's file is untouched"
    );
  });

  test("every refusal is a typed result and starts nothing", async () => {
    const release = path.join(workspace, "release");
    const parent = await draftParent([scriptWrapper(holdScript(release))]);
    const address = inlineAddress(parent, [parent.stepIds[0]]);
    messages = viewClientsAs(orchestrator, [[CLIENT, address]]);
    const refused = async (
      result: InlineTestRunResultMessage,
      reason: string
    ): Promise<void> => {
      assert.strictEqual(
        result.status,
        INLINE_TEST_RUN_RESULT_STATUSES.REFUSED,
        JSON.stringify(result)
      );
      if (result.status === INLINE_TEST_RUN_RESULT_STATUSES.REFUSED) {
        assert.strictEqual(result.reason, reason);
        assert.ok(result.error.length > 0);
      }
    };

    // Stale revision.
    await refused(
      await orchestrator.runInlineTest(
        CLIENT,
        request(address, parent.revision + 5)
      ),
      INLINE_TEST_RUN_REFUSAL_REASONS.STALE_REVISION
    );
    // A frame the parent does not hold yet.
    const pending = inlineAddress(parent, [
      `${STEP_KEY_FORMAT.PENDING_PREFIX}1`,
    ]);
    messages = viewClientsAs(orchestrator, [[CLIENT, pending]]);
    await refused(
      await orchestrator.runInlineTest(
        CLIENT,
        request(pending, parent.revision)
      ),
      INLINE_TEST_RUN_REFUSAL_REASONS.UNCOMMITTED
    );
    // A message for a view the client is no longer on (after Back).
    messages = viewClientsAs(orchestrator, [
      [CLIENT, parent.base as WorkflowViewAddress],
    ]);
    await refused(
      await orchestrator.runInlineTest(
        CLIENT,
        request(address, parent.revision)
      ),
      INLINE_TEST_RUN_REFUSAL_REASONS.FAILED
    );
    const root = await new WorkflowLineageRepository().readDescriptor(
      workspace,
      parent.workflowKey
    );
    assert.strictEqual(root.testRunLineages, undefined, "nothing allocated");

    // A second test of a live path.
    messages = viewClientsAs(orchestrator, [[CLIENT, address]]);
    await launched(
      await orchestrator.runInlineTest(
        CLIENT,
        request(address, parent.revision)
      )
    );
    await refused(
      await orchestrator.runInlineTest(
        CLIENT,
        request(address, parent.revision)
      ),
      INLINE_TEST_RUN_REFUSAL_REASONS.ALREADY_RUNNING
    );
    await fs.writeFile(release, "go");
    await settled(address);
  });

  test("steps that read the parent's output need a yes first, and the yes launches", async () => {
    const parent = await draftParent([
      {
        type: "workflow",
        workflow: {
          worktree: MANAGED,
          steps: [
            { type: "script", script: "node -e 0" },
            { prompt: "Summarize $parent:previous" },
          ],
        },
      } as WorkflowStep,
    ]);
    const address = inlineAddress(parent, [parent.stepIds[0]]);
    messages = viewClientsAs(orchestrator, [[CLIENT, address]]);

    const first = await orchestrator.runInlineTest(
      CLIENT,
      request(address, parent.revision)
    );
    assert.strictEqual(
      first.status,
      INLINE_TEST_RUN_RESULT_STATUSES.NEEDS_CONFIRMATION
    );
    if (first.status === INLINE_TEST_RUN_RESULT_STATUSES.NEEDS_CONFIRMATION) {
      assert.strictEqual(
        first.confirmation,
        INLINE_TEST_RUN_CONFIRMATION_KINDS.PARENT_OUTPUT_READS
      );
      assert.deepStrictEqual(first.details, ["Step 2: $parent:previous"]);
      assert.match(first.message, /parent/i);
    }
    const root = await new WorkflowLineageRepository().readDescriptor(
      workspace,
      parent.workflowKey
    );
    assert.strictEqual(root.testRunLineages, undefined, "nothing allocated");
  });

  test("the workspace checkout is handed back for the dashboard to confirm, and the re-send launches", async () => {
    const parent = await draftParent([scriptWrapper("node -e 0", false)]);
    const address = inlineAddress(parent, [parent.stepIds[0]]);
    messages = viewClientsAs(orchestrator, [[CLIENT, address]]);

    // The client is told what to confirm; the host never asks natively.
    const unasked = await orchestrator.runInlineTest(
      CLIENT,
      request(address, parent.revision)
    );
    assert.strictEqual(
      unasked.status,
      INLINE_TEST_RUN_RESULT_STATUSES.NEEDS_CONFIRMATION
    );
    if (unasked.status === INLINE_TEST_RUN_RESULT_STATUSES.NEEDS_CONFIRMATION) {
      assert.strictEqual(
        unasked.confirmation,
        INLINE_TEST_RUN_CONFIRMATION_KINDS.WORKSPACE_CHECKOUT
      );
      assert.ok(unasked.message.includes(workspace), unasked.message);
    }

    // The re-send that carries the acknowledgement launches.
    await launched(
      await orchestrator.runInlineTest(
        CLIENT,
        request(address, parent.revision, { confirmWorkspaceCheckout: true })
      )
    );
    await settled(address);
  });

  test("the run panel lists a path's test runs labelled Test run, newest first", async () => {
    const parent = await draftParent([
      scriptWrapper("node -e 0"),
      scriptWrapper("node -e 0"),
    ]);
    const first = inlineAddress(parent, [parent.stepIds[0]]);
    const second = inlineAddress(parent, [parent.stepIds[1]]);
    messages = viewClientsAs(orchestrator, [[CLIENT, first]]);
    const list = (address: InlineAddress) =>
      orchestrator.loadInlineTestRuns({
        type: MESSAGE_TYPES.LOAD_INLINE_TEST_RUNS,
        requestId: "list-1",
        address,
      });

    const empty = await list(first);
    assert.deepStrictEqual(empty.runs, []);
    assert.strictEqual(empty.workflowKey, undefined);
    assert.strictEqual(empty.requestId, "list-1");

    await launched(
      await orchestrator.runInlineTest(CLIENT, request(first, parent.revision))
    );
    await settled(first);
    await launched(
      await orchestrator.runInlineTest(CLIENT, request(first, parent.revision))
    );
    await waitFor(
      async () => (await list(first)).runs.length === 2,
      "two runs"
    );
    await settled(first);

    const listed = await list(first);
    assert.deepStrictEqual(
      listed.runs.map((run) => [run.label, run.crumbLabel]),
      [
        ["Test run", "Test run #2"],
        ["Test run", "Test run #1"],
      ]
    );
    assert.ok(
      listed.runs.every((run) => run.summary.workflowKey === listed.workflowKey)
    );
    // Another path has its own lineage and no runs.
    assert.deepStrictEqual((await list(second)).runs, []);
  });

  test("wrapper rows carry a badge while a test at or below them is live, and a grandchild bubbles to level 1", async () => {
    const releaseOuter = path.join(workspace, "release-outer");
    const releaseInner = path.join(workspace, "release-inner");
    const parent = await draftParent([
      {
        type: "workflow",
        name: "Outer",
        workflow: {
          worktree: MANAGED,
          steps: [
            { type: "script", script: holdScript(releaseOuter) },
            scriptWrapper(holdScript(releaseInner), MANAGED, { name: "Inner" }),
          ],
        },
      } as WorkflowStep,
    ]);
    const outer = parent.stepIds[0];
    const level1 = inlineAddress(parent, [outer]);
    const grandchild = inlineAddress(parent, [outer, "p2"]);
    messages = viewClientsAs(orchestrator, [
      [CLIENT, parent.base as WorkflowViewAddress],
      [OTHER, level1],
      [LAUNCHER, grandchild],
    ]);

    // Nothing live: every viewer is told so on navigation.
    await orchestrator.publishInlineTestRunBadges(CLIENT, true);
    await orchestrator.publishInlineTestRunBadges(OTHER, true);
    assert.deepStrictEqual(badgeMessages(CLIENT).at(-1)?.badges, []);

    // Only the grandchild's test is live: the parent shows it on the level-1 row.
    (orchestrator as any).viewAddressRegistry.set(LAUNCHER, grandchild);
    const grandRun = await launched(
      await orchestrator.runInlineTest(
        LAUNCHER,
        request(grandchild, parent.revision)
      )
    );
    await waitFor(
      () =>
        badgeMessages(CLIENT).some((message) =>
          message.badges.some((badge) => badge.segment === outer)
        ),
      "the level-1 badge to be pushed to the parent's viewer"
    );
    const bubbled = badgeMessages(CLIENT).at(-1)!;
    assert.deepStrictEqual(bubbled.address, parent.base);
    assert.strictEqual(bubbled.badges.length, 1);
    assert.strictEqual(bubbled.badges[0].segment, outer);
    assert.strictEqual(bubbled.badges[0].testRuns.length, 1);
    const [badgeRun] = bubbled.badges[0].testRuns;
    assert.deepStrictEqual(badgeRun.inlinePath, [outer, "p2"]);
    assert.strictEqual(badgeRun.workflowKey, grandRun.workflowKey);
    assert.strictEqual(badgeRun.runRef, grandRun.runRef);
    assert.strictEqual(badgeRun.executionState, EXECUTION_STATES.RUNNING);
    assert.strictEqual(badgeRun.crumbLabel, "Test run #1");

    // The viewer inside level 1 sees it on the inner wrapper's own row.
    (orchestrator as any).viewAddressRegistry.set(OTHER, level1);
    await orchestrator.publishInlineTestRunBadges(OTHER, true);
    const inside = badgeMessages(OTHER).at(-1)!;
    assert.deepStrictEqual(inside.address, level1);
    assert.deepStrictEqual(
      inside.badges.map((badge) => badge.segment),
      ["p2"]
    );

    // A test of level 1 itself is live too: the row lists the shallowest first.
    await launched(
      await orchestrator.runInlineTest(OTHER, request(level1, parent.revision))
    );
    await waitFor(
      () =>
        (badgeMessages(CLIENT).at(-1)?.badges[0]?.testRuns.length ?? 0) === 2,
      "both tests on the level-1 row"
    );
    const both = badgeMessages(CLIENT).at(-1)!.badges[0].testRuns;
    assert.deepStrictEqual(
      both.map((run) => run.inlinePath.length),
      [1, 2],
      "the badge opens the wrapper's own test first"
    );

    // Settling clears each test's share, pushed without any navigation.
    await fs.writeFile(releaseInner, "go");
    await waitFor(
      () =>
        (badgeMessages(CLIENT).at(-1)?.badges[0]?.testRuns.length ?? 0) === 1,
      "the grandchild's test to leave the badge"
    );
    await fs.writeFile(releaseOuter, "go");
    await waitFor(
      () => badgeMessages(CLIENT).at(-1)?.badges.length === 0,
      "the badge to clear when every test settled"
    );
  });

  test("a level-1 test opened from a run is served by that run: no warning, and the reference is recorded", async () => {
    const parent = await createRunParent(
      workspace,
      [
        {
          type: "workflow",
          workflow: {
            worktree: MANAGED,
            steps: [
              { type: "script", script: "node -e 0" },
              { prompt: "Summarize $parent:previous", enabled: false },
            ],
          },
        } as WorkflowStep,
      ],
      0
    );
    const address: InlineAddress = {
      workflowKey: parent.workflowKey,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.INLINE,
      base: parent.runAddress,
      inlinePath: [parent.wrapperId],
    };
    messages = viewClientsAs(orchestrator, [[CLIENT, address]]);

    const testRun = await launched(
      await orchestrator.runInlineTest(CLIENT, request(address, 1))
    );
    await settled(address);

    const manifest = await new TimelineRecorder().readManifest(
      WorkflowPaths.manifestPath(workspace, testRun.workflowKey, testRun.runRef)
    );
    assert.strictEqual(manifest.parentRun, undefined);
    assert.strictEqual(
      manifest.launchContext?.referenceParent?.runRef,
      parent.runRef
    );
    assert.strictEqual(
      manifest.launchContext?.referenceParent?.scope.queueBoundary,
      0
    );
  });

  test("badge pushes for one client are delivered in order: a slow older derivation never overwrites a newer one", async () => {
    const release = path.join(workspace, "release-stale");
    const parent = await draftParent([scriptWrapper(holdScript(release))]);
    const level1 = inlineAddress(parent, [parent.stepIds[0]]);
    messages = viewClientsAs(orchestrator, [
      [CLIENT, parent.base as WorkflowViewAddress],
      [LAUNCHER, level1],
    ]);
    await launched(
      await orchestrator.runInlineTest(
        LAUNCHER,
        request(level1, parent.revision)
      )
    );
    await waitFor(
      () => badgeMessages(CLIENT).at(-1)?.badges.length === 1,
      "the live badge to reach the parent's viewer"
    );

    // Hold the next derivation after it has read the live test, so it ends up
    // describing a state that is gone by the time it finishes.
    let reachedGate = false;
    let openGate: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (openGate = resolve));
    const realDeps = (orchestrator as any).inlineTestRunViewsDeps.bind(
      orchestrator
    );
    let gateNext = true;
    (orchestrator as any).inlineTestRunViewsDeps = () => {
      const deps = realDeps();
      if (!gateNext) return deps;
      gateNext = false;
      return {
        ...deps,
        getRunSummaries: async (key: WorkflowKey) => {
          const summaries = await deps.getRunSummaries(key);
          reachedGate = true;
          await gate;
          return summaries;
        },
      };
    };
    const older = orchestrator.publishInlineTestRunBadges(CLIENT, true);
    await waitFor(() => reachedGate, "the older derivation to hold");

    // The test settles; a newer derivation says nothing is live.
    await fs.writeFile(release, "go");
    await settled(level1);
    await waitFor(
      () => badgeMessages(CLIENT).at(-1)?.badges.length === 0,
      "the newer, empty badges"
    );
    const sentBefore = badgeMessages(CLIENT).length;

    openGate();
    await older;
    assert.strictEqual(
      badgeMessages(CLIENT).length,
      sentBefore,
      "the older derivation sent nothing after the newer one"
    );
    assert.deepStrictEqual(badgeMessages(CLIENT).at(-1)?.badges, []);
  });

  test("a forced badge push that a newer unforced one supersedes still re-sends an unchanged list", async () => {
    const parent = await draftParent([scriptWrapper("node -e 0")]);
    messages = viewClientsAs(orchestrator, [
      [CLIENT, parent.base as WorkflowViewAddress],
    ]);
    await orchestrator.publishInlineTestRunBadges(CLIENT, true);
    const sentBefore = badgeMessages(CLIENT).length;

    // The client navigated back to the same address (forced), and a state
    // change publishes again (unforced) while the forced derivation is held.
    let reachedGate = false;
    let openGate: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (openGate = resolve));
    const internals = orchestrator as any;
    const realDeps = internals.inlineTestRunViewsDeps.bind(orchestrator);
    let gateNext = true;
    internals.inlineTestRunViewsDeps = () => {
      const deps = realDeps();
      if (!gateNext) return deps;
      gateNext = false;
      return {
        ...deps,
        tryReadDescriptor: async (key: WorkflowKey) => {
          reachedGate = true;
          await gate;
          return deps.tryReadDescriptor(key);
        },
      };
    };
    const forced = orchestrator.publishInlineTestRunBadges(CLIENT, true);
    await waitFor(() => reachedGate, "the forced derivation to hold");
    await orchestrator.publishInlineTestRunBadges(CLIENT);
    openGate();
    await forced;
    internals.inlineTestRunViewsDeps = realDeps;

    assert.strictEqual(
      badgeMessages(CLIENT).length,
      sentBefore + 1,
      "the newer derivation sent once, carrying the superseded force"
    );
    assert.strictEqual(internals.forcedTestRunBadgeClients.has(CLIENT), false);
  });

  test("a settled, forgotten test lineage that runs again is followed again; other runs are not", async () => {
    const release = path.join(workspace, "release-readopt");
    const parent = await draftParent([scriptWrapper(holdScript(release))]);
    const level1 = inlineAddress(parent, [parent.stepIds[0]]);
    messages = viewClientsAs(orchestrator, [
      [CLIENT, parent.base as WorkflowViewAddress],
      [LAUNCHER, level1],
    ]);
    const internals = orchestrator as any;
    const testRun = await launched(
      await orchestrator.runInlineTest(
        LAUNCHER,
        request(level1, parent.revision)
      )
    );
    await fs.writeFile(release, "go");
    await waitFor(
      () => !internals.knownTestLineages.has(testRun.workflowKey),
      "the settled test lineage to be forgotten"
    );

    // Continued from its own run panel: no relaunch re-registers it, only
    // the execution state the host observes.
    internals.observeTestRunState({
      workflowKey: testRun.workflowKey,
      executionState: EXECUTION_STATES.RUNNING,
    });
    await waitFor(
      () =>
        internals.knownTestLineages.get(testRun.workflowKey) ===
        parent.workflowKey,
      "the test lineage to be followed again"
    );
    assert.strictEqual(
      internals.testLineageStates.get(testRun.workflowKey),
      EXECUTION_STATES.RUNNING
    );

    // An ordinary run is remembered as not a test only while it executes.
    internals.observeTestRunState({
      workflowKey: parent.workflowKey,
      executionState: EXECUTION_STATES.RUNNING,
    });
    await waitFor(
      () => internals.activeNonTestLineages.has(parent.workflowKey),
      "the ordinary run to be checked"
    );
    assert.strictEqual(
      internals.knownTestLineages.has(parent.workflowKey),
      false
    );
    internals.observeTestRunState({
      workflowKey: parent.workflowKey,
      executionState: EXECUTION_STATES.COMPLETED,
    });
    assert.strictEqual(
      internals.activeNonTestLineages.has(parent.workflowKey),
      false
    );
  });

  test("a client's badge bookkeeping is dropped when it disconnects, and an in-flight derivation does not bring it back", async () => {
    const release = path.join(workspace, "release-disconnect");
    const parent = await draftParent([scriptWrapper(holdScript(release))]);
    const level1 = inlineAddress(parent, [parent.stepIds[0]]);
    messages = viewClientsAs(orchestrator, [
      [CLIENT, parent.base as WorkflowViewAddress],
      [LAUNCHER, level1],
    ]);
    await launched(
      await orchestrator.runInlineTest(
        LAUNCHER,
        request(level1, parent.revision)
      )
    );
    await waitFor(
      () => badgeMessages(CLIENT).at(-1)?.badges.length === 1,
      "the live badge to reach the parent's viewer"
    );
    const internals = orchestrator as any;
    assert.ok(internals.sentTestRunBadges.has(CLIENT));

    // A derivation still in flight when the client goes away.
    let reachedGate = false;
    let openGate: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (openGate = resolve));
    const realDeps = internals.inlineTestRunViewsDeps.bind(orchestrator);
    internals.inlineTestRunViewsDeps = () => {
      const deps = realDeps();
      return {
        ...deps,
        getRunSummaries: async (key: WorkflowKey) => {
          const summaries = await deps.getRunSummaries(key);
          reachedGate = true;
          await gate;
          return summaries;
        },
      };
    };
    const inFlight = orchestrator.publishInlineTestRunBadges(CLIENT, true);
    await waitFor(() => reachedGate, "the derivation to hold");
    orchestrator.unregisterClient(CLIENT);
    internals.inlineTestRunViewsDeps = realDeps;
    openGate();
    await inFlight;

    assert.strictEqual(internals.sentTestRunBadges.has(CLIENT), false);
    assert.strictEqual(internals.testRunBadgeSequence.has(CLIENT), false);
    await fs.writeFile(release, "go");
    await settled(level1);
  });

  test("a test lineage is forgotten once it settles, and when it or its parent is trashed", async () => {
    const release = path.join(workspace, "release-forget");
    const parent = await draftParent([scriptWrapper(holdScript(release))]);
    const level1 = inlineAddress(parent, [parent.stepIds[0]]);
    messages = viewClientsAs(orchestrator, [[CLIENT, level1]]);
    const internals = orchestrator as any;
    const testRun = await launched(
      await orchestrator.runInlineTest(CLIENT, request(level1, parent.revision))
    );
    assert.strictEqual(
      internals.knownTestLineages.get(testRun.workflowKey),
      parent.workflowKey
    );

    // Listing a live test keeps it known; its settling forgets it.
    await orchestrator.loadInlineTestRuns({
      type: MESSAGE_TYPES.LOAD_INLINE_TEST_RUNS,
      requestId: "list-live",
      address: level1,
    });
    assert.ok(internals.knownTestLineages.has(testRun.workflowKey));
    await fs.writeFile(release, "go");
    await waitFor(
      () =>
        !internals.knownTestLineages.has(testRun.workflowKey) &&
        !internals.testLineageStates.has(testRun.workflowKey),
      "the settled test lineage to be forgotten"
    );
    // Listing a settled test does not bring it back.
    const listed = await orchestrator.loadInlineTestRuns({
      type: MESSAGE_TYPES.LOAD_INLINE_TEST_RUNS,
      requestId: "list-settled",
      address: level1,
    });
    assert.strictEqual(listed.runs.length, 1);
    assert.strictEqual(
      internals.knownTestLineages.has(testRun.workflowKey),
      false
    );

    // Trashing the test lineage, or the parent it tests, forgets it too.
    const other = "other-test-2026-01-01T00-00-00" as WorkflowKey;
    internals.knownTestLineages.set(testRun.workflowKey, parent.workflowKey);
    internals.knownTestLineages.set(other, "elsewhere" as WorkflowKey);
    internals.testLineageStates.set(
      testRun.workflowKey,
      EXECUTION_STATES.RUNNING
    );
    orchestrator.forgetRunActivity(testRun.workflowKey);
    assert.deepStrictEqual([...internals.knownTestLineages.keys()], [other]);
    assert.strictEqual(internals.testLineageStates.size, 0);
    internals.knownTestLineages.set(testRun.workflowKey, parent.workflowKey);
    internals.testLineageStates.set(
      testRun.workflowKey,
      EXECUTION_STATES.RUNNING
    );
    orchestrator.forgetRunActivity(parent.workflowKey);
    assert.deepStrictEqual([...internals.knownTestLineages.keys()], [other]);
    assert.strictEqual(internals.testLineageStates.size, 0);
    // A single run's deletion leaves the lineage's bookkeeping alone.
    orchestrator.forgetRunActivity(other, "run-1" as RunRef);
    assert.ok(internals.knownTestLineages.has(other));
  });

  test("a viewed test run is an ordinary run: the dashboard can queue to it", async () => {
    const parent = await draftParent([scriptWrapper("node -e 0")]);
    const address = inlineAddress(parent, [parent.stepIds[0]]);
    messages = viewClientsAs(orchestrator, [[CLIENT, address]]);
    const testRun = await launched(
      await orchestrator.runInlineTest(
        CLIENT,
        request(address, parent.revision)
      )
    );
    await settled(address);

    const runAddress: WorkflowViewAddress = {
      workflowKey: testRun.workflowKey,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
      runRef: testRun.runRef,
    };
    messages = viewClientsAs(orchestrator, [[CLIENT, runAddress]]);
    const runPath = WorkflowPaths.runFilePath(
      workspace,
      testRun.workflowKey,
      testRun.runRef
    );
    const before = await readWorkingFile(runPath);
    const descriptor = await new WorkflowLineageRepository().readDescriptor(
      workspace,
      testRun.workflowKey
    );
    const mutation = inlineMutation(
      runAddress,
      before.definitionRevision ?? 1,
      descriptor.revision
    );
    const parentBefore = await fs.readFile(parent.workingFilePath, "utf8");

    await orchestrator.prepareDefinitionMutation(mutation, CLIENT);
    await orchestrator.executeEphemeralPrompt(
      "queued onto the test run",
      {},
      ACTION_TYPES.QUEUE,
      undefined,
      CLIENT,
      mutation
    );

    const after: WorkingFile = await readWorkingFile(runPath);
    assert.strictEqual(after.steps!.length, before.steps!.length + 1);
    assert.strictEqual(
      (after.steps![after.steps!.length - 1] as { prompt?: string }).prompt,
      "queued onto the test run"
    );
    assert.strictEqual(
      await fs.readFile(parent.workingFilePath, "utf8"),
      parentBefore,
      "only the test run changed; the parent's inline definition did not"
    );
  });
});
