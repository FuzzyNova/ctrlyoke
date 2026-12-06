/**
 * Tests for DropdownPortal's container: it renders into document.body, so it
 * must carry the non-selectable chrome class itself rather than inherit it,
 * and it animates open and closed, staying mounted for the exit animation.
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { DropdownPortal } from "@components/shared/DropdownPortal";
import type { PopupPosition } from "@utils/dropdownUtils";
import { DROPDOWN_ANIMATION_DURATION_MS } from "@utils/panelAnimation";

const BELOW: PopupPosition = { top: 0, left: 0, maxHeight: 200 };
const ABOVE: PopupPosition = { bottom: 0, left: 0, maxHeight: 200 };

/** The popup, found by its content: role queries skip it while it closes. */
function popupOf(text: string): HTMLElement | null {
  return screen.queryByText(text)?.closest(".cy-dropdown-popup") ?? null;
}

/** jsdom has no unprefixed animation events, so React listens for the webkit name. */
function endAnimation(element: Element): void {
  fireEvent(element, new Event("webkitAnimationEnd", { bubbles: true }));
}

describe("DropdownPortal", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("is non-selectable and keeps caller classes", () => {
    render(
      <DropdownPortal
        isOpen
        popupPos={BELOW}
        role="listbox"
        className="extra-class"
      >
        <div role="option" aria-selected={false}>
          Option
        </div>
      </DropdownPortal>
    );
    const popup = screen.getByRole("listbox");
    expect(popup).toHaveClass("cy-no-select");
    expect(popup).toHaveClass("extra-class");
    expect(popup.parentElement).toBe(document.body);
  });

  it("renders nothing when closed", () => {
    render(
      <DropdownPortal isOpen={false} popupPos={BELOW} role="listbox">
        <div />
      </DropdownPortal>
    );
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("unrolls downward below its trigger and upward above it", () => {
    const { rerender } = render(
      <DropdownPortal isOpen popupPos={BELOW}>
        Content
      </DropdownPortal>
    );
    expect(popupOf("Content")).toHaveClass("cy-dropdown-enter");
    expect(popupOf("Content")).not.toHaveClass("cy-dropdown-up");

    rerender(
      <DropdownPortal isOpen popupPos={ABOVE}>
        Content
      </DropdownPortal>
    );
    expect(popupOf("Content")).toHaveClass("cy-dropdown-enter");
    expect(popupOf("Content")).toHaveClass("cy-dropdown-up");
  });

  it("stays mounted, inert and with its last content while it animates closed", () => {
    vi.useFakeTimers();
    const { rerender } = render(
      <DropdownPortal isOpen popupPos={BELOW} role="listbox">
        Open content
      </DropdownPortal>
    );

    // Callers reset the position and content the moment they close.
    rerender(
      <DropdownPortal isOpen={false} popupPos={null} role="listbox">
        Reset content
      </DropdownPortal>
    );
    const popup = popupOf("Open content");
    expect(popup).toHaveClass("cy-dropdown-exit");
    expect(popup).toHaveAttribute("aria-hidden", "true");
    expect(popup).toHaveAttribute("inert");
    expect(popup).toHaveStyle({ top: "0px" });
    expect(screen.queryByText("Reset content")).toBeNull();
    expect(screen.queryByRole("listbox")).toBeNull();

    act(() => {
      vi.advanceTimersByTime(DROPDOWN_ANIMATION_DURATION_MS);
    });
    expect(popupOf("Open content")).toBeNull();
  });

  it("unmounts as soon as its own exit animation ends", () => {
    const { rerender } = render(
      <DropdownPortal isOpen popupPos={BELOW}>
        <span className="spinner">Content</span>
      </DropdownPortal>
    );
    rerender(
      <DropdownPortal isOpen={false} popupPos={null}>
        <span className="spinner">Content</span>
      </DropdownPortal>
    );

    // A descendant's animation bubbling up does not end the exit.
    endAnimation(screen.getByText("Content"));
    expect(popupOf("Content")).not.toBeNull();

    endAnimation(popupOf("Content")!);
    expect(popupOf("Content")).toBeNull();
  });

  it("reopening mid-exit cancels the exit", () => {
    vi.useFakeTimers();
    const { rerender } = render(
      <DropdownPortal isOpen popupPos={BELOW}>
        Content
      </DropdownPortal>
    );
    rerender(
      <DropdownPortal isOpen={false} popupPos={null}>
        Content
      </DropdownPortal>
    );
    rerender(
      <DropdownPortal isOpen popupPos={BELOW}>
        Content
      </DropdownPortal>
    );
    act(() => {
      vi.advanceTimersByTime(DROPDOWN_ANIMATION_DURATION_MS);
    });
    expect(popupOf("Content")).toHaveClass("cy-dropdown-enter");
    expect(popupOf("Content")).not.toHaveAttribute("inert");
  });
});
