# Output Bookmarks Plan

**Status:** Not started (2026-12-31). Design agreed with Nathan.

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
  dialog, in the default color and named from the event's first line of text.
- **Edit:** on a bookmarked event the menu item becomes a **Bookmark** submenu
  with **Rename**, **Color**, and **Remove**. The minimap flag's popup offers
  the same actions.
- **Return:** click the flag in the minimap. Hovering it shows the name.

Only events with a durable identity can be bookmarked: responses, thinking,
tool calls, and commands that came from a recorded timeline event. On any other
row the item is disabled and its tooltip says why. That covers:

- live status messages, which use a webview-local sequence (`liveSequence`);
- text that is still streaming, which the final response replaces;
- a child run's rows shown inside its parent, which belong to the child's
  timeline. Open the child run to bookmark them.

## Outline in the pane

- A 2px outline in the bookmark color on all four sides, with a small bookmark
  codicon in the top right corner. On a response taller than the pane, the two
  sides stay visible while the top and bottom are off screen.
- Draw it as an absolutely positioned, `pointer-events-none` overlay inside the
  row. It must not change the row's box: row heights are estimated before they
  are measured, and a real border would make every estimate wrong.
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
- About 8px tall, extending 6–8px left of the rail, drawn above the pills and
  the viewport thumb. Check that it does not cover text at narrow pane widths.
- Flags too close to tell apart merge into one with a list popup. Reuse the
  grouping function with its sizes passed in, and extract the popup shell from
  `OutputMinimapMarker` instead of copying it.
- Position comes from `rowLayout.rowStartsByKey`, like diff blocks. When a filter
  folds the event into a `FILTERED_RUN` stub or its step is hidden, the flag sits
  at the stub or placeholder and is dimmed.
- Clicking reveals the event first if it is hidden (`findOutputReveal`, and the
  stub expansion that history search uses in `OutputSection`), then scrolls with
  `scrollToRowIndex`.
- Flags are focusable buttons labeled `Go to bookmark: <name>`.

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

One batch can hold several events, and normalization merges the halves of a tool
call, so `eventIndex` alone can shift. Resolve in this order: sequence, then
index, then type and snippet. If the index fails the check, look for the snippet
within the same sequence. If that fails too, the bookmark is unresolved: keep it
in the file and draw no flag. Never guess.

A paged run loads event bodies on demand, so the snippet can only be checked once
the body is there. Until then sequence, index, and type are enough.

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
- Names and snippets are copied from output, so pass them through the same secret
  redaction as timeline events.
- The extension owns the file. The dashboard gets bookmarks with the run view and
  sends add, update, and remove messages. Every client viewing the run gets the
  updated list. Each new message needs its hosted-server policy entry.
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
  bundles lack it. Confirm that an older importer ignores it.

**Import**

Exported events keep their original `sequence`, but `RunBundleImporter` strips it
and `TimelineRecorder.appendEvents` assigns new ones. Export also drops snapshot
events by default and collapses streamed chunks, so the numbers do shift.
Copying the file unchanged would leave bookmarks on the wrong events.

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
