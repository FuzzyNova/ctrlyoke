import { beforeEach, describe, expect, it } from "vitest";
import { useWorkflowStore } from "@store/workflowStore";
import { normalizeWorkflowProperties } from "@store/settingsStore";

/**
 * A step preset insert reaches the client as STEPS_EXTENDED (the step, which
 * records the undo entry) followed by WORKFLOW_PROPERTIES_UPDATE (the added
 * conditions, applied with undo paused). One undo must therefore take back the
 * step and, through the property snapshot the entry holds, the conditions.
 */
describe("undo of an insert that carried a conditions patch", () => {
  const gate = { usedAs: "any", script: "npm test" } as const;

  beforeEach(() => {
    useWorkflowStore.getState().resetWorkflow();
    useWorkflowStore.getState().loadWorkflow({
      fileName: "t.prompt.md",
      steps: [{ prompt: "one" }],
    });
    useWorkflowStore
      .getState()
      .syncIncomingWorkflowProperties(normalizeWorkflowProperties({}));
    useWorkflowStore.temporal.getState().clear();
  });

  it("restores the steps and the property snapshot in one entry", () => {
    const store = useWorkflowStore.getState();
    store.setPrompts([{ prompt: "one" }, { prompt: "added" }]);
    store.syncIncomingWorkflowProperties(
      normalizeWorkflowProperties({ conditions: { tests: gate } as never })
    );

    expect(useWorkflowStore.temporal.getState().pastStates).toHaveLength(1);

    useWorkflowStore.temporal.getState().undo();
    const undone = useWorkflowStore.getState();
    expect(undone.steps).toHaveLength(1);
    expect(undone.undoWorkflowProperties.conditions).toBeUndefined();

    useWorkflowStore.temporal.getState().redo();
    const redone = useWorkflowStore.getState();
    expect(redone.steps).toHaveLength(2);
    expect(redone.undoWorkflowProperties.conditions).toEqual({ tests: gate });
  });
});
