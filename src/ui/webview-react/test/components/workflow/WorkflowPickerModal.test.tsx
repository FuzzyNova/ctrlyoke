import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  WORKFLOW_PICKER_TEXT,
  WorkflowPickerModal,
} from "@components/workflow/WorkflowPickerModal";
import { useUiStore, type RecentWorkflow } from "@store/uiStore";
import {
  EXECUTION_STATES,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "@root/types/DashboardConstants";

function recent(
  workflowKey: string,
  workflowName: string,
  extra: Partial<RecentWorkflow> = {}
): RecentWorkflow {
  return {
    address: {
      workflowKey: workflowKey as never,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
    },
    workflowName,
    executionState: EXECUTION_STATES.COMPLETED,
    isFavorite: false,
    ...extra,
  };
}

const workflows = [
  recent("open", "Open flow", { lastModifiedAt: 300 }),
  recent("bug-triage", "Bug triage", { lastModifiedAt: 200, totalSteps: 2 }),
  recent("release", "Release checklist", { lastModifiedAt: 100 }),
  recent("starred", "Starred flow", { lastModifiedAt: 50, isFavorite: true }),
];

function renderPicker(
  props: Partial<React.ComponentProps<typeof WorkflowPickerModal>> = {}
) {
  const onPick = vi.fn();
  const onBrowseFile = vi.fn();
  render(
    <WorkflowPickerModal
      title="Choose a Workflow"
      excludeWorkflowKey={"open" as never}
      onPick={onPick}
      onClose={vi.fn()}
      browseFileLabel="Browse for a file…"
      onBrowseFile={onBrowseFile}
      {...props}
    />
  );
  return { onPick, onBrowseFile };
}

function rowNames(): (string | null | undefined)[] {
  return screen
    .getAllByRole("listitem")
    .map((row) => row.querySelector(".workflow-menu-item-name")?.textContent);
}

describe("WorkflowPickerModal", () => {
  beforeEach(() => {
    useUiStore.getState().resetUi();
    useUiStore.setState({
      recentWorkflows: workflows,
      recentWorkflowsLoaded: true,
    });
  });
  afterEach(() => cleanup());

  it("lists every workflow but the one being added to, favorites first", () => {
    renderPicker();
    expect(rowNames()).toEqual([
      "Starred flow",
      "Bug triage",
      "Release checklist",
    ]);
  });

  it("shows the switcher's row details", () => {
    renderPicker();
    expect(screen.getByText("2 steps")).toBeInTheDocument();
  });

  it("focuses the search field and narrows the list as you type", () => {
    renderPicker();
    const search = screen.getByRole("searchbox", { name: "Search workflows" });
    expect(search).toHaveFocus();
    fireEvent.change(search, { target: { value: "release" } });
    expect(rowNames()).toEqual(["Release checklist"]);
    fireEvent.change(search, { target: { value: "nothing like this" } });
    expect(screen.getByText(WORKFLOW_PICKER_TEXT.noMatch)).toBeInTheDocument();
  });

  it("filters to favorites only", () => {
    renderPicker();
    fireEvent.click(screen.getByRole("button", { name: "Filter workflows" }));
    expect(
      screen.queryByRole("button", { name: "Clear workflow filters" })
    ).not.toBeInTheDocument();
    const favorites = screen.getByRole("button", { name: "Favorites only" });
    expect(favorites).not.toHaveClass("cy-filter-pill-active");

    fireEvent.click(favorites);
    expect(rowNames()).toEqual(["Starred flow"]);
    expect(favorites).toHaveAttribute("aria-pressed", "true");
    expect(favorites).toHaveClass("cy-filter-pill-active");

    fireEvent.click(
      screen.getByRole("button", { name: "Clear workflow filters" })
    );
    expect(rowNames()).toContain("Bug triage");
    expect(favorites).not.toHaveClass("cy-filter-pill-active");
  });

  it("picks the clicked workflow", () => {
    const { onPick } = renderPicker();
    fireEvent.click(screen.getByText("Bug triage"));
    expect(onPick).toHaveBeenCalledWith(
      expect.objectContaining({ workflowName: "Bug triage" })
    );
  });

  it("refuses a pick while picking is disabled", () => {
    const { onPick } = renderPicker({ pickDisabled: true });
    fireEvent.click(screen.getByText("Bug triage"));
    expect(onPick).not.toHaveBeenCalled();
  });

  it("offers a file instead through its footer button", () => {
    const { onBrowseFile } = renderPicker();
    fireEvent.click(screen.getByRole("button", { name: /Browse for a file/ }));
    expect(onBrowseFile).toHaveBeenCalled();
  });

  it("says so while workflows are loading and when there are none", () => {
    useUiStore.setState({ recentWorkflows: [], recentWorkflowsLoaded: false });
    renderPicker();
    expect(screen.getByRole("status")).toHaveTextContent(
      WORKFLOW_PICKER_TEXT.loading
    );
    cleanup();

    useUiStore.setState({
      recentWorkflows: [workflows[0]],
      recentWorkflowsLoaded: true,
    });
    renderPicker();
    expect(screen.getByText(WORKFLOW_PICKER_TEXT.empty)).toBeInTheDocument();
  });
});
