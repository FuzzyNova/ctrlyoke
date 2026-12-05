# A large ~commit reference hides the step's instruction from Antigravity

- **Found:** 2026-12-04 by the sub-workflow redesign orchestrator (final step, pass 30), reviewing step 132 of run `run-2026-12-02T20-03-52-142Z`
- **Area:** `src/core/HarnessIntegration.ts` (`buildPromptSections`), `src/core/harness/shared/CliPromptPreparer.ts`, `src/core/harness/antigravity/`
- **Severity:** medium

## Symptom

A headless `antigravity-cli` step (`claude-sonnet-5-5-high`) whose prompt referenced `~1bb7b6873`, an
82-file commit (+1618/−2015), answered "You attached commit 1bb7b68, but your message has no
instruction, so I haven't done anything." It spent 295 output tokens and made no change.
Its `committed` end condition passed because the tree was clean, so the step reported
`completed`.

The user-message events recorded for that turn (`cliOutputEventsAppended` → `userSteer`) total
about 196k characters. They contain `<USER_REQUEST>`, the skill block and the commit diff, but not
the step's own prompt text or a closing `</USER_REQUEST>`. The commit excerpt goes _before_ the
user prompt (excerpts come first in the prompt layout documented in `HarnessIntegration.ts`). So
whatever cut the message off removed the instruction and kept the attachment.

## Steps to Reproduce

1. Queue a headless Antigravity step whose prompt has a short instruction plus `~<sha>` for a
   commit whose diff is around 190k characters or more.
2. Run it. The agent sees only the diff and asks what to do.

## Root Cause

Not yet confirmed. Most likely Antigravity, or its transcript, caps the user message at about
196k characters. ctrlyoke places attachment excerpts ahead of the instruction, so a large
attachment pushes the instruction past that cap. Other harnesses given similar prompts in this
run (claude-cli, codex-cli) followed the instruction.

## Suggested Fix

- Cap the size of each `~commit`/`~diff` excerpt (for example, the `--stat` plus a truncated
  diff with a note to run `git show` for the rest), or
- put the user's instruction before the excerpts (or repeat it after them) when the expanded
  prompt is large, and/or
- warn in the dashboard when an expanded prompt is larger than a harness's known input cap.
