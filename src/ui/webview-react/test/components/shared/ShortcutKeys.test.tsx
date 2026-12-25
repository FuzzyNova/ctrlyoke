import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ShortcutKeys } from "@components/shared/ShortcutKeys";

describe("ShortcutKeys", () => {
  it.each([
    ["Option+Enter", "⌥+⏎"],
    ["Ctrl+Option+Shift+Enter", "CTRL+⌥+⇧+⏎"],
    ["Ctrl+Alt+Shift+Enter", "CTRL+ALT+⇧+⏎"],
  ])("draws %s as %s", (shortcut, drawn) => {
    const { container } = render(<ShortcutKeys shortcut={shortcut} />);
    expect(container.textContent).toBe(drawn);
  });

  it("is hidden on touchscreens", () => {
    const { container } = render(<ShortcutKeys shortcut="Alt+Enter" />);
    expect(container.querySelector("kbd")).toHaveClass("pointer-coarse:hidden");
  });
});
