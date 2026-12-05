import React from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { useUiStore } from "@store/uiStore";
import { useFocusModeEscape } from "@hooks/useFocusModeEscape";
import { EDITOR_SECTION_ID } from "@utils/focusMode";
import { KEYBOARD_KEYS } from "@root/types/DashboardConstants";

const Harness: React.FC = () => {
  useFocusModeEscape();
  return (
    <>
      <input aria-label="Output find" />
      <section id={EDITOR_SECTION_ID}>
        <textarea aria-label="Prompt" />
      </section>
    </>
  );
};

describe("useFocusModeEscape", () => {
  beforeEach(() => {
    useUiStore.getState().resetUi();
    useUiStore.setState({ focusModeOpen: true });
  });

  it("leaves focus mode on Escape outside the step editor", () => {
    render(<Harness />);

    fireEvent.keyDown(screen.getByLabelText("Output find"), {
      key: KEYBOARD_KEYS.ESCAPE,
    });

    expect(useUiStore.getState().focusModeOpen).toBe(false);
  });

  it("stays in focus mode on Escape inside the step editor", () => {
    render(<Harness />);

    fireEvent.keyDown(screen.getByLabelText("Prompt"), {
      key: KEYBOARD_KEYS.ESCAPE,
    });

    expect(useUiStore.getState().focusModeOpen).toBe(true);
  });

  it("stays in focus mode when another handler already claimed Escape", () => {
    render(<Harness />);
    const input = screen.getByLabelText("Output find");
    input.addEventListener("keydown", (event) => event.preventDefault());

    fireEvent.keyDown(input, { key: KEYBOARD_KEYS.ESCAPE });

    expect(useUiStore.getState().focusModeOpen).toBe(true);
  });
});
