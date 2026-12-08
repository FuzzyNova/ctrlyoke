import { describe, expect, it } from "vitest";
import type { WorkflowStep } from "@store/workflowStore";
import {
  getInlinePromptStep,
  getInlineWorktreeDefinedBranch,
  getSubWorkflowMergeWarning,
  getRecordedLaneRanWith,
  hasInlineWorktree,
  indexSubWorkflowRanWith,
  resolveEffectiveStepHarness,
  fileWorkflowSummary,
  fileSourceMarker,
  describeInlineWorktree,
  getChildRunStats,
  getSubWorkflowSubtitle,
} from "@utils/subWorkflowDisplay";
import type { ChildRunRowData } from "@root/types/WebviewMessageTypes";
import {
  EXECUTION_STATES,
  HARNESS_IDS,
  RESOLVED_WORKFLOW_SOURCE_STATES,
  PROMPT_TERMINAL_STATUS,
  STEP_STATUS,
  STEP_TYPES,
  SUB_WORKFLOW_DASHBOARD_LABELS,
  WORKTREE_MERGE_OUTCOMES,
  WORKTREE_MODES,
} from "@root/types/DashboardConstants";
import type {
  SubWorkflowOutput,
  SubWorkflowStep,
} from "@root/types/CtrlYokeTypes";

/** The attempt a `run-<n>` label names, on the one step these tests share. */
const attemptOf = (run: string) => Number(run.replace("run-", ""));

describe("preset worktree display", () => {
  const presets = {
    managed: { mode: WORKTREE_MODES.MANAGED },
    named: { mode: WORKTREE_MODES.NAMED, branch: "middle-branch" },
  };
  const step = (name: string): SubWorkflowStep => ({
    type: STEP_TYPES.WORKFLOW,
    workflow: { prompt: "child", worktree: { use: name } },
  });
  it("shows managed and named worktrees from the containing catalog", () => {
    expect(hasInlineWorktree(step("managed"), presets)).toBe(true);
    expect(hasInlineWorktree(step("named"), presets)).toBe(true);
    expect(getInlineWorktreeDefinedBranch(step("named"), presets)).toBe(
      "middle-branch"
    );
    expect(describeInlineWorktree(step("missing"), presets)?.warning).toMatch(
      /missing/
    );
    const middle = { worktreePresets: presets, steps: [step("named")] };
    expect(
      getInlineWorktreeDefinedBranch(middle.steps[0], middle.worktreePresets)
    ).toBe("middle-branch");
  });
});

describe("file snapshot display", () => {
  const step: SubWorkflowStep = {
    type: STEP_TYPES.WORKFLOW,
    workflow: "child.yaml",
    resolvedWorkflow: {
      definition: {
        steps: [
          { parallel: [{ prompt: "one" }, { prompt: "two" }] },
          { prompt: "three" },
        ],
        finalStep: { prompt: "finish" },
      },
      sourcePath: "child.yaml",
      sourceHash: "a".repeat(64),
      loadedAt: 1,
    },
  };
  it("counts parallel members like inline bodies and marks changed or missing files", () => {
    expect(fileWorkflowSummary(step)).toBe("Runs child.yaml · 3 steps");
    expect(
      fileWorkflowSummary(step, RESOLVED_WORKFLOW_SOURCE_STATES.CHANGED)
    ).toBe("Runs child.yaml · 3 steps · File changed");
    expect(
      fileWorkflowSummary(step, RESOLVED_WORKFLOW_SOURCE_STATES.MISSING)
    ).toBe("Runs child.yaml · 3 steps · File missing");
    expect(
      fileSourceMarker(RESOLVED_WORKFLOW_SOURCE_STATES.UNCHANGED)
    ).toBeUndefined();
    // A source the host did not read gets no marker, and no "missing" claim.
    expect(
      fileSourceMarker(RESOLVED_WORKFLOW_SOURCE_STATES.UNCHECKED)
    ).toBeUndefined();
    expect(
      fileWorkflowSummary(step, RESOLVED_WORKFLOW_SOURCE_STATES.UNCHECKED)
    ).toBe("Runs child.yaml · 3 steps");
  });
  it("leaves unrecorded files and inline wrappers alone", () => {
    expect(
      fileWorkflowSummary({ type: STEP_TYPES.WORKFLOW, workflow: "child.yaml" })
    ).toBeUndefined();
    expect(
      fileWorkflowSummary({
        type: STEP_TYPES.WORKFLOW,
        workflow: { prompt: "inline" },
      })
    ).toBeUndefined();
  });
});

function settled(
  run: string,
  ranWith?: SubWorkflowOutput["ranWith"]
): SubWorkflowOutput {
  return {
    child: { segment: "lane-step", attempt: attemptOf(run) },
    outcome: { status: PROMPT_TERMINAL_STATUS.COMPLETED },
    ...(ranWith ? { ranWith } : {}),
  };
}

function liveRow(
  run: string,
  ranWith?: ChildRunRowData["ranWith"]
): ChildRunRowData {
  return {
    attemptsTruncated: false,
    child: { segment: "lane-step", attempt: attemptOf(run) },
    stepId: "lane-step",
    name: "Lane",
    executionState: EXECUTION_STATES.RUNNING,
    stepsRun: 1,
    stepCount: 1,
    descendantCount: 0,
    ...(ranWith ? { ranWith } : {}),
  };
}

const lane: SubWorkflowStep = {
  type: STEP_TYPES.WORKFLOW,
  workflow: {
    prompt: "Implement it.",
    harness: "codex-cli",
    worktree: { mode: WORKTREE_MODES.MANAGED },
  },
};
const fileReference: SubWorkflowStep = {
  type: STEP_TYPES.WORKFLOW,
  workflow: "workflows/verify.ctrlyoke.yaml",
};
const inlineScript: SubWorkflowStep = {
  type: STEP_TYPES.WORKFLOW,
  workflow: { type: STEP_TYPES.SCRIPT, script: "npm test", worktree: false },
};

function namedLane(branch: string): SubWorkflowStep {
  return {
    type: STEP_TYPES.WORKFLOW,
    workflow: {
      prompt: "Write the docs.",
      worktree: { mode: WORKTREE_MODES.NAMED, branch },
    },
  };
}

describe("subWorkflowDisplay", () => {
  it("exposes an inline prompt child for harness and model display", () => {
    expect(getInlinePromptStep(lane)).toMatchObject({ harness: "codex-cli" });
    expect(getInlinePromptStep(fileReference)).toBeUndefined();
    expect(getInlinePromptStep(inlineScript)).toBeUndefined();
  });

  it("recognizes an inline child with its own worktree", () => {
    expect(hasInlineWorktree(lane)).toBe(true);
    expect(hasInlineWorktree(namedLane("ctrlyoke/docs"))).toBe(true);
    expect(hasInlineWorktree(fileReference)).toBe(false);
    expect(hasInlineWorktree(inlineScript)).toBe(false);
    expect(
      hasInlineWorktree({
        type: STEP_TYPES.WORKFLOW,
        workflow: { prompt: "Inherit the parent's checkout." },
      })
    ).toBe(false);
  });

  it("resolves a step's harness the same way for every step kind", () => {
    const inherited = HARNESS_IDS.QWEN_CLI;
    expect(resolveEffectiveStepHarness(lane, inherited)).toBe(
      HARNESS_IDS.CODEX_CLI
    );
    expect(
      resolveEffectiveStepHarness(
        { type: STEP_TYPES.WORKFLOW, workflow: { prompt: "Inherit." } },
        inherited
      )
    ).toBe(inherited);
    expect(resolveEffectiveStepHarness(fileReference, inherited)).toBe(
      undefined
    );
    expect(resolveEffectiveStepHarness(inlineScript, inherited)).toBe(
      undefined
    );
    expect(
      resolveEffectiveStepHarness(
        { type: STEP_TYPES.SCRIPT, script: "npm test" },
        inherited
      )
    ).toBe(undefined);
    expect(resolveEffectiveStepHarness({ prompt: "Plain." }, inherited)).toBe(
      inherited
    );
    // A started prompt step keeps the harness it ran on.
    expect(
      resolveEffectiveStepHarness(
        {
          prompt: "Started.",
          harness: HARNESS_IDS.CLAUDE_CLI,
          _runtime: { harness: HARNESS_IDS.COPILOT_CLI },
        },
        inherited
      )
    ).toBe(HARNESS_IDS.COPILOT_CLI);
  });

  it("names a named worktree's branch from the definition", () => {
    expect(getInlineWorktreeDefinedBranch(namedLane("ctrlyoke/docs"))).toBe(
      "ctrlyoke/docs"
    );
    expect(
      getInlineWorktreeDefinedBranch({
        type: STEP_TYPES.WORKFLOW,
        workflow: { prompt: "Shorthand.", worktree: "ctrlyoke/short" },
      })
    ).toBe("ctrlyoke/short");
    // A managed worktree's branch exists only once its child creates it.
    expect(getInlineWorktreeDefinedBranch(lane)).toBeUndefined();
    expect(getInlineWorktreeDefinedBranch(fileReference)).toBeUndefined();
    // The child substitutes a placeholder, so the authored text is not its branch.
    expect(
      getInlineWorktreeDefinedBranch(namedLane("ctrlyoke/{{topic}}"))
    ).toBeUndefined();
  });

  it("warns only for a merge that did not land cleanly", () => {
    const worktree = (
      mergeOutcome?: (typeof WORKTREE_MERGE_OUTCOMES)[keyof typeof WORKTREE_MERGE_OUTCOMES]
    ) => ({
      mode: WORKTREE_MODES.MANAGED,
      branchName: "ctrlyoke/lane",
      baseCommit: "base",
      ...(mergeOutcome ? { mergeOutcome } : {}),
    });
    expect(getSubWorkflowMergeWarning(undefined)).toBeUndefined();
    expect(getSubWorkflowMergeWarning(worktree())).toBeUndefined();
    expect(
      getSubWorkflowMergeWarning(worktree(WORKTREE_MERGE_OUTCOMES.FAST_FORWARD))
    ).toBeUndefined();
    expect(
      getSubWorkflowMergeWarning(worktree(WORKTREE_MERGE_OUTCOMES.MERGE_COMMIT))
    ).toBeUndefined();
    expect(
      getSubWorkflowMergeWarning(worktree(WORKTREE_MERGE_OUTCOMES.BLOCKED))
        ?.label
    ).toBe(SUB_WORKFLOW_DASHBOARD_LABELS.mergeBlocked);
    expect(
      getSubWorkflowMergeWarning(worktree(WORKTREE_MERGE_OUTCOMES.ABORT_FAILED))
        ?.label
    ).toBe(SUB_WORKFLOW_DASHBOARD_LABELS.mergeAbortFailed);
    expect(
      getSubWorkflowMergeWarning({
        ...worktree(WORKTREE_MERGE_OUTCOMES.CONFLICT),
        conflictFiles: ["src/a.ts"],
      })
    ).toEqual({
      label: SUB_WORKFLOW_DASHBOARD_LABELS.mergeConflict,
      reason: `${SUB_WORKFLOW_DASHBOARD_LABELS.mergeConflictReason} ${SUB_WORKFLOW_DASHBOARD_LABELS.conflictFiles}: src/a.ts`,
    });
  });

  it("indexes what each child ran with, the latest settlement winning", () => {
    const index = indexSubWorkflowRanWith([
      settled("run-1", { harness: HARNESS_IDS.CLAUDE_CLI }),
      settled("run-1", { harness: HARNESS_IDS.CODEX_CLI, model: "m" }),
      settled("run-2", { harness: HARNESS_IDS.CLAUDE_CLI }),
      // A later settlement that recorded nothing replaces the earlier one.
      settled("run-2"),
    ]);
    expect([...index.settled]).toEqual([
      ["lane-step#1", { harness: HARNESS_IDS.CODEX_CLI, model: "m" }],
    ]);
  });

  it("indexes what each child's row records now, skipping rows with nothing", () => {
    const index = indexSubWorkflowRanWith(
      [],
      [
        liveRow("run-1", { harness: HARNESS_IDS.CODEX_CLI, model: "m" }),
        liveRow("run-2"),
      ]
    );
    expect([...index.live]).toEqual([
      ["lane-step#1", { harness: HARNESS_IDS.CODEX_CLI, model: "m" }],
    ]);
    expect(index.settled.size).toBe(0);
  });

  it("skips a settlement from a step that failed before a child run existed", () => {
    const index = indexSubWorkflowRanWith([
      {
        outcome: {
          status: PROMPT_TERMINAL_STATUS.FAILED,
          failedToStart: true,
          failureMessage: "Sub-workflow cycle detected",
        },
      },
      settled("run-1", { harness: HARNESS_IDS.CLAUDE_CLI }),
    ]);
    expect([...index.settled]).toEqual([
      ["lane-step#1", { harness: HARNESS_IDS.CLAUDE_CLI }],
    ]);
  });

  it("applies a recorded harness to an inline prompt child's current run only", () => {
    const index = indexSubWorkflowRanWith([
      settled("run-1", { harness: HARNESS_IDS.CLAUDE_CLI }),
    ]);
    const started = (step: SubWorkflowStep, run: string) =>
      ({
        ...step,
        status: STEP_STATUS.COMPLETED,
        _runtime: {
          stepId: "lane-step",
          childRun: { attempt: attemptOf(run) },
        },
      }) as WorkflowStep;

    expect(getRecordedLaneRanWith(started(lane, "run-1"), index)).toEqual({
      harness: HARNESS_IDS.CLAUDE_CLI,
    });
    expect(
      resolveEffectiveStepHarness(
        started(lane, "run-1"),
        HARNESS_IDS.COPILOT_CLI,
        index
      )
    ).toBe(HARNESS_IDS.CLAUDE_CLI);
    // Another run of the same step, a file child and an inline script keep
    // their own resolution.
    expect(
      resolveEffectiveStepHarness(
        started(lane, "run-2"),
        HARNESS_IDS.COPILOT_CLI,
        index
      )
    ).toBe(HARNESS_IDS.CODEX_CLI);
    expect(
      getRecordedLaneRanWith(started(fileReference, "run-1"), index)
    ).toBeUndefined();
    expect(
      resolveEffectiveStepHarness(
        started(inlineScript, "run-1"),
        HARNESS_IDS.COPILOT_CLI,
        index
      )
    ).toBeUndefined();
  });

  it("applies a recorded harness only once the step is in a terminal status", () => {
    // A child continued in place (D6) keeps its recorded child, so its earlier
    // settlement is still indexed while the continuation runs.
    const index = indexSubWorkflowRanWith([
      settled("run-1", { harness: HARNESS_IDS.CLAUDE_CLI }),
    ]);
    const continued = {
      ...lane,
      status: STEP_STATUS.RUNNING,
      _runtime: { stepId: "lane-step", childRun: { attempt: 1 } },
    } as WorkflowStep;

    expect(getRecordedLaneRanWith(continued, index)).toBeUndefined();
    expect(
      resolveEffectiveStepHarness(continued, HARNESS_IDS.COPILOT_CLI, index)
    ).toBe(HARNESS_IDS.CODEX_CLI);
    // A displayed status passed by the caller wins over the recorded one.
    expect(
      getRecordedLaneRanWith(continued, index, STEP_STATUS.FAILED)
    ).toEqual({ harness: HARNESS_IDS.CLAUDE_CLI });
    expect(
      resolveEffectiveStepHarness(
        { ...continued, status: STEP_STATUS.COMPLETED } as WorkflowStep,
        HARNESS_IDS.COPILOT_CLI,
        index,
        STEP_STATUS.RUNNING
      )
    ).toBe(HARNESS_IDS.CODEX_CLI);
  });

  it("applies what a running child's row records, ahead of an earlier settlement", () => {
    const running = {
      ...lane,
      status: STEP_STATUS.RUNNING,
      _runtime: { stepId: "lane-step", childRun: { attempt: 1 } },
    } as WorkflowStep;
    const live = indexSubWorkflowRanWith(
      [],
      [liveRow("run-1", { harness: HARNESS_IDS.CLAUDE_CLI, model: "sonnet" })]
    );
    expect(getRecordedLaneRanWith(running, live)).toEqual({
      harness: HARNESS_IDS.CLAUDE_CLI,
      model: "sonnet",
    });
    expect(
      resolveEffectiveStepHarness(running, HARNESS_IDS.COPILOT_CLI, live)
    ).toBe(HARNESS_IDS.CLAUDE_CLI);

    // A continuation in place: the row reads the child's run file now, so it
    // wins over the settlement its earlier execution left.
    const continued = indexSubWorkflowRanWith(
      [settled("run-1", { harness: HARNESS_IDS.COPILOT_CLI })],
      [liveRow("run-1", { harness: HARNESS_IDS.CLAUDE_CLI })]
    );
    expect(
      getRecordedLaneRanWith(running, continued, STEP_STATUS.COMPLETED)
    ).toEqual({ harness: HARNESS_IDS.CLAUDE_CLI });
    // Another attempt's row says nothing about this one.
    expect(
      getRecordedLaneRanWith(
        running,
        indexSubWorkflowRanWith(
          [],
          [liveRow("run-2", { harness: HARNESS_IDS.CLAUDE_CLI })]
        )
      )
    ).toBeUndefined();
  });
});

describe("workflow step row lines", () => {
  it("says what the step runs under its title, never repeating it", () => {
    // A shorthand: its own prompt, unless that already is the title.
    expect(getSubWorkflowSubtitle(lane, "Lane")).toEqual({
      text: "Implement it.",
      monospace: true,
    });
    expect(getSubWorkflowSubtitle(lane, "Implement it.")).toBeUndefined();
    // A file: its path until the host has resolved it.
    expect(getSubWorkflowSubtitle(fileReference, "Workflow")).toEqual({
      text: "workflows/verify.ctrlyoke.yaml",
      monospace: true,
    });
    // A full definition: its step count, even under a name.
    const multi: SubWorkflowStep = {
      type: STEP_TYPES.WORKFLOW,
      workflow: {
        steps: [{ prompt: "a" }, { prompt: "b" }],
        finalStep: { prompt: "c" },
      },
    };
    expect(getSubWorkflowSubtitle(multi, "Named")).toEqual({
      text: "2 steps + final step",
      monospace: false,
    });
    expect(
      getSubWorkflowSubtitle(multi, "Inline workflow: 2 steps + final step")
    ).toBeUndefined();
  });

  it("formats the latest attempt's progress and usage, hiding cost on request", () => {
    const row: ChildRunRowData = {
      ...liveRow("run-1"),
      stepsRun: 2,
      stepCount: 5,
      activeExecutionMs: 220_000,
      tokenTotals: { total: 88_200, costUsd: 1.2 } as never,
    };
    const stats = getChildRunStats(row);
    expect(stats.steps).toBe("2 / 5 steps");
    expect(stats.duration).toBe("3:40");
    expect(stats.tokens).toBe("88.2k");
    expect(stats.cost).toBeDefined();
    expect(
      getChildRunStats(row, { showCostEstimates: false }).cost
    ).toBeUndefined();
    expect(getChildRunStats(liveRow("run-1")).tokens).toBeUndefined();
  });
});
