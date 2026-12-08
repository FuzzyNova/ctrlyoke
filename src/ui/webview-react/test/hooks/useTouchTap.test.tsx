import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useTouchTap } from "@hooks/useTouchTap";

function TapButton({ onActivate }: { onActivate: () => void }) {
  const tap = useTouchTap(onActivate);
  return (
    <button type="button" {...tap}>
      Toggle
    </button>
  );
}

function renderButton() {
  const onActivate = vi.fn();
  render(<TapButton onActivate={onActivate} />);
  return { onActivate, button: screen.getByRole("button", { name: "Toggle" }) };
}

const at = (x: number, y: number) => [{ clientX: x, clientY: y }];

describe("useTouchTap", () => {
  it("activates on touchend without waiting for a click", () => {
    const { onActivate, button } = renderButton();

    fireEvent.touchStart(button, { touches: at(10, 10) });
    const notPrevented = fireEvent.touchEnd(button, {
      touches: [],
      changedTouches: at(10, 10),
    });

    expect(onActivate).toHaveBeenCalledOnce();
    // preventDefault on touchend is what stops the browser's own click.
    expect(notPrevented).toBe(false);
  });

  it("ignores a touch that moves like a scroll", () => {
    const { onActivate, button } = renderButton();

    fireEvent.touchStart(button, { touches: at(10, 10) });
    fireEvent.touchMove(button, { touches: at(10, 40) });
    const notPrevented = fireEvent.touchEnd(button, {
      touches: [],
      changedTouches: at(10, 40),
    });

    expect(onActivate).not.toHaveBeenCalled();
    expect(notPrevented).toBe(true);
  });

  it("ignores a multi-finger touch and a cancelled touch", () => {
    const { onActivate, button } = renderButton();

    fireEvent.touchStart(button, { touches: [...at(10, 10), ...at(30, 30)] });
    fireEvent.touchEnd(button, { touches: [], changedTouches: at(10, 10) });
    fireEvent.touchStart(button, { touches: at(10, 10) });
    fireEvent.touchCancel(button);
    fireEvent.touchEnd(button, { touches: [], changedTouches: at(10, 10) });

    expect(onActivate).not.toHaveBeenCalled();
  });

  it("leaves a touch on a nested button to that button", () => {
    const onRow = vi.fn();
    const onNested = vi.fn();
    function Row() {
      const rowTap = useTouchTap(onRow);
      const nestedTap = useTouchTap(onNested);
      return (
        <div role="button" tabIndex={0} {...rowTap}>
          Row
          <button type="button" {...nestedTap}>
            Nested
          </button>
        </div>
      );
    }
    render(<Row />);
    const nested = screen.getByRole("button", { name: "Nested" });

    fireEvent.touchStart(nested, { touches: at(10, 10) });
    fireEvent.touchEnd(nested, { touches: [], changedTouches: at(10, 10) });

    expect(onNested).toHaveBeenCalledOnce();
    expect(onRow).not.toHaveBeenCalled();
  });

  it("still activates from a mouse or keyboard click", () => {
    const { onActivate, button } = renderButton();

    fireEvent.click(button);

    expect(onActivate).toHaveBeenCalledOnce();
  });
});
