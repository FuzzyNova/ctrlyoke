# Script steps are shown with a harness, model and permission mode

- **Found:** 2026-12-01 by the inline-workflow plan's pass 27 Playwright review (hosted dashboard, onboarding dev host)
- **Area:** `src/ui/webview-react/` (Dry Run preview, step cards)
- **Severity:** low

## Symptom

In the Dry Run preview, a `type: script` step is listed with the Claude Code icon, model
`sonnet` and a permission mode, although a script step runs no harness. Step cards for
inline sub-workflow steps whose definition is a single script step also show
"Claude Code (default) · sonnet". The same applies to ordinary (non-inline) script steps.

## Steps to Reproduce

1. Load a workflow whose steps are all `type: script` (e.g. `node -e "..."`).
2. Open Dry Run, or look at the step cards in the steps panel.
3. Each script step shows a harness icon, a model and a permission mode.

## Expected

Script steps show no harness, model or permission details; workflow steps show their
child's details or none.
