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

/** The `presets` maps posted, one per write (the section replaces the whole map). */
function postedMaps(): Array<Record<string, StepPreset>> {
  return posted().map(
    (message) => message.presets as Record<string, StepPreset>
  );
}

function setLibrary(stepPresets: Record<string, StepPreset>): void {
  useSettingsStore.setState({
    globalSettings: {
      ...useSettingsStore.getState().globalSettings,
      stepPresets,
    },
  });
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

  it("lists built-in, library and workflow rows, with include boxes on the first two", () => {
    setLibrary({ "from-lib": { step: { prompt: "Lib." } } });
    render(<WorkflowPropertiesPanel />);
    fireEvent.click(sectionToggle());
    for (const name of ["fix-tests", "from-lib", "fix-it", "run-ci"]) {
      expect(
        screen.getByTestId(`workflow-step-presets-row-${name}`)
      ).toBeTruthy();
    }
    expect(
      screen.getByLabelText("Include fix-tests in this workflow")
    ).not.toBeChecked();
    expect(
      screen.getByLabelText("Include from-lib in this workflow")
    ).not.toBeChecked();
    expect(
      screen.queryByLabelText("Include fix-it in this workflow")
    ).toBeNull();
    expect(screen.queryByLabelText("New preset name")).toBeNull();
    // The count is the size of the workflow's map, not the row count.
    expect(sectionToggle()).toHaveTextContent("Step presets (2)");
  });

  it("checking a built-in row copies it in with one message, unchecking removes it", () => {
    const { rerender } = render(<WorkflowPropertiesPanel />);
    fireEvent.click(sectionToggle());
    fireEvent.click(
      screen.getByLabelText("Include fix-tests in this workflow")
    );
    expect(posted()).toHaveLength(1);
    expect(Object.keys(postedMaps()[0])).toEqual([
      "fix-it",
      "run-ci",
      "fix-tests",
    ]);
    expect(postedMaps()[0]["fix-tests"].step).toMatchObject({
      name: "Fix tests",
    });

    // The host's push after the first write: the map it was sent.
    const written = postedMaps()[0];
    postMessage.mockClear();
    act(() =>
      useSettingsStore
        .getState()
        .setWorkflowProperties({ stepPresets: written })
    );
    rerender(<WorkflowPropertiesPanel />);
    fireEvent.click(
      screen.getByLabelText("Include fix-tests in this workflow")
    );
    expect(posted()).toHaveLength(1);
    expect(postedMaps()[0]).toEqual(PRESETS);
  });

  it("checking a library row keeps its mcp: false and then warns", () => {
    setLibrary({ quiet: { mcp: false, step: { prompt: "Shh." } } });
    render(<WorkflowPropertiesPanel />);
    fireEvent.click(sectionToggle());
    expect(screen.getByText("Hidden from agents")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Include quiet in this workflow"));
    expect(postedMaps()).toEqual([
      { ...PRESETS, quiet: { mcp: false, step: { prompt: "Shh." } } },
    ]);
    act(() =>
      useSettingsStore.getState().setWorkflowProperties({
        stepPresets: postedMaps()[0],
      })
    );
    expect(
      screen.getByTestId("workflow-step-presets-quiet-warning")
    ).toHaveTextContent("Nothing uses this preset");
  });

  it("shows built-in and library previews read-only", () => {
    setLibrary({ "from-lib": { step: { prompt: "Lib." } } });
    render(<WorkflowPropertiesPanel />);
    fireEvent.click(sectionToggle());
    expect(
      screen.getByTestId("workflow-step-presets-row-fix-it")
    ).toHaveTextContent("Unused");
    expect(
      screen.getByTestId("workflow-step-presets-row-from-lib")
    ).not.toHaveTextContent("Unused");
    fireEvent.click(screen.getByRole("button", { name: "from-lib preset" }));
    expect(
      screen.queryByRole("button", { name: "Delete preset from-lib" })
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit step" })).toBeNull();
    expect(
      screen.getByLabelText("Available to agents (MCP) for from-lib")
    ).toBeDisabled();
    expect(
      screen.queryByRole("button", { name: "Delete preset fix-tests" })
    ).toBeNull();
  });

  it("deletes a preset with one whole-map message", () => {
    render(<WorkflowPropertiesPanel />);
    fireEvent.click(sectionToggle());
    fireEvent.click(
      screen.getByRole("button", { name: "Delete preset fix-it" })
    );
    expect(posted()).toHaveLength(1);
    expect(postedMaps()).toEqual([{ "run-ci": PRESETS["run-ci"] }]);
  });

  it("confirms removing a referenced preset and retains its count after removal", () => {
    const preset = { mcp: false, step: { prompt: "Fix." } };
    setLibrary({ "fix-tests": preset });
    useSettingsStore
      .getState()
      .setWorkflowProperties({ stepPresets: { "fix-tests": preset } });
    useWorkflowStore.setState({
      steps: [
        {
          type: "prompt",
          prompt: "Fix.",
          status: "pending",
          presetLink: { preset: "fix-tests", fingerprint: "f" },
        },
      ] as never,
    });
    render(<WorkflowPropertiesPanel />);
    fireEvent.click(sectionToggle());
    expect(
      screen.queryByTestId("workflow-step-presets-fix-tests-warning")
    ).toBeNull();
    fireEvent.click(
      screen.getByLabelText("Include fix-tests in this workflow")
    );
    expect(screen.getByText(/1 reference uses 'fix-tests'/)).toBeTruthy();
    expect(posted()).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(postedMaps()).toEqual([{}]);
    act(() =>
      useSettingsStore.getState().setWorkflowProperties({ stepPresets: {} })
    );
    expect(
      screen.getByTestId("workflow-step-presets-row-fix-tests")
    ).toHaveTextContent("1 use");
  });

  it("removes an unreferenced included preset without confirming", () => {
    const preset = { step: { prompt: "Fix." } };
    useSettingsStore
      .getState()
      .setWorkflowProperties({ stepPresets: { "fix-tests": preset } });
    render(<WorkflowPropertiesPanel />);
    fireEvent.click(sectionToggle());
    fireEvent.click(
      screen.getByLabelText("Include fix-tests in this workflow")
    );
    expect(screen.queryByText(/Remove preset from workflow/)).toBeNull();
    expect(postedMaps()).toEqual([{}]);
  });

  it("saves a description edit as one whole-map write", () => {
    render(<WorkflowPropertiesPanel />);
    fireEvent.click(sectionToggle());
    fireEvent.click(screen.getByRole("button", { name: "fix-it preset" }));
    const input = screen.getByLabelText("Description", {
      selector: "#workflow-step-presets-fix-it-description",
    });
    fireEvent.change(input, { target: { value: "Fix everything" } });
    fireEvent.blur(input);
    expect(postedMaps()).toEqual([
      {
        ...PRESETS,
        "fix-it": { ...PRESETS["fix-it"], description: "Fix everything" },
      },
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
    expect(posted()).toHaveLength(1);
    expect(postedMaps()).toEqual([PRESETS]);
  });

  it("the MCP checkbox writes mcp: false on uncheck and removes the key on check", () => {
    const { rerender } = render(<WorkflowPropertiesPanel />);
    fireEvent.click(sectionToggle());
    fireEvent.click(screen.getByRole("button", { name: "fix-it preset" }));
    fireEvent.click(
      screen.getByLabelText("Available to agents (MCP) for fix-it")
    );
    expect(postedMaps()).toEqual([
      { ...PRESETS, "fix-it": { ...PRESETS["fix-it"], mcp: false } },
    ]);

    const written = postedMaps()[0];
    postMessage.mockClear();
    act(() =>
      useSettingsStore
        .getState()
        .setWorkflowProperties({ stepPresets: written })
    );
    rerender(<WorkflowPropertiesPanel />);
    fireEvent.click(
      screen.getByLabelText("Available to agents (MCP) for fix-it")
    );
    expect(postedMaps()).toEqual([PRESETS]);
    expect(postedMaps()[0]["fix-it"]).not.toHaveProperty("mcp");
  });

  it("renames in one retargeting write that keeps the slot", () => {
    render(<WorkflowPropertiesPanel />);
    fireEvent.click(sectionToggle());
    fireEvent.click(screen.getByRole("button", { name: "fix-it preset" }));
    const input = document.getElementById(
      "workflow-step-presets-fix-it-name"
    ) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "repair" } });
    fireEvent.blur(input);
    expect(posted()).toHaveLength(1);
    expect(posted()[0]).toMatchObject({
      name: "repair",
      preset: PRESETS["fix-it"],
      renameFrom: "fix-it",
    });
    expect(
      Object.keys(useSettingsStore.getState().workflowProperties.stepPresets!)
    ).toEqual(["repair", "run-ci"]);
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

    it("does not count a linked single-step root against its own map", () => {
      open(true);
      useWorkflowStore.setState({
        steps: [
          {
            type: "prompt",
            prompt: "Fix.",
            status: "pending",
            presetLink: { preset: "fix-it", fingerprint: "f" },
          },
        ] as never,
      });
      render(<WorkflowPropertiesPanel />);
      fireEvent.click(sectionToggle());
      expect(
        screen.getByTestId("workflow-step-presets-row-fix-it")
      ).not.toHaveTextContent("1 use");
    });

    it("shows the section for a multi-step inline definition", () => {
      open();
      render(<WorkflowPropertiesPanel />);
      expect(sectionToggle()).toHaveTextContent("Step presets (2)");
    });

    it("shows it for a single-step inline root and writes its own map", () => {
      open(true);
      render(<WorkflowPropertiesPanel />);
      expect(sectionToggle()).toHaveTextContent("Step presets (2)");
      fireEvent.click(sectionToggle());
      fireEvent.click(
        screen.getByRole("button", { name: "Delete preset fix-it" })
      );
      expect(postedMaps()).toEqual([{ "run-ci": PRESETS["run-ci"] }]);
    });
  });
});
