# Antigravity Step-Database Diffs Plan

**Status:** Implemented 2026-12-02 (`AntigravityStepDatabase`,
`AntigravityFileEditPayload`, wired through `AntigravityLogParser.readFileEditPatch`).
See "Implementation notes" at the end for what the agy 1.5.22 probes changed.
**Priority:** P2. Antigravity edits rendered only as a
`Target`→`Replacement` fragment diff with no line numbers, and per-edit Undo was
unavailable for them. This restores real diffs and per-edit Undo for agy 1.5+.

## Why this exists

agy 1.5 replaced `replace_file_content` (whose result carried a
`[diff_block_start]…[diff_block_end]` unified diff) with `edit_file`. Its
transcript result is now only:

```
Made 1 replacement in /abs/path starting at line 12 (+1/-1 lines).
```

`AntigravityToolEventBuilder.buildCodeAction` therefore builds `FILE_EDIT`
events from the call's `Target`/`Replacement` arguments alone. That diff has no
line numbers or context. Also, `edit_file` replaces _every_ occurrence of
`Target`, so one event can stand for several changes. Without a
`structuredPatch`, `buildUndoDialogInputForSpecificEvent`
(`src/ui/webview-react/utils/promptUndo.ts`) cannot reverse-patch the edit, so
the per-edit Undo is unavailable (whole-prompt snapshot undo still works).
`write_file` with `Append: true` is shown as an edit that adds `Content` with no
position at all.

The diff we need is stored on disk; it is just not in the transcript.

## Findings (agy 1.5.20, macOS, 2026-11-30)

Probed headless and through node-pty in interactive mode with
`gemini-3.8-flash-low` and `claude-sonnet-5-5-low`. The decoder used is a
schema-less protobuf dump (`protoc --decode_raw` equivalent).

### Where nothing useful is

- **`--help`**: no verbose/debug/diff flag. `--verbose` and `--debug` are
  rejected (`flags provided but not defined`).
- **`-v=N` / `--logtostderr`**: accepted (glog), but `-v=3` only adds config
  dumps and `fs_logging_decorator` `Stat`/`ReadFile` lines with paths. In a
  19k-line log, neither the edit arguments nor the result content appeared.
- **Go log (`log/cli-*.log`, `cli.log`)**: only the user prompt text.
- **stream-json stdout**: `step_update` events for `edit_file`/`write_file`
  carry `tool_info.parameters` with **only `Path`**, no content or diff. The
  `init` event's `tools` list still advertises the old names (`view_file`,
  `replace_file_content`, `write_to_file`), not the ones the model calls.
- **`brain/<id>/.system_generated/steps/<n>/output.txt`**: the same text result
  as the transcript.
- **`annotations/`, `cache/`, `history.jsonl`, `implicit/`**: titles, metadata,
  prompt text.

### Where the diff is: the per-conversation SQLite database

`~/.gemini/antigravity-cli/conversations/<conversationId>.db` (WAL mode). Table:

```sql
CREATE TABLE `steps` (`idx` integer, `step_type` integer, `status` integer,
  `has_subtrajectory` numeric, `metadata` blob, `error_details` blob,
  `permissions` blob, `task_details` blob, `render_info` blob,
  `step_payload` blob, `step_format` integer, PRIMARY KEY (`idx`));
```

- **`idx` equals the transcript entry's `step_index`.** This is the join key;
  no call-ID matching is needed.
- `status` 3 = done; 8 = generating (planner); 1 seen transiently; 7 = error.
- Subagent conversations have their own `<childId>.db` (seen for
  `invoke_subagent` children).

`step_payload` is protobuf. For file tools, field **140** holds the call
arguments (repeated `{1: name, 2: value-as-string}`) and a result message
(field 2) whose field 6 is a `google.protobuf.Any`:

```
140 {
  1 { 1: "Path"        2: "/abs/f.txt" }      // args (values stringified: "true", "15")
  1 { 1: "Target"      2: "line 12" }
  1 { 1: "Replacement" 2: "line twelve" }
  2 {
    1: "Created At: …\nCompleted At: …\nMade 1 replacement in …"   // same text as transcript
    6 {
      1: "type.googleapis.com/exa.cortex.core.tools.FileEdit"
      2 {                       // FileEdit
        1: 3                    // kind: 1 = create, 2 = overwrite/append, 3 = edit_file
        2: "/abs/f.txt"         // path
        3 {                     // diff
          2: 41                 // number of line entries
          3 {                   // repeated line entries, whole file, in order
            3 { 1: "line 11"     2: 3 }   // 3 = unchanged
            3 { 1: "line 12"     2: 2 }   // 2 = removed
            3 { 1: "line twelve" 2: 1 }   // 1 = added
            …
            3 { 2: 3 }                    // empty text: the file ends with "\n"
          }
        }
        4 { 1: 1  2: 1 }        // 1 = lines added, 2 = lines removed (omitted when 0)
      }
    }
    7: "file:///…/brain/<id>/.system_generated/steps/<n>/output.txt"
  }
}
```

Reads carry `type.googleapis.com/exa.cortex.core.tools.ReadFile` with
`{1: totalLines, 2: totalBytes, 3: path, 4: startLine, 5: endLine, 6: bytesReturned}`.
That is a structured alternative to parsing `Showing lines X-Y of N`, but the
text form already works, so it is out of scope here.

Confirmed properties:

- **The diff is always the whole file.** A one-line edit to a 20,000-line file
  stored all 20,001 entries (a 430 KB payload). It is never windowed.
- **It is per step.** In two consecutive edits, the second diff shows the first
  edit's line as unchanged. Each diff is relative to the file just before that
  step.
- **All file-writing operations have one:** `edit_file` (kind 3, including
  multi-occurrence replacements), `write_file` create (kind 1, every line
  added), `Overwrite: true` (kind 2, old lines removed, new added),
  `Append: true` (kind 2, existing lines unchanged, appended lines added).
- **A failed edit** (`status: "ERROR"`) has no `FileEdit`. Its result message
  holds only the error, so the transcript-only path stays correct there.
- **Timing is safe.** A watcher polling both sources every 20 ms always saw a
  step's `FileEdit` row in the same poll as its transcript line, or one poll
  earlier (e.g. DB 5941 ms, transcript 5962 ms). Reading the DB when the
  transcript line is processed therefore finds it.
- **Concurrent reads work.** `node:sqlite` `DatabaseSync(path, { readOnly: true })`
  read the WAL-mode file without errors while agy was writing it.
- **`node:sqlite` loads in VS Code's extension host** (checked against the
  installed VS Code's Electron 43 / Node 24.22 runtime). `package.json` allows Node `>=22.12.0` for the CLI.
  `node:sqlite` needs `--experimental-sqlite` before Node 22.13, so it must be
  loaded lazily and optionally.

## Design

All of this is provider-local to `src/core/harness/antigravity/`.

1. **`AntigravityStepDatabase`** (new file). Opens
   `conversations/<sessionId>.db` read-only, then reads one row:
   `select step_payload from steps where idx = ?`, closing it straight after.
   Require `node:sqlite` lazily inside a try/catch; if it is unavailable, or the
   file or row is missing, return `undefined`. Never throw into the parser.
   Suppress or avoid the `ExperimentalWarning` so it does not land on the CLI's
   stderr; check what Node 22/24 print.
2. **`AntigravityFileEditPayload`** (new file). A minimal protobuf reader
   (varint + length-delimited only) that walks exactly the known path
   `140 → 2 → 6` and checks the `Any` type URL is
   `type.googleapis.com/exa.cortex.core.tools.FileEdit`. It returns
   `{ kind, path, lines: { text, op }[] }`, or `undefined` on any mismatch.
   It does not use generic decoding or heuristics; an unexpected shape returns
   `undefined`. Define the field numbers and op/kind codes as constants in
   `AntigravityProtocolConstants.ts`.
3. **Patch building.** Rebuild the before and after texts from the line ops:
   before = unchanged + removed lines, after = unchanged + added lines, joined
   with `\n`. A trailing empty entry means a trailing newline. Then call
   `structuredPatch` from the existing `diff` dependency with 3 context lines
   and map its hunks to `UnifiedDiffHunk`. Keep only the hunks; never put the
   whole-file text on the event. A 20k-line file must not end up in
   `events.jsonl` or the webview.
4. **Wiring.** `AntigravityLogParser.mapTranscriptRecord` already has the
   result entry's `step_index` and the session ID. For a successful result
   paired with a file-write tool
   (`ANTIGRAVITY_FILE_WRITE_TOOL_NAMES`), look up the payload and pass the
   hunks into `AntigravityToolEventBuilder.build` through a new optional
   mapping field (e.g. `fileEditPatch`). The builder:
   - `edit_file`: sets `structuredPatch` from the DB. It keeps
     `Target`/`Replacement` as `oldContent`/`newContent` as now (they are the
     fallback when the DB is unreadable). It sets `replaceAll` when the patch
     has more than one change.
   - `write_file` with `Append: true`: `FILE_EDIT` with the DB patch (real line
     numbers) instead of `oldContent: ""`.
   - `write_file` create/overwrite: stays `FILE_WRITE` (snapshot-based undo
     already handles it). Deciding whether an overwrite should become a
     `FILE_EDIT` with the patch is an open question below.
     The lookup must be synchronous or awaited before the event is built. The
     transcript read path (`readNewTranscriptEvents`) is already async.
5. **Subagents.** `registerSubagentSources`'s `map` builds child events through
   the same builder. Pass the child's conversation ID so it reads
   `<childId>.db`.
6. **Headless.** Same path: headless content already comes from the
   transcript (`headlessSource = "log"`), so no stream-json change is needed.

## Tests

- **Unit tests for the payload reader** against fixture blobs. Build the
  fixtures with a tiny protobuf _encoder_ in the test helper, using the
  observed field layout, not real captured blobs (those embed local absolute
  paths and length prefixes that cannot be edited by hand). Cover kinds 1/2/3,
  a multi-occurrence edit, an append, a trailing-newline marker, a file without
  one, and a wrong `Any` type URL returning `undefined`.
- **Patch building:** a one-line edit in the middle of a large file yields a
  single hunk with 3 context lines and the correct `oldStart`/`newStart`; a
  multi-occurrence edit yields one or more hunks covering every change.
- **Parser integration** (`AntigravityLogParser.test.ts`): write a real SQLite
  file with `node:sqlite` in the temp session layout beside the transcript, and
  assert that `FILE_EDIT.structuredPatch` is set. A missing DB, missing row or
  corrupt blob falls back to today's output.
- **UI:** an agy-shaped `FILE_EDIT` with a patch enables the per-edit Undo
  (`buildUndoDialogInputForSpecificEvent` returns a `REVERSE_PATCH`
  instruction).

## Open questions

- **CRLF files and files with a BOM:** does the line text keep the `\r`?
  Probe once before relying on the rebuild for Windows workspaces.
- **Binary and very large files:** does agy still write a `FileEdit`, and is
  there a size above which it stops? The reader should bail out above a payload
  size cap (e.g. 20 MB) regardless.
- **Overwrite rendering:** should `write_file` with `Overwrite: true` render as
  a `FILE_EDIT` showing what was replaced (the DB has it), rather than
  "Wrote (N B)"?
- **Older agy:** `replace_file_content` results carry a diff block, so the DB
  is only needed for 1.5+. Check whether 1.4.x DBs have the same layout before
  enabling it for them; otherwise gate the lookup on the `edit_file`/`write_file`
  tool names.
- **Windows:** confirm the DB path under `%USERPROFILE%\.gemini\antigravity-cli`
  and that read-only opens don't fight agy's WAL checkpointing on NTFS.

## Non-goals

- Reading anything else from the DB (planner metadata, permissions, task
  details). The transcript stays the source of truth for content and pairing.
- A general protobuf decoder or `.proto` definitions for agy's schema.
- Replacing the `Showing lines X-Y of N` parsing with the `ReadFile` message.

## Implementation notes (agy 1.5.22, macOS, 2026-12-02)

Probed headless with `Claude Sonnet 5.5 (Low)` (agy 1.5.22 rejects the
`gemini-3.8-flash-low` ID it listed earlier; use a label from its error output).

- **Diff field 2 is the old file's line count**, not the number of entries
  (counting the trailing empty entry; absent for a create). The reader ignores it.
- **CRLF:** each line's text keeps its `\r`. The patch builder strips it, so
  hunks are LF like `WorkspaceSnapshotService`'s and match the LF-normalized
  content the reverse-patch undo applies to.
- **BOM:** agy strips the UTF-8 BOM from line 1, so for a BOM file a hunk
  touching line 1 has context without it. Reverse-patching such an edit then
  fails cleanly ("Patch did not apply cleanly"); the whole-prompt undo still works.
- **Trailing newline:** a file without one has no trailing empty entry, and
  `structuredPatch` emits `\ No newline at end of file` as expected. One quirk:
  an `Overwrite` of a no-newline file with content ending in `\n` also had no
  trailing entry. Overwrites stay `FILE_WRITE`, so this is unused today, but
  don't trust the marker for kind 2 overwrites if that changes.
- **Failed edits** (`status` 7 in the DB, `ERROR` in the transcript) have no
  `FileEdit`; the parser only looks up `DONE` results anyway.
- **Subagents:** confirmed `<childId>.db` uses the same layout and its `idx`
  matches the child transcript's `step_index`.
- **`node:sqlite`** loads without a warning on Node 24.22 and 26. The loader
  still filters the SQLite `ExperimentalWarning` Node 22.13–23 print. esbuild
  leaves `require("node:sqlite")` external in `out/extension.js` and `out/cli.js`.

Decisions on the open questions:

- **Gating:** the lookup runs only for `edit_file` and `write_file` with
  `Append: true` (`AntigravityToolEventBuilder.stepDatabasePatchPath`). Pre-1.5
  tools keep their result diff block; 1.4.x DB layout was not checked.
- **Overwrite rendering:** unchanged, still `FILE_WRITE` with snapshot undo.
- **Wrong-row guard:** the `FileEdit` path must match the call's `Path`
  (`sameCliFilePath`), or the transcript fallback is used.
- **`replaceAll`** comes from the result text ("Made N replacements"), which is
  exact and works without the database, rather than from counting patch changes.
- **Size cap:** payloads over 20 MB are skipped in SQL (`length(step_payload)`),
  never loaded.
- **Not verified:** Windows (DB path, read-only opens against agy's WAL
  checkpointing on NTFS), binary files, and very large files beyond the 20k-line case.
