# Script steps are shown with a harness, model and permission mode

- **Found:** 2026-12-01 by the inline-workflow plan's pass 27 Playwright review (hosted dashboard, onboarding dev host)
- **Area:** `src/ui/webview-react/` (Dry Run preview, step cards)
- **Resolution:** fixed in this commit

## Symptom

In the Dry Run preview, a `type: script` step is listed with the Claude Code icon, model
`sonnet` and a permission mode, although a script step runs no harness. Step cards for
inline sub-workflow steps whose definition is a single script step also show
"Claude Code (default) · sonnet". In the steps panel, ordinary (non-inline) script step
cards are fine: `WorkflowStepsPanel.tsx:982` returns no harness for non-prompt steps. Dry Run
mislabels them, though.

## Steps to Reproduce

1. Load a workflow whose steps are all `type: script` (e.g. `node -e "..."`).
2. Open Dry Run, or look at the step cards in the steps panel.
3. Each script step shows a harness icon, a model and a permission mode.

## Expected

Script steps show no harness, model or permission details. Workflow (sub-workflow) steps show
none either (decided 2026-12-05). A single-prompt inline step keeps showing its prompt's
harness and model.

## Root Cause

- **Step cards:** `getInlinePromptStep` (`subWorkflowDisplay.ts:113`) tests
  `isPromptStep(step.workflow)`. A multi-step inline definition (`{ steps: [...] }`) has no
  `type` key, so it passes that test. A `steps:` form containing one script step is
  therefore treated as a prompt and gets the default harness and model.
  `resolveEffectiveStepHarness` (`subWorkflowDisplay.ts:189`) inherits the same mistake.
- **Dry Run:** `DryRunModal.tsx` never checks `step.type`, although
  `StepExecutionPreview.type` exists (`ExecutionPreviewTypes.ts:152`). These places show
  harness, model or permission with no check:
  - `StepKindIcon` / `stepKindDescription` (around `:203-225`)
  - the `SummaryPanel` Harness, Model, Execution, Session and Permission rows (around `:1031-1051`)
  - the permission badge (around `:1621`)
  - the `SegmentedTabBar` `harnessId` (around `:1683`)
- On the server, the preview's `harnessIds` summary (`ExecutionPreviewService.ts:627`) leaves
  out only file children, so script steps add a harness to the summary.

## Suggested Fix

- Step cards: in `getInlinePromptStep`, require
  `isSingleStepInlineDefinition(step.workflow) && isPromptStep(step.workflow)`. The helper
  already exists at `CtrlYokeTypes.ts:1588`.
- Dry Run: add one shared predicate, e.g. `previewStepRunsHarness(step)`, next to
  `getFileSubWorkflowPath`. It returns false for `type: script`, file children and `nested`
  workflow entries. Use it at every Dry Run place listed above, and show the script or
  workflow icon from `getStepKindIconClass` instead of a harness icon.
- Use the same predicate in `ExecutionPreviewService`'s `harnessIds` summary, so the
  server and the webview decide this in one place. No "runs a harness" helper exists today,
  and `isExecutionStep` doesn't fit because it counts script steps.
- Tests: Vitest for `DryRunModal` with a script step and a workflow step, and for the step
  card of a one-script `steps:` inline definition. Add an extension test for the
  `harnessIds` summary.
