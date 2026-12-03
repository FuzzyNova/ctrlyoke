import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InlineProjectionBanners } from "@components/layout/InlineProjectionBanners";
import { useUiStore } from "@store/uiStore";
import {
  INLINE_PROJECTION_COMMIT_FAILURE_MESSAGES,
  INLINE_PROJECTION_COMMIT_FAILURE_REASONS,
  INLINE_PROJECTION_READ_ONLY_MESSAGES,
  INLINE_PROJECTION_READ_ONLY_REASONS,
  INLINE_PROJECTION_UI_TEXT,
} from "@root/types/DashboardConstants";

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
});
