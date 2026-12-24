# Separate the Folders You Can Open from the Folders Agents Get

**Status:** Implemented 2026-12-23. See [Progress](#progress).
**Priority:** P2

**Builds on:**

- [`ALLOWED_EXTERNAL_FILE_ROOTS_PLAN.md`](ALLOWED_EXTERNAL_FILE_ROOTS_PLAN.md)
- [`TRUSTED_ROOTS_SCOPE_REFACTOR_PLAN.md`](TRUSTED_ROOTS_SCOPE_REFACTOR_PLAN.md).
  This plan reverses its 2026-09-02 decision not to add
  `defaults.trustedExternalRoots`. See "Why the earlier decision changes".

## Problem

### 1. The browser viewer cannot open any file outside the workspace

Agents often write scratch files, such as screenshots, to a private temp
folder and then read them. Clicking that file's chip in the browser dashboard
fails with "Path not allowed":

- `HostedWorkspaceViewerService.trustedRoots` holds only the workspace roots
  and ctrlyoke's own runtime worktrees. It never reads
  `permissions.trustedExternalRoots`, so trusting the folder does not help.
- The viewer never offers to trust a folder. The VS Code panel does, through
  `PromptEditorSupportService.handleOpenFile`.
- `WorkspaceViewerHeader.getWorkspaceFilePath` strips the leading slash and
  adds the workspace name, so `/private/tmp/x.png` is shown as
  `ctrlyoke/private/tmp/x.png`. The path itself is resolved correctly as
  absolute; only the label is wrong.
- Back goes to the file's parent folder, which is rejected too
  ("Path is not allowed").

### 2. One list answers two different questions

`permissions.trustedExternalRoots` decides both what the user can open from the
dashboard and what every Inherit workflow gives its harness (`--add-dir`, or
OpenCode's `external_directory`). Those sets differ in practice:

- **To open:** many folders, such as `~/.claude`, `~/.copilot`, and scratch
  folders.
- **To give agents:** few, such as one shared documents folder.

Harness config folders show why this matters. An agent that can edit
`~/.claude` can change the hooks and settings of later sessions, so wanting to
read those files yourself should not hand them to every agent.

## Goals

- Open, view, and edit files in trusted external folders from the browser.
- Open a one-off external file without permanently trusting its folder.
- Keep a long list of folders to open and a short default list for agents.
- Keep current behavior for anyone who does not set the new default.

## Non-goals

- **Containment.** With `sandbox` off (the shipped default), an agent's shell
  can reach anything the user's account can. These settings control what
  ctrlyoke hands to the harness. The docs and UI text must say so.
- Per-step roots. They stay workflow-level, for the reasons in the scope
  refactor plan.
- Git, search, or language servers in external folders.

## Design

### Two settings

| Setting                            | Question it answers                               |
| ---------------------------------- | ------------------------------------------------- |
| `permissions.trustedExternalRoots` | Which external folders can I open?                |
| `defaults.trustedExternalRoots`    | Which do agents get when a workflow sets no list? |

`defaults.trustedExternalRoots` (new) accepts:

| Value             | UI label            | An Inherit workflow gets       |
| ----------------- | ------------------- | ------------------------------ |
| `"all"` (default) | All folders I trust | Every trusted folder, as today |
| `["/path", …]`    | Custom              | Exactly this list              |
| `null`            | None                | No external folders            |

Example: open many folders, give agents one.

```json
{
  "permissions": {
    "trustedExternalRoots": ["/Users/me/.claude", "/Users/me/.copilot"]
  },
  "defaults": {
    "trustedExternalRoots": ["/Users/me/Shared Documents"]
  }
}
```

Rules:

- A list or `null` means the same as that value written in a workflow file. A
  list replaces the trusted list; it does not add to it.
- **Everything given to agents by default can also be opened by the user.** The
  openable set is the trusted list plus an effective default list, so a folder
  never has to be entered twice.
- The workflow field is unchanged: omitted is Inherit, a list is Custom, and
  `null` is None. The workflow schema needs no new field, but its
  descriptions must change: they say an omitted field inherits every trusted
  folder, and that a trusted folder never needs a separate approval.

### Inherit is resolved live, not copied into the run

Most defaults are copied into a run when it is created
(`populateSettingsDefaults`). This one should not be:

- Removing a folder should take effect at the next step, including in runs that
  already exist.
- A copied list would look like a list the workflow requested. It would need
  approval under the workflow's identity, and would become pending again if the
  default later changed.

Inherit already resolves live today, so an omitted field stays omitted in the
run file and the resolver applies the default. Do not add this setting to
`RUN_SETTINGS_SNAPSHOT_FIELDS`. As a result, changing the default also changes
existing Inherit workflows; the setting's description must say this.

A harness process keeps the folders it was started with. With
`execution.reuseRunningTerminal` on, the next step can run in the same process,
so a changed folder set must count as a reason to start a new one, the way a
changed `sandbox` does. `CliIntegration.haveExternalRootsChanged` compares the
folders the process was launched with to the current ones, in any order. Qwen Code
is exempt because it is never given the folders.

### Split the resolver

Replace `ConfigurationUtils.getEffectiveApprovedExternalFileRoots` with two
functions, so every caller has to choose:

- `getUserOpenableExternalRoots(workspaceIdentity)`
- `getAgentExternalRoots(workspaceIdentity, workflow?)`

| Call site                                                         | Uses                        |
| ----------------------------------------------------------------- | --------------------------- |
| `PromptEditorSupportService.handleOpenFile`, opening prompt files | User                        |
| `PromptLinkProvider`                                              | User                        |
| `HostedWorkspaceViewerService` (new)                              | User                        |
| `HarnessAdapterUtils.getWorkspaceDirs`                            | Agent                       |
| `HarnessIntegration.getApprovedExternalRoots`                     | Agent                       |
| `PlatformAdapter.getApprovedExternalFileRoots` (both hosts)       | Agent                       |
| `cli.ts` and execution preview                                    | Agent                       |
| Attachment token counts and prompt-file validation                | Agent (see details)         |
| `ContextMenuReferenceCommands` ("Add … to prompt")                | Agent                       |
| `WorkflowLibraryHandlers.analyzeSaveBundle`                       | Agent                       |
| `DashboardSettingsSync.handleBrowseAndAddExternalRoot`            | Agent (Custom's start list) |
| `getPendingWorkflowExternalFileRoots` (what skips approval)       | Agent                       |

Three details:

- `HarnessAdapterUtils.getWorkflowExternalRootsContext` returns `undefined`
  when a workflow has no usable source path, and callers then fall back to the
  base set. That fallback must apply the default too, or None leaks there. Such
  a workflow can still say what it wants: `null` gives it no folders, and a list
  gives it only the listed folders that the default already gives, because
  there is no identity to record an approval under. A workflow that was never saved
  as a file does have an identity; see "Approval rules".
- Token counts and validation must match execution. An `@` reference to a
  folder the user can open but the agent does not get must not look attached.
- The attachment token counts in `PromptEditorSupportService` never pass the
  viewed workflow today, so they already disagree with a workflow whose list is
  Custom or None. Stage 3 must pass it.
- Prompt **files** are different. ctrlyoke reads them itself, and execution
  resolves them with the default folders only, whatever the workflow's list says
  (`PromptFileParser`, `PromptFileResolutionOptions`). `handleFileRefValidation`
  checks prompt files, so it must keep doing the same and must not pass the
  workflow. The error `PromptFileResolver` gives for a blocked file must name
  the setting that would allow it.

### Approval rules

**A workflow's list.** Today a listed folder skips approval if the user already
trusts it. That is unsafe once the trusted list means "folders I can open": a
downloaded workflow could list `~/.claude` and get it without a prompt. New
rule: **a listed folder skips approval only if the default already gives it to
agents.**

| Default | Listed folders that skip approval                  |
| ------- | -------------------------------------------------- |
| `"all"` | Any folder in the approved trusted list (as today) |
| A list  | Folders in that list                               |
| `null`  | None                                               |

**Editing the list approves only what the edit adds.** Adding a folder in Workflow
Properties is the user's approval of that folder. Folders that were already listed
keep their state, and undo or redo approves nothing. Otherwise a downloaded
workflow's folder that the user left undecided or denied would be approved by any
other edit to the list.

**A workflow that was never saved as a file** has approvals too. Its identity is its
lineage folder (`.runs/<workflowKey>`), which stays the same from the draft to every
run. The path of the working copy does not work: it changes with each run. Every
place that records, checks, or uses an approval must derive the identity the same
way, also when a working copy is run by its path (`ctrlyoke run <working copy>`).
`resolveWorkflowTrustSourcePath` is the one place that decides this. When the user saves the workflow as a file, the approvals of the folders it
lists move along, but they never replace a decision already recorded for that file.
An imported run starts with no approvals.

**Set as default** in Workflow Properties writes only the folders that the workflow's
agents get now. A listed folder that is undecided or denied is left out, and a message
names it. Otherwise one click on a downloaded workflow's list would give a denied
folder to every workflow that inherits.

The dashboard's **Run** button follows the pending folders, so every change that can
alter them must refresh it: the workflow's list, the user's or workspace's default,
and the trusted list.

Recorded workflow decisions stay valid. Apply the rule in both
`getPendingWorkflowExternalFileRoots` and the approved-set filter of the agent
resolver, or one will prompt while the other grants.

**A workspace's default.** A committed `.ctrlyoke/settings.json` must not widen
what the user gives agents. Add the setting to `SENSITIVE_WORKSPACE_SETTINGS`
as a `value` entry:

- `null` and an empty list never need approval.
- A list is covered when the user's own settings already give agents every folder
  in it: the user's default list, or the user-scope trusted folders when that
  default is `"all"`. Folders approved only for the workspace don't count, so the
  worst case is one extra question.
- `"all"` is covered only when the user's effective default is `"all"`.
- Anything else waits for approval, and the user's value applies until then.

This reuses the existing VS Code prompt, `ctrlyoke trust-workspace-settings`,
and the CLI gate. The prompt must show each path in full, escaped with
`escapeUntrustedDisplayText`.

### Opening external files in the browser

**Server.** Resolve external paths separately from `trustedRoots`. Widening
that getter would also enable delete, move, search, and git.

| Operation                     | Workspace | Trusted folder | Opened once |
| ----------------------------- | --------- | -------------- | ----------- |
| View file, raw media          | Yes       | Yes            | Yes         |
| Watch for changes             | Yes       | Yes            | Yes         |
| Edit and save                 | Yes       | Yes            | No          |
| List folder                   | Yes       | Yes            | No          |
| Create, delete, move, copy    | Yes       | No             | No          |
| Search, git, language servers | Yes       | No             | No          |

- Compare real paths, so a symlink cannot leave a trusted folder and `/tmp`
  matches `/private/tmp` on macOS. One helper does this for the server and the VS
  Code panel; `evaluateFileAccess` compares text only, so the panel would ask
  again for `/tmp/x` after the user trusted `/private/tmp`. On a file system that
  ignores case, `/Users/me/docs` and `/Users/me/Docs` are the same folder, both here
  and in the check for a sensitive folder. Workspace folders are matched the same way,
  and `/System/Volumes/Data/Users` on macOS counts as `/Users`.
  `resolveExternalRealPath` is the one place that decides this.
- An external file's viewer path is its absolute real path with forward
  slashes. `toViewerPath` returns `../../` paths for these today. The user-scope
  `settings.json` follows the same rule.
- Saving never creates an external file, and it checks for secrets again on the
  server, because the client's read-only state is not a guard.
- The language-server callbacks in `CtrlYokeHostedServer` read and write through
  the viewer service, so they must keep refusing external files.
- Accept only regular files, for reading, saving, and watching. Reading a FIFO would
  hang, and on macOS so does watching one.
- Keep secret redaction: a file with detected secrets stays read-only. This
  matters for harness config folders, which can hold credentials.
- Keep the save conflict check (`baseModifiedAt`).
- Return `external: true`, whether the file is editable (`readOnly`), and whether
  its folder can be listed. The server decides this; a client flag never grants
  access. For an untrusted file that exists, say that approval is required, so
  the client knows to ask for the offer.

**The offer.** For an untrusted path, use the existing `UserInteractionPort`
choice dialog, showing the absolute path:

1. **Open once (read-only).** Grants this exact real path, in memory, until the
   server stops. Listed first because scratch folders are per session, and
   trusting each one fills settings with dead paths.
2. **Trust folder for me.**
3. **Trust folder for this workspace.**

For the trust choices, let the user pick the parent folder or one of its
ancestors. Warn before trusting a filesystem root, the home folder, or a folder
that contains it. Say whether agents will also get the folder, which depends on
the default. These are follow-up questions through the same `requestChoice`
call, so the dialog needs no new controls. Folders come from the file's real
path, or trusting the folder of a symlink would not open its target. A browser
answers these questions, so refuse any answer that was not one of the choices
offered.

The browser reads files over HTTP but answers dialogs over its WebSocket. When
the server says approval is required, the client sends a request message, and
the reply says whether to load the file again. That message must be in
`OFF_QUEUE_MESSAGE_TYPES`: a handler waiting on a dialog inside the router's
shared queue would freeze every other client.

Use the same dialog in the VS Code panel, where Open once simply opens the file
in the editor. `ui.offerTrustForUntrustedFileLinks: false` hides the whole
offer, as it does today.

Remove **Trust for this workflow** from this dialog. File opens never read a
workflow's roots, so the same link asks again next time. On an Inherit workflow
it also copies the user's whole trusted list into the file. Workflow Properties
remains the place to give one workflow a folder.

**"Add … to prompt" needs a different offer.** `ContextMenuReferenceCommands`
shares this dialog today, but there the folder has to reach the agent. Trusting
it only for opening would leave the reference unresolved and ask again next
time. The check uses the folders the workflow in the panel gets
(`getAgentExternalRootsForClient`) and compares real paths. When the folder is
missing, the offer depends on that workflow:

| Workflow in the panel      | Default          | Choices                                                                                        |
| -------------------------- | ---------------- | ---------------------------------------------------------------------------------------------- |
| None, or it inherits       | `"all"`          | Trust folder for me, or for this workspace, as today                                           |
| None, or it inherits       | A list or `null` | **Give agents this folder by default**, and **Give this workflow the folder** if one is active |
| Has its own list or `null` | Any              | **Give this workflow the folder**                                                              |

- It never offers Open once. The folder question, the warning for a sensitive
  folder, and `ui.offerTrustForUntrustedFileLinks` work as in the file dialog.
- **Give agents this folder by default** adds the folder to the user's default
  list. When the workspace sets its own value, that value wins and a change to
  the user's list would do nothing, so the folder goes into the workspace's list
  and the label says so.
- **Give this workflow the folder** starts from the workflow's own list, or from
  the agent default when it inherits, and records the approval. Leave it out
  when the approval cannot be recorded or the list cannot be edited: a workflow
  with no source path, or an inline sub-workflow view.
- The inserted path must be one that a run accepts, also when the user picked the
  file through a link.

**Client.**

- Show the absolute path, without the workspace name, for external files.
- Back lists the parent folder if it is trusted, and otherwise returns to the
  last workspace folder. A folder counts as one only after the server has listed it,
  because a link in the workspace can lead out.
- Hide the actions the server refuses. The server's `external` field decides what is
  external, not the shape of the path: ctrlyoke's runtime worktrees have absolute
  viewer paths and still offer every action.
- The read-only notice must not cover the file's first line.
- A file that changes on disk must reload with the same read-only state. The
  change handler in `WorkspaceExplorerPane` calls `setLoadedFileContent`, which
  makes any reloaded file editable.
- Browser URLs that name an external file go through the same server check.
  Reloading one after an Open once grant has ended shows the offer again.

### Settings and Workflow Properties

- The settings-to-dashboard parity test fails for a setting without a control, so
  the Settings rows ship in the same round as the schema field. Don't add an
  exception for it.
- **Settings → Workflow Defaults → Permissions:** rename the current list
  **Folders you can open**. Below it, add **Folders agents get by default**
  with All folders I trust, None, and Custom. Custom uses
  `TrustedRootsListEditor`. On the User tab it starts from the user's own folders
  only, so one workspace's approved folders don't reach every other workspace.
- **Workflow Properties:** the Inherit label shows the resolved default, such as
  "Inherit (1 folder)" or "Inherit (None)". Switching to Custom starts from the
  folders agents get by default, not the whole trusted list. Apply this to
  `liveTrustedExternalRoots` in `WorkflowPropertiesPanel.tsx` and to
  `DashboardSettingsSync.handleBrowseAndAddExternalRoot`.
- Add the usual **Set as default** button for the workflow field. It leaves out folders
  the workflow has no approval for; see "Approval rules".

## Security notes

- A connected dashboard client can already start a shell, so opening external
  files adds little access. A click is still required, because agents write
  these links and a misleading one should not open or change a file silently.
- The current default is the widest one. It stays because changing it would
  break released workflows that rely on inherited folders.

## Why the earlier decision changes

The scope refactor plan rejected `defaults.trustedExternalRoots` because
`permissions.trustedExternalRoots` already served as the inherited value, so a
second setting would edit the same thing twice. That holds only if the user
wants to open and share the same folders. They are different sets, so they need
different settings.

## Compatibility

- No behavior change while the default is unset (`"all"`), except the changed
  file-open dialog.
- The settings schema gains one optional field. Follow "Changing the schemas"
  in `CONTRIBUTING.md` and run `npm run schema:update`.
- Update the description of `permissions.trustedExternalRoots`, which says its
  folders are passed to the harness. That becomes true only under `"all"`.
- An older ctrlyoke ignores the new setting and gives agents the whole trusted
  list. Mention this in the docs for people who share settings across versions.

## Stages

1. **Split the resolver.** No behavior change; every caller picks user or agent.
   First, so the browser work starts on the right function.
2. **Browser opening.** Separate external resolution on the server, the new
   dialog, the header and Back fixes, and editing in trusted folders. Ships on
   its own.
3. **The new default.** Schema, resolver, approval rules, sensitive workspace
   setting, CLI, and UI. Ship these together: the default without the approval
   rules has the leak described above.

Update `docs/workflows/permissions.md`, `docs/guide/workspace-viewer.md`, the
instruction files that describe trusted roots, and `CHANGELOG.md` with the stage
that changes each behavior.

## Tests

**Opening**

- The server refuses an untrusted file, and opens and saves one in a trusted
  folder.
- Delete, move, copy, search, and git are refused in a trusted external folder.
- A symlink inside a trusted folder that points outside it is refused.
- `/tmp/x` opens when `/private/tmp` is trusted (macOS).
- Open once covers only that file, is read-only, and ends with the server.
- A FIFO or folder requested as a file is refused without hanging.
- The header shows the absolute path, and Back never lands on a refused folder.

**Agent folders**

- For `"all"`, a list, and `null`: the harness arguments, `@` expansion, token
  counts, and dry run all agree.
- With a long trusted list and a one-folder default, the harness gets one
  folder and the user can open all of them.
- A workflow with no usable source path still follows the default.
- Changing the default affects the next step of an existing Inherit run, also
  when that step could have reused the running terminal.
- "Add … to prompt" for an outside file adds the folder to the agent list, and
  the reference then resolves in a run.

**Approval**

- With a list or `null` default, a workflow that lists a trusted folder is
  pending in the dashboard and stops `ctrlyoke run`.
- With `"all"`, the same workflow behaves as it does today.
- A workspace value that widens the user's default is withheld until approved;
  one that narrows it applies at once.
- Switching Inherit to Custom starts from the agent default.
- In a workflow that was never saved, a folder the user adds is approved: **Run** stays
  available, the harness gets the folder, and saving the workflow keeps the approval.
- **Set as default** leaves out an undecided and a denied folder and says so.

## Open questions

- Should a trusted folder allow creating files? This plan says no until someone
  needs it.
- Should the dialog offer to add the folder to the agent default as well? Left
  out to keep opening a file separate from sharing it.

## Progress

### Done

**Round 1** (reviewed 2026-12-23):

- **Stage 1, the resolver split**: d702a4785.
- **Stage 2, the server**: f186966c0. `resolveForViewing()` in
  `HostedWorkspaceViewerService` is the only way to an external file,
  `evaluateExternalFileAccess()` compares real paths, and
  `oneTimeFileGrantRegistry` holds Open once grants.
- **Stage 2, the browser client**: d4856665f. It also added the
  `requestExternalFileAccess` and `externalFileAccessResult` messages, the docs,
  and the changelog entries.
- **Stage 2, the dialog**: 49c0e6a61 and 610c14099, finished in round 2.

**Round 2** (reviewed 2026-12-23; the full `npm test` passes):

- **The dialog**: ee73373a6. `createUserFileAccessCheck()` in
  `UserFileAccess.ts` compares real paths for the VS Code panel and prompt links.
- **The setting, the resolver default, and the workflow approval rule**:
  fe313c036. Runs read the current folders through
  `getCurrentApprovedExternalRoots()`, not the snapshot.
- **Token counts for the viewed workflow**: 56131e54a, without the tests it was
  asked for. See Next.
- **The sensitive workspace setting, CLI gate, and
  `trust-workspace-settings`**: 22731f7b7, without its CLI tests. See Next.
- **The Settings row and Workflow Properties**: 6b9a0d27a.
- **Review fixes**: a link that leads back into the workspace opens without
  asking, and every combination of user and workspace default is tested.

**Round 3** (reviewed 2026-12-23; the full `npm test` passes):

- **The "Add … to prompt" offer**: 8f1ebbc2d. `AgentFolderGrants.ts` adds a folder
  to the default or to one workflow.
- **A new harness process when the folders change**: 91601def6. Its tests were
  missing, so the review added them.
- **The tests round 2 left out**: e613e86a6, merged by hand in 65b7a7780. The
  harness arguments, `@` expansion, token counts, and dry run agree for `"all"`, a
  list, and `null`, and the CLI stops for a folder trusted only for opening.
- **Docs, changelog, schema descriptions, and instruction files**: 123f26564.
- **Review fixes**: cbba9a3b0. The execution plan carries the launched folders, and
  **Run** is enabled again after Browse or "Give this workflow the folder".
- **Which starts ask about a workflow's folders**: 1a2434e5b corrects the schema and
  docs text, and files the gap as a bug. See Decisions.

The review also checked the whole plan against the code and used the real dashboard.
No path gives agents a folder the default withholds, and no operation in the "No"
cells of the table gets through. In the dashboard these worked: both Settings rows
on the Workspace tab with a withheld workspace value, the offer dialog, Open once
staying read-only after a change on disk, saving in a trusted folder, and Back out
of a trusted folder. The gaps found are round 4.

**Round 4** (reviewed 2026-12-23; the full `npm test` passes):

- **Approvals**: 7af93c5fa. An edit approves only the folders it adds, and undo and
  redo approve nothing. A malformed default counts as None everywhere.
  `followExternalRootsApprovalInputs()` keeps **Run** in step with the lists, the
  default, and the approvals, for every client.
- **Letter case**: e372cd7c5. Its tests for the home folder warning were missing, so the
  review added them and simplified the check in e7c06cdc3.
- **The browser viewer**: cdb617e53. The server's `external` field decides the actions,
  also while a file loads, and the read-only notice has its own row.
- **Review fixes**: e7c06cdc3 (Extract to file… never reports folders for an inheriting
  workflow), 91fba5834 (breadcrumb links in runtime worktrees), and 6795aa251 (one
  spelling for every folder, a folder requested as a file, and two wrong docs
  statements about what the dashboard waits for).

The review used the real dashboard for everything that round 3 had not tried, and all
of it worked: the Settings rows on the User tab, approving a withheld workspace value,
the trust choices with the folder question and the home folder warning, Workflow
Properties with undo and redo, **Set as default**, a runtime worktree, and the
read-only list in an inline sub-workflow. It also checked the whole plan against the
code again. No path hands agents a folder without a user action, and no operation in
the "No" cells gets through. The two gaps it found are round 5.

**Round 5** (reviewed 2026-12-23):

- **The last two approval gaps**: 99dfe3e37. A workflow that was never saved is
  identified by its lineage folder, saving it as a file carries the approvals over, and
  **Set as default** leaves out the folders the workflow's agents don't get.
- **Review fixes**: c6bd5dcae. The final check of the whole plan against the code found
  these:
  - `ctrlyoke run <working copy>` asked under one identity and gave the harness folders
    under another, so a denied folder could still reach agents.
  - "Add … to prompt" replaced a panel view of another process's run with a blank
    workflow.
  - Watching a FIFO froze `ctrlyoke server` on macOS.
  - A link in the workspace that leads out showed an empty folder, and Back returned to
    the link.
  - A refused workspace file, such as a binary one, kept the requested spelling of its
    path, so **Delete** and **View File History** failed on it.

The full `npm test` passes with these fixes. They were tested with unit, component, and
integration tests, not in the real dashboard.

### Next

Nothing. The plan is complete. Rounds 2 to 5 must reach a release together.

### Decisions

- The resolver split moved ahead of the browser work.
- The folder choice and the warning are extra `requestChoice` questions, not a
  new kind of dialog.
- Open once grants live in one in-memory registry in the server's process and
  are cleared when the server stops.
- A link to an untrusted _folder_ in the browser is still refused with no offer;
  this plan covers files. In the VS Code panel, folder links keep their offer.
- ctrlyoke's runtime worktrees count as workspace files, so every file action works
  there. Their viewer paths are now absolute. Language features never worked there and
  are filed as
  [`no-language-features-in-runtime-worktrees.md`](../bugs/implemented/no-language-features-in-runtime-worktrees.md).
- A missing external file says "File not found" even in an untrusted folder. A
  connected client can therefore tell whether a file exists, which adds nothing
  to the shell it can already start.
- Prompt-file validation does not take the viewed workflow, because execution
  does not either. An earlier version of this plan said it should.
- The user-scope Custom list never starts with folders that only the workspace
  approved.
- A malformed default gives agents no folders, because it probably meant to
  restrict something.
- When `.ctrlyoke` sits outside the workspace folders and that location is
  approved, agents also get it under `"all"`, but the dashboard's folder count
  leaves it out. Accepted as rare and harmless.
- Sub-workflows and the CLI's `rerun`, `continue`, and `append` start without asking
  about a workflow's undecided folders. They withhold the folder, so nothing leaks,
  and they did so before this plan. Stopping them would change released behavior, so
  it is filed as
  [`pending-workflow-folders-not-asked-outside-run.md`](../bugs/backlog/pending-workflow-folders-not-asked-outside-run.md)
  and is not part of this plan.
- "Add … to prompt" uses the workflow loaded in the panel, also when an older run is on
  screen, as Browse does. When a folder can be given neither by default nor to the
  workflow, nothing is asked and the usual "outside the workspace" warning shows.
- The browser's breadcrumb starts with the workspace name for external folders too.
  It is the link back to the workspace, not part of the path. The header shows the
  absolute path alone.

- `ctrlyoke server` does not watch the settings files, for this or any other setting, so
  a change made by hand or by `ctrlyoke trust-…` shows in an open dashboard only after
  its next update. A run always reads the current values. VS Code does watch them.
- Folders that the old undo bug approved stay approved. They look the same as real
  approvals, so the changelog tells users to check what a borrowed workflow lists.
- An inline workflow cannot declare `trustedExternalRoots`; validation refuses it.
- Decisions that 0.14.0 recorded for a workflow that was never saved are not carried
  over. They were stored under the path of one working copy, so they already ended with
  the next run. The folder is asked about again, and agents don't get it until then.

Open questions for Nathan (nothing is blocked on them):

- Should the browser also offer to trust a folder when a folder link is refused?
- The VS Code panel opens ctrlyoke's own run-state folder without asking. The
  browser shows the offer for it. Should the browser match the panel?
