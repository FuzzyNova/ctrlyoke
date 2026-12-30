import { describe, expect, it } from "vitest";
import {
  getAttemptKeysWithHiddenActivity,
  hasHiddenRowActivity,
  isAttemptKeyOfTarget,
} from "@utils/outputAttemptKeys";
import type { OutputAttempt, StepHiddenRow } from "@utils/outputRows";
import {
  FINAL_STEP_PHASES,
  OUTPUT_ROW_KINDS,
} from "@root/types/DashboardConstants";

const STEP = "queue:1";
const attempt = (n: number, latestTimestampMs: number): OutputAttempt => ({
  key: `${STEP}:run0:attempt${n}`,
  label: `Retry ${n}`,
  latestTimestampMs,
});
const hiddenRow = (overrides: Partial<StepHiddenRow>): StepHiddenRow => ({
  key: "row",
  rowKind: OUTPUT_ROW_KINDS.STEP_HIDDEN,
  target: { kind: FINAL_STEP_PHASES.QUEUE, index: 1 },
  stepLabel: "Step 2",
  estimateSize: 40,
  ...overrides,
});

describe("outputAttemptKeys", () => {
  it("does not give step 10's keys to step 1", () => {
    expect(isAttemptKeyOfTarget("queue:1:run0:attempt0", STEP)).toBe(true);
    expect(isAttemptKeyOfTarget("queue:10:run0:attempt0", STEP)).toBe(false);
  });

  it("compares each attempt's output with its own hide time, else the step's", () => {
    const attempts = new Map([[STEP, [attempt(0, 50), attempt(1, 150)]]]);
    const [first, second] = attempts.get(STEP)!;

    expect(
      getAttemptKeysWithHiddenActivity(attempts, {
        [first.key]: 40,
        [second.key]: 200,
      })
    ).toEqual([first.key]);
    expect(getAttemptKeysWithHiddenActivity(attempts, { [STEP]: 100 })).toEqual(
      [second.key]
    );
    expect(getAttemptKeysWithHiddenActivity(attempts, {})).toEqual([]);
  });

  it("lets a row that names its attempt answer for that attempt alone", () => {
    const key = `${STEP}:run0:attempt0`;
    const labeled = hiddenRow({ attemptKey: key, attemptLabel: "Retry 1" });

    expect(hasHiddenRowActivity(labeled, new Set([STEP]))).toBe(false);
    expect(hasHiddenRowActivity(labeled, new Set([key]))).toBe(true);
    expect(
      hasHiddenRowActivity(hiddenRow({ attemptKey: key }), new Set([STEP]))
    ).toBe(true);
  });
});
