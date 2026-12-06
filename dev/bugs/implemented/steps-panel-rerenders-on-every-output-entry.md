# The steps panel and chip rail re-render on every streamed output entry

- **Found:** 2026-11-27 by the round-14 dashboard step of the workflow-step plan (claude-cli)
- **Area:** `src/ui/webview-react/components/layout/WorkflowStepsPanel.tsx`, `src/ui/webview-react/components/steps/StepChipRail.tsx`
- **Resolution:** fixed in this commit

Follow-up: queue rows and context percentages subscribe to the latest
prompt-phase output references, so they update when relevant output arrives
without re-rendering for unrelated entries.

## Symptom

`WorkflowStepsPanelInner` and `StepChipRail` re-render on every `workflowStore`
write, including each streamed output entry, and pass a new `getLatestOutput`
callback to every step row on each entry append. Nothing visibly breaks, but a
long run spends render time in the steps list for output it never shows.

## Steps to Reproduce

1. Render `<WorkflowStepsPanel />` inside a React `Profiler`.
2. Call `useWorkflowStore.getState().appendLiveEntry(...)` with an ordinary
   status or CLI entry.
3. The profiler reports a commit for the panel on every append.

## Root Cause

Several hooks the panel and the rail call read the whole store with a
selector-less `useWorkflowStore()`, which subscribes to every field:
`WorkflowStepsPanel.tsx` (the destructure ending around line 864),
`StepChipRail.tsx:404`, `hooks/useStepListContextMenus.tsx:42`,
`hooks/useStepStatus.ts:22`, `hooks/useContextPct.ts:29`,
`hooks/useLatestStepOutput.ts:13`, and `components/steps/StepCounter.tsx:24`
(rendered inside the panel). `useLatestStepOutput` also derives `getLatestOutput`
from `liveOrderedEntries`/`historyOutputs.orderedEntries`, so its identity
changes on every entry append and every row receives a new prop.

The same selector-less call re-renders components outside the panel on every
entry too: `Header.tsx:86` (always mounted), `WorkflowControls.tsx:67`,
`hooks/useWorkflowExecutionControls.ts:80`, `StepEditor.tsx:289` and
`StepColorField.tsx:36`. (Line numbers checked 2026-12-05.)

This predates the sub-workflow work: the round-13 review attributed the churn
to `useSubWorkflowRanWithIndex`, but before `cfda4254f` the panel already
subscribed this way. Round 14 made that hook return a memoised primitive, so
it no longer adds a scan and a `JSON.stringify` per render or a re-render of
its own; it could not by itself stop the panel re-rendering.

## Suggested Fix

Replace each selector-less `useWorkflowStore()` listed above, both inside and outside
the panel, with field selectors or `useShallow` (`zustand/react/shallow`; zustand ^5,
not used in the webview yet), reading exactly the fields each one uses. Make the
latest-output lookup per row: either a selector that returns the stored entry reference
for one step, or a callback that reads `getState()` lazily where only event handlers
need it.

Then add a test that wraps the whole `<WorkflowStepsPanel />` in a React `Profiler`
and asserts no commit across ordinary appends. `test/components/layout/WorkflowStepsPanelLanes.test.tsx`
already has a render-count test (around line 496), but it profiles a
`useSubWorkflowRanWithIndex` probe, not the panel, so this is a new test rather than an
extension of that one. Add a similar check for `Header`.
