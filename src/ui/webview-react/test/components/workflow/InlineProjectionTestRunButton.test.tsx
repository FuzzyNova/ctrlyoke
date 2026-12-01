import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { InlineProjectionTestRunButton } from "../../../components/workflow/InlineProjectionTestRunButton";
import { InlineTestRunConfirmModal } from "../../../components/workflow/InlineTestRunConfirmModal";
import { useUiStore } from "@store/uiStore";
import { useInlineTestRunStore } from "@store/inlineTestRunStore";
import { getVsCodeApi } from "@hooks/useVsCodeApi";
import { MESSAGE_TYPES } from "@/types/messages";
import {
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

describe("InlineProjectionTestRunButton", () => {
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
    render(<InlineProjectionTestRunButton />);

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
    render(<InlineProjectionTestRunButton />);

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
    render(<InlineProjectionTestRunButton />);

    expect(button()).toBeDisabled();
    expect(button()).toHaveAttribute(
      "title",
      INLINE_PROJECTION_UI_TEXT.TEST_RUN_DISABLED_UNCOMMITTED
    );
    fireEvent.click(button());
    expect(postMessage).not.toHaveBeenCalled();
  });

  it("is disabled while the projection is read-only", () => {
    openFrame();
    useUiStore.setState({
      inlineProjectionReadOnly: {
        reason: INLINE_PROJECTION_READ_ONLY_REASONS.STEP_STARTED,
        message: "started",
      },
    });
    render(<InlineProjectionTestRunButton />);

    expect(button()).toBeDisabled();
    expect(button()).toHaveAttribute(
      "title",
      INLINE_PROJECTION_UI_TEXT.TEST_RUN_DISABLED_READ_ONLY
    );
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
    render(<InlineProjectionTestRunButton />);

    expect(button()).toBeDisabled();
    expect(button()).toHaveAttribute(
      "title",
      INLINE_PROJECTION_UI_TEXT.TEST_RUN_DISABLED_IN_FLIGHT
    );
  });

  it("is disabled while a launch waits for the host, so it cannot double-start", () => {
    openFrame();
    render(<InlineProjectionTestRunButton />);
    fireEvent.click(button());

    expect(button()).toBeDisabled();
    expect(button()).toHaveAttribute(
      "title",
      INLINE_PROJECTION_UI_TEXT.TEST_RUN_DISABLED_STARTING
    );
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
