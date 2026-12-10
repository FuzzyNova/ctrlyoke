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
  StepPreset,
  WorktreePreset,
} from "@root/types/CtrlYokeTypes";
import type { InlineProjectionViewFrame } from "@root/types/WebviewMessageTypes";

vi.mock("@components/shared/ScriptConditionEditor", () => ({
  ScriptConditionEditor: () => <div data-testid="script-editor" />,
}));

const postMessage = vi.fn();

const hiddenCondition: ConditionPreset = {
  usedAs: CONDITION_PRESET_USED_AS.ANY,
  script: "npm test",
  mcp: false,
};

function updates(): Array<Record<string, unknown>> {
  return postMessage.mock.calls
    .map(([message]) => message as Record<string, unknown>)
    .filter(
      (message) => message.type === MESSAGE_TYPES.UPDATE_WORKFLOW_PROPERTIES
    )
    .map((message) => message.properties as Record<string, unknown>);
}

function setGlobal(patch: Record<string, unknown>): void {
  useSettingsStore.setState({
    globalSettings: { ...useSettingsStore.getState().globalSettings, ...patch },
  });
}

const toggle = (name: RegExp) => screen.getByRole("button", { name });

describe("WorkflowPropertiesPanel library copies, MCP summary and inline roots", () => {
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

  it("confirms a linked preset rename and sends renameFrom", () => {
    const preset: StepPreset = { step: { prompt: "Review" } };
    useSettingsStore
      .getState()
      .updateWorkflowProperty("stepPresets", { mine: preset });
    useWorkflowStore.setState({
      steps: [
        {
          name: "Review changes",
          prompt: "Review",
          presetLink: { preset: "mine", fingerprint: "test" },
        },
      ],
    });
    render(<WorkflowPropertiesPanel />);
    fireEvent.click(toggle(/^Step presets \(/));
    fireEvent.click(screen.getByRole("button", { name: "mine preset" }));
    const input = screen.getByLabelText("Name");
    fireEvent.change(input, { target: { value: "renamed" } });
    fireEvent.blur(input);
    // Anchored on the confirmation text: the built-in `review-changes`
    // preset's description also contains "Review changes".
    expect(
      screen.getByText(/Linked steps using 'mine':\s*Review changes\./)
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: MESSAGE_TYPES.SET_WORKFLOW_STEP_PRESET,
        name: "renamed",
        preset,
        renameFrom: "mine",
      })
    );
  });

  it("confirms unchecking a referenced library step preset with detach wording and linked step labels", () => {
    const preset: StepPreset = { step: { prompt: "Review" } };
    setGlobal({ stepPresets: { lib: preset } });
    useSettingsStore
      .getState()
      .updateWorkflowProperty("stepPresets", { lib: preset });
    useWorkflowStore.setState({
      steps: [
        {
          name: "Review changes",
          prompt: "Review",
          presetLink: { preset: "lib", fingerprint: "test" },
        },
      ],
      finalStep: {
        prompt: "Review",
        presetLink: { preset: "lib", fingerprint: "test" },
      },
    });
    render(<WorkflowPropertiesPanel />);
    postMessage.mockClear();
    fireEvent.click(toggle(/^Step presets \(/));
    fireEvent.click(screen.getByLabelText("Include lib in this workflow"));
    expect(
      screen.getByText(
        /2 references use 'lib'\. Linked steps: Review changes, Final Step\. Removing it detaches those steps\./
      )
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(postMessage).not.toHaveBeenCalled();

    fireEvent.click(screen.getByLabelText("Include lib in this workflow"));
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: MESSAGE_TYPES.SET_WORKFLOW_STEP_PRESET,
        presets: {},
      })
    );
  });

  it("keeps unresolved-reference wording when unchecking a referenced condition preset", () => {
    setGlobal({ conditionPresets: { quiet: hiddenCondition } });
    useSettingsStore.getState().setWorkflowProperties({
      conditions: { quiet: hiddenCondition },
      endCondition: { use: "quiet" },
    });
    render(<WorkflowPropertiesPanel />);
    fireEvent.click(toggle(/^Condition presets \(/));
    fireEvent.click(screen.getByLabelText("Include quiet in this workflow"));
    expect(
      screen.getByText(
        /1 reference uses 'quiet'\. Removing it leaves those references unresolved\./
      )
    ).toBeInTheDocument();
  });

  describe("checking a library row keeps mcp: false", () => {
    it("for a condition preset", () => {
      setGlobal({ conditionPresets: { quiet: hiddenCondition } });
      render(<WorkflowPropertiesPanel />);
      fireEvent.click(toggle(/^Condition presets \(/));
      fireEvent.click(screen.getByLabelText("Include quiet in this workflow"));
      expect(updates()).toEqual([{ conditions: { quiet: hiddenCondition } }]);
    });

    it("for a worktree preset", () => {
      const quiet: WorktreePreset = { mode: "managed", mcp: false };
      setGlobal({ worktreePresets: { quiet } });
      render(<WorkflowPropertiesPanel />);
      fireEvent.click(toggle(/^Worktree presets \(/));
      fireEvent.click(screen.getByLabelText("Include quiet in this workflow"));
      expect(updates()).toEqual([{ worktreePresets: { quiet } }]);
    });

    it("for a step preset", () => {
      const quiet: StepPreset = { mcp: false, step: { prompt: "Shh." } };
      setGlobal({ stepPresets: { quiet } });
      render(<WorkflowPropertiesPanel />);
      fireEvent.click(toggle(/^Step presets \(/));
      fireEvent.click(screen.getByLabelText("Include quiet in this workflow"));
      const sent = postMessage.mock.calls
        .map(([message]) => message as Record<string, unknown>)
        .filter(
          (message) => message.type === MESSAGE_TYPES.SET_WORKFLOW_STEP_PRESET
        );
      expect(sent).toEqual([expect.objectContaining({ presets: { quiet } })]);
    });
  });

  describe("condition use counts keep a hidden preset from being warned", () => {
    const warned = () => screen.queryByTestId("condition-presets-gate-warning");

    const renderWith = (properties: Record<string, unknown>) => {
      useSettingsStore.getState().setWorkflowProperties({
        conditions: { gate: hiddenCondition },
        ...properties,
      });
      render(<WorkflowPropertiesPanel />);
      fireEvent.click(toggle(/^Condition presets \(/));
    };

    it("warns when nothing refers to it", () => {
      renderWith({});
      expect(warned()).not.toBeNull();
    });

    it("counts a workflow-level endCondition", () => {
      renderWith({ endCondition: { use: "gate" } });
      expect(warned()).toBeNull();
    });

    it("counts a workflow-level preCondition", () => {
      renderWith({ preCondition: { use: "gate" } });
      expect(warned()).toBeNull();
    });

    it("counts a finalStep reference", () => {
      useWorkflowStore.setState({
        finalStep: { prompt: "Wrap up", endCondition: { use: "gate" } },
      });
      renderWith({});
      expect(warned()).toBeNull();
    });
  });

  describe("MCP page summary", () => {
    const withPresets = (mcpServers: unknown[]) => {
      useUiStore.setState({
        workflowPropertiesActivePage: DRAWER_PAGES.MCP,
      });
      useSettingsStore.getState().setWorkflowProperties({
        mcpServers: mcpServers as never,
        stepPresets: {
          a: { step: { prompt: "A" } },
          b: { mcp: false, step: { prompt: "B" } },
        },
        conditions: {
          c: hiddenCondition,
          d: { ...hiddenCondition, mcp: true },
        },
        worktreePresets: { w: { mode: "managed" } },
      });
    };

    it("counts the workflow's own presets minus mcp: false", () => {
      withPresets(["ctrlyoke"]);
      render(<WorkflowPropertiesPanel />);
      const summary = screen.getByTestId("mcp-preset-summary");
      expect(summary).toHaveTextContent(
        "Agents can use this workflow's 1 step, 1 condition, and 1 worktree preset."
      );
      expect(summary).not.toHaveTextContent("Turn on ctrlyoke");
    });

    it("asks to turn on ctrlyoke when the server is not attached", () => {
      withPresets([]);
      render(<WorkflowPropertiesPanel />);
      expect(screen.getByTestId("mcp-preset-summary")).toHaveTextContent(
        "Turn on ctrlyoke to let agents use"
      );
    });

    it("recognises the object form of the ctrlyoke entry", () => {
      withPresets([{ id: "ctrlyoke", deniedTools: [] }]);
      render(<WorkflowPropertiesPanel />);
      expect(screen.getByTestId("mcp-preset-summary")).not.toHaveTextContent(
        "Turn on ctrlyoke"
      );
    });

    it("links to the Definitions page", () => {
      withPresets(["ctrlyoke"]);
      render(<WorkflowPropertiesPanel />);
      fireEvent.click(screen.getByRole("button", { name: "Manage presets" }));
      expect(useUiStore.getState().workflowPropertiesActivePage).toBe(
        DRAWER_PAGES.DEFINITIONS
      );
    });
  });

  it("a single-step inline root shows all three preset sections", () => {
    const frame: InlineProjectionViewFrame = {
      depth: 1,
      address: null,
      committed: true,
      label: "Step 2",
      summary: "Step 2",
      singleStep: true,
    };
    useUiStore.setState({ inlineFrames: [frame] });
    render(<WorkflowPropertiesPanel />);
    expect(toggle(/^Condition presets \(/)).toBeTruthy();
    expect(toggle(/^Worktree presets \(/)).toBeTruthy();
    expect(toggle(/^Step presets \(/)).toBeTruthy();
  });
});
