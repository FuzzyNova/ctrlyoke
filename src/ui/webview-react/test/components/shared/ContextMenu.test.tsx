/**
 * Tests for ContextMenu's WAI-ARIA menu semantics: roles, initial focus,
 * arrow-key navigation over enabled items, and focus returning to the invoker.
 */
import { afterEach, describe, it, expect, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import {
  ContextMenu,
  contextMenuAnchorFor,
  type ContextMenuEntry,
  type ContextMenuItem,
} from "@components/shared/ContextMenu";
import { stubBoundingClientRect } from "../../fixtures/elementLayout";

function item(
  label: string,
  overrides: Partial<ContextMenuItem> = {}
): ContextMenuEntry {
  return {
    label,
    icon: "codicon-copy",
    disabled: false,
    onClick: vi.fn(),
    ...overrides,
  };
}

function renderMenu(
  items: ContextMenuEntry[],
  props: { label?: string; onClose?: () => void } = {}
) {
  const onClose = props.onClose ?? vi.fn();
  render(
    <ContextMenu
      x={10}
      y={10}
      items={items}
      label={props.label}
      onClose={onClose}
    />
  );
  return { onClose };
}

describe("ContextMenu", () => {
  it("exposes a labelled menu of menuitems", () => {
    renderMenu([item("Copy"), { type: "divider" }, item("Delete")], {
      label: "Step actions",
    });

    const menu = screen.getByRole("menu", { name: "Step actions" });
    expect(menu).toBeInTheDocument();
    expect(
      screen.getAllByRole("menuitem").map((el) => el.textContent?.trim())
    ).toEqual(["Copy", "Delete"]);
    expect(screen.getByRole("separator")).toBeInTheDocument();
  });

  it("renders secondary text in the accessible name and title", () => {
    renderMenu([
      item("Preset", {
        description: "Checks the result",
        title: "Choose preset",
      }),
    ]);
    const row = screen.getByRole("menuitem", {
      name: "Preset Checks the result",
    });
    expect(screen.getByText("Checks the result")).toHaveClass(
      "truncate",
      "text-description-fg"
    );
    expect(row).toHaveAttribute("title", "Choose preset — Checks the result");
  });

  it("shows every detail line in full inside one row", () => {
    renderMenu([item("Copy Details", { detailLines: ["Took: 2s", "Step 2"] })]);
    const row = screen.getByRole("menuitem", {
      name: "Copy Details: Took: 2s, Step 2",
    });
    expect(row).toContainElement(screen.getByText("Took: 2s"));
    expect(screen.getByText("Step 2")).not.toHaveClass("truncate");
  });

  it("renders headings as non-interactive and skips them during navigation", () => {
    const { onClose } = renderMenu([
      { type: "heading", label: "Group" },
      item("One"),
      { type: "heading", label: "Other group" },
      item("Two", { disabled: true }),
      item("Three"),
    ]);
    const heading = screen.getByText("Group");
    expect(heading).toHaveAttribute("role", "presentation");
    fireEvent.click(heading);
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("menuitem", { name: "One" })).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(screen.getByRole("menuitem", { name: "Three" })).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: "Home" });
    expect(screen.getByRole("menuitem", { name: "One" })).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: "End" });
    expect(screen.getByRole("menuitem", { name: "Three" })).toHaveFocus();
  });

  it("announces toggles and choices with their checked state and reaches them by arrow key", () => {
    renderMenu([
      item("Plain"),
      item("Toggle", { checked: true }),
      item("Choice", { checked: false, radio: true }),
    ]);
    const toggle = screen.getByRole("menuitemcheckbox", { name: "Toggle" });
    expect(toggle).toHaveAttribute("aria-checked", "true");
    expect(toggle.querySelector(".codicon-check")).not.toBeNull();
    const choice = screen.getByRole("menuitemradio", { name: "Choice" });
    expect(choice).toHaveAttribute("aria-checked", "false");
    expect(choice.querySelector(".codicon-check")).toBeNull();

    expect(screen.getByRole("menuitem", { name: "Plain" })).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(toggle).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(choice).toHaveFocus();
  });

  it("is non-selectable so a long press does not select item labels on iOS", () => {
    renderMenu([item("Copy")]);
    expect(screen.getByRole("menu")).toHaveClass("cy-no-select");
  });

  it("falls back to a generic accessible name", () => {
    renderMenu([item("Copy")]);
    expect(
      screen.getByRole("menu", { name: "Context menu" })
    ).toBeInTheDocument();
  });

  it("focuses the first enabled item on open", () => {
    renderMenu([item("Cut", { disabled: true }), item("Copy")]);
    expect(screen.getByRole("menuitem", { name: "Copy" })).toHaveFocus();
  });

  it("moves through enabled items with arrows, Home and End, wrapping", () => {
    renderMenu([
      item("One"),
      item("Two", { disabled: true }),
      item("Three"),
      item("Four"),
    ]);
    const focused = () => (document.activeElement as HTMLElement).textContent;

    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(focused()).toBe("Three");
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(focused()).toBe("Four");
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(focused()).toBe("One");
    fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" });
    expect(focused()).toBe("Four");
    fireEvent.keyDown(document.activeElement!, { key: "Home" });
    expect(focused()).toBe("One");
    fireEvent.keyDown(document.activeElement!, { key: "End" });
    expect(focused()).toBe("Four");
  });

  it("returns focus to the invoker and closes on Escape", () => {
    const invoker = document.createElement("button");
    document.body.appendChild(invoker);
    invoker.focus();
    const { onClose } = renderMenu([item("Copy")]);
    expect(screen.getByRole("menuitem", { name: "Copy" })).toHaveFocus();

    fireEvent.keyDown(document.activeElement!, { key: "Escape" });

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(invoker).toHaveFocus();
    invoker.remove();
  });

  it("returns focus to the invoker before running the chosen item", () => {
    const invoker = document.createElement("button");
    document.body.appendChild(invoker);
    invoker.focus();
    let focusedDuringAction: Element | null = null;
    const { onClose } = renderMenu([
      item("Cut", {
        onClick: () => {
          focusedDuringAction = document.activeElement;
        },
      }),
    ]);

    fireEvent.click(screen.getByRole("menuitem", { name: "Cut" }));

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(focusedDuringAction).toBe(invoker);
    invoker.remove();
  });

  describe("keepInvokerFocus (long press over an editor)", () => {
    function renderKeepingFocus(items: ContextMenuEntry[]) {
      const editor = document.createElement("div");
      editor.contentEditable = "true";
      editor.tabIndex = 0;
      document.body.appendChild(editor);
      editor.focus();
      const onClose = vi.fn();
      render(
        <ContextMenu
          x={10}
          y={10}
          items={items}
          keepInvokerFocus
          onClose={onClose}
        />
      );
      return { editor, onClose };
    }

    it("leaves focus in the editor when it opens", () => {
      const { editor } = renderKeepingFocus([item("Copy")]);
      expect(editor).toHaveFocus();
      editor.remove();
    });

    it("cancels the mousedown of a tap so the editor keeps focus", () => {
      const { editor } = renderKeepingFocus([item("Copy")]);
      const notCancelled = fireEvent.mouseDown(
        screen.getByRole("menuitem", { name: "Copy" })
      );
      expect(notCancelled).toBe(false);
      editor.remove();
    });

    it.each(["keydown", "beforeinput"])(
      "closes on %s in the editor, even if the editor stops the event",
      (type) => {
        const { editor, onClose } = renderKeepingFocus([item("Copy")]);
        editor.addEventListener(type, (e) => e.stopPropagation());
        fireEvent(editor, new Event(type, { bubbles: true }));
        expect(onClose).toHaveBeenCalled();
        editor.remove();
      }
    );

    it("stays open for keys pressed inside the menu", () => {
      const { editor, onClose } = renderKeepingFocus([item("Copy")]);
      fireEvent.keyDown(screen.getByRole("menuitem", { name: "Copy" }), {
        key: "Enter",
      });
      expect(onClose).not.toHaveBeenCalled();
      editor.remove();
    });

    it("closes when the viewport resizes", () => {
      const { editor, onClose } = renderKeepingFocus([item("Copy")]);
      fireEvent(window, new Event("resize"));
      expect(onClose).toHaveBeenCalled();
      editor.remove();
    });
  });

  it("does not close on resize when it took focus", () => {
    const { onClose } = renderMenu([item("Copy")]);
    fireEvent(window, new Event("resize"));
    expect(onClose).not.toHaveBeenCalled();
  });

  describe("submenus", () => {
    const labels = () =>
      screen.getAllByRole("menuitem").map((el) => el.textContent?.trim());

    function submenuMenu() {
      const nested = item("First nested");
      const entries: ContextMenuEntry[] = [
        item("Copy"),
        {
          label: "Recent",
          icon: "codicon-history",
          disabled: false,
          submenu: [nested, { type: "divider" }, item("Second nested")],
        },
      ];
      return { entries, nested };
    }

    it("drills into a submenu in place, with a Back row, and stays open", () => {
      const { entries } = submenuMenu();
      const { onClose } = renderMenu(entries);
      const recent = screen.getByRole("menuitem", { name: "Recent" });
      expect(recent).toHaveAttribute("aria-haspopup", "menu");

      fireEvent.click(recent);

      expect(onClose).not.toHaveBeenCalled();
      expect(labels()).toEqual(["Recent", "First nested", "Second nested"]);
      expect(
        screen.getByRole("menuitem", { name: "Back from Recent" })
      ).toHaveFocus();
    });

    it("runs a nested item and closes", () => {
      const { entries, nested } = submenuMenu();
      const { onClose } = renderMenu(entries);
      fireEvent.click(screen.getByRole("menuitem", { name: "Recent" }));
      fireEvent.click(screen.getByRole("menuitem", { name: "First nested" }));

      expect(onClose).toHaveBeenCalled();
      expect(
        (nested as Extract<ContextMenuEntry, { onClick: unknown }>).onClick
      ).toHaveBeenCalled();
    });

    it("returns with the Back row or ArrowLeft, and opens with ArrowRight", () => {
      const { entries } = submenuMenu();
      renderMenu(entries);
      const recent = screen.getByRole("menuitem", { name: "Recent" });

      fireEvent.keyDown(recent, { key: "ArrowRight" });
      expect(labels()).toContain("First nested");
      fireEvent.keyDown(screen.getByRole("menu"), { key: "ArrowLeft" });
      expect(labels()).toEqual(["Copy", "Recent"]);

      fireEvent.click(screen.getByRole("menuitem", { name: "Recent" }));
      fireEvent.click(
        screen.getByRole("menuitem", { name: "Back from Recent" })
      );
      expect(labels()).toEqual(["Copy", "Recent"]);
    });

    it("skips headings when navigating a drilled-in submenu", () => {
      renderMenu([
        {
          label: "Recent",
          icon: "codicon-history",
          disabled: false,
          submenu: [
            { type: "heading", label: "Favorites" },
            item("First"),
            { type: "heading", label: "More" },
            item("Second"),
          ],
        },
      ]);
      fireEvent.click(screen.getByRole("menuitem", { name: "Recent" }));
      fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
      expect(screen.getByRole("menuitem", { name: "First" })).toHaveFocus();
      fireEvent.keyDown(document.activeElement!, { key: "End" });
      expect(screen.getByRole("menuitem", { name: "Second" })).toHaveFocus();
      fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" });
      expect(screen.getByRole("menuitem", { name: "First" })).toHaveFocus();
      fireEvent.keyDown(document.activeElement!, { key: "Home" });
      expect(
        screen.getByRole("menuitem", { name: "Back from Recent" })
      ).toHaveFocus();
    });

    it("does not open a disabled submenu", () => {
      renderMenu([
        {
          label: "Recent",
          icon: "codicon-history",
          disabled: true,
          disabledTitle: "Nothing yet",
          submenu: [item("Hidden")],
        },
      ]);
      const recent = screen.getByRole("menuitem", { name: "Recent" });
      expect(recent).toBeDisabled();
      fireEvent.click(recent);
      expect(screen.queryByText("Hidden")).not.toBeInTheDocument();
    });
  });
});

describe("ContextMenu anchored to a trigger", () => {
  const MENU = { width: 160, height: 100 };

  function renderAnchored(
    trigger: { left: number; top: number; right: number; bottom: number },
    alignEnd = false
  ) {
    const button = document.createElement("button");
    const restore = stubBoundingClientRect((element) =>
      element === button
        ? DOMRect.fromRect({
            x: trigger.left,
            y: trigger.top,
            width: trigger.right - trigger.left,
            height: trigger.bottom - trigger.top,
          })
        : DOMRect.fromRect(MENU)
    );
    const anchor = contextMenuAnchorFor(button, { alignEnd });
    render(
      <ContextMenu {...anchor} items={[item("Copy")]} onClose={vi.fn()} />
    );
    restore();
    return screen.getByRole("menu");
  }

  it("opens below the trigger when it fits", () => {
    const menu = renderAnchored({ left: 20, top: 40, right: 60, bottom: 60 });
    expect(menu).toHaveStyle({ left: "20px", top: "62px" });
  });

  it("opens above the trigger when there is no room below", () => {
    const bottom = window.innerHeight - 10;
    const menu = renderAnchored({
      left: 20,
      top: bottom - 20,
      right: 60,
      bottom,
    });
    expect(menu).toHaveStyle({ top: `${bottom - 20 - 2 - MENU.height}px` });
  });

  it("right-aligns with the trigger for align end", () => {
    const menu = renderAnchored(
      { left: 200, top: 40, right: 240, bottom: 60 },
      true
    );
    expect(menu).toHaveStyle({ left: `${240 - MENU.width}px` });
  });
});

describe("ContextMenu taller than the visible area", () => {
  const CONTENT_HEIGHT = 1000;
  let restoreRect: (() => void) | undefined;

  function stubPhone(visibleHeight: number) {
    vi.stubGlobal("innerWidth", 375);
    vi.stubGlobal("innerHeight", 762);
    const visualViewport = Object.assign(new EventTarget(), {
      width: 375,
      height: visibleHeight,
      offsetTop: 0,
      offsetLeft: 0,
    });
    vi.stubGlobal("visualViewport", visualViewport);
    document.documentElement.style.setProperty("--safe-area-bottom", "34px");
    // Lays the menu out as a browser would: its content, capped by max-height.
    restoreRect = stubBoundingClientRect((element) =>
      DOMRect.fromRect({
        width: 200,
        height: Math.min(
          CONTENT_HEIGHT,
          parseFloat((element as HTMLElement).style.maxHeight) || Infinity
        ),
      })
    );
    return visualViewport;
  }

  afterEach(() => {
    restoreRect?.();
    document.documentElement.style.removeProperty("--safe-area-bottom");
    vi.unstubAllGlobals();
  });

  it("ends above the home indicator", () => {
    stubPhone(762);
    renderMenu([item("Copy")]);
    expect(screen.getByRole("menu")).toHaveStyle({
      top: "4px",
      maxHeight: `${762 - 34 - 8}px`,
    });
  });

  it("opens fully above the keyboard from a press near its edge", () => {
    stubPhone(357);
    restoreRect?.();
    restoreRect = stubBoundingClientRect(() =>
      DOMRect.fromRect({ width: 170, height: 200 })
    );
    render(
      <ContextMenu
        x={163}
        y={338}
        items={[item("Cut")]}
        keepInvokerFocus
        onClose={vi.fn()}
      />
    );
    expect(screen.getByRole("menu")).toHaveStyle({ top: "153px" });
  });

  it("stays above the keyboard, then grows when the keyboard closes", () => {
    const visualViewport = stubPhone(450);
    renderMenu([item("Copy")]);
    const menu = screen.getByRole("menu");
    expect(menu).toHaveStyle({ top: "4px", maxHeight: "442px" });

    visualViewport.height = 762;
    act(() => {
      visualViewport.dispatchEvent(new Event("resize"));
    });
    expect(menu).toHaveStyle({ top: "4px", maxHeight: "720px" });
  });
});
