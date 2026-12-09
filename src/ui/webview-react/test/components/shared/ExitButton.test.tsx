import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ExitButton } from "@components/shared/ExitButton";

describe("ExitButton", () => {
  it("sizes from the touch-aware exit button size and centers its icon", () => {
    render(<ExitButton aria-label="Close panel" />);

    const button = screen.getByRole("button", { name: "Close panel" });
    expect(button).toHaveClass(
      "h-(--cy-exit-button-size)",
      "w-(--cy-exit-button-size)",
      "control-button",
      "appearance-none",
      "p-0",
      "leading-none"
    );
    expect(button.firstElementChild).toHaveClass("block", "leading-none");
  });

  it("forwards click handlers and button attributes", async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    render(
      <ExitButton
        aria-label="Close panel"
        className="ml-1"
        onClick={onClick}
        title="Close panel"
      />
    );

    await user.click(screen.getByRole("button", { name: "Close panel" }));

    expect(onClick).toHaveBeenCalledOnce();
    expect(screen.getByRole("button")).toHaveClass("ml-1");
    expect(screen.getByRole("button")).toHaveAttribute("type", "button");
  });

  it("closes on a touch tap without waiting for the browser's click", () => {
    const onClick = vi.fn();
    render(<ExitButton aria-label="Close panel" onClick={onClick} />);
    const button = screen.getByRole("button", { name: "Close panel" });

    fireEvent.touchStart(button, { touches: [{ clientX: 5, clientY: 5 }] });
    fireEvent.touchEnd(button, {
      touches: [],
      changedTouches: [{ clientX: 5, clientY: 5 }],
    });

    expect(onClick).toHaveBeenCalledOnce();
  });
});
