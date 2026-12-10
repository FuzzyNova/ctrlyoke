# The narrow output ⋮ menu stays open after the header switches to the Terminal tab

- **Found:** 2026-12-09 by bug-hunt final step (pass 13)
- **Area:** `src/ui/webview-react/components/layout/output-section/OutputSectionHeader.tsx`
- **Resolution:** fixed in this commit

## Symptom

With the narrow output header's ⋮ menu open, switching the section to the
Terminal tab unmounts the ⋮ trigger but leaves the "Output actions" menu
floating where it was, offering Find and Export for the output that is no
longer shown. `autoFocusOutputOnExecution` can switch tabs with no user input,
so this can happen while nobody touches the screen.

## Steps to Reproduce

Executed as a scratch Vitest test: render `OutputSectionHeader` narrow with
`activeOutputTab: "output"`, open the ⋮ menu, then re-render with
`activeOutputTab: "terminal"`. The trigger is gone and `role="menu"` is still
in the document.

## Root Cause

66f9343e6 closes the menu when the header widens (`useEffect` on
`isHeaderNarrow`, `:103-105`) and renders it only while
`overflowAnchor && isHeaderNarrow` (`:412`), but the trigger is also only
rendered on the Output tab. Neither the effect nor the render guard checks
`activeOutputTab`.

## Suggested Fix

Derive one `showOverflowTrigger` boolean (narrow and on the Output tab), use it
for the trigger, the close effect and the menu's render guard. Extend the
"narrow overflow menu" block in
`src/ui/webview-react/test/components/layout/OutputSectionHeader.test.tsx`.
