import { describe, expect, it } from "vitest";
import type { OrderedHistoryEntry } from "@root/types/OutputHistoryTypes";
import {
  EXECUTION_PHASES,
  FINAL_STEP_PHASES,
  OUTPUT_HISTORY_KINDS,
  STEP_ATTEMPT_RETRIED_STATUS,
  STEP_STATUS,
} from "@root/types/DashboardConstants";
import type { CliOutput } from "@/types/messages";
import {
  buildStepOutputIndex,
  getFinalPassListKey,
  getFinalStepPassLoopIndexes,
  getFinalPassDividerPositions,
  getStepAttemptStatus,
  getStepOutputIndex,
  type StepAttempt,
  type TargetAttempts,
} from "@utils/stepAttemptIndex";
import { runViewAddress } from "../fixtures/viewAddresses";

const output = (extra: Partial<CliOutput> = {}): CliOutput => ({
  elapsed: 1,
  isStreaming: false,
  ...extra,
});

function cli(
  stepIndex: number,
  attemptIndex: number,
  extra: Partial<{
    runIndex: number;
    phase: string;
    cliOutput: CliOutput;
  }> = {}
): OrderedHistoryEntry {
  return {
    kind: OUTPUT_HISTORY_KINDS.CLI,
    target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex },
    attemptIndex,
    cliOutput: output(),
    timestampMs: 1,
    sequence: 1,
    ...extra,
  } as OrderedHistoryEntry;
}

function finalEntry(
  loopIndex: number,
  kind: string = OUTPUT_HISTORY_KINDS.CLI,
  phase?: string
): OrderedHistoryEntry {
  return {
    kind,
    target: { kind: FINAL_STEP_PHASES.FINAL_STEP, loopIndex },
    attemptIndex: 0,
    phase,
    cliOutput: output(),
    timestampMs: 1,
    sequence: 1,
  } as OrderedHistoryEntry;
}

const stepKey = (index: number) => `${FINAL_STEP_PHASES.QUEUE}:${index}`;
const attemptsOf = (entries: OrderedHistoryEntry[], index = 0) =>
  buildStepOutputIndex(entries).targets.get(stepKey(index));

describe("buildStepOutputIndex", () => {
  it("counts a streaming shell and its final result once", () => {
    const result = output({ elapsed: 9 });
    const found = attemptsOf([
      cli(0, 0, { cliOutput: output({ isStreaming: true }) }),
      cli(0, 1),
      cli(0, 0, { cliOutput: result }),
    ]);

    expect(found?.attempts.map((a) => a.attemptIndex)).toEqual([0, 1]);
    expect(found?.attempts[0].cliOutput).toBe(result);
  });

  it("ignores condition and worktree setup entries", () => {
    const entries = [
      cli(0, 0, { phase: EXECUTION_PHASES.PRE_CONDITION }),
      cli(0, 0, { phase: EXECUTION_PHASES.WORKTREE_SETUP }),
      cli(0, 0),
      cli(0, 0, { phase: EXECUTION_PHASES.END_CONDITION }),
      cli(1, 0, { phase: EXECUTION_PHASES.PRE_CONDITION }),
    ];

    expect(attemptsOf(entries)?.attempts).toHaveLength(1);
    expect(attemptsOf(entries, 1)).toBeUndefined();
  });

  it("keeps only the latest run's attempts", () => {
    const found = attemptsOf([
      cli(0, 0),
      cli(0, 1),
      cli(0, 0, { runIndex: 1 }),
    ]);

    expect(found?.latestRunIndex).toBe(1);
    expect(found?.attempts).toHaveLength(1);
    expect(found?.attempts[0]).toMatchObject({ runIndex: 1, attemptIndex: 0 });
  });

  it("drops the previous run's attempts once a re-run's script starts", () => {
    const found = attemptsOf([
      cli(0, 0),
      cli(0, 1),
      cli(0, 0, { runIndex: 1, phase: EXECUTION_PHASES.PRE_CONDITION }),
    ]);

    expect(found).toMatchObject({ latestRunIndex: 1, attempts: [] });
  });

  it("reads the run index from the output when the entry has none", () => {
    expect(
      attemptsOf([cli(0, 0, { cliOutput: output({ runIndex: 2 }) })])
        ?.latestRunIndex
    ).toBe(2);
  });

  it("reuses a target whose attempts are unchanged", () => {
    const first = cli(0, 0);
    const second = cli(1, 0);
    const before = getStepOutputIndex([first, second]);
    const after = getStepOutputIndex([first, second, cli(1, 1)]);

    expect(after.targets.get(stepKey(0))).toBe(before.targets.get(stepKey(0)));
    expect(after.targets.get(stepKey(1))).not.toBe(
      before.targets.get(stepKey(1))
    );
  });

  it("caches by the entries array", () => {
    const entries = [cli(0, 0)];
    expect(getStepOutputIndex(entries)).toBe(getStepOutputIndex(entries));
  });

  it("does not reuse a target whose output changed", () => {
    const before = buildStepOutputIndex([cli(0, 0)]);
    const after = buildStepOutputIndex([cli(0, 0)], before.targets);

    expect(after.targets.get(stepKey(0))).not.toBe(
      before.targets.get(stepKey(0))
    );
  });
});

describe("getFinalPassDividerPositions", () => {
  const final = (loopIndex: number, kind: string = OUTPUT_HISTORY_KINDS.CLI) =>
    kind === OUTPUT_HISTORY_KINDS.SUB_WORKFLOW
      ? ({
          kind,
          target: { kind: FINAL_STEP_PHASES.FINAL_STEP, loopIndex },
          timestampMs: 1,
          sequence: 1,
        } as unknown as OrderedHistoryEntry)
      : finalEntry(loopIndex);
  const status = (stepIndex: number) =>
    ({
      kind: OUTPUT_HISTORY_KINDS.STATUS,
      target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex },
      timestampMs: 1,
      sequence: 1,
    }) as OrderedHistoryEntry;

  it("places a pass after the latest executed queue step in a looping workflow", () => {
    expect(
      getFinalPassDividerPositions([cli(0, 0), cli(2, 0), final(1)], [1], 5)
    ).toEqual([{ loopIndex: 1, stepIndex: 2 }]);
  });

  it("places a pass that ran before every queue step at the top", () => {
    expect(
      getFinalPassDividerPositions([final(0), cli(0, 0), final(1)], [0, 1], 2)
    ).toEqual([
      { loopIndex: 0, stepIndex: -1 },
      { loopIndex: 1, stepIndex: 0 },
    ]);
  });

  it("omits a pass with no queue steps after its position", () => {
    expect(getFinalPassDividerPositions([cli(2, 0), final(1)], [1], 3)).toEqual(
      []
    );
  });

  it("places two passes at their own latest preceding queue steps", () => {
    expect(
      getFinalPassDividerPositions(
        [cli(0, 0), final(0), cli(2, 0), final(1), cli(3, 0)],
        [0, 1],
        6
      )
    ).toEqual([
      { loopIndex: 0, stepIndex: 0 },
      { loopIndex: 1, stepIndex: 2 },
    ]);
  });

  it("moves a position to the end of its parallel group", () => {
    expect(
      getFinalPassDividerPositions([cli(2, 0), final(1)], [1], 5, [
        { startIndex: 1, endIndex: 3 },
      ])
    ).toEqual([{ loopIndex: 1, stepIndex: 3 }]);
  });

  it("counts a step that only ran its pre-condition", () => {
    expect(
      getFinalPassDividerPositions(
        [
          cli(0, 0),
          cli(1, 0, { phase: EXECUTION_PHASES.PRE_CONDITION }),
          final(0),
          cli(2, 0),
        ],
        [0],
        3
      )
    ).toEqual([{ loopIndex: 0, stepIndex: 1 }]);
  });

  it("ignores an earlier status entry for a later queue step", () => {
    expect(
      getFinalPassDividerPositions(
        [cli(0, 0), status(4), final(1), cli(2, 0)],
        [1],
        5
      )
    ).toEqual([{ loopIndex: 1, stepIndex: 0 }]);
  });

  it("keeps the furthest preceding step after later passes and rewind output", () => {
    expect(
      getFinalPassDividerPositions(
        [cli(1, 0), final(0), cli(4, 0), final(1), cli(2, 0)],
        [0, 1],
        6
      )
    ).toEqual([
      { loopIndex: 0, stepIndex: 1 },
      { loopIndex: 1, stepIndex: 4 },
    ]);
  });

  it("positions a settled sub-workflow pass", () => {
    expect(
      getFinalPassDividerPositions(
        [cli(0, 0), final(1, OUTPUT_HISTORY_KINDS.SUB_WORKFLOW)],
        [1],
        2
      )
    ).toEqual([{ loopIndex: 1, stepIndex: 0 }]);
  });

  it("clamps removed queue steps to the current list and omits an end position", () => {
    expect(getFinalPassDividerPositions([cli(9, 0), final(1)], [1], 3)).toEqual(
      []
    );
  });
});

describe("getFinalStepPassLoopIndexes", () => {
  it("counts prompt output, settled sub-workflows and running children", () => {
    const entries = [
      finalEntry(0),
      finalEntry(1, OUTPUT_HISTORY_KINDS.SUB_WORKFLOW),
      finalEntry(2, OUTPUT_HISTORY_KINDS.CLI, EXECUTION_PHASES.PRE_CONDITION),
      cli(5, 0),
    ];

    expect(
      getFinalStepPassLoopIndexes(entries, [{ pass: 4 }, {}] as never, 3)
    ).toEqual([0, 1, 3]);
  });

  it("is bounded by the loop count", () => {
    expect(
      getFinalStepPassLoopIndexes([finalEntry(0), finalEntry(2)], [], 1)
    ).toEqual([0]);
  });
});

describe("getStepAttemptStatus", () => {
  const attempt = (
    attemptIndex: number,
    extra: Partial<CliOutput> = {}
  ): StepAttempt => ({
    runIndex: 0,
    attemptIndex,
    cliOutput: output(extra),
  });
  const queue = (...attempts: StepAttempt[]): TargetAttempts => ({
    target: { kind: FINAL_STEP_PHASES.QUEUE, index: 0 },
    latestRunIndex: 0,
    attempts,
  });
  const pass = (...attempts: StepAttempt[]): TargetAttempts => ({
    ...queue(...attempts),
    target: { kind: FINAL_STEP_PHASES.FINAL_STEP, index: 0 },
  });
  const stepStatus = STEP_STATUS.RUNNING;

  it.each([
    { name: "a queue step", make: queue, latestPassLoopIndex: undefined },
    { name: "the latest pass", make: pass, latestPassLoopIndex: 0 },
  ])(
    "gives the latest attempt of $name the step's status",
    ({ make, latestPassLoopIndex }) => {
      const last = attempt(1, { errorMessage: "boom" });
      expect(
        getStepAttemptStatus(make(attempt(0), last), last, {
          stepStatus,
          latestPassLoopIndex,
        })
      ).toBe(stepStatus);
    }
  );

  it.each([{ errorMessage: "boom" }, { exitCode: 2 }])(
    "fails a superseded attempt that recorded %o",
    (extra) => {
      const first = attempt(0, extra);
      expect(
        getStepAttemptStatus(queue(first, attempt(1)), first, { stepStatus })
      ).toBe(STEP_STATUS.FAILED);
    }
  );

  it("marks another superseded attempt as retried", () => {
    const first = attempt(0, { exitCode: 0 });
    expect(
      getStepAttemptStatus(queue(first, attempt(1)), first, { stepStatus })
    ).toBe(STEP_ATTEMPT_RETRIED_STATUS);
  });

  it.each([
    { extra: {}, expected: STEP_STATUS.COMPLETED },
    { extra: { errorMessage: "boom" }, expected: STEP_STATUS.FAILED },
  ])("ends an earlier pass as $expected", ({ extra, expected }) => {
    const last = attempt(0, extra);
    expect(
      getStepAttemptStatus(pass(last), last, {
        stepStatus,
        latestPassLoopIndex: 1,
      })
    ).toBe(expected);
  });
});

describe("getFinalPassListKey", () => {
  it("keeps each view address's pass list apart", () => {
    expect(getFinalPassListKey(null)).toBe("|final-passes");
    expect(getFinalPassListKey(runViewAddress("wf", "run-1"))).not.toBe(
      getFinalPassListKey(runViewAddress("wf", "run-2"))
    );
  });
});
