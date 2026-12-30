import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { FinalStepFooter } from "@components/steps/FinalStepFooter";
import { FINAL_STEP_PHASES, MESSAGE_TYPES } from "@/types/messages";
import {
  RUN_WARNING_KINDS,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "@root/types/DashboardConstants";
import type { CliOutput, WorkflowStep } from "@store/workflowStore";
import { useUiStore } from "@store/uiStore";
import { createMessageHandlers } from "@messaging/inboundMessageRouter";
import type {
  RunRef,
  WorkflowKey,
  WorkflowViewAddress,
} from "@root/types/CtrlYokeTypes";

function buildProps() {
  return {
    finalStep: { prompt: "Final prompt" } as WorkflowStep,
    status: null,
    loopCount: 1,
    phase: FINAL_STEP_PHASES.FINAL_STEP,
    isExpanded: false,
    isSelected: false,
    isReadOnly: true,
    isDisabled: false,
    onSelect: vi.fn(),
    onToggleExpanded: vi.fn(),
    onToggleEnabled: vi.fn(),
  };
}

describe("FinalStepFooter", () => {
  it("shows the full pass label at regular widths", () => {
    render(<FinalStepFooter {...buildProps()} />);

    expect(screen.getByText("Pass 2")).toBeInTheDocument();
  });

  it("uses a numeric pass badge with final-step context in its tooltip when narrow", () => {
    render(<FinalStepFooter {...buildProps()} isNarrow />);

    expect(screen.getByText("2")).toBeInTheDocument();
    expect(screen.queryByText("Pass 2")).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Final step" })
    ).toBeInTheDocument();
  });

  it("activates the final-step row from Space", () => {
    const props = buildProps();
    props.isReadOnly = false;

    render(<FinalStepFooter {...props} />);

    fireEvent.keyDown(screen.getByRole("button", { name: "Final step" }), {
      key: " ",
    });

    expect(props.onSelect).toHaveBeenCalledOnce();
  });

  it("activates the expanded final-step row from Space", () => {
    const props = buildProps();
    props.isReadOnly = false;
    props.isExpanded = true;

    render(<FinalStepFooter {...props} />);

    fireEvent.keyDown(
      screen.getAllByRole("button", { name: "Final step" })[0],
      { key: " " }
    );

    expect(props.onSelect).toHaveBeenCalledOnce();
  });

  it("leaves an enabled final step unlabeled with a check toggle", () => {
    render(<FinalStepFooter {...buildProps()} isReadOnly={false} />);

    expect(screen.queryByText("enabled")).not.toBeInTheDocument();
    expect(screen.queryByText("disabled")).not.toBeInTheDocument();
    const toggle = screen.getByRole("button", { name: "Disable final step" });
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    expect(toggle.querySelector(".codicon-check")).toBeInTheDocument();
  });

  it("sizes its bar buttons like a section header's, so they grow on touch", () => {
    render(<FinalStepFooter {...buildProps()} isReadOnly={false} />);

    for (const name of ["Disable final step", /final step details/]) {
      expect(screen.getByRole("button", { name })).toHaveClass(
        "cy-section-header-btn"
      );
    }
  });

  it("shows the disabled state by icon, toggle and tooltip, not a label", () => {
    render(
      <FinalStepFooter
        {...buildProps()}
        isReadOnly={false}
        isDisabled
        isExpanded
      />
    );

    expect(screen.queryByText("disabled")).not.toBeInTheDocument();
    expect(screen.queryByText("Disabled")).not.toBeInTheDocument();
    const row = screen
      .getAllByRole("button", { name: "Final step" })
      .find((el) => el.getAttribute("title"));
    expect(row?.getAttribute("title")).toContain("Disabled");
    const toggle = screen.getByRole("button", { name: "Enable final step" });
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    expect(toggle).toHaveClass("text-warning-fg");
    expect(toggle.querySelector(".codicon-circle-slash")).toBeInTheDocument();
  });

  it("shows 'not set' without a status icon when there is no final step", () => {
    render(<FinalStepFooter {...buildProps()} finalStep={null} />);

    expect(screen.getByText("not set")).toBeInTheDocument();
    expect(screen.queryByText("disabled")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("disabled")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("pending")).not.toBeInTheDocument();
  });

  it("shows the context window bar in expanded details from the latest output", () => {
    const props = { ...buildProps(), isExpanded: true };

    render(
      <FinalStepFooter
        {...props}
        latestOutput={
          {
            tokens: { contextWindowUsed: 50_000, contextWindowSize: 200_000 },
          } as CliOutput
        }
      />
    );

    expect(screen.getByText("25%")).toBeInTheDocument();
  });

  it("falls back to runtime metadata for the context window bar", () => {
    const props = {
      ...buildProps(),
      isExpanded: true,
      finalStep: {
        prompt: "Final prompt",
        _runtime: { contextWindowUsed: 150_000, contextWindowSize: 200_000 },
      } as WorkflowStep,
    };

    render(<FinalStepFooter {...props} />);

    expect(screen.getByText("75%")).toBeInTheDocument();
  });

  it("shows live context while running, then the completed value", () => {
    const props = {
      ...buildProps(),
      isExpanded: true,
      status: "running" as const,
      phase: FINAL_STEP_PHASES.FINAL_STEP,
      liveContextWindow: { used: 80_000, size: 200_000 },
    };
    const { rerender } = render(<FinalStepFooter {...props} />);

    expect(screen.getByText("40%")).toBeInTheDocument();

    rerender(
      <FinalStepFooter
        {...props}
        status="completed"
        liveContextWindow={undefined}
        latestOutput={
          {
            tokens: { contextWindowUsed: 150_000, contextWindowSize: 200_000 },
          } as CliOutput
        }
      />
    );

    expect(screen.getByText("75%")).toBeInTheDocument();
  });

  it("outlines the whole footer, expanded details included, while executing", () => {
    const { rerender } = render(
      <FinalStepFooter {...buildProps()} isExpanded isExecuting />
    );

    const highlight = screen.getByTestId("final-step-executing-highlight");
    // Positioned against the footer root, which holds both the expanded
    // details and the bar, so the outline spans both.
    const [details, bar] = screen.getAllByRole("button", {
      name: "Final step",
    });
    expect(highlight.parentElement).toContainElement(details);
    expect(highlight.parentElement).toContainElement(bar);
    expect(highlight).toHaveClass("absolute", "inset-0");

    rerender(<FinalStepFooter {...buildProps()} isExpanded />);
    expect(
      screen.queryByTestId("final-step-executing-highlight")
    ).not.toBeInTheDocument();
  });

  it("draws no running outline when no final step is set", () => {
    render(<FinalStepFooter {...buildProps()} finalStep={null} isExecuting />);

    expect(
      screen.queryByTestId("final-step-executing-highlight")
    ).not.toBeInTheDocument();
  });

  it("omits the context window bar without context data", () => {
    const { container } = render(
      <FinalStepFooter {...buildProps()} isExpanded />
    );

    expect(
      container.querySelector("[data-context-window-bar]")
    ).not.toBeInTheDocument();
  });

  it("shows the run's warnings above the status row, even when collapsed", () => {
    render(
      <FinalStepFooter
        {...buildProps()}
        warnings={[
          {
            kind: RUN_WARNING_KINDS.FINAL_STEP_QUEUEING_REFUSED,
            step: "final:8",
            message:
              "The final step pass 8 called append_step, but it was refused.",
          },
        ]}
      />
    );

    const warnings = screen.getByTestId("final-step-warnings");
    expect(warnings).toHaveAttribute("role", "status");
    expect(warnings).toHaveTextContent(
      "The final step pass 8 called append_step, but it was refused."
    );
  });

  it("renders no warning row without warnings", () => {
    render(<FinalStepFooter {...buildProps()} />);

    expect(screen.queryByTestId("final-step-warnings")).not.toBeInTheDocument();
  });

  it("re-renders live when SHOWN_RUN_SUMMARY_UPDATED pushes and clears runWarnings", () => {
    const address: WorkflowViewAddress = {
      workflowKey: "wf" as WorkflowKey,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
      runRef: "run-1" as RunRef,
    };
    useUiStore.setState({
      displayedViewAddress: address,
      appliedViewAddress: address,
      inlineFrames: [],
      runWarnings: [],
    });

    function LiveFinalStepFooterHarness() {
      const warnings = useUiStore((s) => s.runWarnings);
      return <FinalStepFooter {...buildProps()} warnings={warnings} />;
    }

    render(<LiveFinalStepFooterHarness />);
    expect(screen.queryByTestId("final-step-warnings")).not.toBeInTheDocument();

    const handlers = createMessageHandlers();
    act(() => {
      handlers[MESSAGE_TYPES.SHOWN_RUN_SUMMARY_UPDATED]({
        type: MESSAGE_TYPES.SHOWN_RUN_SUMMARY_UPDATED,
        run: { workflowKey: "wf", runRef: "run-1" },
        runWarnings: [
          {
            kind: RUN_WARNING_KINDS.FINAL_STEP_QUEUEING_REFUSED,
            step: "final:2",
            message:
              "The final step pass 2 called append_step, but ctrlyoke refused it.",
          },
        ],
      });
    });

    const warnings = screen.getByTestId("final-step-warnings");
    expect(warnings).toHaveTextContent(
      "The final step pass 2 called append_step, but ctrlyoke refused it."
    );

    act(() => {
      handlers[MESSAGE_TYPES.SHOWN_RUN_SUMMARY_UPDATED]({
        type: MESSAGE_TYPES.SHOWN_RUN_SUMMARY_UPDATED,
        run: { workflowKey: "wf", runRef: "run-1" },
        runWarnings: [],
      });
    });
    expect(screen.queryByTestId("final-step-warnings")).not.toBeInTheDocument();
  });

  it("selects from the bar and the details of a read-only final step", () => {
    const props = buildProps();
    render(<FinalStepFooter {...props} isExpanded />);
    const [details, bar] = screen.getAllByRole("button", {
      name: "Final step",
    });

    for (const target of [details, bar]) {
      expect(target.className).toContain("cursor-pointer");
      expect(target.className).not.toContain("opacity-75");
      fireEvent.click(target);
      fireEvent.keyDown(target, { key: "Enter" });
      fireEvent.keyDown(target, { key: " " });
    }

    expect(props.onSelect).toHaveBeenCalledTimes(6);
  });
});
