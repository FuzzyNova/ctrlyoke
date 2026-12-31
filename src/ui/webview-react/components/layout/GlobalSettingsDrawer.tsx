import {
  GLOBAL_SETTINGS_TABS,
  KEYBOARD_KEYS,
  DASHBOARD_HOST_CAPABILITIES,
  SETTING_PATHS,
  WITHHELD_SETTING_STATE_LABELS,
  type WithheldSettingState,
} from "@root/types/DashboardConstants";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useUiStore } from "@store/uiStore";
import { useSettingsStore } from "@store/settingsStore";
import { useVsCodeApi } from "@hooks/useVsCodeApi";
import { useElementNarrow } from "@hooks/useElementNarrow";
import {
  MESSAGE_TYPES,
  SETTING_SCOPES,
  type SettingWriteScope,
} from "@/types/messages";
import { openSettingsFile } from "@utils/contextReferenceActions";
import { GlobalSettingsVerticalTabBar } from "./GlobalSettingsVerticalTabBar";
import { SettingsSearchBar } from "./SettingsSearchBar";
import { useSettingsSearch } from "@hooks/useSettingsSearch";
import { SettingsSearchContext } from "../settings/SettingsSearchContext";
import {
  ALL_TABS,
  type GlobalSettingsTab,
  type SettingsTab,
} from "../settings/settingsTabs";
import {
  AboutSection,
  GeneralSection,
  TemplatesSection,
  WorkflowDefaultsSection,
  ExecutionSection,
  WorktreesSection,
  TerminalSection,
  AdvancedSection,
  ServerSection,
  LicenseSection,
  NotificationsSection,
  DeveloperSection,
  AgentSkillsManagerSection,
  McpManagerSection,
  LanguageServersSection,
  CommitSection,
  SecretsSection,
  StatusLineSection,
} from "../settings";
import { StatsUsageSection } from "../settings/stats/StatsUsageSection";
import { ExitButton, ScopeToggle, SETTING_SCOPE_OPTIONS } from "../shared";
import { IconToggleButton } from "../shared/IconToggleButton";
import { Icon } from "../shared/Icon";
import { PageTitle } from "../shared/PageTitle";
import { DRAWER_PAGES, type DrawerPage } from "@/types/drawerPages";
import { isFindShortcut } from "@utils/findShortcut";
import { isDrawerSlideTransitionEnd } from "@utils/drawerTransition";
import { SETTINGS_CATALOG_ENTRIES } from "../settings/settingsCatalog";
import {
  SETTINGS_SEARCH_ANCHOR_SELECTOR,
  SETTINGS_SEARCH_ID_ATTRIBUTE,
  SETTINGS_SEARCH_SECTION_PREFIX,
} from "../settings/settingsSearchAnchors";
import {
  settingsSearchRanges,
  useSettingsSearchHighlights,
} from "@hooks/useSettingsSearchHighlights";
import {
  buildScopeSettingsView,
  findWithheldWorkspaceSetting,
} from "../settings/settingsLayerView";
import { Modal } from "../shared/Modal";
import { Button } from "../shared/Button";
import { newItemsGoToScope } from "../settings/scopeWording";
import {
  SettingsLayerContext,
  type SettingsLayerContextValue,
} from "../settings/SettingsLayerContext";

/** Gap left above a target scrolled to the top of the settings content. */
const SETTINGS_SCROLL_MARGIN_PX = 8;

/**
 * Scroll `target` into view by moving only its `[data-settings-content-scroll]`
 * pane. `Element.scrollIntoView` also scrolls every scrollable ancestor,
 * including the drawer's `overflow: hidden` shells, which slid the whole
 * drawer up under its own header (so it could no longer be closed) and left a
 * blank strip below it.
 *
 * `start` puts the target at the top of the pane; `nearest` scrolls only as
 * far as needed to show it, preferring its top when it is taller than the
 * pane. `focusRect`, when given, is the part of `target` to show instead (the
 * first highlighted word of a long section).
 */
function scrollWithinSettingsContent(
  target: HTMLElement,
  align: "start" | "nearest",
  focusRect?: DOMRect
): void {
  const scroller = target.closest<HTMLElement>(
    "[data-settings-content-scroll]"
  );
  if (!scroller) return;
  const targetRect = focusRect ?? target.getBoundingClientRect();
  const paneRect = scroller.getBoundingClientRect();
  const toTop = targetRect.top - paneRect.top - SETTINGS_SCROLL_MARGIN_PX;
  if (align === "start" || targetRect.top < paneRect.top) {
    scroller.scrollTop += toTop;
    return;
  }
  if (targetRect.bottom > paneRect.bottom) {
    scroller.scrollTop += Math.min(
      targetRect.bottom - paneRect.bottom + SETTINGS_SCROLL_MARGIN_PX,
      toTop
    );
  }
}

export function GlobalSettingsDrawer() {
  const canReloadHost = useUiStore((state) =>
    state.hostCapabilities.includes(DASHBOARD_HOST_CAPABILITIES.reloadHost)
  );
  const vscode = useVsCodeApi();
  const globalSettingsOpen = useUiStore((s) => s.globalSettingsOpen);
  const activeTab = useUiStore((s) => s.globalSettingsActiveTab);
  const setActiveTab = useUiStore((s) => s.setGlobalSettingsTab);
  const closeGlobalSettings = useUiStore((s) => s.closeGlobalSettings);
  const fullSettings = useSettingsStore((s) => s.fullGlobalSettings);
  const withheldWorkspaceSettings = useSettingsStore(
    (s) => s.withheldWorkspaceSettings
  );
  const globalSettingsReadOnly = useSettingsStore(
    (s) => s.globalSettingsReadOnly
  );
  const serverRunning = useSettingsStore((s) => s.serverRunning);
  const dev = useSettingsStore((s) => s.dev);
  const [activePage, setActivePage] = useState<DrawerPage>(
    DRAWER_PAGES.HARNESS
  );
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [drawerRef, isNarrow] = useElementNarrow(580);
  const drawerElementRef = useRef<HTMLDivElement | null>(null);
  const mergedDrawerRef = useCallback(
    (node: HTMLDivElement | null) => {
      drawerElementRef.current = node;
      drawerRef(node);
    },
    [drawerRef]
  );
  const [selectedScope, setActiveScope] = useState<SettingWriteScope>(
    SETTING_SCOPES.USER
  );
  const [pendingReplacement, setPendingReplacement] = useState<{
    path: string;
    value: unknown;
    scope: SettingWriteScope;
    state: WithheldSettingState;
    presetName?: string;
  } | null>(null);
  // In the home directory the workspace file is the user file, so there is
  // only one layer to edit.
  const workspaceLayerSharedWithUser =
    fullSettings?.workspaceLayerSharedWithUser === true;
  const activeScope = workspaceLayerSharedWithUser
    ? SETTING_SCOPES.USER
    : selectedScope;
  // Scalar sections see the active layer's own values (else what it
  // inherits), not the merged result; see buildScopeSettingsView.
  const scopedSettings = useMemo(
    () =>
      fullSettings ? buildScopeSettingsView(fullSettings, activeScope) : null,
    [fullSettings, activeScope]
  );
  const layerContext = useMemo<SettingsLayerContextValue | null>(
    () =>
      fullSettings
        ? {
            full: fullSettings,
            activeScope,
            setActiveScope,
            withheldWorkspaceSettings,
          }
        : null,
    [fullSettings, activeScope, withheldWorkspaceSettings]
  );
  const [shouldRender, setShouldRender] = useState(globalSettingsOpen);
  // Drives the slide transform separately from `globalSettingsOpen` so a fresh
  // mount first paints off-screen (-translate-y-full, above its slot) and only then slides in.
  const [isSlidIn, setIsSlidIn] = useState(false);
  const visibleTabs = ALL_TABS.filter(
    (t: SettingsTab) => !t.devOnly || dev?.enabled
  );
  const effectiveActiveTab = visibleTabs.some((t) => t.id === activeTab)
    ? (activeTab as GlobalSettingsTab)
    : GLOBAL_SETTINGS_TABS.GENERAL;
  const settingsSearch = useSettingsSearch({
    devEnabled: dev?.enabled ?? false,
    activeTab: effectiveActiveTab,
    activePage,
    onTabChange: setActiveTab,
    onPageChange: setActivePage,
  });
  const { close: closeSearch } = settingsSearch;
  useSettingsSearchHighlights(drawerElementRef, {
    enabled: globalSettingsOpen && settingsSearch.isOpen,
    tokens: settingsSearch.result.tokens,
    matchIds: settingsSearch.result.matchIds,
    activeMatchId: settingsSearch.activeMatchId,
  });
  const { isOpen: searchIsOpen, open: openSearch } = settingsSearch;
  const hasSearchQuery = settingsSearch.query.trim().length > 0;
  const hasNoSearchMatches =
    hasSearchQuery && settingsSearch.result.matches.length === 0;
  const closeSettingsSearch = useCallback(() => {
    closeSearch();
    window.requestAnimationFrame(() => {
      document
        .getElementById("settings-search-toggle")
        ?.querySelector("button")
        ?.focus();
    });
  }, [closeSearch]);
  const noSearchMatchesNotice = hasNoSearchMatches && (
    <div role="status" className="px-4 pt-3 text-sm text-description-fg">
      No settings match “{settingsSearch.query}”
    </div>
  );
  const activeTabLabel = visibleTabs.find(
    (t) => t.id === effectiveActiveTab
  )?.label;
  const isFullWidthSettingsTab =
    effectiveActiveTab === GLOBAL_SETTINGS_TABS.MCP_MANAGER ||
    effectiveActiveTab === GLOBAL_SETTINGS_TABS.AGENT_SKILLS_MANAGER ||
    effectiveActiveTab === GLOBAL_SETTINGS_TABS.TEMPLATES ||
    effectiveActiveTab === GLOBAL_SETTINGS_TABS.LANGUAGE_SERVERS;

  useEffect(() => {
    if (!globalSettingsOpen) closeSearch();
  }, [globalSettingsOpen, closeSearch]);

  useEffect(() => {
    if (!globalSettingsOpen) return;
    const handleFindShortcut = (event: KeyboardEvent) => {
      if (!isFindShortcut(event)) return;
      const target = event.target;
      if (target instanceof Element && target.closest(".cm-editor")) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      if (searchIsOpen) {
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      } else {
        openSearch();
      }
    };
    window.addEventListener("keydown", handleFindShortcut, { capture: true });
    return () =>
      window.removeEventListener("keydown", handleFindShortcut, {
        capture: true,
      });
  }, [globalSettingsOpen, searchIsOpen, openSearch]);

  useEffect(() => {
    if (!globalSettingsOpen) {
      setIsSlidIn(false);
      return;
    }
    if (!shouldRender) {
      setShouldRender(true);
      return;
    }
    // The drawer is now mounted at -translate-y-full. Wait two frames so that
    // off-screen position is actually painted before flipping to translate-y-0;
    // otherwise the browser coalesces both styles and the drawer pops in.
    let innerFrame = 0;
    const outerFrame = window.requestAnimationFrame(() => {
      innerFrame = window.requestAnimationFrame(() => setIsSlidIn(true));
    });
    return () => {
      window.cancelAnimationFrame(outerFrame);
      window.cancelAnimationFrame(innerFrame);
    };
  }, [globalSettingsOpen, shouldRender]);

  useEffect(() => {
    if (globalSettingsOpen || !shouldRender) return;

    const timer = window.setTimeout(() => setShouldRender(false), 220);
    return () => window.clearTimeout(timer);
  }, [globalSettingsOpen, shouldRender]);

  // Load settings when opened
  useEffect(() => {
    if (globalSettingsOpen) {
      vscode.postMessage({ type: MESSAGE_TYPES.GLOBAL_SETTINGS_LOAD_REQUEST });
    }
  }, [globalSettingsOpen, vscode]);

  // Escape key to close
  useEffect(() => {
    if (!globalSettingsOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.key !== KEYBOARD_KEYS.ESCAPE) return;
      e.preventDefault();
      if (settingsSearch.isOpen) closeSettingsSearch();
      else closeGlobalSettings();
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [
    globalSettingsOpen,
    closeGlobalSettings,
    closeSettingsSearch,
    settingsSearch.isOpen,
  ]);

  useEffect(() => {
    if (!globalSettingsOpen || !settingsSearch.isOpen || !fullSettings) return;
    if (!settingsSearch.activeMatchId) return;
    const frame = window.requestAnimationFrame(() => {
      const root = drawerElementRef.current;
      if (!root) return;
      const activeMatchId = settingsSearch.activeMatchId;
      if (!activeMatchId) return;
      const findById = (id: string): HTMLElement | undefined =>
        Array.from(
          root.querySelectorAll<HTMLElement>(SETTINGS_SEARCH_ANCHOR_SELECTOR)
        ).find(
          (element) => element.getAttribute(SETTINGS_SEARCH_ID_ATTRIBUTE) === id
        );
      const entry = SETTINGS_CATALOG_ENTRIES.find(
        (candidate) => candidate.id === activeMatchId
      );
      const target =
        findById(activeMatchId) ??
        (entry?.revealedBy ? findById(entry.revealedBy) : undefined);
      if (target) {
        // A section can be taller than the pane: show the word that
        // matched rather than the section's heading.
        const [firstWord] = activeMatchId.startsWith(
          SETTINGS_SEARCH_SECTION_PREFIX
        )
          ? settingsSearchRanges(target, settingsSearch.result.tokens)
          : [];
        const wordRect = firstWord?.getBoundingClientRect();
        scrollWithinSettingsContent(
          target,
          "nearest",
          wordRect && wordRect.height > 0 ? wordRect : undefined
        );
        return;
      }
      const contentScroller = root.querySelector<HTMLElement>(
        "[data-settings-content-scroll]"
      );
      if (contentScroller) contentScroller.scrollTop = 0;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [
    settingsSearch.activeMatchId,
    settingsSearch.result.tokens,
    effectiveActiveTab,
    activePage,
    fullSettings,
    globalSettingsOpen,
    settingsSearch.isOpen,
  ]);

  // "Open library" and similar links elsewhere in the dashboard: switch to the
  // requested sub-page, then scroll the target into view once it has rendered
  // (the drawer mounts, and settings load, after the request is made).
  const revealRequest = useUiStore((s) => s.globalSettingsRevealRequest);
  const revealPage = revealRequest?.page;
  const revealNonce = revealRequest?.nonce;
  useEffect(() => {
    if (revealPage) setActivePage(revealPage);
  }, [revealPage, revealNonce]);
  useEffect(() => {
    if (!revealRequest || !shouldRender || !fullSettings) return;
    if (revealRequest.page && activePage !== revealRequest.page) return;
    const frame = window.requestAnimationFrame(() => {
      const target = Array.from(
        drawerElementRef.current?.querySelectorAll<HTMLElement>(
          SETTINGS_SEARCH_ANCHOR_SELECTOR
        ) ?? []
      ).find(
        (element) =>
          element.getAttribute(SETTINGS_SEARCH_ID_ATTRIBUTE) ===
          revealRequest.id
      );
      if (!target) return;
      scrollWithinSettingsContent(target, "start");
      useUiStore.getState().clearGlobalSettingsRevealRequest();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [
    revealRequest,
    shouldRender,
    fullSettings,
    activePage,
    effectiveActiveTab,
  ]);

  if (!shouldRender) {
    return null;
  }

  function postSettingUpdate(
    path: string,
    value: unknown,
    scope: SettingWriteScope,
    replaceWithheld = false
  ) {
    vscode.postMessage({
      type: MESSAGE_TYPES.UPDATE_GLOBAL_SETTING,
      path,
      value,
      scope,
      ...(replaceWithheld ? { replaceWithheld: true } : {}),
    });
  }

  function handleUpdate(
    path: string,
    value: unknown,
    scope: SettingWriteScope = activeScope
  ) {
    if (globalSettingsReadOnly) return;
    const withheld =
      scope === SETTING_SCOPES.WORKSPACE
        ? findWithheldWorkspaceSetting(withheldWorkspaceSettings, path)
        : undefined;
    if (
      withheld &&
      !path.startsWith(SETTING_PATHS.DEFAULTS_HOOKS) &&
      !path.startsWith(SETTING_PATHS.DEFAULTS_MCP_SERVERS)
    ) {
      const presetName = withheld.entryNames?.find((name) => {
        const entry = `${withheld.settingPath}.${name}`;
        return path === entry || path.startsWith(`${entry}.`);
      });
      setPendingReplacement({
        path,
        value,
        scope,
        state: withheld.state,
        presetName,
      });
      return;
    }
    postSettingUpdate(path, value, scope);
  }

  function handleReset(path: string) {
    if (globalSettingsReadOnly) return;
    vscode.postMessage({
      type: MESSAGE_TYPES.UPDATE_GLOBAL_SETTING,
      path,
      value: undefined,
      scope: activeScope,
    });
  }

  function handleReloadWindow() {
    if (!canReloadHost) {
      window.location.reload();
      return;
    }
    vscode.postMessage({ type: MESSAGE_TYPES.RELOAD_WINDOW });
  }

  const sectionProps = {
    activeScope,
    onUpdate: handleUpdate,
    onReset: handleReset,
  };

  return (
    <div
      ref={mergedDrawerRef}
      className={`cy-touch-text absolute inset-0 flex flex-col z-drawer bg-panel-bg border-t border-panel-border
        transition-transform duration-200 ease-out
        ${isSlidIn ? "translate-y-0" : "-translate-y-full pointer-events-none"}`}
      aria-hidden={!globalSettingsOpen}
      onTransitionEnd={(event) => {
        if (isDrawerSlideTransitionEnd(event) && !globalSettingsOpen) {
          setShouldRender(false);
        }
      }}
    >
      {/* Title bar — always visible, never scrolls */}
      <div className="cy-panel-header justify-between px-2">
        <div className="flex items-center gap-1 text-description-fg">
          <Icon name="settings-gear" />
          <span className="text-sm font-semibold uppercase tracking-wide ml-0.5">
            Settings
          </span>

          {/* Scope toggle */}
          {workspaceLayerSharedWithUser ? (
            <span
              className="ml-2 text-xs text-description-fg"
              title="ctrlyoke is running in your home directory, so this workspace's settings file is your user settings file."
            >
              User (home directory)
            </span>
          ) : (
            <ScopeToggle
              className="ml-2"
              ariaLabel="Settings scope"
              ariaDescription={`Choose which layer's values to see and edit. ${newItemsGoToScope(activeScope)}`}
              value={activeScope}
              onChange={setActiveScope}
              iconOnly={isNarrow}
              options={SETTING_SCOPE_OPTIONS}
            />
          )}
        </div>

        <div className="flex items-center gap-1">
          <span id="settings-search-toggle">
            <IconToggleButton
              active={settingsSearch.isOpen}
              onToggle={settingsSearch.toggle}
              activeIcon="search"
              inactiveIcon="search"
              activeTooltip="Close search"
              inactiveTooltip="Search settings (Ctrl+F)"
              ariaLabel="Search settings"
              className="icon-btn cy-section-header-btn"
            />
          </span>
          <button
            type="button"
            className="icon-btn cy-section-header-btn"
            title="Open settings file"
            aria-label="Open settings file"
            onClick={() => openSettingsFile(activeScope, vscode)}
          >
            <Icon name="go-to-file" className="codicon-lg" />
          </button>

          <ExitButton
            onClick={closeGlobalSettings}
            title="Close Settings"
            aria-label="Close Settings"
          />
        </div>
      </div>

      {settingsSearch.isOpen && (
        <SettingsSearchBar
          query={settingsSearch.query}
          matchCount={settingsSearch.result.matches.length}
          activeMatch={
            settingsSearch.activeMatchId
              ? settingsSearch.result.matches.findIndex(
                  (entry) => entry.id === settingsSearch.activeMatchId
                ) + 1
              : 0
          }
          isNarrow={isNarrow}
          onQueryChange={settingsSearch.setQuery}
          onNavigate={settingsSearch.navigate}
          onClose={closeSettingsSearch}
          inputRef={searchInputRef}
        />
      )}

      {globalSettingsReadOnly && (
        <div
          role="status"
          className={`absolute z-10 ${settingsSearch.isOpen ? "top-[64px]" : "top-[30px]"} inset-x-0 bg-warning/15 border-b border-warning px-3 py-2 text-sm`}
        >
          These settings use a newer format. Update ctrlyoke to edit them.
        </div>
      )}
      <fieldset
        // About changes no settings, and its Copy button must keep working.
        disabled={
          globalSettingsReadOnly &&
          effectiveActiveTab !== GLOBAL_SETTINGS_TABS.ABOUT
        }
        className="flex flex-1 min-h-0 min-w-0 border-0 p-0 m-0"
      >
        {/* `min-w-0` is load-bearing: without it this row's automatic minimum
            width is its content's min-content width, so a single wide child
            in any section (a long select label, an unbreakable value)
            widens the whole page past the drawer instead of wrapping or
            scrolling inside its own control. */}
        <div className="flex flex-1 min-h-0 min-w-0">
          {/* Left: vertical tab bar */}
          <GlobalSettingsVerticalTabBar
            tabs={visibleTabs.map((t) => ({
              ...t,
              ...(t.id === GLOBAL_SETTINGS_TABS.SERVER
                ? { indicator: serverRunning }
                : {}),
              ...(hasSearchQuery
                ? {
                    matchCount:
                      settingsSearch.result.countsByTab.get(t.id) ?? 0,
                  }
                : {}),
            }))}
            activeTab={effectiveActiveTab}
            onTabChange={setActiveTab}
            iconOnly={isNarrow}
          />

          <SettingsLayerContext.Provider value={layerContext}>
            <SettingsSearchContext.Provider
              value={{
                matchIds: settingsSearch.result.matchIds,
                activeMatchId: settingsSearch.activeMatchId,
              }}
            >
              {/* Right: section content.
            The "workflow" tab renders WorkflowDefaultsSection which owns its
            own scrolling and uses h-full + DrawerTabBar pinned at the bottom.
            It must be a direct flex child so h-full resolves to a definite
            size. The two-column tabs (MCP, Agent & Skills, Templates) and
            Language Servers get the full available width so their wide
            layouts can use equal columns; all other tabs use the standard
            width cap. */}
              {fullSettings &&
              effectiveActiveTab === GLOBAL_SETTINGS_TABS.WORKFLOW ? (
                <div className="flex-1 flex flex-col min-h-0 min-w-0">
                  {noSearchMatchesNotice}
                  <WorkflowDefaultsSection
                    settings={scopedSettings ?? fullSettings}
                    activePage={activePage}
                    onPageChange={setActivePage}
                    countsByPage={settingsSearch.result.countsByPage}
                    searchActive={hasSearchQuery}
                    {...sectionProps}
                  />
                </div>
              ) : (
                <div
                  data-settings-content-scroll
                  className="flex-1 min-w-0 overflow-y-auto overflow-x-hidden"
                >
                  {noSearchMatchesNotice}
                  <div
                    data-testid="settings-page-content"
                    className={`px-4 pt-2 pb-4 ${
                      isFullWidthSettingsTab ? "max-w-none" : "max-w-2xl"
                    }`}
                  >
                    {activeTabLabel && <PageTitle title={activeTabLabel} />}
                    {fullSettings &&
                      effectiveActiveTab === GLOBAL_SETTINGS_TABS.GENERAL && (
                        <GeneralSection
                          settings={scopedSettings ?? fullSettings}
                          {...sectionProps}
                        />
                      )}
                    {fullSettings &&
                      effectiveActiveTab === GLOBAL_SETTINGS_TABS.TEMPLATES && (
                        <TemplatesSection
                          settings={scopedSettings ?? fullSettings}
                          {...sectionProps}
                        />
                      )}
                    {fullSettings &&
                      effectiveActiveTab === GLOBAL_SETTINGS_TABS.ADVANCED && (
                        <AdvancedSection
                          settings={scopedSettings ?? fullSettings}
                          {...sectionProps}
                          onReload={handleReloadWindow}
                        />
                      )}
                    {effectiveActiveTab === GLOBAL_SETTINGS_TABS.LICENSE && (
                      <LicenseSection />
                    )}
                    {effectiveActiveTab === GLOBAL_SETTINGS_TABS.ABOUT && (
                      <AboutSection />
                    )}
                    {fullSettings &&
                      effectiveActiveTab === GLOBAL_SETTINGS_TABS.STATS && (
                        <StatsUsageSection
                          showCostEstimates={
                            fullSettings.settings.ui.showCostEstimates
                          }
                          isNarrow={isNarrow}
                          settings={scopedSettings ?? fullSettings}
                          {...sectionProps}
                        />
                      )}
                    {fullSettings &&
                      effectiveActiveTab ===
                        GLOBAL_SETTINGS_TABS.STATUS_LINE && (
                        <StatusLineSection
                          settings={scopedSettings ?? fullSettings}
                        />
                      )}
                    {fullSettings &&
                      effectiveActiveTab === GLOBAL_SETTINGS_TABS.SECRETS && (
                        <SecretsSection
                          settings={scopedSettings ?? fullSettings}
                          {...sectionProps}
                        />
                      )}
                    {fullSettings &&
                      effectiveActiveTab === GLOBAL_SETTINGS_TABS.EXECUTION && (
                        <ExecutionSection
                          settings={scopedSettings ?? fullSettings}
                          {...sectionProps}
                        />
                      )}
                    {fullSettings &&
                      effectiveActiveTab === GLOBAL_SETTINGS_TABS.WORKTREES && (
                        <WorktreesSection
                          settings={scopedSettings ?? fullSettings}
                          {...sectionProps}
                        />
                      )}
                    {fullSettings &&
                      effectiveActiveTab ===
                        GLOBAL_SETTINGS_TABS.NOTIFICATIONS && (
                        <NotificationsSection
                          settings={scopedSettings ?? fullSettings}
                          {...sectionProps}
                        />
                      )}
                    {fullSettings &&
                      effectiveActiveTab === GLOBAL_SETTINGS_TABS.TERMINAL && (
                        <TerminalSection
                          settings={scopedSettings ?? fullSettings}
                          {...sectionProps}
                        />
                      )}
                    {fullSettings &&
                      effectiveActiveTab === GLOBAL_SETTINGS_TABS.SERVER && (
                        <ServerSection
                          settings={scopedSettings ?? fullSettings}
                          effectiveSettings={fullSettings}
                          {...sectionProps}
                        />
                      )}
                    {effectiveActiveTab ===
                      GLOBAL_SETTINGS_TABS.AGENT_SKILLS_MANAGER && (
                      <AgentSkillsManagerSection activeScope={activeScope} />
                    )}
                    {effectiveActiveTab ===
                      GLOBAL_SETTINGS_TABS.MCP_MANAGER && (
                      <McpManagerSection activeScope={activeScope} />
                    )}
                    {effectiveActiveTab ===
                      GLOBAL_SETTINGS_TABS.LANGUAGE_SERVERS && (
                      <LanguageServersSection activeScope={activeScope} />
                    )}
                    {fullSettings &&
                      effectiveActiveTab === GLOBAL_SETTINGS_TABS.COMMIT && (
                        <CommitSection
                          settings={scopedSettings ?? fullSettings}
                          {...sectionProps}
                        />
                      )}
                    {dev?.enabled &&
                      effectiveActiveTab === GLOBAL_SETTINGS_TABS.DEVELOPER && (
                        <DeveloperSection />
                      )}
                    {!fullSettings &&
                      effectiveActiveTab !== GLOBAL_SETTINGS_TABS.DEVELOPER &&
                      effectiveActiveTab !== GLOBAL_SETTINGS_TABS.ABOUT &&
                      effectiveActiveTab !==
                        GLOBAL_SETTINGS_TABS.AGENT_SKILLS_MANAGER &&
                      effectiveActiveTab !== GLOBAL_SETTINGS_TABS.MCP_MANAGER &&
                      effectiveActiveTab !==
                        GLOBAL_SETTINGS_TABS.LANGUAGE_SERVERS && (
                        <div className="text-description-fg text-sm">
                          Loading settings…
                        </div>
                      )}
                  </div>
                </div>
              )}
            </SettingsSearchContext.Provider>
          </SettingsLayerContext.Provider>
        </div>
      </fieldset>
      <Modal
        isOpen={pendingReplacement !== null}
        onClose={() => setPendingReplacement(null)}
        title="Replace committed workspace value?"
        size="sm"
        footer={
          <>
            <Button
              variant="secondary"
              size="md"
              onClick={() => setPendingReplacement(null)}
            >
              Cancel
            </Button>
            <Button
              variant="primary"
              size="md"
              onClick={() => {
                if (pendingReplacement)
                  postSettingUpdate(
                    pendingReplacement.path,
                    pendingReplacement.value,
                    pendingReplacement.scope,
                    true
                  );
                setPendingReplacement(null);
              }}
            >
              Replace
            </Button>
          </>
        }
      >
        <p className="text-foreground">
          {pendingReplacement?.presetName
            ? `A committed preset with that name is ${WITHHELD_SETTING_STATE_LABELS[pendingReplacement.state]}. Replace it?`
            : "This replaces the value committed in .ctrlyoke/settings.json. Replace it?"}
        </p>
      </Modal>
    </div>
  );
}
