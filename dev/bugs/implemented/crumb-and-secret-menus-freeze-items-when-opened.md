# Breadcrumb and secret-picker menus freeze their items at the moment they open

- **Found:** 2026-12-09 by bug-hunt final step (claude-cli)
- **Area:** `src/ui/webview-react/components/workflow/BreadcrumbTrail.tsx`, `src/ui/webview-react/components/shared/KeyValueRowsEditor.tsx`
- **Resolution:** fixed in this commit

## Symptom

- **Secret picker:** if the user taps a key/value row's key button before the secrets list has loaded, the menu shows the disabled "No secrets configured." row. It stays that way after the secrets arrive. Secrets added or removed elsewhere while the menu is open don't appear either. The check mark, taken from `row.value`, is also frozen.
- **Breadcrumb crumb menu:** while the attempts/passes menu on a running step's crumb is open, a new retry adds attempt 3. The menu still lists only attempts 1 and 2, and its check mark and `onSelect` closures still come from the old frame.

Both are regressions from commit `e6b4c4def`. The old in-flow lists rendered from current props and state on every render.

## Steps to Reproduce

Executed in Vitest; both tests fail on the current code:

1. Render `KeyValueRowsEditor` with an empty secrets store, click a row's key button, then load secrets (`setEntries`). No `TOKEN →` item appears.
2. Render `BreadcrumbTrail` with a crumb menu of 2 attempts, open it, then re-render with 3 attempts. The menu still has 2 items.

## Root Cause

Both components build the menu once, in the click handler, and keep the built `items` array in state:

- `BreadcrumbTrail.tsx:40-55`: `openMenu` copies `menu.items` (labels, the `current` flag and `onSelect`) into state.
- `KeyValueRowsEditor.tsx:466-497`: copies `secretNames` and the row's current value into `secretMenu.menu.items`. The menu is rendered at `:634`.

`ContextMenu` renders the `items` it is given, so later changes to props or the store never reach an open menu.

## Suggested Fix

Store only what the open menu needs in state: the anchor position, plus the row id for the secret picker. Build `items` during render from the current props and store: `menu.items` for the crumb, `secretNames` and the current row for the picker. Close the secret menu if its row no longer exists.

Tests:

- `src/ui/webview-react/test/components/workflow/BreadcrumbTrail.test.tsx`: an attempt that arrives while the menu is open shows up.
- `src/ui/webview-react/test/components/shared/KeyValueRowsEditor.test.tsx`: secrets that load after the picker opened show up.
