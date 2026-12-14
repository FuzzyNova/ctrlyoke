import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import {
  OutputSectionHeader,
  type OutputSectionHeaderProps,
} from "@components/layout/output-section/OutputSectionHeader";
import { ContextMenu } from "@components/shared/ContextMenu";

function renderHeader(overrides: Partial<OutputSectionHeaderProps> = {}) {
  const noop = vi.fn();
  const props: OutputSectionHeaderProps = {
    activeOutputTab: "terminal",
    activeTerminalSession: null,
    anyDiffCollapsed: false,
    hasOutput: false,
    hiddenOutputCount: 0,
    activeFilterCount: 0,
    onlyStepsFiltered: false,
    isFilterDrawerOpen: false,
    isFindOpen: false,
    isExecutionActive: true,
    isFocusMode: false,
    isHeaderNarrow: false,
    isHeaderVeryNarrow: false,
    isTerminalCompact: false,
    refCallback: noop,
    showTerminalTab: true,
    terminalCanCloseActiveSession: false,
    terminalExecutionRunLabel: null,
    terminalFontSize: 14,
    terminalSessionActive: true,
    useCompactLabels: false,
    workflowChangeSummary: {
      total: 0,
      undoable: 0,
      undone: 0,
      blocked: 0,
      label: "View 0 changes",
      compactLabel: "View 0",
      title: "0 files changed",
    },
    onCollapseAllDiffs: noop,
    onExpandAllDiffs: noop,
    onExport: noop,
    onReadLastResponse: noop,
    onToggleFind: noop,
    onClearOutputFilters: noop,
    onToggleFilterDrawer: noop,
    onNewTerminal: noop,
    onOutputFontSizeChange: noop,
    onSelectOutputTab: noop,
    onSelectTerminalTab: noop,
    onTerminalFontSizeChange: noop,
    onTerminalSessionClose: noop,
    onToggleCollapse: noop,
    onToggleFocusMode: noop,
    onWorkflowView: noop,
    outputFontSize: 14,
    ...overrides,
  };
  const view = render(<OutputSectionHeader {...props} />);
  return {
    ...view,
    rerenderHeader: (nextOverrides: Partial<OutputSectionHeaderProps>) =>
      view.rerender(<OutputSectionHeader {...props} {...nextOverrides} />),
  };
}

describe("OutputSectionHeader terminal execution identity", () => {
  it("activates the collapse control from Space", async () => {
    const user = userEvent.setup();
    const onToggleCollapse = vi.fn();
    renderHeader({ onToggleCollapse });

    const collapseButton = screen.getByRole("button", {
      name: "Collapse output",
    });
    collapseButton.focus();
    await user.keyboard(" ");

    expect(onToggleCollapse).toHaveBeenCalledOnce();
  });

  it("shows the live run identity in the terminal tab", () => {
    renderHeader({ terminalExecutionRunLabel: "Live Run 1042" });

    expect(
      screen.getByRole("tab", {
        name: "Terminal · Live Run 1042",
      })
    ).toHaveTextContent("Terminal· Live Run 1042");
  });

  it("keeps the execution identity accessible in narrow headers", () => {
    renderHeader({
      isHeaderNarrow: true,
      terminalExecutionRunLabel: "Live Run 1042",
    });

    expect(
      screen.getByRole("tab", {
        name: "Terminal · Live Run 1042",
      })
    ).toHaveAttribute("title", "Terminal · Live Run 1042");
  });

  it("keeps the ordinary terminal label when viewed and executing runs match", () => {
    renderHeader();

    expect(screen.getByRole("tab", { name: "Terminal" })).not.toHaveAttribute(
      "title"
    );
  });
});

describe("OutputSectionHeader tab icons", () => {
  it("keeps the output tab named when its text is hidden", () => {
    renderHeader({ isHeaderNarrow: true });

    expect(screen.getByRole("tab", { name: "Output" })).toBeInTheDocument();
  });

  it("exposes output tab selection through aria-selected", () => {
    renderHeader({ activeOutputTab: "output" });

    expect(screen.getByRole("tab", { name: "Output" })).toHaveAttribute(
      "aria-selected",
      "true"
    );
    expect(screen.getByRole("tab", { name: "Terminal" })).toHaveAttribute(
      "aria-selected",
      "false"
    );
  });

  it("uses large icons in narrow headers and small icons otherwise", () => {
    const narrowHeader = renderHeader({ isHeaderNarrow: true });

    expect(narrowHeader.container.querySelector(".codicon-output")).toHaveClass(
      "codicon-lg"
    );
    expect(
      narrowHeader.container.querySelector(".codicon-terminal")
    ).toHaveClass("codicon-lg");

    narrowHeader.unmount();
    const wideHeader = renderHeader();

    expect(wideHeader.container.querySelector(".codicon-output")).toHaveClass(
      "codicon-sm"
    );
    expect(wideHeader.container.querySelector(".codicon-terminal")).toHaveClass(
      "codicon-sm"
    );
  });
});

describe("OutputSectionHeader font-size controls", () => {
  it("hides output font-size controls in very narrow headers", () => {
    renderHeader({
      activeOutputTab: "output",
      isHeaderVeryNarrow: true,
    });

    expect(
      screen.queryByRole("button", { name: "Decrease font size" })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Increase font size" })
    ).not.toBeInTheDocument();
  });

  it("hides terminal font-size controls in very narrow headers", () => {
    renderHeader({ isHeaderVeryNarrow: true });

    expect(
      screen.queryByRole("button", { name: "Decrease terminal font size" })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Increase terminal font size" })
    ).not.toBeInTheDocument();
  });
});

describe("OutputSectionHeader find action", () => {
  it("toggles a highlighted find action from the output tab only", () => {
    const onToggleFind = vi.fn();
    const { rerender } = renderHeader({
      activeOutputTab: "output",
      isFindOpen: true,
      onToggleFind,
    });

    const findButton = screen.getByRole("button", { name: "Find in output" });
    expect(findButton).toHaveAttribute("aria-pressed", "true");
    expect(findButton).toHaveClass("text-widget-highlight-fg");

    fireEvent.click(findButton);
    expect(onToggleFind).toHaveBeenCalledOnce();

    rerender(
      <OutputSectionHeader
        activeOutputTab="terminal"
        activeTerminalSession={null}
        anyDiffCollapsed={false}
        hasOutput={false}
        hiddenOutputCount={0}
        activeFilterCount={0}
        onlyStepsFiltered={false}
        isFilterDrawerOpen={false}
        isFindOpen={false}
        isExecutionActive={true}
        isFocusMode={false}
        isHeaderNarrow={false}
        isHeaderVeryNarrow={false}
        isTerminalCompact={false}
        refCallback={vi.fn()}
        showTerminalTab
        terminalCanCloseActiveSession={false}
        terminalExecutionRunLabel={null}
        terminalFontSize={14}
        terminalSessionActive
        useCompactLabels={false}
        workflowChangeSummary={{
          total: 0,
          undoable: 0,
          undone: 0,
          blocked: 0,
          label: "View 0 changes",
          compactLabel: "View 0",
          title: "0 files changed",
        }}
        onCollapseAllDiffs={vi.fn()}
        onExpandAllDiffs={vi.fn()}
        onExport={vi.fn()}
        onReadLastResponse={vi.fn()}
        onToggleFind={onToggleFind}
        onClearOutputFilters={vi.fn()}
        onToggleFilterDrawer={vi.fn()}
        onNewTerminal={vi.fn()}
        onOutputFontSizeChange={vi.fn()}
        onSelectOutputTab={vi.fn()}
        onSelectTerminalTab={vi.fn()}
        onTerminalFontSizeChange={vi.fn()}
        onTerminalSessionClose={vi.fn()}
        onToggleCollapse={vi.fn()}
        onToggleFocusMode={vi.fn()}
        onWorkflowView={vi.fn()}
        outputFontSize={14}
      />
    );

    expect(
      screen.queryByRole("button", { name: "Find in output" })
    ).not.toBeInTheDocument();
  });
});

describe("OutputSectionHeader hidden output action", () => {
  it("shows the hidden-step escape hatch in a narrow output header", () => {
    const onClearOutputFilters = vi.fn();
    renderHeader({
      activeOutputTab: "output",
      hiddenOutputCount: 2,
      activeFilterCount: 1,
      onlyStepsFiltered: true,
      isHeaderNarrow: true,
      isHeaderVeryNarrow: true,
      onClearOutputFilters,
    });

    const button = screen.getByRole("button", {
      name: "Show all output steps (2 hidden)",
    });
    expect(button).toHaveTextContent("2 hidden · Show all");

    fireEvent.click(button);
    expect(onClearOutputFilters).toHaveBeenCalledOnce();
  });
});

describe("OutputSectionHeader filter controls", () => {
  it("shows the Filter button with a badge and aria-pressed", () => {
    const onToggleFilterDrawer = vi.fn();
    renderHeader({
      activeOutputTab: "output",
      activeFilterCount: 2,
      isFilterDrawerOpen: true,
      onToggleFilterDrawer,
    });

    const button = screen.getByRole("button", {
      name: "Filter output (2 active)",
    });
    expect(button).toHaveAttribute("aria-pressed", "true");
    expect(button).toHaveTextContent("2");
    fireEvent.click(button);
    expect(onToggleFilterDrawer).toHaveBeenCalledOnce();
  });

  it("shows no badge and is not pressed with no filter active", () => {
    renderHeader({ activeOutputTab: "output" });

    const button = screen.getByRole("button", { name: "Filter output" });
    expect(button).toHaveAttribute("aria-pressed", "false");
    expect(button).toHaveTextContent("");
  });

  it("shows the badge for the kind setting alone on a fresh run", () => {
    renderHeader({
      activeOutputTab: "output",
      activeFilterCount: 1,
      onlyStepsFiltered: false,
    });

    expect(
      screen.getByRole("button", { name: "Filter output (1 active)" })
    ).toHaveTextContent("1");
    expect(screen.getByText("Filtered · Clear")).toBeInTheDocument();
  });

  it("keeps the step pill text when only steps are filtered", () => {
    renderHeader({
      activeOutputTab: "output",
      hiddenOutputCount: 3,
      activeFilterCount: 1,
      onlyStepsFiltered: true,
    });

    expect(screen.getByText("3 hidden · Show all")).toBeInTheDocument();
    expect(screen.queryByText("Filtered · Clear")).not.toBeInTheDocument();
  });

  it("uses Filtered · Clear once another dimension is active, and clears", () => {
    const onClearOutputFilters = vi.fn();
    renderHeader({
      activeOutputTab: "output",
      hiddenOutputCount: 3,
      activeFilterCount: 2,
      onlyStepsFiltered: false,
      onClearOutputFilters,
    });

    expect(screen.queryByText(/hidden · Show all/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByText("Filtered · Clear"));
    expect(onClearOutputFilters).toHaveBeenCalledOnce();
  });

  it("shows no pill when nothing is filtered", () => {
    renderHeader({ activeOutputTab: "output" });
    expect(screen.queryByText("Filtered · Clear")).not.toBeInTheDocument();
  });
});

describe("OutputSectionHeader workflow changes action", () => {
  const summary = {
    total: 7,
    undoable: 5,
    undone: 0,
    blocked: 2,
    label: "View 7 changes",
    compactLabel: "View 7",
    title: "7 files changed",
  } as const;

  it("uses the neutral summary label and tooltip", () => {
    const onWorkflowView = vi.fn();
    renderHeader({
      activeOutputTab: "output",
      workflowChangeSummary: summary,
      onWorkflowView,
    });

    const button = screen.getByRole("button", { name: "View 7 changes" });
    expect(button).toHaveTextContent("View 7 changes");
    expect(button).toHaveAttribute("title", "7 files changed");
    expect(button.querySelector(".codicon-diff")).toBeInTheDocument();
    fireEvent.click(button);
    expect(onWorkflowView).toHaveBeenCalledOnce();
  });

  it("keeps the total stable while the undone count changes", () => {
    const { rerender } = renderHeader({
      activeOutputTab: "output",
      workflowChangeSummary: {
        ...summary,
        undone: 3,
        undoable: 2,
        label: "View 7 changes (3 undone)",
        title: "7 files changed · 3 undone, can be redone",
      },
    });
    expect(
      screen.getByRole("button", { name: "View 7 changes (3 undone)" })
    ).toHaveTextContent("View 7 changes (3 undone)");

    rerender(
      <OutputSectionHeader
        activeOutputTab="output"
        activeTerminalSession={null}
        anyDiffCollapsed={false}
        hasOutput={false}
        hiddenOutputCount={0}
        activeFilterCount={0}
        onlyStepsFiltered={false}
        isFilterDrawerOpen={false}
        isFindOpen={false}
        isExecutionActive={true}
        isFocusMode={false}
        isHeaderNarrow
        isHeaderVeryNarrow={false}
        isTerminalCompact={false}
        refCallback={vi.fn()}
        showTerminalTab
        terminalCanCloseActiveSession={false}
        terminalExecutionRunLabel={null}
        terminalFontSize={14}
        terminalSessionActive
        useCompactLabels
        workflowChangeSummary={{
          ...summary,
          undone: 7,
          undoable: 0,
          blocked: 0,
          label: "View 7 changes (all undone)",
          compactLabel: "View 7",
          title: "7 files changed · 7 undone, can be redone",
        }}
        onCollapseAllDiffs={vi.fn()}
        onExpandAllDiffs={vi.fn()}
        onExport={vi.fn()}
        onReadLastResponse={vi.fn()}
        onToggleFind={vi.fn()}
        onClearOutputFilters={vi.fn()}
        onToggleFilterDrawer={vi.fn()}
        onNewTerminal={vi.fn()}
        onOutputFontSizeChange={vi.fn()}
        onSelectOutputTab={vi.fn()}
        onSelectTerminalTab={vi.fn()}
        onTerminalFontSizeChange={vi.fn()}
        onTerminalSessionClose={vi.fn()}
        onToggleCollapse={vi.fn()}
        onToggleFocusMode={vi.fn()}
        onWorkflowView={vi.fn()}
        outputFontSize={14}
      />
    );

    expect(
      screen.getByRole("button", { name: "View 7 changes (all undone)" })
    ).toHaveTextContent("View 7");
  });
});

describe("OutputSectionHeader focus mode action", () => {
  it("highlights the focus mode toggle while active", () => {
    renderHeader({ isFocusMode: true });

    const focusButton = screen.getByRole("button", {
      name: "Exit focus mode",
    });

    expect(focusButton).toHaveClass("text-widget-highlight-fg");
    expect(focusButton).toHaveAttribute("aria-pressed", "true");
  });

  it("routes focus mode toggle clicks to the callback", () => {
    const onToggleFocusMode = vi.fn();
    renderHeader({ onToggleFocusMode });

    const focusButton = screen.getByRole("button", { name: "Focus mode" });
    expect(focusButton).toHaveAttribute("title", "Focus mode (Esc to exit)");
    fireEvent.click(focusButton);

    expect(onToggleFocusMode).toHaveBeenCalledOnce();
  });
});

describe("OutputSectionHeader very narrow overflow menu", () => {
  it("keeps Find and Export in the row at the narrow tier", () => {
    renderHeader({
      activeOutputTab: "output",
      hasOutput: true,
      isHeaderNarrow: true,
    });

    expect(
      screen.getByRole("button", { name: "Find in output" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Export output to markdown" })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "More output actions" })
    ).not.toBeInTheDocument();
  });

  it("folds Find and Export into a menu while diffs and focus mode stay visible", async () => {
    const user = userEvent.setup();
    const onToggleFind = vi.fn();
    const onExport = vi.fn();
    renderHeader({
      activeOutputTab: "output",
      hasOutput: true,
      isHeaderNarrow: true,
      isHeaderVeryNarrow: true,
      onToggleFind,
      onExport,
    });

    expect(
      screen.queryByRole("button", { name: "Find in output" })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Export output to markdown" })
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Collapse all diffs" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Focus mode" })
    ).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: "More output actions" })
    );
    await user.click(screen.getByRole("menuitem", { name: /Find in output/ }));
    expect(onToggleFind).toHaveBeenCalledOnce();

    await user.click(
      screen.getByRole("button", { name: "More output actions" })
    );
    await user.click(
      screen.getByRole("menuitem", { name: /Export output to markdown/ })
    );
    expect(onExport).toHaveBeenCalledOnce();
  });

  it("disables Export in the menu when there is no output", async () => {
    const user = userEvent.setup();
    renderHeader({
      activeOutputTab: "output",
      hasOutput: false,
      isHeaderNarrow: true,
      isHeaderVeryNarrow: true,
    });

    await user.click(
      screen.getByRole("button", { name: "More output actions" })
    );
    expect(
      screen.getByRole("menuitem", { name: /Export output to markdown/ })
    ).toBeDisabled();
  });

  it("enables Export when output arrives while the menu is open", async () => {
    const user = userEvent.setup();
    const view = renderHeader({
      activeOutputTab: "output",
      hasOutput: false,
      isHeaderNarrow: true,
      isHeaderVeryNarrow: true,
    });
    await user.click(
      screen.getByRole("button", { name: "More output actions" })
    );
    view.rerenderHeader({ hasOutput: true });
    expect(
      screen.getByRole("menuitem", { name: /Export output to markdown/ })
    ).toBeEnabled();
  });

  it("closes another ContextMenu when the overflow trigger is pressed", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(
      <ContextMenu x={0} y={0} label="Other" items={[]} onClose={onClose} />
    );
    renderHeader({
      activeOutputTab: "output",
      isHeaderNarrow: true,
      isHeaderVeryNarrow: true,
    });
    await user.click(
      screen.getByRole("button", { name: "More output actions" })
    );
    expect(onClose).toHaveBeenCalled();
  });

  it("closes the overflow menu when its trigger is tapped again", async () => {
    const user = userEvent.setup();
    renderHeader({
      activeOutputTab: "output",
      isHeaderNarrow: true,
      isHeaderVeryNarrow: true,
    });
    const trigger = screen.getByRole("button", { name: "More output actions" });
    await user.click(trigger);
    await user.click(trigger);
    expect(
      screen.queryByRole("menu", { name: "Output actions" })
    ).not.toBeInTheDocument();
  });

  it("shows no overflow menu on the terminal tab", () => {
    renderHeader({
      activeOutputTab: "terminal",
      isHeaderNarrow: true,
      isHeaderVeryNarrow: true,
    });
    expect(
      screen.queryByRole("button", { name: "More output actions" })
    ).not.toBeInTheDocument();
  });

  it("closes the overflow menu when switching to the terminal tab", async () => {
    const user = userEvent.setup();
    const view = renderHeader({
      activeOutputTab: "output",
      isHeaderNarrow: true,
      isHeaderVeryNarrow: true,
    });
    await user.click(
      screen.getByRole("button", { name: "More output actions" })
    );
    expect(
      screen.getByRole("menu", { name: "Output actions" })
    ).toBeInTheDocument();

    view.rerenderHeader({ activeOutputTab: "terminal" });

    expect(
      screen.queryByRole("menu", { name: "Output actions" })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "More output actions" })
    ).not.toBeInTheDocument();
  });
});

describe("OutputSectionHeader minimal overflow menu", () => {
  it("folds View changes and the diffs toggle in above a divider, keeping Focus mode", async () => {
    const user = userEvent.setup();
    const onWorkflowView = vi.fn();
    const onCollapseAllDiffs = vi.fn();
    renderHeader({
      activeOutputTab: "output",
      hasOutput: true,
      isHeaderNarrow: true,
      isHeaderVeryNarrow: true,
      isHeaderMinimal: true,
      onWorkflowView,
      onCollapseAllDiffs,
      workflowChangeSummary: {
        total: 4,
        undoable: 4,
        undone: 0,
        blocked: 0,
        label: "View 4 changes",
        compactLabel: "View 4",
        title: "4 files changed",
      },
    });

    expect(
      screen.queryByRole("button", { name: "View 4 changes" })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Collapse all diffs" })
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Focus mode" })
    ).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", { name: "More output actions" })
    );
    const rows = Array.from(
      screen
        .getByRole("menu")
        .querySelectorAll<HTMLElement>('[role="menuitem"], [role="separator"]')
    ).map((row) =>
      row.getAttribute("role") === "separator" ? "---" : row.textContent
    );
    expect(rows).toEqual([
      "View 4 changes",
      "Collapse all diffs",
      "---",
      "Filter output",
      "Find in output",
      "Export output to markdown",
    ]);

    await user.click(screen.getByRole("menuitem", { name: "View 4 changes" }));
    expect(onWorkflowView).toHaveBeenCalledOnce();

    await user.click(
      screen.getByRole("button", { name: "More output actions" })
    );
    await user.click(
      screen.getByRole("menuitem", { name: "Collapse all diffs" })
    );
    expect(onCollapseAllDiffs).toHaveBeenCalledOnce();
  });

  it("has no divider when nothing joins Find and Export", async () => {
    const user = userEvent.setup();
    renderHeader({
      activeOutputTab: "output",
      hasOutput: false,
      isHeaderNarrow: true,
      isHeaderMinimal: true,
    });

    await user.click(
      screen.getByRole("button", { name: "More output actions" })
    );
    expect(screen.queryByRole("separator")).not.toBeInTheDocument();
  });
});
