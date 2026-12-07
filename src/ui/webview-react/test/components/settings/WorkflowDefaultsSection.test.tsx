import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkflowDefaultsSection } from "@components/settings/WorkflowDefaultsSection";
import { SETTING_SCOPES } from "@/types/messages";
import { DRAWER_PAGES, type DrawerPage } from "@/types/drawerPages";
import { CTRLYOKE_SETTINGS_DEFAULTS } from "@root/types/CtrlYokeSettings";
import type { FullGlobalSettings } from "@root/types/WebviewMessageTypes";

afterEach(cleanup);

function renderPage(activePage: DrawerPage) {
  const settings: FullGlobalSettings = {
    settings: CTRLYOKE_SETTINGS_DEFAULTS,
    sources: {},
    isMultiRoot: false,
  };
  return render(
    <WorkflowDefaultsSection
      settings={settings}
      activeScope={SETTING_SCOPES.USER}
      onUpdate={vi.fn()}
      onReset={vi.fn()}
      activePage={activePage}
      onPageChange={vi.fn()}
    />
  );
}

const landmark = (id: string) =>
  document.querySelector(`[data-settings-search-id="${id}"]`);

describe("WorkflowDefaultsSection", () => {
  it("has the six tabs with Definitions second and no Context tab", () => {
    renderPage(DRAWER_PAGES.HARNESS);
    expect(
      screen.getAllByRole("tab").map((tab) => tab.getAttribute("aria-label"))
    ).toEqual([
      "Harness",
      "Definitions",
      "Validation",
      "MCP",
      "Hooks",
      "Permissions",
    ]);
  });

  it("holds the Session defaults on the Harness page, not the worktree presets card", () => {
    renderPage(DRAWER_PAGES.HARNESS);
    expect(screen.getByText("Session Defaults")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Reset Resume existing session" })
    ).toBeInTheDocument();
    expect(landmark("landmark:definitions.worktreePresets")).toBeNull();
  });

  it("titles the Definitions page 'Definitions' and holds the three preset libraries", () => {
    renderPage(DRAWER_PAGES.DEFINITIONS);
    expect(
      screen.getByRole("heading", { level: 2, name: "Definitions" })
    ).toBeInTheDocument();
    expect(
      screen.getByText("Variables are set on each workflow.")
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Presets" })
    ).toBeInTheDocument();
    const order = [
      "landmark:definitions.conditionPresets",
      "landmark:definitions.worktreePresets",
      "landmark:definitions.stepPresets",
    ].map((id) => landmark(id));
    expect(order.every(Boolean)).toBe(true);
    expect(
      order[0]!.compareDocumentPosition(order[1]!) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(
      order[1]!.compareDocumentPosition(order[2]!) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it("no longer holds the condition presets card on the Validation page", () => {
    renderPage(DRAWER_PAGES.VALIDATION);
    expect(landmark("landmark:definitions.conditionPresets")).toBeNull();
    expect(
      screen.getByRole("heading", { level: 2, name: "Validation Defaults" })
    ).toBeInTheDocument();
  });
});
