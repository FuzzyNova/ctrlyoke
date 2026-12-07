import { describe, expect, it, vi } from "vitest";
import {
  buildAddStepMenuItems,
  buildAddStepSubmenu,
  buildEmptyStep,
} from "@utils/addStepMenu";
import { findInsertedStepIndex } from "@utils/insertedStepIndex";
import { getStepInsertAvailability } from "@utils/stepInsertAvailability";
import { EXECUTION_STATES, STEP_TYPES } from "@/types/messages";
import type { WorkflowStep } from "@store/workflowStore";
import type { ContextMenuItem } from "@components/shared/ContextMenu";

describe("buildEmptyStep", () => {
  it("builds an empty prompt, an empty script and an inline workflow with no steps", () => {
    expect(buildEmptyStep(STEP_TYPES.PROMPT)).toEqual({ prompt: "" });
    expect(buildEmptyStep(STEP_TYPES.SCRIPT)).toEqual({
      type: STEP_TYPES.SCRIPT,
      script: "",
    });
    expect(buildEmptyStep(STEP_TYPES.WORKFLOW)).toEqual({
      type: STEP_TYPES.WORKFLOW,
      workflow: { steps: [] },
    });
  });
});

describe("buildAddStepMenuItems", () => {
  it("lists the three kinds with the step-type icons and calls back with the kind and index", () => {
    const onAddStep = vi.fn();
    const items = buildAddStepMenuItems({
      afterIndex: 4,
      disabled: false,
      onAddStep,
    });
    const rows = items as ContextMenuItem[];
    expect(rows.map((item) => item.label)).toEqual([
      "New prompt step",
      "New script step",
      "New sub-workflow step",
    ]);
    expect(rows.map((item) => item.icon)).toEqual([
      "codicon-comment",
      "codicon-terminal-powershell",
      "codicon-list-tree",
    ]);
    rows[2].onClick();
    expect(onAddStep).toHaveBeenCalledWith(STEP_TYPES.WORKFLOW, 4);
  });

  it("carries the disabled state and reason onto every row and the submenu", () => {
    const submenu = buildAddStepSubmenu("Add step", {
      afterIndex: -1,
      disabled: true,
      disabledTitle: "Read-only",
      onAddStep: vi.fn(),
    });
    expect(submenu.disabled).toBe(true);
    expect(submenu.disabledTitle).toBe("Read-only");
    expect(
      submenu.submenu.every((row) => "disabled" in row && row.disabled)
    ).toBe(true);
  });
});

describe("getStepInsertAvailability", () => {
  const base = {
    isExternallyManaged: false,
    canPasteStep: true,
    executionState: EXECUTION_STATES.IDLE,
  };
  it("is enabled by default", () => {
    expect(getStepInsertAvailability(base)).toEqual({
      disabled: false,
      disabledTitle: undefined,
    });
  });
  it("names the external owner", () => {
    expect(
      getStepInsertAvailability({
        ...base,
        isExternallyManaged: true,
        externalReadOnlyLabel: "Owned by CI",
      })
    ).toEqual({ disabled: true, disabledTitle: "Owned by CI" });
  });
  it("explains a cancelling workflow", () => {
    const result = getStepInsertAvailability({
      ...base,
      canPasteStep: false,
      executionState: EXECUTION_STATES.CANCELLING,
    });
    expect(result.disabled).toBe(true);
    expect(result.disabledTitle).toMatch(/cancelling/);
  });
  it("is disabled without a reason for a read-only lineage", () => {
    expect(getStepInsertAvailability({ ...base, canPasteStep: false })).toEqual(
      {
        disabled: true,
        disabledTitle: undefined,
      }
    );
  });
});

describe("findInsertedStepIndex", () => {
  const withId = (id: string): WorkflowStep =>
    ({ prompt: id, _runtime: { stepId: id } }) as WorkflowStep;

  it("returns -1 until the queue has grown by one", () => {
    expect(findInsertedStepIndex([withId("a")], [withId("a")], 0)).toBe(-1);
  });
  it("finds the new step by id when the host relocated it", () => {
    expect(
      findInsertedStepIndex(
        [withId("a"), withId("b"), withId("c")],
        [withId("a"), withId("b"), withId("c"), withId("n")],
        0
      )
    ).toBe(3);
  });
  it("falls back to afterIndex + 1 without ids", () => {
    expect(
      findInsertedStepIndex(
        [{ prompt: "a" }],
        [{ prompt: "a" }, { prompt: "" }],
        0
      )
    ).toBe(1);
  });
  it("handles an empty queue", () => {
    expect(findInsertedStepIndex([], [{ prompt: "" }], -1)).toBe(0);
  });
});
