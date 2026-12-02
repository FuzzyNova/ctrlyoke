import * as assert from "assert";
import { suite, test, teardown } from "mocha";
import { recordContinueUsageGuardOverride } from "../../cli/CliUsageGuardOverride";
import { WorkflowInstance } from "../../core/WorkflowInstance";
import { HarnessIntegration } from "../../core/HarnessIntegration";
import { IntegrationFactory } from "../../core/IntegrationFactory";
import { PlatformAdapter } from "../../platform/PlatformAdapter";
import {
  EXECUTION_STATES,
  HARNESS_IDS,
  INTERACTIVE_TERMINAL_MODES,
  PAUSE_REASON_CODES,
} from "../../types/DashboardConstants";
import type {
  WorkflowPauseReason,
  WorkingFileRuntime,
} from "../../types/CtrlYokeTypes";

const NOW = Date.UTC(2026, 11, 1, 12, 0, 0);
const RESET_AT = NOW + 2 * 60 * 60 * 1000;

class MockPlatform implements PlatformAdapter {
  readonly interactiveTerminal = INTERACTIVE_TERMINAL_MODES.EMBEDDED_PTY;
  getConfig<T>(_key: string, defaultValue: T): T {
    return defaultValue;
  }
  getWorkspaceRoot(): string {
    return process.cwd();
  }
  getWorkspaceRoots(): string[] {
    return [process.cwd()];
  }
  getNamedWorkspaceRoots() {
    return [{ name: "root", fsPath: process.cwd() }];
  }
  getExtensionPath(): string {
    return process.cwd();
  }
}

class UnusedIntegrationFactory extends IntegrationFactory {
  constructor(platform: PlatformAdapter) {
    super(platform);
  }
  override createForExecution(): HarnessIntegration {
    throw new Error("no integration expected");
  }
}

const guardReason: WorkflowPauseReason = {
  code: PAUSE_REASON_CODES.USAGE_GUARD,
  harnessId: HARNESS_IDS.CLAUDE_CLI,
  windowLabel: "5-hour",
  percentUsed: 93,
  threshold: 90,
  resetAt: RESET_AT,
  message: "Claude Code's 5-hour window is 93% used",
};

suite("CLI continue usage-guard override", () => {
  const instances: WorkflowInstance[] = [];

  teardown(() => {
    for (const instance of instances.splice(0)) instance.dispose();
  });

  /** A real instance: the override is observed through its own guard query. */
  function createInstance(): WorkflowInstance {
    const platform = new MockPlatform();
    const instance = new WorkflowInstance(
      platform,
      undefined,
      new UnusedIntegrationFactory(platform),
      () => {
        throw new Error("no detector expected");
      },
      () => {},
      () => {},
      process.cwd()
    );
    instances.push(instance);
    return instance;
  }

  function persistedRun(
    runtime: Pick<WorkingFileRuntime, "executionState" | "pauseReason">
  ): { _runtime: Pick<WorkingFileRuntime, "executionState" | "pauseReason"> } {
    return { _runtime: runtime };
  }

  test("records the override for a usage-guard pause in the run file", () => {
    const instance = createInstance();

    recordContinueUsageGuardOverride(
      instance,
      persistedRun({
        executionState: EXECUTION_STATES.PAUSED,
        pauseReason: guardReason,
      })
    );

    assert.strictEqual(
      instance.isUsageGuardOverridden(HARNESS_IDS.CLAUDE_CLI, NOW),
      true
    );
    assert.strictEqual(
      instance.isUsageGuardOverridden(HARNESS_IDS.CODEX_CLI, NOW),
      false
    );
  });

  test("records no override for a run paused without a usage-guard reason", () => {
    const instance = createInstance();

    recordContinueUsageGuardOverride(
      instance,
      persistedRun({ executionState: EXECUTION_STATES.PAUSED })
    );

    assert.strictEqual(
      instance.isUsageGuardOverridden(HARNESS_IDS.CLAUDE_CLI, NOW),
      false
    );
  });

  test("records no override when the run file has no runtime block", () => {
    const instance = createInstance();

    recordContinueUsageGuardOverride(instance, {});

    assert.strictEqual(
      instance.isUsageGuardOverridden(HARNESS_IDS.CLAUDE_CLI, NOW),
      false
    );
  });
});
