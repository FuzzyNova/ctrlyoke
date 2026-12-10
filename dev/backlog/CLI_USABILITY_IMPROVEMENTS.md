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

- **Round 1 (reviewed 2026-12-10, pass 2):**
  - Item 2, CLI half (~709d80558, merged in ~b6ea7422e after a CHANGELOG
    conflict): `RUN_END_REASON_KINDS` in `DashboardConstants.ts`,
    `RunEndReason` in `CtrlYokeTypes.ts`, the pure classifier
    `src/utils/HarnessQuotaErrorClassifier.ts`, the derivation
    `src/utils/RunEndReasonDerivation.ts` (`deriveRunEndReason`,
    `deriveRunEndReasonFromRunFile`, `RUN_END_REASON_LABELS`), the four
    fields in the `run`/`continue`/`append`/`rerun` `--json` record and
    `history runs --json`, and the `Ended: … Next: …` text line. Kinds added
    beyond the spec: `paused` and `unknown`.
  - Item 7 (~e1b4cdb47): `ctrlyoke history delete`, with a runner-lock check
    for a single run; whole-lineage deletes use `trashLineage`, which already
    checks the lock.
  - Item 5 (~1af5c077c): `src/core/orchestration/RunProgressRollup.ts`
    shared by `status` (via `GlobalWorkflowStatusService`, so MCP
    `global_status` gets it too) and `history steps`. The field is
    `lastOutputAgoSeconds` (plus `lastOutputAt`), not `lastOutputAgo`.

### Next

- **Round 2 (queued 2026-12-10, three lanes):**
  - Item 2, the rest: `endReason` (and the flat fields) in MCP
    `workflow_status`, the dashboard's ended-run display, and a derivable
    `hostShutdown` (see Decisions). Also single-source the end-condition
    failure message prefix the derivation matches on.
  - Item 3: the refusal timeline event, `warnings` in the CLI `--json` record
    and a yellow text line, and the dashboard final-step card warning.
  - Item 1: `ctrlyoke wait`.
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
- **`wait` exit codes:** `0` the run settled `completed`; `7` it settled
  any other way (error, stopped, paused); `8` `--until step-change` saw a
  change; `9` `--until attention` saw something needing attention while the
  run is still going; `10` `--timeout` elapsed. Existing codes keep their
  meanings (`2` for usage errors, including a workflow or run that doesn't
  exist).
  `--until attention` on a run that settles returns `0`/`7` as for `settled`.
- **Item 3's refusal event is written by the executing host**, the single
  writer of `events.jsonl`, not by the MCP server process. The refusal text
  in `mcp-server.ts` becomes an exported constant prefix the host can
  recognize in the step's ctrlyoke tool results; if the round-2 step finds a
  cleaner channel that keeps one writer, it may use that and say so.
- **`history delete` uses the existing trash core**
  (`OutputHistoryManager.deleteRunByRef`, `HistoryTrashRepository`,
  `trashLineage`) with `HISTORY_TRASH_REQUESTERS.CLI`, plus a runner-lock
  check for a single run, because the dashboard's executing-run guard is
  in-process only.
- **`hostShutdown` gets one optional persisted field.** Round 1 found that a
  host shutdown and an interruption are stored identically, so the reason
  can't be derived. Round 2 adds an optional, additive run-runtime field
  recording that the host's deactivation cancelled the run (older readers
  ignore it, older runs keep deriving `interrupted`), so no format bump.
- **`endConditionFailed` is recognized by message prefix** ("End condition
  failed…" / "End condition validation failed" from `EndConditionHandler.ts`).
  Adding a `FAILURE_KINDS` value would change a persisted contract for little
  gain; instead round 2 moves the prefix into one exported constant that both
  the handler and the derivation use.
- **On the CLI path the run-level harness is used for the stored-quota
  lookup**, because `PromptResult` carries no harness; `history runs` uses the
  failing step's own harness. Acceptable until a step mixes harnesses and hits
  a quota on a non-default one.
- **Harness spread:** Codex's weekly window was at 88% on 2026-12-10 (resets
  2026-12-11 15:47 UTC), so rounds 1 and 2 run on Claude Code (55% of its
  week used at round 2). Round 3 should move work back to Codex once it
  resets.

No open questions for Nathan yet.
