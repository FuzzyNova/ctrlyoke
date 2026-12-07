import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { InlineWorkflowSummaryCard } from "@components/editor/InlineWorkflowSummaryCard";

describe("inline worktree preset summary", () => {
  it("renders the containing catalog's placement, branch, and missing warning", () => {
    const middle = {
      worktreePresets: {
        managed: { mode: "managed" as const },
        named: { mode: "named" as const, branch: "middle-branch" },
      },
    };
    const definition = (name: string) => ({
      steps: [],
      worktree: { use: name },
    });
    const view = render(
      <InlineWorkflowSummaryCard
        definition={definition("managed")}
        presets={middle.worktreePresets}
        onEdit={vi.fn()}
      />
    );
    expect(screen.getByText("Managed worktree")).toBeTruthy();
    view.rerender(
      <InlineWorkflowSummaryCard
        definition={definition("named")}
        presets={middle.worktreePresets}
        onEdit={vi.fn()}
      />
    );
    expect(screen.getByText("Named worktree: middle-branch")).toBeTruthy();
    view.rerender(
      <InlineWorkflowSummaryCard
        definition={definition("missing")}
        presets={middle.worktreePresets}
        onEdit={vi.fn()}
      />
    );
    expect(
      screen.getByText("Preset 'missing' isn't defined in this workflow.")
    ).toBeTruthy();
  });
});
