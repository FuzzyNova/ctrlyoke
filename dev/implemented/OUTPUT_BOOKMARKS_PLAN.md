# Output Bookmarks Plan

**Status:** Complete (2027-01-01). Design agreed with Nathan. See
[Progress](#progress).

## Goal

Mark an event in the Output pane and get back to it with one click, however
long the conversation has grown since.

The case that prompted it: an AI step lists several commands or follow-up steps
to run by hand. Working through the first one takes many messages, and the list
scrolls further and further away. Step pills answer "where did step N start?".
Nothing answers "where was that list?".

## Decisions

- **Bookmarks, not tags.** Each has an optional name and color. There is no
  grouping and no reusable tag vocabulary.
- **Whole events only.** A bookmark on a long response lands at its top.
- **No "done" state.** A finished bookmark is removed.
- **Bookmarks belong to one run.** A project-wide list comes later.
- **Full outline on the bookmarked event**, not a single side bar. The left edge
  already carries the step identity color.
- **Export includes bookmarks**, with an option to leave them out.
- **The word is "bookmark".** "Pin" already means the sticky step header and the
  run banner.

## Using it

- **Create:** right-click an event, then **Bookmark**. It saves at once, with no
  dialog, in the default color and named from the event's first line of text,
  without Markdown marks.
- **Edit:** on a bookmarked event the menu item becomes a **Bookmark** submenu
  with **Rename**, **Color**, and **Remove**. The minimap flag's popup offers
  the same actions behind a **…** button.
- **Return:** click the flag in the minimap. Hovering it shows the name. A flag
  standing for several bookmarks opens a list instead, with a go-to button each.

Only events with a durable identity can be bookmarked: responses, thinking,
commands, and tool calls (including file operations, web searches, and questions
from the AI) that came from a recorded timeline event. On any other
row the item is disabled and its tooltip says why. That covers:

- live status messages, which use a webview-local sequence (`liveSequence`);
- text that is still streaming and not yet in the timeline. A batch that has been
  written has its sequence and can be bookmarked while the step still runs: its
  text only grows at the end;
- a response from a harness that does not stream, until the run is loaded again:
  its live copy carries no timeline sequence;
- an attempt's own rows (step header, prompt, command line, verdict, stats),
  which are not timeline events of their own;
- a child run's rows shown inside its parent, which belong to the child's
  timeline. Open the child run to bookmark them.

## Outline in the pane

- A 2px outline in the bookmark color on all four sides, with a small bookmark
  codicon (10px, so it clears a button in the row's corner) in the top right
  corner. On a response taller than the pane, the two
  sides stay visible while the top and bottom are off screen.
- Draw it as an absolutely positioned, `pointer-events-none` overlay inside the
  row. It must not change the row's box: row heights are estimated before they
  are measured, and a real border would make every estimate wrong.
- The overlay has no z-index: the pinned step header must stay on top of it.
- Use a border on the overlay, not an inset `box-shadow`, which bleeds hairlines
  on fractional pixels (see `outputRowEstimates` in
  `webview-react.instructions.md`).
- The step identity bar paints at x = 1–3px (`getStepIdentityBarStyle`). Start
  the outline's left side just inside it so both colors stay readable.
- **Find on a bookmarked event shows both outlines, nested.** The active find
  match keeps its `ring-1 ring-focus-border` at the row's outer edge, and the
  bookmark outline sits inside it on all four sides with at least a 1px gap. The
  bookmark is always drawn at that inset, so nothing moves when find reaches the
  event or leaves it. Do not blend the colors or change the bookmark's thickness:
  a blend matches neither meaning, and disappears when the two colors are close.
- Virtualized and non-virtualized rows, scroll-seek placeholders, and the sticky
  header copy all need checking. A placeholder should keep the outline so a
  bookmark is visible while scrolling fast.

## Flag in the minimap

- **A separate layer from step pills.** `groupOutputMinimapMarkers` merges
  anything within 6px, so a bookmark passed through it with the steps would
  vanish into them on a 100-step run.
- About 8px tall, extending 6px left of the rail (inside the rows' right
  padding, so it never covers text), drawn above the pills and the viewport
  thumb.
- Flags too close to tell apart merge into one with a list popup. Reuse the
  grouping function with its sizes passed in, and extract the popup shell from
  `OutputMinimapMarker` instead of copying it.
- Position comes from `rowLayout.rowStartsByKey`, like diff blocks. When a filter
  folds the event into a `FILTERED_RUN` stub or its step is hidden, the flag sits
  at the stub or placeholder and is dimmed.
- `resolveRowBookmarks` sees only built rows, so hidden events are found in two
  more steps. A stub keeps the rows it folded in `hiddenRows`: resolve against
  those and place the flag at the stub. A hidden step or attempt has no event rows
  at all: find the message in `allMessages` whose durable sequence is the
  anchor's, and place the flag at that step's anchor row. A bookmark found in
  neither is unresolved and gets no flag.
- Clicking reveals the event first if it is hidden (`findOutputReveal`, and the
  stub expansion that history search uses in `OutputSection`), then scrolls with
  `scrollToRowIndex`. The event lands below a pinned run banner and step header.
- Flags are focusable buttons labeled `Go to bookmark: <name>`, or
  `N bookmarks: <names>` for a group.
- The popup's actions open the same menu entries as the pane's **Bookmark**
  submenu, built by one shared function.

## Colors

Five theme-based swatches, stored as ids (`orange`, `purple`, ...) and never as
hex, so they follow the theme. Default to orange: pills already use blue, green,
and yellow for change states. The ids are constants in `DashboardConstants.ts`.

## Identity

`OutputRenderRow.key` must not be saved. It starts with the step's position
(`queue:3:...`), so inserting or reordering steps can point it at another event.
Save this instead:

| Field        | Purpose                                                         |
| ------------ | --------------------------------------------------------------- |
| `sequence`   | The timeline event's `sequence`, unique within the run          |
| `eventIndex` | Position among the events that timeline batch contributes       |
| `eventType`  | Check: must match the event found                               |
| `snippet`    | Check, and a way to find the event again if the index has moved |

A row's `sequence` alone does not say whether it is durable. The webview store
fills in a local number when a live message has none (`liveSequence`,
`unusedActivitySequence`, `overlayLiveHistoryEntries`), and that number can equal
a real timeline sequence. So entries with a local number are marked as such, the
mark follows them into the row, and only a row without it gets an anchor. Once
the durable copy of an entry arrives, it replaces the mark.

Structured event rows already carry `sequence` and `eventIndex`. Plain response
rows carry neither today. They need the sequence of the message's first chunk,
with `eventIndex` 0 and `eventType` `text`.

One batch can hold several events, and normalization merges the halves of a tool
call, so `eventIndex` alone can shift. Resolve in this order: sequence, then
index, then type and snippet. If the index fails the check, look for the snippet
within the same sequence. If that fails too, the bookmark is unresolved: keep it
in the file and draw no flag. Never guess.

`eventIndex` is the index after normalization, as the row has it
(`originalIndex`). A block merged across batches belongs to its first batch.

Compare snippets by prefix, in either direction: a block bookmarked while it was
growing has a shorter snippet than the finished one. An event with no text has
no snippet, and then sequence, index, and type decide.

A paged run delivers every event up front but leaves out the heavy bodies of tool
events (`RUN_VIEW_STUB_FIELDS`). Take a tool event's snippet only from fields its
stub keeps (command, path, tool name), so it reads the same with and without the
body.

**Verify first:** a row's sequence is the same while live, after a reload, and in
a paged history view. Write this test before building any UI, because everything
else depends on it.

## Storage

`bookmarks.json` in the run's directory, next to `live-usage.json`. A child run
keeps its own in its own directory.

```json
{
  "schemaVersion": 1,
  "bookmarks": [
    {
      "id": "…",
      "anchor": {
        "sequence": 412,
        "eventIndex": 0,
        "eventType": "text",
        "snippet": "Run these as sudo"
      },
      "name": "Run these as sudo",
      "color": "orange",
      "createdAt": 1798675200000
    }
  ]
}
```

- Not in `events.jsonl`: that file records what the run did, and a bookmark is
  the user's note about it. A separate file also avoids competing with the
  process that is executing the run.
- New `PERSISTED_STORES` entry at version 1, with its `FormatMigrations` entry. A
  newer file is read-only.
- Writes use `withFileLock` and `writeFileAtomic`, as add/update/remove
  operations on the current file, so a VS Code panel and a browser tab cannot
  overwrite each other's bookmarks.
- A run holds at most 500 bookmarks. Adding another fails with a message.
- Names and snippets are copied from output, so pass them through the same secret
  redaction as timeline events.
- The extension owns the file. The dashboard gets bookmarks with the run view and
  sends add, update, and remove messages. Every client of that host viewing the
  run gets the updated list; another process's clients see it on their next load.
  Each new message needs its entry in `INLINE_PROJECTION_MESSAGE_POLICY`, and must
  be served in a child run's view for the run it shows
  (`CHILD_RUN_VIEW_SCOPED_TYPES`).
- Bookmarks travel beside `history` in `RUN_VIEW_LOADED`, never inside it: the
  history is cached by timeline state, which a bookmark does not change.
- A bookmark can be added while the run is executing, including when another
  process owns it.
- Re-running a workflow starts with no bookmarks. Continuing the same run keeps
  them.

## Export and import

Copying the file is most of the work, plus one translation on import.

**Export**

- Write `bookmarks.json` into the bundle through the existing `transform.apply`,
  so names and snippets get the same redaction and path rewriting as the rest.
  Do the same for each child run.
- Export dialog: an **Include bookmarks** toggle, on by default, shown only when
  the run or one of its children has bookmarks.
- CLI: on by default, with `--no-bookmarks`, matching `--no-changes`.
- Add it to `RUN_BUNDLE_FILES` as an optional file. No bundle version bump: older
  bundles lack it. An older importer ignores it: it reads only the
  files it knows by name.

**Import**

Exported events keep their original `sequence`, but `RunBundleImporter` strips it
and `TimelineRecorder.appendEvents` assigns new ones. Export also drops snapshot
events by default and collapses streamed chunks, so the numbers do shift.
Copying the file unchanged would leave bookmarks on the wrong events.

- Export can also drop or merge the chunk a plain-text bookmark names:
  `writeEvents` joins adjacent chunks under the first one's sequence, and
  `findSupersededChunkSequences` drops chunks that a final result replaces. The
  exporter therefore rewrites such an anchor to the event that stands in for it
  (the first joined chunk, or the final result). Structured event batches are
  always kept.
- While importing, record old sequence → new sequence for the bookmarked events,
  rewrite each anchor, and write the file before the run is published. Do the
  same in `RunBundleChildImporter`.
- Redaction can change the event text and the snippet. Both go through the same
  transform, but a snippet cut in the middle of a secret may not match, so cut it
  after redacting.
- Validate the file like any other untrusted bundle content: size limit, entry
  limit, known color ids, name length.
- A bookmark whose event is missing, or a malformed file, produces an import
  warning. It never fails the import.

## Build order

1. Anchor type, create and resolve helpers, and the live/reload/paged identity
   test.
2. Store, messages, and dashboard state.
3. Context menu and outline.
4. Minimap flags, popup, and reveal on click.
5. Export and import, including child runs, the dialog, and the CLI flag.
6. Docs (Output pane, run export, CLI reference) and a changelog entry.

## Testing

- **Anchors:** resolve after a step is inserted or moved, after a tool call
  completes, and in a paged view. Two identical messages stay distinct. An
  unresolvable anchor draws nothing.
- **Store:** concurrent adds from two clients both survive, and a newer schema is
  never written.
- **Rows:** the outline adds no height, and shows with the step identity color on
  and off.
- **Minimap:** a bookmark among 100 steps keeps its own flag. Close flags group.
  Clicking a bookmark in a hidden step or a filtered run reveals it.
- **Export and import:** a round trip with snapshots dropped and chunks collapsed
  lands on the same events, for the run and a child. The option leaves the file
  out. Secrets in a name are redacted.

## Later

- **Project-wide bookmarks list:** every bookmark in the project, grouped by run,
  opening the run at the event. It can reuse history search's navigation. This is
  why each run's file must be readable without loading its timeline, and why the
  name is stored instead of derived.
- A bookmarks list for the current run in the output toolbar.
- Next and previous bookmark shortcuts.
- Bookmarking selected text within an event.

## Progress

### Done

**Round 1: identity and storage.** Nothing is visible to users yet.

- Anchors, the local-sequence mark, and the live/reload/paged identity test
  (022fe1680). Sequences were stable in all three views.
- `bookmarks.json`: reader, locked store, redaction, run-files docs (488121d03).
- Messages, access policy, and delivery to every viewer on the host (951e05c96).
- Dashboard state: `outputBookmarks` in `workflowStore`,
  `useOutputBookmarkActions`, `useResolvedOutputBookmarks` (f91c695db).
- Review fixes (09be1df03): the dashboard bundle did not build, because the
  anchor helper imported a module that uses `fs`; a replayed or restarted run lost
  its bookmarks; an add during a run switch could name the wrong run; the
  500-bookmark limit failed silently.

**Round 2: pane, minimap, and run bundles.**

- **Bookmark** menu, rename dialog, colors (705baf337).
- Outline on rows and placeholders (178c26f52).
- Minimap flags, popup, and going to hidden events (817a1354a).
- `bookmarks.json` in run bundles, for a run and its child runs, with
  `includeBookmarks` on the exporter (48620cbe6).
- Review fixes (0d2f90797): the outline painted over the pinned step header, its
  icon covered **Show full command**, and default names showed Markdown marks.
- Checked in a browser on a real run: create, recolor, rename, find, a phone-width
  pane, and going to a visible event, one in a filtered group, and one in a hidden
  step. A CLI export and import put every bookmark back on its event.

**Round 3: export options and docs.**

- **Include bookmarks** in the export dialog and `--no-bookmarks` (e2cfc1d03).
- Output pane, run export, and CLI pages, and the changelog entry (fa8233ac5).
- Review fix (d8e485b50): the export preview had its own copy of the child run
  walk; it now uses `listChildRunDirs`.
- Final check: every section compared with the code, and a full `npm test` pass.
  In a browser, the toggle shows only for a run with bookmarks, starts on, and
  decides whether the exported bundle has `bookmarks.json`. The importer in
  v0.15.1 reads files by name, so it ignores that one.

### Next

Nothing. Ideas that were never part of this plan are under [Later](#later).

### Decisions

- A batch already in the timeline can be bookmarked while its step is running.
  Only text with no timeline sequence yet is refused.
- A tool call's default name is its command, path, or tool name. An event with no
  text at all is named after its type.
- Bookmark changes are pushed to clients of the same host only. Nothing watches
  the file for changes made by another process.
- The five colors are orange, purple, red, cyan, and magenta. Questions the AI asks
  count as tool calls and can be bookmarked; orphan tool results, steer messages,
  terminal output, and compaction markers cannot.
- Bookmark changes name the run whose list is loaded, not the displayed address,
  which moves before the new run's rows arrive.
- Known gap, left alone: a live entry with a local number can merge with a later
  recorded batch of the same attempt that has the same number, and then counts as
  recorded. A bookmark on it would normally just not resolve after a reload.
- A hidden step has no rows to check a snippet against, so its flag goes by the
  sequence alone. A stale bookmark there can get a dimmed flag whose click shows
  the step and stops.
- Clicking a lone flag goes to the event and keeps its popup open, so touch users
  can reach the actions.
- No open questions for Nathan.
