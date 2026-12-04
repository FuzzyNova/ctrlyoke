import { inlineWrapperStep } from "../helpers/childRunTree";
import * as assert from "assert";
import { suite, test } from "mocha";
import {
  cliRunTreeLockHosts,
  createCliSubWorkflowInstance,
  disposeCliRunTreeLockHosts,
  resolveCliSubWorkflowInstanceConfig,
  type CliWorkflowInstanceDependencies,
} from "../../cli/CliWorkflowInstanceFactory";
import { readWorkflowLock } from "../../utils/WorkflowLockInspector";
import { CompositeUserFeedbackSink } from "../../core/CompositeUserFeedbackSink";
import {
  MockHarnessIntegration,
  MockIntegrationFactory,
  MockPlatform,
} from "../helpers/mockHarness";
import {
  EXECUTION_MODES,
  EXECUTION_STATES,
  FINAL_STEP_PHASES,
  PROMPT_TERMINAL_STATUS,
  RUNNER_IDS,
  STEP_TYPES,
} from "../../types/DashboardConstants";
import {
  SUB_WORKFLOW_SOURCE_KINDS,
  type SubWorkflowHandle,
  type SubWorkflowHost,
} from "../../types/SubWorkflowTypes";
import { SubWorkflowLauncher } from "../../core/orchestration/SubWorkflowLauncher";
import { WorkflowLineageRepository } from "../../core/orchestration/WorkflowLineageRepository";
import type { WorkflowInstance } from "../../core/WorkflowInstance";
import { isScriptStep, type RunRef } from "../../types/CtrlYokeTypes";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";
import { writeTrustedRunFile } from "../helpers/trustedRunFile";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { TimelineRecorder } from "../../core/orchestration/TimelineRecorder";

class UnusedSubWorkflowHost implements SubWorkflowHost {
  async launch(): Promise<SubWorkflowHandle> {
    throw new Error("unused");
  }
}

function makeDependencies(workspace?: string): CliWorkflowInstanceDependencies {
  const platform = new MockPlatform(workspace);
  return {
    platform,
    integrationFactory: new MockIntegrationFactory(platform),
    detectorIntegration: new MockHarnessIntegration(undefined, false),
    workspaceFolderPath: workspace ?? process.cwd(),
    hostCanProvidePty: true,
    supportsConcurrentInteractiveSessions: false,
    userFeedbackSink: new CompositeUserFeedbackSink([]),
    runnerHostIdentity: {
      runner: RUNNER_IDS.CLI,
      hostInstanceId: "test-cli",
      pid: process.pid,
    },
    workflowSessionIdFromOverride: true,
  };
}

suite("CLI run tree locks", () => {
  test("a finished command releases the tree locks its process still holds", async () => {
    const workspace = makeTempDir("ctrlyoke-cli-tree-locks-");
    try {
      const workflowKey = await WorkflowPaths.allocateWorkflowKey(
        workspace,
        "cli-tree"
      );
      const runRef = WorkflowPaths.formatRunRef(Date.now());
      await writeTrustedRunFile(
        WorkflowPaths.runFilePath(workspace, workflowKey, runRef),
        {
          steps: [],
          _runtime: {
            currentIndex: 0,
            executionState: EXECUTION_STATES.COMPLETED,
          },
        }
      );
      const child = [{ segment: "step-a", attempt: 1 }] as const;
      await cliRunTreeLockHosts.enter(
        workspace,
        { workflowKey, runRef, child: [...child] },
        {
          runnerHostIdentity: makeDependencies(workspace).runnerHostIdentity,
          stop: async () => undefined,
          stopChild: async () => false,
        }
      );
      assert.ok(await readWorkflowLock(workspace, workflowKey));

      await disposeCliRunTreeLockHosts();
      assert.strictEqual(await readWorkflowLock(workspace, workflowKey), null);
      assert.deepStrictEqual(
        cliRunTreeLockHosts.memberPaths(workspace, { workflowKey, runRef }),
        []
      );
    } finally {
      await disposeCliRunTreeLockHosts();
      removeTempDir(workspace);
    }
  });
});

suite("createCliSubWorkflowInstance", () => {
  test("disables PTY support for concurrent children only", () => {
    const host = new UnusedSubWorkflowHost();
    const base = {
      ancestorPaths: ["/root", "/child"],
    };
    const concurrent = resolveCliSubWorkflowInstanceConfig(
      makeDependencies(),
      { ...base, concurrent: true },
      host
    );
    const sequential = resolveCliSubWorkflowInstanceConfig(
      makeDependencies(),
      { ...base, concurrent: false },
      host
    );
    assert.strictEqual(concurrent.dependencies.hostCanProvidePty, false);
    assert.strictEqual(sequential.dependencies.hostCanProvidePty, true);
  });

  test("passes the same host and the ancestor paths, but not --session-id", () => {
    const host = new UnusedSubWorkflowHost();
    const config = resolveCliSubWorkflowInstanceConfig(
      makeDependencies(),
      {
        concurrent: false,
        ancestorPaths: ["/root", "/child"],
      },
      host
    );
    assert.strictEqual(config.executionOptions.subWorkflowHost, host);
    assert.deepStrictEqual(config.executionOptions.ancestorPaths, [
      "/root",
      "/child",
    ]);
    assert.strictEqual(
      config.dependencies.workflowSessionIdFromOverride,
      false
    );
  });

  test("gives a child the parent's usage-guard quota reader", () => {
    const readHarnessQuota = async () => undefined;
    const config = resolveCliSubWorkflowInstanceConfig(
      { ...makeDependencies(), readHarnessQuota },
      { concurrent: true, ancestorPaths: [] },
      new UnusedSubWorkflowHost()
    );
    assert.strictEqual(config.dependencies.readHarnessQuota, readHarnessQuota);
  });

  test("a file child applies the CLI's --var overrides over its own vars (D11)", () => {
    const config = resolveCliSubWorkflowInstanceConfig(
      { ...makeDependencies(), cliVarOverrides: { name: "x", extra: "y" } },
      { concurrent: false, ancestorPaths: [] },
      new UnusedSubWorkflowHost()
    );
    const prepare = config.executionOptions.prepareParsedWorkflow;
    assert.ok(prepare);
    const workflow = { steps: [], vars: { name: "own", keep: "k" } };
    prepare(workflow);
    assert.deepStrictEqual(workflow.vars, {
      name: "x",
      keep: "k",
      extra: "y",
    });
    assert.throws(
      () =>
        resolveCliSubWorkflowInstanceConfig(
          { ...makeDependencies(), cliVarOverrides: { "bad name": "x" } },
          { concurrent: false, ancestorPaths: [] },
          new UnusedSubWorkflowHost()
        ).executionOptions.prepareParsedWorkflow?.({ steps: [] }),
      /Invalid workflow variables/
    );
  });

  test("without overrides a file child keeps its own vars untouched", () => {
    const config = resolveCliSubWorkflowInstanceConfig(
      makeDependencies(),
      { concurrent: false, ancestorPaths: [] },
      new UnusedSubWorkflowHost()
    );
    const workflow = { steps: [] };
    config.executionOptions.prepareParsedWorkflow?.(workflow);
    assert.deepStrictEqual(workflow, { steps: [] });
  });

  test("a concurrent child launched through the CLI factory runs its interactive step headless (R5)", async () => {
    const workspace = makeTempDir("ctrlyoke-cli-concurrent-child-");
    const children: WorkflowInstance[] = [];
    try {
      const dependencies = makeDependencies(workspace);
      // A launch publishes its child under the parent's run, so it needs one.
      const { workflowKey: parentKey } =
        await new WorkflowLineageRepository().createLineage(
          workspace,
          "parent",
          "Parent"
        );
      const parentStartedAt = Date.UTC(2026, 10, 27);
      const parentRunRef = WorkflowPaths.formatRunRef(
        parentStartedAt
      ) as RunRef;
      await new TimelineRecorder().initializeRunAt(
        WorkflowPaths.runDir(workspace, parentKey, parentRunRef),
        parentKey,
        1,
        parentStartedAt,
        EXECUTION_STATES.RUNNING
      );
      const wrapper = inlineWrapperStep("lane", [
        {
          stepId: "c1",
          prompt: "unused",
        },
      ]);
      wrapper.workflow.steps = [
        {
          type: STEP_TYPES.SCRIPT,
          script: "node --version",
          executionMode: EXECUTION_MODES.INTERACTIVE,
          _runtime: { stepId: "c1" },
        },
      ];
      // Allocating the child's attempt reads the parent's run file.
      await writeTrustedRunFile(
        WorkflowPaths.runFilePath(workspace, parentKey, parentRunRef),
        { steps: [wrapper] }
      );
      let launcher: SubWorkflowLauncher;
      launcher = new SubWorkflowLauncher((options) => {
        const child = createCliSubWorkflowInstance(
          dependencies,
          options,
          launcher
        );
        children.push(child);
        return child;
      });
      const handle = await launcher.launch({
        source: {
          kind: SUB_WORKFLOW_SOURCE_KINDS.INLINE,
          definitionSeed: { wrapper, inherited: {}, displayName: "Lane" },
          definition: {
            steps: [
              {
                type: STEP_TYPES.SCRIPT,
                script: "node --version",
                executionMode: EXECUTION_MODES.INTERACTIVE,
              },
            ],
          },
          displayName: "Lane",
          referenceBase: {},
        },
        parent: {
          workflowKey: parentKey,
          runRef: parentRunRef,
          phase: FINAL_STEP_PHASES.QUEUE,
          stepId: "lane",
        },
        parentExecution: {
          executionRoot: workspace,
          executionCheckoutRoot: workspace,
        },
        delegationChain: [],
        stateRoot: workspace,
        launchContext: {},
        concurrent: true,
      });
      const result = await handle.done;

      assert.strictEqual(result.status, PROMPT_TERMINAL_STATUS.COMPLETED);
      const child = children[0]!;
      assert.strictEqual(
        child.promptQueue.getState().status,
        EXECUTION_STATES.COMPLETED
      );
      const step = child.promptQueue.getState().steps[0];
      assert.ok(step && isScriptStep(step));
      assert.strictEqual(
        step._runtime?.executionMode,
        EXECUTION_MODES.HEADLESS
      );
    } finally {
      for (const child of children) {
        await child.outputHistoryManager.flushPendingIndexRefresh();
        child.dispose();
      }
      removeTempDir(workspace);
    }
  });

  test("builds a real instance from the resolved config", () => {
    const child = createCliSubWorkflowInstance(
      makeDependencies(),
      { concurrent: true, ancestorPaths: [] },
      new UnusedSubWorkflowHost()
    );
    child.dispose();
  });
});
