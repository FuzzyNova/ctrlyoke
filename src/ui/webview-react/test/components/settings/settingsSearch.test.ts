import { describe, expect, it } from "vitest";
import {
  GLOBAL_SETTINGS_TABS,
  type GlobalSettingsTab,
} from "@root/types/DashboardConstants";
import { DRAWER_PAGES } from "@/types/drawerPages";
import {
  buildSettingsSearchEntries,
  searchSettingsCatalog,
} from "@components/settings/settingsSearch";
import type { SettingsCatalogEntry } from "@components/settings/settingsCatalog";
import { ALL_TABS } from "@components/settings/settingsTabs";

describe("searchSettingsCatalog", () => {
  it("normalizes dotted paths and hyphenated harness ids", () => {
    expect(
      searchSettingsCatalog("queue.maxSteps", { devEnabled: false }).matches
    ).toContainEqual(expect.objectContaining({ id: "queue.maxSteps" }));
    expect(
      searchSettingsCatalog("claude-cli model", { devEnabled: false }).matches
    ).toContainEqual(
      expect.objectContaining({ id: "defaults.models.claude-cli" })
    );
  });

  it("requires every query token to match", () => {
    expect(
      searchSettingsCatalog("max steps", { devEnabled: false }).matches
    ).toContainEqual(expect.objectContaining({ id: "queue.maxSteps" }));
    expect(
      searchSettingsCatalog("max absent", { devEnabled: false }).matches
    ).toHaveLength(0);
  });

  it("excludes developer entries unless developer settings are enabled", () => {
    expect(
      searchSettingsCatalog("snapshot button", { devEnabled: false }).matches
    ).toHaveLength(0);
    expect(
      searchSettingsCatalog("snapshot button", { devEnabled: true }).matches
    ).toContainEqual(
      expect.objectContaining({ id: "developer.showUXSnapshotButton" })
    );
  });

  it("searches generated harness context and keywords", () => {
    expect(
      searchSettingsCatalog("claude code model", { devEnabled: false }).matches
    ).toContainEqual(
      expect.objectContaining({ id: "defaults.models.claude-cli" })
    );
    expect(
      searchSettingsCatalog("extra args", { devEnabled: false }).matches
    ).toContainEqual(
      expect.objectContaining({ id: "defaults.additionalArgs.claude-cli" })
    );
  });

  it("returns tab and Workflow Defaults page counts", () => {
    const result = searchSettingsCatalog("model", { devEnabled: false });
    // Six per-harness model rows and the section that introduces them.
    expect(result.countsByTab.get(GLOBAL_SETTINGS_TABS.WORKFLOW)).toBe(7);
    expect(result.countsByPage.get(DRAWER_PAGES.HARNESS)).toBe(7);
    expect(
      [...result.countsByTab.values()].reduce((sum, count) => sum + count, 0)
    ).toBe(result.matches.length);
  });

  it("keeps matches in tab order and preserves catalog order within a tab", () => {
    const result = searchSettingsCatalog("terminal", { devEnabled: true });
    const tabRank = new Map<GlobalSettingsTab, number>(
      ALL_TABS.map((tab, index) => [tab.id, index])
    );
    const ranks = result.matches.map((entry) => tabRank.get(entry.tab)!);
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
    // The terminal toggles moved from Execution to the Terminal tab.
    expect(
      result.matches.find(
        (entry) => entry.id === "execution.closeTerminalOnComplete"
      )?.tab
    ).toBe(GLOBAL_SETTINGS_TABS.TERMINAL);
    expect(
      result.matches.findIndex((entry) => entry.id === "terminal.fontSize")
    ).toBeLessThan(
      result.matches.findIndex((entry) => entry.id === "terminal.cursorStyle")
    );
  });

  it("treats an empty or whitespace-only query as inactive", () => {
    for (const query of ["", "  \t  "]) {
      const result = searchSettingsCatalog(query, { devEnabled: true });
      expect(result.tokens).toEqual([]);
      expect(result.matches).toEqual([]);
      expect(result.matchIds.size).toBe(0);
      expect(result.countsByTab.size).toBe(0);
      expect(result.countsByPage.size).toBe(0);
    }
  });

  it("finds each moved control on its new Workflow Defaults page", () => {
    const pageOf = (query: string, id: string) =>
      searchSettingsCatalog(query, { devEnabled: false }).matches.find(
        (match) => match.id === id
      )?.page;
    // Session settings moved from Context to Harness.
    expect(pageOf("resume session", "defaults.resumeSession")).toBe(
      DRAWER_PAGES.HARNESS
    );
    expect(pageOf("prior context", "defaults.priorContext")).toBe(
      DRAWER_PAGES.HARNESS
    );
    // Every preset catalog is on Definitions.
    expect(
      pageOf("condition presets", "landmark:definitions.conditionPresets")
    ).toBe(DRAWER_PAGES.DEFINITIONS);
    expect(
      pageOf("worktree presets", "landmark:definitions.worktreePresets")
    ).toBe(DRAWER_PAGES.DEFINITIONS);
    expect(
      pageOf(
        "add step presets to new workflows",
        "landmark:definitions.defaultStepPresets"
      )
    ).toBe(DRAWER_PAGES.DEFINITIONS);
    expect(pageOf("step presets", "landmark:definitions.stepPresets")).toBe(
      DRAWER_PAGES.DEFINITIONS
    );
  });

  it("no longer lists the removed Step Presets settings tab or old landmarks", () => {
    const ids = searchSettingsCatalog("presets", {
      devEnabled: false,
    }).matches.map((match) => match.id);
    expect(ids).not.toContain("landmark:stepPresets.tab");
    expect(ids).not.toContain("landmark:harness.worktreePresets");
    expect(ids).not.toContain("landmark:validation.conditionPresets");
    expect(ALL_TABS.map((tab) => tab.label)).not.toContain("Step Presets");
  });

  it("finds text a page renders outside its catalog entries", () => {
    // Prose inside the custom-shortcuts editor.
    expect(
      searchSettingsCatalog("key combination", { devEnabled: false }).matches
    ).toContainEqual(
      expect.objectContaining({ id: "terminal.mobileCustomShortcuts" })
    );
    // A section heading.
    expect(
      searchSettingsCatalog("terminal appearance", { devEnabled: false })
        .matches[0]
    ).toMatchObject({
      tab: GLOBAL_SETTINGS_TABS.TERMINAL,
      label: "Terminal Appearance",
    });
  });
});

describe("buildSettingsSearchEntries", () => {
  const row = (id: string): SettingsCatalogEntry => ({
    id,
    tab: GLOBAL_SETTINGS_TABS.TERMINAL,
    label: id,
  });

  it("adds rendered text and sections in page order", () => {
    const entries = buildSettingsSearchEntries(
      [row("a"), row("hidden"), row("b")],
      [
        { id: "section:top", tab: GLOBAL_SETTINGS_TABS.TERMINAL, label: "Top" },
        { id: "a", tab: GLOBAL_SETTINGS_TABS.TERMINAL, text: "extra words" },
        {
          id: "section:mid",
          tab: GLOBAL_SETTINGS_TABS.TERMINAL,
          label: "Mid",
        },
        { id: "b", tab: GLOBAL_SETTINGS_TABS.TERMINAL },
      ]
    );
    // An unrendered catalog entry stays right after the entry before it.
    expect(entries.map((entry) => entry.id)).toEqual([
      "section:top",
      "a",
      "hidden",
      "section:mid",
      "b",
    ]);
    expect(entries[1]).toMatchObject({ id: "a", text: "extra words" });
    expect(entries[0]).toMatchObject({ label: "Top" });
  });

  it("keeps developer-tab sections developer-only", () => {
    const [entry] = buildSettingsSearchEntries(
      [],
      [{ id: "section:x", tab: GLOBAL_SETTINGS_TABS.DEVELOPER, label: "X" }]
    );
    expect(entry.devOnly).toBe(true);
  });
});
