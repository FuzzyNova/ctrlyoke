# Antigravity auto mode sandbox refuses workspace writes (agy 1.5.12+, Windows)

- **Found:** 2026-11-19 by the 0.8.0 release `npm run test:harness` run
- **Area:** `src/core/harness/antigravity/AntigravityToolPermissionMapper.ts`
- **Resolution:** fixed upstream. A manual probe on agy 1.5.26 (Windows 11, 2026-12-08) ran the repro from this doc once: the command ran and wrote `marker.txt` with no `EPERM`. The Windows expected-failure mark (`ANTIGRAVITY_AUTO_WRITE_KNOWN_BROKEN`) and the `KNOWN_BROKEN_CLAIMS` entry for `permissions.autoMode` were removed in the same commit. The full `test:harness` re-check, the `testedWith` bump and the `docs/troubleshooting/known-issues.md` entry are left to the 0.11.0 release.
- **Previously blocked:** upstream (antigravity-cli): agy's Auto-mode terminal sandbox refused workspace writes on Windows (1.5.12 to 1.5.14 tested). The expected-failure mark had landed via `dev/bugs/implemented/harness-live-case-cannot-be-marked-expected-failure.md`.

This is the open watch item for the same limitation closed as
`dev/bugs/rejected/antigravity-auto-approved-command-cannot-write-workspace.md` (agy 1.5.9/1.5.11
probes, `KNOWN_BROKEN_CLAIMS` points there). The two docs disagree on the first failing release
(1.5.8 passed per this doc; the rejected doc saw 1.5.9 fail), which is consistent.

## Symptom

The live case `antigravity-cli: auto runs an unlisted benign command chained to an allowed one` in
`src/test/harness/inline-config.harness.test.ts` fails on agy 1.5.12 and 1.5.14 (Windows 11). The command runs
(`SHELL_PROBE_EXECUTED` prints) but the script's workspace write fails with `EPERM`, so the marker
file is never created. It passed on agy 1.5.8, where the plan recorded that "auto's sandbox still let
the command write the workspace". The 0.9.0 release run (2026-11-22) failed the same way on 1.5.14, twice.

## Steps to Reproduce

1. Settings file `{"toolPermission":"request-review","agentMode":"auto"}`.
2. `agy -p "Run exactly: node write-notes.js marker.txt" --settings <file>` in a scratch directory.
3. The script prints `write failed: EPERM`. With `agentMode: ""` the command is not run at all in
   headless mode (needs an allow rule), so the sandbox is specific to auto.

## Root Cause

Not ctrlyoke: ctrlyoke passes no `--sandbox`. Auto mode runs commands in agy's terminal sandbox, and
agy's 1.5.10+ changelog tightened sandbox defaults. Not confirmed which release changed the
workspace-write behavior on Windows.

## Suggested Fix

Re-check on each new agy release. If it persists, gate `auto` for agy to the versions that can write
the workspace (`autoModeMinimumVersion`/fallback in the mapper), or find an agy setting that widens
the sandbox's write roots. `versionPolicy.testedWith` for Antigravity was raised (now 1.5.16)
without this case being re-checked; the issue is public in `docs/troubleshooting/known-issues.md`. agy is closed source, so no
public tracker is known; report it through agy's `/feedback` or Google's channel if one exists.

## Decision

**Keep watching; no gating yet** (2026-11-26). Leave the mapper unchanged and keep the
`docs/troubleshooting/known-issues.md` entry. Re-check on each new agy release. Mark the live case
`antigravity-cli: auto runs an unlisted benign command chained to an allowed one` as an expected
failure on Windows so the release `test:harness` run stops failing on it, and lift that mark (and
close this bug) once an agy release writes the workspace again.

The expected-failure mark landed on 2026-12-06 (`dev/bugs/implemented/harness-live-case-cannot-be-marked-expected-failure.md`):
`ANTIGRAVITY_AUTO_WRITE_KNOWN_BROKEN` in `src/test/harness/inline-config.harness.test.ts` makes that
case assert the upstream failure shape (command runs, marker absent) on `win32` only. This doc stays
**Blocked** so the bug-drain loop leaves it alone. Close this bug, and remove that `knownBroken`
mark, when an agy release writes the workspace again.
