import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PromptPropertiesDrawer } from "@components/editor/PromptPropertiesDrawer";
import { WorkflowPropertiesPanel } from "@components/layout/WorkflowPropertiesPanel";
import { useEditorStore } from "@store/editorStore";
import { useSettingsStore } from "@store/settingsStore";
import { useUiStore } from "@store/uiStore";
import { useWorkflowStore } from "@store/workflowStore";
import { useSecretRegistryStore } from "@store/secretRegistryStore";
import { useExecutionPreviewStore } from "@store/executionPreviewStore";
import { DRAWER_PAGES } from "@/types/drawerPages";
import { HARNESS_IDS, STEP_COLOR_MODES } from "@root/types/DashboardConstants";
import { buildHarnessChangeCascade } from "@utils/harnessChangeCascade";

const layout = vi.hoisted(() => ({ narrow: false }));

vi.mock("@hooks/useElementNarrow", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@hooks/useElementNarrow")>()),
  useElementNarrow: () => [() => undefined, layout.narrow] as const,
}));

/** Codex models as `capabilities.json` reports them, with per-model levels. */
const CODEX_MODELS = [
  {
    value: "gpt-6.1-terra",
    label: "GPT-6.1 Terra",
    reasoningEfforts: ["low", "medium", "high", "max", "ultra"],
    defaultReasoningEffort: "low",
  },
  {
    value: "gpt-6-luna",
    label: "GPT-6 Luna",
    reasoningEfforts: ["none", "low", "medium"],
    defaultReasoningEffort: "medium",
  },
];

function seedCodexModels(): void {
  useSettingsStore
    .getState()
    .setModelOptions({ [HARNESS_IDS.CODEX_CLI]: CODEX_MODELS });
}

/** `defaults.reasoningEfforts`: the same level for every harness. */
function setEffortDefault(level: string | null): void {
  useSettingsStore
    .getState()
    .updateGlobalSetting(
      "harnessDefaultReasoningEfforts",
      Object.fromEntries(Object.values(HARNESS_IDS).map((id) => [id, level]))
    );
}

function resetStores(): void {
  useEditorStore.getState().resetEditor();
  useSettingsStore.getState().resetSettings();
  // resetSettings keeps global settings, so clear what these tests set.
  useSettingsStore
    .getState()
    .updateGlobalSetting("harnessDefaultReasoningEfforts", {});
  useUiStore.getState().resetUi();
  useWorkflowStore.getState().resetWorkflow();
  useExecutionPreviewStore.getState().reset();
  useSecretRegistryStore.getState().resetSecretRegistry();
}

/** The Reasoning Effort trigger, whatever its current value is. */
function effortTrigger(): HTMLElement {
  return screen.getByRole("button", { name: /^Reasoning Effort/ });
}

/** Visible option labels of the open Reasoning Effort list, in order. */
function openOptionLabels(): string[] {
  fireEvent.click(effortTrigger());
  return screen
    .getAllByRole("button", { name: /reasoningEffort/ })
    .filter((button) => button !== effortTrigger())
    .map((button) => button.textContent ?? "");
}

function choose(label: string): void {
  fireEvent.click(effortTrigger());
  fireEvent.click(
    screen.getByRole("button", { name: new RegExp(`^${label}(,|$)`) })
  );
}

/** Whether `a` comes before `b` in the document. */
function before(a: HTMLElement, b: HTMLElement): boolean {
  return Boolean(
    a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING
  );
}

const STEP_LABELS = [
  "Harness",
  "Model",
  "Reasoning Effort",
  "Execution Mode",
  "Agent",
  "Skills",
  "Additional Args",
] as const;

describe("PromptPropertiesDrawer Reasoning Effort picker", () => {
  beforeEach(() => {
    layout.narrow = false;
    resetStores();
  });
  afterEach(cleanup);

  function renderDrawer() {
    return render(
      <PromptPropertiesDrawer
        isOpen
        onClose={() => undefined}
        activePage={DRAWER_PAGES.HARNESS}
      />
    );
  }

  it("inherits by default and names what it inherits", () => {
    renderDrawer();
    expect(effortTrigger()).toHaveTextContent("Inherit (Harness default)");
    expect(
      useEditorStore.getState().properties.reasoningEffort
    ).toBeUndefined();
  });

  it("names a workflow value as the inherited one", () => {
    useSettingsStore
      .getState()
      .updateWorkflowProperty("reasoningEffort", "high");
    renderDrawer();
    expect(effortTrigger()).toHaveTextContent("Inherit (High)");
  });

  it("names a workflow Harness default over a settings default level", () => {
    setEffortDefault("high");
    useSettingsStore.getState().updateWorkflowProperty("reasoningEffort", null);
    renderDrawer();
    expect(effortTrigger()).toHaveTextContent("Inherit (Harness default)");
  });

  it("names the default of the step's own harness when it differs from the workflow's", () => {
    useSettingsStore
      .getState()
      .updateWorkflowProperty("harness", HARNESS_IDS.CLAUDE_CLI);
    useSettingsStore
      .getState()
      .updateGlobalSetting("harnessDefaultReasoningEfforts", {
        [HARNESS_IDS.CLAUDE_CLI]: "high",
        [HARNESS_IDS.COPILOT_CLI]: "low",
      });
    useEditorStore.getState().setProperty("harness", HARNESS_IDS.COPILOT_CLI);
    renderDrawer();
    // Like Model: the workflow's value doesn't reach another harness.
    expect(effortTrigger()).toHaveTextContent("Default (Low)");
  });

  it("clears the step's effort when its harness changes, like its model", () => {
    useEditorStore.getState().setProperty("reasoningEffort", "high");
    useEditorStore
      .getState()
      .setHarnessCascade(buildHarnessChangeCascade(HARNESS_IDS.CODEX_CLI));
    expect(useEditorStore.getState().properties.harness).toBe(
      HARNESS_IDS.CODEX_CLI
    );
    expect(
      useEditorStore.getState().properties.reasoningEffort
    ).toBeUndefined();
  });

  it("offers Inherit, None, No reasoning, then the harness's levels", () => {
    // On the workflow's harness, so the fallback entry is Inherit.
    useSettingsStore
      .getState()
      .updateWorkflowProperty("harness", HARNESS_IDS.COPILOT_CLI);
    useEditorStore.getState().setProperty("harness", HARNESS_IDS.COPILOT_CLI);
    renderDrawer();
    expect(openOptionLabels()).toEqual([
      "Inherit (Harness default)",
      "None (harness default)",
      "No reasoning",
      "Minimal",
      "Low",
      "Medium",
      "High",
      "Extra high",
      "Max",
    ]);
  });

  it("offers the step's model levels and names the model's default", () => {
    seedCodexModels();
    useEditorStore.getState().setProperty("harness", HARNESS_IDS.CODEX_CLI);
    useSettingsStore
      .getState()
      .updateWorkflowProperty("harness", HARNESS_IDS.CODEX_CLI);
    useEditorStore.getState().setProperty("model", "gpt-6.1-terra");
    renderDrawer();
    expect(openOptionLabels()).toEqual([
      "Inherit (Harness default)",
      "None (harness default: Low)",
      "Low",
      "Medium",
      "High",
      "Max",
      "Ultra",
    ]);
  });

  it("resolves the model through the workflow when the step sets none", () => {
    seedCodexModels();
    useSettingsStore
      .getState()
      .updateWorkflowProperty("harness", HARNESS_IDS.CODEX_CLI);
    useSettingsStore.getState().updateWorkflowProperty("model", "gpt-6-luna");
    renderDrawer();
    const labels = openOptionLabels();
    expect(labels).toContain("None (harness default: Medium)");
    expect(labels).toContain("No reasoning");
    expect(labels).not.toContain("High");
  });

  it("updates the options when the step's model changes", () => {
    seedCodexModels();
    useEditorStore.getState().setProperty("harness", HARNESS_IDS.CODEX_CLI);
    useEditorStore.getState().setProperty("model", "gpt-6.1-terra");
    renderDrawer();
    expect(openOptionLabels()).toContain("Ultra");
    fireEvent.click(effortTrigger());

    act(() => {
      useEditorStore.getState().setProperty("model", "gpt-6-luna");
    });
    const labels = openOptionLabels();
    expect(labels).not.toContain("Ultra");
    expect(labels).toContain("No reasoning");
    expect(labels).toContain("None (harness default: Medium)");
  });

  it("updates the options when the step's harness changes", () => {
    renderDrawer();
    act(() => {
      useEditorStore.getState().setProperty("harness", HARNESS_IDS.CLAUDE_CLI);
    });
    const claude = openOptionLabels();
    expect(claude).not.toContain("No reasoning");
    expect(claude).toContain("Extra high");
    fireEvent.click(effortTrigger());

    act(() => {
      useEditorStore.getState().setProperty("harness", HARNESS_IDS.COPILOT_CLI);
    });
    expect(openOptionLabels()).toContain("No reasoning");
  });

  it("marks a stored level the resolved model doesn't offer, and keeps it", () => {
    seedCodexModels();
    useEditorStore.getState().setProperty("harness", HARNESS_IDS.CODEX_CLI);
    useEditorStore.getState().setProperty("model", "gpt-6-luna");
    useEditorStore.getState().setProperty("reasoningEffort", "ultra");
    renderDrawer();
    expect(effortTrigger()).toHaveTextContent(
      "Ultra (not offered by this model)"
    );
    expect(openOptionLabels()).toContain("Ultra (not offered by this model)");
    expect(useEditorStore.getState().properties.reasoningEffort).toBe("ultra");
  });

  it("writes null for Harness default and none for No reasoning, distinctly", () => {
    renderDrawer();

    choose("None \\(harness default\\)");
    expect(useEditorStore.getState().properties.reasoningEffort).toBeNull();
    expect(effortTrigger()).toHaveTextContent("None (harness default)");

    choose("No reasoning");
    expect(useEditorStore.getState().properties.reasoningEffort).toBe("none");
    expect(effortTrigger()).toHaveTextContent("No reasoning");
    expect(effortTrigger()).not.toHaveTextContent("harness default");
  });

  it("writes a level and returns to inherit", () => {
    renderDrawer();
    choose("High");
    expect(useEditorStore.getState().properties.reasoningEffort).toBe("high");

    choose("Inherit \\(Harness default\\)");
    expect(
      useEditorStore.getState().properties.reasoningEffort
    ).toBeUndefined();
  });

  it("displays a stored level outside the known list and keeps it selectable", () => {
    useEditorStore.getState().setProperty("reasoningEffort", "turbo");
    renderDrawer();

    expect(effortTrigger()).toHaveTextContent("turbo");
    expect(openOptionLabels()).toContain("turbo (not offered by this model)");
    expect(useEditorStore.getState().properties.reasoningEffort).toBe("turbo");
  });

  it("resets to inherit with Reset all", () => {
    useEditorStore.getState().setProperty("reasoningEffort", "low");
    renderDrawer();
    fireEvent.click(
      screen.getByRole("button", { name: "Reset all to inherit" })
    );
    expect(
      useEditorStore.getState().properties.reasoningEffort
    ).toBeUndefined();
  });

  it("puts Reasoning Effort beside Execution Mode, in Harness Setup order, in wide layout", () => {
    useSettingsStore
      .getState()
      .updateGlobalSetting("stepColorMode", STEP_COLOR_MODES.HARNESS);
    renderDrawer();

    const labels = STEP_LABELS.map((text) =>
      screen.getByText(text, { selector: "label" })
    );
    labels.slice(1).forEach((label, index) => {
      expect(before(labels[index], label), STEP_LABELS[index + 1]).toBe(true);
    });

    const effortRow = labels[2].closest(".grid");
    expect(effortRow).not.toBeNull();
    expect(effortRow).toContainElement(labels[3]);
    // Reasoning Effort is the left column.
    expect(before(labels[2], labels[3])).toBe(true);

    const stepColor = screen.getByLabelText(/^Step Color, color:/);
    expect(before(labels[6], stepColor)).toBe(true);
  });

  it("keeps the same order, one field per row, in narrow layout", () => {
    layout.narrow = true;
    useSettingsStore
      .getState()
      .updateGlobalSetting("stepColorMode", STEP_COLOR_MODES.HARNESS);
    renderDrawer();

    const labels = STEP_LABELS.map((text) =>
      screen.getByText(text, { selector: "label" })
    );
    labels.slice(1).forEach((label, index) => {
      expect(before(labels[index], label), STEP_LABELS[index + 1]).toBe(true);
    });
    expect(labels[2].closest(".grid")).toBeNull();
    expect(
      before(labels[6], screen.getByLabelText(/^Step Color, color:/))
    ).toBe(true);
  });
});

describe("WorkflowPropertiesPanel Reasoning Effort picker", () => {
  beforeEach(() => {
    layout.narrow = false;
    resetStores();
  });
  afterEach(cleanup);

  it("shows the settings default and offers no Inherit", () => {
    render(<WorkflowPropertiesPanel />);
    expect(effortTrigger()).toHaveTextContent("None (harness default)");
    expect(openOptionLabels().some((label) => /Inherit/.test(label))).toBe(
      false
    );
  });

  it("shows a settings default level as the workflow's effective value", () => {
    setEffortDefault("high");
    render(<WorkflowPropertiesPanel />);
    expect(effortTrigger()).toHaveTextContent("High");
    expect(
      useSettingsStore.getState().workflowProperties.reasoningEffort
    ).toBeUndefined();
  });

  it("writes Harness default as null over a settings default level", () => {
    setEffortDefault("high");
    render(<WorkflowPropertiesPanel />);
    const setAsDefaultLinks = () =>
      screen.queryAllByText("Set as Default").length;
    const linksBefore = setAsDefaultLinks();

    choose("None \\(harness default\\)");
    expect(
      useSettingsStore.getState().workflowProperties.reasoningEffort
    ).toBeNull();
    expect(effortTrigger()).toHaveTextContent("None (harness default)");
    // The workflow now differs from the settings default, so it can become it.
    expect(setAsDefaultLinks()).toBe(linksBefore + 1);
  });

  it("keeps No reasoning distinct from Harness default", () => {
    useSettingsStore
      .getState()
      .updateWorkflowProperty("harness", HARNESS_IDS.COPILOT_CLI);
    render(<WorkflowPropertiesPanel />);

    choose("No reasoning");
    expect(useSettingsStore.getState().workflowProperties.reasoningEffort).toBe(
      "none"
    );
    expect(effortTrigger()).toHaveTextContent("No reasoning");

    choose("None \\(harness default\\)");
    expect(
      useSettingsStore.getState().workflowProperties.reasoningEffort
    ).toBeNull();
  });

  it("displays a stored level outside the known list", () => {
    useSettingsStore
      .getState()
      .updateWorkflowProperty("reasoningEffort", "turbo");
    render(<WorkflowPropertiesPanel />);
    expect(effortTrigger()).toHaveTextContent("turbo");
  });

  it("offers the workflow model's levels and its default", () => {
    seedCodexModels();
    useSettingsStore
      .getState()
      .updateWorkflowProperty("harness", HARNESS_IDS.CODEX_CLI);
    useSettingsStore
      .getState()
      .updateWorkflowProperty("model", "gpt-6.1-terra");
    render(<WorkflowPropertiesPanel />);
    expect(openOptionLabels()).toEqual([
      "None (harness default: Low)",
      "Low",
      "Medium",
      "High",
      "Max",
      "Ultra",
    ]);
  });

  it("updates the options when the workflow's model or harness changes", () => {
    seedCodexModels();
    useSettingsStore
      .getState()
      .updateWorkflowProperty("harness", HARNESS_IDS.CODEX_CLI);
    useSettingsStore
      .getState()
      .updateWorkflowProperty("model", "gpt-6.1-terra");
    render(<WorkflowPropertiesPanel />);
    expect(openOptionLabels()).toContain("Ultra");
    fireEvent.click(effortTrigger());

    act(() => {
      useSettingsStore.getState().updateWorkflowProperty("model", "gpt-6-luna");
    });
    const luna = openOptionLabels();
    expect(luna).not.toContain("Ultra");
    expect(luna).toContain("No reasoning");
    expect(luna).toContain("None (harness default: Medium)");
    fireEvent.click(effortTrigger());

    act(() => {
      useSettingsStore
        .getState()
        .updateWorkflowProperty("harness", HARNESS_IDS.CLAUDE_CLI);
      useSettingsStore.getState().updateWorkflowProperty("model", undefined);
    });
    const claude = openOptionLabels();
    expect(claude).not.toContain("No reasoning");
    expect(claude).toContain("Extra high");
  });

  it("marks a stored level the model doesn't offer, and keeps it", () => {
    seedCodexModels();
    useSettingsStore
      .getState()
      .updateWorkflowProperty("harness", HARNESS_IDS.CODEX_CLI);
    useSettingsStore.getState().updateWorkflowProperty("model", "gpt-6-luna");
    useSettingsStore
      .getState()
      .updateWorkflowProperty("reasoningEffort", "ultra");
    render(<WorkflowPropertiesPanel />);
    expect(effortTrigger()).toHaveTextContent(
      "Ultra (not offered by this model)"
    );
    expect(useSettingsStore.getState().workflowProperties.reasoningEffort).toBe(
      "ultra"
    );
  });

  it.each([
    ["wide", false],
    ["narrow", true],
  ])(
    "orders Harness Setup with Reasoning Effort after Model in %s layout",
    (_n, narrow) => {
      layout.narrow = narrow;
      render(<WorkflowPropertiesPanel />);

      const labels = [
        "Harness",
        "Model",
        "Reasoning Effort",
        "Execution Mode",
        "Agent",
      ].map((text) => screen.getByText(text, { selector: "label" }));
      labels.slice(1).forEach((label, index) => {
        expect(before(labels[index], label)).toBe(true);
      });
      if (!narrow) {
        expect(labels[2].closest(".grid")).toContainElement(labels[3]);
      }
    }
  );
});
