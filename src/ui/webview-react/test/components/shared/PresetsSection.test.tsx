import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PresetsSection } from "@components/shared/PresetsSection";

afterEach(cleanup);

function renderSection(
  props: Partial<React.ComponentProps<typeof PresetsSection>> = {}
) {
  return render(
    <PresetsSection
      id="section"
      title="Worktree presets (2)"
      expanded={false}
      onToggle={() => undefined}
      unusedNames={["stale"]}
      onRemoveUnused={() => undefined}
      libraryButton={<button type="button">Library</button>}
      {...props}
    >
      <p>Body</p>
    </PresetsSection>
  );
}

describe("PresetsSection", () => {
  it("collapsed, shows only a warning icon after the title", () => {
    renderSection();
    const toggle = screen.getByRole("button", { name: /^Worktree presets/ });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(
      screen.getByRole("img", { name: "1 warning" }).closest("button")
    ).toBe(toggle);
    expect(screen.queryByTestId("unused-presets-warning-count")).toBeNull();
    expect(screen.queryByRole("button", { name: "Remove unused" })).toBeNull();
    expect(screen.queryByText("Body")).toBeNull();
  });

  it("expanded, puts the count and Remove unused on a row above the body", () => {
    const onRemoveUnused = vi.fn();
    renderSection({ expanded: true, onRemoveUnused });
    expect(screen.queryByRole("img", { name: "1 warning" })).toBeNull();
    const count = screen.getByTestId("unused-presets-warning-count");
    expect(count).toHaveTextContent("1 warning");
    // The row sits inside the body, not in the title row with the toggle.
    expect(count.closest("#section")).toBeNull();
    expect(
      count.compareDocumentPosition(screen.getByText("Body")) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Remove unused" }));
    expect(onRemoveUnused).toHaveBeenCalledWith(["stale"]);
  });

  it("shows no warning at all without onRemoveUnused", () => {
    const { rerender } = renderSection({ onRemoveUnused: undefined });
    expect(screen.queryByRole("img", { name: "1 warning" })).toBeNull();
    rerender(
      <PresetsSection
        id="section"
        title="Worktree presets (2)"
        expanded
        onToggle={() => undefined}
        unusedNames={["stale"]}
        libraryButton={null}
      >
        <p>Body</p>
      </PresetsSection>
    );
    expect(screen.queryByTestId("unused-presets-warning-count")).toBeNull();
  });

  it("toggles from the title", () => {
    const onToggle = vi.fn();
    renderSection({ onToggle });
    fireEvent.click(screen.getByRole("button", { name: /^Worktree presets/ }));
    expect(onToggle).toHaveBeenCalledOnce();
  });
});
