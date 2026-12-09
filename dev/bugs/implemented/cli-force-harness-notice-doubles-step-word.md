# `--force harness` notices say "step step N" and "step finalStep"

- **Found:** 2026-12-09 by Claude (bug-hunt final step, CLI review subagent)
- **Area:** `src/cli/CliPropertyOverrides.ts`
- **Resolution:** fixed in this commit

## Symptom

```
$ ctrlyoke run fm.ctrlyoke.yaml --dry-run -H claude-cli --force harness
step step 1 ("first") model "gpt-5" dropped: it was set for codex-cli
step finalStep model "gpt-5" dropped: it was set for codex-cli
```

The notice should read `step 1 ("first") model "gpt-5" dropped…` and
`finalStep model "gpt-5" dropped…`.

## Steps to Reproduce

Use a workflow where step `first` and the `finalStep` both set
`harness: codex-cli, model: gpt-5`. Then run the command above. A real `run`
prints the same text.

## Root Cause

`getStepLabel` (`src/cli/CliPropertyOverrides.ts` ~400) already returns
`step N ("name")`, or `finalStep` for the final step. `applyForcedFlagToStep`
(~254) prepends `"step " +` to it anyway.
`src/test/unit/CliForcedOverridePersistence.test.ts` (~109) asserts the doubled
text, so the test locks the bug in.

## Suggested Fix

Drop the extra `"step " +` prefix, fix the test assertion, and check for other
callers of `getStepLabel` that add the same prefix.
