/**
 * The Resume Session footer icon is tinted by the effective value (green
 * resume, orange new session, purple final step) and dimmed only while
 * inherited.
 */
import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { ContextQuickPicker } from "@components/editor/ContextQuickPicker";
import { useEditorStore } from "@store/editorStore";
import { useSettingsStore } from "@store/settingsStore";
import { useUiStore } from "@store/uiStore";
import { SESSION_ID_SENTINELS } from "@root/types/DashboardConstants";

function renderIcon(): Element {
  const { container } = render(
    <ContextQuickPicker isNarrow={false} showLabel={true} />
  );
  const icon = container.querySelector(".codicon-history");
  expect(icon).not.toBeNull();
  return icon!;
}

describe("ContextQuickPicker icon", () => {
  beforeEach(() => {
    useEditorStore.getState().resetEditor();
    useSettingsStore.getState().resetSettings();
    useUiStore.getState().resetUi();
  });

  it("tints an inherited new session orange and dims it", () => {
    useSettingsStore.getState().updateWorkflowProperty("resumeSession", false);
    const icon = renderIcon();
    expect(icon).toHaveClass("text-charts-orange", "opacity-40");
  });

  it("tints an inherited resume green and dims it", () => {
    useSettingsStore.getState().updateWorkflowProperty("resumeSession", true);
    const icon = renderIcon();
    expect(icon).toHaveClass("text-charts-green", "opacity-40");
  });

  it("tints an overridden final-step session purple without dimming", () => {
    useEditorStore.getState().setProperty("resumeSession", true);
    useEditorStore
      .getState()
      .setProperty("sessionId", SESSION_ID_SENTINELS.FINAL_STEP);
    const icon = renderIcon();
    expect(icon).toHaveClass("text-charts-purple");
    expect(icon).not.toHaveClass("opacity-40");
  });
});
