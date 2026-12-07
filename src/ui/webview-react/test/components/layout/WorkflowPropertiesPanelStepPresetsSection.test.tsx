import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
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
  EDITOR_TARGET_KINDS,
  MESSAGE_TYPES,
  SETTING_PATHS,
  SETTING_SCOPES,
} from "@root/types/DashboardConstants";
import { CTRLYOKE_SETTINGS_DEFAULTS } from "@root/types/CtrlYokeSettings";
import type { StepPreset } from "@root/types/CtrlYokeTypes";
import type { InlineProjectionViewFrame } from "@root/types/WebviewMessageTypes";

const postMessage = vi.fn();

const PRESETS: Record<string, StepPreset> = {
  "fix-it": { description: "Fix it", step: { prompt: "Fix the build." } },
  "run-ci": { step: { type: "script", script: "npm test" } },
};

function sectionToggle(): HTMLElement {
  return screen.getByRole("button", { name: /^Step presets \(/ });
}

function posted(): Array<Record<string, unknown>> {
  return postMessage.mock.calls
    .map(([message]) => message as Record<string, unknown>)
    .filter(
      (message) => message.type === MESSAGE_TYPES.SET_WORKFLOW_STEP_PRESET
    );
}

describe("WorkflowPropertiesPanel step presets section", () => {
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
    useSettingsStore.getState().setWorkflowProperties({ stepPresets: PRESETS });
  });

  afterEach(cleanup);

  it("renders a collapsed section with the preset count", () => {
    render(<WorkflowPropertiesPanel />);
    expect(sectionToggle()).toHaveTextContent("Step presets (2)");
    expect(sectionToggle()).toHaveAttribute("aria-expanded", "false");
  });

  it("lists the workflow's own presets with no include checkboxes or create form", () => {
    render(<WorkflowPropertiesPanel />);
    fireEvent.click(sectionToggle());
    expect(screen.getByTestId("workflow-step-presets-row-fix-it")).toBeTruthy();
    expect(screen.getByTestId("workflow-step-presets-row-run-ci")).toBeTruthy();
    expect(screen.queryByLabelText(/Include .* in this workflow/)).toBeNull();
    expect(screen.queryByLabelText("New preset name")).toBeNull();
    expect(screen.queryByRole("button", { name: "Add preset" })).toBeNull();
  });

  it("deletes a preset through the workflow-map message", () => {
    render(<WorkflowPropertiesPanel />);
    fireEvent.click(sectionToggle());
    fireEvent.click(
      screen.getByRole("button", { name: "Delete preset fix-it" })
    );
    expect(posted()).toEqual([
      expect.objectContaining({
        name: "fix-it",
        preset: null,
        expectExisting: true,
      }),
    ]);
  });

  it("saves a description edit as one existing-entry write", () => {
    render(<WorkflowPropertiesPanel />);
    fireEvent.click(sectionToggle());
    fireEvent.click(screen.getByRole("button", { name: "fix-it preset" }));
    const input = screen.getByLabelText("Description", {
      selector: "#workflow-step-presets-fix-it-description",
    });
    fireEvent.change(input, { target: { value: "Fix everything" } });
    fireEvent.blur(input);
    expect(posted()).toEqual([
      expect.objectContaining({
        name: "fix-it",
        expectExisting: true,
        preset: { ...PRESETS["fix-it"], description: "Fix everything" },
      }),
    ]);
  });

  it("warns on a hidden step preset and Remove unused deletes only those", () => {
    useSettingsStore.getState().setWorkflowProperties({
      stepPresets: {
        ...PRESETS,
        quiet: { mcp: false, step: { prompt: "Shh." } },
      },
    });
    render(<WorkflowPropertiesPanel />);
    fireEvent.click(sectionToggle());
    expect(
      screen.getByTestId("workflow-step-presets-quiet-warning")
    ).toHaveTextContent("Nothing uses this preset");
    expect(
      screen.queryByTestId("workflow-step-presets-fix-it-warning")
    ).toBeNull();
    expect(
      screen.getByTestId("unused-presets-warning-count")
    ).toHaveTextContent("1 warning");
    fireEvent.click(screen.getByRole("button", { name: "Remove unused" }));
    expect(posted()).toEqual([
      expect.objectContaining({
        name: "quiet",
        preset: null,
        expectExisting: true,
      }),
    ]);
  });

  it("toggles the MCP flag", () => {
    render(<WorkflowPropertiesPanel />);
    fireEvent.click(sectionToggle());
    fireEvent.click(screen.getByRole("button", { name: "fix-it preset" }));
    fireEvent.click(
      screen.getByLabelText("Available to agents (MCP) for fix-it")
    );
    expect(posted()).toEqual([
      expect.objectContaining({
        name: "fix-it",
        preset: { ...PRESETS["fix-it"], mcp: false },
      }),
    ]);
  });

  it("renames in one atomic write", () => {
    render(<WorkflowPropertiesPanel />);
    fireEvent.click(sectionToggle());
    fireEvent.click(screen.getByRole("button", { name: "fix-it preset" }));
    const input = document.getElementById(
      "workflow-step-presets-fix-it-name"
    ) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "repair" } });
    fireEvent.blur(input);
    expect(posted()).toEqual([
      expect.objectContaining({
        name: "repair",
        preset: PRESETS["fix-it"],
        expectExisting: false,
        renameFrom: "fix-it",
      }),
    ]);
  });

  it("allows a workflow preset to shadow a built-in name", () => {
    render(<WorkflowPropertiesPanel />);
    fireEvent.click(sectionToggle());
    fireEvent.click(screen.getByRole("button", { name: "fix-it preset" }));
    const input = document.getElementById(
      "workflow-step-presets-fix-it-name"
    ) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "fix-tests" } });
    fireEvent.blur(input);
    expect(posted()[0]).toMatchObject({ name: "fix-tests" });
  });

  it("Edit step opens the preset in the editor with the workflow source", () => {
    render(<WorkflowPropertiesPanel />);
    fireEvent.click(sectionToggle());
    fireEvent.click(screen.getByRole("button", { name: "run-ci preset" }));
    fireEvent.click(screen.getByRole("button", { name: "Edit step" }));
    expect(useEditorStore.getState().selectionTarget).toEqual({
      kind: EDITOR_TARGET_KINDS.PRESET,
      source: "workflow",
      name: "run-ci",
    });
  });

  describe("Save to library", () => {
    const full = {
      settings: CTRLYOKE_SETTINGS_DEFAULTS,
      sources: {},
      isMultiRoot: false,
      stepPresetsByScope: { user: {}, workspace: {} },
    } as unknown as NonNullable<
      ReturnType<typeof useSettingsStore.getState>["fullGlobalSettings"]
    >;

    it("writes one library entry after a fresh settings load", () => {
      useSettingsStore.setState({
        fullGlobalSettings: full,
        globalSettingsReadOnly: false,
      });
      render(<WorkflowPropertiesPanel />);
      fireEvent.click(sectionToggle());
      fireEvent.click(
        screen.getAllByRole("button", { name: "Save to library" })[0]
      );
      act(() => useSettingsStore.setState({ fullGlobalSettings: { ...full } }));
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      expect(postMessage).toHaveBeenCalledWith({
        type: MESSAGE_TYPES.UPDATE_GLOBAL_SETTING,
        path: `${SETTING_PATHS.STEP_PRESETS}.fix-it`,
        scope: SETTING_SCOPES.USER,
        value: PRESETS["fix-it"],
      });
    });

    it("offers no Save to library for a built-in name", () => {
      useSettingsStore.getState().setWorkflowProperties({
        stepPresets: { "fix-tests": PRESETS["fix-it"] },
      });
      render(<WorkflowPropertiesPanel />);
      fireEvent.click(sectionToggle());
      expect(
        screen.queryByRole("button", { name: "Save to library" })
      ).toBeNull();
    });
  });

  describe("inline projection", () => {
    const open = (singleStep?: true) => {
      const frame: InlineProjectionViewFrame = {
        depth: 1,
        address: null,
        committed: true,
        label: "Step 2",
        summary: "Step 2",
        ...(singleStep ? { singleStep } : {}),
      };
      useUiStore.setState({ inlineFrames: [frame] });
    };

    it("shows the section for a multi-step inline definition", () => {
      open();
      render(<WorkflowPropertiesPanel />);
      expect(sectionToggle()).toHaveTextContent("Step presets (2)");
    });

    it("hides it for a single-step inline root", () => {
      open(true);
      render(<WorkflowPropertiesPanel />);
      expect(
        screen.queryByRole("button", { name: /^Step presets \(/ })
      ).toBeNull();
    });
  });
});
