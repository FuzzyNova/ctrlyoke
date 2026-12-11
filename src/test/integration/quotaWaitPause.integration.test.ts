import { suite, test, setup, teardown } from "mocha";
import * as assert from "assert";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { waitForUsageGuardResumes } from "../../cli/CliUsageGuardWait";
import { configService } from "../../config/CtrlYokeConfigService";
import {
  EXECUTION_STATES,
  HARNESS_IDS,
  PAUSE_REASON_CODES,
  RUNNER_IDS,
  WORKFLOW_LOCK_LIVENESS,
} from "../../types/DashboardConstants";
import { setRuntimeMode } from "../../utils/RuntimeMode";
import { readWorkflowLockInspection } from "../../utils/WorkflowLockInspector";
import {
  createExecutionHarness,
  type ExecutionHarness,
} from "./helpers/executionHarness";

/**
 * `--wait-for-quota` on a real `WorkflowInstance` in CLI mode: a step that
 * fails on its harness's usage limit pauses the run instead of ending it
 * `error`, and the pause holds the runner lock so `status`, `wait`, MCP and a
 * second `continue` all see a live paused run. The clock is injected into the
 * wait loop; nothing sleeps.
 */
suite("--wait-for-quota pauses the run and holds its lock", () => {
  let workspace: string;
  let harness: ExecutionHarness | undefined;
  const resetAt = Date.now() + 6 * 60 * 60 * 1000;
  const limitText = `You've hit your usage limit. Try again at ${new Date(resetAt).toISOString()}.`;

  setup(async () => {
    setRuntimeMode(RUNNER_IDS.CLI);
    workspace = await fs.mkdtemp(path.join(os.tmpdir(), "ctrlyoke-qwait-"));
  });

  teardown(async () => {
    setRuntimeMode(RUNNER_IDS.VSCODE);
    configService.setCliOverlay({});
    await harness?.dispose();
    harness = undefined;
    await fs.rm(workspace, {
      recursive: true,
      force: true,
      maxRetries: 30,
      retryDelay: 100,
    });
  });

  async function startLimitedRun(waitForQuota: boolean): Promise<void> {
    harness = createExecutionHarness(workspace);
    const { integration, instance } = harness;
    let sends = 0;
    integration.onSend = async () => {
      sends += 1;
      const failing = sends === 1;
      integration.harnessErrorFailure = failing;
      (integration as any).lastFailureReason = failing ? limitText : undefined;
      return failing ? { success: false } : { responseText: "ok" };
    };
    const file = path.join(workspace, "wf.ctrlyoke.json");
    await fs.writeFile(
      file,
      JSON.stringify({
        harness: HARNESS_IDS.CODEX_CLI,
        steps: [{ prompt: "first" }],
      })
    );
    instance.setWaitForQuota(waitForQuota);
    await instance.loadPromptFile(file);
    await instance.executeLoadedPromptFile();
  }

  async function lockIsHeld(): Promise<boolean> {
    const address = harness!.instance.getRunAddress();
    assert.ok(address);
    const stateRoot = harness!.instance.getStateRoot();
    assert.ok(stateRoot);
    const inspection = await readWorkflowLockInspection(
      stateRoot,
      address.workflowKey
    );
    return inspection.liveness === WORKFLOW_LOCK_LIVENESS.ACTIVE;
  }

  test("pauses at the reset time with the runner lock held, then resumes the same step", async () => {
    await startLimitedRun(true);
    const { instance, integration } = harness!;
    const state = instance.promptQueue.getState();

    assert.strictEqual(state.status, EXECUTION_STATES.PAUSED);
    assert.strictEqual(state.pauseReason?.code, PAUSE_REASON_CODES.USAGE_GUARD);
    assert.ok(state.pauseReason?.resumeAt !== undefined);
    assert.strictEqual(await lockIsHeld(), true);

    let now = Date.now();
    const sleeps: number[] = [];
    await waitForUsageGuardResumes({
      getState: () => instance.promptQueue.getState(),
      resume: () => instance.resume(undefined, undefined, { automatic: true }),
      announce: () => {},
      signal: new AbortController().signal,
      now: () => now,
      sleep: async (delay) => {
        sleeps.push(delay);
        now += delay;
      },
    });

    assert.strictEqual(sleeps.length, 1);
    assert.deepStrictEqual(integration.sentPrompts, ["first", "first"]);
    assert.strictEqual(
      instance.promptQueue.getState().status,
      EXECUTION_STATES.COMPLETED
    );
  });

  test("Ctrl+C during the wait leaves the run paused and its lock held", async () => {
    await startLimitedRun(true);
    const { instance, integration } = harness!;
    const controller = new AbortController();
    let resumes = 0;

    await waitForUsageGuardResumes({
      getState: () => instance.promptQueue.getState(),
      resume: async () => {
        resumes += 1;
      },
      announce: () => {},
      signal: controller.signal,
      sleep: async () => {
        controller.abort();
      },
    });

    assert.strictEqual(resumes, 0);
    assert.strictEqual(
      instance.promptQueue.getState().status,
      EXECUTION_STATES.PAUSED
    );
    assert.strictEqual(await lockIsHeld(), true);
    assert.deepStrictEqual(integration.sentPrompts, ["first"]);
  });

  test("without the option the run ends in error and releases its lock", async () => {
    await startLimitedRun(false);

    assert.strictEqual(
      harness!.instance.promptQueue.getState().status,
      EXECUTION_STATES.ERROR
    );
    assert.strictEqual(await lockIsHeld(), false);
  });
});
