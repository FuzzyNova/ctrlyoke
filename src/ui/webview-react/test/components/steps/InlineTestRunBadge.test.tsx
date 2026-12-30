import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { FinalStepFooter } from "@components/steps/FinalStepFooter";
import { WorkflowStepItem } from "@components/steps/WorkflowStepItem";
import { WorkflowStepRow } from "@components/steps/WorkflowStepRow";
import { useUiStore } from "@store/uiStore";
import { useInlineTestRunStore } from "@store/inlineTestRunStore";
import { resetInlineTestRunNavigationForTests } from "@utils/inlineTestRunNavigation";
import { getVsCodeApi } from "@hooks/useVsCodeApi";
import { MESSAGE_TYPES } from "@/types/messages";
import {
  EXECUTION_STATES,
  INLINE_PROJECTION_UI_TEXT,
  INLINE_TEST_RUN_ICON,
  STEP_STATUS,
  STEP_TYPES,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "@root/types/DashboardConstants";
import type {
  WorkflowLineageViewAddress,
  WorkflowViewAddress,
} from "@root/types/CtrlYokeTypes";
import type { InlineTestRunBadge } from "@root/types/WebviewMessageTypes";

const BASE: WorkflowLineageViewAddress = {
  workflowKey: "parent" as never,
  kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
  runRef: "run-9" as never,
};

function badge(segment: string, ...paths: string[][]): InlineTestRunBadge {
  return {
    segment,
    testRuns: paths.map((inlinePath, index) => ({
      workflowKey: `test-${index}` as never,
      runRef: `run-${index}` as never,
      inlinePath,
      executionState: EXECUTION_STATES.RUNNING,
      crumbLabel: `Test run #${index + 1}`,
    })),
  };
}

let postMessage: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  useUiStore.getState().resetUi();
  useInlineTestRunStore.getState().reset();
  resetInlineTestRunNavigationForTests();
  useUiStore.setState({
    displayedViewAddress: BASE,
    appliedViewAddress: BASE,
  });
  postMessage = vi.spyOn(getVsCodeApi(), "postMessage");
});

afterEach(() => {
  cleanup();
  postMessage.mockRestore();
});

function pushBadges(
  badges: InlineTestRunBadge[],
  address: WorkflowViewAddress = BASE
): void {
  useInlineTestRunStore.getState().setBadges(address, badges);
}

function renderRow() {
  const step = {
    type: STEP_TYPES.WORKFLOW,
    name: "Build",
    workflow: { steps: [{ prompt: "inner" }] },
    _runtime: { stepId: "step-1" },
  };
  return render(
    <WorkflowStepRow
      step={step as never}
      index={0}
      slotNumber={1}
      currentStep={0}
      executionState={EXECUTION_STATES.RUNNING}
      status={STEP_STATUS.COMPLETED}
      isCurrent={false}
      isSelected={false}
      canSetStartPosition={false}
      startPositionDirection="forward"
      setPositionTarget={0}
      isExecutionTargetLocked={false}
      getStepHarnessModel={() => ({}) as never}
      getStepOverrides={() => []}
      onStepClick={() => {}}
      onSetStartPosition={() => {}}
      onOpenContextMenu={() => {}}
    />
  );
}

const testRunBadge = () =>
  screen.queryByRole("button", {
    name: new RegExp(INLINE_PROJECTION_UI_TEXT.TEST_RUN_LABEL),
  });

describe("WorkflowStepItem Test run badge", () => {
  it("shows the Test run label and icon, and calls onOpen without selecting the row", () => {
    const onOpen = vi.fn();
    const { container } = render(
      <WorkflowStepItem
        text="Build"
        index={0}
        status={STEP_STATUS.COMPLETED}
        stepType={STEP_TYPES.WORKFLOW}
        childExecutionState="running"
        testRunBadge={{ crumbLabel: "Test run #1", onOpen }}
      />
    );

    const button = screen.getByRole("button", {
      name: INLINE_PROJECTION_UI_TEXT.TEST_RUN_LABEL,
    });
    expect(
      button.querySelector(`.codicon-${INLINE_TEST_RUN_ICON}`)
    ).not.toBeNull();
    expect(button).toHaveAttribute(
      "title",
      expect.stringContaining(INLINE_PROJECTION_UI_TEXT.TEST_RUN_BADGE_TITLE)
    );
    fireEvent.click(button);
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(container.querySelector(".codicon-debug-alt")).not.toBeNull();
  });
});

describe("workflow row badge from the host's data", () => {
  it("is hidden without a live test", () => {
    renderRow();
    expect(testRunBadge()).not.toBeInTheDocument();
  });

  it("shows for a test of this wrapper", () => {
    pushBadges([badge("step-1", ["step-1"])]);
    renderRow();
    expect(testRunBadge()).toBeInTheDocument();
  });

  it("bubbles a grandchild's test up to the level-1 wrapper row", () => {
    pushBadges([badge("step-1", ["step-1", "p2"])]);
    renderRow();
    expect(testRunBadge()).toBeInTheDocument();
  });

  it("is hidden when the badge belongs to another row", () => {
    pushBadges([badge("step-2", ["step-2"])]);
    renderRow();
    expect(testRunBadge()).not.toBeInTheDocument();
  });

  it("ignores badges computed for a view that is not on screen", () => {
    pushBadges([badge("step-1", ["step-1"])], {
      ...BASE,
      runRef: "run-other" as never,
    });
    renderRow();
    expect(testRunBadge()).not.toBeInTheDocument();
  });

  it("disappears when the host pushes an empty list", () => {
    pushBadges([badge("step-1", ["step-1"])]);
    renderRow();
    expect(testRunBadge()).toBeInTheDocument();
    pushBadges([]);
    return Promise.resolve().then(() =>
      expect(testRunBadge()).not.toBeInTheDocument()
    );
  });

  it("opens the shallowest test run as a frame under the row's label", () => {
    pushBadges([badge("step-1", ["step-1"], ["step-1", "p2"])]);
    renderRow();

    fireEvent.click(testRunBadge()!);

    expect(useInlineTestRunStore.getState().opened).toMatchObject({
      workflowKey: "test-0",
      runRef: "run-0",
      base: BASE,
      inlinePath: ["step-1"],
      frameLabels: ["Build"],
      crumbLabel: "Test run #1",
    });
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: MESSAGE_TYPES.LOAD_RUN_VIEW,
        address: expect.objectContaining({
          workflowKey: "test-0",
          runRef: "run-0",
        }),
      })
    );
  });

  it("opens a test seen from inside a projection under that projection's base and frames", () => {
    const inline: WorkflowViewAddress = {
      workflowKey: BASE.workflowKey,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.INLINE,
      base: BASE,
      inlinePath: ["step-1"],
    };
    useUiStore.setState({
      displayedViewAddress: inline,
      inlineFrames: [
        {
          depth: 1,
          address: inline,
          committed: true,
          label: "Build",
          summary: "",
        },
      ],
    });
    pushBadges([badge("step-1", ["step-1", "step-1"])], inline);
    renderRow();

    fireEvent.click(testRunBadge()!);

    expect(useInlineTestRunStore.getState().opened).toMatchObject({
      base: BASE,
      inlinePath: ["step-1", "step-1"],
      frameLabels: ["Build", "Build"],
    });
  });
});

describe("final step wrapper badge", () => {
  it("hides the badge for a final step that is not a sub-workflow", () => {
    pushBadges([badge("finalStep", ["finalStep"])]);
    render(
      <FinalStepFooter
        finalStep={{ prompt: "finish" } as never}
        status={null}
        loopCount={0}
        phase={null}
        isExpanded={false}
        isSelected={false}
        isReadOnly={false}
        isDisabled={false}
        onSelect={() => {}}
        onSelectPass={vi.fn()}
        onToggleExpanded={() => {}}
        onToggleEnabled={() => {}}
      />
    );
    expect(testRunBadge()).not.toBeInTheDocument();
  });

  it.each([EXECUTION_STATES.RUNNING, EXECUTION_STATES.PAUSED])(
    "opens a %s test run without selecting the footer",
    (executionState) => {
      const entry = badge("finalStep", ["finalStep"]);
      entry.testRuns[0].executionState = executionState;
      pushBadges([entry]);
      const onSelect = vi.fn();
      render(
        <FinalStepFooter
          finalStep={
            {
              type: STEP_TYPES.WORKFLOW,
              workflow: { steps: [{ prompt: "inner" }] },
            } as never
          }
          status={null}
          loopCount={0}
          phase={null}
          isExpanded={false}
          isSelected={false}
          isReadOnly={false}
          isDisabled={false}
          onSelect={onSelect}
          onSelectPass={vi.fn()}
          onToggleExpanded={() => {}}
          onToggleEnabled={() => {}}
        />
      );
      fireEvent.click(testRunBadge()!);
      expect(onSelect).not.toHaveBeenCalled();
      expect(useInlineTestRunStore.getState().opened).toMatchObject({
        base: BASE,
        inlinePath: ["finalStep"],
        frameLabels: ["Final Step"],
      });
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: MESSAGE_TYPES.LOAD_RUN_VIEW })
      );
    }
  );
});
