# Grok Build CLI Harness (formerly the Cursor CLI)

**Created:** 2026-12-24
**Status:** Backlog. Researched and spiked against grok 2.0.25 on macOS; no ctrlyoke code written.
**Effort:** Large, mostly because a harness touches so many files. The spike removed the main
technical risk.
**Related:** [`EDITOR_SUPPORT_PLAN.md`](EDITOR_SUPPORT_PLAN.md) (running our extension in the editor
that used to be Cursor), [`CLINE_INTEGRATION_PLAN.md`](CLINE_INTEGRATION_PLAN.md) (the previous
harness checklist, corrected in [Appendix A](#appendix-a-corrections-to-the-cline-checklist)),
`dev/research/HARNESS_SDK_AND_ACP_MODES.md`.

## Goal

Make `grok` a seventh harness with the same standing as the other six: headless and interactive
steps, resume, permissions, MCP, steering, usage, and docs.

**Editor support comes first.** Phase 1 of `EDITOR_SUPPORT_PLAN.md` ships on its own, and this harness
follows if there is demand. See [When to build this](#when-to-build-this).

**Interactive support is required.** A headless-only release is not acceptable (Nathan, 2026-12-24).

## When to build this

**Build it after editor support ships, when either is true:**

- Several people ask for it, for example on the GitHub issue linked from that release.
- Open VSX installs show that ctrlyoke has real use in these editors.

**Why it is worth doing:** in the
[2026 Stack Overflow survey](https://survey.stackoverflow.co/2026/ai/data) (n = 12,255, several answers
allowed), 25.5% had used Cursor in the past year. That is the highest share of any agent ctrlyoke does
not support, and more than Antigravity (16.0%) or OpenCode (13.6%), which it does.

**Why it can wait:**

- The survey does not say how many Cursor users work in the terminal, which is what a harness serves.
- Many of them probably also use Claude Code, Copilot, or Codex, and so can use ctrlyoke already.
- Each of the three smaller harnesses is 4,400–5,800 lines plus steady upkeep.
- The merged CLI is only weeks old. Waiting lets it settle.

## Summary

- **Cursor is now Grok Build** (announced 2026-11-30). The Cursor CLI (`agent`, `cursor-agent`) and
  the older Grok CLI were merged into one `grok` command, version 2.x.
- **Headless works.** ACP mode (`grok agent stdio`) gave us per-session MCP servers, approvals we can
  answer, cancel, full tool output, and usage.
- **Interactive works.** Hooks report when turns start and end and carry tool results. Grok also
  writes a live JSONL transcript, and each hook payload gives its path.
- **One gap in the transcript:** it leaves out text the agent writes just before a tool call. That
  text is in the session's SQLite database, which we can read the way we already read Antigravity's.
- **Still untested:** Windows, Linux, `XAI_API_KEY` logins, paid plans, and third-party models.

## Decisions

1. **One harness, `grok-cli`.** Display name "Grok Build", short name "Grok". There is no
   `cursor-cli` ID or alias, because ctrlyoke never shipped one.
2. **Support 2.x only.** Launch `grok`, never `agent` or `cursor-agent`, which may still point at an
   older CLI. A 1.x `grok` gets the normal below-minimum warning with the update command.
3. **Headless uses ACP**, not `grok -p`. Only ACP offers per-session MCP servers, approvals, and
   steering.
4. **Interactive uses hooks plus the JSONL transcript.** The SQLite database only fills in missing
   text. If it can't be read, the step still completes with that text missing.
5. **Never relocate `GROK_HOME`** to inject config. It also holds the user's login and sessions.
6. **Never pass `--trust` or set `GROK_FOLDER_TRUST=0` silently.** The first saves a permanent trust
   decision for the user. The second also enables the repository's own hooks and MCP servers.
7. **The license and privacy policy will name Grok Build** (Nathan, 2026-12-24). See
   [Legal documents](#legal-documents).

## Spike results

Run on 2026-12-24 with grok 2.0.25 `[unified]` on macOS ARM64, signed in through a unified login on the
free plan (`grok models` says "You are logged in with cursor.com"). These sessions used the background
service, which the Grok guide calls the **daemon route**.

### Headless

| Tested                                    | Result                                                                                                      |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `grok -p … -s <uuid>`, `streaming-json`   | Works. Read plus shell took 5.5 s. Our UUID was used. Tool calls carry `rawInput` and `rawOutput`           |
| ACP `session/new` with a stdio MCP server | Works. The server received the `env` we passed, **but not our process environment**                         |
| ACP `session/request_permission`          | Works. Options were `allow_always`, `allow_once`, and `reject_once`                                         |
| ACP `session/cancel` during a turn        | Works. The prompt returned `stopReason: "cancelled"` with usage                                             |
| Usage                                     | ACP returns it on the `session/prompt` response, under `_meta.usage`. No cost was reported on this plan     |
| `-p --permission-mode dontAsk --allow …`  | The allowed MCP tool ran. The shell command was refused, with **exit code 0** and `stopReason: "cancelled"` |
| `initialize`                              | Reports `loadSession: true`, plus `list`, `resume`, and `close`. `session/load` itself was not run          |

### Interactive

| Tested                                          | Result                                                                                                                              |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Hook file in `~/.grok/hooks/`                   | All events fired, with no trust step for the file itself                                                                            |
| `grok -s <uuid> "<prompt>"`                     | Our UUID was used, and the prompt was submitted automatically                                                                       |
| Folder not trusted yet                          | **Blocks on "Do you trust the contents of this directory?"** No hook fires until it is answered. The prompt then runs               |
| `--trust`                                       | Skips that question and saves the folder in `~/.grok/trusted_folders.toml`                                                          |
| Turn end                                        | `Stop` with `reason: "end_turn"` arrived about 0.1 s after the final text reached the transcript                                    |
| Typed follow-up in the same terminal            | Works. Another `UserPromptSubmit` … `Stop` pair with its own `promptId`                                                             |
| Ctrl+C during a tool call                       | `StopCancelled` with `reason: "user_interrupt"`                                                                                     |
| Approval prompt in default mode                 | `Notification` with `notificationType: "permission_prompt"`                                                                         |
| `-r <id>`                                       | `SessionStart` with `source: "load"`. The same transcript file is appended to                                                       |
| Subagent                                        | `SubagentStart` fired. The child has its own transcript under `subagents/`, and the parent's `PostToolUse` contains its steps       |
| Quitting                                        | An extra `Stop` with `reason: "shutdown"`, then `SessionEnd`. Their order varied                                                    |
| Environment                                     | Hooks inherited our spawn environment, including `CTRLYOKE_RUN_ID`                                                                  |
| MCP server in the project's `.grok/config.toml` | Works in a trusted folder. `env = { X = "${CTRLYOKE_RUN_ID}" }` expanded **separately for two sessions running in the same folder** |

### What each source contains

| Content                         | Hooks                                           | JSONL transcript | `session.sqlite`                 |
| ------------------------------- | ----------------------------------------------- | ---------------- | -------------------------------- |
| User prompt                     | Yes                                             | Yes              | Yes                              |
| Tool name and input             | Yes                                             | Yes              | Yes                              |
| Tool result                     | Yes, structured, with exit code and edit detail | **No**           | Yes, as text                     |
| Final reply                     | Yes, cut at 32,768 characters                   | Yes              | Yes                              |
| Text written before a tool call | **No**                                          | **No**           | **Yes**                          |
| Reasoning                       | No                                              | No               | Only in undocumented binary data |
| Usage                           | No                                              | No               | No; `usage.json` is beside it    |
| Timestamps                      | Yes                                             | No               | No                               |

The Cursor hook events `afterAgentResponse` and `afterAgentThought` do **not** help. In
`~/.grok/hooks` they were delivered as plain `Stop` and `PostToolUse` events.

**Paths**, all under `~/.grok/agent-host/` (`$GROK_HOME` moves `~/.grok`):

- Transcript: `projects/<cwd-slug>/agent-transcripts/<id>/<id>.jsonl`. Use `transcriptPath` from the
  hook payload; do not build the path. It is missing from `SessionStart` and the first
  `UserPromptSubmit`, and first appeared on a tool event or `Stop`.
- Database: `sessions/<id>/session.sqlite`, table `cursorDiskKV`. JSON records hold `role` and
  `content[]`; the rest are binary. Reading by `rowid` gave conversation order in the short sessions
  tested. It was readable while Grok was writing.
- Usage: `sessions/<id>/usage.json`. `grok usage <id>` prints nearly the same data and is the
  supported way to get it.

### Still to verify

- [ ] **Windows:** quoting of hook commands, PTY behavior, and paths.
- [ ] **Linux.**
- [ ] **`XAI_API_KEY` login.** It may use the older backend, the guide's **shell route**. That one
      writes `~/.grok/sessions/<encoded-cwd>/<id>/updates.jsonl`, a full ACP log, instead of the
      transcript above.
- [ ] **A paid plan:** third-party models, effort choice, and cost. The free plan offered only
      `grok-4.7`.
- [ ] `features.shared_daemon = true`: does a service started by another window still give hooks and
      MCP servers our environment?
- [ ] `StopFailure` on a real API error, and compaction during a session.
- [ ] Database record order after compaction, `/rewind`, or a fork.
- [ ] Whether an unknown model name fails or silently falls back.
- [ ] ACP `session/load`, and sending a message while a turn is running.

## Evidence

Statements above come from the spike. Those below come from these sources.

| Tag       | Source                                                                                                                  | Weight                                                                                              |
| --------- | ----------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| **[2.x]** | User guide text embedded in the 2.0.25 binary                                                                           | Documents the current version                                                                       |
| **[1.x]** | [`xai-org/grok-build`](https://github.com/xai-org/grok-build), Apache-2.0, snapshot of 2026-09-29, crate version 1.0.45 | Real source, but from before the merge. No 2.x source is published                                  |
| **[web]** | [docs.grok.com](https://docs.grok.com/build/cli/reference), x.ai install scripts                                        | Current but thinner. "Agents Window" pages describe the desktop app, whose hook format is different |

The guide was wrong or silent in places that matter. It says a daemon session sends no
`transcript_path` (that is about the status line; hooks do send one) and never mentions the JSONL
transcript. **Prefer a test over the guide.**

## Findings

### Install and versions

- **Install:** `curl -fsSL https://x.ai/cli/unified/install.sh | bash` on macOS and Linux;
  `irm https://x.ai/cli/unified/install.ps1 | iex` on Windows, x64 and ARM64. Alpine and other musl
  distributions are unsupported.
- **Update from an old CLI:** `cursor-agent update --channel grok`, or
  `grok update --channel unified`.
- **Version output:** `grok 2.0.25 (d45bc0d81417, public 1.0.116) [unified]`. Parse the **first**
  version, not the "public" one.
- **npm is still on 1.x.** `@xai-official/grok` has `latest` 1.0.116 and `alpha` 1.0.119. Do not set
  `npmPackage` to it, or the version-floor script will pick a pre-merge release.
- [What's new](https://docs.grok.com/build/whats-new) says automations calling `agent` "will keep
  working as written". No end-of-life date was found.

### Hooks

- **`Stop` is not the only way a turn ends.** `StopFailure` covers API errors and `StopCancelled`
  covers interrupts. A few endings report none of the three. `Notification` with `idle_prompt` is the
  backstop, about a minute later.
- **`Stop` can fire more than once per turn** when a user's own Stop hook keeps the agent going.
- **Timeouts:** 5 seconds by default, 600 for `Stop`, `SubagentStop`, and `PostToolUse`. Failures do
  not block the agent.
- **Grok also loads other tools' hooks** from `~/.claude/settings.json`, the project's `.claude/`, and
  `.cursor/hooks.json`. Project files need folder trust.
- An organization that sets `allow_managed_hooks_only` disables ours. That must produce a clear error
  rather than a step that never finishes.

How ctrlyoke could register its hooks:

| Method                                     | Verdict                                                                     |
| ------------------------------------------ | --------------------------------------------------------------------------- |
| `~/.grok/hooks/ctrlyoke-<something>.json`  | **Use this.** Always trusted, our own file, no edits to user config. Tested |
| `GROK_CONFIG` / `GROK_CONFIG_PATH` overlay | **No.** An allowlist drops hooks, MCP servers, and permissions              |
| `<project>/.grok/hooks/*.json`             | **No.** Silently skipped until the folder is trusted                        |
| Relocated `GROK_HOME`                      | **No.** Loses the login and sessions                                        |
| Agent definition with `hooks`              | **No.** Changes which agent runs                                            |

### Permissions, sandbox, and effort

| ctrlyoke              | Grok                                                           |
| --------------------- | -------------------------------------------------------------- |
| `dangerouslyAllowAll` | `--always-approve`                                             |
| `allowAll` + denies   | `--always-approve` with repeated `--deny`; deny always wins    |
| `auto`                | `--permission-mode auto`                                       |
| `custom`, headless    | Answer ACP permission requests                                 |
| `custom`, interactive | Default mode with `--allow`/`--deny`; Grok asks about the rest |

- Rule prefixes are `Bash`, `Edit`, `Write`, `Read`, `Grep`, `WebFetch`, and `MCPTool(server__tool)`.
- **`Bash(git)` is a plain prefix and also matches `gitleaks`.** Emit `Bash(git *)`.
- **An allow list is not closed.** Unmatched commands fall through to the current mode.
- Sandbox profiles are `off`, `workspace`, `devbox`, `read-only`, and `strict`. Confined profiles
  block network access for child processes on Linux only. On Windows, the guide says always-approve is
  locked off in some sandboxed sessions.
- Effort levels are `none`, `minimal`, `low`, `medium`, `high`, `xhigh`, and `max`. Each model accepts
  its own subset, and plan tiers may restrict it further.

### Files Grok shares with other tools

- **Instructions:** `AGENTS.md`, `CLAUDE.md`, `.grok/rules/*.md`, and Claude and Cursor rules.
- **Skills:** `.grok/skills/`, `.agents/skills/`, `.claude/skills/`, and `.cursor/skills/`, plus the
  same folders under the home directory.
- **Agents:** `.grok/agents/` and `~/.grok/agents/`.
- **MCP:** `[mcp_servers]` in `~/.grok/config.toml` and `.grok/config.toml`, then Claude's config,
  `.cursor/mcp.json`, and `.mcp.json`. On a name clash the earlier source wins. Discovery and export
  must not show or write the same server twice.

## Design

### Files

```
src/core/harness/grok/
├── GrokHarnessAdapter.ts          # config, args, capabilities (template: Qwen)
├── GrokHeadlessControlChannel.ts  # ACP, on a base class shared with Copilot
├── GrokLogParser.ts               # ACP updates (headless), transcript + hook records (interactive)
├── GrokSessionDatabase.ts         # read-only text recovery (template: AntigravityStepDatabase)
├── GrokNotificationMonitor.ts     # turn end from the hook files (template: Codex, Qwen)
├── GrokHookRegistration.ts        # owns the file in ~/.grok/hooks
├── GrokToolPermissionMapper.ts    # template: Claude
├── GrokSandboxMapper.ts
├── GrokReasoningEffortMapper.ts   # extends FlagReasoningEffortMapper
└── GrokProtocolConstants.ts
src/scripts/ctrlyoke-grok-hook.js  # built on ctrlyoke-hook-utils.js
```

`node:sqlite` loading in `AntigravityStepDatabase.ts` should move to a shared helper instead of being
copied.

### Headless

1. **Extract a shared ACP base class** from `CopilotHeadlessControlChannel`: `initialize`, new and load
   session, the prompt queue, and permission answers. Copilot keeps its flag filtering and `_meta`
   capability. This is a refactor with no behavior change, in its own commit.
2. **Add what Copilot lacks:** real `mcpServers` (it always sends `[]`), and `interrupt` through
   `session/cancel`.
3. **Pass every variable ctrlyoke's MCP server needs in `mcpServers[].env`.** It does not inherit ours.
4. **Launch** `grok agent --no-leader … stdio` through `spawnShape.replaceArgs`. `--allow` and
   `--deny` go before `agent`.
5. **Read output from stdout.** `parseHeadlessStdout` maps `session/update` records. Copilot reads its
   log here instead, so this path is new. Implement `extractSessionIdFromStdout` too, because
   `onSessionId` alone reaches only a log tail.
6. **Token counts:** ACP `inputTokens` is the full prompt, including cached tokens. `grok -p` reports
   uncached only. `usage.json` matches ACP.

### Interactive

1. Generate a UUID and launch `grok -s <uuid> … "<prompt>"`. Resume with `-r <id>`.
   Do **not** pass the new ID as `resolvedSessionId`: that takes the resume path, which skips to the
   end of the log (`CliInteractiveStartupCoordinator.ts:74,126`).
2. Make sure the global hook file exists. It also fires for the user's own Grok sessions, so the script
   must exit at once unless both `CTRLYOKE_RUN_ID` and the session ID are ours.
3. The hook script appends each event to a JSONL file in ctrlyoke's temp folder. Tail that file and the
   transcript, and join them on the tool call ID: the transcript gives order and text, the hooks give
   results. The hook file exists from `SessionStart`, so it serves as the discovered log until
   `transcriptPath` arrives.
4. The two sources name tools differently (`Read` and `read_file`, `Shell` and
   `run_terminal_command`). Map both. One call can also have two MCP names, such as
   `CallDynamicTool` or `mcp__probe__whoami` in the transcript and `probe__whoami` in hooks.
5. After each tool event and at turn end, read assistant text from the database for any tool call whose
   preceding text is missing. Any failure leaves the output as it is.
6. The turn ends on `Stop` with `reason: "end_turn"`, `StopFailure`, or `StopCancelled`, matched by
   `promptId`. Ignore events from subagents and `reason: "shutdown"`.
7. Read usage from `grok usage <id>` after the turn.
8. Remove the hook file when no run needs it, and sweep leftovers at startup.
   `AntigravityHarnessAdapter.sweepOrphanedGlobalHooks()` is the precedent.

**Folder trust.** The first interactive step in a new folder stops at Grok's trust question. If no
`SessionStart` arrives within a few seconds, show the step as waiting for input and point the user to
the terminal. The turn-start timeout must not fail the step meanwhile. Managed worktrees need checking:
the guide says trust covers subfolders but not a separate checkout.

**Reasoning** will not appear in interactive output. It does in headless.

**Cost:** each event starts a Node process, and Grok waits for it on tool calls. Hook round trips in the
spike looked small beside model time, but measure them on Windows. Register only the events we use.

### MCP in the terminal UI

Write a `ctrlyoke` server to the project's `.grok/config.toml` with values such as
`CTRLYOKE_WORKING_FILE = "${CTRLYOKE_WORKING_FILE}"`. The file is then identical for every run, so
parallel steps don't conflict. Two details:

- Restore the user's file afterward, as we do for Antigravity's `.agents/mcp_config.json`. The existing
  `HarnessSettingsJsonStore` handles only JSON, so TOML support is new work.
- Grok reads the file only in a trusted folder. Since an untrusted folder already stops at the trust
  question, this adds no extra step for the user.

### Legal documents

`LICENSE.md` (version 2.6, line 148) and `PRIVACY.md` (version 1.9, line 13) list the supported tools by
name. Add Grok Build to both, with a new version of each, following `legal/README.md`:

- Neither root file changes until counsel approves the text. Drafts stay out of this repository.
- Adoption is one commit: new versions and dates, `npm run legal:archive`, `licenseVersion` in
  `landing/src/legal/license-summary.md`, the change summary in `netlify/lib/terms-changes.ts`, and a
  **Changed** entry in `CHANGELOG.md`.
- Publish them with the release that ships the harness, not earlier. **Start this during Phase 1**,
  because approval takes time we don't control.
- `SECURITY.md` and `TRUST_PAGE.md` also list the tools. They are not versioned and can change with the
  docs.

## Phases

Phases 1 and 2 can be built and merged separately, but **both must be done before release**.

### Phase 1: Headless and registration

Shared ACP base, adapter, parser, permission, sandbox and effort mappers, and the
[Registration checklist](#registration-checklist). Until Phase 2 lands, an interactive Grok step must
fail with a clear message rather than hang. Send the legal changes for approval.

### Phase 2: Interactive

Hook registration and script, notification monitor, transcript and database reading, trust detection,
terminal reuse, resume, and MCP through `.grok/config.toml`.

### Phase 3: Verify

Work through [Still to verify](#still-to-verify). Run the harness suite on macOS, Windows, and Linux.
Add model discovery through `grok models` and quota through `grok usage`. Save captures as test
fixtures, from a paid plan if one is available.

### Phase 4: Release

Docs, landing page, icon, screenshots, changelog, and the new legal versions. Update the text that
editor support added to `docs/guide/installation.md`.

## Registration checklist

Checked against commit `1753fe821`. Line numbers will drift; the symbols matter more. Adding a harness
ID is additive, so no `schema:bump` is needed.

### Nothing will warn you about these

TypeScript and the unit tests do not catch a missing entry here. Do them first.

- [ ] `WorkflowOrchestrator.ts`: the preview switch (3793) and detector switch (9631) **fall back to
      Copilot**. Also the `initialize()` fan-out (2121), `getDetectorIntegrations` (9253), and
      `propagateWorkflowNameToIntegrations` (9649).
- [ ] `DashboardSettingsSync.ts:174` `VALID_HARNESSES`: rejects choosing Grok with only a log warning.
- [ ] `schemas/settings-schema.json:228` `defaults.reasoningEfforts`: rejects unknown keys and has no
      test.
- [ ] `DashboardConstants.ts:2084` `HARNESS_DISPLAY_ORDER`: also drives auto-detection.
- [ ] `ModelConstants.ts:468,510` `getHarnessModelDisplayName` (falls back to Copilot labels) and
      `:532` `getModelFamily`.
- [ ] `HarnessModelOptions.ts:25,83`: a missing entry gives an empty model picker.
- [ ] `ModelRegistry.ts:155` discovery sequence.
- [ ] `ReasoningEffortSupport.ts:195` `additionalArgsSetReasoningEffort`.
- [ ] `SessionValidator.ts:65`: rejects valid IDs from an unknown harness.
- [ ] `HarnessHome.ts`: a resolver for `GROK_HOME`.
- [ ] `McpConfigPaths.ts:99`, `McpDiscoveryUtils.ts:855,928`, `McpManagerSection.tsx:90,303`.
- [ ] `WorkspaceSearchFileWalker.ts:57`: skip `.grok` in a home-folder workspace.
- [ ] `CliEventMapper.ts:27`: Grok tool names, both sets: `run_terminal_command`,
      `search_replace`, `spawn_subagent` (hooks and ACP), and `Shell`, `StrReplace`, `Task`,
      `CallDynamicTool` (transcript).
- [ ] `CliNotificationMonitor.ts:15` `shouldQuoteNodeCommand`, `UserHookEnvironment.ts:59,126,212`,
      `ctrlyoke-hook-decision-format.js:11`.
- [ ] `usage/collectors/index.ts:9`, `HarnessQuotaErrorClassifier.ts:64`,
      `RunEndReasonDerivation.ts:111`.
- [ ] `mcp-server.ts:943` `executionModeWarnings`: decide whether Grok needs one.

### These throw at runtime

- [ ] `IntegrationFactory.ts:69,215`: both switches, plus `createGrokCli`.
- [ ] `HarnessMcpExporter.ts:445,495,535`: export, remove, and target path. One missing case breaks
      `describeUserConfigPaths` for **every** harness. Check the Codex TOML writer for reuse.

### Typecheck or tests catch these

- [ ] `DashboardConstants.ts`: `HARNESS_IDS`, `HARNESS_INFO`, `HARNESS_CHART_COLORS` (all six chart
      colors are taken), `DEFAULT_MODELS`. `SchemaUiMetadata.ts:215`.
- [ ] `CliExecutionRunner.ts:150`, `HookNotificationPlan.ts:16`, `ReasoningCapabilities.ts:34`.
- [ ] `ConfigurationUtils.ts:917`, `ModelRegistry.ts:850`, `ReasoningEffortSupport.ts:51`,
      `HarnessDirectoryUtils.ts:19`, `TokenSemantics.ts:23`, `ModelPricingRegistry.ts:50` (`xai`
      prices already exist).
- [ ] `PromptEditorSupportService.ts:219`, `HarnessIcon.tsx:19`, `settingsStore.ts:659,687`.
- [ ] `workflow-schema.json:117`, and `settings-schema.json` models, additional args, and colors. Then
      run `npm run schema:update`.

### Tests

- [ ] New unit tests for the adapter, parser, monitor, mappers, hook script, and shared ACP base.
- [ ] Update `HookNotificationPlan.test.ts:19`, `HarnessCapabilityRegistry.test.ts:103`,
      `generate-compatibility-docs.test.mjs:36`.
- [ ] Add to suites that otherwise skip Grok quietly: `ExecutionPlanBuilder`, `HarnessFlagHelpParser`,
      `NotificationHookScripts`, `HarnessMcpExporter`, `McpProbeFixtures`.
- [ ] Harness suite: `harnessRunner.ts:88,397,767`, `capabilityEvidence.ts:52`, and the capabilities,
      subagents, headless-steer, harness-home, and inline-config suites. Only Nathan starts it.

### Scripts, docs, and marketing

- [ ] `test-harness-minimum.mjs:42`: it installs from npm, which has no 2.x. Install a pinned version
      with the vendor script instead (`install.sh` accepts a version).
- [ ] `sync-models.mjs`, `check-docs-content.mjs:520`, `chores.mjs`, `dev-host.mjs:150`,
      `generate-compatibility-docs.mjs:471,527` ("six").
- [ ] New `docs/harnesses/grok-cli.md`, which the generated compatibility table links to, plus the
      sidebar in `docs/.vitepress/config.mts:128`.
- [ ] `docs/harnesses/files-ctrlyoke-writes.md`: the global hook file must be listed.
- [ ] Docs that list or count harnesses. Search for `antigravity` in `docs/`, `landing/`, `README.md`,
      `scripts/npm-package/README.md`, `package.json`, `SECURITY.md`, `TRUST_PAGE.md`, `.github/`, and
      `ctrlyoke-tech-support.agent.md`. Then search for "six" and "all 6".
- [ ] `HARNESS_VERSION_SUPPORT.md`, `CHANGELOG.md`, and the "exactly six" text and routing tables in
      `copilot-instructions.md`, `CLAUDE.md`, `AGENTS.md`, and `harness-adapters.instructions.md`.
- [ ] Legal: see [Legal documents](#legal-documents).

## Risks

| Risk                                                       | Response                                                                                                                                            |
| ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| The merged CLI is weeks old and changing quickly           | Set the minimum to 2.0.25, the version tested. Parse by shape, not version                                                                          |
| The transcript and database are undocumented               | Hooks alone still give the turn end, tool results, and final reply, so a format change loses detail but not the step. Cover both with harness tests |
| Another login type uses the other backend                  | Test `XAI_API_KEY` early in Phase 2. Its `updates.jsonl` uses the ACP vocabulary the headless parser already reads                                  |
| The global hook file slows or breaks a user's own sessions | Exit immediately for sessions that aren't ours, always exit 0, remove the file when idle                                                            |
| `agent` or `cursor-agent` resolves to the old CLI          | Only ever launch `grok`                                                                                                                             |
| Grok also loads Claude and Cursor hooks and MCP servers    | Document it, and avoid duplicates in discovery and export                                                                                           |
| Legal approval holds up the release                        | Send the text during Phase 1                                                                                                                        |

## Open questions

None. For Phase 3, buy one month of a paid plan when testing starts, not before.
[Prices](https://docs.grok.com/x-subscription/pricing) as of 2026-12-24:

- **Plus ($8)** adds quota but has no third-party models and fixes effort at medium.
- **Premium ($30)** is the lowest plan with effort choice and third-party models, which also need prepaid
  credit.
- Check which account to buy it on. The CLI here signed in through cursor.com, and one user reported that
  this showed their paid plan as free.

## Appendix A: Corrections to the Cline checklist

`CLINE_INTEGRATION_PLAN.md` §5.2 Steps 6–9 was reviewed on 2026-10-26. These points are out of date or
missing; the checklist above includes them.

- `shared/usage/providers/` is now `shared/usage/collectors/`, and all six harnesses register one.
- `AdvancedPermissionsSection.tsx` no longer exists.
- "Typecheck flags most missed spots" is misleading. See the first list above.
- Missing entirely: `defaults.reasoningEfforts`, the reasoning support files, `HarnessHome.ts`,
  `McpConfigPaths.ts`, `HookNotificationPlan.ts`, `UserHookEnvironment.ts`, the quota classifiers,
  `WorkspaceSearchFileWalker.ts`, `dev-host.mjs`, `check-docs-content.mjs`, the docs sidebar, and the
  legal files.
