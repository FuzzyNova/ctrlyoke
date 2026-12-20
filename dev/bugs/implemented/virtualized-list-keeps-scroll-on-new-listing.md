# Virtualized lists keep the old scroll position when a new listing mounts

- **Found:** 2026-12-20 by Claude Code during 0.14.0 release prep (`npm update`)
- **Area:** `src/ui/webview-react/components/shared/VirtualizedPagedList.tsx`, `VirtualizedListFoundation.ts` and their consumers
- **Resolution:** fixed in this commit

## Symptom

With `@tanstack/react-virtual` 3.15.4 (`@tanstack/virtual-core` 3.22.2), re-sorting the file
browser after scrolling down leaves the list at the old offset, so the top rows of the new sort
are out of view. `FileBrowserModal.test.tsx` > "shares the persisted sort, requests every
transition, and keeps page order server-owned" fails: after scrolling to row 100 and sorting by
name descending, `file-119.ts` (row 0) is never rendered; only row 89 is.

`package.json` pins `@tanstack/react-virtual` to exactly `3.15.3` until this is fixed, so
`npm update` and Dependabot's grouped PR don't bring 3.15.4 back. Remove the pin (return to a
caret range) in the fixing commit.

## Steps to Reproduce

1. Install `@tanstack/react-virtual@3.15.4`.
2. `npm run test:ui -- test/components/shared/FileBrowserModal.test.tsx`
3. The sort test fails as above. In the dashboard: open the file picker on a folder with more than
   100 files, scroll down, change the sort; the list does not return to the top.

## Root Cause

ctrlyoke never resets scroll itself when a listing changes. The list remounts (the loading state
replaces it) inside the same scroll container, and virtual-core up to 3.22.1 wrote offset 0 to an
already-scrolled element whenever a virtualizer without `initialOffset` mounted. 3.22.2
([TanStack/virtual#1482](https://github.com/TanStack/virtual/pull/1482)) keeps the element's
current position instead, so the implicit reset is gone.

## Suggested Fix

Reset the scroll container to the top when the listing identity changes, in one place:
`VirtualizedListFoundation` (or `VirtualizedPagedList`) could take an explicit `scrollResetKey`
and call `rowVirtualizer.scrollToOffset(0)` when it changes. Do not reuse `layoutResetKey` for this:
`DiffFileHistoryList`, `DiffRefDiffList` and `WorkspaceCommitHistoryPane` include page size,
command version and collapse state in it, and those changes should not jump to the top.
Check every consumer that swaps listings in a shared scroll container: `FileBrowserModal`,
`WorkspaceExplorerPane`, `WorkspaceSearchPane`, `HistorySearchDrawer`, `DiffFileHistoryList`,
`DiffRefDiffList` and `WorkspaceCommitHistoryPane`. Then lift the pin and run `npm run test:ui`.

## Fix

`useVirtualizedListFoundation` takes a `scrollResetKey` (passed through `VirtualizedPagedList`)
and scrolls the container to the top in a layout effect when the key differs from the one that
container last showed. The last key is kept per container in a `WeakMap`, because every consumer
unmounts the list while a new listing loads. Running as a layout effect puts it ahead of
`scrollToIndex` restorations, so an anchor for the new listing still wins.

Every consumer keys on what the list shows rather than on `listingId`. An expired-snapshot recovery
(and a refresh) renews `listingId` while keeping the user's place, so keying on it would have jumped
to the top mid-scroll: directory path, git-ignored filter and sort for the two directory lists, the
client-built query `listingId` for the two search lists, path or ref plus repo for the diff lists,
and repo, branch hint, detached state and current branch for commit history. The pin is lifted to
`^3.15.4`.
