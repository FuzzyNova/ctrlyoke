import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { useCompatibilityDiagnostics } from "@hooks/useCompatibilityDiagnostics";
import { PROPERTY_DEFAULTS, type PropertyValues } from "@store/editorStore";
import { useHarnessCapabilityStore } from "@store/harnessCapabilityStore";
import { useSettingsStore } from "@store/settingsStore";
import { useWorkflowStore } from "@store/workflowStore";
import {
  CAPABILITY_DOMAINS,
  COMPATIBILITY_DIAGNOSTIC_SEVERITIES,
  FINAL_STEP_PHASES,
  HARNESS_IDS,
  PERMISSION_MODES,
  PROMPT_INPUT_CAPABILITY_KEYS,
} from "@root/types/DashboardConstants";
import {
  analyzeCompatibility,
  enumerateCompatibilityTargets,
} from "@root/types/CompatibilityAnalyzer";
import { workflowPermissionDiagnostic } from "@utils/compatibilityDiagnostics";
import { resolveExecutionProperties } from "@root/types/ExecutionPropertyResolver";
import {
  COMPATIBILITY_DIAGNOSTIC_CODES,
  type HarnessCapabilityRegistrySnapshot,
} from "@root/types/CompatibilityTypes";
import type { PromptFile } from "@root/types/CtrlYokeTypes";

function makeSnapshot(): HarnessCapabilityRegistrySnapshot {
  const harnesses = {} as HarnessCapabilityRegistrySnapshot["harnesses"];
  for (const harnessId of Object.values(HARNESS_IDS)) {
    const declaration = {
      fidelity: "exact" as const,
      mechanism: "native" as const,
    };
    const state = {
      fidelity: "exact" as const,
      mechanism: "native" as const,
      verification: "verified" as const,
    };
    harnesses[harnessId] = {
      available: true,
      descriptor: {
        harnessId,
        permissions: {
          mode: declaration,

          autoMode: declaration,
          allowedTools: declaration,
          deniedTools: declaration,
        },
        mcp: { perServerToolFiltering: declaration },
        promptInputs: { images: declaration },
        reasoning: { effort: declaration },
      },
      effective: {
        permissions: {
          mode: state,

          autoMode: state,
          allowedTools: state,
          deniedTools: state,
        },
        mcp: { perServerToolFiltering: state },
        promptInputs: { images: state },
        reasoning: { effort: state },
      },
    };
  }

  const codex = harnesses[HARNESS_IDS.CODEX_CLI];
  const unsupported = {
    fidelity: "unsupported" as const,
    mechanism: "none" as const,
    verification: "verified" as const,
  };
  codex.effective!.permissions!.allowedTools = unsupported;
  codex.effective!.permissions!.deniedTools = unsupported;

  return {
    schemaVersion: 1,
    enabledDomains: [
      CAPABILITY_DOMAINS.PERMISSIONS,
      CAPABILITY_DOMAINS.PROMPT_INPUTS,
      CAPABILITY_DOMAINS.MCP,
      CAPABILITY_DOMAINS.REASONING,
    ],
    harnesses,
  };
}

function resetStores(): void {
  useHarnessCapabilityStore.getState().resetCapabilitySnapshot();
  useSettingsStore.getState().resetSettings();
  useSettingsStore.setState({
    modelOptions: useSettingsStore.getInitialState().modelOptions,
  });
  useWorkflowStore.setState({
    steps: [],
    finalStep: null,
  });
}

describe("useCompatibilityDiagnostics", () => {
  beforeEach(resetStores);

  it("flags low effort for deepseek-v4-pro as soon as model options arrive", () => {
    const harness = HARNESS_IDS.OPENCODE_CLI;
    const model = "opencode/deepseek-v4-pro";
    const code =
      COMPATIBILITY_DIAGNOSTIC_CODES.REASONING_EFFORT_LEVEL_UNSUPPORTED;
    useWorkflowStore.setState({
      steps: [{ prompt: "Review", harness, model, reasoningEffort: "low" }],
    });
    useHarnessCapabilityStore.getState().setCapabilitySnapshot(makeSnapshot());

    const { result } = renderHook(() =>
      useCompatibilityDiagnostics({ includePortabilityReport: true })
    );
    expect(result.current.diagnostics.map((item) => item.code)).not.toContain(
      code
    );

    act(() => {
      useSettingsStore.getState().setModelOptions({
        [harness]: [
          { value: model, label: model, reasoningEfforts: ["high", "max"] },
        ],
      });
    });
    const expected = expect.objectContaining({
      code,
      severity: COMPATIBILITY_DIAGNOSTIC_SEVERITIES.ERROR,
    });
    expect(result.current.diagnostics).toContainEqual(expected);
    expect(
      result.current.portabilityReport?.rows.find(
        (row) => row.harnessId === harness
      )?.diagnostics
    ).toContainEqual(expected);

    act(() => {
      useWorkflowStore.getState().updatePrompt(0, { reasoningEffort: "high" });
    });
    expect(result.current.diagnostics.map((item) => item.code)).not.toContain(
      code
    );
  });

  it("emits no speculative diagnostics while the capability snapshot is pending", () => {
    useWorkflowStore.setState({
      steps: [
        {
          prompt: "Use tools",
          toolPermissions: {
            mode: PERMISSION_MODES.CUSTOM,
            allowedTools: ["shell(git:*)"],
            deniedTools: ["shell(rm:*)"],
          },
        },
      ],
    });

    const { result } = renderHook(() => useCompatibilityDiagnostics());

    expect(result.current.isChecking).toBe(true);
    expect(result.current.diagnostics).toEqual([]);
  });

  it("keeps image diagnostics tied to authored image references", () => {
    const snapshot = makeSnapshot();
    const unsupported = {
      fidelity: "unsupported" as const,
      mechanism: "none" as const,
      verification: "verified" as const,
    };
    snapshot.harnesses[HARNESS_IDS.CODEX_CLI].effective!.promptInputs = {
      images: unsupported,
    };
    snapshot.harnesses[HARNESS_IDS.CODEX_CLI].descriptor.promptInputs = {
      images: {
        fidelity: "unsupported",
        mechanism: "none",
      },
    };
    useSettingsStore.getState().setGlobalSettings({
      ...useSettingsStore.getState().globalSettings,
      harness: HARNESS_IDS.CODEX_CLI,
    });
    useWorkflowStore.setState({
      steps: [{ prompt: "Review @screen.png", harness: HARNESS_IDS.CODEX_CLI }],
    });
    useHarnessCapabilityStore.getState().setCapabilitySnapshot(snapshot);

    const { result } = renderHook(() => useCompatibilityDiagnostics());
    expect(result.current.diagnostics.map((item) => item.capability)).toContain(
      PROMPT_INPUT_CAPABILITY_KEYS.IMAGES
    );

    act(() => {
      useWorkflowStore.getState().updatePrompt(0, {
        prompt: "Review screen.png as ordinary text",
      });
    });
    expect(
      result.current.diagnostics.some(
        (item) => item.capability === PROMPT_INPUT_CAPABILITY_KEYS.IMAGES
      )
    ).toBe(false);
  });

  it("recalculates immediately when the effective harness changes", () => {
    useSettingsStore.getState().setGlobalSettings({
      ...useSettingsStore.getState().globalSettings,
      harness: HARNESS_IDS.CLAUDE_CLI,
    });
    useWorkflowStore.setState({
      steps: [
        {
          prompt: "Use tools",
          toolPermissions: {
            mode: PERMISSION_MODES.CUSTOM,
            allowedTools: ["shell(git:*)"],
            deniedTools: ["shell(rm:*)"],
          },
        },
      ],
    });
    useHarnessCapabilityStore.getState().setCapabilitySnapshot(makeSnapshot());

    const { result } = renderHook(() => useCompatibilityDiagnostics());
    expect(result.current.diagnostics).toEqual([]);

    act(() => {
      useWorkflowStore.getState().updatePrompt(0, {
        harness: HARNESS_IDS.CODEX_CLI,
      });
    });

    expect(result.current.diagnostics.map((item) => item.code)).toEqual([
      "compatibility.permissions.allowedTools.notEnforced",
      "compatibility.permissions.deniedTools.notEnforced",
    ]);
  });

  it("matches the backend resolver/analyzer for the same inputs", () => {
    const snapshot = makeSnapshot();
    const settings = useSettingsStore.getState();
    settings.setGlobalSettings({
      ...settings.globalSettings,
      harness: HARNESS_IDS.CODEX_CLI,
    });
    useSettingsStore.getState().setWorkflowProperties({
      toolPermissions: {
        mode: PERMISSION_MODES.CUSTOM,
        allowedTools: ["shell(git:*)"],
        deniedTools: ["shell(rm:*)"],
      },
    });
    useWorkflowStore.setState({
      steps: [{ prompt: "Use tools", harness: HARNESS_IDS.CODEX_CLI }],
    });
    useHarnessCapabilityStore.getState().setCapabilitySnapshot(snapshot);

    const { result } = renderHook(() => useCompatibilityDiagnostics());
    const workflow: PromptFile = {
      harness: HARNESS_IDS.CODEX_CLI,
      toolPermissions: {
        mode: PERMISSION_MODES.CUSTOM,
        allowedTools: ["shell(git:*)"],
        deniedTools: ["shell(rm:*)"],
      },
      steps: [{ prompt: "Use tools", harness: HARNESS_IDS.CODEX_CLI }],
    };
    const defaults = {
      harness: HARNESS_IDS.CODEX_CLI,
      modelsByHarness: {},
      additionalArgsByHarness: {},
      executionMode: settings.globalSettings.executionMode,
      resumeSession: false,
    };
    const context = { defaults, hostCanProvidePty: true };
    const backendDiagnostics = analyzeCompatibility({
      workflow,
      executionTargets: enumerateCompatibilityTargets(
        workflow,
        (prompt, file) => resolveExecutionProperties(prompt, file, context)
      ),
      capabilities: snapshot,
    });

    expect(result.current.diagnostics.map(projectDiagnostic)).toEqual(
      backendDiagnostics.map(projectDiagnostic)
    );
  });

  it("reports attached MCP denials through the shared analyzer", () => {
    const snapshot = makeSnapshot();
    const unsupported = {
      fidelity: "unsupported" as const,
      mechanism: "none" as const,
      verification: "verified" as const,
    };
    snapshot.harnesses[HARNESS_IDS.ANTIGRAVITY_CLI].effective!.permissions = {
      mode: {
        fidelity: "exact",
        mechanism: "native",
        verification: "verified",
      },

      autoMode: {
        fidelity: "exact",
        mechanism: "native",
        verification: "verified",
      },
      allowedTools: {
        fidelity: "exact",
        mechanism: "native",
        verification: "verified",
      },
      deniedTools: unsupported,
    };
    snapshot.harnesses[
      HARNESS_IDS.ANTIGRAVITY_CLI
    ].effective!.mcp!.perServerToolFiltering = unsupported;
    useSettingsStore.getState().setGlobalSettings({
      ...useSettingsStore.getState().globalSettings,
      harness: HARNESS_IDS.ANTIGRAVITY_CLI,
    });
    useSettingsStore.getState().setWorkflowProperties({
      harness: HARNESS_IDS.ANTIGRAVITY_CLI,
      toolPermissions: {
        mode: PERMISSION_MODES.CUSTOM,
        allowedTools: [],
        deniedTools: [],
      },
      mcpServers: [{ id: "ctrlyoke", deniedTools: ["append_queue"] }],
    });
    useWorkflowStore.setState({ steps: [{ prompt: "Use MCP" }] });
    useHarnessCapabilityStore.getState().setCapabilitySnapshot(snapshot);

    const { result } = renderHook(() => useCompatibilityDiagnostics());
    expect(result.current.diagnostics.map(projectDiagnostic)).toEqual([
      {
        code: "compatibility.mcp.perServerToolFiltering.unsupported",
        harnessId: HARNESS_IDS.ANTIGRAVITY_CLI,
        capability: "perServerToolFiltering",
        consumer: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
        propertyPointer: "/mcpServers/0/deniedTools",
        sourceTier: "workflow",
      },
    ]);
  });

  it("aggregates mixed harness coverage and re-evaluates only inherited targets", () => {
    const snapshot = makeSnapshot();
    const unsupported = {
      fidelity: "unsupported" as const,
      mechanism: "none" as const,
      verification: "verified" as const,
    };
    snapshot.harnesses[HARNESS_IDS.ANTIGRAVITY_CLI].effective!.permissions = {
      mode: {
        fidelity: "exact",
        mechanism: "native",
        verification: "verified",
      },

      autoMode: {
        fidelity: "exact",
        mechanism: "native",
        verification: "verified",
      },
      allowedTools: unsupported,
      deniedTools: unsupported,
    };
    useSettingsStore.getState().setGlobalSettings({
      ...useSettingsStore.getState().globalSettings,
      harness: HARNESS_IDS.CLAUDE_CLI,
    });
    useSettingsStore.getState().setWorkflowProperties({
      harness: HARNESS_IDS.CODEX_CLI,
      toolPermissions: {
        mode: PERMISSION_MODES.CUSTOM,
        allowedTools: ["shell(git:*)"],
        deniedTools: ["shell(rm:*)"],
      },
    });
    useWorkflowStore.setState({
      steps: [
        { prompt: "Claude override", harness: HARNESS_IDS.CLAUDE_CLI },
        { prompt: "Inherited Codex" },
      ],
    });
    useHarnessCapabilityStore.getState().setCapabilitySnapshot(snapshot);

    const { result } = renderHook(() => useCompatibilityDiagnostics());
    const aggregate = workflowPermissionDiagnostic(
      "allowedTools",
      result.current.executionTargets,
      snapshot
    );

    expect(aggregate?.message).toContain("Enforced for 1 Claude Code step");
    expect(aggregate?.message).toContain("Ignored by 1 Codex step");
    expect(
      result.current.diagnostics.every(
        (item) => item.harnessId === HARNESS_IDS.CODEX_CLI
      )
    ).toBe(true);

    act(() => {
      useSettingsStore
        .getState()
        .updateWorkflowProperty("harness", HARNESS_IDS.ANTIGRAVITY_CLI);
    });

    expect(
      result.current.diagnostics.every(
        (item) => item.harnessId === HARNESS_IDS.ANTIGRAVITY_CLI
      )
    ).toBe(true);
    expect(result.current.diagnostics).toHaveLength(2);
  });

  it("updates unsaved prompt diagnostics without saving or reloading", () => {
    const snapshot = makeSnapshot();
    useSettingsStore.getState().setWorkflowProperties({
      harness: HARNESS_IDS.CODEX_CLI,
      toolPermissions: {
        mode: PERMISSION_MODES.CUSTOM,
        allowedTools: ["shell(git:*)"],
        deniedTools: ["shell(rm:*)"],
      },
    });
    useWorkflowStore.setState({ steps: [{ prompt: "Use tools" }] });
    useHarnessCapabilityStore.getState().setCapabilitySnapshot(snapshot);

    let promptProperties: PropertyValues = {
      ...PROPERTY_DEFAULTS,
      toolPermissions: undefined,
    };
    const { result, rerender } = renderHook(() =>
      useCompatibilityDiagnostics({
        promptProperties,
        promptTarget: { kind: FINAL_STEP_PHASES.QUEUE, index: 0 },
      })
    );
    expect(result.current.diagnostics).toHaveLength(2);

    promptProperties = {
      ...promptProperties,
      harness: HARNESS_IDS.CLAUDE_CLI,
    };
    rerender();

    expect(result.current.diagnostics).toEqual([]);
  });

  it("scopes prompt diagnostics to the edited target", () => {
    useSettingsStore.getState().setWorkflowProperties({
      harness: HARNESS_IDS.CLAUDE_CLI,
      toolPermissions: {
        mode: PERMISSION_MODES.CUSTOM,
        allowedTools: ["shell(git:*)"],
        deniedTools: ["shell(rm:*)"],
      },
    });
    useWorkflowStore.setState({
      steps: [
        { prompt: "Inherits Claude Code" },
        { prompt: "Runs on Codex", harness: HARNESS_IDS.CODEX_CLI },
      ],
    });
    useHarnessCapabilityStore.getState().setCapabilitySnapshot(makeSnapshot());

    let index = 0;
    const { result, rerender } = renderHook(() =>
      useCompatibilityDiagnostics({
        promptProperties: {
          ...PROPERTY_DEFAULTS,
          harness: index === 1 ? HARNESS_IDS.CODEX_CLI : undefined,
          toolPermissions: undefined,
        },
        promptTarget: { kind: FINAL_STEP_PHASES.QUEUE, index },
      })
    );
    expect(result.current.diagnostics).toEqual([]);
    expect(result.current.executionTargets).toHaveLength(2);

    index = 1;
    rerender();
    expect(
      result.current.diagnostics.map((item) => [item.harnessId, item.consumer])
    ).toEqual([
      [HARNESS_IDS.CODEX_CLI, { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 1 }],
      [HARNESS_IDS.CODEX_CLI, { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 1 }],
    ]);
  });
});

function projectDiagnostic(diagnostic: {
  code: string;
  harnessId: string;
  capability: string;
  consumer?: unknown;
  propertyPointer?: string;
  sourceTier?: string;
}): unknown {
  return {
    code: diagnostic.code,
    harnessId: diagnostic.harnessId,
    capability: diagnostic.capability,
    consumer: diagnostic.consumer,
    propertyPointer: diagnostic.propertyPointer,
    sourceTier: diagnostic.sourceTier,
  };
}
