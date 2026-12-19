import { describe, expect, it } from "vitest";
import { HARNESS_IDS } from "@root/types/DashboardConstants";
import { modelWarning } from "@utils/dropdownValidation";

describe("modelWarning on Antigravity", () => {
  const options = [{ value: "gemini-4-neon", label: "Gemini 4 Neon" }];

  it("accepts a stored suffixed ID whose family is listed", () => {
    expect(
      modelWarning("gemini-4-neon-high", HARNESS_IDS.ANTIGRAVITY_CLI, options)
    ).toBeNull();
  });

  it("still warns for an unknown model, and for a suffix on another harness", () => {
    expect(
      modelWarning("gemini-9-x-high", HARNESS_IDS.ANTIGRAVITY_CLI, options)
    ).not.toBeNull();
    expect(
      modelWarning("gemini-4-neon-high", HARNESS_IDS.CODEX_CLI, options)
    ).not.toBeNull();
  });
});
