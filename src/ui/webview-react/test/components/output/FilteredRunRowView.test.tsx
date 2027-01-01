import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { FilteredRunRowView } from "@components/output/FilteredRunRowView";
import { OutputRow } from "@components/output/OutputRow";
import type { FilteredRunRow } from "@utils/outputRows";
import { FINAL_STEP_PHASES } from "@/types/messages";
import {
  HISTORY_EVENT_KINDS,
  OUTPUT_FILTERED_RUN_REASONS,
  OUTPUT_ROW_KINDS,
} from "@root/types/DashboardConstants";

function stub(overrides: Partial<FilteredRunRow> = {}): FilteredRunRow {
  return {
    key: "queue:0:run0:attempt0:event:1:filtered",
    rowKind: OUTPUT_ROW_KINDS.FILTERED_RUN,
    target: { kind: FINAL_STEP_PHASES.QUEUE, index: 0 },
    estimateSize: 28,
    reason: OUTPUT_FILTERED_RUN_REASONS.FILTER,
    hiddenCount: 12,
    kindCounts: {
      [HISTORY_EVENT_KINDS.TOOL]: 3,
      [HISTORY_EVENT_KINDS.BASH]: 5,
      [HISTORY_EVENT_KINDS.FILE_EDIT]: 4,
    },
    expanded: false,
    depth: 0,
    ...overrides,
  };
}

describe("FilteredRunRowView", () => {
  it("reads the hidden count and the kinds, most frequent first", () => {
    const { container } = render(<FilteredRunRowView row={stub()} />);
    expect(container.textContent).toBe("12 hidden·Bash 5·File Edit 4·Tool 3");
    expect(
      [...container.querySelectorAll("[data-filtered-run-kind]")].map((node) =>
        node.getAttribute("data-filtered-run-kind")
      )
    ).toEqual([
      HISTORY_EVENT_KINDS.BASH,
      HISTORY_EVENT_KINDS.FILE_EDIT,
      HISTORY_EVENT_KINDS.TOOL,
    ]);
    // One line at any width: there is no strip to move to a second one.
    const line = container.firstElementChild?.firstElementChild;
    expect(line).toHaveClass("h-[calc(4em/3+12px)]", "whitespace-nowrap");
    expect(line).not.toHaveClass("@max-[40em]:flex-col");
  });

  it("names the kind of a single hidden event and offers Show", () => {
    const onToggleExpanded = vi.fn();
    const row = stub({
      reason: OUTPUT_FILTERED_RUN_REASONS.EVENT,
      hiddenCount: 1,
      kindCounts: { [HISTORY_EVENT_KINDS.BASH]: 1 },
    });
    const { container } = render(
      <FilteredRunRowView row={row} onToggleExpanded={onToggleExpanded} />
    );
    expect(container.textContent).toBe("HiddenBasheventShow");
    const show = screen.getByRole("button", {
      name: "Show hidden Bash event",
    });
    expect(show).not.toHaveAttribute("aria-expanded");
    fireEvent.click(show);
    expect(onToggleExpanded).toHaveBeenCalledWith(row.key);
  });

  it("shows the strip in the hidden state on a subagent stub, with Show subagent", () => {
    const onSubagentHiddenChange = vi.fn();
    const row = stub({
      reason: OUTPUT_FILTERED_RUN_REASONS.SUBAGENT,
      depth: 1,
      subagent: { groupKey: '["spawn","a"]', label: "Alpha", ordinal: "3" },
    });
    const { container } = render(
      <FilteredRunRowView
        row={row}
        onToggleExpanded={vi.fn()}
        onSubagentHiddenChange={onSubagentHiddenChange}
      />
    );
    expect(container.textContent).toContain("Subagent: Alpha");
    expect(container.textContent).toContain("#3");
    expect(container.textContent).toContain("· hidden");
    expect(screen.getByText("12 events")).toBeInTheDocument();
    // One fixed-height line, or two in a narrow pane (filteredRunRowHeight).
    expect(container.firstElementChild).toHaveClass("@container");
    expect(container.firstElementChild?.firstElementChild).toHaveClass(
      "h-[calc(4em/3+12px)]",
      "@max-[40em]:h-[calc(8em/3+18px)]",
      "@max-[40em]:flex-col",
      "whitespace-nowrap"
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Show subagent Alpha" })
    );
    expect(onSubagentHiddenChange).toHaveBeenCalledWith(
      ['["spawn","a"]'],
      false,
      row.key
    );
  });

  it("labels a single-group filter stub with the subagent strip and a Hide toggle", () => {
    const onSubagentHiddenChange = vi.fn();
    const row = stub({
      subagent: { groupKey: '["spawn","a"]', label: "Alpha", ordinal: "3.1" },
    });
    const { container } = render(
      <FilteredRunRowView
        row={row}
        onSubagentHiddenChange={onSubagentHiddenChange}
      />
    );
    expect(container.textContent).toContain("Subagent: Alpha");
    expect(container.textContent).toContain("#3.1");
    expect(container.textContent).toContain("12 hidden");
    expect(container.textContent).not.toContain("· hidden");
    fireEvent.click(
      screen.getByRole("button", { name: "Hide output of subagent Alpha" })
    );
    expect(onSubagentHiddenChange).toHaveBeenCalledWith(
      ['["spawn","a"]'],
      true,
      row.key
    );
  });

  it("omits the strip buttons in a sticky copy", () => {
    render(
      <FilteredRunRowView
        row={stub({
          reason: OUTPUT_FILTERED_RUN_REASONS.SUBAGENT,
          subagent: { groupKey: "k", label: "Alpha", ordinal: "1" },
        })}
        onSubagentHiddenChange={vi.fn()}
        onToggleExpanded={vi.fn()}
        isStickyCopy
      />
    );
    expect(screen.getByText(/Subagent: Alpha/)).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("toggles expansion by row key, and reads as shown once expanded", () => {
    const onToggleExpanded = vi.fn();
    const row = stub();
    const { rerender } = render(
      <FilteredRunRowView row={row} onToggleExpanded={onToggleExpanded} />
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Show 12 hidden events" })
    );
    expect(onToggleExpanded).toHaveBeenCalledWith(row.key);

    rerender(
      <FilteredRunRowView
        row={stub({ expanded: true })}
        onToggleExpanded={onToggleExpanded}
      />
    );
    expect(screen.getByText("12 hidden events shown")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Hide 12 hidden events" })
    ).toHaveAttribute("aria-expanded", "true");
  });

  it("omits the button without a handler or in a sticky copy", () => {
    const { rerender } = render(<FilteredRunRowView row={stub()} />);
    expect(screen.queryByRole("button")).toBeNull();
    rerender(
      <FilteredRunRowView
        row={stub()}
        onToggleExpanded={vi.fn()}
        isStickyCopy
      />
    );
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("renders through OutputRow with the threaded toggle", () => {
    const onFilteredRunToggle = vi.fn();
    const row = stub({
      hiddenCount: 1,
      kindCounts: { [HISTORY_EVENT_KINDS.BASH]: 1 },
    });
    render(
      <OutputRow
        row={row}
        isExecutionActive={false}
        onFilteredRunToggle={onFilteredRunToggle}
      />
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Show 1 hidden event" })
    );
    expect(onFilteredRunToggle).toHaveBeenCalledWith(row.key);
  });
});
