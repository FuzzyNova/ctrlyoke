# Hiding a condition preset from agents bakes it into linked steps

- **Found:** 2026-12-09 by bug-hunt final step (claude-cli)
- **Area:** `src/types/StepPresetMaterializer.ts`, `src/types/PresetResolution.ts`, `src/types/SettingsDefaultConditions.ts`, `src/utils/PresetsPatch.ts`
- **Resolution:** fixed in this commit

## Symptom

Unchecking **Available to agents (MCP)** on a condition preset (`mcp: false`)
changes how linked steps (`- preset: <name>`) resolve it. A linked step whose
step preset carries its own copy of that condition stops referring to the
workflow's preset (`endCondition: { use: committed }`) and gets the condition
copied in instead (`{ script: ..., env: {} }`). As a result:

- the preset's row says "Nothing uses this preset: no step refers to it and
  agents can't use it", and the section header offers **Remove unused**, which
  deletes a preset those steps were using a moment earlier;
- the step drawer's Definitions page stops listing the preset;
- later edits to the workflow's preset no longer reach those steps.

`mcp` only controls whether agents can see the preset (the docs say authored
references still resolve), so toggling it should not change any of this.

## Steps to Reproduce

Executed against the compiled `out/types/StepPresetLinks.js` and
`ConditionPresetUsage.js`:

```js
const committed = { script: "git diff --quiet", usedAs: "endCondition" };
const stepPreset = {
  conditions: { committed: { ...committed } },
  step: { prompt: "do it", endCondition: { use: "committed" } },
};
const def = (wf) => ({
  conditions: { committed: wf },
  stepPresets: { fix: stepPreset },
  steps: [{ preset: "fix" }],
});
expandStepPresetReferences(def({ ...committed })).steps[0].endCondition;
// {"use":"committed"}   countPresetReferences -> {"committed":1}
expandStepPresetReferences(def({ ...committed, mcp: false })).steps[0]
  .endCondition;
// {"script":"git diff --quiet","env":{}}   countPresetReferences -> {}
```

In the dashboard: save a step that uses `committed` with **Save as preset**
(the preset gets its own copy of `committed`), queue the preset as a linked
step, then uncheck **Available to agents (MCP)** on `committed`.

## Root Cause

`carryConditions` (`StepPresetMaterializer.ts:~328`) calls
`decidePresetCarry(workflowPreset, carriedPreset, jsonDeepEqual)`
(`PresetResolution.ts:53`). Equal → keep the reference; different → bake. The
comparison includes the `mcp` visibility flag, so two otherwise identical
presets compare as different once one of them has `mcp: false`.

The same flag-sensitive comparison appears in:

- `SettingsDefaultConditions.ts:~163` (`stableStringify(own) === stableStringify(preset)`):
  a settings `defaults.endCondition: { use: X }` is baked when the run's `X`
  differs only by `mcp`;
- `PresetsPatch.ts:~99`: a copy-in is refused as "a different condition preset"
  when the two differ only by `mcp`.

`resolveConditionPreset` already strips `mcp` (`ConditionPresetResolver.ts:~323`),
so it never affects how a condition runs.

## Suggested Fix

Compare preset bodies with the visibility flag removed: a single helper (e.g.
`conditionPresetsEquivalent(a, b)` next to `decidePresetCarry`) that strips
`mcp` from both sides before `jsonDeepEqual`, used by all three sites. Tests:
`StepPresetLinks`/`StepPresetMaterializer` unit tests (a carried copy that
differs only by `mcp` keeps the reference), a `SettingsDefaultConditions` case,
a `PresetsPatch` case, and a `WorkflowPropertiesPanelPresetMcp` UI case
(hiding a preset that linked steps use doesn't flag it unused).
