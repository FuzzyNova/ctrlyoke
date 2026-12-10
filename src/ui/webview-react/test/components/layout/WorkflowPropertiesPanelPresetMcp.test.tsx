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
import {
  CONDITION_PRESET_USED_AS,
  MESSAGE_TYPES,
} from "@root/types/DashboardConstants";
import type {
  ConditionPreset,
  WorktreePresets,
} from "@root/types/CtrlYokeTypes";
import { UNUSED_HIDDEN_PRESET_MESSAGE } from "@components/shared/PresetMcpControls";

// The condition script editor has its own tests; the rows here only need to
// mount it.
vi.mock("@components/shared/ScriptConditionEditor", () => ({
  ScriptConditionEditor: () => <div data-testid="script-editor" />,
}));

const postMessage = vi.fn();

const script = (extra: Partial<ConditionPreset> = {}): ConditionPreset => ({
  usedAs: CONDITION_PRESET_USED_AS.ANY,
  script: "npm test",
  ...extra,
});

const WORKTREES: WorktreePresets = {
  used: { mode: "managed", mcp: false },
  hidden: { mode: "managed", mcp: false },
  open: { mode: "managed" },
};

function updates(): Array<Record<string, unknown>> {
  return postMessage.mock.calls
    .map(([message]) => message as Record<string, unknown>)
    .filter(
      (message) => message.type === MESSAGE_TYPES.UPDATE_WORKFLOW_PROPERTIES
    )
    .map((message) => message.properties as Record<string, unknown>);
}

const toggle = (name: RegExp) => screen.getByRole("button", { name });
const open = (preset: string) =>
  fireEvent.click(screen.getByRole("button", { name: `${preset} preset` }));

describe("WorkflowPropertiesPanel preset MCP flag and unused warning", () => {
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
    useSettingsStore.setState({ fullGlobalSettings: undefined });
    useUiStore.getState().resetUi();
    useUiStore.setState({
      settingsCollapsed: false,
      workflowPropertiesActivePage: DRAWER_PAGES.DEFINITIONS,
    });
    useSecretRegistryStore.getState().resetSecretRegistry();
    postMessage.mockClear();
    (
      window.vscodeApi as unknown as { postMessage: typeof postMessage }
    ).postMessage = postMessage;
  });

  afterEach(cleanup);

  describe("worktree presets", () => {
    beforeEach(() => {
      useSettingsStore.getState().setWorkflowProperties({
        worktreePresets: WORKTREES,
        worktree: { use: "used" },
      });
      render(<WorkflowPropertiesPanel />);
      fireEvent.click(toggle(/^Worktree presets \(/));
    });

    it("warns only on a hidden row nothing refers to", () => {
      expect(
        screen.getByTestId("worktree-presets-hidden-warning")
      ).toHaveTextContent(UNUSED_HIDDEN_PRESET_MESSAGE);
      // Referenced (hidden but used) and agent-visible (unused) rows are fine.
      expect(screen.queryByTestId("worktree-presets-used-warning")).toBeNull();
      expect(screen.queryByTestId("worktree-presets-open-warning")).toBeNull();
      expect(
        screen.queryByTestId("worktree-presets-isolated-warning")
      ).toBeNull();
      expect(screen.getByTestId("worktree-presets-row-hidden")).toHaveClass(
        "border-warning-fg"
      );
      expect(
        screen.getByTestId("unused-presets-warning-count")
      ).toHaveTextContent("1 warning");
      expect(screen.getAllByText("Hidden from agents")).toHaveLength(2);
    });

    it("unchecking Available to agents writes mcp: false; checking removes it", () => {
      open("open");
      fireEvent.click(
        screen.getByLabelText("Available to agents (MCP) for open")
      );
      expect(updates().pop()?.worktreePresets).toEqual({
        ...WORKTREES,
        open: { mode: "managed", mcp: false },
      });

      open("used");
      const used = screen.getByLabelText("Available to agents (MCP) for used");
      expect(used).not.toBeChecked();
      fireEvent.click(used);
      const written = updates().pop()?.worktreePresets as WorktreePresets;
      expect(written.used).toEqual({ mode: "managed" });
      expect("mcp" in written.used).toBe(false);
    });

    it("shows a built-in preview's flag read-only", () => {
      open("isolated");
      const box = screen.getByLabelText(
        "Available to agents (MCP) for isolated"
      );
      expect(box).toBeChecked();
      expect(box).toBeDisabled();
    });

    it("Remove unused removes exactly the warned rows in one update", () => {
      fireEvent.click(screen.getByRole("button", { name: "Remove unused" }));
      expect(updates()).toHaveLength(1);
      expect(updates()[0].worktreePresets).toEqual({
        used: WORKTREES.used,
        open: WORKTREES.open,
      });
    });
  });

  describe("condition presets", () => {
    const CONDITIONS = {
      gate: script({ mcp: false }),
      kept: script({ mcp: false }),
      open: script(),
    };

    beforeEach(() => {
      useSettingsStore.getState().setWorkflowProperties({
        conditions: CONDITIONS,
        endCondition: { use: "kept" },
      });
      render(<WorkflowPropertiesPanel />);
      fireEvent.click(toggle(/^Condition presets \(/));
    });

    it("warns only on an unused hidden row, and counts it", () => {
      expect(
        screen.getByTestId("condition-presets-row-gate")
      ).toHaveTextContent("Unused");
      expect(
        screen.getByTestId("condition-presets-gate-warning")
      ).toHaveTextContent(UNUSED_HIDDEN_PRESET_MESSAGE);
      expect(screen.queryByTestId("condition-presets-kept-warning")).toBeNull();
      expect(screen.queryByTestId("condition-presets-open-warning")).toBeNull();
      expect(
        screen.queryByTestId("condition-presets-committed-warning")
      ).toBeNull();
      expect(
        screen.getByTestId("unused-presets-warning-count")
      ).toHaveTextContent("1 warning");
    });

    it("toggles mcp on a workflow row and leaves a built-in preview read-only", () => {
      open("open");
      fireEvent.click(
        screen.getByLabelText("Available to agents (MCP) for open")
      );
      expect(
        (updates().pop()?.conditions as Record<string, ConditionPreset>).open
      ).toEqual({ ...script(), mcp: false });

      open("committed");
      expect(
        screen.getByLabelText("Available to agents (MCP) for committed")
      ).toBeDisabled();
    });

    it("Remove unused removes only the warned rows in one update", () => {
      fireEvent.click(screen.getByRole("button", { name: "Remove unused" }));
      expect(updates()).toHaveLength(1);
      expect(Object.keys(updates()[0].conditions as object)).toEqual([
        "kept",
        "open",
      ]);
    });
  });

  it("shows no warning, count or Remove unused when every preset is fine", () => {
    useSettingsStore.getState().setWorkflowProperties({
      conditions: { open: script() },
      worktreePresets: { open: { mode: "managed" } },
    });
    render(<WorkflowPropertiesPanel />);
    expect(screen.queryByTestId("unused-presets-warning-count")).toBeNull();
    expect(screen.queryByRole("button", { name: "Remove unused" })).toBeNull();
  });

  it("keeps a hidden condition used only by a workflow step preset", () => {
    useSettingsStore.getState().setWorkflowProperties({
      conditions: { committed: script({ mcp: false }) },
      stepPresets: {
        fix: { step: { prompt: "Fix", endCondition: { use: "committed" } } },
      },
    });
    render(<WorkflowPropertiesPanel />);
    fireEvent.click(toggle(/^Condition presets \(/));

    expect(
      screen.queryByTestId("condition-presets-committed-warning")
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Remove unused" })).toBeNull();
  });
});
