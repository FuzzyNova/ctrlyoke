# The narrow output header's ⋮ menu freezes its items and leaves other menus open

- **Found:** 2026-12-09 by bug-hunt final step (pass 12)
- **Area:** `src/ui/webview-react/components/layout/output-section/OutputSectionHeader.tsx`
- **Resolution:** fixed in 66f9343e6

## Symptom

The overflow menu added in b3393180a (Find and Export folded into ⋮ when the
header is narrow) repeats both menu bugs that c5704f66c fixed in
`BreadcrumbTrail` and `KeyValueRowsEditor`:

1. **Items frozen when the menu opens.** If you open the menu before any
   output exists, "Export output to markdown" stays disabled after output
   arrives. The `onExport`/`onToggleFind` handlers are the ones captured when
   the menu opened, so the export's pre-filled step range (which follows the
   step filter) and Find's open/closed state can be stale.
2. **The trigger stops `pointerdown`.** Other open `ContextMenu`s rely on a
   document `pointerdown` to close, so tapping ⋮ leaves, for example, an open
   breadcrumb or secret menu stacked under the new one.
3. If the header widens while the menu is open, the trigger unmounts but the
   menu stays at its old position, because it renders outside the
   `isHeaderNarrow` branch. Found by reading the code.

## Steps to Reproduce

1. Render `OutputSectionHeader` narrow with `hasOutput={false}` and open the
   ⋮ menu.
2. Re-render with `hasOutput={true}`. The Export item is still disabled.
3. Mount another `ContextMenu`, then press the ⋮ trigger. The other menu's
   `onClose` is called 0 times.

Steps 1-3 were confirmed with scratch Vitest tests (bug-hunt pass 12).

## Root Cause

`openOverflowMenu` (around line 124) stores `items: overflowActions` in
state. The trigger (around line 384) calls `stopPropagation()` in
`onPointerDown`.

## Suggested Fix

Follow c5704f66c. Keep only the anchor `{ x, y }` in state, build the items
at render time, and replace the stop-propagation with a
`wasOpenOnPointerDown` ref. Also close the menu when `isHeaderNarrow`
becomes false. Add cases to the "narrow overflow menu" block in
`src/ui/webview-react/test/components/layout/OutputSectionHeader.test.tsx`.
