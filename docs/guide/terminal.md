# The terminal

The **Terminal** tab beside **Output** holds the live terminals of a workflow:
the harness's own terminal UI for each interactive step, and any shells you
open yourself. Interactive steps run there so you can watch the harness work,
answer its questions, and type to it mid-step.

![The Terminal tab showing OpenCode's own terminal UI after an interactive step answered a question about the project, with its prompt box and status line at the bottom. The tab rail on the right lists the step's AI terminal, marked with the OpenCode icon and step number 1, and a pwsh shell](/screenshots/terminal-ai-and-shell-tabs-1112x614.png)

## Interactive and headless {#interactive-and-headless}

Each step runs in one of two execution modes:

- **Interactive** (the default, `defaults.executionMode`) starts the harness's
  terminal UI in a real terminal on the **Terminal** tab. You can type into it
  at any time.
- **Headless** runs the harness in the background with no terminal. Its output
  appears only on the **Output** tab.

The headless session ends when the agent ends its turn, so background commands
are stopped with it. ctrlyoke warns in the step output when it detects unfinished
background work; agents should wait for long-running commands in the foreground.

Both modes fill the **Output** tab: ctrlyoke reads the harness's session log
or output stream and renders replies, tool calls and diffs the same way. Set
the mode for a workflow in [Workflow Properties](/workflows/properties-panel),
or for one step with the execution-mode button in the
[prompt editor](/guide/prompt-editor) header or `executionMode` in the
workflow file. Pre-conditions and end conditions always run headless.

When a step starts, the dashboard switches to the tab that shows it: **Terminal**
for an interactive step, **Output** for a headless one. Turn
`ui.autoFocusOutputOnExecution` off to stay on the tab you're looking at.

The CLI picks its own default from whether it has a terminal; see
[Headless and interactive mode](/cli/ctrlyoke#headless-and-interactive-mode).

## Terminals in the tab

There are two kinds of terminal:

- **AI terminals** run a step's harness. ctrlyoke opens one when an interactive
  step starts, labelled with the step's number and name.
- **Shells** are ordinary terminals. A shell starts in the folder the
  workflow's steps run in: its [worktree](../workflows/worktrees.md) when the
  run uses one, otherwise the workspace folder. If that worktree has since been
  removed, the shell starts in the workspace folder. **New Terminal** in the
  tab's toolbar opens one. Opening the **Terminal** tab when the
  workflow has no terminal at all starts a shell for you. The shell is your
  system default unless `terminal.shellExecutable` names another.

With more than one terminal, a rail on the right lists them, AI terminals
first and then shells. Click one to show it, or click its trash icon to close
it. You can't close the terminal of a step that is still running. Drag the
rail's edge to resize it, or narrow it to a column of numbered icons.

Right-click (or long-press) in a terminal for **Copy**, **Paste**, **Clear**,
**Interrupt** (sends `Ctrl+C`) and **Close Terminal**. The **−** and **+**
buttons in the toolbar change the font size (8–24 px, `terminal.fontSize`).

Some harnesses draw their own selection; Claude Code is one of them. When you
select text in one, the harness copies it to the clipboard of the device
you're using, even in a browser on another computer. Right-click **Copy** then
copies what the harness copied last. To make an ordinary terminal selection
there instead, hold Option (macOS) or Shift (other systems) while you drag.

The tab title gets a pulsing dot while a terminal in the workflow is running.
If you are looking at an earlier run of a workflow that is running now, the
tab reads **Terminal · Live Run N**: the terminals always belong to the run
that is executing, not the one on screen.

## Typing to a running step

Click into an AI terminal and type, exactly as you would in the harness on its
own. What you type during a step is recorded in the output as a **User
message**. You can also send text from the prompt editor with **Send Steer
Message** in the Run menu (see
[The Run menu](/guide/dashboard#the-run-menu)).

## What happens when a step ends

A finished interactive step leaves its terminal open, with its session still
live, so the next step can continue the same conversation:

- **Reuse running terminal** (`execution.reuseRunningTerminal`, on by default) types the next
  step's prompt straight into the terminal holding the session it resumes,
  instead of starting the harness again. That terminal doesn't have to be the
  previous step's: a step that resumes an earlier conversation, for example
  after you continue a run from an earlier step, is typed into that
  conversation's terminal if it is still open. This only happens when the step
  is interactive, uses the same harness, and doesn't change anything the
  harness only reads at start-up: the model, permissions, hooks, MCP servers,
  additional arguments or secrets. Otherwise ctrlyoke starts a new terminal.
- A step that starts a **new session** (`resumeSession: false`), or changes one
  of those start-up properties, gets a terminal of its own beside the old one,
  so both conversations stay open. When a new terminal resumes a session that
  another terminal still holds, that older terminal is closed first and its tab
  removed, because a harness session can only be open in one place and the new
  terminal continues the same conversation.
- A headless step between two interactive steps closes the terminal, so the
  next interactive step starts a fresh one.

The terminal also stays open when the workflow finishes, so you can keep
talking to the harness or continue the run later. Anything that happens in it
after the step ended, such as your messages and the harness's replies and tool
calls, still appears in that step's output. When it lands below another step's
output, it is labelled with the step it belongs to. Terminals close on their own only
in these cases, and a strip at the bottom of an ended terminal says why:

| Message                                        | Why the terminal closed                                                               |
| ---------------------------------------------- | ------------------------------------------------------------------------------------- |
| **Process closed — step complete**             | A parallel member finished, or `execution.closeTerminalOnComplete` is on.             |
| **Process closed — worktree released**         | The run used a [worktree](/workflows/worktrees), which is released when the run ends. |
| **Process closed — replaced by a new session** | The terminal was closed to make way for a later step's terminal.                      |
| **Process stopped**                            | You stopped the run.                                                                  |
| **Process closed**                             | You exited it, or the workflow was closed.                                            |

To exit a finished workflow's terminal yourself, right-click the workflow in
the workflow list and choose **Exit Terminal**. **Exit All Idle Terminals**
does the same for every workflow that isn't running or paused. ctrlyoke sends
the harness Ctrl+C so it quits, then ends the process. The session stays
resumable. Exiting also releases a
[named worktree that the terminal kept reserved](/workflows/worktrees#held-by-open-terminal).

Turn on `execution.closeTerminalOnComplete` to close every AI terminal when its
work is done. That also turns terminal reuse off, since there is no terminal left
to type into. Both settings are under **Terminal Behavior** on the **Terminal** tab of Settings.

### Background work

In interactive mode, Claude Code, Copilot, Antigravity, Qwen Code and OpenCode 2
can start work in the background, such as a long test run, a background subagent or a
Claude Code workflow, and end their turn while it runs. ctrlyoke notices this and
keeps the step running until the background work finishes and the harness has
dealt with its result, instead of moving on to the next step too early. While
it waits, the output shows a row like **Stop hook received — step kept running
until 1 background task finishes**, with each task's name and command. There
is no time limit on the wait; `execution.maxPromptTimeoutSec` still applies,
and **Stop** ends it.

On OpenCode 2, the wait also covers a subagent's own work. A subagent can
start a background command and finish its reply while the command runs, and
OpenCode then tells the main session the subagent is done. ctrlyoke keeps the
step running until the subagent has picked up that command's result and
finished its follow-up turn too.

## Several devices on one terminal

When the same workflow is open in more than one place, such as VS Code and a
phone, only one of them controls each terminal: its keyboard input goes to the
harness and its window size sets the terminal's size. The others show a
**View Only** badge and mirror the terminal at the controller's size. Click
**Take Control** on any device to move control there.

When the controlling device disconnects, for example because you closed the app
on your phone, a device that is showing the workflow takes control. If no one
types in the terminal there before the first device reconnects, control goes
back to that device when it opens the workflow again, so you don't have to
click **Take Control** each time you reopen the app.

Every device shows the same terminal tabs. Closing a terminal on any device,
controlling or not, closes it everywhere, and an ended terminal stays open
everywhere until someone closes it. A device that opens the workflow later
also gets the ended terminals, with their most recent output.

A browser that reconnects catches up on whatever changed while it was away:
it replays the most recent output of each terminal (50 KB by default,
`terminal.replayBufferKb`), shows terminals that ended in the meantime as
ended, and drops terminals that were closed.

## On a phone or tablet

In the browser dashboard on a touch screen, a control bar under the terminal
gives you the keys a phone keyboard lacks: **Ctrl** (applies to the next key
you press), **Esc**, **Tab**, the arrow keys and **Enter**. The **...** button
(**More shortcuts**) opens more: `Shift+Tab`, `Ctrl+C`, `Ctrl+Z`, `Ctrl+L`, `Ctrl+R` and
`Ctrl+A`.

<!-- SHOT D14: the mobile terminal control bar under a running Claude Code terminal on a phone, plus the layout editor in Settings → Terminal -->

Customise it under **Settings → Terminal → Mobile Control Bar**:

- **Mobile control bar** (`terminal.mobileControlBar`): **auto** shows the bar
  only in the browser dashboard on a touch device; **always** and **never**
  override that.
- Drag keys to reorder the bar and the shortcut list, move a key between them,
  or hide it. **Reset to default** restores the built-in layout. The layout is
  saved as `terminal.mobileBarLayout`, whose `bar`, `popup` and `hidden` lists
  hold key IDs such as `key:esc`, `modifier:ctrl` and `shortcut:ctrl-c`. See
  the [settings reference](/reference/settings#terminal-mobilebarlayout) for
  every ID.
- **+ Add shortcut** creates your own: give it a label, then click the
  keyboard button and press the key combination, or type the sequence in
  escape notation such as `\x1b[1;5A` or `\t`. Pressing a key captures any
  combination of Ctrl, Alt and Shift with letters, Enter, Tab, Backspace,
  Space, the arrow and navigation keys, and F1 to F12. A combination that
  older terminals cannot send, such as Shift+Enter or Ctrl+Shift+C, is
  captured in the CSI u form (`\x1b[13;2u`) that modern terminal apps read.
  Cmd and Windows-key combinations are not captured, because terminals have
  no way to send them. Custom shortcuts are saved in
  `terminal.mobileCustomShortcuts`.

## Terminal settings

The **Terminal** tab of Settings also sets the font size, line height,
scrollback, cursor style, the shell, and whether macOS **Option** acts as
**Meta**. See the [settings reference](/reference/settings#terminal) for each
one. To have a screen reader read the terminal, turn on
[**Terminal screen reader mode**](/guide/accessibility#terminal) in
**Settings → General**.

## Related

- [The output pane](/guide/output)
- [The prompt editor](/guide/prompt-editor)
- [Session management](/workflows/session-management)
- [Parallel steps](/workflows/parallel-steps)
- [Browser dashboard](/guide/remote-dashboard)
