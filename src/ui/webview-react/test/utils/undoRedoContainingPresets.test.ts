/**
 * One undo reverts both writes of a library worktree pick inside an inline
 * projection: the root `worktree` and the preset copied into the containing
 * workflow. The pick records the containing catalog in its undo entry; undo and
 * redo send the difference (`null` entries remove).
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

vi.mock("@utils/logger", () => ({
  WebviewLog: {
    trace: vi.fn(),
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

import { useWorkflowStore } from "@store/workflowStore";
import { useSettingsStore } from "@store/settingsStore";
import { postUndoRedoSync } from "@utils/undoRedoSync";
import type { WorktreePreset } from "@root/types/CtrlYokeTypes";

const lane: WorktreePreset = { mode: "managed", merge: true };

describe("undo of a library worktree pick in an inline projection", () => {
  const posted: Record<string, any>[] = [];
  const target = {
    postMessage: (message: unknown) => posted.push(message as never),
  };

  beforeEach(() => {
    posted.length = 0;
    useWorkflowStore.temporal.getState().clear();
    useSettingsStore.getState().setInheritedWorkflowProperties({}, undefined);
    useSettingsStore.getState().setWorkflowProperties({});
    // The host's view: the containing workflow holds no worktree presets.
    useWorkflowStore.getState().syncIncomingContainingWorktreePresets({});
    useWorkflowStore.getState().syncIncomingWorkflowProperties({});
    useWorkflowStore.temporal.getState().clear();
  });

  function pick() {
    const settings = useSettingsStore.getState();
    settings.updateWorkflowProperty("worktree", { use: "lane" });
    settings.setInheritedWorkflowProperties(
      settings.inheritedWorkflowProperties,
      { lane }
    );
    useWorkflowStore
      .getState()
      .setUndoWorkflowProperties(
        useSettingsStore.getState().workflowProperties,
        useSettingsStore.getState().containingWorktreePresets
      );
  }

  it("undo sends a removal for the copy and redo sends it back, in one entry", () => {
    pick();
    const temporal = useWorkflowStore.temporal.getState();
    expect(temporal.pastStates).toHaveLength(1);

    temporal.undo();
    postUndoRedoSync(target);
    expect(posted[0].worktreePresets).toEqual({ lane: null });
    expect(useSettingsStore.getState().containingWorktreePresets).toEqual({});

    useWorkflowStore.temporal.getState().redo();
    postUndoRedoSync(target);
    expect(posted[1].worktreePresets).toEqual({ lane });
    expect(useSettingsStore.getState().containingWorktreePresets).toEqual({
      lane,
    });
  });

  it("sends no preset patch when the catalog did not change, and none outside a projection", () => {
    useWorkflowStore.getState().setUndoWorkflowProperties({ model: "a" });
    useWorkflowStore.getState().setUndoWorkflowProperties({ model: "b" });
    useWorkflowStore.temporal.getState().undo();
    postUndoRedoSync(target);
    expect(posted[0].worktreePresets).toBeUndefined();

    useSettingsStore.getState().setInheritedWorkflowProperties(null);
    useWorkflowStore
      .getState()
      .syncIncomingContainingWorktreePresets(undefined);
    postUndoRedoSync(target);
    expect(posted[1].worktreePresets).toBeUndefined();
  });
});
