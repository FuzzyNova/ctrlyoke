import { describe, expect, it } from "vitest";
import {
  INLINE_WORKFLOW_SUMMARY,
  stepPresetFirstLine,
} from "@utils/stepPresetSummary";
import { STEP_TYPES } from "@root/types/DashboardConstants";

describe("stepPresetFirstLine", () => {
  it("uses the first non-blank prompt line", () => {
    expect(stepPresetFirstLine({ prompt: "\n  Fix it\nthen more" })).toBe(
      "Fix it"
    );
  });
  it("uses a script command or its condition preset", () => {
    expect(
      stepPresetFirstLine({ type: STEP_TYPES.SCRIPT, script: "npm test\nx" })
    ).toBe("npm test");
    expect(stepPresetFirstLine({ type: STEP_TYPES.SCRIPT, use: "gate" })).toBe(
      "use gate"
    );
  });
  it("uses a workflow path or inline workflow", () => {
    expect(
      stepPresetFirstLine({ type: STEP_TYPES.WORKFLOW, workflow: "a/b.yaml" })
    ).toBe("a/b.yaml");
    expect(
      stepPresetFirstLine({
        type: STEP_TYPES.WORKFLOW,
        workflow: { steps: [] },
      })
    ).toBe(INLINE_WORKFLOW_SUMMARY);
  });
  it("is empty for an unfinished step", () => {
    expect(stepPresetFirstLine({ prompt: "" })).toBe("");
  });
});
