# Run-View Payload Follow-ups

**Status:** Backlog — split out 2026-10-01 when sequencing items 1–4 of
`dev/implemented/RUN_VIEW_PAYLOAD_PAGING_PLAN.md` landed. That document holds
the evidence, the measurements and the full design notes for each item below.
Do not re-derive them here.

> **2026-10-10 audit:** All five items remain open. No run-view work has landed
> since the 1C rollback (`869dd0f19`, `571b160fb`): `RUN_VIEW_LOADED` is still built
> fresh per delivery in `src/core/orchestration/RunViewPublisher.ts`
> (`deliverRunView`), with no serialized-snapshot cache or build coalescing
> (item 2), and structured activity payloads are still shipped (item 3). Recent
> streamed-redaction fixes (`659d3494d`, `f2a6b5d56`) touch output redaction but
> not item 5's "redaction at the source" investigation.

> **2026-10-12:** The hosted dashboard socket now negotiates permessage-deflate
> (level 3), so the sizes below are serialized sizes, not bytes on the wire.
> A run timeline compressed about 4×. Heap use on both ends is unchanged, so
> item 1's phone re-measurement still decides 1A. See
> `DASHBOARD_CONNECT_THROUGHPUT_PLAN.md` for the connect-time measurements.

> Last reviewed against code: 2026-10-26. All five items still open: `deliverRunView`
> (`RunViewPublisher.ts`) still builds `RUN_VIEW_LOADED` per request with no
> serialized-snapshot cache or overlapping-build coalescing. Adjacent fixes since the last
> audit, none of which replace an item: the run-view load watchdog no longer reissues slow
> loads (`45a330a96`), hosted reconnects reload the run view (`ad5da660b`), and multi-message
> replays go out as one `MESSAGE_BATCH` (`be267f781`).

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
   needed. Still open from this item: add the hosted-shim logging that tells an
   iOS page kill apart from a network drop (Problem 4, second paragraph), so the
   fix can be verified from the session log alone.
2. **Problem 4: amortize repeat deliveries.** Settled; see
   [Design: run-history cache](#design-run-history-cache-item-2). Do this
   first: it is cheap and removes the ~1.2 GB extension-host heap spike per
   reconnect. It does **not** fix the phone. The client still receives and
   parses the full payload on every load, so iOS can still kill the page. 1A
   then serves its pages from this cache.
3. **Problem 1A: windowing and paging.** Settled; see
   [Design: paged run view](#design-paged-run-view-item-3-1a). This is the
   actual fix for the phone reload loop. The client only ever holds a bounded
   window of the run, so the payload no longer grows with the run's length.
4. **Proposal 1B, narrower form (optional).** Drop only structured activity
   payloads. Activity entries were about half of the measured payload, so this
   alone would still leave an ~86 MB run near 40 MB, far over 5 MB. It is
   worth doing only as a size reduction alongside 1A. It needs the aggregate to
   be made lossless first (it currently loses fields such as `callerType`),
   then a fresh row-equivalence proof against the production projection. The
   committed Vitest equivalence harness pins the current counterexamples.
5. **Problem 3: redaction at the source.** An investigation, independent of the
   rest.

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
  either hits or rebuilds.
- **Redaction generation:** add a monotonically increasing `generation` to
  `SecretRedactionService`, bumped by `register`/`protectValue` whenever the
  secret set actually changes. Events are already redacted when written
  (`TimelineRecorder.appendEvents`). The transport pass exists for secrets
  registered later, and the generation in the key makes a cached entry built
  before such a secret miss the cache.
- **Coalescing:** keep one in-flight build per address (a `Map<cacheKey,
Promise>`). A request that arrives during a build awaits it instead of
  starting its own `loadHistory`. This replaces nothing in the router's existing
  coalescing, which only merges the same client, connection and `requestId`.
  `publishRunViewToClients` keeps reading once for several targets.
- **Skipping the transport walk:** today both transports redact every message
  again (`CtrlYokeWebviewProvider.postMessage` with `redactValue`;
  `sendToSockets` with `redactHostedTransportMessage` then `JSON.stringify`). For
  an ~86 MB history that walk and the serialization are most of the heap spike.
  Mark the cached history as already redacted at a known generation: a small
  wrapper type the redaction walk recognizes and passes through when its
  generation is current. The hosted path also caches the history's serialized
  JSON once per entry and splices it into the per-client envelope, so
  `ws.send` gets one string without re-stringifying the history per socket. The
  panel posts the object; `webview.postMessage` does its own structured clone,
  which cannot be avoided.
- **Bounds:** a small LRU (start with 3 entries) plus a byte budget measured from
  the serialized length (start with 256 MB). An entry over budget is served but
  not kept. Entries for live runs are replaced as `nextSequence` moves; old
  entries drop out through the LRU. Clear the cache on workspace or state-root
  change.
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

**Goal:** the client never receives or holds the whole run. The first message is
bounded (target ≤ 3 MB for the reproduction run), and the client's resident
history stays under a fixed budget however long the run is.

### Page unit

A **unit** is a group of whole attempts, cut on attempt boundaries in run order.
Rules, in order:

1. Attempts whose time spans overlap always share a unit. The projection merges
   adjacent text and script chunks of the same attempt identity across the
   run-wide time-sorted stream (`outputProjection.ts` ~306–350), so splitting
   overlapping attempts (a parallel group) would change the rows.
2. Pack consecutive groups into a unit until the next group would push it past
   the **unit budget, 1 MB serialized**. With p90 at 0.98 MB this gives about
   one large attempt per unit and many small attempts per unit.
3. A group larger than the budget is a unit on its own. The largest measured
   attempt is 2.84 MB, so no unit splits an attempt.
4. Run-level entries (status, runtime transitions, sub-workflow markers) belong
   to the unit whose time range covers them; entries between units go to the
   later one.

Units are computed on the extension side from the cached history (item 2), and
each unit has a stable ID: the first attempt key plus the cache key's
`nextSequence`. Unit sizes are recorded so the client can budget memory without
parsing them.

### First message (`RUN_VIEW_LOADED`, paged form)

- **Skeleton:** one record per attempt: target key, run/attempt/pass indices,
  status, start/end time, unit ID, row-count and byte estimates for initial
  heights, and whether it has file changes. About 37 KB for the reproduction run.
- **Run metadata that is always present:** `runMetadata`, the
  `promptOutputs`/`finalStepOutputs` step records with each
  `workspaceSnapshot.changedFiles` entry reduced to `path`, `changeType`,
  `afterHash` and `baseSource` (`structuredPatch` omitted), and file-change
  events reduced to type, path and attempt. That totals well under 1 MB.
- **The initial window:** the units around the initial scroll target. That is
  the last unit(s) for the default bottom-pinned open
  (`OUTPUT_SCROLL_TARGET_KINDS.BOTTOM`), or the unit holding a deep-link or
  restored anchor. Fill to the **window budget, 3 MB**.
- **A `pagedHistory: true` flag and the unit table.** Runs under the window
  budget are sent whole as today with the flag false. Small runs keep the
  current path untouched, and every consumer can tell which mode it is in.

Add a `nextSequence` watermark to `RUN_VIEW_LOADED` in both forms so live
messages and page responses can be ordered against it.

### Placeholders and layout

- Each unloaded attempt renders as one placeholder row that carries its
  attempt's target anchor and an estimated height from the skeleton. The
  minimap, navigation (`anchorRowIndexByTarget`) and the scrollbar therefore
  cover the whole run from the first paint.
- When a unit arrives, its placeholder rows are replaced with real rows. Rows
  that resize above the viewport are already handled by the anchor lock in
  `useOutputVirtualization` (~476–581), so no new scroll compensation is needed.
  Measured heights are cached per unit, so a unit loaded later or reloaded
  after eviction keeps its scroll position.
- Expansion state already lives in `useOutputRowsModel` keyed by row identity, so
  it survives eviction and reload of a unit.

### Fetching and prefetch

- **New messages:** `LOAD_RUN_VIEW_UNITS` {address, requestId, unitIds,
  `nextSequence`} → `RUN_VIEW_UNITS_LOADED` {requestId, units[]}. It is served
  from the item 2 cache. A stale `nextSequence` answers with a fresh skeleton
  instead (see invalidation below). It goes through the router queue like
  `LOAD_RUN_VIEW`, and its handler must stay cheap: slicing a cached object, no
  `loadHistory`.
- **Prefetch:** yes, in the background, direction-aware. When the loaded edge in
  the scroll direction is within **2 viewport heights** of the visible range,
  request the next unit in that direction. While idle, also fetch one unit past
  each edge.
- **Priority and limits:** one request in flight per client. A jump (minimap
  click, navigation, find result, deep link) cancels queued prefetch and asks for
  the target unit first, then scrolls when it lands. No fetching while the
  fast-scroll seek placeholder (`useOutputScrollSeek`) is showing; fetch on
  settle instead.
- **Client memory:** keep loaded units under a **resident budget of 12 MB**
  (serialized size from the unit table). When over budget, evict the units
  farthest from the viewport, keeping their measured heights and their
  placeholders. Never evict a unit in or adjacent to the viewport, or one a live
  attempt is writing to.

### Live runs and invalidation

- A live message for an attempt in a loaded unit applies as today. One for an
  attempt with no skeleton record extends the skeleton and creates a new tail
  unit locally. One for an attempt in an unloaded unit updates the skeleton's
  status and estimates only. The unit picks up the change when it is fetched.
- Rewind, undo of a run, definition rollback or anything else that
  rewrites history re-sends the paged `RUN_VIEW_LOADED` (skeleton and window).
  The client keeps loaded units whose IDs still match and drops the rest.
- A hosted reconnect reissues the pending request as today
  (`useRunViewLoadWatchdog`); a reissued unit request after the cache moved on
  gets a fresh skeleton.

### Consumers that assume the whole run is loaded

- **Find (`useOutputFind`/`outputFind.ts`):** add `FIND_IN_RUN_VIEW` {address,
  query, options} → the list of unit IDs that contain a match, computed on the
  extension side over the cached, redacted units with the same matching rules.
  Counts are exact for loaded units and reported as "N+ in M more units" for
  the rest. Stepping into an unloaded unit fetches it and continues in the
  rendered rows. Match rules must be single-sourced: move the pure matcher out
  of `outputFind.ts` into a shared util that both sides can import. Extension
  code never imports `webview-react/utils` today, so the shared module goes
  under `src/utils/`.
- **Markdown export (`useOutputExport` → `markdownExport.ts`):** fetch units one
  at a time into a temporary buffer (not the store), render each unit to
  markdown, append, and discard. Show progress for runs with many units.
  `.ctrlyokerun` export already runs on the extension side and needs no change.
- **Copy all / copy hovered (`useOutputContextMenu`):** these need only the last
  CLI message per target. Fetch that target's last unit if it is not loaded.
- **Minimap (`useOutputMinimapModel`):** builds from rows, so placeholder rows
  with anchors keep it whole; the skeleton's status gives each segment its
  color.
- **Workflow change summary and undo (`useOutputUndoActions`,
  `buildUndoCandidatesForOutputs`):** these read only file-change type and path,
  `workingDirectory`, `isStreaming` and the snapshots/undo records. All of that
  is in the always-present metadata. A diff view that needs a
  `structuredPatch` fetches it on demand, the same way snapshot contents are
  fetched since Problem 2.

### Tuning

The three budgets (unit 1 MB, initial window 3 MB, resident 12 MB) and the
prefetch margin (2 viewport heights) are constants in one module, chosen from
the measurements above. Tune them with the reproduction run on the iPhone PWA
before committing to them:

- `[RunViewPaging]` log lines on both sides: unit count and sizes at skeleton
  build; per request the units, bytes and time from request to render; any
  placeholder rows inside the viewport (should be zero at normal scroll speed);
  evictions.
- Raise the unit budget if fling scrolling shows placeholders and the request
  count is the bottleneck. Lower the resident budget if `[PanelMemory]` on the
  phone still climbs.

### Tests

- Extension (`src/test/**`): unit cutting keeps overlapping attempts together,
  sends oversized attempts alone, and places run-level entries by time; the
  skeleton covers every attempt; a unit request with a stale `nextSequence`
  returns a fresh skeleton; the find request matches the client matcher.
- UI (`src/ui/webview-react/test/**`): rows projected from units concatenated in
  order equal rows projected from the whole history (the equivalence guarantee
  for the cutting rule); placeholder rows keep anchors and minimap segments;
  eviction keeps heights and expansion state; prefetch triggers within the
  margin and is suppressed during seek; jumps preempt prefetch; find across an
  unloaded unit fetches and lands on the match; export assembles units in order.

### Landing order

1. Item 2 cache (independent, ships alone).
2. Unit cutting, skeleton and slimmed metadata behind the `pagedHistory` flag,
   with the threshold set so no run pages yet. Prove row equivalence.
3. Placeholders, unit fetch, prefetch and eviction. Lower the threshold to the
   window budget.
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
- If 1A lands: no placeholders in the viewport at normal scroll speed, and the
  scrollbar and minimap cover the whole run from the first paint.
