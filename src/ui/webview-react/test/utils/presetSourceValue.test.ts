import { describe, expect, it } from "vitest";
import {
  presetNameFromOptionValue,
  presetOptionValue,
} from "@utils/presetSourceValue";

describe("presetSourceValue", () => {
  it("round-trips a preset name, including sentinel-looking names", () => {
    for (const name of ["lane", "none", "managed", "custom"]) {
      expect(presetNameFromOptionValue(presetOptionValue(name))).toBe(name);
    }
  });

  it("returns undefined for a sentinel entry", () => {
    expect(presetNameFromOptionValue("managed")).toBeUndefined();
    expect(presetNameFromOptionValue("inherit")).toBeUndefined();
  });
});
