import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ParallelGroupPanel,
  deriveParallelGroupStatus,
} from "@components/steps/ParallelGroupPanel";
import { isStepExecutionLocked } from "@utils/stepCapabilities";
import { useSettingsStore } from "@store/settingsStore";
import { EXECUTION_STATES, STEP_STATUS } from "@/types/messages";
import { STEP_COLOR_MODES } from "@root/types/DashboardConstants";
import type { ParallelGroupDefinition } from "@root/types/CtrlYokeTypes";
import { useWorkflowStore, type WorkflowStep } from "@store/workflowStore";
import { appendStepAttempt } from "../../fixtures/stepAttempts";

const group: ParallelGroupDefinition = {
  id: "group-1",
  startIndex: 0,
  endIndex: 1,
  failFast: true,
};
const steps: WorkflowStep[] = [{ prompt: "first" }, { prompt: "second" }];

beforeEach(() => {
  useSettingsStore.getState().resetSettings();
});

describe("deriveParallelGroupStatus", () => {
  it("prioritizes active members", () => {
    expect(
      deriveParallelGroupStatus([
        { status: STEP_STATUS.SENT, enabled: true },
        { status: STEP_STATUS.FAILED, enabled: true },
      ])
    ).toBe("running");
  });

  it("reports terminal failures and cancellation", () => {
    expect(
      deriveParallelGroupStatus([
        { status: STEP_STATUS.FAILED, enabled: true },
        { status: STEP_STATUS.COMPLETED, enabled: true },
      ])
    ).toBe("failed");
    expect(
      deriveParallelGroupStatus([
        { status: STEP_STATUS.CANCELLED, enabled: true },
        { status: STEP_STATUS.CANCELLED, enabled: true },
      ])
    ).toBe("cancelled");
  });

  it("reports completed, skipped, and pending groups", () => {
    expect(
      deriveParallelGroupStatus([
        { status: STEP_STATUS.COMPLETED, enabled: true },
        { status: STEP_STATUS.SKIPPED, enabled: true },
      ])
    ).toBe("completed");
    expect(
      deriveParallelGroupStatus([
        { status: STEP_STATUS.PENDING, enabled: false },
        { status: STEP_STATUS.SKIPPED, enabled: true },
      ])
    ).toBe("skipped");
    expect(
      deriveParallelGroupStatus([
        { status: STEP_STATUS.SKIPPED, enabled: true },
        { status: STEP_STATUS.SKIPPED, enabled: true },
      ])
    ).toBe("skipped");
    expect(
      deriveParallelGroupStatus([
        { status: STEP_STATUS.PENDING, enabled: true },
        { status: STEP_STATUS.SKIPPED, enabled: true },
      ])
    ).toBe("pending");
  });
});

describe("ParallelGroupPanel", () => {
  it("renders members, sequential gate label, status, and failFast toggle", () => {
    const onFailFastChange = vi.fn();
    render(
      <ParallelGroupPanel
        group={group}
        steps={steps}
        currentStep={0}
        executionState={EXECUTION_STATES.IDLE}
        finalStepPhase={null}
        statuses={[STEP_STATUS.PENDING, STEP_STATUS.PENDING]}
        retryStates={{}}
        liveContextWindow={{}}
        canSetStartPosition
        getLatestOutput={() => null}
        getStepHarnessModel={() => ({
          harnessId: undefined,
          harnessLabel: undefined,
          harnessIsDefault: true,
          modelLabel: undefined,
          modelIsDefault: true,
        })}
        getStepOverrides={() => []}
        onStepClick={vi.fn()}
        onSetStartPosition={vi.fn()}
        onOpenContextMenu={vi.fn()}
        onFailFastChange={onFailFastChange}
      />
    );

    expect(screen.getByLabelText("Parallel steps 1 to 2")).toBeInTheDocument();
    expect(
      screen.queryByText("runs sequentially in this build")
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("parallel-group-status")).toHaveAttribute(
      "title",
      "Pending"
    );
    expect(screen.getByText("first")).toBeInTheDocument();
    expect(screen.getByText("second")).toBeInTheDocument();

    const failFast = screen.getByRole("checkbox", {
      name: "Fail Fast, property steps[].failFast",
    });
    expect(failFast).toHaveAttribute(
      "title",
      expect.stringContaining("property: steps[].failFast")
    );
    fireEvent.click(failFast);
    expect(onFailFastChange).toHaveBeenCalledWith(group, false);
  });

  it("restores status rails when identity colors are disabled", () => {
    render(
      <ParallelGroupPanel
        group={group}
        steps={steps}
        currentStep={0}
        executionState={EXECUTION_STATES.IDLE}
        finalStepPhase={null}
        statuses={[STEP_STATUS.FAILED, STEP_STATUS.PENDING]}
        retryStates={{}}
        liveContextWindow={{}}
        canSetStartPosition
        stepColorMode={STEP_COLOR_MODES.NONE}
        harnessColorSettings={{ byHarness: {}, script: "#808080" }}
        getLatestOutput={() => null}
        getStepHarnessModel={() => ({
          harnessId: undefined,
          harnessLabel: undefined,
          harnessIsDefault: true,
          modelLabel: undefined,
          modelIsDefault: true,
        })}
        getStepOverrides={() => []}
        onStepClick={vi.fn()}
        onSetStartPosition={vi.fn()}
        onOpenContextMenu={vi.fn()}
        onFailFastChange={vi.fn()}
      />
    );

    const rails = document.querySelectorAll(
      "[data-workflow-step-index] > div:first-child"
    );
    expect(rails).toHaveLength(2);
    expect(rails[0]).toHaveClass("bg-indicator-error");
    // A step that hasn't run yet must not read as completed (green).
    expect(rails[1]).toHaveClass("bg-transparent");
    expect(rails[1]).not.toHaveClass("bg-indicator-success");
  });

  it("uses resolveSlotNumber for members when provided, instead of the group-local offset", () => {
    render(
      <ParallelGroupPanel
        group={group}
        steps={steps}
        currentStep={0}
        executionState={EXECUTION_STATES.IDLE}
        finalStepPhase={null}
        statuses={[STEP_STATUS.PENDING, STEP_STATUS.PENDING]}
        retryStates={{}}
        liveContextWindow={{}}
        canSetStartPosition
        memberIds={["step-pending-0", "step-pending-1"]}
        resolveSlotNumber={(id) => (id === "step-pending-0" ? 7 : 8)}
        getLatestOutput={() => null}
        getStepHarnessModel={() => ({
          harnessId: undefined,
          harnessLabel: undefined,
          harnessIsDefault: true,
          modelLabel: undefined,
          modelIsDefault: true,
        })}
        getStepOverrides={() => []}
        onStepClick={vi.fn()}
        onSetStartPosition={vi.fn()}
        onOpenContextMenu={vi.fn()}
        onFailFastChange={vi.fn()}
      />
    );

    // Not "1"/"2" (group.startIndex + offset + 1) — the caller's resolver wins.
    expect(screen.getByText("7")).toBeInTheDocument();
    expect(screen.getByText("8")).toBeInTheDocument();
    expect(screen.queryByText("1")).not.toBeInTheDocument();
    expect(screen.queryByText("2")).not.toBeInTheDocument();
  });

  it("locks terminal members of an active partially settled group only", () => {
    const terminalStep: WorkflowStep = {
      prompt: "done",
      _runtime: { startedAt: 1, completedAt: 2 } as WorkflowStep["_runtime"],
    };
    const pendingStep: WorkflowStep = { prompt: "pending" };

    expect(
      isStepExecutionLocked(terminalStep, 0, 0, EXECUTION_STATES.PAUSED)
    ).toBe(true);
    expect(
      isStepExecutionLocked(pendingStep, 1, 0, EXECUTION_STATES.PAUSED)
    ).toBe(false);
    expect(
      isStepExecutionLocked(terminalStep, 0, 0, EXECUTION_STATES.IDLE)
    ).toBe(false);
  });

  it.each([false, true])(
    "gives a member its attempts list (during a drag: %s)",
    (sortable) => {
      appendStepAttempt(1, 0);
      appendStepAttempt(1, 1);
      render(
        <ParallelGroupPanel
          group={group}
          steps={steps}
          currentStep={0}
          executionState={EXECUTION_STATES.IDLE}
          finalStepPhase={null}
          statuses={[STEP_STATUS.PENDING, STEP_STATUS.COMPLETED]}
          retryStates={{}}
          liveContextWindow={{}}
          canSetStartPosition
          memberIds={
            sortable ? ["step-pending-0", "step-pending-1"] : undefined
          }
          getLatestOutput={() => null}
          getStepHarnessModel={() => ({
            harnessId: undefined,
            harnessLabel: undefined,
            harnessIsDefault: true,
            modelLabel: undefined,
            modelIsDefault: true,
          })}
          getStepOverrides={() => []}
          onStepClick={vi.fn()}
          onSetStartPosition={vi.fn()}
          onOpenContextMenu={vi.fn()}
          onFailFastChange={vi.fn()}
          stepColorMode={STEP_COLOR_MODES.NONE}
          harnessColorSettings={{ byHarness: {}, script: "#808080" }}
        />
      );

      expect(
        screen.getAllByRole("button", { name: /Show attempts of/ })
      ).toHaveLength(1);
      expect(
        screen.getByRole("button", { name: "Show attempts of step 2" })
      ).toBeInTheDocument();
      useWorkflowStore.setState({ liveOrderedEntries: [] });
    }
  );
});
