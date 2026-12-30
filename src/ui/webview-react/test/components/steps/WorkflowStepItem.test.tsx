import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { WorkflowStepItem } from "@components/steps/WorkflowStepItem";
import { STEP_STATUS, type CliOutput } from "@/types/messages";
import { CTRLYOKE_SETTINGS_DEFAULTS } from "@root/types/CtrlYokeSettings";
import { useSettingsStore } from "@store/settingsStore";
import { STEP_TYPES } from "@root/types/DashboardConstants";

const { postMessage } = vi.hoisted(() => ({ postMessage: vi.fn() }));
vi.mock("@hooks/useVsCodeApi", () => ({
  getVsCodeApi: () => ({ postMessage }),
}));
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

  it("describes output navigation when selection is unavailable", () => {
    const { container } = render(
      <WorkflowStepItem
        text="Review the changes"
        index={0}
        status={STEP_STATUS.COMPLETED}
        allowSelection={false}
        onContextMenu={() => {}}
      />
    );

    expect(container.firstElementChild).toHaveAttribute(
      "title",
      expect.stringContaining("Click to show its output")
    );
    expect(container.firstElementChild).not.toHaveAttribute(
      "title",
      expect.stringContaining("Click to edit")
    );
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
  it("shows the referenced path under the title without harness stats", () => {
    const { container } = render(
      <WorkflowStepItem
        text="workflows/verify.ctrlyoke.yaml"
        index={0}
        status={STEP_STATUS.COMPLETED}
        stepType={STEP_TYPES.WORKFLOW}
        workflowTitle="Workflow"
        workflowSubtitle={{
          text: "workflows/verify.ctrlyoke.yaml",
          monospace: true,
        }}
      />
    );

    expect(screen.getByTestId("workflow-step-title-row")).toHaveTextContent(
      "Workflow"
    );
    expect(screen.getByTestId("workflow-step-subtitle")).toHaveTextContent(
      "workflows/verify.ctrlyoke.yaml"
    );
    expect(container).not.toHaveTextContent("tks");
    expect(container).not.toHaveTextContent("Claude");
  });

  it("shows the D9 warning and the child state, with the step's runs one click away", () => {
    render(
      <WorkflowStepItem
        text="workflows/verify.ctrlyoke.yaml"
        index={0}
        status={STEP_STATUS.COMPLETED}
        stepType={STEP_TYPES.WORKFLOW}
        showFailureWarning
        childExecutionState="running"
        childRunsMenu={{
          parent: {
            workflowKey: "child-key" as never,
            runRef: "child-run" as never,
          },
          stepKey: "step-uuid",
          thisRunCount: 2,
          stepName: "Verification",
        }}
      />
    );

    expect(screen.getByRole("status")).toHaveTextContent("running");
    expect(
      screen.getByRole("button", { name: "Runs (2): Verification" })
    ).toBeInTheDocument();
  });

  it("renders an inline lane with harness, worktree branch and merge warning", () => {
    render(
      <WorkflowStepItem
        text="Implement the palette."
        index={0}
        status={STEP_STATUS.COMPLETED}
        stepType={STEP_TYPES.WORKFLOW}
        workflowTitle="Implement the palette."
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
    // Badges sit in the chip footer, never in the title row.
    const titleRow = screen.getByTestId("workflow-step-title-row");
    const chips = screen.getByTestId("workflow-step-chips");
    expect(within(chips).getByText("ctrlyoke/palette")).toBeInTheDocument();
    expect(within(chips).getByText("Merge conflict")).toHaveAttribute(
      "title",
      "Conflicts: a.ts"
    );
    expect(within(titleRow).queryByText("Merge conflict")).toBeNull();
    expect(
      within(titleRow).queryByTestId("workflow-step-worktree-badge")
    ).toBeNull();
  });

  it("shows the latest child attempt's steps, duration, tokens and cost", () => {
    render(
      <WorkflowStepItem
        text="Lane"
        index={0}
        status={STEP_STATUS.RUNNING}
        stepType={STEP_TYPES.WORKFLOW}
        workflowTitle="Lane"
        childRunStats={{
          steps: "2 / 5 steps",
          duration: "3:40",
          tokens: "88.2k",
          cost: "≈$1.20",
        }}
        overrides={[{ label: "on fail: continue" }]}
      />
    );

    expect(screen.getByText("2 / 5 steps").parentElement).toHaveTextContent(
      "2 / 5 steps·3:40·88.2k tks·≈$1.20"
    );
    expect(
      within(screen.getByTestId("workflow-step-chips")).getByText(
        "on fail: continue"
      )
    ).toBeInTheDocument();
  });
});

describe("WorkflowStepItem workflow-step drill-in", () => {
  const RUN_TARGET = {
    kind: "run" as const,
    attempt: 2,
    address: {
      workflowKey: "wf",
      runRef: "run-root",
      child: [{ segment: "s1", attempt: 2 }],
    } as never,
  };

  function renderWorkflowStep(onClick = vi.fn()) {
    render(
      <WorkflowStepItem
        text="Inline workflow: 1 step"
        index={1}
        status={STEP_STATUS.COMPLETED}
        stepType={STEP_TYPES.WORKFLOW}
        openTarget={RUN_TARGET}
        onClick={onClick}
      />
    );
    return onClick;
  }

  beforeEach(() => postMessage.mockClear());

  it("opens the target from the chevron without selecting the step", () => {
    const onClick = renderWorkflowStep();
    const chevron = screen.getByRole("button", { name: "Open child run" });
    expect(chevron.getAttribute("title")).toContain("Attempt 2");

    fireEvent.click(chevron);

    expect(onClick).not.toHaveBeenCalled();
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: "openInlineAddress" })
    );
  });

  it("opens the target with Alt+Enter on the focused row, and still selects on Enter", () => {
    const onClick = renderWorkflowStep();
    const row = screen.getByRole("button", { name: "Step 2" });

    fireEvent.keyDown(row, { key: "Enter", code: "Enter", altKey: true });
    expect(postMessage).toHaveBeenCalledTimes(1);
    expect(onClick).not.toHaveBeenCalled();

    fireEvent.keyDown(row, { key: "Enter", code: "Enter" });
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(postMessage).toHaveBeenCalledTimes(1);
  });

  it("draws no chevron on a prompt step", () => {
    render(
      <WorkflowStepItem
        text="Prompt"
        index={0}
        status={STEP_STATUS.PENDING}
        openTarget={RUN_TARGET}
      />
    );
    expect(screen.queryByTestId("sub-workflow-open-button")).toBeNull();
  });
});

describe("WorkflowStepItem with an attempts list", () => {
  it.each([
    [false, "Step duration"],
    [true, "Latest attempt duration"],
  ])("with a list %s, titles the duration %s", (hasAttemptList, title) => {
    render(
      <WorkflowStepItem
        text="Prompt"
        index={0}
        status={STEP_STATUS.COMPLETED}
        details={{ duration: 31 }}
        hasAttemptList={hasAttemptList}
      />
    );

    expect(screen.getByTitle(title)).toBeInTheDocument();
  });
});
