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

const libraryCondition: ConditionPreset = {
  usedAs: CONDITION_PRESET_USED_AS.ANY,
  script: "npm test",
  mcp: false,
};
const libraryWorktree: WorktreePreset = {
  mode: "named",
  branch: "lib/lane",
  mcp: false,
};

// `resetSettings` leaves the global settings alone, so each test restores them.
let baselineGlobalSettings: ReturnType<
  typeof useSettingsStore.getState
>["globalSettings"];

function sent(type: string): Array<Record<string, unknown>> {
  return postMessage.mock.calls
    .map(([message]) => message as Record<string, unknown>)
    .filter((message) => message.type === type);
}

function propertyUpdates(): Array<Record<string, unknown>> {
  return sent(MESSAGE_TYPES.UPDATE_WORKFLOW_PROPERTIES).map(
    (message) => message.properties as Record<string, unknown>
  );
}

function setGlobal(patch: Record<string, unknown>): void {
  useSettingsStore.setState({
    globalSettings: { ...useSettingsStore.getState().globalSettings, ...patch },
  });
}

function choose(selectName: RegExp, optionName: RegExp): void {
  fireEvent.click(screen.getByRole("button", { name: selectName }));
  fireEvent.click(screen.getByRole("button", { name: optionName }));
}

describe("WorkflowPropertiesPanel preset pickers", () => {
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
    baselineGlobalSettings ??= useSettingsStore.getState().globalSettings;
    useSettingsStore.setState({
      fullGlobalSettings: undefined,
      globalSettings: baselineGlobalSettings,
    });
    useUiStore.getState().resetUi();
    useUiStore.setState({
      settingsCollapsed: false,
      workflowPropertiesActivePage: DRAWER_PAGES.VALIDATION,
    });
    useSecretRegistryStore.getState().resetSecretRegistry();
    postMessage.mockClear();
    (
      window.vscodeApi as unknown as { postMessage: typeof postMessage }
    ).postMessage = postMessage;
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  describe("conditions copy at pick", () => {
    it("sends one update with the reference and the copied library preset, mcp kept", () => {
      setGlobal({ conditionPresets: { quiet: libraryCondition } });
      render(<WorkflowPropertiesPanel />);
      choose(/^End Condition/, /^quiet/);
      expect(propertyUpdates()).toEqual([
        {
          endCondition: { use: "quiet" },
          conditions: { quiet: libraryCondition },
        },
      ]);
    });

    it("copies a built-in preset", () => {
      render(<WorkflowPropertiesPanel />);
      choose(/^End Condition/, /^committed/);
      const [update] = propertyUpdates();
      expect(update?.endCondition).toEqual({ use: "committed" });
      expect(Object.keys(update?.conditions as object)).toEqual(["committed"]);
    });

    it("copies for the pre-condition too, next to the workflow's own presets", () => {
      setGlobal({ conditionPresets: { quiet: libraryCondition } });
      const own: ConditionPreset = {
        usedAs: CONDITION_PRESET_USED_AS.ANY,
        script: "own",
      };
      useSettingsStore.getState().setWorkflowProperties({
        conditions: { own },
      });
      render(<WorkflowPropertiesPanel />);
      choose(/^Pre-Condition/, /^quiet/);
      expect(propertyUpdates()).toEqual([
        {
          preCondition: { use: "quiet" },
          conditions: { own, quiet: libraryCondition },
        },
      ]);
    });

    it("writes only the reference for a preset the workflow already defines", () => {
      setGlobal({
        conditionPresets: {
          own: { ...libraryCondition, script: "from the library" },
        },
      });
      useSettingsStore.getState().setWorkflowProperties({
        conditions: { own: { ...libraryCondition, script: "mine" } },
      });
      render(<WorkflowPropertiesPanel />);
      choose(/^End Condition/, /^own/);
      expect(propertyUpdates()).toEqual([]);
      const single = sent(MESSAGE_TYPES.UPDATE_WORKFLOW_PROPERTY);
      expect(single).toEqual([
        expect.objectContaining({
          property: "endCondition",
          value: { use: "own" },
        }),
      ]);
    });
  });

  describe("Manage presets…", () => {
    // The empty state (and its Manage presets… entry) is covered by
    // ConditionSourceSelect.test.tsx: at the panel, built-in presets fit both
    // the pre-condition and the end condition, so it never appears here.
    it("offers the built-in pre-condition presets with an empty library", () => {
      setGlobal({ conditionPresets: {} });
      render(<WorkflowPropertiesPanel />);
      fireEvent.click(screen.getByRole("button", { name: /^Pre-Condition/ }));
      expect(
        screen.queryByText("No condition preset can be used as a pre-condition")
      ).toBeNull();
      expect(
        screen.getByRole("button", { name: /^clean-tree/ })
      ).toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: /Manage presets…/ })
      ).toBeNull();
      expect(propertyUpdates()).toEqual([]);
    });
  });

  describe("worktree copy at pick", () => {
    beforeEach(() => {
      useUiStore.setState({
        workflowPropertiesActivePage: DRAWER_PAGES.HARNESS,
      });
    });
    const worktreeSelect = /^Worktree, property worktree/;

    it("sends one update with the reference and the copied library preset, mcp kept", () => {
      setGlobal({ worktreePresets: { quietLane: libraryWorktree } });
      render(<WorkflowPropertiesPanel />);
      fireEvent.click(screen.getByRole("button", { name: worktreeSelect }));
      expect(
        screen.getByRole("button", { name: /^quietLane/ })
      ).toHaveTextContent("From your library");
      fireEvent.click(screen.getByRole("button", { name: /^quietLane/ }));
      expect(propertyUpdates()).toEqual([
        {
          worktree: { use: "quietLane" },
          worktreePresets: { quietLane: libraryWorktree },
        },
      ]);
    });

    it("lists built-ins and copies one", () => {
      render(<WorkflowPropertiesPanel />);
      choose(worktreeSelect, /^merge-back/);
      const [update] = propertyUpdates();
      expect(update?.worktree).toEqual({ use: "merge-back" });
      expect(Object.keys(update?.worktreePresets as object)).toEqual([
        "merge-back",
      ]);
    });

    it("lists library worktree presets for an inline projection root and sends a containing presets patch", () => {
      setGlobal({ worktreePresets: { quietLane: libraryWorktree } });
      const frame: InlineProjectionViewFrame = {
        depth: 1,
        address: null,
        committed: true,
        singleStep: true,
        label: "Step 2",
        summary: "Step 2",
      };
      useUiStore.setState({ inlineFrames: [frame] });
      useSettingsStore
        .getState()
        .setInheritedWorkflowProperties({}, { parent: { mode: "managed" } });
      render(<WorkflowPropertiesPanel />);
      fireEvent.click(screen.getByRole("button", { name: worktreeSelect }));
      expect(
        screen.getByRole("button", { name: /^parent/ })
      ).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: /^quietLane/ })
      ).toHaveTextContent("From your library");
      expect(
        screen.getByRole("button", { name: /^merge-back/ })
      ).toHaveTextContent("Built-in");
      fireEvent.click(screen.getByRole("button", { name: /^quietLane/ }));
      const messages = sent(MESSAGE_TYPES.UPDATE_WORKFLOW_PROPERTIES);
      expect(messages).toHaveLength(1);
      expect(messages[0]).toMatchObject({
        properties: { worktree: { use: "quietLane" } },
        worktreePresets: { quietLane: libraryWorktree },
      });
      // The copy belongs to the containing workflow, not the projection's own map.
      expect(
        (messages[0].properties as Record<string, unknown>).worktreePresets
      ).toBeUndefined();
    });

    it("offers no library worktree presets for a file child frame", () => {
      setGlobal({ worktreePresets: { quietLane: libraryWorktree } });
      const frame: InlineProjectionViewFrame = {
        depth: 1,
        address: null,
        committed: true,
        fileChild: true,
        label: "Step 2",
        summary: "Step 2",
      };
      useUiStore.setState({ inlineFrames: [frame] });
      useSettingsStore
        .getState()
        .setInheritedWorkflowProperties(
          {},
          { filePreset: { mode: "managed" } }
        );
      render(<WorkflowPropertiesPanel />);
      fireEvent.click(screen.getByRole("button", { name: worktreeSelect }));
      expect(
        screen.getByRole("button", { name: /^filePreset/ })
      ).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /^quietLane/ })).toBeNull();
      expect(screen.queryByRole("button", { name: /^merge-back/ })).toBeNull();
    });
  });

  describe("Reset all to defaults seeds step presets", () => {
    const libStep: StepPreset = { step: { prompt: "From the library." } };

    it("writes the seeded map in the same properties update as the rest", () => {
      setGlobal({
        stepPresets: { libStep },
        defaultStepPresets: ["fix-tests", "libStep"],
      });
      useSettingsStore.getState().setWorkflowProperties({
        stepPresets: { old: { step: { prompt: "Old." } } },
      });
      render(<WorkflowPropertiesPanel />);
      fireEvent.click(
        screen.getByRole("button", { name: "Reset all to defaults" })
      );
      // One write, so one undo entry; no separate step presets message.
      expect(sent(MESSAGE_TYPES.SET_WORKFLOW_STEP_PRESET)).toEqual([]);
      const updates = propertyUpdates();
      expect(updates).toHaveLength(1);
      const presets = updates[0]?.stepPresets as Record<string, StepPreset>;
      expect(Object.keys(presets)).toEqual(["fix-tests", "libStep"]);
      expect(presets.libStep).toEqual(libStep);
    });

    it("leaves step presets out of the update when the map is already as seeded", () => {
      render(<WorkflowPropertiesPanel />);
      fireEvent.click(
        screen.getByRole("button", { name: "Reset all to defaults" })
      );
      expect(sent(MESSAGE_TYPES.SET_WORKFLOW_STEP_PRESET)).toEqual([]);
      const [update] = propertyUpdates();
      expect(update).toBeDefined();
      expect(update).not.toHaveProperty("stepPresets");
    });

    it("clears the step presets key when nothing is seeded", () => {
      useSettingsStore.getState().setWorkflowProperties({
        stepPresets: { old: { step: { prompt: "Old." } } },
      });
      setGlobal({ defaultStepPresets: [] });
      render(<WorkflowPropertiesPanel />);
      fireEvent.click(
        screen.getByRole("button", { name: "Reset all to defaults" })
      );
      const [update] = propertyUpdates();
      expect(update).toHaveProperty("stepPresets", undefined);
      expect(sent(MESSAGE_TYPES.UPDATE_WORKFLOW_PROPERTIES)[0]).toMatchObject({
        clearedProperties: expect.arrayContaining(["stepPresets"]),
      });
    });

    it("leaves step presets alone in an inline projection", () => {
      const frame: InlineProjectionViewFrame = {
        depth: 1,
        address: null,
        committed: true,
        label: "Step 2",
        summary: "Step 2",
      };
      useUiStore.setState({ inlineFrames: [frame] });
      useSettingsStore.getState().setInheritedWorkflowProperties({});
      setGlobal({ defaultStepPresets: ["fix-tests"] });
      useSettingsStore.getState().setWorkflowProperties({
        stepPresets: { old: { step: { prompt: "Old." } } },
      });
      render(<WorkflowPropertiesPanel />);
      fireEvent.click(
        screen.getByRole("button", { name: "Reset all to defaults" })
      );
      expect(sent(MESSAGE_TYPES.SET_WORKFLOW_STEP_PRESET)).toEqual([]);
    });
  });

  describe("renaming a workflow step preset", () => {
    beforeEach(() => {
      useUiStore.setState({
        workflowPropertiesActivePage: DRAWER_PAGES.DEFINITIONS,
      });
      setGlobal({
        stepPresets: { libStep: { step: { prompt: "Library." } } },
      });
      useSettingsStore.getState().setWorkflowProperties({
        stepPresets: { mine: { step: { prompt: "Mine." } } },
      });
    });

    it.each(["fix-tests", "libStep"])(
      "is refused onto the built-in or library name %s",
      (taken) => {
        render(<WorkflowPropertiesPanel />);
        fireEvent.click(
          screen.getByRole("button", { name: /^Step presets \(/ })
        );
        fireEvent.click(screen.getByRole("button", { name: "mine preset" }));
        const input = document.getElementById(
          "workflow-step-presets-mine-name"
        ) as HTMLInputElement;
        fireEvent.change(input, { target: { value: taken } });
        fireEvent.blur(input);
        expect(
          screen.getByText(`A preset named '${taken}' already exists.`)
        ).toBeInTheDocument();
        expect(sent(MESSAGE_TYPES.SET_WORKFLOW_STEP_PRESET)).toEqual([]);
        expect(
          useSettingsStore.getState().workflowProperties.stepPresets
        ).toHaveProperty("mine");
      }
    );
  });
});
