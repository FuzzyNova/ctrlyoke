# Default retry prompts are lost when `defaults.endCondition` names a preset

- **Found:** 2026-12-09 by bug-hunt final step (pass 2)
- **Area:** `src/utils/ConfigurationUtils.ts`
- **Resolution:** fixed in this commit

## Symptom

With settings v3, `defaults.endCondition` can be a preset reference such as
`{ "use": "tests" }`. When it is, the engine never sees the preset's
`retryPrompt` or `passRetryPrompt`, although it does use the preset's
`maxRetries`. A step whose own end condition has no `retryPrompt` and no
`onFail` then stops on its first failure instead of retrying, and a step with
`onPass: retry` loses the default pass-retry prompt. The same default written
inline (the full condition object) retries as expected.

The dashboard disagrees with the engine: `ScriptConditionEditor.tsx` shows the
resolved default retry prompt (`DashboardSettingsSync` sends the resolved
condition), but a run and a Dry Run never use it.

## Steps to Reproduce

1. In `.ctrlyoke/settings.json`, define a library condition preset
   `tests = { usedAs: "endCondition", script: "npm test", maxRetries: 3,
retryPrompt: "Fix the failing tests", passRetryPrompt: "again" }` and set
   `defaults.endCondition` to `{ "use": "tests" }`.
2. `ConfigurationUtils.getDefaultEndCondition()` returns the full preset and
   `getDefaultMaxRetries()` returns 3, but `getDefaultRetryPrompt()` and
   `getDefaultPassRetryPrompt()` both return `""` (confirmed with a probe
   against `out/`).
3. Run a step with `endCondition: { script: "exit 1", maxRetries: 2 }`: it
   stops after the first failure; with the inline default it retries.

## Root Cause

`ConfigurationUtils.getDefaultMaxRetries()` reads the resolved condition
(`this.getDefaultEndCondition()?.maxRetries`), but `getDefaultRetryPrompt()`
and `getDefaultPassRetryPrompt()` (`src/utils/ConfigurationUtils.ts:721-735`)
read the raw stored setting
(`configService.get(CONFIG_KEYS.DEFAULTS).endCondition?.retryPrompt`). For a
`{ use }` reference those fields are undefined unless the reference overrides
them. Callers: `PromptQueue.ts` (retry budget defaults) and
`ExecutionPreviewService.ts` (Dry Run).

## Suggested Fix

Read both prompts from `this.getDefaultEndCondition()` the way
`getDefaultMaxRetries()` does, so a reference resolves to its preset (and any
override on the reference still wins, through `resolveConfiguredDefault`). Add
unit tests for both getters with a `{ use }` default, plus a retry-budget case
showing the step retries.
