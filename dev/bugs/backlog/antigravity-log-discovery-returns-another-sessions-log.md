# Antigravity log discovery can return another session's log

- **Found:** 2026-12-26 by Claude Code, while checking every harness for the Copilot log-discovery stall. Found by reading the code; not reproduced with two live sessions.
- **Area:** `src/core/harness/antigravity/AntigravityLogParser.ts`
- **Severity:** medium

## Symptom

When two Antigravity sessions overlap (parallel workflows, or a workflow and a manual `agy` run), ctrlyoke can tail the other session's Go `cli-*.log`. Possible results:

- The wrong conversation ID is recorded, so the step shows or resumes the other session.
- The step completes on the other session's `RESPONSE_COMPLETED` line.

## Steps to Reproduce

At the parser level:

1. In a temp home, create two logs in `.gemini/antigravity-cli/log/`, both modified after `startTime`. Neither contains session ID `A`, and the newer one contains session ID `B`.
2. Call `discoverSessionLog("prompt", startTime, "A")`.
3. It returns session `B`'s log at once. It should keep looking for `A`.

Calling it with no session ID also returns the newest log, whichever session wrote it.

## Root Cause

`AntigravityLogParser.discoverSessionLog()` looks once for a candidate that contains the session ID, then ends with `return candidates[0] ?? null`. That has two problems:

- **With a session ID:** a miss usually means agy has not written the ID to its log yet, but the newest log is returned as if it had matched. There is no retry, unlike the other file-based parsers, which use `retryWithBackoff`.
- **Without a session ID:** `_promptText` is ignored, so nothing ties the newest log to this run. `AntigravityHarnessAdapter.extractSessionIdFromLogs()` relies on this path when the statusline snapshot and `last_conversations.json` both miss. Its comment says the cache "can miss under parallel workflows", which is exactly when the newest log is least reliable.

A wrong log can also replace a correct ID. `readNewLines()` passes the result of `mainSessionIdFromGoLogLine()` to `setCachedSessionId()`. That method ignores a different ID on an update-stream line once the session is known, but accepts any ID on a `MAIN_SESSION_MARKERS` line. The other session's log has such lines too.

## Suggested Fix

- With a session ID, retry with `retryWithBackoff` until a candidate contains it, honoring `signal`. Never return a log that lacks the ID. First check what callers do with `null`, because the transcript can be read by session ID without the Go log.
- Without a session ID, return a log only when it is the sole candidate, or when something in it identifies this run. Check whether the Go log records the workspace path, the process ID, or the prompt. `BaseLogParser.findLogByPrompt()` reads JSONL, so it does not apply to this plain-text log.
- Add tests for both cases. The existing test, "finds the newest matching CLI log in the Antigravity log directory", has only one candidate after `startTime`, so it should still pass.
