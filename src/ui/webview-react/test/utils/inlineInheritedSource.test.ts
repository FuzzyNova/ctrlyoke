import { describe, expect, it } from "vitest";
import { inheritedValueSourceLabel } from "@utils/inlineInheritedSource";

const frames = [{ label: "Step 2" }, { label: "Step 3" }];

describe("inheritedValueSourceLabel", () => {
  it("falls back to settings when no ancestor supplies the key", () => {
    expect(inheritedValueSourceLabel(null, "model", frames)).toBe(
      "from settings"
    );
    expect(inheritedValueSourceLabel({}, "model", frames)).toBe(
      "from settings"
    );
  });

  it("calls the immediate parent 'parent'", () => {
    expect(
      inheritedValueSourceLabel(
        { model: { value: "m", fromDepth: 1 } },
        "model",
        frames
      )
    ).toBe("from parent");
    expect(
      inheritedValueSourceLabel(
        { model: { value: "m", fromDepth: 0 } },
        "model",
        frames.slice(0, 1)
      )
    ).toBe("from parent");
  });

  it("names a further ancestor by its breadcrumb label", () => {
    const three = [...frames, { label: "Step 4" }];
    expect(
      inheritedValueSourceLabel(
        { model: { value: "m", fromDepth: 1 } },
        "model",
        three
      )
    ).toBe("from Step 2");
    expect(
      inheritedValueSourceLabel(
        { model: { value: "m", fromDepth: 0 } },
        "model",
        three
      )
    ).toBe("from Parent");
  });
});
