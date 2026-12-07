import { describe, expect, it, vi } from "vitest";
import {
  MESSAGE_TYPES,
  STEP_KEY_FORMAT,
  STEP_STATUS,
  SUB_WORKFLOW_OPEN_TARGET_KINDS,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "@root/types/DashboardConstants";
import type { WorkflowStep } from "@store/workflowStore";
import {
  describeSubWorkflowOpenTarget,
  openSubWorkflowTarget,
  resolveSubWorkflowOpenTarget,
} from "@utils/subWorkflowOpenTarget";
import { runViewAddress, testWorkflowKey } from "../fixtures/viewAddresses";

const RUN = runViewAddress("wf", "run-root");
const DRAFT = {
  workflowKey: testWorkflowKey("wf"),
  kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
} as never;

function workflowStep(runtime: Record<string, unknown> = {}): WorkflowStep {
  return {
    type: "workflow",
    workflow: { steps: [{ prompt: "child" }] },
    _runtime: { stepId: "s1", ...runtime },
  } as unknown as WorkflowStep;
}

const resolve = (
  step: WorkflowStep,
  status: (typeof STEP_STATUS)[keyof typeof STEP_STATUS] = STEP_STATUS.PENDING,
  viewed: unknown = RUN,
  segment: string | undefined = "s1"
) =>
  resolveSubWorkflowOpenTarget({
    step,
    status,
    segment,
    viewed: viewed as never,
    frames: [],
  });

describe("resolveSubWorkflowOpenTarget", () => {
  it("opens the definition of a step that has not started", () => {
    expect(resolve(workflowStep())).toEqual({
      kind: SUB_WORKFLOW_OPEN_TARGET_KINDS.DEFINITION,
      segment: "s1",
    });
  });

  it("opens the latest attempt of a started step's child run", () => {
    const target = resolve(
      workflowStep({ startedAt: 1, childRun: { attempt: 3 } }),
      STEP_STATUS.COMPLETED
    );
    expect(target).toMatchObject({
      kind: SUB_WORKFLOW_OPEN_TARGET_KINDS.RUN,
      attempt: 3,
      address: { workflowKey: "wf", runRef: "run-root" },
    });
  });

  it("counts the live status as started, before `startedAt` reaches the runtime", () => {
    expect(
      resolve(workflowStep({ childRun: { attempt: 1 } }), STEP_STATUS.RUNNING)
        ?.kind
    ).toBe(SUB_WORKFLOW_OPEN_TARGET_KINDS.RUN);
  });

  it("ignores a recorded child on a step that is pending again", () => {
    expect(
      resolve(workflowStep({ childRun: { attempt: 1 } }), STEP_STATUS.PENDING)
        ?.kind
    ).toBe(SUB_WORKFLOW_OPEN_TARGET_KINDS.DEFINITION);
  });

  it("falls back to the definition while a started step's child is not recorded yet", () => {
    expect(
      resolve(workflowStep({ startedAt: 1 }), STEP_STATUS.RUNNING)?.kind
    ).toBe(SUB_WORKFLOW_OPEN_TARGET_KINDS.DEFINITION);
  });

  it("opens the definition on a draft, where no run can name the child", () => {
    expect(
      resolve(
        workflowStep({ startedAt: 1, childRun: { attempt: 1 } }),
        STEP_STATUS.COMPLETED,
        DRAFT
      )?.kind
    ).toBe(SUB_WORKFLOW_OPEN_TARGET_KINDS.DEFINITION);
  });

  it("offers nothing for a non-workflow step or one with no segment", () => {
    expect(
      resolve({ prompt: "hi" } as unknown as WorkflowStep)
    ).toBeUndefined();
    expect(
      resolveSubWorkflowOpenTarget({
        step: workflowStep(),
        status: STEP_STATUS.PENDING,
        segment: undefined,
        viewed: RUN,
        frames: [],
      })
    ).toBeUndefined();
  });
});

describe("openSubWorkflowTarget", () => {
  it("sends a run target through OPEN_INLINE_ADDRESS", () => {
    const postMessage = vi.fn();
    const target = resolve(
      workflowStep({ startedAt: 1, childRun: { attempt: 2 } }),
      STEP_STATUS.COMPLETED
    )!;
    openSubWorkflowTarget({ postMessage }, target);
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: MESSAGE_TYPES.OPEN_INLINE_ADDRESS })
    );
    expect(describeSubWorkflowOpenTarget(target).title).toContain("Attempt 2");
  });

  it("sends a definition target through OPEN_INLINE_PROJECTION", () => {
    const postMessage = vi.fn();
    openSubWorkflowTarget(
      { postMessage },
      {
        kind: SUB_WORKFLOW_OPEN_TARGET_KINDS.DEFINITION,
        segment: STEP_KEY_FORMAT.FINAL_STEP,
      }
    );
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: MESSAGE_TYPES.OPEN_INLINE_PROJECTION,
        segment: STEP_KEY_FORMAT.FINAL_STEP,
      })
    );
  });
});
