# Final-step retry reads its own failed attempt as the previous final-step pass

- **Found:** 2026-12-09 by bug-hunt final step (pass 17)
- **Area:** `src/core/orchestration/AddressedPriorContextResolver.ts` (`createPriorContextResolver`), `src/core/orchestration/RunOutputResolver.ts` (`resolvePriorContextItems`)
- **Resolution:** fixed in this commit

## Symptom

A `finalStep` that uses `priorContext: finalStepPrevious`, `$finalStep` or
`$allFinalStep` (in its prompt or `retryPrompt`) and whose attempt is retried
by an end condition, or continued after failing, receives its **own** failed
attempt of the current pass as "the previous final-step pass":

- Pass 2, attempt 1 fails the end condition. The retry's prior context holds
  pass 2's failed output instead of pass 1's output.
- Pass 1's retry receives its own failed output although no earlier pass exists.

The schema says `finalStepPrevious` "injects the immediately preceding
final-step pass output", and the docs say `$allFinalStep` pulls in every
*earlier* pass.

## Steps to Reproduce

1. Record a timeline with queue step q1, final-step pass 0 settled ("pass one"),
   and a settled failed attempt of final-step pass 1 ("pass two failed attempt").
2. Call `createPriorContextResolver(...)(["finalStepPrevious"], steps, steps.length)`
   — exactly what `CliPromptPreparer` passes for a final-step attempt.
3. Expected `["pass one"]`; actual `["pass two failed attempt"]`.

(Confirmed with a scratch Mocha test, since deleted.)

## Root Cause

Queue steps keep themselves out of their prior context because
`mergePriorContextReferences` takes only indices below `groupStartBoundary`.
Final-step passes have no equivalent bound on the same-run path:
`resolvePriorContextItems` filters passes only by
`cutoff?.finalStepPassesVisible` (`RunOutputResolver.ts` ~1685), and
`createPriorContextResolver` never supplies a cutoff. Its callback signature is
`(contexts, allPrompts, groupStartBoundary)`, so `CliPromptPreparer.ts` (~500)
cannot say which pass is running. `WorkflowExecutor` passes
`resolvePriorContextItems` unchanged for both the initial attempt and retries of
a final-step target.

The `$parent:` path already applies the right rule:
`computeParentLaunchScope` sets `finalStepPassesVisible: target.loopIndex`
("only passes before this one count").

## Suggested Fix

Let the prior-context callback know the running target, e.g. an optional
`finalStepPassesVisible` argument (or the target itself) next to
`groupStartBoundary`. For a final-step target, `createPriorContextResolver`
passes `{ finalStepPassesVisible: target.loopIndex }` as the cutoff to
`resolvePriorContextItems`; queue-step targets keep today's behaviour. Thread the
running pass's `loopIndex` from the executor through `workflowContext` to
`CliPromptPreparer`. Dry-run preview should apply the same bound.

Tests: `src/test/unit/AddressedPriorContextResolver.test.ts` (the callback
contract with a settled current-pass attempt) and
`src/test/unit/CliPromptPreparer.test.ts` (a final-step `workflowContext`
forwards the bound).
