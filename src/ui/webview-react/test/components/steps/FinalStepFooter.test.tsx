import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FinalStepFooter } from "@components/steps/FinalStepFooter";
import { FINAL_STEP_PHASES, MESSAGE_TYPES } from "@/types/messages";
import {
  RUN_WARNING_KINDS,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "@root/types/DashboardConstants";
import type { CliOutput, WorkflowStep } from "@store/workflowStore";
import { useUiStore } from "@store/uiStore";
import { useWorkflowStore } from "@store/workflowStore";
import {
  OUTPUT_HISTORY_KINDS,
  STEP_KEY_FORMAT,
  STEP_STATUS,
  STEP_TYPES,
} from "@root/types/DashboardConstants";
import { getTargetKey } from "@utils/outputProjection";
import { stubOutputNavigation } from "../../fixtures/readOnlyStates";
import { appendFinalPassAttempt } from "../../fixtures/stepAttempts";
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
    onSelectPass: vi.fn(),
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

describe("FinalStepFooter passes list", () => {
  let navigation: ReturnType<typeof stubOutputNavigation>;
  const tokens = (total: number) => ({
    tokens: {
      total,
      prompt: total,
      completion: 0,
      contextWindow: 0,
      contextWindowSize: 0,
    },
  });

  function renderList(
    props: Partial<React.ComponentProps<typeof FinalStepFooter>> = {}
  ) {
    const all = { ...buildProps(), isExpanded: true, loopCount: 0, ...props };
    useWorkflowStore.setState({ finalStepLoopCount: all.loopCount });
    render(<FinalStepFooter {...all} />);
    return all;
  }

  const chevron = () =>
    screen.queryByRole("button", { name: /(passes|attempts) of final step/ });
  const header = () =>
    screen.getByRole("button", { name: /scroll output of final step/ });
  const open = () => fireEvent.click(chevron()!);
  const rows = () => within(screen.getByRole("list")).getAllByRole("button");
  const statusOf = (row: HTMLElement) =>
    within(row).getByRole("img").getAttribute("aria-label");

  beforeEach(() => {
    useWorkflowStore.setState({
      liveOrderedEntries: [],
      historyOutputs: null,
      finalStepLoopCount: 0,
    });
    useUiStore.setState({
      expandedAttemptListKeys: new Set(),
      isViewingHistory: false,
      childRunRows: [],
      outputInViewTargetKeys: [],
    });
    navigation = stubOutputNavigation();
  });

  afterEach(() => {
    navigation.restore();
    useWorkflowStore.getState().resetWorkflow();
    useUiStore.setState({ isViewingHistory: false, childRunRows: [] });
  });

  it("shows nothing for one clean pass", () => {
    appendFinalPassAttempt(0, 0);
    renderList({ status: STEP_STATUS.COMPLETED });

    expect(chevron()).toBeNull();
    expect(screen.queryByTitle("Latest attempt duration")).toBeNull();
  });

  it("lists the attempts of a single retried pass", () => {
    appendFinalPassAttempt(0, 0);
    appendFinalPassAttempt(0, 1);
    const props = renderList({
      status: STEP_STATUS.COMPLETED,
      latestOutput: { elapsed: 31, isStreaming: false },
    });

    expect(header()).toHaveTextContent("Retry 1·2 attempts");
    expect(screen.getByTitle("Latest attempt duration")).toBeInTheDocument();
    open();
    expect(rows().map(statusOf)).toEqual(["Retried", STEP_STATUS.COMPLETED]);
    fireEvent.click(rows()[0]);
    expect(props.onSelectPass).toHaveBeenCalledWith(0, {
      runIndex: 0,
      attemptIndex: 0,
    });
    fireEvent.click(header());
    expect(navigation.scrollToAttempt).toHaveBeenCalledWith(
      { kind: FINAL_STEP_PHASES.FINAL_STEP, index: 0 },
      { runIndex: 0, attemptIndex: 1 },
      expect.anything()
    );
  });

  it("hides a single pass's attempts once a rewind made the step pending", () => {
    appendFinalPassAttempt(0, 0);
    appendFinalPassAttempt(0, 1);
    renderList({ status: STEP_STATUS.PENDING });

    expect(chevron()).toBeNull();
  });

  it("lists passes, with a retried pass's attempts under it", () => {
    appendFinalPassAttempt(0, 0, { elapsed: 62, ...tokens(1000) });
    appendFinalPassAttempt(1, 0, { elapsed: 60, ...tokens(2000) });
    appendFinalPassAttempt(1, 1, { elapsed: 30, ...tokens(3000) });
    appendFinalPassAttempt(2, 0, { elapsed: 5 });
    appendFinalPassAttempt(2, 1, { elapsed: 6, ...tokens(100) });
    const props = renderList({ status: STEP_STATUS.COMPLETED, loopCount: 2 });

    expect(header()).toHaveTextContent("Pass 3 · Retry 1·3 passes");
    expect(statusOf(header())).toBe(STEP_STATUS.COMPLETED);
    open();
    expect(rows().map((row) => row.textContent)).toEqual([
      "Pass 11:021k",
      "Pass 21:305k",
      "Pass 2, Initial Attempt1:002k",
      "Pass 2, Retry 10:30.03k",
      // One attempt has no token total, so the pass has none.
      "Pass 30:11.0",
      "Pass 3, Initial Attempt0:05.0",
      "Pass 3, Retry 10:06.0100",
    ]);

    fireEvent.click(rows()[1]);
    expect(props.onSelectPass).toHaveBeenLastCalledWith(1);
    fireEvent.click(rows()[6]);
    expect(props.onSelectPass).toHaveBeenLastCalledWith(2, {
      runIndex: 0,
      attemptIndex: 1,
    });
    fireEvent.click(header());
    expect(navigation.scrollToTarget).toHaveBeenCalledWith(
      { kind: FINAL_STEP_PHASES.FINAL_STEP, index: 2 },
      expect.anything()
    );
    expect(props.onSelect).not.toHaveBeenCalled();
  });

  it("names no attempt in the header when the latest pass did not retry", () => {
    appendFinalPassAttempt(0, 0);
    appendFinalPassAttempt(1, 0);
    renderList({ status: STEP_STATUS.COMPLETED, loopCount: 1 });

    expect(header()).toHaveTextContent(/^Pass 2·2 passes$/);
    open();
    expect(rows()).toHaveLength(2);
  });

  it("shows the previous pass as completed while the next queue runs", () => {
    appendFinalPassAttempt(0, 0);
    appendFinalPassAttempt(1, 0);
    renderList({ status: STEP_STATUS.RUNNING, loopCount: 2 });

    expect(statusOf(header())).toBe(STEP_STATUS.COMPLETED);
    open();
    expect(rows().map(statusOf)).toEqual([
      STEP_STATUS.COMPLETED,
      STEP_STATUS.COMPLETED,
    ]);
  });

  it("times the running pass, without its partial duration", () => {
    appendFinalPassAttempt(0, 0);
    appendFinalPassAttempt(1, 0, { isStreaming: true, elapsed: 0 });
    renderList({ status: STEP_STATUS.RUNNING, loopCount: 1 });

    expect(header()).toHaveTextContent("Pass 2·");
    expect(header()).not.toHaveTextContent("passes");
    open();
    expect(rows()[1]).toHaveTextContent(/^Pass 2$/);
    expect(statusOf(rows()[1])).toBe(STEP_STATUS.RUNNING);
  });

  it("does not list passes above the loop count after a rewind", () => {
    appendFinalPassAttempt(0, 0);
    appendFinalPassAttempt(1, 0);
    appendFinalPassAttempt(2, 0);
    renderList({ status: STEP_STATUS.COMPLETED, loopCount: 1 });
    open();

    expect(rows()).toHaveLength(2);
  });

  it("shows only while the footer is expanded", () => {
    appendFinalPassAttempt(0, 0);
    appendFinalPassAttempt(1, 0);
    renderList({ loopCount: 1, isExpanded: false });
    expect(chevron()).toBeNull();
  });

  it("is a sibling of the details and the bar, sharing their styling", () => {
    appendFinalPassAttempt(0, 0);
    appendFinalPassAttempt(1, 0);
    renderList({ loopCount: 1, isSelected: true });
    const list = screen.getByTestId("final-step-attempts");

    for (const half of screen.getAllByRole("button", { name: "Final step" })) {
      expect(half).not.toContainElement(list);
      expect(half).toHaveClass("bg-list-active-bg");
    }
    expect(list).toHaveClass("bg-list-active-bg", "border-b");
  });

  it("marks the pass in view", () => {
    appendFinalPassAttempt(0, 0);
    appendFinalPassAttempt(1, 0);
    renderList({ loopCount: 1 });
    open();
    act(() =>
      useUiStore.setState({
        outputInViewTargetKeys: [
          getTargetKey({ kind: FINAL_STEP_PHASES.FINAL_STEP, index: 0 }),
        ],
      })
    );

    expect(rows()[0]).toHaveAttribute("data-in-output-view", "true");
    expect(rows()[1]).not.toHaveAttribute("data-in-output-view");
  });

  it("opens the final step's menu on right-click and long press", () => {
    vi.useFakeTimers();
    appendFinalPassAttempt(0, 0);
    appendFinalPassAttempt(1, 0);
    const onContextMenu = vi.fn();
    renderList({ loopCount: 1, onContextMenu });

    fireEvent.contextMenu(header(), { clientX: 3, clientY: 4 });
    expect(onContextMenu).toHaveBeenLastCalledWith(3, 4);
    fireEvent.touchStart(chevron()!, {
      touches: [{ clientX: 5, clientY: 6 }],
    });
    act(() => vi.advanceTimersByTime(600));
    fireEvent.touchEnd(chevron()!);
    fireEvent.click(chevron()!);

    expect(onContextMenu).toHaveBeenCalledTimes(2);
    expect(chevron()).toHaveAttribute("aria-expanded", "false");
    vi.useRealTimers();
  });

  it("lists the passes of the history being viewed", () => {
    appendFinalPassAttempt(0, 0);
    appendFinalPassAttempt(1, 0);
    const orderedEntries = useWorkflowStore.getState().liveOrderedEntries;
    useWorkflowStore.setState({
      liveOrderedEntries: [],
      historyOutputs: { orderedEntries } as never,
    });
    useUiStore.setState({ isViewingHistory: true });
    renderList({ status: STEP_STATUS.COMPLETED, loopCount: 1 });
    open();

    expect(rows()).toHaveLength(2);
  });

  describe("of a workflow final step", () => {
    const finalStep = {
      type: STEP_TYPES.WORKFLOW,
      workflow: "workflows/verify.ctrlyoke.yaml",
    } as never;
    const childRun = (pass: number, extra: object = {}) => ({
      stepId: STEP_KEY_FORMAT.FINAL_STEP,
      pass,
      child: { segment: STEP_KEY_FORMAT.FINAL_STEP, attempt: 1 },
      executionState: "completed",
      stepsRun: 1,
      stepCount: 1,
      name: "verify",
      descendantCount: 0,
      attemptsTruncated: false,
      ...extra,
    });
    const settle = (loopIndex: number) =>
      useWorkflowStore.getState().appendLiveEntry({
        kind: OUTPUT_HISTORY_KINDS.SUB_WORKFLOW,
        target: { kind: FINAL_STEP_PHASES.FINAL_STEP, loopIndex },
        subWorkflowOutput: {
          child: { segment: STEP_KEY_FORMAT.FINAL_STEP, attempt: 1 },
          outcome: { status: "completed" },
        },
        timestampMs: loopIndex + 1,
        sequence: loopIndex + 1,
      } as never);

    it("shows no list for a single pass", () => {
      settle(0);
      renderList({ finalStep, status: STEP_STATUS.COMPLETED });

      expect(chevron()).toBeNull();
    });

    it("takes each pass's details from its latest child run", () => {
      settle(0);
      settle(1);
      useUiStore.setState({
        childRunRows: [
          childRun(1, { activeExecutionMs: 1000 }),
          childRun(1, {
            activeExecutionMs: 62_000,
            tokenTotals: { total: 4000 },
            executionState: "error",
          }),
          childRun(2, { startedAt: 1000, completedAt: 91_000 }),
        ] as never,
      });
      const props = renderList({
        finalStep,
        status: STEP_STATUS.COMPLETED,
        loopCount: 1,
      });
      open();

      expect(rows().map((row) => row.textContent)).toEqual([
        "Pass 11:024k",
        "Pass 21:30",
      ]);
      expect(rows().map(statusOf)).toEqual([
        STEP_STATUS.FAILED,
        STEP_STATUS.COMPLETED,
      ]);
      fireEvent.click(rows()[0]);
      expect(props.onSelectPass).toHaveBeenCalledWith(0);
    });
  });
});
