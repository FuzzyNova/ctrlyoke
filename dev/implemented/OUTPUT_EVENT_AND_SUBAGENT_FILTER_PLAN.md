# Output Pane Event-Type, Subagent and Sub-Workflow Filter Plan

**Status:** Implemented (2026-12-14). Every item below is built and reviewed; see Progress.

Last reviewed against code: 2026-12-14 (`82534ba87`). Every cited symbol and file matches. Since the
first draft (2026-10-23) sub-workflow steps shipped. They add four row kinds (`SUB_WORKFLOW_HEADER`,
`SUB_WORKFLOW_CHILD`, `SUB_WORKFLOW_LATEST_LABEL`, `SUB_WORKFLOW_LIVE_WINDOW`), a child-run view
under its own `INLINE` view address, and `HEADLESS_APPROVAL` rows. This revision covers them and
adds three decisions Nathan made on 2026-12-14:

- A **Hide/Show toggle on each subagent's header** (spawn card and in-stream label) that hides
  that subagent's events but keeps its header. This is what the rejected collapsible-groups plan
  was meant to deliver.
- **Hidden rows collapse to a stub everywhere.** One rule for every dimension, matching how a
  hidden step already leaves one `STEP_HIDDEN` line.
- **The event-kind filter is a setting**, `ui.outputHiddenEventKinds`, because "responses only"
  will be the everyday filter. The drawer writes the setting.

Builds on `dev/implemented/OUTPUT_STEP_FILTER_PLAN.md` (step hide/solo, shipped)
and `dev/implemented/SUBAGENT_OUTPUT_ATTRIBUTION_PLAN.md` (subagent attribution
and indented rows, shipped). Replaces the rejected
`dev/rejected/SUBAGENT_COLLAPSIBLE_GROUPS_PLAN.md`.

## Goal

Let a user narrow the Output pane along more dimensions than step:

- **Event type**: for example, only responses, only file edits, or everything except thinking.
- **Subagent**: main agent only, subagents only, or hide or keep particular subagents, from the
  drawer or straight from the subagent's header while scrolling.
- **Sub-workflow output**: hide a child attempt's live window or latest-output tail while keeping
  its step header and summary row.

All dimensions are set from one new **Filter** drawer opened from the output header. The existing
step controls (minimap eye, step context menu, parallel-group chips) keep working and write the
same state. The subagent and sub-workflow toggles are also inline on their rows.

## Why filtering, not collapsible groups

The rejected plan tried to fold a subagent's rows under its spawn card. That
needed a new virtual row kind, a grouping pass ahead of virtualization, and a
choice between reordering interleaved rows (which changes what timestamps and
the minimap mean) or folding each contiguous run separately. A filter keeps time
order, works through the existing projection in `buildOutputRows`, and is the
same mechanism the step filter already uses. The spawn card already summarizes
a child: description, live status line, state and result.

The stubs (Decision 5) come close to "fold each contiguous run separately", but they are not a
grouping pass. Each stub is one leaf row the row builder emits in place of rows it already skips,
so nothing is reordered and virtualization is unchanged.

## What already exists

- **Step filter state.** `uiStore.hiddenOutputTargets`, keyed by
  `workflowViewAddressKey()` (`utils/viewAddress.ts`), holding `HiddenOutputTargetsEntry`
  `{ keys, hiddenAtMs }`, with `toggleHiddenOutputTarget`, `soloOutputTargets`,
  `clearHiddenOutputTargets` and `pruneHiddenOutputTargets`. `withHiddenOutputKeys` writes the
  entry, drops every other address's entry, and bumps `outputStepFilterVersion`, which
  `OutputSection` folds into `rowRenderIdentity` to force a bulk remeasure. Not persisted.
  `useOutputRowsModel` reads it into `hiddenTargetKeys`.
- **Step filtering in the row builder.** `buildOutputRows` keeps a hidden step's
  `STEP_ANCHOR` row, emits one `STEP_HIDDEN` row (`STEP_HIDDEN_ROW_HEIGHT`) and skips the rest
  (`src/ui/webview-react/utils/outputRows.ts`, the `input.hiddenTargetKeys` checks).
- **Output display settings.** `ui.showCliCommand`, `ui.wordWrap`, `ui.outputFontSize` and
  `ui.collapsedToolOutputLineCount` in `schemas/settings-schema.json`, read in the webview from
  `useSettingsStore` (`globalSettings`) and written with `UPDATE_GLOBAL_SETTING`
  (`{ path, value, scope }`, allowed for hosted clients). `uiStore`'s `persistedFields`
  (`vscode.getState()`) is per-webview view state and is not used here.
- **Event-type taxonomy.** `HISTORY_EVENT_KINDS` in `src/types/DashboardConstants.ts`
  (prompt, response, thinking, bash, fileRead/Write/Edit/Delete, tool, mcpTool,
  webSearch, compaction, cliCommand, status, script, preCondition,
  endCondition). `historyEventKindForCliEventType` and
  `SCRIPT_EVENT_KIND_BY_SOURCE` in `src/core/orchestration/HistoryCandidateExtractor.ts`
  map CLI event types and script sources onto it, and both history search and
  `ctrlyoke history show --kind` (`src/cli/HistoryInspectionCommands.ts`) read that one map.
  Six rendered event types (`isRenderableStructuredEvent`) are not in the map: `USER_STEER`,
  `TERMINAL_OUTPUT`, `ASK_USER_QUESTION`, `FOLLOW_UP_RESUMED`, `BACKGROUND_WORK_HOLD` and
  `BACKGROUND_WORK_ABANDONED`. History search does not index them, and `history show --kind`
  cannot select them.
- **Event-kind UI vocabulary.** `components/search/HistorySearchDrawer.tsx` holds
  `EVENT_KIND_LABELS`, `EVENT_KIND_BADGES` and the grouped `EVENT_KIND_OPTIONS`
  (File / Execution / Conversation / Script / Run), rendered with
  `MultiCheckboxDropdown`.
- **Subagent identity.** `subagentGroupKey(attribution)` in
  `src/utils/SubagentAttribution.ts` (a JSON `[parentToolCallId, agentId]` pair, or `"parent"`),
  and the row builder's `resolveSubagentMetadata`, which computes `depth`, `label`, `groupKey`
  and `showLabel` per structured-event row by walking `spawnEvents` up the parent chain.
- **Subagent header.** A spawn is the parent's `TOOL_CALL` with `subagentSpawn`, rendered by
  `components/output/SubagentSpawnOutput.tsx` (description, child labels, agent type, state,
  status line, prompt/response disclosures). A spawn can name several children
  (`subagentSpawn.children`), each its own group key. Child rows render in `OutputRow` inside an
  indented `role="group"` wrapper whose first row of each run shows an `aria-hidden`
  `Subagent: <label>` line (`SUBAGENT_LABEL_PREFIX`).
- **Sub-workflow rows.** `appendChildRunRows` emits, per child attempt, `SUB_WORKFLOW_HEADER`,
  `SUB_WORKFLOW_CHILD` (`ChildRunRowView`), then `buildChildOutputRows`: a
  `SUB_WORKFLOW_LATEST_LABEL` ("Live output" / "Latest output") followed by either one
  fixed-height `SUB_WORKFLOW_LIVE_WINDOW` or the settled tail rows
  (`childRunLatestRows.ts`, `selectChildLiveRows`/`selectChildSettledRows`). The child key is
  `${targetKey}:child:${formatChildRunSelector([child.child])}`. The tail is built by a nested
  `buildOutputRows` call over the child's latest entries. Opening the child shows its full output
  under an `INLINE` view address, which gets its own filter entry like any address.

## Decisions

### 1. Event types reuse the history taxonomy

Classify every output row into a `HistoryEventKind`. Do not invent a second
taxonomy: users then see the same names in history search, `history show
--kind` and the output filter, and a new CLI event type gets a kind in one place.

**Every rendered event type has a kind, and there is no "Other" bucket.** ctrlyoke owns
`CLI_EVENT_TYPES`, so leaving types unclassified only hides them from the filter. The six
unmapped types (see "What already exists") are covered like this:

| Event type                                          | Kind                                                                                                  |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `USER_STEER`                                        | new `STEER` (`"steer"`), label **Steer Message**, Conversation group                                  |
| `ASK_USER_QUESTION`                                 | new `QUESTION` (`"question"`), label **Question**, Conversation group                                 |
| `TERMINAL_OUTPUT`                                   | new `TERMINAL_OUTPUT` (`"terminalOutput"`), label **Terminal Output**, Execution group                |
| `BACKGROUND_WORK_HOLD`, `BACKGROUND_WORK_ABANDONED` | existing `STATUS`: display-only lines saying why a step is still running or what it left behind       |
| `FOLLOW_UP_RESUMED`                                 | none: a structural divider marking where follow-up activity begins, never filtered, like a CLI header |

The three new kinds go into `HISTORY_EVENT_KINDS` itself, not an output-only list, so history
search and `history show --kind` gain them too:

- `HistoryCandidateExtractor` indexes them: a steer's text and a terminal output's text as
  `CONTENT`, and a question's question text plus its resolved answer (or decline) as `CONTENT`
  and `RESPONSE`. Background-work lines are indexed as `STATUS` content.
- `--kind steer|question|terminalOutput` and the `eventKind` values in `history` JSON output are
  additive within the current `schemaVersion`.
- A unit test asserts that every `CLI_EVENT_TYPES` value except the never-rendered
  `CONTEXT_WINDOW_SYNC` either maps to a kind or is on an explicit structural list
  (`FOLLOW_UP_RESUMED`). A new event type then fails the test until someone classifies it.

- Move `historyEventKindForCliEventType` and `SCRIPT_EVENT_KIND_BY_SOURCE` out of
  `src/core/orchestration/HistoryCandidateExtractor.ts` into
  `src/utils/HistoryEventKinds.ts`, so the webview can import them without
  reaching into `src/core`. `HistoryCandidateExtractor` and
  `HistoryInspectionCommands` import from the new home.
- Move `EVENT_KIND_LABELS`, `EVENT_KIND_BADGES` and `EVENT_KIND_OPTIONS` out of
  `HistorySearchDrawer.tsx` into `src/ui/webview-react/utils/historyEventKindOptions.ts`,
  shared by both drawers.
- Add `outputRowEventKind(row): HistoryEventKind | undefined` in a sibling module of
  `utils/outputRows.ts`:

  | Row kind                                                                                                                                     | Kind                                                   |
  | -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
  | `STRUCTURED_EVENT`                                                                                                                           | `historyEventKindForCliEventType(row.event.type)`      |
  | `PLAIN_RESPONSE`                                                                                                                             | `RESPONSE`                                             |
  | `PROMPT`                                                                                                                                     | `PROMPT`                                               |
  | `CLI_COMMAND`                                                                                                                                | `CLI_COMMAND`                                          |
  | `SCRIPT_COMMAND`, `SCRIPT_OUTPUT`, `SCRIPT_VERDICT`                                                                                          | `SCRIPT_EVENT_KIND_BY_SOURCE[source]`                  |
  | `STATUS` (non-error)                                                                                                                         | `STATUS`                                               |
  | spawn card (`TOOL_CALL` with `subagentSpawn`)                                                                                                | `undefined`: it is the subagent's header (Decision 2)  |
  | `ASK_USER_QUESTION` event still awaiting an answer (`status` initiated)                                                                      | `undefined`: a question waiting on you is never hidden |
  | `FOLLOW_UP_RESUMED` divider                                                                                                                  | `undefined`: structural                                |
  | structural rows: anchor, step-hidden, final-step label, parallel header, CLI header, attempt summary, stats, all four `SUB_WORKFLOW_*` kinds | `undefined`: never filtered by kind                    |
  | `ERROR`, error-severity `STATUS`, `HEADLESS_APPROVAL`                                                                                        | `undefined`: never filtered                            |

  Errors, approvals and unanswered questions stay visible because a filter that hides why a run
  failed, or that it is waiting on you, is worse than a noisy view. An answered or declined
  question follows the **Question** checkbox. The CLI header stays so each surviving row still
  shows which attempt and harness produced it.

- **Tool results.** `TOOL_RESULT` maps to `TOOL`, but a result that belongs to a file-edit or bash
  call should follow its call. `getVisibleStructuredEvents` runs `normalizeCliEvents`
  (`utils/outputRenderUtils.ts`), and `isRenderableStructuredEvent` still renders a standalone
  `TOOL_RESULT` that carries a result. Check while implementing which results survive
  normalization as their own row, and classify those by their call's kind (matched by id).

### 2. Subagents: a scope, per-subagent hiding, and an inline toggle

Two filter controls, both stored per view address:

- **Scope** (`OUTPUT_SUBAGENT_SCOPES` in `DashboardConstants.ts`): `all`
  (default), `main` (hide every attributed row), `subagents` (hide every
  unattributed content row; structural rows stay). Scope covers subagents that
  have not been spawned yet, which per-subagent keys cannot.
- **Hidden subagents**: a set of `subagentGroupKey` strings. Hiding a subagent
  also hides its descendants. Extend the `resolveSubagentMetadata` parent-chain walk to return
  the ancestor group keys, and test each against the set. The outermost hidden key is the row's
  **hidden root**, which Decision 5 uses to group stubs.

**The subagent header always shows.** The spawn card is the subagent's header. It carries the
parent's attribution (or none), and it is never filtered by kind or scope. It is hidden only when
its own step is hidden or one of its ancestor subagents is hidden. Hiding a subagent never hides
its own card.

**Inline Hide/Show toggle.** This is the per-subagent hide, surfaced where you meet the subagent
while scrolling. It writes the same `hiddenSubagentKeys` as the drawer checkbox, so every surface
always shows one state.

- **On the spawn card.** A `Hide output` / `Show output` button in the card's header, beside the
  state label. Hidden, the card adds a `hidden` marker. A multi-child spawn gets one toggle per
  child in its child-label list, plus the header button, which hides all children: shown when
  any child is visible, Show when all are hidden.
- **On the in-stream label.** The `Subagent: <name>` line on a run's first row becomes a small
  header strip: name, handle (Decision 3) and the same toggle. It is no longer `aria-hidden`. The
  button's accessible name is `Hide output of subagent <name>`. After a hide, that run turns into
  a subagent stub (Decision 5), which keeps the strip and its **Show subagent** toggle in the
  same place, so the line under the cursor stays and only the rows below it move up.

### 3. Naming subagents

The group key is a JSON pair of tool-call ids. It stays internal and is never
shown. What the user sees:

- **Name**: the harness's own label, already resolved by
  `resolveSubagentMetadata`: child label (Copilot `agentDisplayName`, Codex
  `agent_nickname`, Antigravity `Role`), else the spawn's `description`
  (Claude's `Agent` description, Copilot's `agentDescription`), else its
  `agentType`, else a short id. People recognize this name in the output.
- **Handle**: a stable ordinal per step, written `Step 2 · #3` (`Final Step Pass 1 · #3`
  for a final-step pass, built with `formatFinalPassLabel`). Ordinals count spawns in
  message order within the step target. A nested child gets a dotted ordinal,
  `#3.1`. The handle separates subagents that share a description (two
  `general-purpose` children with no description) and gives a short reference to
  use in conversation. Inside a step the in-stream strip shows only `#3`, and the drawer shows
  the full handle.

Not `Step2Subagent3`: a handle with no spaces reads like an identifier the user
could type somewhere, and nothing accepts one. If a CLI flag or MCP argument for
filtering a subagent is ever added, it takes the spawn's tool-call id.

Move name and ordinal resolution out of `buildOutputRows` into
`src/utils/SubagentAttribution.ts` (`resolveSubagentLabel`,
`assignSubagentOrdinals`) so `CliEventStream` (which builds the prefix
`CliTerminalFormatter` prints) and the dashboard name children the same way. Ordinals may shift when a rewind
deletes an earlier spawn. That is acceptable, because the filter state uses group keys, not
ordinals.

### 4. Sub-workflow output: a per-attempt toggle

A workflow step's child attempt is summarized by its header and `SUB_WORKFLOW_CHILD` row, then
its live window or latest-output tail. The parent's view gets one new dimension, the same shape as
the subagent toggle:

- **Hidden child output**: a per-address set of child keys
  (`${targetKey}:child:${selector}`). A hidden attempt keeps its `SUB_WORKFLOW_HEADER` and
  `SUB_WORKFLOW_CHILD` rows. The `SUB_WORKFLOW_LATEST_LABEL` row stays as its stub, reading
  `Live output · hidden · Show` (or `Latest output · …`). The window or tail rows are skipped.
  `buildChildOutputRows` must still emit the label row while hidden whenever it would have had
  rows to show.
- **Inline toggle.** The latest-output label row gets a `Hide` / `Show` button, the
  sub-workflow equivalent of the subagent strip. It is fixed height in both states, so a toggle
  never changes that row's own height.
- **Drawer.** A **Sub-workflows** section, shown only when the run has child rows: one checkbox
  per attempt (step handle, child name, attempt, state), with the section heading toggling all.
- **Other filters don't reach in.** Kind, scope and subagent filters do not apply inside the
  live window or tail. They are a short summary, not the child's output, and filtering a
  four-event window would mostly empty it. To filter the child's own output, open it: its
  `INLINE` address has its own filter entry, and the kind filter setting (Decision 6) applies
  there too.

### 5. Hidden rows collapse to stubs

Every contiguous run of filtered-out content rows becomes one fixed-height
`OUTPUT_ROW_KINDS.FILTERED_RUN` row, for every dimension. This matches how a hidden step already
leaves one `STEP_HIDDEN` line. It means a responses-only view still moves while the agent works
(the stub's count ticks up as bash, edit and tool events stream in), and any hidden run can be
opened inline without scrolling to a header or opening the drawer.

**Run boundaries.** A run of hidden rows ends at any visible row, at an attempt boundary (CLI
header or stats row), and at a step boundary. A run also ends where the **reason** changes:

- **Filter-hidden** rows (kind or scope) merge into one stub even across subagent groups, so
  interleaved parallel children do not produce a stub per switch. The stub is indented at the
  shallowest depth among its rows. It carries that subagent's strip only when all its rows share
  one group.
- **Subagent-hidden** rows group by their hidden root (Decision 2), so a hidden child's whole
  subtree, grandchildren included, collapses into one stub per contiguous run.

**Content.** One line, never wrapped:

- Filter stub: `12 hidden · Bash 5 · File Edit 4 · Tool 3 · Show`. The breakdown uses the shared
  kind labels and badges in descending count order, and drops trailing kinds on a narrow pane.
- Subagent stub: the subagent strip (`Subagent: <name> #3 · hidden`, with **Show subagent**),
  then `12 events · Show`.

**Actions.**

- **Show** on any stub expands that run only, in place. Its key is added to the address's
  `expandedHiddenRunKeys`, and the rows render with their usual keys under the stub. The stub
  stays as their header and reads `12 hidden events shown · Hide`. This is the same for every
  reason.
- **Show subagent** on a subagent stub (and on the card) un-hides the subagent everywhere. It is
  the reverse of the Hide that created it.

**Keys and heights.** A stub's key is `${firstHiddenRowKey}:filtered`. It is stable while the run
grows at its tail during a live run. Visible rows keep their keys before and after a filter
change, so the virtualizer's `measurementCacheRef` restores heights on unfilter, as it does for
steps today. A filter change that hides an earlier neighbour re-keys the stub and drops its
expansion. That is acceptable: stale expansion keys are harmless and are cleared with the
filters. `FILTERED_RUN` is a fixed-height leaf like `STEP_HIDDEN`, so add it to
`estimateOutputRowHeight`, `getRowHeightBucket` (`useOutputVirtualization.ts`), `outputFind`'s
no-segment list, and `childRunLatestRows`' `FRAMING_ROW_KINDS`. The previous draft's
`FILTERED_EMPTY` row is gone: an attempt whose content is all filtered out now shows one stub.

### 6. Filter state

The kind filter is a setting. Everything else is per view address and not persisted, as the step
plan decided.

**Setting `ui.outputHiddenEventKinds`** (`schemas/settings-schema.json`, `CtrlYokeSettings.ts`):
an array of unique strings, with an enum of the `HISTORY_EVENT_KINDS` values, and default
`[]`. Its description says these are the event types
the Output pane hides in every run, edited from the pane's **Filter** drawer.

- **Why a setting, not `persistedFields`.** `vscode.getState()` is stored per webview, so the
  panel and each hosted browser tab would keep separate filters, and none would reach another
  machine. A "responses only" view is a reading preference, like `ui.showCliCommand` or
  `ui.wordWrap`. As a setting it applies on every surface, appears in Settings search, and
  follows the settings hierarchy.
- **Contract.** Adding the optional field is additive, so it needs no `schema:bump`; run
  `npm run schema:update` for the generated reference docs and descriptions. Adding a kind to the
  enum later is additive too. Removing or renaming one is a bump with a migration
  (`FormatMigrations.ts`), so the enum must follow `HISTORY_EVENT_KINDS`. The webview drops any
  value it does not know when reading.
- **Writes.** The drawer's kind checkboxes, **Only**, the group headers and **Clear all** send
  `UPDATE_GLOBAL_SETTING` for `ui.outputHiddenEventKinds`. They write to the scope that supplies
  the current value, else user scope, so a workspace value is never shadowed by a write that
  then does nothing (`selectSettingWriteScope`). Rows re-filter at once from an optimistic copy.
  It lives in uiStore (`outputHiddenKindsDraft`) rather than per hook instance, so the drawer
  and the pane agree before the echo. The write is debounced (about 300 ms) so ticking several
  boxes makes one settings.json write. The optimistic copy gives way to the settings store once
  its echo arrives, or to a different broadcast value after a 5 s grace period.
- **Settings page.** A `settingsCatalog.ts` entry and a `MultiCheckboxDropdown` built from the
  shared `EVENT_KIND_OPTIONS`, next to the other output settings, so the filter can be found and
  reset from Settings too.

```ts
// uiStore — keyed by workflowViewAddressKey(), as hiddenOutputTargets is today. Not persisted.
outputFilters: Record<string, OutputFilterEntry>;
interface OutputFilterEntry {
  hiddenTargetKeys: readonly string[];
  hiddenAtMs: Readonly<Record<string, number>>;
  subagentScope: OutputSubagentScope;
  hiddenSubagentKeys: readonly string[];
  hiddenChildOutputKeys: readonly string[];
  /** FILTERED_RUN keys the user expanded with Show. */
  expandedHiddenRunKeys: readonly string[];
}
```

- **Why only kinds outlive the address.** "Responses only" is the everyday filter, and
  re-applying it on every run switch would make it unusable. Kinds mean the same thing in every
  run. Step, subagent and child keys do not, so those stay per address.
- Kinds are stored as a **hidden** set, not a shown set, so "empty means unfiltered" holds and a
  kind added in a later release shows by default. "Only responses" is a solo: hide every other
  kind.
- Rename `hiddenOutputTargets` → `outputFilters`, `HiddenOutputTargetsEntry` →
  `OutputFilterEntry` and `outputStepFilterVersion` → `outputFilterVersion`. These are internal
  and not persisted, so the rename costs nothing. The existing step actions keep their names and
  touch only `hiddenTargetKeys`. `withHiddenOutputKeys` generalizes into one entry writer that
  keeps the other fields of the address's entry.
- New actions: `setSubagentScope`, `toggleHiddenSubagent`, `setHiddenSubagents` (multi-child
  card button), `soloSubagent`, `toggleHiddenChildOutput`, `setHiddenChildOutputs`,
  `toggleExpandedHiddenRun`, and `clearOutputFilters`, which clears every per-address dimension.
  Kind edits go through one `useOutputEventKindFilter` hook (`toggle`, `set`, `solo`, `clear`),
  whose `clearAll(address)` calls `clearOutputFilters` and writes `[]` to the kind setting; the
  UI's **Clear all** and pill use `clearAll`. Each change bumps `outputFilterVersion`, including
  the setting's value changing (`syncOutputEventKindsKey`), so a kind change made in Settings or
  another surface remeasures too.
- `hasActiveOutputFilters(entry)` drives the badge and pill. Expanded stub keys are not a
  filter, so they do not count, but an entry holding only expanded keys is still kept.
- `pruneHiddenOutputTargets` also prunes `hiddenSubagentKeys` and `hiddenChildOutputKeys`
  against the keys present, with the same "skip while nothing is rendered" guard.
- Because the kind setting can be active on a run you just opened, the header badge and pill
  (Decision 9) must show whenever any dimension is active, kinds included.

The kind filter's values are plain `HistoryEventKind`s. There is no output-only kind type.

### 7. Row building

Inside the existing `buildOutputRows` loop, after the step check, for each content row:

1. Decide whether it is hidden, and why: a hidden root subagent (ancestors included), else
   scope, else its kind in the `hiddenEventKinds` input (from `ui.outputHiddenEventKinds`). Spawn cards, errors, approvals, questions
   and structural rows are never hidden by these (Decisions 1 and 2).
2. Hidden: open or extend the current stub, following Decision 5's boundaries, and add the row's
   kind to the stub's counts. If the stub's key is in `expandedHiddenRunKeys`, emit the row as
   usual after the stub.
3. **Compute `showLabel` from the previous emitted row, not the previous built row.** Today
   `previousSubagentGroup` is updated as rows are built. With filtering, a subagent's first
   surviving row must show its strip even when the row that used to show it was filtered out. A
   stub counts as a row of its group, so the row after a single-group stub does not repeat the
   strip.
4. Keep the step's anchor and CLI header rows, and the stats row.

Child-run rows (`appendChildRunRows`) check `hiddenChildOutputKeys` only. The nested
`buildOutputRows` call for a child's tail passes no kind, scope or subagent filter (Decision 4).

Attempt groups: a collapsed retry group (`collapsedAttemptGroupKeys`) still
collapses. The filter applies inside whichever attempt is rendered.

`buildOutputRows` also returns `visibleContentRowCount` and `contentRowCount` for the drawer's
footer. Count content rows only, so stubs and structural rows are left out.

### 8. Facet counts

A `useOutputFilterFacets(allMessages)` hook makes one pass over messages and
returns, for the drawer:

- per kind: the count of rows of that kind, overall and per step;
- per subagent: name, handle, depth, state (`subagentSpawn.state`), row count,
  and the step it belongs to;
- per child attempt: step handle, child name, attempt and state, from `childRunRows`.

Counts are computed from messages, not rendered rows, so they do not change as
the filter changes ("File Edit 12" still reads 12 while it is unticked). The
hook is memoized on the message list and must not rebuild rows. During a live
run it recomputes on each appended entry, so keep it linear and allocation-light.
Measure with `measurePhase` as `useOutputRowsModel` does for `buildOutputRows`. Child tails are
not counted, as they are not filtered.

### 9. UI: a Filter button and a Filter drawer

**Header (`OutputSectionHeader.tsx`).** Add a **Filter** icon button (`filter`
codicon, `filter-filled` when active) beside **Find in output**, with a count
badge giving the number of active dimensions, the same pattern as
`HistorySearchDrawer`'s filter badge. `aria-pressed` reflects whether the drawer
is open. Replace the `N hidden · Show all` pill (`hiddenOutputCount`) with a generalized pill:
`N hidden · Show all` when only steps are filtered (the current text, so the
docs and muscle memory hold), otherwise `Filtered · Clear`. The pill calls
`clearOutputFilters`.

**Drawer (`components/output/OutputFilterDrawer.tsx`).** Styled like
`HistorySearchDrawer` (same section headings, `ExitButton`, checkbox rows,
badges, `Reset` link) but scoped to the output pane, not the whole app:

- It docks to the right edge **inside** the output section, over the output list and left of
  the minimap, around 280 px wide, so the user can watch rows turn into stubs as they tick
  boxes. On a narrow output section (`isHeaderNarrow`) it takes the full width of the pane. In
  focus mode (full-screen output) it docks the same way.
- `Esc` and the **Filter** button close it. Closing keeps the filter.
- The drawer's open state is local to `OutputSection`, not stored, like the find
  bar.

Sections, top to bottom:

1. **Event types.** Grouped checkboxes from the shared `EVENT_KIND_OPTIONS`,
   each with its badge colour and facet count. Zero-count kinds are shown dimmed,
   so the layout stays put while a run streams. Group headers toggle their whole
   group. Each row gets an **Only** button on hover/focus (solo). A note under the heading says these apply to every run and are
   saved as the `ui.outputHiddenEventKinds` setting.
2. **Subagents.** Shown only when the run has at least one spawn. A segmented
   control for scope (**All · Main agent · Subagents**), then a tree of
   subagents grouped under step headings: checkbox, name, handle, state dot
   (running / completed / failed), row count, **Only** on hover. Clicking a name
   scrolls to its spawn card through the existing scroll-target path.
3. **Sub-workflows.** Shown only when the run has child rows (Decision 4).
4. **Steps.** The present step targets as checkboxes, writing
   `hiddenTargetKeys` through the existing actions. This gives the drawer one
   place for every filter. The minimap and context-menu controls stay.

Footer: `Showing N of M events` (from the row builder's counts) and **Clear all**.

**Inline row views.** `FilteredRunRowView` (the stub, in `components/output/`), the subagent
strip in `OutputRow`'s subagent wrapper, the toggle in `SubagentSpawnOutput`'s header, and the
toggle on the latest-output label row. All four render in the sticky step-header copy
(`isStickyCopy`) without their buttons, as other sticky copies do.

### 10. Interactions with existing behavior

The step plan's rules carry over unchanged, applied to the new dimensions:

- **Find** searches rendered rows, so it respects the filter. Stubs have no searchable text. When
  a filter is active and find has no matches, the find bar shows "Filtered: matches may be
  hidden" with a **Clear filters** link.
- **Status and progress** read entries, not rows, so they are unaffected.
- **History search navigation** to a hit that is filtered out opens it with the narrowest change:
  a hit in a stub expands that stub's run, a hit in a hidden child tail un-hides that attempt's
  output, and a hit in a hidden step un-hides the step (as today). It then scrolls. Explicit
  navigation still beats the filter, but it never clears a whole dimension.
- **Scroll anchoring**: a filter change bumps `outputFilterVersion` and goes
  through the existing `rowRenderIdentity` remeasure and anchor path. If the anchor row was
  filtered out, re-anchor to the stub that now contains it. A Hide clicked on a subagent strip
  anchors to the resulting stub, so the clicked line keeps its viewport position.
- **Copy All and export**: `Copy All` copies only the rows that render (expanded runs included,
  stubs contribute nothing). Its label becomes `Copy All (filtered)`. Export keeps its step-range
  pre-fill and adds an **Apply output filters** checkbox, ticked by default when a kind, subagent
  or child-output filter is active. `generateMarkdownExport` (`utils/markdownExport.ts`, paged
  variant in `markdownExportPaged.ts`) takes messages. Filter structured events out of a copy of
  each message rather than teaching the exporter about rows. `buildOutputRows` computes an
  attempt's copy text (`getStepAssistantTextForCopy`, `outputRows.ts` stats row) once and caches
  it per finished output. A filtered copy must bypass that cache or key it by the filter, not
  reuse the unfiltered text.
- **Minimap**: unchanged. It stays step-level. File-edit marks for filtered-out
  edits are dimmed, not removed, so the minimap still maps the whole run.
- **Sticky step header** (`useOutputViewportSteps`): its preview row must skip stubs, as it skips
  other non-lead rows. Check `outputViewportSteps.ts` while implementing.
- **Hosted dashboard**: the per-address filters are webview-local state, so the hosted browser
  gets them with no server or message changes. The kind setting uses the existing
  `UPDATE_GLOBAL_SETTING` path, which hosted clients may already send, so a filter set in a
  browser tab applies in the VS Code panel too.

### 11. Out of scope

- A filter in the CLI terminal formatter or a `--subagent` flag on
  `history show`. `history show --kind` already covers event kinds there.
- Filtering by file path. `HistorySearchDrawer` has `pathContains`, and it would
  pair well with **File Edit** ("only edits under `src/core/`"). It is cheap to
  add to the drawer later, as one more `OutputFilterEntry` field and row check.
- A switch to make hidden rows vanish instead of collapsing to stubs. Considered and declined:
  one behavior for every dimension. If stubs prove noisy under a narrow kind filter, revisit as
  one drawer checkbox that applies to every dimension at once.
- Kind, scope or subagent filtering inside a sub-workflow's live window or tail (Decision 4).
- Persisting step, subagent or child-output hides across runs or reloads.
- Collapsible subagent groups (rejected).

## Implementation order

Each item is one session and leaves `npm run typecheck`, `npm run lint` and
`npm test` green.

- [x] 1. **Shared taxonomy and naming.** Move the kind maps to
      `src/utils/HistoryEventKinds.ts` and the UI option lists to
      `utils/historyEventKindOptions.ts`; add `resolveSubagentLabel` /
      `assignSubagentOrdinals` to `SubagentAttribution.ts` and switch
      `buildOutputRows`, `CliTerminalFormatter` and `CliEventStream` to them. Add the `STEER`,
      `QUESTION` and `TERMINAL_OUTPUT` kinds with their labels, badges and groups, map the six
      unmapped event types (Decision 1), and index the new kinds in `HistoryCandidateExtractor`.
      Tests: existing history-search and `history show --kind` tests stay green; new tests that
      history search finds a steer, a question's answer and terminal output, and that
      `--kind steer` selects only steers; the every-event-type-is-classified test; ordinal tests
      (siblings, nesting, final-step pass, a spawn seen after its child's rows).
- [x] 2. **State and setting.** `outputFilters` rename and new fields and actions,
      `OUTPUT_SUBAGENT_SCOPES`, pruning. The
      `ui.outputHiddenEventKinds` setting (schema, `CtrlYokeSettings.ts`, `npm run schema:update`,
      `settingsCatalog.ts` entry and Settings page dropdown) and `useOutputEventKindFilter`
      (optimistic copy, debounced scoped write, unknown-value dropping). Tests in
      `test/store/uiStore.test.ts`: solo and clear per dimension, a different address sees an
      empty entry, not persisted, pruning of subagent and child keys. Hook tests: several ticks make
      one write, the write goes to the scope supplying the value, an unknown stored kind is
      ignored, `clearOutputFilters` writes `[]`. Settings schema tests stay green.
- [x] 3. **Row building.** `outputRowEventKind`, hide reasons, ancestor hiding and hidden roots,
      spawn-card exception, `FILTERED_RUN` stubs with boundaries, counts and expansion,
      `showLabel` over emitted rows, child-output hiding, content-row counts, height estimate,
      bucket, find and framing entries. Tests in `test/utils/outputRows.test.ts`: responses-only
      keeps anchors, headers, errors, approvals and spawn cards and stubs the rest per attempt;
      interleaved parallel children under a kind filter make one stub, not one per switch;
      main-only and subagents-only; hiding a child stubs its grandchild in the same stub; an
      expanded stub emits its rows with unchanged keys; the strip reappears on the first
      surviving row; a stub's key holds while its run grows; visible row keys unchanged across a
      filter toggle; a hidden child attempt keeps header, summary and label row.
- [x] 4. **Inline controls.** `FilteredRunRowView`, the subagent strip and its toggle, the
      spawn-card toggle (single and multi-child), the latest-output label toggle, sticky-copy
      rendering without buttons, and scroll anchoring to the new stub on an inline Hide. Tests:
      `OutputRow`, `SubagentSpawnOutput` and `ChildRunRowView`-area component tests for
      accessible names, toggling and fixed heights.
- [x] 5. **Facets and drawer.** `useOutputFilterFacets`, `OutputFilterDrawer`,
      header button and badge, generalized pill, docking and narrow layout.
      Tests: drawer render, tick and solo per section, counts stay fixed while
      filtered, accessible names, `Esc` closes, badge shows for a kind setting on a freshly
      opened run.
- [x] 6. **Interactions.** Find hint, history-search navigation expanding the narrowest hide,
      `Copy All (filtered)`, export checkbox, minimap dimming, sticky preview skipping stubs.
      Tests in the matching hook test files.
- [x] 7. **Docs and changelog.** `docs/guide/output.md`: a "Filtering output" section beside
      "Hiding steps" (kinds, stubs, subagent and sub-workflow toggles, and that kinds are saved
      as a setting), the toolbar table's **Filter** row and pill text. The settings reference
      page is generated by `schema:update`; add a `_partials` note there only if it needs a link
      to the guide section. `docs/workflows/sub-workflow-steps.md`: the
      latest-output Hide toggle. The history search and `history show` docs: the three new kinds.
      `CHANGELOG.md` under `## [Unreleased]`: **Added** for the drawer, stubs, inline toggles and
      the new history kinds; **Changed** for the pill text (step hiding has shipped, so check the
      latest `v*` tag's changelog first, per `CLAUDE.md`).

## Manual test script

Run in the dev host against a run with at least three steps, one Claude step that
spawned two parallel subagents, a script step, and a sub-workflow step.

1. Open **Filter**, click **Only** on Response. Expect every step's anchor and header, the
   responses, any errors, the spawn cards, and one stub per hidden run with its counts. The
   header shows the filter badge and `Filtered · Clear`.
2. Click **Show** on a stub. Expect its rows in place and the stub reading `… shown · Hide`.
3. Tick Bash as well. Expect Bash rows to return in time order and the stubs to recount.
4. Reload the dashboard, open another run, and open the hosted dashboard in a browser. Expect the
   Response + Bash filter applied in both, the badge showing, `ui.outputHiddenEventKinds` in
   settings.json written once, and the same values in Settings.
5. Scroll to a subagent's rows and click **Hide** on its strip. Expect the strip to stay where it
   was as a subagent stub, its spawn card marked `hidden`, and the sibling's rows still showing
   their strip on their first row. **Show subagent** brings it back.
6. Under Subagents choose **Main agent**. Expect both children's rows stubbed and their spawn
   cards present.
7. On the sub-workflow step, click **Hide** on "Latest output". Expect the header, summary and
   label row to stay and the tail to go. While a child runs, expect the same for "Live output".
8. While a run streams with Response only, expect stub counts to tick up and new responses to
   appear with no scroll jump.
9. Search history for a hit inside a stub. Expect that stub's run expanded, the kind filter
   unchanged, and the row scrolled into view.
10. Switch runs and back. Expect step, subagent and sub-workflow hides cleared and the kind
    filter kept. **Clear all** clears the kind filter too and writes `[]` to the setting.
11. Narrow the dashboard. Expect the drawer at full pane width, the pill still visible, and stub
    breakdowns shortened to fit on one line.

## Progress

### Done

- **Round 1** (reviewed in pass 2, 2026-12-14). Full `npm test` was green apart from one
  load timeout, fixed in the review commit.
  - Implementation item 1, taxonomy half: `a08fb98a6`. Kind maps in `src/utils/HistoryEventKinds.ts`
    (with `STRUCTURAL_CLI_EVENT_TYPES` and `normalizeHistoryEventKinds`), UI options in
    `utils/historyEventKindOptions.ts`, the `steer`, `question` and `terminalOutput` kinds indexed
    by `HistoryCandidateExtractor`, the classification test, history docs and changelog. The
    history search index's `INDEX_SCHEMA_VERSION` went to 4 so existing runs are reindexed.
  - Implementation item 1, naming half: `2bf9e99f8`. `indexSubagentSpawns`, `resolveSubagentLabel`,
    `assignSubagentOrdinals`, `formatSubagentShortHandle` and `formatSubagentHandle` in
    `src/utils/SubagentAttribution.ts`, used by `buildOutputRows` and `CliEventStream`. The row's
    subagent metadata does not carry the ordinal yet.
  - Implementation item 2, store half: `027af36e7`. `outputFilters`/`OutputFilterEntry`/
    `outputFilterVersion`, `OUTPUT_SUBAGENT_SCOPES`, the new actions, `getOutputFilterEntry`,
    `hasActiveOutputFilters`, and pruning of subagent and child keys. The caller does not pass
    present subagent or child keys yet, so those two dimensions are not pruned.
  - Implementation item 2, setting half: `927e49449`. `ui.outputHiddenEventKinds` (schema, types,
    `ConfigurationUtils.getOutputHiddenEventKinds`, `DashboardSettingsSync` mirror,
    `globalSettings.outputHiddenEventKinds`), the General settings dropdown, and
    `useOutputEventKindFilter`. Nothing mounts the hook yet.
  - Review fixes: `7ae4ccc85`. The new kinds now sit beside their neighbors in
    `HISTORY_EVENT_KINDS` and in the setting's enum, and they had been listed first in CLI help.
    Expanded stub keys no longer count as an active filter. The store rename's files are
    formatted. `settingsSearchIndex.test.tsx` got a 240 s timeout: it is about 13 s alone and
    took 111 s under the full suite.

- **Round 2** (reviewed in pass 3, 2026-12-14). Implementation item 3 is complete.
  - Row building: `753d8dc57`. `outputRowEventKind` and `indexToolCallKinds`
    (`utils/outputRowEventKind.ts`, exhaustive over row kinds), and `applyOutputRowFilters` in
    `outputRows.ts`. Filtering is a post-pass over the built rows, so visible rows are the same
    objects and keys as an unfiltered build. `FILTERED_RUN` stubs (`FILTERED_RUN_ROW_HEIGHT` 28 px,
    `OUTPUT_FILTERED_RUN_REASONS`), `showLabel` settled over rendered rows, ordinals on row
    metadata, `contentRowCount`/`visibleContentRowCount`, script rows carrying `scriptSource`, and
    a minimal `FilteredRunRowView`.
  - Child-output hiding and the ordinal fix: `e08fc28ba`. `hiddenChildOutputKeys`,
    `presentChildOutputKeys`, and the latest-output label row's `hidden` state and Hide/Show
    button (`onToggleChildOutput`). Item 4's latest-output toggle is therefore done.
  - Wiring: `bdf974a3a`. `useOutputRowsModel` mounts `useOutputEventKindFilter`, passes every
    filter input and prunes subagent and child keys. `OutputSection` connects the stub and label
    toggles. `useOutputScrollTarget` re-anchors a filtered-out anchor to its stub.

- **Round 3** (reviewed in pass 4, 2026-12-14). Implementation item 4 is complete.
  - Inline subagent controls: `664dd47f1`. `SubagentStrip` (name, short handle, Hide /
    **Show subagent**, fixed `SUBAGENT_LABEL_HEIGHT`) on a run's first row and on subagent and
    single-group filter stubs; spawn-card `Hide output` / `Show output` with per-child toggles
    and a `hidden` marker; `spawnGroupKeys` in `SubagentAttribution.ts` shared by ordinals,
    the card and pruning; `StructuredEventRow.spawnGroups`; a Hide pins the clicked line through
    the scroll-target path (`firstHiddenRowKeyOf` for Show from a stub); pruning keeps ancestor
    and spawn-card groups.
  - The drawer lane (item 5) did not build the drawer. It re-did the pruning fix (dropped in
    favour of the one above) and made `WorkflowExecutor.test.ts`'s "pauses at the group join"
    case wait on a promise instead of timers, which was kept. Merge: `2acb94b3a`.

- **Round 4** (reviewed in pass 5, 2026-12-14). Item 5 is built; part of item 6 is done. Full
  `npm test` green (11,803 extension, 6,855 UI, packaging).
  - Facets and header: `55b10f542`. `computeOutputFilterFacets` (`utils/outputFilterFacets.ts`)
    and `useOutputFilterFacets`; the header **Filter** button with its active-dimension badge
    (`countActiveOutputFilterDimensions` in uiStore) and `aria-pressed`, also in the narrow
    overflow menu; the pill reads `N hidden · Show all` only when steps are the sole dimension,
    else `Filtered · Clear`, and both call `clearAll`. `structuredEventKind` was extracted from
    `outputRowEventKind`, and `childRunRowTarget` exported.
  - Drawer: `39e7520d2`. `OutputFilterDrawer` with Event types, Subagents, Sub-workflows and
    Steps sections and the `Showing N of M events · K steps hidden` footer.
  - Sticky preview skips stubs, minimap dims filtered-out edits (collapsed stubs carry
    `hiddenDiffRows` references), find shows `Filtered: matches may be hidden` with **Clear
    filters**: `6e460cfb2`.
  - Review findings, queued as round 5's first step: the drawer stays mounted over the Terminal
    tab and sits above the find bar; its `Esc` handler compares a literal `"Escape"`, does not
    `preventDefault`, and loses to focus mode's `Esc`; facets count only structured events, so
    Prompt, CLI Command, Script and Status read 0 (dimmed) and Response misses plain responses;
    facets recompute on every chunk while the drawer is closed; the child-output key is built
    in two places; the drawer parses the handle string; going to a subagent whose card is not
    rendered does nothing.

- **Round 5** (reviewed in pass 6, 2026-12-14). Two of its four steps delivered; items 6 and 7
  are still open.
  - Drawer and facet fixes: `5990d5bee`. Drawer mounted only on the Output tab; capture-phase
    `Esc` with `preventDefault` (closes the drawer before focus mode, ignored inside dialogs and
    the step editor; pass 6 also exempts the find bar); focus moves in and returns to the Filter
    button; find bar sits beside a docked drawer or above a full-width one, with an
    `aria-live` hint; facets count prompts, CLI commands, script rows, status lines and plain
    responses, and compute only while the drawer is open; `childOutputKey` shared; subagent
    facets carry `ordinal`/`stepLabel`; going to a hidden subagent un-hides its step or hidden
    ancestors, then scrolls.
  - Minimap overlap fix: `9fd449ec4` (a visible edit keeps its color when a filtered edit
    shares its rail pixel). The step queued for history-search navigation produced only this.
  - `decideOutputFilter` extracted from `applyOutputRowFilters`: `02d9fedb4`. The step queued
    for filtered Copy All and export stopped there; neither copy nor export filters yet.
  - Docs and changelog: `7a6ac8842`. "Filtering output" in `docs/guide/output.md`, the
    sub-workflow Hide note, the **Added** entry, and a **Changed** entry for the pill (step
    hiding shipped in `v0.12.1`). Copy, export and navigation behavior is not documented yet,
    since it is not built.

- **Round 6** (reviewed in pass 7, 2026-12-14). Items 6 and 7 are complete. Full `npm test`
  green (11,803 extension, 6,914 UI, packaging).
  - Navigation: `0ac8e1509`. Collapsed stubs carry `hiddenRows`; `findCollapsedRunHoldingMatch`
    and `findCollapsedRunHoldingRow` (`outputFind.ts`). A pending history-search find request
    whose target has no rendered match expands only the stub holding it, and reaches find after
    the rebuild. Go-to-subagent un-hides a hidden step, else expands the stub holding the card,
    else un-hides ancestors, one change per rebuild. Docs sentence under "Hidden events".
  - Filtered copy and export: `8a62b4fa6`. `utils/outputMessageFilter.ts`
    (`createOutputMessageFilter`, `isOutputPartHidden`, `hasActiveContentFilters`) on
    `decideOutputFilter`; `useOutputContentFilters`; `Copy All (filtered)` keeps expanded runs
    and returns a new output object so the copy-text cache is bypassed; the export dialog's
    **Apply output filters** checkbox (default on, reset each open) filters both exporters.
    Docs and the changelog's **Added** entry updated.

- **Round 7** (reviewed in pass 8, 2026-12-14). Whole-spec review. Full `npm test` green
  (11,803 extension, 6,914 UI, packaging) before pass 8's fixes; the touched UI suites (66
  files, 1,178 tests), typecheck and lint green after.
  - The review step (no commit) found every requirement met, but it read only the test titles
    for Decisions 4 and 8-10 and had no Playwright. Pass 8 re-audited the inline controls,
    stubs, kind-setting hook, drawer and export by reading the code, and fixed four defects in
    `15710031d`:
    - `useOutputEventKindFilter` dropped an undo made before the first write echoed (it
      compared the draft with the stored value, not the last value sent), so the setting kept
      the undone kind. After the grace period it also gave way to any broadcast, not only one
      that changed the value.
    - An expanded subagent stub repeated its strip on the first row it showed. An expanded
      single-group filter stub also got a strip at close, after its rows had their own.
    - The drawer showed a child of a hidden subagent as ticked; it now reads unticked and
      disabled ("Hidden with its parent subagent").
    - A narrow pane clipped a stub's last badge mid-word; the breakdown now wraps into a
      clipped second line, so whole trailing kinds drop.
  - Manual test script: not driven. The dev host's hosted dashboard opened (with a context that
    accepts its self-signed certificate) but its workspace has no run with output, subagents
    or sub-workflows to filter. Worth a pass by hand before release.

### Next

Nothing. The spec is complete and moved to `dev/implemented/`.

### Decisions

- Item 1 was split into two lanes (taxonomy, naming) and item 2 into store and setting halves,
  because the halves touch disjoint files.
- The history-search and `history show --kind` docs and the changelog entry for the three new
  kinds landed with the taxonomy lane, because they are user-visible in the CLI at once.
- A test asserts that the setting's enum equals the `HISTORY_EVENT_KINDS` values.
- `CliTerminalFormatter` needed no change: `CliEventStream` builds the subagent prefix.
- **Ordinal gap (fixed in `e08fc28ba`).** A spawn with no listed `children` whose rows carry an
  `agentId` (Claude's workflow journal) took two ordinals. It now gives its ordinal to its first
  attributed group, and numbers `[id, null]` only when no attributed group appears.
- **A single-group filter stub carries the subagent strip.** The row builder treats a collapsed
  stub whose rows all share one subagent as a row of that group, so the next surviving row of the
  same subagent shows no strip. That is correct only if the stub itself shows the strip (name,
  handle, Hide toggle), as Decision 5 says. Round 2's minimal view does not yet, so round 3's
  strip work must render it on such stubs too.
- **Spawn cards split stubs under a scope.** Spawn cards ignore scope, so under **Main agent** a
  nested spawn card inside a child stays and splits that child's stub in two. Kept as specified.
- **Footer counts cover built rows only.** A hidden step's rows are never built, so
  `contentRowCount` leaves them out. The drawer footer reads `Showing N of M events`, from the row
  builder's counts, and adds `· K steps hidden` when steps are hidden, rather than mixing in
  message-based facet totals.
- **Pruning of intermediate subagents.** `useOutputRowsModel` collects present subagent keys
  from event attributions, so a subagent that emits nothing itself and only spawns children is
  treated as absent, and a hide on it is pruned. Round 3 adds every ancestor of each attribution
  (through the spawn index) to the present set.
- **`useOutputEventKindFilter` is mounted in `useOutputRowsModel`.** The drawer mounts it again
  for its writes; the hook's shared optimistic copy in uiStore keeps the two in step.
- **Row building runs in three sequential steps, not lanes.** `outputRows.ts` is 3,900 lines and
  every item-3 change lands inside `buildOutputRows`.
- **The stub renderer ships with row building.** `OutputRow`'s kind switch must render
  `FILTERED_RUN` as soon as the builder can emit it, and a kind filter can already be set from the
  Settings page. Item 4 still owns the subagent strip and the other inline toggles.
- **The spawn card's header toggle reads `Hide output` / `Show output` for every spawn.** With
  one child it toggles that child; with several it toggles all, and each child also gets its own
  `Hide` / `Show` in the label list. The `hidden` marker shows only when every child is hidden.
- **Drawer work goes to Claude Code.** The round 3 Codex lane for item 5 treated its prompt as a
  "review and commit" task and built nothing, so round 4's drawer steps run on `claude-cli`.
- **Facets count from messages, one per row the builder would emit.** Structured events use
  `structuredEventKind`; a prompt, a CLI command line per attempt, script rows through
  `SCRIPT_EVENT_KIND_BY_SOURCE`, non-error status lines and a plain response (text with no
  structured response event) are counted from message fields. Approximate counts are acceptable
  (a script message may count once); a kind that has rows must never read 0.
- **Facets are computed only while the drawer is open**, so a streaming run does not pay for a
  pass nobody reads. The header badge does not need facets.
- **Going to a subagent whose spawn card is not rendered** first reveals it with the narrowest
  change (un-hide the step, the ancestor subagent, or expand the containing stub), then scrolls,
  the same rule as history-search navigation (Decision 10).
- **History-search hits in a child run open the child's `INLINE` address** (the existing
  `openChildRunAddress` path), so "a hit in a hidden child tail un-hides that attempt's output"
  only applies if a hit can land on a parent-view tail row. Round 5 checks this and drops the
  case if it cannot happen.
- **Collapsed stubs expose the rows they hide** (round 6). A collapsed `FILTERED_RUN` keeps
  references to its hidden rows (as `hiddenDiffRows` does for diffs), so history-search
  navigation and go-to-subagent can find the stub that holds a target and expand only it. Find
  itself still searches rendered rows only.
- **Round 5's two Codex steps did not build their features** (one fixed an unrelated minimap
  case, one stopped after a refactor). Round 6 runs them on Claude Code.
- **History-search hits never land in a parent-view child tail.** `navigateToResult` sends any
  result with a `childPath` to `openChildRunAddress`, so the "un-hide that attempt's output" case
  of Decision 10 cannot occur and was not built.
- **A filtered Copy All also drops prompt, script command and plain-response text** whose kind is
  hidden, matching "copies only what renders". Export filters structured events only, as
  Decision 10 says.
- **`Copy All (filtered)` replaces the `(N steps hidden)` suffix** when both apply.
- **Stub lookup for history navigation uses rendered rows only.** In a paged run, a hit in a
  stub on an unloaded page falls back to the ordinary find path.
- **The stub's Show button has no `·` before it.** Decision 5 writes `… · Show`; the button is
  bordered, so the separator was left out. Kept.
- No open questions for Nathan.
