# Prompt Editor File Drop Plan

**Status:** Not started. Spike done on macOS (2026-12-09); see
[Spike results](#spike-results-2026-12-09). Remote-SSH/WSL and Windows are
still untested.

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
  (`return true`) every drop that carries files or URIs, so this path never
  runs.
- **The image paste already does most of the work.**
  - The webview side is in `src/ui/webview-react/utils/pastedImages.ts`: a
    `[Pasting image…]` placeholder, a `seq` request/reply over
    `SAVE_PASTED_IMAGE` / `PASTED_IMAGE_SAVED`, a "still waiting" timeout, and a
    `StateField` that keeps the placeholder pinned through edits.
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

- Add `dragover` and `drop` to the editor's `domEventHandlers`, next to the
  existing `paste` handler. Put the classification and messaging in a new
  `src/ui/webview-react/utils/droppedFiles.ts`, mirroring `pastedImages.ts`.
- Insert at `view.posAtCoords({ x: event.clientX, y: event.clientY })`, not at
  the cursor. Add CodeMirror's `dropCursor()` so the user sees where the drop
  will land.
- In `dragover`, set `dropEffect = "copy"` when the drop carries files or URIs.
- Do nothing in read-only mode.
- Check, in order:
  1. `application/vnd.ctrlyoke.file-ref` (from our own drag sources): it
     carries workspace-relative paths, so insert the references at once.
  2. `application/vnd.code.uri-list`, then `text/uri-list`: send the URIs to the
     host (Step 2) behind a placeholder. `text/uri-list` holds only the first
     URI of a multi-selection, so it is only a fallback.
  3. `dataTransfer.files`: upload each file (Step 2) behind a placeholder.
     Skip folders (`webkitGetAsEntry()?.isDirectory`) and say so, and refuse
     files over the size limit before reading them.
  4. Anything else (plain text): fall through to CodeMirror's default.
- Several items insert space-separated references, followed by a trailing
  space as the image paste does.
- Generalize the pasted-image placeholder machinery (pending map, timeout,
  `StateField`, unmount cleanup) so drops reuse it rather than copying it.
  Rename it if its name no longer fits.
- Define the ctrlyoke MIME type once in `DashboardConstants.ts`.

## Step 2: host messages

Add two request/reply pairs next to `SAVE_PASTED_IMAGE`, routed through
`DashboardMessageRouter` and the hosted server like it:

- **`RESOLVE_DROPPED_URIS` → `DROPPED_URIS_RESOLVED`.** For each URI:
  - Inside a workspace root: reply with the relative path, or a directory
    reference for a directory. The URI has no trailing slash for a folder,
    so `stat` it to decide. Parse with `vscode.Uri.parse` and resolve with
    the workspace roots, so `vscode-remote://` and other non-`file` schemes
    work. A webview that accepts only `file://` breaks under Remote-SSH.
  - Outside the workspace: the host reads the file itself and saves it as an
    attachment, so the bytes never cross `postMessage`.
- **`SAVE_DROPPED_FILE` → `DROPPED_FILE_SAVED`.** The general form of
  `SAVE_PASTED_IMAGE`: base64 bytes plus the original file name.

### Attachment naming

Store dropped files as `.ctrlyoke/attachments/<hash12>/<original-name>`. The
hash folder keeps the content-addressed deduplication; the original name tells
the agent what it is looking at (`design.pdf`, not `pasted-image-3f2a….bin`).
Refactor `createPastedImageFile` into one `createAttachmentFile(data, name)`
used by both images and drops. Decide whether pasted images move to the same
layout; existing image references must keep resolving either way.

Check that Save As bundling, the attachment token counter and the context
reference expander all handle a nested attachment path and a non-image
attachment.

### Limits

- Reuse `MAX_PASTED_IMAGE_BYTES` (15 MiB, matched by the hosted server's body
  limit) for uploaded drops, checked in the webview before reading the bytes.
  The spike hit 11 MB and 22 MB files in one ordinary drop, so expect users to
  meet this limit; the message should name the file and the limit. Raising it
  means sending the bytes in chunks rather than one base64 `postMessage`.
- Host-side copies of out-of-workspace Explorer files never cross
  `postMessage`, so they can allow a larger limit.
- Folders from outside the workspace are refused with a message rather than
  copied.
- Decide on a type policy: either allow any file within the size limit, or
  refuse known binaries (executables, archives) with a clear message.

## Step 3 (optional): match OS drops back to the repo

An OS drop carries no path, so dropping a repo file from Finder would create
an attachment that duplicates it. Before uploading, the webview can send
`{ name, size }`. The host looks for workspace files with the same base name
and size (reusing the file index behind `@` completion), compares a hash of the
bytes, and on a match replies with the repo path instead. Ship Steps 1–2
first, and add this only if duplicates turn out to bother people.

## Step 4: drag sources inside the dashboard

Make these natively `draggable`, setting both
`application/vnd.ctrlyoke.file-ref` and `text/plain` (the `@` reference, so a
drop on any other text field still produces something useful):

- Rows in the workspace viewer's explorer tree (`WorkspaceExplorerPane`).
- File links in the Output pane.
- Reference chips in the prompt editor (dragging one moves it).

## Discoverability

In the VS Code panel, drops need Shift: Explorer drags never reach the webview
without it, and Finder drags only sometimes do. Because a drag without Shift
produces no events, a hint cannot appear during the drag. Instead:

- Mention "Shift+drag files here to reference them" in static text the user
  already sees, such as the empty prompt editor's placeholder or its help
  tooltip, in the VS Code panel only (the hosted dashboard does not need
  Shift).
- When a Finder drag does reach the webview without Shift and then leaves
  within a few milliseconds, nothing useful can be done; don't try to detect
  it.
- Document the Shift requirement on the prompt editor's docs page.

## Tests

- Vitest: classification order, insertion at the drop position, placeholder
  resolution and failure, read-only no-op, and a plain-text drop still reaching
  CodeMirror. Synthetic `DragEvent`s with a constructed `DataTransfer` are
  enough here.
- Extension host: URI resolution inside and outside the workspace, remote
  schemes, directory references, attachment naming and deduplication, and the
  size limit.

## Docs and changelog

Describe dropping files in the prompt editor's docs page, including the Shift
requirement in VS Code. Add an **Added** entry under `## [Unreleased]`.
