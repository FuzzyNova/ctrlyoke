# Reasoning Effort Property Plan

**Status:** Implemented 2026-12-18 (eight rounds, reviewed in a ninth); see Progress at the end.
The open questions below are follow-ups, not part of this spec.

## Goal

A `reasoningEffort` execution property, set like `model` or `sandbox`: on a step, on a workflow,
or as a settings default, inherited step → workflow → `defaults.reasoningEffort`. ctrlyoke passes
it to every harness that has a reasoning-effort setting, and warns where a harness, or the chosen
model, can't take the value. **None** (`null`, the shipped default) passes nothing, so the
harness's own configuration and defaults apply exactly as they do today. ctrlyoke never changes a
user's reasoning effort unless a workflow, step or setting asks it to.

## Why

On 2026-12-18 three Codex sub-workflow steps of
`editable-running-sub-workflow-settings-plan-2026-12-18T17-21-22-934` ended their turn after one
or two read-only commands with "I did not complete the implementation… no commit was created",
three attempts in a row. The prompt reached Codex whole (checked in the rollout
`~/.codex/sessions/2026/12/18/rollout-2026-12-18T13-00-50-01a28a87-….jsonl`), and nothing in the
injected developer messages told the model to stop. What changed was the reasoning effort:

- Codex CLI 0.178.0 writes `configuration_update {"reasoning":{"effort":…}}` after every user
  message, taken from the model catalog when nothing else sets it. `~/.codex/models_cache.json`
  gives `gpt-6.1-terra` `default_reasoning_level: "low"` (`gpt-6-luna` is `medium`).
- On 0.177.3 (through 2026-12-14) almost no ctrlyoke `gpt-6.1-terra` session recorded an effort,
  so the server chose. The one that did record `low` (2026-12-14 11:53) failed the same way.
- ctrlyoke sends no effort, and neither did the user's `config.toml` at the time. The only way
  to set one from a workflow today is `additionalArgs` (its doc comment in `CtrlYokeTypes.ts`
  even uses `--effort high` as the example), which is per harness and unvalidated.

A harness release changed how hard the model thinks, with no record of it in ctrlyoke and no
first-class way to pin it. The property fixes the second; recording the effective effort
(below) fixes the first.

## What each harness supports (probed 2026-12-18)

Every harness has a reasoning-effort setting. They differ in channel, vocabulary and what
happens with a value they don't accept.

| Harness (version probed)        | Channel                                                                                                                                                                                                                                                                              | Values                                                                                                                                                                      | Invalid or unsupported value                                                                                                                         |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `claude-cli` (2.1.352)          | `--effort <level>`                                                                                                                                                                                                                                                                   | `low`, `medium`, `high`, `xhigh`, `max`                                                                                                                                     | Warns "Unknown --effort value … using the default effort" and runs at the default (exit 0).                                                          |
| `codex-cli` (0.178.0)           | Headless (app-server): `effort` on `turn/start` (`TurnStartParams`, next to `summary`). Interactive TUI: `-c model_reasoning_effort="<level>"` (a legacy `-c` key; `codex exec` printed `reasoning effort: xhigh`).                                                                  | Per model: `model/list` returns `supportedReasoningEfforts` and `defaultReasoningEffort`. The schema type is any non-empty string. `gpt-6.1-terra`: `low` … `max`, `ultra`. | Not probed against the server. Validate against `model/list` before sending.                                                                         |
| `copilot-cli` (1.0.128)         | `--reasoning-effort <level>`                                                                                                                                                                                                                                                         | `none`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`; "supported levels depend on the model"                                                                          | Not probed per model. A value outside the list is a CLI parse error.                                                                                 |
| `antigravity-cli` (`agy` 1.6.0) | `--effort <level>`                                                                                                                                                                                                                                                                   | `none`, `low`, `medium`, `high`, `xhigh`, `max`                                                                                                                             | **Fails the launch** (exit 1): `invalid --effort "bogus" (valid: none, low, …)`. Also fails when the model ID's effort suffix disagrees (see below). |
| `opencode-cli` (2.6.3)          | `-m provider/model#<variant>` (the model flag ctrlyoke already sends). The variants a model offers come from the OpenCode server's `GET /api/model` (`variants[].id`).                                                                                                               | Per model, named by effort: e.g. `gpt-6-luna` `none` … `max`, `claude-opus-5-5` `low` … `max`, `deepseek-v4-pro` only `high` and `max`.                                     | **Fails the launch** (exit 1): `Variant unavailable for opencode/deepseek-v4-pro: low`. Needs a model: no variant can be set while `model` is None.  |
| `qwen-cli` (0.30.6)             | No flag. Settings key `model.reasoningEffort`, written into the per-launch system settings file ctrlyoke already builds (`QwenSystemSettings.ts`, `QWEN_CODE_SYSTEM_SETTINGS_PATH`). Qwen maps it per model (`qwen3.7-flash`, on/off only, sent `enable_thinking: true` for `high`). | `none`, `low`, `medium`, `high`, `xhigh`, `max`                                                                                                                             | Warns "Ignoring invalid model.reasoningEffort …" and runs at the default.                                                                            |

The probes were one-line headless prompts in a scratch directory, with request logging where the
CLI's own output didn't show what was sent (Qwen `--openai-logging`). Not yet verified:
Copilot with a level its model lacks, OpenCode 1's path, a resumed session (whether a new
`--effort` applies to it), and whether a later `--effort` in `additionalArgs` beats ctrlyoke's
on each CLI.

**Antigravity's model IDs already carry an effort.** `agy models` lists only suffixed IDs
(`gemini-4-neon-high`, `claude-opus-5-5-low`), and `ANTIGRAVITY_CLI_MODELS` in
`ModelConstants.ts` stores them that way, on the note that the tier is "baked into the ID
suffix rather than passed via agy's separate `--effort` flag". Probed with agy 1.6.0:

- `--model gemini-4-neon --effort high` works: agy accepts the unlisted base ID with `--effort`.
- `--model gemini-4-neon-high --effort low` fails the launch: `--model gemini-4-neon-high
conflicts with --effort=low`.
- Some IDs have no suffix (`gemini-pro-orchestrator`, `gemini-pro-orchestrator-neon`).

So on Antigravity, today's model picker is already an effort picker, and the two properties
overlap.

## Design

### The property

- `reasoningEffort` joins `ExecutionProperties` and `EXECUTION_PROPERTY_KEYS` (`CtrlYokeTypes.ts`)
  and the schema's `executionProperties`, so workflows, prompt steps, `finalStep`, parallel
  members and sub-workflow levels inherit it the same way as `sandboxMode`.
- Values follow the `sandbox` convention:
  - absent: inherit (step → workflow → `defaults.reasoningEffort`);
  - `null` (**None**, the shipped default): pass nothing, the harness decides;
  - a string: the level to ask for.
- The string is open, like `model`: the schema lists the known levels (`none`, `minimal`, `low`,
  `medium`, `high`, `xhigh`, `max`, `ultra`) as suggestions, but accepts any lowercase token,
  because models add levels (`ultra` is Codex-only today). Validation, not the schema, decides
  whether the resolved harness and model accept it.
- The level `none` asks the model **not to reason**, which is different from None (`null`). The
  dashboard labels them **Harness default** and **No reasoning** so the two can't be confused.
- Settings: `defaults.reasoningEffort`, `$ref`-ing the workflow schema definition the way
  `defaults.sandboxMode` does. No workspace-trust gate is needed: effort costs tokens but is
  not a permission.
- Adding an optional field is additive: `npm run schema:update`, no `schema:bump` and no
  migration.

### Passing it to each harness

The mapping belongs in each adapter, behind one shared shape, the way `ISandboxMapper` does
sandboxing:

```ts
interface ReasoningEffortApplication {
  cliArgs: string[]; // Claude, Copilot, Antigravity, Codex TUI
  modelSuffix?: string; // OpenCode "#variant"
  systemSettings?: Record<string, unknown>; // Qwen
  turnParams?: { effort: string }; // Codex app-server
  diagnostics: CompatibilityDiagnostic[];
}
```

- **Codex headless** sends `effort` on every `turn/start`, including retries and follow-up
  turns, so a resumed session can't drift back to the catalog default. This avoids adding to
  the deprecated `-c` channel (`CODEX_CONFIG_OVERRIDE_DEPRECATION_PLAN.md`). The interactive TUI
  has no turn API, so it uses `-c model_reasoning_effort`, which is on Codex's frozen legacy-key
  list. Add it to that plan's table of `-c` keys.
- **OpenCode** appends `#<variant>` to the model ctrlyoke already passes. With `model` None it
  sends nothing and reports `REASONING_EFFORT_NEEDS_MODEL`.
- **Antigravity** sends `--effort` only when `reasoningEffort` is set. With a suffixed model ID
  it sends the base ID instead (`gemini-4-neon-high` + `low` → `--model gemini-4-neon --effort
low`), so the effort property wins over the suffix rather than failing the launch. With
  `reasoningEffort` None, the suffixed ID goes through unchanged, as today. Probed with agy
  1.6.1 (2026-12-18): a base ID with no `--effort` runs at agy's default, and a model with no
  suffix (`gemini-pro-orchestrator`) **fails the launch** with any `--effort` ("--effort is not
  supported for model …"), so such a model offers no levels and a set effort is
  `REASONING_EFFORT_LEVEL_UNSUPPORTED`. If discovery has no Antigravity entries, use the static
  family options built from `ANTIGRAVITY_CLI_MODELS` to validate efforts (including resolving
  stored suffixed IDs to their family); a lookup with Antigravity entries takes precedence.
  Unknown models still use the harness-wide list. The suffix list (`-low`, `-medium`, `-high`, `-xhigh`) and the base IDs must
  come from `agy models`, so add a check to `npm run sync-models:discover` that each family's
  base ID is accepted. The picker should then offer one entry per family with the effort
  picker beside it, while existing workflows that store suffixed IDs keep working; report
  `REASONING_EFFORT_MODEL_SUFFIX_OVERRIDDEN` (info) when ctrlyoke replaces a suffix the user
  chose.
- **Qwen** adds `model.reasoningEffort` to its per-launch system settings. System scope outranks
  the user's own Qwen settings, which is right only because the key is written only when the
  property is set.
- Placement: ctrlyoke's effort args go before `additionalArgs`, as the model flag does. When
  `additionalArgs` already sets the effort, ctrlyoke sends nothing and reports
  `REASONING_EFFORT_ADDITIONAL_ARGS_CONFLICT`, so the user's flag wins on every CLI without
  relying on "last flag wins".

### `additionalArgs` stops using effort as its example

`--effort high` is the example `additionalArgs` gives everywhere, which points users at the
workaround this property replaces. Change each one to a flag ctrlyoke has no property for
(such as `--max-turns 10`, which the same examples already use) in the commit that adds the
property:

- the editor placeholder, `ADDITIONAL_ARGS_PLACEHOLDER = "e.g. --effort high"` in
  `src/ui/webview-react/components/shared/AdditionalArgsEditor.tsx`;
- the schema description's `Example: "--effort high --max-turns 10"` in
  `schemas/workflow-schema.json` (the generated `workflow-schema.yaml`, `SchemaDescriptions.ts`
  and `docs/reference/workflow-schema.md` follow from `npm run schema:update`);
- the doc comment on `additionalArgs` in `src/types/CtrlYokeTypes.ts` and the `@param` example
  in `src/utils/CliArgParser.ts`;
- the hand-written docs: `docs/workflows/properties-panel.md` ("such as `--effort high`") and
  `docs/workflows/yaml-format.md`, which should also point to `reasoningEffort`.

Tests that use `--effort high` as sample `additionalArgs` data (`CliArgParser`,
`SettingsPropertyResolver`, `subWorkflowStepProperties` and others) can keep it: they test
argument passing, not advice. Workflows that already put `--effort` in `additionalArgs` keep
working; `REASONING_EFFORT_ADDITIONAL_ARGS_CONFLICT` covers a step that sets both.

### Validation and warnings

- A new capability domain in `CapabilityDomainDescriptorMap` (`CompatibilityTypes.ts`):
  `reasoning: { effort: CapabilityDeclaration }`, declared by each adapter, which also feeds
  the generated `docs/harnesses/compatibility.md`. All six support it today; a future harness
  without it declares `unsupported`.
- New diagnostic codes, analyzed in `CompatibilityAnalyzer` and shown on the step like the
  sandbox ones:
  - `REASONING_EFFORT_UNSUPPORTED`: the harness has no effort setting; the value is ignored.
  - `REASONING_EFFORT_LEVEL_UNSUPPORTED`: the level isn't one the harness, or its resolved model,
    advertises. On Antigravity and OpenCode, where the harness would refuse to start, ctrlyoke
    fails the step before launch with this message instead of the harness's own error. On
    Claude, Qwen, Codex and Copilot it's a warning, and ctrlyoke sends nothing, so the harness
    default applies instead of an unknown value.
  - `REASONING_EFFORT_NEEDS_MODEL`: OpenCode with `model` None, or a model that can't be
    resolved for the launch.
  - `REASONING_EFFORT_NEEDS_WORKSPACE` (warning, launch only): Qwen with no workspace folder,
    where the per-launch settings file can't be written; nothing is sent.
  - `REASONING_EFFORT_ADDITIONAL_ARGS_CONFLICT`: `additionalArgs` also sets the effort.
  - `REASONING_EFFORT_MODEL_SUFFIX_OVERRIDDEN` (info): on Antigravity, the effort replaced the
    one in the model ID's suffix.
- An inherited `defaults.reasoningEffort` that a harness can't take is skipped with a warning,
  never a launch failure, the same rule as `SANDBOX_DEFAULT_SKIPPED`. Only a value written in
  the workflow or step can fail a step.

### Levels per model

- `CapabilitiesModel` (`CapabilitiesTypes.ts`, persisted in `.ctrlyoke/capabilities.json`) gains
  optional `reasoningEfforts?: string[]` and `defaultReasoningEffort?: string`.
- Sources: Codex `model/list` (already queried for `hidden`); OpenCode `GET /api/model`
  `variants`; Claude, Copilot and Antigravity use their help lists, held as static lists in
  `ModelConstants.ts` and marked unverified per model; Qwen reads its model registry
  (`~/.qwen/model-registry.json`) if it lists levels, and otherwise uses the static list.
- The dashboard's effort picker offers **Harness default** first, then the levels for the step's
  resolved harness and model, and shows the harness's own default where known ("Harness default
  (low)"). That would have made today's `low` visible before the run.

### Where the picker sits

The **Effort** picker goes right after **Model**: its levels come from the resolved model, so a
model change visibly changes the picker beside it. The Harness Setup section of the workflow
panel (`WorkflowPropertiesPanel.tsx`) and the step drawer (`PromptPropertiesDrawer.tsx`) both
become, in wide (two-column `DrawerRow`) layout:

```text
Harness            Model
Effort             Execution Mode
Agent              Skills
Additional Args ──────────────────  (full width)
```

and in narrow (single-column) layout, the same order top to bottom: Harness, Model, Effort,
Execution Mode, Agent, Skills, Additional Args.

Why this order:

- Each row pairs related fields. Harness and Model choose what runs. Effort and Execution Mode
  choose how it runs; both are single-value selects of the same width. Agent and Skills add
  context, and they stay side by side as they are today.
- Putting Effort in the left column, rather than "Execution Mode | Effort", keeps it next to
  Model in narrow layout, which follows DOM order.
- Execution Mode moves up from its full-width row below Additional Args to half a row. It's a
  short select, and a full row for it wastes space.
- Additional Args stays a full-width row at the bottom of the section: it's free text, an escape
  hatch for flags ctrlyoke has no property for, and the one field whose meaning depends on all
  the others.

What moves today:

- **Workflow panel:** Execution Mode's `FormField` ("Row 4") moves into a `DrawerRow` with
  Effort, between the Harness/Model row and the Agent/Skills row. Additional Args ("Row 3")
  becomes the last field before the Session group.
- **Step drawer:** the same move. Execution Mode shares a row with the Step Color field today
  (shown when `stepColorMode` isn't none); Step Color moves to its own row after Additional
  Args, in the left column. The step drawer's Additional Args row is already full width (its
  mode select on the left and the input on the right in wide layout, stacked in narrow), so it
  keeps that shape.
- **Global Settings:** `defaults.reasoningEffort` joins `defaults.executionMode` under
  "Execution Defaults" on `DefaultsHarnessPage.tsx`, after it.

The reorder doesn't depend on the property, so it can ship first, with Effort's slot empty
until step 4. Either way, check the panels' tests and the docs screenshots for anything that
relies on the old field order.

### Recording what ran

- Store the effort ctrlyoke requested and, where the harness reports it, the effort that
  actually ran, in the attempt's `_runtime` and in its timeline `attemptStarted` payload.
  Codex reports it even when ctrlyoke sent nothing: the `thread/start` response's
  `reasoningEffort`, or the rollout's `configuration_update`. Claude and Copilot report usage
  only and need a check of their session logs.
- Show it in the step header's Details and in `ctrlyoke history steps --json` (additive field).
  A step that ran at a level nobody asked for then shows "effort low (harness default)" instead
  of nothing, which is how today's failure would have been spotted.
- New `_runtime` fields are additive and optional, so the run-file format needs no bump.

## Implementation steps

1. Schema and types: the property in the workflow schema's `executionProperties` and in
   `ExecutionProperties` and `EXECUTION_PROPERTY_KEYS`, plus `defaults.reasoningEffort` in
   `settings-schema.json` and `CtrlYokeSettings.ts`. Resolution in `resolveExecutionProperties`
   (`src/types/ExecutionPropertyResolver.ts`, next to `sandboxMode`) and `ResolvedProperties`
   (`ExecutionPropertyTypes.ts`); `SettingsPropertyResolver` only reads the default through
   `ConfigurationUtils`. Sub-workflow levels carry it like `sandboxMode`, and so does the
   settings snapshot of `EDITABLE_RUNNING_SUB_WORKFLOW_SETTINGS_PLAN.md` if that plan has landed
   (it is still in `dev/backlog/` as of 2026-12-18). `npm run schema:update`. The schema
   round-trip suite (`schemaUiPropertyRoundTrip.integration.test.ts`) fails until the property
   has a registered dashboard control, so the picker must land in the same round as the schema
   change; never opt it out.
2. Capability domain, diagnostic codes and messages, and the `CompatibilityAnalyzer` rules. Each
   adapter declares the capability. Every non-`unsupported` declaration needs a live case in
   `src/test/harness/capabilities.harness.test.ts` (`CASE_CLAIMS`) or an entry in
   `capabilityEvidence.ts`, per "Every published compatibility claim needs a live case" in
   `test.instructions.md`.
3. The adapters, one at a time with tests: Claude and Copilot (flags), Antigravity (flag plus
   the base-ID rewrite of a suffixed model), Qwen (system settings), OpenCode (variant suffix),
   and Codex (`turn/start` `effort` headless, `-c` interactive).
4. Model levels in `capabilities.json`, and the dashboard picker on the step and workflow
   property panels and in Global Settings, laid out as in "Where the picker sits" (the
   Execution Mode move can land earlier on its own). On Antigravity, one model entry per family.
5. Recording the requested and effective effort, Details, and `history steps --json`.
6. Retire the `--effort` example from `additionalArgs` (placeholder, schema description, doc
   comments and docs; see the section above). Do it in the same commit as the property, so the
   UI never points users at a flag the property has replaced.
7. Docs: the generated reference pages and `compatibility.md` follow from steps 1–2; edit the
   hand-written harness pages under `docs/harnesses/` and the step-properties guide by hand.
   Add one **Added** entry under `## [Unreleased]` in `CHANGELOG.md`.

## Tests

- Resolution: step over workflow over settings; `null` stops inheritance; absent inherits; a
  `finalStep`, a parallel member, and an inline and a file sub-workflow level each resolve like
  `sandboxMode`.
- Per adapter: the exact args, model suffix, system settings or turn params for a set level,
  and **nothing at all** for None (a regression guard for "ctrlyoke never changes it unless
  asked").
- Codex: `effort` on the first `turn/start`, on an end-condition retry turn and on a resumed
  session.
- Diagnostics: an unsupported level fails the step on Antigravity and OpenCode, and warns and
  sends nothing on the other four; an inherited default never fails a step; OpenCode without a
  model; the `additionalArgs` conflict.
- Antigravity: a suffixed model with a set effort launches with the base ID and `--effort`; a
  suffixed model with None launches unchanged with no `--effort`.
- `additionalArgs` editor: the placeholder no longer suggests `--effort`.
- Dashboard: the picker lists the resolved model's levels and keeps **Harness default** and
  **No reasoning** distinct. Both panels render Harness Setup in the order above, in wide and
  narrow layout, with Step Color after Additional Args in the step drawer.

## Open questions

- ~~Should `defaults` also allow a value per harness?~~ Answered 2026-12-19: yes, see
  Follow-up 1 under Progress.
- Should ctrlyoke offer to pin an effort when a model's reported default is `low`, or only
  show it? Showing only is the conservative choice and fits "never change it unless asked".
- On Antigravity, should the model picker keep its suffixed IDs at all once the effort picker
  exists? One entry per family is simpler, but a stored suffixed ID must keep working.
- Does Copilot accept a level its model lacks, or fail? That decides whether Copilot joins
  Antigravity and OpenCode in failing before launch.

## Progress

### Done

Round 1 (reviewed 2026-12-18; `npm test` green after the review fix):

- 8529c8bd8: the property in the schemas and types, `defaults.reasoningEffort`, resolution in
  `resolveExecutionProperties` with its source recorded, and `ctrlyoke run --reasoning-effort` /
  `--reasoning-effort-none` (with `--force`). Inline sub-workflows inherit it through
  `INLINE_INHERITED_EXECUTION_KEYS`, which is derived from `EXECUTION_PROPERTY_KEYS`. **Gaps,
  queued as round 2 step 1:** no resolution tests, no tests for the CLI flags, the CLI accepts
  any string as a level, and `stepMetadataClipboard.ts` doesn't copy the effort.
- 1c1073b2a: the Harness Setup reorder in both panels.
- c637899ec: the Effort picker in both panels (Inherit, Harness default, No reasoning, then the
  levels; an unknown stored level displays and survives), `defaults.reasoningEffort` in Global
  Settings, the effort chip, the round-trip control ids, the retired `--effort` examples, and
  the CHANGELOG **Added** entry (which says the value isn't passed to harnesses yet).
- 3ac05f254: the `reasoning.effort` capability (one table in
  `src/core/harness/shared/ReasoningCapabilities.ts`), six diagnostic codes, and one shared rule
  function, `reasoningEffortDiagnostics` in `src/types/ReasoningEffortDiagnostics.ts`. Both
  `CompatibilityAnalyzer` and `ExecutionPlanBuilder` use it, and the plan builder refuses the
  launch on its `error`. Per-harness levels, rejection behavior and `additionalArgs` detection
  are in `src/utils/ReasoningEffortSupport.ts`; `acceptedReasoningEfforts(harness, model)` is
  the per-model seam. The six claims are `UNPROVEN_CLAIMS`, and there's a placeholder live case
  that skips itself.
- 73f87cb7d (review): `reasoning.effort` added to `FEATURES_UNVERIFIED_AT_MINIMUM` in
  `HarnessVersion.test.ts` (it was probed only at current CLI versions; this broke six tests),
  plus prettier on round 1's files.

Round 2 (reviewed 2026-12-18; full `npm test` green, 12005 extension + 7017 UI):

- 02bb195fe: round 1's gaps. Resolution tests (`SettingsPropertyResolver.test.ts`), inline
  sub-workflow inheritance, CLI level validation (`parseReasoningEffort`), CLI tests, the CLI
  docs rows and the clipboard line. No `finalStep`/parallel-member `sandboxMode` resolution
  tests existed to mirror, so none were added for the effort either.
- 2efd759ff: `IReasoningEffortMapper` (`src/core/harness/shared/interfaces/`) with
  `ReasoningEffortApplication` (`cliArgs`, `modelSuffix`, `modelOverride`, `systemSettings`,
  `turnParams`, `diagnostics`); `reasoningEffortToSend` beside `reasoningEffortDiagnostics`;
  `ExecutionPlan.reasoningEffort` (absent when nothing is sent); `cliArgs` placed before the
  `additionalArgs` tokens with `insertBeforeAdditionalArgs` (sandbox args go after them, so
  that path couldn't be reused); `REASONING_EFFORT` in the spawn identity; the Claude and
  Copilot flag mappers (shared `FlagReasoningEffortMapper`); live cases that read the effort
  from Claude's session JSONL (`perTurnEffort`, Sonnet only: Haiku's log lacks it) and
  Copilot's `events.jsonl`.
- 10532292f: Antigravity `--effort` with `modelOverride` to the base ID whenever an effort is
  sent (also for a matching suffix). The plan builder rewrites the value of ctrlyoke's own
  `--model`/`-m`; `_runtime.model` keeps the model the user chose. The live case proves the
  rewrite indirectly (agy would refuse the suffixed ID beside `--effort`), since agy logs no
  effort.
- e0606e754: Codex. Headless sends `turnParams.effort` on `turn/start` (carried plan →
  `CliIntegration` → `CliExecutionRunner.executeHeadless` → the control channel, including the
  session-rejected retry plan); later turns in one channel use `turn/steer`, which has no
  effort, and each end-condition retry builds a fresh channel from a new plan. Interactive
  gets `-c model_reasoning_effort="<level>"`. The `-c` row is in
  `CODEX_CONFIG_OVERRIDE_DEPRECATION_PLAN.md`. Live case reads `"effort":"low"` from the rollout.
- **Incomplete, queued as round 3 step 1:** 84b9c2e69 (Qwen and OpenCode) committed only the
  two mappers. Qwen's `systemSettings` is never written (`QwenHarnessAdapter.planHookSettings`
  doesn't read the plan, and returns before writing any file when there are no hooks).
  OpenCode's `#variant` is appended only where a `-m` flag exists, so OpenCode 2 interactive,
  whose model goes through the inline config, gets nothing; the resumed-prompt plugin reads
  the suffixed `-m` value back. No tests, no live cases (both claims still in
  `UNPROVEN_CLAIMS`, the placeholder case still skips for them). The CHANGELOG entry already
  claims both harnesses receive the effort.
- **Gap, queued as round 3 step 2:** headless Codex without app-server support falls back to
  `codex exec`, which gets no effort.

Round 3 (reviewed 2026-12-18; full `npm test` green, 12037 extension + 7017 UI):

- 435ad56b4: Qwen and OpenCode finished. Qwen writes `model.reasoningEffort` into the
  per-launch system settings file, now written also when a step has no hooks (and still not
  at all with neither); the file is registered for cleanup. OpenCode appends `#variant` in the
  `-m` flag and in the OpenCode 2 inline config; the context-window lookup reads the bare ID.
  Live cases for both; `UNPROVEN_CLAIMS` no longer holds any effort claim. **Gaps, queued as
  round 4 step 2:** (a) the OpenCode 1 resume plugin strips the variant and calls
  `promptAsync` with no variant, so a resumed interactive turn probably runs at the default;
  (b) the suffix is validated against `resolvedProperties.model` but appended to
  `getModel(resolvedModel)`, which can fall back to the configured default (wrong model) or
  return undefined (effort silently dropped while the plan still records it as sent, and no
  `NEEDS_MODEL`); (c) a model already written as `provider/model#high` plus an effort becomes
  `#high#low`; (d) Qwen with no workspace root sends nothing but the plan records it as sent.
  The Qwen live case proves only `enable_thinking: true`, not the level.
- 1f9aa6677: `codex exec` fallback gets `-c model_reasoning_effort`; unit tests for the exec
  args and the `turnParams` hand-off into the control channel. Review fix 9242dea10: the
  adapter's context uses `ReasoningEffortApplication` instead of an inline type.
- c0d4ab432: `CapabilitiesModel.reasoningEfforts`/`defaultReasoningEffort`, filled from Codex
  `model/list` and OpenCode variants, written to `capabilities.json` and to the webview's
  `modelOptions` (`settingsStore`). **Bug, queued as round 4 step 1:** the levels reach
  `acceptedReasoningEfforts` only through a module-global map (`setModelReasoningEfforts` in
  `ReasoningEffortSupport.ts`) that only `ModelRegistry` in the extension host fills. The
  dashboard's `useCompatibilityDiagnostics` (webview bundle), the CLI and the MCP server
  always see an empty map, so the dashboard shows no error for `deepseek-v4-pro` + `low`
  while the launch refuses it. Static per-model lists for Claude, Copilot and Antigravity were
  not added; the per-harness lists cover them (see Decisions).
- **Incomplete, queued as round 4 step 3:** 830eee68e (Codex `gpt-6-luna`) only extended
  `reasoningEffortSelectOptions` with `offeredLevels`/`defaultLevel` and added
  `harnessReasoningEfforts`. Nothing in the panels passes them, there are no picker tests for
  it, and "Harness default (low)" never shows.

Round 4 (reviewed 2026-12-18; full `npm test` green after the review fix, 12058 extension + 7038 UI + 172 packaging):

- 9668db572: per-model levels are explicit data. `ModelReasoningEffortLookup`
  (`CapabilitiesTypes.ts`) is passed to `acceptedReasoningEfforts`, `reasoningEffortDiagnostics`,
  `reasoningEffortToSend`, `CompatibilityAnalyzerInput` and the plan builder;
  `getWorkspaceModelReasoningEfforts` (`src/utils/WorkspaceModelReasoningEfforts.ts`) uses live
  discovery in the extension host and `capabilities.json` (`src/utils/CapabilitiesFile.ts`) in
  the CLI, dry run, launch and MCP; the webview passes `settingsStore.modelOptions`. The global
  map is gone. `modelDefaultReasoningEffort(lookup, harness, model)` feeds the picker.
- 24f2d2013: OpenCode/Qwen gaps (b)–(d) closed. `IHarnessAdapter.reasoningEffortModel()` makes
  OpenCode validate and suffix the same `getModel()` result (no model → `NEEDS_MODEL`, nothing
  sent); `splitOpenCodeModel`/`withOpenCodeVariantSuffix` replace the ad-hoc strip/append, so
  `#high` + `low` becomes `#low`; new `REASONING_EFFORT_NEEDS_WORKSPACE` for Qwen without a
  workspace. **(a) not closed**: the step found no OpenCode 1 SDK locally and left a comment.
  The review then checked `@opencode-ai/sdk@1.19.6` from npm: its v2 client's `promptAsync`
  sends `variant` in the body of the same `/session/{id}/prompt_async` endpoint the v1 plugin
  client posts to, so the server accepts it. Queued as round 5 step 2.
- 0e6d1e22c: the picker lists the resolved model's levels (else the harness list, else all)
  via `reasoningEffortPickerOptions` (`src/ui/webview-react/utils/reasoningEffortPicker.ts`),
  shows "Harness default (Low)" when the model reports a default, and marks a stored level the
  model doesn't offer "(not offered by this model)". Global Settings keeps the full list. A
  `${…}` harness variable gets every level.
- 66bd188aa: `_runtime.reasoningEffort` (the resolved level), new
  `_runtime.effectiveReasoningEffort` (Codex headless, from `thread/start`), `attemptStarted`
  `reasoningEffort`, Details "effort low" / "effort low (harness default)", and `history steps
--json` fields. **Gaps, queued as round 5 step 1:** (a) the recorded and shown level is the
  _resolved_ one, so a level ctrlyoke withheld (`LEVEL_UNSUPPORTED` warning, `additionalArgs`
  conflict, `DEFAULT_SKIPPED`, `NEEDS_*`) still shows "effort high"; (b) when Codex reports an
  effective level that differs from the requested one, Details shows only the requested one;
  (c) `codex exec` reports no effective effort (acceptable; no `thread/start`).

Round 5 (reviewed 2026-12-18; full `npm test` had one failure, fixed in review; targeted suites
green after the fixes):

- 267894478: `_runtime.sentReasoningEffort` plus a `reasoningEffortPlanRecorded` marker, written
  from `CliExecutionRunner.executePlan` (first launch and the session-rejected retry plan);
  Details shows "effort high", "effort low (asked high)", "effort high (not sent)" or "effort
  low (harness default)", and older runs without the marker show nothing rather than a false
  "not sent"; `history steps --json` `sentReasoningEffort`. **Bug fixed in review (3a95b0cd2):**
  `PromptQueue.persistSentReasoningEffort` replaced the step's `_runtime` object, which the
  integration's prompt shares (`CliPromptRuntimeCoordinator` writes the session ID into it at
  turn end), so the session ID was lost
  (`mixedModeExecution.integration.test.ts` failed). It and `persistEffectiveReasoningEffort`
  now update in place, with an identity test in `promptQueue.test.ts`. Not done: the timeline
  carries only the resolved level (queued as round 6 step 3).
- 3e0ef98c2: OpenCode 1 resume passes `variant` (`CTRLYOKE_OPENCODE_RESUME_VARIANT` → the
  plugin's `promptAsync` body).
- 683889d87: Antigravity families (`src/utils/AntigravityModelFamilies.ts`): one picker entry per
  base ID, levels from its suffixed IDs, unsuffixed models `reasoningEfforts: []` (an empty
  reported list now means "offers none"; absent still means unknown); stored suffixed IDs are
  validated against their family; `sync-models:discover` prints the families and flags unknown
  suffix words. **Regression fixed in review (3b474376c):** `capabilities.json` now lists only
  family IDs, so MCP `append_step` rejected `gemini-4-neon-high`; `isListedHarnessModel`
  (`ReasoningEffortSupport.ts`) is now shared by MCP and the dashboard's `modelWarning`.
  With no Antigravity entries in the lookup, static family options validate the effort; a family
  with no levels is refused before launch.
- 8f0def19c: "Reasoning effort" sections on all six harness pages, the properties-panel guide,
  the output guide and `yaml-format.md`. The review also clarified the CHANGELOG entry: on
  Antigravity and OpenCode an unoffered level fails before launch.

Round 6 (reviewed 2026-12-18; full `npm test` had one failure, fixed in review, 12097
extension + 7053 UI):

- 92739da0c: OpenCode `additionalArgs` conflict (`--variant`, or a `-m`/`--model` value with
  `#`).
- 605799ca8: Antigravity static family fallback when the lookup has no Antigravity entries
  (stored suffixed IDs resolve to their family). The step also edited this spec (the
  Antigravity bullet and two Progress lines); the edits are accurate and kept. **Test broken by
  it, fixed in review (6e71d6cb4):** `CompatibilityAnalyzer.test.ts` still expected no
  diagnostic for `gemini-pro-orchestrator` + `low`, which is now `LEVEL_UNSUPPORTED`.
- 64672f88d: additive `reasoningEffortRecorded` timeline event per attempt (`sentReasoningEffort`,
  absent when withheld; `effectiveReasoningEffort`), written by a per-attempt decoration of
  `workingFilePersistence` in `WorkflowExecutor.withReasoningEffortTimeline`. Review moved
  `executeWithStreaming`'s doc comment back above it.
- b2c73a03b: Codex interactive and `codex exec` report the effective effort from the rollout's
  `configuration_update` through `ILogParser.setEffectiveReasoningEffortListener`, bound by
  `CliExecutionRunner.bindEffectiveReasoningEffort` for one execution.
- 53d9f6c1b: tests for `finalStep`, parallel-member and file sub-workflow resolution, and
  plan-builder "warn and send nothing" for Codex and Qwen.

Round 7 (reviewed 2026-12-18; full `npm test` green, 12104 extension + 7053 UI):

- 2302794e8: `ClaudeLogParser` reports `perTurnEffort` (top-level on session-log `assistant`
  records, `CLAUDE_PER_TURN_EFFORT_KEY`) through the listener seam. **Covers interactive
  only.** Probed in review (Claude Code, `-p --output-format stream-json --verbose --effort
high`, Sonnet): stdout carries no effort in any record (`system/init`, `assistant`,
  `rate_limit_event`, `result`), while the session JSONL has `"perTurnEffort":"low"`/`"high"`.
  Headless Claude reads stdout (`headlessSource = STDOUT`), so it records nothing yet; queued
  as round 8.
- d78679e6a: `CopilotLogParser` reports `session.start` `data.reasoningEffort`. Copilot's
  stdout JSON (`cache-usage.stdout.jsonl`) and `events.jsonl` share the `session.start`
  shape, so both headless sources and interactive pass through it.

Round 8 (reviewed 2026-12-18; full `npm test` green, 12112 extension + 7053 UI):

- 8d900351b: headless Claude's effective effort. After a stdout-sourced headless run that
  reported none, `CliExecutionRunner` calls the optional
  `ILogParser.readEffectiveReasoningEffort(sessionId)` once; `ClaudeLogParser` returns the last
  `assistant` record's `perTurnEffort` from the session JSONL (a missing file, torn line or
  reader error yields nothing and never fails the step). The `_runtime.effectiveReasoningEffort`
  description now names Codex CLI, Claude Code and Copilot CLI; the Claude harness page says
  Details show the level it ran at. Review fix: the `CODEX_CONFIG_OVERRIDE_DEPRECATION_PLAN.md`
  row for `model_reasoning_effort` now includes the `codex exec` fallback (round 3).

Whole-spec audit (round 5, re-checked in rounds 8 and 9): every Design, Implementation step and
Tests requirement is satisfied. **Spec complete.**

Follow-up 1 (2026-12-19, from Nathan's review of the pickers; `defaults.reasoningEffort` had
not shipped in a tag, so it was replaced without a schema bump or migration):

- The workflow panel's Effort picker has no **Inherit** entry. Like Model and Execution Mode it
  shows the effective value (the workflow's own, else the default for its harness) and offers
  **Set as Default**. Only the step drawer offers Inherit.
- `defaults.reasoningEffort` became `defaults.reasoningEfforts`, one entry per harness like
  `defaults.models` (unset is None). Global Settings edits it in each harness card, between
  Model and Additional Args; Set as Default writes the workflow harness's entry.
- `reasoningEffort` is harness-scoped like `model` and `additionalArgs`
  (`inheritsWorkflowHarnessScopedValues`): a step on another harness skips the workflow's
  value and uses its own harness's default, the step drawer labels that entry **Default (…)**,
  the step harness cascade (`buildHarnessChangeCascade`, bulk companions) clears it, and a
  workflow harness change writes the new harness's default, as it does for the model.
- The None option reads **None (harness default)**, as Model's does (`HARNESS_DEFAULT_NONE_LABELS`),
  and **None (harness default: Low)** when the model reports its default.

### Next

Nothing. The follow-ups are the open questions above and the MCP `append_step` question under
Decisions; each needs Nathan's answer before it becomes a new spec.

### Decisions

- Resolution lives in `ExecutionPropertyResolver.ts`, not `SettingsPropertyResolver` as the
  steps first said; the step text is corrected.
- `ctrlyoke run` gains `--reasoning-effort <level>` and `--reasoning-effort-none`, mirroring
  `--sandbox-mode` / `--sandbox-none` in `CliPropertyOverrides.ts`. The spec was silent; it is
  additive and keeps the CLI at parity with the other execution properties.
- Until round 3 the picker offers a static level list (the schema's suggestions), filtered by
  nothing; per-model filtering comes with `capabilities.json` levels.
- The per-harness level lists live in `src/utils/ReasoningEffortSupport.ts`, not
  `ModelConstants.ts`, because `sync-models:discover` rewrites that file wholesale. Round 3's
  static per-model lists should go there too, or in a hand-maintained file beside it.
- The Antigravity suffix-overridden note fires only when the suffix differs from the requested
  level.
- Dry Run reuses the plan builder's `allowUnsupportedSandboxPreview` option to report an effort
  error instead of throwing. Renaming it to something neutral (`previewOnly`) is optional cleanup.
- **When ctrlyoke sends the effort (decided for round 2):** only when `reasoningEffortDiagnostics`
  reports none of `UNSUPPORTED`, `LEVEL_UNSUPPORTED`, `DEFAULT_SKIPPED`, `NEEDS_MODEL` or
  `ADDITIONAL_ARGS_CONFLICT`. On a conflict, the user's own `additionalArgs` flag wins and
  ctrlyoke sends nothing, so no CLI ever receives two effort values. This settles the spec's
  "last flag wins" question without probing each CLI. A single helper decides this; adapters
  never re-derive it.
- The effort is part of the spawn identity (`ExecutionSpawnIdentity.ts`): a step with a
  different effort must not reuse a process launched with another one. Codex headless sends it
  per turn, but keying it for every harness is simpler and safe.
- The seam carries `modelOverride` (Antigravity's base-ID rewrite), which the spec's
  `ReasoningEffortApplication` sketch lacked. The plan builder, not each adapter, applies
  `modelOverride` and `modelSuffix` to ctrlyoke's own model flag.
- Codex's `codex exec` fallback (no app-server support) gets `-c model_reasoning_effort`,
  like the TUI: it has no turn API, and dropping the effort silently would break "send what
  was asked".
- Live-case proofs: whatever the harness records most cheaply (session log, rollout, or a
  launch agy would refuse otherwise); the effort need not appear in ctrlyoke's own output.
- Claude, Copilot and Antigravity get no static per-model lists for now: their per-harness
  lists in `ReasoningEffortSupport.ts` are what their help output gives, and none of them
  reports levels per model. Add a per-model list only once a probe shows a model rejecting a
  listed level.
- Discovered per-model levels travel as data (a lookup passed into the diagnostics and plan
  builder), never through module state, because the analyzer also runs in the webview bundle,
  the CLI and the MCP server. Antigravity's static family options are the fallback only when
  discovery has no Antigravity entries; discovered entries take precedence.
- Orchestration note: Codex `gpt-6-luna` stopped partway through on both multi-file steps it
  got (84b9c2e69, 830eee68e) while reporting the gap honestly; give it only narrow steps.
- Recording (decided for round 5): `_runtime.reasoningEffort` stays the resolved property, like
  `_runtime.model`. What ctrlyoke actually sent is recorded separately once the plan exists, and
  Details shows the sent level, the effective level when the harness reports a different one,
  and a withheld level as not sent, so it never claims an effort that didn't reach the harness.
- Antigravity levels per family are derived from the suffixed IDs in `ANTIGRAVITY_CLI_MODELS`
  (a static per-model list, which the "no static per-model lists" decision above allowed once a
  probe showed a model rejecting levels: `gemini-pro-orchestrator` rejects every `--effort`). A
  model known to offer no levels must reject every level, not fall back to the harness list.
- `sync-models:discover` checks only that each Antigravity base ID can be derived from
  `agy models`, not that agy accepts it: a live call per family costs quota, and acceptance was
  probed once with agy 1.6.1. Re-probe when agy's ID scheme changes.
- `_runtime` effort writes update the object in place (see round 5); any new `_runtime` writer
  that runs while a turn is in flight must do the same.
- The log-parser effort listener is a single slot on the integration's parser. One
  integration runs one execution at a time, so this is safe; if an integration ever runs two
  concurrently, the listener must become per execution.
- Open (needs Nathan): should MCP `append_step` accept `reasoningEffort` like `model`? Since
  round 5, Antigravity's `list_harnesses` models are family IDs, so without it an orchestrator
  can only choose an Antigravity tier by passing a suffixed ID (still accepted). It would
  let an orchestrator pick effort per step. Not queued until answered; the spec's open
  questions above also still stand.
