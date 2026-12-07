import { describe, expect, it } from "vitest";
import {
  CONDITION_SOURCE_KINDS,
  conditionSourceFromValue,
  conditionSourceOf,
  conditionSourceToValue,
  customizeReference,
  fittingPresets,
  referenceWarning,
} from "@utils/conditionPresetUi";
import type { ConditionPreset } from "@root/types/CtrlYokeTypes";
import {
  CONDITION_PRESET_USED_AS,
  CONDITION_USE_SITES,
} from "@root/types/DashboardConstants";

const conditions: Record<string, ConditionPreset> = {
  committed: {
    usedAs: CONDITION_PRESET_USED_AS.END_CONDITION,
    script: "git status --porcelain",
    operator: "isEmpty",
    retryPrompt: "Commit.",
    maxRetries: 2,
  },
  cleanTree: {
    usedAs: CONDITION_PRESET_USED_AS.PRE_CONDITION,
    script: "git status --porcelain",
  },
  typecheck: {
    usedAs: CONDITION_PRESET_USED_AS.ANY,
    script: "npm run typecheck",
    onFail: "stopWorkflow",
  },
  withParam: {
    usedAs: CONDITION_PRESET_USED_AS.ANY,
    script: "test -f $FILE",
    onFail: "stopWorkflow",
    params: ["FILE"],
    env: { A: "1" },
  },
};

describe("conditionPresetUi", () => {
  it("lists only the presets whose usedAs fits the use site", () => {
    const names = (site: Parameters<typeof fittingPresets>[1]) =>
      fittingPresets(conditions, site).map(([name]) => name);
    expect(names(CONDITION_USE_SITES.END_CONDITION)).toEqual([
      "committed",
      "typecheck",
      "withParam",
    ]);
    expect(names(CONDITION_USE_SITES.PRE_CONDITION)).toEqual([
      "cleanTree",
      "typecheck",
      "withParam",
    ]);
    expect(names(CONDITION_USE_SITES.SCRIPT_STEP)).toEqual([
      "typecheck",
      "withParam",
    ]);
    expect(
      fittingPresets(undefined, CONDITION_USE_SITES.END_CONDITION)
    ).toEqual([]);
  });

  it("round-trips select values, keeping a preset named like a sentinel apart", () => {
    for (const source of [
      { kind: CONDITION_SOURCE_KINDS.INHERIT },
      { kind: CONDITION_SOURCE_KINDS.NONE },
      { kind: CONDITION_SOURCE_KINDS.CUSTOM },
      { kind: CONDITION_SOURCE_KINDS.MIXED },
      { kind: CONDITION_SOURCE_KINDS.PRESET, name: "none" },
      { kind: CONDITION_SOURCE_KINDS.PRESET, name: "custom" },
    ] as const) {
      expect(conditionSourceFromValue(conditionSourceToValue(source))).toEqual(
        source
      );
    }
  });

  it("derives the source of a stored value", () => {
    expect(conditionSourceOf(undefined).kind).toBe(
      CONDITION_SOURCE_KINDS.INHERIT
    );
    expect(conditionSourceOf(null).kind).toBe(CONDITION_SOURCE_KINDS.NONE);
    expect(conditionSourceOf({ script: "x" }).kind).toBe(
      CONDITION_SOURCE_KINDS.CUSTOM
    );
    expect(conditionSourceOf({ use: "committed" })).toEqual({
      kind: CONDITION_SOURCE_KINDS.PRESET,
      name: "committed",
    });
  });

  it("warns for a missing preset and for one that doesn't fit", () => {
    expect(
      referenceWarning(
        { use: "ghost" },
        conditions,
        CONDITION_USE_SITES.END_CONDITION
      )
    ).toBe("Preset 'ghost' isn't defined in this workflow");
    expect(
      referenceWarning(
        { use: "committed" },
        conditions,
        CONDITION_USE_SITES.PRE_CONDITION
      )
    ).toBe("Preset 'committed' can't be used as a pre-condition");
    expect(
      referenceWarning(
        { use: "committed" },
        conditions,
        CONDITION_USE_SITES.END_CONDITION
      )
    ).toBeUndefined();
    // A missing param is the summary's to report, not the select's.
    expect(
      referenceWarning(
        { use: "withParam" },
        conditions,
        CONDITION_USE_SITES.END_CONDITION
      )
    ).toBeUndefined();
  });

  it("customizes into a plain condition without usedAs or params", () => {
    expect(
      customizeReference(
        { use: "withParam", params: { FILE: "a.txt" } },
        conditions,
        CONDITION_USE_SITES.PRE_CONDITION
      )
    ).toEqual({
      script: "test -f $FILE",
      onFail: "stopWorkflow",
      env: { A: "1", FILE: "a.txt" },
    });
  });

  it("customizes with the reference's overrides applied", () => {
    const result = customizeReference(
      { use: "committed", retryPrompt: "Mine", maxRetries: 1 },
      conditions,
      CONDITION_USE_SITES.END_CONDITION
    );
    expect(result).toMatchObject({
      script: "git status --porcelain",
      retryPrompt: "Mine",
      maxRetries: 1,
    });
    expect(result).not.toHaveProperty("usedAs");
  });

  it("preserves retry overrides when resolution falls back", () => {
    expect(
      customizeReference(
        {
          use: "withParam",
          retryPrompt: "retry",
          passRetryPrompt: "pass",
          maxRetries: 1,
        },
        conditions,
        CONDITION_USE_SITES.END_CONDITION
      )
    ).toMatchObject({
      retryPrompt: "retry",
      passRetryPrompt: "pass",
      maxRetries: 1,
    });
  });

  it("uses the settings retry default when resolving", () => {
    expect(
      customizeReference(
        { use: "typecheck", maxRetries: 1 },
        conditions,
        CONDITION_USE_SITES.END_CONDITION,
        3
      )
    ).toMatchObject({ maxRetries: 1 });
  });

  it("drops the preset's mcp flag when customizing", () => {
    const hidden = {
      ...conditions,
      withParam: { ...conditions.withParam, mcp: false },
    };
    // Resolved and fallback (missing param) paths both strip it.
    for (const params of [{ FILE: "a.txt" }, undefined]) {
      expect(
        customizeReference(
          { use: "withParam", ...(params ? { params } : {}) },
          hidden,
          CONDITION_USE_SITES.END_CONDITION
        )
      ).not.toHaveProperty("mcp");
    }
  });

  it("still customizes when a param is not yet filled in", () => {
    const result = customizeReference(
      { use: "withParam" },
      conditions,
      CONDITION_USE_SITES.END_CONDITION
    );
    expect(result).toMatchObject({ script: "test -f $FILE", env: { A: "1" } });
    expect(result).not.toHaveProperty("params");
    expect(
      customizeReference(
        { use: "ghost" },
        conditions,
        CONDITION_USE_SITES.END_CONDITION
      )
    ).toBeUndefined();
  });
});
