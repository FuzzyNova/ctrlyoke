# Properties pages redesign: Session on Harness, a Definitions page

**Status:** implemented (2026-12-08; planned 2026-12-07). Lands before stage 2 of
`UNIFIED_PRESET_LIBRARY_PLAN.md`, so the preset catalogs move once.

The workflow properties panel, the step editor's properties drawer and
Settings → Workflow all share one six-page tab set (`DRAWER_TABS` in
`src/ui/webview-react/types/drawerPages.ts`). This plan regroups three of
those pages and keeps the count at six:

| Page                      | Today                                                                                       | After                                                                                                |
| ------------------------- | ------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| **Harness**               | Harness, Model, Agent, Skills, Additional Args, Execution Mode, Worktree, Worktree presets  | the same minus Worktree presets, plus a **Session** group: Resume Session, Session ID, Prior Context |
| **Context → Definitions** | Resume Session, Session ID, Prior Context, Variables                                        | Variables, then a **Presets** group: Condition presets, Worktree presets, Step presets               |
| **Validation**            | pre/end conditions, Condition presets, Step presets, Error Behavior, Quota Guard, Max Steps | pre/end conditions, Error Behavior, Quota Guard, Max Steps                                           |

MCP, Hooks and Permissions are unchanged here. The unified plan adds a
summary line on MCP.

## Problem

- **Resume is a harness setting on the wrong page.** Resume Session and
  Session ID control the harness session, but they sit on Context, so setting
  up a harness means visiting two pages.
- **Presets are spread over two pages and a settings tab.** Condition and
  step presets are on Validation, worktree presets on Harness, and the step
  preset library has its own top-level Settings tab.
- **Validation does two jobs.** It holds the rules a run follows and the
  preset catalogs. Condition presets ended up there only because, until the
  unified plan, a preset had to be checked in before a condition dropdown
  could offer it.
- **Context is the thinnest page.** It has four controls, two of which
  belong to Harness.

## Today's state (verified 2026-12-07)

- **The tab set:** `DRAWER_PAGES`, `DRAWER_TABS` (Context uses codicon
  `book`) and `DRAWER_PAGE_TITLES` in `types/drawerPages.ts`.
  `knownDrawerPageOrDefault` sends an unknown saved page to Harness.
  `DrawerTabBar` renders every tab, in both drawers.
- **Workflow panel** (`components/layout/WorkflowPropertiesPanel.tsx`):
  - Context page: the `DRAWER_PAGES.CONTEXT` branch.
  - `WORKFLOW_PICKER_SHORTCUT_PAGES` maps `WORKFLOW_RESUME` to Context.
  - The variable reveal request (`workflowVariableRevealRequest`) opens
    Context.
  - Worktree presets: a Harness section and its reveal request
    (`worktreePresetReveal`).
  - Condition presets and Step presets: Validation sections.
- **Step drawer** (`components/editor/PromptPropertiesDrawer.tsx`): its
  Context page holds the step's Resume Session, Session ID and Prior Context.
  A step defines no variables or presets.
- **Settings → Workflow** (`components/settings/WorkflowDefaultsSection.tsx`)
  mirrors the tab set:
  - `DefaultsContextPage` holds `defaults.resumeSession` and
    `defaults.priorContext`. Variables have no settings default.
  - `DefaultsHarnessPage` holds `WorktreePresetsCard`.
  - `DefaultsValidationPage` holds the condition presets card.
  - Page titles come from `drawerPageDefaultsTitle` ("<Page> Defaults").
- **The step preset library** is a separate top-level Settings tab
  (`GLOBAL_SETTINGS_TABS.STEP_PRESETS`, `StepPresetsSection`,
  `settingsTabs.ts`, icon `codicon-library`). The Add step menu's **Manage
  presets…** opens it through `landmark:stepPresets.tab`.
- **Settings search** (`settingsCatalog.ts`):
  - two entries have `page: "context"`;
  - preset landmarks are `landmark:harness.worktreePresets`,
    `landmark:harness.defaultWorktreePresets`,
    `landmark:validation.conditionPresets`,
    `landmark:validation.defaultConditionPresets` and
    `landmark:stepPresets.tab`.
- **Icons:** `book` is also the editor's Prior Context picker icon
  (`ContextQuickPicker`). `library` is used on **Open library**, **Manage
  presets…** and the Step Presets settings tab, all of which mean your
  user or workspace settings library.
- **Docs that name the Context page:** `docs/workflows/properties-panel.md`,
  `docs/workflows/variables.md`, `docs/guide/prompt-editor.md`.
- **Shipped:** the properties panel and its tabs were in v0.10.0, so this is
  a **Changed** entry. The Step Presets settings tab hasn't shipped.

## Decisions

1. **The name is "Definitions".** The page holds what a workflow defines
   once and its steps use by name: variables (`{{name}}`), condition and
   worktree presets (`{ use }`), and step presets (`{ preset }`, with
   `STEP_PRESET_REFERENCES_PLAN.md`). It avoids "library", which means your
   user or workspace settings library on every preset row ("From your
   library", **Save to library**, **Open library**). The only nearby use of
   "definition" in the UI is the singular "the definition" in the
   external-change and trust prompts, which reads differently.

2. **The icon is a custom one, `definitions.svg`**: codicon
   `symbol-namespace`'s braces (`{ }`) with codicon `symbol-variable`'s box
   between them. Each source icon alone falls short. The bare braces look
   empty at rail size. The box alone reads as "variables" only. Together
   they say "named things used through `{{var}}`, `{ use }` and
   `{ preset }`".
   - **Not `book`:** the editor's Prior Context picker uses it, and Prior
     Context moves to Harness.
   - **Not `library`:** it means your settings library elsewhere, which is
     the collision decision 1 avoids.
   - **Where it lives:** `src/ui/icons/definitions.svg`, through the existing
     custom-icon pipeline (`scripts/generate-custom-icons.mjs` →
     `static/custom-icons.css`, used as `custom-icon icon-definitions`; see
     `src/ui/icons/README.md`, whose "Current icons" list gains it).
   - **The tab bar change is small.** `SegmentedTabBar` already draws a
     non-codicon icon, the Harness tab's logo, but only by special-casing
     it: a tab with no `codicon` is assumed to be the Harness tab and gets
     `HarnessIcon` (raw SVG imports from `src/ui/icons/harnesses/`). Left
     without a `codicon`, the Definitions tab would show the harness logo.
     So the tab definition (`SegmentedTabBar`'s tab type, which `DrawerTab`
     and the Dry Run tabs share) names its icon explicitly: `codicon`,
     `customIcon` (a class from the custom-icon pipeline, drawn as
     `custom-icon icon-<name>` at the tab size, 20px), or `harnessIcon:
true`. The Harness tab moves to `harnessIcon: true`, which removes the
     special case instead of adding a second one. Existing tabs that set
     `codicon` are unchanged.
   - **It's built in a spike** (stage 0), before the page work.
   - **As drawn (2026-12-07):** the box is not a scaled copy of
     `symbol-variable`'s full-size box, whose 1px stroke would thin to about
     0.4px. It's the 8×6 box that `symbol-variable` draws inside its square
     brackets, at its 1px stroke. The braces are moved 1px out on each side
     (points at x=1 and x=15), which gives the box the same clearance it has
     inside the square brackets. Unmoved, the brace points crowd the box.

3. **The page id becomes `definitions`** (`DRAWER_PAGES.DEFINITIONS`), with
   tab label "Definitions" and title "Definitions". A saved `context` page
   becomes unknown and `knownDrawerPageOrDefault` sends it to Harness, which
   is where its session controls now live. So the existing fallback is the
   right migration, and nothing else is persisted with the id.

4. **Harness gets a Session group** after Execution Mode and before
   Worktree: Resume Session, Session ID, Prior Context, in today's
   controls, with today's pairing of Resume Session and Session ID.
   - `WORKFLOW_PICKER_SHORTCUT_PAGES[WORKFLOW_RESUME]` becomes Harness.
   - The step drawer does the same: its Session group moves to its Harness
     page.

5. **Definitions holds Variables, then a Presets group.** Variables come
   first, as the control used most. Below it, a **Presets** heading holds
   three collapsible sections in this order: **Condition presets** (from
   Validation), **Worktree presets** (from Harness) and **Step presets**
   (from Validation).
   - Each section moves as it is, with its controls, help text and reveal
     behavior. The unified plan then changes what's inside them.
   - The Harness **Worktree** field and the Validation condition fields get
     a small **Manage presets** link to the matching section. The panel's
     **Open library** buttons stay on the section headers and still open
     your settings library.
   - The variable and worktree preset reveal requests open Definitions.

6. **The step drawer keeps the tab.** Steps define nothing, but hiding the
   tab would shift every later icon in the step drawer's rail relative to the
   workflow panel's. Its Definitions page says "Variables and presets are
   defined on the workflow", with **Open workflow definitions** (the
   workflow panel on Definitions). Once step preset references land, it also
   lists what the step uses: its linked preset and the condition presets it
   refers to, each with Edit.
   - **Follow-up (2026-12-08):** the page lists what _every_ step uses, not
     only a linked one: its `{{name}}` variables with their values (**Define**
     for a missing one), condition presets and an inline child's worktree
     preset (`StepDefinitionUses`, titled "Definitions Used"). Hiding the tab
     and moving Definitions last was considered and kept as the fallback.

7. **Settings → Workflow mirrors it.**
   - **Harness defaults** gains `defaults.resumeSession` and
     `defaults.priorContext` in a Session group (from `DefaultsContextPage`,
     which is removed).
   - **A new `DefaultsDefinitionsPage`** holds the three preset library
     cards under a Presets heading:
     - the condition presets card, from `DefaultsValidationPage`;
     - `WorktreePresetsCard`, from `DefaultsHarnessPage`;
     - the step preset library, from `StepPresetsSection`.

     Variables have no settings default, so the page says "Variables are set
     on each workflow" instead of an empty section.

   - **Its title is "Definitions"**, not "Definitions Defaults". It holds
     your preset libraries as well as which presets new workflows start
     with. `drawerPageDefaultsTitle` gets a per-page override.
   - **The top-level Step Presets tab is removed**
     (`GLOBAL_SETTINGS_TABS.STEP_PRESETS`, its `settingsTabs.ts` entry and
     the `GlobalSettingsDrawer` branch). A saved settings tab that no longer
     exists must fall back to a valid one, as drawer pages do: verify this
     and add it if missing.
   - **Manage presets…** opens the step presets card on Definitions.

8. **Settings search** follows the controls. The two `page: "context"`
   entries become `page: "harness"`. The preset landmarks are renamed to
   `landmark:definitions.conditionPresets`,
   `landmark:definitions.defaultConditionPresets`,
   `landmark:definitions.worktreePresets`,
   `landmark:definitions.defaultWorktreePresets` and
   `landmark:definitions.stepPresets`, replacing `landmark:stepPresets.tab`.
   Every `revealGlobalSetting` caller is retargeted. Landmark ids are
   internal, so no compatibility path is needed.

## Stages

### Stage 0: spike, the Definitions icon

1. Draw `src/ui/icons/definitions.svg` (16×16 viewBox, monochrome filled
   paths, as the README requires) from the two codicon sources in
   `node_modules/@vscode/codicons/src/icons/`: the braces from
   `symbol-namespace.svg`, and the box from `symbol-variable.svg` scaled to
   sit between them.
   - Keep the stroke weight matched to the other codicons in the rail, so it
     doesn't look heavier or lighter at 16px.
   - Codicons are CC-BY-4.0. Check that `THIRD_PARTY_NOTICES.md` already
     covers `@vscode/codicons`, and add a line saying this icon is derived
     from two of them if the notice doesn't cover derived works.
2. `npm run generate-custom-icons`, and add it to the README's "Current
   icons".
3. Look at it in the dev host (`npm run dev:host:start` and the hosted
   dashboard), in light and dark themes and at the rail's size, beside
   `coverage`, `mcp`, `symbol-event` and `workspace-trusted`. Iterate until
   it reads as one icon, not two glued together.
4. Nothing ships from the spike except the SVG and the generated CSS. The
   tab change is stage 1. If no version reads well,
   `symbol-variable` is the fallback, and decision 2 records that.

### Stage 1: the workflow panel and the step drawer

1. `DRAWER_PAGES.DEFINITIONS`, the tab (label, title, and the stage 0
   icon as `customIcon`), and removing `CONTEXT`. Give the tab type its
   explicit icon field (decision 2), and move the Harness tab to
   `harnessIcon: true`. Test that the Definitions tab draws its custom icon
   and the Harness tab still draws the active harness's logo.
2. Workflow panel: the Session group on Harness; Variables and the Presets
   group on Definitions; condition, worktree and step preset sections moved;
   the **Manage presets** links; the picker shortcut map and the reveal
   requests.
3. Step drawer: its Session group on Harness, and the pointer page
   (decision 6).
4. Tests:
   - each control renders on its new page;
   - a saved `context` page opens Harness;
   - the resume picker shortcut and the variable and worktree preset reveals
     land on the right page;
   - the step drawer's Definitions page opens the workflow panel;
   - the parity guard and drawer tab tests are updated.

### Stage 2: Settings → Workflow

1. `DefaultsHarnessPage` Session group, `DefaultsDefinitionsPage`,
   `DefaultsContextPage` removed, the title override.
2. Remove the Step Presets settings tab, with the saved-tab fallback.
3. Settings catalog pages and landmarks, and every reveal caller (decision 8).
4. Tests: `WorkflowDefaultsSection`, `GlobalSettingsDrawer` (removed tab
   fallback), settings search finds each moved control on its new page, and
   **Manage presets…** opens the step presets card.

### Stage 3: docs

- `docs/workflows/properties-panel.md`: the page list, the Session group
  and the Definitions page.
- `docs/workflows/variables.md` and `docs/guide/prompt-editor.md`: "Context"
  becomes Definitions or Harness → Session, as fits.
- The step presets, condition presets and worktree presets guide sections:
  where each catalog now lives.
- Check `images/screenshots/` for captures that show the tab rail or the
  Context page, and list them for the next media pass rather than
  re-capturing here.
- CHANGELOG **Changed** (the panel shipped in v0.10.0): session settings
  moved to Harness, and Context became Definitions with variables and every
  preset catalog. The step presets **Added** entry says the library lives in
  Settings → Workflow → Definitions.

## Deferred

- **Reordering the remaining tabs.** Definitions stays in Context's slot,
  second. Revisit if the new grouping suggests a better order.

## Progress

Tracked in `UNIFIED_PRESET_LIBRARY_PLAN.md` → Progress, which covers all three
plans.
