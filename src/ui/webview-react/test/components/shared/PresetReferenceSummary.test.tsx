import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useUiStore } from "@store/uiStore";
import { PresetReferenceSummary } from "@components/shared/PresetReferenceSummary";
import type {
  ConditionPreset,
  ConditionPresetReference,
} from "@root/types/CtrlYokeTypes";
import {
  CONDITION_PRESET_USED_AS,
  CONDITION_USE_SITES,
} from "@root/types/DashboardConstants";

const conditions: Record<string, ConditionPreset> = {
  committed: {
    usedAs: CONDITION_PRESET_USED_AS.END_CONDITION,
    script: "git status --porcelain",
    compareSource: "stdout",
    operator: "isEmpty",
    maxRetries: 2,
    retryPrompt: "Commit your work.",
    passRetryPrompt: "Check again.",
  },
  cleanTree: {
    usedAs: CONDITION_PRESET_USED_AS.PRE_CONDITION,
    script: "git status --porcelain",
    onFail: "stopWorkflow",
  },
  needsFile: {
    usedAs: CONDITION_PRESET_USED_AS.ANY,
    script: "test -f $FILE",
    onFail: "stopWorkflow",
    params: ["FILE"],
    env: { A: "1" },
  },
};

beforeEach(() => {
  (window.vscodeApi?.postMessage as ReturnType<typeof vi.fn>)?.mockClear();
});
afterEach(cleanup);

function renderSummary(
  reference: ConditionPresetReference,
  site: Parameters<
    typeof PresetReferenceSummary
  >[0]["site"] = CONDITION_USE_SITES.END_CONDITION
) {
  const onChange = vi.fn();
  const onCustomize = vi.fn();
  render(
    <PresetReferenceSummary
      reference={reference}
      conditions={conditions}
      site={site}
      onChange={onChange}
      onCustomize={onCustomize}
      idPrefix="t"
    />
  );
  return { onChange, onCustomize };
}

describe("PresetReferenceSummary", () => {
  it("summarizes the preset: script, comparison, actions and retry limit", () => {
    renderSummary({ use: "committed" });
    expect(screen.getByTestId("t-preset-script")).toHaveTextContent(
      "git status --porcelain"
    );
    expect(screen.getByText(/Passes when stdout/)).toBeInTheDocument();
    expect(
      screen.getByText(/On pass: continue · On fail: retry · Retries up to 2/)
    ).toBeInTheDocument();
  });

  it("renders nothing for a preset the workflow lacks", () => {
    const { onChange } = renderSummary({ use: "ghost" });
    expect(screen.queryByTestId("t-preset-summary")).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("shows the preset's values as placeholders for the end-condition overrides", () => {
    renderSummary({ use: "committed" });
    expect(screen.getByLabelText("Retry Prompt")).toHaveAttribute(
      "placeholder",
      "Commit your work."
    );
    expect(screen.getByLabelText("Pass Retry Prompt")).toHaveAttribute(
      "placeholder",
      "Check again."
    );
    expect(screen.getByLabelText("Max Retries")).toHaveAttribute(
      "placeholder",
      "2"
    );
  });

  it("writes an override into the reference and removes it when cleared", () => {
    const { onChange } = renderSummary({ use: "committed" });
    const prompt = screen.getByLabelText("Retry Prompt");
    fireEvent.change(prompt, { target: { value: "Mine" } });
    fireEvent.blur(prompt);
    expect(onChange).toHaveBeenLastCalledWith({
      use: "committed",
      retryPrompt: "Mine",
    });

    cleanup();
    const second = renderSummary({ use: "committed", retryPrompt: "Mine" });
    const again = screen.getByLabelText("Retry Prompt");
    fireEvent.change(again, { target: { value: "" } });
    fireEvent.blur(again);
    expect(second.onChange).toHaveBeenLastCalledWith({ use: "committed" });
  });

  it("caps maxRetries at the preset's budget", () => {
    const { onChange } = renderSummary({ use: "committed" });
    const input = screen.getByLabelText("Max Retries");
    expect(input).toHaveAttribute("max", "2");
    fireEvent.change(input, { target: { value: "9" } });
    fireEvent.blur(input);
    expect(onChange).toHaveBeenLastCalledWith({
      use: "committed",
      maxRetries: 2,
    });
  });

  it("offers no retry overrides on a pre-condition", () => {
    renderSummary({ use: "cleanTree" }, CONDITION_USE_SITES.PRE_CONDITION);
    expect(screen.queryByLabelText("Retry Prompt")).toBeNull();
    expect(screen.queryByLabelText("Max Retries")).toBeNull();
    expect(screen.getByText(/On fail: stopWorkflow/)).toBeInTheDocument();
  });

  it("asks for each declared param and writes the value into the reference", () => {
    const { onChange } = renderSummary(
      { use: "needsFile" },
      CONDITION_USE_SITES.PRE_CONDITION
    );
    expect(
      screen.getByText("Every param is required before this preset can run.")
    ).toBeInTheDocument();
    const input = screen.getByLabelText("FILE");
    expect(input).toBeRequired();
    fireEvent.change(input, { target: { value: "a.txt" } });
    fireEvent.blur(input);
    expect(onChange).toHaveBeenLastCalledWith({
      use: "needsFile",
      params: { FILE: "a.txt" },
    });
  });

  it("hides the missing-param note once every param has a value", () => {
    renderSummary(
      { use: "needsFile", params: { FILE: "a.txt" } },
      CONDITION_USE_SITES.PRE_CONDITION
    );
    expect(screen.queryByText(/Every param is required/)).toBeNull();
  });

  it("customizes into a plain condition with params in env", () => {
    const { onCustomize, onChange } = renderSummary(
      { use: "needsFile", params: { FILE: "a.txt" } },
      CONDITION_USE_SITES.PRE_CONDITION
    );
    fireEvent.click(screen.getByRole("button", { name: /Customize/ }));
    expect(onCustomize).toHaveBeenCalledWith({
      script: "test -f $FILE",
      onFail: "stopWorkflow",
      env: { A: "1", FILE: "a.txt" },
    });
    expect(onChange).not.toHaveBeenCalled();
  });

  it.each([CONDITION_USE_SITES.PRE_CONDITION, CONDITION_USE_SITES.SCRIPT_STEP])(
    "disables customization for an incompatible preset at %s",
    (site) => {
      renderSummary({ use: "committed" }, site);
      expect(screen.getByRole("button", { name: /Customize/ })).toBeDisabled();
      expect(screen.getByRole("button", { name: /Customize/ })).toHaveAttribute(
        "title",
        expect.stringContaining("can't be used")
      );
    }
  );

  it("opens the workflow presets from Edit preset", () => {
    renderSummary({ use: "committed" });
    fireEvent.click(screen.getByRole("button", { name: /Edit preset/ }));
    expect(useUiStore.getState().conditionPresetRevealRequest?.name).toBe(
      "committed"
    );
    expect(useUiStore.getState().settingsCollapsed).toBe(false);
  });
});
