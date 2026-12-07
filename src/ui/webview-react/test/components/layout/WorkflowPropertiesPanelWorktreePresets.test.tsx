import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { WorkflowPropertiesPanel } from "@components/layout/WorkflowPropertiesPanel";
import { useEditorStore } from "@store/editorStore";
import { useSettingsStore } from "@store/settingsStore";
import { useUiStore } from "@store/uiStore";
import { useWorkflowStore } from "@store/workflowStore";
import { useSecretRegistryStore } from "@store/secretRegistryStore";
import { DRAWER_PAGES } from "@/types/drawerPages";
import { MESSAGE_TYPES } from "@root/types/DashboardConstants";
import type { WorktreePresets } from "@root/types/CtrlYokeTypes";
import type { InlineProjectionViewFrame } from "@root/types/WebviewMessageTypes";

const postMessage = vi.fn();

const ROOT_PRESETS: WorktreePresets = {
  lane: { mode: "managed", merge: true, setup: "npm ci" },
  docs: { mode: "named", branch: "agent/docs" },
};
const CONTAINING_PRESETS: WorktreePresets = {
  parent: { mode: "managed" },
};

function openProjection(): void {
  const frame: InlineProjectionViewFrame = {
    depth: 1,
    address: null,
    committed: true,
    label: "Step 2",
    summary: "Step 2",
  };
  useUiStore.setState({ inlineFrames: [frame] });
}

function worktreeSelect(): HTMLElement {
  return screen.getByRole("button", { name: /^Worktree, property worktree/ });
}

function lastPostedWorktree(): unknown {
  const updates = postMessage.mock.calls
    .map(([message]) => message as Record<string, unknown>)
    .filter(
      (message) =>
        message.type === MESSAGE_TYPES.UPDATE_WORKFLOW_PROPERTIES ||
        (message.type === MESSAGE_TYPES.UPDATE_WORKFLOW_PROPERTY &&
          message.property === "worktree")
    );
  const posted = updates[updates.length - 1];
  if (!posted) throw new Error("No worktree update was posted");
  return posted.type === MESSAGE_TYPES.UPDATE_WORKFLOW_PROPERTY
    ? posted.value
    : (posted.properties as { worktree: unknown }).worktree;
}

describe("WorkflowPropertiesPanel worktree presets", () => {
  beforeAll(() => {
    if (!Range.prototype.getClientRects) {
      Object.defineProperty(Range.prototype, "getClientRects", {
        configurable: true,
        value: () => [],
      });
    }
  });

  beforeEach(() => {
    useWorkflowStore.getState().resetWorkflow();
    useWorkflowStore.temporal.getState().clear();
    useEditorStore.getState().resetEditor();
    useSettingsStore.getState().resetSettings();
    useSettingsStore.getState().updateGlobalSetting("worktree", false);
    useSettingsStore.getState().updateGlobalSetting("worktreePresets", {});
    useUiStore.getState().resetUi();
    useUiStore.setState({
      settingsCollapsed: false,
      workflowPropertiesActivePage: DRAWER_PAGES.HARNESS,
    });
    useSecretRegistryStore.getState().resetSecretRegistry();
    postMessage.mockClear();
    (
      window.vscodeApi as unknown as { postMessage: typeof postMessage }
    ).postMessage = postMessage;
  });

  afterEach(cleanup);

  it("lists the workflow's own presets at the root and writes a reference", () => {
    useSettingsStore
      .getState()
      .setWorkflowProperties({ worktreePresets: ROOT_PRESETS });
    render(<WorkflowPropertiesPanel />);

    fireEvent.click(worktreeSelect());
    expect(screen.getByRole("button", { name: /^docs/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^lane/ }));

    expect(lastPostedWorktree()).toEqual({ use: "lane" });
  });

  it("offers the containing workflow's catalog, not its own, in an inline projection", () => {
    openProjection();
    useSettingsStore
      .getState()
      .setInheritedWorkflowProperties({}, CONTAINING_PRESETS);
    useSettingsStore
      .getState()
      .setWorkflowProperties({ worktreePresets: ROOT_PRESETS });
    render(<WorkflowPropertiesPanel />);

    fireEvent.click(worktreeSelect());

    expect(screen.getByRole("button", { name: /^parent/ })).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /^lane/ })
    ).not.toBeInTheDocument();
  });

  it("shows a resolved reference as a summary and keeps the settings note away", () => {
    useSettingsStore.getState().setWorkflowProperties({
      worktree: { use: "docs" },
      worktreePresets: ROOT_PRESETS,
    });
    render(<WorkflowPropertiesPanel />);

    expect(screen.getByLabelText("Worktree preset docs")).toHaveTextContent(
      "agent/docs"
    );
    expect(
      useSettingsStore.getState().getEffectiveWorktreeSelection().effective
    ).toMatchObject({ mode: "named", branch: "agent/docs" });
    expect(
      screen.queryByText(/inherited from settings/)
    ).not.toBeInTheDocument();
  });

  it("renders a dangling reference with a warning and no effective worktree", () => {
    useSettingsStore.getState().setWorkflowProperties({
      worktree: { use: "gone" },
      worktreePresets: ROOT_PRESETS,
    });
    render(<WorkflowPropertiesPanel />);

    expect(worktreeSelect()).toHaveTextContent("gone");
    expect(
      useSettingsStore.getState().getEffectiveWorktreeSelection().effective
    ).toBeUndefined();
    expect(screen.queryByLabelText("Worktree preset gone")).toBeNull();
  });

  it("does not crash on a settings default that names a preset, and labels Inherit at the root only", () => {
    useSettingsStore
      .getState()
      .updateGlobalSetting("worktree", { use: "isolated" });
    const { unmount } = render(<WorkflowPropertiesPanel />);
    expect(worktreeSelect()).toHaveTextContent("Inherit (isolated)");
    unmount();

    openProjection();
    useSettingsStore.getState().setInheritedWorkflowProperties({});
    render(<WorkflowPropertiesPanel />);
    expect(worktreeSelect()).not.toHaveTextContent("isolated");
    expect(worktreeSelect()).toHaveTextContent("Parent's checkout");
  });

  it("clears the key when the root's Inherit entry is chosen", () => {
    useSettingsStore
      .getState()
      .updateGlobalSetting("worktree", { use: "isolated" });
    useSettingsStore
      .getState()
      .setWorkflowProperties({ worktree: { mode: "managed" } });
    render(<WorkflowPropertiesPanel />);

    fireEvent.click(worktreeSelect());
    fireEvent.click(
      screen.getByRole("button", { name: /^Inherit \(isolated\)/ })
    );

    expect(lastPostedWorktree()).toBeUndefined();
  });

  describe("a settings default that names a preset", () => {
    it("resolves a built-in default for the Inherit preview", () => {
      useSettingsStore
        .getState()
        .updateGlobalSetting("worktree", { use: "merge-back" });
      render(<WorkflowPropertiesPanel />);

      expect(
        useSettingsStore.getState().getEffectiveWorktreeSelection().effective
      ).toEqual({ mode: "managed", merge: true });
      expect(screen.getByText(/inherited from settings/)).toBeInTheDocument();
    });

    it("resolves a library default and leaves no effective worktree for a dangling one", () => {
      useSettingsStore
        .getState()
        .updateGlobalSetting("worktreePresets", ROOT_PRESETS);
      useSettingsStore
        .getState()
        .updateGlobalSetting("worktree", { use: "docs" });
      expect(
        useSettingsStore.getState().getEffectiveWorktreeSelection().effective
      ).toMatchObject({ mode: "named", branch: "agent/docs" });

      useSettingsStore
        .getState()
        .updateGlobalSetting("worktree", { use: "gone" });
      expect(
        useSettingsStore.getState().getEffectiveWorktreeSelection().effective
      ).toBeUndefined();
    });
  });

  describe("Set as default on a reference", () => {
    // Other properties may offer Set as Default too, so click them all and
    // look at which property was posted.
    function postedWorktreeDefaults(): unknown[] {
      for (const button of screen.queryAllByRole("button", {
        name: "Set as Default",
      })) {
        fireEvent.click(button);
      }
      return postMessage.mock.calls
        .map(([message]) => message as Record<string, unknown>)
        .filter(
          (message) =>
            message.type === MESSAGE_TYPES.SET_AS_DEFAULT &&
            message.property === "worktree"
        )
        .map((message) => message.value);
    }

    it("is offered when settings know the name with identical content", () => {
      useSettingsStore
        .getState()
        .updateGlobalSetting("worktreePresets", ROOT_PRESETS);
      useSettingsStore.getState().setWorkflowProperties({
        worktree: { use: "lane" },
        worktreePresets: ROOT_PRESETS,
      });
      render(<WorkflowPropertiesPanel />);

      expect(postedWorktreeDefaults()).toEqual([{ use: "lane" }]);
    });

    it("is offered for a built-in the workflow has no copy of", () => {
      useSettingsStore.getState().setWorkflowProperties({
        worktree: { use: "isolated" },
        worktreePresets: { isolated: { mode: "managed" } },
      });
      render(<WorkflowPropertiesPanel />);

      expect(postedWorktreeDefaults()).toEqual([{ use: "isolated" }]);
    });

    it("is hidden when settings do not know the name", () => {
      useSettingsStore.getState().setWorkflowProperties({
        worktree: { use: "lane" },
        worktreePresets: ROOT_PRESETS,
      });
      render(<WorkflowPropertiesPanel />);

      expect(postedWorktreeDefaults()).toEqual([]);
    });

    it("is hidden when the workflow's copy differs from settings", () => {
      useSettingsStore
        .getState()
        .updateGlobalSetting("worktreePresets", ROOT_PRESETS);
      useSettingsStore.getState().setWorkflowProperties({
        worktree: { use: "lane" },
        worktreePresets: {
          ...ROOT_PRESETS,
          lane: { mode: "managed", merge: true, setup: "pnpm i" },
        },
      });
      render(<WorkflowPropertiesPanel />);

      expect(postedWorktreeDefaults()).toEqual([]);
    });
  });
});
