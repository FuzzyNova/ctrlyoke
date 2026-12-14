import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { OutputFindBar } from "@components/output";
import { FIND_BAR_DRAWER_PLACEMENTS } from "@components/output/OutputFindBar";
import type { OutputFindState } from "@hooks/useOutputFind";
import { useElementNarrow } from "@hooks/useElementNarrow";

vi.mock("@hooks/useElementNarrow", () => ({
  useElementNarrow: vi.fn(() => [vi.fn(), false] as const),
}));

function createState(
  overrides: Partial<OutputFindState> = {}
): OutputFindState {
  return {
    isOpen: false,
    query: "",
    caseSensitive: false,
    currentMatch: 0,
    matchCount: 0,
    approximate: false,
    approximateTotal: 0,
    approximatePosition: 0,
    truncated: false,
    ...overrides,
  };
}

describe("OutputFindBar", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.mocked(useElementNarrow).mockReturnValue([vi.fn(), false]);
  });

  it("renders nothing when closed", () => {
    render(
      <OutputFindBar
        state={createState()}
        onQueryChange={vi.fn()}
        onNavigate={vi.fn()}
        onToggleCaseSensitive={vi.fn()}
        onClose={vi.fn()}
        onKeyDown={vi.fn()}
      />
    );

    expect(
      screen.queryByRole("textbox", { name: /find in output/i })
    ).not.toBeInTheDocument();
  });

  it("keeps rendering long enough to play the exit animation", () => {
    vi.useFakeTimers();

    const { rerender } = render(
      <OutputFindBar
        state={createState({
          isOpen: true,
          query: "alpha",
          matchCount: 2,
          currentMatch: 1,
        })}
        onQueryChange={vi.fn()}
        onNavigate={vi.fn()}
        onToggleCaseSensitive={vi.fn()}
        onClose={vi.fn()}
        onKeyDown={vi.fn()}
      />
    );

    const input = screen.getByRole("textbox", { name: /find in output/i });
    expect(input.closest("div")).toHaveClass("animate-output-find-enter");

    rerender(
      <OutputFindBar
        state={createState()}
        onQueryChange={vi.fn()}
        onNavigate={vi.fn()}
        onToggleCaseSensitive={vi.fn()}
        onClose={vi.fn()}
        onKeyDown={vi.fn()}
      />
    );

    expect(
      screen.getByRole("textbox", { name: /find in output/i, hidden: true })
    ).toBeInTheDocument();
    expect(input.closest("div")).toHaveClass("animate-output-find-exit");

    vi.advanceTimersByTime(180);

    expect(
      screen.queryByRole("textbox", { name: /find in output/i })
    ).not.toBeInTheDocument();
  });

  it("shows a compact zero-state counter", () => {
    render(
      <OutputFindBar
        state={createState({ isOpen: true })}
        onQueryChange={vi.fn()}
        onNavigate={vi.fn()}
        onToggleCaseSensitive={vi.fn()}
        onClose={vi.fn()}
        onKeyDown={vi.fn()}
      />
    );

    expect(screen.getByText("0")).toBeInTheDocument();
    expect(screen.queryByText("No results")).not.toBeInTheDocument();
  });

  it("offers to clear filters only for an unsuccessful search", () => {
    const clear = vi.fn();
    const props = {
      onQueryChange: vi.fn(),
      onNavigate: vi.fn(),
      onToggleCaseSensitive: vi.fn(),
      onClose: vi.fn(),
      onKeyDown: vi.fn(),
      hasActiveFilters: true,
      onClearFilters: clear,
    };
    const { rerender } = render(
      <OutputFindBar
        {...props}
        state={createState({ isOpen: true, query: "missing" })}
      />
    );
    expect(
      screen.getByText(/Filtered: matches may be hidden/)
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(clear).toHaveBeenCalledOnce();
    rerender(
      <OutputFindBar
        {...props}
        state={createState({ isOpen: true, query: "found", matchCount: 1 })}
      />
    );
    expect(
      screen.queryByText(/Filtered: matches may be hidden/)
    ).not.toBeInTheDocument();
    rerender(
      <OutputFindBar
        {...props}
        hasActiveFilters={false}
        state={createState({ isOpen: true, query: "missing" })}
      />
    );
    expect(
      screen.queryByText(/Filtered: matches may be hidden/)
    ).not.toBeInTheDocument();
  });

  it("switches to a compact match counter when narrow", () => {
    vi.mocked(useElementNarrow).mockReturnValue([vi.fn(), true]);

    render(
      <OutputFindBar
        state={createState({
          isOpen: true,
          query: "alpha",
          matchCount: 12,
          currentMatch: 3,
        })}
        onQueryChange={vi.fn()}
        onNavigate={vi.fn()}
        onToggleCaseSensitive={vi.fn()}
        onClose={vi.fn()}
        onKeyDown={vi.fn()}
      />
    );

    expect(screen.getByText("3/12")).toBeInTheDocument();
    expect(screen.queryByText("3 of 12")).not.toBeInTheDocument();
  });

  describe("beside the Filter drawer", () => {
    const props = {
      onQueryChange: vi.fn(),
      onNavigate: vi.fn(),
      onToggleCaseSensitive: vi.fn(),
      onClose: vi.fn(),
      onKeyDown: vi.fn(),
    };
    const open = createState({ isOpen: true, query: "x" });

    it("offsets itself by the drawer's width and stays under it in z-order", () => {
      render(
        <OutputFindBar
          {...props}
          state={open}
          drawerPlacement={FIND_BAR_DRAWER_PLACEMENTS.BESIDE}
        />
      );
      const bar = screen.getByRole("search");
      expect(bar.className).toContain("17.5rem");
      expect(bar).toHaveClass("z-content-floating");
    });

    it("lifts above a full-width drawer", () => {
      render(
        <OutputFindBar
          {...props}
          state={open}
          drawerPlacement={FIND_BAR_DRAWER_PLACEMENTS.OVER}
        />
      );
      const bar = screen.getByRole("search");
      expect(bar).toHaveClass("z-floating");
      expect(bar.className).not.toContain("17.5rem");
    });

    it("keeps its usual place with no drawer", () => {
      render(<OutputFindBar {...props} state={open} />);
      const bar = screen.getByRole("search");
      expect(bar).toHaveClass("z-content-floating");
      expect(bar.className).not.toContain("17.5rem");
    });
  });

  it("announces the filtered hint politely, from a region that is always present", () => {
    const props = {
      hasActiveFilters: true,
      onQueryChange: vi.fn(),
      onNavigate: vi.fn(),
      onToggleCaseSensitive: vi.fn(),
      onClose: vi.fn(),
      onKeyDown: vi.fn(),
    };
    const { container, rerender } = render(
      <OutputFindBar
        {...props}
        state={createState({ isOpen: true, query: "found", matchCount: 1 })}
      />
    );
    const region = container.querySelector("[aria-live='polite']");
    expect(region).not.toBeNull();
    expect(region).toBeEmptyDOMElement();
    rerender(
      <OutputFindBar
        {...props}
        state={createState({ isOpen: true, query: "missing" })}
      />
    );
    expect(container.querySelector("[aria-live='polite']")).toBe(region);
    expect(region).toHaveTextContent("Filtered: matches may be hidden");
  });
});
