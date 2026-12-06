/**
 * The undo stash of an open inline-projection stack: each level's zundo
 * history is parked while a deeper frame is open, every commit below appends
 * one entry to each parked ancestor, and Back puts the history back.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { renderHook, act } from "@testing-library/react";

vi.mock("@utils/logger", () => ({
  WebviewLog: {
    trace: vi.fn(),
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

import { useInboundMessageRouter } from "@messaging/inboundMessageRouter";
import { resetInlineProjectionHandlersForTests } from "@messaging/inlineProjectionMessageHandlers";
import { useWorkflowStore } from "@store/workflowStore";
import { useSettingsStore } from "@store/settingsStore";
import { useUiStore } from "@store/uiStore";
import { useEditorStore } from "@store/editorStore";
import { MESSAGE_TYPES } from "@/types/messages";
import { WORKFLOW_VIEW_ADDRESS_KIND } from "@root/types/DashboardConstants";
import type {
  WorkflowLineageViewAddress,
  WorkflowViewAddress,
} from "@root/types/CtrlYokeTypes";
import type {
  InlineProjectionViewFrame,
  InlineProjectionViewMessage,
} from "@root/types/WebviewMessageTypes";
import {
  inlineUndoStashForTests,
  registerInlineEditorDraftHandlers,
} from "@utils/inlineUndoStash";
import { postUndoRedoSync } from "@utils/undoRedoSync";
import { stepEditorInlineDraftHandlers } from "@utils/inlineWrapperEditor";

type InlineAddress = Extract<WorkflowViewAddress, { kind: "inline" }>;

const BASE: WorkflowLineageViewAddress = {
  workflowKey: "parent" as never,
  kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
};

function inlineAddress(...inlinePath: string[]): InlineAddress {
  return {
    workflowKey: BASE.workflowKey,
    kind: WORKFLOW_VIEW_ADDRESS_KIND.INLINE,
    base: BASE,
    inlinePath,
  };
}

const LEVEL_1 = inlineAddress("w1");
const LEVEL_2 = inlineAddress("w1", "p1");

function frame(
  depth: number,
  address: InlineAddress | null
): InlineProjectionViewFrame {
  return address
    ? {
        depth,
        address,
        committed: true,
        label: `Step ${depth}`,
        summary: "Inline workflow",
      }
    : {
        depth,
        address: null,
        committed: false,
        pending: true,
        label: `Step ${depth}`,
        summary: "Inline workflow",
      };
}

function dispatch(type: string, payload: Record<string, unknown> = {}) {
  window.dispatchEvent(
    new MessageEvent("message", { data: { type, ...payload } })
  );
}

function publishView(view: Omit<InlineProjectionViewMessage, "type">): void {
  act(() => dispatch(MESSAGE_TYPES.INLINE_PROJECTION_VIEW, view as never));
}

const prompts = () =>
  useWorkflowStore.getState().steps.map((step: any) => step.prompt);
const past = () => useWorkflowStore.temporal.getState().pastStates;

/** A local edit the user made at the level on screen: one undoable entry. */
function editLevel(prompt: string): void {
  act(() => {
    useWorkflowStore.setState({
      steps: [...useWorkflowStore.getState().steps, { prompt }],
    });
  });
}

function undo(): void {
  act(() => useWorkflowStore.temporal.getState().undo());
}

/** The base's run view, as the host reloads it after the last frame closes. */
function baseRunViewLoaded(steps: Array<{ prompt: string }>): void {
  act(() =>
    dispatch(MESSAGE_TYPES.RUN_VIEW_LOADED, {
      requestId: useUiStore.getState().pendingRunViewRequestId ?? undefined,
      address: BASE,
      workingFile: { steps, definitionRevision: 9 },
      runSummaries: [],
      workflowProperties: {},
      descriptorRevision: 2,
    })
  );
}

beforeEach(() => {
  useWorkflowStore.getState().resetWorkflow();
  useWorkflowStore.temporal.getState().clear();
  useSettingsStore.getState().resetSettings();
  useUiStore.getState().resetUi();
  useUiStore.setState({
    displayedViewAddress: BASE,
    appliedViewAddress: BASE,
    appliedDefinitionRevision: 3,
    displayedDefinitionRevision: 3,
    pendingRunViewRequestId: null,
  });
  useEditorStore.getState().resetEditor();
  registerInlineEditorDraftHandlers(null);
  resetInlineProjectionHandlersForTests();
  renderHook(() => useInboundMessageRouter());
});

/** Base shows [base-a]; one local edit gives it a history entry. */
function startOnBase(): void {
  act(() =>
    useWorkflowStore.getState().loadWorkflow({
      fileName: "Parent",
      workflowName: "Parent",
      steps: [{ prompt: "base-a" }],
    })
  );
  editLevel("base-b");
}

describe("the undo stash", () => {
  it("parks the level above when a deeper frame opens, and starts the new level with no history", () => {
    startOnBase();
    expect(past()).toHaveLength(1);

    publishView({
      frames: [frame(1, LEVEL_1)],
      base: BASE,
      address: LEVEL_1,
      definition: { steps: [{ prompt: "inner" }] },
      definitionRevision: 4,
    });

    expect(past()).toHaveLength(0);
    const stash = inlineUndoStashForTests();
    expect(stash).toHaveLength(1);
    expect(stash[0].past).toHaveLength(1);
    expect(stash[0].present.steps.map((s: any) => s.prompt)).toEqual([
      "base-a",
      "base-b",
    ]);
  });

  it("keeps one stash entry per open frame at every depth", () => {
    startOnBase();
    publishView({
      frames: [frame(1, LEVEL_1)],
      base: BASE,
      address: LEVEL_1,
      definition: { steps: [{ prompt: "one" }] },
    });
    editLevel("one-b");
    publishView({
      frames: [frame(1, LEVEL_1), frame(2, LEVEL_2)],
      base: BASE,
      address: LEVEL_2,
      definition: { steps: [{ prompt: "two" }] },
    });

    const stash = inlineUndoStashForTests();
    expect(stash).toHaveLength(2);
    expect(stash[0].past).toHaveLength(1);
    expect(stash[1].past).toHaveLength(1);
    expect(past()).toHaveLength(0);
  });

  it("a commit appends one entry to every parked ancestor and keeps the frame's own history", () => {
    startOnBase();
    publishView({
      frames: [frame(1, LEVEL_1)],
      base: BASE,
      address: LEVEL_1,
      definition: { steps: [{ prompt: "one" }] },
    });
    publishView({
      frames: [frame(1, LEVEL_1), frame(2, LEVEL_2)],
      base: BASE,
      address: LEVEL_2,
      definition: { steps: [{ prompt: "two" }] },
    });
    editLevel("two-b");
    expect(past()).toHaveLength(1);

    // The host's view after the commit: same frame, ancestors' new content.
    publishView({
      frames: [frame(1, LEVEL_1), frame(2, LEVEL_2)],
      base: BASE,
      address: LEVEL_2,
      definition: { steps: [{ prompt: "two" }, { prompt: "two-b" }] },
      ancestors: [
        {
          level: 0,
          steps: [{ prompt: "base-a" }, { prompt: "base-b" }, { prompt: "c0" }],
        },
        { level: 1, steps: [{ prompt: "one" }, { prompt: "c1" }] },
      ],
    });

    expect(past()).toHaveLength(1);
    const stash = inlineUndoStashForTests();
    // Level 0 had one entry; the commit adds the old present as the second.
    expect(stash[0].past).toHaveLength(2);
    expect(stash[0].past[1].steps.map((s: any) => s.prompt)).toEqual([
      "base-a",
      "base-b",
    ]);
    expect(stash[0].present.steps.map((s: any) => s.prompt)).toEqual([
      "base-a",
      "base-b",
      "c0",
    ]);
    expect(stash[0].future).toEqual([]);
    // Level 1 had no edits of its own: the commit's entry is its only one.
    expect(stash[1].past).toHaveLength(1);
    expect(stash[1].present.steps.map((s: any) => s.prompt)).toEqual([
      "one",
      "c1",
    ]);
  });

  it("Back restores the returned level's history under the host's reload", () => {
    startOnBase();
    publishView({
      frames: [frame(1, LEVEL_1)],
      base: BASE,
      address: LEVEL_1,
      definition: { steps: [{ prompt: "one" }] },
    });
    editLevel("one-b");
    publishView({
      frames: [frame(1, LEVEL_1), frame(2, LEVEL_2)],
      base: BASE,
      address: LEVEL_2,
      definition: { steps: [{ prompt: "two" }] },
    });
    publishView({
      frames: [frame(1, LEVEL_1), frame(2, LEVEL_2)],
      base: BASE,
      address: LEVEL_2,
      definition: { steps: [{ prompt: "two" }, { prompt: "two-b" }] },
      ancestors: [
        { level: 0, steps: [{ prompt: "base-a" }, { prompt: "c0" }] },
        {
          level: 1,
          steps: [{ prompt: "one" }, { prompt: "one-b" }, { prompt: "c1" }],
        },
      ],
    });

    // Back to level 1: the host reloads it from the parent.
    publishView({
      frames: [frame(1, LEVEL_1)],
      base: BASE,
      address: LEVEL_1,
      definition: {
        steps: [{ prompt: "one" }, { prompt: "one-b" }, { prompt: "c1" }],
      },
    });

    expect(prompts()).toEqual(["one", "one-b", "c1"]);
    expect(past()).toHaveLength(2);
    expect(inlineUndoStashForTests()).toHaveLength(1);

    // One undo at this level is the commit's entry: the pre-commit content.
    undo();
    expect(prompts()).toEqual(["one", "one-b"]);
  });

  it("Back to the parent restores its history after the base reloads", () => {
    startOnBase();
    publishView({
      frames: [frame(1, LEVEL_1)],
      base: BASE,
      address: LEVEL_1,
      definition: { steps: [{ prompt: "one" }] },
    });
    publishView({
      frames: [frame(1, LEVEL_1)],
      base: BASE,
      address: LEVEL_1,
      definition: { steps: [{ prompt: "one" }, { prompt: "one-b" }] },
      ancestors: [
        {
          level: 0,
          steps: [{ prompt: "base-a" }, { prompt: "base-b" }, { prompt: "w1" }],
        },
      ],
    });

    publishView({ frames: [], base: BASE, address: BASE });
    baseRunViewLoaded([
      { prompt: "base-a" },
      { prompt: "base-b" },
      { prompt: "w1" },
    ]);

    expect(prompts()).toEqual(["base-a", "base-b", "w1"]);
    expect(past()).toHaveLength(2);
    // One undo removes the wrapper the commit added; the earlier edit stays.
    undo();
    expect(prompts()).toEqual(["base-a", "base-b"]);
    undo();
    expect(prompts()).toEqual(["base-a"]);
  });

  it("drops the parked history when the base loads that is not the one sent to", () => {
    startOnBase();
    publishView({
      frames: [frame(1, LEVEL_1)],
      base: BASE,
      address: LEVEL_1,
      definition: { steps: [{ prompt: "one" }] },
    });
    publishView({ frames: [], base: BASE, address: BASE });

    act(() =>
      dispatch(MESSAGE_TYPES.RUN_VIEW_LOADED, {
        requestId: useUiStore.getState().pendingRunViewRequestId ?? undefined,
        address: {
          workflowKey: "other",
          kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
        },
        workingFile: { steps: [{ prompt: "other" }], definitionRevision: 1 },
        runSummaries: [],
        workflowProperties: {},
        descriptorRevision: 1,
      })
    );

    expect(past()).toHaveLength(0);
    expect(inlineUndoStashForTests()).toHaveLength(0);
  });

  it("one undo at the parent removes both wrappers a lazy first edit created, and the draft stays", () => {
    // A new inline workflow inside a new inline workflow, both uncommitted;
    // the first edit at depth 2 writes both wrappers in one commit.
    act(() =>
      useWorkflowStore.getState().loadWorkflow({
        fileName: "Parent",
        workflowName: "Parent",
        steps: [{ prompt: "draft-step" }],
      })
    );
    publishView({
      frames: [frame(1, null)],
      base: BASE,
      address: inlineAddress("pending-1"),
      definition: { steps: [] },
    });
    publishView({
      frames: [frame(1, null), frame(2, null)],
      base: BASE,
      address: inlineAddress("pending-1", "pending-2"),
      definition: { steps: [] },
    });
    editLevel("deep step");
    act(() =>
      dispatch(MESSAGE_TYPES.INLINE_PROJECTION_FRAMES_COMMITTED, {
        frames: [
          { depth: 1, address: LEVEL_1 },
          { depth: 2, address: LEVEL_2 },
        ],
        definitionRevision: 5,
      })
    );
    publishView({
      frames: [frame(1, LEVEL_1), frame(2, LEVEL_2)],
      base: BASE,
      address: LEVEL_2,
      definition: { steps: [{ prompt: "deep step" }] },
      definitionRevision: 5,
      ancestors: [
        {
          level: 0,
          steps: [{ prompt: "draft-step" }, { prompt: "wrapper-1" }],
        },
        { level: 1, steps: [{ prompt: "wrapper-2" }] },
      ],
    });
    // The first edit stays one undo inside its own frame; it never removes its wrapper.
    expect(past()).toHaveLength(1);
    undo();
    expect(prompts()).toEqual([]);
    expect(inlineUndoStashForTests()).toHaveLength(2);

    // Back out to the parent: its history holds the pre-wrapper content.
    publishView({
      frames: [frame(1, LEVEL_1)],
      base: BASE,
      address: LEVEL_1,
      definition: { steps: [{ prompt: "wrapper-2" }] },
    });
    publishView({ frames: [], base: BASE, address: BASE });
    baseRunViewLoaded([{ prompt: "draft-step" }, { prompt: "wrapper-1" }]);

    expect(prompts()).toEqual(["draft-step", "wrapper-1"]);
    undo();
    expect(prompts()).toEqual(["draft-step"]);
  });

  it("parks and restores the step editor's open draft through its handlers", () => {
    const capture = vi.fn(() => ({ name: "half-typed" }));
    const restore = vi.fn();
    registerInlineEditorDraftHandlers({
      capture,
      captureNewStep: () => null,
      openLevel: vi.fn(),
      restore,
    });
    startOnBase();

    publishView({
      frames: [frame(1, LEVEL_1)],
      base: BASE,
      address: LEVEL_1,
      definition: { steps: [{ prompt: "one" }] },
    });
    expect(inlineUndoStashForTests()[0].editorDraft).toEqual({
      name: "half-typed",
    });

    publishView({
      frames: [frame(1, LEVEL_1), frame(2, LEVEL_2)],
      base: BASE,
      address: LEVEL_2,
      definition: { steps: [] },
    });
    publishView({
      frames: [frame(1, LEVEL_1)],
      base: BASE,
      address: LEVEL_1,
      definition: { steps: [{ prompt: "one" }] },
    });
    expect(restore).toHaveBeenCalledTimes(1);
  });
});

describe("the host's notice", () => {
  it("shows when re-resolution closed frames, through the toast", () => {
    startOnBase();
    publishView({
      frames: [frame(1, LEVEL_1), frame(2, LEVEL_2)],
      base: BASE,
      address: LEVEL_2,
      definition: { steps: [] },
    });

    publishView({
      frames: [frame(1, LEVEL_1)],
      base: BASE,
      address: LEVEL_1,
      definition: { steps: [] },
      notice: "A step was removed in the parent; closed the inline workflow.",
    });

    expect(
      useUiStore.getState().toastQueue.map((toast) => toast.message)
    ).toContain(
      "A step was removed in the parent; closed the inline workflow."
    );
  });

  it("also shows when the whole stack closed", () => {
    startOnBase();
    publishView({
      frames: [frame(1, LEVEL_1)],
      base: BASE,
      address: LEVEL_1,
      definition: { steps: [] },
    });
    publishView({
      frames: [],
      base: BASE,
      address: BASE,
      notice: "Base removed.",
    });
    expect(
      useUiStore.getState().toastQueue.map((toast) => toast.message)
    ).toContain("Base removed.");
  });
});

/** What the host publishes after a step was queued inside the frame on screen. */
function publishQueued(
  address: InlineAddress,
  frames: InlineProjectionViewFrame[],
  steps: Array<{ prompt: string }>
): void {
  publishView({
    frames,
    base: BASE,
    address,
    definition: { steps },
    definitionRevision: 4,
    descriptorRevision: 2,
  });
}

describe("undo after queueing a step inside a projection", () => {
  const levels = [
    { depth: 1, address: LEVEL_1 },
    { depth: 2, address: LEVEL_2 },
  ];

  it.each(levels)(
    "records the queue as one undo entry at depth $depth, and Undo/Redo commit to the projection",
    ({ depth, address }) => {
      startOnBase();
      const frames = [frame(1, LEVEL_1)];
      publishQueued(LEVEL_1, frames, [{ prompt: "one" }]);
      if (depth === 2) {
        frames.push(frame(2, LEVEL_2));
        publishQueued(LEVEL_2, frames, [{ prompt: "two" }]);
      }
      expect(past()).toHaveLength(0);
      const before = prompts();

      // Queue: the editor sends EXECUTE_PROMPT, the host answers with the view.
      publishQueued(address, frames, [
        ...before.map((prompt: string) => ({ prompt })),
        { prompt: "queued" },
      ]);
      expect(prompts()).toEqual([...before, "queued"]);
      expect(past()).toHaveLength(1);
      expect(useWorkflowStore.temporal.getState().futureStates).toHaveLength(0);

      // The host re-publishes the same content again: still one entry.
      publishQueued(address, frames, [
        ...before.map((prompt: string) => ({ prompt })),
        { prompt: "queued" },
      ]);
      expect(past()).toHaveLength(1);

      const sent: Array<Record<string, unknown>> = [];
      const target = { postMessage: (m: unknown) => sent.push(m as never) };
      undo();
      postUndoRedoSync(target);
      expect(prompts()).toEqual(before);
      expect(sent[sent.length - 1]).toMatchObject({
        type: MESSAGE_TYPES.UNDO_REDO_SYNC,
        mutation: { address },
      });
      // The host's echo of the undo adds nothing.
      publishQueued(
        address,
        frames,
        before.map((prompt: string) => ({ prompt }))
      );
      expect(past()).toHaveLength(0);
      expect(useWorkflowStore.temporal.getState().futureStates).toHaveLength(1);

      act(() => useWorkflowStore.temporal.getState().redo());
      postUndoRedoSync(target);
      expect(prompts()).toEqual([...before, "queued"]);
      expect(sent[sent.length - 1]).toMatchObject({ mutation: { address } });
      publishQueued(address, frames, [
        ...before.map((prompt: string) => ({ prompt })),
        { prompt: "queued" },
      ]);
      expect(past()).toHaveLength(1);
      expect(useWorkflowStore.temporal.getState().futureStates).toHaveLength(0);
    }
  );

  it("does not record a re-publish that changed nothing", () => {
    startOnBase();
    const frames = [frame(1, LEVEL_1)];
    publishQueued(LEVEL_1, frames, [{ prompt: "one" }]);
    publishQueued(LEVEL_1, frames, [{ prompt: "one" }]);
    expect(past()).toHaveLength(0);
  });
});

describe("the step editor at each projection level", () => {
  const typeIn = (promptText: string) =>
    act(() => useEditorStore.setState({ promptText }));
  const editor = () => useEditorStore.getState();

  beforeEach(() => {
    registerInlineEditorDraftHandlers(stepEditorInlineDraftHandlers);
    startOnBase();
  });

  it("carries the typed new step into each level and back out", () => {
    typeIn("parent draft");
    publishQueued(LEVEL_1, [frame(1, LEVEL_1)], [{ prompt: "one" }]);
    expect(editor().promptText).toBe("parent draft");

    typeIn("edited at level one");
    publishQueued(
      LEVEL_2,
      [frame(1, LEVEL_1), frame(2, LEVEL_2)],
      [{ prompt: "two" }]
    );
    expect(editor().promptText).toBe("edited at level one");

    typeIn("edited at level two");
    publishQueued(LEVEL_1, [frame(1, LEVEL_1)], [{ prompt: "one" }]);
    expect(editor().promptText).toBe("edited at level two");
  });

  it("keeps the step a level was editing while the typed new step follows", () => {
    publishQueued(LEVEL_1, [frame(1, LEVEL_1)], [{ prompt: "one" }]);
    typeIn("half-typed");
    act(() => editor().enterEditMode(0, { prompt: "one" } as never, false));

    publishQueued(
      LEVEL_2,
      [frame(1, LEVEL_1), frame(2, LEVEL_2)],
      [{ prompt: "two" }]
    );
    expect(editor().selectionTarget.kind).toBe("newPrompt");
    expect(editor().promptText).toBe("half-typed");

    publishQueued(LEVEL_1, [frame(1, LEVEL_1)], [{ prompt: "one" }]);
    expect(editor().selectedPromptIndex).toBe(0);
    expect(editor().promptText).toBe("one");
    act(() => editor().cancelEdit());
    expect(editor().promptText).toBe("half-typed");
  });

  it("carries a cleared draft as cleared, never back to an older one", () => {
    typeIn("parent draft");
    publishQueued(LEVEL_1, [frame(1, LEVEL_1)], [{ prompt: "one" }]);
    typeIn("");
    publishQueued(
      LEVEL_2,
      [frame(1, LEVEL_1), frame(2, LEVEL_2)],
      [{ prompt: "two" }]
    );
    publishQueued(LEVEL_1, [frame(1, LEVEL_1)], [{ prompt: "one" }]);
    expect(editor().promptText).toBe("");
  });

  it("does not carry a step edit into a level", () => {
    publishQueued(LEVEL_1, [frame(1, LEVEL_1)], [{ prompt: "one" }]);
    act(() => editor().enterEditMode(0, { prompt: "one" } as never, false));
    publishQueued(
      LEVEL_2,
      [frame(1, LEVEL_1), frame(2, LEVEL_2)],
      [{ prompt: "two" }]
    );
    expect(editor().selectionTarget.kind).toBe("newPrompt");
    expect(editor().promptText).toBe("");
  });

  it("keeps the editor when the frame on screen is re-published", () => {
    publishQueued(LEVEL_1, [frame(1, LEVEL_1)], [{ prompt: "one" }]);
    typeIn("typing");
    publishQueued(
      LEVEL_1,
      [frame(1, LEVEL_1)],
      [{ prompt: "one" }, { prompt: "queued" }]
    );
    expect(editor().promptText).toBe("typing");
  });
});

describe("the prompt editor's draft when the projection is left", () => {
  const OTHER: WorkflowLineageViewAddress = {
    workflowKey: "other" as never,
    kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
  };
  const wrapper = {
    type: "workflow",
    workflow: { steps: [{ prompt: "x" }] },
    _runtime: { stepId: "w1" },
  } as never;
  const editor = () => useEditorStore.getState();
  const BACK_TO_BASE = {
    frames: [],
    base: BASE,
    address: BASE,
    definitionRevision: 4,
    descriptorRevision: 2,
  };

  beforeEach(() => {
    registerInlineEditorDraftHandlers(stepEditorInlineDraftHandlers);
  });

  /**
   * Type a new step, then open the wrapper step and its inline workflow. In
   * the test body, not `beforeEach`: the dispatcher queues a message that
   * arrives in a later task of the same burst.
   */
  function openWrapperWithTypedDraft(): void {
    act(() =>
      useWorkflowStore.getState().loadWorkflow({
        fileName: "Parent",
        workflowName: "Parent",
        steps: [wrapper],
      })
    );
    act(() => useEditorStore.setState({ promptText: "half-typed" }));
    act(() => editor().enterEditMode(0, wrapper, false));
    publishQueued(LEVEL_1, [frame(1, LEVEL_1)], [{ prompt: "x" }]);
    // Opening the inline workflow keeps what was typed.
    expect(editor().selectionTarget.kind).toBe("newPrompt");
    expect(editor().promptText).toBe("half-typed");
    // What is typed inside is what every way out keeps.
    act(() => useEditorStore.setState({ promptText: "typed inside" }));
  }

  function otherRunViewLoaded(): void {
    act(() =>
      dispatch(MESSAGE_TYPES.RUN_VIEW_LOADED, {
        address: OTHER,
        workingFile: { steps: [{ prompt: "o" }], definitionRevision: 1 },
        runSummaries: [],
        workflowProperties: {},
        descriptorRevision: 1,
      })
    );
  }

  it("stays when another workflow opens over the projection", () => {
    openWrapperWithTypedDraft();
    otherRunViewLoaded();
    expect(useUiStore.getState().inlineFrames).toHaveLength(0);
    expect(editor().selectionTarget.kind).toBe("newPrompt");
    expect(editor().promptText).toBe("typed inside");
  });

  it("stays when the host leaves the projection for a switch", () => {
    openWrapperWithTypedDraft();
    publishView({
      frames: [],
      base: BASE,
      address: BASE,
      definitionRevision: 4,
      descriptorRevision: 2,
      leftForSwitch: true,
    } as never);
    expect(editor().selectionTarget.kind).toBe("newPrompt");
    expect(editor().promptText).toBe("typed inside");
  });

  it("stays when Back lands on a different view than the base", () => {
    openWrapperWithTypedDraft();
    publishView({ ...BACK_TO_BASE });
    otherRunViewLoaded();
    expect(editor().promptText).toBe("typed inside");
  });

  it("Back to the base returns to the wrapper being edited and keeps the draft", () => {
    openWrapperWithTypedDraft();
    publishView({ ...BACK_TO_BASE });
    baseRunViewLoaded([wrapper as never]);
    expect(editor().selectedPromptIndex).toBe(0);
    act(() => editor().cancelEdit());
    expect(editor().promptText).toBe("typed inside");
  });
});
