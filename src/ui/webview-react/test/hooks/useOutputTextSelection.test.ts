import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useOutputTextSelection } from "@hooks/useOutputTextSelection";
import {
  TEXT_SELECTION_LOCK_ATTRIBUTE,
  TEXT_SELECTION_SCOPE_ATTRIBUTE,
} from "@root/types/DashboardConstants";

const isLocked = () =>
  document.documentElement.hasAttribute(TEXT_SELECTION_LOCK_ATTRIBUTE);

function select(from: Node, to: Node) {
  act(() => {
    window.getSelection()!.setBaseAndExtent(from, 1, to, 1);
    document.dispatchEvent(new Event("selectionchange"));
  });
}

function setup() {
  document.body.innerHTML = `
    <div id="pane">
      <div data-output-sticky-slot><div data-output-sticky-copy>Step 1</div></div>
      <div data-output-row-container>
        <div data-row-key="a">first row</div>
        <div data-row-key="b">second row</div>
        <div data-row-key="c">third row</div>
      </div>
    </div>
    <p id="panel">properties</p>
    <input id="field" />`;
  const pane = document.querySelector<HTMLDivElement>("#pane")!;
  const text = (selector: string) =>
    document.querySelector(selector)!.firstChild!;
  const paneRef = { current: pane };
  return {
    hook: renderHook(() => useOutputTextSelection(paneRef)),
    rows: pane.querySelector("[data-output-row-container]")!,
    sticky: pane.querySelector("[data-output-sticky-copy]")!,
    rowText: (key: string) => text(`[data-row-key="${key}"]`),
    panelText: text("#panel"),
  };
}

describe("useOutputTextSelection", () => {
  let context: ReturnType<typeof setup>;
  beforeEach(() => {
    context = setup();
  });
  afterEach(() => {
    window.getSelection()?.removeAllRanges();
    context.hook.unmount();
    document.body.replaceChildren();
  });

  it("returns the selection's end rows and confines it to the rows", () => {
    const { hook, rows, rowText } = context;
    select(rowText("c"), rowText("a"));

    expect(hook.result.current).toEqual({ anchorKey: "c", focusKey: "a" });
    expect(isLocked()).toBe(true);
    expect(rows).toHaveAttribute(TEXT_SELECTION_SCOPE_ATTRIBUTE);
  });

  it("keeps the same value while the selection stays within its end rows", () => {
    const { hook, rowText } = context;
    select(rowText("a"), rowText("b"));
    const first = hook.result.current;
    select(rowText("a"), rowText("b"));
    expect(hook.result.current).toBe(first);
  });

  it("resolves an end that falls between two rows", () => {
    const { hook, rows, rowText } = context;
    act(() => {
      window.getSelection()!.setBaseAndExtent(rowText("a"), 1, rows, 3);
      document.dispatchEvent(new Event("selectionchange"));
    });
    expect(hook.result.current).toEqual({ anchorKey: "a", focusKey: "b" });
  });

  it("confines a selection in the pinned step header to that header", () => {
    const { hook, sticky } = context;
    select(sticky.firstChild!, sticky.firstChild!);
    act(() => {
      window
        .getSelection()!
        .setBaseAndExtent(sticky.firstChild!, 0, sticky.firstChild!, 4);
      document.dispatchEvent(new Event("selectionchange"));
    });
    expect(sticky).toHaveAttribute(TEXT_SELECTION_SCOPE_ATTRIBUTE);
    expect(hook.result.current).toBeNull();
  });

  it("releases everything when the selection is cleared", () => {
    const { hook, rows, rowText } = context;
    select(rowText("a"), rowText("b"));
    act(() => {
      window.getSelection()!.removeAllRanges();
      document.dispatchEvent(new Event("selectionchange"));
    });
    expect(hook.result.current).toBeNull();
    expect(isLocked()).toBe(false);
    expect(rows).not.toHaveAttribute(TEXT_SELECTION_SCOPE_ATTRIBUTE);
  });

  it.each(["pointerdown", "focusin"])(
    "lets other panels be selected after a %s there, keeping the rows",
    (type) => {
      const { hook, rowText } = context;
      select(rowText("a"), rowText("b"));
      act(() => {
        document
          .querySelector("#panel")!
          .dispatchEvent(new Event(type, { bubbles: true }));
      });
      expect(isLocked()).toBe(false);
      expect(hook.result.current).not.toBeNull();
    }
  );

  it("does not lock while a text field elsewhere has focus", () => {
    const { rowText } = context;
    document.querySelector<HTMLInputElement>("#field")!.focus();
    select(rowText("a"), rowText("b"));
    expect(isLocked()).toBe(false);
  });

  it("ignores a selection that starts outside the pane", () => {
    const { hook, panelText, rowText } = context;
    select(panelText, rowText("a"));
    expect(hook.result.current).toBeNull();
    expect(isLocked()).toBe(false);
  });

  it("removes the lock on unmount", () => {
    const { hook, rowText } = context;
    select(rowText("a"), rowText("b"));
    hook.unmount();
    expect(isLocked()).toBe(false);
  });
});
