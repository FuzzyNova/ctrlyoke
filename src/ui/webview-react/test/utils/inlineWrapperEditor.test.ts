import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  EDITOR_TARGET_KINDS,
  FINAL_STEP_PHASES,
  MESSAGE_TYPES,
  STEP_TYPES,
  SUB_WORKFLOW_EDITOR_FORMS,
} from "@root/types/DashboardConstants";
import { captureCurrentNewStepDraft, useEditorStore } from "@store/editorStore";
import { useUiStore } from "@store/uiStore";
import { useWorkflowStore } from "@store/workflowStore";
import {
  captureInlineEditorStash,
  openInlineLevelEditorDraft,
  openInlineWorkflowStep,
  openNewInlineWorkflow,
  restoreInlineEditorStash,
} from "@utils/inlineWrapperEditor";

const post = vi.fn();
const vscode = { postMessage: post };

const store = () => useEditorStore.getState();
const definition = { name: "Lane", steps: [{ prompt: "one" }] } as never;
const wrapper = (id: string, workflow: unknown = definition) =>
  ({
    type: STEP_TYPES.WORKFLOW,
    workflow,
    _runtime: { stepId: id },
  }) as never;
const scriptStep = (id: string) =>
  ({
    type: STEP_TYPES.SCRIPT,
    script: "ls",
    _runtime: { stepId: id },
  }) as never;

beforeEach(() => {
  post.mockClear();
  useWorkflowStore.getState().resetWorkflow();
  store().resetEditor();
  useUiStore.getState().resetUi();
});

function startNewInlineDraft(): void {
  store().setStepType(STEP_TYPES.WORKFLOW);
  store().setSubWorkflowForm(SUB_WORKFLOW_EDITOR_FORMS.INLINE);
  store().setPromptName("Lane");
  store().setSubWorkflowOnFail("continue");
}

describe("the editor stash around an opened inline workflow", () => {
  it("restores a new-step draft untouched when nothing was committed", () => {
    useWorkflowStore.getState().setPrompts([scriptStep("a")]);
    startNewInlineDraft();
    openNewInlineWorkflow(vscode);
    const stash = captureInlineEditorStash();
    store().resetEditor();

    restoreInlineEditorStash(stash, null);

    expect(store().selectionTarget.kind).toBe(EDITOR_TARGET_KINDS.NEW_PROMPT);
    expect(store()).toMatchObject({
      stepType: STEP_TYPES.WORKFLOW,
      promptName: "Lane",
      subWorkflowOnFail: "continue",
      subWorkflowInline: {},
    });
  });

  it("shows the added step instead of the draft once a commit wrote the wrapper", () => {
    useWorkflowStore.getState().setPrompts([scriptStep("a")]);
    startNewInlineDraft();
    openNewInlineWorkflow(vscode);
    const stash = captureInlineEditorStash();
    store().resetEditor();
    // The first edit inside the projection added the step after index 0.
    useWorkflowStore
      .getState()
      .setPrompts([scriptStep("a"), wrapper("new-id")]);

    restoreInlineEditorStash(stash, null);

    expect(store().selectionTarget).toEqual({
      kind: FINAL_STEP_PHASES.QUEUE,
      index: 1,
    });
    expect(store().subWorkflowInline).toEqual({ definition });
    // Cancelling the edit returns to a blank new step, not the wrapper draft.
    expect(store().savedNewPromptState?.subWorkflowInline ?? null).toBeNull();
  });

  it("shows the final step once a commit replaced it with the new wrapper", () => {
    const old = { type: STEP_TYPES.WORKFLOW, workflow: "workflows/old.yaml" };
    useWorkflowStore.getState().setFinalStep(old as never);
    store().enterEditMode(-1, old as never);
    store().setSubWorkflowForm(SUB_WORKFLOW_EDITOR_FORMS.INLINE);
    openNewInlineWorkflow(vscode);
    const stash = captureInlineEditorStash();
    store().resetEditor();
    useWorkflowStore.getState().setFinalStep(wrapper("final-id"));

    restoreInlineEditorStash(stash, null);

    expect(store().selectionTarget).toEqual({
      kind: FINAL_STEP_PHASES.FINAL_STEP,
    });
    expect(store().subWorkflowInline).toEqual({ definition });
  });

  it("gives an existing wrapper's draft the definition the parent holds after the edits", () => {
    useWorkflowStore.getState().setPrompts([wrapper("w1")]);
    store().enterEditMode(0, wrapper("w1"));
    store().setPromptName("Renamed, unsaved");
    openInlineWorkflowStep(vscode, "w1");
    const stash = captureInlineEditorStash();
    expect(stash.origin).toBeNull();
    store().resetEditor();
    const edited = {
      name: "Lane",
      steps: [{ prompt: "one" }, { prompt: "two" }],
    };
    useWorkflowStore.getState().setPrompts([wrapper("w1", edited)]);

    restoreInlineEditorStash(stash, null);

    expect(store().selectionTarget).toEqual({
      kind: FINAL_STEP_PHASES.QUEUE,
      index: 0,
    });
    expect(store().subWorkflowInline).toEqual({ definition: edited });
    expect(store().promptName).toBe("Renamed, unsaved");
    expect(store().isDirty).toBe(true);
  });

  it("spends the pending origin on the capture it belongs to", () => {
    startNewInlineDraft();
    openNewInlineWorkflow(vscode);
    expect(captureInlineEditorStash().origin).toEqual({
      placement: { afterIndex: -1 },
      stepCountBefore: 0,
    });
    expect(captureInlineEditorStash().origin).toBeNull();
  });

  it("forgets a pending origin when an existing wrapper is opened instead", () => {
    startNewInlineDraft();
    openNewInlineWorkflow(vscode);
    openInlineWorkflowStep(vscode, "w1");
    expect(captureInlineEditorStash().origin).toBeNull();
  });
});

describe("opening from the editor", () => {
  it("names the client's current address as `from`", () => {
    const address = { workflowKey: "wf", kind: "draft" } as never;
    useUiStore.setState({ displayedViewAddress: address });
    openInlineWorkflowStep(vscode, "w1");
    expect(post).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.OPEN_INLINE_PROJECTION,
      from: address,
      segment: "w1",
    });
  });

  it("opens a pending replacement for a saved queue step", () => {
    const saved = scriptStep("a");
    useWorkflowStore.getState().setPrompts([saved]);
    store().enterEditMode(0, saved);
    openNewInlineWorkflow(vscode);
    expect(post).toHaveBeenCalledWith(
      expect.objectContaining({
        pending: expect.objectContaining({
          placement: { replaceSegment: "a" },
        }),
      })
    );
  });
});

describe("the prompt editor's draft across a New inline workflow level", () => {
  it("opens the level fresh: the draft is the wrapper being written", () => {
    useWorkflowStore.getState().setPrompts([scriptStep("a")]);
    startNewInlineDraft();
    openNewInlineWorkflow(vscode);
    const carried = captureCurrentNewStepDraft();
    const stash = captureInlineEditorStash();

    openInlineLevelEditorDraft(stash, carried);

    expect(store().stepType).toBe(STEP_TYPES.PROMPT);
    expect(store().promptName).toBe("");
  });

  it("keeps the uncommitted wrapper draft over what was typed inside", () => {
    useWorkflowStore.getState().setPrompts([scriptStep("a")]);
    startNewInlineDraft();
    openNewInlineWorkflow(vscode);
    const stash = captureInlineEditorStash();
    store().resetEditor();
    store().setPromptText("typed inside");

    restoreInlineEditorStash(stash, captureCurrentNewStepDraft());

    expect(store()).toMatchObject({
      stepType: STEP_TYPES.WORKFLOW,
      promptName: "Lane",
    });
  });

  it("carries the draft into a level opened by Edit inline workflow", () => {
    store().setPromptText("half-typed");
    const carried = captureCurrentNewStepDraft();
    const stash = captureInlineEditorStash();

    openInlineLevelEditorDraft(stash, carried);

    expect(store().promptText).toBe("half-typed");
  });
});
