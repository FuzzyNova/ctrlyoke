# Quick Picker Improvements Plan

**Status:** REJECTED (2026-12-18). The title-bar heading and bottom `Show hidden` placement
shipped (`8e8468375`) and stay. The Prompt/Workflow target scope was built in full in
`597a50f99` and reverted in the next commit, before release.

## Why it was rejected

The goal was sound: a user who picks a harness and model in the footer, sends a prompt, and
then writes the next one finds the footer back on the workflow's harness, because the picker
only changed that one step. Making the pickers edit the workflow fixed that trap but created a
worse one. Building it showed why:

- **The footer pickers belong to the step editor.** They show what this step will run with.
  Adding a workflow scope gave each picker two jobs, and the footer button could only show one
  of them.
- **The button can't show the scope and the value at once.** It showed the value this step
  sends with and where that value comes from (step, workflow, or defaults), not the scope the
  popup edits. So the `W` badge stayed on while the switch was on `Prompt`, and a new workflow's
  button looked dimmed, as if it were inheriting, while the switch was on `Workflow`.
- **A step override turns a workflow edit into a no-op.** On the `Workflow` target, picking a
  harness for a step that has its own changes the workflow, but the step still sends with its
  own harness, so the pick appears to do nothing. Explaining that needs yet more popup text.
- **The scope is hidden, remembered state.** What a pick changes depends on a switch the user
  may have flipped long ago, saved across reloads. The `Alt+Shift+H`/`M` shortcuts edit whichever
  scope is remembered without showing it first.
- **It needed a first-time hint to explain itself.** That is a sign that the control does not
  explain itself. The hint also stretched the popup to one long line on first open.
- **It made the footer inconsistent.** Permissions, Resume Session, and Context stayed
  step-only, so some pickers had a scope switch and others did not.
- **The `W` badge cannot be localized**, and an icon badge would still have the problems
  above.
- **There was no good way back to the default.** A `Use Global` title-bar action used a
  different word from the rest of the UI, which says "default", and it repeated the Workflow
  Properties panel, which already resets values to the defaults. It was removed, which left no
  reset in the picker at all.

## Direction instead

Planned in `dev/backlog/INHERIT_ROW_EDIT_WORKFLOW_VALUE_PLAN.md`. Keep the footer pickers
step-only, and teach the right place for a workflow-wide change: the Workflow Properties panel.

- Name the scope in each popup's title, for example **Prompt Harness** or **Step Harness**, so
  it is clear from the start that a pick sets only this step's value.
- Give the `Inherit (...)` row a pencil button titled "Edit workflow value". It goes in the
  column where other rows have their hide (eye) button; the Inherit row can't be hidden, so that
  column is free. The pencil opens the Workflow Properties panel on the property's tab. Once
  `dev/backlog/HIGHLIGHT_UI_CONTROL_PLAN.md` exists, it can also highlight the control.

The post-send toast described under "Related" below is a separate idea. Its action could open
the same panel instead of writing the workflow value itself.

The `useWorkflowPropertyUpdater` and `useIsWorkflowPropertiesReadOnly` extractions from
`WorkflowPropertiesPanel` were reverted along with the rest. They are good refactors on their
own and can be cherry-picked from `597a50f99` if they become useful.

The plan below is kept as it was before implementation, as the record of the design.

> **2026-10-10 audit:** `FooterQuickPicker` already has a `heading` prop rendered as a
> popup title bar, and every footer picker passes one (Harness, Model, Agent, Skills,
> Permissions, Context). `CustomSelect` and `SkillsSelect` inline mode already render the
> hidden-options toggle below the scrollable list. Marked steps 2 (heading part) and 3 done.
> Still open: `target`/`onTargetChange`/`actions` on the shell, the
> `useWorkflowPropertyUpdater` extraction (workflow writes still live inline in
> `WorkflowPropertiesPanel.tsx`, ~20 `UPDATE_WORKFLOW_PROPERTY` posts plus
> `setUndoWorkflowProperties` near `:811`/`:831`), target-aware pickers, and
> workflow-override trigger styling. `PermissionsQuickPicker`, `ContextQuickPicker`,
> `ExecutionModeQuickPicker` and `StepColorSwatch` were added to the footer since this
> plan was written; they are out of v1 scope per Non-Goals.
>
> Last reviewed against code: 2026-10-26 (still accurate; no target-scope work has landed).
>
> **2026-12-18:** Default-target rule decided (see "Default target"). The original "Prompt by
> default" choice is replaced by remembered per-picker targets, which also brings Resume
> Session and Permissions into scope as fixed `Prompt` labels. The narrow layout drove this
> decision: there, both property panels are hidden by default, so the footer pickers are the
> only harness control a new user sees, and a step-only harness change snaps back after the
> first send.

## Goal

Make the editor footer quick pickers useful for the two common property-editing scopes:

- **Prompt**: one-off overrides for the selected prompt.
- **Workflow**: defaults for the whole workflow, used by all prompts that inherit.

The quick pickers should stay compact in the footer, but the opened popup should clearly state what property is being edited and which scope the edit targets.

## UX Position

The concept is good, but only if the target scope is explicit inside the popup.

The current footer behavior makes sense for narrow, fast prompt overrides. The user problem is that workflow-level properties are often the more common operation: a workflow can run several prompts on one harness/session, then switch the whole workflow to another harness for the next block of prompts. For that usage, forcing every change through `WorkflowPropertiesPanel` makes the nearby quick pickers feel less useful than their placement suggests.

The risk is accidental broad edits. A quick picker in the prompt editor naturally feels local to the selected prompt, so workflow edits need visible framing:

- The popup title must name the property, for example `Harness`.
- A segmented target control must be visible near the title: `Prompt` / `Workflow`.
- The trigger label should indicate workflow-scope edits when possible, so the user can tell that a workflow value is active even when the selected prompt is inheriting.
- Changing the target should update the list semantics immediately. In workflow mode, there is no `Inherit` row because workflow values inherit only from global settings, not from the prompt.

## Decisions

### Target scope

Use a two-option segmented control in the popup title area:

- `Prompt`
- `Workflow`

Do not use a checkbox or toggle switch. A binary switch would be physically compact, but it makes the meaning less scannable and increases the chance that users edit the wrong scope.

### Default target (decided 2026-12-18)

**Each picker remembers its own target, and the editor mode never changes it.** A picker opens
on the target it was last set to, whether the editor is composing a new prompt or editing a
queued step. Nothing switches the target except the user flipping the segmented control.

Starting targets, before the user has flipped anything:

| Picker            | Starting target | Why                                                                                                                                                         |
| ----------------- | --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Harness and Model | `Workflow`      | A harness change usually holds for several prompts in a row. As a step-only change it is lost after one send, and the picker snaps back to the old harness. |
| Agent and Skills  | `Workflow`      | They draw their options from the harness and usually change along with it.                                                                                  |
| Resume Session    | `Prompt`        | "Start a fresh conversation for this one prompt" is the common use; the workflow's auto-resume should take over again afterwards.                           |
| Permissions       | `Prompt`        | Loosening permissions for the whole workflow from a footer control is the riskiest broad edit; it must be a deliberate flip.                                |

Rules:

- **Harness and Model share one target.** A harness change cascades to the model, and a step
  model picked against the workflow harness, or the reverse, would be confusing. One stored key
  covers both; flipping either flips both. Agent and Skills keep their own targets.
- **Persist the targets in `uiStore` (`quickPickerTargets`, keyed by a `FOOTER_PICKERS`-style
  const).** Add the key to the `persistedFields` list, alongside `hiddenDropdownOptions`, so the
  choice survives reloads. It is a UI preference, not a setting, so it does not go in
  `settings.json`.
- **Bulk edit is always `Prompt`.** Show the target as a fixed scope label instead of the
  segmented control.
- **The scope is visible in every popup.** Every picker's title bar names its scope. Pickers
  that support both targets show the segmented control; the rest show a fixed `Prompt` label.
  Since no change can be made without opening the popup, the scope is in view at the moment of
  every edit. That is the protection against an unintended broad edit, not the default.
- **The Harness popup shows a one-time hint** the first time it opens on the `Workflow` target:
  "Changes the harness for this workflow. Choose Prompt to change only the next step." It is
  dismissed for good the first time it is closed (persisted the same way). This covers users who
  have only ever used the picker on queued steps.

Rejected: **choosing the target from the editor mode** (`Workflow` while composing a new prompt,
`Prompt` while editing a queued step). The target would change under the user. Someone who has
only used the picker to edit queued steps would change a workflow default the first time they
use it on a new prompt, without having touched the control. It also cannot express a per-picker
habit, such as Resume Session always for one step and Harness always for the workflow.

Rejected: **resetting to the starting target after every send.** A user who flips Harness to
`Prompt` once and then sends several prompts would get `Workflow` again on the next prompt.
That is the same snap-back this plan exists to remove.

### Inherit behavior

Prompt target:

- Show the existing `Inherit (...)` row.
- Selecting `Inherit` clears the prompt-level property.
- The inherited value resolves from workflow first, then global settings.

Workflow target:

- Hide the `Inherit` row.
- Include explicit values only.
- For properties that support an explicit none state, keep that row:
  - Agent: `None`
  - Skills: `None`
- Clearing a workflow override back to global settings should be a separate affordance, not another `Inherit` row. Use a small title-bar action such as `Use Global` or a reset icon with a tooltip.

### Sub-workflows

Drilled into a sub-workflow, the pickers behave as they do at the top level: `Workflow` edits
the sub-workflow and `Prompt` edits a step inside it. The remembered target is the same one
everywhere; a sub-workflow does not keep a target of its own. Two things differ:

- **What a cleared value falls back to.** An inline workflow's values layer under its parent's
  (`settingsStore.inheritedWorkflowProperties`), so on the `Workflow` target the reset action
  reads `Use parent's` instead of `Use Global`, and the `Prompt` target's `Inherit (...)` row
  resolves step → sub-workflow → parent chain → global settings. Take the baseline from the
  same inherited layer `WorkflowPropertiesPanel` uses, not a second resolver.
- **A started sub-workflow.** Opening a sub-workflow step that has already started shows its run
  (an `INLINE_FRAME_MODES.RUN` frame). Its settings are editable
  (`dev/implemented/EDITABLE_RUNNING_SUB_WORKFLOW_SETTINGS_PLAN.md`), so the `Workflow` target writes
  them like any other run-mode settings edit, and pending steps use the new values. Only the keys
  that lock once a sub-workflow starts are refused: `worktree`, its name, and a file
  sub-workflow's `trustedExternalRoots`. Nothing is disabled in a run-mode frame for the other
  keys.

### Title bar

Add title-bar support to `FooterQuickPicker`, not to every picker separately.

The shared shell should support:

- `heading`: display title, for example `Harness`, `Model`, `Agent`, `Skills`. **Done** — already a prop on `FooterQuickPicker` and passed by every footer picker.
- `target`: current target scope.
- `onTargetChange`: callback for changing between prompt/workflow.
- optional `actions`: right-aligned small buttons such as reset-to-global.

This keeps sizing, border, and layout consistent across quick pickers.

### Show hidden placement

**Done (`8e8468375`).** `Show hidden` renders at the bottom in inline/drop-up `CustomSelect` and `SkillsSelect` usage, giving the structure:

1. title bar
2. scrollable options
3. `Show hidden` footer bar

If a future dropdown opens downward, the placement should still remain at the bottom for consistency.

## Affected Components

| Component                                              | Planned role                                                                                         |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| `FooterQuickPicker.tsx`                                | Own popup title bar, target segmented control, and optional title actions.                           |
| `HarnessQuickPicker.tsx`                               | Support prompt/workflow targets and remove `Inherit` in workflow mode.                               |
| `ModelQuickPicker.tsx`                                 | Same target behavior; model list depends on the effective harness for that target.                   |
| `AgentQuickPicker.tsx`                                 | Same target behavior; keep explicit `None`.                                                          |
| `SkillsQuickPicker.tsx`                                | Same target behavior; keep explicit `None`/empty selection semantics.                                |
| `CustomSelect.tsx`                                     | Done — inline `Show hidden` bar already renders at the bottom.                                       |
| `SkillsSelect.tsx`                                     | Done — inline hidden toggle already renders at the bottom.                                           |
| `WorkflowPropertiesPanel.tsx`                          | Extract reusable workflow-property update helper so quick pickers can preserve undo behavior.        |
| `uiStore.ts`                                           | Persisted `quickPickerTargets` (Harness and Model share one key) and the one-time Harness hint flag. |
| `ContextQuickPicker.tsx`, `PermissionsQuickPicker.tsx` | Show a fixed `Prompt` scope label in the title bar (no toggle in v1).                                |

## Data and Undo Requirements

Prompt target writes use the existing `editorStore.setProperty()` path.

Workflow target writes must use the same workflow-property update behavior as `WorkflowPropertiesPanel`:

- update `settingsStore.workflowProperties`
- post `MESSAGE_TYPES.UPDATE_WORKFLOW_PROPERTY` to the extension
- call `workflowStore.setUndoWorkflowProperties()` after the update so undo/redo tracks workflow-property edits correctly
- preserve dependent updates, for example changing harness should also update model and additional args consistently with the workflow panel

Avoid duplicating the workflow update algorithm inside every quick picker. Extract a small shared hook, for example:

```typescript
useWorkflowPropertyUpdater();
```

It should expose targeted helpers like:

- `updateWorkflowProperties(updates)`
- `setWorkflowHarness(harness)`
- `setWorkflowModel(model)`
- `setWorkflowAgent(agent)`
- `setWorkflowSkills(skills)`

## Trigger Label Rules

The footer trigger should keep showing the effective value, but its active styling needs to distinguish prompt overrides from workflow values.

Recommended v1:

- Prompt override: active accent styling, same as today.
- No prompt override but workflow override exists: subtler active styling or a compact `W` badge.
- Pure global inherited value: dimmed/default styling.

This avoids making inherited workflow configuration look like an accidental prompt override.

## Implementation Steps

1. **Refactor workflow updates**
   - Extract a shared webview hook/utility from `WorkflowPropertiesPanel` for workflow-property updates and undo synchronization.
   - Update `WorkflowPropertiesPanel` to use it.

2. **Add quick picker title shell**
   - ~~Extend `FooterQuickPicker` with `heading`~~ (done), then add the optional target control and optional title actions.
   - Keep current props backward-compatible while migrating each picker.

3. ~~**Normalize hidden-option footer placement**~~ — done in `8e8468375`.

4. **Implement target-aware harness picker**
   - Add `Prompt`/`Workflow` target state.
   - Use prompt update path in prompt mode.
   - Use workflow update path in workflow mode.
   - Hide `Inherit` in workflow mode.
   - Preserve harness-dependent model/additional-args reset behavior.

5. **Implement target-aware model, agent, and skills pickers**
   - Apply the same shell and target behavior.
   - Ensure model options resolve against the right harness for the selected target.
   - Keep explicit `None` semantics for agent and skills.

6. **Add tests**
   - `FooterQuickPicker` renders the target selector (heading and bottom `Show hidden` are already covered).
   - Each quick picker writes to prompt properties in prompt mode.
   - Each quick picker writes to workflow properties and syncs undo state in workflow mode.
   - Each picker opens on its starting target; a flipped target survives a send, a switch between new-prompt and edit mode, and a reload; flipping Harness also flips Model; bulk edit always uses `Prompt`.

## Non-Goals

- Editing global settings from quick pickers.
- Adding target controls to every footer picker immediately if a picker has complex behavior not covered here.
- Replacing the full workflow and prompt property drawers. Quick pickers remain fast-access controls, not complete configuration panels.
- A `Workflow` target for Resume Session and Permissions in v1. Both start on `Prompt` and show it as a fixed scope label; add the toggle later if users ask for it.
- Changing the shared settings icon of the Prompt Properties button and the Workflow Properties pull tab. They open the same tab set at two scopes, the open panels' headers name the scope, and a badge on a 16px pull tab would be noise. The popup's scope label and the post-send toast do the teaching.

## Related: post-send toast for a step-only harness

Independent of the target control, and worth shipping first. After a send, if the step's
harness or model override differs from the workflow's effective value, show a toast: "Sent to
**Codex** for this step only. New prompts still use **Claude**, the workflow default." Its action
is "Use Codex for this workflow", which goes through `useWorkflowPropertyUpdater` (step 1). Until
that hook exists, the action opens Workflow Properties: the pull-tab drawer in the narrow layout,
the panel otherwise. Use a `dedupeKey`, stop after a few appearances or offer "Don't show
again", and fire only for harness and model, so users who set step overrides on purpose are not
nagged.

## Open Questions

- Should workflow target be disabled when no workflow file is loaded, or should it still update the in-memory workflow defaults for a new unsaved workflow?
- ~~Should the quick picker target default to `Workflow` when the selected prompt has no prompt override but the workflow already has an override?~~ Settled: each picker remembers its own target and never switches on its own. See "Default target".
- On the `Workflow` target while editing a queued step that has its own harness override, the trigger shows the step's value but the popup edits the workflow's. Should the popup point out that "this step overrides it", with a one-click clear?
- Is a `W` badge enough for workflow-level active styling, or should the trigger title include `Workflow Harness: ...` for better accessibility?
