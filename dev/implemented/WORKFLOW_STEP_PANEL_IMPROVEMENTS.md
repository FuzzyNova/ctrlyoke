# Workflow Step Panel Improvements Plan

**Status:** Complete, 2026-12-30. See [Progress](#progress). Planned 2026-11-09.

Nathan settled every [decision](#decisions): the first six on 2026-11-09, the rest on 2026-12-29.
There are no open questions.

Seven related improvements: five to the steps panel (`WorkflowStepsPanel` + `FinalStepFooter`), one to
the output pane's filters, and one to history search:

1. **Retry and pass rows**: every attempt of a step's current run, and every final-step pass,
   gets its own clickable row that scrolls the output pane to it.
2. **Final-step click navigation**: clicking the Final Step row scrolls the output pane to the
   most recent pass, as clicking a queue step does.
3. **Navigation in read-only workflows**: CLI-owned runs, runs owned by another VS Code window, the
   commit-message workflow, deleted workflows and history views can all be navigated, even though
   they cannot be edited.
4. **Virtualized step list**: resizing or expanding the panel with ~50+ steps is slow.
5. **Steps panel follows the output pane**: the panel scrolls itself to keep the step being read in
   view, until the user scrolls it away.
6. **Hide individual attempts**: the eye button and the filter drawer hide one attempt of a step, not
   only the whole step.
7. **Search results and status messages name their attempt**: opening a history search result lands on
   the attempt it came from.

Plus [final-step pass dividers](#part-2b-final-step-pass-dividers-in-the-main-list) in the main
list (Part 2b).

They are one plan because (1) changes row heights that (4) has to estimate, and (1), (2) and (3)
share one navigation path. (6) reuses the attempt keys that (1) and (3) introduce,
and (7) gives it the attempt of each status message and search result.

---

## What changed since the plan was written

| Change in the code                                                                                                                                                                          | Effect on this plan                                                                                                                 |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Attempts with activity (every current run) never collapse in the output pane. The old P3 is wrong for them, and what does collapse is a bug.                                                | Phase 2 removes attempt collapsing. `scrollToAttempt` needs no expand step and no pending navigation. See [decision 7](#decisions). |
| `isStepListBlocked` is now separate from `isLineageReadOnly` (`useStepListContextMenus`). A run-mode child frame is lineage-read-only but its steps are selectable, and a test covers that. | Gate selection on `isStepListBlocked`. The old `!isLineageReadOnly` gate would have broken child runs. See Part 3.                  |
| Workflow (sub-workflow) steps exist, with a **Runs ▾** menu listing child attempts. Their history entries are `SUB_WORKFLOW`, not `CLI`.                                                    | No accordion on workflow steps. Pass rows and dividers must count `SUB_WORKFLOW` entries too. See [decision 9](#decisions).         |
| `handleFinalStepSelect` already lives in `useStepListContextMenus`, shared by the panel and the chip rail.                                                                                  | The final-step fix goes in one place.                                                                                               |
| `useDisplayedOrderedEntries()` is gone. Hooks now subscribe to just the entries they need, so streamed output does not re-render the panel.                                                 | The attempt index is a cached selector, not a `useMemo` over all entries. See Part 1.                                               |
| Output filters remap `firstRowIndexByTarget` and `anchorRowIndexByTarget` after filtering.                                                                                                  | `anchorRowIndexByAttempt` must be remapped in the same loop.                                                                        |
| The dashboard can show nested child runs, each with its own steps.                                                                                                                          | Expanded-list state is keyed by view address as well as target.                                                                     |
| `scrollToRowIndex` turns `smooth` into `auto`, so navigation jumps.                                                                                                                         | Part 5 only has to wait a few settling frames, not a long smooth scroll.                                                            |

---

## Problems today

P3, P4 and P7 were fixed in round 1; P2, P8 and the queue-step half of P1 in round 2; P5 and the rest of
P1 in round 3; P9 in round 4. Their rows describe the code before that. P6 was measured in round 3 and needs no fix; see
[Part 4](#part-4-virtualize-the-step-list-p6).

| #   | Problem                                                                                                                                                                                                                                                                                                                                          | Where                                                                                           |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| P1  | `Retry N of M` is live state only. The host sends `(0, 0)` when a retried step completes, so a completed step does not show that it retried. The final step never shows retries: `WorkflowInstance.onAttemptTransition` reports queue steps only.                                                                                                | `StepDetailRows.tsx`, `WorkflowInstance.reportQueueAttemptTransition`                           |
| P2  | Clicking a step scrolls to the target's anchor row, its first output. There is no way to land on "Retry 2".                                                                                                                                                                                                                                      | `useStepClickHandler.ts`, `useOutputNavigation.ts` `scrollToTarget`                             |
| P3  | The output pane's attempt collapsing is broken. Attempts with activity never collapse, but a condition script that printed nothing is swallowed by a stray "N attempts" stub. Filed as [collapsed-attempt-group-hides-silent-condition-rows](../bugs/implemented/collapsed-attempt-group-hides-silent-condition-rows.md).                        | `outputRows.ts` `getCollapsibleAttemptGroupKeys` and `buildOutputRows`, `useOutputRowsModel.ts` |
| P4  | Clicking the Final Step row or chip only selects it. It never navigates the output.                                                                                                                                                                                                                                                              | `useStepListContextMenus.tsx` `handleFinalStepSelect`                                           |
| P5  | There is no way to jump to "pass 2". The output already addresses each pass as its own target (`{ kind: FINAL_STEP, index: loopIndex }`), so only the UI is missing.                                                                                                                                                                             | `outputProjection.ts` `toOutputMessageTarget`                                                   |
| P6  | Every step row is mounted, each with its own subscriptions (settings, in-view state, linked preset, sub-workflow card, test-run badge). Mount and resize cost scale with step count.                                                                                                                                                             | `WorkflowStepsPanel.tsx`, `WorkflowStepRow.tsx`                                                 |
| P7  | Read-only workflows cannot navigate. The panel's `handleStepClick` returns early when `isExternallyManaged`. `isStepListBlocked` puts `pointer-events-none` on the scroll container, which blocks clicks and wheel scrolling. The footer's `isSelectionReadOnly` skips `onSelect`. The chip rail has no external-owner guard, so the two differ. | `WorkflowStepsPanel.tsx`, `StepChipRail.tsx`, `FinalStepFooter.tsx`                             |
| P8  | After a manual re-run, clicking the step lands on its first output ever, which is the superseded run and not the run the row describes.                                                                                                                                                                                                          | `outputRows.ts` `anchorRowIndexByTarget`                                                        |
| P9  | The panel never scrolls on its own. As the user scrolls the output, the in-view marker moves to steps that are off screen in the panel.                                                                                                                                                                                                          | `useOutputViewportSteps.ts` → `uiStore.outputInViewTargetKeys`, `InOutputView.tsx`              |

---

## Part 1: Attempt and pass data (single source)

### Attempt index selector

Put a pure builder in a new `utils/stepAttemptIndex.ts`, and its hooks in
`hooks/useLatestStepOutput.ts`, which already owns "the displayed history, live or historical":

```ts
interface AttemptIdentity {
  runIndex: number; // manual re-run (0 = original run)
  attemptIndex: number; // retry within that run (0 = initial attempt)
}

interface StepAttempt extends AttemptIdentity {
  cliOutput: CliOutput; // newest snapshot; duration and tokens derive from it
}

interface TargetAttempts {
  target: OutputMessageTarget; // QUEUE{index} or FINAL_STEP{loopIndex}
  latestRunIndex: number;
  /** Attempts of the latest run only, in chronological order. */
  attempts: readonly StepAttempt[];
}

/** Keyed by getTargetKey(target). */
type StepAttemptIndex = ReadonlyMap<string, TargetAttempts>;
```

(`StepAttemptSummary` is already taken by `src/core/StepAttemptSummary.ts`.)

- **Filter**: `OUTPUT_HISTORY_KINDS.CLI` with `isPromptExecutionPhase(entry.phase)`, as
  `useLatestQueuePromptEntries` does. Condition and worktree-setup scripts share the step's attempt
  indices but are not attempts.
- **Deduplicate** with `cliEntryIdentityKey(getCliEntryIdentity(entry))`
  (`@root/utils/OutputAttemptIdentity`). A stored timeline has two entries per attempt, the streaming
  shell and the final result. Keep the first one's position and the newest payload, as
  `mapOrderedHistoryEntriesToMessages` does. Without this, every historical step looks retried.
- **Only the latest run counts** (decision 4). Earlier runs stay in the output pane but get no rows
  here. `latestRunIndex` lets navigation land on the current run. A worktree setup or condition script of
  a later run also starts that run, with no attempts yet, so the discarded run's attempts don't come back
  while a re-run's pre-condition runs.
- **Passes**: a pass exists when any `FINAL_STEP` entry exists for its `loopIndex`: a prompt-phase
  `CLI` entry, a `SUB_WORKFLOW` entry, or a `childRunRows` row with that `pass` (1-based; a running
  child has no settlement yet). `loopCount + 1` still bounds the list, because a rewind resets
  `finalStepLoopCount` while older passes stay in the history.
  The bound is the list's only: clicking the Final Step row still goes to the newest pass with output,
  listed or not.
- **This is the durable retry count.** It works after completion and in history views, so nothing
  new is persisted. `retryStates` stays the live "of M" denominator only.

### Render cost

Commits `7b7c55c13` and `3b55ca1a0` stopped streamed output from re-rendering the whole panel. Keep
that:

- Cache the built index in a `WeakMap` keyed by the ordered-entries array, so any number of row
  selectors share one pass per store write.
- When rebuilding, reuse the previous `TargetAttempts` object for a target whose attempts are
  unchanged: the same indices and the same `cliOutput` references. Compare those directly.
  `preserveReferences` would walk every event of a streaming attempt on each store write.
- Each row subscribes to its own target: `useStepAttempts(target)`. Output for step 7 must not
  re-render step 3. Add a render-count test for it.

### Labels

- Attempts: `formatAttemptLabel(attemptIndex, true)` from `utils/outputUtils.ts` ("Initial Attempt",
  "Retry 2"), so the panel and the output headers match.
- Passes: `formatFinalPassBadge(n)` from `src/utils/FinalStepLabels.ts` ("Pass 2") inside the
  footer, where "Final Step" is already on screen. Dividers use `formatFinalPassLabel(n)`
  ("Final Step Pass 2") because they stand alone.
- No new string literals for either.

---

## Part 2: Retry and pass rows (UI)

### Queue steps: the attempts accordion

A prompt or script step gets an accordion when its **latest run** has **2 or more attempts**. A step
with an earlier run and one clean re-run gets none. Workflow steps never get one, because their
**Runs ▾** menu already lists child attempts and opens them ([decision 9](#decisions)).

```
┌──────────────────────────────────────────────┐
│ ▷  💬 Fix the failing tests            ▮ 14%│
│      Copilot CLI · gpt-6-luna               │
│      2:14 · 48.1k tks · a1b2c3 ⧉           │
│    ▾ Retry 3 ✓ · 4 attempts                  │  ← header: latest attempt + count
│    ┌──────────────────────────────────────┐ │
│    │ Initial Attempt   0:31 · 9.8k     ↻   │ │  ← indented attempt rows,
│    │ Retry 1           0:40 · 12.0k    ↻   │ │    max-height ≈ 5 rows,
│    │ Retry 2           0:29 · 11.4k    ✗   │ │    own scrollbar
│    │ Retry 3           0:34 · 14.9k    ✓   │ │
│    └──────────────────────────────────────┘ │
└──────────────────────────────────────────────┘
```

- **New component** `components/steps/StepAttemptList.tsx`, shared by queue rows and the footer.
- **Placement**: render it from `WorkflowStepRow`, as a sibling after `WorkflowStepItem`, so it is
  inside the sortable body and moves with a dragged row. It must not go inside `WorkflowStepItem`'s
  `role="button"` container (see the touchable-rows bullet in
  `webview-react-components.instructions.md`). `ParallelGroupPanel` renders members through
  `WorkflowStepRow`, so they get it too. Three details follow from being a sibling:
  - `WorkflowStepItem` draws the row's bottom border. Pass it `hideBorderBottom` when an accordion
    follows, and draw the border under the accordion.
  - Share the row's selected and dimmed styling, so the two read as one row.
  - Right-click and long-press on the accordion must open the step's menu. Unhandled, they bubble to
    the list background and open the paste menu.
- **Native `<button>`s** for the chevron, the header label and each attempt row.
- **Height cap**: 5 rows, with `overflow-y: auto` and `overscroll-behavior: contain`. Above 50
  attempts, render through `VirtualizedList` with the accordion as its `scrollContainerRef`.
- **Collapsed by default; only the user opens it** (decision 1). Nothing opens or closes it
  automatically, so rows do not jump during a run. State is
  `expandedAttemptListKeys: ReadonlySet<string>` in `uiStore`, session-only. It is in the store
  because virtualization unmounts rows. The key is
  `<workflowViewAddressKey(displayedViewAddress)>|<targetKey>:run<latestRunIndex>`: the address keeps
  a child run's step 1 apart from its parent's, and the run index makes a re-run start collapsed
  with no cleanup code. The footer's pass list uses `<address>|final-passes`.
- **The collapsed header is the summary**:

  | State                   | Collapsed header                                                         |
  | ----------------------- | ------------------------------------------------------------------------ |
  | Step running, retrying  | `▸ Retry 3 of 5 · 0:42 ⟳` ("of 5" from the live `retryStates`)           |
  | Step finished           | `▸ Retry 3 ✓ · 4 attempts`                                               |
  | Final step, many passes | `▸ Pass 3 · Retry 1 ✓ · 3 passes` (retry part only if that pass retried) |

  Read `retryStates` only while the step is `RUNNING`: the host does not reset it when a retried
  step fails. Take both numbers from it when showing "N of M", since an end condition's retry count
  can differ from `attemptIndex`. The final step has no `retryStates`, so its header has no "of M".

- **Before the retry's output arrives**: the host announces a retry before its first output. While
  `retryStates` is ahead of the attempt index, show the header from `retryStates` even when the index
  has one attempt. Otherwise removing the old `Retry N of M` row would lose the retry's first
  seconds.
  Until that output arrives, the attempt before it shows as retried or failed, not as running.
- **A pending step shows no list.** Its attempts belong to a run that a rewind discarded, and the rest of
  its row shows nothing from that run either.
- **The timer** runs only while the latest attempt is streaming.
- **Two targets in the header**: the chevron toggles the list, and the label scrolls the output to
  the latest attempt or pass.
- **While expanded**: new attempts are appended and the list scrolls to them, unless the user has
  scrolled the list up.
- **Row content**: label, duration, token total, status icon ([decision 8](#decisions)).

### Attempt status

The webview does not receive a per-attempt outcome (`ATTEMPT_TERMINATED` is not projected into the
output history), so derive it in one helper beside the index:

| Attempt                                                                | Icon                                    |
| ---------------------------------------------------------------------- | --------------------------------------- |
| Latest attempt of a queue step, or of the latest pass                  | The step's own status                   |
| Any other attempt with `errorMessage`, or a non-zero script `exitCode` | Failed                                  |
| Other superseded attempt in the same run                               | Muted retry icon, tooltip "Retried"     |
| Last attempt of an earlier pass                                        | Completed, unless it recorded a failure |

For the final step, "the latest pass" is `finalStepLoopCount`, not the newest pass with output: while the
next pass's queue runs, the final step's own status is about a pass that has no output yet.

"Retried" is neutral on purpose: an attempt whose end condition was not met finished its turn
normally, so a red ✗ would be wrong.

### Final step: pass rows in the expanded footer

- Render `StepAttemptList` in **pass mode** when there are 2 or more passes. One pass that retried
  gets the ordinary attempt accordion.
- **Placement**: in the expanded footer, directly below the details block as its **sibling**. The
  details block is a `role="button"` div, so the list cannot go inside it. It is still under
  everything `StepDetailRows` renders, as under a normal step (decision 3), and above the bar.

  ```
  review
  Final Step
  ✳ Claude Code · opus
  8:24 · 9eb07c ⧉
  [Interactive] [agent: …] [MCP[ctrlyoke]] [resume] [ec: git status …]
  ─────────────────────────────────────────
  ▾ Pass 3 ✓ · 3 passes
  ┌───────────────────────────────────────┐
  │ Pass 1            7:02 · 88.1k     ✓  │
  │ Pass 2            9:40 · 120.4k    ✓  │
  │   Initial Attempt 4:11 · 51.0k     ↻  │  ← a pass's retries, indented
  │   Retry 1         5:29 · 69.4k     ✓  │    under that pass
  │ Pass 3            8:24 · 101.9k    ✓  │
  └───────────────────────────────────────┘
  ━━ FINAL STEP  [Pass 3]  👁 Pass 3 ━━━━━━━━━
  ```

- Retries inside a pass are flattened, indented rows in the same scroller, never a second accordion.
  A pass's duration and tokens are the sum of its attempts; leave the token total out if any attempt
  has none.
- **Workflow `finalStep`**: pass rows appear, because they navigate this run's output, which **Runs**
  does not. Duration and tokens come from the pass's latest `childRunRows` row. No nested attempts.
- Each pass row gets an `InOutputViewBar` while its target is in `outputInViewTargetKeys`.
- Newest pass at the bottom, pinned to the bottom unless the user scrolled up.

### StepDetailRows cleanup

- Remove the `Retry N of M` row and the `retryState` prop, here and through `WorkflowStepItem`. The
  accordion header replaces them. `WorkflowStepRow` keeps `retryState` and passes it to the
  accordion.
- Leave the stats row as is. It describes the latest attempt, so change its duration tooltip from
  "Step duration" to "Latest attempt duration" when the step has an accordion.

---

## Part 2b: Final-step pass dividers in the main list

In a looping workflow, steps appended after a pass run after that pass. The output is chronological
(…15, pass 2, 16, 17, pass 3), but the panel puts every pass in the footer. Scrolling the output from
step 15 into pass 2 moves the in-view marker down to the footer, past 16 and 17, and then back up. A
slim divider where the pass ran keeps the marker moving down, and gives one-click navigation to an
earlier pass.

```
15  ✓ 💬 Finish CLI direct-exit sweep
      Codex · gpt-6-luna
──── ⟳ Final Step Pass 2 · 9:40 ───────────────   ← divider row (slim, ~20px)
16  ✓ 💬 Finish interactive session-error detection
17  ✓ 💬 Route remaining CLI error exits …
━━ FINAL STEP  [Pass 3] ━━━━━━━━━━━━━━━━━━━━━━━━   ← latest pass stays in the footer
```

- **Which passes**: only a pass with queue steps after it in the list. Workflows that never append
  after a pass see no change.
- **Position**: after the highest queue `stepIndex` with output ordered before the pass's first
  entry. Using the maximum keeps a later rewind from moving it. Count `CLI` and `SUB_WORKFLOW`
  entries, condition scripts included, but not status lines: a settings notice can be recorded for a step
  that has not run. If the
  position falls inside a parallel group, put the divider after the group. A pass that ran before every
  queue step, such as an orchestrator's first pass, goes at the top of the list.
- **Content**: the final-step icon, `formatFinalPassLabel(n)`, muted duration, the footer's identity
  colour, and an `InOutputViewBar` while the pass is in view. No harness, model or stats.
- **Behaviour**: a native `<button>` that acts like a footer pass row. Not draggable, not a droppable,
  no context menu (stop the event, so the paste menu doesn't open). It sits in the done section or on
  the done/pending boundary, before the `DndContext`.
- The footer's "👁 Pass N" badge still shows. The footer summarizes every pass; the divider marks
  one pass's place in the sequence.
- **Rejected**: full final-step rows in the list. They repeat the footer for every pass and lengthen
  the long looping lists that Part 4 is trying to speed up.

---

## Part 3: Navigation (P2, P4, P5, P7, P8)

### One click path

Extend `useStepClickHandler.ts` with one helper, `navigateOutputTo(target, attempt?)`, that owns the
`requestAnimationFrame` and the "does the output have this target" check now written inline there.

| Click                                   | Selection (when allowed)                  | Navigation                                                                                                              |
| --------------------------------------- | ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Queue step row or chip                  | unchanged (`selectPrompt` / multi-select) | `scrollToAttempt(target, { runIndex: latestRunIndex, attemptIndex: 0 })` if `latestRunIndex > 0`, else `scrollToTarget` |
| Attempt row                             | the owning step                           | `scrollToAttempt(target, attempt)`                                                                                      |
| Final Step row (bar or details) or chip | `handleFinalStepSelect`                   | `scrollToTarget({ FINAL_STEP, latestPassLoopIndex })`                                                                   |
| Pass row or pass divider                | `handleFinalStepSelect`                   | `scrollToTarget({ FINAL_STEP, loopIndex })`                                                                             |
| A pass's nested attempt row             | `handleFinalStepSelect`                   | `scrollToAttempt({ FINAL_STEP, loopIndex }, attempt)`                                                                   |

- Workflow steps have no CLI attempts, so they always use `scrollToTarget`. Their child attempts are
  listed together at that anchor.
- `latestPassLoopIndex` is the newest pass **with output**, not `finalStepLoopCount`: while the next
  pass's queue is running, that pass has no output yet. With no output at all, only select.
- Add the final-step navigation in `useStepListContextMenus`, beside `handleFinalStepSelect`, so the
  panel and chip rail both get it.
- Keep the current rule that a `Ctrl+Click` which removes a step from the selection does not scroll.

### Navigation is never gated on editability (P7)

| State                                                        | Source today                     | What it blocks today                                   |
| ------------------------------------------------------------ | -------------------------------- | ------------------------------------------------------ |
| Run owned by the CLI, another window or another runner       | `isExternallyManaged`            | Panel click does nothing (the chip rail still selects) |
| Commit-message workflow, deleted workflow                    | `isStepListBlocked`              | Every click, and wheel scrolling of the list           |
| Definition view of an inline workflow whose step has started | `isStepListBlocked`              | Same                                                   |
| Final step in any of the above                               | `finalStepSelectionIsReadOnly`   | `onSelect`                                             |
| Read-only child run (run-mode frame)                         | `isLineageReadOnly`, not blocked | Nothing. Selection and navigation work; keep it so     |
| Browsing an older run                                        | `isViewingHistory`               | Nothing; keep it so                                    |

Changes:

- Split each handler into **navigate (always)** and **select (gated)**. Compute
  `allowSelection = !isExternallyManaged && !isStepListBlocked` once in `useStepListContextMenus` and
  use it in the panel, footer and chip rail. **Do not use `isLineageReadOnly`**: it is also true for
  read-only child runs, whose steps must stay selectable (`WorkflowStepsPanelRunMode.test.tsx`).
- When selection is not allowed, a plain click navigates and a modifier click does nothing.
- Remove `pointer-events-none` from the list container in **both** the panel and the chip rail. Keep
  `opacity-60 select-none`.
- That class was the only guard for some actions, so add real ones in the same commit:

  | Action                                                              | Guard to add                                                                                          |
  | ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
  | Step and blank-area context menus (Delete, Disable, Move, Paste, …) | Include `isStepListBlocked` in `menusReadOnly`, with its own read-only label. Copy items stay on.     |
  | **Runs ▾** → Delete, and **Delete Child Run…**                      | Disable when `isStepListBlocked`. Opening a run stays on.                                             |
  | Select All, Select to Here, `Ctrl+A`                                | Require `allowSelection`                                                                              |
  | Drag and the **Fail Fast** checkbox                                 | Already covered for lineages by `canReorder`. Add `!isExternallyManaged`, which it does not check now |

  The Delete and paste keys and the final step's toggle already checked `isLineageReadOnly`. Round 1
  also guarded what this table missed: Set Start Position in externally owned runs, **Add to
  Selection**, the linked preset chip, **Edit Preset…**, and **Save as Preset…**. The guard is
  `useIsStepListBlocked`.

- `FinalStepFooter`: `isSelectionReadOnly` gates only the select half. The bar and details always look
  clickable.
- `WorkflowStepsPanelRunMode.test.tsx` "still dims and blocks the list of a started definition-mode
  wrapper" must change to: dimmed, scrollable, no selection, no edits.

### `scrollToAttempt` on the navigation controller

`OutputNavigationController` (`utils/outputNavigation.ts`) gains:

```ts
scrollToAttempt: (
  target: OutputMessageTarget,
  attempt: { runIndex: number; attemptIndex: number },
  options?: OutputNavigationOptions
) => void;
```

1. **Remove attempt collapsing first** (phase 2, [decision 7](#decisions)). Every attempt then always
   has rows, so nothing has to be expanded before scrolling.
2. **Row map**: `buildOutputRows` returns `anchorRowIndexByAttempt`, keyed by
   `getAttemptRowKeyBase(targetKey, runIndex, attemptIndex, undefined)`. Record the attempt's **first**
   `CLI_HEADER` of any phase (set only if absent), so a pre-condition's block counts as the start of
   its attempt.
3. **Filter remap**: add the map to the loop after `applyOutputRowFilters` that rewrites the other two.
   `CLI_HEADER` rows are never filtered out, so every anchor survives.
4. **Fallback**: with no row for the attempt (hidden step, truncated output), call
   `scrollToTarget(target)`, which already lands on a hidden step's `STEP_HIDDEN` placeholder.
5. Otherwise it is `scrollToRowIndex`, stabilization included.

### Tests (navigation)

- `test/hooks/useStepClickHandler.test.ts`: a re-run step goes to the latest run; navigation without
  selection when `allowSelection` is false; a modifier click then does nothing.
- Final step: goes to the newest pass with output, not `loopCount`; no navigation without output.
- `test/hooks/useOutputNavigation.test.ts`: `scrollToAttempt` on a visible attempt, a hidden target
  and a missing attempt.
- `test/utils/outputRows.test.ts`: `anchorRowIndexByAttempt` with several activities, several runs, a
  pre-condition, a final-step pass, a parallel group header before the attempt, and an active filter.
- `WorkflowStepsPanel.test.tsx` and `StepChipRail.test.tsx`: each read-only state in the table
  navigates, does not select where blocked, and exposes no edit.

---

## Part 4: Virtualize the step list (P6)

**Measured on 2026-12-30: not needed, so not built.** The design below is kept in case that changes.

Measured in headless Chromium on macOS, with a production build of the hosted dashboard, a stopped run, and
60 pointer moves on the steps panel's separator. The 112-step list is this workflow's own run with its steps
repeated.

| Per resize move            | 14 steps | 112 steps |
| -------------------------- | -------- | --------- |
| Main thread, total         | 11.2 ms  | 13.1 ms   |
| Script                     | 4.9 ms   | 4.4 ms    |
| Layout                     | 1.3 ms   | 2.3 ms    |
| Frame time, median and p95 | 16.7, 18 | 16.7, 18  |
| Expand from the chip rail  | 17 ms    | 40 ms     |

- **A resize holds 60 fps at 112 steps.** Script time does not grow with the step count, so no stray
  re-render is left to fix. Hiding every row saved only 2.4 ms per move, which is the most virtualization
  could save.
- `content-visibility: auto` saved 1.1 ms of layout, which is not worth its estimated heights.
- With the CPU slowed 4 times, moves at 112 steps took about 62 ms, and the slowest frames 35 ms. Most of
  that cost is outside the step list.
- **Not measured**: a VS Code webview, and a run that is streaming output. If a resize is still slow there,
  profile it as below before building any of this.

### Measure first

Profile a 100-step workflow while dragging the panel separator:
`CTRLYOKE_DEV_HOST_RENDERER_PORT=<port>` on the dev host, then
`npm run dev:host:profile -- --target dashboard`. Decide from the result:

- **React re-rendering dominates**: find what re-renders `WorkflowStepsPanelInner` during a resize
  (`App.tsx`'s `onResize` store writes, `useElementNarrow` crossing its boundary) and fix that first.
  It is cheaper, and may be enough.
- **Layout and paint dominate**: virtualize. As a stop-gap, `content-visibility: auto` with
  `contain-intrinsic-size` on `WorkflowStepRowFrame` cuts off-screen layout without touching dnd-kit.

Skip the rest of Part 4 if a cheaper fix holds a smooth resize at 100 steps;
Part 5 works without it.

### Model: one item list

```ts
type StepPanelItem =
  | { kind: "doneStep"; key: string; index: number; estimate: number }
  | {
      kind: "group";
      key: string;
      groupId: string;
      pending: boolean;
      estimate: number;
    }
  | { kind: "pendingStep"; key: string; dragId: string; estimate: number }
  | { kind: "passDivider"; key: string; loopIndex: number; estimate: number }
  | { kind: "pendingTail"; key: string; estimate: number };
```

- Put the kinds in `DashboardConstants.ts`.
- **Order**: done items, then `previewDragState.order`, then the tail slot, as in the DOM today.
- **Keys**: pending items use their container's drag id, done steps keep `step-${index}-${name}`. Read
  the keys and the rows from the same `(previewDragState, steps)` pair (see the drag-id bullet in the
  components instructions).
- **Estimates** are O(1) per item and precomputed. They depend on pointer type, step type (a workflow
  step has subtitle, stats and chip lines), overrides, a failure message, and an expanded accordion.
  `measureElement` corrects them after mount.

### Rendering: flow spacers, not absolute rows

Use `useVirtualizedListFoundation` directly. `VirtualizedList` positions rows absolutely, which does
not suit this panel. Render the visible items in normal flow with spacers, because:

- dnd-kit's `getTransformAgnosticClientRect` inverts only an element's own transform. A `translateY`
  on a virtual wrapper is an ancestor transform and would shift every measured rect.
- The live preview really reorders DOM nodes, and `useDerivedTransform` animates the change. Flow
  layout keeps both working.

Details the first draft missed:

- **Spacers between pinned items.** The foundation keeps a focused row mounted outside the range, so
  the rendered items can have gaps. Emit a spacer wherever `item.start` is past the previous item's
  `end`, not only at the top and bottom.
- **Done rows stay outside the `DndContext`.** Split the rendered items at the done/pending boundary.
  `ParallelGroupPanel` calls `useSortable` for done groups as well, and moving them inside would
  register them with the drag.
- `SortableContext.items` keeps receiving every pending id, mounted or not.
- **Measure in every mode.** Wrap each item in a transform-free `div` with `data-index` and
  `measureElement`, below the threshold too, so Part 5 has real offsets for any list length.
- Virtualize at 40 items or more. Smaller workflows, and most tests, keep rendering every row.

### Drag-and-drop

dnd-kit only collides with **mounted** droppables. So **mount the whole pending
section while a drag is active** ([decision 10](#decisions)), and window again on drop or cancel. It is correct by construction,
leaves the tuned collision and preview loop alone, and costs one larger render at drag start.

- The rows mounted above the dragged one replace estimated heights with real ones, which can move it.
  Correct `scrollTop` by the dragged row's offset change in a layout effect, before the first
  `onDragOver` applies.
- If profiling shows a slow drag start on long lists, move to a range that only grows during a drag,
  with the dragged item pinned.
- Verify in the dev host with the **keyboard** sensor (Space, arrows, Space); the components
  instructions explain why pointer simulation does not work here. Cover: top to bottom across rows
  that were unmounted, into and out of a parallel group, a multi-selected block, and the first and
  last slots.
- `settling over a modelled layout` and `WorkflowStepsPanel group drag settling` must pass unchanged.
  Add one drag test above the threshold with `offsetHeight` stubbed, since jsdom reports 0.

### Not affected

Keyboard and multi-select actions use store indices. `PauseBoundary` is part of its row's item. The
context menus are per row and per container.

---

## Part 5: Steps panel follows the output pane

### Behaviour

- **Following** (the default): as the user scrolls the output, the panel scrolls to keep the step
  being read visible.
- **A manual scroll disarms it**: when the user scrolls the panel and the step being read leaves its
  viewport, the panel stays put.
- **It re-arms** as soon as the step being read is visible in the panel again, however that happens.
  There is no button or setting: the panel follows while you can see what it is following.

### Which row is "the step being read"

The first (topmost) entry of `inViewTargetKeys`, which is the step the sticky header names. Return it
from `resolveOutputViewportSteps` as `readingTargetKey`, and store it in `uiStore` as
`outputReadingTargetKey: string | null`. Set both values in one store write, since this runs in the
scroll event.

- Queue step → its item.
- Group member → its own row, which is always mounted.
- Final-step pass → its divider, else the footer. The footer is always visible: do not scroll, and do
  not disarm.
- `null` (terminal tab, collapsed or empty output) → do nothing.

### Scrolling rule

- Keep the row inside a **comfort band**: the viewport inset by about one row at each end. Inside it,
  do nothing.
- Outside it, scroll the minimum distance. If the row is more than a viewport away, place it one third
  of the way down.
- Instant scrolling, at most one per animation frame. Keep only one frame pending, with its id in a
  ref (see the `requestAnimationFrame` bullet in the hooks instructions).
- Part 4 was skipped, so every row is mounted: read the row's rectangle relative to the scroll container.
  Hide this behind one `getItemOffset(container, targetKey)` function, so a virtualizer could supply it later.

### Telling user scrolls from our own

Use the output pane's method, which is two checks (`utils/outputAutoscroll.ts`):

- **Position echo**: remember the `scrollTop` the hook wrote. A scroll event within 1px of it with no
  recent input is ours (`isProgrammaticScrollEcho`).
- **Recent input**: stamp wheel, touch start and move, and scroll keys, and treat scrolling within
  `OUTPUT_USER_SCROLL_INPUT_GRACE_MS` as the user's. While the user keeps scrolling, each event renews
  the stamp, so momentum scrolling counts. For a scrollbar drag, count every scroll between
  `pointerdown` on the container and `pointerup`.

Any other scroll (virtualizer corrections, browser scroll anchoring) never disarms.

### When not to follow

- During a step drag. Resume after it ends.
- While any menu or dialog is open.
- While the output is still settling after a navigation. Add `isNavigationPending()` to the
  controller, reading `pendingNavigationRef`, and retry on the next frame until it is false.
- When the panel is collapsed to the chip rail or its mobile overlay is closed.

Live autoscroll needs no special case: the step being read is the running step, so the panel follows
the run.

### Implementation shape

- `hooks/useStepsPanelFollowOutput.ts`, owned by `WorkflowStepsPanel`. Keep `isFollowing` in a ref and
  use `useUiStore.subscribe`, so following never re-renders the panel.
- `test/hooks/useStepsPanelFollowOutput.test.ts`: inside the band, just outside, far away; wheel input
  that hides the row disarms, and showing it re-arms; our own scroll and a layout correction do not
  disarm; no scrolling during a drag or a pending navigation; group members, dividers and the footer.

---

## Part 6: Hide individual attempts

Hiding is not the attempt collapsing that phase 2 removes. Collapsing was automatic and folded a run's
attempts into one summary row. Hiding is the reader's choice, through the output filters
(`dev/implemented/OUTPUT_STEP_FILTER_PLAN.md`). Today it only knows steps: the eye button is drawn on
every attempt's header, but hides every attempt and re-run of the step behind one row.

### Behavior

One rule: **every hidden attempt has its own row in the output pane and its own cleared checkbox in the
filter drawer.** A step with several attempts never collapses into one row.

| Action                                                                    | Result for a step with 3 attempts                                      |
| ------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Eye button on an attempt's header                                         | Hides that attempt, condition scripts included; 1 hidden row           |
| Eye button on each of the 3                                               | 3 hidden rows; the step's checkbox is now cleared                      |
| Clear the step's checkbox, or **Hide output** in the minimap or step menu | The same 3 hidden rows                                                 |
| **Show** on one hidden row                                                | Shows that attempt; the other 2 stay hidden                            |
| Click a mixed step checkbox                                               | Shows all 3, as the drawer's event group checkboxes do                 |
| **Show only this step's output**                                          | Shows all of this step's attempts, and hides every attempt of the rest |
| A new retry or re-run starts while every attempt is hidden                | It starts hidden, with its own row and activity dot                    |
| A new retry or re-run starts while at least one attempt is visible        | It starts visible                                                      |

A step with one attempt looks and works as it does today: one row, no attempt label, and no nested
checkbox.

- **Hidden row**: `Step 2 · <name> · Retry 1 · hidden` with **Show**. Leave the attempt label out when
  the step has one attempt.
- **Eye button**: "Hide this attempt" when the step has several attempts, otherwise "Hide output for this
  step". It is the same on a condition script's header, which belongs to its attempt.
- **Labels** come from `formatExecutionBadge(runIndex, attemptIndex, true)` ("Initial Attempt", "Retry 1",
  "Re-run 1 · Initial Attempt"), so they match the output headers. Workflow steps use
  `formatChildRunAttemptLabel` ("Attempt 2"), as their headers do.

### Filter drawer

Under **Steps**, a step with several attempts gets one indented checkbox per attempt, in output order:

```text
[x] Step 1
[-] Step 2
    [ ] Initial Attempt
    [x] Retry 1
    [x] Retry 2
[x] Step 3
```

- The step's checkbox is checked when every attempt is visible, mixed when some are, and cleared when
  none are. Reuse the drawer's existing `indeterminate` checkbox.
- The rows are always shown, with no expander. Final-step passes nest their retries the same way.
- The footer counts both: `Showing 40 of 74 events · 1 step and 1 attempt hidden`. A step whose attempts
  are all hidden counts once, as a step. The header pill's `N hidden` is the sum of the two.

### State

Add `hiddenAttemptKeys: readonly string[]` to `OutputFilterEntry`, beside `hiddenTargetKeys`. The key is
`getAttemptRowKeyBase(targetKey, runIndex, attemptIndex, undefined)`, the same key as
`anchorRowIndexByAttempt`. Export that function. `hiddenAtMs` covers both kinds of key.

`hiddenTargetKeys` stays, because "hide this step" has to cover attempts that do not exist yet. The two
sets never overlap for one step:

- **Hiding the last visible attempt** stores the step's key and drops its attempt keys. Three separate
  hides and one step hide are therefore the same state, and cannot behave differently later.
- **Showing one attempt of a hidden step** removes the step's key and stores the keys of the other
  attempts present.
- **Any step-level hide, show or solo** drops that step's attempt keys. Solo's "already soloed" check
  also requires that there are none.
- **Pruning never promotes** attempt keys to a step key. If a rewind removes the only visible attempt, the
  next one must still start visible.

Put this in one store action, `setOutputAttemptHidden(address, targetKey, attemptKey,
presentAttemptKeys, hidden)`. `countActiveOutputFilterDimensions` counts steps and attempts as one
dimension, and `hasActiveOutputFilters` and `pruneHiddenOutputTargets` cover the new set.

### Row building

- `buildOutputRows` returns `attemptsByTarget`: every attempt of every run, in output order, hidden or not.
  The drawer, the eye button, pruning and the store action read it. Part 1's index does not fit here: it
  covers only the latest run, and leaves out script steps.
- For a hidden attempt, emit one `STEP_HIDDEN` row at its first message, keyed
  `${attemptKey}:hidden`, and skip the rest of its messages. `StepHiddenRow` gains the attempt key and
  label. In a parallel group, the attempt's later slices are skipped too.
- **`STATUS` messages** follow their attempt, which [Part 7](#part-7-search-results-and-status-messages-name-their-attempt)
  records. A status with no attempt is hidden only when the whole step is. Do not default a missing
  index to attempt 0 here.
- **Approval rows are never hidden**, as today.
- **Workflow steps**: the attempts are the child rows from `appendChildRunRows`, keyed by
  `childOutputKey`. A hidden one replaces its header, summary and latest output with the hidden row. The
  existing `hiddenChildOutputKeys` toggle, which hides only the latest output, is separate and
  unchanged. A condition script hides with the child attempt it checked (child attempts are 1-based). They
  keep counting across re-runs while the parent's attempt index restarts, so a re-run's child is found by
  its start time.
- **Row attempts**: rows built from a CLI message, and status rows that name one, already carry `runIndex` and
  `attemptIndex` (round 2). Child run rows carry none, because a child numbers its own attempts from 1 and
  the parent's settlement names the parent's. Find a child attempt by its `childOutputKey`.
- A hidden step with no attempt yet, for example one that only has a pending approval, keeps today's
  single step row.
- `anchorRowIndexByAttempt` points at the hidden row, so clicking the attempt in the steps panel scrolls
  to it and does not show it.

### Everything that reads `hiddenTargetKeys`

- **Scrolling**: `useOutputScrollTarget` finds a hidden anchor's placeholder by step. It has to match the
  attempt, or hiding Retry 2 while reading it jumps to the first hidden row. `useOutputNavigation`'s
  `scrollToTarget` reads the row after the anchor, which becomes the first attempt's hidden row.
- **Minimap**: a marker is dimmed only when the whole step is hidden. Activity while hidden is worked out
  per attempt for the rows, and per step for the marker.
- **Parallel group header**: chips keep using step keys. `isAllVisible` also needs no hidden attempts.
- **Copy All**: it copies each step's last output, so it takes the last **visible** attempt's. The label
  reads `Copy All (filtered)` when only some of a step's attempts are hidden.
- **Export**: the step range still comes from fully hidden steps. Hidden attempts count as a content
  filter, so **Apply output filters** leaves them out.
- **History search**: opening a result shows only the attempt it came from. See "Opening a result" in
  [Part 7](#part-7-search-results-and-status-messages-name-their-attempt).
- **Going to a subagent** from the drawer shows only the attempt that holds its card, so subagent facets
  need the attempt key.

### Tests (hiding attempts)

- `test/store/uiStore.test.ts`: each state rule above, and pruning that never promotes.
- `test/utils/outputRows.test.ts`: one hidden row per attempt; a hidden step with 3 attempts gives 3
  rows; condition scripts hide with their attempt; re-runs; a new retry of a hidden step; interleaved
  parallel steps; a workflow step; one attempt gives today's row; visible row keys do not change.
- `test/hooks/useOutputScrollTarget.test.ts`: hiding the attempt being read anchors to its own row.
- `test/components/output/OutputFilterDrawer.test.tsx`: nesting, checked, mixed and cleared states, the
  footer, and accessible names that include the step.
- Copy, export, minimap, and history search in their matching test files.

---

## Part 7: Search results and status messages name their attempt

Opening a history search result lands on the first match in the **step**, not in the attempt the result
came from (`getInitialMatchIndex` in `useOutputFind.ts`). With the same text in the initial attempt and
Retry 2, clicking the Retry 2 result shows the initial attempt. The index already stores
`attemptIndex`, but `projectHistorySearchResult` drops it, and nothing stores the re-run.

Status messages carry no attempt at all. `OutputHistoryTimelineAdapter` fills in run 0, attempt 0, so
hiding the initial attempt would also hide every status message of its retries.

### Status messages

- **Record it**: `StatusMessageReporter.report` takes an optional attempt (`runIndex`, `attemptIndex`), and
  `appendStatusMessage` writes both as optional fields on the `STATUS_MESSAGE_RECORDED` event, beside
  `target` as on CLI events.
- **Send it live**: add the same optional fields to `updateStatusMessage`, `StatusMessageMessage` and
  `OrderedStatusHistoryEntry`. `OutputCaptureBuffer` keeps them for its replay, or they are lost on
  reconnect. It buffers only final-step statuses; a queue step's replay from the timeline. Every sink that forwards the call has to pass them on: `WorkflowTaggedSink`,
  `DashboardBroadcastHub`, `PostMessageDashboardSink`, `CtrlYokeWebviewProvider` and `CtrlYokeHostedServer`.
- **De-duplicate without them**: `workflowStore.ts` has three status checks. `hasLiveStatus` and
  `overlayLiveHistoryEntries` do not compare attempts. `reconcileActivityEntries` does, because
  `statusActivityContentKey` is built from `cliEntryIdentityKey`. Drop the attempt from that key, so an entry
  with an attempt still matches a copy without one, and keep the attempt. Two copies that name
  different attempts are two messages, and both stay.
- **Which attempt**: the one the message is about.

  | Message                                                                                                   | Attempt                               |
  | --------------------------------------------------------------------------------------------------------- | ------------------------------------- |
  | A failure, including "Retrying attempt N" with its reason, "Continuing to the next step" and "Stopping"   | The attempt that failed               |
  | `EndConditionHandler`'s "Retrying Prompt N" and "Re-running Prompt N"                                     | The one it starts, `nextAttemptIndex` |
  | "Stopped by user", harness warnings, condition script problems, and other messages from a running attempt | The running attempt                   |
  | Ignored definition change, compatibility and missing asset or secret warnings at startup, run limits      | None: they are about the run          |

  A missing secret found while a step dispatches belongs to that attempt. The usage-limit
  "pausing until" message is about the run. A step skipped by its pre-condition names the attempt that
  ran the pre-condition, and a disabled step names none.

  Take the index from the attempt, never from the "N/M" in the text. Pass retries count separately.

- **No attempt means the step.** `OutputActivityEntry`'s `runIndex` and `attemptIndex` become optional for
  status entries, and both places that fill in 0 stop doing so: the adapter, and `appendLiveEntry` in
  `workflowStore.ts`. `outputProjection.ts` passes the missing values through. This covers run-level messages and every status
  recorded before this change.
- **Format**: the timeline stays at version 3. Both fields are optional and an older ctrlyoke ignores them.
  A bump would make new runs read-only there for no benefit.

### Search index and results

- `HistorySearchDocument` gains `runIndex`, and both it and `attemptIndex` are absent when the event names
  no attempt. `HistoryRunDocumentBuilder.getAttemptIndex` returns 0 for those today.
- `HistorySearchResult` gains the same two optional fields. `ctrlyoke history search --json` therefore gains
  them too, which is additive within the current `schemaVersion`.
- `getHistorySearchDocumentDedupeKey` adds `runIndex`. Its comment says that re-runs stay distinct, but
  identical text in attempt 0 of a run and of its re-run merges into one result today.
- Bump `INDEX_SCHEMA_VERSION` to 5. Each project's index is rebuilt once, from timelines that already hold
  the re-run of every CLI event, so existing runs benefit too.

### Opening a result

- `pendingHistorySearchNavigation` and `PendingOutputFindRequest` carry the attempt.
- Rows expose their attempt (optional `runIndex` and `attemptIndex` on `OutputRowBase`), and so does
  `OutputFindMatch`. Find prefers a match in that attempt, then one in the step, then the first match.
- `findCollapsedRunHoldingMatch` and its "already rendered" check in `OutputSection` use the attempt too.
  Otherwise a visible match in another attempt keeps the right stub closed.
- A paged run view searches unloaded pages through `useRunViewRemoteFind`. It has to follow the same order
  of preference, or a long run still lands on the wrong attempt. Its candidates arrive after find has
  opened and chosen a match among the loaded rows, so the preference must stay pending until they arrive.
  It then moves to a better match, unless the user has navigated or changed the query meanwhile.
- **Hidden attempts** (built with Part 6): show only the result's attempt. If the whole step was hidden, its
  other attempts stay hidden. `inboundMessageRouter` un-hides before any rows exist, so it cannot know the
  step's other attempts. Move this to `OutputSection`, beside the stub expansion, where
  `attemptsByTarget` is available. A result with no attempt shows the whole step, as today.

### Tests (attempt identity)

- `StatusMessageReporter`, `EndConditionHandler` and `WorkflowExecutor`: each row of the table above, on a
  retry and on a re-run.
- `OutputHistoryTimelineAdapter`: a status with an attempt, and an old one without.
- `OutputCaptureBuffer`: replay keeps the attempt. `workflowStore`: no duplicate when only one copy has it.
- Search: `runIndex` in documents and results, identical text in a re-run gives two results, and an index at
  version 4 is rebuilt.
- `useOutputFind` and `outputFind`: identical text in two attempts lands on the right one, loaded and paged;
  with no attempt it falls back to the step.
- With Part 6: a result in a hidden attempt shows only that attempt; a hidden step keeps the others hidden.

---

## Touch sizing

The panel already grows on a touchscreen (`pointer: coarse`), and new rows have to match.

- **Row height depends on pointer type.** The panel root is a `.cy-touch-text` scope, so
  `text-xxs/xs/sm` are 12/14/16px instead of 10/12/14px. A done prompt row measured 76px on a 375px
  touch viewport. Estimates read the pointer type, as `useWorkflowRowHeightEstimate` does over
  `useIsCoarsePointer`. An estimate that is too short is the harmful direction: `scrollToIndex` lands
  short, and Part 5 relies on it.
- **Heights come from CSS variables**: define `--cy-step-attempt-row-height` beside
  `--cy-touch-target` in `globals.css`, and derive the list's cap from it
  (`calc(5 * var(--cy-step-attempt-row-height))`).
- **Attempt rows, pass rows and dividers** are click targets, so give them a real touch `min-height`.
  Small icon buttons inside a row use `.cy-touch-hit` instead, which does not change its height. That
  class sets `position: relative`, and a parent with `overflow: hidden` clips it.
- **Nothing important is hover-only.** The chevron and the header label are always visible.
- **Indent with the number column's classes** (`w-[26px] pointer-coarse:w-8`), never a fixed 26px.
- **The final-step bar stays 39px tall.**

---

## Phasing

Each phase ships on its own with tests, docs and a `CHANGELOG.md` entry. The steps panel has shipped,
so entries go under **Changed** or **Fixed**.

| Phase | Work                                                                                                                                        | Depends on  |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| 1     | Navigate/select split, final-step navigation, read-only guards (P4, P7). The newest pass comes from a small helper that Part 1 then absorbs | –           |
| 2     | Remove attempt collapsing from the output pane (P3, closes the filed bug)                                                                   | –           |
| 3     | Attempt index, `anchorRowIndexByAttempt`, `scrollToAttempt`, latest-run landing (P2, P8)                                                    | 1, 2        |
| 4     | `StepAttemptList` for queue steps and passes; remove the `Retry N of M` row (P1, P5)                                                        | 3           |
| 5     | Pass dividers (Part 2b)                                                                                                                     | 3           |
| 6     | Profile, then virtualize if the numbers call for it (P6): not needed                                                                        | 4, 5        |
| 7     | Panel follows the output (P9)                                                                                                               | 6's outcome |
| 8     | Hide individual attempts (Part 6)                                                                                                           | 3, 9        |
| 9     | Attempt on status messages and search results; results land on their attempt (Part 7)                                                       | –           |

Phase 9 depends on nothing and fixes a problem users can hit today, so it can ship first. Phase 8 needs
it, because hiding an attempt has to know which status messages belong to it. Phase 8 does not depend on
phases 4 to 7. It also builds Part 7's "Hidden attempts" item.

Phases 1 and 2 are independent and can run in parallel. The old plan split navigation and rows the
other way round; building `scrollToAttempt` first means the rows ship with working clicks.

**Phase 2 removes**: `ATTEMPT_GROUP_SUMMARY`, `AttemptGroupSummaryRow`, `collapsedAttemptGroupKeys`,
`getCollapsibleAttemptGroupKeys`, `getAttemptGroupKey`, the `attemptGroups` passes in
`buildOutputRows`, and `handleAttemptGroupToggle`/`onAttemptGroupToggle`, across `outputRows.ts`,
`useOutputRowsModel.ts`, `useOutputVirtualization.ts`, `OutputSection.tsx`, `OutputPane.tsx`,
`OutputRow.tsx`, `OutputScrollSeekPlaceholder.tsx`, `outputFind.ts`, `outputRowEventKind.ts`,
`childRunLatestRows.ts`, `DashboardConstants.ts` and their tests.

## Docs

- `docs/guide/dashboard.md`, "The steps panel": attempt and pass rows, dividers, clicking to navigate
  (including the final step), and what works in a read-only run.
- `docs/guide/output.md`, the paragraph on the in-view bar: the panel follows the output.
- `docs/guide/output.md`, "Hiding steps" and "Filtering output": hiding one attempt, the nested
  checkboxes, one hidden row per attempt, and what Copy All and export leave out. Step hiding has shipped,
  so its `CHANGELOG.md` entry goes under **Changed**.
- `docs/guide/history.md`, "Search History": a result opens at its attempt. `docs/cli/ctrlyoke.md`,
  `ctrlyoke history search`: the new JSON fields.
- No workflow schema or settings change. Part 7 adds optional fields to the timeline and rebuilds the
  search index once; everything else derives from existing output history.

---

## Decisions

Settled with Nathan on 2026-11-09:

1. **Accordion default state**: always collapsed, and only the user opens it. The collapsed header
   summarizes the latest attempt or pass. It replaces `StepDetailRows`' running-only `Retry N of M`
   row, and an earlier "auto-open while running" design that shifted row heights mid-run.
2. **Read-only navigation**: works in every read-only workflow: CLI-owned, owned by another VS Code
   window, commit-message generation, deleted, and history views. Only editing is blocked. This applies
   to the main step row too.
3. **Final-step pass retries**: indented rows under their pass row, in the pass list below the final
   step's details.
4. **Manual re-runs**: a re-run is a step modification, not an attempt. A rewind can change every
   property of the step, and continuing crosses an undo boundary (`ContinuationBanner`). The output
   pane keeps every run, but the step's details and attempt list describe only the latest run, and
   clicking the step lands on it.
5. **Pass dividers** (Part 2b): build them, in phase 5. Confirmed on 2026-12-29, replacing the earlier
   "can be dropped". They add at most one slim row per pass, and make Part 5 follow the output
   steadily in looping workflows.
6. **Follow the output** (Part 5): the panel keeps the step being read in view. A manual scroll that
   hides that step turns following off until it is visible again. There is no setting.

Settled with Nathan on 2026-12-29:

7. **Attempt collapsing in the output pane**: removed, not fixed. For current runs it only hides silent
   condition rows, and the panel now shows the attempt count. Old runs without activity will show
   every attempt in full.
8. **Superseded attempt status**: a neutral "Retried" icon, or failed when the attempt recorded an
   error. No protocol change.
9. **Workflow steps**: no attempts accordion, because **Runs ▾** already lists the attempts. A workflow
   `finalStep` still gets pass rows and dividers, because those navigate this run's output.
10. **Drag on a virtualized list**: mount the whole pending section during a drag. It cannot miss a
    droppable. A grow-only range is the fallback if drag start is slow.
11. **Virtualization is not certain**: profile first, and fix a stray re-render if that is the cause.
    Profiled on 2026-12-30: neither was needed.
12. **Selection in read-only workflows**: navigate only, as the panel does today. The chip rail, which
    allows selection in externally owned runs, is aligned with it. Read-only child runs stay
    selectable.
13. **Hiding attempts** (Part 6): attempts hide individually, and a hidden step always shows one row per
    attempt, never a single row for the step. The drawer nests attempt checkboxes under the step. With
    a single row, "3 attempts hidden" and "step hidden" would look the same in the drawer but different
    in the output. The cost is more rows when a step with many retries is hidden.
14. **Attempt on search results and status messages** (Part 7): both record it, and opening a result lands
    on that attempt. Messages about the run itself, and status messages from before this change, have
    no attempt and belong to the step.

## Follow-ups (out of scope)

- Attempt-level in-view markers: add attempt keys to `outputInViewTargetKeys`, so the attempt on screen
  gets an `InOutputViewBar`.
- Attempt rows for the collapsed `StepChipRail`, for example a popover per chip.
- Have the chip rail follow the output with Part 5's rule. The rail is outside the `.cy-touch-text`
  scope, so both rail follow-ups need their own touch pass.

## Progress

Maintained by the orchestrator of the implementation workflow. Each pass reviews the last round, updates
this section, and queues the next round.

### Done

**Round 1**, reviewed 2026-12-30:

- Phase 9, backend: attempt on status messages (`d5a262f3d`), then on search documents, results and
  `ctrlyoke history search --json` (`2d51c7f77`).
- Phase 1: navigation in every read-only workflow, final-step navigation, and the edit guards
  (`ecbbee594`).
- Phase 2: attempt collapsing removed from the output pane, and its bug closed (`dab097bdd`).
- Review fixes: a type error and a repeated literal in the new tests, and small cleanups (`73b400c6c`).

**Round 2**, reviewed 2026-12-30, with the attempts list also checked in the real dashboard:

- Round 1's loose ends: tests for the remaining status report sites, and tooltips in read-only workflows
  (`35ddf324f`).
- Phase 3: `anchorRowIndexByAttempt` and `scrollToAttempt` (`e54c9cf26`), then the attempt index and landing
  on a step's latest run (`ee6df8da7`).
- Phase 9, the rest: a search result opens at its attempt, loaded and paged (`210241e05`). Its "Hidden
  attempts" item is part of phase 8.
- Phase 4, queue steps: the attempts accordion (`d764d0346`).
- Review fixes: no list on a pending step, and a filter stub no longer rescans its hidden rows for every row
  added (`fc295d25e`).

**Round 3**, reviewed 2026-12-30, with every item also checked in the real dashboard:

- Phase 4, the rest: the final step's pass list in the footer (`460bc35df`).
- Phase 5: pass dividers (`250a857cf`).
- Phase 8: hidden attempts in the state and output rows (`d9ebd7f3c`), the eye button and filter drawer
  (`74bb67ec4`), then copy, export, search, and subagents (`6ab91d402`).
- Phase 6: measured, and closed without a code change. See Part 4.
- Review fixes: checking one attempt of a hidden step in the drawer did nothing (`79ee435dc`), and a pass
  that ran before every step had no divider (`c1f97f341`).

**Round 4**, reviewed 2026-12-30, with following also checked in the real dashboard:

- Phase 7: the steps panel follows the output (`c19af3b1a`).
- The paged search test that round 3 left out (`44839f09b`). The code already worked.
- Final check of the whole spec against the code. It found four small bugs and two missing tests, all fixed
  in `c710c7cca`: a re-run showed the old run's attempts while its pre-condition ran, a divider ignored a
  step that only ran its pre-condition, the filter drawer showed a hidden attempt as checked when it was the
  only one left, and a re-run workflow step's condition scripts hid with the wrong child.

**After completion**, 2026-12-30, from using it:

- Following glides instead of jumping, replacing Part 5's "instant scrolling" (`utils/scrollTopGlide.ts`). It
  still lands at once when the list appears, the view switches, or reduced motion is on.
- Attempt and pass lists animate open and closed.
- The start position arrow stays visible on a selected step.

### Next

Nothing. The spec is complete.

### Decisions

- **Phase 9 was split.** Its backend landed in round 1. Opening a result waited for round 2, because it and
  phase 2 both change `outputFind.ts` and `OutputSection.tsx`.
- **Phase 4 is split.** Queue steps came first, so the footer's pass list builds on a reviewed
  `StepAttemptList`.
- **Phase 8 moved into round 3**, because it shares almost no files with the footer and the dividers.
- **Save as Preset…** stays available in externally owned runs, because it can save to the user's own
  library.
- **Known limit**: find cannot reach a match that is both in an unloaded page and folded into a filter stub.
  That was so before this plan, and it stays out of scope.
- **Phase 6 closed without virtualizing**, because the numbers don't call for it. It would have put drag and
  drop at risk to save about 2 ms per move.
- **The Filter button's badge** counts each hidden step and attempt, plus one for every other kind of filter.
  It used to count all hidden steps as one.
- **Known limit**: if a rewind removes a step's only visible attempt, its other attempts stay hidden but the
  step itself does not count as hidden. The minimap doesn't dim it, and its menu says **Hide output**. This
  follows from "pruning never promotes".
- **Following** (Part 5) turns on again when the panel appears or another run or view opens. A click on a
  row that is already fully visible doesn't move the list.
- **A search result in a workflow step's hidden attempt** shows the whole step, because the result names the
  parent's attempt and the rows are the child's. `docs/guide/history.md` says so.
- **Dividers after a rewind**: a divider shows only in the done section or on its boundary, so rewinding
  before it hides it until the steps have run again.
- No open questions for Nathan.
