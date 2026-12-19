import { describe, expect, it } from "vitest";
import {
  HARNESS_IDS,
  REASONING_EFFORT_UI_LABELS,
} from "@root/types/DashboardConstants";
import { reasoningEffortPickerOptions } from "@utils/reasoningEffortPicker";

const CODEX_MODELS = [
  {
    value: "gpt-6.1-terra",
    label: "GPT-6.1 Terra",
    reasoningEfforts: ["low", "medium", "high", "max"],
    defaultReasoningEffort: "low",
  },
  { value: "plain", label: "Plain" },
];

function labels(
  input: Partial<Parameters<typeof reasoningEffortPickerOptions>[0]>
): string[] {
  return reasoningEffortPickerOptions({
    harness: HARNESS_IDS.CODEX_CLI,
    model: "gpt-6.1-terra",
    models: CODEX_MODELS,
    inherited: undefined,
    current: undefined,
    ...input,
  }).map((option) => option.label);
}

describe("reasoningEffortPickerOptions", () => {
  it("offers the resolved model's levels, with its default on Harness default", () => {
    expect(labels({})).toEqual([
      "None (harness default: Low)",
      "Low",
      "Medium",
      "High",
      "Max",
    ]);
  });

  it("falls back to the harness's levels when the model reports none", () => {
    expect(
      labels({ harness: HARNESS_IDS.CLAUDE_CLI, model: "plain", models: [] })
    ).toEqual([
      "None (harness default)",
      "Low",
      "Medium",
      "High",
      "Extra high",
      "Max",
    ]);
  });

  it("falls back to every known level when neither is known", () => {
    const all = labels({ model: "plain" });
    expect(all).toContain("Ultra");
    expect(all).toContain("Minimal");
  });

  it("offers every known level when the harness is a workflow variable", () => {
    const options = reasoningEffortPickerOptions({
      harness: "${harness}",
      model: undefined,
      models: [],
      inherited: undefined,
      current: undefined,
    });
    expect(options.map((o) => o.value)).toContain("ultra");
    expect(options[0].label).toBe("None (harness default)");
  });

  it("shows none as No reasoning, distinct from Harness default", () => {
    const options = reasoningEffortPickerOptions({
      harness: HARNESS_IDS.COPILOT_CLI,
      model: undefined,
      models: [],
      inherited: undefined,
      current: undefined,
    });
    expect(
      options.find((o) => o.label === REASONING_EFFORT_UI_LABELS.NO_REASONING)
        ?.value
    ).toBe("none");
    expect(options[0].label).toBe("None (harness default)");
  });

  it("names the inherited value in the Inherit option", () => {
    expect(labels({ inherited: "high" })[0]).toBe("Inherit (High)");
    expect(labels({ inherited: null })[0]).toBe("Inherit (Harness default)");
  });

  it("keeps a stored level the model doesn't offer, marked as not offered", () => {
    const options = reasoningEffortPickerOptions({
      harness: HARNESS_IDS.CODEX_CLI,
      model: "gpt-6.1-terra",
      models: CODEX_MODELS,
      inherited: undefined,
      current: "ultra",
    });
    expect(options[options.length - 1]).toEqual({
      value: "ultra",
      label: "Ultra (not offered by this model)",
    });
  });

  it("does not mark an offered level", () => {
    expect(
      labels({ current: "high" }).some((label) => label.includes("not offered"))
    ).toBe(false);
  });
});

describe("reasoningEffortPickerOptions on Antigravity", () => {
  const MODELS = [
    {
      value: "gemini-4-neon",
      label: "Gemini 4 Neon",
      reasoningEfforts: ["low", "medium", "high", "xhigh"],
    },
    {
      value: "gemini-pro-orchestrator",
      label: "Orchestrator",
      reasoningEfforts: [],
    },
  ];
  const pick = (model: string, current?: string | null): string[] =>
    reasoningEffortPickerOptions({
      harness: HARNESS_IDS.ANTIGRAVITY_CLI,
      model,
      models: MODELS,
      inherited: undefined,
      current,
    }).map((option) => option.label);

  it("offers a family's levels", () => {
    expect(pick("gemini-4-neon")).toEqual([
      "None (harness default)",
      "Low",
      "Medium",
      "High",
      "Extra high",
    ]);
  });

  it("offers a stored suffixed ID its family's levels", () => {
    expect(pick("gemini-4-neon-high")).toEqual(pick("gemini-4-neon"));
  });

  it("offers a model with no effort suffix only Harness default", () => {
    expect(pick("gemini-pro-orchestrator")).toEqual(["None (harness default)"]);
  });

  it("still shows a stored level the unsuffixed model doesn't offer, marked", () => {
    expect(pick("gemini-pro-orchestrator", "low")).toEqual([
      "None (harness default)",
      "Low (not offered by this model)",
    ]);
  });
});
