/**
 * The header's run segment (`useRunIdentitySegment`): which run is on screen,
 * or an inline definition's Test runs, and the run panel it opens.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { WorkflowSwitcher } from "@components/workflow/WorkflowSwitcher";
import { useWorkflowStore } from "@store/workflowStore";
import { useUiStore } from "@store/uiStore";
import { useSettingsStore } from "@store/settingsStore";
import { useInlineTestRunStore } from "@store/inlineTestRunStore";
import { resetInlineTestRunNavigationForTests } from "@utils/inlineTestRunNavigation";
import { EXECUTION_STATES, MESSAGE_TYPES } from "@/types/messages";
import {
  INLINE_FRAME_MODES,
  INLINE_PROJECTION_UI_TEXT,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "@root/types/DashboardConstants";
import type {
  InlineViewAddress,
  WorkflowLineageViewAddress,
} from "@root/types/CtrlYokeTypes";
import type { InlineProjectionViewFrame } from "@root/types/WebviewMessageTypes";
import type { RunSummary } from "@root/types/WorkflowTimelineTypes";

vi.hoisted(() => {
  window.__ctrlyokeStandalone = true;
});

// jsdom lays nothing out, so every element measures narrow; these tests read
// the full labels ("Run 7", not "#7").
vi.mock("@hooks/useElementNarrow", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@hooks/useElementNarrow")>();
  return {
    ...actual,
    useElementNarrow: () => [() => undefined, false],
  };
});

const postMessageSpy = vi.fn();

const PARENT_KEY = "parent" as never;
const TEST_KEY = "test-lineage" as never;
const PARENT_RUN: WorkflowLineageViewAddress = {
  workflowKey: PARENT_KEY,
  kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
  runRef: "run-7" as never,
};
const PARENT_DRAFT: WorkflowLineageViewAddress = {
  workflowKey: PARENT_KEY,
  kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
};

function summary(workflowKey: never, runId: number): RunSummary {
  return {
    workflowKey,
    runRef: `run-${runId}` as never,
    runDirectory: `/runs/${String(workflowKey)}/run-${runId}`,
    runId,
    startedAt: runId * 100,
    executionState: EXECUTION_STATES.COMPLETED,
    definitionRevision: 1,
    stepCount: 1,
    hasMixedHarnesses: false,
    hasMixedModels: false,
  } as RunSummary;
}

function inlineAt(base: WorkflowLineageViewAddress): InlineViewAddress {
  return {
    workflowKey: PARENT_KEY,
    kind: WORKFLOW_VIEW_ADDRESS_KIND.INLINE,
    base,
    inlinePath: ["step-1"],
  };
}

function showInline(
  base: WorkflowLineageViewAddress,
  mode: InlineProjectionViewFrame["mode"]
): InlineViewAddress {
  const address = inlineAt(base);
  useUiStore.setState({
    displayedViewAddress: address,
    appliedViewAddress: address,
    inlineFrames: [
      {
        depth: 1,
        address,
        committed: true,
        label: "Build",
        summary: "",
        mode,
      },
    ],
    runSummaries: [summary(PARENT_KEY, 7), summary(PARENT_KEY, 6)],
  });
  return address;
}

/** Answer the pending Test run list request for `address`. */
function resolveTestRuns(
  address: InlineViewAddress,
  runIds: number[],
  workflowKey: never | undefined = TEST_KEY
): void {
  const pending = Object.values(useInlineTestRunStore.getState().runLists)[0];
  act(() => {
    useInlineTestRunStore.getState().resolveRuns({
      type: MESSAGE_TYPES.INLINE_TEST_RUNS_LOADED,
      requestId: pending.requestId,
      address,
      ...(workflowKey ? { workflowKey } : {}),
      runs: runIds.map((runId) => ({
        summary: summary(TEST_KEY, runId),
        label: "Test run",
        crumbLabel: `Test run #${runId}`,
      })),
    } as never);
  });
}

beforeEach(() => {
  useWorkflowStore.getState().resetWorkflow();
  useUiStore.getState().resetUi();
  useUiStore.setState({
    loadedWorkflows: [],
    observedRunningWorkflowIds: new Set<string>(),
    activeWorkflowId: null,
    executionRunRef: null,
  });
  useSettingsStore.getState().resetSettings();
  useInlineTestRunStore.getState().reset();
  resetInlineTestRunNavigationForTests();
  (
    window.vscodeApi as unknown as { postMessage: ReturnType<typeof vi.fn> }
  ).postMessage = postMessageSpy;
  postMessageSpy.mockClear();
});

describe("WorkflowSwitcher run segment inside an inline workflow", () => {
  it("names the parent run in run mode and opens the parent's runs", async () => {
    const user = userEvent.setup();
    showInline(PARENT_RUN, INLINE_FRAME_MODES.RUN);
    render(<WorkflowSwitcher />);

    const segment = screen.getByRole("button", {
      name: /^Run 7 — browse runs of /,
    });
    expect(segment).toHaveTextContent("Run 7");
    await user.click(segment);

    const list = screen.getByRole("listbox", { name: /^Runs for / });
    expect(within(list).getByText("Run 7")).toBeInTheDocument();
    expect(within(list).getByText("Run 6")).toBeInTheDocument();
    // A run-mode frame never asks for Test runs.
    expect(postMessageSpy).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: MESSAGE_TYPES.LOAD_INLINE_TEST_RUNS })
    );
  });

  it("offers a definition's Test runs, counts them, and opens one as a frame", async () => {
    const user = userEvent.setup();
    const address = showInline(PARENT_DRAFT, INLINE_FRAME_MODES.DEFINITION);
    render(<WorkflowSwitcher />);

    expect(postMessageSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: MESSAGE_TYPES.LOAD_INLINE_TEST_RUNS,
        address,
      })
    );
    const segment = screen.getByRole("button", {
      name: "Browse Test runs · Build",
    });
    expect(segment).toHaveTextContent(/^Test runs$/);
    resolveTestRuns(address, [2, 1]);
    expect(segment).toHaveTextContent("Test runs · 2");

    await user.click(segment);
    // Opening asks again: a test may have started since the count was read.
    resolveTestRuns(address, [2, 1]);
    const list = screen.getByRole("listbox", {
      name: "Runs for Test runs · Build",
    });
    expect(within(list).getByText("Test run #2")).toBeInTheDocument();
    expect(within(list).queryByText("Draft")).toBeNull();

    postMessageSpy.mockClear();
    await user.click(within(list).getByText("Test run #2"));
    expect(useInlineTestRunStore.getState().opened).toMatchObject({
      workflowKey: TEST_KEY,
      runRef: "run-2",
      base: PARENT_DRAFT,
      inlinePath: ["step-1"],
      frameLabels: ["Build"],
    });
    expect(postMessageSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: MESSAGE_TYPES.LOAD_RUN_VIEW,
        address: {
          workflowKey: TEST_KEY,
          kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
          runRef: "run-2",
        },
      })
    );
  });

  it("says so for a path never tested", async () => {
    const user = userEvent.setup();
    const address = showInline(PARENT_DRAFT, INLINE_FRAME_MODES.DEFINITION);
    render(<WorkflowSwitcher />);
    resolveTestRuns(address, [], undefined);

    const segment = screen.getByRole("button", {
      name: "Browse Test runs · Build",
    });
    expect(segment).toHaveTextContent(/^Test runs$/);
    await user.click(segment);
    resolveTestRuns(address, [], undefined);
    expect(
      screen.getByText(INLINE_PROJECTION_UI_TEXT.TEST_RUNS_EMPTY)
    ).toBeInTheDocument();
  });

  it("drops a deleted Test run from the panel at once", async () => {
    const user = userEvent.setup();
    const address = showInline(PARENT_DRAFT, INLINE_FRAME_MODES.DEFINITION);
    render(<WorkflowSwitcher />);
    await user.click(
      screen.getByRole("button", { name: "Browse Test runs · Build" })
    );
    resolveTestRuns(address, [2, 1]);

    await user.click(
      screen.getByRole("button", { name: "Delete Test run #1" })
    );
    const dialog = screen.getByRole("dialog");
    // Named as its row is, never by its storage ID.
    expect(within(dialog).getByText("Delete Test run #1?")).toBeVisible();
    await user.click(within(dialog).getByRole("button", { name: "Delete" }));
    expect(postMessageSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        type: MESSAGE_TYPES.DELETE_RUN_HISTORY,
        address: {
          workflowKey: TEST_KEY,
          kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
          runRef: "run-1",
        },
      })
    );
    expect(screen.queryByText("Test run #1")).toBeNull();
    expect(screen.getByText("Test run #2")).toBeInTheDocument();
  });
});

describe("WorkflowSwitcher run segment on an opened Test run", () => {
  it("names the Test run even when it is the only one, and lists its siblings as Test runs", async () => {
    const user = userEvent.setup();
    const shown = {
      workflowKey: TEST_KEY,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
      runRef: "run-2" as never,
    } as const;
    useInlineTestRunStore.getState().setOpened({
      workflowKey: TEST_KEY,
      runRef: "run-2" as never,
      base: PARENT_DRAFT,
      inlinePath: ["step-1"],
      frameLabels: ["Build"],
    });
    useUiStore.setState({
      displayedViewAddress: shown,
      appliedViewAddress: shown,
      runSummaries: [summary(TEST_KEY, 2)],
    });
    render(<WorkflowSwitcher />);

    const segment = screen.getByRole("button", {
      name: "Test run #2 — browse Test runs · Build",
    });
    expect(segment).toHaveTextContent("Test run #2");
    await user.click(segment);
    const list = screen.getByRole("listbox", {
      name: "Runs for Test runs · Build",
    });
    expect(within(list).getByText("Test run #2")).toBeInTheDocument();
  });
});
