import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InlineProjectionBanners } from "@components/layout/InlineProjectionBanners";
import { formatTimestamp } from "@utils/time";
import { useUiStore } from "@store/uiStore";
import {
  FILE_WORKFLOW_TEXT,
  RESOLVED_WORKFLOW_SOURCE_STATES,
} from "@root/types/DashboardConstants";
import {
  INLINE_FRAME_MODES,
  INLINE_PROJECTION_COMMIT_FAILURE_MESSAGES,
  INLINE_PROJECTION_COMMIT_FAILURE_REASONS,
  INLINE_PROJECTION_READ_ONLY_MESSAGES,
  INLINE_PROJECTION_READ_ONLY_REASONS,
  INLINE_PROJECTION_UI_TEXT,
  MESSAGE_TYPES,
} from "@root/types/DashboardConstants";
import {
  inlineViewAddress,
  runViewAddress,
} from "../../fixtures/viewAddresses";

const postMessage = vi.fn();

function openProjection(): void {
  useUiStore.setState({
    inlineFrames: [
      {
        depth: 1,
        address: null,
        committed: true,
        label: "Step 2",
        summary: "Inline workflow",
      },
    ],
  });
}

const RUN_FRAME_ADDRESS = inlineViewAddress(runViewAddress("wf", "run-1"), [
  "step-1",
]);

function openFrameOnRun(mode: "definition" | "run"): void {
  useUiStore.setState({
    inlineFrames: [
      {
        depth: 1,
        address: RUN_FRAME_ADDRESS,
        committed: true,
        label: "Step 1",
        summary: "Inline workflow",
        mode,
      },
    ],
    inlineProjectionReadOnly: {
      reason: INLINE_PROJECTION_READ_ONLY_REASONS.STEP_STARTED,
      message: "started",
    },
  });
}

describe("InlineProjectionBanners", () => {
  beforeEach(() => {
    useUiStore.getState().resetUi();
    postMessage.mockReset();
    Object.defineProperty(window, "vscodeApi", {
      configurable: true,
      value: { postMessage, getState: vi.fn(), setState: vi.fn() },
    });
  });

  afterEach(cleanup);

  it.each(Object.values(RESOLVED_WORKFLOW_SOURCE_STATES))(
    "shows the file copy notice and %s source state in either frame mode",
    (sourceState) => {
      for (const mode of Object.values(INLINE_FRAME_MODES)) {
        openFrameOnRun(mode);
        useUiStore.setState({
          inlineProjectionReadOnly: null,
          inlineFrames: [
            {
              ...useUiStore.getState().inlineFrames[0],
              fileChild: true,

              sourcePath: "child.yaml",
              sourceState,
              parentContinued: true,
            },
          ],
        });
        const view = render(<InlineProjectionBanners />);
        expect(
          screen.getByText(FILE_WORKFLOW_TEXT.COPY("child.yaml"))
        ).toBeInTheDocument();
        expect(screen.queryByText(FILE_WORKFLOW_TEXT.CHANGED) !== null).toBe(
          sourceState === RESOLVED_WORKFLOW_SOURCE_STATES.CHANGED
        );
        expect(screen.queryByText(FILE_WORKFLOW_TEXT.MISSING) !== null).toBe(
          sourceState === RESOLVED_WORKFLOW_SOURCE_STATES.MISSING
        );
        if (mode === INLINE_FRAME_MODES.RUN)
          expect(
            screen.getByText(FILE_WORKFLOW_TEXT.PARENT_CONTINUED("child.yaml"))
          ).toBeInTheDocument();
        expect(
          screen.queryByText(INLINE_PROJECTION_UI_TEXT.PARENT_CONTINUED_NOTE)
        ).not.toBeInTheDocument();
        view.unmount();
      }
    }
  );

  it("shows only the copy notice for an UNCHECKED source", () => {
    openFrameOnRun(INLINE_FRAME_MODES.DEFINITION);
    useUiStore.setState({
      inlineProjectionReadOnly: null,
      inlineFrames: [
        {
          ...useUiStore.getState().inlineFrames[0],
          fileChild: true,

          sourcePath: "child.yaml",
          sourceState: RESOLVED_WORKFLOW_SOURCE_STATES.UNCHECKED,
        },
      ],
    });
    render(<InlineProjectionBanners />);
    expect(
      screen.getByText(FILE_WORKFLOW_TEXT.COPY("child.yaml"))
    ).toBeInTheDocument();
    expect(screen.queryByText(FILE_WORKFLOW_TEXT.CHANGED)).toBeNull();
    expect(screen.queryByText(FILE_WORKFLOW_TEXT.MISSING)).toBeNull();
  });

  it("says when the copy was read, and omits the clause without a read time", () => {
    const loadedAt = Date.UTC(2026, 0, 2, 3, 4, 5);
    const readAt = formatTimestamp(loadedAt);
    for (const withTime of [true, false]) {
      openFrameOnRun(INLINE_FRAME_MODES.DEFINITION);
      useUiStore.setState({
        inlineProjectionReadOnly: null,
        inlineFrames: [
          {
            ...useUiStore.getState().inlineFrames[0],
            fileChild: true,
            sourcePath: "child.yaml",
            ...(withTime ? { loadedAt } : {}),
            sourceState: RESOLVED_WORKFLOW_SOURCE_STATES.CHANGED,
          },
        ],
      });
      const view = render(<InlineProjectionBanners />);
      const expected = withTime
        ? FILE_WORKFLOW_TEXT.COPY("child.yaml", readAt)
        : FILE_WORKFLOW_TEXT.COPY("child.yaml");
      expect(screen.getByText(expected)).toBeInTheDocument();
      expect(expected.includes(`, read ${readAt}`)).toBe(withTime);
      expect(expected).not.toContain("undefined");
      expect(screen.getByText(FILE_WORKFLOW_TEXT.CHANGED)).toBeInTheDocument();
      view.unmount();
    }
  });

  it("renders nothing outside a projection, whatever state is left over", () => {
    useUiStore.setState({
      inlineProjectionReadOnly: {
        reason: INLINE_PROJECTION_READ_ONLY_REASONS.STEP_STARTED,
        message: "started",
      },
      inlineCommitFailure: {
        reason: INLINE_PROJECTION_COMMIT_FAILURE_REASONS.WRITE_FAILED,
        error: "boom",
        address: null,
        reloadedAtRevision: null,
      },
    });
    const { container } = render(<InlineProjectionBanners />);
    expect(container).toBeEmptyDOMElement();
  });

  it("shows the host's read-only reason without a button", () => {
    openProjection();
    useUiStore.setState({
      inlineProjectionReadOnly: {
        reason: INLINE_PROJECTION_READ_ONLY_REASONS.STEP_STARTED,
        message:
          INLINE_PROJECTION_READ_ONLY_MESSAGES[
            INLINE_PROJECTION_READ_ONLY_REASONS.STEP_STARTED
          ],
      },
    });
    render(<InlineProjectionBanners />);

    expect(
      screen.getByText(
        INLINE_PROJECTION_READ_ONLY_MESSAGES[
          INLINE_PROJECTION_READ_ONLY_REASONS.STEP_STARTED
        ]
      )
    ).toBeInTheDocument();
    // A level that launched a child opens in run mode; the banner has no link.
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(postMessage).not.toHaveBeenCalled();
  });

  it("explains a step that ended before its child run started", () => {
    openProjection();
    useUiStore.setState({
      inlineProjectionReadOnly: {
        reason: INLINE_PROJECTION_READ_ONLY_REASONS.ENDED_BEFORE_CHILD_RUN,
        message:
          INLINE_PROJECTION_READ_ONLY_MESSAGES[
            INLINE_PROJECTION_READ_ONLY_REASONS.ENDED_BEFORE_CHILD_RUN
          ],
      },
    });
    render(<InlineProjectionBanners />);

    expect(
      screen.getByText(
        INLINE_PROJECTION_READ_ONLY_MESSAGES[
          INLINE_PROJECTION_READ_ONLY_REASONS.ENDED_BEFORE_CHILD_RUN
        ]
      )
    ).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it.each(Object.values(INLINE_PROJECTION_COMMIT_FAILURE_REASONS))(
    "explains a %s commit failure and dismisses it",
    (reason) => {
      openProjection();
      useUiStore.setState({
        inlineCommitFailure: {
          reason,
          error: "raw error text",
          address: null,
          reloadedAtRevision: null,
        },
      });
      render(<InlineProjectionBanners />);

      expect(
        screen.getByText(INLINE_PROJECTION_COMMIT_FAILURE_MESSAGES[reason])
      ).toBeInTheDocument();
      fireEvent.click(
        screen.getByRole("button", {
          name: INLINE_PROJECTION_UI_TEXT.COMMIT_FAILURE_DISMISS,
        })
      );
      expect(useUiStore.getState().inlineCommitFailure).toBeNull();
      expect(
        screen.queryByText(INLINE_PROJECTION_COMMIT_FAILURE_MESSAGES[reason])
      ).not.toBeInTheDocument();
    }
  );

  it("gives every failure reason its own wording", () => {
    const texts = Object.values(INLINE_PROJECTION_COMMIT_FAILURE_MESSAGES);
    expect(new Set(texts).size).toBe(texts.length);
  });

  it("goes away when the next successful view clears the failure", () => {
    openProjection();
    useUiStore.setState({
      inlineCommitFailure: {
        reason: INLINE_PROJECTION_COMMIT_FAILURE_REASONS.REVISION_CONFLICT,
        error: "conflict",
        address: null,
        reloadedAtRevision: 3,
      },
    });
    render(<InlineProjectionBanners />);
    expect(
      screen.getByText(
        INLINE_PROJECTION_COMMIT_FAILURE_MESSAGES[
          INLINE_PROJECTION_COMMIT_FAILURE_REASONS.REVISION_CONFLICT
        ]
      )
    ).toBeInTheDocument();

    // What the view handler does once a later commit lands.
    fireEvent.click(
      screen.getByRole("button", {
        name: INLINE_PROJECTION_UI_TEXT.COMMIT_FAILURE_DISMISS,
      })
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("offers Edit in a new run on a started wrapper's definition frame", () => {
    openFrameOnRun(INLINE_FRAME_MODES.DEFINITION);
    render(<InlineProjectionBanners />);

    fireEvent.click(
      screen.getByRole("button", {
        name: INLINE_PROJECTION_UI_TEXT.EDIT_IN_NEW_RUN_LABEL,
      })
    );

    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: MESSAGE_TYPES.EDIT_INLINE_IN_NEW_RUN,
        address: RUN_FRAME_ADDRESS,
      })
    );
  });

  it("leaves Edit in a new run to the breadcrumb bar in a run-mode frame", () => {
    openFrameOnRun(INLINE_FRAME_MODES.RUN);
    render(<InlineProjectionBanners />);

    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("offers no Edit in a new run on a draft base, which is already editable", () => {
    openProjection();
    useUiStore.setState({
      inlineProjectionReadOnly: {
        reason: INLINE_PROJECTION_READ_ONLY_REASONS.STEP_STARTED,
        message: "started",
      },
    });
    render(<InlineProjectionBanners />);

    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  describe("the parent-continued note", () => {
    function openJoinedRunFrame(parentContinued: boolean | undefined): void {
      useUiStore.setState({
        inlineFrames: [
          {
            depth: 1,
            address: RUN_FRAME_ADDRESS,
            committed: true,
            label: "Step 1",
            summary: "Inline workflow",
            mode: INLINE_FRAME_MODES.RUN,
            ...(parentContinued ? { parentContinued: true as const } : {}),
          },
        ],
        inlineProjectionReadOnly: null,
      });
    }

    it("shows the spec's text once the parent has settled this attempt", () => {
      openJoinedRunFrame(true);
      render(<InlineProjectionBanners />);

      expect(
        screen.getByText(INLINE_PROJECTION_UI_TEXT.PARENT_CONTINUED_NOTE)
      ).toBeInTheDocument();
      expect(INLINE_PROJECTION_UI_TEXT.PARENT_CONTINUED_NOTE).toBe(
        "The parent has continued past this step; this follow-up changes this step's definition for the next run of the parent, not what the parent already used"
      );
    });

    it("never shows while the parent step still waits on the child", () => {
      openJoinedRunFrame(undefined);
      render(<InlineProjectionBanners />);

      expect(
        screen.queryByText(INLINE_PROJECTION_UI_TEXT.PARENT_CONTINUED_NOTE)
      ).not.toBeInTheDocument();
    });

    it("is not shown on a frame the host keeps read-only, where no follow-up is possible", () => {
      openJoinedRunFrame(true);
      useUiStore.setState({
        inlineProjectionReadOnly: {
          reason: INLINE_PROJECTION_READ_ONLY_REASONS.STEP_STARTED,
          message: "started",
        },
      });
      render(<InlineProjectionBanners />);

      expect(
        screen.queryByText(INLINE_PROJECTION_UI_TEXT.PARENT_CONTINUED_NOTE)
      ).not.toBeInTheDocument();
    });
  });
});
