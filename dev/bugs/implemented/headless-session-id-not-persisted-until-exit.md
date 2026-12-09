# Headless steps persist their session ID only after the CLI exits

- **Found:** 2026-12-08 by Claude, while investigating `final-step-runtime-writes-land-on-appended-step.md`
- **Area:** `src/core/harness/shared/HeadlessLogTail.ts`, `src/core/harness/shared/CliExecutionRunner.ts`
- **Resolution:** fixed in this commit

## Symptom

In run `bug-drain-2026-12-08T22-48-22-834`, step 6 (codex-cli, headless) resolved its session ID 0.5 s after it started. The log shows `[HeadlessLogTail] Session ID from stdout: 01a2580a-e034-…` and `Found session log via session ID`. The ID was never written to `_runtime.sessionId`. VS Code was killed 3.5 minutes later, mid-step. The run therefore kept no session ID for step 6 (here it kept a wrong one, see the linked bug). The next `resumeSession: true` step could not continue the work.

## Root Cause

In headless mode, `CliExecutionRunner` calls `persistResolvedSessionId` only after the process exits (`src/core/harness/shared/CliExecutionRunner.ts` ~line 1268, from `collected.extractedSessionId`). `HeadlessLogTail` learns the ID early (`onSessionIdResolved`, ~line 342), but uses it only to abort sessionless discovery and never reports it to the runner. Interactive mode persists the ID when it discovers it (~line 1032), so a crash there still leaves a resumable ID.

## Suggested Fix

Give `HeadlessLogTail` a session-resolved callback that the runner wires to `persistResolvedSessionId(session, id)`, matching the interactive path. Test: a headless run whose ID resolves from stdout has `_runtime.sessionId` set before the process exits.
