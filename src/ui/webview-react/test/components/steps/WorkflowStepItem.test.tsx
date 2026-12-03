import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { WorkflowStepItem } from "@components/steps/WorkflowStepItem";
import { STEP_STATUS, type CliOutput } from "@/types/messages";
import { CTRLYOKE_SETTINGS_DEFAULTS } from "@root/types/CtrlYokeSettings";
import { useSettingsStore } from "@store/settingsStore";
import {
  MESSAGE_TYPES,
  RUN_UNAVAILABLE_NOTICES,
  STEP_TYPES,
  SUB_WORKFLOW_DASHBOARD_LABELS,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "@root/types/DashboardConstants";
import { useUiStore } from "@store/uiStore";
import { workflowViewAddressKey } from "@utils/viewAddress";
import { navigateToWorkflowAddress } from "@utils/runNavigation";

const { postMessage } = vi.hoisted(() => ({ postMessage: vi.fn() }));
vi.mock("@hooks/useVsCodeApi", () => ({
  getVsCodeApi: () => ({ postMessage }),
}));
vi.mock("@utils/runNavigation", () => ({ navigateToWorkflowAddress: vi.fn() }));
import type { FullGlobalSettings } from "@root/types/WebviewMessageTypes";
import type { UsagePercentDirection } from "@root/utils/StatuslineFormat";

function buildOutput(
  compactionCount: number | undefined,
  contextWindowUsed = 10000
): CliOutput {
  return {
    structured: {
      events: [{ type: "text", data: { text: "Done" } }],
      metadata: {},
    },
    elapsed: 1,
    isStreaming: false,
    tokens: {
      prompt: 8000,
      completion: 12000,
      total: 410000,
      contextWindowUsed,
      contextWindowSize: 200000,
      compactionCount,
    },
  };
}

function renderStep(
  compactionCount: number | undefined,
  contextWindowUsed?: number
) {
  return render(
    <WorkflowStepItem
      text="Review the changes"
      index={0}
      status={STEP_STATUS.COMPLETED}
      latestOutput={buildOutput(compactionCount, contextWindowUsed)}
    />
  );
}

function setPercentDirection(direction: UsagePercentDirection) {
  useSettingsStore.setState({
    fullGlobalSettings: {
      settings: {
        ...CTRLYOKE_SETTINGS_DEFAULTS,
        usageTracking: {
          ...CTRLYOKE_SETTINGS_DEFAULTS.usageTracking,
          percentDirection: direction,
        },
      },
      sources: {},
      isMultiRoot: false,
    } satisfies FullGlobalSettings,
  });
}

describe("WorkflowStep token usage", () => {
  beforeEach(() => {
    setPercentDirection("used");
  });

  it("shows a compaction badge above the percentage bar after compaction", () => {
    const { container } = renderStep(2);

    expect(container.querySelector(".codicon-fold")).not.toBeNull();
    expect(container.querySelector("[title='Compactions: 2']")).not.toBeNull();
    expect(container).toHaveTextContent("410k tks");
    expect(
      container.querySelector("[title*='Attempt total: 410k']")
    ).not.toBeNull();
  });

  it("activates the workflow-step row from Space", () => {
    const onClick = vi.fn();

    render(
      <WorkflowStepItem
        text="Review the changes"
        index={0}
        status={STEP_STATUS.COMPLETED}
        onClick={onClick}
      />
    );

    fireEvent.keyDown(screen.getByRole("button", { name: "Step 1" }), {
      key: " ",
    });

    expect(onClick).toHaveBeenCalledOnce();
  });

  it("always shows the attempt total in compact stats, uncompacted", () => {
    const { container } = renderStep(0);

    expect(container.querySelector(".codicon-fold")).toBeNull();
    expect(container).toHaveTextContent("410k tks");
    expect(
      container.querySelector("[title*='Attempt total: 410k']")
    ).not.toBeNull();
  });

  it("does not infer compaction when its count is unavailable", () => {
    const { container } = renderStep(undefined);

    expect(container.querySelector(".codicon-fold")).toBeNull();
    expect(container).toHaveTextContent("410k tks");
    expect(
      container.querySelector("[title*='Attempt total: 410k']")
    ).not.toBeNull();
  });

  it.each(["used", "remaining"] as const)(
    "keeps context-bar danger coloring used%-based in %s mode",
    (direction) => {
      setPercentDirection(direction);
      const { container } = renderStep(undefined, 180000);
      const contextFill = container.querySelector('[style="height: 90%;"]');

      expect(contextFill).toHaveClass("bg-error-fg");
      expect(contextFill).toHaveClass("opacity-90");
    }
  );
});

describe("WorkflowStepItem workflow variant", () => {
  it("shows workflow badge and referenced path without harness stats", () => {
    const { container } = render(
      <WorkflowStepItem
        text="workflows/verify.ctrlyoke.yaml"
        index={0}
        status={STEP_STATUS.COMPLETED}
        stepType={STEP_TYPES.WORKFLOW}
      />
    );

    expect(container).toHaveTextContent("Workflow");
    expect(container).toHaveTextContent("workflows/verify.ctrlyoke.yaml");
    expect(container).not.toHaveTextContent("tks");
    expect(container).not.toHaveTextContent("Claude");
  });

  it("shows the D9 warning and opens the child run address", () => {
    render(
      <WorkflowStepItem
        text="workflows/verify.ctrlyoke.yaml"
        index={0}
        status={STEP_STATUS.COMPLETED}
        stepType={STEP_TYPES.WORKFLOW}
        showFailureWarning
        childExecutionState="running"
        workflowRun={{
          workflowKey: "child-key" as never,
          runRef: "child-run" as never,
          child: [{ segment: "step-uuid", attempt: 1 }],
          workflowName: "Verification",
        }}
      />
    );

    expect(screen.getByRole("status")).toHaveTextContent("running");
    fireEvent.click(screen.getByRole("button", { name: "Open run →" }));
    // The link asks the host to open the child run's inline address.
    expect(postMessage).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.OPEN_INLINE_ADDRESS,
      child: expect.objectContaining({
        workflowKey: "child-key",
        runRef: "child-run",
        child: [{ segment: "step-uuid", attempt: 1 }],
      }),
    });
  });

  it("offers no link to a child run the host reported deleted", () => {
    vi.mocked(navigateToWorkflowAddress).mockClear();
    useUiStore.setState({
      unavailableRunKeys: {
        [workflowViewAddressKey({
          workflowKey: "child-key" as never,
          kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
          runRef: "child-run" as never,
        })]: true,
      },
    });
    try {
      render(
        <WorkflowStepItem
          text="workflows/verify.ctrlyoke.yaml"
          index={0}
          status={STEP_STATUS.COMPLETED}
          stepType={STEP_TYPES.WORKFLOW}
          workflowRun={{
            workflowKey: "child-key" as never,
            runRef: "child-run" as never,
          }}
        />
      );

      expect(
        screen.queryByRole("button", { name: "Open run →" })
      ).not.toBeInTheDocument();
      const deleted = screen.getByText(
        SUB_WORKFLOW_DASHBOARD_LABELS.runDeleted
      );
      expect(deleted).toHaveAttribute(
        "title",
        RUN_UNAVAILABLE_NOTICES.SUB_WORKFLOW_RUN
      );
      fireEvent.click(deleted);
      expect(navigateToWorkflowAddress).not.toHaveBeenCalled();
    } finally {
      useUiStore.setState({ unavailableRunKeys: {} });
    }
  });

  it("renders an inline lane with harness, worktree branch and merge warning", () => {
    render(
      <WorkflowStepItem
        text="Implement the palette."
        index={0}
        status={STEP_STATUS.COMPLETED}
        stepType={STEP_TYPES.WORKFLOW}
        workflowIsInline
        inlineWorkflowTitle="Implement the palette."
        harnessId="claude-cli"
        harnessLabel="Claude Code"
        modelLabel="sonnet"
        worktreeBadge={{ branchName: "ctrlyoke/palette" }}
        mergeWarning={{ label: "Merge conflict", reason: "Conflicts: a.ts" }}
      />
    );

    // The unnamed lane is titled by its prompt, with no duplicate subtitle.
    expect(screen.getAllByText("Implement the palette.")).toHaveLength(1);
    expect(screen.getByText("Claude Code")).toBeInTheDocument();
    expect(screen.getByText("ctrlyoke/palette")).toBeInTheDocument();
    expect(screen.getByText("Merge conflict")).toHaveAttribute(
      "title",
      "Conflicts: a.ts"
    );
  });
});
