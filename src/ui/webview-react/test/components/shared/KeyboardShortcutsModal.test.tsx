import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { KeyboardShortcutsModal } from "@components/shared/KeyboardShortcutsModal";
import {
  SHOW_KEYBOARD_SHORTCUTS_SHORTCUT,
  useKeyboardShortcutsKeyHandler,
} from "@hooks/useKeyboardShortcutsKeyHandler";
import { useKeyboardShortcutsStore } from "@store/keyboardShortcutsStore";

function Harness() {
  useKeyboardShortcutsKeyHandler();
  return <KeyboardShortcutsModal />;
}

describe("KeyboardShortcutsModal", () => {
  beforeEach(() => useKeyboardShortcutsStore.getState().close());

  it("renders nothing until opened", () => {
    render(<KeyboardShortcutsModal />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("lists shortcuts in a table per group", () => {
    render(<KeyboardShortcutsModal />);
    act(() => useKeyboardShortcutsStore.getState().open());

    expect(screen.getByRole("heading", { name: "Panels" })).toBeInTheDocument();
    expect(screen.getAllByRole("table").length).toBeGreaterThan(1);
    expect(
      screen.getByRole("row", { name: /Alt\+Shift\+L.*read its response/ })
    ).toBeInTheDocument();
  });

  it("opens on Alt+Q, matched by key code", () => {
    render(<Harness />);
    fireEvent.keyDown(window, {
      altKey: true,
      code: SHOW_KEYBOARD_SHORTCUTS_SHORTCUT.code,
      key: "œ",
    });
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });
});
