# Linking a step preset named like an Object.prototype member silently falls back to a copy

- **Found:** 2026-12-09 by bug-hunt final step (pass 4)
- **Area:** `src/ui/webview-react/utils/linkedPresetStep.ts`
- **Resolution:** fixed in this commit

## Symptom

A library step preset named `constructor`, `valueOf`, `toString` or similar
(all valid preset names) can't be linked into a workflow that already has a
`stepPresets` map:

- **Add step menu** (`useAddStepPreset.tsx`): it is inserted as an unlinked copy
  and the preset is not copied into the workflow.
- **Save as preset** with **Link this step** (`SaveStepPresetModal.tsx`): it
  silently falls back to a plain save, and the step is not linked.

## Steps to Reproduce

Call `buildLinkedPresetStep` with `stepPresets: { other: <preset> }` and
`name: "constructor"`. It returns `undefined`; with `name: "ctor"` it returns
the linked step and `{ stepPresets: { ctor: … } }` patch.

## Root Cause

`linkedPresetStep.ts` (~line 46) computes
`const defined = input.stepPresets?.[input.name] !== undefined;`, which finds
inherited `Object.prototype` members. The preset is then left out of the
expansion scope and the patch, and the own-property expansion comes back
unresolved. `SaveStepPresetModal.tsx` (~line 122) guards the same lookup with
`hasOwnProperty`. Same class as
`dev/bugs/implemented/mcp-condition-preset-lookup-accepts-object-prototype-names.md`.

## Suggested Fix

Use an own-property lookup (the existing `getDeclaredPreset` helper or
`Object.hasOwn`). Add a test for `linkedPresetStep.ts` (none exists yet) or in
`src/ui/webview-react/test/hooks/useAddStepPreset.test.tsx`.
