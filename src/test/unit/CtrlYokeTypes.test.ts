import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";
import { suite, test } from "mocha";
import { STEP_TYPES } from "../../types/DashboardConstants";
import {
  computeActiveExecutionMs,
  assertNever,
  frozenActiveExecutionMs,
  getStepType,
  hasWorkflowStepProgress,
  isEmptyStep,
  isScriptStep,
  isPromptStep,
  isUnfinishedStep,
  findUnfinishedPendingSteps,
  unfinishedStepsRefusal,
  workflowDisplayStep,
  workflowStepProgressAccessibleLabel,
  workflowStepProgressLabel,
} from "../../types/CtrlYokeTypes";

suite("CtrlYokeTypes isScriptStep", () => {
  test("recognizes script steps", () => {
    assert.strictEqual(
      isScriptStep({ type: "script", script: "echo hi" }),
      true
    );
  });

  test("rejects prompt steps with or without a type", () => {
    assert.strictEqual(
      isScriptStep({ type: "prompt", prompt: "hello" }),
      false
    );
    const promptWithoutType: { prompt: string } = { prompt: "hello" };
    assert.strictEqual(isScriptStep(promptWithoutType), false);
  });
});

suite("CtrlYokeTypes step kind helpers", () => {
  test("gets explicit kinds and defaults omitted kinds to prompt", () => {
    assert.strictEqual(
      getStepType({ type: "script", script: "echo hi" }),
      "script"
    );
    assert.strictEqual(
      getStepType({ type: "prompt", prompt: "hello" }),
      "prompt"
    );
    assert.strictEqual(getStepType({ prompt: "legacy" }), "prompt");
  });

  test("recognizes prompt steps with and without a discriminator", () => {
    assert.strictEqual(isPromptStep({ type: "prompt", prompt: "hello" }), true);
    assert.strictEqual(isPromptStep({ prompt: "legacy" }), true);
    assert.strictEqual(
      isPromptStep({ type: "script", script: "echo hi" }),
      false
    );
  });

  test("assertNever reports the unexpected value and context", () => {
    assert.throws(
      () => assertNever("workflow" as never, "step kind"),
      /step kind.*workflow/
    );
  });
});

suite("step kind branching policy", () => {
  test("does not add bare isScriptStep ternaries in core or type modules", () => {
    const root = path.resolve(__dirname, "../../..");
    const sourceDirs = ["src/core", "src/types"];
    const allowList = new Set<string>();
    const findings: string[] = [];

    for (const directory of sourceDirs) {
      for (const filename of fs.readdirSync(path.join(root, directory))) {
        if (!filename.endsWith(".ts")) continue;
        const sourcePath = path.join(root, directory, filename);
        const source = fs.readFileSync(sourcePath, "utf8");
        const pattern = /isScriptStep\s*\([^)]*\)\s*\?/g;
        for (const match of source.matchAll(pattern)) {
          const line = source.slice(0, match.index).split("\n").length;
          const site = `${directory}/${filename}:${line}`;
          if (!allowList.has(site)) findings.push(site);
        }
      }
    }

    assert.deepStrictEqual(findings, []);
  });
});

suite("CtrlYokeTypes hasWorkflowStepProgress", () => {
  test("reports progress for a non-empty queue", () => {
    assert.strictEqual(
      hasWorkflowStepProgress({ totalSteps: 2, finalStepRunning: false }),
      true
    );
  });

  test("reports progress for a final step running with an empty queue", () => {
    assert.strictEqual(
      hasWorkflowStepProgress({ totalSteps: 0, finalStepRunning: true }),
      true
    );
  });

  test("reports no progress for an empty queue outside the final step", () => {
    assert.strictEqual(hasWorkflowStepProgress({ totalSteps: 0 }), false);
  });
});

suite("CtrlYokeTypes active execution time", () => {
  test("subtracts settled and open pauses from wall-clock time", () => {
    assert.strictEqual(
      computeActiveExecutionMs(
        { startTime: 1_000, totalPausedDuration: 2_000, pausedTime: 9_000 },
        10_000
      ),
      6_000
    );
  });

  test("freezes at the execution end time", () => {
    assert.strictEqual(
      computeActiveExecutionMs(
        { startTime: 1_000, totalPausedDuration: 500, executionEndTime: 4_000 },
        99_000
      ),
      2_500
    );
  });

  test("reports zero before the timer starts", () => {
    assert.strictEqual(computeActiveExecutionMs({}, 10_000), 0);
  });

  test("reads a settled or paused run's frozen time", () => {
    assert.strictEqual(
      frozenActiveExecutionMs({
        startTime: 1_000,
        totalPausedDuration: 500,
        executionEndTime: 4_000,
      }),
      2_500
    );
    assert.strictEqual(
      frozenActiveExecutionMs({
        startTime: 1_000,
        totalPausedDuration: 500,
        pausedTime: 3_000,
      }),
      1_500
    );
  });

  test("has no frozen time for a ticking or never-started run", () => {
    assert.strictEqual(
      frozenActiveExecutionMs({ startTime: 1_000 }),
      undefined
    );
    assert.strictEqual(frozenActiveExecutionMs({}), undefined);
  });
});

suite("CtrlYokeTypes workflowDisplayStep", () => {
  test("converts an active queue cursor to a one-indexed display step", () => {
    assert.strictEqual(
      workflowDisplayStep({ currentStep: 0, totalSteps: 2 }),
      1
    );
  });

  test("does not advance past the final display step after completion", () => {
    assert.strictEqual(
      workflowDisplayStep({ currentStep: 2, totalSteps: 2 }),
      2
    );
    assert.strictEqual(
      workflowDisplayStep({ currentStep: 3, totalSteps: 2 }),
      2
    );
  });

  test("reports zero progress for an empty queue", () => {
    assert.strictEqual(
      workflowDisplayStep({ currentStep: 0, totalSteps: 0 }),
      0
    );
  });
});

suite("CtrlYokeTypes workflowStepProgressLabel", () => {
  test("formats a queue step as clamped numeric progress", () => {
    assert.strictEqual(
      workflowStepProgressLabel({ currentStep: 6, totalSteps: 10 }),
      "7/10"
    );
    assert.strictEqual(
      workflowStepProgressLabel({ currentStep: 10, totalSteps: 10 }),
      "10/10"
    );
    assert.strictEqual(
      workflowStepProgressLabel({ currentStep: 11, totalSteps: 10 }),
      "10/10"
    );
  });

  test("formats a running final step independently of the queue cursor", () => {
    assert.strictEqual(
      workflowStepProgressLabel({
        currentStep: 10,
        totalSteps: 10,
        finalStepRunning: true,
      }),
      "Final step"
    );
  });

  test("keeps numeric progress when final-step state is false or absent", () => {
    assert.strictEqual(
      workflowStepProgressLabel({
        currentStep: 10,
        totalSteps: 10,
        finalStepRunning: false,
      }),
      "10/10"
    );
    assert.strictEqual(
      workflowStepProgressLabel({ currentStep: 0, totalSteps: 0 }),
      "0/0"
    );
  });
});

suite("CtrlYokeTypes workflowStepProgressAccessibleLabel", () => {
  test("spells out numeric progress so a screen reader does not read a slash", () => {
    assert.strictEqual(
      workflowStepProgressAccessibleLabel({ currentStep: 6, totalSteps: 10 }),
      "step 7 of 10"
    );
  });

  test("clamps the spoken step number exactly like the visible label", () => {
    assert.strictEqual(
      workflowStepProgressAccessibleLabel({ currentStep: 3, totalSteps: 2 }),
      "step 2 of 2"
    );
  });

  test("names the final step instead of a step number", () => {
    assert.strictEqual(
      workflowStepProgressAccessibleLabel({
        currentStep: 2,
        totalSteps: 2,
        finalStepRunning: true,
      }),
      "final step"
    );
  });

  test("agrees with the visible label about which state the row is in", () => {
    for (const finalStepRunning of [true, false, undefined]) {
      const summary = { currentStep: 1, totalSteps: 2, finalStepRunning };
      const visibleIsFinal =
        workflowStepProgressLabel(summary) === "Final step";
      const spokenIsFinal =
        workflowStepProgressAccessibleLabel(summary) === "final step";
      assert.strictEqual(visibleIsFinal, spokenIsFinal);
    }
  });
});

suite("isEmptyStep and isUnfinishedStep", () => {
  test("true for a prompt or inline script step with no text", () => {
    for (const step of [
      { prompt: "" },
      { prompt: "  \n" },
      {},
      { type: STEP_TYPES.PROMPT, prompt: "" },
      { type: STEP_TYPES.SCRIPT, script: "" },
      { type: STEP_TYPES.SCRIPT, script: "   " },
      { type: STEP_TYPES.SCRIPT },
    ]) {
      assert.strictEqual(isEmptyStep(step), true, JSON.stringify(step));
    }
  });

  test("false for written text, a script reference, a workflow step and non-steps", () => {
    for (const step of [
      { prompt: "go" },
      { type: STEP_TYPES.SCRIPT, script: "npm test" },
      { type: STEP_TYPES.SCRIPT, use: "" },
      { type: STEP_TYPES.SCRIPT, use: "lint" },
      { type: STEP_TYPES.WORKFLOW, workflow: { steps: [] } },
      { type: STEP_TYPES.WORKFLOW, workflow: "" },
      null,
      undefined,
      "prompt",
      [],
    ]) {
      assert.strictEqual(isEmptyStep(step), false, JSON.stringify(step));
    }
  });

  test("a disabled empty step is not unfinished", () => {
    assert.strictEqual(isUnfinishedStep({ prompt: "" }), true);
    assert.strictEqual(isUnfinishedStep({ prompt: "", enabled: true }), true);
    assert.strictEqual(isUnfinishedStep({ prompt: "", enabled: false }), false);
    assert.strictEqual(isUnfinishedStep({ prompt: "go" }), false);
  });
});

suite("findUnfinishedPendingSteps and unfinishedStepsRefusal", () => {
  test("names enabled, pending empty steps by 1-based flat position", () => {
    assert.deepStrictEqual(
      findUnfinishedPendingSteps(
        [{ prompt: "a" }, { prompt: "" }, { type: "script", script: "" }],
        { prompt: " " }
      ),
      ["Step 2", "Step 3", "Final step"]
    );
  });

  test("does not count disabled, finished or skipped empty steps", () => {
    assert.deepStrictEqual(
      findUnfinishedPendingSteps([
        { prompt: "", enabled: false },
        { prompt: "", _runtime: { completedAt: 1 } },
        { prompt: "x" },
      ]),
      []
    );
  });

  test("names an unresolved step preset reference with its reason", () => {
    const placeholder = (unresolved: string, extra = {}) => ({
      prompt: "",
      presetLink: { preset: "x", fingerprint: "f", unresolved },
      ...extra,
    });
    assert.strictEqual(
      unfinishedStepsRefusal([
        { prompt: "a" },
        placeholder("Step preset 'x' is not defined in this workflow."),
      ]),
      "Step 2 can't be used: Step preset 'x' is not defined in this workflow, so this workflow can't run until it is fixed, disabled or deleted"
    );
    assert.match(
      unfinishedStepsRefusal(
        [{ prompt: "" }],
        placeholder("step preset 'x': missing required param 'y'.")
      ) ?? "",
      /Step 1 is empty; Final step can't be used: step preset 'x': missing required param 'y', so this workflow can't run/
    );
    assert.strictEqual(
      unfinishedStepsRefusal([placeholder("gone", { enabled: false })]),
      undefined,
      "a disabled one is fine"
    );
  });

  test("an empty script reference is not an unfinished step", () => {
    assert.deepStrictEqual(
      findUnfinishedPendingSteps([{ type: "script", use: "" }]),
      []
    );
  });

  test("words the refusal for one step and for several", () => {
    assert.strictEqual(
      unfinishedStepsRefusal([{ prompt: "" }]),
      "Step 1 is empty, so this workflow can't run until it is written, disabled or deleted"
    );
    assert.strictEqual(
      unfinishedStepsRefusal([{ prompt: "" }, { prompt: "" }]),
      "Step 1 and Step 2 are empty, so this workflow can't run until they are written, disabled or deleted"
    );
    assert.strictEqual(unfinishedStepsRefusal([{ prompt: "ok" }]), undefined);
  });
});
