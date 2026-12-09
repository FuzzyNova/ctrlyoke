# Script step preset placeholders in env or params values are offered but never substituted

- **Found:** 2026-12-09 by bug-hunt final step (pass 4)
- **Area:** `src/types/StepPresetMaterializer.ts`
- **Resolution:** fixed in this commit

## Symptom

**Save as preset** on a script step lists every `{word}` found in the step's
`env` values (inline script) or `params` values (`use:` script reference) as a
param checkbox (`findPlaceholderCandidates`). Choosing one saves a preset whose
param is never substituted into that value:

- **Inline script, different key:** `env: { TARGET: "{target}" }` with param
  `target` = `main` materializes as `env: { TARGET: "{target}", target: "main" }`.
  The script reads `$TARGET` as the literal text `{target}`.
- **Inline script, same key:** `env: { target: "{target}" }` throws
  `param 'target' collides with the step's own env entry`, so the preset can
  never be inserted (dashboard, MCP, or a linked step).
- **Script reference:** `{ type: script, use: lint, params: { PATHSPEC: "{path}" } }`
  with param `path` = `src` materializes as
  `params: { PATHSPEC: "{path}", path: "src" }`, and `resolveConditionPreset`
  rejects it: `param 'path' is not declared by preset 'lint'`.

## Steps to Reproduce

Call `materializeStepPreset` (`src/types/StepPresetMaterializer.ts`) with a
script preset whose step has `env: { TARGET: "{target}" }`, a declared param
`target`, and `params: { target: "main" }`. The result's `env.TARGET` is still
`{target}`. (Reproduced with a scratch esbuild script.)

## Root Cause

The `STEP_TYPES.SCRIPT` case of `materializeStepPreset` (~line 417) only merges
the param values into `env`/`params` as new entries keyed by param name; it
never runs `replaceTemplatePlaceholders` over existing values. Meanwhile
`findPlaceholderCandidates` (~line 512) scans exactly those values for
candidates, so the dialog offers params the materializer can't fill.

## Suggested Fix

In the script case, replace `{param}` placeholders inside each existing
`env` value (inline) or `params` value (reference) with
`replaceTemplatePlaceholders(value, values, STEP_PRESET_PARAM_PATTERN)`. Values
only ever land in env, so this stays shell-safe. For an inline script, keep
adding a param-named env entry only for a param that no value references (so a
preset whose script reads `$target` directly still works); for a reference,
never add param-named entries (they are not the referenced preset's params).
Adjust `assertNoCollisions` and `literalEnvKeys` to match. Update
`docs/workflows/end-conditions.md` (Step presets) and the schema description of
step-preset `params` if the wording changes. Tests:
`src/test/unit/StepPresetMaterializer.test.ts` and
`src/ui/webview-react/test/utils/saveStepPreset.test.ts`.
