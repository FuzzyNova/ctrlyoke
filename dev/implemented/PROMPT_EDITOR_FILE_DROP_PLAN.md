# Prompt Editor File Drop Plan

**Status:** Complete (2026-12-30); see [Progress](#progress). Spike done on macOS
(2026-12-09); see [Spike results](#spike-results-2026-12-09). Remote-SSH/WSL and
Windows are still untested by hand.

## Goal

Drop files onto the prompt editor (`CodeMirrorEditor`) and get `@`-references
inserted at the drop point:

- A file inside the workspace inserts its path, e.g. `@src/foo/bar.ts`.
- A directory inside the workspace inserts a directory reference (`@src/foo/`).
- A file from outside the workspace, or one whose path the webview cannot see,
  is copied into `.ctrlyoke/attachments/` (as pasted images already are) and the
  attachment path is inserted.

## Current behavior

- **CodeMirror inserts the file's contents.** `@codemirror/view`'s built-in
  `drop` handler reads every file in `dataTransfer.files` as text and inserts
  it at the drop point. It skips binary files without saying anything. A drop
  without files inserts the `Text` data. Any new handler must claim
  (`return true`) every drop that carries files or file URIs, so this path never
  runs.
- **The image paste already does most of the work.**
  - The webview side is `src/ui/webview-react/utils/pastedImages.ts` (reads and
    posts the image) on top of `pendingAttachments.ts` (placeholder chip with
    its own ID, `seq` request/reply, timeout, resend after a reconnect), which
    output snapshots share.
  - The host side is `PromptEditorSupportService.handleSavePastedImage`, which
    writes through `TempFileManager.createPastedImageFile` into the flat,
    content-addressed `.ctrlyoke/attachments/` store.
  - Save As already copies referenced attachments into `<workflow>.assets/`
    (see "Save As owns bundle portability" in `ui.instructions.md`).
- **The reference text is single-sourced.** `buildFileReference` and
  `buildDirectoryReference` in `src/utils/ContextReferenceBuilder.ts` handle
  normalization and quoting. Use them so a dropped reference matches one
  inserted by `@` completion.

## Drop sources

| Source                                    | What arrives                                                          | Shift needed?       | Path known?                       |
| ----------------------------------------- | --------------------------------------------------------------------- | ------------------- | --------------------------------- |
| VS Code Explorer → dashboard panel        | URIs and absolute paths, no file contents                             | Yes                 | Yes, on the host                  |
| VS Code editor tab → dashboard panel      | Nothing usable: VS Code cancels the drag as it enters the webview     | —                   | Not supported                     |
| Text selected in a VS Code editor → panel | Never leaves the source editor                                        | —                   | Not supported                     |
| Finder → dashboard panel                  | `Files` only: name, MIME type, size, bytes                            | Yes, to be reliable | No                                |
| Finder → hosted browser dashboard         | `Files` only                                                          | No                  | No                                |
| A drag source inside the dashboard        | Nothing today (dnd-kit uses pointer events, not native drag and drop) | No                  | Yes, once it sets a ctrlyoke MIME |

## Spike results (2026-12-09)

Gathered on macOS with a temporary capture-phase `dragenter` / `dragover` /
`drop` logger on the webview's `window` (not committed). Playwright cannot do
this: it can dispatch a synthetic `DragEvent`, which is fine for our own tests,
but not reproduce what VS Code's workbench or the OS put in a real drop.

### VS Code Explorer

- **Without Shift the webview receives no drag events at all.** The workbench
  keeps the drag for its own editor-group drop overlay. Because of this the
  webview cannot show a "hold Shift" hint at the moment it is needed.
- **With Shift the drop reaches the editor** with these types:

  | Type                            | Content                                                             |
  | ------------------------------- | ------------------------------------------------------------------- |
  | `application/vnd.code.uri-list` | **Every** selected URI, `\r\n`-separated. Read this one.            |
  | `text/uri-list`                 | **Only the first** URI, even with 8 files selected. Fallback only.  |
  | `text/plain`                    | Absolute paths, `\n`-separated.                                     |
  | `codefiles`                     | JSON array of absolute paths.                                       |
  | `resourceurls`, `codeeditors`   | JSON (URIs; editor inputs). Present for files, absent for a folder. |

- `dataTransfer.files` is empty: no contents are attached.
- A **folder** arrives like a file, as a `file://` URI with no trailing slash,
  so the host must `stat` each path to pick a file or directory reference.

### VS Code editor tab

With Shift the drag enters the webview carrying `resourceurls`, `codeeditors`
and `application/vnd.code.uri-list`, then leaves within 2 ms and never drops
(seen twice). Tab drags are not supported; don't design for them.

### Text dragged from a VS Code editor

Even with Shift, a text selection drag stays in its source editor and drops
there. Nothing reaches the webview.

### Finder

- `File.path` is absent (current Electron), **even for files inside the
  repo**. Only `name`, `type`, `size` and the bytes are available, so an
  in-repo file dropped from Finder can only be recognized by the match in
  Step 3.
- Several files drop together (2 and 5 files tested).
- A **folder** arrives as a `File` with the folder's name, an empty `type` and
  a small size (`scripts`, 128 bytes). Detect it with
  `item.webkitGetAsEntry()?.isDirectory` and refuse it; don't upload it.
- **Without Shift it is unreliable.** Dragging across the editor area first
  produced no events. Entering the panel directly usually produced a
  `dragenter` followed by a `dragleave` within ~5 ms (VS Code's overlay taking
  over); one such drop did land. **With Shift every drop landed.**
- Real files exceed the 15 MiB limit easily: one multi-file drop held an
  11 MB `.numbers` file and a 22 MB PDF.
- Today, a Shift-drop of a `.md` file from Finder onto the production panel
  inserts the file's **contents**, CodeMirror's default described above.

### Hosted browser dashboard

Finder drops work without Shift and carry `Files` only, as expected (PNG,
3 MB `.mov`, `.js`, `.zip` tested).

### Not yet tested

Remote-SSH / WSL (URI scheme of Explorer drops) and Windows (Explorer drops
and whether Shift behaves the same).

## Step 1: webview drop handler

- Add `dragover` and `drop` to the `domEventHandlers` of `CodeMirrorEditor` in
  `PROMPT` mode, next to the existing `paste` handler. Put the classification
  and messaging in a new `src/ui/webview-react/utils/droppedFiles.ts`,
  mirroring `pastedImages.ts`.
- Insert at `view.posAtCoords({ x: event.clientX, y: event.clientY }, false)`,
  not at the cursor, then put the caret after the insertion and focus the
  editor. Add CodeMirror's `dropCursor()` so the user sees where the drop will
  land.
- An `@` token is only recognized at a boundary, so insert a leading space when
  the character before the drop point is not whitespace or the line start.
- In `dragover`, call `preventDefault` and set `dropEffect = "copy"` when
  `types` holds `Files` or `application/vnd.code.uri-list`. Data is not readable
  during `dragover`, only `types` is.
- **Read-only:** insert nothing, but still claim the drop (`dropEffect =
"none"` in `dragover`, return `true` in `drop`). The editor's `readOnly` prop
  can change after creation without `view.state.readOnly` changing, so
  CodeMirror's own check does not cover it, and an unclaimed file drop makes the
  browser dashboard navigate away to the file.
- Check, in order:
  1. `application/vnd.ctrlyoke.file-ref` (from our own drag sources, Step 4):
     insert the references at once. Lands with Step 4.
  2. `application/vnd.code.uri-list`: resolve each URI on the host (Step 2)
     behind a placeholder.
  3. `dataTransfer.files`: upload each file (Step 2) behind a placeholder.
     Skip folders (`webkitGetAsEntry()?.isDirectory`) and say so, and refuse
     files over the size limit before reading them.
  4. `text/uri-list`, only for its `file:` and `vscode-remote:` URIs: as 2. It
     holds only the first URI of a multi-selection, so it is a fallback. It must
     come after `files`, and must ignore `http(s):`: a link or image dragged
     from a web page also carries `text/uri-list`.
  5. Anything else (plain text, a web link): fall through to CodeMirror's
     default.
- Read `files`, the entries and the URI data synchronously in the `drop`
  handler. The browser empties `dataTransfer` once the handler returns.
- One placeholder per dropped item, in drop order. Each settles by itself to its
  reference plus a trailing space, so several items end up space-separated and
  one failure does not affect the others.
- `src/ui/webview-react/utils/pendingAttachments.ts` already provides the
  placeholder chip, `seq` matching, timeout, resend after a reconnect, undo
  handling and the "still saving" block on Run. Extend it, don't copy it: add a
  file kind (`[Attaching file…]`), let one kind accept both new reply types, and
  build a directory reference when the reply says `isDirectory`.
- In the browser dashboard, a file dropped just outside the editor makes the
  browser navigate to it and lose the page. Add one window-level
  `dragover`/`drop` guard that cancels unclaimed drops carrying `Files`.

## Step 2: host messages

Add two request/reply pairs next to `SAVE_PASTED_IMAGE`, routed the same way
(`DashboardMessageRouter` table, `OFF_QUEUE_MESSAGE_TYPES`,
`WINDOW_LISTENER_REPLY_TYPES`, the inline-run lens policy) and handled in
`PromptEditorSupportService`. Each message carries **one** item, so the existing
one-`seq`-per-placeholder machinery works unchanged.

- **`RESOLVE_DROPPED_URI` `{ seq, uri }` → `DROPPED_URI_RESOLVED`
  `{ seq, relativePath, isDirectory }` or `{ seq, error }`.**
  - `PromptEditorSupportService` is free of `vscode`, so convert the URI without
    `vscode.Uri`. `file:` goes through Node's `fileURLToPath`. For
    `vscode-remote://<authority>/path`, the extension host runs on that remote,
    so the URI's path is a local path to it. Refuse every other scheme.
  - Inside a workspace root: reply with the path from `toLexicalRootPath` +
    `toViewerPath` (`src/platform/WorkspaceViewerPath.ts`), which adds the
    folder-name prefix in a multi-root workspace. `stat` it to set
    `isDirectory`; the URI has no trailing slash for a folder.
  - The root folder of a single-root workspace has an empty relative path and no
    valid reference: refuse it with a message.
  - A link inside the workspace that leads outside it follows the rule for `@`
    references: referenced in place when agents may read its target, otherwise
    treated as a file outside the workspace.
  - A browser client gets one error for an outside path, such a link and a
    missing path, so it cannot probe which files exist.
  - Outside every workspace root: the host copies the file into the attachment
    store itself, so the bytes never cross `postMessage`. **Only for the VS Code
    panel** (`PANEL_CLIENT_ID`). A web page can put a `file:` URI of its choice
    in a drag, so a browser client must not be able to make the host copy an
    arbitrary file into the workspace.
- **`SAVE_DROPPED_FILE` `{ seq, name, dataBase64 }` → `DROPPED_FILE_SAVED`
  `{ seq, relativePath }` or `{ seq, error }`.** The general form of
  `SAVE_PASTED_IMAGE`.

### Attachment naming

Store dropped files as `.ctrlyoke/attachments/<hash12>/<original-name>`. The
hash folder keeps the content-addressed deduplication; the original name tells
the agent what it is looking at (`design.pdf`, not `pasted-image-3f2a….bin`).
Add `TempFileManager.createAttachmentFile(data, name)` and share the
write-or-refresh logic with `createPastedImageFile` and
`createOutputCaptureFile`. Pasted images keep their flat
`pasted-image-<hash>.<ext>` name: the clipboard gives them no useful name.

The name comes from another machine or OS: reduce it to its last path segment
and replace control characters, `"` (which a quoted reference cannot contain),
characters Windows forbids, trailing dots and spaces, and reserved Windows device
names. Keep the extension when shortening a very long name.

Check that Save As bundling, run export/import, the attachment token counter,
the context reference expander and the worktree copy of ignored files all handle
a nested attachment path and a non-image attachment.

### Limits

- Uploaded drops: `MAX_PASTED_IMAGE_BYTES` (15 MiB, matched by the hosted
  server's body limit), checked against `File.size` in the webview before
  reading and again on the host. Expect users to meet this limit; the message
  names the file and the limit. Raising it means sending the bytes in chunks.
- Host-side copies of files outside the workspace: 32 MiB, the same as
  `MAX_SOURCE_RUNTIME_ARTIFACT_COPY_BYTES`. A worktree run copies ignored
  attachments up to that size, so a larger attachment would fail there later.
- Folders from outside the workspace are refused with a message.
- Empty files are refused with a message.
- Any file type is accepted.

## Step 3 (deferred): match OS drops back to the repo

An OS drop carries no path, so dropping a repo file from Finder creates an
attachment that duplicates it. If duplicates turn out to bother people, the
webview can send `{ name, size }` before uploading. The host looks for workspace
files with the same base name and size (reusing the file index behind `@`
completion), compares a hash of the bytes, and on a match replies with the repo
path instead. Not part of this plan's completion.

## Step 4: drag sources inside the dashboard

Make these natively draggable, setting both `application/vnd.ctrlyoke.file-ref`
and `text/plain` (the reference text, so a drop on any other text field still
produces something useful). Define the MIME type once in `DRAG_DATA_TYPES`
(`src/ui/webview-react/utils/fileDrag.ts`), where the other drag types already
live; only the webview uses it.

- **Payload:** a JSON array of reference strings. The drop handler inserts them
  at once, without a placeholder or a host message, and ignores a payload whose
  entries are not each exactly one reference (`findAtomicReferences`): another
  page can set this type too.
- **File links in the Output pane:** chips, plain links, file-operation
  headers, links in command text and image thumbnails that name a file,
  directory, line range or symbol. Output often holds absolute paths and
  `path:line`; make a path relative to the workspace with
  `toWorkspaceRelative`, also inside a `#selection:` or `#sym:` reference, and
  drag `path:line` as a reference to the file. A `~/` path has no reference form
  and is not draggable.
  Other references (git, prior context, skills, MCP, secrets) are not draggable.
- **Reference chips in the prompt editor:** dragging one moves it, within one
  editor. Our drop handler runs before CodeMirror's, so it must do the move
  itself: CodeMirror's own version also inserts at the raw position, which can
  glue the `@` to the word before it. Delete the source and insert at the drop
  point in one undo step, with the same spacing rules as other drops. A drop onto
  the chip itself changes nothing. Holding the copy modifier copies instead.
  Saving placeholders are not draggable. A read-only editor's chip can only be
  copied elsewhere.
- **Rows in the workspace viewer's explorer** (`WorkspaceExplorerPane`). The
  viewer covers the prompt editor while it is open, so these can only be dropped
  in the viewer's own file editor, where the `text/plain` reference is enough.
  `EntryRow` is shared with the file picker, whose rows stay undraggable.
- **Touchscreens:** none of these are draggable when the primary pointer is
  coarse. A long press opens the reference and row menus there, and a native drag
  would take it over.

## Discoverability

In the VS Code panel, drops need Shift: Explorer drags never reach the webview
without it, and Finder drags only sometimes do. Because a drag without Shift
produces no events, a hint cannot appear during the drag. Instead:

- Mention Shift+dragging files in the empty prompt editor's placeholder
  (`EDITOR_PLACEHOLDER_TEXT` in `DashboardConstants.ts`), with different wording
  in the browser dashboard (`isStandalone`), which does not need Shift.
- When a Finder drag does reach the webview without Shift and then leaves
  within a few milliseconds, nothing useful can be done; don't try to detect
  it.
- Document the Shift requirement on the prompt editor's docs page.

## Tests

- Vitest: classification order, insertion at the drop position, placeholder
  resolution and failure, read-only drops inserting nothing, a web link and a
  plain-text drop still reaching CodeMirror. Synthetic `DragEvent`s with a
  constructed `DataTransfer` are enough here.
- Extension host: URI resolution inside and outside the workspace, multi-root
  prefixes, `vscode-remote:` URIs, directory references, the panel-only rule,
  attachment naming and deduplication, and the size limits.

## Docs and changelog

Describe dropping files in `docs/guide/prompt-editor.md`, including the Shift
requirement in VS Code. Add an **Added** entry under `## [Unreleased]`.

## Progress

### Done

- **Round 1: dropping files works end to end** (reviewed 2026-12-30).
  - Attachment storage and naming: `989fec965`.
  - Host messages: `ea373a8ed`.
  - Webview drop handler and near-miss guard: `6b4b300bc`.
  - Hint, docs and changelog: `4616a886c`.
  - Review fixes: `24f8cd819`.
  - Checked in the hosted dashboard with synthetic drops: several files at once,
    mid-word, onto a chip, an empty file, an outside `file:` URI, a web link and a
    drop outside the editor.

- **Round 2: dragging inside the dashboard** (reviewed 2026-12-30).
  - Movable chips and the shared drag code: `a6281bd1d`.
  - Output links and explorer rows, with docs: `2bef7a69c`.
  - Review fixes: `fc7e5ffb2`.
  - Checked in the hosted dashboard with real mouse drags in Chromium: moving a
    chip, one undo, copying with Alt, moving with all text selected, dropping a
    chip on itself, and an explorer row dropped in the viewer's file editor.
    Output links share that code but were only checked by unit tests.
- **Final check** of the whole spec against the code: no gaps left.

### Next

Nothing. Step 3 stays deferred.

### Decisions

- One message per dropped item instead of a batch, so the existing
  placeholder/`seq` machinery fits and one failure stays separate.
- Any file type is accepted; only size, folders and empty files are refused.
- Pasted images keep their flat file name.
- Host-side copies are limited to 32 MiB so worktree runs can use them.
- Only the VS Code panel can attach a file from outside the workspace by URI.
- Only prompt-mode `CodeMirrorEditor`s take file drops. The workspace viewer's
  file editor keeps CodeMirror's default (it inserts the file's contents), and
  so do script editors.
- Step 3 is deferred, as the spec recommended, and does not block completion.
- Dragged dashboard references carry their own MIME type in `fileDrag.ts`, not
  `DashboardConstants.ts`, and are off on touchscreens.

**Needs Nathan (does not block the work):** Remote-SSH, WSL and Windows Explorer
drops, and real Explorer and Finder drops on the finished VS Code panel, can only
be checked by hand. The code follows the documented URI forms and is covered by
unit tests.
