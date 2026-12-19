import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MobileFooterNav } from "@components/layout/MobileFooterNav";
import { useUiStore } from "@store/uiStore";
import { useWorkflowStore } from "@store/workflowStore";
import { EXECUTION_STATES, MESSAGE_TYPES } from "@/types/messages";
import { WORKFLOW_VIEW_ADDRESS_KIND } from "@root/types/DashboardConstants";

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
      "Toggle steps panel",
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

    const steps = screen.getByRole("button", { name: "Toggle steps panel" });
    expect(steps).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(steps);
    fireEvent.click(
      screen.getByRole("button", { name: "Workflow Properties: Antigravity CLI" })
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
});
