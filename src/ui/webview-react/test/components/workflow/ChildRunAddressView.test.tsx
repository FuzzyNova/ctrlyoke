import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useUiStore } from "@store/uiStore";
import { useWorkflowStore } from "@store/workflowStore";
import { getVsCodeApi } from "@hooks/useVsCodeApi";
import { MESSAGE_TYPES } from "@/types/messages";
import {
  EXECUTION_STATES,
  STEP_TYPES,
  SUB_WORKFLOW_DASHBOARD_LABELS,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "@root/types/DashboardConstants";
import type {
  RunRef,
  SubWorkflowStep,
  WorkflowKey,
  WorkflowViewAddress,
} from "@root/types/CtrlYokeTypes";
import type { RunSummary } from "@root/types/WorkflowTimelineTypes";
import { InlineBreadcrumbBar } from "../../../components/layout/InlineBreadcrumbBar";
import { childRunLinkAddress, childRunLinkOf } from "@utils/childRunLink";
import { mergeSubWorkflowRuntime } from "@utils/subWorkflowRuntimeMerge";
import { workflowViewAddressKey } from "@utils/viewAddress";

const ROOT_KEY = "root" as WorkflowKey;
const ROOT_REF = "run-root" as RunRef;
const rootRun: WorkflowViewAddress = {
  workflowKey: ROOT_KEY,
  kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
  runRef: ROOT_REF,
};
const childAddress: WorkflowViewAddress = {
  ...rootRun,
  child: [
    { segment: "build", attempt: 2 },
    { segment: "lint", attempt: 1 },
  ],
} as WorkflowViewAddress;

function rootSummary(): RunSummary {
  return {
    workflowKey: ROOT_KEY,
    runRef: ROOT_REF,
    runDirectory: "/runs/root/run-root",
    runId: 7,
    startedAt: 1,
    executionState: EXECUTION_STATES.COMPLETED,
    definitionRevision: 1,
    stepCount: 1,
    hasMixedHarnesses: false,
    hasMixedModels: false,
  };
}

describe("child run address view", () => {
  let postMessage: MockInstance<(message: unknown) => void>;

  beforeEach(() => {
    useUiStore.getState().resetUi();
    postMessage = vi.spyOn(getVsCodeApi(), "postMessage");
  });

  afterEach(() => {
    cleanup();
    postMessage.mockRestore();
  });

  describe("breadcrumb", () => {
    function viewChild() {
      useUiStore.setState({
        displayedViewAddress: childAddress,
        runSummaries: [rootSummary()],
        childRunCrumbs: [
          { label: "Build", attempts: 3 },
          { label: "Lint", attempts: 1 },
        ],
      });
      useWorkflowStore.setState({ workflowName: "Pipeline" });
    }

    it("builds the trail from the address, #attempt only for multi-attempt steps", () => {
      viewChild();
      render(<InlineBreadcrumbBar />);
      const nav = screen.getByRole("navigation", {
        name: SUB_WORKFLOW_DASHBOARD_LABELS.breadcrumbNav,
      });
      expect(nav.textContent).toBe("Pipeline›Build #2›Lint");
    });

    it("opens a shorter child address from an earlier crumb and the root from the root crumb", () => {
      viewChild();
      render(<InlineBreadcrumbBar />);
      fireEvent.click(screen.getByRole("button", { name: "Build #2" }));
      const sent = postMessage.mock.calls
        .map(([m]) => m as { type: string; address?: Record<string, unknown> })
        .find((m) => m.type === MESSAGE_TYPES.LOAD_RUN_VIEW);
      expect(sent?.address).toMatchObject({
        runRef: ROOT_REF,
        child: [{ segment: "build", attempt: 2 }],
      });

      cleanup();
      postMessage.mockClear();
      viewChild();
      render(<InlineBreadcrumbBar />);
      fireEvent.click(screen.getByRole("button", { name: "Pipeline" }));
      const root = postMessage.mock.calls
        .map(([m]) => m as { type: string; address?: Record<string, unknown> })
        .find((m) => m.type === MESSAGE_TYPES.LOAD_RUN_VIEW);
      expect(root?.address?.child).toBeUndefined();
      expect(root?.address?.runRef).toBe(ROOT_REF);
    });
  });

  describe("Open run target", () => {
    it("opens a relocated child as {root, RUN, rootRunRef, child}", () => {
      const link = childRunLinkOf(
        { stepId: "build", childRun: { attempt: 2 } } as never,
        rootRun
      );
      expect(link && childRunLinkAddress(link)).toEqual({
        workflowKey: ROOT_KEY,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: ROOT_REF,
        child: [{ segment: "build", attempt: 2 }],
      });
    });

    it("extends the child path when already viewing a child", () => {
      const link = childRunLinkOf(
        { stepId: "lint", childRun: { attempt: 1 } } as never,
        {
          ...rootRun,
          child: [{ segment: "build", attempt: 2 }],
        } as WorkflowViewAddress
      );
      expect(link?.child).toEqual([
        { segment: "build", attempt: 2 },
        { segment: "lint", attempt: 1 },
      ]);
    });

    it("opens a legacy pair as {childKey, RUN, childRef}", () => {
      const link = childRunLinkOf(
        {
          childWorkflowKey: "child" as WorkflowKey,
          childRunRef: "run-child" as RunRef,
        },
        rootRun
      );
      expect(link && childRunLinkAddress(link)).toEqual({
        workflowKey: "child",
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: "run-child",
      });
    });

    it("builds a child address with the child path", () => {
      expect(
        childRunLinkAddress({
          workflowKey: ROOT_KEY,
          runRef: ROOT_REF,
          child: [{ segment: "build", attempt: 1 }],
        })
      ).toEqual({
        workflowKey: ROOT_KEY,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: ROOT_REF,
        child: [{ segment: "build", attempt: 1 }],
      });
    });
  });

  describe("view address key", () => {
    it("distinguishes a child view from its root run", () => {
      expect(workflowViewAddressKey(childAddress)).not.toBe(
        workflowViewAddressKey(rootRun)
      );
    });
  });

  describe("runtime merge", () => {
    it("keys the merge by the settlement's child selector", () => {
      const step: SubWorkflowStep = {
        type: STEP_TYPES.WORKFLOW,
        workflow: "workflows/a.ctrlyoke.yaml",
      };
      useWorkflowStore.setState({ steps: [step as never] });
      mergeSubWorkflowRuntime({ kind: "queue", stepIndex: 0 } as never, {
        child: { segment: "s1", attempt: 3 },
      });
      const merged = useWorkflowStore.getState().steps[0] as SubWorkflowStep;
      expect(merged._runtime?.childRun).toEqual({ attempt: 3 });
    });

    it("keys a finalStep pass by the segment's pass number", () => {
      useWorkflowStore.setState({
        finalStep: {
          type: STEP_TYPES.WORKFLOW,
          workflow: "workflows/a.ctrlyoke.yaml",
        } as never,
      });
      mergeSubWorkflowRuntime({ kind: "final" } as never, {
        child: { segment: "final-2", attempt: 1 },
      });
      const final = useWorkflowStore.getState().finalStep as SubWorkflowStep;
      expect(final._runtime?.childRunsByPass?.[2]).toEqual({ attempt: 1 });
    });
  });
});
