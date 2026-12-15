# Touch dropdowns: remaining work

On a touchscreen (`pointer: coarse`), dropdown rows, closed selects, fixed-height
fields and text inside grown containers are already larger (see "Touch target
sizing" in `src/ui/webview-react/styles/globals.css`). Those rules are scoped by
shared classes: `.cy-dropdown-popup` (every `DropdownPortal`), `.context-menu`,
`.workflow-dropdown-menu`, the `.cy-dropdown-row` / `.cy-dropdown-row-selected`
rows (every select option row carries `.cy-dropdown-row` through
`dropdownOptionRowClass` in `utils/dropdownUtils.ts`), `--cy-input-height`, and
`.cy-touch-text`. Native `<select>` is banned by lint; use `CustomSelect`.

Already done: every native `<select>` moved to `CustomSelect`; the option row
classes are single-sourced; fixed-height fields read `--cy-input-height`;
arbitrary small text uses the `text-*` scale (the tab count badges are
`TAB_COUNT_BADGE_CLASS`, which grows on touch); `SplitButton` always portals
its menu; `TerminalControlBar`'s "more keys" menu is a `ContextMenu`;
`StepChildRunsMenu` shares `ContextMenu`'s arrow-key navigation
(`utils/menuKeyboardNavigation.ts`); the Global Settings and Search History
drawers are `.cy-touch-text` scopes; and the workflow switcher's row actions
grow taller only (40px tall, 30px wide, so `WORKFLOW_ROW_TRACKS` and the tier
breakpoints are unchanged; making them wider too was rejected because rows
would stack sooner on phones).

## Stays custom

- **StepChildRunsMenu.** Each row has a full `ExecutionStateBadge` and its own
  Delete button, which `ContextMenu` items cannot carry.
- **UndoRedoControl's history list**: hovering a row highlights every step it
  would undo, which no shared primitive does.

## Checked, left as is

- **Collapsed `StepChipRail`** is deliberately not a `.cy-touch-text` scope.
  Checked with touch emulation (`pointer: coarse`) on 2026-12-14: it does not
  render at phone width at all, and on a tablet it is a fixed 32px column
  whose rows are already about 59px tall with 14px slot numbers. Growing the
  text would overflow that column for 3- and 4-digit slot numbers. (The Steps
  panel and the workspace viewer are scopes; the Steps panel's constraints for
  the planned virtualization are in `WORKFLOW_STEP_PANEL_IMPROVEMENTS.md`,
  "Touch sizing".)
- **Hover-only row controls**: the steps panel's set-start-position button
  and drag grabber appear only on hover, so a phone shows them only after a
  tap. That is acceptable because the step's long-press menu
  (`hooks/useStepContextMenu.tsx`) covers both: **Set Start Position**, and
  **Move Up** / **Move Down** for reordering.
