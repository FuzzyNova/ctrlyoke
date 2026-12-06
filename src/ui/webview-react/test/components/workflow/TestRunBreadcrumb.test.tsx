import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { TestRunBreadcrumb } from "../../../components/workflow/TestRunBreadcrumb";
import { InlineTestRunsMenu } from "../../../components/workflow/InlineTestRunsMenu";
import { useUiStore } from "@store/uiStore";
import { useInlineTestRunStore } from "@store/inlineTestRunStore";
import { resetInlineTestRunNavigationForTests } from "@utils/inlineTestRunNavigation";
import { getVsCodeApi } from "@hooks/useVsCodeApi";
import { MESSAGE_TYPES } from "@/types/messages";
import {
  INLINE_PROJECTION_UI_TEXT,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "@root/types/DashboardConstants";
import type {
  WorkflowLineageViewAddress,
  WorkflowViewAddress,
} from "@root/types/CtrlYokeTypes";
import type { RunSummary } from "@root/types/WorkflowTimelineTypes";

const BASE: WorkflowLineageViewAddress = {
  workflowKey: "parent" as never,
  kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
};
const RUN_ADDRESS: WorkflowViewAddress = {
  workflowKey: "test-lineage" as never,
  kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
  runRef: "run-2" as never,
};

let postMessage: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  useUiStore.getState().resetUi();
  useInlineTestRunStore.getState().reset();
  resetInlineTestRunNavigationForTests();
  postMessage = vi.spyOn(getVsCodeApi(), "postMessage");
});

afterEach(() => {
  cleanup();
  postMessage.mockRestore();
});

function openTestRun(frameLabels: string[], inlinePath: string[]): void {
  useInlineTestRunStore.getState().setOpened({
    workflowKey: "test-lineage" as never,
    runRef: "run-2" as never,
    base: BASE,
    inlinePath,
    frameLabels,
  });
  useUiStore.setState({
    displayedViewAddress: RUN_ADDRESS,
    appliedViewAddress: RUN_ADDRESS,
    runSummaries: [{ runRef: "run-2", runId: 2 } as unknown as RunSummary],
  });
}

describe("TestRunBreadcrumb", () => {
  it("renders nothing unless the opened Test run is on screen", () => {
    openTestRun(["Build"], ["step-1"]);
    useUiStore.setState({ displayedViewAddress: BASE });
    const { container } = render(<TestRunBreadcrumb />);
    expect(container).toBeEmptyDOMElement();
  });

  it("reads Parent › Build › Test run #2, naming the run by its display id", () => {
    openTestRun(["Build"], ["step-1"]);
    render(<TestRunBreadcrumb />);

    const items = screen
      .getByRole("navigation", { name: "Test run breadcrumb" })
      .querySelectorAll("li");
    expect(Array.from(items).map((item) => item.textContent)).toEqual([
      "Parent",
      "›Build",
      "›Test run #2",
    ]);
    expect(screen.getByText("Test run #2")).toHaveAttribute(
      "aria-current",
      "page"
    );
  });

  it("keeps the trail when another run of the Test run lineage is on screen (re-run)", () => {
    openTestRun(["Build"], ["step-1"]);
    useInlineTestRunStore.setState((s) => ({
      opened: s.opened && { ...s.opened, crumbLabel: "Test run #2" },
    }));
    const rerun: WorkflowViewAddress = {
      ...RUN_ADDRESS,
      runRef: "run-3" as never,
    };
    useUiStore.setState({
      displayedViewAddress: rerun,
      appliedViewAddress: rerun,
      runSummaries: [
        { runRef: "run-2", runId: 2 } as unknown as RunSummary,
        { runRef: "run-3", runId: 3 } as unknown as RunSummary,
      ],
    });
    render(<TestRunBreadcrumb />);

    const items = screen
      .getByRole("navigation", { name: "Test run breadcrumb" })
      .querySelectorAll("li");
    expect(Array.from(items).map((item) => item.textContent)).toEqual([
      "Parent",
      "›Build",
      "›Test run #3",
    ]);
  });

  it("renders nothing on a run of another lineage", () => {
    openTestRun(["Build"], ["step-1"]);
    useUiStore.setState({
      displayedViewAddress: { ...RUN_ADDRESS, workflowKey: "other" as never },
    });
    const { container } = render(<TestRunBreadcrumb />);
    expect(container).toBeEmptyDOMElement();
  });

  it("shows an ellipsis for levels it has no label for", () => {
    openTestRun(["Build"], ["step-1", "p2"]);
    render(<TestRunBreadcrumb />);
    const items = screen
      .getByRole("navigation", { name: "Test run breadcrumb" })
      .querySelectorAll("li");
    expect(Array.from(items).map((item) => item.textContent)).toEqual([
      "Parent",
      "›Build",
      `›${INLINE_PROJECTION_UI_TEXT.TEST_RUN_CRUMB_ELLIPSIS}`,
      "›Test run #2",
    ]);
  });

  it("Back loads the parent, then reopens the tested workflow frame by frame", () => {
    openTestRun(["Build", "Lint"], ["step-1", "p2"]);
    render(<TestRunBreadcrumb />);

    fireEvent.click(screen.getByRole("button", { name: "Back to Lint" }));

    // The parent loads first (the client was on the run, so it asks the host).
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: MESSAGE_TYPES.LOAD_RUN_VIEW,
        address: BASE,
      })
    );
    expect(useInlineTestRunStore.getState().opened).toBeNull();

    // Once the parent is on screen, the first frame opens from it…
    postMessage.mockClear();
    useUiStore.setState({
      displayedViewAddress: BASE,
      appliedViewAddress: BASE,
      pendingRunViewRequestId: null,
    });
    expect(postMessage).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.OPEN_INLINE_PROJECTION,
      from: BASE,
      segment: "step-1",
    });

    // …and the next one only after the host published the first.
    postMessage.mockClear();
    const level1: WorkflowViewAddress = {
      workflowKey: BASE.workflowKey,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.INLINE,
      base: BASE,
      inlinePath: ["step-1"],
    };
    useUiStore.setState({
      displayedViewAddress: level1,
      appliedViewAddress: level1,
      inlineFrames: [
        {
          depth: 1,
          address: level1,
          committed: true,
          label: "Build",
          summary: "",
        },
      ],
    });
    expect(postMessage).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.OPEN_INLINE_PROJECTION,
      from: level1,
      segment: "p2",
    });
  });

  it("abandons a pending return when navigating to another workflow", () => {
    openTestRun(["Build"], ["step-1"]);
    render(<TestRunBreadcrumb />);
    fireEvent.click(screen.getByRole("button", { name: "Back to Build" }));

    const other = { ...BASE, workflowKey: "other" as never };
    act(() => useUiStore.setState({ displayedViewAddress: other }));
    postMessage.mockClear();
    useUiStore.setState({
      displayedViewAddress: BASE,
      appliedViewAddress: BASE,
      pendingRunViewRequestId: null,
    });
    expect(postMessage).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: MESSAGE_TYPES.OPEN_INLINE_PROJECTION })
    );
  });

  it("keeps a pending return while an inline address of the same base is displayed", () => {
    openTestRun(["Build", "Lint"], ["step-1", "p2"]);
    render(<TestRunBreadcrumb />);
    fireEvent.click(screen.getByRole("button", { name: "Back to Lint" }));
    const level1: WorkflowViewAddress = {
      workflowKey: BASE.workflowKey,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.INLINE,
      base: BASE,
      inlinePath: ["step-1"],
    };
    useUiStore.setState({ displayedViewAddress: level1 });
    postMessage.mockClear();
    useUiStore.setState({
      appliedViewAddress: level1,
      pendingRunViewRequestId: null,
      inlineFrames: [
        {
          depth: 1,
          address: level1,
          committed: true,
          label: "Build",
          summary: "",
        },
      ],
    });
    expect(postMessage).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.OPEN_INLINE_PROJECTION,
      from: level1,
      segment: "p2",
    });
  });

  it("subscribes once after reset and sends only one reopen request", () => {
    const subscribe = vi.spyOn(useUiStore, "subscribe");
    try {
      openTestRun(["Build"], ["step-1"]);
      render(<TestRunBreadcrumb />);
      fireEvent.click(screen.getByRole("button", { name: "Back to Build" }));
      resetInlineTestRunNavigationForTests();
      subscribe.mockClear();
      act(() => openTestRun(["Build"], ["step-1"]));
      fireEvent.click(screen.getByRole("button", { name: "Back to Build" }));
      expect(subscribe).toHaveBeenCalledTimes(1);
      postMessage.mockClear();
      useUiStore.setState({
        displayedViewAddress: BASE,
        appliedViewAddress: BASE,
        pendingRunViewRequestId: null,
      });
      expect(postMessage).toHaveBeenCalledTimes(1);
      expect(postMessage).toHaveBeenCalledWith({
        type: MESSAGE_TYPES.OPEN_INLINE_PROJECTION,
        from: BASE,
        segment: "step-1",
      });
    } finally {
      subscribe.mockRestore();
    }
  });

  it("the Parent link returns to the parent without reopening any frame", () => {
    openTestRun(["Build"], ["step-1"]);
    render(<TestRunBreadcrumb />);

    fireEvent.click(screen.getByRole("button", { name: "Parent" }));
    postMessage.mockClear();
    useUiStore.setState({
      displayedViewAddress: BASE,
      appliedViewAddress: BASE,
      pendingRunViewRequestId: null,
    });
    expect(postMessage).not.toHaveBeenCalled();
  });
});

describe("InlineTestRunsMenu (the projection's run panel)", () => {
  const INLINE: Extract<WorkflowViewAddress, { kind: "inline" }> = {
    workflowKey: BASE.workflowKey,
    kind: WORKFLOW_VIEW_ADDRESS_KIND.INLINE,
    base: BASE,
    inlinePath: ["step-1"],
  };

  function renderMenu() {
    useUiStore.setState({
      displayedViewAddress: INLINE,
      inlineFrames: [
        {
          depth: 1,
          address: INLINE,
          committed: true,
          label: "Build",
          summary: "",
        },
      ],
    });
    return render(<InlineTestRunsMenu />);
  }

  it("asks for the path's Test runs when opened and shows each as Test run #N", () => {
    renderMenu();
    fireEvent.click(
      screen.getByRole("button", {
        name: INLINE_PROJECTION_UI_TEXT.TEST_RUNS_MENU_LABEL,
      })
    );
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: MESSAGE_TYPES.LOAD_INLINE_TEST_RUNS,
        address: INLINE,
      })
    );
    expect(
      screen.getByText(INLINE_PROJECTION_UI_TEXT.TEST_RUNS_LOADING)
    ).toBeVisible();

    const list = Object.values(useInlineTestRunStore.getState().runLists)[0];
    act(() => {
      useInlineTestRunStore.getState().resolveRuns({
        type: MESSAGE_TYPES.INLINE_TEST_RUNS_LOADED,
        requestId: list.requestId,
        address: INLINE,
        workflowKey: "test-lineage" as never,
        runs: [
          {
            summary: {
              workflowKey: "test-lineage",
              runRef: "run-2",
              runId: 2,
              executionState: "completed",
            } as unknown as RunSummary,
            label: "Test run",
            crumbLabel: "Test run #2",
          },
        ],
      } as never);
    });

    expect(screen.getByRole("button", { name: /Test run #2/ })).toBeVisible();
  });

  it("says so when the path was never tested", () => {
    renderMenu();
    fireEvent.click(
      screen.getByRole("button", {
        name: INLINE_PROJECTION_UI_TEXT.TEST_RUNS_MENU_LABEL,
      })
    );
    const list = Object.values(useInlineTestRunStore.getState().runLists)[0];
    act(() => {
      useInlineTestRunStore.getState().resolveRuns({
        requestId: list.requestId,
        address: INLINE,
        runs: [],
      } as never);
    });
    expect(
      screen.getByText(INLINE_PROJECTION_UI_TEXT.TEST_RUNS_EMPTY)
    ).toBeVisible();
  });

  function trigger(): HTMLElement {
    return screen.getByRole("button", {
      name: INLINE_PROJECTION_UI_TEXT.TEST_RUNS_MENU_LABEL,
    });
  }

  it("closes when the user clicks outside it", () => {
    renderMenu();
    fireEvent.click(trigger());
    expect(
      screen.getByText(INLINE_PROJECTION_UI_TEXT.TEST_RUNS_LOADING)
    ).toBeVisible();
    expect(trigger()).toHaveAttribute("aria-expanded", "true");

    fireEvent.mouseDown(document.body);

    expect(trigger()).toHaveAttribute("aria-expanded", "false");
  });

  it("closes on Escape and hands focus back to its button", () => {
    renderMenu();
    fireEvent.click(trigger());
    const list = Object.values(useInlineTestRunStore.getState().runLists)[0];
    act(() => {
      useInlineTestRunStore.getState().resolveRuns({
        requestId: list.requestId,
        address: INLINE,
        workflowKey: "test-lineage" as never,
        runs: [
          {
            summary: {
              workflowKey: "test-lineage",
              runRef: "run-2",
              runId: 2,
              executionState: "completed",
            } as unknown as RunSummary,
            label: "Test run",
            crumbLabel: "Test run #2",
          },
        ],
      } as never);
    });

    fireEvent.keyDown(screen.getByRole("button", { name: /Test run #2/ }), {
      key: "Escape",
    });

    expect(trigger()).toHaveAttribute("aria-expanded", "false");
    expect(trigger()).toHaveFocus();
    // Animating closed: still painted, but no longer offered to assistive tech.
    expect(screen.queryByRole("button", { name: /Test run #2/ })).toBeNull();
  });

  it("choosing a run opens it as a frame under the projection's labels", () => {
    renderMenu();
    fireEvent.click(
      screen.getByRole("button", {
        name: INLINE_PROJECTION_UI_TEXT.TEST_RUNS_MENU_LABEL,
      })
    );
    const list = Object.values(useInlineTestRunStore.getState().runLists)[0];
    act(() => {
      useInlineTestRunStore.getState().resolveRuns({
        requestId: list.requestId,
        address: INLINE,
        workflowKey: "test-lineage" as never,
        runs: [
          {
            summary: {
              workflowKey: "test-lineage",
              runRef: "run-2",
              runId: 2,
              executionState: "completed",
            } as unknown as RunSummary,
            label: "Test run",
            crumbLabel: "Test run #2",
          },
        ],
      } as never);
    });
    postMessage.mockClear();

    fireEvent.click(screen.getByRole("button", { name: /Test run #2/ }));

    expect(useInlineTestRunStore.getState().opened).toMatchObject({
      runRef: "run-2",
      base: BASE,
      inlinePath: ["step-1"],
      frameLabels: ["Build"],
      crumbLabel: "Test run #2",
    });
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: MESSAGE_TYPES.LOAD_RUN_VIEW })
    );
  });
});
