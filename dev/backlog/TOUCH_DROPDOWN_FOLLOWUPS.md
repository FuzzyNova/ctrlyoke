# Touch dropdowns: remaining work

On a touchscreen (`pointer: coarse`), dropdown rows, closed selects, fixed-height
fields and text inside grown containers are already larger (see "Touch target
sizing" in `src/ui/webview-react/styles/globals.css`). Those rules are scoped by
shared classes: `.cy-dropdown-popup` (every `DropdownPortal`), `.context-menu`,
`.workflow-dropdown-menu`, the `.cy-dropdown-row` / `.cy-dropdown-row-selected`
rows (every select option row carries `.cy-dropdown-row` through
`dropdownOptionRowClass` in `utils/dropdownUtils.ts`), `--cy-input-height`, and
`.cy-touch-text`. Native `<select>` is banned by lint; use `CustomSelect`.

Already done: every native `<select>` moved to `CustomSelect` (which gained
option groups, a placeholder and a trigger icon), the option row classes are
single-sourced, fixed-height fields read `--cy-input-height`, the `text-[10px]`
and `text-[11px]` sizes became `text-xxs`, `SplitButton` always portals its
menu, and `TerminalControlBar`'s "more keys" menu is a `ContextMenu`.

The workflow switcher's row action buttons grow taller only on touch (40px,
still 30px wide), so `WORKFLOW_ROW_TRACKS` and the tier breakpoints are
unchanged, and the virtualizer's row estimate is touch-aware
(`useWorkflowRowHeightEstimate`). Making them 40px wide too was rejected: the
`actions` track would outgrow `state`, needing touch variants of the tracks
and moving both breakpoints, so rows would stack sooner on phones.

## Stays custom

- **StepChildRunsMenu.** Each row has a full `ExecutionStateBadge` and its own
  Delete button, which `ContextMenu` items cannot carry. Its rows already get
  the touch height (`.cy-dropdown-row` inside a `DropdownPortal`). It still has
  no arrow-key navigation between rows.
- **UndoRedoControl's history list**: hovering a row highlights every step it
  would undo, which no shared primitive does.

## Not covered yet

- **Count badges** in `GlobalSettingsVerticalTabBar` and `SegmentedTabBar`
  use `text-[9px]` inside a fixed `h-4` circle; growing the text would need the
  circle to grow with it.
- **`.cy-touch-text` scopes**: text grows only inside a touch-text scope. The
  History Search drawer's result rows, for example, are not one.
