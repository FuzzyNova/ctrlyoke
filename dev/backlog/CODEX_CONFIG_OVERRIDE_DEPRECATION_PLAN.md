# Codex `-c` Deprecation Plan

**Status:** Proposed 2026-12-15. Nothing is broken yet; this tracks a dependency risk.

## What changed in Codex

Codex PR #65357 (2026-12-02, in Codex 0.177.4) deprecated `-c`/`--config`:

- The help text now reads "Deprecated. Override a legacy configuration key. Prefer a dedicated
  flag or set the key in `config.toml`."
- Every `-c` key is checked against a fixed list of legacy keys
  (`codex-rs/utils/cli/src/legacy_fields.rs`), even without `--strict-config`. That includes keys
  inside inline tables and arrays of tables. An unknown key stops Codex at startup:
  "unknown configuration field `<key>` for -c/--config. Use a dedicated flag or set the key in
  config.toml."
- `codex app-server` skips the legacy-key check (`dispatch_cli` in `codex-rs/cli/src/main.rs`).

The list is described as frozen. A config key Codex adds later won't be settable through `-c`.

## Why it matters to ctrlyoke

`-c` is ctrlyoke's only per-run config channel for Codex. ctrlyoke must not write workspace
files (`harness-adapters.instructions.md`), and Codex has no config-content environment variable
like OpenCode's `OPENCODE_CONFIG_CONTENT`. Today ctrlyoke sends:

| Key                                                        | Where                                                                      |
| ---------------------------------------------------------- | -------------------------------------------------------------------------- |
| `check_for_update_on_startup`                              | `CODEX_SKIP_UPDATE_CHECK_ARGS`, `CodexHarnessAdapter.ts`                   |
| `model_reasoning_summary`                                  | `CODEX_REASONING_SUMMARY_ARGS`, `CodexHarnessAdapter.ts`                   |
| `approval_policy`                                          | `CodexHarnessAdapter.ts`, `CodexToolPermissionMapper.ts`                   |
| `approvals_reviewer`                                       | `CODEX_APPROVALS_REVIEWER_OVERRIDES`, `CodexToolPermissionMapper.ts`       |
| `mcp_servers.<id>` (inline stdio and remote server tables) | `CliMcpConfigGenerator`, called from `CodexHarnessAdapter.ts`              |
| `mcp_servers.<id>.default_tools_approval_mode`             | `CodexHarnessAdapter.ts`                                                   |
| `mcp_servers.<id>.tools.<tool>.approval_mode`              | `CodexHarnessAdapter.ts`                                                   |
| `mcp_servers.<id>.disabled_tools`                          | `foldMcpToolDenialsIntoServers`, `src/utils/ToolPermissionUtils.ts`        |
| `hooks.<event>`, `hooks.state`                             | `CodexInlineHooksBuilder.ts`                                               |
| `model`, `sandbox_mode`, `approval_policy` (app-server)    | `CodexAppServerArgs.ts`, which turns `exec` flags into `-c`                |
| `model_reasoning_effort` (TUI and `codex exec` fallback)   | `CodexReasoningEffortMapper.ts`; app-server sends `effort` on `turn/start` |

Every one of these is on the legacy list as of `2233acc357` (the last commit to
`legacy_fields.rs`). An offline check with `codex -c … features list` passed the legacy-key check
for `hooks.state`, `mcp_servers.<id>.tools.<tool>.approval_mode`,
`mcp_servers.<id>.default_tools_approval_mode`, `mcp_servers.<id>.disabled_tools` and
`model_reasoning_summary`. A bogus key failed as expected. The `app-server` keys aren't checked
at all.

The risks:

1. **Removal.** If Codex drops `-c` from `exec` and the TUI, ctrlyoke loses inline MCP servers,
   MCP deny folding (the only granular permission Codex has; see
   `CODEX_ANTIGRAVITY_PERMISSION_RULES_PLAN.md`), inline hooks, the approval reviewer and the
   update-check skip.
2. **New keys.** A Codex feature ctrlyoke wants later may exist only in `config.toml`, so
   ctrlyoke couldn't set it per run.
3. **Users' `additionalArgs`.** A workflow that passes a `-c` key that isn't on the list now
   fails at Codex startup. That comes from Codex, not ctrlyoke, but the user sees it as a
   failed ctrlyoke step. `CodexSandboxMapper` still matches `sandbox_permissions`, which isn't
   on the legacy list. Codex now rejects it on its own, so that branch of the check is dead.

## Plan

1. **Guard the key list with a test.** Add a unit test that collects every `-c` key ctrlyoke
   can emit (from the constants and builders above) and checks it against a copy of the legacy
   key paths ctrlyoke relies on. The copy has to be refreshed by hand whenever Codex is bumped.
   That makes a future narrowing show up as one failing test, not a broken run. Add an opt-in
   harness check (`npm run test:harness`) that launches `codex exec` with ctrlyoke's real
   argument set and stops before the model call.
2. **Use dedicated flags where they exist.** As of 0.177.4, only three of ctrlyoke's keys have
   one: `-m` (`model`) and `-s` (`sandbox_mode`) on both the TUI and `exec`, and
   `-a`/`--ask-for-approval` (`approval_policy`) on the **TUI only**. `codex exec` has no `-a`,
   so headless `approval_policy=on-request`/`never` can only go through `-c`.
   `--approve-for-me` sets the auto-review trio (`approvals_reviewer="auto_review"`,
   `approval_policy="on-request"`, `sandbox_mode="workspace-write"`), but it conflicts with
   `-s`, so it can't replace ctrlyoke's reviewer override where the read-only clamp applies.
   `codex app-server` has none of these flags, so `CodexAppServerArgs.ts` must keep using
   `-c`, which that subcommand doesn't check. The reviewer, the update-check skip, the reasoning
   summary, inline MCP servers and their tool settings, and inline hooks have no flag at all.
   Watch Codex releases for new ones.
3. **Plan a fallback for removal.** Interactive runs get ctrlyoke's hooks only through
   `-c hooks.<event>` and `-c hooks.state` (`CodexInlineHooksBuilder.ts`). Without a
   replacement, removing `-c` would break interactive completion detection and the permission
   hooks, along with inline MCP servers, `disabled_tools` and the reviewer. The candidates, in
   order of preference:
   - **A per-run profile (preferred for config).** Write
     `$CODEX_HOME/ctrlyoke-<runId>.config.toml` with everything ctrlyoke now sends through
     `-c` (hooks, `hooks.state`, MCP servers and their tool settings, the approval settings, the
     reviewer, the update-check skip and the reasoning summary). Then launch with
     `-p ctrlyoke-<runId>`. Codex layers the profile on top of the user's `config.toml`, so their
     own config, auth, rules and session logs stay where they are. The TUI and `exec` both
     accept `-p`. Unlike a rules file (option A in
     `CODEX_ANTIGRAVITY_PERMISSION_RULES_PLAN.md`), a profile applies only to a session that names
     it. Other sessions never see it, and a file a crash leaves behind is inert, so a sweep of
     stale `ctrlyoke-*.config.toml` files is only tidying, not a safety fix. To verify first:
     - **Hook trust.** `hooks.state` trust keys include the hook's source file, which ctrlyoke
       now builds from the synthetic `<session-flags>/config.toml` path
       (`getCodexInlineHookSourcePath`). They would have to name the profile file instead.
       Codex treats a profile as part of the User layer (`ConfigLayerSource::User { profile }`),
       so its `hooks.state` should be honored, but this hasn't been tested.
     - **A user's own `-p`.** Codex takes one profile, so a user's `-p` in `additionalArgs` would
       collide with ctrlyoke's. Either merge the user's profile into the per-run file or refuse
       it with a clear message.
     - **Writing in the user's real `CODEX_HOME`.** This doesn't conflict with the rule against
       writing workspace files, but ctrlyoke still owns the file's cleanup.
   - **`codex app-server`**, which still accepts `-c` without the check and which ctrlyoke
     already drives (`CodexAppServerArgs.ts`). It only covers the app-server path.
   - **A per-run `CODEX_HOME`**, only if per-run rules are also needed, because rules can't come
     from a profile. The trade-offs are those of option B in
     `CODEX_ANTIGRAVITY_PERMISSION_RULES_PLAN.md`: copy or link `auth.json`, `config.toml`, rules,
     skills, plugins and project-trust entries. `CodexLogParser` has to follow the redirect, and
     the user's own `codex resume` won't find those sessions. Codex has an
     `allow_symlinked_codex_home` setting, which might make linking supported; untested.
4. **Docs.** If ctrlyoke starts rejecting or warning about `-c` in `additionalArgs`, say so in
   `docs/harnesses/codex-cli.md`. `docs/workflows/permissions.md` quotes
   `-c approvals_reviewer=auto_review` and `-c approval_policy=on-request`; update it if those
   move to dedicated flags.
