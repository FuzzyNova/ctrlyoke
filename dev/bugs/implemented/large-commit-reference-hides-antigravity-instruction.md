# A large ~commit reference hides the step's instruction from Antigravity

- **Found:** 2026-12-04 by the sub-workflow redesign orchestrator (final step, pass 30), reviewing step 132 of run `run-2026-12-02T20-03-52-142Z`
- **Area:** `src/core/HarnessIntegration.ts` (`buildPromptSections`), `src/core/harness/shared/CliPromptPreparer.ts`, `src/core/harness/antigravity/`
- **Resolution:** fixed in this commit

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

agy caps the user message at about 196k characters. ctrlyoke sends the whole prompt and puts
the instruction last, so a large excerpt pushes the instruction past agy's cap:

- Headless Antigravity sets `inlinesGeneratedPromptOnStdin: true` (`AntigravityHarnessAdapter.ts:205`).
  The whole prompt goes to stdin as one stream-json user record
  (`AntigravityHeadlessControlChannel.ts:29-42`), not on argv, so a command-line length limit
  is not involved, and the stdin write completes (`CliTransportCoordinator.ts:868-889`).
- Section order is agent, secrets, skills, context, excerpts, then `<userPrompt>` last
  (`CliPromptPreparer.ts:1053-1092`). Git excerpts have no size cap
  (`ContextExpander.ts:897-905`); `MAX_EXCERPT_BYTES` applies only to file excerpts.
- ctrlyoke moves sections out to files only above `MAX_INLINE_GENERATED_PROMPT_CHARS`
  (400,000, `DashboardConstants.ts:4788`), so this prompt was sent inline in full.
- ctrlyoke doesn't add `<USER_REQUEST>`; that is agy's transcript wrapper. Its closing tag is
  missing, so `unwrapUserRequest` (`AntigravityLogParser.ts:1278`) kept the raw text. ctrlyoke
  truncates nothing on this path, and the model's reply shows it never saw the instruction.

Other harnesses given similar prompts in this run (claude-cli, codex-cli) followed the instruction.

## Suggested Fix

Decided 2026-12-05: a per-harness inline cap.

- Add an optional `maxInlineGeneratedPromptChars` to the harness config (`HarnessConfig`). When
  it is set, `CliPromptPreparer` uses it in place of `MAX_INLINE_GENERATED_PROMPT_CHARS` for
  that harness. Set it for antigravity-cli at about 150,000. Before choosing the exact value,
  look for a documented agy limit. Don't run a live probe without the user's permission.
- No new overflow logic is needed. The existing fallback (`CliPromptPreparer.ts:1112-1122`)
  already moves the largest section, the excerpt here, into a temp file and keeps the
  instruction inline. Check that a ~200k `~commit` excerpt is moved out and `<userPrompt>`
  stays in the inline text.
- Tests: add cases to the existing `CliPromptPreparer` unit tests. A harness with the cap moves
  a large excerpt out at the lower threshold; a harness without it keeps the 400k default.

Out of scope here: capping git excerpts for every harness, and the `committed` end condition
passing a step that did nothing (tracked as `committed-changes` in
`dev/backlog/BUILT_IN_CONDITION_PRESETS_IMPROVEMENTS.md`).
