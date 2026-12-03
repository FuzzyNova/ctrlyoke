import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
  vi,
  type MockInstance,
} from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useUiStore } from "@store/uiStore";
import { useWorkflowStore } from "@store/workflowStore";
import { useInlineTestRunStore } from "@store/inlineTestRunStore";
import { getVsCodeApi } from "@hooks/useVsCodeApi";
import { MESSAGE_TYPES } from "@/types/messages";
import {
  EXECUTION_STATES,
  FINAL_STEP_PHASES,
  SUB_WORKFLOW_DASHBOARD_LABELS,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "@root/types/DashboardConstants";
import type { RunSummary } from "@root/types/WorkflowTimelineTypes";
import type { WorkflowViewAddress } from "@root/types/CtrlYokeTypes";
import { InlineBreadcrumbBar } from "../../../components/layout/InlineBreadcrumbBar";

const ROOT = { workflowKey: "root" as never, runRef: "run-root" as never };
const MIDDLE = { workflowKey: "middle" as never, runRef: "run-mid" as never };
const LEAF = { workflowKey: "leaf" as never, runRef: "run-leaf" as never };

const LEAF_ADDRESS: WorkflowViewAddress = {
  ...LEAF,
  kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
};

function leafSummary(overrides: Partial<RunSummary> = {}): RunSummary {
  return {
    ...LEAF,
    runDirectory: "/runs/leaf/run-leaf",
    runId: 1,
    startedAt: 1,
    executionState: EXECUTION_STATES.COMPLETED,
    definitionRevision: 1,
    stepCount: 1,
    hasMixedHarnesses: false,
    hasMixedModels: false,
    parentRun: { ...MIDDLE, phase: FINAL_STEP_PHASES.QUEUE, stepId: "p2" },
    parentRunName: "inline test 1",
    ancestorRuns: [
      { ...ROOT, workflowName: "sub workflow test", runId: 3 },
      { ...MIDDLE, workflowName: "inline test 1", runId: 1 },
    ],
    ...overrides,
  };
}

function viewLeaf(summary: RunSummary = leafSummary()): void {
  useUiStore.setState({
    displayedViewAddress: LEAF_ADDRESS,
    runSummaries: [summary],
  });
  useWorkflowStore.setState({ workflowName: "2nd level baby" });
}

function navigatedTo(
  postMessage: MockInstance<(message: unknown) => void>,
  run: { workflowKey: string; runRef: string }
): boolean {
  return postMessage.mock.calls.some(([message]) => {
    const sent = message as { type: string; address?: WorkflowViewAddress };
    return (
      sent.type === MESSAGE_TYPES.LOAD_RUN_VIEW &&
      sent.address?.kind === WORKFLOW_VIEW_ADDRESS_KIND.RUN &&
      sent.address.workflowKey === run.workflowKey &&
      sent.address.runRef === run.runRef
    );
  });
}

describe("sub-workflow child run navigation", () => {
  let postMessage: MockInstance<(message: unknown) => void>;

  beforeEach(() => {
    useUiStore.getState().resetUi();
    useInlineTestRunStore.getState().reset();
    postMessage = vi.spyOn(getVsCodeApi(), "postMessage");
  });

  afterEach(() => {
    cleanup();
    postMessage.mockRestore();
  });

  describe("breadcrumb", () => {
    it("shows the ancestors root first, ending with the run on screen", () => {
      viewLeaf();
      render(<InlineBreadcrumbBar />);

      const nav = screen.getByRole("navigation", {
        name: SUB_WORKFLOW_DASHBOARD_LABELS.breadcrumbNav,
      });
      expect(nav.textContent).toBe(
        "sub workflow test›inline test 1›2nd level baby"
      );
      expect(screen.getByText("2nd level baby")).toHaveAttribute(
        "aria-current",
        "page"
      );
    });

    it("opens the exact ancestor run from a crumb, and the direct parent from Back", () => {
      viewLeaf();
      render(<InlineBreadcrumbBar />);

      fireEvent.click(
        screen.getByRole("button", { name: "sub workflow test" })
      );
      expect(navigatedTo(postMessage, ROOT)).toBe(true);
      expect(navigatedTo(postMessage, MIDDLE)).toBe(false);

      // Navigating moves the view on at once; come back to the leaf.
      cleanup();
      viewLeaf();
      render(<InlineBreadcrumbBar />);
      fireEvent.click(
        screen.getByRole("button", { name: "Back to inline test 1" })
      );
      expect(navigatedTo(postMessage, MIDDLE)).toBe(true);
    });

    it("says the parent is unavailable, with no Back, when its run is gone", () => {
      viewLeaf(leafSummary({ parentRunName: undefined, ancestorRuns: [] }));
      render(<InlineBreadcrumbBar />);

      expect(
        screen.getByText(SUB_WORKFLOW_DASHBOARD_LABELS.parentRunUnavailable)
      ).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /^Back to/ })).toBeNull();
    });

    it("is not shown on a top-level run", () => {
      viewLeaf(
        leafSummary({
          parentRun: undefined,
          parentRunName: undefined,
          ancestorRuns: undefined,
        })
      );
      const { container } = render(<InlineBreadcrumbBar />);
      expect(container).toBeEmptyDOMElement();
    });
  });
});
