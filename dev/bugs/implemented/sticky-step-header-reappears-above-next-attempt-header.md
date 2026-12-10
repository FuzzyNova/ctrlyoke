# The sticky step header comes back right above the next attempt's header

- **Found:** 2026-12-09 by bug-hunt final step (pass 13)
- **Area:** `src/ui/webview-react/utils/outputViewportSteps.ts`
- **Resolution:** fixed in this commit

## Symptom

f9e47af33 hides the sticky copy of a step's header while that step's next
attempt header is on screen, so "Step N" isn't shown twice. Scrolling further
down, the sticky copy disappears, then reappears for the last stretch before
the next attempt's real header reaches the top, sitting directly above it. That
shows the step header twice, which is what the commit set out to prevent.

## Steps to Reproduce

Using the existing fixture in `src/ui/webview-react/test/utils/outputViewportSteps.test.ts`
(100px rows, 60px sticky header, 300px viewport) with a step that has two
attempts, sweep `viewportTop` from 101 to 401 and record `sticky`:

- 101: sticky header row 1, offset 0
- 117: `null` (hidden, correct)
- 341: sticky header row 1, offset -1 (reappears)
- 401: `null`

Executed as a scratch Vitest sweep.

## Root Cause

The early return at `outputViewportSteps.ts:316-322` hides the sticky copy only
while `pushOffsetPx === 0`. Once the next attempt's header comes within
`stickyHeightPx` of the top, `pushOffsetPx` goes negative, the condition fails
and the earlier attempt's copy is returned again. The code comment says the copy
"is still sliding out", but it was already hidden one frame earlier, so it
slides back in instead.

## Suggested Fix

Drop `&& pushOffsetPx === 0` so the copy stays hidden whenever the next
attempt's header is meaningfully in view. The existing "pushes the stuck header
out" case (`resolveAt(360)`, expecting -20) then only applies when the viewport
is shorter than `stickyHeightPx + MIN_IN_VIEW_STEP_PX`, so that test needs a
shorter viewport. Add a sweep test asserting the copy never comes back once it
has been hidden for the same next header.
