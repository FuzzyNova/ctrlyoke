# Touch dropdowns: remaining work

On a touchscreen (`pointer: coarse`), dropdown rows, closed selects, and text
inside grown containers are already larger (see "Touch target sizing" in
`src/ui/webview-react/styles/globals.css`). Those rules are scoped by shared
classes: `.cy-dropdown-popup` (every `DropdownPortal`), `.context-menu`,
`.workflow-dropdown-menu`, `.cy-menu`, the `.cy-dropdown-row` /
`.cy-dropdown-row-selected` / `[data-listbox-value]` rows, and
`.cy-touch-text`. This doc lists what those rules do not cover yet, plus the
hand-rolled popups that could move onto shared primitives so they stop needing
their own touch handling.

## Hand-rolled popups to move onto shared primitives

Already done: the breadcrumb crumb menu (`BreadcrumbTrail`) and the
key/value secret picker (`KeyValueRowsEditor`) now render `ContextMenu`.

- **SplitButton's in-flow menu.** `SplitButton` has two menu paths: a
  portaled one (`portal`, used by `EditorFooter` and `StatsUsageSection`) and
  an absolute, in-flow one (`inFlowMenuClass`), used only by
  `WorkflowControls` (the header's New menu). Making the portal the only path
  removes the in-flow branch, its `.cy-menu` marker, and the duplicated
  open/close geometry. Check the narrow header (press-and-hold on New below
  `xs`) and the menu's placement under the header on a phone.
- **TerminalControlBar's "more keys" menu.** It uses `DropdownPortal`, but its
  rows are hand-written `menuitem` buttons with no keyboard navigation. It is a
  list of actions plus an "Add shortcuts..." link, which `ContextMenu` covers
  (divider, then the link as an item).
- **StepChildRunsMenu.** `DropdownPortal` with hand-written rows (status icon,
  label). `ContextMenu` items carry an icon and a `description`, which may be
  enough; check the status coloring first.
- **UndoRedoControl's history list** stays custom: hovering a row highlights
  every step it would undo, which no shared primitive does.

## Single-source the option row classes

`CustomSelect`, `HarnessDropdown`, `MultiCheckboxDropdown`, `SkillsSelect`,
and `PriorContextSelect` each spell out the same option row: `px-2 py-1.5
text-xs`, and a selected / disabled / enabled class switch. The switch is
inconsistent: in `CustomSelect` and `HarnessDropdown` a selected row has
`cy-dropdown-row-selected` without `cy-dropdown-row`, and a disabled row has
neither, which is why the touch row rule also matches `[data-listbox-value]`.
A shared `dropdownOptionRowClass({ selected, disabled, active })` helper (next
to the `cy-dropdown-row` CSS) would give every option row one stable class, so
the touch rule could key on that alone.

## Not covered yet

- **Native `<select>` elements** (12 sites, e.g. `TemplatesSection`,
  `HooksEditor`, `StepPresetsEditor`, `DateRangeFilterControls`). The OS draws
  their popups, so only the closed control can grow. Either give them the
  `.cy-select-trigger` height or replace them with `CustomSelect`.
- **Text and number inputs in the properties panels.** Their text grows inside
  `.cy-touch-text`, but fixed heights such as `h-7` do not. A
  `--cy-input-height` variable alongside `--cy-select-trigger-height` would
  cover them.
- **Workflow switcher row actions.** `ROW_ACTION_BUTTON_CLASS` in
  `WorkflowRowLayout.tsx` is a fixed `h-[30px] w-[30px]`. The row-width tiers
  are measured, so check them before making the buttons taller or wider.
- **Arbitrary text sizes** (`text-[10px]`, `text-[11px]`) do not follow the
  `--text-*` variables, so they stay the same size on a touchscreen.
