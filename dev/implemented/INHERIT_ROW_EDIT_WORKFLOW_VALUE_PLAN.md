# Inherit Row "Edit Workflow Value" Plan

**Status:** Implemented (§1–§3). §4 (post-send toast) was deferred to
`dev/rejected/POST_SEND_WORKFLOW_VALUE_TOAST_PLAN.md`.

Replaces the rejected Prompt/Workflow scope in
`dev/rejected/QUICK_PICKER_IMPROVEMENTS_PLAN.md` (built in `597a50f99`, reverted in
`f3449edfc`). Read its "Why it was rejected" section first. This plan keeps the editor footer
pickers step-only and teaches users where a workflow-wide change belongs.

## Problem

The editor footer looks like a chat composer, and in chat tools the model picker under the input
box sticks for the rest of the conversation. A ctrlyoke user picks a harness and model in the
footer, sends a prompt, starts the next one, and finds the footer back on the workflow's harness:
the pick only changed that one step.

The fix is not to make the footer edit the workflow (rejected), but to make two facts obvious:

1. A footer pick changes only this prompt.
2. The workflow's value lives in Workflow Properties, and there is a direct way to get there.

## Design

### 1. Name the scope in the popup title

Footer popup headings name the scope: **Prompt Harness**, **Prompt Model**, **Prompt Agent**,
**Prompt Skills**, and the same for the other footer pickers that have a heading.

"Prompt" rather than "Step": the footer is used while writing a new prompt, which is not a step
yet, and the drawer it matches is already called Prompt Properties. The trigger buttons' tooltips
follow the same wording ("Prompt harness: …").

### 2. A pencil on the Inherit row

The `Inherit (…)` row gets a pencil button titled **Edit workflow value**. Clicking it closes the
popup and opens Workflow Properties on the property's page.

- **Where it sits:** in the column where other rows show their hover-only hide (eye-closed)
  button. The Inherit row can never be hidden (`DEFAULT_NON_HIDEABLE` in `CustomSelect.tsx`
  includes `INHERIT_DEFAULT_OPTION`), so that column is free on this row.
- **Always visible,** not hover-only. The users who most need it are the ones who don't know to
  look for it.
- **Built once.** Add an optional `onEditInherited` prop (with its tooltip text) to `CustomSelect`
  and the matching prop to `SkillsSelect`, and render the pencil there. `HarnessDropdown` draws
  its own Inherit row (it does not render through `CustomSelect`), so it takes the same prop and
  renders the same pencil on that row. The button itself is one shared component used by all
  three. Every select with an Inherit row then gets it by passing the prop, instead of each picker
  drawing its own button:
  - the footer pickers: Harness (`HarnessDropdown`), Model, Agent, Skills, Context (Resume
    Session), Permissions, and Execution Mode;
  - the Prompt Properties drawer's selects that inherit from the workflow.
- **The row stays a single option.** The pencil click must not also select Inherit
  (`stopPropagation`, as the eye button does). Keyboard users need to reach it too; copy the eye
  button's handling inside the list's arrow-key navigation rather than adding a new pattern.
- **Target page:** harness, model, agent, skills, execution mode, and resume session open
  `DRAWER_PAGES.HARNESS`; permissions opens `DRAWER_PAGES.PERMISSIONS`.

**Opening the panel.** Generalize the existing `uiStore.openWorkflowDefinitions({ mobile })` into
one action that takes a page (for example `openWorkflowPropertiesPage(page, { mobile })`). It sets
`workflowPropertiesActivePage` and then either `mobileWorkflowPropsOpen: true` or
`settingsCollapsed: false`. Keep `openWorkflowDefinitions` as a thin caller or migrate its users.
The `revealWorkflowVariable`/`revealConditionPresets` actions show the nonce pattern if the panel
later needs to scroll to or focus a control.

**Focusing the control** (opening the Harness dropdown itself) is out of scope. Opening the right
page is enough for now; `dev/backlog/HIGHLIGHT_UI_CONTROL_PLAN.md` is the place to add a highlight
later, through its `HIGHLIGHT_SURFACES`.

**Cases to handle:**

- **Narrow layout:** both property panels are hidden by default, so this is the layout the
  feature matters most in. The pencil must close the footer popup before opening the drawer, so
  that the popup's click-outside handling and the drawer don't conflict. Test this first.
- **Read-only workflow** (CLI-watched, deleted, system, a started inline workflow whose settings
  are locked): hide the pencil, or open the panel read-only. Prefer opening it, since seeing the
  value is still useful. Make sure the tooltip doesn't promise an edit the panel will refuse.
- **Inside a sub-workflow:** the Inherit value may come from the parent workflow. The pencil
  opens the sub-workflow's own properties, which is what the panel shows there. The tooltip can
  stay the same.
- **Bulk edit:** the Inherit row appears there too, and the pencil works the same way.

### 3. Show the workflow's harness on the Workflow Properties entry points

The control that opens Workflow Properties shows the workflow's harness icon, so the workflow's
value is visible from the main view and matches the icon in the Inherit row.

- **Narrow layout:** the right pull tab in `MobileFooterNav` shows the harness icon beside its
  settings icon. Tapping it still opens the drawer, and tapping it again closes it. There is no
  workflow harness quick picker and no second-tap popup.
- **Wide layout:** the collapsed Workflow Properties `PanelBar` (in `WorkflowPropertiesPanel`)
  shows the same icon.
- **Order:** the settings (sliders) icon names the control, so it comes first, and the harness
  icon shows its value, so it follows: "Workflow Properties: Claude Code". In the wide collapsed
  bar, the harness icon goes below the settings icon, which stays right under the collapse
  chevron, level with the other panel bars' icons. On the narrow pull tab, it goes to the right
  of the settings icon, so the order matches the wide bar's (top to bottom becomes left to
  right).
- **Which harness:** the workflow's effective harness: its own value, the inherited layer inside
  a sub-workflow, or the settings default. Use the `effectiveHarness` the panel already passes to
  its Harness tab icon (`SegmentedTabBar`'s `harnessIcon`), so the pull tab, the collapsed bar,
  and the drawer's Harness tab always match.
- **Always full strength.** Don't dim it when the value comes from the defaults; that would bring
  back the "inherited or not" puzzle the rejected design had.
- **Model is not shown.** "Claude Code · Opus" doesn't fit; the harness alone is enough to show
  that the workflow has its own setting.
- **Size:** the pull tab is sized to line up with the Run button above it (`PULL_TAB_WIDTH` in
  `MobileFooterNav.tsx`: 54px, or 83px with the Run menu chevron). The extra icon must fit inside
  that width, not widen the tab.
- **Pull-tab tap keeps the last page.** Only the pencil forces a page. Forcing Harness on every
  pull-tab tap would get in the way of someone working in Permissions.

**Open: balance.** Two icons on the right pull tab and one on the left (Steps) may look lopsided.
Build it and judge it on screen before deciding. If it looks wrong, options are: the harness icon
replacing the settings icon on the tab (the drawer header still names Workflow Properties), or a
matching second icon on the Steps tab (for example the step count).

### 4. Optional later: post-send toast

After a send, if the step's harness or model differs from the workflow's effective value, show a
toast: "Sent to **Codex** for this step only. New prompts use **Claude Code**, the workflow's
harness." Its action is **Edit workflow value**, going to the same place as the pencil. This
reaches users who never open the popup a second time. Use a `dedupeKey`, stop after a few
appearances or offer "Don't show again", and fire only for harness and model, so users who set
step values on purpose are not nagged. Ship it separately from steps 1–3, if at all.

## Not doing

- A Prompt/Workflow switch in the footer pickers (rejected, see above).
- A workflow harness quick picker, in the header or on the pull tab. The drawer's Harness page is
  one tap away, and a second picker would duplicate it.
- Changing the footer trigger's styling. It keeps showing what this step will send with.

## Affected components

| Component                                                                                                     | Change                                                                             |
| ------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `components/shared/CustomSelect.tsx`, `SkillsSelect.tsx`                                                      | Optional `onEditInherited` pencil on the Inherit row.                              |
| `components/shared/HarnessDropdown.tsx`                                                                       | Same prop; renders the shared pencil on its own Inherit row.                       |
| `components/editor/{Harness,Model,Agent,Skills,Context,Permissions,ExecutionMode}QuickPicker.tsx`             | "Prompt …" headings and tooltips; pass `onEditInherited` with the right page.      |
| `components/editor/PromptPropertiesDrawer.tsx`                                                                | Pass `onEditInherited` on its inheriting selects.                                  |
| `store/uiStore.ts`                                                                                            | One page-taking "open Workflow Properties" action, replacing the per-page variant. |
| `components/layout/MobileFooterNav.tsx`, `components/layout/WorkflowPropertiesPanel.tsx` (collapsed PanelBar) | Workflow harness icon on the entry points.                                         |

## Tests

- `CustomSelect`/`SkillsSelect`: the pencil renders only with `onEditInherited`, only on the
  Inherit row; clicking it calls the handler without selecting Inherit; it is reachable by
  keyboard.
- Each footer picker: the heading reads "Prompt …", and the pencil opens Workflow Properties on
  the right page in both the wide (`settingsCollapsed: false`) and narrow
  (`mobileWorkflowPropsOpen: true`) layouts, closing the popup.
- `MobileFooterNav` and the collapsed `PanelBar` show the workflow's effective harness icon, and
  it changes when the workflow harness changes; a pull-tab tap keeps the last page.
- Read-only workflow: the pencil follows whichever behavior step 2 settles on.

## Docs and changelog

- `docs/guide/prompt-editor.md`: the footer pickers change only the prompt; the pencil leads to
  the workflow's value. `docs/workflows/properties-panel.md`: the harness icon on the pull tab and
  the collapsed bar.
- `CHANGELOG.md`: the footer pickers have shipped, so the new heading wording and the pull-tab
  icon go under **Changed**, and the pencil under **Added**. Check the latest `v*` tag first, as
  `CLAUDE.md` describes.

## Progress

### Done

- 2026-12-18: first orchestrator pass. Read the code; corrected design §2 (`HarnessDropdown`
  draws its own Inherit row, so it renders the shared pencil itself).
- Round 1, reviewed 2026-12-18:
  - §2 foundation (4cd4ec11e): `uiStore.openWorkflowPropertiesPage(page, { mobile })` replaces
    `openWorkflowDefinitions`; `InheritEditButton` and `onEditInherited`/`editInheritedTitle`
    on `CustomSelect`, `SkillsSelect`, and `HarnessDropdown`, tested in
    `InheritEditButton.test.tsx`.
  - §3 harness icon (bbee003f2, merged in 6542ad96e): `useWorkflowEffectiveHarness` feeds the
    pull tab, the collapsed `PanelBar` (`extraIcon`), and the Harness tab.
  - §1/§2 footer pickers (f5b395b21): "Prompt …" headings and tooltips; every picker passes
    `useOpenWorkflowValue(page, close)` (`hooks/useOpenWorkflowValue.ts`).
  - §2 drawer (8749dcf7b): the pencil on every inheriting select, bulk edit included.
  - Docs and CHANGELOG (bd9e028ef).
  - Review fixes (0fbd86d6e): the read-only check called hooks conditionally, and copied the
    panel's logic. It is now `useIsWorkflowPropertiesReadOnly`, shared with
    `WorkflowPropertiesPanel`. The footer pickers had passed the footer's own width (<768px) as
    the mobile flag, so in the wide layout the pencil could open the hidden mobile overlay. The
    hook now reads `useIsMobile` itself. Also: restored the shortcut hint on both entry-point
    tooltips, built their label in one place (`useWorkflowPropertiesHarnessLabel`), and moved the
    "Prompt" wording on Execution Mode from the trigger's accessible name to the popup heading.
    That rename had broken five `EditorSection` tests.
  - Checked on the dev host: narrow (420px) and wide (1100px) both close the popup and open the
    right page; the pull tab with two icons looks balanced (§3 "Open: balance" settled: keep it).

- Round 2, reviewed 2026-12-18:
  - Footer picker tests (a02e75e78): `footerPickerWorkflowValue.test.tsx` checks all seven
    pickers' "Prompt …" heading, target page, popup closing, and layout (wide, narrow, and a
    narrow footer in a wide app); `useOpenWorkflowValue.test.tsx` covers close-before-open and
    the read-only **Show workflow value** tooltip.
  - Entry-point tests (aff1aa14a): the pull tab, `PanelBar`'s `extraIcon`/`extraIconLabel`, and
    the collapsed Workflow Properties bar follow the effective harness (own value and settings
    fallback) and keep the shortcut hint; a pull-tab tap keeps the last page.
  - Full `npm test` passed (extension 12113, UI 7120, packaging).
- Final check, 2026-12-18: every §1–§3 requirement, the Tests section, and the docs and
  CHANGELOG items checked against the code. Spec complete.

### Next

- Nothing for this spec. §4 (post-send toast) moved to
  `dev/rejected/POST_SEND_WORKFLOW_VALUE_TOAST_PLAN.md`, to build separately if at all.

### Decisions

- **Read-only workflows:** the pencil stays visible and opens the panel (which already renders
  read-only). Its tooltip reads **Show workflow value** instead of **Edit workflow value** when
  the workflow is read-only, so it never promises an edit the panel refuses.
- **Mobile flag:** `useOpenWorkflowValue` reads `useIsMobile()`, the breakpoint `App` lays out
  with, instead of taking it from callers. A footer's `isNarrow` is its own width, not the layout.
- **Execution Mode accessible name** stays "Execution mode" (it doubles as the header menu row);
  only the popup heading says "Prompt Execution Mode".
