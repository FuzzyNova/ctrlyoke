# CLI usability: driving and supervising a run from the terminal

**Status:** in progress (written 2026-12-08; implementation started 2026-12-10). See Progress.

## Background

On 2026-12-07 a long orchestrator run (`unified-preset-library-plan-…`, 31
steps, 12 final-step passes, about 4.8M tokens) was supervised entirely from
the CLI by an agent. The agent used `ctrlyoke continue` and `ctrlyoke append`
in a background shell after a VS Code crash had cancelled the run. Over the
day the run stopped four times:

1. A VS Code window crash cancelled every lane
   (`dev/bugs/implemented/host-shutdown-merges-cancelled-lane-worktree.md`).
2. A leftover directory blocked a lane from recreating its worktree
   (`dev/bugs/implemented/stale-managed-worktree-dir-blocks-continue.md`).
3. The Codex usage window ran out mid-lane (no usage guard was set).
4. A dashboard on another host wrote `stopped` into the run while the CLI was
   executing it, so the final step's `append_step` was refused
   (`dev/bugs/implemented/dashboard-load-forces-live-cli-run-stopped.md`).

Each time, `continue` or `append` resumed the run without losing work. That
part works. Everything around it took detective work. These improvements
come from that session, ordered by how much time each would have saved. They
are independent and can ship separately.

All of them are additive changes to the CLI contract. Exit codes, flags and
`--json` envelopes are public (see "Project Status" in `CLAUDE.md`), so new
information goes into new JSON fields and new commands or flags. Existing exit
codes keep their meanings.

## 1. `ctrlyoke wait`: block until a run changes

**Problem.** Nothing in the CLI waits for a run that another process owns. To
check that a restart had taken (a lane running again, no immediate failure),
the agent polled `ctrlyoke status` and grepped the output file in shell loops.
A supervisor that only wants to know when the run needs attention has no
command to block on.

**Proposal.**

```bash
ctrlyoke wait --workflow <key> --run <ref> [--until settled|step-change|attention] [--timeout <s>] [--json]
```

- `settled` (default) returns when the run reaches a terminal or paused state.
- `step-change` returns when the current step, a parallel member or a
  final-step pass starts or ends.
- `attention` returns on anything a human or supervisor should look at: a
  failed step or lane, a pause, a usage-guard stop, or a step waiting for input.
- The exit code reports what it returned on (settled successfully, settled
  with failure, step change, timeout). `--json` prints the same end-of-run
  record as item 2.
- Read-only: it watches the run file, `runner.json` and the timeline the way
  `ExternalRunWatchSession` does, and never takes the runner lock.

## 2. Say why a run ended, and what to do next

**Problem.** A quota stop, a worktree path collision and an ordinary step
failure all end `continue` with exit code `1` and "Workflow ended: error". The
cause was only found by searching about 80k lines of streamed output for
"usage limit" or "path collision". A supervisor can't tell "retry after
7:17 PM" from "fix something first".

**Proposal.** Add these fields to the final `--json` record of `run`,
`continue`, `append` and `rerun`, and to `history runs --json` for the run:

- `endReason`: a typed union (`completed`, `stepFailed`, `endConditionFailed`,
  `harnessQuotaExhausted`, `harnessError`, `harnessNotFound`, `worktreeSetup`,
  `worktreeCollision`, `interrupted`, `guardrail`, `hostShutdown`, …) with the
  failing step selector and the harness's own message.
- `resumable: boolean` and, when known, `resumeAt` (for a quota stop, the
  harness's reset time, which Codex reports in its error text and ctrlyoke
  already stores for `ctrlyoke usage`).
- `nextCommand`: the exact command to resume (`ctrlyoke continue --workflow …
--run …`) or a short note on what to fix first.

The text output ends with the same information on one line. Exit codes stay as
they are. Define the reason union once in `src/types/` and use it in the CLI,
MCP `workflow_status` and the dashboard.

## 3. Warn when a final step's queueing is refused

**Problem.** On pass 8 the final step planned round 8 and called
`append_step`, which was refused ("the attached ctrlyoke workflow run is no
longer executing"). The agent noted that in the plan doc and finished. The
CLI then printed "✓ Workflow completed successfully". The run had quietly
stopped short of its goal, and nothing in the output said so.

**Proposal.**

- Record a timeline event when an MCP mutation tool refuses a call from the
  run's own harness (tool, reason, step selector).
- If any such refusal happened during the final step's last pass, end the run
  as "completed with warnings": a `warnings` array in the `--json` record and
  a yellow line in the text output. Keep exit code `0`, unless a future flag
  such as `--strict-warnings` asks for otherwise.
- The dashboard shows the same warning on the final-step card.

## 4. `continue --dry-run`: preview what will run

**Problem.** Before resuming the crashed run, it took reading
`docs/cli/ctrlyoke.md` and `docs/workflows/worktrees.md` to work out that
cancelled lanes count as pending, that `continue` reconnects stopped children,
and that a child whose worktree directory was removed is recreated from its
branch. Uncommitted partial work in two lane worktrees was committed by hand
first, because it wasn't clear whether it would survive.

**Proposal.** `ctrlyoke continue --dry-run [--json]` (and the same for
`append`) lists, without changing anything:

- which steps, parallel members and children will run, and why (pending,
  cancelled, failed and to be retried);
- for each managed-worktree child, whether its worktree is reused,
  recreated from its branch, or newly created, and whether it has uncommitted
  changes;
- preflight problems that would fail at once: a non-worktree directory at a
  managed path, a runner lock held by a live process, a lineage draft or
  pending edit, a quota window that is already exhausted for a harness the
  next step uses.

## 5. Show lane progress and whether a lane is stuck

**Problem.** `ctrlyoke status` lists the running lanes of a parallel group,
but only with name, state and step number. `history steps --json` on the
parent reports `harness: null`, `model: null`, `elapsedSeconds: null` and
`attempts: 0` for every sub-workflow step, because the child's numbers are not
rolled up. A lane that has been silent for 20 minutes looks the same as one
that is busy.

**Proposal.**

- `status` (text and `--json`) adds, for each running step and lane: harness,
  model, elapsed time, tokens so far (from `live-usage.json`), and
  `lastOutputAgo`, the time since its last output event.
- `history steps` rolls up a sub-workflow step's latest child attempt:
  harness and model (or "mixed"), elapsed, attempts and tokens.
- MCP `global_status` has the same gap; see `GLOBAL_STATUS_STEPS_PLAN.md`,
  which covers the current-step detail there. Share the rollup code.

## 6. `history show --follow`: stream a running run

**Problem.** The run's output could only be watched because the agent owned
the backgrounded process's output file. Someone who started a run in one
terminal, or in VS Code, can't tail it from another terminal.
`history show` reads only what has been recorded so far.

**Proposal.** `ctrlyoke history show --follow` keeps reading `events.jsonl`
after printing the recorded output and renders new events as they arrive,
across steps, parallel members (prefixed like the live CLI output) and
final-step passes. It exits when the run settles. It combines with `--step`,
`--kind` and `--json --events`.

## 7. Delete a run from the CLI

**Problem.** A dashboard click created a stray idle run that held all 19
completed steps as pending. Running it would have redone every lane. The CLI
could not remove it: `history trash` lists, restores and purges, but nothing
moves a single run into Recently deleted. That took the dashboard's
**Delete Run**, and opening the dashboard was exactly what had damaged the
live run earlier.

**Proposal.** `ctrlyoke history delete --workflow <key> --run <ref>` (and
`--workflow` alone for the whole lineage) moves the target to Recently
deleted, with the same guards as the dashboard (refuses a run that is
executing or has a running or paused child) and the same `--json` envelope as
the other `history` commands. Restoring stays `history trash restore`.

## 8. Resume after a quota reset without enabling usage guard

**Problem.** The run hit the Codex usage window with usage guard off. The
error text included the reset time ("try again at 7:17 PM"), but the run just
ended `error`, and resuming meant noticing, waiting and running `continue`
again.

**Proposal.** `continue` / `run` / `append` take `--wait-for-quota`. When a
step fails with a recognised quota-exhausted error, the run pauses until the
reset time (taken from the harness's error, or from the stored quota window)
and resumes the same step, as an automatic usage-guard resume does, but only
for this invocation and without configuring usage guard. Without the flag,
item 2's `resumeAt` and `nextCommand` still tell the supervisor when and how
to resume.

## Related

- `dev/bugs/implemented/dashboard-load-forces-live-cli-run-stopped.md`: the
  root cause of the item 3 symptom. Item 3 is still worth doing, because a
  refusal can have other causes.
- `ctrlyoke usage [--harness <id>] [--json]` already reports quota windows
  and token totals from the CLI. Items 2, 4 and 8 should read quota state
  through the same store instead of parsing harness text a second time where
  they can.

## Progress

### Done

Nothing yet. Pass 1 (2026-12-10) mapped the code and queued round 1.

### Next

- **Round 1 (queued 2026-12-10, three lanes):**
  - Item 2, CLI half: the shared `RunEndReason` type, a harness quota-error
    classifier, and `endReason`/`resumable`/`resumeAt`/`nextCommand` in the
    final `--json` record of `run`/`continue`/`append`/`rerun`, in
    `history runs --json`, and as one text line.
  - Item 7: `ctrlyoke history delete`.
  - Item 5: lane progress in `status`, and the sub-workflow rollup in
    `history steps`.
- **Round 2:** item 2's MCP `workflow_status` and dashboard halves; item 3
  (refusal timeline event and `warnings`); item 1 (`ctrlyoke wait`, reusing
  the end-reason record for `--json`).
- **Round 3:** item 6 (`history show --follow`, sharing item 1's watcher);
  item 4 (`continue`/`append --dry-run`).
- **Round 4:** item 8 (`--wait-for-quota`, built on item 2's classifier and
  the usage-guard pause path), then a requirement-by-requirement sweep.

### Decisions

- **`endReason` is derived, not persisted.** It is computed from what the run
  already stores (terminal `executionState`, the failing step's
  `failureKind`/`failureMessage`/`failureSource` via `selectTerminalFailure`,
  `stopReason`, `pauseReason`), plus a classifier over the harness's error
  text. That gives `history runs` the same answer for old runs with no
  persisted-format bump. If a reason genuinely can't be derived (for example
  telling `hostShutdown` apart from `interrupted`), the step may add an
  optional field to the run's runtime instead and say so.
- **Quota recognition is single-sourced.** Nothing in `src` recognized a
  quota-exhausted error before this work. One classifier in `src/utils/`
  (per-harness patterns, starting with Codex "usage limit … try again at" and
  Claude's usage-limit text) serves items 2, 4 and 8. `resumeAt` prefers the
  stored quota window (`readStoredHarnessQuota`) when it reports the window
  exhausted, and falls back to the time parsed from the error text.
- **New exit codes start at 7**, and only `wait` (item 1) gets new ones.
  `run`/`continue`/`append`/`rerun` keep theirs.
- **`history delete` uses the existing trash core**
  (`OutputHistoryManager.deleteRunByRef`, `HistoryTrashRepository`,
  `trashLineage`) with `HISTORY_TRASH_REQUESTERS.CLI`, plus a runner-lock
  check for a single run, because the dashboard's executing-run guard is
  in-process only.
- **Harness spread:** Codex's weekly window was at 88% on 2026-12-10 (resets
  2026-12-11 15:47 UTC), so round 1 runs on Claude Code. Later rounds should
  move work back to Codex once it resets.

No open questions for Nathan yet.
