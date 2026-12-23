# Code smell ledger

Durable record for the smell-hunt loop (`.ctrlyoke/templates/smell-hunt-loop.ctrlyoke.yaml`).
Each pass reads this before proposing work, so it never re-proposes something already
deferred or ruled out. One bullet per smell: files involved and a one-line reason.

## Passes

- **2026-11-08, pass 1** — hunted the harness layer and shared helpers. Fixed directly:
  `CopilotNotificationMonitor.buildHookConfig` re-implemented the base class's
  `encodePermissionRequestHook`; single-sourced matching JSON type guards and number
  parsers in `src/utils/JsonTypeGuards.ts`. Also routed exact inline
  `instanceof Error ? … : String(…)` source copies through `getErrorMessage` in
  `src/utils/ErrorUtils.ts`, removing five private copies across CLI, core, server and
  utilities while updating source call sites across workers and UI.
- **2026-11-08, pass 2** — reviewed pass 1's two refactors (behavior preserved). Cleaned
  up: four files failed Prettier, five imports had landed above file-header comments,
  two cross-module `export { isRecord }` re-exports (`WorkflowLocationTypes.ts`,
  `AntigravityTranscriptTypes.ts`) were replaced by direct `JsonTypeGuards` imports,
  four one-line `getErrorMessage` wrappers (`errorText`/`describeError`) were inlined,
  and webview imports of `ErrorUtils` now use the `@root/utils` alias. Hunted Node errno
  handling, webview step guards and the webview paged-listing hooks; queued three steps
  (errno-code helpers, `isScriptStep` copies, paged-hook helpers + `toError`).
  The errno-code refactor landed in `src/types/DashboardConstants.ts` and
  `src/utils/ErrorUtils.ts`, with source call sites and coverage updated.
  The six webview `isScriptStep` copies now use the generic core guard from
  `src/types/CtrlYokeTypes.ts`; focused guard coverage was added. Completed the
  queued paged-listing leaf-helper extraction in `utils/pagedListing.ts` and
  routed all nine exact error-normalization copies through `toError` in
  `src/utils/ErrorUtils.ts`; helper and unit coverage was added without changing
  hook state machines or response usability checks.
- **2026-11-08, pass 3** — reviewed pass 2's three refactors (behavior preserved). Cleaned
  up: removed `isFileNotFoundError(error, code)`, a pure alias of `hasErrnoCode`, and
  folded paired `!hasErrnoCode(e, A) && !hasErrnoCode(e, B)` checks into the variadic
  form. Fixed directly: merge-outcome literals in `WorktreeManager`/`DashboardMessageRouter`
  now use `WORKTREE_MERGE_OUTCOMES`; `confirmMutation` copied in `HistoryCommands` and
  `SecretCommands` now uses `src/cli/CliConfirm.ts` (with a `CliConfirmIo` base
  interface); three inline newer-schema refusals (`mcp-server.ts`,
  `WorkingFileManager.ts`, `PromptFileParser.ts`) now call `assertWritableSchema`.
  Hunted the harness providers and the CLI/MCP/extension adapters; queued three steps
  (`escapeRegExp` copies, provider statusline registration, drifted effective-model
  resolution in MCP/CLI/OutputHistoryManager).
  The six regex-escaping copies now use the import-free `src/utils/TextUtils.ts` helper.
  Per-prompt statusline registration now lives in one shared harness helper, and declined installs no longer start idle sidecars.
  The drifted effective step harness/model calculations in `src/cli.ts`,
  `src/mcp-server.ts` and `OutputHistoryManager.ts` now use
  `resolveStepHarnessAndModel` from `src/types/ExecutionPropertyResolver.ts`.

- **2026-11-08, pass 4** — reviewed pass 3's three refactors (behavior preserved; the
  declined-install statusline change and the cross-harness model fix are filed bugs).
  Cleaned up: `ProviderStatuslineRegistration` now exposes the current prompt's
  `snapshotPath`, so the Claude and Antigravity providers no longer rebuild the
  `<prefix>-statusline-<token>.json` name; dropped an orphaned doc comment and two
  single-use temporaries around `resolveStepHarnessAndModel`. Fixed directly:
  `StatusIcon` kept its own status-to-codicon switch that disagreed with
  `STATUS_ICONS` on SENT (it now reads `STATUS_ICONS`, which takes the rendered
  arrow-up); `Header.tsx` slot actions use `WORKFLOW_EXECUTION_CONTROL_ACTIONS`.
  Completion notification deduplication now shares its summary and event-id state
  machine between the hosted server and VS Code toast manager.
  Hunted the hosted server, the dashboard bridge and the React dashboard; queued five
  steps (completion-notification dedup tracker, hosted viewer route error mapping,
  viewer idle-LRU snapshot stores, LSP server-root containment casing + realpath
  fallback, dashboard token/context stats copies).
  Added shared hosted workspace-viewer route error mapping and corrected reachable 403/`WorkspaceTreeHttpError` statuses.
  The viewer's file-history, commit-log, and git-ref-diff caches now share `IdleLruSnapshotStore` while retaining their existing refresh and eviction behavior.
  Fixed the LSP root-marker drive-letter casing regression and shared the server's realpath-with-fallback helper in `PathSecurity`.
  Dashboard token tooltips now share `buildAttemptTokenTooltipLines`, metadata follows live context telemetry during reruns, and Markdown exports preserve reported totals.
  Candidates for a later pass: inline `HARNESS_INFO[id]?.name ?? id` lookups in about
  ten webview files instead of `getHarnessDisplayName`/`getHarnessShortName`;
  "Parallel steps X–Y" labels retyped beside `parallelGroupHeaderTitle` in
  `utils/outputRows.ts`; `formatStepTargetLabel` re-inlined in
  `useOutputContextMenu.tsx` and `outputRowTiming.ts`; `WebPushService.atomicWriteJson`
  not using `uniqueAtomicTempPath`; hosted-server query parsing (`repo` trimmed from
  the query but not the body; three page-size parsers beside `WorkspaceTreeRoute`'s
  strict ones); `EXECUTION_STATE_ICONS` vs `EXECUTION_STATE_BADGE_ICONS` in
  `ui/webview-react/utils/status.ts` (the former has no production consumer).

- **2026-11-08, pass 5** — reviewed pass 4's five commits (behavior preserved; the
  route-status, LSP-casing and token-stats changes are filed bugs). Cleaned up: removed
  the unused `has()`/`size` members of `IdleLruSnapshotStore`. Hunted the pass-4
  candidate list and `npm run knip`'s duplicate exports; queued five steps (pure alias
  exports, inline harness display-name lookups, "Parallel steps X–Y" range label, dead
  and drifted execution-state helpers in `utils/status.ts`, `WebPushService`'s private
  atomic JSON write). Still open for a later pass: `formatStepTargetLabel` re-inlined in
  `useOutputContextMenu.tsx`/`outputRowTiming.ts`; hosted-server query parsing (`repo`
  trimmed from the query but not the body; page-size parsers beside
  `WorkspaceTreeRoute`'s strict ones); `src/license/LemonSqueezyConstants.ts` reported
  as an unused file by knip. Removed the ten pure aliases reported by knip and updated
  all source and test callers to use the canonical names. Replaced the inline harness
  display-name fallbacks across the dashboard with the shared display/short-name
  helpers, with known and unknown ID coverage.
  Single-sourced "Parallel steps X–Y" in `formatParallelStepsLabel` across core, CLI
  and dashboard callers; kept the screen-reader "to" wording unchanged.
  Removed dead, drifted execution-state helpers and their tests from the dashboard
  status utilities; retained the shared step icon maps and live control logic.
  Replaced `WebPushService.atomicWriteJson`'s collision-prone temp write with `writeFileAtomic`, preserving JSON formatting and private file modes.

- **2026-11-08, pass 6** — reviewed pass 5's five commits (behavior preserved; `npm test`
  green). Cleaned up: nine files the pass-5 steps left un-Prettiered;
  `formatStepTargetLabel` re-inlined in `useOutputContextMenu.tsx` and
  `outputRowTiming.ts`. Fixed directly: `PromptLinkProvider` compared against a raw
  `"missing"` instead of `PROMPT_FILE_RESOLUTION_STATUSES.MISSING`; `WorkspaceFileIndex`
  checked `"ERR_WORKER_OUT_OF_MEMORY"` by hand (now a `NODE_ERROR_CODES` entry via
  `hasErrnoCode`); `HostedWorkspaceViewerService.currentRemote`'s `?? "origin"` could
  never fire (now `||`). Hunted `src/core/orchestration/`, `src/cli/`, `src/config/`,
  `src/git/`, `src/completions/`; queued five steps (shared execution-state sets with two
  drifted copies, JSONC store read/atomic write in `src/config/`, relative-path escape
  check, `queue:N`/`final:N` target keys, hosted route query-string parsing).
  Landed the execution-state membership refactor through `ACTIVE_EXECUTION_STATES`
  and `IN_FLIGHT_EXECUTION_STATES`; fixed and covered the PAUSING append and
  CANCELLING ownership bugs.
  Shared JSONC object-file reads and hardened atomic writes across settings, trust stores and the MCP registry; corrected empty and invalid-root trust-store handling.
  Single-sourced native `path.relative` escape checks and fixed `..`-prefixed child paths.
  Single-sourced persisted output-target and attempt keys; the CLI terminal fallback still assumes queue targets and would mislabel a final target if one reaches it, for a later pass.
  Single-sourced hosted viewer optional query strings and file-history/git-ref-diff paging parameters, preserving their route-specific parsing behavior.
  Final review (workflow stopped after pass 6): all five steps preserved behavior; removed
  a leftover private `isExecutionOwnerState` wrapper, the `queueTargetKey` re-export
  from `RunOutputResolver`, and the now-dead `src/config/AtomicFileWrite.ts`.
  Candidates for a later pass: win32-only `toLowerCase()` path keys re-derived beside
  `PathCasing` (`RunSummaryCache.cacheKey`, `WorkspaceRepoDiscovery.pathKey` whose comment
  claims macOS folding too, `ExecutionPreviewService.normalizeComparisonPath`,
  `WorktreeManager.dedupePaths` vs `WorkflowBundleAnalyzer`'s non-folding dedupe);
  `flattenSteps` (`WorkflowFileCompletionCore.ts`) vs `flatStepCount`
  (`WorkflowPromptDiagnostics.ts`) disagreeing on non-object members; identical private
  copies of `normalizeBranchName` (`WorktreeManager`/`GitUtils`), `mapWithConcurrency`
  (`historySearchRebuildWorker`/`SkillsRegistryClient`), `lstatIfExists`
  (`ProjectStateLifecycle`/`ProjectStateRegistry`), `symbolKey`
  (`FallbackSymbolIndex`/`LspSymbolIndex`), `matchesPrefix` (permission/script completion
  helpers); `truncateUtf8` in `CommitMessageGenerator` vs `CliPromptPreparer`.
- **2026-11-09, error handling plan** — resolved the deferred "CLI error reporting in
  `src/cli.ts`" entry: every CLI error path now goes through `reportCliError`
  (`src/cli/CliExitCode.ts`), which owns redaction, the `Error: ` prefix, closed-pipe
  handling and exit codes. Commands without a JSON error shape gained the additive
  `{ schemaVersion: 1, success: false, error }` envelope, and integer flags use the strict
  parser in `src/cli/CliIntegerParsing.ts`. See
  `dev/implemented/ERROR_HANDLING_CONSISTENCY_PLAN.md` (§3 C1–C4, §4 R6).
- **2026-11-09, deferred review**: investigated every Deferred entry's open question.
  Each entry below now records its answer. Four entries hid real bugs, filed in
  `dev/bugs/backlog/`:
  - `mcp-skill-mode-ignores-workspace-run-history-location.md`
  - `paged-git-hooks-never-recover-from-expired-listing.md`
  - `prompt-completion-triggers-drift-between-editor-and-dashboard.md`
  - `unrecognized-model-falls-back-to-literal-none.md`

  Decided to fix: the duration-format convergence, plus three small cleanups (dead
  dashboard `notify*` copies, the dead WebSocket 4401 check, OpenCode preview
  splitting). Moved the generic paged hook and the trust-store base class to Ruled out.
  Recommended order: the four bugs (MCP location, paged hooks, completion triggers,
  model fallback), then the duration formats with the cleanups.

  Landed so far: the MCP location fix; the paged git hooks' expiry recovery; and the
  completion triggers, now decided once in `findPromptTriggerContext`
  (`src/completions/PromptTriggerContext.ts`), which both editors call. That last one
  removes the completion-trigger entry from Deferred. Then the model fallback
  (`resolveCliModelFlag`), which shrinks the `validateAndGetModel` entry to its one open
  product question. Then the duration formats and the three cleanups, which remove the
  dashboard-message, duration-format and access-token entries from Deferred:
  - Copy Metadata, Markdown export and `ScriptVerdict` use `formatClockDuration`
    (`ScriptVerdict`'s accessible name uses `formatSpokenDuration`).
  - The dead `notify*` copies in `CtrlYokeWebviewProvider` are gone. `DashboardApplication`
    and `CtrlYokeHostedServer` build their messages with `src/ui/DashboardProviderMessages.ts`.
  - The WebSocket `connection` handler's dead 4401 check is gone. HTTP routes and the
    upgrade share `tokenMatches`, so the upgrade also accepts `HOSTED_TOKEN_HEADER`.
  - `getClaudeModelName` rewrites only Copilot-style dotted IDs and `sonnet[1m]`-style
    aliases; every other ID naming Claude (Bedrock, Vertex, ARNs, pinned) passes through.
    That removes the Claude model-name entry from Deferred.
  - Qwen and OpenCode share `splitDescriptionPreview`
    (`src/core/harness/shared/AskUserQuestionPreview.ts`), the first piece of the shared
    ask-user-question parser.

- **2026-11-10, pass 7** (new workflow run, so no steps to review). Hunted the
  pass-6 candidate list. `lstatIfExists` is already single-sourced in
  `ProjectStateInspection.ts`. Queued two steps:
  - `truncateUtf8` in `CliPromptPreparer` and `CommitMessageGenerator`. The copies
    have drifted: the commit-message copy keeps a stray U+FFFD when the cut lands
    inside a 4-byte character.
    Landed as shared Node-only `src/utils/Utf8Truncate.ts`; the commit-message bug is filed and fixed.
  - Five identical private helper pairs: `normalizeBranchName`,
    `mapWithConcurrency`, `symbolKey`, `matchesPrefix`, and the
    `ExecutionRootScope`/`ExecutionRootLeaseManager` `readJson`. These five helper pairs
    landed as shared exports/utilities with focused coverage for `mapWithConcurrency` and
    `matchesPrefix`.

  Still open for a later pass: `flattenSteps` vs `flatStepCount` on non-object
  members (check what the loader does first); win32-only `toLowerCase()` path keys
  beside `PathCasing`; the CLI terminal fallback assuming queue output targets.

- **2026-11-10, pass 8**: reviewed pass 7's two refactors. Both preserve behavior,
  and `npm test` passes. The shared `truncateUtf8` changes output only in the two
  cases the bug fix intended: it no longer keeps a stray U+FFFD, and it keeps a
  genuine trailing U+FFFD. Cleaned up: an orphaned `truncateUtf8` doc comment at the
  end of `CliPromptPreparer.ts`, and `GitUtils.parseWorktreeList` re-inlining
  `normalizeBranchName`. Queued three steps:
  - Terminal step-status membership. `PROMPT_TERMINAL_STATUS` has five statuses,
    but both undo/redo copies (`UndoRedoControl.tsx`, `useUndoRedoKeyHandler.ts`) and
    `WorkflowStepsPanel.tsx` predate `NO_TURN_STARTED` and miss it. Fixed with the
    shared `isTerminalStepStatus` guard and regression tests.
  - Win32 `resolve` + `toLowerCase()` path keys beside `PathCasing` (nine sites). The
    Codex admin-dir check also skips the fold.
    Landed as the shared `resolvedPathKey` helper; Codex equality checks use `pathsEqual`.
  - Identical private copies of `ensurePrivateDirectory` and `isStringArray`.
    Landed as shared utilities in `PrivateFileModes.ts` and `JsonTypeGuards.ts`, with focused coverage.

- **2026-11-10, pass 9**: reviewed pass 8's three refactors. All preserve behavior, and
  `npm test` passes. The only output changes are the intended ones:
  `WorkflowStepsPanel` now treats `NO_TURN_STARTED` as terminal (filed bug), and on
  win32 the Codex admin-dir dedupe now case-folds through `pathsEqual`.
  Cleaned up:
  - `useStepStatus` had re-inlined the terminal-status switch; it now uses
    `isTerminalStepStatus`.
  - The private `isObject` copies of `isRecord` in `PromptFileParser.ts` and
    `HarnessLspExporter.ts` now import it.
  - The `ensurePrivateDirectory` test moved out of `JsonTypeGuards.test.ts` into
    `PrivateFileModes.test.ts`.

  Queued two steps:
  - Async realpath fallbacks: `realpathOrUndefined` (×2), `ExecutionRootScope.canonicalPath`,
    and `GitUtils.gitCommonDir`'s inline copy, to go into `PathSecurity.ts` beside
    `realpathOrSelf`.
  - Webview text helpers: whitespace-normalizing `truncate` in `FinalStepFooter.tsx`
    and `WorkflowStepItem.tsx`, and the identical `plural`/`pluralize` in
    `worktreeStatus.ts` and `AskUserQuestionOutput.tsx`, to go into `utils/string.ts`.

  Landed async realpath fallbacks in `PathSecurity.ts` with focused tests.
  Landed the webview text helpers in `utils/string.ts` with focused coverage.

- **2026-11-10, pass 10**: reviewed pass 9's two refactors. Both preserve behavior,
  and `npm test` passes. `WorkflowBundleAnalyzer`'s old copy wrapped `fs.realpath` in
  `path.resolve`, a no-op on realpath's absolute output; `WorkflowStepItem`'s old
  `!text` guard is covered by its `text &&` call site. Hunted with a whole-`src/`
  scan for byte-identical function bodies. Fixed directly:
  - Private `toFiniteNumber` (`AntigravityStatuslineSidecar.ts`) and `isJsonObject`
    (`HarnessSettingsJsonStore.ts`) now import `finiteNumber`/`isRecord`.
  - `OutputMinimap.tsx` re-declared `getResizeObserverEntryHeight` from
    `utils/outputDom.ts`; `useOutputMinimapModel.ts` re-declared `getStepName` from
    `utils/outputRows.ts`; `rdvAdapter.ts` re-declared `isDisplayableDiffLine` from
    `utils/diffUtils.ts`. All now import the original.
  - `DryRunModal.tsx` and `executionPreviewStore.ts` had the same `sameScope`; the
    modal imports the store's and keeps its null check at the call site.

  Queued two steps:
  - Usage-store leaf helpers: `numeric`, `stableCostSources`, the empty
    `LifetimeUsageStoreData` builders (`LifetimeUsageStore`/`WorkspaceStatsService`)
    and the local-day key (`HarnessUsageService`/`ObservedHarnessUsageStore`).
  - CLI diff lines: `CliTerminalFormatter`'s private `DIFF_LINE_TYPES`,
    `parseUnifiedDiff` and `generateDiffLines` drifted from the dashboard's
    `diffUtils.ts`. The CLI skips the metadata-line filter, patch normalization and
    CRLF normalization (bug to file).
  - Ruled out the inline day-key copies in `src/utils/StatuslineFormat.ts` and
    `src/core/orchestration/WorkflowTokenTotalsReducer.ts`: the former is standalone,
    while the latter pads years to four digits and differs below year 1000.
  - Landed shared usage-store helpers in `UsageContributionValues.ts`,
    `UsageTimestampUtils.ts` and `LifetimeUsageStore.ts`, with focused coverage.
  - Landed shared CLI/dashboard diff-line helpers in `utils/DiffLines.ts`, fixing CLI metadata, duplicate hunks and mixed line endings.

- **2026-11-10, pass 11**: reviewed pass 10's two refactors. Both preserve behavior
  and `npm test` passes. The usage-store copies were byte-identical; the CLI diff
  changes are the filed bug's three intended fixes. Cleaned up: `LifetimeUsageStore`
  exported `emptyLifetimeContribution`/`emptyLifetimeOutcomes` with no outside
  consumer (now private again). Hunted by same-named private functions across
  `src/`, focusing on the dashboard settings pages and workspace viewer. Fixed
  directly: identical private `isStringRecord` in `HarnessFileManager.ts` and
  `McpRegistryFileManager.ts` now lives in `JsonTypeGuards.ts`; `PromptFileParser`
  compared against a raw `"worktree"` instead of `PROMPT_PROPERTIES.WORKTREE`.
  Landed shared setting write-scope labels and replaced repeated dashboard labels and scope literals.
  Landed shared MCP server detail rows and summaries, reused the shared scope badge and path formatter.
  Queued four steps:
  - Dashboard `@` references: the workspace explorer/editor context menus quote only
    on spaces instead of using `ContextReferenceBuilder` (colon paths break; bug to
    file); snapshot/paste insertions don't quote at all.
  - Worktree config normalization: `worktreeObjectConfig` ×2, an inline copy in
    `WorkflowPropertiesPanel`, and `WorkflowSwitcher` re-implementing the store's
    `getEffectiveWorktree`.
  - Landed shared `toWorktreeObjectConfig` normalization with focused helper and store coverage.
  - Setting-scope labels: "Workspace"/"User" retyped in about seven dashboard files,
    plus raw `"workspace"`/`"user"` literals in `AgentSkillsManagerSection` and
    `ManagerExportGroups`.
  - MCP server detail rows: `ServerDetails` rows and `getServerSummary` (drifted
    fallback) copied between `McpManagerSection` and `McpServersEditor`, a private
    `ScopeBadge` copy, and `formatPathForDisplay` ×2.
  - Landed shared `ContextReferenceBuilder` formatting across dashboard and native
    output/paste references; colon paths and top-level filenames now stay parseable.
    The explorer's path normalization makes the builder's slash normalization a
    no-op; the editor hook now benefits from the same normalization. Directory
    formatting matches except for inputs with multiple trailing slashes, which the
    shared builder collapses. Capture and paste handlers now return raw workspace-
    relative paths for their callers to format once.

- **2026-11-10, pass 12**: reviewed pass 11's four commits (`@`-reference quoting,
  worktree normalization, scope labels, MCP detail rows). All preserve behavior apart
  from the filed quoting fix. The MCP manager's summary for a server with `args` but no
  `command` is now empty instead of a leading-space args list, which doesn't matter.
  Cleaned up:
  - `WorktreeResolution.ts` still had a core-side copy of the shorthand → object
    normalization, with raw `"authored"`/`"default"` origins. It now uses
    `toWorktreeObjectConfig` and `WORKTREE_CONFIG_ORIGINS`. The named-branch check
    still applies only to an explicit object default.
  - `workspaceViewerStore.ts` and `useWorkspaceExplorerContextMenu.tsx` had private
    copies of `pagedListing.normalizePagedPath`.
  - `WorkflowExecutor` and `CliIntegration` had the same strict context-resolution
    guard. It now lives in `src/utils/ContextResolutionPolicy.ts`.

  Hunted with a scan for repeated 8-line windows across `src/`. Queued two steps:
  - Dead `getMcpConfigArgs` in all six harness adapters plus the optional
    `IHarnessAdapter` member. Production calls only `planMcpConfigArgs`. The six
    copies had drifted on when they return `null`. Only Qwen/OpenCode tests call it.
    Landed: removed the wrapper and migrated its tests to apply planned mutations.
  - `TerminalStartedMessage` hand-built from a live `PtySession` in six places. The
    orchestrator's replay copy drops `shellKind` (filed:
    `dev/bugs/backlog/terminal-replay-drops-shell-kind.md`).
    Landed: added `buildTerminalStartedMessage` in `PtyProcessManager` and routed
    all six existing-session copies through it; replay now preserves `shellKind`.

  Still open for a later pass: `WorkspaceViewerHeader.getWorkspaceFilePath` vs
  `fileBrowserShared.toWorkspaceRelative` (they differ on a path equal to the root and on
  leading slashes); `PromptPropertiesDrawer`/`WorkflowPropertiesPanel` permission
  diagnostics filter; `WorkflowStepsPanel`/`StepChipRail` final-step output text.

- **2026-11-10, pass 13**: reviewed pass 12's two refactors. Removing `getMcpConfigArgs`
  left no references, and its tests now call `planMcpConfigArgs` and then apply the
  mutations. `buildTerminalStartedMessage` matches every copy it replaced. The
  coordinator copy read step metadata from `metadata`, but the session fields are
  assigned from it just before. The shell spawn/restart copies hardcoded
  `kind: SHELL` and took `workflowId` from the message, but the session holds the same
  values. Shell messages now also carry the session's `promptNumber`/`harnessId`/
  `parallelGroupId`, which are undefined for a shell. Nothing to fix.

  Hunted the dashboard and the core/webview seam (repeated 8-line window scan) and
  picked up all three items pass 12 left open. Queued four steps:
  - `terminalPresentation.inferShellKind` copies `ShellCatalog.resolveShellKind`'s
    name → `ShellKind` ladder, even though `ShellCatalog` is kept pure so the webview
    can import it. The two differ only in the fallback (`undefined` vs bash) and in
    name normalization (trim vs strip-directory).
    Landed: extracted `shellKindForName`; core and webview keep their existing
    normalization and fallback behavior.
  - Context-menu `outputText`: four sites (`WorkflowStepRow`, `StepChipRail` ×2,
    `WorkflowStepsPanel`) compute `getStepAssistantTextForCopy(latestOutput)` and pass
    it next to `latestOutput` through `StepContextMenuRequest`, `OpenContextMenuParams`,
    `useFinalStepContextMenu` and `StepCopyMenuItemsInput`. `buildStepCopyMenuItems`
    can derive it itself.
    Landed: `buildStepCopyMenuItems` derives Copy Response text from `latestOutput`;
    removed the duplicate parameter and covered missing, empty, and copied output.
  - The permission-diagnostics filter (mode/allowedTools/deniedTools) is written out in
    `StepEditor`, `PromptPropertiesDrawer` and `WorkflowPropertiesPanel`, next to the
    sibling `diagnosticsFor*` helpers in `utils/compatibilityDiagnostics.ts`.
    Landed: the three editors use `diagnosticsForPermissions`; focused coverage verifies
    all permission capabilities, exclusion, and input order.
  - `WorkspaceViewerHeader.getWorkspaceFilePath` re-implements
    `fileBrowserShared.toWorkspaceRelative`, plus a leading-slash strip.
    Landed: the header now uses `toWorkspaceRelative` before its leading-slash strip
    and workspace-name prefix. Characterization covers drive-case differences,
    outside-root absolute paths, relative paths, and absent workspace names; a path
    equal to the root is unreachable because the header only titles files.

- **2026-11-14, pass 14** (new workflow run, so no steps to review). Hunted the
  dashboard settings rows, the CodeMirror editors and the server/webview seam with the
  repeated 8-line window scan. Queued four steps:
  - Monaco language map: `languageFromPath` in `HostedWorkspaceViewerService.ts` and
    `rdvAdapter.ts`. The webview copy has drifted (missing `zsh`, `h`, `hpp`, `env`,
    `dockerfile`); filed `dev/bugs/backlog/diff-list-language-map-drifts-from-hosted-viewer.md`.
    Landed: the hosted viewer and diff list now share the import-free workspace file language lookup.
  - Setting source badge + reset button: `SettingInputRow`, `SettingToggleRow` and
    `DefaultsValidationPage.ObjectSettingHeader`.
    Landed: badge visibility and reset-button logic are shared across all three settings surfaces and covered by regression tests.
  - The mobile visual-viewport remeasure effect, copied verbatim in `CodeMirrorEditor`,
    `SingleLineCompletionEditor` and `WorkspaceFileEditor`.
    Landed: all three editors now share `useVisualViewportEditorSync` with focused hook coverage.
  - Terminal setting defaults retyped in `settingsStore.ts` and `terminalRegistry.ts`
    beside `CTRLYOKE_SETTINGS_DEFAULTS.terminal`.
    Landed: both consumers now use `cloneDefaultTerminalSettings()` with isolated nested arrays.

- **2026-11-14, pass 15**: reviewed pass 14's four refactors. `languageFromPath` matches
  `path.extname`/`path.basename` on every input the server passes (trailing slashes,
  `foo.`, backslashes); the webview gained the server's superset map, which was the
  filed bug. `SettingResetButton` keeps each copy's markup; the toggle row's extra
  classes come through `className`, and `preventDefault` is harmless on the two
  non-label copies. `useVisualViewportEditorSync` is verbatim. `cloneDefaultTerminalSettings`
  copies `CTRLYOKE_SETTINGS_DEFAULTS.terminal`, which matched both retyped literals
  field for field. Nothing to fix.

  Hunted the core queue, the harness log parsers, the CLI and the orchestration
  services with the repeated 8-line window scan. Queued four steps:
  - Runtime `terminalStatus` → step status ladder: `PromptQueue.restoreFromWorkingFile`
    (inline), `PromptQueue.getResultStatusFromRuntime`, and the webview's
    `deriveStatusFromRuntime` in `useUndoRedoKeyHandler.ts`, which has drifted (no
    `skipped` branch); filed `dev/bugs/implemented/undo-redo-shows-skipped-step-as-completed.md`.
    `restoreFromWorkingFile` and `adoptDiskRuntime` also share a verbatim
    `stateMachine.restore(...)` block.
    Landed: shared the completed-runtime status projection across core and webview, fixed skipped undo/redo status, and extracted the runtime state-machine restore helper.
  - Dispatched-prompt echo matching in all six `classifyUserEvent` overrides
    (`*LogParser.ts`): three variants (100-char prefix + `includes` for Codex, Copilot,
    OpenCode; 100-char prefix + equality for Claude, Qwen; full text + `includes` for
    Antigravity).
    Landed: centralized the three dispatched-prompt echo match modes in BaseLogParser and added characterization tests.
  - `SecretCommands.checkSecretsCommand`/`trustSecretGrantsCommand`: verbatim
    workspace-root + parse + validation-error block.
    Landed: shared secret workflow loading and added exact-output characterization tests.
  - Draft revision preconditions: read descriptor + draft, then assert both revisions,
    in `RunLifecycleService.setStartPositionAtDraft`, `executeDraftAtAddress` and
    `WorkflowOrchestrator.prepareDefinitionMutation` (draft branch).
    Landed: shared the sequential draft revision check across all three call sites and covered stale revisions.

- **2026-11-14, pass 16**: reviewed pass 15's four refactors. `stepStatusForCompletedRuntime`
  is the core ladder verbatim; the webview gained the `skipped` branch, which was the
  filed bug. The inline restore copy used the local `executionState` where
  `getResultStatusFromRuntime` reads `stateMachine.status`, but the state machine is
  restored from that same value first. `isDispatchedPromptEcho` keeps each parser's
  prefix/equality/full mode. `loadSecretCommandWorkflow` is verbatim. In
  `readDraftAtRevisions`, the orchestrator's dropped `?? 1` is already applied inside
  `assertDefinitionRevision`, and the sequential order was the intended change. Nothing
  to fix.

  Hunted `src/completions/`, `src/platform/`, `src/utils/`, `src/config/` and the
  extension entry point (repeated 7-line window scan plus a command-ID literal scan).
  Queued two steps:
  - Reference match extraction: `WorkspaceFileEditor.findWorkspaceReferenceMatches`
    is a near-verbatim copy of `PromptReferenceScanner.findContextReferenceMatches`
    (minus git refs, with a bare `"symbol"` literal), and `PromptLinkProvider`'s four
    finders re-derive the same capture groups from `createReferencePatterns()`.
    Landed: both the workspace viewer and prompt links consume `findContextReferenceMatches`, preserving viewer git omission and quoted-first link ordering.
  - Command IDs: `ctrlyoke.openPanel` (already in `VSCODE_COMMANDS`, still literal at
    seven sites), `showOutputPanel`, `openGitChange`, `openFileWithSelection` and
    `confirmExternalFileTrust` are spelled out at both registration and call/URI sites.
    Landed: Routed these command IDs through `VSCODE_COMMANDS` and added package command-ID and uniqueness coverage.

- **2026-11-14, pass 17**: reviewed pass 16's two refactors. Quoted-first ordering is
  kept for file and directory links. The scanner's directory-inside-file filter now
  ignores whether the file link resolved, but a file ref that fails `resolveReferencePath`
  fails for its own directory prefix too. Fixed directly: `ctrlyoke.regenerateServerToken`
  was still literal at its registration, though `VSCODE_COMMANDS.REGENERATE_SERVER_TOKEN`
  already existed. Also dropped a redundant GIT check in `findWorkspaceReferenceMatches`.
  `npm test` baseline in this worktree (`core.autocrlf=true`, Windows): the same 8
  extension tests fail before and after (CRLF content asserts, symlink `EPERM`,
  PowerShell `0xC000013A`, `node -e` quoting in worktree setup, CLI interrupted run).
  None are related to the refactors.

  Hunted `src/server/`, `src/scm/`, `src/git/`, `src/ui/` and the dashboard components
  with the repeated 8-line window scan. Queued two steps:
  - Git ref diff paging: `HostedWorkspaceViewerService.getGitRefDiffPage` and
    `getWorktreeDiffPage` repeat the offset check, the `diffId` snapshot resume, and
    the visible-file filter plus frozen snapshot build.
    Landed: Added `pageGitRefDiffSnapshot` and worktree validation coverage.
  - Worktree action results: three `DashboardMessageRouter` handlers
    (`WORKTREE_MANAGEMENT_ACTION`, `SYNC_NAMED_WORKTREE`,
    `UPDATE_NAMED_WORKTREE_FROM_SOURCE`) repeat the
    `WORKTREE_MANAGEMENT_ACTION_RESULT` emit block, and two repeat the
    fast-forward/merge-commit success predicate.
    Landed: Shared the typed action-result emitter and merge-success predicate, with exact-payload coverage.

- **2026-11-14, pass 18**: reviewed pass 17's two refactors. `pageGitRefDiffSnapshot`
  keeps the order of both copies (offset check, repo resolve, `diffId` resume, then page
  size before the load). The `"commitInfo" in resolution` spread keeps the ref diff's
  always-present `commitInfo` key and the worktree diff's missing one.
  `emitWorktreeActionResult` and `isWorktreeMergeSuccess` match the copies verbatim.
  Nothing to fix.

  Hunted `src/core/` (the harness layer, shared usage stores and orchestration) and the
  dashboard with the repeated 7-line window scan. Queued two steps:
  - Usage store atomic writes: `LifetimeUsageStore.writeAtomic`,
    `ObservedHarnessUsageStore.writeAtomic` and `HarnessUsageService`'s provider-snapshot
    write each hand-roll a `${file}.${pid}.${ms}.tmp` write and rename instead of using
    `writeFileAtomic`. The temp name can collide within one millisecond. Their three
    `.corrupt-<ms>.json` quarantine renames are copies too.
    Landed: Shared atomic writes and corrupt-file quarantine through `AtomicFileUtils`, with timestamp and injected-clock coverage.
  - Ask-user-question object option: the label/description/preview record parse is
    verbatim in the Claude, Codex, Copilot and Antigravity builders. This is the
    "one object-option parser" piece of the Deferred ask-user-question entry.
    Landed: Shared the record parser across four builders; exact option-shape tests added.

- **2026-11-14, pass 19**: reviewed pass 18's two refactors. `writeFileAtomic` chmods
  the temp file before writing, as the provider-snapshot copy did, and its random temp
  name fixes the millisecond collision. The service still chmods the published file.
  `quarantineCorruptFile` keeps the injected clock for the provider file and `Date.now()`
  for the two stores. `parseAskUserQuestionOptionRecord` is the verbatim
  `(raw ?? {})` body; the Antigravity call keeps its `isRecord` gate outside. Nothing
  to fix.

  Hunted the dashboard hooks, store, messaging and utils, the CLI, `src/scripts/` and
  `src/templates/` (repeated 6-line window scan), then the dashboard components. Queued
  four steps:
  - Undo artifact lookup: `useOutputMinimapModel` and `useOutputUndoActions` re-inline
    `outputRows.getConcurrentGroupForStep` and the private `getStepOutputArtifacts`
    (snapshot + undo record per target), and spell out the `queue-<n>`/`finalStep-<n>`
    undo-record key that `buildUndoRecordKey` and `workflowStore.getUndoRecordKey` also
    build. The minimap's `groupForLabels` branches are dead (always `undefined` after
    the concurrent-group early return).
    Landed: Shared artifact lookup and undo-record key formatting across output hooks and store.
  - Step list context-menu wiring: `WorkflowStepsPanel` and `StepChipRail` hand-wire
    the same read-only flags, `useStepContextMenu`, `usePasteToEndContextMenu`,
    `useFinalStepContextMenu` and final-step handlers. The rail's copy drifted: no
    `pendingRewind` and no final-step `status`/`phase`. Filed
    `dev/bugs/backlog/step-chip-rail-context-menus-miss-rewind-and-final-step-state.md`.
    Landed: Added shared `useStepListContextMenus` wiring, including pending-rewind and running final-step state.
  - `isScriptWorkflowStep`: copies of the core `isScriptStep` guard in
    `utils/workflowStepSerialization.ts` (about 20 webview call sites) and privately in
    `src/types/CompatibilityAnalyzer.ts`. Pass 2 missed these.
    Landed: All webview and compatibility-analysis call sites now use the core `isScriptStep` guard.
  - CLI truncation detail: `CliTerminalFormatter.ts` builds the
    "N more lines, M more characters" join three times.
    Landed: Shared the omitted-line and omitted-character detail formatter across all three paths.

## Deferred

Entries marked **Decided** have an agreed fix that hasn't landed yet. The others are
still deferred.

- Ask-user-question parsing in all six providers (`antigravity/AntigravityToolEventBuilder.ts`
  `parseQuestions`/`parseOptions`, `qwen/QwenLogParser.ts` `parseAskUserQuestionEntries`,
  `copilot/CopilotToolBuilder.ts` `parseQuestionEntries`/`parseChoice(s)`,
  `claude/ClaudeToolBuilder.ts`, `codex/CodexToolBuilder.ts`
  `parseRequestUserInputQuestions`, `opencode/OpenCodeEventMapper.ts`
  `parseOpenCodeQuestions`) — same output shape, but each harness has its own field
  aliases, string-option formats and preview heuristics; a shared parser needs a design
  for per-harness alias tables rather than a mechanical merge.
  _2026-11-09:_
  - **Plan.** The core is shareable: a question-list normalizer that takes per-harness
    alias keys and JSON-string handling, one object-option parser, and one answer
    matcher (Copilot and Qwen currently have copies). The plain-string option formats
    (Copilot, Antigravity) and the description splitters (Qwen, OpenCode) stay
    per-harness. That saves about 120 lines.
  - **Before merging.** Add a characterization test per harness for every alias key.
  - **Already shared.** The object-option parser is now shared too:
    `parseAskUserQuestionOptionRecord` serves Claude, Codex, Copilot, and Antigravity.
    Qwen and OpenCode share the description splitter,
    `splitDescriptionPreview` (`shared/AskUserQuestionPreview.ts`).
- Run-history/project-state bootstrap in `src/cli.ts` (`runCommand`),
  `src/mcp-server.ts` (`initializeMcpStorage`), `src/extension.ts` and
  `src/cli/CliWorkspaceBootstrap.ts`: drifted. MCP reads the location from
  `CTRLYOKE_RUN_HISTORY_LOCATION` instead of settings, and `CliWorkspaceBootstrap` never
  logs the state-home warning.
  _2026-11-09:_
  - **The env handoff is intentional.** It predates settings loading in the MCP
    process, and still carries the parent's frozen value.
  - **The bug.** No fallback to settings when the variable is absent (skill mode,
    standalone registration); see
    `dev/bugs/implemented/mcp-skill-mode-ignores-workspace-run-history-location.md`
    (fixed).
  - **The missing warning is harmless.** It only fires when `CTRLYOKE_HOME` is inside
    the repo, and `ctrlyoke run` already logs it. Fold it in only if a shared
    bootstrap helper gets written.
- Internal `CTRLYOKE_*` env-var names (`CTRLYOKE_PROMPT_INDEX`, `CTRLYOKE_EXECUTION_ROOT`,
  `CTRLYOKE_WORKSPACE`, ...) written by `CliExecutionRunner.ts`, `CliMcpConfigGenerator.ts`,
  `CommitMessageGenerator.ts`, `HarnessAdapterUtils.ts` and read in `mcp-server.ts` as raw
  names; `CTRLYOKE_ENV_VARS` has only three keys.
  _2026-11-09: classified about 55 names. Every writer's spelling matches its readers,
  so this is hygiene only._
  - **User contract.** `HOME`, `WORKING_FILE`, `VAR_<KEY>`, the hook env in
    `docs/workflows/hooks.md`, `SERVER_TOKEN`, `LICENSE_KEY*`, `PARTICIPANT_LABEL`,
    and the MCP table in `docs/cli/ctrlyoke-mcp.md`.
  - **Internal plumbing.** `RUN_ID`, `NOTIFY_*`, `HOOK_CONTEXT_FILE`, `WORKFLOW_ID`,
    `PARALLEL_GROUP_ID`, `MCP_CLI_MODE`, and the per-harness `*_STATUSLINE_*` /
    `OPENCODE_*` / `QWEN_HOOK_SCRIPT` names.
  - **Dev/test only.** `DEV_*`, `HEAP_SNAPSHOT_MB`, `TEST_*`, and similar.
  - **Proposed layout.** Extend `CTRLYOKE_ENV_VARS` with the contract names; add
    `CTRLYOKE_INTERNAL_ENV_VARS`, kept in the per-harness protocol-constant files where
    those exist. Leave dev names as local literals. For the standalone `src/scripts/`
    literals, add a test asserting they match the constants. About 25 files; do it
    later.

- Hosted harness snapshot publish in `CtrlYokeHostedServer` vs
  `src/ui/DashboardSettingsSync.ts` (delta vs full map, missing-registry guard).
  _2026-11-09: no bug; the webview store merges both forms. Left over from the
  dashboard-message cleanup, which shared the registry messages only._
- Optional hosted-server hardening: a `Referrer-Policy: no-referrer` header, so the
  `?token=` in a page URL can't leak through a referrer. Left over from the
  access-token cleanup.

- Git invoked outside `execGit`: `GitCommitter.ts` (own spawn, no timeout),
  `CommitMessageGenerator`'s raw `execFileAsync` with its own 100 MB buffer, three
  repo-toplevel lookups.
  _2026-11-09:_
  - **Correction.** The hosted viewer's commit already goes through `execGit` with
    `GIT_NO_TIMEOUT` (since 579d0ffa1). Its other calls use a private
    `promisify(execFile)` with 10 s / 1 MiB.
  - **Timeout-less reads.** `WorkspaceSnapshotService` reads also bypass `execGit`
    with no timeout; their 512 KB content cap fits the 1 MiB default buffer.
  - **`commitAll` fixed.** Its commit had the 5-minute mutation timeout, so a slower
    pre-commit hook blocked managed-worktree landing. It now uses `GIT_NO_TIMEOUT`.
    `stdin: "ignore"` isn't needed: git gives commit hooks an empty stdin, and
    `execFile` can't set `stdio` anyway.
  - **Same limit on the landing merge.** `mergeNoFastForward` (the `merge: true`
    fallback) still uses the 5-minute timeout, and `git merge` runs the
    `pre-merge-commit` and `commit-msg` hooks.
  - **Toplevel lookups.** The three differ only in normalization and null-vs-throw.
    `RunChangesPlacer` and `GitCommitter` can become `repoToplevel` plus a throw.
  - **Proposed policy.** Hook-running commands (commit, merge, push, pull, checkout):
    `GIT_NO_TIMEOUT`. Queries: 10 s. Whole-repo reads: 5 min. Large diffs: stream to
    the cap instead of a 100 MB buffer.
- Cancelled hosted-viewer page requests keep running on the server. The three git
  fetchers in `src/ui/webview-react/utils/hostedApi.ts` (`workspaceCommitLog`,
  `workspaceFileHistory`, `workspaceGitRefDiffPage`) take no cancel signal, so the
  paged hooks' default fetchers drop theirs (`_signal`). _2026-11-09: deferred; no
  user-visible bug._
  - **A browser-only fix is pointless.** Passing the signal to `hostedFetch` (as
    `workspaceTree` already does) only frees browser connections. No hosted viewer
    route notices a client disconnect, including the directory listing, so the
    server's git work runs to completion either way.
  - **Pages cost real work.** Each commit-history page runs its own git command
    (`getRecentCommits` in `materializeCommitLogPage`).
  - **The real fix spans four layers:** an `AbortController` per route in
    `CtrlYokeHostedServer.ts`, aborted when the response closes early; the signal
    passed through the `HostedWorkspaceViewerService` page methods and their helpers;
    a `signal` option on `execGit` (`src/utils/GitUtils.ts`) that reports a
    cancelled call as aborted, not failed or timed out; then the browser half.
  - **Size.** About 100–150 lines plus tests. Medium risk, because `execGit` is
    shared by everything.
  - **Value.** Low: each page is one bounded git command (10 s timeout), and the
    waste only happens during fast scrolling.

## Ruled out

- `isRecord` in `src/core/harness/copilot/CopilotQuotaClient.ts` — deliberately accepts
  arrays (it only probes RPC error objects for `.code`); different meaning from the shared
  plain-object guard.
- `isScriptStep` in `src/completions/WorkflowFileCompletionCore.ts` — checks raw parsed
  YAML/JSON nodes, not typed workflow steps; keep it separate from the core type guard.
- `isPlainObject` in `src/core/harness/opencode/OpenCodeInlineConfig.ts` and
  `src/ui/webview-react/utils/structuralSharing.ts` — also check the prototype
  (`Object.prototype` or `null`), which the generic guard does not; those callers need it.
- `scripts/*.mjs` copies of `isPlainObject`, `escapeRegExp`, `sleep`, `formatDuration` —
  standalone build scripts that must not import from `src/`.
- `QwenNotificationMonitor` building its node command without quotes while Copilot inlines
  quoted bash/PowerShell commands — intentional: each harness's hook runner parses the
  command differently (comments in both files explain why).
- `isRecord` in `src/core/harness/antigravity/AntigravityStreamJsonUsage.ts` and
  `src/license/LicenseService.ts` — their local `JsonRecord` aliases carry readonly or
  required fields; replacing them with `Record<string, unknown>` would widen/change the
  type guard contract.
- `instanceof Error` message handling outside the exact shared pattern — stack-preserving
  branches, literal fallbacks, error normalization and type checks have different output
  or purpose. Exact matches in `scripts/recover-runs-from-search-index.mjs` and test files
  were left outside this source refactor's scope; `src/utils/ErrorUtils.ts` retains the
  shared helper's own implementation.
- `export { isRecord }` in `src/utils/ctrlyokeToolViews/shared.ts` — kept on purpose:
  that file is the tool-views module's shared barrel and ten sibling models import
  `isRecord` alongside `tryParseJson` from it.
- `normalizePath` in `src/ui/webview-react/utils/promptUndo.ts`,
  `src/core/orchestration/HistorySearchFilters.ts` and `src/utils/CliEventNormalizer.ts`
  — each normalizes differently (lower-casing, trailing-slash trimming, optional input);
  same name, different meaning from the paged hooks' `./`-stripping copy.
- Inline `new Promise((resolve) => setTimeout(resolve, ms))` sleeps (about 15 sites across
  core, harness and utils) — one-line idiom; a shared helper would save nothing.
- `extractSessionIdFromStdout` in the six `*HarnessAdapter.ts` files — each is a few lines
  matching that harness's own event shape and parser; similarity is coincidental.
- `basename` helpers in `src/ui/webview-react/navigation/navTitle.ts`,
  `src/ui/webview-react/utils/stepOverrideChips.ts`, `src/utils/McpSkillCommandRecognizer.ts`
  and `src/utils/StatuslineFormat.ts` — they differ on separators and trailing slashes,
  and each matches its input (route paths vs Windows-or-POSIX paths).
- `confirmDestructive` in `src/cli/HistoryTrashCommands.ts` — throws without `--yes`
  instead of declining, so it is not a copy of `confirmMutation`.
- `parseOtherWorkflowSelector` in `src/mcp-server.ts` vs `GlobalWorkflowStatusService.getStatus`
  — the MCP pre-check produces the MCP tool's own error wording (part of the tool's
  contract); the service's wording is customized for the CLI.
- Antigravity's statusline sidecar not calling `stop()` in its provider — not a leak:
  `CliIntegration` stops every execution sidecar it starts.
- Bundled template loading in `src/server/HostedErrorPageTemplate.ts`,
  `HostedServiceWorkerScript.ts`, `HostedStandaloneShimScript.ts` and
  `HostedThemeDefaults.ts` — the shared part is a two-line candidate-path find; caching
  (the shim stays uncached on purpose for dev rebuilds), placeholder encoding (raw vs
  JSON) and candidate order differ by design.
- `WorkspaceListingSnapshotCache` and `WorkspaceSearchSessionStore` vs the viewer's
  snapshot maps — the listing cache adds a byte cap, a disposed flag and frozen copies;
  the search store uses a strict `>` idle boundary with its own dispose. Only the three
  identical viewer-service copies were queued in pass 4.
- `MAX_OUTPUT_SNAPSHOT_BYTES = MAX_PASTED_IMAGE_BYTES` and
  `OUTPUT_SNAPSHOT_SAVE_TIMEOUT_MS = PASTED_IMAGE_SAVE_TIMEOUT_MS` in
  `src/types/DashboardConstants.ts` — knip calls them duplicate exports, but they name
  two different limits that happen to share a value; both names have real callers.
- `src/ui/webview-react/**/index.ts` barrels — listed under `ignore` in `knip.json` on
  purpose; an unused barrel re-export is not dead code by itself.
- `src/license/CheckoutConstants.ts` and `src/license/StripeConstants.ts` — listed in `knip.json` because
  they are imported by `landing/` and `netlify/`, outside knip's project.
- JSON read-with-fallback helpers (`ExecutionRootLeaseManager`/`ExecutionRootScope`
  `readJson`, `RunDefinitionAnchor`/`HarnessFileManager` `readJsonIfPresent`,
  `McpRegistryFileManager`/`McpDiscoveryUtils` `readJsonFile`, `LspDiscoveryUtils.readJson`,
  `FileSystemUtils.readJsonFile`) — each deliberately maps missing/unreadable/malformed
  differently (throw vs null vs warn, JSONC vs JSON); a shared helper would need a flag
  per difference. (The two identical `ExecutionRootScope`/`ExecutionRootLeaseManager`
  copies could still be merged in a later pass.)
- `src/ui/webview-react/store/editorStore.ts` `queue:${index}` draft keys — the
  dashboard's own key over a different target shape, not the output-target key.
- Hosted-server body `repo` reads not trimmed while query `repo` is — clients send ids
  verbatim; the one-line body idiom is left inline.
- One generic `usePagedListing` hook for
  `src/ui/webview-react/hooks/usePaged{CommitHistory,FileHistory,GitRefDiff,WorkspaceDirectory}.ts`.
  The hooks share a skeleton but use three different paging models:
  - CommitHistory and GitRefDiff fetch any page by offset, several at once.
  - FileHistory is cursor-based and append-only, one request at a time, with
    continuation fetches.
  - WorkspaceDirectory adds sort settings and recovers the on-screen row after a
    reload.

  A single hook would need a hook point for each difference, at medium-high risk.
  Shared leaf helpers in `utils/pagedListing.ts` are the right level. The missing
  expiry recovery was a bug, now fixed
  (`dev/bugs/implemented/paged-git-hooks-never-recover-from-expired-listing.md`);
  the three git hooks share `isExpiredListingError` and `rangePageOffsets` from
  there. (2026-11-09)

- A shared base class for the three trust stores in `src/config/`
  (`SecretGrantsTrustStore`, `ExternalRootsTrustStore`, `WorkspaceSettingsTrustStore`).
  The remaining differences are deliberate: who normalizes paths, the mtime cache,
  listeners, and copy-before-mutate exist only where needed. None is a bug: every
  caller normalizes paths first, and the cached store copies before mutating. A
  composed helper would save about 10 lines; the shared file I/O already landed in
  pass 6. (2026-11-09)

- `flattenSteps` (`WorkflowFileCompletionCore.ts`) vs `flatStepCount`
  (`WorkflowPromptDiagnostics.ts`). They disagree only when a `steps` entry is not an
  object, and the schema diagnostic already rejects that document. Step numbers in
  an invalid file don't need to agree.
- `CliTerminalFormatter.targetKey`'s `queueTargetKey` fallback. Every producer of
  `CliOutputTarget` sets `key` through `outputTargetKey`, so the fallback only covers
  the target-less default.
- Same-named private helpers that differ in meaning:
  - `pathExists`: `access`, `lstat` and `stat` each treat symlinks and permissions
    differently.
  - `toPortablePath`: `path.sep` split vs backslash replace, which differ on POSIX.
  - `countLines`: empty-text and trailing-newline rules differ.
  - `escapeHtml`: text-only vs attribute-safe.
  - `parseVersion`: the Codex quota probe accepts a `v` prefix, unlike `HarnessVersion`.
  - `safeErrorCode` in the usage collectors.
- `formatUnknownError` in `src/ui/webview-react/scripts/bootstrapScript.ts` and
  `moduleLoaderScript.ts`: standalone inline bootstrap scripts that must load before
  any module.
- `FileSecretStore`'s directory creation: it sets the mode only on mkdir and never
  chmods an existing directory, unlike `ensurePrivateDirectory`.
- `sanitizeQwenProjectPath`'s win32 lowercase: it mirrors Qwen's own `sanitizeCwd`
  naming, not ctrlyoke's comparison rule.
- Inline `` `${n} noun${n === 1 ? "" : "s"}` `` expressions (about 40 sites across CLI,
  core and the dashboard): a one-line idiom, like the inline sleeps. Only the named
  private copies were queued. `ClearHistoryModal.tsx`'s `plural` (uses `toLocaleString`
  and irregular forms) and `speechText.ts`'s `plural` (irregular forms) differ.
- Other truncate helpers: `utils/string.ts` `truncate`/`truncateSnippet`,
  `utils/uxSnapshot.ts` `truncate` and `TextUtils.truncateText` each differ in where
  they cut, whether they trim and which ellipsis they use, and callers rely on those.
- `isObject` in `OpenCodeLogParser.ts`: accepts arrays on purpose, unlike `isRecord`.
- Async realpath sites that differ from the shared fallbacks: `gitWritableAdminDirs`
  keeps Git's un-normalized path, `UndoRedoCoordinator` throws, and
  `WorkspacePathContainment`/`WorkspaceSnapshotService` walk ancestors or keep both
  forms.
- `addUsage` (`ObservedHarnessUsageStore.ts`) vs `addHarnessContribution`
  (`LifetimeUsageStore.ts`): they persist different shapes on subtraction
  (cost sources and partial flags) and only one counts attempts. Merging would change
  persisted usage files.
- `getAtPath`/`setAtPath` in `WorkspaceSensitiveSettings.ts` vs
  `HarnessSettingsJsonStore.ts`: copy-on-write that stops at a missing parent, vs
  own-property lookups that create missing parents.
- `formatAge` in `CliStatusCommand.ts` (`42s`/`5m`/`3h`) vs `HistoryTrashCommands.ts`
  (`just now`/`3h ago`/`2d ago`): different outputs for different listings.
- `pathsOverlap` in `ExecutionRootCoordination.ts` (glob claim patterns) vs
  `WorktreeManager.ts` (filesystem containment): same name, different meaning.
- `trustExternalRootsCommand` in `src/cli.ts`: a settings-loading wrapper around the
  shared `cli/ExternalRootsTrustCommands.ts` function, not a copy.
- `formatStructuredPatch` in `ui/webview-react/utils/promptUndo.ts` vs
  `src/utils/CliEventDiff.ts`: different headers (`a/`/`b/` prefixes), a reverse mode
  and a trailing newline; each output feeds a different consumer.
- `compareVersions` in `CtrlyokeInstallations.ts` (raw strings, prerelease stripped,
  any length) vs `HarnessVersion.ts` (parsed major/minor/patch): different inputs.
- `normalizeAbsolutePath` in `platform/NodeFileWatcher.ts` and
  `VsCodeFileWatcher.ts`: a one-line `path.normalize(path.resolve())` idiom.
- `EXTENSION_LANGUAGE_MAP`/`LANGUAGE_ALIAS_MAP` in
  `ui/webview-react/utils/syntaxHighlighting.tsx` vs the Monaco `LANGUAGE_MAP`: they map
  to refractor grammar names (`markup`, `bash`, `tsx`), a different vocabulary from the
  Monaco-style IDs the viewer and diff list carry.
- `ShellCatalog.findShellChoice` vs `resolveShellKind`: picker lookup against the
  choice catalog and aliases, not the kind ladder. Its doc comment explains why an
  unknown shell must stay `undefined`.
- `BASELINE_SCHEMA_VERSIONS` (`FormatMigrations.ts`) vs `CURRENT_SCHEMA_VERSIONS`
  (`PersistedSchemaGuard.ts`): same keys, different meaning (first-release format vs
  what this build writes); several values already differ.
- `ExternalRootsTrustStore`/`SecretGrantsTrustStore` paired `approved`/`pending` filters
  and `SecretKey.ts`'s two key builders: inverse pairs of two- or three-line bodies,
  not copies.
- `ContextMenuReferenceCommands.addSelectionToPromptEditor`/`addSymbolToPromptEditor`
  shared resolve-path-or-warn prelude, and `extension.ts`'s two
  `awaitPanelReady().then(promptPendingExternalRoots)` blocks: about six lines each,
  within one file; a helper would save little.
- `FILE_PATH_SOURCE` (`ui/webview-react/components/output/MarkdownText.tsx`) vs
  `CLI_FILE_PATH_SOURCE` (`ui/webview-react/utils/cliCommandFileLinks.ts`): the CLI copy
  adds an `@` prefix, a POSIX-absolute branch, lookbehind boundaries and a leading-dot
  segment. Its doc comment says sharing it would change prose auto-linking.
- The snapshot-resume checks for listings, file history and commit log in
  `HostedWorkspaceViewerService.ts`: each validates a different id, compares different
  context fields and has its own mismatch message. A generic helper would need about as
  many parameters as the copies have lines. (The two git-ref diff copies are queued in
  pass 17.)
- `EXIT_IDLE_TERMINALS` result emit in `DashboardMessageRouter.ts`: unlike the worktree
  action handlers, it falls back to a `USER_FEEDBACK` toast when there's no `requestId`,
  and it sends worktree state without a refresh.
- `ProjectStateRegistry.ts` metadata write: hand-rolled temp write and rename, but it
  re-checks root containment and symlinks between the write and the rename, which
  `writeFileAtomic` can't do. `historySearchRebuildWorker.writeDocumentsShardAtomically`
  streams to an already unique temp path. `ExecutionRootCoordinationStore`'s
  `.corrupt-<ms>` rename has no `.json` suffix and different semantics.
- `responseIsUsable` in `hooks/usePaged{CommitHistory,FileHistory,GitRefDiff,WorkspaceDirectory}.ts`:
  the shared offset/pageSize checks are only four lines; every other clause validates a
  different response shape (listing id field, total vs cursor, branch fields). Covered by
  the generic `usePagedListing` ruling above.
- `runsHistoryCommand`/`stepsHistoryCommand` in `src/cli/HistoryInspectionCommands.ts`:
  share only the `bootstrapCliWorkspace` dependency-injection opener, then resolve
  different things (lineage vs one run through `resolveHistoryRun`).
- Qwen `parseQwenOptions` and OpenCode `parseOpenCodeOptions`: not copies of the
  shared object-option parse, because they derive description and preview through
  `splitDescriptionPreview`.
