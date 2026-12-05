import { describe, expect, it } from "vitest";
import { STEP_STATUS } from "@root/types/DashboardConstants";
import { isQueuedChildWork } from "@root/utils/StepStatusDerivation";

describe("isQueuedChildWork", () => {
  it("accepts enabled never-started steps and rejects ineligible steps", () => {
    expect(isQueuedChildWork({})).toBe(true);
    expect(isQueuedChildWork({ status: STEP_STATUS.RUNNING })).toBe(false);
    expect(isQueuedChildWork({ status: STEP_STATUS.PENDING })).toBe(true);
    expect(isQueuedChildWork({ enabled: false })).toBe(false);
    expect(isQueuedChildWork({ _runtime: { startedAt: 1 } })).toBe(false);
    expect(
      isQueuedChildWork({ _runtime: { terminalStatus: STEP_STATUS.SKIPPED } })
    ).toBe(false);
    expect(
      isQueuedChildWork({ _runtime: { terminalStatus: STEP_STATUS.COMPLETED } })
    ).toBe(false);
  });
});
