# Snapshot content requests scan the whole run timeline and stall the route queue

- **Found:** 2026-12-02 by the run-view payload follow-ups review (session log `ctrlyoke-1796183425146.log`)
- **Area:** `src/core/orchestration/RunMetadataScanner.ts`, `src/core/orchestration/OutputHistoryManager.ts`, `src/ui/DashboardMessageRouter.ts`
- **Resolution:** fixed in this commit. `OutputHistoryManager` now makes one `RunMetadataScanner.scanLatestWorkspaceSnapshots` pass per run (keyed by the `events.jsonl` size/mtime stamp), caches every target's snapshot from it, and answers a target the pass did not find without rescanning. `REQUEST_WORKSPACE_SNAPSHOT_CONTENT` also joined `OFF_QUEUE_MESSAGE_TYPES`, so the first scan no longer holds other clients' messages, and `saveSnapshotForTarget` now dedupes against this process's cache and per-run target record instead of streaming the timeline once per step.

## Symptom

On a large run, opening a step's diffs from history takes about 1 s per step.
For that second, every other dashboard message from every client waits,
including run-view page requests. The session log shows bursts like this one:

```
[RouteTiming] slow route type=requestWorkspaceSnapshotContent client=browser:… waitMs=0 runMs=1021
[RouteTiming] slow route type=requestWorkspaceSnapshotContent client=browser:… waitMs=1020 runMs=0
… (15–20 more with waitMs ≈ 1000, runMs ≈ 0)
```

That log has 42 such lines. `[MemoryWatchdog]` shows the extension heap
swinging by 260–350 MB (for example 440 → 790 MB) between samples taken while
they run.

## Steps to Reproduce

1. Open a large run (the 128-step `inline-workflow-definitions-plan-…` run,
   whose `events.jsonl` is about 218 MB) in the panel or the hosted dashboard.
2. Expand a diff on a step whose snapshot has not been opened yet.
3. Observe the `[RouteTiming]` burst in the session log and a ~1 s delay before
   the diff, or any other message, is handled.

## Root Cause

The webview's `hydrateSnapshot` sends one `REQUEST_WORKSPACE_SNAPSHOT_CONTENT`
per changed file. Each one goes through `WorkflowOrchestrator.getWorkspaceSnapshotFileContent`
into `OutputHistoryManager.getSnapshotFileContent`. On a cache miss for
`(run, target)`, that calls `RunMetadataScanner.findLatestWorkspaceSnapshot`,
which streams and parses **every** event in `events.jsonl` to find that one
step's latest snapshot. Concurrent requests for the same target share one
scan (`snapshotLoads`), but:

- every new step pays its own full scan, and
- the handler awaits inside `DashboardMessageRouter`'s serialized `routeQueue`.
  The first request's ~1 s scan therefore blocks all later messages. The other
  per-file requests for the same step then finish instantly but report
  `waitMs ≈ 1000`.

Parsing the whole timeline per scan is also what causes the heap swings.

## Suggested Fix

- Build every target's latest snapshot in **one** pass per run, keyed by the
  manifest stamp the run-history cache already uses, and cache that map. The
  run-history cache itself is another option: the history it builds already
  carries each step's `workspaceSnapshot`. Check first whether those snapshots
  still have `beforeContent`, since the publisher strips it for transport. `RunMetadataScanner.scanQueueStatusMetadata`
  already does a queue-only version of this pass, so extend it to final-step
  targets rather than adding a second scanner.
- Or record each snapshot event's byte offset when the timeline is first read,
  and seek straight to it.
- Separately, consider answering snapshot-content requests outside the
  serialized route queue. They are read-only, like `LOAD_RUN_VIEW_PAGES`.
- Add a Mocha test that N requests across M steps of one run stream the
  timeline at most once.
