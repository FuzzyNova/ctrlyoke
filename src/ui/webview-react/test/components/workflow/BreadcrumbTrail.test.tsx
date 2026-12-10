import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { BreadcrumbTrail } from "@components/workflow/BreadcrumbTrail";

function renderTrail(onSelect: (attempt: number) => void) {
  render(
    <BreadcrumbTrail
      navLabel="Run breadcrumb"
      rootLabel="Parent"
      rootTitle="Open the parent run"
      backLabel="Back"
      crumbs={[
        {
          key: "step",
          label: "Attempt 2",
          menu: {
            label: "Other attempts",
            items: [1, 2].map((attempt) => ({
              key: attempt,
              label: `Attempt ${attempt}`,
              current: attempt === 2,
              onSelect: () => onSelect(attempt),
            })),
          },
        },
      ]}
    />
  );
  return screen.getByRole("button", { name: "Other attempts" });
}

describe("BreadcrumbTrail crumb menu", () => {
  it("opens the shared menu with a check on the current item", () => {
    const chevron = renderTrail(vi.fn());
    expect(chevron).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(chevron);

    const menu = screen.getByRole("menu", { name: "Other attempts" });
    expect(chevron).toHaveAttribute("aria-expanded", "true");
    const items = screen.getAllByRole("menuitem");
    expect(items.map((item) => item.textContent)).toEqual([
      "Attempt 1",
      "Attempt 2",
    ]);
    expect(items[1].querySelector(".codicon-check")).not.toBeNull();
    expect(items[0].querySelector(".codicon-check")).toBeNull();
    expect(menu).toHaveClass("context-menu");
  });

  it("selects an item and closes", () => {
    const onSelect = vi.fn();
    fireEvent.click(renderTrail(onSelect));

    fireEvent.click(screen.getByRole("menuitem", { name: /Attempt 1/ }));

    expect(onSelect).toHaveBeenCalledWith(1);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("closes on Escape without selecting", () => {
    const onSelect = vi.fn();
    fireEvent.click(renderTrail(onSelect));

    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });

    expect(screen.queryByRole("menu")).toBeNull();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("shows attempts added while the menu is open", () => {
    const trail = (attempts: number[]) => (
      <BreadcrumbTrail
        navLabel="Run breadcrumb"
        rootLabel="Parent"
        rootTitle="Open the parent run"
        backLabel="Back"
        crumbs={[
          {
            key: "step",
            label: "Attempt 2",
            menu: {
              label: "Other attempts",
              items: attempts.map((attempt) => ({
                key: attempt,
                label: `Attempt ${attempt}`,
                current: attempt === 2,
                onSelect: () => undefined,
              })),
            },
          },
        ]}
      />
    );
    const { rerender } = render(trail([1, 2]));
    fireEvent.click(screen.getByRole("button", { name: "Other attempts" }));
    rerender(trail([1, 2, 3]));
    expect(
      screen.getByRole("menuitem", { name: /Attempt 3/ })
    ).toBeInTheDocument();
  });

  it("closes an open crumb menu when another crumb opens", () => {
    render(
      <BreadcrumbTrail
        navLabel="Run breadcrumb"
        rootLabel="Parent"
        rootTitle="Parent"
        backLabel="Back"
        crumbs={[
          {
            key: "first",
            label: "First",
            menu: {
              label: "First attempts",
              items: [{ key: 1, label: "First attempt", onSelect: vi.fn() }],
            },
          },
          {
            key: "second",
            label: "Second",
            menu: {
              label: "Second attempts",
              items: [{ key: 1, label: "Second attempt", onSelect: vi.fn() }],
            },
          },
        ]}
      />
    );
    const first = screen.getByRole("button", { name: "First attempts" });
    const second = screen.getByRole("button", { name: "Second attempts" });
    fireEvent.click(first);
    fireEvent.pointerDown(second);
    fireEvent.click(second);
    expect(screen.queryByRole("menu", { name: "First attempts" })).toBeNull();
    expect(
      screen.getByRole("menu", { name: "Second attempts" })
    ).toBeInTheDocument();
  });

  it("closes when its own trigger is clicked while open", () => {
    const trigger = renderTrail(vi.fn());
    fireEvent.click(trigger);
    fireEvent.pointerDown(trigger);
    fireEvent.click(trigger);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(trigger).toHaveAttribute("aria-expanded", "false");
  });
});
