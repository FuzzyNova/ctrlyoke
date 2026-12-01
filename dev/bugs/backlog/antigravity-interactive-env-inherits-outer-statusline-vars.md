# Antigravity interactive spawn inherits an outer run's statusline variables

- **Found:** 2026-11-30 by an antigravity-cli step of the inline-workflow implementation run, while running `npm test` inside an agy step
- **Area:** `src/core/harness/antigravity/AntigravityHarnessAdapter.ts` (`getInteractiveSpawnEnv`), `src/core/harness/shared/ProviderStatuslineRegistration.ts`
- **Severity:** low

## Symptom

`getInteractiveSpawnEnv()` spreads `HarnessAdapterUtils.buildProcessEnv()` (the
host's `process.env`) and then the registration's own statusline variables.
When statusline tracking is disabled, the registration adds nothing, so any
`CTRLYOKE_AGY_STATUSLINE_DIR` / `CTRLYOKE_AGY_STATUSLINE_TOKEN` (and
`CTRLYOKE_STATUSLINE_WORKSPACE_ROOT`) already in the host environment pass
straight through to the spawned agy process.

That happens whenever ctrlyoke itself runs inside an agy step of another
ctrlyoke run (nested use, or developing ctrlyoke with ctrlyoke): the inner agy
process then reports its statusline to the outer run's sidecar directory.

## Steps to Reproduce

1. From an antigravity-cli step of a ctrlyoke workflow, run
   `npm run test:extension -- src/test/unit/AntigravityHarnessAdapter.test.ts`.
2. `does not write settings or statusline env when tracking is disabled` fails:
   `CTRLYOKE_AGY_STATUSLINE_DIR` is defined.
3. The same test passes with
   `env -u CTRLYOKE_AGY_STATUSLINE_DIR -u CTRLYOKE_AGY_STATUSLINE_TOKEN -u CTRLYOKE_STATUSLINE_WORKSPACE_ROOT`.

## Expected

The spawn environment never carries another run's statusline variables: the
registration should delete the inherited keys when it does not set them (for
every harness using `ProviderStatuslineRegistration`, not only agy), and the
test runner should not depend on the host environment.
