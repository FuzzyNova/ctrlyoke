import { cleanup, fireEvent, render, screen } from "@testing-library/react";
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
import {
  REASONING_EFFORT_LEVELS,
  STEP_COLOR_MODES,
} from "@root/types/DashboardConstants";

const layout = vi.hoisted(() => ({ narrow: false }));

vi.mock("@hooks/useElementNarrow", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@hooks/useElementNarrow")>()),
  useElementNarrow: () => [() => undefined, layout.narrow] as const,
}));

function resetStores(): void {
  useEditorStore.getState().resetEditor();
  useSettingsStore.getState().resetSettings();
  useUiStore.getState().resetUi();
  useWorkflowStore.getState().resetWorkflow();
  useExecutionPreviewStore.getState().reset();
  useSecretRegistryStore.getState().resetSecretRegistry();
}

/** The Effort trigger, whatever its current value is. */
function effortTrigger(): HTMLElement {
  return screen.getByRole("button", { name: /^Effort/ });
}

/** Visible option labels of the open Effort list, in order. */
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
  "Effort",
  "Execution Mode",
  "Agent",
  "Skills",
  "Additional Args",
] as const;

describe("PromptPropertiesDrawer Effort picker", () => {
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

  it("offers Inherit, Harness default, No reasoning, then the known levels", () => {
    renderDrawer();
    const labels = openOptionLabels();
    expect(labels.slice(0, 3)).toEqual([
      expect.stringContaining("Inherit"),
      "Harness default",
      "No reasoning",
    ]);
    expect(labels).toHaveLength(2 + REASONING_EFFORT_LEVELS.length + 1 - 1);
    expect(labels).toContain("High");
  });

  it("writes null for Harness default and none for No reasoning, distinctly", () => {
    renderDrawer();

    choose("Harness default");
    expect(useEditorStore.getState().properties.reasoningEffort).toBeNull();
    expect(effortTrigger()).toHaveTextContent("Harness default");

    choose("No reasoning");
    expect(useEditorStore.getState().properties.reasoningEffort).toBe("none");
    expect(effortTrigger()).toHaveTextContent("No reasoning");
    expect(effortTrigger()).not.toHaveTextContent("Harness default");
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
    expect(openOptionLabels()).toContain("turbo");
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

  it("puts Effort beside Execution Mode, in Harness Setup order, in wide layout", () => {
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
    // Effort is the left column.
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

describe("WorkflowPropertiesPanel Effort picker", () => {
  beforeEach(() => {
    layout.narrow = false;
    resetStores();
  });
  afterEach(cleanup);

  it("starts at Inherit and writes Harness default as null", () => {
    render(<WorkflowPropertiesPanel />);
    expect(effortTrigger()).toHaveTextContent("Inherit (Harness default)");

    choose("Harness default");
    expect(
      useSettingsStore.getState().workflowProperties.reasoningEffort
    ).toBeNull();
  });

  it("keeps No reasoning distinct and clears back to inherit", () => {
    render(<WorkflowPropertiesPanel />);

    choose("No reasoning");
    expect(useSettingsStore.getState().workflowProperties.reasoningEffort).toBe(
      "none"
    );
    expect(effortTrigger()).toHaveTextContent("No reasoning");

    choose("Inherit \\(Harness default\\)");
    expect(
      useSettingsStore.getState().workflowProperties.reasoningEffort
    ).toBeUndefined();
  });

  it("displays a stored level outside the known list", () => {
    useSettingsStore
      .getState()
      .updateWorkflowProperty("reasoningEffort", "turbo");
    render(<WorkflowPropertiesPanel />);
    expect(effortTrigger()).toHaveTextContent("turbo");
  });

  it.each([
    ["wide", false],
    ["narrow", true],
  ])(
    "orders Harness Setup with Effort after Model in %s layout",
    (_n, narrow) => {
      layout.narrow = narrow;
      render(<WorkflowPropertiesPanel />);

      const labels = [
        "Harness",
        "Model",
        "Effort",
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
