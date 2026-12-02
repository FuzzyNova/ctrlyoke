import * as assert from "assert";
import { suite, test, setup, teardown } from "mocha";
import { WorkflowInstance } from "../../core/WorkflowInstance";
import { HarnessIntegration } from "../../core/HarnessIntegration";
import { IntegrationFactory } from "../../core/IntegrationFactory";
import { PlatformAdapter } from "../../platform/PlatformAdapter";
import {
  EXECUTION_STATES,
  HARNESS_IDS,
  INTERACTIVE_TERMINAL_MODES,
  PAUSE_REASON_CODES,
  type HarnessId,
} from "../../types/DashboardConstants";
import type { WorkflowPauseReason } from "../../types/CtrlYokeTypes";

const NOW = Date.UTC(2026, 11, 1, 12, 0, 0);
const RESET_AT = NOW + 2 * 60 * 60 * 1000;
const RESUME_AT = RESET_AT + 60_000;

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

interface ScheduledTimer {
  callback: () => void;
  delayMs: number;
  cancelled: boolean;
}

/** An instance with a fake clock and timer whose `resume` is recorded, not run. */
class ClockedInstance extends WorkflowInstance {
  clock = NOW;
  readonly timers: ScheduledTimer[] = [];
  readonly automaticResumes: Array<{ automatic?: boolean }> = [];

  protected override usageGuardNow(): number {
    return this.clock;
  }

  protected override scheduleUsageGuardTimer(
    callback: () => void,
    delayMs: number
  ): () => void {
    const timer: ScheduledTimer = { callback, delayMs, cancelled: false };
    this.timers.push(timer);
    return () => {
      timer.cancelled = true;
    };
  }

  get liveTimers(): ScheduledTimer[] {
    return this.timers.filter((timer) => !timer.cancelled);
  }

  /** Advance the clock and run the one live timer. */
  async fire(toTime: number): Promise<void> {
    this.clock = toTime;
    const [timer] = this.liveTimers;
    assert.ok(timer, "a live timer");
    timer.cancelled = true;
    timer.callback();
    await this.settle();
  }

  async settle(): Promise<void> {
    for (let i = 0; i < 10; i++) {
      await new Promise((resolve) => setImmediate(resolve));
    }
  }

  override async resume(
    historyFilePath?: string,
    targetRunIndices?: Map<string, number>,
    options: { automatic?: boolean } = {}
  ): Promise<void> {
    this.automaticResumes.push(options);
    // The real resume runs; restarting execution has no workspace here, so a
    // failure after the state flipped to RUNNING is expected and ignored.
    try {
      await super.resume(historyFilePath, targetRunIndices, options);
    } catch {
      // ignored: only the state transition and the override are under test
    }
  }
}

function guardReason(
  overrides: Partial<WorkflowPauseReason> = {}
): WorkflowPauseReason {
  return {
    code: PAUSE_REASON_CODES.USAGE_GUARD,
    harnessId: HARNESS_IDS.CLAUDE_CLI,
    windowLabel: "5-hour",
    percentUsed: 93,
    threshold: 90,
    resetAt: RESET_AT,
    resumeAt: RESUME_AT,
    message: "Claude Code's 5-hour window is 93% used",
    ...overrides,
  };
}

suite("WorkflowInstance usage-guard resume", () => {
  const instances: ClockedInstance[] = [];
  let refreshes: HarnessId[];
  let refreshFailure: Error | undefined;

  setup(() => {
    refreshes = [];
    refreshFailure = undefined;
  });

  teardown(() => {
    for (const instance of instances.splice(0)) instance.dispose();
  });

  function createInstance(withRefresh = true): ClockedInstance {
    const platform = new MockPlatform();
    const instance = new ClockedInstance(
      platform,
      undefined,
      new UnusedIntegrationFactory(platform),
      () => {
        throw new Error("no detector expected");
      },
      () => {},
      () => {},
      process.cwd(),
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      withRefresh
        ? async (harnessId) => {
            refreshes.push(harnessId);
            if (refreshFailure) throw refreshFailure;
          }
        : undefined
    );
    instances.push(instance);
    return instance;
  }

  /** Drive the instance's run to PAUSED with `reason`, as the executor does. */
  async function pauseWith(
    instance: ClockedInstance,
    reason: WorkflowPauseReason | undefined
  ): Promise<void> {
    const queue = instance.promptQueue;
    if (queue.getState().steps.length === 0) {
      queue.loadPrompts({ steps: [{ prompt: "first" }] });
    }
    const machine = queue.getRuntimeStateMachine();
    if (machine.getSnapshot().status === EXECUTION_STATES.IDLE) {
      machine.startExecution();
    }
    machine.pause(reason);
    machine.confirmPaused();
    await queue.commitRuntimeTransition({ persist: false });
  }

  function status(instance: ClockedInstance): string {
    return instance.promptQueue.getRuntimeStateMachine().getSnapshot().status;
  }

  test("arms one timer for a guard pause and resumes at resumeAt", async () => {
    const instance = createInstance();
    await pauseWith(instance, guardReason());

    assert.strictEqual(instance.liveTimers.length, 1);
    assert.strictEqual(instance.liveTimers[0]?.delayMs, RESUME_AT - NOW);
    assert.strictEqual(status(instance), EXECUTION_STATES.PAUSED);

    await instance.fire(RESUME_AT);

    assert.deepStrictEqual(instance.automaticResumes, [{ automatic: true }]);
    // The real resume left PAUSED; the unit has no harness to run on.
    assert.notStrictEqual(status(instance), EXECUTION_STATES.PAUSED);
    assert.strictEqual(instance.liveTimers.length, 0);
  });

  test("requests a refresh of the harness first, and a failed refresh still resumes", async () => {
    const instance = createInstance();
    refreshFailure = new Error("provider down");
    await pauseWith(instance, guardReason());

    await instance.fire(RESUME_AT);

    assert.deepStrictEqual(refreshes, [HARNESS_IDS.CLAUDE_CLI]);
    assert.strictEqual(instance.automaticResumes.length, 1);
    // The real resume left PAUSED; the unit has no harness to run on.
    assert.notStrictEqual(status(instance), EXECUTION_STATES.PAUSED);
  });

  test("resumes without a refresh port", async () => {
    const instance = createInstance(false);
    await pauseWith(instance, guardReason());
    await instance.fire(RESUME_AT);
    assert.strictEqual(instance.automaticResumes.length, 1);
  });

  test("arms no timer without resumeAt or for an ordinary pause", async () => {
    const noResume = createInstance();
    await pauseWith(noResume, guardReason({ resumeAt: undefined }));
    assert.strictEqual(noResume.timers.length, 0);

    const userPause = createInstance();
    await pauseWith(userPause, undefined);
    assert.strictEqual(userPause.timers.length, 0);
  });

  test("a manual resume clears the timer", async () => {
    const instance = createInstance();
    await pauseWith(instance, guardReason());
    assert.strictEqual(instance.liveTimers.length, 1);

    await instance.resume();

    assert.strictEqual(instance.liveTimers.length, 0);
    assert.strictEqual(instance.timers.length, 1);
  });

  test("a stop clears the timer", async () => {
    const instance = createInstance();
    await pauseWith(instance, guardReason());
    const machine = instance.promptQueue.getRuntimeStateMachine();

    machine.requestStop();
    machine.confirmStopped();

    assert.strictEqual(instance.liveTimers.length, 0);
    assert.strictEqual(refreshes.length, 0);
  });

  test("dispose clears the timer", async () => {
    const instance = createInstance();
    await pauseWith(instance, guardReason());
    instance.dispose();
    assert.strictEqual(instance.liveTimers.length, 0);
  });

  test("a changed reason does not resume, and re-arms for the new one", async () => {
    const instance = createInstance();
    await pauseWith(instance, guardReason());
    const [first] = instance.timers;
    assert.ok(first);

    // Resumed and paused again for another harness while the first timer was
    // pending: the old callback must not resume the new pause.
    const machine = instance.promptQueue.getRuntimeStateMachine();
    machine.resume();
    await pauseWith(
      instance,
      guardReason({
        harnessId: HARNESS_IDS.CODEX_CLI,
        resumeAt: RESUME_AT + 3_600_000,
      })
    );
    assert.ok(first.cancelled, "the superseded timer was cancelled");
    first.callback();
    await instance.settle();
    assert.strictEqual(instance.automaticResumes.length, 0);
    assert.strictEqual(instance.liveTimers.length, 1);
    assert.strictEqual(
      instance.liveTimers[0]?.delayMs,
      RESUME_AT + 3_600_000 - NOW
    );
  });

  test("does not resume when the run was resumed during the refresh", async () => {
    const instance = createInstance();
    await pauseWith(instance, guardReason());
    const machine = instance.promptQueue.getRuntimeStateMachine();
    refreshFailure = undefined;
    const slow = (instance as any).refreshHarnessUsage;
    (instance as any).refreshHarnessUsage = async (id: HarnessId) => {
      await slow(id);
      machine.resume();
    };

    await instance.fire(RESUME_AT);

    assert.strictEqual(instance.automaticResumes.length, 0);
  });

  test("rehydrating a paused run re-arms for a future resumeAt", async () => {
    const instance = createInstance();
    instance.promptQueue.loadPrompts({ steps: [{ prompt: "first" }] });
    instance.promptQueue.getRuntimeStateMachine().restore({
      ...instance.promptQueue.getRuntimeStateMachine().getSnapshot(),
      status: EXECUTION_STATES.PAUSED,
      pauseReason: guardReason(),
    });
    assert.strictEqual(instance.timers.length, 0, "restore alone is silent");

    (instance as any).syncUsageGuardResumeTimer();

    assert.strictEqual(instance.liveTimers.length, 1);
    assert.strictEqual(instance.liveTimers[0]?.delayMs, RESUME_AT - NOW);
    // Syncing again does not stack a second timer.
    (instance as any).syncUsageGuardResumeTimer();
    assert.strictEqual(instance.liveTimers.length, 1);
  });

  test("rehydrating with a past resumeAt resumes promptly", async () => {
    const instance = createInstance();
    instance.clock = RESUME_AT + 5_000;
    instance.promptQueue.loadPrompts({ steps: [{ prompt: "first" }] });
    instance.promptQueue.getRuntimeStateMachine().restore({
      ...instance.promptQueue.getRuntimeStateMachine().getSnapshot(),
      status: EXECUTION_STATES.PAUSED,
      pauseReason: guardReason(),
    });

    (instance as any).syncUsageGuardResumeTimer();
    assert.strictEqual(instance.liveTimers[0]?.delayMs, 0);
    await instance.fire(instance.clock);

    assert.deepStrictEqual(refreshes, [HARNESS_IDS.CLAUDE_CLI]);
    assert.strictEqual(instance.automaticResumes.length, 1);
  });

  test("re-arms in chunks when resumeAt is beyond the timer limit", async () => {
    const instance = createInstance();
    const far = NOW + 40 * 24 * 60 * 60 * 1000;
    await pauseWith(instance, guardReason({ resumeAt: far }));

    assert.strictEqual(instance.liveTimers[0]?.delayMs, 2_147_483_647);
    await instance.fire(NOW + 2_147_483_647);
    assert.strictEqual(instance.automaticResumes.length, 0, "not yet due");
    assert.strictEqual(instance.liveTimers.length, 1);
    assert.strictEqual(
      instance.liveTimers[0]?.delayMs,
      far - (NOW + 2_147_483_647)
    );

    await instance.fire(far);
    assert.strictEqual(instance.automaticResumes.length, 1);
  });

  test("a manual resume records an override for that harness only", async () => {
    const instance = createInstance();
    await pauseWith(instance, guardReason());

    await instance.resume();

    assert.strictEqual(
      instance.isUsageGuardOverridden(HARNESS_IDS.CLAUDE_CLI, NOW),
      true
    );
    assert.strictEqual(
      instance.isUsageGuardOverridden(HARNESS_IDS.CODEX_CLI, NOW),
      false
    );
  });

  test("the automatic resume records no override", async () => {
    const instance = createInstance();
    await pauseWith(instance, guardReason());

    await instance.fire(RESUME_AT);

    assert.strictEqual(
      instance.isUsageGuardOverridden(HARNESS_IDS.CLAUDE_CLI, RESUME_AT),
      false
    );
  });

  test("a manual resume while PAUSING cancels the pause and records an override", async () => {
    const instance = createInstance();
    const queue = instance.promptQueue;
    queue.loadPrompts({ steps: [{ prompt: "first" }] });
    const machine = queue.getRuntimeStateMachine();
    machine.startExecution();
    // Requested but not yet confirmed: the run is still PAUSING.
    machine.pause(guardReason());
    await queue.commitRuntimeTransition({ persist: false });
    assert.strictEqual(status(instance), EXECUTION_STATES.PAUSING);

    await instance.resume();

    assert.notStrictEqual(status(instance), EXECUTION_STATES.PAUSING);
    assert.notStrictEqual(status(instance), EXECUTION_STATES.PAUSED);
    assert.strictEqual(
      instance.isUsageGuardOverridden(HARNESS_IDS.CLAUDE_CLI, NOW),
      true
    );
    assert.strictEqual(
      instance.isUsageGuardOverridden(HARNESS_IDS.CODEX_CLI, NOW),
      false
    );
  });

  test("an override lasts until the window's reset, then expires", async () => {
    const instance = createInstance();
    await pauseWith(instance, guardReason());
    await instance.resume();

    assert.strictEqual(
      instance.isUsageGuardOverridden(HARNESS_IDS.CLAUDE_CLI, RESET_AT - 1),
      true
    );
    assert.strictEqual(
      instance.isUsageGuardOverridden(HARNESS_IDS.CLAUDE_CLI, RESET_AT),
      false
    );
  });

  test("an override with no resetAt lasts until dispose", async () => {
    const instance = createInstance();
    await pauseWith(
      instance,
      guardReason({ resetAt: undefined, resumeAt: undefined })
    );
    await instance.resume();
    assert.strictEqual(
      instance.isUsageGuardOverridden(
        HARNESS_IDS.CLAUDE_CLI,
        NOW + 365 * 24 * 3_600_000
      ),
      true
    );
    instance.dispose();
    assert.strictEqual(
      instance.isUsageGuardOverridden(HARNESS_IDS.CLAUDE_CLI, NOW),
      false
    );
  });

  test("resuming an ordinary user pause records no override", async () => {
    const instance = createInstance();
    await pauseWith(instance, undefined);
    await instance.resume();
    assert.strictEqual(
      instance.isUsageGuardOverridden(HARNESS_IDS.CLAUDE_CLI, NOW),
      false
    );
  });
});
