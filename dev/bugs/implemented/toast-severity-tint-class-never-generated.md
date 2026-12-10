# Toast severity tint is never generated, so every toast has a plain background

- **Found:** 2026-12-09 by bug-hunt final step (pass 13)
- **Area:** `src/ui/webview-react/components/shared/ToastViewport.tsx`
- **Resolution:** fixed in this commit

## Symptom

Since 7b83e329f ("make toast backgrounds opaque"), success, warning, error and
info toasts all show the plain editor background with only a colored border.
The translucent severity tint that commit meant to paint over the opaque base
is missing for every severity.

## Steps to Reproduce

1. Build the webview (`npm run compile:webview`).
2. Search `out/ui/webview-react/assets/style.css` for
   `linear-gradient(var(--color-toast-success-tint` or any
   `linear-gradient(var(--color-severity-` rule.
3. There are none. The only `background-image` rules are Tailwind's own.

Executed on the 20:18 build of this branch: the CSS defines the
`--color-toast-success-tint` variable but has no rule using it, and
`dashboard.js` still contains the interpolated class template.

## Root Cause

`tintLayer()` (`ToastViewport.tsx:32-34`) builds the arbitrary-property class
from a template literal:
`` `[background-image:linear-gradient(var(${tintVar}),var(${tintVar}))]` ``.
Tailwind's scanner only sees the literal source text, which contains
`${tintVar}`, so it never generates the four real class names. This is the
"dynamic class names" sharp edge in `.github/instructions/webview-react.instructions.md`.

## Suggested Fix

Write the four class strings out literally, one per `case` in
`getSeverityClasses`, or move each tint into a named class in `globals.css`.
Add a test that pins the literal class names in the rendered toast (jsdom has
no Tailwind, so the test can only check class strings; a literal string in the
source is what makes the rule exist).
