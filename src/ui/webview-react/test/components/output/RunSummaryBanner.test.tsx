import type { ComponentProps } from "react";
import { beforeEach, describe, it, expect, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import {
  RunSummaryBanner,
  WorkspaceWorktreeOwnershipBanner,
} from "@components/output/RunSummaryBanner";
import { EXECUTION_STATES, MESSAGE_TYPES } from "@/types/messages";
import { isManagedWorktreeUndoUnavailable } from "@components/output/RunSummaryBanner";
import type {
  WorkflowViewAddress,
  RunRef,
  WorkflowKey,
  WorkflowTokenTotals,
} from "@root/types/CtrlYokeTypes";
import {
  GUARDRAIL_STOP_CODES,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "@root/types/DashboardConstants";
import { useUiStore } from "@store/uiStore";
import { createMessageHandlers } from "@messaging/inboundMessageRouter";

const tokenTotals: WorkflowTokenTotals = {
  total: 410_000,
  coverage: "complete",
  reportedAttemptCount: 1,
  attemptCount: 1,
  isFinal: true,
  costUsd: 0.41,
  byHarness: {},
  byLocalDay: {},
};

const worktree = {
  mode: "named" as const,
  branchName: "feature/historical",
  worktreePath: "C:/dev/FlightPath.worktrees/feature-historical",
  sourceCheckoutRoot: "C:/dev/FlightPath",
  baseCommit: "base-commit",
  changedFileCount: 12,
  directoryState: "present" as const,
  landingOutcome: "landed" as const,
  branchState: "present" as const,
  mergeOutcome: undefined,
};

function renderBanner(
  overrides: Partial<ComponentProps<typeof RunSummaryBanner>> = {}
) {
  return render(
    <RunSummaryBanner
      runId={14}
      startedAt={Date.parse("2026-08-10T12:10:23Z")}
      executionState={EXECUTION_STATES.COMPLETED}
      tokenTotals={tokenTotals}
      isPinned={true}
      onTogglePinned={vi.fn()}
      showBackToLive={false}
      onBackToLive={vi.fn()}
      {...overrides}
    />
  );
}

describe("RunSummaryBanner", () => {
  beforeEach(() => {
    vi.mocked(window.vscodeApi!.postMessage).mockClear();
    useUiStore.setState({
      hostCapabilities: ["openFolderWindow", "openGitDiff"],
    });
  });

  it("shows the run number, date, status, and token/cost totals", () => {
    renderBanner();

    expect(screen.getByText(/Run 14/)).toBeInTheDocument();
    expect(screen.getByText(EXECUTION_STATES.COMPLETED)).toBeInTheDocument();
    expect(screen.getByTestId("workflow-token-usage")).toHaveTextContent(
      "410k · ≈$0.41"
    );
  });

  it("shows the directory branch switch notice", () => {
    renderBanner({
      worktree: {
        ...worktree,
        directory: "bug-fix",
        previousBranch: "old-branch",
      },
    });

    expect(screen.getAllByRole("status")[1]).toHaveTextContent(
      "Switched bug-fix from `old-branch` to `feature/historical`"
    );
  });

  it("shows the run time beside the start date when one is known", () => {
    const { rerender } = renderBanner({ duration: { durationMs: 149_700 } });
    expect(screen.getByTestId("run-id-banner")).toHaveTextContent(/· 2:29$/);
    expect(screen.getByTitle("Run time (excludes pauses)")).toHaveTextContent(
      "2:29"
    );

    rerender(
      <RunSummaryBanner
        runId={14}
        startedAt={Date.parse("2026-08-10T12:10:23Z")}
        executionState={EXECUTION_STATES.COMPLETED}
        isPinned={true}
        onTogglePinned={vi.fn()}
        showBackToLive={false}
      />
    );
    expect(
      screen.queryByTitle("Run time (excludes pauses)")
    ).not.toBeInTheDocument();
  });

  it("ticks a live run's time forward", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-08-10T12:20:00Z"));
      renderBanner({
        executionState: EXECUTION_STATES.RUNNING,
        duration: { durationMs: 65_000, tickingSince: Date.now() },
      });
      act(() => {
        vi.advanceTimersByTime(3_000);
      });
      expect(screen.getByText("1:08")).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    [GUARDRAIL_STOP_CODES.QUEUE_SIZE_LIMIT, 20, 21, "steps"],
    [GUARDRAIL_STOP_CODES.WORKFLOW_TIME_LIMIT, 600, 601, "seconds"],
    [GUARDRAIL_STOP_CODES.PROMPT_TIMEOUT, 120, 121, "seconds"],
  ] as const)(
    "renders %s as a limit stop with its shared message",
    (code, threshold, observed, unit) => {
      const message = `Guardrail ${code}: threshold ${threshold} ${unit}, observed ${observed} ${unit}.`;
      renderBanner({
        executionState: EXECUTION_STATES.ERROR,
        stopReason: { code, threshold, observed, unit, message },
      });

      expect(screen.getByText("Limit stop")).toBeInTheDocument();
      expect(screen.getByTestId("run-stop-reason")).toHaveTextContent(message);
      expect(screen.queryByText("error")).not.toBeInTheDocument();
    }
  );

  it("shows a pause reason and live countdown only while paused", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(1_000_000);
      const reason = {
        code: "usage-guard" as const,
        harnessId: "claude-cli",
        windowLabel: "5h",
        percentUsed: 90,
        threshold: 90,
        message: "Quota reached",
        resumeAt: Date.now() + 72_000,
      };
      const props = {
        executionState: EXECUTION_STATES.PAUSED,
        pauseReason: reason,
      };
      const { rerender } = renderBanner(props);
      expect(screen.getByTestId("run-pause-reason")).toHaveTextContent(
        "Quota reached"
      );
      expect(
        screen.getByText("Resumes automatically in 1m 12s")
      ).toBeInTheDocument();
      act(() => vi.advanceTimersByTime(2_000));
      expect(
        screen.getByText("Resumes automatically in 1m 10s")
      ).toBeInTheDocument();
      const base = {
        runId: 14,
        startedAt: 1,
        isPinned: true,
        onTogglePinned: vi.fn(),
        showBackToLive: false,
      };
      rerender(
        <RunSummaryBanner
          {...base}
          executionState={EXECUTION_STATES.RUNNING}
          pauseReason={reason}
        />
      );
      expect(screen.queryByTestId("run-pause-reason")).not.toBeInTheDocument();
      rerender(
        <RunSummaryBanner {...base} executionState={EXECUTION_STATES.PAUSED} />
      );
      expect(screen.queryByTestId("run-pause-reason")).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps an ordinary execution error labeled error", () => {
    renderBanner({ executionState: EXECUTION_STATES.ERROR });

    expect(screen.getByText("error")).toBeInTheDocument();
    expect(screen.queryByText("Limit stop")).not.toBeInTheDocument();
  });

  it("renders nothing for token usage when there is no usable total", () => {
    renderBanner({ tokenTotals: undefined });

    expect(
      screen.queryByTestId("workflow-token-usage")
    ).not.toBeInTheDocument();
  });

  it("hides native worktree opening and keeps a copy-path fallback without support", () => {
    useUiStore.setState({ hostCapabilities: [] });
    renderBanner({ worktree });

    expect(
      screen.queryByRole("button", { name: "Open Worktree in New Window" })
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Copy worktree path" })
    ).toBeInTheDocument();
  });

  it("renders worktree details on their own row below the run summary", () => {
    const { container } = renderBanner({ worktree });

    expect(screen.getByText("feature/historical")).toBeInTheDocument();
    expect(screen.getByText(/Branch ready — 12 files/)).toBeInTheDocument();
    expect(
      screen.getByText("Worktree: FlightPath.worktrees/feature-historical")
    ).toBeInTheDocument();

    const banner = container.firstElementChild;
    expect(banner?.children).toHaveLength(2);
    expect(banner?.children[0]).toHaveTextContent(/Run 14/);
    expect(banner?.children[0]).not.toHaveTextContent("feature/historical");
    expect(banner?.children[1]).toHaveTextContent("feature/historical");
  });

  it.each([
    ["fast-forward", "Merged (fast-forward)"],
    ["merge-commit", "Merged (merge commit)"],
    ["conflict", "Merge conflict — branch preserved"],
    [
      "blocked",
      "Auto merge blocked — source branch changed or checkout is dirty",
    ],
  ] as const)(
    "renders the persisted %s merge outcome",
    (mergeOutcome, text) => {
      renderBanner({
        worktree: {
          ...worktree,
          mode: "managed",
          mergeOutcome,
        },
      });
      expect(screen.getByText(text, { exact: false })).toBeInTheDocument();
    }
  );

  it("sends Merge for a present landed managed run", () => {
    const address = {
      workflowKey: "workflow-key" as WorkflowKey,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
      runRef: "run-1" as RunRef,
    } satisfies Extract<WorkflowViewAddress, { kind: "run" }>;
    renderBanner({
      address,
      worktree: { ...worktree, mode: "managed" },
    });

    fireEvent.click(screen.getByRole("button", { name: "Merge" }));
    expect(window.vscodeApi!.postMessage).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.MERGE_WORKTREE,
      address,
    });
  });

  it("applies sticky positioning only while pinned", () => {
    const { container, rerender } = renderBanner({ isPinned: true });
    expect(container.firstChild).toHaveClass("sticky");

    rerender(
      <RunSummaryBanner
        runId={14}
        startedAt={Date.now()}
        executionState={EXECUTION_STATES.COMPLETED}
        tokenTotals={tokenTotals}
        isPinned={false}
        onTogglePinned={vi.fn()}
        showBackToLive={false}
      />
    );
    expect(container.firstChild).not.toHaveClass("sticky");
  });

  it("shows a pinned icon when pinned and a plain pin icon when unpinned, toggling on click", () => {
    const onTogglePinned = vi.fn();
    const { container, rerender } = renderBanner({
      isPinned: true,
      onTogglePinned,
    });

    const pinButton = screen.getByRole("button", {
      name: "Pin run summary",
    });
    expect(pinButton).toHaveAttribute("aria-pressed", "true");
    expect(pinButton.className).not.toContain("icon-btn");
    expect(container.querySelector(".codicon-pinned")).not.toBeNull();

    fireEvent.click(pinButton);
    expect(onTogglePinned).toHaveBeenCalledOnce();

    rerender(
      <RunSummaryBanner
        runId={14}
        startedAt={Date.now()}
        executionState={EXECUTION_STATES.COMPLETED}
        tokenTotals={tokenTotals}
        isPinned={false}
        onTogglePinned={onTogglePinned}
        showBackToLive={false}
      />
    );
    expect(
      screen.getByRole("button", { name: "Pin run summary" })
    ).toHaveAttribute("aria-pressed", "false");
    expect(container.querySelector(".codicon-pin")).not.toBeNull();
  });

  it("shows Back to Live only when browsing history during a live execution", () => {
    const onBackToLive = vi.fn();
    renderBanner({ showBackToLive: true, onBackToLive });

    const backToLive = screen.getByRole("button", { name: /Back to Live/ });
    fireEvent.click(backToLive);
    expect(onBackToLive).toHaveBeenCalledOnce();
  });

  it("hides Back to Live when not applicable", () => {
    renderBanner({ showBackToLive: false });

    expect(
      screen.queryByRole("button", { name: /Back to Live/ })
    ).not.toBeInTheDocument();
  });

  it("uses the recorded base and branch for View Diff and opens only a present worktree", () => {
    const firstRender = renderBanner({ worktree });

    fireEvent.click(screen.getByRole("button", { name: "View Diff" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Open Worktree in New Window" })
    );

    expect(window.vscodeApi!.postMessage).toHaveBeenNthCalledWith(1, {
      type: MESSAGE_TYPES.VIEW_WORKTREE_DIFF,
      sourceCheckoutRoot: worktree.sourceCheckoutRoot,
      baseCommit: worktree.baseCommit,
      branchName: worktree.branchName,
    });
    expect(window.vscodeApi!.postMessage).toHaveBeenNthCalledWith(2, {
      type: MESSAGE_TYPES.OPEN_WORKTREE,
      worktreePath: worktree.worktreePath,
    });

    firstRender.unmount();
    renderBanner({
      worktree: { ...worktree, directoryState: "removed" },
    });
    expect(
      screen.queryByRole("button", { name: "Open Worktree in New Window" })
    ).not.toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "View Diff" })).toHaveLength(
      1
    );
  });

  it("disables filesystem undo only once a managed directory is gone", () => {
    expect(isManagedWorktreeUndoUnavailable(worktree)).toBe(false);
    expect(
      isManagedWorktreeUndoUnavailable({
        ...worktree,
        mode: "managed",
        lifecycleState: "settled",
        directoryState: "removed",
      })
    ).toBe(true);
    // `keep: true` settles with the checkout still present, so undo survives.
    expect(
      isManagedWorktreeUndoUnavailable({
        ...worktree,
        mode: "managed",
        lifecycleState: "settled",
        directoryState: "present",
      })
    ).toBe(false);
  });

  it("surfaces ownership when the current workspace is a managed worktree", () => {
    render(
      <WorkspaceWorktreeOwnershipBanner
        ownership={{
          branchName: "ctrlyoke/ui-refactor/run-1",
          worktreePath: "C:/worktrees/ui-refactor",
          sourceCheckoutRoot: "C:/repo",
        }}
      />
    );

    expect(
      screen.getByText(
        (_, element) =>
          (element?.tagName === "SPAN" &&
            element.textContent?.includes(
              "This is branch ctrlyoke/ui-refactor/run-1, owned by"
            )) ??
          false
      )
    ).toBeInTheDocument();
    expect(screen.getByText("C:/repo")).toBeInTheDocument();
  });
});

describe("RunSummaryBanner end reason", () => {
  const endReason = {
    kind: "harnessQuotaExhausted" as const,
    step: "2",
    message: "You've hit your usage limit.",
    resumable: true,
    resumeAt: "2026-12-10T19:17:00.000Z",
    nextCommand: "ctrlyoke continue --workflow wf --run run-1",
  };

  it("shows why the run ended and a copyable next command", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    renderBanner({ executionState: EXECUTION_STATES.ERROR, endReason });

    const notice = screen.getByTestId("run-end-reason");
    expect(notice).toHaveTextContent(
      "Ended: the harness usage limit was reached"
    );
    expect(notice).toHaveTextContent("ctrlyoke continue --workflow wf");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Copy the command" }));
    });
    expect(writeText).toHaveBeenCalledWith(endReason.nextCommand);
  });

  it("copies only the command out of a fix-first note", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    renderBanner({
      executionState: EXECUTION_STATES.ERROR,
      endReason: {
        ...endReason,
        kind: "worktreeCollision",
        resumeAt: undefined,
        nextCommand:
          "Remove the conflicting worktree directory, then run: ctrlyoke continue --workflow wf --run run-1",
      },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Copy the command" }));
    });
    expect(writeText).toHaveBeenCalledWith(
      "ctrlyoke continue --workflow wf --run run-1"
    );
  });

  it("shows no end reason for a run that completed or is running", () => {
    const { rerender } = renderBanner({
      executionState: EXECUTION_STATES.COMPLETED,
      endReason,
    });
    expect(screen.queryByTestId("run-end-reason")).toBeNull();
    rerender(
      <RunSummaryBanner
        runId={14}
        startedAt={0}
        executionState={EXECUTION_STATES.RUNNING}
        endReason={endReason}
        isPinned={true}
        onTogglePinned={vi.fn()}
        showBackToLive={false}
      />
    );
    expect(screen.queryByTestId("run-end-reason")).toBeNull();
  });

  it("re-renders live with endReason and copyable command when SHOWN_RUN_SUMMARY_UPDATED arrives", () => {
    const address: WorkflowViewAddress = {
      workflowKey: "wf" as WorkflowKey,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
      runRef: "run-1" as RunRef,
    };
    const runningSummary = {
      workflowKey: "wf" as WorkflowKey,
      runRef: "run-1" as RunRef,
      runDirectory: "/runs/wf/run-1",
      runId: 14,
      startedAt: Date.parse("2026-08-10T12:10:23Z"),
      executionState: EXECUTION_STATES.RUNNING,
      definitionRevision: 1,
      stepCount: 1,
      hasMixedHarnesses: false,
      hasMixedModels: false,
    };
    useUiStore.setState({
      displayedViewAddress: address,
      appliedViewAddress: address,
      inlineFrames: [],
      runSummaries: [runningSummary],
      executionRunRef: "run-1" as RunRef,
    });

    function LiveBannerHarness() {
      const summary = useUiStore((s) =>
        s.runSummaries.find((entry) => entry.runRef === "run-1")
      )!;
      return (
        <RunSummaryBanner
          runId={summary.runId}
          startedAt={summary.startedAt}
          executionState={summary.executionState}
          endReason={summary.endReason}
          isPinned={true}
          onTogglePinned={vi.fn()}
          showBackToLive={false}
        />
      );
    }

    render(<LiveBannerHarness />);
    expect(screen.queryByTestId("run-end-reason")).toBeNull();

    const handlers = createMessageHandlers();
    act(() => {
      handlers[MESSAGE_TYPES.SHOWN_RUN_SUMMARY_UPDATED]({
        type: MESSAGE_TYPES.SHOWN_RUN_SUMMARY_UPDATED,
        run: { workflowKey: "wf", runRef: "run-1" },
        summary: {
          ...runningSummary,
          executionState: EXECUTION_STATES.ERROR,
          endReason,
        },
        runWarnings: [],
      });
    });

    const notice = screen.getByTestId("run-end-reason");
    expect(notice).toHaveTextContent(
      "Ended: the harness usage limit was reached"
    );
    expect(notice).toHaveTextContent(endReason.nextCommand);
    expect(
      screen.getByRole("button", { name: "Copy the command" })
    ).toBeInTheDocument();
  });
});
