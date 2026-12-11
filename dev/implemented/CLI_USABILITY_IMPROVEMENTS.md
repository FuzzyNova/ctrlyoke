# CLI usability: driving and supervising a run from the terminal

**Status:** complete (written 2026-12-08; implemented 2026-12-10). See Progress.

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
    shared by `status` (via `GlobalWorkflowStatusService`'s opt-in
    `includeProgress`, which MCP `global_status` does not turn on; see
    Decisions) and `history steps`. The field is `lastOutputAgoSeconds`
    (plus `lastOutputAt`), not `lastOutputAgo`.

- **Round 2 (reviewed 2026-12-10, pass 3):**
  - Item 2, the rest (~b5768b8f4, merged in ~113286807): `endReason` and the
    flat fields in MCP `workflow_status` metadata once a run is not
    executing; `RunSummary.endReason` shown by `RunSummaryBanner` with a
    copyable next command; optional `_runtime.cancelCause`
    (`RUN_CANCEL_CAUSES`) deriving `hostShutdown`; `END_CONDITION_FAILURE_TEXT`
    shared by `EndConditionHandler`, `WorkflowExecutor` and the derivation;
    `runEndReasonFields` single-sourced in `RunEndReasonDerivation`.
    Review fix ~d2f113906: the CLI's Ctrl+C also calls
    `WorkflowInstance.shutdown()`, so it was stamping `hostShutdown` and the
    extra run-file write broke two `cli-subworkflow` continue tests; the cause
    is now an explicit `shutdown(cause?)` argument.
  - Item 3 (~085e10082, merged by hand in ~0345f88c4 after conflicts with the
    item 2 lane): `src/utils/McpMutationRefusal.ts` prefix, the
    `mcpMutationRefused` timeline event, `RunWarningDerivation`
    (`RUN_WARNING_KINDS.FINAL_STEP_QUEUEING_REFUSED`), `warnings` in the
    `run`/`continue`/`append`/`rerun` `--json` record, the yellow
    "Completed with warnings" line, and the `FinalStepFooter` warning. Review
    fix ~b144d2d1e: the prefix only counts when a short error label precedes
    it, so a tool result quoting an old refusal (reading `events.jsonl`) no
    longer warns.
  - Item 1 (~15d3d780e): `ctrlyoke wait` (`src/cli/RunWaitCommand.ts`) on the
    reusable `src/core/orchestration/RunStateWatcher.ts`, exit codes 7–10 in
    `CliExitCode.ts`. Gaps carried into round 3 (see Next).

- **Round 3 (reviewed 2026-12-10, pass 4):**
  - Item 1 hardened (~823af0835): the `awaitingInputChanged` timeline event
    (`AwaitingInputRecorder`, read by `AwaitingInputTail`), the attention
    baseline, `wait --expect-start`, read-error tolerance in `watchRun`,
    `warnings` in `wait --json` and `history runs --json` (always an array),
    and deduped warnings. Event kind `awaiting-input` in `WAIT_EVENT_KINDS`.
  - Item 6 (~1328533e6): `history show --follow`
    (`src/cli/HistoryFollowSession.ts`) on `watchRun` and `RunWaitEvaluator`,
    with the byte-offset tail extracted as `JsonlTail`.
  - Item 4 (~4cef8a6d2): `continue`/`append --dry-run`
    (`src/core/orchestration/ContinuationPreview.ts`,
    `src/cli/ContinueDryRunCommand.ts`), sharing
    `getCancelledContinuationRewind` with `PromptQueue` and
    `WorktreeManager.classifyManagedPath` with the real check. Review fix
    ~4e775da66: the preview's binary step-kind branches failed
    `StepKindBranchGuard` (the round's only `npm test` failure), and its
    `CONTINUE_STEP_KINDS` duplicated `STEP_TYPES`.

- **Round 4 (reviewed 2026-12-10, pass 5):**
  - Item 1/6 hardening (~c262c81f2, merged in ~38d4563c6): `--follow --child`
    watches the child's own state and `events.jsonl` (liveness from the root's
    lock, since a child has none of its own); `JsonlTail.readNewLines` hands
    lines over per chunk; `ResolverDefinitionState` carries the definition
    across follow batches; a timeline rollback re-reads from byte 0 and dedupes
    by sequence; `ReadErrorTolerance` shared by `watchRun` and the follow;
    awaiting-input events name the attempt actually waiting; `history runs
--json` scans warnings through `mapWithConcurrency` (8). Review fix
    ~1ce34bc81: the follow's pump results repeated `"failed"`/`"idle"`
    literals (the round's only `npm test` failure, in `find-hardcoded-strings`).
  - Item 4 hardening (~541cc2f29, merged by hand in ~8ff3f37d8 after a
    CHANGELOG conflict): `ENOENT` tolerance restored in `classifyManagedPath`;
    `assertManagedCheckoutUsable` shared by the real check and the preview;
    appended index via `resolveQueueInsertIndex`; appended `parallelGroups`;
    final-step harness in the quota check; `getFinalStepContinuationPlan` and
    friends in `StepStatusDerivation.ts`, shared by `PromptQueue`,
    `WorkflowStartupPipeline` and the preview (reviewed as
    behavior-preserving).
  - Item 8, first cut (~6afb475ea): `--wait-for-quota` on
    `run`/`rerun`/`continue`/`append`, CLI-only. **Not accepted as done**:
    the run ends `error` and releases its runner lock before the CLI waits,
    so `wait` exits `7`, `status`/MCP/dashboard offer Resume, and a second
    `continue` during the wait races this process's later `instance.resume()`.
    The quota lookup also uses the settings' default harness instead of the
    run's (`cli.ts` `quotaHarness = harness`; the `Ended:` line and
    `--json` `endReason` share that bug), so a Codex limit under a Claude
    default is never recognized. Reworked in round 5.

- **Round 5 (reviewed 2026-12-10, pass 6; full `npm test` green):**
  - Item 8 reworked (~d1009d6ef): a quota failure under `--wait-for-quota`
    with a known future reset now pauses the run (`PAUSE_REASON_CODES.USAGE_GUARD`
    via `buildQuotaWaitPauseReason`, lock held by `resolveRunEndReservation`),
    the failed step is rewound (`rewindTerminalFailureForQuotaPause`), and the
    CLI's usage-guard resume loop runs it again. The opt-in is
    `WorkflowInstance.setWaitForQuota` → `context.waitForQuota`. Quota failures
    skip `errorBehavior` retry and `onError: continue`. Announcements go to
    stderr under `--json`/`--quiet`. Child workflows are documented as not
    covered. Accepted with follow-ups (see Next, round 6 lane A).
  - Dashboard live push (~7bdbf19a1, merged in ~ebb9b1324):
    `SHOWN_RUN_SUMMARY_UPDATED` carries `endReason` and warnings to clients
    showing the run (in-host and via `ExternalRunWatchCoordinator`);
    `RunWarningsCache` (stamp-validated LRU, folded incrementally by
    `TimelineRecorder`). Accepted with follow-ups (round 6 lane B).

- **Round 6 (reviewed 2026-12-10, pass 7):**
  - Lane A (quota pause hardening) **delivered only its CLI item**
    (~65fb434ae): `selectQueueRunEndFailure` takes the failing queue step's
    own harness (`_runtime.harness ?? step.harness`), so the CLI's `Ended:`
    line, `--json` `endReason` and stored-quota lookup agree with
    `history runs`; the duplicate `resolveCliRunHarnessAndModel` is gone. The
    step stopped there and reported the other six findings open. They are
    re-queued as round 7 lane A.
  - Lane B (~b2c0aa75b, merged in ~c26249186): the warnings cache converges
    back to incremental (scan records the sequence it read, batches buffered
    during a cold scan are replayed, cold notifications coalesced per run and
    fired only on a refusal or a higher final pass); a warm entry survives a
    file ahead of its stamp; the external watch scans only with a viewer;
    the `summary-retry` waiter settles; a failed view load keeps newer
    pushes; `BoundedLruCache` (`src/utils/`) shared by `RunSummaryCache`,
    `RunWarningsCache` and `ChildRunStore`; `eventsPathFromManifestPath` in
    `WorkflowPaths`; per-target awaiting-input state; the unused
    `getFinalStepContinuationPlan` `loopIndex` removed. Review fix
    ~c8ee8129d: the `dispose()` half of the new waiter test raced the
    immediate push's own publish (the round's only `npm test` failure), and
    `releaseClientPin` cleared the retry timer without settling its waiter.
    Accepted with follow-ups (round 7 lane B).

- **Round 7 (reviewed 2026-12-10, pass 8; full `npm test` green: extension
  11,698, UI 6,637, packaging):**
  - Lane B (~3214b531c): an attempt that completes, fails, is cancelled or
    schedules a retry clears its target's awaiting-input entry (and writes
    the stop event); `attemptTargetForPromptIndex` maps to the final step
    only while the pass is RUNNING; a shrunken `events.jsonl` misses the
    warm entry and the `TimelineRecorder` rollback invalidates it; an entry
    is incremental only once this host folds into it; scans ignore events at
    or past the manifest's committed `nextSequence` and don't cache an
    uncommitted tail; a scan that changes a warm entry's warnings pushes
    them; an invalidated flight no longer answers waiters. Accepted. Its
    awaiting-input test drives `onAttemptTransition` directly rather than a
    real failing step (gap noted for round 8 lane B).
  - Lane A, quota pause hardening, re-run on Claude Code `opus` in this
    checkout after the Antigravity attempt committed nothing (~610f4b728,
    ~57cbccb9e): a group pauses only when every terminally failed member
    has a quota pause; PAUSING is entered before the rewind, a failed
    rewind or an earlier stop ends `error`/`stopped` with the failure kept,
    and "Paused" is announced only once paused; `targetQuotaPauses` drained
    on every outcome; a quota-paused group keeps its anchor snapshot and
    claims; a reset over 8 days ahead, or about a day after this
    execution's previous reset for the harness, is refused
    (`UsageSelectionAssist.ts`); `failingStepHarness` single-sources the
    failing step's harness for queue and final steps in the CLI and
    `history runs`. The step showed the review's final-pass premise was
    wrong: `continue` also runs a pass's appended steps before retrying the
    pass, and the quota resume already matched; it added a merge of
    on-disk appends before the final-pass rewind. Accepted with follow-ups
    (round 8 lane A).
  - Review fix in this pass: `docs/cli/ctrlyoke.md` still said a host
    shutdown reports `interrupted`; the round-1 note above wrongly said MCP
    `global_status` gets the progress rollup;
    `dev/backlog/GLOBAL_STATUS_STEPS_PLAN.md` now points at
    `RunProgressRollup`.
  - Requirement sweep (two read-only reviewers, items 1–8): every
    requirement is implemented and documented. Remaining gaps are tests and
    doc cross-links, queued as round 8 lane B.

- **Round 8 (reviewed 2026-12-10, pass 9; full `npm test` green: extension
  11,717, UI 6,637, packaging):**
  - Lane A (~8783309d8, ~894ede456): `HOUR_MS`/`DAY_MS` exported from
    `src/utils/TimeUtils.ts` and used by the four former private copies;
    `pauseForQuotaFailure` returns not handled / paused / stopped / resumed,
    so a stop during the post-rewind commit ends `stopped` and a Resume that
    cancelled the pause re-runs the rewound step, group (snapshot and claims
    kept) or final pass; the pause is announced and recorded only when this
    call's reason is the one confirmed; a limited lane's message is held
    until the pause is decided, so a refused pause reads as the usual
    "Stopping workflow." error; every limited harness's reset is recorded;
    a rejected group run drains its pauses (a bug the new test found). The
    on-disk-append test passes with or without `mergeDiskStepsUnderLock()`,
    because `setFinalStepRuntime` → `updateWorkingFile()` already merges;
    the call is kept as harmless. An independent review found the flag-off
    path unchanged and no important bugs (nits under Decisions).
  - Lane B (~b80359414, ~db2cdc836, ~58c6707b6, ~b83bf7192, merged in
    ~5da579b89): the six coverage tests; the `created` test exposed a real
    bug, fixed in ~db2cdc836 (the preview resolved the worktree setting with
    no workspace roots, so `created` was never reported);
    `WORKTREE_FAILURE_TEXT` shared by `WorktreeManager`, `WorktreeUtils` and
    `RunEndReasonDerivation`; the guide cross-links and `command: "wait"`.
  - **Spec complete.** Round 7's requirement sweep found every item
    implemented; round 8 closed its test and doc gaps. Moved to
    `dev/implemented/`.

### Next

Nothing. Known limitations are recorded under Decisions.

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
  failing step's own harness. Superseded in round 6: a step-level harness
  that hits a quota made the two disagree, so the CLI moves to the failing
  step's harness too.
- **Harness spread:** Codex's weekly window was at 88% on 2026-12-10 (resets
  2026-12-11 15:47 UTC), so rounds 1 and 2 run on Claude Code (55% of its
  week used at round 2). Round 3 should move work back to Codex once it
  resets.

- **`hostShutdown` is passed, not inferred.** `WorkflowInstance.shutdown(cause?)`
  and `WorkflowOrchestrator.shutdown(cause?)` take the cause; only extension
  deactivation and the hosted server's dispose pass `HOST_SHUTDOWN`. The CLI's
  signal handler passes nothing, so a Ctrl+C keeps deriving `interrupted`. The
  marker is on-disk only and the next runtime write drops it.
- **A refusal is recognized only at the start of a tool result**, after at most
  a short plain-text label (`REFUSAL_WRAPPER` in `McpMutationRefusal.ts`).
- **Waiting for input becomes a timeline event.** `isAwaitingInput` lives only
  in the executing host's memory, so `wait` can't see it. Round 3 adds an
  additive `awaitingInputChanged` event (target, `awaiting: boolean`) written
  by the executing host when that flag flips; no timeline version bump, as for
  `mcpMutationRefused`.
- **`--until attention` reports new events only.** The first snapshot is a
  baseline, as for `step-change`: a lane that had already failed when `wait`
  started does not return `9` (otherwise a supervisor loop spins until the
  run settles). A run already paused or settled still returns at once, and
  `status` shows current failures.
- **Restart race.** `continue … &` followed by `wait` can read the old
  settled state before the new process takes the lock. `wait` gets
  `--expect-start [seconds]` (default 30 when given without a value): a settled
  or idle run without a live lock is treated as not yet started for that long,
  returning as soon as it runs, or as settled when the time is up. Without the
  flag, behavior is unchanged.
- **`wait` survives transient read errors** after its first good snapshot: it
  keeps the last snapshot and retries on the next poll, and only exits `2`
  after 30 s of consecutive failures.
- **Harness spread, round 3:** Codex's weekly window still read 88% (stale)
  with a reset at 2026-12-11 15:47 UTC, so round 3 stays on Claude Code
  (`sonnet`; 56% of its week used). Move round 4 to Codex.

- **`--follow` choices accepted in review:** Ctrl+C exits `0` (it is a
  viewer, not an interrupted run); `--follow --json` requires `--events`;
  `--attempt`, `--limit`, `--cursor`, `--tail` and the `running`/`latest`
  step selectors are refused with `--follow` (exit `2`).
- **`--dry-run` exits `2`** when it finds a blocking problem, the code a
  refused `continue` already returns. Like `run --dry-run`, it still runs the
  CLI bootstrap (it may create `.ctrlyoke/` and a log file in a fresh
  workspace); nothing under the run directory is written. A stale "exhausted"
  stored quota window still counts as blocking.
- **Harness spread, round 4:** Codex's week still reads 89% (stale) until
  2026-12-11 15:47 UTC and Claude Code's 5-hour window is at 63%, so two lanes
  run on Claude Code `sonnet` and the dry-run lane on Antigravity
  (`gemini-4-neon-high`).

- **`--follow` and a timeline rollback.** The follow renders events as they
  are appended; if `TimelineRecorder` later rolls back uncommitted events and
  reuses their sequence numbers, the follow keeps what it already printed and
  skips the reused sequences. Accepted: rollbacks are rare (a failed manifest
  write) and `history show` afterwards shows the committed record.
- **Item 8 must be a real pause.** The spec's "pauses until the reset time"
  is kept: during the wait the run is `paused` with a `resumeAt` and holds its
  runner lock (as a CLI usage-guard pause does through
  `resolveRunEndReservation`), so `wait`, `status`, MCP and the dashboard
  show a paused run instead of an error a supervisor might resume. Whether it
  reuses `PAUSE_REASON_CODES.USAGE_GUARD` or adds a code is the round-5 step's
  call; a new code must be additive.
- **Harness spread, round 5:** Codex's week still reads 89% (stale) until
  2026-12-11 15:47 UTC and Claude Code's 5-hour window is at 77%, so the
  quota rework runs on Claude Code `sonnet` and the dashboard lane on
  Antigravity (`gemini-4-neon-high`).

- **A quota-wait pause reuses `PAUSE_REASON_CODES.USAGE_GUARD`.** The
  persisted `pauseReason.code` is a closed schema enum, so a new code would
  need a schema bump; `status`, MCP, `wait`, the banner and the resume loop
  all handle it unchanged. While paused, `endReason` is `paused`, not
  `harnessQuotaExhausted`. Known limitation, shared with CLI usage-guard
  pauses: a VS Code host that rehydrates the paused run arms its own
  auto-resume timer for it. Not fixed in this spec.
- **`--quiet` still writes the resume announcement to stderr.** A process
  that silently blocks for hours is worse than one stderr line; the
  announcement is the only exception to "errors only".
- **Harness spread, round 6:** Claude Code's 5-hour window is at 90%, and
  Codex's week reads 89% (stale) until 2026-12-11 15:47 UTC, so the quota
  lane runs on Codex `gpt-6.1-terra` and the dashboard lane on Antigravity
  (`gemini-4-neon-high`).

- **Harness spread, round 7:** Codex `gpt-6.1-terra` stopped round 6 lane A
  after one of seven items with no error, and Codex's week is at 89% (live)
  until 2026-12-11 15:47 UTC; Claude Code's 5-hour window is at 92%. The
  quota lane, the round's hardest, ran on Antigravity's
  `claude-opus-5-5-high` (third-party window at 0%) and the smaller
  follow-up lane on Codex `gpt-6.1-terra`. The quota lane hit Antigravity's
  third-party 5-hour limit while still reading code and committed nothing.
  Nathan's rule since then (recorded in `.github/copilot-instructions.md`):
  Antigravity gets Gemini models only, and Opus work goes to Claude Code
  (Max plan), even near 90% of a window. The quota work was re-queued
  as a sequential step on Claude Code `opus` in this checkout.

- **MCP `global_status` keeps its shape.** Item 5's "share the rollup code"
  is met by `RunProgressRollup`; adding fields to `global_status` stays in
  `GLOBAL_STATUS_STEPS_PLAN.md`, which decides how much a sibling step
  should see. This spec does not change the MCP tool.
- **A quota-wait reset is bounded in the pause, not the classifier.** Over
  8 days ahead (a weekly window plus a day), or within an hour of exactly a
  day after this execution's previous reset for the same harness, ends
  `error` as without the flag. `history runs` and `ctrlyoke usage` still
  report the parsed time as-is.
- **Harness spread, round 8:** Claude Code's 5-hour window is at 13% (week
  62%) and Codex's week reads 91% until 2026-12-11 15:47 UTC, so both lanes
  run on Claude Code: the quota race fixes on `opus` (the previous attempts
  show this code needs it), coverage and docs on `sonnet`.

- **Known `--wait-for-quota` limitations, left open** (edge cases of an
  opt-in flag; file a bug in `dev/bugs/` if one shows up in practice):
  - A step promoted to a parallel group's anchor while running that then
    hits a limit ends `error` instead of pausing (its recorded pause is
    drained when it settles, before the group decides).
  - In `pauseForQuotaFailure`, a held message for a member whose outcome is
    not a terminal failure (for example a fail-fast cancel of a lane that
    had already printed a limit error) is posted only when the pause is not
    handled; after a pause, stop or resume it is dropped.
  - If another actor moved the run to ERROR, COMPLETED or IDLE during the
    post-rewind commit, the switch's `default` would end it `error` with the
    work already rewound. Nothing does this today.
  - Children of a workflow step are not covered (round 5).

No open questions for Nathan.
