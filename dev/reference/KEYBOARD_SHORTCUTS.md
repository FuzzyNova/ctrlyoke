# ctrlyoke Keyboard Shortcuts Reference

## Architecture Overview

ctrlyoke has two distinct layers where keyboard shortcuts live, and they operate independently:

```
┌─────────────────────────────────────────────────────┐
│  VS Code Shell Layer                                 │
│  package.json keybindings → vscode.commands          │
│  Works when: view is focused, webview NOT consuming  │
└────────────────┬────────────────────────────────────┘
                 │  (separate iframe boundary)
┌────────────────▼────────────────────────────────────┐
│  Webview Layer (React + CodeMirror)                  │
│  document.addEventListener / onKeyDown / CM keymap   │
│  Works when: focus is inside the webview iframe      │
└─────────────────────────────────────────────────────┘
```

**Critical rule:** VS Code `package.json` keybindings **do not fire** when focus is inside the webview iframe. Keyboard events inside the webview must be handled in webview code via `postMessage` to the extension host.

**Visibility rule:** Only `package.json` keybindings appear in VS Code's Keyboard Shortcuts editor (`Ctrl+K Ctrl+S`). CodeMirror `keymap.of()` bindings and React `onKeyDown`/`document.addEventListener` handlers are invisible to VS Code — users cannot see or rebind them there. This doc is the source of truth for those.

---

## Conflict Avoidance

### The `when` clause is the primary tool

VS Code resolves conflicts by **specificity** — a more specific `when` clause wins over a more general one. A `package.json` binding for the dashboard should use `focusedView == 'ctrlyoke.dashboard'`, so they only activate in context and override any global binding for the same key combination.

```json
// Overrides the built-in binding only when the ctrlyoke view is focused
"when": "focusedView == 'ctrlyoke.dashboard'"
```

### Checking for conflicts before adding a new binding

1. Open VS Code Keyboard Shortcuts editor: `Ctrl+K Ctrl+S`
2. Search for the intended key combo to see all commands currently bound to it
3. Inspect `when` clauses — if another binding uses the same key with an overlapping `when`, it's a real conflict

### `Ctrl+Enter` in the webview is not a VS Code-layer conflict

The Prompt Editor's `Ctrl+Enter` (Run), `Ctrl+Shift+Enter` (Append), `Alt+Enter` (steer), `Alt+Shift+Enter` (Run in Parallel) and `Ctrl+Alt+Shift+Enter` (Run in New Workflow) are wired entirely inside the CodeMirror instance in the webview iframe — they are **not** registered in `package.json`, so they never go through VS Code's command/keybinding resolution at all. There is no `when`-clause conflict to manage for them; the only thing that matters is precedence _inside_ CodeMirror's own keymap facet (see below).

### Known VS Code built-in conflicts to watch (for future `package.json` bindings)

| Key            | Built-in use                      | Our `when` clause avoids it?                                                                                                                                                                                                                         |
| -------------- | --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Ctrl+Shift+N` | New window (global)               | No longer bound in `package.json` (the old binding never fired; see "Existing VS Code keybindings"). The working `Ctrl+Shift+N` (new workflow from template) is implemented webview-only via `useNewWorkflowKeyHandler`, same as `Ctrl+Enter` below. |
| `Ctrl+N`       | New file (global)                 | N/A — ctrlyoke's `Ctrl+N` (new blank workflow) is webview-only via `useNewWorkflowKeyHandler`, never reaches VS Code's command layer                                                                                                                 |
| `Ctrl+Enter`   | Copilot Chat send (`inChatInput`) | N/A — ctrlyoke's `Ctrl+Enter` is webview-only, never reaches VS Code's command layer                                                                                                                                                                 |
| `Ctrl+Shift+T` | Reopen closed tab (global)        | No longer bound in `package.json`; same history as `Ctrl+Shift+N` above.                                                                                                                                                                             |

### Why the picker shortcuts use Alt, not Ctrl

The harness/model/resume pickers (`Alt+H/M/R`, `Alt+Shift+H/M/R` for the step) had to fire from inside the prompt editor, and every Ctrl variant was already taken somewhere on that path: `Ctrl+H` (VS Code Replace; browser history in the hosted dashboard), `Ctrl+M` (CodeMirror's `defaultKeymap` toggles tab-focus mode), `Ctrl+Shift+M` (CodeMirror `lintKeymap` lint panel; VS Code Problems), `Ctrl+R` (VS Code Open Recent; page reload in a browser), `Ctrl+Shift+H` (VS Code Replace in Files). None of the Alt forms are bound in the webview or CodeMirror. `Ctrl+Alt` was rejected because it is AltGr on many European layouts (`Ctrl+Alt+M` types `µ` on a German keyboard).

### Why every panel and picker shortcut is Alt

Every webview shortcut that opens a picker or a panel is Alt+letter (`AltShortcutBinding` in `DashboardConstants.ts`), with one convention: plain Alt acts on the workflow, Alt+Shift on the step being edited (`Alt+P` Workflow Properties / `Alt+Shift+P` prompt properties, `Alt+H` / `Alt+Shift+H` harness). Ctrl/Cmd is left to the host on purpose. A capture-phase handler that consumes `Ctrl+,` or `Ctrl+Shift+F` stops VS Code (or the browser) from ever seeing it while the dashboard has focus — and the panel nearly always has focus — so users could no longer open VS Code's own Settings or Search from there. `Ctrl+Shift+F` was history search until it moved to `Alt+K` for this reason; don't reintroduce a Ctrl/Cmd panel shortcut that reuses a VS Code view shortcut.

Letters to keep off: `E` and `F` (Chrome on Windows reserves Alt+E/Alt+F for its own menu, so the hosted dashboard can't claim them), and `E`, `I`, `N`, `U` (dead keys with Option on a US Mac layout). Ctrl+Alt is out too (AltGr on European layouts). A test in `usePanelShortcuts.test.ts` fails if two picker/panel/`Alt+L` bindings share a key.

### Key combos with low VS Code occupancy (safe to use for new `package.json` bindings)

- `Ctrl+Shift+*` — most combinations are unbound globally
- `Ctrl+Alt+*` — mostly free outside specific editor contexts
- Avoid plain `Ctrl+*` without a scoped `when` clause

---

## Layer 1: VS Code Shell Keybindings (package.json)

### When to use this layer

Use for shortcuts that should work when the ctrlyoke panel is focused **but focus is not inside the webview content** (e.g., keyboard navigation to the panel, command palette equivalents). Also register here any shortcut you want visible in VS Code's Keyboard Shortcuts editor, even if the primary handler lives in the webview.

### How to add a VS Code keybinding

**1. Register the keybinding in `package.json` (`contributes.keybindings`):**

```json
{
  "command": "ctrlyoke.myCommand",
  "key": "ctrl+shift+x",
  "mac": "cmd+shift+x",
  "when": "focusedView == 'ctrlyoke.dashboard'"
}
```

**2. Register the command handler in `src/extension.ts`.**

**3. Declare the command in `package.json` `contributes.commands`.**

### `when` clause options for the ctrlyoke dashboard

| `when` clause                                  | Fires when                                                                                  |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `focusedView == 'ctrlyoke.dashboard'`          | ctrlyoke sidebar panel has keyboard focus (regardless of whether webview content has focus) |
| `activeWebviewPanelId == 'ctrlyoke.dashboard'` | A ctrlyoke webview panel is the active editor (not sidebar)                                 |

**Note:** Both clauses require VS Code itself to have the focus — neither fires while focus is inside the webview iframe.

### Existing VS Code keybindings

None. `package.json` declared four (`Ctrl+Shift+N`, `Ctrl+Shift+T`, `Ctrl+Shift+L`, `Ctrl+Shift+Q`), all scoped to `focusedView == 'ctrlyoke.dashboard'`, and none of them fired: the dashboard is always a webview, and `focusedView`/`activeWebviewPanelId` keybindings never fire while focus is inside the webview iframe, which is effectively always. They were removed so VS Code's Keyboard Shortcuts editor no longer lists shortcuts that do nothing (and two of them shadowed VS Code's New Window and Reopen Closed Tab). The commands themselves (`ctrlyoke.clearWorkflow`, `ctrlyoke.newWorkflow`, `ctrlyoke.selectPromptFile`, `ctrlyoke.appendFromDashboard`) remain in the Command Palette, and users can bind their own keys to them. New shortcuts are Layer 2 webview-level handlers.

---

## Layer 2: Webview Keyboard Shortcuts (React + CodeMirror)

### Sub-layer A: Global webview shortcuts (document/window-level)

Best for shortcuts that should work regardless of which element has focus inside the webview.

```typescript
// Pattern used in StepEditor.tsx, Modal.tsx, useUndoRedoKeyHandler.ts, OutputSection.tsx
useEffect(() => {
  const handleKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape" && someCondition) {
      doAction();
    }
  };
  window.addEventListener("keydown", handleKeyDown, { capture: true });
  return () =>
    window.removeEventListener("keydown", handleKeyDown, { capture: true });
}, [someCondition, doAction]);
```

Use `capture: true` when the shortcut needs to win over element-level handlers or VS Code's own webview keydown forwarding (see `Ctrl+F` in `OutputSection.tsx` and undo/redo in `useUndoRedoKeyHandler.ts`).

### Sub-layer B: Component-level shortcuts (onKeyDown prop)

Best for shortcuts scoped to a specific interactive element (buttons, inputs, list items). The dominant pattern in the codebase is `Enter`/`Space` activating a `role="button"` `div` — see Accessibility Conventions below.

### Sub-layer C: CodeMirror keymap bindings (used for editor-scoped shortcuts)

CodeMirror's `keymap` extension intercepts keyboard events before the browser's default handling and before document-level listeners, as long as the CodeMirror view has focus.

```typescript
// CodeMirrorEditor.tsx — Ctrl-Enter / Ctrl-Shift-Enter live in a *separate*,
// Prec.highest-wrapped keymap.of([...]) extension — see the gotcha below.
Prec.highest(
  keymap.of([
    {
      key: "Ctrl-Shift-Enter",
      run: () => {
        onQueueRef.current?.();
        return true;
      },
    },
    {
      key: "Ctrl-Enter",
      run: () => {
        onRunRef.current?.();
        return true;
      },
    },
  ])
);
```

**CodeMirror key format:** Uses hyphens (`Ctrl-Enter`), not plus signs (`Ctrl+Enter`). Modifier order: `Ctrl-Alt-Shift-Meta-Key`.

**Gotcha — `minimalSetup` already claims `Mod-Enter`:** `minimalSetup` (from the `codemirror` package) bundles CodeMirror's `defaultKeymap`, which binds `Mod-Enter` (`Ctrl-Enter` on Windows/Linux, `Cmd-Enter` on macOS) to `insertBlankLine`. Because `minimalSetup` is listed _before_ the app's own `keymap.of([...])` in the `extensions` array passed to `EditorView`, its binding is flattened into CodeMirror's internal keymap first — so on Windows/Linux, an unboosted `Ctrl-Enter` binding added later would lose to `insertBlankLine` and just insert a newline instead of firing `onRun`. The fix is wrapping the run/queue keymap in `Prec.highest(...)`, kept as its own extension separate from the main `keymap.of([...historyKeymap, ...searchKeymap, ...completionKeymap, ...lintKeymap, ...])` array. `Tab` deliberately stays in the _unboosted_ array, positioned after `...completionKeymap`, so completion-accept still wins when a dropdown is open — don't move it into the boosted keymap.

`insertBlankLine` (the command we're overriding) is not the same thing as plain `Enter`: plain `Enter` (`insertNewlineAndIndent`, from `standardKeymap`, still active and unaffected) splits the line at the cursor. `insertBlankLine` ignores cursor position and inserts a fresh indented line below the current one — CodeMirror's "insert line below" convenience, not core newline behavior. That's the only functionality traded away by claiming `Ctrl-Enter`.

`Ctrl-Shift-Enter` (append) and `Alt-Enter` (steer) have no such conflict — checked across `defaultKeymap`, `historyKeymap`, `searchKeymap`, `completionKeymap`, and `lintKeymap`, none bind them — but they still live in the boosted keymap for consistency with Run.

**Why `Alt-Enter` follows the platform:** unlike Run and Append it is an Alt shortcut like the panel and picker ones, so its label goes through `formatSteerShortcut()` (`Option+Enter` on macOS) and `e.altKey` is the Option key. With one live steer destination it steers at once; with several it bumps `SplitButton`'s `menuOpenRequest`, which focuses the Run menu's button and opens it as `ArrowDown` would, so the user picks the step instead of the shortcut guessing.

**Why literal `Ctrl-Enter`, not `Mod-Enter`:** The Run shortcut intentionally uses literal `Ctrl` on every platform, including macOS (rather than `Mod-Enter`, which would map to `Cmd-Enter` there). This is a deliberate branding choice — leaning into the "ctrlyoke" name — not an oversight.

**`Alt-Shift-Enter` (Run in Parallel) and `Ctrl-Alt-Shift-Enter` (Run in New Workflow):** Run in Parallel is the steer shortcut plus Shift, so its label follows the platform (`formatRunInParallelShortcut()`). In Run in New Workflow, Ctrl is literal on every platform, as for Run, and only Alt is relabelled on macOS (`formatRunInNewWorkflowShortcut()`); it is the exception to "Ctrl+Alt is out" because Enter types no AltGr character. Don't use plain `Ctrl+Alt+Enter`: the macOS window managers Rectangle and Magnet use `Ctrl+Option+Enter` for Maximize by default, and on Windows AltGr+Enter can count as Ctrl+Alt+Enter.

### Prompt editor formatting keys

`utils/codemirrorMarkdownEditing.ts` binds `Mod-b/i/k/e` and `Mod-Shift-e` in prompt mode only. They are the exception to "Ctrl/Cmd is left to the host": they are standard text-editing keys and only act while the editor has focus.

- **Set `stopPropagation: true` on any CodeMirror binding that VS Code also binds.** The webview's bootstrap page forwards every keydown that reaches its window to the workbench and doesn't check `defaultPrevented`, so `Ctrl+B` would also toggle the side bar. The cost is that `Ctrl+K` chords can't start from the prompt editor.
- **`Mod-/` stays CodeMirror's `<!-- -->` toggle**, matching VS Code. ctrlyoke sends comments to the harness on purpose: stripping them would silently drop part of a prompt that contains pasted HTML.
- **No `Mod-Shift-/` for code blocks**: `/` is `Shift+7` on German and similar layouts, so it can't be told apart from `Mod-/`.

### Triggering extension host actions from the webview

When a webview shortcut needs to trigger extension host logic, use `postMessage` with constants from `src/types/messages.ts`, handled in `DashboardMessageRouter.ts`.

---

## Existing Keyboard Shortcut Inventory (Webview)

### Prompt Editor (CodeMirror keymap — `CodeMirrorEditor.tsx`)

| Key                    | Effect                                                                               |
| ---------------------- | ------------------------------------------------------------------------------------ |
| `Ctrl+Enter`           | Run — append the prompt (to the front of the queue when steps are pending) and run   |
| `Ctrl+Shift+Enter`     | Append — add the prompt to the end of the queue without running                      |
| `Alt+Enter`            | Steer — send the prompt to the lone live session, or open the Run menu to pick one   |
| `Alt+Shift+Enter`      | Run in Parallel — start the prompt beside the running step                           |
| `Ctrl+Alt+Shift+Enter` | Run in New Workflow — start a separate workflow with the prompt                      |
| `Ctrl+F` / `Cmd+F`     | Open CodeMirror's search panel (editor-scoped find)                                  |
| `Tab`                  | Accept the active completion if a dropdown is open; otherwise insert a tab character |

### Global (window/document-level, work anywhere in the webview)

| Key                                      | Location                                                   | Effect                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ---------------------------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `Ctrl+Z` / `Cmd+Z`                       | `useUndoRedoKeyHandler` (window)                           | Undo the last workflow edit. Ignored when a text input, textarea, or CodeMirror editor has focus (they get their own undo), and blocked while a workflow is actively running.                                                                                                                                                                                                                                                                                                                          |
| `Ctrl+Y` or `Ctrl+Shift+Z` / `Cmd` equiv | `useUndoRedoKeyHandler` (window)                           | Redo — same focus/active-workflow guards as undo.                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `Ctrl+F` / `Cmd+F`                       | `GlobalSettingsDrawer` / `OutputSection` (window, capture) | Open settings search while the global settings drawer is open; otherwise open the output-pane find bar. Both skip focus inside a CodeMirror editor.                                                                                                                                                                                                                                                                                                                                                    |
| `Ctrl+N` / `Cmd+N`                       | `useNewWorkflowKeyHandler` (window, capture)               | New blank workflow — same action as the "New" split button's main click (posts `CLEAR_WORKFLOW`). Ignored when a text input, textarea, or CodeMirror editor has focus.                                                                                                                                                                                                                                                                                                                                 |
| `Ctrl+Shift+N` / `Cmd+Shift+N`           | `useNewWorkflowKeyHandler` (window, capture)               | New workflow from template — same action as "New From Template..." in the split button dropdown (posts `NEW_WORKFLOW`, which opens the template modal). Same focus guard.                                                                                                                                                                                                                                                                                                                              |
| `Alt+H` / `Alt+M` / `Alt+R`              | `usePickerShortcutKeyHandler` (window, capture)            | Open the workflow-level harness / model / resume-session picker in Workflow Properties (expanding the panel and switching to its page). A repeat press while that picker's list has focus moves the highlight to the next option. Fires while a CodeMirror editor has focus; ignored while an `.xterm` terminal has focus (Alt+letter is a readline meta binding there) or an `aria-modal` dialog is open. Matched on `e.code`, because Option+letter on macOS reports a symbol (`µ`, `®`) in `e.key`. |
| `Alt+Shift+H` / `M` / `R`                | `usePickerShortcutKeyHandler` (window, capture)            | The same for the step being edited, via the prompt editor footer's quick pickers. Same guards.                                                                                                                                                                                                                                                                                                                                                                                                         |
| `Alt+L`                                  | `useReadLastResponseKeyHandler` (window, capture)          | Announce the latest finished response through the screen-reader live region (`ScreenReaderAnnouncer`), in every `ui.accessibility.outputAnnouncements` mode including `none`. Same guards and `e.code` matching as the picker shortcuts.                                                                                                                                                                                                                                                               |
| `Alt+Shift+L`                            | `useReadLastResponseKeyHandler` (window, capture)          | Open `ReadStepResponseModal`, a list of steps with a finished response; choosing one announces that step's response through the live region. Same guards and `e.code` matching as `Alt+L`. Announces "No finished response to read yet." instead when there is none.                                                                                                                                                                                                                                   |
| `Alt+Q`                                  | `useKeyboardShortcutsKeyHandler` (window, capture)         | Open `KeyboardShortcutsModal`, built from `getKeyboardShortcutGroups` (`utils/keyboardShortcuts.ts`). Panel and picker rows come from their binding tables, and a test fails if a target is missing, so a new Alt shortcut shows up automatically. Other keys are written out there and need adding by hand. Same guards as `Alt+L`.                                                                                                                                                                   |
| `Escape`                                 | `Modal`                                                    | Close the open modal                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `Escape`                                 | `GlobalSettingsDrawer`                                     | Close the settings search row when it is open; otherwise close the global settings drawer.                                                                                                                                                                                                                                                                                                                                                                                                             |
| `Escape`                                 | `StepEditor`                                               | Close the properties drawer                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `Escape`                                 | `HistorySearchDrawer`                                      | Close the history search drawer                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `Escape`                                 | `ContextMenu`                                              | Close the open context menu                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

### Panel toggles (`usePanelShortcuts`, window, capture)

Each press opens a closed panel and closes an open one. App registers them through `useAppPanelShortcuts`, except `Alt+O`, which `OutputSection` registers so the collapse goes through `handleToggleOutputCollapse` and sets its `suppressOutputLayoutWorkRef` first. A target with no action (the workspace viewer in VS Code) leaves the key unconsumed, and so does an action that returns `false` — the drawer does that for a script or workflow step or a multi-selection, reading `editorStore` at keypress time so App doesn't re-render on every editor change. Matching and the modal/terminal guard are shared with the picker and `Alt+L` handlers in `@utils/altShortcuts`. All fire while a CodeMirror editor has focus.

| Key           | Panel                                                                                                            |
| ------------- | ---------------------------------------------------------------------------------------------------------------- |
| `Alt+S`       | Steps panel — desktop side panel (with `triggerPanelAnimation`); narrow layout overlay via App's animated toggle |
| `Alt+Shift+S` | Step editor (`editorCollapsed`)                                                                                  |
| `Alt+O`       | Output (`OutputSection`)                                                                                         |
| `Alt+P`       | Workflow Properties — same split as Steps                                                                        |
| `Alt+Shift+P` | Prompt properties drawer; expands a collapsed step editor with the drawer open                                   |
| `Alt+G`       | Global Settings drawer                                                                                           |
| `Alt+K`       | History Search drawer                                                                                            |
| `Alt+X`       | Workspace viewer (browser dashboard only)                                                                        |

Tooltips show them through `withPanelShortcutHint` (`@utils/platform`).

### Picker shortcuts: request flow

A picker shortcut press never opens anything directly. `usePickerShortcutKeyHandler` records a `pickerShortcutRequest` (target, nonce, `issuedAt`) in `uiStore`, and the picker for that target claims it through `usePickerShortcutRequest`:

- **Workflow targets**: `requestPickerShortcut` itself expands Workflow Properties (or opens the mobile overlay); `WorkflowPropertiesPanel` switches to the page holding the control; the `HarnessDropdown`/`CustomSelect` tagged with that `shortcutTarget` opens and focuses its list.
- **Step targets**: `FooterQuickPicker` (given `shortcutTarget`) opens its popup; the inline select inside it, tagged with the same target, claims the request on mount.

Containers only _observe_ a request; the list that takes focus clears it (`clearPickerShortcutRequest(nonce)`). A trigger-mode list clears it only once its popup has rendered and taken focus, so an instance remounted in between (the panel expanding around it) still finds it pending. A request nothing claims within `PICKER_SHORTCUT_REQUEST_TTL_MS` is dropped on delivery, so an Alt+Shift+R pressed in script mode can't pop the picker open minutes later.

Only shortcut-opened lists take keyboard focus; opening a dropdown with the mouse behaves as it always did.

### Focused option lists (`usePickerListbox` / `useListboxKeyboardNavigation`)

| Key                     | Effect                                                                                          |
| ----------------------- | ----------------------------------------------------------------------------------------------- |
| `ArrowDown` / `ArrowUp` | Move the highlight (wraps; skips disabled, hidden and unavailable options)                      |
| `Home` / `End`          | First / last option                                                                             |
| Printable characters    | Typeahead: jump to the first label starting with what was typed (else containing it); 1 s reset |
| `Enter`                 | Apply the highlighted option                                                                    |
| `Escape` / `Tab`        | Close without changing anything                                                                 |

`Enter`, `Escape` and `Tab` first return focus to whatever had it when the list was focused (usually the prompt editor), so the type → Alt+M → Enter → Ctrl+Enter flow never leaves the keyboard.

### Workflow name input (`WorkflowSwitcher`)

| Key      | Effect                                                                                                                                                                                                           |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Tab`    | Save the name and focus the prompt editor (`editorStore.requestPromptEditorFocus`, claimed by `CodeMirrorEditor`'s `pendingFocusRequest`). The editor is far away in DOM order, so a plain Tab never reached it. |
| `Enter`  | Save. While naming a fresh `Ctrl+N` workflow, also focus the prompt editor.                                                                                                                                      |
| `Escape` | Cancel the rename                                                                                                                                                                                                |

### Output find bar (`useOutputFind` / `OutputFindBar`)

| Key           | Effect                     |
| ------------- | -------------------------- |
| `Enter`       | Jump to the next match     |
| `Shift+Enter` | Jump to the previous match |
| `F3`          | Next match                 |
| `Shift+F3`    | Previous match             |
| `Escape`      | Close the find bar         |

### Component-scoped `Enter`/`Space` activation

Standard `role="button"` accessibility pattern (see Accessibility Conventions) applied throughout the dashboard, including: `SplitButton` (also `ArrowDown`/`ArrowUp` to navigate menu items, `Escape` to close and restore focus, `Tab` to close the dropdown), `RunSelector` (`Escape` to close), `SaveWorkflowDialog` (`Enter` to save), `WorkflowSwitcher` (`Enter` to confirm a workflow rename, `Escape` to cancel), `TemplateModal` (`Enter` to confirm template selection), `McpManagerSection` and `AgentSkillsManagerSection` (`Enter` to confirm inline edits), `FinalStepFooter`, `StepChipRail`, `WorkflowStepItem`, `OutputRow`, `OutputMinimap` (select/expand items), `PanelBar`, `EditorSection`, `OutputSection`, `WorkflowPropertiesPanel`, `OutputSectionHeader` (toggle collapse/expand).

---

## Accessibility Conventions

When making a non-button element keyboard-interactive:

```tsx
<div
  role="button"         // Required for screen readers
  tabIndex={0}          // Required to receive focus
  onClick={handleClick}
  onKeyDown={(e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault(); // Prevent page scroll on Space
      handleClick();
    }
  }}
>
```

Always handle both `Enter` and `Space` for `role="button"` elements per ARIA spec.

---

## Platform-aware tooltips

Most global webview shortcuts already accept `e.ctrlKey || e.metaKey`, so Cmd
genuinely triggers them on macOS — but several tooltips used to hardcode
`"Ctrl+..."` regardless of platform. `@utils/platform`'s `formatShortcut(...)`
is the single source for swapping `"Ctrl"` → `"Cmd"` in a displayed label
(`detectPlatform()` is the same file's platform sniff, reused from the
terminal shell picker).

**Do not apply it everywhere `"Ctrl+"` appears in a tooltip** — two categories
are deliberately exempt:

- `Ctrl+Enter` / `Ctrl+Shift+Enter` (Run/Queue, `StepEditor.tsx`) stay
  literal `Ctrl` on every OS, including macOS — a deliberate branding choice
  (see the CodeMirror keymap section above), not an oversight.
- Terminal control-bar labels (`TerminalControlBarEditor.tsx`) describe
  literal PTY control-key byte sequences (e.g. `Ctrl+C` = the SIGINT byte);
  terminals never remap these to Cmd on macOS.

`formatShortcut` only belongs on tooltips for shortcuts whose handler truly
treats Ctrl and Cmd as interchangeable — currently the undo/redo `<kbd>` labels (`UndoRedoControl.tsx`).
It also renders `"Alt"` as `"Option"` on macOS, which is always correct
(`e.altKey` is the Option key); the picker shortcuts' tooltip hints go through
`formatPickerShortcut` / `withPickerShortcutHint` and the panel toggles' through
`formatPanelShortcut` / `withPanelShortcutHint`, all built on `formatAltShortcut`.

## Key Formatting Cheat Sheet

| Context                    | Format                                                                                                                                | Example                                 |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| `package.json` keybindings | `ctrl+key` lowercase                                                                                                                  | `"ctrl+shift+enter"`                    |
| `package.json` mac variant | `cmd+key` lowercase                                                                                                                   | `"cmd+shift+enter"`                     |
| CodeMirror `keymap.of`     | `Ctrl-Key` PascalCase with hyphen                                                                                                     | `"Ctrl-Enter"`                          |
| CodeMirror mac variant     | `Cmd-Key` (or `Mod-Key` if the combo should follow OS convention) — **not used** for Run/Queue, which stay literal `Ctrl` on every OS | `"Cmd-Enter"`                           |
| React `onKeyDown`          | `e.key` values                                                                                                                        | `"Enter"`, `"Escape"`, `"ArrowDown"`    |
| VS Code `when` clause      | exact view ID string                                                                                                                  | `"focusedView == 'ctrlyoke.dashboard'"` |
