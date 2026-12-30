import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { StepDetailRows } from "@components/steps/StepDetailRows";
import { STEP_STATUS } from "@/types/messages";

describe("StepDetailRows duration", () => {
  it.each([
    [false, "Step duration"],
    [true, "Latest attempt duration"],
  ])("with an attempts list %s, titles it %s", (hasAttemptList, title) => {
    render(
      <StepDetailRows
        status={STEP_STATUS.COMPLETED}
        details={{ duration: 31 }}
        hasAttemptList={hasAttemptList}
      />
    );

    expect(screen.getByTitle(title)).toHaveTextContent("0:31");
  });
});

describe("StepDetailRows reasoning effort", () => {
  it("shows a differing effective effort beside harness and model", () => {
    render(
      <StepDetailRows
        status={STEP_STATUS.COMPLETED}
        harnessLabel="Codex"
        modelLabel="gpt-6-luna"
        runtimeMeta={{
          reasoningEffort: "high",
          sentReasoningEffort: "high",
          effectiveReasoningEffort: "low",
        }}
      />
    );

    expect(screen.getByText("effort low (asked high)")).toBeInTheDocument();
  });

  it("marks a resolved effort as not sent when the plan withheld it", () => {
    render(
      <StepDetailRows
        status={STEP_STATUS.COMPLETED}
        runtimeMeta={{
          reasoningEffort: "high",
          reasoningEffortPlanRecorded: true,
        }}
      />
    );

    expect(screen.getByTestId("step-effort")).toHaveTextContent(
      /^effort high \(not sent\)$/
    );
  });

  it("leaves the effort label out when an older run did not record a launch decision", () => {
    render(
      <StepDetailRows
        status={STEP_STATUS.COMPLETED}
        runtimeMeta={{ reasoningEffort: "high" }}
      />
    );

    expect(screen.queryByTestId("step-effort")).not.toBeInTheDocument();
  });

  it("marks an effort only the harness reported as the harness default", () => {
    render(
      <StepDetailRows
        status={STEP_STATUS.COMPLETED}
        harnessLabel="Codex"
        runtimeMeta={{ reasoningEffort: null, effectiveReasoningEffort: "low" }}
      />
    );

    expect(screen.getByTestId("step-effort")).toHaveTextContent(
      "effort low (harness default)"
    );
  });

  it("shows nothing when neither value is known", () => {
    render(
      <StepDetailRows
        status={STEP_STATUS.COMPLETED}
        harnessLabel="Claude Code"
        runtimeMeta={{ reasoningEffort: null }}
      />
    );

    expect(screen.queryByTestId("step-effort")).not.toBeInTheDocument();
  });
});
