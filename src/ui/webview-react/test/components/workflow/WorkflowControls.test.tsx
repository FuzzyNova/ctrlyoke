/**
 * Tests for WorkflowControls.
 *
 * WorkflowControls depends on:
 *   - workflowStore (fileName, prompts)
 *   - useVsCodeApi (postMessage)
 *
 * Strategy: set store state before each test, assert postMessage calls.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { WorkflowControls } from "@components/workflow/WorkflowControls";
import { useWorkflowStore } from "@store/workflowStore";
import { useUiStore } from "@store/uiStore";
import { MESSAGE_TYPES } from "@/types/messages";
import {
  APPEND_MODES,
  QUEUE_POSITION,
  SUB_WORKFLOW_QUEUE_LABELS,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "@root/types/DashboardConstants";

// The vscode mock is set up in test/setup.ts (window.vscodeApi).
// We just need a reference to the postMessage spy.
const postMessageSpy = vi.fn();

beforeEach(() => {
  useWorkflowStore.getState().resetWorkflow();
  useWorkflowStore.temporal.getState().clear();
  useUiStore.setState({
    displayedViewAddress: null,
    displayedDefinitionRevision: null,
    displayedDescriptorRevision: null,
  });
  // Reset the vscodeApi mock on each test
  (
    window.vscodeApi as unknown as { postMessage: ReturnType<typeof vi.fn> }
  ).postMessage = postMessageSpy;
  postMessageSpy.mockClear();
});

describe("WorkflowControls — New button", () => {
  it("renders a 'New' button", () => {
    render(<WorkflowControls />);
    expect(screen.getByText("New")).toBeInTheDocument();
  });

  it("posts CLEAR_WORKFLOW when 'New' button clicked", async () => {
    const user = userEvent.setup();
    render(<WorkflowControls />);
    await user.click(screen.getByRole("button", { name: /New/i }));
    expect(postMessageSpy).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.CLEAR_WORKFLOW,
    });
  });

  // The name field must be focused inside the tap for iOS to raise the
  // keyboard, so the click itself asks WorkflowSwitcher to start naming.
  it("requests workflow naming within the click", async () => {
    const user = userEvent.setup();
    render(<WorkflowControls />);
    const before = useUiStore.getState().newWorkflowNamingRequest;
    await user.click(screen.getByRole("button", { name: /New/i }));
    expect(useUiStore.getState().newWorkflowNamingRequest).toBe(before + 1);
  });
});

describe("WorkflowControls — dropdown options", () => {
  it("opens the dropdown", async () => {
    const user = userEvent.setup();
    render(<WorkflowControls />);
    // The split button dropdown toggle — labeled with dropdownAriaLabel
    const dropdownToggle = screen.getByRole("button", {
      name: /Open workflow menu/i,
    });
    await user.click(dropdownToggle);
    expect(
      screen.getByRole("option", { name: /New From Template/i })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("option", { name: /Load from File/i })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("option", { name: /Import Run/i })
    ).toBeInTheDocument();
  });

  it("posts NEW_WORKFLOW when 'New From Template' clicked", async () => {
    const user = userEvent.setup();
    render(<WorkflowControls />);
    await user.click(
      screen.getByRole("button", { name: /Open workflow menu/i })
    );
    await user.click(
      screen.getByRole("option", { name: /New From Template/i })
    );
    expect(postMessageSpy).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.NEW_WORKFLOW,
    });
  });

  it("posts SELECT_FILE when 'Load from File' clicked", async () => {
    const user = userEvent.setup();
    render(<WorkflowControls />);
    await user.click(
      screen.getByRole("button", { name: /Open workflow menu/i })
    );
    await user.click(screen.getByRole("option", { name: /Load from File/i }));
    expect(postMessageSpy).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.SELECT_FILE,
    });
  });

  it("'Append Steps from File' is disabled when no workflow is loaded", async () => {
    const user = userEvent.setup();
    render(<WorkflowControls />);
    await user.click(
      screen.getByRole("button", { name: /Open workflow menu/i })
    );
    const queueItem = screen.getByRole("option", {
      name: /Append Steps from File/i,
    });
    // The SplitButton option with disabled:true should render as disabled
    expect(queueItem).toBeDisabled();
  });

  it("posts APPEND_FILE when 'Append Steps from File' clicked with a loaded workflow", async () => {
    const user = userEvent.setup();
    // Set a fileName so hasQueue = true
    useWorkflowStore.setState({ fileName: "/path/to/workflow.yaml" });
    render(<WorkflowControls />);
    await user.click(
      screen.getByRole("button", { name: /Open workflow menu/i })
    );
    await user.click(
      screen.getByRole("option", { name: /Append Steps from File/i })
    );
    expect(postMessageSpy).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.APPEND_FILE,
    });
  });

  it("'Append as Sub-workflow' is disabled when no workflow is loaded", async () => {
    const user = userEvent.setup();
    render(<WorkflowControls />);
    await user.click(
      screen.getByRole("button", { name: /Open workflow menu/i })
    );
    expect(
      screen.getByRole("option", {
        name: SUB_WORKFLOW_QUEUE_LABELS.appendAsSubWorkflow,
      })
    ).toBeDisabled();
  });

  it("asks the native picker to queue a file as a sub-workflow on the displayed run", async () => {
    const user = userEvent.setup();
    useWorkflowStore.setState({ fileName: "/path/to/workflow.yaml" });
    useUiStore.setState({
      displayedViewAddress: {
        workflowKey: "wf-1" as never,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: "run-1" as never,
      },
      displayedDefinitionRevision: 2,
      displayedDescriptorRevision: 5,
    });
    render(<WorkflowControls />);
    await user.click(
      screen.getByRole("button", { name: /Open workflow menu/i })
    );
    // The run is not continued, so the label does not change on a run.
    expect(screen.queryByText(/Continue as Sub-workflow/i)).toBeNull();
    await user.click(
      screen.getByRole("option", {
        name: SUB_WORKFLOW_QUEUE_LABELS.appendAsSubWorkflow,
      })
    );
    await user.click(screen.getByText(SUB_WORKFLOW_QUEUE_LABELS.browseFile));
    expect(postMessageSpy).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.APPEND_FILE,
      appendMode: APPEND_MODES.SUB_WORKFLOW,
      position: QUEUE_POSITION.END,
      mutation: {
        address: {
          workflowKey: "wf-1",
          kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
          runRef: "run-1",
        },
        expectedDefinitionRevision: 2,
        expectedDescriptorRevision: 5,
      },
    });
  });

  it("keeps the 'Append Steps from File...' label and attaches the run mutation when a promoted run is displayed", async () => {
    const user = userEvent.setup();
    useWorkflowStore.setState({ fileName: "/path/to/workflow.yaml" });
    useUiStore.setState({
      displayedViewAddress: {
        workflowKey: "wf-1" as never,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: "run-1" as never,
      },
      displayedDefinitionRevision: 2,
      displayedDescriptorRevision: 5,
    });
    render(<WorkflowControls />);
    await user.click(
      screen.getByRole("button", { name: /Open workflow menu/i })
    );
    // The run is not continued, so the label does not change on a run.
    expect(screen.queryByText(/Continue from File/i)).not.toBeInTheDocument();

    await user.click(
      screen.getByRole("option", { name: /Append Steps from File/i })
    );
    expect(postMessageSpy).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.APPEND_FILE,
      mutation: {
        address: {
          workflowKey: "wf-1",
          kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
          runRef: "run-1",
        },
        expectedDefinitionRevision: 2,
        expectedDescriptorRevision: 5,
      },
    });
  });

  it("restores focus to the split-button dropdown trigger after Duplicate", async () => {
    const user = userEvent.setup();
    useUiStore.setState({
      displayedViewAddress: {
        workflowKey: "wf-1" as never,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
      },
    });
    render(<WorkflowControls />);
    const trigger = screen.getByRole("button", { name: /Open workflow menu/i });
    await user.click(trigger);
    await user.click(
      screen.getByRole("option", { name: /Duplicate Workflow/i })
    );

    expect(useUiStore.getState().duplicateWorkflowDialogData?.invoker).toBe(
      trigger
    );
    act(() => useUiStore.getState().closeDuplicateWorkflowDialog());
    expect(document.activeElement).toBe(trigger);
  });
});
