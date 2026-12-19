import { describe, expect, it } from "vitest";
import { stepReasoningEffortLabel } from "@/utils/stepReasoningEffortLabel";
import type { ReasoningEffortRuntime } from "@root/types/CtrlYokeTypes";

describe("stepReasoningEffortLabel", () => {
  it.each<{
    name: string;
    runtime: ReasoningEffortRuntime | undefined;
    label: string | undefined;
  }>([
    {
      name: "labels a level that was sent",
      runtime: { reasoningEffort: "high", sentReasoningEffort: "high" },
      label: "effort high",
    },
    {
      name: "uses one level when sent and effective agree",
      runtime: {
        sentReasoningEffort: "high",
        effectiveReasoningEffort: "high",
      },
      label: "effort high",
    },
    {
      name: "compares effective effort with the sent level",
      runtime: {
        reasoningEffort: "medium",
        sentReasoningEffort: "high",
        effectiveReasoningEffort: "low",
      },
      label: "effort low (asked high)",
    },
    {
      name: "marks a withheld level even when the harness reports effort",
      runtime: {
        reasoningEffort: "high",
        effectiveReasoningEffort: "low",
        reasoningEffortPlanRecorded: true,
      },
      label: "effort high (not sent)",
    },
    {
      name: "marks an unrequested effective level as the harness default",
      runtime: { reasoningEffort: null, effectiveReasoningEffort: "low" },
      label: "effort low (harness default)",
    },
    {
      name: "leaves an older run's send decision unknown",
      runtime: { reasoningEffort: "high" },
      label: undefined,
    },
    {
      name: "leaves out the label when no effort is known",
      runtime: undefined,
      label: undefined,
    },
  ])("$name", ({ runtime, label }) => {
    expect(stepReasoningEffortLabel(runtime)).toBe(label);
  });
});
