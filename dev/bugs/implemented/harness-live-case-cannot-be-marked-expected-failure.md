# A live harness case that fails upstream cannot be marked as an expected failure

- **Found:** 2026-12-05 by the backlog review (split from `antigravity-auto-sandbox-blocks-workspace-writes.md`)
- **Area:** `src/test/harness/inline-config.harness.test.ts`, `src/test/harness/capabilityEvidence.ts`
- **Resolution:** fixed in this commit

## Symptom

The live case `antigravity-cli: auto runs an unlisted benign command chained to an allowed one`
fails on Windows on every release `npm run test:harness` run. agy's Auto-mode terminal sandbox
refuses the workspace write (`EPERM`; see
`dev/bugs/rejected/antigravity-auto-approved-command-cannot-write-workspace.md`), and ctrlyoke can't
fix that. The 2026-11-26 decision in `dev/bugs/backlog/antigravity-auto-sandbox-blocks-workspace-writes.md`
was to mark this case as an expected failure on Windows. That was never done, because the suite
has no way to express it:

- `KNOWN_BROKEN_CLAIMS` (`capabilityEvidence.ts:92-99`) only exempts the capability-registry check
  (`HarnessCapabilityRegistry.test.ts`, around line 480). Its doc comment says the suite "still
  asserts them, so it stays red".
- `defineShellProbeTests` (`inline-config.harness.test.ts`, around lines 591-643) asserts every
  case with no exceptions, and Mocha has no xfail.

## Suggested Fix

- Add an optional field to `ShellProbeCase` (around line 459), for example
  `knownBroken?: { platform: NodeJS.Platform; reference: string }`.
- At the antigravity call site (around line 2093), tag the `auto runs an unlisted benign command
chained to an allowed one` case with `platform: "win32"` and
  `reference: "dev/bugs/rejected/antigravity-auto-approved-command-cannot-write-workspace.md"`.
- In `defineShellProbeTests`, when `knownBroken` matches `process.platform`, assert the current
  broken shape instead: the command ran (`SHELL_PROBE_RAN`/`SHELL_PROBE_EXECUTED` is in the
  recorded output) and the marker file is missing. Include the reference in the test title or
  the failure message. Once agy fixes the sandbox, the case goes red again, which signals the
  mark should be lifted.
- Update the comments next to the assertion (around lines 634-636) and above
  `KNOWN_BROKEN_CLAIMS` (`capabilityEvidence.ts:86-90`) to describe the new mark.
- Don't run `npm run test:harness` to verify this, because it is slow and costs money. Do
  `npm run compile` and `npm run typecheck`, and keep the selection logic for a broken case in a
  small pure helper that a unit test under `src/test/unit/` can cover.
