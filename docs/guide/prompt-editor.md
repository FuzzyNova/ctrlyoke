# The prompt editor

The prompt editor sits below the output pane. Use it to write a new step, or
select a step in the steps panel to edit it. It understands ctrlyoke's
reference syntax as you type: it completes file paths, symbols, commits, earlier
steps, secrets and skills, and it flags references that won't resolve before
you run anything.

![The prompt editor with notes.ts, notesStore.ts and previous shown as reference chips, the @ completion list open on "@tes" with tests/ and notes.test.ts at the top and the matched letters in bold, and the footer quick pickers below](/screenshots/prompt-editor-completions-1596x968.png)

This page covers the editor itself. For what each reference sends to the
harness, see [Context references](/workflows/context-files).

## The editor header

The row above the text shows what you are editing and a few controls:

| Control                    | What it does                                                                                                                                                                                                                                                                                                                                                                                                |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Step type                  | The icon beside the editor's collapse control, with the type's name when the editor is wide. Click it to switch the step between a prompt for a harness, a [script step](/workflows/script-steps) and a [sub-workflow step](/workflows/sub-workflow-steps#in-the-step-editor). A sub-workflow step runs a workflow file or, with **Inline**, a prompt or script you write here, edited in this same editor. |
| Enable toggle              | Disables the step without deleting it. A disabled step is skipped when the workflow runs.                                                                                                                                                                                                                                                                                                                   |
| Colour dot                 | Sets the step's colour. Shown when **Step colours** (`ui.stepColorMode`) isn't `none`.                                                                                                                                                                                                                                                                                                                      |
| The step label             | Reads **New Prompt**, **Editing: Prompt 2 of 5**, **Editing: Final Step**, **New Workflow Step**, and so on. Click it to give the step a name.                                                                                                                                                                                                                                                              |
| Token estimate             | An estimate of the tokens the step sends, including attached files and earlier output it references. For a prompt file reference, it counts the file's text and the references in it. It turns yellow at 50K tokens and red at 100K.                                                                                                                                                                        |
| Execution mode             | Overrides the step's [execution mode](/guide/terminal#interactive-and-headless): **Interactive** or **Headless**. Highlighted while the step has an override. Not shown for a sub-workflow step: a file's child uses its own, and an inline step sets it in its properties drawer or script fields.                                                                                                         |
| **Respect .gitignore**     | When on (the default, `ui.respectGitignoreForCompletions`), file completions leave out git-ignored files. When off, ignored files are indexed in the background and may take a few seconds to appear in a large workspace.                                                                                                                                                                                  |
| **Save as preset**         | Saves the step, including edits you haven't saved yet, as a [step preset](/guide/dashboard#add-step-menu). Works for every step type; disabled while the editor is empty.                                                                                                                                                                                                                                   |
| **Convert to prompt file** | Moves the prompt text into a new `.prompt.md` file under `.ctrlyoke/prompts/`, opens it, and replaces the text with a reference to the file. When the prompt is already a file reference, the button reads **Open prompt file** instead.                                                                                                                                                                    |
| **Delete step**            | Shown while you edit an existing step. Deletes it (for the final step, disables it), after asking unless you turned delete confirmations off. Off while the step is running.                                                                                                                                                                                                                                |

The step actions (**Save as preset**, **Convert to prompt file** and **Delete
step**) sit at the right end of the header, with Delete last. On a narrow
editor they fold into one **… Step actions** menu in the same place. When only
one of them applies, it stays a plain button. On a very narrow editor the menu,
now **… Editor actions**, also takes **Execution mode** (a submenu with the
current choice checked) and **Respect .gitignore**, above a divider.

The footer's **Cancel** and **Update** sit at its right edge while you edit a
step, with **Update** where **Run** is for a new prompt.

**Reply to Step** in a step's menu starts a new prompt that resumes that step's
session. A banner above the editor reads **Replying to _harness_ session …**
until you send the prompt or cancel the reply.

## Completions

Type a trigger character to open a completion list. Matching is fuzzy, so you
can type a few letters from anywhere in a name, and the matched letters are
bold in each row.

| Trigger | Offers                                                                                                                                                                  |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@`     | Files and folders in the workspace. Type a `/` to narrow to a folder; a folder name that isn't at the workspace root, like `@backlog/`, matches anywhere in the path.   |
| `#`     | Symbols from the language servers, as `#sym:` references. In VS Code, the current selection in each visible editor appears first, as a `#selection:` reference.         |
| `~`     | `diff` (unstaged changes), `staged`, your stashes, and recent commits. Typing searches full commit messages and hashes beyond the most recent 50, newest first.         |
| `$`     | `previous`, `previous:`, `all`, `step:`, `finalStep`, `allFinalStep`, `parent:`, and the `preCondition:` / `endCondition:` script output fields.                        |
| `!`     | The names of your [secrets](/workflows/secrets). Values are never shown.                                                                                                |
| `/`     | `/skill:` and `/mcp:`, then the skills and registered MCP servers you can attach. Only at the start of a line or after a space, so `src/` and `./` don't open the list. |

Press `Tab` or `Enter` to accept a completion and `Esc` to close the list. With
no list open, `Tab` inserts a tab character.

## Reference chips {#chips}

By default (`ui.atomicContextReferences`), a reference in the editor collapses
into a compact chip that shows just the file, folder, commit or step name, with
an icon for its kind. A chip behaves like a single character: the arrow keys
skip over it, and `Backspace` or `Delete` removes the whole reference.

A reference stays as plain text while you're typing it, and becomes a chip
when you type a space, pick a completion or move the cursor away. To see the
completions for a chip again, put the cursor right after it and press
`Ctrl+Space`. Backspacing through other text up to a chip leaves it a chip, so
the next `Backspace` removes the whole reference.

- Click or tap a chip to open what it points to.
- Right-click or long-press a chip for **Go to Reference**, **Copy Reference**
  and **Send as Plain Text**. **Send as Plain Text** wraps the reference in
  backticks, so it is sent as written instead of expanded (see
  [Writing references literally](/workflows/context-files#writing-references-literally)).

Right-click or long-press anywhere else in the editor for **Cut**, **Copy**,
**Paste**, **Select Word**, **Select Line**, **Select All** and **Recent
Prompts**. Selecting and then pressing `Backspace` is the quick way to clear
text on a phone. **Select Word** takes the whole run of text around the cursor,
so it selects a complete reference such as `@src/app.ts` at once.

### Recent prompts {#recent-prompts}

**Recent Prompts** lists the last 15 prompts you ran, queued or steered from
the editor, newest first, in every workflow. Choose one to put it back in the
editor, for example to send a prompt you queued in the wrong workflow again in
the right one. If the editor holds unsent text, including edits to an existing
step that have not been updated, that text is added to the list before it is
replaced, so you can switch back to it. The list is kept per
dashboard: the VS Code panel and each browser have their own.

To take back a step that is still waiting in the queue, use **Move to Editor**
or **Send as Steer** in its [step menu](/guide/dashboard#step-menu).

Turn the setting off to edit references character by character. They then
show as underlined links; `Ctrl+Click` (`Cmd+Click` on macOS) opens one. Web
addresses, such as `www.example.com`, open the same way whatever the setting, or with **Open Link** in the right-click
menu.

## Problems the editor flags

The editor checks the prompt as you type and underlines anything that won't
work. Hover an underline to see why, and use its quick fix where there is one:

- a file, folder, selection or symbol that doesn't exist, with **Change to …**
  suggestions for a close match
- a `$step:` number or `$previous:` count that reaches past the earlier steps,
  or `$endCondition:` outside a retry prompt
- a <code v-pre>{{name}}</code> placeholder the workflow doesn't define, with
  **Add "name" to workflow vars** (see [Variables](/workflows/variables))
- a misspelled word, with spelling suggestions and **Add "word" to
  dictionary** (see [Spelling](#spelling))

A reference that fails at run time warns and the step runs anyway, unless
`execution.contextResolutionFailure` is `fail`.

## Slash commands

A prompt beginning with a harness command such as `/run-tests` is sent in one
of three forms:

- A bare command, such as `/run-tests`, is sent as written.
- A short, single-line command with arguments, such as `/run-tests ui`, is sent
  verbatim when it passes the harness's inline-input check and the step adds no
  context, agent, skill or secret.
- A command with longer or multi-line text, unsafe inline characters, or
  attached context is sent as `/run-tests follow the instructions in
@prompt.1.md`; the prompt file contains the complete text and attachments.

In the last form, the command receives the instruction line as its arguments,
not the original text. This works well for skills that read the prompt file,
but a command that parses arguments strictly may not accept it. Keep arguments
short and on one line when the command needs them verbatim.

### Spelling {#spelling}

The editor spell checks prose in US English. References, placeholders, code,
link targets and all-caps words are skipped, and a camelCase word is checked
one part at a time.

To stop a word being flagged, pick **Add "word" to dictionary** from its quick
fixes. The word is saved to your user
[`spelling.words`](/reference/settings#spelling-words) and the underline
clears in every open editor. **Add "word" to workspace dictionary** saves it to
the workspace's `.ctrlyoke/settings.json` instead, so everyone who opens the
project shares it. Both lists apply together.

A word saved in lowercase matches any capitalization, so `ctrlyoke` also
accepts `Ctrlyoke`. A word with a capital letter matches only exactly:
`GitHub` does not accept `github`.

**Settings → General → Spelling** lists the words for each scope, where you can
add or remove them, and turns spell check off with
[`spelling.enabled`](/reference/settings#spelling-enabled).

## Pasting images {#images}

Paste an image from the clipboard (PNG, JPEG, GIF or WebP, up to 15 MB), with
the keyboard or the right-click menu's **Paste**, and
ctrlyoke saves it to `.ctrlyoke/attachments/` as
`pasted-image-<hash>.<ext>`, then inserts an `@` reference to it at the cursor.
Pasting the same image again reuses the same file. The folder is git-ignored.

While the image is being saved, a **Pasting image…** chip with a progress bar
holds its place. You can keep typing. Press `Backspace` after the chip to drop
the image from the prompt. If the browser dashboard loses its connection,
ctrlyoke sends the image again when it reconnects. You can't run, append, or
update the prompt, or send it as a steer, until the image is saved.

A chip that reads **Image not saved** means the page reloaded before the save
finished. Delete the chip and paste the image again.

Every harness receives images natively. The model you pick must accept images.
See the [compatibility matrix](/harnesses/compatibility).

<!-- SHOT D10: pasting a screenshot into the prompt editor, the "Pasting image…" chip turning into an @pasted-image reference -->

## Dropping files {#dropping-files}

In the VS Code panel, hold `Shift` while dragging files or folders from the
Explorer or Finder / File Explorer. Without `Shift`, VS Code handles the drag.
In the browser dashboard, drag files without holding a key.

In the dashboard, drag a file link in the Output pane into the prompt editor.
Drag a reference chip to move it within the editor; hold `Alt` on macOS or
`Ctrl` elsewhere to copy it. These drags do not need `Shift`. Dragging inside
the dashboard needs a mouse or trackpad.

A file or folder dragged from the VS Code Explorer that is inside the workspace
becomes an `@` reference to its path. A file dragged from Finder / File Explorer
does not include its path, so ctrlyoke saves a copy, even when the file is in
the workspace. For a workspace file, drag it from the VS Code Explorer or type
`@` and its path.

Copies go in `.ctrlyoke/attachments/<hash>/<original name>`. The folder is
git-ignored, and ctrlyoke stores the same file only once.

Files dragged from Finder / File Explorer or into the browser dashboard can be
up to 15 MB. A file outside the workspace dragged from the VS Code Explorer can
be up to 32 MB. Empty files and folders outside the workspace are refused. Any
file type is accepted, though whether the agent can read it depends on the
harness and model.

Dragging a VS Code editor tab or text from a VS Code editor is not supported.

## Keyboard shortcuts

| Keys                      | Action                                |
| ------------------------- | ------------------------------------- |
| `Ctrl+Enter`              | **Run** a new prompt                  |
| `Ctrl+Shift+Enter`        | **Append** a new prompt               |
| `Alt+Enter`               | Steer the running step                |
| `Alt+Shift+Enter`         | Run in parallel with the running step |
| `Ctrl+Alt+Shift+Enter`    | Run in a new workflow                 |
| `Ctrl+F`                  | Find and replace in the prompt        |
| `Ctrl+Z` / `Ctrl+Shift+Z` | Undo / redo                           |
| `Ctrl+Space`              | Open the completion list              |

### Formatting and editing {#formatting-and-editing}

On macOS, use `Cmd` for `Ctrl` and `Option` for `Alt` in these.

| Keys                   | Action                                                       |
| ---------------------- | ------------------------------------------------------------ |
| `Ctrl+B`               | Bold                                                         |
| `Ctrl+I`               | Italic                                                       |
| `Ctrl+K`               | Insert a link, or select the URL of the link you're in       |
| `Ctrl+E`               | Inline code, or a code block when several lines are selected |
| `Ctrl+Shift+E`         | Code block around the selected lines or the current line     |
| `Ctrl+/`               | Comment or uncomment with `<!-- -->`                         |
| `Tab` / `Shift+Tab`    | Indent / unindent the selected lines or list item            |
| `Ctrl+L`               | Select the line                                              |
| `Alt+Up` / `Alt+Down`  | Move the line (add `Shift` to copy it)                       |
| `Ctrl+Shift+K`         | Delete the line                                              |
| `Ctrl+D`               | Select the next match of the selection                       |
| `Ctrl+Shift+L`         | Select every match of the selection                          |
| `Ctrl+Alt+Up` / `Down` | Add a cursor above / below (`Alt+Click` adds one anywhere)   |

Press a formatting key again to remove the formatting. References inside code
are sent as plain text and never expanded.

Comments are still sent to the agent, and references inside them still expand.

`Tab` stays in the editor. To move focus out with the keyboard, press `Esc`, then
`Tab` or `Shift+Tab` within two seconds.

See [Adding steps: Append and Run](/guide/dashboard#adding-steps-queue-and-run)
for what **Run** and **Append** do in each workflow state.

### Find and replace {#find-and-replace}

`Ctrl+F` (`Cmd+F` on macOS) opens a find bar in a strip above the text,
styled like the output pane's. It shows the match count and has buttons for
**Match case**, **Match whole word** and **Use regular expression**. Click the
chevron on its left to show the replace row. The workspace file editor uses the
same find bar.

| Key                     | Action                       |
| ----------------------- | ---------------------------- |
| `Enter` / `Shift+Enter` | Next / previous match        |
| `Alt+Enter`             | Select every match           |
| `Enter` in **Replace**  | Replace the current match    |
| `Ctrl+Alt+Enter`        | Replace all (in **Replace**) |
| `Esc`                   | Close the find bar           |

## The footer quick pickers {#quick-pickers}

The footer under the editor holds quick pickers for the step's most-used
properties:

| Picker             | Sets                                                                                                                                                                                                                                      |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Harness**        | The step's harness. Its badge shows the harness's usage percentage (see [Usage and stats](/guide/usage-and-stats)), and its tooltip says whether the CLI is installed. Changing it also clears the step's model and additional arguments. |
| **Model**          | A model from the harness's list.                                                                                                                                                                                                          |
| **Agent**          | An agent file to run the step as (see [Agents and skills](/workflows/agents-and-skills)).                                                                                                                                                 |
| **Skills**         | Skills to attach.                                                                                                                                                                                                                         |
| **Permissions**    | The tool permission mode.                                                                                                                                                                                                                 |
| **Resume Session** | Whether to resume a session, and which one: **Inherit**, **Resume** with an optional session ID or step number, **New Session**, or **Final Step Session**. See [Session management](/workflows/session-management).                      |

Each picker starts at **Inherit (…)**, naming the value the step gets from the
workflow or your defaults. An icon is dimmed while the step inherits, and
highlighted once the step has its own value. Pick **Inherit** again to remove
the override. On a narrow dashboard the pickers show only their icons, and on
the narrowest the **Agent** and **Skills** pickers are hidden; set those from
the [properties drawer](#properties) instead.

A picker changes only the prompt you are writing. Its popup is titled **Prompt
Harness**, **Prompt Model**, and so on, to make that clear, and the next prompt
starts again from the workflow's value. To change the value the workflow gives
every step, open its [properties panel](/workflows/properties-panel). Each
popup's **Inherit** row ends in a pencil button, **Edit workflow value**. It
closes the popup and opens the panel on the matching tab: **Harness** for the
harness, model, agent, skills, execution mode, and resume session, and
**Permissions** for the permission mode. For a read-only workflow, such as a
deleted one or one another process is running, the pencil reads **Show workflow
value** and the panel opens read-only. The inheriting fields in the
[properties drawer](#properties) have the same pencil.

The model and additional arguments belong to one harness. When a step runs on a
different harness from the workflow, these pickers show **Default (…)** instead.
The step then uses the settings default for its own harness, not the workflow's
value. See
[Steps on another harness](/workflows/yaml-format#steps-on-another-harness).

In a harness list, hover a harness you never use and click its eye icon to hide
it. **Show hidden** at the bottom of the list brings hidden harnesses back into
view, each with an eye icon to unhide it.

## The prompt properties drawer {#properties}

**Properties** at the left of the footer opens the full set of step
properties, and the footer's pickers give way to its tabs: **Harness**,
**Definitions**, **Validation**, **MCP**, **Hooks** and **Permissions**. They match
the [workflow properties panel](/workflows/properties-panel), but apply to this
step only:

| Tab             | Step fields                                                                                                      |
| --------------- | ---------------------------------------------------------------------------------------------------------------- |
| **Harness**     | Harness, model, agent, skills, additional arguments, execution mode and Session controls                         |
| **Definitions** | The workflow variables and presets this step uses (see [below](#definitions-used))                               |
| **Validation**  | Pre-condition, end condition and error behaviour, plus a **Dry Run Step** button (see [Dry Run](/guide/dry-run)) |
| **MCP**         | The MCP servers attached to this step                                                                            |
| **Hooks**       | Hook commands for this step                                                                                      |
| **Permissions** | Permission mode, granted secrets, and the allowed and denied tool lists                                          |

Every field inherits until you change it. **Reset all to inherit** (the
circular arrow in the drawer header) clears every override on the step.

A model, agent or skill the step names but the workspace doesn't have, such as
a model the harness no longer lists, is marked with a warning under the field.

**Additional arguments** completes the flags of the selected harness's CLI as
you type, read from its `--help` output, and suggests values for flags that
take one. They are added before ctrlyoke's own permission flags.

### Definitions used {#definitions-used}

A step can't define variables or presets; the workflow does. The step's
**Definitions** tab lists the ones it uses instead:

- each `{{name}}` variable in the step's prompt, script or properties, with
  its current value. **Edit** opens the variable on the workflow's
  Definitions page; a variable the workflow doesn't define reads **not
  defined**, and **Define** adds it there with an empty value;
- the condition presets its pre-condition, end condition or script source
  refers to;
- the worktree preset an inline sub-workflow's worktree refers to;
- for a [linked step](#linked-steps), its step preset.

Each preset has **Edit**, which opens it on the workflow's Definitions page.
**Open workflow definitions** opens that page. While several steps are
selected, the tab lists nothing.

## Linked steps {#linked-steps}

A step added from a [step preset](/workflows/end-conditions#step-presets) stays linked to it.
Selecting one shows a banner, **Linked to preset 'name'**, with these actions:

- **Edit preset** opens the preset in this editor. Saving it updates every
  linked step that hasn't started.
- **Params** changes the values the step gives the preset's params. The step
  stays linked and its text is rebuilt from the preset.
- **Unlink** turns the step into an ordinary step with the same content, as one
  undoable edit.

While a step is linked, its prompt, harness, model, conditions and every other
preset field are read-only. Its name, colour and enabled toggle stay editable,
and **Update**, **Run** and **Append** keep the link. A step that has started
reads **From preset 'name'** and keeps the text it ran. If you rewind it to run
again, **Relink** makes it follow the preset once more, as long as the workflow
still defines that preset.

The drawer's [Definitions](#definitions-used) tab lists the step preset along
with the variables and presets the step uses.

## Editing several steps at once

Select several steps in the steps panel (`Ctrl+Click` or `Shift+Click`) and the
editor switches to bulk mode: the label reads **N steps selected**, and the
pickers and drawer change every selected step at once. A field whose value
differs between the steps shows **(mixed)**; leave it that way to keep each
step's own value. **Update** applies the changes.

## Related

- [Context references](/workflows/context-files)
- [The dashboard](/guide/dashboard)
- [Workflow properties panel](/workflows/properties-panel)
- [The terminal](/guide/terminal)
- [Secrets](/workflows/secrets)
