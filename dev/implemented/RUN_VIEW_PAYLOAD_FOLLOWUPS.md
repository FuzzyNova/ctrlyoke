# Run-View Payload Follow-ups

**Status:** Implemented 2026-12-02. Split out 2026-10-01 when sequencing items 1–4 of
`dev/implemented/RUN_VIEW_PAYLOAD_PAGING_PLAN.md` landed. That document holds
the evidence, the measurements and the full design notes for each item below.
Do not re-derive them here.

> **Final status (2026-12-02):** items 1, 2, 3 and 5 are built; item 4 is
> optional and deliberately unbuilt. See `## Progress` for the commits. Paging
> is live at a 5 MB threshold. The gaps found by the round 12 audit
> (`dev/research/RUN_VIEW_PAYLOAD_FOLLOWUPS_AUDIT.md`) are closed. Nathan's
> on-device iPhone test passed, and he accepted the ~15 MB first message. The
> sizes in the
> sections below are serialized sizes, not bytes on the wire: the hosted
> socket negotiates permessage-deflate (level 3, about 4× on a run timeline,
> heap unchanged).

> **2026-11-27 phone measurement (item 1 answered):** The iPhone PWA repeatedly
> refreshed while it was viewing `workflow-step-plan-2026-11-26T16-01-37-491`. The
> refreshes stopped as soon as it stopped viewing that run. The session log shows
> `hosted send runViewLoaded` at **74.6–86.5 MB** for that run on each socket open,
> with the extension-host heap jumping about +1.2 GB (to ~1.8 GB) per delivery. The
> shim logged repeated `inbound watchdog timed out` and
> `application-heartbeat-ack-timeout` closes. Each one was followed by a reconnect
> and the same ~86 MB send. Right after a socket opens, `[PanelMemory]` reports
> `liveEntries=0 historyEntries=0`, which fits a fresh page load rather than a
> socket-only reconnect. The most likely cause is iOS killing the WebContent
> process for memory while it parses the payload, so the page reloads and the
> cycle repeats. The missing shim logging from item 1 would confirm this; it has
> not been added. The run-view payload is therefore the trigger, and 1A is needed.

## Where the payload stands

The `bug-backlog` run (`run-2026-09-30T13-41-01-546Z`) serialized to 42.7 MB
before this work. After Problem 2 (snapshot contents on demand), its
`RUN_VIEW_LOADED` history is **38.55 MB**:

| Part              | Size     |
| ----------------- | -------- |
| `activityEntries` | 19.44 MB |
| `orderedEntries`  | 18.45 MB |
| `promptOutputs`   | 0.65 MB  |

Proposal 1C (tool output capped at 8 KiB) brought this to 27.6 MB, but it was
rolled back the same day: expanding a capped output re-projected the whole run,
blanked the pane, and lost its result on collapse. The plan's "Rolled back"
note under Proposal 1C has the details and the conditions for trying it again.

Either figure is well over the ~5 MB threshold the plan set for starting 1A.
Real runs have since grown far past it: the 2026-11-27 phone measurement above
saw 74.6–86.5 MB for a single run, and that run drove the iPhone reload loop.

## Open items, in suggested order

1. ~~**Re-measure on the phone first.**~~ Answered 2026-11-27 (see the note
   above): the reload loop reproduces with an ~86 MB `RUN_VIEW_LOADED`, and 1A is
   needed. The hosted-shim logging that tells an iOS page kill apart from a
   network drop landed in round 1 (`[HostedPageLifecycle] startup … classification=…`
   and `socket opened pageLoad=<id>`; the `inbound watchdog timed out` line is
   logged by the shim, not by `CtrlYokeHostedServer`). Still open: confirm on
   the device that a reload after a kill logs
   `reload-after-page-vanished-without-pagehide` (round 5).
2. **Problem 4: amortize repeat deliveries.** Settled; see
   [Design: run-history cache](#design-run-history-cache-item-2). Do this
   first: it is cheap and removes the ~1.2 GB extension-host heap spike per
   reconnect. It does **not** fix the phone. The client still receives and
   parses the full payload on every load, so iOS can still kill the page. 1A
   then serves its pages from this cache.
3. **Problem 1A: windowing and paging.** Settled; see
   [Design: paged run view](#design-paged-run-view-item-3-1a). This is the
   actual fix for the phone reload loop. Revised 2026-12-01: every row is sent
   up front, but the rows that already render a scroll-seek placeholder (tool
   calls, tool results, bash, file operations, diffs) arrive as stubs and their
   bodies are fetched in pages around the viewport. Fast scrolling looks as it
   does today, and the first message drops from ~86 MB to a target of ≤ 5 MB.
4. **Proposal 1B, narrower form (optional).** Drop only structured activity
   payloads. Activity entries were about half of the measured payload, so this
   alone would still leave an ~86 MB run near 40 MB, far over 5 MB. It is
   worth doing only as a size reduction alongside 1A, where it would remove the
   second copy of every stub (1A stubs the activity and aggregate copies alike).
   It needs the aggregate to
   be made lossless first (it currently loses fields such as `callerType`),
   then a fresh row-equivalence proof against the production projection. The
   committed Vitest equivalence harness pins the current counterexamples.
5. ~~**Problem 3: redaction at the source.**~~ Investigated in round 11:
   `dev/research/RUN_VIEW_REDACTION_AT_SOURCE.md` recommends keeping the
   remaining transport walks. Nothing further to build.

## Measurements behind the designs (2026-11-27)

These come from the reproduction run
`workflow-step-plan-2026-11-26T16-01-37-491/run-2026-11-26T16-17-58-350Z`.
Its `events.jsonl` is 204 MB. It has 294 ordered entries, 23,998 activity
entries and 261 attempts, and `loadHistory` takes about 430 ms. Sizes are
serialized JSON.

| Part                                          | Size     |
| --------------------------------------------- | -------- |
| `activityEntries`                             | 51.40 MB |
| `orderedEntries`                              | 43.79 MB |
| `promptOutputs` (after snapshot stripping)    | 4.02 MB  |
| `finalStepOutputs` (after snapshot stripping) | 0.49 MB  |

- **Per attempt:** p50 ≈ 0, p90 0.98 MB, p99 2.15 MB, max 2.84 MB. The largest
  attempts are final-step passes (~600 slices, ~230 events each).
- **Overlapping attempts:** 250 groups of time-overlapping attempts, only 5 with
  more than one member. The largest group is 2.84 MB.
- **Skeleton:** one compact record per attempt is about 37 KB for the whole run.
- **File-change events** (`fileEdit`/`fileWrite`/`fileDelete`): 2.87 MB in total.
  `structuredPatch` is 1.52 MB, `newContent` 0.53, `content` 0.30, `path` 0.13,
  and `oldContent` 0.11. Type plus path alone is 0.17 MB.
- **Step outputs:** the 4.5 MB left after stripping is almost entirely
  `workspaceSnapshot.changedFiles` (4.46 MB across 1,142 entries). Of that,
  `structuredPatch` is 4.24 MB; `afterHash`, `path`, `changeType` and
  `baseSource` together are about 0.15 MB.

So a page of whole attempts packed to 1–2 MB fits every attempt except a handful
sent alone. The always-loaded metadata fits in well under 1 MB once patches are
fetched on demand.

**Heavy vs. light events (measured 2026-12-01 from the same `events.jsonl`,
raw event JSON, not the projected payload).** "Heavy" is the event types that
always render a scroll-seek placeholder:

| Structured events                                          | Count  | Size     |
| ---------------------------------------------------------- | ------ | -------- |
| `toolResult`                                               | 6,950  | 21.49 MB |
| `bashCommand`                                              | 12,043 | 18.00 MB |
| `fileEdit` / `fileRead` / `fileWrite`                      | 3,298  | 6.15 MB  |
| `toolCall` / `mcpToolCall`                                 | 1,823  | 1.10 MB  |
| **Heavy total**                                            | 24,114 | 47.2 MB  |
| `text` / `thinking` (all lengths)                          | 5,124  | 1.54 MB  |
| …of which text ≥ 1,200 chars (placeholdered while seeking) | 132    | 0.58 MB  |

- The 24,114 heavy events carry 16,937 distinct tool-call ids; the rest are
  streamed updates the normalizer merges into one row.
- Naive JSON stubs for the heavy events (ids, names, paths, flags, a
  160-character command preview, a body ref) total 5.49 MB.
- The CLI aggregates (`cliOutputRecorded`) are 43.3 MB, nearly all of it their
  `structured` field: the same events a second time.
- `workspaceSnapshotCaptured` (99.7 MB) never reaches the client since
  Problem 2.

## Design: run-history cache (item 2)

**Goal:** a reconnect storm or several clients on one run reads, redacts and
serializes the history once. It is also the store that item 3 slices pages
from.

- **What is cached:** the redacted `OutputHistory` for one run address (the
  `history` object `readAddressedRunView` returns after
  `stripSnapshotContents`). Per-client fields stay outside it and are added in
  `deliverRunView` as today: `requestId`, `activeStepIndices`, `liveState`,
  `definitionRollback` gating, the `ACTIVE_*` announcements, the buffered replay
  batch, headless targets and terminals. Run summaries, the descriptor and the
  integrity check stay uncached; they are small.
- **Cache key:** the manifest path, plus manifest `nextSequence`, plus the
  manifest's `lastUpdatedAt` (fall back to its mtime), plus a new redaction
  generation. `nextSequence` alone is not enough: `updateManifest`,
  `commitDefinitionRevisionIfNewer` and `reopenRun` rewrite the manifest without
  appending events. A lookup reads only `manifest.json`, which is small, then
  either hits or rebuilds. **As built (round 1):** the key also carries the
  mtimes of the manifest and of the run's `workflow.ctrlyoke.json`, because
  `loadHistory` projects `worktree`, `worktreeNotice` and `stopReason` from the
  working file and `persistTokenTotals` rewrites the manifest without moving
  `lastUpdatedAt`; and the serialized descriptor `importedFrom`, which is set
  on the history before it is stored. An unreadable manifest falls back to an
  uncached, redacted load.
- **Redaction generation:** add a monotonically increasing `generation` to
  `SecretRedactionService` that changes whenever the effective redaction
  configuration changes. That is more than `register`/`protectValue`: a
  `RunSecretRedactor` can gain values through `addResolvedValues` after it is
  registered, the disposer returned by `register` removes a run's secrets, the
  disposer returned by `protectValue` removes an exemption, and
  `ConfigurationUtils.isHeuristicSecretRedactionEnabled()` toggles heuristic
  matching. All of them must move the generation (the heuristic flag may be
  folded into the key instead of the counter). Events are already redacted
  when written (`TimelineRecorder.appendEvents`). The transport pass exists for
  secrets registered later, and the generation in the key makes a cached entry
  built before such a secret miss the cache.
- **Descriptor-derived fields:** `readAddressedRunView` sets
  `history.importedFrom` from the lineage descriptor. The cached history must
  never be mutated after it is stored (it is shared between clients and its
  JSON is cached), so either set `importedFrom` before storing and include the
  descriptor `revision` in the key, or keep it out of the cached object. Audit
  `deliverRunView` and both transports for any other write to `view.history`.
- **Coalescing:** keep one in-flight build per address (a `Map<cacheKey,
Promise>`). A request that arrives during a build awaits it instead of
  starting its own `loadHistory`. This replaces nothing in the router's existing
  coalescing, which only merges the same client, connection and `requestId`.
  `publishRunViewToClients` keeps reading once for several targets.
- **Skipping the transport walk:** today both transports redact every message
  again (`CtrlYokeWebviewProvider.postMessage` with `redactValue`;
  `sendToSockets` with `redactHostedTransportMessage` then `JSON.stringify`). For
  an ~86 MB history that walk and the serialization are most of the heap spike.
  Mark the cached history as already redacted at a known generation by
  **object identity**, not by a wrapper type: `SecretRedactionService` keeps a
  `WeakMap<object, generation>` of pre-redacted objects (`markRedacted(obj)`),
  and `redactValueInternal` returns a marked object unchanged when its
  generation is current. A wrapper would change the message shape every
  consumer and the webview's structured clone sees; an identity mark does not.
  The hosted path also caches the history's serialized
  JSON once per entry and splices it into the per-client envelope, so
  `ws.send` gets one string without re-stringifying the history per socket. The
  panel posts the object; `webview.postMessage` does its own structured clone,
  which cannot be avoided.
- **Bounds:** a small LRU (start with 3 entries) plus a byte budget measured from
  the serialized length (start with 256 MB). ~~An entry over budget is served but
  not kept.~~ **Revised in the round 4 review:** the most recently built entry is
  always kept, evicting the others if it alone exceeds the budget, because page
  requests (item 3) are sliced from it; an unkept entry would turn every page
  request into a rebuild. Entries for live runs are replaced as `nextSequence` moves; old
  entries drop out through the LRU. The cache lives on `RunViewPublisher`,
  whose workspace root is fixed for its lifetime (a new workspace builds a new
  publisher), and the manifest path is in the key, so no explicit clear on a
  workspace change is needed; `clearRunHistoryCache()` exists for an early drop.
- **Secret registered mid-build:** the result is served unmarked (transports
  redact it again) and not stored, since its key names a generation that is
  already gone.
- **Live runs:** a live address changes on every append, so the cache mostly
  helps finished runs and reconnect storms. That is the case that matters: the
  phone loop was a finished run reloaded over and over. After item 3, a live run's
  appended events reach clients through the existing live messages, not through
  a rebuilt page.
- **Tests (`src/test/**`):** two concurrent loads of one address call
  `loadHistory` once; a hit after an unchanged manifest; a miss after an event
  append, after a manifest-only rewrite, and after a secret is registered; a
  newly registered secret is redacted in the next delivery; per-client fields
  differ while the history object is shared; LRU and byte-budget eviction.
- **Logging:** one `[RunViewCache]` line per build with the key, build time and
  bytes, and a hit/miss counter, so the effect shows in the session log.

## Design: paged run view (item 3, 1A)

**Revised 2026-12-01.** The first version of this design paged whole attempts:
an unloaded attempt was one placeholder row, so a fast scroll through
unloaded history showed blank attempt-sized blocks. This version pages only
the **bodies of rows that already render a scroll-seek placeholder**. Every
other row (step headers, prompts, commands, status, stats, text and thinking)
is in the first message. Fast scrolling therefore looks exactly as it does
today: prompts, commands and text fly by, and heavy rows show the existing
"Rendering …" placeholder. The only difference is that a heavy row at rest may
show that placeholder a little longer, until its page arrives.

**Goal:** the client never receives the heavy bodies of the whole run. The row
list, its order and its keys are complete from the first paint, so the
scrollbar, minimap, navigation and sticky headers are exact and nothing is
inserted or removed when a page lands. Only heavy rows change height.

### What is paged and what is not

The split follows `shouldRenderScrollSeekPlaceholder`
(`OutputScrollSeekPlaceholder.tsx`), with one deliberate narrowing:

| Row content                                                                                                                                                                                               | Sent                       | Why                                                            |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------- | -------------------------------------------------------------- |
| Structured events that are **always** placeholdered: `toolCall`, `toolResult`, `bashCommand`, `fileEdit`/`fileWrite`/`fileRead`/`fileDelete`, `mcpToolCall`, and any row with `diff` or `toolCall` layout | Stub first, body on demand | 47.2 MB of the reproduction run's 48.8 MB of structured events |
| Everything else: headers, prompts, CLI/script commands, status, stats, errors, verdicts, short **and long** text, thinking, terminal output, plain responses, script output                               | In full, up front          | Never placeholdered, or too small to matter                    |

Long text (≥ 1,200 characters, `OUTPUT_SCROLL_SEEK_TEXT_PLACEHOLDER_MIN_CHARS`)
is placeholdered during a seek but is **not** paged. All text and thinking in the
reproduction run is 1.54 MB (long text alone 0.58 MB), and whether a text row is
long is only known after the client coalesces streamed chunks
(`outputProjection.ts` `canCoalesceText`). Paging it would mean re-implementing
that merge on the extension side for under 0.6 MB. It keeps its seek placeholder
as today.

The predicate that decides "paged" must be single-sourced: a pure function over
the CLI event type in `src/utils/` that both the extension (stubbing) and
`shouldRenderScrollSeekPlaceholder` (rendering) call, so the two cannot drift.

### Stubs and bodies

- **Normalize first, on the extension side.** `normalizeCliEventsWithSource`
  (`src/utils/CliEventNormalizer.ts`) is already shared code. Run it per attempt
  identity over the cached history (item 2), the same way
  `normalizeStructuredActivityEvents` does, so that a `toolCall` and its
  `toolResult`, or a bash command and its streamed updates, become one
  normalized event before stubbing. One stub then maps to one row and one body.
  The reproduction run has 24,114 heavy raw events but 16,937 distinct
  tool-call ids, so this also removes about 30% of the stubs. **Re-normalizing
  is not a no-op (round 2):** three streamed bash updates sharing one id give two
  events on the first pass and one on the second, and a stub's 160-character
  command preview could also make two adjacent bash events key alike
  (`CliEventNormalizer.getEventKey` keys on the command). So the builder sets
  `OutputActivityEntry.eventsNormalized` on every structured slice of an
  attempt it normalized, and `normalizeStructuredActivityEvents` passes such
  slices through untouched. The per-attempt grouping (`normalizeStructuredActivityEvents`,
  `activityIdentityKey`, `cliEntryIdentityKey`, `getCliEntryIdentity`) lives in
  the webview's `outputProjection.ts` today; it moves to `src/utils/` so both
  sides share it (extension code never imports `webview-react/utils`).
- **The stub-field table** is `RUN_VIEW_STUB_FIELDS` in
  `src/utils/RunViewPaging.ts` (round 1), next to `isPagedStructuredEventType`,
  which `shouldRenderScrollSeekPlaceholder` now calls.
- **A stub is the normalized event with its large fields removed**, not a new
  shape, so `mapOrderedHistoryEntriesToMessages`, `buildOutputRows` and every consumer keep
  working on it. It keeps: type, timestamp, sequence, ids (`toolCallId`), tool
  name/server, path, exit code/success/error flags, a short command or input
  preview, and whatever the collapsed header renders. It adds a `body` ref
  `{pageId, bodyId, bytes}` and the **height-estimate inputs** the estimator
  would otherwise read from the body (`estimateBaseStructuredEventHeight` /
  `estimateDiffStructuredEventHeight` in `outputRows.ts`): for diffs, the
  hunk and changed-line counts and view type; for tool calls and bash, the
  collapsed-state line counts. The removed fields are declared per event type in
  one table next to the predicate above. **As built (round 2):** the stub
  functions are `stubPagedEvent` / `extractPagedEventBody` /
  `fillPagedEventBody` in `src/utils/RunViewStub.ts`; the estimate inputs are
  `RunViewStubEstimate` (`paramsShape`, `outputShape`, `outputMatchesError`,
  `contentBytes`, `diff` with a text-free hunk skeleton) in `CliOutputTypes.ts`.
  The webview does not get a second set of estimators: `runViewStubLayout.ts`
  rebuilds a stub's removed fields as filler of the recorded shape, and the
  unchanged estimators and render plans run on that stand-in. Known estimate
  gaps: content-only file edits (approximated as one hunk), tab-indented diffs
  with word wrap off, and custom ctrlyoke MCP tool views.
- **Aggregate events are stubbed the same way.** The CLI aggregate's
  `structured.events` (`cliOutputRecorded`, 43.4 MB in the reproduction run)
  carries the same events again and is read by undo, announcements, export and
  copy. Apply the same stub function to it so both copies shrink; removing the
  duplicate entirely is item 4 (1B). The activity copy is normalized per attempt
  and the aggregate copy is not, so the two copies of an event are not always
  identical: share one body id when the extracted bodies serialize identically,
  and give the aggregate its own body otherwise.
- **Naive JSON stubs measured 5.49 MB** for the reproduction run's 24,114 raw
  heavy events (160-character command preview). Normalizing first and capping
  previews should bring the stubs to roughly 2–3 MB. If they are still over
  budget, encode stub tables per attempt (shared target and indices, delta
  timestamps) rather than repeating the envelope per event.

### First message (`RUN_VIEW_LOADED`, paged form)

- The history as today, with every heavy event replaced by its stub, plus the
  slimmed step outputs (`workspaceSnapshot.changedFiles` without
  `structuredPatch`, as in the first version of this design).
- The **page table**: per page, its ID, the run-order range of rows it covers,
  and its serialized size, so the client can budget memory without parsing.
- The **initial bodies**: the pages covering the initial scroll target (the tail
  for the default bottom-pinned open, `OUTPUT_SCROLL_TARGET_KINDS.BOTTOM`, or
  the page holding a deep-link or restored anchor), filled to the **initial
  body budget, 2 MB**.
- A `pagedHistory: true` flag. Runs whose full history is under the **paging
  threshold (5 MB)** are sent whole with the flag false, so small runs keep the
  current path untouched.
- A `nextSequence` watermark (both forms) so live messages and page responses
  can be ordered against it.

**Target for the reproduction run: ≤ 5 MB in total** (≈ 1.5 MB text, 2–3 MB
stubs, < 1 MB metadata, 2 MB bodies), down from ~86 MB. Unlike the first version,
the always-loaded part grows with the run's length: it is the price of seeing
every prompt, command and text row during a fast scroll. It is about a twentieth
of the full payload, so a run would have to be ~20× the reproduction run before
it reached today's size. Log it (`[RunViewPaging] lightBytes`), and if real runs
push it past **12 MB**, revisit windowing the light layer by attempt as a second
tier; do not build that tier up front.

**As built (round 3) and measured.** `buildPagedRunHistory` /
`fillPagedRunHistory` live in `src/utils/RunViewPagedHistory.ts`; the paged form
is built lazily once per `RunHistoryCache` entry (`getDelivery`) when the entry
is over the threshold, and `deliverRunView` sends `pagedHistory`,
`nextSequence`, `pageTable` and `initialPages` (tail event pages only:
`LOAD_RUN_VIEW` carries no restore or deep-link anchor yet). On the 128-step run
(`inline-workflow-definitions-plan-2026-11-29T23-29-04-421`, 95 MB full) the
light layer measured **19.2 MB**, far over target: stubs 11.1 MB (20,252 stubs,
two copies of 10,126), text and slice envelopes 7.7 MB, step outputs 0.4 MB;
bodies 39.7 MB in 41 pages. The review pass broke it down further: the
aggregate `structured.events` repeats the activity events (7.0 MB, of which
6.45 MB is byte-identical to an activity event of the same attempt once both
are stubbed), and 10,725 of the 21,800 activity slices are empty after
normalization (1.8 MB of envelopes). See "Shrinking the light layer".

### Shrinking the light layer (round 4)

1. **Aggregate events by reference.** In the paged form, a CLI aggregate's
   `structured.events` is replaced by `structured.events: []` plus
   `structured.pagedEventRefs: (number | CliEvent)[]`: a number is an index
   into the flat, run-ordered list of that attempt identity's (stubbed,
   normalized) activity events whose serialization is identical; a `CliEvent`
   is an aggregate event with no identical activity event (aggregate-only types
   such as `backgroundWorkAbandoned`, or a differing copy), stubbed as today. A
   pure `expandPagedAggregateEvents(history)` in `src/utils/` restores
   `structured.events` **by object reference** into the same stub objects (so
   the client pays for an array of pointers, not a copy), and both
   `fillPagedRunHistory` and the client's receive path call it before anything
   reads the history. The round trip stays exact. Expected saving: ~6.4 MB.
2. **Drop empty structured slices.** A slice whose events were all absorbed by
   normalization projects nothing (`mapOrderedHistoryEntriesToMessages` skips
   `events.length === 0` before coalescing), so the paged form omits it.
   `fillPagedRunHistory`'s documented difference grows by "absorbed slices are
   absent". Expected saving: ~1.8 MB.
3. **Then measure, then compact stubs if still needed.** Measured after 1–2
   (round 4): 11.29 MB on the 128-step run, stubs 6.45 MB. Remaining levers, in order of size: `stubEstimate`
   (1.6 MB per copy; most fields are derivable defaults), the slice envelope
   (`target` repeated per slice, 0.85 MB), the body ref (repeat `pageId` per
   stub; could become an index into the page table), and per-attempt stub
   tables. Do these only after the phone test says the first message is still
   too big.

The ≤ 5 MB first-message target is not reachable without the second tier
(windowing the light layer by attempt). Measured: 13.09 MB on the 128-step run
and 13.80 MB on the ~86 MB reproduction run. Whether ~13–14 MB is acceptable
is the open question for Nathan under Decisions; nothing more is built here
until the on-device test answers it.

### Pages

A **page** is the bodies of a consecutive run-order range of heavy rows, packed
up to the **page budget, 1 MB serialized**; a body larger than the budget is a
page on its own. Because pages hold only bodies and never change which rows
exist, there is no attempt-overlap rule and no row-equivalence-across-pages
proof: the row list is projected once from the stubs. Pages are cut from the
item 2 cache. **As built (round 3):** page ids are body-ordinal ranges plus the
cache key's `nextSequence` (`e<first>-<last>@<nextSequence>` for event pages,
`s…` for snapshot `structuredPatch` pages), not row ranges, since stubs are not
1:1 with rendered rows; the client maps a row to its page through the stub's
`body.pageId`. Activity bodies are numbered in render order, then
aggregate-only bodies, then snapshots. Snapshot patches are referenced by
`SnapshotFileChange.structuredPatchBody`.

### Rendering a row without its body

- A stub row renders the existing `OutputScrollSeekPlaceholder` at its estimated
  height, whether or not a seek is in progress. In `OutputPane` the condition
  becomes "seeking and placeholder-eligible, **or** the row's body is not
  loaded". Placeholder rows already get no `measureRowElement` ref, so a stub row
  is never measured at its placeholder height; its estimate stands until the
  real row mounts and measures. The label can read "Loading …" instead of
  "Rendering …" when the cause is a missing body. The non-virtualized path
  (a step filter can drop a paged run under the virtualization threshold)
  renders stub rows the same way.
- **Body arrival must not re-project the run.** That was the failure that rolled
  back Proposal 1C: expanding a capped output re-projected the whole run, blanked
  the pane and lost the result on collapse. Bodies go into a separate body store
  keyed by `bodyId`. When a page lands, rebuild only the affected rows (row
  building derives `row.diff.renderPlan` and `row.toolCall` from event content)
  and swap them into the rows array by key, once per page, not once per row.
  Row keys do not change, so the measurement cache, expansion state
  (`useOutputRowsModel`), find decorations and the scroll anchor are untouched;
  the anchor lock in `useOutputVirtualization` (~476–581) absorbs the height
  change for rows above the anchor, as it does for any resize.
- Accurate estimates matter more now, because a stub row can sit in the viewport
  at rest. The estimate inputs carried in the stub should bring a stub row within
  the same error as today's estimate for the full row; `rowEstimateOutlier`
  profiler events will show the gap.

### Fetching and prefetch

- **Messages:** `LOAD_RUN_VIEW_PAGES` {address, requestId, pageIds,
  `nextSequence`} → `RUN_VIEW_PAGES_LOADED` {requestId, pages[]}. Served from the
  item 2 cache by slicing; it goes through the router queue like
  `LOAD_RUN_VIEW`. A cache hit never calls `loadHistory`. A miss (entry
  evicted) rebuilds through the cache's coalesced path and serves the pages if
  the rebuilt watermark matches, since page ids are deterministic for a given
  `nextSequence` (round 4 review). Only a moved `nextSequence` is answered
  with a fresh, requestless paged `RUN_VIEW_LOADED` instead.
- **Prefetch:** direction-aware. When the loaded body range in the scroll
  direction is within **2 viewport heights** of the visible range, request the
  next page that way. While idle, fetch one page past each edge, **within the
  same margin** (round 10: an unbounded "nearest unloaded page" walked the
  whole run one arrival at a time, then thrashed against eviction forever).
- **Seeking:** do not fetch while the scroll-seek placeholder is active
  (`useOutputScrollSeek`); the rows show placeholders then anyway. On settle,
  fetch the pages covering the viewport first.
- **Priority:** one request in flight per client. A jump (minimap click,
  navigation, find result, deep link) cancels queued prefetch and asks for the
  target's page first. The jump itself does not need to wait: the target row
  already exists, so the scroll lands immediately and the bodies fill in.
- **Resident budget: 12 MB of bodies.** Over budget, evict the pages farthest
  from the viewport by turning their rows back into stubs (again by key, no
  re-projection). Never evict a page in or adjacent to the viewport, one holding
  an expanded row the user opened, or one a live attempt is writing to. Measured
  heights stay in the measurement cache, so a reloaded page does not move the
  scroll position.

### Live runs and invalidation

- Live events arrive in full through the existing live messages and are never
  stubbed; they belong to the tail, which is loaded. A live event for an attempt
  whose bodies are paged out updates its stub (status, size, estimate) only.
- **Page requests on a live run (found in the round 6 review).** Page ids carry
  the cache key's `nextSequence`, and `loadRunViewPagesForClient` answers any
  request whose watermark is not the current entry's with a full requestless
  `RUN_VIEW_LOADED`. On the executing run every append moves `nextSequence`,
  so as written _every_ page request on a large live run would reload the whole
  run, reset the fetcher, and ask again: the reload loop this work exists to
  end. Fix: **pin the paged build each client was given.** When
  `deliverRunView` sends a paged `RUN_VIEW_LOADED`, `RunHistoryCache` pins that
  entry for that client (one pin per client; a new delivery to the client moves
  its pin, and a view-address change or client disconnect drops it). Pinned
  entries are never evicted by the LRU or the byte budget, and page requests
  look up the entry at the request's own watermark, pinned or current, before
  falling back to a rebuild. Only a watermark that is neither pinned nor
  current (the extension restarted, say) gets the requestless reload. The
  memory cost is at most one extra entry per client on a live run.
- **Live events merged into a stub.** A tool call that started before the
  load and finishes live, or a bash command whose streamed updates continue,
  produces a full live event that the client's normalizer merges with an event
  the initial load stubbed. The merged row must take the live content without
  losing the stub's identity: keep its key, and treat it as filled once the
  live event carries a body, so it does not wait on a page that holds only the
  older half. **As built (round 7):** once a live slice joins an attempt, the
  whole attempt (paged slices included) is normalized again, and
  `CliEventNormalizer.replaceSlot` drops the merged slot's body ref
  (`dropStubBody`). **Found in review:** re-normalizing is not idempotent, so
  two paged stubs of one streamed bash command can merge with each other on
  that pass, with no live content; the merged row then loses its body ref and
  renders an empty body that no page will ever fill. The body ref may only be
  dropped when the incoming event is a full (non-stub) event. A stub merged
  into a stub must keep a fillable body: the later ref if the merge keeps only
  the later update's content, otherwise the paged builder must not leave such
  a pair split in the first place.
- Rewind, undo of a run, definition rollback or anything else that rewrites
  history re-sends the paged `RUN_VIEW_LOADED`. The client keeps loaded pages
  whose IDs still match and drops the rest.
- A hosted reconnect reissues the pending request as today
  (`useRunViewLoadWatchdog`); a reissued page request after the cache moved on
  gets a fresh paged `RUN_VIEW_LOADED`.

### Consumers that assume the whole run is loaded

Far fewer than in the first version, because every row and all text are present.

- **Find (`useOutputFind`/`outputFind.ts`):** matches in light rows work locally
  as today. For bodies, add `FIND_IN_RUN_VIEW` {address, query, options} → the
  body IDs that match, computed on the extension side over the cached, redacted
  bodies. Match rules must be single-sourced: move the pure matcher out of
  `outputFind.ts` into `src/utils/` (extension code never imports
  `webview-react/utils`). Stepping onto a match in an unloaded body fetches its
  page and continues. **Revised (round 7 review): candidates, confirmed on the
  client.** The text find searches in a structured row is not a pure function
  of the event: `getOutputRowSearchSegments` goes through webview-only views
  (`resolveCtrlYokeToolView`, tool-call and ask-user layouts). So the extension
  does not reproduce it. It searches the **string values of each extracted
  body** (bash output through `sanitizeTerminalOutput`, as the client does)
  with the shared `findOccurrences` (`src/utils/OutputFindMatcher.ts`, landed
  in round 7) and answers with candidate bodies in body-ordinal (render) order,
  each `{pageId, bodyId, count}`, capped at `RUN_VIEW_FIND_MAX_CANDIDATES`
  (new constant in `RunViewPaging.ts`, 5,000; the reply says when it was cut).
  The client shows local matches plus the candidates' counts as an
  approximate total (a "+" or "≈" suffix while any candidate is unconfirmed),
  and when stepping reaches a candidate row it loads that page with
  `ensureRunViewPages`, re-runs its own exact find on the filled row, and
  replaces the estimate with the real matches (zero is fine: the step moves
  on). A resident row is always searched locally, never through a candidate.
  False positives cost one page load; a match spanning a stub field and a body
  field is missed until the page is resident (accepted). **As built (round 8):**
  only event pages are searched; snapshot `structuredPatch` pages are skipped,
  because the client's find never searches snapshot patches (a candidate there
  could never be confirmed). The client debounces only the remote request
  (200 ms; local find was never debounced) and shows `n of ≈N`, with `+` when
  truncated.
- **Markdown export (`useOutputExport` → `markdownExport.ts`):** fetch pages in
  order through the shared fetcher and page store (so eviction keeps resident
  bodies bounded; round 10 decision), render, append and move on, with
  progress for runs with many pages. `.ctrlyokerun` export already runs on
  the extension side. **How (round 7 review):** split `generateMarkdownExport`
  into a header, a step-numbering pass over all items (needs only light
  fields), and a per-item renderer that takes that numbering; the synchronous
  export is those three in sequence (byte-identical to today). The paged
  export runs the same pieces asynchronously: it walks the items in chunks
  whose stubbed bodies fit `RUN_VIEW_PAGE_REQUEST_MAX_BYTES`-sized batches,
  loads them with `loadBodiesFor` (`runViewBodies.ts`), fills the chunk
  (`fillOutputFromPages`), renders it, appends and drops the filled copies. The
  finished markdown is still one string of the whole run; only the filled
  bodies are bounded.
- **Copy all / copy hovered (`useOutputContextMenu`):** need the last CLI
  message per target; fetch its page if it holds a stubbed body. **Found in
  round 8 review:** these paths, and the export's Copy button, call
  `navigator.clipboard.writeText` only after awaiting page loads. Safari (the
  iPhone PWA) and Chromium both require a user activation for that write, and
  it expires during a multi-page wait, so the copy fails with only a log line.
  Start the write inside the gesture with a `ClipboardItem` whose text is a
  promise where supported, and fall back to awaiting and writing.
- **Undo and the workflow change summary (`useOutputUndoActions`,
  `buildUndoCandidatesForOutputs`):** the candidate list (path, change type,
  instruction, tier) needs only stub fields, and `contentCaptureSkipped` for a
  stubbed write comes from `stubEstimate.contentBytes` (round 2). But the
  candidates also carry display bodies (`FILE_WRITE.content`, an edit's
  `structuredPatch` / `oldContent` / `newContent`), which are empty for a
  stubbed event. A diff card or undo preview that shows them fetches the page
  first, as snapshot contents are fetched since Problem 2.
- **Minimap, navigation, sticky step headers, step metadata:** unchanged; they
  read rows and aggregate metadata, which are complete.

### Tuning

The budgets (page 1 MB, initial bodies 2 MB, paging threshold 5 MB, resident 12
MB, light-layer warning 12 MB) and the prefetch margin (2 viewport heights) are
constants in one module. Tune them with the reproduction run on the iPhone PWA:

- `[RunViewPaging]` log lines on both sides: light-layer bytes, stub count, page
  count and sizes at build; per request the pages, bytes and time from request
  to render; stub rows inside the viewport at rest (should clear within one
  round trip); evictions.
- Raise the page budget if stub rows linger in the viewport after a fling and
  the request count is the bottleneck. Lower the resident budget if
  `[PanelMemory]` on the phone still climbs.

### Tests

- Extension (`src/test/**`): stubbing removes exactly the declared fields and
  keeps the ids and estimate inputs; normalize-then-stub yields one stub per
  normalized event; the paged predicate matches `shouldRenderScrollSeekPlaceholder`
  for every always-placeholdered event type; page cutting respects the budget
  and sends oversized bodies alone; a stale `nextSequence` returns a fresh paged
  load; the find request matches the client matcher.
- UI (`src/ui/webview-react/test/**`): rows projected from the stubbed history
  have the same keys, kinds and order as rows projected from the full history
  (the equivalence guarantee); filling every body yields rows equal to the full
  projection; a stub row renders the placeholder at rest and is not measured;
  page arrival swaps only the affected rows and keeps expansion state and the
  scroll anchor; eviction restores stubs and keeps heights; prefetch triggers
  within the margin and is suppressed during seek; jumps preempt prefetch; find
  lands on a match in an unloaded body; export assembles pages in order.

### Landing order

1. Item 2 cache (independent, ships alone).
2. The shared paged predicate, the stub table, normalize-then-stub and page
   cutting behind the `pagedHistory` flag, with the threshold set so no run
   pages yet. Prove the row-equivalence tests above. Measure the light layer on
   the reproduction run.
3. The body store, stub-row placeholders, page fetch, prefetch and eviction.
   Lower the threshold to 5 MB.
4. Find, export and copy on paged runs, then the on-device tuning pass.

## Open acceptance criteria carried over

- The `PARALLEL_STEPS_PLAN` reproduction run no longer triggers the
  unresponsive-extension dialog in the panel or the hosted dashboard. Its files
  now project to 12.97 MB, not the original 54.5 MB, so re-establish a
  reproduction before judging this one.
- The `bug-backlog` run, and the 2026-11-27 reproduction
  `workflow-step-plan-2026-11-26T16-01-37-491` (~86 MB), opened from the iPhone
  PWA no longer drive a reload loop, and the extension-host heap stays well
  below 1 GB.
- If 1A lands: a fast scroll through the whole reproduction run shows every
  prompt, command and text row, exactly as before paging; at normal scroll speed
  no stub row stays in the viewport longer than one page round trip; and the
  scrollbar and minimap cover the whole run from the first paint.

## Progress

Maintained by the orchestrating final step of the
`RUN_VIEW_PAYLOAD_FOLLOWUPS` workflow. Each pass reviews the previous round,
updates this section and queues the next round.

### Done

- **Pass 1 (2026-12-01):** read the code the designs touch, corrected the item 2
  design (redaction generation triggers, identity marking instead of a wrapper
  type, descriptor-derived `importedFrom`), queued round 1.
- **Round 1 (reviewed 2026-12-01, `npm test` green):**
  - Redaction generation and identity marks in `SecretRedactionService`
    (`0dc5284ce`): `getRedactionGeneration()` covers register/unregister,
    `protectValue` and its disposer, `RunSecretRedactor.addResolvedValues`
    (per-redactor version) and the heuristic flag; `markRedacted` /
    `isRedactedAtCurrentGeneration`, and `redactValue` passes a current mark
    through by identity.
  - Item 2 cache (`8dff44305`): `RunHistoryCache`
    (`src/core/orchestration/RunHistoryCache.ts`) with coalescing, 3-entry LRU,
    256 MB budget and `[RunViewCache]` logging, wired into
    `RunViewPublisher.readAddressedRunView` for RUN addresses. Review fix
    (`862be0bac`): the key now also carries the manifest and working-file
    mtimes (see "Cache key" above); before it, a working-file-only change such
    as a worktree notice or stop reason served a stale history.
  - Transport skip (`7dba6250f`): `CtrlYokeHostedServer.serializeTransportMessage`
    splices the cached history JSON into a redacted `RUN_VIEW_LOADED`
    envelope for broadcasts and direct replies; the panel passes the marked
    history through by identity.
  - Item 1 logging (`10b92ede4`): `[HostedPageLifecycle]` startup
    classification in the shim, page-load id in `socket opened`, large inbound
    frames (≥ 1,000,000 chars, `HOSTED_PAGE_LIFECYCLE`) recorded before parse.
  - Item 3 predicate (`207acd7c3`): `isPagedStructuredEventType` and the
    declarative `RUN_VIEW_STUB_FIELDS` table in `src/utils/RunViewPaging.ts`;
    `shouldRenderScrollSeekPlaceholder` calls the predicate.

- **Round 2 (reviewed 2026-12-01, `npm test` green: extension 9800, UI 5349):**
  - Shared attempt normalization (`8b345d02a`): `CliEntryIdentity`,
    `getCliEntryIdentity`, `cliEntryIdentityKey`, `activityIdentityKey` and
    `normalizeStructuredActivityEvents` moved to `src/utils/OutputAttemptIdentity.ts`.
    Re-normalizing is **not** a no-op for streamed bash updates, so the
    `eventsNormalized` slice marker was added (see "Stubs and bodies").
  - Stub, extract and fill (`ee48737a4`): `src/utils/RunViewStub.ts`, typed
    estimate inputs in `RUN_VIEW_STUB_FIELDS`, `RunViewBodyRef` /
    `RunViewStubEstimate` on `CliEvent`, `formatToolParametersText` shared.
  - Paging budgets (`bb3f86fb0`): constants in `RunViewPaging.ts`, effective
    threshold `Infinity`. **The rest of that step did not land:** there is no
    `buildPagedRunHistory`, no `RUN_VIEW_LOADED` contract change, no
    `[RunViewPaging]` log and no measurement script. Requeued as round 3.
  - Stub-row estimates (`5c092daab`): layout stand-ins
    (`runViewStubLayout.ts`) so estimators, diff and tool-call render plans give
    a stub row the full row's height; undo reads `contentBytes` for stubbed
    writes; four stub bugs fixed with tests. The Vitest equivalence suite
    (`runViewStubRows.test.ts`) uses local `stubHistory`/`fillHistory` helpers
    in place of the missing builder.

- **Round 3 (reviewed 2026-12-01, `npm test` green: extension 9814, UI 5349):**
  - Paged history builder (`945b317a3`): `buildPagedRunHistory` /
    `fillPagedRunHistory` in `src/utils/RunViewPagedHistory.ts`,
    `SnapshotFileChange.structuredPatchBody`, Mocha suite
    `RunViewPagedHistory.test.ts`, read-only `scripts/measure-run-view-paging.mjs`.
    `CliEventNormalizer.getEventKey` keys a stub bash command at the preview
    cap by `bodyId` (see the round 4 follow-up below).
  - Paged delivery contract (`0b4698bf3`): `pagedHistory`, `nextSequence`,
    `pageTable`, `initialPages` on `RUN_VIEW_LOADED`; lazy paged form on the
    cache entry with `[RunViewPaging]` logging and an injectable threshold
    (`RunViewPublisher` option `pagingThresholdBytes`, production `Infinity`);
    the Vitest equivalence suite now uses the real builder.
  - **Not landed:** the page request handler (step 3) ran out of tokens without
    changing anything. Requeued as round 4 step 1.
  - Measured light layer 19.2 MB (see "As built (round 3) and measured");
    redesign in "Shrinking the light layer".

- **Round 4 (reviewed 2026-12-01):**
  - Page request handler (`ca3a7d23b`): `LOAD_RUN_VIEW_PAGES` /
    `RUN_VIEW_PAGES_LOADED` in `MESSAGE_TYPES` and `WebviewMessageTypes.ts`,
    routed through `DashboardMessageRouter` to
    `RunViewPublisher.loadRunViewPagesForClient`, which reads the cache with
    `RunHistoryCache.peek` (never builds). Stale or missing entries get a
    requestless paged `RUN_VIEW_LOADED`; a request for an address the client no
    longer views is dropped; pages are marked redacted. Malformed requests are
    logged and get no reply, so the client needs its own request timeout.
  - Bash stub key (`83b233894`): the `bodyId` key did split one long streamed
    command in the un-normalized aggregate (reproduced). Bash events now key on
    `stubCommandHash` / `hashBashCommand` (64-bit FNV-1a,
    `src/utils/BashCommandHash.ts`), for stubs and full events alike.
  - Light layer (`b692ebf2c`): aggregate events by reference
    (`structured.pagedEventRefs`, `expandPagedAggregateEvents`) and empty
    slices dropped. Measured on the 128-step run: light layer **11.29 MB**
    (stubs 6.45, text and other entries 4.46, step outputs 0.39), aggregate ref
    hit rate 93.2% (13,164 refs, 958 literal), 10,725 empty slices dropped.
  - Review fix: the literal-stub pass in the aggregate builder used
    `Array.includes` per stub (quadratic per aggregate); now a `Set`.
  - **Found in review, queued as round 5 step 1:** a page request that misses
    the cache is answered with a full reload. An entry over the 256 MB budget
    is never stored, and the LRU holds 3 entries, so a run over budget, or four
    clients on four paged runs, would answer _every_ page request with another
    full `RUN_VIEW_LOADED` (and the client would ask again for the same pages):
    a reload loop of exactly the kind this work exists to end.

- **Round 5 (reviewed 2026-12-01, `npm test` green: extension 9826, UI 5372):**
  - Page-miss fix (`53b0d87bc`): `loadRunViewPagesForClient` rebuilds an
    evicted entry through `readCachedRunHistory` (coalesced) and serves the
    pages when the watermark matches; `RunHistoryCache` keeps the newest entry
    even over the byte budget. Review fix: restored the handler's doc comment.
    A secret registered after the client's load now gets rebuilt, redacted
    pages; the client's already-received stubs keep whatever they had until
    the next full load (accepted, see Decisions).
  - Client receive path and body store (`4bba69492`):
    `src/ui/webview-react/store/runViewPagesStore.ts` (page table, `pages`,
    `residentBytes`, `pendingRequests`, `markRequested` / `settleRequest` /
    `evictPages`); `RUN_VIEW_LOADED` expands aggregate refs before anything
    reads the history and seeds the store, keeping same-id pages on a reload of
    the same address; `RUN_VIEW_PAGES_LOADED` is one store update.
  - Stub-row rendering (`d09b7ec6e`): unloaded stub rows render
    `OutputScrollSeekPlaceholder` with reason `loading` at their estimate,
    unmeasured, on both paths; `RunViewBodyRowSwapper`
    (`src/ui/webview-react/utils/runViewBodyRows.ts`) swaps filled rows in by
    key through `deriveStructuredEventLayout`, the single derivation
    `buildOutputRows` also uses. A layout-input change (expansion toggles,
    width) refills every resident stub, which is bounded by the 12 MB budget.
  - **Not landed:** step 4 (page fetching, prefetch, eviction) ended without
    changes on Codex. Requeued as round 6, split in two and moved to Claude.
    Without it nothing requests pages, so the production threshold stays
    `Infinity`; lowering it now would leave stub rows on "Loading" forever.

- **Round 6 (reviewed 2026-12-01, `npm test` green: extension 9826, UI 5410):**
  - Page fetcher (`ff9aeb8a8`): pure planner `planPageRequest`
    (`src/ui/webview-react/utils/runViewPageScheduler.ts`), request state
    `RunViewPageFetcher` (`utils/runViewPageFetcher.ts`) and the thin hook
    `useRunViewPageFetcher`, mounted in `OutputSection.tsx`. Order: jump
    target, viewport, then prefetch in the scroll direction within 2 viewport
    heights, or one page past each edge after 250 ms without a scroll. Nothing
    is sent while seeking. One request is in flight, capped at 2× the page
    budget (a larger single page goes alone). A request times out after 15 s,
    is retried once, then given up until the page table changes. A jump
    retires an in-flight prefetch that does not cover its target. New
    constants are in `RunViewPaging.ts`.
  - Eviction (`a981c0182`): pure `planPageEviction`
    (`utils/runViewPageEviction.ts`) and `useRunViewPageEviction`. It evicts
    farthest-first by row distance and protects pages in the virtualizer's
    rendered range plus one page either side in table order, pages with a
    user-expanded row, and every page of an executing step (per step, not per
    attempt). It logs evictions and stub rows still on screen 15 s after the
    last arrival. Measured heights survive stub → filled (row-key cache, test
    added).
  - Review: both steps matched the brief; no code fixes needed. Not covered:
    no test mounts `OutputSection` with a paged run, and the app was not run.
    **Found in review:** page requests on a live run would reload the run on
    every append (see "Live runs and invalidation"), so the production
    threshold stays `Infinity` until that is fixed.

- **Round 7 (reviewed 2026-12-01):**
  - Per-client pins (`c915779c5`): `RunHistoryCache.pin` / `unpin` /
    `peekPinned`; pinned entries survive the LRU and byte budget;
    `deliverRunView` pins on a paged delivery and unpins otherwise; the pin
    drops on a view-address change (`WorkflowInstanceRegistryHost.viewAddressChanged`)
    and on client unregister. `loadRunViewPagesForClient` serves the pinned
    entry when its watermark matches.
  - Live merge into stubs (`d7216ad0a`): an attempt with any live slice is
    normalized as a whole; `dropStubBody` on merge. Tests in
    `runViewLiveMerge.test.ts`. **Found in review:** a stub-into-stub merge
    also drops the body (see "Live runs and invalidation"); queued as round 8
    step 1.
  - On-demand loader (`a1d356677`): `RunViewPageFetcher.demand` on one shared,
    module-level fetcher (`runViewPageLoader.ts`: `loadRunViewPages`,
    `ensureRunViewPages`), demand ahead of prefetch and of seek suppression;
    `runViewBodies.ts` collects and fills stubbed events and snapshot patches.
    Copy all / hovered / transcript and the undo and workflow-change dialogs
    load bodies first and report an error instead of using stubs.
  - Find: **only the matcher moved** (`059598f4f`,
    `src/utils/OutputFindMatcher.ts`). The step found that a structured row's
    find text goes through webview-only views and stopped; the find design is
    revised to candidates confirmed on the client (see "Consumers…").
  - Markdown export: **not landed** (Codex step ended without changes; the
    renderer needs splitting first, now spelled out under "Consumers…").
  - Review: `npm test` green (extension 9828, UI 5436). No code fixes in review.

- **Round 8 (reviewed 2026-12-01):**
  - Stub-into-stub merge (`a7804e3ba`): `CliEventNormalizer.replaceSlot`
    drops the body ref only when the incoming event is full; a stub merged
    into a stub keeps the incoming (later) ref, whose body fills to the
    unpaged content (regression test in `runViewLiveMerge.test.ts`). First
    `OutputSection` mount test with a paged run
    (`OutputSectionPaging.test.tsx`): loading placeholders, a viewport page
    request, rows filled with keys unchanged.
  - Find, extension (`9d188b181`): `FIND_IN_RUN_VIEW` / `FIND_IN_RUN_VIEW_RESULT`,
    `findRunViewBodyCandidates` (`src/utils/RunViewBodyFind.ts`),
    `RunViewPublisher.findInRunViewForClient` sharing `resolvePagedDelivery`
    (current, pinned, rebuilt) with the page handler.
  - Find, client (`d82ecb2a8`): `runViewRemoteFind.ts`,
    `mergeCandidateMatches` (`outputFind.ts`), pending matches confirmed on
    step in `useOutputFind`, `≈` total in `OutputFindBar`.
  - Markdown export (`73ba285ce`): `markdownExport.ts` split into
    header / plan / per-item / finish (synchronous output unchanged);
    `markdownExportPaged.ts` walks chunks capped at
    `RUN_VIEW_PAGE_REQUEST_MAX_BYTES`; `useOutputExport` uses it on a paged run
    (toast plus per-chunk log lines; no in-modal progress).
  - Review fixes (`9ac6dcbfb`): find skips snapshot pages (see "Find"); a
    second export click returns before starting another page walk.
  - **Found in review, queued:** copy after an async page load loses the user
    activation (see "Copy all / copy hovered").
  - `npm test`: UI 5453 and packaging green; extension 9832 passing, 1 failing
    (`subWorkflowHost.integration` "parallel workflow lanes…" 30 s timeout under
    load; passes alone and is unrelated to run-view code).

- **Round 9 (reviewed 2026-12-01, `npm test` green: extension 9833, UI 5462):**
  - Clipboard activation (`3b795bcc3`): `writeClipboardTextDeferred`
    (`utils/clipboard.ts`) starts a `ClipboardItem` write with a promise inside
    the gesture and falls back to `writeText`; `copyBuiltFromOutputs` moved to
    `utils/copyBuiltFromOutputs.ts` and also serves the step menu's Copy
    output / Copy transcript, which read stubbed outputs too. The export's
    Copy uses it on paged runs. Not covered by a test: the export Copy and
    step-menu paths on a paged run.
  - Paging live (`e0cc50897`): `RUN_VIEW_EFFECTIVE_PAGING_THRESHOLD_BYTES` =
    5 MB, CHANGELOG and `docs/guide/output.md`. Measured on a copy of the
    128-step run: paged build 794 ms, first message 13.09 MB (history, page
    table, initial pages), find 43–90 ms (`the` truncated at 5,000
    candidates), so no find cache was built.
- **Round 10, dev-host check (orchestrator, 2026-12-01):** the 128-step run
  copied into `.ctrlyoke-dev-home/projects/big-feature-a9ef5ce341da/.runs/`
  (gitignored; kept for later checks), hosted dashboard through Playwright.
  - First `RUN_VIEW_LOADED` **14.3 MB** on the wire (serialized), down from
    ~95 MB; the run opens at the tail with no loading rows.
  - **Bug, fixed (`84568d2f3`):** at rest the planner walked every page and
    then looped against eviction, re-requesting the same two pages about 13
    times a second, indefinitely. Edge prefetch is now bounded by the margin
    (see "Fetching and prefetch"); regression test in
    `runViewPageScheduler.test.ts`. After the fix: no requests at rest, and a
    jump to mid-run loads one page within ~90 ms and fills the viewport.
  - **Bug, fixed (`84568d2f3`):** the find bar's `n of ≈N` position only
    moved when a page landed, so Enter / Shift+Enter looked stuck. The sync
    effect now also runs on `currentMatch`; test in
    `useOutputFindPaged.test.ts`. After the fix: `ENOENT` steps 1→5→3 one
    match per press, loading candidate pages as it goes.
  - Export → Copy: 36 chunks, ~9 s, 31.8 MB markdown with every body filled.
    Copy All Responses works. Clipboard permission was granted to the test
    browser, so the user-activation path itself is unverified until a real
    Safari test.
  - **Open:** the cold build still spikes the extension host: `[MemoryWatchdog]`
    +1.2 GB (heapUsed 1.33 GB) around the first delivery, `[EventLoopStall]`
    ~1.1 s, `ready` route 1,975 ms. It settles at ~500 MB, and a cache hit
    adds nothing. This misses the "heap well below 1 GB" acceptance
    criterion. Queued as round 11 step 1.
  - Export page loads go through the shared store and evict as they go
    (resident stayed at ≤ 12.5 MB), not through a separate buffer as the
    "Markdown export" bullet says. Accepted, see Decisions.

- **Round 11 (reviewed 2026-12-02, `npm test` green: extension 9841, UI 5464):**
  - Cold-build heap (`fdf5ff516`): the spike was mostly `loadHistory`, not the
    cache's stringify. `TimelineRecorder.readEvents` read the 218 MB
    `events.jsonl` as one string (two-byte, ~436 MB) whose slices the parsed
    events kept alive. It now collects `streamEvents`. `RunHistoryCache`
    measures `bytes` with `jsonByteLength` (`src/utils/JsonByteLength.ts`,
    exact parity with `Buffer.byteLength(JSON.stringify(…))`) and builds the
    full JSON lazily, only for histories at or under the paging threshold.
    Offline: peak 1,211 → 465 MB heapUsed. **Dev host (orchestrator):** peak
    watchdog sample 604 MB (was 1.33 GB), settled 317 MB (was ~500 MB); the
    `ready` route takes 2.4 s and `[EventLoopStall]` is ~1.1 s, both unchanged.
    The "heap well below 1 GB" criterion is met on the extension side.
  - Fixed in review (`183b9ace0`): `jsonByteLength` used `Buffer` on its
    `toJSON` path while its header claims it is webview-safe; now `TextEncoder`.
  - Item 5 (`ff877a7a7`): `dev/research/RUN_VIEW_REDACTION_AT_SOURCE.md`
    recommends keeping the remaining transport walks. No other subtree is
    proven immutable and fully redacted at the current generation, and the
    history and pages, which were the large walk, are already marked. Item 5
    is closed with no behaviour change.
  - Left as is: a paged cache entry keeps both the full redacted history and
    the paged form (~166 MB settled offline). Dropping the full body would
    change what `peek`/`pin`/`entryByHistory` return; not needed for the
    criterion.

- **Round 12 (reviewed 2026-12-02, `npm test` green: extension 9841, UI 5468):**
  - Audit (`fe100ef1c`): `dev/research/RUN_VIEW_PAYLOAD_FOLLOWUPS_AUDIT.md`,
    66 requirements: 45 met, 12 met with accepted deviations, 4 gaps, 5 need a
    device. Gaps: G1 diff cards ignore the paged snapshot patch (confirmed by
    reading in review: `stubSnapshot` in `RunViewPagedHistory.ts` replaces
    each `structuredPatch` with `structuredPatchBody`, and
    `getDisplayStructuredPatch` / `computeOutputDiffStats` in
    `outputRenderUtils.ts` then fall back to nothing; only the undo paths call
    `fillSnapshotPatches`). G2 the ≤ 5 MB target (open question). G3 the
    reproduction run unmeasured (closed below). G4 tests: scroll anchor on
    page arrival (jsdom has no layout; dev-host check) and the copy paths
    (closed below). Smaller: pin drop through `viewAddressChanged` /
    `unregisterClient` tested only via `dropClientPin`; no test for the
    unreadable-manifest fallback in `readCachedRunHistory`; the 2 MB
    initial-body bound's fixture has one tiny page, so it cannot fail.
  - Copy tests (`e2bbf1957`, `markdownExportPaged.test.ts`): export Copy on
    both the ClipboardItem and writeText paths, with the write started inside
    the click, and step-menu Copy Output / Copy Transcript. The step noted
    that the export's Copy calls `writeClipboardTextDeferred` directly rather
    than through `copyBuiltFromOutputs`; same behaviour.
  - G3, measured in review (orchestrator, read-only scratch copy of
    `workflow-step-plan-2026-11-26T16-01-37-491`, `measure-run-view-paging.mjs`):
    full history 95.10 MB, first message **13.80 MB** (light 11.83 MB: stubs
    7.16, text 4.32, step outputs 0.35), 42 pages / 40.78 MB of bodies,
    peak heapUsed 500 MB (`loadHistory`), settled 162 MB. Find 52–95 ms. Same
    shape as the 128-step run; the extension heap criterion holds on both.
  - Spec cleanup in review: the stale 2026-10 header notes are replaced by one
    current-status note; the "Markdown export" bullet now says the shared
    store (round 10 decision); "Shrinking the light layer" now points at the
    open question instead of a non-existent decision.

- **Round 13 (reviewed 2026-12-02, `npm test` green: extension 9845, UI 5492):**
  - G1 (`cdb209531`): `RunViewBodyRowSwapper` also indexes a file-edit row
    under the snapshot page its diff falls back to
    (`getSnapshotFallbackPatchRef` in `runViewBodyRows.ts`), including complete
    events that are not stubs. It fills the patch and rebuilds the diff layout
    once that page is resident, and restores the row on eviction.
    `getUnloadedRunViewBodyPageId` returns that page, so the existing scheduler
    requests it for visible rows through the shared fetcher. No scheduler
    changes were needed. Tests: `runViewSnapshotPatchRows.test.ts`, built from
    the real `buildPagedRunHistory`. Accepted deviation: until the snapshot page
    arrives, the row renders its own empty or malformed patch rather than a
    placeholder.
  - Test gaps (`80d175308`): pin drop through the registry's
    `viewAddressChanged` and the orchestrator's `unregisterClient`, the
    unreadable-manifest fallback, and an initial-body budget test with four
    ~700 KB pages. No production change was needed. Pages are filled from the
    tail and stop at the first one that would exceed 2 MB (a single page over
    the budget is not sent).
  - No code fixes in review.
- **Round 14, dev-host check (orchestrator, 2026-12-02):** run on the copy of
  the 128-step run, through Playwright.
  - G1 in the real app: every `fileEdit` body the history sends carries its own
    `structuredPatch` (filled when the history loads, even for edits recorded
    with only `oldContent`/`newContent`). The fallback therefore never fires on
    this run, and no `s…` page is requested. That is correct: the unpaged
    projection renders the same own patch. The fallback is covered only by the
    Vitest cases.
  - G4a, scroll anchor on page arrival: three jumps (scrollTop 0.6M, 1.1M and
    1.5M px of ~1.93M) each showed 3–6 loading rows. One page request each
    filled them within 280–550 ms. A text row in the viewport moved 17, 4 and
    0 px while `scrollHeight` changed by 2–6k px. The anchor holds.
  - First `RUN_VIEW_LOADED`: 14.33 MB (unchanged since round 10).

- **On-device test (Nathan, 2026-12-02):** the iPhone PWA handled the 128-step
  run correctly and stayed responsive, with no reload loop. The session log
  (`ctrlyoke-1796183425146.log`) shows:
  - One `fresh-navigation` page load with no kill, and a first message of
    11.8 MB light layer plus 2 initial pages.
  - Ten page requests answered in 54–84 ms; the server-side cache served each
    in about 9 ms.
  - Resident bodies peaked at 12.35 MB, under the budget, so nothing was
    evicted.
  - The extension heap settled around 440 MB after a 1.6 s cold build.
  - The VS Code panel on the 19 MB follow-ups run made 2 page requests and
    never evicted. The slow markdown Nathan saw there was the existing
    scroll-seek placeholder, not paging.
- **Complete.** Moved to `dev/implemented/`.

### Next

- Nothing. One issue found in the final log is filed separately:
  `dev/bugs/backlog/snapshot-content-request-scans-timeline.md`. It predates
  paging, but it blocks page requests on the shared route queue.

### Decisions

- Round 1 built the item 3 predicate before item 2 was reviewed because it is
  pure, independent code; nothing in round 1 changed what the client receives.
- The redaction generation covers every change listed under "Redaction
  generation" above, not only `register`/`protectValue` (spec corrected in
  pass 1).
- Pre-redacted histories are marked by object identity (`WeakMap`), not by a
  wrapper type (spec corrected in pass 1).
- No explicit cache clear on workspace change: the cache is per publisher and
  keyed by manifest path (round 1 review).
- Large-inbound size in the shim is measured in UTF-16 characters, not bytes;
  close enough for ASCII JSON and only used for diagnosis.
- Round 2 measures the light layer with an offline script against a **read-only**
  copy of the reproduction run rather than the dev host; the dev-host and
  iPhone pass waits for round 5, when paging is live.
- Bodies are shared between the activity and aggregate copies only when they
  serialize identically, because the activity copy is normalized and the
  aggregate is not (round 2 review).
- Stub rows get their height from layout stand-ins built from the recorded
  shape rather than from stub-aware estimators, so there is one set of
  estimators (round 2).
- Initial bodies are tail event pages only until `LOAD_RUN_VIEW` carries an
  anchor. With 1 MB pages and a 2 MB budget that is one page in practice
  (round 3).
- A stale `LOAD_RUN_VIEW_PAGES` is answered with a requestless
  `RUN_VIEW_LOADED`, because the webview drops a requestful one whose id does
  not match a pending navigation (found by the round 3 handler attempt).
- The aggregate copy is deduplicated by reference to identical activity events
  rather than dropped (round 3 review): it keeps the round trip exact and every
  aggregate consumer working, and it does not depend on item 4's
  "make the aggregate lossless" work.
- Page requests are classified `IP.WORKSPACE_GLOBAL` in
  `INLINE_PROJECTION_MESSAGE_POLICY` (read-only, never binds or switches the
  view), and the hosted socket has no separate allow-list to update (round 4).
- The bash key hash is 64-bit FNV-1a, not collision-free; a collision could
  only merge two different long commands that the normalizer would otherwise
  consider adjacent updates. Accepted (round 4 review; 12,000 330-char
  commands hash in ~18 ms).
- `expandPagedAggregateEvents` indices refer to the activity events _as
  received_. The client must expand before any live event is merged into
  `activityEntries`, and must not expand again after (round 4 review).
- A page request rebuilt after a secret was registered serves redacted bodies,
  but the stubs the client already holds are not re-sent; they were redacted at
  write time and by the transport pass of their own load, so only a secret
  registered after that load can survive in them, until the next full load
  (round 5 review).
- Large client-side steps go to Claude rather than Codex: two of the last
  three Codex attempts at a large step ended without changes (round 5 review).
- The production threshold stays `Infinity` through round 7, not lowered after
  round 6 as planned. Live-run page requests would loop, and find, export and
  copy on a paged run would silently miss bodies (round 6 review). Extended
  through round 8: find and export did not land in round 7 (round 7 review).
- Live-run page requests are served from a per-client pinned build, not by
  making page ids watermark-independent. Normalization can merge a later
  streamed update into an earlier body, so a body range is not stable across
  appends (round 6 review).
- Live-step eviction protection is per executing step rather than per attempt
  (more conservative, simpler); accepted (round 6 review).
- Paged find reports candidate bodies, not exact matches: the client confirms
  each by loading its page. The client's row search text depends on
  webview-only views, so reproducing it on the extension would mean moving
  those views or letting the two drift (round 7 review).
- On-demand loads share the scroll fetcher's single request channel (one
  module-level fetcher), so demand and prefetch obey one in-flight rule
  (round 7 review).
- Paged find searches event bodies only, not snapshot patches, matching what
  the client's find searches (round 8 review).
- The dev-host check is done by the orchestrator, not a queued step: steps
  have neither the Playwright MCP nor a Playwright npm package (round 8
  review).
- Production threshold extended to `Infinity` through round 8; round 9 lowered
  it to 5 MB once the clipboard fix landed.
- Paged export loads its chunks through the shared fetcher and page store
  rather than a private buffer, so eviction keeps resident bodies bounded
  while it runs and demand and prefetch keep one request channel. The
  rendered markdown is the same (round 10 review).
- A diff card's snapshot fallback patch is requested through the scroll
  scheduler (the row reports the snapshot page as unloaded), not by an
  on-demand `loadBodiesFor` when the diff is shown. It reuses the single
  request channel and eviction protection, and requests only rows that need
  the fallback (round 13 review).
- Item 5 closes on the research report alone. Its recommendation is to keep
  the walks, so there is nothing to build (round 11 review).
- **On-device test: passed** (Nathan, 2026-12-02; see Done). Item 4, stub
  compaction and the light-layer second tier stay unbuilt. Nothing shows they
  are needed.
- **First-message size: accepted at ~13–15 MB** (Nathan, 2026-12-02: "15MB
  first load on a workflow that big is fine"). The ≤ 5 MB target is dropped.
  The original question follows for the record.
- **Question (answered above):** the ≤ 5 MB first-message target assumed ~1.5 MB
  of text and 2–3 MB of stubs. It left out ~1 MB of slice envelopes, 0.4 MB of
  step outputs and the second copy. After round 4 the 128-step run measures
  11.29 MB light plus up to 2 MB of initial bodies; the first message measures
  13.09 MB there and 13.80 MB on the ~86 MB reproduction run (round 12 review).
  Is ~13–14 MB acceptable if the iPhone stops reloading on it? The plan assumes
  yes and waits for the on-device test before building stub compaction or the
  second tier (windowing the light layer by attempt). Say so here if you want
  the ≤ 5 MB target held regardless.
