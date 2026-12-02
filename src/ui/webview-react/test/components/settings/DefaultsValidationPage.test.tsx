import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { DefaultsValidationPage } from "@components/settings/defaults/DefaultsValidationPage";
import { SETTING_SCOPES } from "@/types/messages";
import { CTRLYOKE_SETTINGS_DEFAULTS } from "@root/types/CtrlYokeSettings";
import type { FullGlobalSettings } from "@root/types/WebviewMessageTypes";

describe("DefaultsValidationPage reset buttons", () => {
  it("resets the default error behavior setting", () => {
    const onReset = vi.fn();
    const settings: FullGlobalSettings = {
      settings: CTRLYOKE_SETTINGS_DEFAULTS,
      sources: { "defaults.errorBehavior": SETTING_SCOPES.USER },
      isMultiRoot: false,
    };

    render(
      <DefaultsValidationPage
        settings={settings}
        activeScope={SETTING_SCOPES.USER}
        onUpdate={() => undefined}
        onReset={onReset}
      />
    );

    const reset = screen.getByRole("button", {
      name: "Reset Default Error Behavior",
    });
    expect(reset).toBeEnabled();
    fireEvent.click(reset);
    expect(onReset).toHaveBeenCalledWith("defaults.errorBehavior");
  });
});

describe("DefaultsValidationPage quota guard", () => {
  const renderPage = (
    usageGuard: FullGlobalSettings["settings"]["defaults"]["usageGuard"],
    onUpdate = vi.fn()
  ) => {
    const settings: FullGlobalSettings = {
      settings: {
        ...CTRLYOKE_SETTINGS_DEFAULTS,
        defaults: { ...CTRLYOKE_SETTINGS_DEFAULTS.defaults, usageGuard },
      },
      sources: {},
      isMultiRoot: false,
    };
    render(
      <DefaultsValidationPage
        settings={settings}
        activeScope={SETTING_SCOPES.USER}
        onUpdate={onUpdate}
        onReset={() => undefined}
      />
    );
    return onUpdate;
  };

  it("is off by default and turns on at 90%", () => {
    const onUpdate = renderPage(null);
    const toggle = screen.getByRole("checkbox", {
      name: "Enable Default Quota Guard",
    });
    expect(toggle).not.toBeChecked();

    fireEvent.click(toggle);

    expect(onUpdate).toHaveBeenCalledWith("defaults.usageGuard", {
      pauseAtPercentUsed: 90,
    });
  });

  it("edits the default and turns it off with null", () => {
    const onUpdate = renderPage({
      pauseAtPercentUsed: 80,
      fallbackHarnesses: ["copilot-cli"],
    });

    fireEvent.click(
      screen.getByRole("checkbox", { name: "Use Codex as a fallback" })
    );
    expect(onUpdate).toHaveBeenLastCalledWith("defaults.usageGuard", {
      pauseAtPercentUsed: 80,
      fallbackHarnesses: ["copilot-cli", "codex-cli"],
    });

    fireEvent.click(
      screen.getByRole("checkbox", { name: "Enable Default Quota Guard" })
    );
    expect(onUpdate).toHaveBeenLastCalledWith("defaults.usageGuard", null);
  });
});
