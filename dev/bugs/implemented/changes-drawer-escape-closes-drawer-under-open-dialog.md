# Escape closes the changes drawer instead of a dialog open on top of it

- **Found:** 2026-12-09 by bug-hunt final step (claude-cli)
- **Area:** `src/ui/webview-react/components/layout/AppViewDrawer.tsx`
- **Resolution:** fixed in this commit

## Symptom

While the Step, Workflow or File changes drawer is open, a dialog opened on top of it does not close when you press Escape. The drawer slides away and the dialog stays open. Examples are Export run, Save, Duplicate and Template from the header, or an approval `ChoiceModal`/`BatchApprovalModal` that arrives mid-run. With the header overflow menu or the workflow switcher dropdown open, one Escape closes both that menu and the drawer.

## Steps to Reproduce

1. Open Workflow changes. The drawer opens below the header, and the header stays usable.
2. From the header, open a dialog such as Export run.
3. Press Escape. The changes drawer closes and the Export dialog stays open.

Executed: a Vitest test that mounts `AppViewDrawer`, then a `Modal`, then sends Escape. The Modal's `onClose` was called 0 times, and the drawer's close ran instead.

## Root Cause

`AppViewDrawer.tsx:142` registers its Escape handler with `document.addEventListener("keydown", handleEscape, true)`, which is the capture phase. The drawer mounts before any dialog opened over it, so its capture listener runs first. It calls `preventDefault()` and closes the drawer. `Modal`'s capture listener (`Modal.tsx:86`) then sees `defaultPrevented` and does nothing.

`dev/bugs/implemented/escape-in-settings-modal-closes-settings-drawer.md` fixed the same class of bug by moving `Modal` to the capture phase. That fix depends on drawers listening in the bubble phase, as `GlobalSettingsDrawer.tsx:265` and `HistorySearchDrawer` do. `AppViewDrawer` was modeled on the Settings drawer (commit `19dbe419a`) but uses the capture phase.

## Suggested Fix

Listen in the bubble phase, as `GlobalSettingsDrawer` does, and return early when `event.defaultPrevented` is set, so that dialogs and menus handle Escape first. The focus-mode Escape (`useFocusModeEscape`, a bubble listener that checks `defaultPrevented`) must still yield to the drawer: an Escape with no dialog open should close the drawer and keep focus mode on.

Test: in `src/ui/webview-react/test/components/layout/AppViewDrawer.test.tsx`, mount the drawer and then a `Modal`, press Escape, and assert that only the Modal closes. Also assert that a plain Escape still closes the drawer.
