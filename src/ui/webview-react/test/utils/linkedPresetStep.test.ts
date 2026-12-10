import { describe, expect, it } from "vitest";
import { buildLinkedPresetStep } from "@utils/linkedPresetStep";
import type { StepPreset } from "@root/types/CtrlYokeTypes";

describe("buildLinkedPresetStep", () => {
  it("links a preset named constructor despite Object.prototype", () => {
    const preset: StepPreset = { step: { prompt: "run" } };
    const linked = buildLinkedPresetStep({
      name: "constructor",
      preset,
      stepPresets: { other: { step: { prompt: "other" } } },
    });

    expect(linked?.step).toMatchObject({ presetLink: expect.any(Object) });
    expect(
      (linked?.step as { presetLink?: { preset?: string } }).presetLink
    ).toMatchObject({ preset: "constructor" });
    expect(linked?.patch.stepPresets).toEqual({ constructor: preset });
  });
});
