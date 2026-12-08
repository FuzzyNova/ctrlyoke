import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WorkflowPropertiesPanel } from "@components/layout/WorkflowPropertiesPanel";
import { useEditorStore } from "@store/editorStore";
import { useSettingsStore } from "@store/settingsStore";
import { useUiStore } from "@store/uiStore";
import { useWorkflowStore } from "@store/workflowStore";
import { useSecretRegistryStore } from "@store/secretRegistryStore";
import { DRAWER_PAGES, knownDrawerPageOrDefault } from "@/types/drawerPages";

function resetStores(page: string = DRAWER_PAGES.HARNESS): void {
  useWorkflowStore.getState().resetWorkflow();
  useWorkflowStore.temporal.getState().clear();
  useEditorStore.getState().resetEditor();
  useSettingsStore.getState().resetSettings();
  useSettingsStore.setState({ fullGlobalSettings: null });
  useUiStore.getState().resetUi();
  useUiStore.setState({
    settingsCollapsed: false,
    workflowPropertiesActivePage: page as never,
  });
  useSecretRegistryStore.getState().resetSecretRegistry();
}

const selected = (name: string) =>
  screen.getByRole("tab", { name }).getAttribute("aria-selected") === "true";

describe("WorkflowPropertiesPanel Definitions page and Session group", () => {
  beforeEach(() => resetStores());
  afterEach(cleanup);

  it("keeps six tabs, with Definitions in Context's old slot", () => {
    render(<WorkflowPropertiesPanel />);
    expect(
      screen.getAllByRole("tab").map((tab) => tab.getAttribute("aria-label"))
    ).toEqual([
      "Harness",
      "Definitions",
      "Validation",
      "MCP",
      "Hooks",
      "Permissions",
    ]);
  });

  it("draws the Definitions tab with its custom icon and Harness with the harness logo", () => {
    render(<WorkflowPropertiesPanel />);
    expect(
      screen
        .getByRole("tab", { name: "Definitions" })
        .querySelector(".custom-icon.icon-definitions")
    ).not.toBeNull();
    const harnessTab = screen.getByRole("tab", { name: "Harness" });
    expect(harnessTab.querySelector(".custom-icon")).toBeNull();
    expect(harnessTab.querySelector("svg, img")).not.toBeNull();
  });

  it("opens a saved `context` page on Harness", () => {
    expect(knownDrawerPageOrDefault("context")).toBe(DRAWER_PAGES.HARNESS);
    useUiStore.setState({ workflowPropertiesActivePage: "context" as never });
    render(<WorkflowPropertiesPanel />);
    expect(selected("Harness")).toBe(true);
  });

  it("shows Resume Session, Session ID and Prior Context on Harness, after Execution Mode and before Worktree", () => {
    render(<WorkflowPropertiesPanel />);
    expect(screen.getByText("Session")).toBeInTheDocument();
    const resume = document.getElementById("settings-resume-session")!;
    const sessionId = document.getElementById("settings-session-id")!;
    const prior = document.getElementById("settings-prior-context")!;
    const exec = document.getElementById("settings-execution-mode")!;
    const worktree = document.getElementById("settings-worktree-mode")!;
    expect(resume && sessionId && prior && exec && worktree).toBeTruthy();
    const before = (a: Element, b: Element) =>
      Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(before(exec, resume)).toBe(true);
    expect(before(prior, worktree)).toBe(true);
  });

  it("moves Worktree presets off Harness and Session controls off Definitions", () => {
    render(<WorkflowPropertiesPanel />);
    expect(document.getElementById("settings-worktree-presets")).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "Definitions" }));
    expect(document.getElementById("settings-resume-session")).toBeNull();
    expect(document.getElementById("settings-prior-context")).toBeNull();
  });

  it("lists Variables, then a Presets heading with Condition, Worktree and Step presets", () => {
    render(<WorkflowPropertiesPanel />);
    fireEvent.click(screen.getByRole("tab", { name: "Definitions" }));
    expect(
      screen.getByRole("heading", { name: "Presets" })
    ).toBeInTheDocument();
    const ids = [
      "settings-condition-presets",
      "settings-worktree-presets",
      "settings-step-presets",
    ].map((id) => document.getElementById(id)!);
    expect(ids.every(Boolean)).toBe(true);
    const variables = screen.getByLabelText("Variables");
    const heading = screen.getByRole("heading", { name: "Presets" });
    const follows = (a: Element, b: Element) =>
      Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(follows(variables, heading)).toBe(true);
    expect(follows(heading, ids[0])).toBe(true);
    expect(follows(ids[0], ids[1])).toBe(true);
    expect(follows(ids[1], ids[2])).toBe(true);
  });

  it("leaves pre/end conditions, Error Behavior, Quota Guard and Max Steps on Validation", () => {
    render(<WorkflowPropertiesPanel />);
    fireEvent.click(screen.getByRole("tab", { name: "Validation" }));
    expect(
      screen.getByRole("button", { name: /^Pre-Condition, property/ })
    ).toBeInTheDocument();
    expect(screen.getByText("Error Behavior")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /property maxSteps/ })
    ).toBeTruthy();
    expect(document.getElementById("settings-condition-presets")).toBeNull();
    expect(document.getElementById("settings-step-presets")).toBeNull();
  });

  it("opens Definitions for a worktree preset reveal and a condition preset reveal", () => {
    render(<WorkflowPropertiesPanel />);
    act(() => {
      useUiStore.getState().revealWorktreePresets(undefined, { mobile: false });
    });
    expect(selected("Definitions")).toBe(true);
    expect(
      document
        .getElementById("settings-worktree-presets")
        ?.getAttribute("aria-expanded")
    ).toBe("true");

    fireEvent.click(screen.getByRole("tab", { name: "Harness" }));
    act(() => {
      useUiStore
        .getState()
        .revealConditionPresets(undefined, { mobile: false });
    });
    expect(selected("Definitions")).toBe(true);
  });

  it("links Manage presets from the Worktree field and the condition fields", () => {
    render(<WorkflowPropertiesPanel />);
    fireEvent.click(
      screen.getByRole("button", { name: "Manage worktree presets" })
    );
    expect(selected("Definitions")).toBe(true);
    expect(
      document
        .getElementById("settings-worktree-presets")
        ?.getAttribute("aria-expanded")
    ).toBe("true");

    fireEvent.click(screen.getByRole("tab", { name: "Validation" }));
    const links = screen.getAllByRole("button", {
      name: "Manage condition presets",
    });
    expect(links).toHaveLength(2);
    fireEvent.click(links[0]);
    expect(selected("Definitions")).toBe(true);
    expect(
      document
        .getElementById("settings-condition-presets")
        ?.getAttribute("aria-expanded")
    ).toBe("true");
  });

  it("keeps Open library on each preset section header", () => {
    render(<WorkflowPropertiesPanel />);
    fireEvent.click(screen.getByRole("tab", { name: "Definitions" }));
    expect(
      screen.getAllByRole("button", { name: "Open library" })
    ).toHaveLength(3);
  });

  it("opens the step preset library card from its section header", () => {
    useUiStore.setState({ globalSettingsOpen: false });
    render(<WorkflowPropertiesPanel />);
    fireEvent.click(screen.getByRole("tab", { name: "Definitions" }));
    // Condition, Worktree, then Step presets.
    fireEvent.click(screen.getAllByRole("button", { name: "Open library" })[2]);
    const state = useUiStore.getState();
    expect(state.globalSettingsOpen).toBe(true);
    expect(state.globalSettingsRevealRequest).toMatchObject({
      id: "landmark:definitions.stepPresets",
      page: "definitions",
    });
  });
});
