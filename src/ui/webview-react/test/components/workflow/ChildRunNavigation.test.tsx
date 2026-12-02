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
import {
  childRunTargetKey,
  INLINE_TEST_RUN_LIST_STATUSES,
  useInlineTestRunStore,
} from "@store/inlineTestRunStore";
import { useChildRunTestSlot } from "@hooks/useInlineTestRunControls";
import { getVsCodeApi } from "@hooks/useVsCodeApi";
import { MESSAGE_TYPES } from "@/types/messages";
import {
  CHILD_RUN_TEST_TARGET_KINDS,
  EXECUTION_STATES,
  FINAL_STEP_PHASES,
  INLINE_PROJECTION_UI_TEXT,
  INLINE_TEST_RUN_RESULT_STATUSES,
  SUB_WORKFLOW_DASHBOARD_LABELS,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "@root/types/DashboardConstants";
import type { RunSummary } from "@root/types/WorkflowTimelineTypes";
import type { WorkflowViewAddress } from "@root/types/CtrlYokeTypes";
import { InlineBreadcrumbBar } from "../../../components/layout/InlineBreadcrumbBar";
import { registerInlineTestRunHandlers } from "../../../messaging/inlineTestRunMessageHandlers";
import type { MessageHandlerMap } from "../../../messaging/inboundMessageRouter";

const ROOT = { workflowKey: "root" as never, runRef: "run-root" as never };
const MIDDLE = { workflowKey: "middle" as never, runRef: "run-mid" as never };
const LEAF = { workflowKey: "leaf" as never, runRef: "run-leaf" as never };

const LEAF_ADDRESS: WorkflowViewAddress = {
  ...LEAF,
  kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
};

const INLINE_TARGET: Extract<WorkflowViewAddress, { kind: "inline" }> = {
  workflowKey: ROOT.workflowKey,
  kind: WORKFLOW_VIEW_ADDRESS_KIND.INLINE,
  base: { ...ROOT, kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN },
  inlinePath: ["step-2", "p2"],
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

  describe("Run slot", () => {
    function SlotHarness() {
      const childSlot = useChildRunTestSlot();
      if (!childSlot) return <span>no child slot</span>;
      return (
        <button
          type="button"
          disabled={!childSlot.slot.enabled}
          title={childSlot.slot.title}
          aria-label={childSlot.slot.label}
          onClick={childSlot.launch}
        />
      );
    }

    const resolve = (target: unknown) =>
      useInlineTestRunStore.setState({
        childRunTargets: {
          [childRunTargetKey(LEAF)]: {
            status: INLINE_TEST_RUN_LIST_STATUSES.LOADED,
            requestId: "r1",
            target: target as never,
          },
        },
      });

    it("is absent on a top-level run", () => {
      viewLeaf(leafSummary({ parentRun: undefined }));
      render(<SlotHarness />);
      expect(screen.getByText("no child slot")).toBeInTheDocument();
    });

    it("asks the host what the child run's Test run would test", () => {
      viewLeaf();
      render(<SlotHarness />);

      const request = postMessage.mock.calls
        .map(
          ([message]: unknown[]) => message as { type: string; run?: unknown }
        )
        .find(
          (message: { type: string }) =>
            message.type === MESSAGE_TYPES.RESOLVE_CHILD_RUN_TEST
        );
      expect(request?.run).toEqual(LEAF);
      expect(
        screen.getByRole("button", {
          name: INLINE_PROJECTION_UI_TEXT.TEST_RUN_LABEL,
        })
      ).toBeDisabled();
    });

    it("is a disabled Test run, with the reason, for a file-referenced child", () => {
      viewLeaf();
      resolve({ kind: CHILD_RUN_TEST_TARGET_KINDS.FILE });
      render(<SlotHarness />);

      const button = screen.getByRole("button", {
        name: INLINE_PROJECTION_UI_TEXT.TEST_RUN_LABEL,
      });
      expect(button).toBeDisabled();
      expect(button).toHaveAttribute(
        "title",
        SUB_WORKFLOW_DASHBOARD_LABELS.testRunFileChild
      );
    });

    it("launches a Test run of the inline path from the child run, and opens it", () => {
      viewLeaf();
      resolve({
        kind: CHILD_RUN_TEST_TARGET_KINDS.INLINE,
        address: INLINE_TARGET,
        definitionRevision: 4,
      });
      render(<SlotHarness />);

      fireEvent.click(
        screen.getByRole("button", {
          name: INLINE_PROJECTION_UI_TEXT.TEST_RUN_LABEL,
        })
      );
      const sent = postMessage.mock.calls
        .map(([message]: unknown[]) => message as Record<string, unknown>)
        .find(
          (message: Record<string, unknown>) =>
            message.type === MESSAGE_TYPES.RUN_INLINE_TEST
        );
      expect(sent).toMatchObject({
        address: INLINE_TARGET,
        expectedDefinitionRevision: 4,
        fromChildRun: LEAF,
      });

      // The answer applies to the child run on screen, not to the inline
      // address it names, and opens the Test run as a frame of the root run.
      const handlers: MessageHandlerMap = {};
      registerInlineTestRunHandlers(handlers);
      handlers[MESSAGE_TYPES.INLINE_TEST_RUN_RESULT]({
        type: MESSAGE_TYPES.INLINE_TEST_RUN_RESULT,
        requestId: sent?.requestId,
        address: INLINE_TARGET,
        status: INLINE_TEST_RUN_RESULT_STATUSES.LAUNCHED,
        testRun: { workflowKey: "test-lineage", runRef: "run-t1" },
      });
      expect(useInlineTestRunStore.getState().opened).toMatchObject({
        workflowKey: "test-lineage",
        runRef: "run-t1",
        base: INLINE_TARGET.base,
        inlinePath: INLINE_TARGET.inlinePath,
        frameLabels: ["inline test 1", "2nd level baby"],
      });
    });
  });
});
