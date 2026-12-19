import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { StepDetailRows } from "@components/steps/StepDetailRows";
import { STEP_STATUS } from "@/types/messages";

describe("StepDetailRows retry label", () => {
  it("shows the unlimited retry denominator as infinity", () => {
    render(
      <StepDetailRows
        status={STEP_STATUS.RUNNING}
        retryState={{ currentRetry: 1, maxRetries: -1 }}
      />
    );

    expect(screen.getByText("Retry 1 of ∞")).toBeInTheDocument();
  });
});

describe("StepDetailRows reasoning effort", () => {
  it("shows the requested effort beside harness and model", () => {
    render(
      <StepDetailRows
        status={STEP_STATUS.COMPLETED}
        harnessLabel="Codex"
        modelLabel="gpt-6-luna"
        runtimeMeta={{
          reasoningEffort: "high",
          effectiveReasoningEffort: "low",
        }}
      />
    );

    expect(screen.getByTestId("step-effort")).toHaveTextContent("effort high");
    expect(screen.queryByText(/harness default/)).not.toBeInTheDocument();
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
