# Crumb and secret-picker menu buttons stop pointerdown, so other open menus never close

- **Found:** 2026-12-09 by bug-hunt final step (claude-cli)
- **Area:** `src/ui/webview-react/components/workflow/BreadcrumbTrail.tsx`, `src/ui/webview-react/components/shared/KeyValueRowsEditor.tsx`
- **Resolution:** fixed in this commit

## Symptom

An inline breadcrumb can have several levels that each offer attempts or passes. If the user opens the outer crumb's menu and then taps the inner crumb's chevron, both menus stay open and overlap. The same happens with a crumb menu open when the user taps a secret key button, or the other way round. Commit `e6b4c4def` promised outside-tap closing for these menus, and this case doesn't get it.

## Steps to Reproduce

Executed in Vitest; both tests fail on the current code:

1. Render a `BreadcrumbTrail` with two crumbs that each have a menu, open the first, then click the second crumb's menu button. Two `role="menu"` elements are present where one is expected.
2. Open a crumb menu, then click a `KeyValueRowsEditor` key button. Again two menus are open.

## Root Cause

`ContextMenu` closes when it sees a `pointerdown` on `document`. Each trigger button stops `pointerdown` propagation, at `BreadcrumbTrail.tsx:64` and `KeyValueRowsEditor.tsx:464`. This is so that clicking a trigger while its own menu is open toggles the menu shut instead of closing and immediately reopening it. But it also hides the event from every other open `ContextMenu`. Each `CrumbMenu` keeps its own state, so nothing else closes the first menu.

## Suggested Fix

Don't stop propagation on the triggers. Pick one of:

- Record in a ref, during `onPointerDown`, whether this trigger's menu was open, and skip reopening in `onClick` if it was.
- Give `ContextMenu` an option naming an element (the trigger) that its outside-press check ignores, so only the menu that trigger owns skips closing.

`EditorStepActions.tsx:196` uses the same stop-propagation pattern. Check it and fix it the same way if it has the same problem.

Tests:

- `src/ui/webview-react/test/components/workflow/BreadcrumbTrail.test.tsx`: opening a second crumb's menu closes the first.
- Clicking an open crumb's own trigger still closes it and does not reopen it.
