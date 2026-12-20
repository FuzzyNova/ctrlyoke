import { describe, it, expect, beforeEach } from "vitest";
import { useSettingsStore } from "@store/settingsStore";
import { HARNESS_IDS, HARNESS_STATUS_STRINGS } from "@/types/messages";
import {
  PERMISSION_MODES,
  EXECUTION_MODES,
  WORKTREE_MODES,
  WORKTREE_MODE_SELECTIONS,
  TOAST_LEVEL_MODES,
  EDITOR_FONT_SIZE_VSCODE,
} from "@root/types/DashboardConstants";
import {
  cloneDefaultTerminalSettings,
  CTRLYOKE_SETTINGS_DEFAULTS,
} from "@root/types/CtrlYokeSettings";
import type { GlobalSettings, WorkflowProperties } from "@store/settingsStore";

// Zustand stores are module singletons — reset between tests.
beforeEach(() => {
  useSettingsStore.getState().resetSettings();
});

describe("step preset settings", () => {
  it("stores the effective library and scoped libraries", () => {
    const store = useSettingsStore.getState();
    expect(store.globalSettings.stepPresets).toEqual({});
    const preset = { step: { prompt: "test" } };
    store.updateGlobalSetting("stepPresets", { example: preset });
    expect(useSettingsStore.getState().globalSettings.stepPresets).toEqual({
      example: preset,
    });
    store.setFullGlobalSettings({
      settings: CTRLYOKE_SETTINGS_DEFAULTS,
      sources: {},
      isMultiRoot: false,
      stepPresetsByScope: { user: { example: preset }, workspace: {} },
    });
    expect(
      useSettingsStore.getState().fullGlobalSettings?.stepPresetsByScope?.user
    ).toEqual({ example: preset });
  });
});

describe("step preset library", () => {
  it("starts empty per scope and is replaced by the settings payload", () => {
    expect(
      useSettingsStore.getState().globalSettings.stepPresetLibrary
    ).toEqual({
      user: {},
      workspace: {},
    });
    const preset = { step: { prompt: "test" } };
    useSettingsStore.getState().updateGlobalSetting("stepPresetLibrary", {
      user: { a: preset },
      workspace: {},
    });
    expect(
      useSettingsStore.getState().globalSettings.stepPresetLibrary
    ).toEqual({ user: { a: preset }, workspace: {} });
  });
});

describe("terminal settings defaults", () => {
  it("clones the defaults with distinct nested arrays", () => {
    const defaults = CTRLYOKE_SETTINGS_DEFAULTS.terminal;
    const cloned = cloneDefaultTerminalSettings();

    expect(cloned).toEqual(defaults);
    expect(cloned).not.toBe(defaults);
    expect(cloned.mobileBarLayout).not.toBe(defaults.mobileBarLayout);
    expect(cloned.mobileBarLayout.bar).not.toBe(defaults.mobileBarLayout.bar);
    expect(cloned.mobileBarLayout.popup).not.toBe(
      defaults.mobileBarLayout.popup
    );
    expect(cloned.mobileBarLayout.hidden).not.toBe(
      defaults.mobileBarLayout.hidden
    );
    expect(cloned.mobileCustomShortcuts).not.toBe(
      defaults.mobileCustomShortcuts
    );
  });

  it("initializes the settings store terminal value from the defaults", () => {
    expect(useSettingsStore.getState().globalSettings.worktreePresets).toEqual(
      {}
    );
    expect(
      useSettingsStore.getState().globalSettings.defaultWorktreePresets
    ).toEqual([]);
    expect(useSettingsStore.getState().globalSettings.terminal).toEqual(
      CTRLYOKE_SETTINGS_DEFAULTS.terminal
    );
  });
});

// ---------------------------------------------------------------------------
// Model options
// ---------------------------------------------------------------------------

describe("setModelOptions", () => {
  it("merges new options into existing model options", () => {
    useSettingsStore.getState().setModelOptions({
      [HARNESS_IDS.COPILOT_CLI]: [{ value: "gpt-5", label: "GPT-5" }],
    });
    const opts = useSettingsStore
      .getState()
      .getModelsForHarness(HARNESS_IDS.COPILOT_CLI);
    expect(opts).toHaveLength(1);
    expect(opts[0].value).toBe("gpt-5");
  });

  it("does not overwrite other harness options when merging", () => {
    const claudeOpts = useSettingsStore
      .getState()
      .getModelsForHarness(HARNESS_IDS.CLAUDE_CLI);
    expect(claudeOpts.length).toBeGreaterThan(0);

    useSettingsStore.getState().setModelOptions({
      [HARNESS_IDS.COPILOT_CLI]: [{ value: "gpt-5", label: "GPT-5" }],
    });

    // Claude options should still be there
    const stillClaude = useSettingsStore
      .getState()
      .getModelsForHarness(HARNESS_IDS.CLAUDE_CLI);
    expect(stillClaude.length).toBeGreaterThan(0);
  });
});

describe("getModelsForHarness", () => {
  it("returns empty array for harness with no models set", () => {
    // After resetSettings copilot-cli has no models
    const opts = useSettingsStore
      .getState()
      .getModelsForHarness(HARNESS_IDS.COPILOT_CLI);
    expect(Array.isArray(opts)).toBe(true);
  });

  it("returns built-in claude-cli models from initial state", () => {
    const opts = useSettingsStore
      .getState()
      .getModelsForHarness(HARNESS_IDS.CLAUDE_CLI);
    expect(opts.length).toBeGreaterThan(0);
    expect(opts[0]).toHaveProperty("value");
    expect(opts[0]).toHaveProperty("label");
  });
});

// ---------------------------------------------------------------------------
// Agents & Skills
// ---------------------------------------------------------------------------

describe("setAvailableAgents", () => {
  it("updates the agents list", () => {
    useSettingsStore.getState().setAvailableAgents([
      {
        name: "my-agent",
        path: "/workspace/.ctrlyoke/agents/my-agent.agent.md",
      },
    ]);
    expect(useSettingsStore.getState().availableAgents).toHaveLength(1);
    expect(useSettingsStore.getState().availableAgents[0].name).toBe(
      "my-agent"
    );
  });
});

describe("setAvailableSkills", () => {
  it("updates the skills list", () => {
    useSettingsStore.getState().setAvailableSkills([
      { name: "skill-a", path: "/workspace/.ctrlyoke/skills/skill-a.md" },
      { name: "skill-b", path: "/workspace/.ctrlyoke/skills/skill-b.md" },
    ]);
    expect(useSettingsStore.getState().availableSkills).toHaveLength(2);
  });
});

// ---------------------------------------------------------------------------
// Harness status
// ---------------------------------------------------------------------------

describe("setHarnessStatus", () => {
  it("updates a single harness status", () => {
    useSettingsStore.getState().setHarnessStatus(HARNESS_IDS.CLAUDE_CLI, {
      available: true,
      status: HARNESS_STATUS_STRINGS.AVAILABLE,
    });
    const status =
      useSettingsStore.getState().harnessStatus[HARNESS_IDS.CLAUDE_CLI];
    expect(status.available).toBe(true);
    expect(status.status).toBe(HARNESS_STATUS_STRINGS.AVAILABLE);
  });

  it("does not affect other harness statuses", () => {
    const beforeCopilot =
      useSettingsStore.getState().harnessStatus[HARNESS_IDS.COPILOT_CLI];

    useSettingsStore.getState().setHarnessStatus(HARNESS_IDS.CLAUDE_CLI, {
      available: true,
      status: HARNESS_STATUS_STRINGS.AVAILABLE,
    });

    const afterCopilot =
      useSettingsStore.getState().harnessStatus[HARNESS_IDS.COPILOT_CLI];
    expect(afterCopilot).toEqual(beforeCopilot);
  });
});

describe("isHarnessAvailable", () => {
  it("returns false for checking state", () => {
    expect(
      useSettingsStore.getState().isHarnessAvailable(HARNESS_IDS.COPILOT_CLI)
    ).toBe(false);
  });

  it("returns true after marking available", () => {
    useSettingsStore.getState().setHarnessStatus(HARNESS_IDS.COPILOT_CLI, {
      available: true,
      status: HARNESS_STATUS_STRINGS.AVAILABLE,
    });
    expect(
      useSettingsStore.getState().isHarnessAvailable(HARNESS_IDS.COPILOT_CLI)
    ).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Global settings
// ---------------------------------------------------------------------------

describe("setGlobalSettings", () => {
  it("replaces global settings", () => {
    const settings: GlobalSettings = {
      toastLevel: TOAST_LEVEL_MODES.ALL,
      harness: HARNESS_IDS.CLAUDE_CLI,
      model: "claude-opus-4",
      harnessDefaultModels: {},
      harnessDefaultAdditionalArgs: {},
      agent: "",
      skills: ["skill-a"],
      executionMode: "headless",
      maxSteps: 100,
      effectiveParallelGroupWidth: 6,
      resumeSession: true,
      mcpServers: ["ctrlyoke"],
      hooks: [],
      autoFocusOutputOnExecution: true,
      toolPermissions: {
        mode: PERMISSION_MODES.ALLOW_ALL,
        allowedTools: [],
        deniedTools: [],
      },
      respectGitignore: false,
      autoExpandEditorWhenTyping: true,
      atomicContextReferences: false,
      outputVirtualizationRowThreshold: 200,
      collapsedToolOutputLineCount: 10,
      confirmDeleteOperations: false,
      confirmResetOperations: false,
      confirmContinuationDiscardOperations: false,
      confirmRerunOperations: "never",
      hideGitIgnoredFiles: true,
      wordWrap: true,
      outputHiddenEventKinds: [],
      outputFontSize: 13,
      editorFontSize: EDITOR_FONT_SIZE_VSCODE,
      isMultiRoot: false,
      priorContext: "none",
      workspaceRoot: "",
      defaultErrorBehavior: null,
      worktreePresets: {},
      defaultWorktreePresets: [],
      defaultStepPresets: [],
      conditionPresets: {},
      stepPresets: {},
      defaultConditions: [],
      defaultEndCondition: null,
      defaultPreCondition: null,
      defaultUsageGuard: null,
      sandbox: false,
      sandboxMode: "workspace-write",
      harnessDefaultReasoningEfforts: {},
      settingSources: {},
    };
    useSettingsStore.getState().setGlobalSettings(settings);
    expect(useSettingsStore.getState().globalSettings.harness).toBe(
      HARNESS_IDS.CLAUDE_CLI
    );
    expect(useSettingsStore.getState().globalSettings.model).toBe(
      "claude-opus-4"
    );
    expect(useSettingsStore.getState().globalSettings.resumeSession).toBe(true);
  });
});

describe("updateGlobalSetting", () => {
  it("updates a single field without touching others", () => {
    const before = useSettingsStore.getState().globalSettings.harness;
    useSettingsStore.getState().updateGlobalSetting("model", "gpt-5");
    expect(useSettingsStore.getState().globalSettings.model).toBe("gpt-5");
    expect(useSettingsStore.getState().globalSettings.harness).toBe(before);
  });
});

describe("getEffectiveWorktree", () => {
  it("inherits the global default and maps none to ordinary execution", () => {
    useSettingsStore.getState().updateGlobalSetting("worktree", {
      mode: WORKTREE_MODES.NAMED,
      branch: "feature/default",
    });
    expect(useSettingsStore.getState().getEffectiveWorktree()).toEqual({
      mode: WORKTREE_MODES.NAMED,
      branch: "feature/default",
    });

    useSettingsStore.getState().updateGlobalSetting("worktree", false);
    expect(useSettingsStore.getState().getEffectiveWorktree()).toBe(false);
  });

  it("lets authored false and shorthand branch values override the default", () => {
    useSettingsStore.getState().updateGlobalSetting("worktree", {
      mode: WORKTREE_MODES.MANAGED,
      base: "main",
    });
    useSettingsStore.getState().setWorkflowProperties({ worktree: false });
    expect(useSettingsStore.getState().getEffectiveWorktree()).toBe(false);

    useSettingsStore
      .getState()
      .setWorkflowProperties({ worktree: "feature/authored" });
    expect(useSettingsStore.getState().getEffectiveWorktree()).toEqual({
      mode: WORKTREE_MODES.NAMED,
      branch: "feature/authored",
    });
  });

  it("normalizes every authored and inherited shorthand form", () => {
    const getEffective = () =>
      useSettingsStore.getState().getEffectiveWorktree();
    const setDefault = (worktree: GlobalSettings["worktree"]) =>
      useSettingsStore.getState().updateGlobalSetting("worktree", worktree);
    const setAuthored = (worktree: WorkflowProperties["worktree"]) =>
      useSettingsStore.getState().setWorkflowProperties({ worktree });

    setDefault({ mode: WORKTREE_MODES.MANAGED });
    setAuthored(true);
    expect(getEffective()).toEqual({ mode: WORKTREE_MODES.MANAGED });
    const authoredObject = {
      mode: WORKTREE_MODES.MANAGED,
      keep: true,
    } as const;
    setAuthored(authoredObject);
    expect(getEffective()).toEqual(authoredObject);
    expect(getEffective()).not.toBe(authoredObject);

    setAuthored(undefined);
    setDefault(true);
    expect(getEffective()).toEqual({ mode: WORKTREE_MODES.MANAGED });
    setDefault("feature/default-string");
    expect(getEffective()).toEqual({
      mode: WORKTREE_MODES.NAMED,
      branch: "feature/default-string",
    });
  });
});

// ---------------------------------------------------------------------------
// Workflow properties
// ---------------------------------------------------------------------------

describe("setWorkflowProperties", () => {
  it("stores workflow properties", () => {
    const props: WorkflowProperties = {
      harness: "claude-cli",
      model: "claude-opus-4",
    };
    useSettingsStore.getState().setWorkflowProperties(props);
    expect(useSettingsStore.getState().workflowProperties.harness).toBe(
      "claude-cli"
    );
  });
});

describe("updateWorkflowProperty", () => {
  it("updates a single property", () => {
    useSettingsStore
      .getState()
      .updateWorkflowProperty("model", "claude-opus-4");
    expect(useSettingsStore.getState().workflowProperties.model).toBe(
      "claude-opus-4"
    );
  });
});

describe("clearWorkflowProperties", () => {
  it("empties workflow properties", () => {
    useSettingsStore
      .getState()
      .setWorkflowProperties({ harness: "claude-cli" });
    useSettingsStore.getState().clearWorkflowProperties();
    expect(useSettingsStore.getState().workflowProperties).toEqual({});
  });
});

// ---------------------------------------------------------------------------
// Effective value resolution (workflow overrides global)
// ---------------------------------------------------------------------------

describe("getEffectiveHarness", () => {
  it("returns global harness when no workflow override", () => {
    useSettingsStore
      .getState()
      .updateGlobalSetting("harness", HARNESS_IDS.COPILOT_CLI);
    expect(useSettingsStore.getState().getEffectiveHarness()).toBe(
      HARNESS_IDS.COPILOT_CLI
    );
  });

  it("returns workflow harness when set", () => {
    useSettingsStore
      .getState()
      .updateGlobalSetting("harness", HARNESS_IDS.COPILOT_CLI);
    useSettingsStore
      .getState()
      .updateWorkflowProperty("harness", HARNESS_IDS.CLAUDE_CLI);
    expect(useSettingsStore.getState().getEffectiveHarness()).toBe(
      HARNESS_IDS.CLAUDE_CLI
    );
  });
});

describe("getEffectiveModel", () => {
  it("returns global model when no workflow override", () => {
    useSettingsStore.getState().updateGlobalSetting("model", "gpt-5");
    expect(useSettingsStore.getState().getEffectiveModel()).toBe("gpt-5");
  });

  it("returns workflow model when set", () => {
    useSettingsStore.getState().updateGlobalSetting("model", "gpt-5");
    useSettingsStore
      .getState()
      .updateWorkflowProperty("model", "claude-opus-4");
    expect(useSettingsStore.getState().getEffectiveModel()).toBe(
      "claude-opus-4"
    );
  });

  it("gives a step on another harness that harness's default, not the workflow model", () => {
    const state = useSettingsStore.getState();
    state.updateGlobalSetting("harness", HARNESS_IDS.CLAUDE_CLI);
    state.updateGlobalSetting("harnessDefaultModels", {
      [HARNESS_IDS.CLAUDE_CLI]: "sonnet",
      [HARNESS_IDS.ANTIGRAVITY_CLI]: "gemini-3-pro",
    });
    state.updateWorkflowProperty("model", "opus");
    const effective = useSettingsStore.getState().getEffectiveModel;
    expect(effective(HARNESS_IDS.ANTIGRAVITY_CLI)).toBe("gemini-3-pro");
    expect(effective(HARNESS_IDS.CLAUDE_CLI)).toBe("opus");
  });
});

describe("getEffectiveAdditionalArgs", () => {
  it("scopes the workflow's args to the workflow's harness", () => {
    const state = useSettingsStore.getState();
    state.updateGlobalSetting("harness", HARNESS_IDS.CLAUDE_CLI);
    state.updateGlobalSetting("harnessDefaultAdditionalArgs", {
      [HARNESS_IDS.CODEX_CLI]: "--search",
    });
    state.updateWorkflowProperty("additionalArgs", "--effort high");
    const effective = useSettingsStore.getState().getEffectiveAdditionalArgs;
    expect(effective()).toBe("--effort high");
    expect(effective(HARNESS_IDS.CLAUDE_CLI)).toBe("--effort high");
    expect(effective(HARNESS_IDS.CODEX_CLI)).toBe("--search");
  });
});

describe("getEffectiveExecutionMode", () => {
  it("returns the global mode when no workflow override exists", () => {
    useSettingsStore
      .getState()
      .updateGlobalSetting("executionMode", EXECUTION_MODES.HEADLESS);
    expect(useSettingsStore.getState().getEffectiveExecutionMode()).toBe(
      EXECUTION_MODES.HEADLESS
    );
  });

  it("returns the workflow mode when overridden", () => {
    useSettingsStore
      .getState()
      .updateGlobalSetting("executionMode", EXECUTION_MODES.HEADLESS);
    useSettingsStore
      .getState()
      .updateWorkflowProperty("executionMode", EXECUTION_MODES.INTERACTIVE);
    expect(useSettingsStore.getState().getEffectiveExecutionMode()).toBe(
      EXECUTION_MODES.INTERACTIVE
    );
  });
});

describe("getEffectiveMaxSteps", () => {
  const store = () => useSettingsStore.getState();

  it("returns the workflow's cap, else the setting", () => {
    store().updateGlobalSetting("maxSteps", 40);
    expect(store().getEffectiveMaxSteps()).toBe(40);

    store().updateWorkflowProperty("maxSteps", -1);
    expect(store().getEffectiveMaxSteps()).toBe(-1);
  });

  it("uses an inherited cap, then the run's snapshot, before the live setting", () => {
    store().updateGlobalSetting("maxSteps", 40);
    store().setInheritedSettingsDefaults({
      values: { maxSteps: 12 },
      harnessDefaultModels: {},
      harnessDefaultAdditionalArgs: {},
    });
    expect(store().getEffectiveMaxSteps()).toBe(12);

    store().setInheritedWorkflowProperties({
      maxSteps: { value: 30, fromDepth: 0 },
    });
    expect(store().getEffectiveMaxSteps()).toBe(30);
    store().setInheritedWorkflowProperties(null);
    store().setInheritedSettingsDefaults(null);
  });
});

describe("getEffectiveReasoningEffort", () => {
  beforeEach(() => {
    useSettingsStore
      .getState()
      .updateWorkflowProperty("harness", HARNESS_IDS.CLAUDE_CLI);
    useSettingsStore
      .getState()
      .updateGlobalSetting("harnessDefaultReasoningEfforts", {
        [HARNESS_IDS.CLAUDE_CLI]: "high",
        [HARNESS_IDS.CODEX_CLI]: "low",
      });
  });

  it("returns the workflow harness's default when the workflow sets none", () => {
    expect(useSettingsStore.getState().getEffectiveReasoningEffort()).toBe(
      "high"
    );
  });

  it("returns another harness's default for a step on that harness", () => {
    const effective = useSettingsStore.getState().getEffectiveReasoningEffort;
    expect(effective(HARNESS_IDS.CODEX_CLI)).toBe("low");
    expect(effective(HARNESS_IDS.QWEN_CLI)).toBeNull();
  });

  it("applies a workflow value only on the workflow's harness", () => {
    useSettingsStore
      .getState()
      .updateWorkflowProperty("reasoningEffort", "max");
    const effective = useSettingsStore.getState().getEffectiveReasoningEffort;
    expect(effective()).toBe("max");
    expect(effective(HARNESS_IDS.CLAUDE_CLI)).toBe("max");
    expect(effective(HARNESS_IDS.CODEX_CLI)).toBe("low");
  });

  it("keeps a workflow None (null) over a settings level", () => {
    useSettingsStore.getState().updateWorkflowProperty("reasoningEffort", null);
    expect(
      useSettingsStore.getState().getEffectiveReasoningEffort()
    ).toBeNull();
  });
});

describe("getEffectiveSkills", () => {
  it("falls back to global skills when no workflow override", () => {
    useSettingsStore.getState().updateGlobalSetting("skills", ["global-skill"]);
    expect(useSettingsStore.getState().getEffectiveSkills()).toEqual([
      "global-skill",
    ]);
  });

  it("uses workflow skills when set (even empty array)", () => {
    useSettingsStore.getState().updateGlobalSetting("skills", ["global-skill"]);
    useSettingsStore.getState().updateWorkflowProperty("skills", []);
    expect(useSettingsStore.getState().getEffectiveSkills()).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Workflow loaded state
// ---------------------------------------------------------------------------

describe("setWorkflowLoaded", () => {
  it("updates the workflowLoaded flag", () => {
    expect(useSettingsStore.getState().workflowLoaded).toBe(false);
    useSettingsStore.getState().setWorkflowLoaded(true);
    expect(useSettingsStore.getState().workflowLoaded).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// resetSettings
// ---------------------------------------------------------------------------

describe("resetSettings", () => {
  it("clears workflow properties and loaded flag", () => {
    useSettingsStore
      .getState()
      .setWorkflowProperties({ harness: "claude-cli" });
    useSettingsStore.getState().setWorkflowLoaded(true);
    useSettingsStore.getState().resetSettings();
    expect(useSettingsStore.getState().workflowProperties).toEqual({});
    expect(useSettingsStore.getState().workflowLoaded).toBe(false);
  });

  it("preserves model options and harness status after reset", () => {
    useSettingsStore.getState().setModelOptions({
      [HARNESS_IDS.COPILOT_CLI]: [{ value: "gpt-5", label: "GPT-5" }],
    });
    useSettingsStore.getState().resetSettings();
    const opts = useSettingsStore
      .getState()
      .getModelsForHarness(HARNESS_IDS.COPILOT_CLI);
    expect(opts[0].value).toBe("gpt-5");
  });
});

describe("inline projection middle layer", () => {
  const store = () => useSettingsStore.getState();

  beforeEach(() => {
    store().updateGlobalSetting("harness", HARNESS_IDS.COPILOT_CLI);
    store().updateGlobalSetting("agent", "settings-agent");
    store().updateGlobalSetting("worktree", { mode: WORKTREE_MODES.MANAGED });
  });

  it("resolves workflow, then inherited, then settings", () => {
    store().setInheritedWorkflowProperties({
      harness: { value: HARNESS_IDS.CLAUDE_CLI, fromDepth: 0 },
      skills: { value: ["parent-skill"], fromDepth: 1 },
      executionMode: { value: EXECUTION_MODES.HEADLESS, fromDepth: 0 },
    });
    expect(store().getEffectiveHarness()).toBe(HARNESS_IDS.CLAUDE_CLI);
    expect(store().getEffectiveSkills()).toEqual(["parent-skill"]);
    expect(store().getEffectiveExecutionMode()).toBe(EXECUTION_MODES.HEADLESS);
    // Nothing inherited for agent: settings still applies.
    expect(store().getEffectiveAgent()).toBe("settings-agent");

    store().setWorkflowProperties({ harness: HARNESS_IDS.CODEX_CLI });
    expect(store().getEffectiveHarness()).toBe(HARNESS_IDS.CODEX_CLI);
  });

  it("falls back to the run's snapshot defaults before live global settings in a run-mode frame", () => {
    store().updateGlobalSetting("model", "live-model");
    store().updateGlobalSetting("mcpServers", ["live-server"]);
    store().setInheritedWorkflowProperties({
      harness: { value: HARNESS_IDS.CLAUDE_CLI, fromDepth: 0 },
    });
    store().setInheritedSettingsDefaults({
      values: {
        model: "snapshot-model",
        agent: "snapshot-agent",
        mcpServers: ["snapshot-server"],
        executionMode: EXECUTION_MODES.HEADLESS,
      },
      harnessDefaultModels: { [HARNESS_IDS.CODEX_CLI]: "snapshot-codex" },
      harnessDefaultAdditionalArgs: {},
    });
    expect(store().getEffectiveModel()).toBe("snapshot-model");
    expect(store().getEffectiveAgent()).toBe("snapshot-agent");
    expect(store().getEffectiveMcpServers()).toEqual(["snapshot-server"]);
    expect(store().getEffectiveExecutionMode()).toBe(EXECUTION_MODES.HEADLESS);
    // A step on another harness takes that harness's snapshot default.
    expect(store().getEffectiveModel(HARNESS_IDS.CODEX_CLI)).toBe(
      "snapshot-codex"
    );
    // An inherited value still beats a default; an explicit one beats both.
    expect(store().getEffectiveHarness()).toBe(HARNESS_IDS.CLAUDE_CLI);
    store().setWorkflowProperties({ model: "own-model" });
    expect(store().getEffectiveModel()).toBe("own-model");
  });

  it("still reads live global settings with no snapshot defaults", () => {
    store().updateGlobalSetting("model", "live-model");
    store().setInheritedWorkflowProperties({});
    expect(store().getEffectiveModel()).toBe("live-model");
    expect(store().getEffectiveAgent()).toBe("settings-agent");

    store().setInheritedSettingsDefaults({
      values: { agent: "snapshot-agent" },
      harnessDefaultModels: {},
      harnessDefaultAdditionalArgs: {},
    });
    store().setInheritedWorkflowProperties(null);
    expect(store().getEffectiveAgent()).toBe("settings-agent");
  });

  it("keeps an explicit null override over the inherited value", () => {
    store().setInheritedWorkflowProperties({
      agent: { value: "parent-agent", fromDepth: 0 },
    });
    expect(store().getEffectiveAgent()).toBe("parent-agent");
    store().setWorkflowProperties({ agent: null });
    expect(store().getEffectiveAgent()).toBe("");
  });

  it("resolves an omitted worktree to the parent's checkout", () => {
    store().setInheritedWorkflowProperties({});
    expect(store().getEffectiveWorktree()).toBe(
      WORKTREE_MODE_SELECTIONS.INHERIT
    );
    store().setWorkflowProperties({ worktree: false });
    expect(store().getEffectiveWorktree()).toBe(false);

    store().setInheritedWorkflowProperties(null);
    store().setWorkflowProperties({});
    expect(store().getEffectiveWorktree()).toEqual({
      mode: WORKTREE_MODES.MANAGED,
    });
  });

  it("shows the parent's trusted external roots, never the projection's own", () => {
    store().setWorkflowProperties({ trustedExternalRoots: ["/own"] });
    expect(store().getEffectiveTrustedExternalRoots()).toEqual(["/own"]);

    store().setInheritedWorkflowProperties({
      trustedExternalRoots: { value: ["/parent"], fromDepth: 0 },
    });
    expect(store().getEffectiveTrustedExternalRoots()).toEqual(["/parent"]);
    store().setInheritedWorkflowProperties({});
    expect(store().getEffectiveTrustedExternalRoots()).toBeUndefined();
  });

  it("carries the containing worktree catalog with the projection layer only", () => {
    const catalog = { lane: { mode: "managed" as const } };
    store().setInheritedWorkflowProperties({}, catalog);
    expect(store().containingWorktreePresets).toEqual(catalog);

    store().setInheritedWorkflowProperties({});
    expect(store().containingWorktreePresets).toBeUndefined();

    store().setInheritedWorkflowProperties({}, catalog);
    store().setInheritedWorkflowProperties(null, catalog);
    expect(store().containingWorktreePresets).toBeUndefined();

    store().setInheritedWorkflowProperties({}, catalog);
    store().resetSettings();
    expect(store().containingWorktreePresets).toBeUndefined();
  });

  it("resetSettings drops the projection layer", () => {
    store().setInheritedWorkflowProperties({
      harness: { value: HARNESS_IDS.CLAUDE_CLI, fromDepth: 0 },
    });
    store().resetSettings();
    expect(store().inheritedWorkflowProperties).toBeNull();
    expect(store().getEffectiveHarness()).toBe(HARNESS_IDS.COPILOT_CLI);
  });
});
