import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useInlineTestRunControls } from "@hooks/useInlineTestRunControls";
import { Icon } from "../../../components/shared/Icon";
import { INLINE_TEST_RUN_LIST_STATUSES } from "@store/inlineTestRunStore";
import { workflowViewAddressKey } from "@utils/viewAddress";
import { EXECUTION_STATES } from "@root/types/DashboardConstants";
import { InlineTestRunConfirmModal } from "../../../components/workflow/InlineTestRunConfirmModal";
import { useUiStore } from "@store/uiStore";
import { useInlineTestRunStore } from "@store/inlineTestRunStore";
import { getVsCodeApi } from "@hooks/useVsCodeApi";
import { MESSAGE_TYPES } from "@/types/messages";
import {
  INLINE_FRAME_MODES,
  INLINE_PROJECTION_COMMIT_FAILURE_REASONS,
  INLINE_PROJECTION_READ_ONLY_REASONS,
  INLINE_PROJECTION_UI_TEXT,
  INLINE_TEST_RUN_CONFIRMATION_KINDS,
  INLINE_TEST_RUN_ICON,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "@root/types/DashboardConstants";
import type { WorkflowViewAddress } from "@root/types/CtrlYokeTypes";
import type { InlineProjectionViewFrame } from "@root/types/WebviewMessageTypes";

type InlineAddress = Extract<WorkflowViewAddress, { kind: "inline" }>;

const ADDRESS: InlineAddress = {
  workflowKey: "parent" as never,
  kind: WORKFLOW_VIEW_ADDRESS_KIND.INLINE,
  base: {
    workflowKey: "parent" as never,
    kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
  },
  inlinePath: ["step-1"],
};

function frame(
  overrides: Partial<InlineProjectionViewFrame> = {}
): InlineProjectionViewFrame {
  return {
    depth: 1,
    address: ADDRESS,
    committed: true,
    label: "Step 3",
    summary: "Inline workflow",
    ...overrides,
  };
}

function openFrame(
  overrides: Partial<InlineProjectionViewFrame> = {},
  revision: number | null = 7
): void {
  useUiStore.setState({
    inlineFrames: [frame(overrides)],
    displayedViewAddress: ADDRESS,
    displayedDefinitionRevision: revision,
    pendingRunViewRequestId: null,
  });
}

/** The header's three slots, rendered from the hook it uses inside an inline workflow. */
function SlotsHarness() {
  const controls = useInlineTestRunControls();
  return (
    <>
      {(controls.slot1Hidden
        ? [controls.slot2, controls.slot3]
        : [controls.slot1, controls.slot2, controls.slot3]
      ).map((slot) => (
        <button
          key={slot.label}
          type="button"
          disabled={!slot.enabled}
          title={slot.title}
          aria-label={slot.label}
          onClick={() => controls.onAction(slot.action)}
        >
          <Icon name={slot.icon} />
        </button>
      ))}
    </>
  );
}

function activeTestRun(executionState: string): void {
  useInlineTestRunStore.setState({
    runLists: {
      [workflowViewAddressKey(ADDRESS)]: {
        status: INLINE_TEST_RUN_LIST_STATUSES.LOADED,
        requestId: "r1",
        workflowKey: "test-lineage" as never,
        runs: [],
      },
    },
  });
  useUiStore.setState({
    loadedWorkflows: [
      {
        id: "inst-test",
        workflowKey: "test-lineage",
        runRef: "run-1",
        executionState,
      },
    ] as never,
  });
}

const TEST_RUN_ADDRESS = {
  workflowKey: "test-lineage",
  kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
  runRef: "run-1",
};

describe("Test run controls inside an inline workflow", () => {
  let postMessage: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    useUiStore.getState().resetUi();
    useInlineTestRunStore.getState().reset();
    postMessage = vi.spyOn(getVsCodeApi(), "postMessage");
  });

  afterEach(() => {
    cleanup();
    postMessage.mockRestore();
  });

  const button = () =>
    screen.getByRole("button", {
      name: INLINE_PROJECTION_UI_TEXT.TEST_RUN_LABEL,
    });

  it("is enabled on a committed frame, with the debug-alt icon and the isolation tooltip", () => {
    openFrame();
    render(<SlotsHarness />);

    expect(button()).toBeEnabled();
    expect(button()).toHaveAttribute(
      "title",
      INLINE_PROJECTION_UI_TEXT.TEST_RUN_TOOLTIP
    );
    expect(INLINE_PROJECTION_UI_TEXT.TEST_RUN_TOOLTIP).toMatch(
      /isolated from the parent run, without changing it/
    );
    expect(
      button().querySelector(`.codicon-${INLINE_TEST_RUN_ICON}`)
    ).not.toBeNull();
    expect(INLINE_TEST_RUN_ICON).toBe("debug-alt");
  });

  it("sends RUN_INLINE_TEST with the address and the committed revision", () => {
    openFrame({}, 7);
    render(<SlotsHarness />);

    fireEvent.click(button());

    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: MESSAGE_TYPES.RUN_INLINE_TEST,
        address: ADDRESS,
        expectedDefinitionRevision: 7,
      })
    );
    expect(useInlineTestRunStore.getState().launching).toBe(true);
  });

  it("is disabled, with a reason, on an uncommitted frame", () => {
    openFrame({ committed: false, address: null });
    render(<SlotsHarness />);

    expect(button()).toBeDisabled();
    expect(button()).toHaveAttribute(
      "title",
      INLINE_PROJECTION_UI_TEXT.TEST_RUN_DISABLED_UNCOMMITTED
    );
    fireEvent.click(button());
    expect(postMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: MESSAGE_TYPES.RUN_INLINE_TEST })
    );
  });

  it("stays enabled while the projection is read-only: a Test run never touches the parent run", () => {
    openFrame();
    useUiStore.setState({
      inlineProjectionReadOnly: {
        reason: INLINE_PROJECTION_READ_ONLY_REASONS.STEP_STARTED,
        message: "started",
      },
    });
    render(<SlotsHarness />);

    expect(button()).toBeEnabled();
    fireEvent.click(button());
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: MESSAGE_TYPES.RUN_INLINE_TEST })
    );
  });

  it("is enabled in a run-mode frame on a run base", () => {
    openFrame({ mode: INLINE_FRAME_MODES.RUN });
    useUiStore.setState({
      inlineProjectionReadOnly: {
        reason: INLINE_PROJECTION_READ_ONLY_REASONS.STEP_STARTED,
        message: "started",
      },
    });
    render(<SlotsHarness />);

    expect(button()).toBeEnabled();
  });

  it("is hidden on a file child shown from its run", () => {
    openFrame({ mode: INLINE_FRAME_MODES.RUN, fileChild: true });
    render(<SlotsHarness />);

    expect(
      screen.queryByRole("button", {
        name: INLINE_PROJECTION_UI_TEXT.TEST_RUN_LABEL,
      })
    ).not.toBeInTheDocument();
  });

  it.each(Object.values(INLINE_FRAME_MODES))(
    "enables Test run on a recorded file frame in %s mode",
    (mode) => {
      openFrame({
        mode,
        fileChild: true,
        fileCopy: true,
        sourcePath: "child.yaml",
      });
      render(<SlotsHarness />);
      expect(button()).toBeEnabled();
      fireEvent.click(button());
      expect(getVsCodeApi().postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: MESSAGE_TYPES.RUN_INLINE_TEST })
      );
    }
  );

  it("keeps Test run on a recorded copy whose source check failed (no sourcePath)", () => {
    openFrame({
      mode: INLINE_FRAME_MODES.RUN,
      fileChild: true,
      fileCopy: true,
    });
    render(<SlotsHarness />);
    expect(button()).toBeEnabled();
  });

  it("hides Test run on a legacy file frame even when a stale sourcePath is set", () => {
    openFrame({
      mode: INLINE_FRAME_MODES.RUN,
      fileChild: true,
      sourcePath: "child.yaml",
    });
    render(<SlotsHarness />);
    expect(
      screen.queryByRole("button", {
        name: INLINE_PROJECTION_UI_TEXT.TEST_RUN_LABEL,
      })
    ).not.toBeInTheDocument();
  });

  it("is disabled while a commit has failed and the reload is pending", () => {
    openFrame();
    useUiStore.setState({
      inlineCommitFailure: {
        reason: INLINE_PROJECTION_COMMIT_FAILURE_REASONS.REVISION_CONFLICT,
        error: "conflict",
        address: ADDRESS,
        reloadedAtRevision: null,
      },
    });
    render(<SlotsHarness />);

    expect(button()).toBeDisabled();
    expect(button()).toHaveAttribute(
      "title",
      INLINE_PROJECTION_UI_TEXT.TEST_RUN_DISABLED_IN_FLIGHT
    );
  });

  it("is disabled while a launch waits for the host, so it cannot double-start", () => {
    openFrame();
    render(<SlotsHarness />);
    fireEvent.click(button());

    expect(button()).toBeDisabled();
    expect(button()).toHaveAttribute(
      "title",
      INLINE_PROJECTION_UI_TEXT.TEST_RUN_DISABLED_STARTING
    );
  });

  it("is disabled, with a reason, once the workflow it belongs to is deleted", () => {
    openFrame();
    useUiStore.setState({
      viewingDeletedWorkflow: {
        workflowKey: ADDRESS.workflowKey,
        workflowName: "Parent",
      },
    });
    render(<SlotsHarness />);

    expect(button()).toBeDisabled();
    expect(button()).toHaveAttribute(
      "title",
      INLINE_PROJECTION_UI_TEXT.TEST_RUN_DISABLED_DELETED
    );
  });

  it("has Pause and Stop, off with a reason, while no Test run is active", () => {
    openFrame();
    render(<SlotsHarness />);
    for (const name of ["Pause", "Stop"]) {
      const control = screen.getByRole("button", { name });
      expect(control).toBeDisabled();
      expect(control).toHaveAttribute(
        "title",
        INLINE_PROJECTION_UI_TEXT.TEST_RUN_NONE_ACTIVE
      );
    }
  });

  it("pauses and stops the path's active Test run by its run address", () => {
    openFrame();
    activeTestRun(EXECUTION_STATES.RUNNING);
    render(<SlotsHarness />);

    expect(button()).toBeDisabled();
    expect(button()).toHaveAttribute(
      "title",
      INLINE_PROJECTION_UI_TEXT.TEST_RUN_DISABLED_LIVE
    );
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: MESSAGE_TYPES.STOP_RUN,
        address: TEST_RUN_ADDRESS,
      })
    );
    fireEvent.click(screen.getByRole("button", { name: "Pause" }));
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: MESSAGE_TYPES.PAUSE_RUN,
        address: TEST_RUN_ADDRESS,
      })
    );
  });

  it("resumes a paused Test run from the Pause slot", () => {
    openFrame();
    activeTestRun(EXECUTION_STATES.PAUSED);
    render(<SlotsHarness />);

    fireEvent.click(screen.getByRole("button", { name: "Resume" }));
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: MESSAGE_TYPES.RESUME_RUN,
        address: TEST_RUN_ADDRESS,
      })
    );
  });

  it("asks for the path's Test runs once, to learn its Test lineage", () => {
    openFrame();
    render(<SlotsHarness />);
    expect(
      postMessage.mock.calls.filter(
        ([message]: [any]) =>
          message.type === MESSAGE_TYPES.LOAD_INLINE_TEST_RUNS
      )
    ).toHaveLength(1);
  });
});

describe("InlineTestRunConfirmModal", () => {
  let postMessage: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    useUiStore.getState().resetUi();
    useInlineTestRunStore.getState().reset();
    postMessage = vi.spyOn(getVsCodeApi(), "postMessage");
  });

  afterEach(() => {
    cleanup();
    postMessage.mockRestore();
  });

  function ask(
    kind: (typeof INLINE_TEST_RUN_CONFIRMATION_KINDS)[keyof typeof INLINE_TEST_RUN_CONFIRMATION_KINDS]
  ) {
    useInlineTestRunStore.getState().setConfirmation({
      kind,
      message: "Run in the workspace checkout?",
      details: ["Step 2 reads $parent:output"],
      request: { address: ADDRESS, expectedDefinitionRevision: 7 },
      frameLabels: ["Step 3"],
    });
  }

  it("renders nothing without a question", () => {
    const { container } = render(<InlineTestRunConfirmModal />);
    expect(container).toBeEmptyDOMElement();
  });

  it("shows the host's message and details, and confirming re-sends with the workspace acknowledgement", () => {
    ask(INLINE_TEST_RUN_CONFIRMATION_KINDS.WORKSPACE_CHECKOUT);
    render(<InlineTestRunConfirmModal />);

    expect(screen.getByText("Run in the workspace checkout?")).toBeVisible();
    expect(screen.getByText("Step 2 reads $parent:output")).toBeVisible();

    fireEvent.click(
      screen.getByRole("button", {
        name: INLINE_PROJECTION_UI_TEXT.TEST_RUN_CONFIRM_RUN,
      })
    );

    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: MESSAGE_TYPES.RUN_INLINE_TEST,
        address: ADDRESS,
        expectedDefinitionRevision: 7,
        confirmWorkspaceCheckout: true,
      })
    );
    expect(useInlineTestRunStore.getState().confirmation).toBeNull();
  });

  it("confirming the $parent: warning re-sends with that acknowledgement only", () => {
    ask(INLINE_TEST_RUN_CONFIRMATION_KINDS.PARENT_OUTPUT_READS);
    render(<InlineTestRunConfirmModal />);

    expect(
      screen.getByText(
        INLINE_PROJECTION_UI_TEXT.TEST_RUN_CONFIRM_PARENT_OUTPUT_NOTE
      )
    ).toBeVisible();
    fireEvent.click(
      screen.getByRole("button", {
        name: INLINE_PROJECTION_UI_TEXT.TEST_RUN_CONFIRM_RUN,
      })
    );

    const sent = postMessage.mock.calls[0][0] as Record<string, unknown>;
    expect(sent.acknowledgeParentOutputReads).toBe(true);
    expect(sent.confirmWorkspaceCheckout).toBeUndefined();
  });

  it("keeps an earlier acknowledgement when a second question follows", () => {
    ask(INLINE_TEST_RUN_CONFIRMATION_KINDS.PARENT_OUTPUT_READS);
    useInlineTestRunStore.getState().confirmPending();
    // The host asks again, this time about the checkout.
    useInlineTestRunStore.getState().setConfirmation({
      kind: INLINE_TEST_RUN_CONFIRMATION_KINDS.WORKSPACE_CHECKOUT,
      message: "checkout?",
      details: [],
      request: useInlineTestRunStore.getState().lastRequest!,
      frameLabels: [],
    });
    postMessage.mockClear();
    useInlineTestRunStore.getState().confirmPending();

    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        acknowledgeParentOutputReads: true,
        confirmWorkspaceCheckout: true,
      })
    );
  });

  it("Cancel sends nothing and closes the question", () => {
    ask(INLINE_TEST_RUN_CONFIRMATION_KINDS.WORKSPACE_CHECKOUT);
    render(<InlineTestRunConfirmModal />);

    fireEvent.click(
      screen.getByRole("button", {
        name: INLINE_PROJECTION_UI_TEXT.TEST_RUN_CONFIRM_CANCEL,
      })
    );

    expect(postMessage).not.toHaveBeenCalled();
    expect(useInlineTestRunStore.getState().confirmation).toBeNull();
  });
});
