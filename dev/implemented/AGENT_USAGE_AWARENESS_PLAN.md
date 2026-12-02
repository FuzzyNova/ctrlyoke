# Agent usage awareness: quota windows, a quota guard, and a step's own context

## Status (2026-12-01)

Complete (Parts 1, 2 and 3 implemented and reviewed; closed in pass 8). Pairs with `WORKFLOW_HARNESS_POLICY_PLAN.md`: that plan
limits which harnesses a workflow may use, and this one lets an agent, and ctrlyoke
itself, choose within those limits based on how much each one has left.

## Motivation

In the `workflow-step-plan` run, the orchestrator moved every queued step onto
`claude-cli` / opus (see the policy plan for why). That used up the user's Claude
Code 5-hour window. The user then paused the run by hand near each limit and
resumed it at the reset, and once paid about $15 of extra usage after missing the
window. Copilot had plenty of quota left and offers Opus 5.5 too, but nothing told
the orchestrator either of those facts.

ctrlyoke already has the data, but only people can see it:

- **Quota windows** for each harness, in `HarnessUsageSnapshot`
  (`src/types/UsageTypes.ts`), stored by `HarnessUsageService` in
  `provider-snapshots.json`:
  - Claude: `five_hour` and `seven_day`, from the statusline sidecar or headless
    `rate_limit_info`
  - Codex: primary and secondary windows, from app-server `readRateLimits` or the
    rollout logs
  - Copilot: premium requests or AI credits
  - Antigravity: percentages from its sidecar
  - OpenCode and Qwen: observed usage only
- **Where people see it:** Stats & Usage, the harness picker's percentage, the
  statusline `usage` segments, and the pre-launch `buildUsageSelectionWarning`.
- **Context window per attempt:** `TokenUsage.contextWindowUsed` and
  `contextWindowSize` are recorded in `events.jsonl` and drawn live by
  `ContextWindowBar`.

None of it reaches an agent:

- `list_harnesses` returns only ids, names, availability and models.
- `workflow_status` and `read_output` carry no token or context fields.
- `history steps` has none either. Only `history show --json --summary` includes
  an attempt's `tokens`.
- No `CTRLYOKE_*` variable or tool tells a running step its own context usage.
- There's no CLI command for quota.

## Part 1: quota windows for agents and the CLI

- **MCP `list_harnesses`.** Add a `usage` object to each harness: one entry per
  quota window (`label`, `percentUsed`, `remaining`/`limit` when known,
  `resetsAt`, `windowMinutes`), plus `fetchedAt` and `stale`. Read it from the
  stored `provider-snapshots.json` through `HarnessUsageService`'s read path. The
  MCP server is a separate process, so it reads the file and never refreshes
  providers itself.
  - Leave the object out when `usageTracking.enabled` is off or no snapshot
    exists.
  - Mark it `stale` when it's older than its `staleAt`.
  - This is an additive field.
  - The data is numbers about the user's own account and is low-risk under
    auto-approval. It's a different matter from showing other workflows' text
    (`GLOBAL_STATUS_STEPS_PLAN.md`).
- **CLI `ctrlyoke usage [--harness <id>] [--json]`.** Prints the same windows plus
  the observed day, week and month tokens and cost from
  `ObservedHarnessUsageStore`. Its JSON follows the usual versioned-envelope
  style. Name it in `docs/cli/ctrlyoke.md`.
- **Orchestrator guidance** (`workflow-orchestrator.agent.md`, `<harnessAndModel>`).
  - When the harness a step would use is above `usageTracking.warningPercentUsed`
    on a window that resets after the step would finish, prefer another allowed
    harness that offers the same model family. For example, Copilot's
    `claude-opus-5.5` in place of Claude Code's opus.
  - `list_harnesses` should report each model's family, so the agent doesn't have
    to guess that two names mean the same model. Reuse the `ModelConstants`
    matching that the policy plan needs.

## Part 2: a quota guard that ctrlyoke enforces

The user's manual routine (pause near the limit, resume at the reset) is
deterministic, so ctrlyoke should do it rather than relying on a model's judgment:

```yaml
usageGuard:
  pauseAtPercentUsed: 90 # before dispatching a step, check its harness
  resumeAtReset: true # schedule a resume for the window's resetsAt
```

- **Check before each dispatch.** In `WorkflowExecutor`, before a step starts,
  read the step's harness snapshot. If any window is at or over the threshold and
  resets later, pause at that step boundary (the normal Pause semantics: the
  current step has already finished). Record a timeline event that names the
  window and its reset time, so the dashboard and `ctrlyoke status` can say why
  the run paused.
- **Resume at the reset.** With `resumeAtReset`, the host that owns the run
  resumes it once `resetsAt` passes (plus a small margin) and the snapshot has
  refreshed. If no host is alive then, the run stays paused and says why.
- **Optional fallback instead of pausing:** `fallbackHarnesses: [copilot-cli]`
  moves the step to the first allowed harness with room. Model mapping uses the
  family match from Part 1. Steps with `resumeSession` can't move to another
  harness and always pause.
- **Stale data fails open with a warning.** A stale or missing snapshot doesn't
  pause the run, because a dead sidecar shouldn't stop the workflow. Claude's
  window now updates from headless output too (CHANGELOG, Unreleased), so
  headless-only runs stay current.
- **Additive schema field** at workflow level, also offered as a template option
  in Large Spec Loop and the bug hunt loop. A user-level setting default could
  follow.

### Part 2 design (finalized in pass 2, 2026-12-01)

- **Schema.** Workflow-level only (`$defs.workflowOnlyProperties`), additive, no
  bump: `usageGuard: { pauseAtPercentUsed: integer 1–100 (required),
resumeAtReset: boolean (default true) }`, `additionalProperties: false`.
  `fallbackHarnesses` is added in round 3, with its behavior, so the field never
  exists without doing something. A child workflow uses only its own
  `usageGuard`; it isn't inherited from the parent.
- **One threshold predicate.** `buildUsageSelectionWarning`
  (`UsageSelectionAssist.ts`) already picks "fresh quota, non-stale window with
  `percentUsed >= threshold`, highest first". Extract that into a helper over a
  single `HarnessQuotaSnapshot` (`findQuotaWindowAtThreshold(quota, threshold,
now)`), used by both the launch warning and the guard. A non-stale window
  already resets in the future (a passed `resetAt` makes it stale).
- **No usage tracking means no guard.** With `usageTracking.enabled` off the
  guard does nothing and logs once per run: fail open, as with stale data.
- **The quota reader.** A new optional
  `readHarnessQuota(harnessId): Promise<HarnessQuotaSnapshot | undefined>` on
  `WorkflowExecutionContext`, filled in `WorkflowInstance`'s startup context
  port. The extension host backs it with the live service's cached snapshots
  (the existing `getHarnessUsageSnapshots` constructor port, never refreshing);
  the CLI backs it with `readStoredHarnessQuotaSnapshots()` through a new
  `CliWorkflowInstanceDependencies` field. Sub-workflow children get the same
  reader.
- **Where it checks.** Prompt steps only (script and workflow steps use no
  quota), against the step's effective harness from `SettingsPropertyResolver`:
  before `claimStepById` for a sequential step, before a final pass is marked
  running, and in the parallel-group preflight (any member over the threshold
  pauses before the group starts). Retries and end-condition reruns inside a
  step are not checked: the guard works at step boundaries.
- **Pausing and its reason.** The guard calls the runtime's pause and
  `confirmPauseAndStop`, the same path as a user Pause at a boundary. A new
  optional `pauseReason` on `WorkflowRuntimeState`
  (`{ code: "usage-guard", harnessId, windowLabel, percentUsed, threshold,
resetAt?, resumeAt?, message }`, epoch ms) is set with the pause and cleared
  by resume. It rides along on the existing
  `WORKFLOW_RUNTIME_TRANSITION_RECORDED` timeline event (that is the timeline
  record the spec asks for), is persisted in `_runtime` next to `stopReason`
  (additive schema field), and is shown by MCP `workflow_status`, the CLI's
  end-of-run summary, `ctrlyoke status`, and the dashboard run banner.
- **A window with no `resetAt`** still pauses (the harness is near its limit),
  but sets no `resumeAt`; the message says it won't resume on its own.
- **Resume at reset.** `resumeAt = resetAt + 60 s`.
  - Extension host: `WorkflowInstance` keeps one timer per paused run. It fires
    `resume()` if the run is still paused with the same reason. A manual
    resume, a stop or dispose clears it, and rehydrating a paused run with a
    future `resumeAt` re-arms it (a past one resumes at once). Before resuming
    it asks the usage service to refresh that harness if refresh is enabled;
    the guard re-checks on dispatch anyway, and stale data fails open.
  - CLI: the process owns the run, so with `resumeAtReset` it prints the reason
    and waits in-process until `resumeAt`, then resumes. Ctrl+C leaves the run
    paused. Without `resumeAtReset` it exits paused, printing the reason.
- **A manual resume overrides the guard (added in pass 3).** Round 2 made
  Resume re-check the quota, so resuming by hand while the window is still full
  paused again at once, and the only way through was editing the workflow. A
  user-initiated resume (dashboard Resume, MCP/command resume, `ctrlyoke
continue`) of a run paused with a `usage-guard` reason now records an
  override for that `harnessId` until the reason's `resetAt` (or for the rest
  of the host's lifetime when there is none). The guard skips overridden
  harnesses. The override lives in memory on the `WorkflowInstance` (it is not
  persisted); `ctrlyoke continue` builds it from the persisted `pauseReason`
  it loaded, before resume clears it. The automatic resume at reset never
  records an override.
- **`fallbackHarnesses` (designed in pass 3, built in round 3).** Workflow-level
  inside `usageGuard`: `fallbackHarnesses: HarnessId[]` (enum of the six ids,
  `uniqueItems`, `minItems: 1`). When the guard would pause for a step, it
  tries each fallback in order instead:
  - skip the step's own harness, a harness whose readiness check fails
    (`ensureHarnessReady`), and one whose quota is at the threshold
    (`findQuotaWindowAtThreshold`). Missing or stale quota counts as room,
    consistent with fail-open.
  - map the model by family: `getModelFamily(fromHarness, resolvedModel)`, then
    the first model in the fallback harness's model list with the same family.
    A model with no family, or no match, skips that fallback (never silently
    switch model families).
  - a step whose effective `resumeSession` would resume a session never falls
    back; it pauses.
  - The move applies to that dispatch only (the definition is not edited); the
    step's `_runtime.harness`/`model` record what actually ran, and a `Log.info`
    line names the move. A parallel member falls back on its own; if any
    over-threshold member can't, the group pauses. No fallback qualifies:
    pause as before.
- **Templates.** Template variables have no number type and no optional block,
  so Large Spec Loop and the bug hunt loop get a `usageGuard` block written
  into the template (`pauseAtPercentUsed: 95`, `resumeAtReset: true`) with a
  comment on how to change or remove it, unless the implementing step finds a
  clean way to make it a real option.

## Part 3: a step's own context window

Your question was whether `workflow_status` already shows context usage per step.
It doesn't, and a step can't look up its own.

- **`workflow_status`** gains a `self` block for the calling step: its index or
  `final:N`, plus
  `contextWindow: { usedTokens, size, percentUsed, compactionCount, asOf }`. Each
  finished step's entry gains the same `contextWindow` and `tokens` (with cost) as
  its last attempt, taken from the attempt summary that
  `history show --json --summary` already builds.
- **Design question: where the live value comes from.** The live figure is in the
  extension host's or CLI runner's `OutputCaptureBuffer`, but the MCP server is a
  separate process. Before designing this, check whether mid-turn token records
  reach `events.jsonl` while a step is still running. If they don't, the runner
  writes a small `run-*/live-usage.json` (step address, tokens, `asOf`), throttled
  like its heartbeat, and the MCP server reads that.
- **`history steps --json`** gains the same per-step `contextWindow`, `tokens` and
  `cost`, which makes cost visible per step in the CLI. This addresses the "100×"
  question directly.
- **Lower priority than Parts 1–2.** In this run, the codex steps that stopped
  short ended at 28–62% context, so context wasn't the reason. Most harnesses also
  tell their own model when context runs low. The value is in letting a step check
  "am I really low?" before trimming its work, and in giving the orchestrator
  per-step cost and context when it reviews a round. A guidance line belongs with
  it: "Check `workflow_status.self.contextWindow` before cutting a task short for
  context; finish the work if you're below ~80%."

### Part 3 design (finalized in pass 4, 2026-12-01)

- **The design question is answered: no.** Mid-turn token readings never reach
  `events.jsonl`. The streamed flush (`OutputHistoryManager.writeStreamingFlush`)
  writes only `CLI_OUTPUT_CHUNK_APPENDED` text and `CLI_OUTPUT_EVENTS_APPENDED`
  activity events, and `CliEvent` carries no usage. `tokens` (with
  `contextWindowUsed`/`contextWindowSize`) land only in the attempt's
  `CLI_OUTPUT_RECORDED` at completion, plus `FOLLOW_UP_RESPONSE_APPENDED`'s
  `contextWindow` afterwards. The live figure exists only in the running host's
  memory (the dashboard gets it from live CLI output messages). So the runner
  writes `live-usage.json`.
- **`run-*/live-usage.json`** (new persisted file, `schemaVersion: 1`, read
  through `PersistedSchemaGuard`, a newer version reads as absent):
  `{ schemaVersion, steps: { "<key>": { target, attemptIndex, tokens, contextWindow?: { usedTokens, size }, compactionCount?, asOf } } }`,
  keyed by attempt target (queue `stepId`, or `final:<passNumber>`) so
  concurrent parallel members don't overwrite each other. Written by the host
  executing the attempt (extension host or CLI, through the shared core, not a
  per-host copy) whenever a running attempt's usage changes, throttled to at
  most one write per ~2 s per run with a trailing write, atomically (temp +
  rename). An entry stays after its attempt finishes; readers prefer the
  timeline's recorded attempt when it is newer. Listed in the run-files
  reference if that page lists run files.
- **One per-step usage projection.** A single helper builds
  `{ tokens, cost?, contextWindow?: { usedTokens, size, percentUsed }, compactionCount? }`
  for a step's last attempt from the attempt summary that
  `history show --json --summary` already uses (`getOutputContextWindow`
  decides the context window, so a follow-up reading wins). `workflow_status`
  finished-step entries, `history steps --json` and `self` all use it. Cost
  follows the same estimate rules `history show` already applies.
- **`self` resolution.** The MCP server identifies the caller from the harness
  environment (`CTRLYOKE_PROMPT_INDEX`, set by `CliExecutionRunner`, plus
  whatever marks a final pass). `self` is
  `{ step: <1-based index> | "final:N", contextWindow?, tokens?, asOf }`; the
  live file wins while the attempt runs, else the last recorded attempt. `self`
  is omitted when the caller isn't a step of the attached run.
- **Additive only**: new optional fields on `workflow_status` and on
  `history steps --json` rows, within the current envelope version.
- **Getting the step identity to the MCP server (added in pass 6).** The MCP
  server is launched by the harness CLI, not by ctrlyoke, and a vendor CLI may
  give a stdio server only `PATH`/`HOME` plus the config's `env` (see
  `<coordinationIdentity>` in `harness-adapters.instructions.md`). Run
  identity survives that because `CTRLYOKE_WORKING_FILE` is written into the
  ctrlyoke server's config `env`; `CTRLYOKE_STEP_TARGET` must be too, or
  `self` silently disappears on a harness that strips the environment. Put it
  in the ctrlyoke server entry's `env` wherever the config is built for one
  invocation. Where the config is a file (`getConfigFilePath`, keyed only by
  run), add the target to the filename so concurrent parallel members never
  share or overwrite one file, and keep cleanup on the same path. Antigravity's
  workspace-wide `.agents/mcp_config.json` can't carry a per-step value; it
  keeps relying on inheritance, and the docs say so.

## Docs and tests

- Generated reference pages for the schema field. Hand-written:
  `docs/cli/ctrlyoke.md` (`usage`), `docs/workflows/coordination.md` or the MCP
  tools page (`list_harnesses.usage`, `workflow_status.self`), and a page on the
  quota guard. CHANGELOG **Added** entries.
- Tests:
  - `McpServer.test.ts`: usage present, stale and absent, plus `self` resolution
    for a queue step and a final pass
  - executor guard: pauses at the boundary, fails open on stale data, uses a
    fallback harness, and never moves a resumed session
  - resume at reset with a fake clock
  - CLI `usage` JSON

## Progress

### Done

- **Round 1: Part 1 (quota windows for agents and the CLI)**, reviewed in pass 2.
  - ~cdfe86706: `readStoredHarnessQuotaSnapshots` (read-only, a newer-schema file
    reads as empty), `summarizeHarnessQuota` in
    `src/core/harness/shared/usage/HarnessUsageSummary.ts`, and
    `getModelFamily` in `src/utils/ModelConstants.ts`.
  - ~4390f91ae: MCP `list_harnesses` gains `usage` and `modelFamilies`, with docs
    in `docs/reference/mcp-tools.md`.
  - ~9807b9405: `ctrlyoke usage [--harness] [-d/--cwd] [--json]`, documented in
    `docs/cli/ctrlyoke.md`.
  - ~ff77577e5: orchestrator `<harnessAndModel>` quota guidance.
  - ~f84147c53 (review fixes): `list_harnesses` now returns
    `usageWarningPercentUsed` (the user's `usageTracking.warningPercentUsed`)
    and the guidance compares against it instead of a hardcoded 80%. Also
    tidied the CHANGELOG and CLI docs, and hardened two tests that flaked
    under a loaded `npm test` (`CliPromptPreparer`'s process-wide `readFile`
    stub, `ScriptProcessRunner`'s 300 ms timeout).

- **Round 2: Part 2 core (pause before dispatch)**, reviewed in pass 3 (`npm
test` green: 9755 extension, 5331 UI).
  - ~0bb8ebe3f: `usageGuard` schema field (workflow-only, no bump), dashboard
    control, `findQuotaWindowAtThreshold` extracted from
    `buildUsageSelectionWarning`. Not inherited by child workflows (tested).
  - ~63cd30535: `WorkflowPauseReason` (`PAUSE_REASON_CODES`), set by
    `WorkflowStateMachine.pause(reason)`, cleared by every other transition,
    persisted as `_runtime.pauseReason`, restored only for PAUSED/PAUSING,
    shown by MCP `workflow_status` and the CLI summary.
  - ~90fddc2c2: `readHarnessQuota` seam (extension: cached snapshots; CLI:
    `readStoredHarnessQuota`, passed to children), `pauseIfUsageGuardTriggered`
    at the three boundaries, `buildUsageGuardPauseReason` (absolute reset time
    in the message), `docs/workflows/usage-guard.md`, CHANGELOG.

- **Round 3: finish Part 2**, reviewed in pass 4 (`npm test` green: 9794
  extension, 5334 UI).
  - ~796c74390: extension resume timer (one per instance, synced on every
    runtime transition and after a working file loads, chunked past 2^31-1
    ms, refreshes the harness first, `automatic: true` resume) and the
    manual-resume override (`recordUsageGuardOverride`, read by the executor
    through `isUsageGuardOverridden`).
  - ~6c2719737: CLI `waitForUsageGuardResumes` (`src/cli/CliUsageGuardWait.ts`;
    keeps the runner lock and heartbeat by preserving the reservation while a
    CLI pause has `resumeAt`; Ctrl+C leaves the run paused), `ctrlyoke
continue` records the override from the persisted reason, `pauseReason`
    in `ctrlyoke status` (human and `--json`).
  - ~58b19dc77: dashboard pause-reason banner with a live resume countdown,
    carried along `stopReason`'s path (also fixed `WorkflowTaggedSink`
    dropping it).
  - ~f6bdc7f32: `fallbackHarnesses` (pure `decideUsageGuardAction` in
    `UsageGuardDecision.ts`, `getHarnessModelIdsSync` with static fallbacks
    for the CLI, `dispatchOverride` for parallel preflight, dashboard
    checkboxes).
  - ~c07a197c5: fixed `usageGuard` block (95%, resume at reset) in Large Spec
    Loop and Bug Hunt Loop.
  - Accepted gaps from the round (not worth a step on their own; folded into
    round 4's cleanup step): no executor-level test that a resumed session
    never falls back, no test for a manual resume while PAUSING, no direct
    CLI test of the `continue` override.

- **Round 4 (partial): Part 3 groundwork**, reviewed in pass 5.
  - ~016752caf: `live-usage.json` (`src/utils/LiveUsageFile.ts`: versioned
    shape, `queueLiveUsageKey`/`finalPassLiveUsageKey`, read-only reader where
    missing/corrupt reads as absent and newer as `newer`;
    `src/core/orchestration/LiveUsageRecorder.ts`: throttled 2 s with a
    trailing write, atomic, best effort, never writes a newer file). The
    executor records on every `onContextWindowUpdate` and flushes at attempt
    completion. Listed in the run-files reference.
  - ~d7505c939: round 3 test gaps closed (resumed session never falls back,
    manual resume while PAUSING records the override, `ctrlyoke continue`
    override through `recordContinueUsageGuardOverride`).
  - **Not landed:** items 1 (per-step projection, `workflow_status` and
    `history steps --json` fields) and 3 (`workflow_status.self`). Both ran on
    Codex `gpt-6.1-terra` and ended without changing anything (item 3 because
    item 1 was missing). Their findings are recorded under Decisions.

- **Round 5: Part 3**, reviewed in pass 6 (`npm test` green: 9822
  extension, 5334 UI).
  - ~16f6b4407: `CTRLYOKE_STEP_TARGET` (`CTRLYOKE_ENV_VARS.STEP_TARGET`) in
    the harness spawn env, the same string as the live-usage key; listed in
    `docs/workflows/hooks.md`.
  - ~2ac919600: `AttemptUsageProjection.ts` (`projectAttemptUsage`,
    `collectLatestAttemptUsage`), feeding `workflow_status` finished prompt
    steps and `history steps --json` rows and final-pass rows.
  - ~e52f42c9e: `SelfUsageResolver.ts` and `workflow_status.self` (live
    reading until the recorded attempt with the same or a later index wins;
    omitted for a descendant run or an unknown target), the "below ~80%"
    guidance in the `workflow_status` tool description, the orchestrator
    agent's review line, `docs/reference/mcp-tools.md`, CHANGELOG.
  - ~403e18789 (review fixes): one `liveUsageKeyFor` in the executor
    (replacing three copies, two with `!` assertions that would throw on a
    step without a `stepId`), one `projectContextWindow` for recorded and
    live readings, a hardcoded `"queue"` literal, and Prettier on `hooks.md`.
  - Gap found in review: `self` depends on the MCP server inheriting
    `CTRLYOKE_STEP_TARGET`, which a vendor CLI may strip (see "Getting the
    step identity to the MCP server" in the Part 3 design). Queued as round 6.

- **Round 6: step target delivery**, reviewed in pass 7 (`npm test` green:
  9829 extension, 5334 UI).
  - ~1f534dfb4: `CTRLYOKE_STEP_TARGET` in the ctrlyoke server entry's `env`
    (`HarnessAdapterUtils.planMcpConfigBlock`); Claude and Copilot config
    files get a file-safe target suffix (`CliMcpConfigGenerator.getConfigFilePath`,
    hashed when sanitizing changed the string) and `CliIntegration` cleans up
    every per-target path it wrote; Antigravity drops it
    (`withoutStepTarget`) and `mcp-tools.md` says `self` may be missing there.
  - Found in the pass 7 whole-spec review (all other requirements verified
    met): (1) `self` reports the wrong step under terminal reuse (see
    Decisions); (2) the usage projection's `tokens` is the whole `TokenStats`,
    so `cost`, `contextWindowUsed`/`Size` and `compactionCount` appear twice
    and `tokens.contextWindowUsed` can disagree with `contextWindow` when a
    follow-up reading wins; (3) `workflow_status` gives finished final-step
    passes no usage (the spec says every finished step); (4) the guard's
    "logs once per run" notices are cleared on every `execute()`, so a resume
    logs again; (5) `ctrlyoke usage` writes `schemaVersion: 1` as two literals
    and its docs don't list the envelope fields.

- **Round 7: review fixes**, reviewed in pass 8 (`npm test` green: 9845
  extension, 5334 UI).
  - ~b94a9cc07: `self` under terminal reuse (`collectRunningPromptTargets`,
    `resolveCallingStepAddress` in `SelfUsageResolver.ts`): the env target is
    believed only while it is running; otherwise the single running prompt
    target, else `self` is omitted.
  - ~4947e1a39: usage `tokens` carries counts only (`projectTokenCounts`);
    `workflow_status.finalStep` carries the latest finished pass's usage with
    `usagePass`; guard notices are cleared only when a fresh run starts
    (`runtime.startTime === undefined`); `CLI_USAGE_JSON_SCHEMA_VERSION` and
    the envelope fields in `docs/cli/ctrlyoke.md`.
  - ~1461100f2 (pass 8): CHANGELOG names `workflow_status.finalStep` usage; a
    doc comment in `AttemptUsageProjection.ts` moved back to its interface.

- **Pass 8: closing review.** Every requirement of Parts 1–3 and "Docs and
  tests" was verified against the code in pass 7, and the round 7 fixes in
  pass 8. Spec moved to `dev/implemented/`.

### Next

Nothing. The one open question below (unset `model` and `fallbackHarnesses`)
is a possible enhancement, not a gap in this spec; if Nathan wants it, it gets
its own backlog item.

### Decisions

- **Field names, checked against the code.** The spec's `staleAt` doesn't exist.
  A quota's staleness is `fetchedAt + staleAfterMs`, and a single window is also
  stale once its `resetAt` has passed (`isHarnessUsageWindowStale` in
  `src/types/UsageTypes.ts`). The stored window field is `resetAt` (epoch ms).
  The agent-facing output uses `resetsAt` as an ISO string, so an agent doesn't
  have to convert epoch values.
- **`provider-snapshots.json` is machine-wide** (`providerSnapshotsPath()` under
  the ctrlyoke state home), not per project. Observed tokens and cost come from
  the per-project `ObservedHarnessUsageStore`. The MCP server and CLI read the
  file only; they never refresh providers.
- **A newer-version snapshot file reads as absent** for these read-only
  consumers, the same as a missing one (the persisted-schema rule: never write
  it, and don't fail on it).
- **The model family helper is built here** (`getModelFamily`), and the policy
  plan should reuse it. Claude families drop the version (`claude-opus` covers
  `opus`, `claude-opus-5.5` and `opencode/claude-opus-5-5`), because Claude
  Code's floating aliases don't name a version. GPT and Gemini families keep
  the full catalog name (minus Antigravity's effort suffix), and unknown models
  get no family.
- **`list_harnesses` keeps `models` as a string array.** Families go in a
  parallel map, `modelFamilies: { "<model>": "<family>" }`, which leaves out
  models with no known family.
- **The agent reads the warning level from `list_harnesses`**
  (`usageWarningPercentUsed`), present only when usage tracking is on.
- **"Harnesses the workflow allows"** in the guidance means every installed
  harness until `WORKFLOW_HARNESS_POLICY_PLAN.md` lands.
- **The orchestrator now writes the Part 2 design itself** (above) instead of
  queueing a design step, because only the orchestrator edits this spec.
- **`pauseReason` stays out of `manifest.json`** (round 2): the timeline event
  and `_runtime` carry it, and the manifest's `executionState` already marks the
  run paused.
- **A CLI run that exits paused keeps exit code 1**, as a user pause does. A
  dedicated exit code can be added later (additively) if scripts need it.
- **`fallbackHarnesses` lives inside `usageGuard`**, not at the workflow root,
  because it only does something when the guard triggers.
- **Manual resume overrides the guard** (see "Part 2 design"), so a user can
  always push through a full window on purpose without editing the workflow.
- **The resume timer arms on any rehydrated paused run** (round 3); ownership
  is settled when it fires, because `resume()` takes the runner lock and
  refuses if another host holds it. Accepted: it is cheaper than a lock probe
  at arm time and fails safe.
- **Template guard is a fixed block**, not a template option: substitution
  writes every value as a string, and the schema needs an integer.
- **Open question for Nathan: steps with no `model` never fall back.** The
  spec says "a model with no family skips that fallback", and an unset model
  (Claude Code's default) has no family, so a Claude Code workflow that leaves
  `model` unset gets no benefit from `fallbackHarnesses`; the guide says so.
  The option is to resolve an unset model to the harness's known default
  (when ctrlyoke can name it) before the family match. Not queued until you
  decide.
- **Round 4 findings for Part 3** (from the steps that stopped):
  - The cost `history show --json --summary` prints is already stored in the
    attempt's token stats at completion (the executor applies the pricing
    override), so the projection reuses that recorded estimate rather than
    pricing again.
  - Attempt token stats already carry `compactionCount` (from parsers'
    compaction events), so the projection includes it when present.
  - `CTRLYOKE_PROMPT_INDEX` is the 0-based queue index for sequential steps
    and parallel members, but a final pass gets the queue length (and its
    retry `results.length`), so neither identifies the pass number. Round 5
    adds an additive `CTRLYOKE_STEP_TARGET` env (`<stepId>` for a queue step,
    `final:<passNumber>` for a pass, the same strings as the live-usage keys)
    plus the run's `runRef` if the MCP server can't already tell which run
    the caller belongs to.
- **The `self` guidance line lives in the `workflow_status` tool
  description** (round 5), which every step with the ctrlyoke MCP server
  sees, rather than only in the orchestrator agent, whose own line covers
  reviewing finished steps' cost and context.
- **Harness choice:** both round 4 steps that stopped ran on Codex
  `gpt-6.1-terra`; the larger Part 3 steps go to Claude Code `sonnet` in
  round 5, with the small env step on Codex.
- **`self` under terminal reuse (pass 7).** With `execution.reuseRunningTerminal`
  (default on), a later interactive `resumeSession` step is typed into the
  same running TUI, so its MCP server process keeps the first step's
  `CTRLYOKE_STEP_TARGET` (as `CTRLYOKE_PROMPT_INDEX` already did). The
  executor still keys the new attempt's live usage by its real target. Fix in
  the MCP server: when the env target resolves to a step or pass that is not
  running, and exactly one prompt target of the attached run is running,
  `self` is that running target (a reused terminal is never a parallel
  member, so the caller is unambiguous); with zero or several running,
  `self` keeps the env target's answer only if that target is running, and is
  otherwise omitted rather than reporting a finished step as the caller.
  Restarting the terminal on a target change was rejected: it would throw
  away the reuse that the setting exists for.
- **Usage projection `tokens`** carries counts only (`prompt`, `completion`,
  `cached`, `cacheCreated`, `reasoning`, `total`, `totalConfidence`);
  `cost`, the context window and `compactionCount` live only in their own
  fields. This matches what `mcp-tools.md` already documents.
- **The guard's notices log once per run start or resume**, not once per run:
  keeping the set across resumes is cheap, so round 7 keeps it (cleared only
  when a fresh run starts) rather than rewording the docs.
