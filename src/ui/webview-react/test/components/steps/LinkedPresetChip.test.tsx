import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { WorkflowStepRow } from "@components/steps/WorkflowStepRow";
import {
  EXECUTION_STATES,
  STEP_PRESET_SAVE_TARGETS,
  STEP_STATUS,
} from "@root/types/DashboardConstants";
import { useSettingsStore } from "@store/settingsStore";
import { useEditorStore } from "@store/editorStore";
import { useWorkflowStore } from "@store/workflowStore";
import { getEditableLinkedPreset } from "@hooks/useLinkedPreset";

vi.mock("@hooks/useVsCodeApi", () => ({ getVsCodeApi: () => ({}) }));
vi.mock("@utils/runNavigation", () => ({ navigateToWorkflowAddress: vi.fn() }));

const preset = { step: { name: "Changelog", prompt: "Update the changelog" } };

function renderRow(step: Record<string, unknown>) {
  return render(
    <WorkflowStepRow
      step={step as never}
      index={0}
      slotNumber={1}
      currentStep={0}
      executionState={EXECUTION_STATES.IDLE}
      status={STEP_STATUS.PENDING}
      isCurrent={false}
      isSelected={false}
      canSetStartPosition={false}
      startPositionDirection="forward"
      setPositionTarget={0}
      isExecutionTargetLocked={false}
      getStepHarnessModel={() => ({})}
      getStepOverrides={() => []}
      onStepClick={vi.fn()}
      onSetStartPosition={vi.fn()}
      onOpenContextMenu={vi.fn()}
    />
  );
}

describe("link chip on a step row", () => {
  beforeEach(() => {
    useSettingsStore.setState({
      workflowProperties: { stepPresets: { "changelog-commit": preset } },
    });
    useWorkflowStore.getState().resetWorkflow();
    useEditorStore.getState().resetEditor();
  });
  afterEach(() => cleanup());

  it("shows nothing for an ordinary step", () => {
    renderRow({ prompt: "Plain" });
    expect(screen.queryByTestId("linked-preset-chip")).toBeNull();
  });

  it("names the preset, and clicking it opens the preset in the editor", () => {
    renderRow({
      prompt: "Update the changelog",
      presetLink: { preset: "changelog-commit", fingerprint: "x" },
    });
    const chip = screen.getByTestId("linked-preset-chip");
    expect(chip.textContent).toContain("changelog-commit");
    fireEvent.click(chip);
    expect(useEditorStore.getState().selectionTarget).toMatchObject({
      kind: "preset",
      name: "changelog-commit",
      source: STEP_PRESET_SAVE_TARGETS.WORKFLOW,
    });
  });

  it("shows an unresolved reference as a warning with nothing to open", () => {
    renderRow({
      prompt: "",
      presetLink: {
        preset: "gone",
        fingerprint: "x",
        unresolved: "Step preset 'gone' is not defined in this workflow.",
      },
    });
    const chip = screen.getByTestId("linked-preset-chip");
    expect(chip.tagName).toBe("SPAN");
    expect(chip.className).toContain("bg-warning-bg");
    expect(getEditableLinkedPreset({ presetLink: { preset: "gone" } })).toBe(
      undefined
    );
  });

  it("names the preset of a started step but only offers editing while it exists", () => {
    const started = {
      prompt: "Update the changelog",
      _runtime: { presetLink: { preset: "changelog-commit" } },
    };
    renderRow(started);
    expect(screen.getByTestId("linked-preset-chip").textContent).toContain(
      "changelog-commit"
    );
    expect(getEditableLinkedPreset(started)?.name).toBe("changelog-commit");
    useSettingsStore.setState({ workflowProperties: {} });
    expect(getEditableLinkedPreset(started)).toBeUndefined();
  });
});
