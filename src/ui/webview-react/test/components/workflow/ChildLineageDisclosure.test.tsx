/**
 * Tests for the nested child-lineage disclosure in the workflow dropdown (I13):
 * child lineages are hidden from the top level, listed live-first under their
 * parent, selectable like any row, and the most urgent descendant state bubbles
 * up as a badge on the parent.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { WorkflowSwitcher } from "@components/workflow/WorkflowSwitcher";
import { useWorkflowStore } from "@store/workflowStore";
import { useUiStore, type RecentWorkflow } from "@store/uiStore";
import { useSettingsStore } from "@store/settingsStore";
import { useTerminalStore } from "@store/terminalStore";
import { EXECUTION_STATES } from "@/types/messages";
import { WORKFLOW_VIEW_ADDRESS_KIND } from "@root/types/DashboardConstants";
import type { WorkflowKey } from "@root/types/CtrlYokeTypes";

const postMessageSpy = vi.fn();

function row(
  key: string,
  name: string,
  executionState: string,
  options: { parent?: string; stepLabel?: string; at?: number } = {}
): RecentWorkflow {
  return {
    address: {
      workflowKey: key as WorkflowKey,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
    },
    workflowName: name,
    executionState,
    lastModifiedAt: options.at ?? 1,
    ...(options.parent
      ? {
          parentLineage: {
            workflowKey: options.parent as WorkflowKey,
            stepKey: `${key}-step`,
            stepLabel: options.stepLabel ?? "Step 1",
          },
        }
      : {}),
  };
}

function seed(workflows: RecentWorkflow[]): void {
  act(() => {
    useUiStore.getState().setRecentWorkflows(workflows);
  });
}

async function openDropdown(user: ReturnType<typeof userEvent.setup>) {
  render(<WorkflowSwitcher />);
  await user.click(screen.getByRole("button", { name: /Show workflows/i }));
}

beforeEach(() => {
  useWorkflowStore.getState().resetWorkflow();
  useWorkflowStore.temporal.getState().clear();
  useUiStore.getState().resetUi();
  useUiStore.setState({
    loadedWorkflows: [],
    observedRunningWorkflowIds: new Set<string>(),
    activeWorkflowId: null,
    executionRunRef: null,
  });
  useSettingsStore.getState().resetSettings();
  useTerminalStore.setState({
    sessions: {},
    activeSessionIds: {},
    activeTerminalWorkflows: [],
  });
  (
    window.vscodeApi as unknown as { postMessage: ReturnType<typeof vi.fn> }
  ).postMessage = postMessageSpy;
  postMessageSpy.mockClear();
});

afterEach(() => cleanup());

describe("WorkflowSwitcher child lineage disclosure", () => {
  it("hides a child from the top level and lists it under its parent", async () => {
    const user = userEvent.setup();
    seed([
      row("parent", "Release", EXECUTION_STATES.COMPLETED),
      row("child", "Verify child", EXECUTION_STATES.COMPLETED, {
        parent: "parent",
      }),
    ]);
    await openDropdown(user);

    const recent = screen.getByRole("list", { name: "Recent workflows" });
    expect(
      within(recent).getByRole("listitem", { name: /^Release/ })
    ).toBeInTheDocument();
    expect(screen.queryByRole("listitem", { name: /Verify child/ })).toBeNull();

    const disclosure = screen.getByRole("button", {
      name: /1 sub-workflow of Release/,
    });
    expect(disclosure).toHaveAttribute("aria-expanded", "false");

    await user.click(disclosure);

    expect(disclosure).toHaveAttribute("aria-expanded", "true");
    const nested = screen.getByRole("list", {
      name: "Sub-workflows of Release",
    });
    expect(
      within(nested).getByRole("listitem", { name: /Verify child/ })
    ).toBeInTheDocument();
  });

  it("keeps a child whose parent link is absent at the top level", async () => {
    const user = userEvent.setup();
    seed([row("orphan", "Orphaned child", EXECUTION_STATES.COMPLETED)]);
    await openDropdown(user);

    expect(
      screen.getByRole("listitem", { name: /Orphaned child/ })
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /sub-workflow/ })).toBeNull();
  });

  it("lists live children first and selecting one navigates to that lineage", async () => {
    const user = userEvent.setup();
    seed([
      row("parent", "Release", EXECUTION_STATES.COMPLETED),
      row("done", "Finished child", EXECUTION_STATES.COMPLETED, {
        parent: "parent",
        at: 50,
      }),
      row("live", "Live child", EXECUTION_STATES.RUNNING, {
        parent: "parent",
        stepLabel: "Verify",
        at: 1,
      }),
    ]);
    await openDropdown(user);
    await user.click(
      screen.getByRole("button", { name: /2 sub-workflows of Release/ })
    );

    const nested = screen.getByRole("list", {
      name: "Sub-workflows of Release",
    });
    const items = within(nested).getAllByRole("listitem");
    expect(items[0]).toHaveAccessibleName(/Live child/);
    expect(items[0]).toHaveAccessibleName(/sub-workflow of Verify/);
    expect(items[1]).toHaveAccessibleName(/Finished child/);

    await user.click(
      within(items[0]).getByRole("button", { name: /Live child/ })
    );

    expect(useUiStore.getState().displayedViewAddress?.workflowKey).toBe(
      "live"
    );
  });

  it("bubbles the most urgent descendant state onto the parent, at any depth", async () => {
    const user = userEvent.setup();
    seed([
      row("parent", "Release", EXECUTION_STATES.COMPLETED),
      row("child", "Child", EXECUTION_STATES.RUNNING, { parent: "parent" }),
      row("grand", "Grandchild", EXECUTION_STATES.ERROR, { parent: "child" }),
    ]);
    await openDropdown(user);

    const disclosure = screen.getByRole("button", {
      name: /1 sub-workflow of Release, error: Grandchild/,
    });
    expect(within(disclosure).getByRole("status")).toHaveTextContent(
      /child error/i
    );
  });

  it("flags a child that is waiting on an interactive terminal", async () => {
    const user = userEvent.setup();
    seed([
      {
        ...row("parent", "Release", EXECUTION_STATES.COMPLETED),
      },
      {
        ...row("child", "Child", EXECUTION_STATES.RUNNING, {
          parent: "parent",
        }),
        address: {
          workflowKey: "child" as WorkflowKey,
          kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
          runRef: "run-1" as never,
        },
      },
    ]);
    act(() => {
      useTerminalStore.setState({
        activeTerminalWorkflows: [
          {
            workflowId: "w",
            workflowKey: "child" as WorkflowKey,
            runRef: "run-1" as never,
          },
        ],
      });
    });
    await openDropdown(user);

    expect(
      screen.getByRole("button", {
        name: /waiting on a terminal in Child/,
      })
    ).toBeInTheDocument();
  });

  it("shows no badge when every descendant is quiet", async () => {
    const user = userEvent.setup();
    seed([
      row("parent", "Release", EXECUTION_STATES.COMPLETED),
      row("child", "Child", EXECUTION_STATES.COMPLETED, { parent: "parent" }),
    ]);
    await openDropdown(user);

    const disclosure = screen.getByRole("button", {
      name: /1 sub-workflow of Release$/,
    });
    expect(within(disclosure).queryByRole("status")).toBeNull();
  });

  it("does not pin a running child as its own running row", async () => {
    const user = userEvent.setup();
    seed([
      row("parent", "Release", EXECUTION_STATES.COMPLETED),
      row("child", "Running child", EXECUTION_STATES.RUNNING, {
        parent: "parent",
      }),
    ]);
    act(() => {
      useUiStore.setState({
        loadedWorkflows: [
          {
            id: "wf-child",
            workflowKey: "child" as WorkflowKey,
            workflowName: "Running child",
            filePath: "/w/child.ctrlyoke.json",
            executionState: EXECUTION_STATES.RUNNING,
            currentStep: 0,
            totalSteps: 1,
          },
        ],
      });
    });
    await openDropdown(user);

    expect(
      screen.queryByRole("region", { name: "Running workflows" })
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: /running: Running child/ })
    ).toBeInTheDocument();
  });

  it("toggles with the keyboard and reaches nested rows by Tab", async () => {
    const user = userEvent.setup();
    seed([
      row("parent", "Release", EXECUTION_STATES.COMPLETED),
      row("child", "Child", EXECUTION_STATES.PAUSED, { parent: "parent" }),
    ]);
    await openDropdown(user);

    const disclosure = screen.getByRole("button", {
      name: /1 sub-workflow of Release/,
    });
    disclosure.focus();
    await user.keyboard("{Enter}");
    expect(disclosure).toHaveAttribute("aria-expanded", "true");

    await user.tab();
    const childButton = within(
      screen.getByRole("list", { name: "Sub-workflows of Release" })
    ).getByRole("button", { name: /Child/ });
    expect(childButton).toHaveFocus();

    disclosure.focus();
    await user.keyboard(" ");
    expect(disclosure).toHaveAttribute("aria-expanded", "false");
  });

  it("keeps the parent listed and opens its disclosure when a search matches a child", async () => {
    const user = userEvent.setup();
    seed([
      row("parent", "Release", EXECUTION_STATES.COMPLETED),
      row("child", "Needle child", EXECUTION_STATES.COMPLETED, {
        parent: "parent",
      }),
      row("other", "Unrelated", EXECUTION_STATES.COMPLETED),
    ]);
    await openDropdown(user);

    await user.type(screen.getByRole("searchbox"), "needle");

    expect(screen.queryByRole("listitem", { name: /Unrelated/ })).toBeNull();
    expect(
      screen.getByRole("button", { name: /1 sub-workflow of Release/ })
    ).toHaveAttribute("aria-expanded", "true");
    expect(
      screen.getByRole("listitem", { name: /Needle child/ })
    ).toBeInTheDocument();
  });
});
