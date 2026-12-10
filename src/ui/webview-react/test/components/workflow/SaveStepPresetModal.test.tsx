import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { SaveStepPresetModal } from "@components/workflow/SaveStepPresetModal";
import { useSaveStepPresetStore } from "@store/saveStepPresetStore";
import { useSettingsStore } from "@store/settingsStore";
import { useUiStore } from "@store/uiStore";
import { CTRLYOKE_SETTINGS_DEFAULTS } from "@root/types/CtrlYokeSettings";
import {
  MESSAGE_TYPES,
  SETTING_PATHS,
  SETTING_SCOPES,
  STEP_TYPES,
} from "@root/types/DashboardConstants";
import type {
  StepPreset,
  WorkflowStep as AuthoredStep,
} from "@root/types/CtrlYokeTypes";
import type { WorkflowStep } from "@store/workflowStore";

const { saveWorkflowStepPreset, recordStepPresetsForUndo } = vi.hoisted(() => ({
  saveWorkflowStepPreset: vi.fn(),
  recordStepPresetsForUndo: vi.fn(),
}));
vi.mock("@utils/workflowStepPresetMutation", () => ({
  saveWorkflowStepPreset,
  recordStepPresetsForUndo,
}));

type FullSettings = NonNullable<
  ReturnType<typeof useSettingsStore.getState>["fullGlobalSettings"]
>;

const mine: StepPreset = { step: { prompt: "Existing" } as AuthoredStep };

function fullSettings(overrides: Partial<FullSettings> = {}): FullSettings {
  return {
    settings: CTRLYOKE_SETTINGS_DEFAULTS,
    sources: {},
    isMultiRoot: false,
    stepPresetsByScope: {
      user: { userExisting: mine },
      workspace: { workspaceExisting: mine },
    },
    ...overrides,
  } as FullSettings;
}

let postMessage: ReturnType<typeof vi.fn>;

function openDialog(step: WorkflowStep, queueIndex?: number) {
  act(() => useSaveStepPresetStore.getState().open(step, queueIndex));
}

function typeName(value: string) {
  fireEvent.change(screen.getByLabelText("Name"), { target: { value } });
}

function chooseTarget(label: string) {
  fireEvent.click(screen.getByRole("radio", { name: new RegExp(label) }));
}

/** Resolve the fresh settings reload the dialog asks for on open. */
function deliverReload(settings: FullSettings = fullSettings()) {
  act(() => useSettingsStore.setState({ fullGlobalSettings: settings }));
}

beforeEach(() => {
  postMessage = vi.fn();
  (
    window.vscodeApi as unknown as { postMessage: typeof postMessage }
  ).postMessage = postMessage;
  saveWorkflowStepPreset.mockClear();
  useSettingsStore.getState().resetSettings();
  useUiStore.getState().resetUi();
  useUiStore.setState({ loadedWorkflows: [], activeWorkflowId: null });
  useSettingsStore.setState({
    fullGlobalSettings: fullSettings(),
    globalSettingsReadOnly: false,
  });
  useSaveStepPresetStore.getState().close();
});

afterEach(() => {
  cleanup();
  useSaveStepPresetStore.getState().close();
});

describe("SaveStepPresetModal", () => {
  it("renders nothing while closed and asks for fresh settings when opened", () => {
    render(<SaveStepPresetModal />);
    expect(screen.queryByRole("dialog")).toBeNull();
    openDialog({ prompt: "Run tests" });
    expect(screen.getByLabelText("Name")).toBeInTheDocument();
    expect(postMessage).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.GLOBAL_SETTINGS_LOAD_REQUEST,
    });
  });

  it("suggests a name from the step's own name", () => {
    render(<SaveStepPresetModal />);
    openDialog({ prompt: "x", name: "Fix the Tests!" });
    expect(screen.getByLabelText("Name")).toHaveValue("fix-the-tests");
  });

  it("validates the name with the preset name pattern", () => {
    render(<SaveStepPresetModal />);
    openDialog({ prompt: "x" });
    typeName("two words");
    expect(screen.getByText(/Start with a letter/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save preset" })).toBeDisabled();
    typeName("");
    expect(screen.getByText("Enter a name.")).toBeInTheDocument();
    typeName("good-name");
    expect(screen.getByRole("button", { name: "Save preset" })).toBeEnabled();
  });

  it("allows a built-in name for This workflow but refuses it for the libraries", () => {
    render(<SaveStepPresetModal />);
    openDialog({ prompt: "x" });
    typeName("fix-tests");
    expect(screen.getByRole("button", { name: "Save preset" })).toBeEnabled();
    // Saving to the workflow while a built-in has the name warns it hides it.
    expect(screen.getByRole("status")).toHaveTextContent(
      /hide the preset named 'fix-tests' in the built-ins/
    );

    deliverReload();
    chooseTarget("User library");
    expect(screen.getByText(/name of a built-in preset/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save preset" })).toBeDisabled();
    chooseTarget("Workspace library");
    expect(screen.getByText(/name of a built-in preset/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save preset" })).toBeDisabled();
  });

  it("warns, without blocking, when the name would be shadowed by another source", () => {
    useSettingsStore.setState({
      globalSettings: {
        ...useSettingsStore.getState().globalSettings,
        stepPresetLibrary: { user: {}, workspace: { shared: mine } },
      },
      workflowProperties: { stepPresets: {} },
    });
    render(<SaveStepPresetModal />);
    openDialog({ prompt: "x" });
    deliverReload();
    chooseTarget("User library");
    typeName("shared");
    expect(screen.getByRole("status")).toHaveTextContent(
      /workspace library already has a preset named 'shared' and takes precedence/i
    );
    expect(screen.getByRole("button", { name: "Save preset" })).toBeEnabled();
  });

  it("detects placeholders and declares only the checked ones", () => {
    render(<SaveStepPresetModal />);
    openDialog({
      prompt: "Merge {branch} into {target} and ignore {other}",
    });
    typeName("merge");
    fireEvent.click(screen.getByRole("checkbox", { name: "{branch}" }));
    fireEvent.change(screen.getByLabelText("Description for branch"), {
      target: { value: "Branch to merge" },
    });
    fireEvent.change(screen.getByLabelText("Default for branch"), {
      target: { value: "main" },
    });
    fireEvent.click(screen.getByRole("checkbox", { name: "{target}" }));
    fireEvent.click(screen.getByRole("button", { name: "Save preset" }));
    const preset = saveWorkflowStepPreset.mock.calls[0][1] as StepPreset;
    expect(preset.params).toEqual({
      branch: { description: "Branch to merge", default: "main" },
      target: {},
    });
    expect(preset.params).not.toHaveProperty("other");
    expect(preset.step).toMatchObject({
      prompt: "Merge {branch} into {target} and ignore {other}",
    });
  });

  it("writes mcp:false only when Available to agents is turned off", () => {
    render(<SaveStepPresetModal />);
    openDialog({ prompt: "x" });
    typeName("a");
    expect(
      screen.getByRole("checkbox", { name: "Available to agents (MCP)" })
    ).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "Save preset" }));
    expect(saveWorkflowStepPreset.mock.calls[0][1]).not.toHaveProperty("mcp");

    cleanup();
    saveWorkflowStepPreset.mockClear();
    render(<SaveStepPresetModal />);
    openDialog({ prompt: "x" });
    typeName("b");
    fireEvent.click(
      screen.getByRole("checkbox", { name: "Available to agents (MCP)" })
    );
    fireEvent.click(screen.getByRole("button", { name: "Save preset" }));
    expect(saveWorkflowStepPreset.mock.calls[0][1]).toMatchObject({
      mcp: false,
    });
  });

  it("sends This workflow saves through the host mutation and closes", () => {
    render(<SaveStepPresetModal />);
    openDialog({
      prompt: "Do it",
      name: "Do",
      description: undefined,
    } as never);
    typeName("do-it");
    fireEvent.change(screen.getByLabelText("Description"), {
      target: { value: "Does it" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save preset" }));
    expect(saveWorkflowStepPreset).toHaveBeenCalledWith(
      "do-it",
      expect.objectContaining({
        description: "Does it",
        step: expect.objectContaining({ prompt: "Do it", name: "Do" }),
      }),
      { expectExisting: false }
    );
    expect(useSaveStepPresetStore.getState().step).toBeNull();
    expect(postMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: MESSAGE_TYPES.UPDATE_GLOBAL_SETTING })
    );
  });

  it("strips runtime fields and carries the referenced condition presets", () => {
    useSettingsStore.setState({
      workflowProperties: {
        conditions: {
          tests: { script: "npm test" },
          unused: { script: "true" },
        },
      } as never,
    });
    render(<SaveStepPresetModal />);
    openDialog({
      prompt: "Fix",
      endCondition: { use: "tests" },
      _runtime: { stepId: "abc" },
    } as never);
    typeName("fix");
    fireEvent.click(screen.getByRole("button", { name: "Save preset" }));
    const preset = saveWorkflowStepPreset.mock.calls[0][1] as StepPreset;
    expect(preset.conditions).toEqual({ tests: { script: "npm test" } });
    expect(JSON.stringify(preset.step)).not.toContain("_runtime");
    expect(JSON.stringify(preset.step)).not.toContain("abc");
  });

  describe("library saves", () => {
    it.each([SETTING_SCOPES.USER, SETTING_SCOPES.WORKSPACE])(
      "wait for a fresh reload, then write one entry of the %s scope",
      (scope) => {
        render(<SaveStepPresetModal />);
        openDialog({ prompt: "Lib step" });
        typeName("lib");
        chooseTarget(
          scope === SETTING_SCOPES.USER ? "User library" : "Workspace library"
        );
        // The settings in the store predate the dialog: Save stays disabled.
        expect(
          screen.getByRole("button", { name: "Save preset" })
        ).toBeDisabled();
        postMessage.mockClear();

        deliverReload(
          fullSettings({
            stepPresetsByScope: {
              user: { userNew: mine },
              workspace: { workspaceNew: mine },
            },
          } as Partial<FullSettings>)
        );
        fireEvent.click(screen.getByRole("button", { name: "Save preset" }));

        expect(saveWorkflowStepPreset).not.toHaveBeenCalled();
        expect(postMessage).toHaveBeenCalledTimes(1);
        expect(postMessage).toHaveBeenCalledWith({
          type: MESSAGE_TYPES.UPDATE_GLOBAL_SETTING,
          path: `${SETTING_PATHS.STEP_PRESETS}.lib`,
          scope,
          value: expect.objectContaining({
            step: expect.objectContaining({ prompt: "Lib step" }),
          }),
        });
        expect(useSaveStepPresetStore.getState().step).toBeNull();
      }
    );

    it("disables the Workspace library when it shares the user layer", () => {
      render(<SaveStepPresetModal />);
      openDialog({ prompt: "x" });
      deliverReload(fullSettings({ workspaceLayerSharedWithUser: true }));
      expect(
        screen.getByRole("radio", { name: /Workspace library/ })
      ).toBeDisabled();
    });

    it("disables both libraries when settings are read-only", () => {
      useSettingsStore.setState({ globalSettingsReadOnly: true });
      render(<SaveStepPresetModal />);
      openDialog({ prompt: "x" });
      expect(
        screen.getByRole("radio", { name: /User library/ })
      ).toBeDisabled();
      expect(
        screen.getByRole("radio", { name: /Workspace library/ })
      ).toBeDisabled();
      expect(
        screen.getByRole("radio", { name: /This workflow/ })
      ).toBeEnabled();
    });
  });

  describe("replace confirmation", () => {
    it("asks before replacing a workflow preset and guards the write", () => {
      useSettingsStore.setState({
        workflowProperties: { stepPresets: { taken: mine } } as never,
      });
      render(<SaveStepPresetModal />);
      openDialog({ prompt: "New text" });
      typeName("taken");
      fireEvent.click(screen.getByRole("button", { name: "Save preset" }));
      expect(saveWorkflowStepPreset).not.toHaveBeenCalled();
      expect(screen.getByRole("alert")).toHaveTextContent(
        /'taken' already exists in this workflow/
      );
      fireEvent.click(screen.getByRole("button", { name: "Replace" }));
      expect(saveWorkflowStepPreset).toHaveBeenCalledWith(
        "taken",
        expect.anything(),
        { expectExisting: true }
      );
    });

    it("asks before replacing a library entry of the chosen scope only", () => {
      render(<SaveStepPresetModal />);
      openDialog({ prompt: "New text" });
      deliverReload();
      chooseTarget("User library");
      typeName("workspaceExisting");
      // Exists only in the workspace scope: no confirmation for User.
      fireEvent.click(screen.getByRole("button", { name: "Save preset" }));
      expect(screen.queryByRole("alert")).toBeNull();
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: MESSAGE_TYPES.UPDATE_GLOBAL_SETTING,
          scope: SETTING_SCOPES.USER,
        })
      );
    });

    it("confirms a same-scope library replace and Back returns to the form", () => {
      render(<SaveStepPresetModal />);
      openDialog({ prompt: "New text" });
      deliverReload();
      chooseTarget("User library");
      typeName("userExisting");
      postMessage.mockClear();
      fireEvent.click(screen.getByRole("button", { name: "Save preset" }));
      expect(screen.getByRole("alert")).toBeInTheDocument();
      expect(postMessage).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "Back" }));
      expect(screen.getByLabelText("Name")).toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Save preset" }));
      fireEvent.click(screen.getByRole("button", { name: "Replace" }));
      expect(postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: MESSAGE_TYPES.UPDATE_GLOBAL_SETTING,
          scope: SETTING_SCOPES.USER,
        })
      );
    });
  });

  describe("relative workflow path warning", () => {
    const relativeStep = {
      type: STEP_TYPES.WORKFLOW,
      workflow: "./child.ctrlyoke.yaml",
    } as unknown as WorkflowStep;

    it("shows for a library save and not for This workflow", () => {
      render(<SaveStepPresetModal />);
      openDialog(relativeStep);
      expect(screen.queryByText(/relative path/)).toBeNull();
      deliverReload();
      chooseTarget("User library");
      expect(screen.getByText(/relative path/)).toBeInTheDocument();
    });

    it("does not show for an absolute path", () => {
      render(<SaveStepPresetModal />);
      openDialog({
        type: STEP_TYPES.WORKFLOW,
        workflow: "/abs/child.ctrlyoke.yaml",
      } as unknown as WorkflowStep);
      deliverReload();
      chooseTarget("User library");
      expect(screen.queryByText(/relative path/)).toBeNull();
    });
  });

  describe("Link this step to the new preset", () => {
    const queueStep = { name: "Lint", prompt: "Run lint" } as WorkflowStep;
    const linkBox = () =>
      screen.queryByRole("checkbox", {
        name: "Link this step to the new preset",
      });

    it("is offered, on by default, for a queue step saved to This workflow", () => {
      render(<SaveStepPresetModal />);
      openDialog(queueStep, 2);
      expect((linkBox() as HTMLInputElement).checked).toBe(true);
    });

    it("is not offered without a queue index, for a library save, or with params", () => {
      render(<SaveStepPresetModal />);
      openDialog(queueStep);
      expect(linkBox()).toBeNull();
      act(() => useSaveStepPresetStore.getState().close());
      openDialog(queueStep, 2);
      deliverReload();
      chooseTarget("User library");
      expect(linkBox()).toBeNull();
      chooseTarget("This workflow");
      expect(linkBox()).not.toBeNull();
      cleanup();
      render(<SaveStepPresetModal />);
      openDialog({ prompt: "Fix {area}" } as WorkflowStep, 2);
      fireEvent.click(screen.getByRole("checkbox", { name: "{area}" }));
      expect(linkBox()).toBeNull();
    });

    it("saves the preset and links the step in one UPDATE_PROMPT", () => {
      render(<SaveStepPresetModal />);
      openDialog(queueStep, 2);
      typeName("lint");
      fireEvent.click(screen.getByRole("button", { name: "Save preset" }));
      expect(saveWorkflowStepPreset).not.toHaveBeenCalled();
      expect(recordStepPresetsForUndo).toHaveBeenCalledTimes(1);
      const update = postMessage.mock.calls
        .map((call) => call[0])
        .find((message) => message.type === MESSAGE_TYPES.UPDATE_PROMPT);
      expect(update).toMatchObject({
        index: 2,
        text: "Run lint",
        properties: { presetLink: { preset: "lint" } },
        stepPresets: { lint: { step: { name: "Lint", prompt: "Run lint" } } },
      });
    });

    it("unchecked, saves a plain preset and leaves the step alone", () => {
      render(<SaveStepPresetModal />);
      openDialog(queueStep, 2);
      typeName("lint");
      fireEvent.click(linkBox() as HTMLInputElement);
      fireEvent.click(screen.getByRole("button", { name: "Save preset" }));
      expect(saveWorkflowStepPreset).toHaveBeenCalledTimes(1);
      expect(
        postMessage.mock.calls.some(
          (call) => call[0].type === MESSAGE_TYPES.UPDATE_PROMPT
        )
      ).toBe(false);
    });
  });
});
