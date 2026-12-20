import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  HiddenFromAgentsChip,
  type McpFlagged,
  PresetMcpCheckbox,
  UnusedPresetsActions,
  UnusedPresetsMarker,
  UNUSED_HIDDEN_PRESET_MESSAGE,
  unusedHiddenPresetNames,
  unusedHiddenPresetWarning,
  withMcp,
  withoutPresets,
} from "@components/shared/PresetMcpControls";

afterEach(cleanup);

interface Sample extends McpFlagged {
  a?: number;
  x?: number;
}

describe("withMcp", () => {
  it("writes mcp: false only when unavailable and removes the key otherwise", () => {
    expect(withMcp<Sample>({ a: 1 }, false)).toEqual({ a: 1, mcp: false });
    const back = withMcp<Sample>({ a: 1, mcp: false }, true);
    expect(back).toEqual({ a: 1 });
    expect("mcp" in back).toBe(false);
  });
});

describe("unused hidden warning", () => {
  it("applies only to mcp: false presets with no uses", () => {
    expect(unusedHiddenPresetWarning({ mcp: false }, 0)).toBe(
      UNUSED_HIDDEN_PRESET_MESSAGE
    );
    expect(unusedHiddenPresetWarning({ mcp: false }, 1)).toBeUndefined();
    expect(unusedHiddenPresetWarning({}, 0)).toBeUndefined();
    expect(unusedHiddenPresetWarning({ mcp: true }, 0)).toBeUndefined();
  });

  it("lists the names with the warning", () => {
    expect(
      unusedHiddenPresetNames(
        { a: { mcp: false }, b: { mcp: false }, c: {} },
        { b: 2 }
      )
    ).toEqual(["a"]);
    expect(unusedHiddenPresetNames({ a: { mcp: false } })).toEqual(["a"]);
  });

  it("withoutPresets drops only the named entries", () => {
    expect(withoutPresets({ a: 1, b: 2 }, ["a"])).toEqual({ b: 2 });
    expect(withoutPresets(undefined, ["a"])).toEqual({});
  });
});

describe("PresetMcpCheckbox", () => {
  it("reports the new preset on change", () => {
    const onChange = vi.fn();
    render(
      <PresetMcpCheckbox<Sample>
        name="p"
        preset={{ x: 1 }}
        readOnly={false}
        onChange={onChange}
      />
    );
    const box = screen.getByLabelText("Available to agents (MCP) for p");
    expect(box).toBeChecked();
    fireEvent.click(box);
    expect(onChange).toHaveBeenCalledWith({ x: 1, mcp: false });
  });

  it("is disabled and shows the flag when read-only", () => {
    render(
      <PresetMcpCheckbox
        name="p"
        preset={{ mcp: false }}
        readOnly
        onChange={() => undefined}
      />
    );
    const box = screen.getByLabelText("Available to agents (MCP) for p");
    expect(box).not.toBeChecked();
    expect(box).toBeDisabled();
  });
});

describe("HiddenFromAgentsChip", () => {
  it("renders only for mcp: false", () => {
    const { rerender } = render(<HiddenFromAgentsChip preset={{}} />);
    expect(screen.queryByText("Hidden from agents")).toBeNull();
    rerender(<HiddenFromAgentsChip preset={{ mcp: false }} />);
    expect(screen.getByText("Hidden from agents")).toBeTruthy();
  });
});

describe("UnusedPresetsActions", () => {
  it("renders nothing without names", () => {
    const { container } = render(
      <UnusedPresetsActions names={[]} onRemove={() => undefined} />
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("shows the count and removes exactly the counted names", () => {
    const onRemove = vi.fn();
    render(<UnusedPresetsActions names={["a", "b"]} onRemove={onRemove} />);
    expect(
      screen.getByTestId("unused-presets-warning-count")
    ).toHaveTextContent("2 warnings");
    fireEvent.click(screen.getByRole("button", { name: "Remove unused" }));
    expect(onRemove).toHaveBeenCalledWith(["a", "b"]);
  });
});

describe("UnusedPresetsMarker", () => {
  it("renders nothing for zero and names the count otherwise", () => {
    const { container, rerender } = render(<UnusedPresetsMarker count={0} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<UnusedPresetsMarker count={3} />);
    expect(screen.getByRole("img", { name: "3 warnings" })).toBeTruthy();
  });
});
