import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { SubagentStrip } from "@components/output/SubagentStrip";
import { SUBAGENT_LABEL_HEIGHT } from "@utils/outputRows";

describe("SubagentStrip", () => {
  it("shows the name and short handle, and is not hidden from assistive tech", () => {
    const { container } = render(
      <SubagentStrip label="Alpha" ordinal="3.1" onHiddenChange={vi.fn()} />
    );
    expect(container.textContent).toContain("Subagent: Alpha");
    expect(container.textContent).toContain("#3.1");
    expect(container.querySelector("[aria-hidden]")).toBeNull();
  });

  it("hides on click with an accessible name that names the subagent", () => {
    const onHiddenChange = vi.fn();
    render(
      <SubagentStrip
        label="Alpha"
        ordinal="3"
        onHiddenChange={onHiddenChange}
      />
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Hide output of subagent Alpha" })
    );
    expect(onHiddenChange).toHaveBeenCalledWith(true);
  });

  it("reads hidden and offers Show subagent", () => {
    const onHiddenChange = vi.fn();
    const { container } = render(
      <SubagentStrip label="Alpha" hidden onHiddenChange={onHiddenChange} />
    );
    expect(container.textContent).toContain("· hidden");
    fireEvent.click(
      screen.getByRole("button", { name: "Show subagent Alpha" })
    );
    expect(onHiddenChange).toHaveBeenCalledWith(false);
  });

  it("keeps one fixed height in both states", () => {
    const { container, rerender } = render(
      <SubagentStrip label="Alpha" onHiddenChange={vi.fn()} />
    );
    const height = `${SUBAGENT_LABEL_HEIGHT}px`;
    expect(container.firstElementChild).toHaveStyle({ height });
    rerender(<SubagentStrip label="Alpha" hidden onHiddenChange={vi.fn()} />);
    expect(container.firstElementChild).toHaveStyle({ height });
  });

  it("has no button in a sticky copy or without a handler", () => {
    const { rerender } = render(
      <SubagentStrip label="Alpha" onHiddenChange={vi.fn()} isStickyCopy />
    );
    expect(screen.queryByRole("button")).toBeNull();
    rerender(<SubagentStrip label="Alpha" />);
    expect(screen.queryByRole("button")).toBeNull();
  });
});
