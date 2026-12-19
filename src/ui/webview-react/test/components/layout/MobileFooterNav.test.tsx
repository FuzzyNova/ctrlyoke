import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MobileFooterNav } from "@components/layout/MobileFooterNav";
import { useSettingsStore } from "@store/settingsStore";
import { useUiStore } from "@store/uiStore";
import { useWorkflowStore } from "@store/workflowStore";
import { EXECUTION_STATES, MESSAGE_TYPES } from "@/types/messages";
import { DRAWER_PAGES } from "@/types/drawerPages";
import {
  HARNESS_IDS,
  PANEL_SHORTCUT_TARGETS,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "@root/types/DashboardConstants";
import { withPanelShortcutHint } from "@utils/platform";
import { harnessIconSrc } from "../../fixtures/harnessIconSrc";

const postMessage = vi.fn();

function mockMatchMedia(coarsePointer: boolean) {
  vi.mocked(window.matchMedia).mockImplementation((query) => ({
    matches: query.includes("pointer: coarse") ? coarsePointer : false,
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
}

/** A pull tab's own content, not the invisible copy of the other tab's. */
function faceOf(tab: HTMLElement): HTMLElement {
  const face = tab.querySelector<HTMLElement>(
    tab.querySelector("[data-pull-tab-mirror]")
      ? ":scope > span > span:not([data-pull-tab-mirror]) > span"
      : ":scope > span"
  );
  if (!face) throw new Error("pull tab has no face");
  return face;
}

/** The invisible copy of the Steps tab's content that sizes the other tab. */
function mirrorOf(tab: HTMLElement): HTMLElement {
  const mirror = tab.querySelector<HTMLElement>("[data-pull-tab-mirror]");
  if (!mirror) throw new Error("pull tab has no mirror");
  return mirror;
}

function renderFooter() {
  const onToggleMobileSteps = vi.fn();
  const onToggleMobileWorkflowProps = vi.fn();
  render(
    <>
      <input aria-label="Text field" />
      <input type="checkbox" aria-label="Checkbox" />
      <MobileFooterNav
        onToggleMobileSteps={onToggleMobileSteps}
        onToggleMobileWorkflowProps={onToggleMobileWorkflowProps}
      />
    </>
  );
  return { onToggleMobileSteps, onToggleMobileWorkflowProps };
}

describe("MobileFooterNav", () => {
  beforeEach(() => {
    useWorkflowStore.getState().resetWorkflow();
    useUiStore.getState().resetUi();
    postMessage.mockReset();
    Object.defineProperty(window, "vscodeApi", {
      configurable: true,
      value: { postMessage, getState: vi.fn(), setState: vi.fn() },
    });
    useWorkflowStore.getState().loadWorkflow({
      fileName: "workflow.ctrlyoke.json",
      workflowName: "Footer",
      steps: [{ prompt: "first" }],
      executionState: EXECUTION_STATES.IDLE,
    });
    useUiStore.setState({
      displayedViewAddress: {
        workflowKey: "workflow-a" as never,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
      },
      displayedDefinitionRevision: 2,
      displayedDescriptorRevision: 5,
    });
    mockMatchMedia(false);
  });

  afterEach(() => {
    cleanup();
  });

  it("puts Steps left, Run / Pause / Stop in the middle and Properties right", () => {
    renderFooter();

    const footer = screen.getByRole("contentinfo", {
      name: "Workflow controls",
    });
    const labels = Array.from(footer.querySelectorAll("button")).map((b) =>
      b.getAttribute("aria-label")
    );
    expect(labels).toEqual([
      "Toggle steps panel, 1 step",
      "Run",
      "Pause",
      "Stop",
      "Workflow Properties: Antigravity CLI",
    ]);
  });

  it("runs the draft from its Run button", () => {
    renderFooter();

    fireEvent.click(screen.getByRole("button", { name: "Run" }));

    expect(postMessage).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.EXECUTE_DRAFT,
      address: {
        workflowKey: "workflow-a",
        kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
      },
      expectedDefinitionRevision: 2,
      expectedDescriptorRevision: 5,
    });
  });

  it("toggles the drawers and shows which one is open", () => {
    useUiStore.setState({ mobileStepsOpen: true });
    const { onToggleMobileSteps, onToggleMobileWorkflowProps } = renderFooter();

    const steps = screen.getByRole("button", {
      name: "Toggle steps panel, 1 step",
    });
    expect(steps).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(steps);
    fireEvent.click(
      screen.getByRole("button", {
        name: "Workflow Properties: Antigravity CLI",
      })
    );

    expect(onToggleMobileSteps).toHaveBeenCalledTimes(1);
    expect(onToggleMobileWorkflowProps).toHaveBeenCalledTimes(1);
  });

  it("hides on a touchscreen while a text field has focus", () => {
    mockMatchMedia(true);
    renderFooter();
    const footer = screen.getByRole("contentinfo", {
      name: "Workflow controls",
    });
    expect(footer).not.toHaveClass("hidden");

    act(() => screen.getByRole("textbox", { name: "Text field" }).focus());
    expect(footer).toHaveClass("hidden");

    // A checkbox brings up no keyboard.
    act(() => screen.getByRole("checkbox", { name: "Checkbox" }).focus());
    expect(footer).not.toHaveClass("hidden");
  });

  it("stays visible with a mouse even while a text field has focus", () => {
    renderFooter();

    act(() => screen.getByRole("textbox", { name: "Text field" }).focus());

    expect(
      screen.getByRole("contentinfo", { name: "Workflow controls" })
    ).not.toHaveClass("hidden");
  });

  describe("step count on the Steps pull tab", () => {
    function stepsTab(): HTMLElement {
      return screen.getByRole("button", { name: /^Toggle steps panel/ });
    }

    it("shows the total after the steps icon while idle", () => {
      renderFooter();

      const face = faceOf(stepsTab());
      expect(within(face).getByTestId("step-progress-count")).toHaveTextContent(
        /^1$/
      );
      expect(face.firstElementChild).toHaveClass("codicon-list-ordered");
    });

    it("shows completed over total and bumps when a prompt is queued mid-run", () => {
      useWorkflowStore.getState().loadWorkflow({
        fileName: "workflow.ctrlyoke.json",
        workflowName: "Footer",
        steps: [{ prompt: "first" }, { prompt: "second" }],
        executionState: EXECUTION_STATES.RUNNING,
        currentStep: 1,
      });
      renderFooter();
      expect(stepsTab()).toHaveAccessibleName(
        "Toggle steps panel, 1 of 2 done"
      );

      act(() =>
        useWorkflowStore
          .getState()
          .setPrompts([
            ...useWorkflowStore.getState().steps,
            { prompt: "queued" },
          ])
      );

      const count = within(faceOf(stepsTab())).getByTestId(
        "step-progress-count"
      );
      expect(count).toHaveTextContent(/^1\/3$/);
      expect(count).toHaveClass("animate-count-bump");
    });

    it("grows both tabs together so they stay symmetrical", () => {
      renderFooter();
      const propertiesTab = screen.getByRole("button", {
        name: /^Workflow Properties: /,
      });

      // jsdom measures 0px, so the footer reads as narrow: the 54px tabs. The
      // width is a minimum, so a long count can grow them.
      for (const tab of [stepsTab(), propertiesTab]) {
        expect(tab).toHaveStyle({ minWidth: "54px" });
        expect(tab.style.width).toBe("");
      }
      // The Properties tab holds an invisible copy of the Steps tab's content,
      // so it grows with the count. Its own icons always fit the minimum, so
      // the Steps tab needs no copy of them.
      expect(stepsTab().querySelector("[data-pull-tab-mirror]")).toBeNull();
      expect(mirrorOf(propertiesTab)).toHaveClass("invisible");
      expect(mirrorOf(propertiesTab)).toHaveAttribute("aria-hidden", "true");
      expect(
        within(mirrorOf(propertiesTab)).getByTestId("step-progress-count")
      ).toHaveTextContent(/^1$/);
    });

    it("lets the run controls shrink to make room for wide tabs", () => {
      renderFooter();

      const group = screen.getByRole("group", {
        name: "Workflow execution controls",
      });
      expect(group).toHaveClass("shrink", "min-w-0");
      expect(group.parentElement).not.toHaveClass("shrink-0");
    });
  });

  describe("workflow harness icon on the Properties pull tab", () => {
    beforeEach(() => {
      useSettingsStore.getState().resetSettings();
      // resetSettings keeps the global settings, so an earlier test's global
      // harness would otherwise leak into the fallback cases below.
      useSettingsStore
        .getState()
        .updateGlobalSetting("harness", HARNESS_IDS.ANTIGRAVITY_CLI);
    });

    function propertiesTab(): HTMLElement {
      return screen.getByRole("button", { name: /^Workflow Properties: / });
    }

    it("shows the effective harness icon after the settings icon", () => {
      renderFooter();

      const tab = propertiesTab();
      expect(faceOf(tab).firstElementChild).toHaveClass("codicon-settings");
      expect(faceOf(tab).lastElementChild).toHaveAttribute(
        "src",
        harnessIconSrc(HARNESS_IDS.ANTIGRAVITY_CLI)
      );
    });

    it("follows the workflow's harness when it changes", () => {
      renderFooter();
      expect(propertiesTab()).toHaveAccessibleName(
        "Workflow Properties: Antigravity CLI"
      );

      act(() => {
        useSettingsStore
          .getState()
          .updateWorkflowProperty("harness", HARNESS_IDS.CODEX_CLI);
      });

      expect(propertiesTab()).toHaveAccessibleName(
        "Workflow Properties: Codex"
      );
      expect(faceOf(propertiesTab()).lastElementChild).toHaveAttribute(
        "src",
        harnessIconSrc(HARNESS_IDS.CODEX_CLI)
      );
    });

    it("falls back to the settings default when the workflow has no harness", () => {
      renderFooter();

      act(() => {
        useSettingsStore
          .getState()
          .updateGlobalSetting("harness", HARNESS_IDS.CLAUDE_CLI);
      });

      expect(propertiesTab()).toHaveAccessibleName(
        "Workflow Properties: Claude Code"
      );
      expect(faceOf(propertiesTab()).lastElementChild).toHaveAttribute(
        "src",
        harnessIconSrc(HARNESS_IDS.CLAUDE_CLI)
      );
    });

    it("opens the drawer without changing the page it last showed", () => {
      useUiStore.setState({
        workflowPropertiesActivePage: DRAWER_PAGES.PERMISSIONS,
      });
      const { onToggleMobileSteps, onToggleMobileWorkflowProps } =
        renderFooter();

      fireEvent.click(propertiesTab());

      expect(onToggleMobileWorkflowProps).toHaveBeenCalledTimes(1);
      expect(onToggleMobileSteps).not.toHaveBeenCalled();
      expect(useUiStore.getState().workflowPropertiesActivePage).toBe(
        DRAWER_PAGES.PERMISSIONS
      );
    });

    it("keeps the panel shortcut hint in the tooltip", () => {
      renderFooter();

      expect(propertiesTab().getAttribute("title")).toMatch(
        /^Workflow Properties: Antigravity CLI \(.+\)$/
      );
      expect(propertiesTab()).toHaveAttribute(
        "title",
        withPanelShortcutHint(
          "Workflow Properties: Antigravity CLI",
          PANEL_SHORTCUT_TARGETS.WORKFLOW_PROPERTIES
        )
      );
    });
  });
});
