import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { DefaultsDefinitionsPage } from "@components/settings/defaults/DefaultsDefinitionsPage";
import { SETTING_SCOPES } from "@/types/messages";
import { CTRLYOKE_SETTINGS_DEFAULTS } from "@root/types/CtrlYokeSettings";
import type { FullGlobalSettings } from "@root/types/WebviewMessageTypes";

describe("DefaultsDefinitionsPage", () => {
  it("shows the variables note followed by the condition, worktree and step catalogs", () => {
    const settings: FullGlobalSettings = {
      settings: CTRLYOKE_SETTINGS_DEFAULTS,
      sources: {},
      isMultiRoot: false,
    };
    render(
      <DefaultsDefinitionsPage
        settings={settings}
        activeScope={SETTING_SCOPES.USER}
        onUpdate={() => {}}
        onReset={() => {}}
      />
    );

    expect(
      screen.getByText("Variables are set on each workflow.")
    ).toBeInTheDocument();
    const condition = screen.getByText("Condition Presets");
    const worktree = screen.getByText("Worktree presets");
    const step = screen.getByText("Step presets");
    expect(
      condition.compareDocumentPosition(worktree) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(
      worktree.compareDocumentPosition(step) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });
});
