# Prompt Editor File Drop Plan

**Status:** Not started (2026-12-09). Blocked on the spike in
[Step 0](#step-0-spike-what-a-drop-actually-delivers).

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

| Source                                                           | Expected `dataTransfer`                                                                                                                                                                                       | Can the path be resolved?                      |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| VS Code Explorer or editor tab → dashboard panel (`WebviewView`) | Probably `text/uri-list` and/or `application/vnd.code.uri-list` with `file://` (or `vscode-remote://`) URIs. VS Code may only pass the drop to a webview while **Shift** is held. **Unverified, see Step 0.** | Yes, on the host                               |
| Finder / Windows Explorer → dashboard panel                      | `Files` only. Electron no longer exposes `File.path` to the renderer, and Chromium adds no `text/uri-list` for OS file drags.                                                                                 | No: name, size and bytes only                  |
| Anything → hosted browser dashboard                              | `Files` only                                                                                                                                                                                                  | No                                             |
| A drag source inside the dashboard                               | Nothing today. Step reordering uses dnd-kit pointer events, not native drag and drop, so nothing reaches `dataTransfer`.                                                                                      | Yes, once the source sets a ctrlyoke MIME type |

## Step 0: spike what a drop actually delivers

This needs a person dragging with a real mouse. Playwright can dispatch a
synthetic `DragEvent` with a hand-built `DataTransfer`, which is good for
testing our handler, but it cannot reproduce what VS Code's workbench or the
OS put in a real drop. The open questions are about exactly that.

Add a temporary `dragenter` / `dragover` / `drop` listener on the editor that
logs, through `WebviewLog`, `dataTransfer.types`, each type's `getData()`
value and each `files[i]`'s `name`, `type` and `size`. Then record the
results for:

1. A file dragged from the VS Code Explorer onto the panel, with and without
   Shift.
2. A folder from the Explorer, and several files at once.
3. An editor tab dragged onto the panel.
4. A file from Finder (and from Windows Explorer when available), with and
   without Shift.
5. The same OS drag onto the hosted dashboard in a browser.
6. A Remote-SSH or WSL window, to see the URI scheme.

Write the results into this document before Step 1. If the panel never
receives Explorer drops, even with Shift, the in-workspace path only works
through dashboard-internal drag sources (Step 4) and OS drops matched back to
the repo (Step 3).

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
     host (Step 2) behind a placeholder.
  3. `dataTransfer.files`: upload each file (Step 2) behind a placeholder.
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
    reference for a directory. Parse with `vscode.Uri.parse` and resolve with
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
  Host-side copies of out-of-workspace files can use the same limit.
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

If Step 0 shows that Explorer drops need Shift, show a small hint while a drag
is over the panel ("Hold Shift to drop into the prompt") — if the webview gets
any `dragenter` before Shift is held. Mention the behavior in the prompt
editor's docs page either way.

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
requirement if there is one. Add an **Added** entry under `## [Unreleased]`.
