import * as assert from "assert";
import { suite, test } from "mocha";
import {
  collectRunningPromptTargets,
  resolveCallingStepAddress,
  selectSelfUsage,
} from "../../core/orchestration/SelfUsageResolver";
import type {
  FinalStepRuntimeState,
  WorkflowStep,
} from "../../types/CtrlYokeTypes";
import {
  EXECUTION_STATES,
  FINAL_STEP_PHASES,
  STEP_STATUS,
  type StepStatus,
} from "../../types/DashboardConstants";

const steps = ["a", "b", "c"].map((id) => ({
  prompt: `prompt ${id}`,
  _runtime: { stepId: `id-${id}` },
})) as unknown as WorkflowStep[];

function resolve(
  env: string | undefined,
  running: string[],
  finalPassCount = 0
) {
  return resolveCallingStepAddress(
    env,
    steps,
    finalPassCount,
    new Set(running)
  );
}

suite("SelfUsageResolver", () => {
  test("live usage projects token counts only", () => {
    const address = resolve("id-a", ["id-a"])!;
    const result = selectSelfUsage(
      address,
      {
        target: "id-a",
        attemptIndex: 0,
        asOf: 1,
        tokens: {
          prompt: 3,
          completion: 2,
          contextWindowUsed: 40,
          compactionCount: 1,
        },
        contextWindow: { usedTokens: 50, size: 100 },
      },
      undefined
    );
    assert.deepStrictEqual(result?.tokens, { prompt: 3, completion: 2 });
    assert.strictEqual(result?.contextWindow?.usedTokens, 50);
  });
  suite("resolveCallingStepAddress", () => {
    test("a running env target is the caller, whatever else runs", () => {
      assert.strictEqual(resolve("id-b", ["id-b"])?.step, 2);
      assert.strictEqual(resolve("id-b", ["id-b", "id-c"])?.step, 2);
    });

    test("a settled env target gives way to the one running queue step", () => {
      const address = resolve("id-a", ["id-c"]);
      assert.strictEqual(address?.step, 3);
      assert.strictEqual(address?.liveKey, "id-c");
    });

    test("a settled env target gives way to a running final pass", () => {
      const address = resolve("id-a", ["final:2"], 2);
      assert.strictEqual(address?.step, "final:2");
      assert.strictEqual(address?.liveKey, "final:2");
    });

    test("a target that resolves to nothing gives way to the one running target", () => {
      assert.strictEqual(resolve("gone", ["id-b"])?.step, 2);
    });

    test("two running targets with a settled env target omit self", () => {
      assert.strictEqual(resolve("id-a", ["id-b", "id-c"]), undefined);
      assert.strictEqual(resolve("id-a", ["id-b", "final:1"], 1), undefined);
    });

    test("nothing running omits self", () => {
      assert.strictEqual(resolve("id-a", []), undefined);
    });

    test("an unset or blank env omits self even with one running target", () => {
      assert.strictEqual(resolve(undefined, ["id-b"]), undefined);
      assert.strictEqual(resolve("  ", ["id-b"]), undefined);
    });
  });

  suite("collectRunningPromptTargets", () => {
    const statuses = (...s: StepStatus[]) => s;
    const finalPass2: FinalStepRuntimeState = {
      phase: FINAL_STEP_PHASES.FINAL_STEP,
      loopCount: 1,
    } as FinalStepRuntimeState;

    test("collects running prompt steps by stepId", () => {
      const running = collectRunningPromptTargets(
        steps,
        statuses(
          STEP_STATUS.COMPLETED,
          STEP_STATUS.RUNNING,
          STEP_STATUS.PENDING
        ),
        undefined,
        EXECUTION_STATES.RUNNING
      );
      assert.deepStrictEqual([...running], ["id-b"]);
    });

    test("includes the current final pass while the run is in flight", () => {
      const running = collectRunningPromptTargets(
        steps,
        statuses(
          STEP_STATUS.COMPLETED,
          STEP_STATUS.COMPLETED,
          STEP_STATUS.COMPLETED
        ),
        finalPass2,
        EXECUTION_STATES.RUNNING
      );
      assert.deepStrictEqual([...running], ["final:2"]);
    });

    test("a settled run has no running final pass", () => {
      const running = collectRunningPromptTargets(
        steps,
        statuses(
          STEP_STATUS.COMPLETED,
          STEP_STATUS.COMPLETED,
          STEP_STATUS.COMPLETED
        ),
        finalPass2,
        EXECUTION_STATES.COMPLETED
      );
      assert.strictEqual(running.size, 0);
    });

    test("skips running script steps", () => {
      const mixed = [
        { type: "script", script: "echo", _runtime: { stepId: "id-s" } },
        steps[1],
      ] as unknown as WorkflowStep[];
      const running = collectRunningPromptTargets(
        mixed,
        statuses(STEP_STATUS.RUNNING, STEP_STATUS.RUNNING),
        undefined,
        EXECUTION_STATES.RUNNING
      );
      assert.deepStrictEqual([...running], ["id-b"]);
    });
  });
});
