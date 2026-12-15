import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkflowDropdownHeader } from "@components/workflow/WorkflowDropdownHeader";

function renderHeader(compact: boolean) {
  return render(
    <WorkflowDropdownHeader
      icon="codicon-checklist"
      title="Workflows"
      compact={compact}
      searchValue=""
      onSearchChange={vi.fn()}
      showSearch
    />
  );
}

describe("WorkflowDropdownHeader", () => {
  afterEach(cleanup);

  it("shows its icon and title at full width", () => {
    const { container } = renderHeader(false);
    expect(screen.getByText("Workflows")).not.toHaveClass("sr-only");
    expect(container.querySelector(".codicon-checklist")).not.toBeNull();
  });

  it("gives the title's room to the search field when compact", () => {
    const { container } = renderHeader(true);
    // Still named for screen readers, but takes no visible space.
    expect(screen.getByText("Workflows")).toHaveClass("sr-only");
    expect(container.querySelector(".codicon-checklist")).toBeNull();
    expect(
      screen.getByRole("searchbox", { name: "Search workflows" })
    ).toBeInTheDocument();
  });
});
