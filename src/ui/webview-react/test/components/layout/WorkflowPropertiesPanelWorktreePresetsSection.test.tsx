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

const PRESETS: WorktreePresets = {
  lane: { mode: "managed", merge: true, setup: "npm ci" },
  docs: { mode: "named", branch: "agent/docs" },
};

function openProjection(singleStep?: true): void {
  const frame: InlineProjectionViewFrame = {
    depth: 1,
    address: null,
    committed: true,
    label: "Step 2",
    summary: "Step 2",
    ...(singleStep ? { singleStep } : {}),
  };
  useUiStore.setState({ inlineFrames: [frame] });
}

function sectionToggle(): HTMLElement {
  return screen.getByRole("button", { name: /^Worktree presets \(/ });
}

function lastPostedPresets(): unknown {
  const posted = postMessage.mock.calls
    .map(([message]) => message as Record<string, unknown>)
    .filter(
      (message) => message.type === MESSAGE_TYPES.UPDATE_WORKFLOW_PROPERTIES
    )
    .pop();
  if (!posted) throw new Error("No properties update was posted");
  return (posted.properties as { worktreePresets: unknown }).worktreePresets;
}

describe("WorkflowPropertiesPanel worktree presets section", () => {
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

  it("renders a collapsed section with the preset count", () => {
    useSettingsStore
      .getState()
      .setWorkflowProperties({ worktreePresets: PRESETS });
    render(<WorkflowPropertiesPanel />);

    expect(sectionToggle()).toHaveTextContent("Worktree presets (2)");
    expect(sectionToggle()).toHaveAttribute("aria-expanded", "false");
  });

  it("writes the catalog through the properties update when a preset is added", () => {
    useSettingsStore
      .getState()
      .setWorkflowProperties({ worktreePresets: PRESETS });
    render(<WorkflowPropertiesPanel />);

    fireEvent.click(sectionToggle());
    fireEvent.change(screen.getByLabelText("New preset name"), {
      target: { value: "spike" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add preset" }));

    expect(Object.keys(lastPostedPresets() as object)).toEqual([
      "lane",
      "docs",
      "spike",
    ]);
    expect(
      useSettingsStore.getState().workflowProperties.worktreePresets
    ).toHaveProperty("spike");
  });

  it("shows each projection's own map for a queue and hides the section for a single-step inline root", () => {
    openProjection();
    useSettingsStore
      .getState()
      .setInheritedWorkflowProperties({}, { parent: { mode: "managed" } });
    useSettingsStore
      .getState()
      .setWorkflowProperties({ worktreePresets: PRESETS });
    const { unmount } = render(<WorkflowPropertiesPanel />);
    expect(sectionToggle()).toHaveTextContent("Worktree presets (2)");
    unmount();

    openProjection(true);
    render(<WorkflowPropertiesPanel />);
    expect(
      screen.queryByRole("button", { name: /^Worktree presets \(/ })
    ).toBeNull();
  });

  it("counts a root reference against its own map only at the top level", () => {
    useSettingsStore.getState().setWorkflowProperties({
      worktree: { use: "lane" },
      worktreePresets: PRESETS,
    });
    const { unmount } = render(<WorkflowPropertiesPanel />);
    fireEvent.click(sectionToggle());
    expect(screen.getByTestId("worktree-presets-row-lane")).toHaveTextContent(
      "1 use"
    );
    unmount();

    // Inside an inline projection the root reference resolves against the
    // containing workflow's catalog, so the projection's own `lane` is unused.
    openProjection();
    useSettingsStore
      .getState()
      .setInheritedWorkflowProperties({}, { lane: { mode: "managed" } });
    render(<WorkflowPropertiesPanel />);
    fireEvent.click(sectionToggle());
    expect(screen.getByTestId("worktree-presets-row-lane")).toHaveTextContent(
      "unused"
    );
  });

  it("warns when a named preset's branch is the resolved workflow worktree's", () => {
    openProjection();
    useSettingsStore.getState().setInheritedWorkflowProperties(
      {},
      {
        parentDocs: { mode: "named", branch: "agent/docs" },
      }
    );
    useSettingsStore.getState().setWorkflowProperties({
      worktree: { use: "parentDocs" },
      worktreePresets: PRESETS,
    });
    render(<WorkflowPropertiesPanel />);
    fireEvent.click(sectionToggle());
    expect(screen.getByTestId("worktree-presets-row-docs")).toHaveTextContent(
      "This branch is the workflow's own worktree"
    );
  });

  it("Edit preset reveals the section and expands that preset's row", () => {
    useSettingsStore.getState().setWorkflowProperties({
      worktree: { use: "docs" },
      worktreePresets: PRESETS,
    });
    render(<WorkflowPropertiesPanel />);

    fireEvent.click(screen.getByRole("button", { name: /Edit preset/ }));

    expect(sectionToggle()).toHaveAttribute("aria-expanded", "true");
    expect(
      screen.getByTestId("worktree-presets-body-docs")
    ).toBeInTheDocument();
    expect(useUiStore.getState().worktreePresetRevealRequest).toBeNull();
  });

  it("the no-presets hint reveals the section", () => {
    useSettingsStore.getState().setWorkflowProperties({ worktreePresets: {} });
    render(<WorkflowPropertiesPanel />);

    fireEvent.click(
      screen.getByRole("button", { name: "No worktree presets" })
    );

    expect(sectionToggle()).toHaveAttribute("aria-expanded", "true");
  });

  it("offers no Edit preset or hint link inside an inline projection", () => {
    openProjection();
    useSettingsStore.getState().setInheritedWorkflowProperties({}, {});
    render(<WorkflowPropertiesPanel />);

    expect(
      screen.queryByRole("button", { name: "No worktree presets" })
    ).toBeNull();
  });
});
