# read_output cannot show an earlier attempt of a retried step

- **Found:** 2026-12-18 by the orchestrator final step (editable running sub-workflow settings plan, round 2 review)
- **Area:** `src/mcp-server.ts` (read_output handler), `src/core/orchestration/RunOutputResolver.ts` (`earlierAttempts`), `src/core/HarnessIntegration.ts` (prior-context rendering)
- **Resolution:** fixed in this commit

## Symptom

An orchestrator that wants to know why a lane failed its first attempt cannot find out
through MCP. For a step whose end condition retried it, `read_output` returns:

- `prompt`: the **original** step prompt;
- `responseText`: the **last** attempt's response (the retry's).

These are two different attempts presented as one prompt/response pair. The first attempt's
response is not returned at all. The only trace of earlier attempts is `<earlierAttempts
count="N">`, which carries the files they changed and no text. `read_output` has no
parameter to select an attempt.

Concrete case: in round 1 of the editable sub-workflow settings plan, two Codex lanes
(`children/e9e7164d814d/1`, `children/d62d1790e2bd/1`) gave up on their first attempt
after a few reads ("I couldn't complete the implementation in this turn… I did not make or
commit any changes"). `read_output` showed only the retry's reply ("The working tree is
clean… I'll run the full test suite, then record an empty commit"), which made it look as
if the agent had misread the task. The real first-attempt text was found only by reading
the child's `events.jsonl` directly.

## Steps to Reproduce

1. Run a step with a `made-commits` end condition whose agent ends its first attempt
   without committing, so the retry runs.
2. Call `read_output` for that step (or for the lane's child run with `run.child`).
3. Observe that the first attempt's response is missing, and that `prompt` and
   `responseText` belong to different attempts.

## Suggested Fix

- Add an optional `attempt` selector to `read_output` (0-based or 1-based, matching how the
  timeline numbers `attemptIndex`), returning that attempt's prompt (the original prompt or
  the retry prompt), response, commands and end-condition verdict.
- With no selector, keep today's default but label it: return the last attempt's own prompt
  (the retry prompt) with its response, and list the earlier attempts with their index,
  start reason, end-condition verdict, and a short tail of their response. That way an
  orchestrator can see that a retry happened and why, and ask for the full text.
- Apply the same labelling to the `$previous`/`$step` prior-context rendering, which
  shares `earlierAttempts`.
- Test: a step with one failed and one passing attempt; `read_output` with each attempt
  index returns that attempt's text, and the default output never pairs the original prompt
  with the retry's response.
