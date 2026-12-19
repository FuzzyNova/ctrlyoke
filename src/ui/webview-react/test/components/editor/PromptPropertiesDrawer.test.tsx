import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PromptPropertiesDrawer } from "@components/editor/PromptPropertiesDrawer";
import {
  PROPERTY_DEFAULTS,
  useEditorStore,
  type PropertyValues,
} from "@store/editorStore";
import { useSettingsStore } from "@store/settingsStore";
import { useUiStore } from "@store/uiStore";
import { useWorkflowStore } from "@store/workflowStore";
import { useSecretRegistryStore } from "@store/secretRegistryStore";
import { useExecutionPreviewStore } from "@store/executionPreviewStore";
import { DRAWER_PAGES } from "@/types/drawerPages";
import { LISTBOX_OPTION_VALUE_ATTRIBUTE } from "@hooks/useListboxKeyboardNavigation";
import type { ConditionPreset } from "@root/types/CtrlYokeTypes";
import {
  CONDITION_PRESET_USED_AS,
  CONDITION_ACTIONS,
  ERROR_BEHAVIOR_ACTIONS,
  EXECUTION_MODES,
  HARNESS_IDS,
  HOOK_EVENT_NAMES,
  MODEL_NONE_LABELS,
  MODEL_OPTION_VALUES,
  PERMISSION_MODES,
  PRIOR_CONTEXT_DETAILS,
  PRIOR_CONTEXT_KEYWORDS,
  SECRET_REGISTRY_STATES,
  STEP_COLOR_MODES,
} from "@root/types/DashboardConstants";

function resetStores(): void {
  useEditorStore.getState().resetEditor();
  useSettingsStore.getState().resetSettings();
  useUiStore.getState().resetUi();
  useWorkflowStore.getState().resetWorkflow();
  useExecutionPreviewStore.getState().reset();
  useSecretRegistryStore.getState().resetSecretRegistry();
}

function renderHarnessDrawer() {
  return render(
    <PromptPropertiesDrawer
      isOpen
      onClose={() => undefined}
      activePage={DRAWER_PAGES.HARNESS}
    />
  );
}

function renderValidationDrawer() {
  return render(
    <PromptPropertiesDrawer
      isOpen
      onClose={() => undefined}
      activePage={DRAWER_PAGES.VALIDATION}
    />
  );
}

function renderPermissionsDrawer() {
  return render(
    <PromptPropertiesDrawer
      isOpen
      onClose={() => undefined}
      activePage={DRAWER_PAGES.PERMISSIONS}
    />
  );
}

function chooseExecutionMode(label: string): void {
  const current = screen.getByRole("button", { name: /^Execution Mode/ });
  fireEvent.click(current);
  const optionNames: Record<string, string> = {
    Interactive: "Interactive, executionMode: interactive",
    Headless: "Headless, executionMode: headless",
    "Inherit (Interactive)": "Inherit (Interactive), omit executionMode",
    "Inherit (Headless)": "Inherit (Headless), omit executionMode",
  };
  fireEvent.click(screen.getByRole("button", { name: optionNames[label] }));
}

describe("PromptPropertiesDrawer landmark", () => {
  beforeEach(() => {
    resetStores();
  });

  afterEach(cleanup);

  it("exposes a named prompt properties region", () => {
    renderHarnessDrawer();

    expect(
      screen.getByRole("region", { name: "Prompt Properties" })
    ).toHaveAttribute("aria-labelledby", "prompt-properties-heading");
  });

  it("shows the prompt-property reason for a script selection", () => {
    useWorkflowStore
      .getState()
      .setPrompts([{ type: "script", script: "true" } as never]);
    useEditorStore.setState({
      multiSelection: { indices: [0], anchorIndex: 0 },
    });
    renderHarnessDrawer();

    expect(screen.getByLabelText(/^Harness/)).toBeDisabled();
    expect(screen.getByLabelText(/^Harness/)).toHaveAttribute(
      "title",
      "Select only prompt steps to edit prompt properties."
    );
  });

  it("disables harness-scoped options when selected prompts have different harnesses", () => {
    useWorkflowStore
      .getState()
      .setPrompts([
        { prompt: "one", harness: "claude-cli" } as never,
        { prompt: "two", harness: "codex-cli" } as never,
      ]);
    useEditorStore.setState({
      multiSelection: { indices: [0, 1], anchorIndex: 0 },
    });
    renderHarnessDrawer();

    const model = screen.getByLabelText(/^Model/);
    expect(model).toBeDisabled();
    expect(model).toHaveAttribute(
      "title",
      expect.stringContaining(
        "Set a harness to change the model for all selected prompts."
      )
    );
  });
});

describe("PromptPropertiesDrawer harness-scoped fallbacks", () => {
  beforeEach(() => {
    resetStores();
    const settings = useSettingsStore.getState();
    settings.updateGlobalSetting("harness", HARNESS_IDS.CLAUDE_CLI);
    settings.updateGlobalSetting("harnessDefaultModels", {
      [HARNESS_IDS.ANTIGRAVITY_CLI]: "agy-default-model",
    });
    settings.updateGlobalSetting("harnessDefaultAdditionalArgs", {
      [HARNESS_IDS.ANTIGRAVITY_CLI]: "--agy-flag",
    });
    settings.updateWorkflowProperty("model", "workflow-model");
    settings.updateWorkflowProperty("additionalArgs", "--workflow-flag");
  });

  afterEach(cleanup);

  it("labels the fallback Inherit on the workflow's harness", () => {
    renderHarnessDrawer();

    expect(screen.getByRole("button", { name: /^Model/ })).toHaveTextContent(
      "Inherit (workflow-model)"
    );
    expect(
      screen.getByRole("button", { name: /^Additional Args/ })
    ).toHaveTextContent("Inherit (Custom)");
  });

  it("reads an inherited none model as Harness default", () => {
    useSettingsStore
      .getState()
      .updateWorkflowProperty("model", MODEL_OPTION_VALUES.NONE);
    renderHarnessDrawer();

    expect(screen.getByRole("button", { name: /^Model/ })).toHaveTextContent(
      `Inherit (${MODEL_NONE_LABELS.SHORT})`
    );
  });

  it("labels the fallback Default with the step harness's setting on another harness", () => {
    useEditorStore
      .getState()
      .setProperty("harness", HARNESS_IDS.ANTIGRAVITY_CLI);
    renderHarnessDrawer();

    expect(screen.getByRole("button", { name: /^Model/ })).toHaveTextContent(
      "Default (agy-default-model)"
    );
    expect(
      screen.getByRole("button", { name: /^Additional Args/ })
    ).toHaveTextContent("Default (Custom)");
    expect(
      screen.getAllByTitle(/^Using the settings default for /).length
    ).toBeGreaterThan(0);
  });
});

describe("PromptPropertiesDrawer execution mode", () => {
  beforeEach(() => {
    resetStores();
  });

  afterEach(cleanup);

  it("supports inherit, interactive, and headless without a null state", () => {
    useSettingsStore
      .getState()
      .updateGlobalSetting("executionMode", EXECUTION_MODES.HEADLESS);
    renderHarnessDrawer();

    expect(
      screen.getByRole("button", { name: /^Execution Mode/ })
    ).toHaveTextContent("Inherit (Headless)");
    expect(screen.queryByText("Worktree")).not.toBeInTheDocument();

    chooseExecutionMode("Interactive");
    expect(useEditorStore.getState().properties.executionMode).toBe(
      EXECUTION_MODES.INTERACTIVE
    );

    chooseExecutionMode("Headless");
    expect(useEditorStore.getState().properties.executionMode).toBe(
      EXECUTION_MODES.HEADLESS
    );

    chooseExecutionMode("Inherit (Headless)");
    expect(useEditorStore.getState().properties.executionMode).toBeUndefined();
  });

  it("resolves the Inherit label through workflow and then global settings", () => {
    useSettingsStore
      .getState()
      .updateGlobalSetting("executionMode", EXECUTION_MODES.HEADLESS);
    useSettingsStore
      .getState()
      .updateWorkflowProperty("executionMode", EXECUTION_MODES.INTERACTIVE);
    renderHarnessDrawer();

    expect(
      screen.getByRole("button", { name: /^Execution Mode/ })
    ).toHaveTextContent("Inherit (Interactive)");

    act(() => {
      useSettingsStore.getState().clearWorkflowProperties();
    });

    expect(
      screen.getByRole("button", { name: /^Execution Mode/ })
    ).toHaveTextContent("Inherit (Headless)");
  });

  it("reset all to inherit clears the execution mode override", () => {
    useEditorStore
      .getState()
      .setProperty("executionMode", EXECUTION_MODES.INTERACTIVE);
    renderHarnessDrawer();

    fireEvent.click(
      screen.getByRole("button", { name: "Reset all to inherit" })
    );

    expect(useEditorStore.getState().properties.executionMode).toBeUndefined();
  });

  it("exposes the headless condition and PTY continuity warnings in the tooltip", () => {
    renderHarnessDrawer();

    const label = screen.getByText("Execution Mode", { selector: "label" });
    expect(label).toHaveAttribute(
      "title",
      expect.stringContaining("always run headless")
    );
    expect(label).toHaveAttribute(
      "title",
      expect.stringContaining("TUI continuity")
    );
  });

  it("writes and resets the full step color control", () => {
    useSettingsStore
      .getState()
      .updateGlobalSetting("stepColorMode", STEP_COLOR_MODES.HARNESS);
    useSettingsStore
      .getState()
      .updateGlobalSetting("harness", HARNESS_IDS.COPILOT_CLI);
    renderHarnessDrawer();

    const color = screen.getByLabelText(/^Step Color, color:/);
    const reset = screen.getByRole("button", {
      name: "Reset step color to inherit",
    });
    expect(color).toHaveValue("#59a4f9");
    expect(reset).toBeDisabled();

    fireEvent.change(color, { target: { value: "#abcdef" } });
    fireEvent.blur(color);
    expect(useEditorStore.getState().properties.color).toBe("#abcdef");

    fireEvent.click(reset);
    expect(useEditorStore.getState().properties.color).toBeUndefined();
  });

  it("hides the step color control when step colors are off", () => {
    useSettingsStore
      .getState()
      .updateGlobalSetting("stepColorMode", STEP_COLOR_MODES.NONE);
    renderHarnessDrawer();

    expect(
      screen.queryByLabelText(/^Step Color, color:/)
    ).not.toBeInTheDocument();
  });
});

describe("PromptPropertiesDrawer error behavior inheritance", () => {
  beforeEach(resetStores);

  afterEach(cleanup);

  it.each([
    [ERROR_BEHAVIOR_ACTIONS.RETRY_PHASE, "Inherit (Retry Failed Phase)"],
    [ERROR_BEHAVIOR_ACTIONS.RETRY, "Inherit (Retry Step)"],
  ])(
    "labels inherited %s policies from the error behavior options",
    (onError, label) => {
      useSettingsStore.setState((state) => ({
        workflowProperties: {
          ...state.workflowProperties,
          errorBehavior: { onError },
        },
      }));
      renderValidationDrawer();

      fireEvent.click(screen.getByRole("button", { name: /^Error Behavior/ }));

      expect(
        screen.getByRole("button", { name: /^Inherit/ })
      ).toHaveTextContent(label);
    }
  );
});

describe("PromptPropertiesDrawer sandbox", () => {
  beforeEach(() => {
    resetStores();
  });

  afterEach(cleanup);

  function chooseSandbox(label: string): void {
    fireEvent.click(screen.getByRole("button", { name: /^Sandbox,/ }));
    fireEvent.click(
      screen.getByRole("button", { name: new RegExp(`^${label}\\b`) })
    );
  }

  it("writes On and Off as booleans, None as null and clears the override for Inherit", () => {
    renderPermissionsDrawer();
    expect(screen.getByRole("button", { name: /^Sandbox,/ })).toHaveTextContent(
      "Inherit (Off)"
    );

    chooseSandbox("On");
    expect(useEditorStore.getState().properties.sandbox).toBe(true);

    chooseSandbox("Off");
    expect(useEditorStore.getState().properties.sandbox).toBe(false);

    chooseSandbox("None");
    expect(useEditorStore.getState().properties.sandbox).toBeNull();
    expect(screen.getByRole("button", { name: /^Sandbox,/ })).toHaveTextContent(
      "None"
    );

    chooseSandbox("Inherit");
    expect(useEditorStore.getState().properties.sandbox).toBeUndefined();
  });

  it("names the value Inherit resolves to: the workflow's, else the default", () => {
    useSettingsStore.setState((state) => ({
      globalSettings: { ...state.globalSettings, sandbox: true },
    }));
    const { unmount } = renderPermissionsDrawer();
    expect(screen.getByRole("button", { name: /^Sandbox,/ })).toHaveTextContent(
      "Inherit (On)"
    );
    unmount();

    useSettingsStore.setState((state) => ({
      workflowProperties: { ...state.workflowProperties, sandbox: false },
    }));
    renderPermissionsDrawer();
    expect(screen.getByRole("button", { name: /^Sandbox,/ })).toHaveTextContent(
      "Inherit (Off)"
    );
  });

  it("shows the sandbox mode only while the sandbox resolves to On", () => {
    const mode = () => screen.queryByRole("button", { name: /^Sandbox mode,/ });
    // resetSettings keeps globalSettings, so pin the default explicitly.
    useSettingsStore.setState((state) => ({
      globalSettings: { ...state.globalSettings, sandbox: false },
    }));
    const { unmount } = renderPermissionsDrawer();
    // Inherit (Off) by default.
    expect(mode()).not.toBeInTheDocument();
    chooseSandbox("On");
    expect(mode()).toBeInTheDocument();
    unmount();

    // None passes no sandbox flags, so the mode is meaningless there too.
    useEditorStore.setState((state) => ({
      properties: { ...state.properties, sandbox: null },
    }));
    const second = renderPermissionsDrawer();
    expect(mode()).not.toBeInTheDocument();
    second.unmount();

    // Inheriting On from the workflow shows it.
    useEditorStore.setState((state) => ({
      properties: { ...state.properties, sandbox: undefined },
    }));
    useSettingsStore.setState((state) => ({
      workflowProperties: { ...state.workflowProperties, sandbox: true },
    }));
    renderPermissionsDrawer();
    expect(mode()).toBeInTheDocument();
  });

  it("places tool permission mode after the sandbox and secrets controls", () => {
    renderPermissionsDrawer();
    const sandbox = screen.getByRole("button", { name: /^Sandbox,/ });
    const permissionMode = screen.getByRole("button", {
      name: /^Tool Permission Mode/,
    });
    const allowed = screen.getByLabelText("Allowed Tools");
    expect(
      sandbox.compareDocumentPosition(permissionMode) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(
      permissionMode.compareDocumentPosition(allowed) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it("keeps both permission lists active in auto mode", () => {
    useEditorStore.setState((state) => ({
      properties: {
        ...state.properties,
        toolPermissions: { mode: PERMISSION_MODES.AUTO },
      },
    }));
    renderPermissionsDrawer();

    expect(screen.getByLabelText("Allowed Tools")).not.toBeDisabled();
    expect(screen.getByLabelText("Denied Tools")).not.toBeDisabled();
  });

  it("writes the sandbox mode and names the mode Inherit resolves to", () => {
    useEditorStore.setState((state) => ({
      properties: { ...state.properties, sandbox: true },
    }));
    renderPermissionsDrawer();
    const mode = () => screen.getByRole("button", { name: /^Sandbox mode,/ });
    expect(mode()).toHaveTextContent("Inherit (Workspace write)");
    fireEvent.click(mode());
    fireEvent.click(screen.getByRole("button", { name: /^Read-only\b/ }));
    expect(useEditorStore.getState().properties.sandboxMode).toBe("read-only");
  });
});

describe("PromptPropertiesDrawer reset all to inherit", () => {
  beforeEach(() => {
    resetStores();
  });

  afterEach(cleanup);

  // `Required<>` makes this a compile-time inventory: a property added to
  // PropertyValues without an entry here fails typecheck, so the reset test
  // below covers every drawer control by construction.
  const OVERRIDES: Required<PropertyValues> = {
    harness: HARNESS_IDS.CODEX_CLI,
    model: "custom-model",
    executionMode: EXECUTION_MODES.HEADLESS,
    color: "#abcdef",
    agent: "custom-agent",
    skills: ["custom-skill"],
    secrets: ["CUSTOM_SECRET"],
    resumeSession: true,
    sessionId: "session-123",
    mcpServers: ["custom-server"],
    hooks: [{ event: HOOK_EVENT_NAMES.STOP, command: "echo done" }],
    errorBehavior: { onError: CONDITION_ACTIONS.CONTINUE },
    endCondition: { script: "exit 0" },
    preCondition: { script: "exit 0" },
    priorContext: PRIOR_CONTEXT_KEYWORDS.ALL,
    priorContextDetail: PRIOR_CONTEXT_DETAILS.SUMMARY,
    additionalArgs: "--custom",
    toolPermissions: { mode: PERMISSION_MODES.CUSTOM },
    sandbox: true,
    sandboxMode: "read-only",
    reasoningEffort: "high",
  };

  it("returns every step property to its inherit default", () => {
    useEditorStore.setState({ properties: { ...OVERRIDES } });
    renderPermissionsDrawer();
    expect(screen.getByRole("button", { name: /^Sandbox,/ })).toHaveTextContent(
      "On"
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Reset all to inherit" })
    );

    const properties = useEditorStore.getState().properties;
    for (const key of Object.keys(OVERRIDES) as (keyof PropertyValues)[]) {
      expect(properties[key], key).toEqual(PROPERTY_DEFAULTS[key]);
    }
    expect(screen.getByRole("button", { name: /^Sandbox,/ })).toHaveTextContent(
      /^Inherit/
    );
  });
});

describe("PromptPropertiesDrawer Dry Run entry point", () => {
  beforeEach(resetStores);

  afterEach(cleanup);

  it("opens a step-scoped Dry Run for the current unsaved editor step", () => {
    useEditorStore.getState().setPromptText("unsaved prompt");
    renderValidationDrawer();

    fireEvent.click(screen.getByRole("button", { name: "Dry Run Step" }));

    expect(useExecutionPreviewStore.getState().scope).toEqual({
      kind: "step",
      stepIndex: 0,
    });
  });

  it("is off for a step preset, which is not a step of the workflow", () => {
    useEditorStore
      .getState()
      .openPresetEditor("user", "fix", { step: { prompt: "preset text" } });
    renderValidationDrawer();

    const button = screen.getByRole("button", { name: "Dry Run Step" });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute(
      "title",
      "Not available while editing a preset"
    );
    fireEvent.click(button);
    expect(useExecutionPreviewStore.getState().scope).toBeNull();
  });
});

describe("PromptPropertiesDrawer secrets", () => {
  beforeEach(resetStores);

  afterEach(cleanup);

  it("renders names from the user and workspace secret registries", () => {
    useSecretRegistryStore.getState().setEntries("user", [
      {
        name: "USER_TOKEN",
        scope: "user",
        state: SECRET_REGISTRY_STATES.MANAGED_AND_SET,
        usedBy: { mcpServers: [], workflows: [] },
      },
    ]);
    useSecretRegistryStore.getState().setEntries("workspace", [
      {
        name: "WORKSPACE_TOKEN",
        scope: "workspace",
        state: SECRET_REGISTRY_STATES.FROM_ENVIRONMENT_AND_DETECTED,
        usedBy: { mcpServers: [], workflows: [] },
      },
    ]);

    renderPermissionsDrawer();
    fireEvent.click(screen.getByRole("button", { name: "Secrets" }));

    expect(screen.getByText("USER_TOKEN")).toBeInTheDocument();
    expect(screen.getByText("WORKSPACE_TOKEN")).toBeInTheDocument();
  });

  it("locks inline references and excludes them from explicit grants", () => {
    useEditorStore.getState().setPromptText("Use !INLINE_TOKEN here");
    useSecretRegistryStore.getState().setEntries("workspace", [
      {
        name: "INLINE_TOKEN",
        scope: "workspace",
        state: SECRET_REGISTRY_STATES.MANAGED_AND_SET,
        usedBy: { mcpServers: [], workflows: [] },
      },
      {
        name: "EXPLICIT_TOKEN",
        scope: "workspace",
        state: SECRET_REGISTRY_STATES.MANAGED_AND_SET,
        usedBy: { mcpServers: [], workflows: [] },
      },
    ]);

    renderPermissionsDrawer();
    fireEvent.click(screen.getByRole("button", { name: "Secrets" }));

    const inlineRow = screen.getByRole("button", {
      name: "INLINE_TOKENGranted by prompt text",
    });
    expect(inlineRow.querySelector("input")).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: /EXPLICIT_TOKEN/ }));

    expect(useEditorStore.getState().properties.secrets).toEqual([
      "EXPLICIT_TOKEN",
    ]);
  });
});

describe("PromptPropertiesDrawer resume session", () => {
  const GUID = "63017930-45b0-4ec4-8094-8a57751e905b";

  beforeEach(() => {
    resetStores();
  });

  afterEach(cleanup);

  function renderContextDrawer() {
    return render(
      <PromptPropertiesDrawer
        isOpen
        onClose={() => undefined}
        activePage={DRAWER_PAGES.HARNESS}
      />
    );
  }

  function chooseResumeSession(label: string): void {
    const current = screen.getByRole("button", { name: /^Resume Session/ });
    fireEvent.click(current);
    const optionNames: Record<string, string> = {
      Resume: "Resume, resumeSession: true",
      "New Session": "New Session, resumeSession: false",
      "Inherit (Resume)": "Inherit (Resume), omit resumeSession",
    };
    fireEvent.click(screen.getByRole("button", { name: optionNames[label] }));
  }

  it("clears the session ID when the override falls back to inherit", () => {
    // Leaving it set kept an invisible GUID on the step (the Session ID input
    // is greyed out and shows the inherited value at this selection), and the
    // step then executed with `-r <guid>` the user had already removed.
    useSettingsStore.getState().updateGlobalSetting("resumeSession", true);
    renderContextDrawer();

    chooseResumeSession("Resume");
    act(() => {
      useEditorStore.getState().setProperty("sessionId", GUID);
    });
    expect(useEditorStore.getState().properties.sessionId).toBe(GUID);

    chooseResumeSession("Inherit (Resume)");

    expect(useEditorStore.getState().properties.resumeSession).toBeUndefined();
    expect(useEditorStore.getState().properties.sessionId).toBe("");
  });

  it("clears the session ID when resume is turned off", () => {
    renderContextDrawer();

    chooseResumeSession("Resume");
    act(() => {
      useEditorStore.getState().setProperty("sessionId", GUID);
    });

    chooseResumeSession("New Session");

    expect(useEditorStore.getState().properties.resumeSession).toBe(false);
    expect(useEditorStore.getState().properties.sessionId).toBe("");
  });
});

describe("PromptPropertiesDrawer condition presets", () => {
  const conditions: Record<string, ConditionPreset> = {
    committed: {
      usedAs: CONDITION_PRESET_USED_AS.END_CONDITION,
      script: "git status --porcelain",
      operator: "isEmpty",
      maxRetries: 2,
      retryPrompt: "Commit.",
    },
    cleanTree: {
      usedAs: CONDITION_PRESET_USED_AS.PRE_CONDITION,
      script: "git diff --quiet",
    },
    typecheck: {
      usedAs: CONDITION_PRESET_USED_AS.ANY,
      script: "npm run typecheck",
      onFail: CONDITION_ACTIONS.STOP_WORKFLOW,
    },
  };

  beforeEach(() => {
    resetStores();
    useSettingsStore.setState((state) => ({
      workflowProperties: { ...state.workflowProperties, conditions },
    }));
  });
  afterEach(cleanup);

  function optionRows(): HTMLElement[] {
    return Array.from(
      document.querySelectorAll<HTMLElement>(
        `[${LISTBOX_OPTION_VALUE_ATTRIBUTE}]`
      )
    );
  }

  function optionLabels(): string[] {
    return optionRows().map(
      (row) => row.querySelector(".truncate")?.textContent ?? ""
    );
  }

  function openSelect(name: "End Condition" | "Pre-Condition"): void {
    fireEvent.click(
      screen.getByRole("button", { name: new RegExp(`^${name}`) })
    );
  }

  function choose(value: string): void {
    fireEvent.click(
      optionRows()
        .find(
          (row) => row.getAttribute(LISTBOX_OPTION_VALUE_ATTRIBUTE) === value
        )!
        .querySelector("button")!
    );
  }

  it("offers only the presets that fit each condition", () => {
    renderValidationDrawer();
    openSelect("End Condition");
    expect(optionLabels()).toEqual([
      "Inherit (None)",
      "None",
      "committed",
      "typecheck",
      "made-commits",
      "no-conflict-markers",
      "Custom",
    ]);
    fireEvent.keyDown(document.body, { key: "Escape" });
    cleanup();

    renderValidationDrawer();
    openSelect("Pre-Condition");
    expect(optionLabels()).toEqual([
      "Inherit (None)",
      "None",
      "cleanTree",
      "typecheck",
      "clean-tree",
      "no-git-operation",
      "Custom",
    ]);
  });

  it("names an inherited preset in the Inherit entry", () => {
    useSettingsStore.setState((state) => ({
      workflowProperties: {
        ...state.workflowProperties,
        endCondition: { use: "committed" },
      },
    }));
    renderValidationDrawer();
    openSelect("End Condition");
    expect(optionLabels()[0]).toBe("Inherit (committed)");
  });

  it("writes a reference, not a copy, and shows the summary instead of the form", () => {
    renderValidationDrawer();
    openSelect("End Condition");
    choose("preset:committed");

    expect(useEditorStore.getState().properties.endCondition).toEqual({
      use: "committed",
    });
    expect(screen.getByTestId("prop-end-preset-summary")).toBeInTheDocument();
    expect(screen.getByTestId("prop-end-preset-script")).toHaveTextContent(
      "git status --porcelain"
    );
    expect(screen.queryByLabelText("Script")).toBeNull();
  });

  it("keeps overrides on the reference", () => {
    renderValidationDrawer();
    openSelect("End Condition");
    choose("preset:committed");
    const maxRetries = screen.getByLabelText("Max Retries");
    fireEvent.change(maxRetries, { target: { value: "1" } });
    fireEvent.blur(maxRetries);
    expect(useEditorStore.getState().properties.endCondition).toEqual({
      use: "committed",
      maxRetries: 1,
    });
  });

  it("Customize swaps the reference for a plain condition and the Custom form", () => {
    renderValidationDrawer();
    openSelect("Pre-Condition");
    choose("preset:typecheck");
    fireEvent.click(screen.getByRole("button", { name: /Customize/ }));

    const stored = useEditorStore.getState().properties.preCondition;
    expect(stored).toEqual({
      script: "npm run typecheck",
      onFail: CONDITION_ACTIONS.STOP_WORKFLOW,
      env: {},
    });
    expect(screen.queryByTestId("prop-pre-preset-summary")).toBeNull();
  });

  it("selects Inherit and None without a preset", () => {
    useEditorStore.getState().setProperty("endCondition", { use: "committed" });
    renderValidationDrawer();
    openSelect("End Condition");
    choose("none");
    expect(useEditorStore.getState().properties.endCondition).toBeNull();
    expect(screen.queryByTestId("prop-end-preset-summary")).toBeNull();
    openSelect("End Condition");
    choose("inherit");
    expect(useEditorStore.getState().properties.endCondition).toBeUndefined();
  });

  it("keeps a reference to a missing preset and warns", () => {
    useEditorStore.getState().setProperty("endCondition", { use: "ghost" });
    renderValidationDrawer();
    expect(
      screen.getByText("Preset 'ghost' isn't defined in this workflow")
    ).toBeInTheDocument();
    expect(useEditorStore.getState().properties.endCondition).toEqual({
      use: "ghost",
    });
    expect(screen.queryByTestId("prop-end-preset-summary")).toBeNull();
  });

  it("warns when a preset no longer fits the field", () => {
    useEditorStore.getState().setProperty("preCondition", { use: "committed" });
    renderValidationDrawer();
    expect(
      screen.getByText("Preset 'committed' can't be used as a pre-condition")
    ).toBeInTheDocument();
  });

  it("adds no hint line below the selects when the workflow has no presets", () => {
    useSettingsStore.setState((state) => ({
      workflowProperties: { ...state.workflowProperties, conditions: {} },
    }));
    renderValidationDrawer();
    expect(screen.queryByText("No presets")).toBeNull();
  });

  describe("multi-step selection", () => {
    beforeEach(() => {
      useWorkflowStore
        .getState()
        .setPrompts([
          { prompt: "one", endCondition: { use: "committed" } },
          { prompt: "two" },
        ]);
      useEditorStore.setState({
        multiSelection: { indices: [0, 1], anchorIndex: 0 },
        bulkPatch: {},
        isDirty: false,
      });
    });

    it("allows choosing a preset, writing one reference for every step", () => {
      renderValidationDrawer();
      openSelect("End Condition");
      choose("preset:typecheck");
      expect(useEditorStore.getState().bulkPatch.endCondition).toEqual({
        use: "typecheck",
      });
      // Params and overrides stay single-step.
      expect(screen.queryByTestId("prop-end-preset-summary")).toBeNull();
    });

    it("shows Custom for identical custom conditions", () => {
      useWorkflowStore.getState().setPrompts([
        { prompt: "one", endCondition: { script: "check" } },
        { prompt: "two", endCondition: { script: "check" } },
      ]);
      renderValidationDrawer();
      expect(
        screen.getByRole("button", { name: /^End Condition/ })
      ).toHaveTextContent("Custom");
    });

    it("leaves Custom out and marks differing steps as mixed", () => {
      renderValidationDrawer();
      expect(
        screen.getByRole("button", { name: /^End Condition/ })
      ).toBeEnabled();
      openSelect("End Condition");
      expect(optionLabels()).toEqual([
        "(mixed)",
        "Inherit (None)",
        "None",
        "committed",
        "typecheck",
        "made-commits",
        "no-conflict-markers",
      ]);
    });
  });
});

describe("PromptPropertiesDrawer Definitions page", () => {
  beforeEach(() => {
    resetStores();
  });

  afterEach(cleanup);

  it("points at the workflow and opens the workflow panel on Definitions", () => {
    useUiStore.setState({
      settingsCollapsed: true,
      workflowPropertiesActivePage: DRAWER_PAGES.HARNESS,
    });
    render(
      <PromptPropertiesDrawer
        isOpen
        onClose={() => undefined}
        activePage={DRAWER_PAGES.DEFINITIONS}
      />
    );
    expect(
      screen.getByText("Variables and presets are defined on the workflow.")
    ).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: "Open workflow definitions" })
    );
    expect(useUiStore.getState().workflowPropertiesActivePage).toBe(
      DRAWER_PAGES.DEFINITIONS
    );
    expect(useUiStore.getState().settingsCollapsed).toBe(false);
  });

  function renderDefinitionsDrawer() {
    return render(
      <PromptPropertiesDrawer
        isOpen
        onClose={() => undefined}
        activePage={DRAWER_PAGES.DEFINITIONS}
      />
    );
  }

  it("is titled Definitions Used and says so when the step uses nothing", () => {
    useEditorStore.setState({ promptText: "No variables here." });
    renderDefinitionsDrawer();
    expect(
      screen.getByRole("heading", { name: "Definitions Used" })
    ).toBeInTheDocument();
    expect(
      screen.getByText("This step doesn't use any variables or presets.")
    ).toBeInTheDocument();
  });

  it("lists the variables and presets the edited step uses, with their values", () => {
    useSettingsStore
      .getState()
      .updateWorkflowProperty("vars", { target: "src/app.ts" });
    useEditorStore.setState({
      promptText:
        "Fix {{target}} and {{missing}}.\n\n```\n{{fenced}}\n```\n{{target}}",
    });
    useEditorStore.getState().setProperty("endCondition", { use: "committed" });
    renderDefinitionsDrawer();

    const rows = screen.getByLabelText("This step uses").querySelectorAll("li");
    // Each variable once, in text order; a fenced placeholder is not substituted.
    expect([...rows].map((row) => row.textContent)).toEqual([
      "Variable: {{target}} = src/app.tsEdit",
      "Variable: {{missing}} = not definedDefine",
      "Condition preset: committedEdit",
    ]);

    fireEvent.click(
      screen.getByRole("button", { name: "Edit variable target" })
    );
    expect(useUiStore.getState().workflowVariableRevealRequest).toMatchObject({
      name: "target",
    });

    fireEvent.click(
      screen.getByRole("button", { name: "Define variable missing" })
    );
    expect(useSettingsStore.getState().workflowProperties.vars).toEqual({
      target: "src/app.ts",
      missing: "",
    });
    expect(useUiStore.getState().workflowVariableRevealRequest).toMatchObject({
      name: "missing",
    });
  });

  it("shows no step uses during a multi-selection", () => {
    useEditorStore.setState({
      promptText: "Use {{target}}.",
      multiSelection: { indices: [0, 1], anchorIndex: 0 },
    });
    renderDefinitionsDrawer();
    expect(screen.queryByText("This step uses")).toBeNull();
    expect(
      screen.queryByText("This step doesn't use any variables or presets.")
    ).toBeNull();
  });

  it("shows the Session group on the Harness page and no longer on Definitions", () => {
    const { unmount } = render(
      <PromptPropertiesDrawer
        isOpen
        onClose={() => undefined}
        activePage={DRAWER_PAGES.HARNESS}
      />
    );
    expect(screen.getByText("Session")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /^Resume Session/ })
    ).toBeInTheDocument();
    unmount();
    render(
      <PromptPropertiesDrawer
        isOpen
        onClose={() => undefined}
        activePage={DRAWER_PAGES.DEFINITIONS}
      />
    );
    expect(
      screen.queryByRole("button", { name: /^Resume Session/ })
    ).toBeNull();
  });
});

describe("PromptPropertiesDrawer Edit workflow value pencil", () => {
  const originalMatchMedia = window.matchMedia;

  beforeEach(() => {
    resetStores();
    useUiStore.setState({
      settingsCollapsed: true,
      mobileWorkflowPropsOpen: false,
      workflowPropertiesActivePage: DRAWER_PAGES.DEFINITIONS,
    });
  });

  afterEach(() => {
    window.matchMedia = originalMatchMedia;
    cleanup();
  });

  function useNarrowLayout(): void {
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: true,
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
      onchange: null,
    })) as unknown as typeof window.matchMedia;
  }

  function clickPencilIn(triggerName: RegExp): void {
    fireEvent.click(screen.getByRole("button", { name: triggerName }));
    fireEvent.click(
      screen.getByRole("button", { name: "Edit workflow value" })
    );
  }

  const HARNESS_PAGE_SELECTS: [string, RegExp][] = [
    ["Harness", /^Harness/],
    ["Model", /^Model/],
    ["Agent", /^Agent/],
    ["Skills", /^Skills/],
    ["Execution Mode", /^Execution Mode/],
    ["Additional Args", /^Additional Args/],
    ["Resume Session", /^Resume Session/],
  ];

  it.each(HARNESS_PAGE_SELECTS)(
    "%s opens the Harness page of Workflow Properties",
    (_label, trigger) => {
      renderHarnessDrawer();

      clickPencilIn(trigger);

      const ui = useUiStore.getState();
      expect(ui.workflowPropertiesActivePage).toBe(DRAWER_PAGES.HARNESS);
      expect(ui.settingsCollapsed).toBe(false);
      expect(ui.mobileWorkflowPropsOpen).toBe(false);
    }
  );

  it.each([
    ["Tool Permission Mode", /^Tool Permission Mode/],
    ["Headless Approval Requests", /^Headless Approval Requests/],
  ])("%s opens the Permissions page", (_label, trigger) => {
    renderPermissionsDrawer();

    clickPencilIn(trigger);

    expect(useUiStore.getState().workflowPropertiesActivePage).toBe(
      DRAWER_PAGES.PERMISSIONS
    );
    expect(useUiStore.getState().settingsCollapsed).toBe(false);
  });

  it("opens the mobile Workflow Properties overlay in the narrow layout", () => {
    useNarrowLayout();
    renderHarnessDrawer();

    clickPencilIn(/^Model/);

    const ui = useUiStore.getState();
    expect(ui.workflowPropertiesActivePage).toBe(DRAWER_PAGES.HARNESS);
    expect(ui.mobileWorkflowPropsOpen).toBe(true);
    expect(ui.settingsCollapsed).toBe(true);
  });

  it("does not change the step's value", () => {
    useEditorStore.getState().setProperty("model", "opus");
    renderHarnessDrawer();
    const before = { ...useEditorStore.getState().properties };

    clickPencilIn(/^Model/);

    expect(useEditorStore.getState().properties).toEqual(before);
  });

  it("works the same in bulk edit", () => {
    useWorkflowStore
      .getState()
      .setPrompts([{ prompt: "one" } as never, { prompt: "two" } as never]);
    useEditorStore.setState({
      multiSelection: { indices: [0, 1], anchorIndex: 0 },
    });
    renderHarnessDrawer();
    const before = { ...useEditorStore.getState().properties };

    clickPencilIn(/^Execution Mode/);

    expect(useUiStore.getState().workflowPropertiesActivePage).toBe(
      DRAWER_PAGES.HARNESS
    );
    expect(useUiStore.getState().settingsCollapsed).toBe(false);
    expect(useEditorStore.getState().properties).toEqual(before);
  });

  it("only appears on the Inherit row", () => {
    renderHarnessDrawer();
    fireEvent.click(screen.getByRole("button", { name: /^Execution Mode/ }));

    expect(
      screen.getAllByRole("button", { name: "Edit workflow value" })
    ).toHaveLength(1);
  });
});
