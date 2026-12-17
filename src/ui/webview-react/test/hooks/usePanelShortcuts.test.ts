/**
 * Tests for usePanelShortcuts / useAppPanelShortcuts — the Alt shortcuts that
 * open and close the Steps, step editor, Workflow Properties and prompt
 * properties panels, Global Settings, History Search and the workspace viewer.
 */
import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  resolvePanelShortcutTarget,
  useAppPanelShortcuts,
  usePanelShortcuts,
} from "@hooks/usePanelShortcuts";
import { SHOW_KEYBOARD_SHORTCUTS_SHORTCUT } from "@hooks/useKeyboardShortcutsKeyHandler";
import {
  READ_LAST_RESPONSE_SHORTCUT,
  READ_STEP_RESPONSE_SHORTCUT,
} from "@hooks/useReadLastResponseKeyHandler";
import { useUiStore } from "@store/uiStore";
import { useEditorStore } from "@store/editorStore";
import { useWorkspaceViewerStore } from "@store/workspaceViewerStore";
import {
  PANEL_SHORTCUT_BINDINGS,
  PANEL_SHORTCUT_TARGETS,
  PICKER_SHORTCUT_BINDINGS,
  STEP_TYPES,
  type PanelShortcutTarget,
} from "@root/types/DashboardConstants";

const standalone = vi.hoisted(() => ({ value: false }));
vi.mock("@hooks/useVsCodeApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@hooks/useVsCodeApi")>()),
  get isStandalone() {
    return standalone.value;
  },
}));

function dispatchKeyDown(init: KeyboardEventInit, target?: HTMLElement) {
  const event = new KeyboardEvent("keydown", {
    bubbles: true,
    cancelable: true,
    ...init,
  });
  (target ?? document.body).dispatchEvent(event);
  return event;
}

/** The keydown a panel's binding produces (Option on macOS reports a symbol in `key`). */
function keyFor(target: PanelShortcutTarget): KeyboardEventInit {
  const { code, shift } = PANEL_SHORTCUT_BINDINGS[target];
  return { altKey: true, shiftKey: shift, code, key: "∂" };
}

function press(target: PanelShortcutTarget) {
  return dispatchKeyDown(keyFor(target));
}

function renderApp() {
  const onToggleMobileSteps = vi.fn();
  const onToggleMobileWorkflowProps = vi.fn();
  const hook = renderHook(() =>
    useAppPanelShortcuts({ onToggleMobileSteps, onToggleMobileWorkflowProps })
  );
  return { ...hook, onToggleMobileSteps, onToggleMobileWorkflowProps };
}

describe("Alt shortcut bindings", () => {
  it("never bind the same key twice across panels, pickers and Alt+L", () => {
    const all = [
      ...Object.values(PANEL_SHORTCUT_BINDINGS),
      ...Object.values(PICKER_SHORTCUT_BINDINGS),
      READ_LAST_RESPONSE_SHORTCUT,
      READ_STEP_RESPONSE_SHORTCUT,
      SHOW_KEYBOARD_SHORTCUTS_SHORTCUT,
    ].map(({ code, shift }) => `${shift ? "Shift+" : ""}${code}`);
    expect(new Set(all).size).toBe(all.length);
  });
});

describe("resolvePanelShortcutTarget", () => {
  const base = { ctrlKey: false, metaKey: false };

  it.each(Object.values(PANEL_SHORTCUT_TARGETS))("resolves %s", (target) => {
    const { code, shift } = PANEL_SHORTCUT_BINDINGS[target];
    expect(
      resolvePanelShortcutTarget({
        ...base,
        altKey: true,
        shiftKey: shift,
        code,
      })
    ).toBe(target);
  });

  it("ignores the keys without Alt, or with Ctrl/Cmd as well", () => {
    expect(
      resolvePanelShortcutTarget({
        ...base,
        altKey: false,
        shiftKey: false,
        code: "KeyS",
      })
    ).toBeNull();
    expect(
      resolvePanelShortcutTarget({
        ...base,
        altKey: true,
        ctrlKey: true,
        shiftKey: false,
        code: "KeyS",
      })
    ).toBeNull();
    expect(
      resolvePanelShortcutTarget({
        ...base,
        altKey: true,
        metaKey: true,
        shiftKey: false,
        code: "KeyG",
      })
    ).toBeNull();
  });

  it("leaves Ctrl/Cmd+Shift+F and Ctrl/Cmd+, to the host", () => {
    for (const init of [
      { ctrlKey: true, shiftKey: true, code: "KeyF" },
      { metaKey: true, shiftKey: false, code: "Comma" },
    ]) {
      expect(
        resolvePanelShortcutTarget({
          altKey: false,
          ctrlKey: false,
          metaKey: false,
          ...init,
        })
      ).toBeNull();
    }
  });
});

describe("usePanelShortcuts", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("runs the target's action and consumes the key", () => {
    const action = vi.fn();
    renderHook(() =>
      usePanelShortcuts({ [PANEL_SHORTCUT_TARGETS.OUTPUT]: action })
    );

    const event = press(PANEL_SHORTCUT_TARGETS.OUTPUT);

    expect(action).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(true);
  });

  it("leaves a key with no action to the focused element", () => {
    renderHook(() =>
      usePanelShortcuts({ [PANEL_SHORTCUT_TARGETS.STEPS]: undefined })
    );

    expect(press(PANEL_SHORTCUT_TARGETS.STEPS).defaultPrevented).toBe(false);
  });

  it("leaves the key alone when the action declines it", () => {
    renderHook(() =>
      usePanelShortcuts({ [PANEL_SHORTCUT_TARGETS.STEPS]: () => false })
    );

    expect(press(PANEL_SHORTCUT_TARGETS.STEPS).defaultPrevented).toBe(false);
  });

  it("uses the latest actions without re-registering", () => {
    const first = vi.fn();
    const second = vi.fn();
    const { rerender } = renderHook(
      ({ action }) =>
        usePanelShortcuts({ [PANEL_SHORTCUT_TARGETS.STEPS]: action }),
      { initialProps: { action: first } }
    );
    rerender({ action: second });

    press(PANEL_SHORTCUT_TARGETS.STEPS);

    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it("does nothing while a modal is open", () => {
    const action = vi.fn();
    renderHook(() =>
      usePanelShortcuts({ [PANEL_SHORTCUT_TARGETS.GLOBAL_SETTINGS]: action })
    );
    const modal = document.createElement("div");
    modal.setAttribute("aria-modal", "true");
    document.body.appendChild(modal);

    press(PANEL_SHORTCUT_TARGETS.GLOBAL_SETTINGS);

    expect(action).not.toHaveBeenCalled();
  });

  it("leaves the keys to a focused terminal", () => {
    const action = vi.fn();
    renderHook(() =>
      usePanelShortcuts({ [PANEL_SHORTCUT_TARGETS.HISTORY_SEARCH]: action })
    );
    const terminal = document.createElement("div");
    terminal.className = "xterm";
    const inner = document.createElement("textarea");
    terminal.appendChild(inner);
    document.body.appendChild(terminal);

    const event = dispatchKeyDown(
      keyFor(PANEL_SHORTCUT_TARGETS.HISTORY_SEARCH),
      inner
    );

    expect(action).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });

  it("fires while a CodeMirror editor is focused", () => {
    const action = vi.fn();
    renderHook(() =>
      usePanelShortcuts({ [PANEL_SHORTCUT_TARGETS.HISTORY_SEARCH]: action })
    );
    const editor = document.createElement("div");
    editor.className = "cm-editor";
    const inner = document.createElement("div");
    editor.appendChild(inner);
    document.body.appendChild(editor);

    dispatchKeyDown(keyFor(PANEL_SHORTCUT_TARGETS.HISTORY_SEARCH), inner);

    expect(action).toHaveBeenCalledTimes(1);
  });

  it("removes the listener on unmount", () => {
    const action = vi.fn();
    const { unmount } = renderHook(() =>
      usePanelShortcuts({ [PANEL_SHORTCUT_TARGETS.STEPS]: action })
    );
    unmount();

    press(PANEL_SHORTCUT_TARGETS.STEPS);

    expect(action).not.toHaveBeenCalled();
  });
});

describe("useAppPanelShortcuts", () => {
  beforeEach(() => {
    standalone.value = false;
    useUiStore.setState({
      stepsCollapsed: false,
      settingsCollapsed: false,
      editorCollapsed: false,
      promptPropertiesDrawerOpen: false,
      isHistorySearchOpen: false,
      globalSettingsOpen: false,
    });
    useEditorStore.setState({
      stepType: STEP_TYPES.PROMPT,
      multiSelection: null,
    });
    useWorkspaceViewerStore.getState().close();
  });

  it("collapses and expands the Steps panel", () => {
    const { onToggleMobileSteps } = renderApp();

    press(PANEL_SHORTCUT_TARGETS.STEPS);
    expect(useUiStore.getState().stepsCollapsed).toBe(true);
    press(PANEL_SHORTCUT_TARGETS.STEPS);
    expect(useUiStore.getState().stepsCollapsed).toBe(false);
    expect(onToggleMobileSteps).not.toHaveBeenCalled();
  });

  it("collapses and expands the Workflow Properties panel", () => {
    renderApp();

    press(PANEL_SHORTCUT_TARGETS.WORKFLOW_PROPERTIES);
    expect(useUiStore.getState().settingsCollapsed).toBe(true);
    press(PANEL_SHORTCUT_TARGETS.WORKFLOW_PROPERTIES);
    expect(useUiStore.getState().settingsCollapsed).toBe(false);
  });

  it("collapses and expands the step editor", () => {
    renderApp();

    press(PANEL_SHORTCUT_TARGETS.STEP_EDITOR);
    expect(useUiStore.getState().editorCollapsed).toBe(true);
    press(PANEL_SHORTCUT_TARGETS.STEP_EDITOR);
    expect(useUiStore.getState().editorCollapsed).toBe(false);
  });

  it("uses the narrow layout's overlay toggles on mobile", () => {
    const matchMedia = vi.mocked(window.matchMedia);
    const original = matchMedia.getMockImplementation();
    matchMedia.mockImplementation(
      (query: string) =>
        ({
          ...original!(query),
          matches: query.includes("max-width"),
        }) as MediaQueryList
    );
    try {
      const { onToggleMobileSteps, onToggleMobileWorkflowProps } = renderApp();

      press(PANEL_SHORTCUT_TARGETS.STEPS);
      press(PANEL_SHORTCUT_TARGETS.WORKFLOW_PROPERTIES);

      expect(onToggleMobileSteps).toHaveBeenCalledTimes(1);
      expect(onToggleMobileWorkflowProps).toHaveBeenCalledTimes(1);
      expect(useUiStore.getState().stepsCollapsed).toBe(false);
    } finally {
      matchMedia.mockImplementation(original!);
    }
  });

  describe("prompt properties drawer", () => {
    it("opens and closes it on a prompt step", () => {
      renderApp();

      press(PANEL_SHORTCUT_TARGETS.PROMPT_PROPERTIES);
      expect(useUiStore.getState().promptPropertiesDrawerOpen).toBe(true);
      press(PANEL_SHORTCUT_TARGETS.PROMPT_PROPERTIES);
      expect(useUiStore.getState().promptPropertiesDrawerOpen).toBe(false);
    });

    it("expands a collapsed step editor with the drawer open", () => {
      useUiStore.setState({
        editorCollapsed: true,
        promptPropertiesDrawerOpen: true,
      });
      renderApp();

      press(PANEL_SHORTCUT_TARGETS.PROMPT_PROPERTIES);

      expect(useUiStore.getState().editorCollapsed).toBe(false);
      expect(useUiStore.getState().promptPropertiesDrawerOpen).toBe(true);
    });

    it.each([STEP_TYPES.SCRIPT, STEP_TYPES.WORKFLOW])(
      "does nothing on a %s step, even with the editor collapsed",
      (stepType) => {
        useEditorStore.setState({ stepType });
        useUiStore.setState({ editorCollapsed: true });
        renderApp();

        const event = press(PANEL_SHORTCUT_TARGETS.PROMPT_PROPERTIES);

        expect(event.defaultPrevented).toBe(false);
        expect(useUiStore.getState().editorCollapsed).toBe(true);
        expect(useUiStore.getState().promptPropertiesDrawerOpen).toBe(false);
      }
    );

    it("does nothing while several steps are selected", () => {
      useEditorStore.setState({
        multiSelection: { indices: [0, 1], anchorIndex: 0 },
      });
      renderApp();

      press(PANEL_SHORTCUT_TARGETS.PROMPT_PROPERTIES);

      expect(useUiStore.getState().promptPropertiesDrawerOpen).toBe(false);
    });
  });

  it("opens and closes Global Settings", () => {
    renderApp();

    press(PANEL_SHORTCUT_TARGETS.GLOBAL_SETTINGS);
    expect(useUiStore.getState().globalSettingsOpen).toBe(true);
    press(PANEL_SHORTCUT_TARGETS.GLOBAL_SETTINGS);
    expect(useUiStore.getState().globalSettingsOpen).toBe(false);
  });

  it("opens and closes History Search", () => {
    renderApp();

    press(PANEL_SHORTCUT_TARGETS.HISTORY_SEARCH);
    expect(useUiStore.getState().isHistorySearchOpen).toBe(true);
    press(PANEL_SHORTCUT_TARGETS.HISTORY_SEARCH);
    expect(useUiStore.getState().isHistorySearchOpen).toBe(false);
  });

  it("leaves the workspace viewer key alone in VS Code, which has no viewer", () => {
    renderApp();

    const event = press(PANEL_SHORTCUT_TARGETS.WORKSPACE_VIEWER);

    expect(event.defaultPrevented).toBe(false);
    expect(useWorkspaceViewerStore.getState().isOpen).toBe(false);
  });

  it("opens and closes the workspace viewer in the browser dashboard", () => {
    standalone.value = true;
    renderApp();

    press(PANEL_SHORTCUT_TARGETS.WORKSPACE_VIEWER);
    expect(useWorkspaceViewerStore.getState().isOpen).toBe(true);
    press(PANEL_SHORTCUT_TARGETS.WORKSPACE_VIEWER);
    expect(useWorkspaceViewerStore.getState().isOpen).toBe(false);
  });
});
