/**
 * Inline-projection messages through the real inbound router: the projection
 * snapshot as its own `workflowStore` epoch, frames committed in place,
 * commit-failure state, and parent pushes ignored while frames are open.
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
import { getVsCodeApi } from "@hooks/useVsCodeApi";
import { MESSAGE_TYPES } from "@/types/messages";
import {
  HARNESS_IDS,
  RESOLVED_WORKFLOW_SOURCE_STATES,
  INLINE_PROJECTION_COMMIT_FAILURE_REASONS,
  INLINE_PROJECTION_UI_TEXT,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "@root/types/DashboardConstants";
import type {
  WorkflowLineageViewAddress,
  WorkflowViewAddress,
} from "@root/types/CtrlYokeTypes";
import type {
  InlineProjectionViewFrame,
  InlineProjectionViewMessage,
} from "@root/types/WebviewMessageTypes";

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

function frame(
  depth: number,
  address: InlineAddress | null,
  label = `Step ${depth}`
): InlineProjectionViewFrame {
  return address
    ? { depth, address, committed: true, label, summary: "Inline workflow" }
    : {
        depth,
        address: null,
        committed: false,
        pending: true,
        label,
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
const pastStates = () => useWorkflowStore.temporal.getState().pastStates;

/** One undoable local edit, so tests can see whether the history survived. */
function recordUndoEntry(): void {
  act(() => {
    useWorkflowStore.setState({
      steps: [...useWorkflowStore.getState().steps, { prompt: "local" }],
    });
  });
}

const LEVEL_1 = inlineAddress("step-1");
const LEVEL_2 = inlineAddress("step-1", "p2");

function openLevel1(revision = 4): void {
  publishView({
    frames: [frame(1, LEVEL_1, "Outer")],
    base: BASE,
    address: LEVEL_1,
    definition: {
      name: "Outer definition",
      harness: HARNESS_IDS.CODEX_CLI,
      steps: [{ prompt: "inner one" }, { prompt: "inner two" }],
    },
    definitionRevision: revision,
    descriptorRevision: 2,
    inheritedLayer: { model: { value: "parent-model", fromDepth: 0 } },
  });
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
  resetInlineProjectionHandlersForTests();
  renderHook(() => useInboundMessageRouter());
});

describe("INLINE_PROJECTION_VIEW", () => {
  it("does not attach parent source markers to another level's step keys", () => {
    renderHook(() => useInboundMessageRouter());
    useUiStore.setState({
      resolvedWorkflowSources: { p1: RESOLVED_WORKFLOW_SOURCE_STATES.CHANGED },
    });
    const address = inlineAddress("p1");
    publishView({
      frames: [frame(1, address)],
      base: BASE,
      address,
      definition: { steps: [] },
    });
    expect(useUiStore.getState().resolvedWorkflowSources).toEqual({});
  });
  it("loads the innermost snapshot as the client's view", () => {
    openLevel1();

    const ui = useUiStore.getState();
    expect(ui.inlineFrames).toEqual([frame(1, LEVEL_1, "Outer")]);
    expect(ui.inlineProjectionBase).toEqual(BASE);
    expect(ui.displayedViewAddress).toEqual(LEVEL_1);
    expect(ui.appliedViewAddress).toEqual(LEVEL_1);
    // The base's revisions: the next mutation is checked against them.
    expect(ui.displayedDefinitionRevision).toBe(4);
    expect(ui.displayedDescriptorRevision).toBe(2);

    expect(prompts()).toEqual(["inner one", "inner two"]);
    expect(useWorkflowStore.getState().workflowName).toBe("Outer definition");
    const settings = useSettingsStore.getState();
    expect(settings.workflowProperties.harness).toBe(HARNESS_IDS.CODEX_CLI);
    expect(settings.inheritedWorkflowProperties).toEqual({
      model: { value: "parent-model", fromDepth: 0 },
    });
    expect(settings.getEffectiveModel()).toBe("parent-model");
  });

  it("carries the inline workflow's own conditions, not the parent's", () => {
    useSettingsStore.getState().setWorkflowProperties({
      conditions: { parentGate: { usedAs: "endCondition", script: "exit 1" } },
      worktreePresets: { parent: { mode: "managed" } },
    });
    publishView({
      frames: [frame(1, LEVEL_1, "Outer")],
      base: BASE,
      address: LEVEL_1,
      definition: {
        conditions: {
          inlineGate: { usedAs: "endCondition", script: "exit 0" },
        },
        worktreePresets: { inner: { mode: "managed", setup: "npm ci" } },
        steps: [{ prompt: "inner one" }],
      },
      definitionRevision: 4,
      descriptorRevision: 2,
    });

    expect(useSettingsStore.getState().workflowProperties.conditions).toEqual({
      inlineGate: { usedAs: "endCondition", script: "exit 0" },
    });
    expect(
      useSettingsStore.getState().workflowProperties.worktreePresets
    ).toEqual({
      inner: { mode: "managed", setup: "npm ci" },
    });
  });

  it("keeps the undo history for a re-publish of the same frame", () => {
    openLevel1();
    recordUndoEntry();
    expect(pastStates()).toHaveLength(1);

    publishView({
      frames: [frame(1, LEVEL_1, "Outer")],
      base: BASE,
      address: LEVEL_1,
      definition: { steps: [{ prompt: "inner edited" }] },
      definitionRevision: 5,
    });

    // The entry survives, and the re-publish changed the level's content, so it
    // is one more edit (`inlineProjectionUndo.test.ts` covers undo and redo).
    expect(prompts()).toEqual(["inner edited"]);
    expect(pastStates()).toHaveLength(2);
  });

  it("starts a new epoch for a different frame", () => {
    openLevel1();
    recordUndoEntry();

    publishView({
      frames: [frame(1, LEVEL_1, "Outer"), frame(2, LEVEL_2)],
      base: BASE,
      address: LEVEL_2,
      definition: { steps: [{ prompt: "deep one" }] },
      definitionRevision: 4,
    });

    expect(prompts()).toEqual(["deep one"]);
    expect(pastStates()).toHaveLength(0);
    expect(useUiStore.getState().displayedViewAddress).toEqual(LEVEL_2);
  });

  it("an empty stack returns the client to its lineage base", () => {
    const postMessage = vi.spyOn(getVsCodeApi(), "postMessage");
    openLevel1();

    publishView({ frames: [], base: BASE, address: BASE, notice: "Gone" });

    const ui = useUiStore.getState();
    expect(ui.inlineFrames).toEqual([]);
    expect(ui.inlineProjectionNotice).toBe("Gone");
    expect(useSettingsStore.getState().inheritedWorkflowProperties).toBeNull();
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: MESSAGE_TYPES.LOAD_RUN_VIEW,
        address: BASE,
      })
    );
    postMessage.mockRestore();
  });

  it("an empty stack under an unaddressed workflow restores its view", () => {
    useUiStore.setState({
      displayedViewAddress: null,
      appliedViewAddress: null,
    });
    act(() =>
      dispatch(MESSAGE_TYPES.FILE_SELECTED, {
        fileName: "Untitled",
        steps: [{ prompt: "draft step" }],
      })
    );
    publishView({
      frames: [frame(1, null, "New inline workflow")],
      base: null,
      address: null,
      definition: { steps: [] },
    });
    expect(prompts()).toEqual([]);

    publishView({ frames: [], base: null, address: null });

    expect(prompts()).toEqual(["draft step"]);
    expect(useWorkflowStore.getState().fileName).toBe("Untitled");
  });
});

describe("INLINE_PROJECTION_FRAMES_COMMITTED", () => {
  it("names pending frames in place without reloading", () => {
    useUiStore.setState({
      displayedViewAddress: null,
      appliedViewAddress: null,
    });
    publishView({
      frames: [frame(1, null, "New inline workflow")],
      base: null,
      address: null,
      definition: { steps: [] },
    });
    recordUndoEntry();
    const committed = {
      workflowKey: "new-draft" as never,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.INLINE,
      base: { workflowKey: "new-draft" as never, kind: "draft" as const },
      inlinePath: ["step-9"],
    } satisfies InlineAddress;

    act(() =>
      dispatch(MESSAGE_TYPES.INLINE_PROJECTION_FRAMES_COMMITTED, {
        frames: [{ depth: 1, address: committed }],
        definitionRevision: 2,
      })
    );

    const ui = useUiStore.getState();
    expect(ui.inlineFrames).toEqual([
      {
        depth: 1,
        address: committed,
        committed: true,
        label: "New inline workflow",
        summary: "Inline workflow",
      },
    ]);
    expect(ui.inlineProjectionBase).toEqual(committed.base);
    expect(ui.displayedViewAddress).toEqual(committed);
    expect(ui.displayedDefinitionRevision).toBe(2);
    // Not reloaded: the local edit is still on screen and still undoable.
    expect(prompts()).toEqual(["local"]);
    expect(pastStates()).toHaveLength(1);

    // The view that follows the commit is the same frame.
    publishView({
      frames: [frame(1, committed, "New inline workflow")],
      base: committed.base,
      address: committed,
      definition: { steps: [{ prompt: "local" }] },
      definitionRevision: 2,
    });
    expect(pastStates()).toHaveLength(1);
  });
});

describe("INLINE_PROJECTION_COMMIT_FAILED", () => {
  it("keeps the failure through the reload and clears it after a later commit", () => {
    openLevel1(4);
    act(() =>
      dispatch(MESSAGE_TYPES.INLINE_PROJECTION_COMMIT_FAILED, {
        reason: INLINE_PROJECTION_COMMIT_FAILURE_REASONS.REVISION_CONFLICT,
        error: "Definition revision conflict",
        address: LEVEL_1,
      })
    );
    expect(useUiStore.getState().inlineCommitFailure).toMatchObject({
      reason: INLINE_PROJECTION_COMMIT_FAILURE_REASONS.REVISION_CONFLICT,
      address: LEVEL_1,
      reloadedAtRevision: null,
    });

    // The host's reload from the parent, at the parent's newer revision.
    publishView({
      frames: [frame(1, LEVEL_1, "Outer")],
      base: BASE,
      address: LEVEL_1,
      definition: { steps: [{ prompt: "from elsewhere" }] },
      definitionRevision: 6,
    });
    expect(useUiStore.getState().inlineCommitFailure).toMatchObject({
      reloadedAtRevision: 6,
    });

    publishView({
      frames: [frame(1, LEVEL_1, "Outer")],
      base: BASE,
      address: LEVEL_1,
      definition: { steps: [{ prompt: "retried" }] },
      definitionRevision: 7,
    });
    expect(useUiStore.getState().inlineCommitFailure).toBeNull();
  });
});

describe("parent pushes while frames are open", () => {
  it("never overwrite the projection's epoch", () => {
    openLevel1();
    recordUndoEntry();

    act(() => {
      dispatch(MESSAGE_TYPES.STEPS_EXTENDED, {
        steps: [{ prompt: "parent one" }, { prompt: "parent two" }],
        definitionRevision: 9,
      });
      dispatch(MESSAGE_TYPES.FILE_SELECTED, {
        fileName: "parent.yaml",
        steps: [{ prompt: "parent one" }],
      });
      dispatch(MESSAGE_TYPES.WORKFLOW_NAME_UPDATED, { workflowName: "Parent" });
      dispatch(MESSAGE_TYPES.WORKFLOW_VIEW_IDENTITY, {
        address: BASE,
        definitionRevision: 9,
        descriptorRevision: 3,
      });
    });

    expect(prompts()).toEqual(["inner one", "inner two", "local"]);
    expect(useWorkflowStore.getState().workflowName).toBe("Outer definition");
    expect(pastStates()).toHaveLength(1);
    const ui = useUiStore.getState();
    expect(ui.displayedViewAddress).toEqual(LEVEL_1);
    expect(ui.displayedDefinitionRevision).toBe(4);
  });

  it("are delivered again once the client leaves the projection", () => {
    openLevel1();
    publishView({ frames: [], base: BASE, address: BASE });

    act(() =>
      dispatch(MESSAGE_TYPES.FILE_SELECTED, {
        fileName: "parent.yaml",
        steps: [{ prompt: "parent one" }],
      })
    );
    expect(prompts()).toEqual(["parent one"]);
  });
});

describe("INLINE_PROJECTION_ACTION_REFUSED", () => {
  it("tells the user the action is unavailable and names the refused message", () => {
    openLevel1();
    act(() =>
      dispatch(MESSAGE_TYPES.INLINE_PROJECTION_ACTION_REFUSED, {
        action: MESSAGE_TYPES.GLOBAL_SETTINGS_LOAD_REQUEST,
      })
    );
    expect(useUiStore.getState().toastQueue).toMatchObject([
      {
        message: INLINE_PROJECTION_UI_TEXT.ACTION_REFUSED,
        detail: MESSAGE_TYPES.GLOBAL_SETTINGS_LOAD_REQUEST,
      },
    ]);
  });
});

describe("STARTUP_COMPLETE with a projection open", () => {
  it("does not ask the host to clear the workflow, which the host would refuse", () => {
    const postMessage = getVsCodeApi().postMessage as ReturnType<typeof vi.fn>;
    openLevel1();
    postMessage.mockClear();
    act(() => dispatch(MESSAGE_TYPES.STARTUP_COMPLETE));
    const sent = postMessage.mock.calls.map(([message]) => message.type);
    expect(sent).not.toContain(MESSAGE_TYPES.CLEAR_WORKFLOW);
    expect(sent).toContain(MESSAGE_TYPES.GET_RECENT_WORKFLOWS);
  });
});
