# Settings search index test takes minutes on CI and keeps growing

- **Found:** 2026-12-20 by Claude Code, when the first `v0.14.0` release run failed
- **Area:** `src/ui/webview-react/test/components/settings/settingsSearchIndex.test.tsx`
- **Resolution:** fixed in this commit

## Symptom

"settings search index > anchors all settings text and matches the generated index" takes about
11 s alone on a developer Mac, but 196 s on a CI UI shard in the `v0.13.0` release run
(2026-12-17) and 284 s in the first `v0.14.0` release run (2026-12-20). The second run passed its
240 s budget, failed the CI gate, and blocked the release until the budget was raised to 600 s.
The test also makes the UI shards uneven: shard 2, which holds it, ran 16 minutes against shard 1's
2 minutes.

## Steps to Reproduce

1. Look at the `ci / ui (2)` job of any recent `release.yml` or `ci.yml` run, and search its log
   for "anchors all settings text": the duration is printed beside the test name.
2. Compare with `npx vitest run test/components/settings/settingsSearchIndex.test.tsx` locally
   (run in `src/ui/webview-react`).

## Root Cause

`buildIndex()` mounts the whole `GlobalSettingsDrawer` once per settings location (every tab in
`ALL_TABS`, plus one per `DRAWER_TABS` page for the workflow tab) for each of the three
`UI_PLATFORMS`, and walks every text node of each render, all in a single `it`. jsdom rendering
is CPU-bound, and CI's 2-core runner shares the CPU with the shard's other Vitest workers, so the
test runs about 20x slower there than alone. Every settings page or piece of helper text added
makes every one of those renders bigger, so the time keeps climbing (by about 45% in three days of
settings-search work).

## Suggested Fix

- Split the work so no single test carries all of it: for example, one `it` per platform, or per
  location, each collecting its own part of the index, with a final step that assembles the parts
  and compares them with the generated file. Vitest can then spread the parts across workers and
  shards, and a per-test timeout measures one render again.
- Check whether every location really needs all three platforms rendered. Only text that differs
  by platform (shortcut labels) needs more than one, so render the other two only for the
  locations that contain such text.
- Once it is fast, lower the 600 s timeout back to something that still catches a hang, and update
  the comment above it.
