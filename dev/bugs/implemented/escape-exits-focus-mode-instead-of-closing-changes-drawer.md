# Escape leaves focus mode instead of closing a changes drawer opened over it

- **Found:** 2026-12-09 by bug-hunt final step (pass 13)
- **Area:** `src/ui/webview-react/components/layout/AppViewDrawer.tsx`, `src/ui/webview-react/hooks/useFocusModeEscape.ts`
- **Resolution:** fixed in this commit

## Symptom

In desktop focus mode, open Step, Workflow or File changes. The drawer covers
the window above focus mode. Pressing Escape leaves focus mode and the drawer
stays open (now drawn under the header). A second Escape is needed to close
the drawer. The fix for
`dev/bugs/implemented/changes-drawer-escape-closes-drawer-under-open-dialog.md`
(da9963b9d) said focus mode's Escape "must still yield to the drawer", but it
doesn't.

## Steps to Reproduce

Executed as a scratch Vitest test: mount a component calling
`useFocusModeEscape()`, plus `AppViewHost` and the `Harness` from
`AppViewDrawer.test.tsx`, with `focusModeOpen=true`, then open the drawer.
Press Escape on the drawer and advance timers. Result: `focusModeOpen` is
`false` and the drawer's `onExited` was called 0 times.

## Root Cause

da9963b9d moved the drawer's Escape listener (`AppViewDrawer.tsx:136-145`) from
the capture phase to the bubble phase on `document`, so a `Modal` above it can
claim Escape first. `useFocusModeEscape` also listens in the bubble phase on
`document`, and because focus mode is turned on before the drawer opens, its
listener was registered first and runs first. `shouldExitFocusModeOnKey`
(`utils/focusMode.ts:18`) accepts any Escape outside `#editor-section`; the
drawer is portaled outside it, so focus mode calls `preventDefault()` and exits.
The drawer's handler then sees `defaultPrevented` and does nothing.

## Suggested Fix

Make focus mode yield while a transient app view is open, for example by having
`shouldExitFocusModeOnKey` ignore an Escape whose target is inside an open
`AppViewDrawer` (mark the drawer root with a data attribute or id), or by
having `useTransientAppView` expose whether a drawer is open and checking it in
`useFocusModeEscape`. The Modal-over-drawer ordering from da9963b9d must keep
working. Cover it in `src/ui/webview-react/test/components/layout/AppViewDrawer.test.tsx`.
