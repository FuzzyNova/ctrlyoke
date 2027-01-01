# Workspace viewer

The workspace viewer lets you browse, search and edit the project's files, and
work with git, from the [browser dashboard](/guide/remote-dashboard). Use it to
check what a workflow did from a phone or another computer without opening VS
Code. It has three tabs: **Explorer**, **Source Control** (see
[Source control](/guide/source-control)) and **Search**.

The viewer is part of the browser dashboard only. In the VS Code panel, the same
links open files in VS Code's own editor instead. Everything the viewer shows
and changes is on the computer running ctrlyoke. It works with the workspace
ctrlyoke serves, and can also
[open a file outside the workspace](#files-outside-the-workspace) if you allow
it.

## Opening the viewer

- Select **Files and changes** (the files icon) at the right of the
  dashboard header, or in its **… More actions** menu on a narrow screen.
- Select a file, folder, line or symbol reference anywhere in the output or in
  a prompt. The viewer opens at that file or folder, scrolled to the line.
- Select a `~git` reference, such as uncommitted changes or a commit, to open
  its diff in Source Control.
- Select **Open file** on a diff in the [File changes](/guide/file-changes)
  dialog or the output.
- Select **View Diff** on a finished [worktree](/workflows/worktrees) run's
  summary to see the branch against its base commit.

The viewer opens below the dashboard header, so the header still shows which
workflow you're on. Like Search History and Settings it covers the rest
of the dashboard, and only one of the three is open at a time: opening one
closes the other.

Close it with the **×** at the top right, or select **Files and
changes** again. The viewer keeps its state while
closed: when you reopen it, the same file is open at the same scroll position,
with its undo history and any unsaved edits intact.

The header shows the open file's name and its path in the workspace, or the
workspace name when no file is open. A file outside the workspace shows its full
path on the computer. A **●** after the name means the file has
unsaved changes. **Back** and **Forward** step through the files, folders and
views you opened.

Every place in the viewer has its own URL, so the browser's address bar, back
button and bookmarks work: a link can open the viewer straight to a file and
line, a search, or a commit's diff.

## Explorer

![The Explorer tab with the src folder listed on the left, notesStore.ts open in the editor, and a References to normalizeTag panel on the right listing five results in two files](/screenshots/workspace-viewer-explorer-references-3200x2000.png)

The left side lists one folder at a time. Select a folder to open it, and use
the breadcrumb path or **Go to parent directory** (the back arrow) to go up. In
a multi-root workspace, the top level lists each root folder.
Drag a file or folder into the open file to insert its reference.

Files and folders are coloured by their git status, like VS Code's Explorer, and
files git ignores are dimmed. The toolbar above the list has:

- **Show git-ignored files** / **Hide git-ignored files** (the eye icon, inside a
  git repository). This sets `ui.hideGitIgnoredFiles`, which also sets the
  default for Search.
- **Refresh directory**.
- **Sync explorer to open file**, which shows the open file's folder.

Sort the list by **Name** or **Date modified** with the column headings; select
the same heading again to reverse the order. Large folders load in pages as you
scroll.

Right-click a file or folder (long-press on a phone) for:

- **Cut**, **Copy** and **Paste**, to move or copy entries between folders
- **Copy Path**, which copies the full path on the computer running ctrlyoke
  (not available in a multi-root workspace), and **Copy Relative Path**, which
  copies the path within the workspace
- **Add File to ctrlyoke** / **Add Directory to ctrlyoke**, which adds a
  reference to the prompt editor
- **View File History**, which opens the file's commits in Source Control
- for workflow files: **Run Workflow**, **Load Workflow**, **Append Steps to
  Workflow**, which copies only the file's steps onto the end of the open
  workflow, and **Append as Sub-workflow**, which adds one step that runs the
  file as a child run. Neither starts the workflow
- **Delete**

::: danger
**Delete** asks for confirmation before permanently removing a file, or a
folder and everything in it, from disk. Choose **Don't warn me again** to turn
off delete confirmations through `ui.confirmDeleteOperations`.
:::

The Explorer can't create new files or folders, or rename them.

## Editing files

Select a file to open it in the editor. It has syntax highlighting, follows your
`ui.wordWrap` and `ui.editorFontSize` settings, and has two groups of icon
buttons above it. On the left are the buttons for your edits:

- **Save** (`Ctrl+S`, or `Cmd+S` on a Mac), highlighted while you have unsaved
  changes
- **Undo** and **Redo**
- **Discard**, which drops your unsaved changes and reloads the file from disk

On the right are the buttons for the file itself:

- **Preview**, for markdown files, which switches between the rendered page and
  its source. It stays highlighted while the preview is showing. Relative links
  in the page open from the file's own folder.
- **Add File to ctrlyoke**, **View File History** and **Delete**, the same as in
  the Explorer's right-click menu

A `.prompt.md` file also shows an estimate of the tokens it sends beside the
left group: its text without the frontmatter, plus the files and other
references it attaches. The estimate treats the file as run on its own, so a
`./` or `../` reference is counted relative to the file's own folder.

Saving keeps the file's line endings. Your unsaved edits survive closing the
viewer and reloading the page.

Workflow files (`.ctrlyoke.yaml`, `.ctrlyoke.json`) and prompt files get the same
completions, checks and hovers as the dashboard's prompt editor, and file,
symbol and secret references in any file are links you can select. In markdown
files, `Ctrl+Click` (`Cmd+Click` on macOS) opens a web address, and so does
**Open Link** in the right-click menu.

### When a file changes on disk

If a workflow step or another program changes the open file while you have no
unsaved edits, the editor reloads it. If you do have unsaved edits, a banner
says "This file changed on disk." with three choices:

- **Reload**: drop your edits and load the new version.
- **Compare**: open the file's diff in Source Control.
- **Keep mine**: keep editing. Saving then overwrites the other change.

Saving also checks that the file hasn't changed since you opened it, and fails
rather than overwriting a change you haven't seen.

### Files you can't edit

These open read-only, with a banner giving the reason:

- text files larger than 2 MB
- images (PNG, JPG/JPEG, GIF and WebP), video (MP4, M4V, WEBM, OGV and MOV),
  audio (MP3, M4A, AAC, WAV, FLAC, OGG, OGA and OPUS), and PDF files. The
  viewer plays or displays these files and shows them in Source Control diffs.
  PDFs include **Open in new tab** to use the browser's PDF viewer.
- media files larger than 512 MB in the working tree, or larger than 50 MB when
  read from Git history
- other binary files, which don't open
- files that contain a stored [secret](/workflows/secrets): the viewer shows them
  with the secret's value masked, and never lets you save over them

If a browser can't play a video's or audio's codec, the viewer offers **Open in
new tab** and **Download** links.

### Go to definition and references

![The editor's right-click menu on normalizeTag with Cut, Copy, Paste, Select Word, Select Line, Select All, Go to Definition, Find All References, Rename Symbol, Format Document, Add Selection to ctrlyoke, and Add File to ctrlyoke](/screenshots/workspace-viewer-editor-menu-3200x2000.png)

For languages with a language server, right-click in the editor for **Go to
Definition** (or press `F12`), **Find All References**, **Rename Symbol** and
**Format Document**. ctrlyoke knows the servers for TypeScript and JavaScript,
Python, Go, Rust, C and C++, C#, Java, Bash, Lua, JSON, YAML, TOML, CSS, HTML,
Markdown and Dockerfiles. Install and choose them on the **Language Servers**
settings tab (see [Settings](/guide/settings)); ctrlyoke starts a server when
you first open a file it handles and stops it after it has been idle for a
while. If a server is stopped, the workspace isn't trusted, or a server needs
approval, a note under the editor says so.

These also work in the [worktree](/workflows/worktrees) of a run while ctrlyoke
is using it. The worktree gets its own language server, so **Go to Definition**
opens the worktree's copy of a file, not the workspace's. If the worktree's
dependencies aren't installed, imports from packages may not resolve; the
workflow's [`setup` command](/workflows/worktrees#managed-worktrees) can install
them.

**Find All References** opens a **References** panel beside the editor (over it,
on a phone) listing each result by file and line. Select a result to jump to
it, or **Add reference to ctrlyoke** to use it in a prompt. On a phone the panel
hides when you jump to a result; select the **References** row under the
editor's buttons to bring it back.

**Rename Symbol** asks for the new name. If the rename would change files you
don't have open, the viewer lists them and asks you to confirm with **Apply
Rename**.

The same menu has **Add Selection to ctrlyoke** and **Add File to ctrlyoke**, to
reference what you're reading in the next prompt. It opens with the same
editing items as the [prompt editor's menu](/guide/prompt-editor#chips):
**Cut**, **Copy**, **Paste**, **Select Word**, **Select Line** and **Select
All**.

In a `.prompt.md` file, or in a prompt inside a workflow file, you can
[paste an image](/guide/prompt-editor#images) the way you would in the prompt
editor, with the keyboard or the menu's **Paste**. ctrlyoke saves it and
inserts an `@` reference to it at the cursor.

## Files outside the workspace

A file link in the output, a reference in a file, or a viewer URL can point
outside the workspace. If the file's folder isn't
[trusted](/workflows/permissions#trusted-external-roots), the viewer shows
**Open external file** with the file's real path (and the link's path too, if it
goes through a symbolic link). Choose one:

- **Open once (read-only)**: opens just this file. You can read it, but not
  change it. This lasts until ctrlyoke restarts.
- **Trust folder for me**: trusts a folder in all your workspaces, by adding it
  to your user settings.
- **Trust folder for this workspace**: trusts a folder in this workspace only.

If you choose to trust, **Choose a folder** then lists the file's folder and the
folders above it. Pick the smallest one that has what you need. Trusting your
home folder, a folder that contains it, or a whole drive asks you to confirm
again. Closing either dialog opens nothing.

Trusting a folder lets you open it. Agents get it only if
[the default for agents](/workflows/permissions#trusted-external-roots) includes
it.

In a **trusted folder**, you can browse the folder, and open, edit, and save its
files. Those files reload when they change on disk, like workspace files.
**Add File to ctrlyoke** adds a reference with the full path.

A file opened **once** can only be read. It has no **Save** or **Add File to
ctrlyoke**, and the file list stays on the last workspace folder you were in.

For any file or folder outside the workspace, you can't use **Cut**, **Copy**,
**Paste**, **Delete**, **View File History**, **Compare**, or the workflow
actions (such as **Run Workflow**), and there are no language server features
such as **Go to Definition**.

**Back** and **Forward** work as usual. In a trusted folder, **Go to parent
directory** (the back arrow) stops at the top of the trusted folder, and from
there returns to the last workspace folder you were in. In the breadcrumb path,
folders above the trusted folder can't be selected. The workspace name always
takes you back to the workspace. **Sync explorer to open file** is turned off
for a file opened once.

To stop ctrlyoke from offering this, turn off
[`ui.offerTrustForUntrustedFileLinks`](/reference/settings#ui-offertrustforuntrustedfilelinks).
Files in folders you haven't trusted are then blocked.

## Search

![The Search tab with the query normalizeTag, the Files, Content, and Both scope buttons, the git-ignored files toggle turned off, and content matches grouped by file with line numbers](/screenshots/workspace-viewer-search-3200x1040.png)

Type at least two characters in **Search workspace...**. The search runs as you
type and matches file names and file contents, ignoring case. It matches the
text exactly as typed: there are no regular expression, whole-word or file
filter options, and no replace.

- **Files**, **Content** or **Both** chooses what to search.
- The eye button beside them, **Include git-ignored files**, adds files git
  ignores, such as build output and logs: an open eye includes them, a closed
  eye skips them. It starts from your `ui.hideGitIgnoredFiles` setting. On a
  touchscreen, the line under the buttons says which it is doing.
- A **Repository** picker appears when the workspace holds more than one git
  repository.

Results are grouped by file, with up to three matching lines per file. Select a
line to open the file there. More results load as you scroll. The count above
the results reads like **150+ results** while the search is still looking, and
becomes exact once it has read every file. A search stops after 10,000 results;
narrow the query to see the rest. With git-ignored files included, your
other files are searched first, then the ignored ones. Binary files and files
over 2 MB aren't searched.

## On a phone

On a narrow screen, the file list and the open file are separate screens:
select a file to open it, and **Back to file list** to return. Touch and hold
an entry for its menu. The editor stays above the on-screen keyboard while you
type.

## Security

The viewer can read and change anything in the workspace folders ctrlyoke
serves, in worktrees ctrlyoke created, and in the folders you have trusted. It
can also read any file you chose to open once. It runs git commands, including
push and pull, as you on the computer running ctrlyoke. Anyone with the dashboard
link has the same access, and can answer the **Open external file** dialog to
get more, so share the link only with people you trust with your computer's
files.

Trusted folders control what ctrlyoke opens. Which of them agents get is a
[separate setting](/workflows/permissions#trusted-external-roots). Neither one is
a sandbox: they don't stop a program or a terminal command from
reaching other files. See [the access link](/guide/remote-dashboard#the-access-link).

## Related

- [Source control](/guide/source-control)
- [File changes and undo](/guide/file-changes)
- [Browser dashboard](/guide/remote-dashboard)
- [Settings reference](/reference/settings)
