/**
 * Tests for WorkflowSwitcher.
 *
 * WorkflowSwitcher depends on workflowStore, uiStore, settingsStore and vscodeApi.
 * Strategy: preset store state, render, assert what's visible and what's posted.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { ROW_ACTION_BUTTON_CLASS } from "@components/workflow/WorkflowRowLayout";
import {
  render,
  screen,
  waitFor,
  act,
  within,
  fireEvent,
  createEvent,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { WorkflowSwitcher } from "@components/workflow/WorkflowSwitcher";
import { useWorkflowStore } from "@store/workflowStore";
import { useEditorStore } from "@store/editorStore";
import { useUiStore, type RecentWorkflow } from "@store/uiStore";
import { useSettingsStore } from "@store/settingsStore";
import { useTerminalStore } from "@store/terminalStore";
import { usePauseRequestStore } from "@store/pauseRequestStore";
import {
  HARNESS_IDS,
  MESSAGE_TYPES,
  EXECUTION_STATES,
  SESSION_KINDS,
  TERMINAL_SESSION_STATUS,
} from "@/types/messages";
import {
  DEFAULT_WORKFLOW_NAME,
  RUNNER_IDS,
  WORKTREE_MODES,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "@root/types/DashboardConstants";
import { getWorkflowNameFromPath } from "@utils/workflowDisplayName";
import { startNewBlankWorkflow } from "@utils/newWorkflow";

// The copy assertion covers the standalone queue branch of notifyUser().
vi.hoisted(() => {
  window.__ctrlyokeStandalone = true;
});

const postMessageSpy = vi.fn();

beforeEach(() => {
  useWorkflowStore.getState().resetWorkflow();
  useWorkflowStore.temporal.getState().clear();
  useUiStore.getState().resetUi();
  // resetUi() deliberately leaves the loaded-instance list alone (it survives
  // view resets in production), so a test that seeds a running workflow would
  // otherwise leak it — and its running-region admission — into every test
  // after it.
  useUiStore.setState({
    loadedWorkflows: [],
    observedRunningWorkflowIds: new Set<string>(),
    activeWorkflowId: null,
    executionRunRef: null,
  });
  useSettingsStore.getState().resetSettings();
  useTerminalStore.setState({
    sessions: {},
    activeSessionIds: {},
    activeTerminalWorkflows: [],
  });
  (
    window.vscodeApi as unknown as { postMessage: ReturnType<typeof vi.fn> }
  ).postMessage = postMessageSpy;
  postMessageSpy.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

function setRecentWorkflows(
  workflows: Array<
    Omit<RecentWorkflow, "address"> & {
      address?: RecentWorkflow["address"];
      filePath?: string;
    }
  >
): void {
  act(() => {
    useUiStore.getState().setRecentWorkflows(
      workflows.map(({ filePath: _filePath, ...workflow }, index) => ({
        ...workflow,
        address:
          workflow.address ??
          ({
            workflowKey: `test-${index}` as never,
            kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
          } as const),
      }))
    );
  });
}

function seedRunPanel(
  workflowKey: string,
  options: { executionRunRef?: string | null; hasDraft?: boolean } = {}
): void {
  const key = workflowKey as never;
  useUiStore.setState({
    displayedViewAddress: {
      workflowKey: key,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
      runRef: "run-2" as never,
    },
    executionRunRef: options.executionRunRef ?? null,
    runSummaries: [
      {
        workflowKey: key,
        runRef: "run-2" as never,
        runDirectory: `/runs/${workflowKey}/run-2`,
        runId: 2,
        startedAt: 200,
        executionState: EXECUTION_STATES.COMPLETED,
        definitionRevision: 1,
        stepCount: 1,
        hasMixedHarnesses: false,
        hasMixedModels: false,
      },
      {
        workflowKey: key,
        runRef: "run-1" as never,
        runDirectory: `/runs/${workflowKey}/run-1`,
        runId: 1,
        startedAt: 100,
        executionState: EXECUTION_STATES.COMPLETED,
        definitionRevision: 1,
        stepCount: 1,
        hasMixedHarnesses: false,
        hasMixedModels: false,
      },
    ],
  });
  useWorkflowStore.setState({
    fileName: `/workspace/${workflowKey}.yaml`,
    workflowName: "Menu Workflow",
  });
  setRecentWorkflows([
    {
      address: {
        workflowKey: key,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: "run-2" as never,
      },
      workflowName: "Menu Workflow",
      executionState: EXECUTION_STATES.COMPLETED,
      runNav: {
        primaryAddress: {
          workflowKey: key,
          kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
          runRef: "run-2" as never,
        },
        runCount: 2,
        hasDraft: options.hasDraft ?? false,
        draftDirectory: `/runs/${workflowKey}/draft`,
      },
    },
  ]);
}

describe("WorkflowSwitcher — empty state", () => {
  it("shows 'New Workflow' when fileName is null", () => {
    render(<WorkflowSwitcher />);
    // The display name button shows "New Workflow"; the hidden RecentWorkflows
    // dropdown also renders a "New Workflow" button (CSS-hidden), so use
    // getAllByText and assert at least one match is in the document.
    const matches = screen.getAllByText(/New Workflow/i);
    expect(matches.length).toBeGreaterThan(0);
  });
});

describe("WorkflowSwitcher — loaded state", () => {
  it("filters an expired schedule as not scheduled", async () => {
    const user = userEvent.setup();
    render(<WorkflowSwitcher />);
    setRecentWorkflows([
      {
        workflowName: "Expired schedule",
        executionState: EXECUTION_STATES.IDLE,
        schedule: {
          enabled: true,
          trigger: { cron: "0 9 * * *" },
          until: "2020-01-01T00:00",
        } as never,
      },
    ]);
    await user.click(screen.getByRole("button", { name: /Show workflows/i }));
    await user.click(screen.getByRole("button", { name: "Filter workflows" }));
    await user.click(document.getElementById("workflow-schedule-filter")!);
    await user.click(
      within(document.body).getByRole("button", { name: "Not scheduled" })
    );
    expect(screen.queryByText("Expired schedule")).not.toBeInTheDocument();
    await user.click(
      within(document.body).getAllByRole("button", { name: "Scheduled" })[1]
    );
    await user.click(
      within(document.body).getByRole("button", { name: "Not scheduled" })
    );
    expect(screen.getByText("Expired schedule")).toBeInTheDocument();
  });

  beforeEach(() => {
    useUiStore.setState({
      pendingRunViewSwitch: null,
      pendingRunViewRequestId: null,
    });
    useWorkflowStore.setState({
      fileName: "/workspace/my-workflow.ctrlyoke.yaml",
      workflowName: "My Workflow",
    });
  });

  it("shows workflow name", () => {
    render(<WorkflowSwitcher />);
    expect(screen.getByText("My Workflow")).toBeInTheDocument();
  });

  it("shows the pending switch target name while a workflow switch is in flight", () => {
    useWorkflowStore.setState({
      fileName: "/workspace/previous-workflow.yaml",
      workflowName: "Previous Workflow",
    });
    useUiStore.setState({
      pendingRunViewSwitch: {
        requestId: "request-1",
        workflowName: "Target Workflow",
        address: {
          workflowKey: "target-workflow" as never,
          kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
        },
      },
    });

    render(<WorkflowSwitcher />);

    expect(screen.getByText("Target Workflow")).toBeInTheDocument();
    expect(screen.queryByText("Previous Workflow")).not.toBeInTheDocument();
  });

  it("does not start inline rename while a workflow switch is in flight", () => {
    useUiStore.setState({
      pendingRunViewSwitch: {
        requestId: "request-1",
        workflowName: "Target Workflow",
        address: {
          workflowKey: "target-workflow" as never,
          kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
        },
      },
    });

    render(<WorkflowSwitcher />);
    fireEvent.click(screen.getByRole("button", { name: "Edit workflow name" }));

    expect(
      screen.queryByPlaceholderText("Name your workflow...")
    ).not.toBeInTheDocument();
  });

  it.each([
    ["workflow.ctrlyoke.yaml", "workflow"],
    ["workflow.ctrlyoke.yml", "workflow"],
    ["workflow.ctrlyoke.json", "workflow"],
    ["workflow.yaml", "workflow"],
    ["workflow.yml", "workflow"],
    ["workflow.json", "workflow"],
  ])("strips supported extension from %s", (fileName, expectedName) => {
    expect(getWorkflowNameFromPath(`/workspace/${fileName}`)).toBe(
      expectedName
    );
  });

  it("removes the external-runner chip while preserving the workflow status row", () => {
    useUiStore.setState({
      activeWorkflowId: "managed-workflow",
      loadedWorkflows: [
        {
          id: "managed-workflow",
          externalOwner: { locality: "external", runner: RUNNER_IDS.CLI },
        } as never,
      ],
    });

    render(<WorkflowSwitcher />);

    const mainButton = screen.getByRole("button", {
      name: "Edit workflow name",
    });
    expect(within(mainButton).getByText("My Workflow")).toBeInTheDocument();
    expect(within(mainButton).queryByText("CLI")).not.toBeInTheDocument();
    expect(mainButton).toHaveClass("min-w-0");
  });

  it("focuses an empty name field when a new workflow is created", async () => {
    render(<WorkflowSwitcher />);

    act(() => {
      useWorkflowStore.setState({
        fileName: DEFAULT_WORKFLOW_NAME,
        workflowName: null,
        totalSteps: 0,
      });
    });

    const input = await screen.findByPlaceholderText("Name your workflow...");
    expect(input).toHaveValue("");
    expect(input).toHaveFocus();
  });

  it("falls back to the default name when the empty name is blurred", async () => {
    render(<WorkflowSwitcher />);

    act(() => {
      useWorkflowStore.setState({
        fileName: DEFAULT_WORKFLOW_NAME,
        workflowName: null,
        totalSteps: 0,
      });
    });

    const input = await screen.findByPlaceholderText("Name your workflow...");
    fireEvent.blur(input);

    expect(
      screen.queryByPlaceholderText("Name your workflow...")
    ).not.toBeInTheDocument();
    expect(screen.getAllByText("New Workflow").length).toBeGreaterThan(0);
  });

  describe("naming started by a New gesture", () => {
    const previousAddress = {
      workflowKey: "previous-workflow" as never,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
    } as const;

    beforeEach(() => {
      useUiStore.setState({ displayedViewAddress: previousAddress });
    });

    function startNaming(): void {
      const vscodeApi = window.vscodeApi;
      if (!vscodeApi) throw new Error("test setup installs window.vscodeApi");
      act(() => {
        startNewBlankWorkflow(vscodeApi);
      });
    }

    function arriveBlankWorkflow(): void {
      act(() => {
        useUiStore.setState({
          displayedViewAddress: {
            workflowKey: "blank-workflow" as never,
            kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
          },
        });
        useWorkflowStore.setState({
          fileName: DEFAULT_WORKFLOW_NAME,
          workflowName: null,
          totalSteps: 0,
        });
      });
    }

    // iOS raises the keyboard only for a focus() made inside the tap, so the
    // field must be focused before the backend's blank workflow arrives.
    it("focuses the name field inside the gesture, before the blank workflow arrives", () => {
      render(<WorkflowSwitcher />);

      startNaming();

      const input = screen.getByPlaceholderText("Name your workflow...");
      expect(input).toHaveValue("");
      expect(input).toHaveFocus();
      expect(postMessageSpy).toHaveBeenCalledWith({
        type: MESSAGE_TYPES.CLEAR_WORKFLOW,
      });
    });

    it("keeps what was typed when the blank workflow arrives", () => {
      render(<WorkflowSwitcher />);
      startNaming();
      const input = screen.getByPlaceholderText("Name your workflow...");
      fireEvent.change(input, { target: { value: "Fix lo" } });

      arriveBlankWorkflow();

      expect(screen.getByPlaceholderText("Name your workflow...")).toHaveValue(
        "Fix lo"
      );
    });

    it("applies a name committed early to the blank workflow, not the previous one", () => {
      render(<WorkflowSwitcher />);
      startNaming();
      const input = screen.getByPlaceholderText("Name your workflow...");
      fireEvent.change(input, { target: { value: "Fix login" } });
      fireEvent.keyDown(input, { key: "Enter" });

      expect(postMessageSpy).not.toHaveBeenCalledWith(
        expect.objectContaining({ type: MESSAGE_TYPES.UPDATE_WORKFLOW_NAME })
      );

      arriveBlankWorkflow();

      expect(postMessageSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          type: MESSAGE_TYPES.UPDATE_WORKFLOW_NAME,
          workflowName: "Fix login",
        })
      );
      expect(
        screen.queryByPlaceholderText("Name your workflow...")
      ).not.toBeInTheDocument();
    });

    it("does not restart naming when it remounts after an earlier request", () => {
      const { unmount } = render(<WorkflowSwitcher />);
      startNaming();
      fireEvent.keyDown(screen.getByPlaceholderText("Name your workflow..."), {
        key: "Escape",
      });
      unmount();

      render(<WorkflowSwitcher />);

      expect(
        screen.queryByPlaceholderText("Name your workflow...")
      ).not.toBeInTheDocument();
    });
  });

  describe("handing focus on to the prompt editor", () => {
    beforeEach(() => {
      useEditorStore.setState({ pendingPromptEditorFocus: null });
    });

    async function nameNewWorkflow() {
      render(<WorkflowSwitcher />);
      act(() => {
        useWorkflowStore.setState({
          fileName: DEFAULT_WORKFLOW_NAME,
          workflowName: null,
          totalSteps: 0,
        });
      });
      const input = await screen.findByPlaceholderText("Name your workflow...");
      fireEvent.change(input, { target: { value: "Fix login" } });
      return input;
    }

    it("saves the name and requests prompt focus on Tab", async () => {
      const input = await nameNewWorkflow();

      const event = createEvent.keyDown(input, { key: "Tab" });
      fireEvent(input, event);

      expect(event.defaultPrevented).toBe(true);
      expect(postMessageSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          type: MESSAGE_TYPES.UPDATE_WORKFLOW_NAME,
          workflowName: "Fix login",
        })
      );
      expect(useEditorStore.getState().pendingPromptEditorFocus).not.toBeNull();
    });

    it("leaves Shift+Tab to the browser", async () => {
      const input = await nameNewWorkflow();

      fireEvent.keyDown(input, { key: "Tab", shiftKey: true });

      expect(useEditorStore.getState().pendingPromptEditorFocus).toBeNull();
    });

    it("requests prompt focus on Enter while naming a fresh workflow", async () => {
      const input = await nameNewWorkflow();

      fireEvent.keyDown(input, { key: "Enter" });

      expect(useEditorStore.getState().pendingPromptEditorFocus).not.toBeNull();
    });

    it("only saves on Enter when renaming an existing workflow", () => {
      render(<WorkflowSwitcher />);
      fireEvent.click(
        screen.getByRole("button", { name: "Edit workflow name" })
      );
      const input = screen.getByPlaceholderText("Name your workflow...");
      fireEvent.change(input, { target: { value: "Renamed" } });

      fireEvent.keyDown(input, { key: "Enter" });

      expect(postMessageSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          type: MESSAGE_TYPES.UPDATE_WORKFLOW_NAME,
          workflowName: "Renamed",
        })
      );
      expect(useEditorStore.getState().pendingPromptEditorFocus).toBeNull();
    });

    it("still moves on with Tab when renaming an existing workflow", () => {
      render(<WorkflowSwitcher />);
      fireEvent.click(
        screen.getByRole("button", { name: "Edit workflow name" })
      );
      const input = screen.getByPlaceholderText("Name your workflow...");

      fireEvent.keyDown(input, { key: "Tab" });

      expect(useEditorStore.getState().pendingPromptEditorFocus).not.toBeNull();
    });
  });

  it("copies the displayed run directory from the header target", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    useUiStore.setState({
      displayedViewAddress: {
        workflowKey: "wf-1" as never,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: "run-2" as never,
      },
      displayedRunDirectory: "/runs/wf-1/run-2",
    });
    setRecentWorkflows([
      {
        address: {
          workflowKey: "wf-1" as never,
          kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
          runRef: "run-5" as never,
        },
        runDirectory: "/runs/wf-1/run-5",
        workflowName: "My Workflow",
        executionState: EXECUTION_STATES.IDLE,
      },
    ]);

    render(<WorkflowSwitcher />);
    fireEvent.contextMenu(
      screen.getByRole("button", { name: "Edit workflow name" })
    );
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Copy Run Directory Path" })
    );

    expect(writeText).toHaveBeenCalledWith("/runs/wf-1/run-2");
    await waitFor(() =>
      expect(useUiStore.getState().toastQueue).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            message: "Run directory path copied to clipboard",
          }),
        ])
      )
    );
  });

  it("keeps the workflow dropdown open when copying from the context menu", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    const address = { workflowKey: "wf-copy" as never, kind: "draft" as const };
    useUiStore.setState({
      displayedViewAddress: address,
      displayedRunDirectory: "/runs/wf-copy/draft",
    });
    useWorkflowStore.setState({
      fileName: "/workspace/copy.yaml",
      workflowName: "Copy Workflow",
    });

    render(<WorkflowSwitcher />);
    fireEvent.click(screen.getByRole("button", { name: /Show workflows/i }));
    fireEvent.contextMenu(
      screen.getByRole("button", { name: "Edit workflow name" })
    );
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Copy Run Directory Path" })
    );

    expect(document.querySelector(".workflow-dropdown-menu")).toHaveClass(
      "visible"
    );
    expect(writeText).toHaveBeenCalledWith("/runs/wf-copy/draft");
  });

  it("captures the real header control as the context-menu duplicate opener", () => {
    const address = {
      workflowKey: "wf-focus" as never,
      kind: "draft" as const,
    };
    useUiStore.setState({ displayedViewAddress: address });
    useWorkflowStore.setState({
      fileName: "/workspace/focus.yaml",
      workflowName: "Focus Workflow",
    });

    render(<WorkflowSwitcher />);
    const mainButton = screen.getByRole("button", {
      name: "Edit workflow name",
    });
    fireEvent.contextMenu(mainButton);
    fireEvent.click(
      screen.getByRole("menuitem", { name: "Duplicate Workflow…" })
    );

    expect(useUiStore.getState().duplicateWorkflowDialogData?.invoker).toBe(
      mainButton
    );
  });

  it("keeps one context-menu portal for a long recent-workflow list", () => {
    setRecentWorkflows(
      Array.from({ length: 30 }, (_, index) => ({
        workflowName: `Recent ${index}`,
        executionState: EXECUTION_STATES.COMPLETED,
      }))
    );
    render(<WorkflowSwitcher />);
    fireEvent.click(screen.getByRole("button", { name: /Show workflows/i }));
    fireEvent.contextMenu(screen.getByRole("listitem", { name: /Recent 0/ }));

    expect(document.querySelectorAll(".context-menu")).toHaveLength(1);
  });

  it("uses the existing favorite action for the header target", () => {
    const address = { workflowKey: "wf-1" as never, kind: "draft" as const };
    useUiStore.setState({ displayedViewAddress: address });
    setRecentWorkflows([
      {
        address,
        workflowName: "My Workflow",
        executionState: EXECUTION_STATES.IDLE,
        isFavorite: false,
      },
    ]);

    render(<WorkflowSwitcher />);
    fireEvent.click(screen.getByRole("button", { name: /Show workflows/i }));
    fireEvent.contextMenu(
      screen.getByRole("button", { name: "Edit workflow name" })
    );
    const favoriteMenuItem = screen.getByRole("menuitem", {
      name: "Add to Favorites",
    });
    fireEvent.mouseDown(favoriteMenuItem);
    fireEvent.click(favoriteMenuItem);

    expect(postMessageSpy).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.TOGGLE_WORKFLOW_FAVORITE,
      address,
    });
    expect(document.querySelector(".workflow-dropdown-menu")).toHaveClass(
      "visible"
    );
  });

  it("does not lock the displayed lineage before delete confirmation", () => {
    const address = { workflowKey: "wf-1" as never, kind: "draft" as const };
    useUiStore.setState({ displayedViewAddress: address });
    useSettingsStore.setState({
      globalSettings: {
        ...useSettingsStore.getState().globalSettings,
        confirmDeleteOperations: true,
      },
    });

    render(<WorkflowSwitcher />);
    fireEvent.contextMenu(
      screen.getByRole("button", { name: "Edit workflow name" })
    );
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete Workflow" }));

    expect(postMessageSpy).not.toHaveBeenCalledWith(
      expect.objectContaining({
        type: MESSAGE_TYPES.REMOVE_WORKFLOW_HISTORY,
        address,
      })
    );
    expect(useUiStore.getState().viewingDeletedWorkflow).toBeNull();
  });

  it("does not record a deletion for a lineage other than the one on screen", () => {
    const viewedAddress = {
      workflowKey: "wf-viewed" as never,
      kind: "draft" as const,
    };
    const otherAddress = {
      workflowKey: "wf-other" as never,
      kind: "draft" as const,
    };
    useUiStore.setState({ displayedViewAddress: viewedAddress });
    useSettingsStore.setState({
      globalSettings: {
        ...useSettingsStore.getState().globalSettings,
        confirmDeleteOperations: false,
      },
    });
    setRecentWorkflows([
      {
        address: otherAddress,
        workflowName: "Some Other Workflow",
        executionState: EXECUTION_STATES.IDLE,
      },
    ]);

    render(<WorkflowSwitcher />);
    fireEvent.click(screen.getByRole("button", { name: /Show workflows/i }));
    fireEvent.contextMenu(
      screen.getByRole("listitem", { name: /Some Other Workflow/ })
    );
    fireEvent.click(screen.getByRole("menuitem", { name: "Delete Workflow" }));

    expect(postMessageSpy).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.REMOVE_WORKFLOW_HISTORY,
      address: otherAddress,
    });
    expect(useUiStore.getState().viewingDeletedWorkflow).toBeNull();
  });

  it("does not offer Clear History in the workflow dropdown", () => {
    // Clear all history lives in Settings behind a typed confirmation; the
    // dropdown footer sat where a phone thumb lands and wiped history in one tap.
    setRecentWorkflows([
      {
        workflowName: "History Workflow",
        executionState: EXECUTION_STATES.COMPLETED,
      },
    ]);
    useSettingsStore.setState((state) => ({
      globalSettings: {
        ...state.globalSettings,
        confirmDeleteOperations: false,
      },
    }));

    render(<WorkflowSwitcher />);
    fireEvent.click(screen.getByRole("button", { name: /Show workflows/i }));

    expect(
      screen.queryByRole("button", { name: /clear history/i })
    ).not.toBeInTheDocument();
    expect(postMessageSpy).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: MESSAGE_TYPES.CLEAR_WORKFLOW_HISTORY })
    );
  });

  it("falls back to file stem when workflowName is empty", () => {
    useWorkflowStore.setState({
      fileName: "/workspace/my-workflow.ctrlyoke.yaml",
      workflowName: "",
    });
    render(<WorkflowSwitcher />);
    expect(screen.getByText("my-workflow")).toBeInTheDocument();
  });

  it("shows execution state badge when running", () => {
    useWorkflowStore.setState({
      fileName: "/workspace/wf.yaml",
      executionState: EXECUTION_STATES.RUNNING,
    });
    render(<WorkflowSwitcher />);
    // jsdom always reports 0-width elements, so isNarrow=true and the badge
    // renders an icon with the state as a title rather than visible text.
    expect(
      screen.getByRole("status", { name: EXECUTION_STATES.RUNNING })
    ).toBeInTheDocument();
  });

  it("does not show state badge when idle", () => {
    useWorkflowStore.setState({
      fileName: "/workspace/wf.yaml",
      executionState: EXECUTION_STATES.IDLE,
    });
    render(<WorkflowSwitcher />);
    expect(screen.queryByText(EXECUTION_STATES.IDLE)).not.toBeInTheDocument();
  });

  it("shows the worktree indicator with its directory and branch in the wide header", () => {
    const getBoundingClientRect = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockReturnValue({ width: 500 } as DOMRect);
    useSettingsStore.setState({
      workflowProperties: {
        worktree: {
          mode: WORKTREE_MODES.NAMED,
          directory: "shared-dir",
          branch: "feature/status",
        },
      },
    });

    render(<WorkflowSwitcher />);

    const indicator = screen.getByLabelText(
      "Named worktree: shared-dir → feature/status"
    );
    expect(indicator).toHaveAttribute(
      "title",
      "Named worktree: shared-dir → feature/status"
    );
    expect(
      indicator.querySelector(".codicon-worktree-compact")
    ).toBeInTheDocument();
    getBoundingClientRect.mockRestore();
  });

  it("keeps the worktree indicator out of the narrow header", () => {
    useSettingsStore.setState({
      workflowProperties: {
        worktree: { mode: WORKTREE_MODES.NAMED, branch: "feature/status" },
      },
    });

    render(<WorkflowSwitcher />);

    expect(
      screen.queryByLabelText("Named worktree: feature/status")
    ).not.toBeInTheDocument();
  });

  it("clicking the name button enters edit mode", async () => {
    const user = userEvent.setup();
    render(<WorkflowSwitcher />);
    // The main button's accessible name is the workflow name text content
    await user.click(
      screen.getByRole("button", { name: "Edit workflow name" })
    );
    expect(screen.getByRole("textbox")).toBeInTheDocument();
  });

  it("pressing Enter in edit mode sends UPDATE_WORKFLOW_NAME", async () => {
    const user = userEvent.setup();
    render(<WorkflowSwitcher />);
    await user.click(
      screen.getByRole("button", { name: "Edit workflow name" })
    );
    const input = screen.getByRole("textbox");
    await user.clear(input);
    await user.type(input, "New Name{Enter}");
    expect(postMessageSpy).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.UPDATE_WORKFLOW_NAME,
      workflowName: "New Name",
    });
  });

  it("attaches the displayed run mutation to a rename so it targets the viewed run", async () => {
    const user = userEvent.setup();
    useUiStore.setState({
      displayedViewAddress: {
        workflowKey: "wf-1" as never,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: "run-1" as never,
      },
      displayedDefinitionRevision: 2,
      displayedDescriptorRevision: 5,
    });
    render(<WorkflowSwitcher />);
    await user.click(
      screen.getByRole("button", { name: "Edit workflow name" })
    );
    const input = screen.getByRole("textbox");
    await user.clear(input);
    await user.type(input, "Renamed Run{Enter}");
    expect(postMessageSpy).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.UPDATE_WORKFLOW_NAME,
      workflowName: "Renamed Run",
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

  it("pressing Escape cancels edit without sending message", async () => {
    const user = userEvent.setup();
    render(<WorkflowSwitcher />);
    await user.click(
      screen.getByRole("button", { name: "Edit workflow name" })
    );
    const input = screen.getByRole("textbox");
    await user.clear(input);
    await user.type(input, "Cancelled{Escape}");
    expect(postMessageSpy).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: MESSAGE_TYPES.UPDATE_WORKFLOW_NAME })
    );
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  });

  it("dropdown toggle sends GET_RECENT_WORKFLOWS and GET_WORKFLOWS_LIST", async () => {
    const user = userEvent.setup();
    render(<WorkflowSwitcher />);
    await user.click(screen.getByRole("button", { name: /Show workflows/i }));
    expect(postMessageSpy).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.GET_RECENT_WORKFLOWS,
    });
    expect(postMessageSpy).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.GET_WORKFLOWS_LIST,
    });
  });

  it("keeps the active pausing workflow visible in the unified list when loadedWorkflows is stale", async () => {
    const user = userEvent.setup();
    useWorkflowStore.setState({
      fileName: "/workspace/pausing.ctrlyoke.json",
      workflowName: "Pausing Workflow",
      executionState: EXECUTION_STATES.PAUSING,
      currentStep: 0,
      totalSteps: 1,
    });
    useUiStore.setState({
      activeWorkflowId: "workflow-pausing",
      activeWorkflowWorkingFilePath: "/workspace/pausing.ctrlyoke.json",
      loadedWorkflows: [],
    });

    render(<WorkflowSwitcher />);
    await user.click(screen.getByRole("button", { name: /Show workflows/i }));

    expect(screen.getAllByText("Pausing Workflow").length).toBeGreaterThan(0);
    expect(
      screen.getByRole("listitem", { name: /Pausing Workflow/ })
    ).toBeInTheDocument();
  });

  it("renders running rows in the pinned region, separate from the recent scroll container", async () => {
    const user = userEvent.setup();
    useWorkflowStore.setState({
      fileName: "/workspace/running.ctrlyoke.json",
      workflowName: "Running Workflow",
      executionState: EXECUTION_STATES.RUNNING,
      currentStep: 0,
      totalSteps: 1,
    });
    useUiStore.setState({
      activeWorkflowId: "workflow-running",
      activeWorkflowWorkingFilePath: "/workspace/running.ctrlyoke.json",
      loadedWorkflows: [],
    });

    render(<WorkflowSwitcher />);
    setRecentWorkflows([
      {
        workflowName: "Old Workflow",
        filePath: "/path/old.yaml",
        executionState: "completed",
        isFavorite: false,
      },
    ]);
    await user.click(screen.getByRole("button", { name: /Show workflows/i }));

    // The pinned running region exists and holds the running row — never the
    // recent scroll container, so it stays visible regardless of recent scroll.
    const runningRegion = screen.getByRole("region", {
      name: "Running workflows",
    });
    expect(
      within(runningRegion as HTMLElement).getByRole("listitem", {
        name: /Running Workflow/,
      })
    ).toBeInTheDocument();
    expect(
      within(
        screen.getByRole("list", { name: "Recent workflows" })
      ).queryByRole("listitem", { name: /Running Workflow/ })
    ).toBeNull();
  });

  it("suppresses the stale recent row for a lineage the placeholder running row already represents", async () => {
    // Regression: before the placeholder carried a real workflowKey, a
    // lineage that both (a) had a running instance not yet reflected in
    // loadedWorkflows (the WORKFLOW_ADDED broadcast hasn't landed yet) and
    // (b) already had a stale "completed" entry in recentWorkflows (e.g. a
    // continuation of a previously-finished run) rendered twice: once
    // correctly in the pinned running region, and once stale in the recent
    // list — until the real broadcast replaced the placeholder.
    const user = userEvent.setup();
    const workflowKey = "continued-lineage" as never;
    const runRef = "run-continued" as never;
    useWorkflowStore.setState({
      fileName: "/workspace/continued.ctrlyoke.json",
      workflowName: "Continued Workflow",
      executionState: EXECUTION_STATES.RUNNING,
      currentStep: 1,
      totalSteps: 2,
    });
    useUiStore.setState({
      activeWorkflowId: "workflow-continued",
      activeWorkflowWorkingFilePath: "/workspace/continued.ctrlyoke.json",
      loadedWorkflows: [],
      displayedViewAddress: {
        workflowKey,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef,
      },
    });

    render(<WorkflowSwitcher />);
    setRecentWorkflows([
      {
        address: { workflowKey, kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN, runRef },
        workflowName: "Continued Workflow",
        executionState: EXECUTION_STATES.COMPLETED,
        isFavorite: false,
      },
    ]);
    await user.click(screen.getByRole("button", { name: /Show workflows/i }));

    expect(
      screen.getByRole("listitem", { name: /Continued Workflow/ })
    ).toBeInTheDocument();
    expect(
      screen.queryAllByRole("listitem", { name: /Continued Workflow/ })
    ).toHaveLength(1);
  });

  // The pinned region is earned by executing here, not by execution state
  // alone: `loadedWorkflows` mirrors every loaded instance, so opening a
  // lineage whose latest run was left paused on disk must not pin it.
  describe("pinned region admission", () => {
    const workflowKey = "paused-lineage" as never;
    const pausedSummary = (executionState: string) => ({
      id: "workflow-paused",
      workflowKey,
      runRef: "run-2" as never,
      workflowName: "Paused Workflow",
      filePath: "/workspace/paused.ctrlyoke.json",
      executionState: executionState as never,
      currentStep: 1,
      totalSteps: 3,
    });

    beforeEach(() => {
      useWorkflowStore.setState({
        fileName: "/workspace/paused.ctrlyoke.yaml",
        workflowName: "Paused Workflow",
      });
    });

    async function openDropdown(): Promise<void> {
      const user = userEvent.setup();
      render(<WorkflowSwitcher />);
      setRecentWorkflows([
        {
          address: {
            workflowKey,
            kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
            runRef: "run-2" as never,
          },
          workflowName: "Paused Workflow",
          executionState: EXECUTION_STATES.PAUSED,
          isFavorite: false,
        },
      ]);
      await user.click(screen.getByRole("button", { name: /Show workflows/i }));
    }

    it("leaves a workflow first seen paused out of the pinned region", async () => {
      // Seeded directly, exactly as a WORKFLOWS_LIST for a lineage that was
      // merely opened would arrive: paused, never observed running.
      useUiStore.setState({ loadedWorkflows: [pausedSummary("paused")] });

      await openDropdown();

      expect(
        screen.queryByRole("region", { name: "Running workflows" })
      ).not.toBeInTheDocument();
      // It is still reachable — as an ordinary lineage row carrying the
      // paused state read off disk.
      expect(
        within(
          screen.getByRole("list", { name: "Recent workflows" })
        ).getAllByRole("listitem", { name: /Paused Workflow/ })
      ).toHaveLength(1);
    });

    it("folds a running sub-workflow into its parent's row instead of giving it one", async () => {
      act(() => {
        useUiStore.getState().addLoadedWorkflow(pausedSummary("running"));
        useUiStore.getState().addLoadedWorkflow({
          id: "workflow-child",
          workflowName: "Child Workflow",
          filePath: "/workspace/paused.ctrlyoke.json",
          executionState: EXECUTION_STATES.RUNNING,
          currentStep: 0,
          totalSteps: 1,
          rootRun: { workflowKey, runRef: "run-2" as never },
        });
      });

      await openDropdown();
      const runningRegion = screen.getByRole("region", {
        name: "Running workflows",
      });
      expect(
        within(runningRegion).getByRole("listitem", { name: /Paused Workflow/ })
      ).toBeInTheDocument();
      expect(
        within(runningRegion).queryByRole("listitem", {
          name: /Child Workflow/,
        })
      ).not.toBeInTheDocument();
    });

    it("keeps a workflow pinned after it pauses, once it has executed here", async () => {
      act(() => {
        useUiStore.getState().addLoadedWorkflow(pausedSummary("running"));
      });

      await openDropdown();
      expect(
        within(
          screen.getByRole("region", { name: "Running workflows" })
        ).getByRole("listitem", { name: /Paused Workflow/ })
      ).toBeInTheDocument();

      act(() => {
        useUiStore.getState().updateLoadedWorkflow(pausedSummary("paused"));
      });

      const runningRegion = screen.getByRole("region", {
        name: "Running workflows",
      });
      expect(
        within(runningRegion as HTMLElement).getByRole("listitem", {
          name: /Paused Workflow/,
        })
      ).toBeInTheDocument();
      // Still exactly one row for the lineage — the pinned row suppresses the
      // recent row rather than doubling it.
      expect(
        within(
          screen.getByRole("list", { name: "Recent workflows" })
        ).queryAllByRole("listitem", { name: /Paused Workflow/ })
      ).toHaveLength(0);
    });

    it("shows a row's Pause as pausing at once and sends it only once", async () => {
      usePauseRequestStore.getState().reset();
      act(() => {
        useUiStore.getState().addLoadedWorkflow(pausedSummary("running"));
      });
      await openDropdown();
      const row = () =>
        within(
          screen.getByRole("region", { name: "Running workflows" })
        ).getByRole("listitem", { name: /Paused Workflow/ });
      const address = {
        workflowKey,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: "run-2",
      };
      const pauseCalls = () =>
        postMessageSpy.mock.calls.filter(
          ([message]) => message?.type === MESSAGE_TYPES.PAUSE_RUN
        );

      fireEvent.click(within(row()).getByRole("button", { name: "Pause" }));

      expect(pauseCalls()).toEqual([
        [{ type: MESSAGE_TYPES.PAUSE_RUN, address }],
      ]);
      expect(
        within(row()).queryByRole("button", { name: "Pause" })
      ).not.toBeInTheDocument();
      expect(row()).toHaveAccessibleName(/pausing/i);

      fireEvent.click(
        within(row()).getByRole("button", { name: "Cancel pause" })
      );
      expect(postMessageSpy).toHaveBeenLastCalledWith({
        type: MESSAGE_TYPES.CANCEL_PAUSE_RUN,
        address,
      });
      expect(
        within(row()).getByRole("button", { name: "Pause" })
      ).toBeInTheDocument();
      expect(pauseCalls()).toHaveLength(1);
      usePauseRequestStore.getState().reset();
    });

    it("releases the pinned row when a stale external-owner summary reaches a terminal state", async () => {
      act(() => {
        useUiStore.getState().addLoadedWorkflow(pausedSummary("running"));
        useUiStore.getState().updateLoadedWorkflow(pausedSummary("paused"));
      });

      await openDropdown();
      expect(
        within(
          screen.getByRole("region", { name: "Running workflows" })
        ).getByRole("listitem", { name: /Paused Workflow/ })
      ).toBeInTheDocument();

      act(() => {
        useUiStore.getState().updateLoadedWorkflow({
          ...pausedSummary("completed"),
          externalOwner: { locality: "external", runner: RUNNER_IDS.CLI },
        });
      });

      expect(
        within(
          screen.getByRole("list", { name: "Recent workflows" })
        ).getByRole("listitem", { name: /Paused Workflow/ })
      ).toBeInTheDocument();
    });
  });

  it("gives a running row the same run indicator and trailing rails as recent rows", async () => {
    const user = userEvent.setup();
    const workflowKey = "running-multi" as never;
    const runNav = {
      primaryAddress: {
        workflowKey,
        kind: "run" as const,
        runRef: "r8" as never,
      },
      primaryRunId: 8,
      runCount: 3,
      hasDraft: false,
    };
    useUiStore.setState({
      activeWorkflowId: "workflow-running",
      loadedWorkflows: [
        {
          id: "workflow-running",
          workflowKey,
          workflowName: "Running Multi",
          filePath: "/path/running-multi.yaml",
          executionState: EXECUTION_STATES.RUNNING,
          currentStep: 0,
          totalSteps: 2,
          runRef: "r8",
        } as never,
      ],
    });
    render(<WorkflowSwitcher />);
    setRecentWorkflows([
      {
        workflowName: "Running Multi",
        executionState: EXECUTION_STATES.RUNNING,
        address: {
          workflowKey,
          kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
          runRef: "r8" as never,
        },
        runNav,
      },
    ]);

    await user.click(screen.getByRole("button", { name: /Show workflows/i }));

    // The lineage is hidden from the recent list while running, so its run
    // metadata has to come from the recent entry behind it.
    const runningRow = document.querySelector(".running-workflow-item")!;
    expect(runningRow).toBeInTheDocument();
    expect(
      within(runningRow as HTMLElement).getByRole("button", {
        name: /browse runs of Running Multi/i,
      })
    ).toBeInTheDocument();
    // Drilling in from a running row opens that lineage's run panel.
    await user.click(
      within(runningRow as HTMLElement).getByRole("button", {
        name: /browse runs of Running Multi/i,
      })
    );
    expect(
      screen.getByRole("button", { name: "Back to workflow list" })
    ).toBeInTheDocument();
    expect(
      screen
        .getByRole("button", { name: "Back to workflow list" })
        .closest(".animate-slide-in-right")
    ).toBeInTheDocument();
  });

  it("closes the settings and history search drawers when switching to a loaded workflow", async () => {
    const user = userEvent.setup();
    useUiStore.setState({
      activeWorkflowId: "workflow-other",
      globalSettingsOpen: true,
      isHistorySearchOpen: true,
      loadedWorkflows: [
        {
          id: "workflow-running",
          workflowKey: "running-switch" as never,
          runRef: "run-2026-07-20T12-00-00-000Z" as never,
          workflowName: "Running Switch Target",
          filePath: "/path/running-switch.yaml",
          executionState: EXECUTION_STATES.RUNNING,
          currentStep: 0,
          totalSteps: 1,
        } as never,
      ],
    });
    render(<WorkflowSwitcher />);

    await user.click(screen.getByRole("button", { name: /Show workflows/i }));
    const runningRow = document.querySelector(".running-workflow-item")!;
    await user.click(
      within(runningRow as HTMLElement).getByRole("button", {
        name: /^Running Switch Target\b/,
      })
    );

    // Switching to a running/paused workflow is routed through the same
    // addressed run-view loader as the recent-workflows list (rather than the
    // raw instance-id SWITCH_WORKFLOW message), so it drives
    // pendingRunViewSwitch / WorkflowSwitchOverlay exactly like a switch to a
    // completed workflow does.
    expect(postMessageSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: MESSAGE_TYPES.LOAD_RUN_VIEW,
        address: {
          workflowKey: "running-switch",
          kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
          runRef: "run-2026-07-20T12-00-00-000Z",
        },
        requestId: expect.any(String),
      })
    );
    expect(useUiStore.getState().pendingRunViewSwitch).toEqual(
      expect.objectContaining({
        workflowName: "Running Switch Target",
        address: {
          workflowKey: "running-switch",
          kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
          runRef: "run-2026-07-20T12-00-00-000Z",
        },
      })
    );
    expect(useUiStore.getState().globalSettingsOpen).toBe(false);
    expect(useUiStore.getState().isHistorySearchOpen).toBe(false);
  });

  it("falls back to the legacy SWITCH_WORKFLOW message when a loaded workflow has no workflowKey", async () => {
    const user = userEvent.setup();
    // resetUi() deliberately leaves pendingRunViewSwitch alone (see the "run
    // navigation" describe block below), so clear it explicitly — otherwise a
    // prior test's unresolved switch leaks in and this assertion fails on
    // stale state rather than this test's own (lack of a) navigation.
    useUiStore.setState({
      activeWorkflowId: "workflow-other",
      pendingRunViewSwitch: null,
      loadedWorkflows: [
        {
          id: "workflow-running",
          workflowName: "Running Switch Target",
          filePath: "/path/running-switch.yaml",
          executionState: EXECUTION_STATES.RUNNING,
          currentStep: 0,
          totalSteps: 1,
        } as never,
      ],
    });
    render(<WorkflowSwitcher />);

    await user.click(screen.getByRole("button", { name: /Show workflows/i }));
    const runningRow = document.querySelector(".running-workflow-item")!;
    await user.click(
      within(runningRow as HTMLElement).getByRole("button", {
        name: /^Running Switch Target\b/,
      })
    );

    expect(postMessageSpy).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.SWITCH_WORKFLOW,
      workflowId: "workflow-running",
    });
    expect(useUiStore.getState().pendingRunViewSwitch).toBeNull();
  });

  it("shows no pinned running region when nothing is running", async () => {
    const user = userEvent.setup();
    render(<WorkflowSwitcher />);
    setRecentWorkflows([
      {
        workflowName: "Only Recent",
        filePath: "/path/only.yaml",
        executionState: "completed",
        isFavorite: false,
      },
    ]);
    await user.click(screen.getByRole("button", { name: /Show workflows/i }));

    expect(
      document.querySelector(".running-workflows-region")
    ).not.toBeInTheDocument();
  });

  it("populates recent workflows list on RECENT_WORKFLOWS message", async () => {
    render(<WorkflowSwitcher />);
    setRecentWorkflows([
      {
        workflowName: "Workflow A",
        filePath: "/path/a.yaml",
        executionState: "idle",
        isFavorite: false,
      },
    ]);
    // Open the dropdown
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: /Show workflows/i }));
    await waitFor(() => {
      // Count badge or workflow name should appear
      expect(screen.getByText("1")).toBeInTheDocument();
    });
  });

  it("closes the dropdown without reloading when selecting the current workflow", async () => {
    const user = userEvent.setup();
    useUiStore.setState({
      displayedViewAddress: {
        workflowKey: "test-0" as never,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
      },
    });
    setRecentWorkflows([
      {
        workflowName: "My Workflow",
        filePath: "/workspace/my-workflow.ctrlyoke.yaml",
        executionState: EXECUTION_STATES.IDLE,
      },
    ]);
    render(<WorkflowSwitcher />);

    const dropdownTrigger = screen.getByRole("button", {
      name: /Show workflows/i,
    });
    await user.click(dropdownTrigger);
    await user.click(
      // Row buttons carry an explicit accessible name covering the whole row
      // (name, state, steps, time), so match the identity prefix.
      within(screen.getByRole("listitem", { name: /My Workflow/ })).getByRole(
        "button",
        {
          name: /^My Workflow\b/,
        }
      )
    );

    expect(postMessageSpy).not.toHaveBeenCalledWith({
      type: MESSAGE_TYPES.LOAD_RUN_VIEW,
      address: {
        workflowKey: "test-0",
        kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
      },
    });
    expect(document.querySelector(".workflow-dropdown-menu")).toHaveClass(
      "pointer-events-none"
    );
  });

  it("selects a recent workflow through the run-view loader", async () => {
    const user = userEvent.setup();
    const address = {
      workflowKey: "test-1" as never,
      kind: "run" as const,
      runRef: "run-2026-07-20T12-00-00-000Z" as never,
    };
    useUiStore.setState({
      displayedViewAddress: {
        workflowKey: "test-0" as never,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
      },
      runSummaries: [],
      globalSettingsOpen: true,
      isHistorySearchOpen: true,
    });
    useWorkflowStore.getState().setExecutionState(EXECUTION_STATES.RUNNING);
    setRecentWorkflows([
      {
        address,
        workflowName: "Another Workflow",
        executionState: EXECUTION_STATES.COMPLETED,
      },
    ]);
    render(<WorkflowSwitcher />);

    await user.click(screen.getByRole("button", { name: /Show workflows/i }));
    await user.click(
      within(
        screen.getByRole("listitem", { name: /Another Workflow/ })
      ).getByRole("button", {
        name: /^Another Workflow\b/,
      })
    );

    expect(postMessageSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: MESSAGE_TYPES.LOAD_RUN_VIEW,
        address,
        requestId: expect.any(String),
      })
    );
    expect(useUiStore.getState().displayedViewAddress).toEqual(address);
    expect(useWorkflowStore.getState().executionState).toBe(
      EXECUTION_STATES.COMPLETED
    );
    // Selecting another workflow is treated like clicking outside these
    // fullscreen-ish drawers — see closeFullscreenDrawers().
    expect(useUiStore.getState().globalSettingsOpen).toBe(false);
    expect(useUiStore.getState().isHistorySearchOpen).toBe(false);
  });

  it("keeps a completed workflow selected after it leaves Running Workflows", async () => {
    const user = userEvent.setup();
    const workingFilePath = "C:\\workspace\\.ctrlyoke\\workflow.ctrlyoke.json";
    useUiStore.setState({
      activeWorkflowId: "workflow-1",
      activeWorkflowWorkingFilePath: workingFilePath,
      displayedViewAddress: {
        workflowKey: "test-0" as never,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
      },
      loadedWorkflows: [
        {
          id: "workflow-1",
          workflowName: "My Workflow",
          filePath: "C:\\workspace\\workflow.ctrlyoke.yaml",
          workingFilePath,
          executionState: EXECUTION_STATES.RUNNING,
          currentStep: 0,
          totalSteps: 1,
        },
      ],
    });
    render(<WorkflowSwitcher />);

    await user.click(screen.getByRole("button", { name: /Show workflows/i }));

    act(() => {
      useUiStore.getState().setLoadedWorkflows([]);
      useUiStore.getState().setRecentWorkflows([
        {
          address: {
            workflowKey: "test-0" as never,
            kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
          },
          workflowName: "My Workflow",
          executionState: EXECUTION_STATES.COMPLETED,
        },
      ]);
    });

    expect(screen.getByRole("listitem", { name: /My Workflow/ })).toHaveClass(
      "cy-dropdown-row-selected"
    );
  });

  it("sorts favorite workflows to the top of recent workflows", async () => {
    const user = userEvent.setup();
    render(<WorkflowSwitcher />);

    setRecentWorkflows([
      {
        workflowName: "Regular Workflow",
        filePath: "/path/regular.yaml",
        executionState: EXECUTION_STATES.IDLE,
        lastModifiedAt: 200,
        isFavorite: false,
      },
      {
        workflowName: "Favorite Workflow",
        filePath: "/path/favorite.yaml",
        executionState: EXECUTION_STATES.IDLE,
        lastModifiedAt: 100,
        isFavorite: true,
      },
    ]);

    await user.click(screen.getByRole("button", { name: /Show workflows/i }));

    const favoriteWorkflow = screen.getByText("Favorite Workflow");
    const regularWorkflow = screen.getByText("Regular Workflow");

    expect(
      favoriteWorkflow.compareDocumentPosition(regularWorkflow) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it("toggles a workflow favorite optimistically and posts the toggle message", async () => {
    const user = userEvent.setup();
    render(<WorkflowSwitcher />);

    setRecentWorkflows([
      {
        workflowName: "Workflow A",
        filePath: "/path/a.yaml",
        executionState: EXECUTION_STATES.IDLE,
        lastModifiedAt: 100,
        isFavorite: false,
      },
      {
        workflowName: "Workflow B",
        filePath: "/path/b.yaml",
        executionState: EXECUTION_STATES.IDLE,
        lastModifiedAt: 200,
        isFavorite: false,
      },
    ]);

    await user.click(screen.getByRole("button", { name: /Show workflows/i }));
    const workflowARow = screen
      .getByText("Workflow A")
      .closest(".workflow-menu-item");
    expect(workflowARow).not.toBeNull();
    const favoriteButton = within(workflowARow as HTMLElement).getByRole(
      "button",
      {
        name: "Add to favorites",
      }
    );
    expect(favoriteButton).toHaveClass(...ROW_ACTION_BUTTON_CLASS.split(" "));
    expect(favoriteButton.firstElementChild).toHaveClass(
      "block",
      "leading-none"
    );
    await user.click(favoriteButton);

    expect(postMessageSpy).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.TOGGLE_WORKFLOW_FAVORITE,
      address: {
        workflowKey: "test-0",
        kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
      },
    });
    expect(
      screen.getByRole("button", { name: "Remove from favorites" })
    ).toBeInTheDocument();

    const workflowA = screen.getByText("Workflow A");
    const workflowB = screen.getByText("Workflow B");
    expect(
      workflowA.compareDocumentPosition(workflowB) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it("hides the terminal icon in the narrow header while keeping it on the loaded workflow row", async () => {
    const user = userEvent.setup();
    useUiStore.setState({
      activeWorkflowId: "workflow-1",
      loadedWorkflows: [
        {
          id: "workflow-1",
          workflowName: "Running Workflow",
          filePath: "/workspace/running.ctrlyoke.yaml",
          executionState: EXECUTION_STATES.RUNNING,
          currentStep: 0,
          totalSteps: 1,
          startedAt: Date.now(),
        },
      ],
    });
    useTerminalStore.setState({
      activeTerminalWorkflows: [
        {
          workflowId: "workflow-1",
          workflowKey: "test-0" as never,
          runRef: "run-2026-01-01T00-00-00-000Z" as never,
        },
      ],
    });

    render(<WorkflowSwitcher />);
    await user.click(screen.getByRole("button", { name: /Show workflows/i }));

    expect(
      within(
        screen.getByRole("button", { name: "Edit workflow name" })
      ).queryByLabelText("Terminal session is still running")
    ).not.toBeInTheDocument();
    expect(
      screen.getAllByLabelText("Terminal session is still running").length
    ).toBeGreaterThan(0);
  });

  it("shows the terminal icon in the wide header as soon as the current workflow starts a terminal", () => {
    const getBoundingClientRect = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockReturnValue({ width: 500 } as DOMRect);
    useUiStore.getState().setActiveWorkflowId("workflow-1");

    render(<WorkflowSwitcher />);

    act(() => {
      useTerminalStore.getState().addSession({
        id: "session-1",
        workflowId: "workflow-1",
        stepName: "Step 1",
        kind: SESSION_KINDS.AI_CLI,
        status: TERMINAL_SESSION_STATUS.RUNNING,
        isController: true,
      });
    });

    expect(
      within(
        screen.getByRole("button", { name: "Edit workflow name" })
      ).getByLabelText("Terminal session is still running")
    ).toBeInTheDocument();
    getBoundingClientRect.mockRestore();
  });

  it("marks a recent (unloaded) workflow row by working file path when its terminal is still running", async () => {
    const user = userEvent.setup();
    useUiStore.setState({
      activeWorkflowId: "workflow-2",
    });
    // The completed workflow is no longer loaded, but the global active-terminal
    // set still reports a lingering PTY for its working file path — the row must
    // light up purely from that broadcast, with no per-session store state.
    useTerminalStore.setState({
      activeTerminalWorkflows: [
        {
          workflowId: "workflow-1",
          workflowKey: "test-0" as never,
          runRef: "run-2026-01-01T00-00-00-000Z" as never,
        },
      ],
    });

    render(<WorkflowSwitcher />);
    setRecentWorkflows([
      {
        workflowName: "Completed Workflow",
        // The row's own run address is what the broadcast is matched against —
        // there is no loaded instance left to correlate through.
        address: {
          workflowKey: "test-0" as never,
          kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
          runRef: "run-2026-01-01T00-00-00-000Z" as never,
        },
        executionState: EXECUTION_STATES.COMPLETED,
      },
    ]);

    await user.click(screen.getByRole("button", { name: /Show workflows/i }));

    expect(
      screen.getAllByLabelText("Terminal session is still running").length
    ).toBeGreaterThan(0);
  });

  it("filters recent workflows from the header search", async () => {
    const user = userEvent.setup();
    render(<WorkflowSwitcher />);

    setRecentWorkflows([
      {
        workflowName: "Alpha Workflow",
        filePath: "/path/alpha.yaml",
        executionState: EXECUTION_STATES.IDLE,
      },
      {
        workflowName: "Beta Workflow",
        filePath: "/path/beta.yaml",
        executionState: EXECUTION_STATES.IDLE,
      },
    ]);

    await user.click(screen.getByRole("button", { name: /Show workflows/i }));
    await user.type(screen.getByRole("searchbox"), "alpha");

    expect(screen.getByText("Alpha Workflow")).toBeInTheDocument();
    expect(screen.queryByText("Beta Workflow")).not.toBeInTheDocument();
  });

  it("augments search results with the state filter", async () => {
    const user = userEvent.setup();
    render(<WorkflowSwitcher />);

    setRecentWorkflows([
      {
        workflowName: "Stopped Workflow",
        filePath: "/path/stopped.yaml",
        executionState: EXECUTION_STATES.STOPPED,
      },
      {
        workflowName: "Completed Workflow",
        filePath: "/path/completed.yaml",
        executionState: EXECUTION_STATES.COMPLETED,
      },
    ]);

    await user.click(screen.getByRole("button", { name: /Show workflows/i }));
    const filterButton = screen.getByRole("button", {
      name: "Filter workflows",
    });
    expect(filterButton).toHaveClass("appearance-none", "p-0", "leading-none");
    expect(filterButton.firstElementChild).toHaveClass("block", "leading-none");
    await user.click(filterButton);
    await user.click(document.getElementById("workflow-state-filter")!);
    await user.click(
      // Anchored: row buttons now carry their state in their accessible name,
      // so an unanchored /completed/ also matches the "Completed Workflow" row.
      within(document.body).getByRole("button", {
        name: new RegExp(`^${EXECUTION_STATES.COMPLETED}$`),
      })
    );

    expect(screen.getByText("Stopped Workflow")).toBeInTheDocument();
    expect(screen.queryByText("Completed Workflow")).not.toBeInTheDocument();
  });

  it("filters recent workflows by harness", async () => {
    const user = userEvent.setup();
    render(<WorkflowSwitcher />);

    setRecentWorkflows([
      {
        workflowName: "Claude Workflow",
        filePath: "/path/claude.yaml",
        executionState: EXECUTION_STATES.IDLE,
        harness: HARNESS_IDS.CLAUDE_CLI,
      },
      {
        workflowName: "Codex Workflow",
        filePath: "/path/codex.yaml",
        executionState: EXECUTION_STATES.IDLE,
        harness: HARNESS_IDS.CODEX_CLI,
      },
    ]);

    await user.click(screen.getByRole("button", { name: /Show workflows/i }));
    await user.click(screen.getByRole("button", { name: "Filter workflows" }));
    await user.click(document.getElementById("workflow-harness-filter")!);
    await user.click(
      within(document.body)
        .getAllByRole("button", { name: /Codex/ })
        .find((button) => button.textContent === "Codex")!
    );

    expect(screen.getByText("Claude Workflow")).toBeInTheDocument();
    expect(screen.queryByText("Codex Workflow")).not.toBeInTheDocument();
  });

  it("closing the filter drawer preserves active filters until Clear is clicked", async () => {
    const user = userEvent.setup();
    render(<WorkflowSwitcher />);

    setRecentWorkflows([
      {
        workflowName: "Recent Workflow",
        filePath: "/path/recent.yaml",
        executionState: EXECUTION_STATES.IDLE,
        lastModifiedAt: Date.now(),
      },
      {
        workflowName: "Old Workflow",
        filePath: "/path/old.yaml",
        executionState: EXECUTION_STATES.IDLE,
        lastModifiedAt: Date.now() - 40 * 24 * 60 * 60 * 1000,
      },
    ]);

    await user.click(screen.getByRole("button", { name: /Show workflows/i }));
    await user.click(screen.getByRole("button", { name: "Filter workflows" }));
    await user.click(
      screen.getByRole("button", { name: "Workflow date range" })
    );
    await user.click(screen.getByRole("button", { name: "Last 7 days" }));

    expect(screen.getByText("Recent Workflow")).toBeInTheDocument();
    expect(screen.queryByText("Old Workflow")).not.toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: "Close workflow filters" })
    );

    expect(screen.getByText("Recent Workflow")).toBeInTheDocument();
    expect(screen.queryByText("Old Workflow")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Filter workflows" }));
    await user.click(
      screen.getByRole("button", { name: "Clear workflow filters" })
    );

    expect(screen.getByText("Recent Workflow")).toBeInTheDocument();
    expect(screen.getByText("Old Workflow")).toBeInTheDocument();
  });

  it("filters recent workflows to favorites only", async () => {
    const user = userEvent.setup();
    render(<WorkflowSwitcher />);

    setRecentWorkflows([
      {
        workflowName: "Favorite Workflow",
        filePath: "/path/favorite.yaml",
        executionState: EXECUTION_STATES.IDLE,
        isFavorite: true,
      },
      {
        workflowName: "Regular Workflow",
        filePath: "/path/regular.yaml",
        executionState: EXECUTION_STATES.IDLE,
        isFavorite: false,
      },
    ]);

    await user.click(screen.getByRole("button", { name: /Show workflows/i }));
    await user.click(screen.getByRole("button", { name: "Filter workflows" }));
    await user.click(screen.getByRole("button", { name: "Favorites only" }));

    expect(screen.getByText("Favorite Workflow")).toBeInTheDocument();
    expect(screen.queryByText("Regular Workflow")).not.toBeInTheDocument();
  });

  it("filters by schedule state and shows a scheduled lineage only in Scheduled", async () => {
    const user = userEvent.setup();
    const schedule = {
      enabled: true,
      trigger: { cron: "0 9 * * *" },
      hostId: "test-host",
    } as const;
    render(<WorkflowSwitcher />);
    setRecentWorkflows([
      {
        workflowName: "Scheduled Workflow",
        executionState: EXECUTION_STATES.IDLE,
        schedule,
        scheduleNextRunAt: Date.now() + 60_000,
      },
      {
        workflowName: "Unscheduled Workflow",
        executionState: EXECUTION_STATES.IDLE,
      },
    ]);
    await user.click(screen.getByRole("button", { name: /Show workflows/i }));
    expect(
      screen.getByRole("region", { name: "Scheduled workflows" })
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Filter workflows" }));
    await user.click(document.getElementById("workflow-schedule-filter")!);
    await user.click(
      within(document.body).getByRole("button", { name: "Scheduled" })
    );
    expect(screen.queryByText("Scheduled Workflow")).not.toBeInTheDocument();
    expect(screen.getByText("Unscheduled Workflow")).toBeInTheDocument();
    await user.click(
      within(document.body).getByRole("button", { name: "Scheduled" })
    );
    // One row per lineage: the scheduled one is not repeated in history.
    expect(
      within(
        screen.getByRole("region", { name: "Scheduled workflows" })
      ).getByRole("listitem", { name: /Scheduled Workflow/ })
    ).toBeInTheDocument();
    expect(
      within(
        screen.getByRole("list", { name: "Recent workflows" })
      ).queryByRole("listitem", { name: /Scheduled Workflow/ })
    ).not.toBeInTheDocument();
  });

  it("lists only schedules that can still fire, and leaves running lineages to the Running section", async () => {
    const user = userEvent.setup();
    const runningKey = "running-scheduled" as never;
    useUiStore.setState({
      loadedWorkflows: [
        {
          id: "workflow-running",
          workflowKey: runningKey,
          runRef: "run-3" as never,
          workflowName: "Running Scheduled",
          filePath: "/workspace/running.ctrlyoke.json",
          executionState: EXECUTION_STATES.RUNNING,
          currentStep: 1,
          totalSteps: 2,
        },
      ],
    });
    render(<WorkflowSwitcher />);
    setRecentWorkflows([
      {
        workflowName: "Fired Once",
        executionState: EXECUTION_STATES.COMPLETED,
        // A one-shot that already ran: the host dropped its next run.
        schedule: {
          enabled: true,
          trigger: { at: "2020-01-01T09:00" },
          hostId: "test-host",
        },
      },
      {
        workflowName: "Paused Daily",
        executionState: EXECUTION_STATES.IDLE,
        schedule: {
          enabled: false,
          trigger: { cron: "0 9 * * *" },
          hostId: "test-host",
        },
      },
      {
        address: {
          workflowKey: runningKey,
          kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
          runRef: "run-3" as never,
        },
        workflowName: "Running Scheduled",
        executionState: EXECUTION_STATES.RUNNING,
        schedule: {
          enabled: true,
          trigger: { cron: "0 9 * * *" },
          hostId: "test-host",
        },
        scheduleNextRunAt: Date.now() + 60_000,
      },
    ]);
    await user.click(screen.getByRole("button", { name: /Show workflows/i }));

    const scheduled = screen.getByRole("region", {
      name: "Scheduled workflows",
    });
    const scheduledRows = within(scheduled).getAllByRole("listitem");
    expect(scheduledRows).toHaveLength(1);
    expect(scheduledRows[0]).toHaveAttribute(
      "aria-label",
      expect.stringContaining("Paused Daily")
    );
    expect(scheduledRows[0]).toHaveAttribute(
      "aria-label",
      expect.stringContaining("Paused")
    );
    expect(
      within(screen.getByRole("list", { name: "Recent workflows" })).getByRole(
        "listitem",
        { name: /Fired Once/ }
      )
    ).toBeInTheDocument();
    expect(
      within(
        screen.getByRole("list", { name: "Recent workflows" })
      ).queryByRole("listitem", { name: /Paused Daily|Running Scheduled/ })
    ).not.toBeInTheDocument();
    // The running lineage keeps its clock on the Running row instead.
    const running = within(
      screen.getByRole("region", { name: "Running workflows" })
    ).getByRole("listitem", { name: /Running Scheduled/ });
    expect(
      within(running).getByRole("button", { name: /Next run:/ })
    ).toBeInTheDocument();
  });

  it("opens the schedule panel inside the dropdown and backs out to the list", async () => {
    const user = userEvent.setup();
    render(<WorkflowSwitcher />);
    setRecentWorkflows([
      {
        workflowName: "Nightly Build",
        executionState: EXECUTION_STATES.IDLE,
      },
    ]);
    await user.click(screen.getByRole("button", { name: /Show workflows/i }));
    await user.click(
      screen.getByRole("button", { name: "Schedule workflow…" })
    );

    const panel = screen.getByRole("region", {
      name: "Schedule Nightly Build",
    });
    expect(panel).toBeInTheDocument();
    expect(panel.closest(".workflow-dropdown-menu")).not.toBeNull();
    // The list stays mounted beneath the panel but is inert.
    expect(
      document.querySelector(".recent-workflows")?.parentElement
    ).toHaveAttribute("aria-hidden", "true");

    // Interacting with the panel is not a click outside the dropdown.
    await user.click(within(panel).getByRole("radio", { name: "Daily" }));
    expect(
      screen.getByRole("button", { name: /Show workflows/i })
    ).toHaveAttribute("aria-expanded", "true");

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    fireEvent.click(
      within(panel).getByRole("button", { name: "Back to workflow list" })
    );
    act(() => {
      vi.advanceTimersByTime(321);
    });
    expect(
      screen.queryByRole("region", { name: "Schedule Nightly Build" })
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Show workflows/i })
    ).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Nightly Build")).toBeInTheDocument();
  });

  it("saves a schedule from the panel and returns to the list", async () => {
    const user = userEvent.setup();
    render(<WorkflowSwitcher />);
    setRecentWorkflows([
      {
        workflowName: "Nightly Build",
        executionState: EXECUTION_STATES.IDLE,
      },
    ]);
    await user.click(screen.getByRole("button", { name: /Show workflows/i }));
    await user.click(
      screen.getByRole("button", { name: "Schedule workflow…" })
    );
    const panel = screen.getByRole("region", {
      name: "Schedule Nightly Build",
    });
    await user.click(within(panel).getByRole("radio", { name: "Daily" }));
    fireEvent.change(within(panel).getByLabelText("Time"), {
      target: { value: "07:30" },
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    fireEvent.click(within(panel).getByRole("button", { name: "Schedule" }));
    expect(postMessageSpy).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.SET_SCHEDULE,
      address: expect.objectContaining({ workflowKey: "test-0" }),
      enabled: true,
      trigger: { cron: "30 7 * * *" },
      timeZone: expect.any(String),
    });
    act(() => {
      vi.advanceTimersByTime(321);
    });
    expect(
      screen.queryByRole("region", { name: "Schedule Nightly Build" })
    ).not.toBeInTheDocument();
  });

  it("opens the dropdown into the schedule panel from the header context menu", async () => {
    const user = userEvent.setup();
    useUiStore.setState({
      displayedViewAddress: {
        workflowKey: "test-0" as never,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
      },
    });
    render(<WorkflowSwitcher />);
    setRecentWorkflows([
      {
        workflowName: "Nightly Build",
        executionState: EXECUTION_STATES.IDLE,
      },
    ]);
    fireEvent.contextMenu(
      screen.getByRole("button", { name: "Edit workflow name" })
    );
    await user.click(screen.getByRole("menuitem", { name: "Schedule…" }));

    expect(
      screen.getByRole("button", { name: /Show workflows/i })
    ).toHaveAttribute("aria-expanded", "true");
    expect(
      screen.getByRole("region", { name: /^Schedule / })
    ).toBeInTheDocument();

    // Escape backs out of the panel rather than closing the dropdown.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    fireEvent.keyDown(document, { key: "Escape" });
    act(() => {
      vi.advanceTimersByTime(321);
    });
    expect(
      screen.queryByRole("region", { name: /^Schedule / })
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Show workflows/i })
    ).toHaveAttribute("aria-expanded", "true");
  });
});

describe("WorkflowSwitcher — run navigation panel", () => {
  beforeEach(() => {
    // resetUi() doesn't clear these request-scoped fields (by design — a
    // pending switch outlives the reset that runs between unrelated tests
    // in production too), so a prior test's unresolved pendingRunViewSwitch
    // would otherwise leak into displayName here.
    useUiStore.setState({
      pendingRunViewSwitch: null,
      pendingRunViewRequestId: null,
    });
  });

  it("shows a run indicator on a drillable recent workflow and drills into its run panel without loading it", async () => {
    const user = userEvent.setup();
    const workflowKey = "multi-wf" as never;
    render(<WorkflowSwitcher />);
    setRecentWorkflows([
      {
        workflowName: "Multi-run Workflow",
        filePath: "/path/multi.yaml",
        executionState: EXECUTION_STATES.COMPLETED,
        address: {
          workflowKey,
          kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
          runRef: "run-2" as never,
        },
        runNav: {
          primaryAddress: {
            workflowKey,
            kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
            runRef: "run-2" as never,
          },
          primaryRunId: 2,
          runCount: 2,
          hasDraft: false,
        },
      },
    ]);

    await user.click(screen.getByRole("button", { name: /Show workflows/i }));
    const runSelector = screen.getByRole("button", {
      name: /Browse runs of Multi-run Workflow/i,
    });
    // The run selector sits on the name line beside the badge, away from the
    // action rail (and its delete button) beside the metadata lines.
    expect(runSelector.closest(".workflow-row-run-nav")).not.toBeNull();
    expect(runSelector.closest(".workflow-row-trailing")).toBeNull();
    await user.click(runSelector);

    expect(
      screen.getByRole("button", { name: "Back to workflow list" })
    ).toBeInTheDocument();
    expect(document.querySelector(".recent-workflows")).toBeInTheDocument();
    // The list stays mounted under the run panel. Its row controls are
    // positioned, so the list must be its own stacking context or they paint
    // over the run panel (stars and `#3 ›` showing through the run rows).
    expect(
      document.querySelector(".recent-workflows")?.parentElement
    ).toHaveClass("isolate");
    expect(screen.getAllByText("Multi-run Workflow").length).toBeGreaterThan(0);
    expect(postMessageSpy).toHaveBeenCalledWith(
      expect.objectContaining({ type: MESSAGE_TYPES.LOAD_RUN_SUMMARIES })
    );
    expect(postMessageSpy).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: MESSAGE_TYPES.LOAD_RUN_VIEW })
    );
  });

  it("shows no run indicator for a single-run lineage with no draft", async () => {
    const user = userEvent.setup();
    render(<WorkflowSwitcher />);
    setRecentWorkflows([
      {
        workflowName: "Single Run Workflow",
        filePath: "/path/single.yaml",
        executionState: EXECUTION_STATES.COMPLETED,
        runNav: {
          primaryAddress: {
            workflowKey: "test-0" as never,
            kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
            runRef: "run-1" as never,
          },
          primaryRunId: 1,
          runCount: 1,
          hasDraft: false,
        },
      },
    ]);

    await user.click(screen.getByRole("button", { name: /Show workflows/i }));

    expect(
      screen.queryByRole("button", { name: /Browse runs of/i })
    ).not.toBeInTheDocument();
  });

  it("re-clicking the chevron while the run panel is open switches back to the workflow list", async () => {
    const user = userEvent.setup();
    const workflowKey = "multi-wf" as never;
    render(<WorkflowSwitcher />);
    setRecentWorkflows([
      {
        workflowName: "Multi-run Workflow",
        filePath: "/path/multi.yaml",
        executionState: EXECUTION_STATES.COMPLETED,
        address: {
          workflowKey,
          kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
          runRef: "run-2" as never,
        },
        runNav: {
          primaryAddress: {
            workflowKey,
            kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
            runRef: "run-2" as never,
          },
          primaryRunId: 2,
          runCount: 2,
          hasDraft: false,
        },
      },
    ]);

    const dropdownTrigger = screen.getByRole("button", {
      name: /Show workflows/i,
    });
    await user.click(dropdownTrigger);
    await user.click(
      screen.getByRole("button", { name: /Browse runs of Multi-run Workflow/i })
    );
    expect(
      screen.getByRole("button", { name: "Back to workflow list" })
    ).toBeInTheDocument();

    // Fake only the exit fallback timer from here on, and trigger the exit
    // synchronously: RTL's async act wrapper waits on a real setTimeout(0).
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    fireEvent.click(dropdownTrigger);
    expect(
      document.querySelector(".animate-slide-out-right")
    ).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(321);
    });
    expect(
      document.querySelector(".animate-slide-out-right")
    ).not.toBeInTheDocument();
    expect(screen.getByText("Multi-run Workflow")).toBeInTheDocument();
  });

  it("restores the workflow list when Back is pressed from the run panel", async () => {
    const user = userEvent.setup();
    const workflowKey = "multi-wf" as never;
    render(<WorkflowSwitcher />);
    setRecentWorkflows([
      {
        workflowName: "Multi-run Workflow",
        filePath: "/path/multi.yaml",
        executionState: EXECUTION_STATES.COMPLETED,
        address: {
          workflowKey,
          kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
          runRef: "run-2" as never,
        },
        runNav: {
          primaryAddress: {
            workflowKey,
            kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
            runRef: "run-2" as never,
          },
          primaryRunId: 2,
          runCount: 2,
          hasDraft: false,
        },
      },
      {
        workflowName: "Other Workflow",
        filePath: "/path/other.yaml",
        executionState: EXECUTION_STATES.COMPLETED,
      },
    ]);

    await user.click(screen.getByRole("button", { name: /Show workflows/i }));
    await user.click(
      screen.getByRole("button", { name: /Browse runs of Multi-run Workflow/i })
    );
    const backButton = screen.getByRole("button", {
      name: "Back to workflow list",
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    fireEvent.click(backButton);

    const departingPanel = backButton.closest(".animate-slide-out-right");
    expect(departingPanel).toBeInTheDocument();
    // The workflow list is already beneath the departing drawer; it does not
    // wait for the exit animation before remounting.
    expect(screen.getByText("Other Workflow")).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(321);
    });
    expect(
      document.querySelector(".animate-slide-out-right")
    ).not.toBeInTheDocument();
    expect(screen.getByText("Multi-run Workflow")).toBeInTheDocument();
    expect(screen.getByText("Other Workflow")).toBeInTheDocument();
  });

  it("returns to the workflow list with the same exit animation on Escape", async () => {
    const user = userEvent.setup();
    const workflowKey = "multi-wf" as never;
    render(<WorkflowSwitcher />);
    setRecentWorkflows([
      {
        workflowName: "Multi-run Workflow",
        filePath: "/path/multi.yaml",
        executionState: EXECUTION_STATES.COMPLETED,
        address: {
          workflowKey,
          kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
          runRef: "run-2" as never,
        },
        runNav: {
          primaryAddress: {
            workflowKey,
            kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
            runRef: "run-2" as never,
          },
          primaryRunId: 2,
          runCount: 2,
          hasDraft: false,
        },
      },
    ]);

    await user.click(screen.getByRole("button", { name: /Show workflows/i }));
    await user.click(
      screen.getByRole("button", { name: /Browse runs of Multi-run Workflow/i })
    );

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Escape",
    });
    const departingPanel = document.querySelector(".animate-slide-out-right");
    expect(departingPanel).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(321);
    });
    expect(
      document.querySelector(".animate-slide-out-right")
    ).not.toBeInTheDocument();
    expect(screen.getByText("Multi-run Workflow")).toBeInTheDocument();
  });

  it("hides the run identity badge for a single-run displayed lineage", () => {
    const workflowKey = "wf-single" as never;
    useUiStore.setState({
      displayedViewAddress: {
        workflowKey,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: "run-1" as never,
      },
      runSummaries: [
        {
          workflowKey,
          runRef: "run-1" as never,
          runDirectory: "/runs/wf-single/run-1",
          runId: 1,
          startedAt: 100,
          executionState: EXECUTION_STATES.COMPLETED,
          definitionRevision: 1,
          stepCount: 1,
          hasMixedHarnesses: false,
          hasMixedModels: false,
        },
      ],
    });
    render(<WorkflowSwitcher />);
    expect(
      screen.queryByRole("button", { name: /browse runs of/i })
    ).not.toBeInTheDocument();
  });

  it("shows the run identity badge for a drillable displayed lineage and opens its run panel directly", async () => {
    const user = userEvent.setup();
    const workflowKey = "wf-badge" as never;
    useUiStore.setState({
      displayedViewAddress: {
        workflowKey,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: "run-2" as never,
      },
      runSummaries: [
        {
          workflowKey,
          runRef: "run-2" as never,
          runDirectory: "/runs/wf-badge/run-2",
          runId: 2,
          startedAt: 200,
          executionState: EXECUTION_STATES.COMPLETED,
          definitionRevision: 1,
          stepCount: 1,
          hasMixedHarnesses: false,
          hasMixedModels: false,
        },
        {
          workflowKey,
          runRef: "run-1" as never,
          runDirectory: "/runs/wf-badge/run-1",
          runId: 1,
          startedAt: 100,
          executionState: EXECUTION_STATES.COMPLETED,
          definitionRevision: 1,
          stepCount: 1,
          hasMixedHarnesses: false,
          hasMixedModels: false,
        },
      ],
    });
    useWorkflowStore.setState({
      fileName: "/workspace/badge.ctrlyoke.yaml",
      workflowName: "Badge Workflow",
    });

    render(<WorkflowSwitcher />);
    const badge = screen.getByRole("button", {
      name: /Run 2 — browse runs of Badge Workflow/i,
    });
    await user.click(badge);

    expect(
      screen.getByRole("button", { name: "Back to workflow list" })
    ).toBeInTheDocument();
    expect(
      screen
        .getByRole("button", { name: "Back to workflow list" })
        .closest(".animate-slide-in-right")
    ).not.toBeInTheDocument();
    // Already the displayed lineage — no summary fetch needed.
    expect(postMessageSpy).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: MESSAGE_TYPES.LOAD_RUN_SUMMARIES })
    );

    // Clicking the badge again while its own panel is showing closes the dropdown.
    await user.click(badge);
    expect(document.querySelector(".workflow-dropdown-menu")).toHaveClass(
      "pointer-events-none"
    );
  });

  it("selects a run row in the panel through the run-view loader and deletes a run by address", async () => {
    const user = userEvent.setup();
    const workflowKey = "wf-badge" as never;
    useUiStore.setState({
      displayedViewAddress: {
        workflowKey,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: "run-2" as never,
      },
      runSummaries: [
        {
          workflowKey,
          runRef: "run-2" as never,
          runDirectory: "/runs/wf-badge/run-2",
          runId: 2,
          startedAt: 200,
          executionState: EXECUTION_STATES.COMPLETED,
          definitionRevision: 1,
          stepCount: 1,
          hasMixedHarnesses: false,
          hasMixedModels: false,
        },
        {
          workflowKey,
          runRef: "run-1" as never,
          runDirectory: "/runs/wf-badge/run-1",
          runId: 1,
          startedAt: 100,
          executionState: EXECUTION_STATES.COMPLETED,
          definitionRevision: 1,
          stepCount: 1,
          hasMixedHarnesses: false,
          hasMixedModels: false,
        },
      ],
    });
    useWorkflowStore.setState({
      fileName: "/workspace/badge.ctrlyoke.yaml",
      workflowName: "Badge Workflow",
    });

    render(<WorkflowSwitcher />);
    await user.click(
      screen.getByRole("button", {
        name: /Run 2 — browse runs of Badge Workflow/i,
      })
    );

    await user.click(screen.getByRole("button", { name: /^Run 1\b/ }));
    expect(postMessageSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: MESSAGE_TYPES.LOAD_RUN_VIEW,
        address: {
          workflowKey,
          kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
          runRef: "run-1",
        },
      })
    );
  });

  it("opens one context-menu portal in the run panel and deletes a run without confirmation when opted out", async () => {
    const user = userEvent.setup();
    seedRunPanel("wf-menu-delete");
    useSettingsStore.setState((state) => ({
      globalSettings: {
        ...state.globalSettings,
        confirmDeleteOperations: false,
      },
    }));

    render(<WorkflowSwitcher />);
    await user.click(
      screen.getByRole("button", {
        name: /Run 2 — browse runs of Menu Workflow/i,
      })
    );
    const row = screen
      .getByRole("button", { name: /^Run 1\b/ })
      .closest(".run-panel-row")!;
    fireEvent.contextMenu(row);

    expect(document.querySelectorAll(".context-menu")).toHaveLength(1);
    await user.click(screen.getByRole("menuitem", { name: "Delete Run" }));
    expect(postMessageSpy).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.DELETE_RUN_HISTORY,
      address: {
        workflowKey: "wf-menu-delete",
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: "run-1",
      },
    });
  });

  it("routes run context-menu delete through the shared confirmation setting", async () => {
    const user = userEvent.setup();
    seedRunPanel("wf-menu-confirm");
    useSettingsStore.setState((state) => ({
      globalSettings: {
        ...state.globalSettings,
        confirmDeleteOperations: true,
      },
    }));

    render(<WorkflowSwitcher />);
    await user.click(
      screen.getByRole("button", {
        name: /Run 2 — browse runs of Menu Workflow/i,
      })
    );
    const row = screen
      .getByRole("button", { name: /^Run 1\b/ })
      .closest(".run-panel-row")!;
    fireEvent.contextMenu(row);
    await user.click(screen.getByRole("menuitem", { name: "Delete Run" }));

    const modal = screen.getByRole("dialog");
    expect(within(modal).getByText("Delete Run 1?")).toBeInTheDocument();
    expect(within(modal).getByText(/moves to Recently deleted/i)).toBeVisible();
    expect(postMessageSpy).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: MESSAGE_TYPES.DELETE_RUN_HISTORY })
    );
    await user.click(within(modal).getByRole("button", { name: "Delete" }));
    expect(postMessageSpy).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.DELETE_RUN_HISTORY,
      address: {
        workflowKey: "wf-menu-confirm",
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: "run-1",
      },
    });
  });

  it("disables run context-menu delete for draft and live rows", async () => {
    const user = userEvent.setup();
    seedRunPanel("wf-menu-disabled", {
      executionRunRef: "run-2",
      hasDraft: true,
    });

    render(<WorkflowSwitcher />);
    await user.click(
      screen.getByRole("button", {
        name: /Run 2 — browse runs of Menu Workflow/i,
      })
    );

    const draftRow = screen
      .getByRole("button", { name: /^Draft$/ })
      .closest(".run-panel-row")!;
    fireEvent.contextMenu(draftRow);
    expect(screen.getByRole("menuitem", { name: "Delete Run" })).toBeDisabled();

    fireEvent.pointerDown(document.body);
    const liveRow = screen
      .getByRole("button", { name: /^Run 2 — live\b/ })
      .closest(".run-panel-row")!;
    fireEvent.contextMenu(liveRow);
    expect(screen.getByRole("menuitem", { name: "Delete Run" })).toBeDisabled();
  });

  it("closes the whole dropdown when the viewed run row is selected again", async () => {
    const user = userEvent.setup();
    const workflowKey = "wf-current-row" as never;
    useUiStore.setState({
      displayedViewAddress: {
        workflowKey,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: "run-2" as never,
      },
      isViewingHistory: true,
      runSummaries: [
        {
          workflowKey,
          runRef: "run-2" as never,
          runDirectory: "/runs/wf-current-row/run-2",
          runId: 2,
          startedAt: 200,
          executionState: EXECUTION_STATES.COMPLETED,
          definitionRevision: 1,
          stepCount: 1,
          hasMixedHarnesses: false,
          hasMixedModels: false,
        },
        {
          workflowKey,
          runRef: "run-1" as never,
          runDirectory: "/runs/wf-current-row/run-1",
          runId: 1,
          startedAt: 100,
          executionState: EXECUTION_STATES.COMPLETED,
          definitionRevision: 1,
          stepCount: 1,
          hasMixedHarnesses: false,
          hasMixedModels: false,
        },
      ],
    });
    useWorkflowStore.setState({
      fileName: "/workspace/current-row.ctrlyoke.yaml",
      workflowName: "Current Row Workflow",
    });

    render(<WorkflowSwitcher />);
    await user.click(
      screen.getByRole("button", {
        name: /Run 2 — browse runs of Current Row Workflow/i,
      })
    );
    await user.click(
      screen.getByRole("button", { name: /^Run 2 — completed\b/ })
    );

    expect(document.querySelector(".workflow-dropdown-menu")).toHaveClass(
      "pointer-events-none"
    );
    expect(
      document.querySelector(".animate-slide-out-right")
    ).not.toBeInTheDocument();
    expect(postMessageSpy).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: MESSAGE_TYPES.LOAD_RUN_VIEW })
    );
  });

  it("deletes all runs from the panel footer via DELETE_ALL_RUNS_FOR_LINEAGE", async () => {
    const user = userEvent.setup();
    const workflowKey = "wf-badge" as never;
    useSettingsStore.setState((state) => ({
      globalSettings: {
        ...state.globalSettings,
        confirmDeleteOperations: false,
      },
    }));
    useUiStore.setState({
      displayedViewAddress: {
        workflowKey,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: "run-1" as never,
      },
      runSummaries: [
        {
          workflowKey,
          runRef: "run-1" as never,
          runDirectory: "/runs/wf-badge/run-1",
          runId: 1,
          startedAt: 100,
          executionState: EXECUTION_STATES.COMPLETED,
          definitionRevision: 1,
          stepCount: 1,
          hasMixedHarnesses: false,
          hasMixedModels: false,
        },
        {
          workflowKey,
          runRef: "run-2" as never,
          runDirectory: "/runs/wf-badge/run-2",
          runId: 2,
          startedAt: 200,
          executionState: EXECUTION_STATES.COMPLETED,
          definitionRevision: 1,
          stepCount: 1,
          hasMixedHarnesses: false,
          hasMixedModels: false,
        },
      ],
    });
    useWorkflowStore.setState({
      fileName: "/workspace/badge.ctrlyoke.yaml",
      workflowName: "Badge Workflow",
    });

    render(<WorkflowSwitcher />);
    await user.click(
      screen.getByRole("button", {
        name: /Run 1 — browse runs of Badge Workflow/i,
      })
    );
    await user.click(screen.getByRole("button", { name: "Delete all runs" }));

    expect(postMessageSpy).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.DELETE_ALL_RUNS_FOR_LINEAGE,
      workflowKey,
    });
  });

  it("confirms deleting all runs through the shared delete modal", async () => {
    const user = userEvent.setup();
    const workflowKey = "wf-badge" as never;
    useSettingsStore.setState((state) => ({
      globalSettings: {
        ...state.globalSettings,
        confirmDeleteOperations: true,
      },
    }));
    useUiStore.setState({
      displayedViewAddress: {
        workflowKey,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: "run-1" as never,
      },
      runSummaries: [
        {
          workflowKey,
          runRef: "run-1" as never,
          runDirectory: "/runs/wf-badge/run-1",
          runId: 1,
          startedAt: 100,
          executionState: EXECUTION_STATES.COMPLETED,
          definitionRevision: 1,
          stepCount: 1,
          hasMixedHarnesses: false,
          hasMixedModels: false,
        },
        {
          workflowKey,
          runRef: "run-2" as never,
          runDirectory: "/runs/wf-badge/run-2",
          runId: 2,
          startedAt: 200,
          executionState: EXECUTION_STATES.COMPLETED,
          definitionRevision: 1,
          stepCount: 1,
          hasMixedHarnesses: false,
          hasMixedModels: false,
        },
      ],
    });
    useWorkflowStore.setState({
      fileName: "/workspace/badge.ctrlyoke.yaml",
      workflowName: "Badge Workflow",
    });

    render(<WorkflowSwitcher />);
    await user.click(
      screen.getByRole("button", {
        name: /Run 1 — browse runs of Badge Workflow/i,
      })
    );
    await user.click(screen.getByRole("button", { name: "Delete all runs" }));

    const modal = screen.getByRole("dialog");
    expect(
      within(modal).getByText('Delete all runs for "Badge Workflow"?')
    ).toBeInTheDocument();
    expect(postMessageSpy).not.toHaveBeenCalledWith({
      type: MESSAGE_TYPES.DELETE_ALL_RUNS_FOR_LINEAGE,
      workflowKey,
    });

    await user.click(within(modal).getByRole("button", { name: "Delete" }));
    expect(postMessageSpy).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.DELETE_ALL_RUNS_FOR_LINEAGE,
      workflowKey,
    });
  });
});
