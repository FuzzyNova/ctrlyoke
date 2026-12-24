---
applyTo: "src/extension.ts, src/mcp-server.ts"
---

<purpose>
These two files are process entry points, not general-purpose dumping grounds.

- `src/extension.ts` wires the VS Code-side control plane at activation time.
- `src/mcp-server.ts` is a separate stdio binary used by AI harnesses and commit-message generation; it must stay usable without `vscode`.

Keep them focused on startup/shutdown wiring, cross-subsystem handoff, and process-boundary contracts. Push feature logic into the owning subsystem instead of growing either entry point.
</purpose>

<extensionActivation>
`activate()` has a meaningful order. Preserve these dependencies when editing startup:

1. Configure `configService` backends **before** `initializeVsCodeLogging(context, …)` so startup logging sees the real file-backed settings.
2. Kick off `initializeModelRegistry()` early, but do not block activation on it.
3. Workspace bootstrap happens before orchestrator creation:
   - initialized workspace: fire-and-forget `WorkspaceInitializer.initializeIfNeeded()` and `TempFileManager.cleanupOrphanedFiles()`
   - uninitialized workspace: capture `pendingInitWorkspaceRoot` only
4. Create/register `CtrlYokeWebviewProvider` **before** PTY/orchestrator setup.
5. Initialize `PtyProcessManager` with the panel postMessage first, then create `WorkflowOrchestrator`.
6. With no folder open, call `workflowOrchestrator.setWorkspaceFolderRequired()`; otherwise, if workspace init is pending, `setWorkspaceInitPending(...)`. Either goes **before** `initialize()`.
7. After both objects exist, wire cross-references:
   - `webviewProvider.setWorkflowOrchestrator(...)`
   - `webviewProvider.setHub(...)`
   - `setPtyPostMessage(hub.postMessage)` to upgrade PTY fan-out from panel-only to all dashboard clients
8. Register `NotificationManager` as a hub client and share the orchestrator's `OutputHistoryManager` with the webview provider.
9. Call `workflowOrchestrator.initialize()` fire-and-forget. The webview is allowed to resolve before harness detection finishes.
10. Only after core wiring: theme listener, completion/link providers, `initializeCompletionHelpers(context)`, then command registration.

Activation reads the window's root once (`windowWorkspaceRoot`) and uses it for config backend setup, initialization, workflow discovery, and several commands. If multi-root behavior changes, update those paths together.
</extensionActivation>

<extensionPatterns>
Important `extension.ts` conventions:

- `workflowOrchestrator`, `webviewProvider`, `hostedServer`, and `notificationManager` are intentionally module-scoped so registered commands can close over them. Do not move them into a separate service locator.
- **`package.json` declares the `ctrlyoke` view container twice on purpose, `secondarySidebar` before `activitybar`.** Editors register locations in declaration order and ignore a repeated ID, so the first one the editor accepts wins: VS Code uses the secondary side bar, and Cursor (Grok Build), which rejects that location for extensions, uses the activity bar. Reordering them moves the panel for every VS Code user. `scripts/view-container-locations.test.mjs` guards the order.
- Everything VS Code should auto-dispose belongs in `context.subscriptions`. The notable exceptions are:
  - `hostedServer`, disposed manually by `disableServer` and `deactivate()`
  - `notificationManager`, owned through `DashboardBroadcastHub.addClient(...)`
- **ctrlyoke registers no `vscode.lm` tools, and should not.** Four LM tools (queue status, append queue, capabilities, read output) existed to serve the removed Copilot Chat harness and were deleted along with their shared `QueueOperations` module. `vscode.lm.registerTool` publishes to VS Code chat participants — a surface ctrlyoke no longer drives — while `mcp-server.ts` already exposes the same capabilities to every harness ctrlyoke _does_ support, including Copilot CLI. Re-adding an LM twin would recreate a second tool contract that has no consumer and must be kept in sync by hand.
- `registerCommands(context)` is the single production command-wiring point. Keep it orchestration-only:
  - context-menu commands save dirty files before delegating
  - the hosted server auto-start check runs **after** command registration
  - dev commands are last and stay behind `IS_DEV_MODE`
- Shared command IDs, context keys, queue positions, execution states, and message types belong in `src/types/DashboardConstants.ts`, not as new literals here.
- `ScmCommitCommand` is instantiated once inside `registerCommands()` and owns SCM-specific UX; `extension.ts` should only register/delegate to it.
  </extensionPatterns>

<deactivation>
`deactivate()` is intentionally small:

1. ask `PtyProcessManager` to gracefully stop AI CLI sessions first
2. dispose the hosted server and clear the module-scoped reference
3. dispose the orchestrator
4. `Log.dispose()`, last, in a `finally`

Do not duplicate cleanup already handled by `context.subscriptions`; PTY hard-kill fallback and other disposables run there. **VS Code does not wait for an async `deactivate()` before disposing `context.subscriptions`**: it calls `deactivate()`, disposes the subscriptions as soon as the call returns its promise (i.e. at the first `await`), and only then awaits it. Everything after `deactivate()`'s first `await` therefore runs with the subscriptions already gone, and so does every subscription's own `dispose()` that runs later in the list. That is why the `Log` output channel is deliberately kept out of `context.subscriptions` and closed by `deactivate()` itself. Writing to a closed channel throws `Channel has been closed`, which used to abort `workflowOrchestrator.dispose()` partway through and skip `disposeTelemetry()`. Anything else a late shutdown step depends on needs the same treatment.
</deactivation>

<mcpServer>
`mcp-server.ts` is a standalone CJS/stdin-stdout process. Treat it as an external contract.

- Never import `vscode` or extension-only helpers here. `src/utils/WorkflowPaths.ts` and `src/core/orchestration/WorkflowLineageRepository.ts` are safe to import (both are Node-only); anything they in turn import must stay that way — do not let `Log` (which imports `vscode`) leak into this dependency chain, use `console.warn`/`console.error` instead, matching `FileLockUtils`'s convention.
- Use file logging only (`CTRLYOKE_DIAGNOSTIC_LOGS=true` or `NODE_ENV=development`). Do not write operational logs to stdout/stderr because stdout is the MCP transport and many TUIs capture stderr.
- This is ctrlyoke's **only** agent-facing tool surface. There is no VS Code Language Model twin to keep in sync — see the `extension.ts` note above.
- **This server is blanket auto-approved and must stay scoped to the addressed run.** Harnesses grant it standing without a prompt (e.g. `ClaudeHarnessAdapter` passes `--allowed-tools mcp__ctrlyoke`) because unattended workflows cannot stop at a tool-approval dialog. It therefore bypasses `autoApprove` config and the tool-permission mappers that gate every _user-defined_ MCP server. Two consequences bind any new tool here:
  1. **No lifecycle control.** No tool may start, cancel, pause, or resume a run. An auto-approved start is an unbounded billable-spawn primitive reachable by prompt injection; an auto-approved cancel is a DoS primitive against sibling runs. Stopping for human approval already has a deterministic, author-opted-in path (pre-condition `stopWorkflow`/`skipPrompt`, `endCondition.onFail`, script-step `onFail`) — use a sentinel file plus an end-condition script when the decision needs model judgment. Sub-workflow composition belongs in `dev/implemented/WORKFLOW_STEP_PLAN.md` (shipped as `type: workflow` steps), not here. External automation belongs to `ctrlyoke run --headless --json`; routing it through MCP would only bypass the harness's own shell-permission prompt. See `dev/rejected/MCP_CONTROL_SURFACE_PLAN.md`.
  2. **No unaddressed cross-workflow reach.** `global_status` is the deliberate exception — a read-only workspace listing so a step can avoid files a sibling run owns and attribute stray build errors. Every other tool answers only for this server's own run. Do not widen that.
- **This server is attached to exactly one workflow run.** `requireRunAddress` reads it from `CTRLYOKE_WORKING_FILE` and refuses a detached caller. Read tools and the four queue mutation tools may select that run or a descendant using `run: { workflowKey, runRef, child }`. Always resolve through `resolveSelectedRun`: it enforces the attached path prefix and `assertGroupMemberMayReadDescendant`'s lane restriction. Mutations reach any joined descendant, inline or file (a file child's change lands in the run's `resolvedWorkflow` copy through `ChildDefinitionTransaction`, never in the source file). Never add a fallback to another workflow or a latest-running run.
- **There is no second, "detached" mode to design for — the CLI is the automation surface.** A server without an attached run is not a supported caller (see `dev/active/AUTOMATION_API_PLAN.md`, and `dev/rejected/MCP_CONTROL_SURFACE_PLAN.md` for why the lifecycle surface was refused), so every workflow tool refuses rather than falling back to an addressable mode. Only `submit_commit_message` runs without one, under its own `CTRLYOKE_COMMIT_OUTPUT` contract, and commit-message generation denies every workflow tool anyway (`CommitMessageGenerator` denies all of `MCP_WORKFLOW_TOOL_NAMES`). Resist re-adding a caller-addressable path: it would resurrect exactly the cross-workflow reach constraint 2 forbids.
- **Tool descriptions are prompts, not documentation.** They are consumed by a model deciding whether to call, so they say what the tool does for the caller and when to reach for it. Keep ctrlyoke's internals out of them: targeting rules, immutability invariants, lock/revision mechanics, and storage layout are things the caller can neither violate nor exploit, so they only spend context. The same test applies to input fields — a field belongs in the schema only when some caller can actually use it. That is what removed `expectedDefinitionRevision`/`expectedDescriptorRevision` from append: an append is additive, not an overwrite, so a caller-supplied revision could only reject work the run should have accepted, and the stale-write guard that matters is the one `RunContinuationService` re-checks under the run-file lock.
- Queue appends are protected twice on purpose:
  - `operationQueue` serializes append requests within this process
  - `withFileLock(...)` protects the working file across processes
  - It serializes them; it does not order them. `invokeTool` awaits `resolveCallingContext` **before** it reaches `queueOperation`, so two concurrently issued calls race to that boundary and may enqueue in either order. That is fine — MCP gives in-flight requests no ordering guarantee — but a test that asserts which of two concurrent appends lands first is asserting a coin flip, and will flake.
- **Every tool here either does what was asked or throws; none may report a write it did not make.** The server is auto-approved and unattended, so its response is the caller's only feedback — a model that is told "success" acts on it. Two consequences: (1) the queue-mutating tools refuse an attached run whose `executionState` is outside `ACTIVE_EXECUTION_STATES` (`assertRunAcceptsMutation`), because MCP has no lifecycle control and so cannot start what it appends to — steps written to a settled run sit in its file forever. `RunContinuationService` deliberately still permits that append: the dashboard and CLI _can_ start the run afterwards, so the guard belongs at this boundary, not in the shared service. A harness TUI outlives its run and stays attached, which is how a caller reaches a settled run at all. (2) A mutation that reproduces the definition already on disk is reported as `changed: false` (only an identical `reorder_steps` request also gets a `note`), since `mutateRunDefinition` legitimately skips the write; `definitionRevision` only advances on a real write, so derive it from that rather than assuming. Prefer refusing over a truthful-but-inert success whenever the caller could not tell the difference.
- **A refusal to the run's own harness must start with `MCP_MUTATION_REFUSAL_PREFIX` (`src/utils/McpMutationRefusal.ts`).** This server cannot write the run's timeline (the executing host is its single writer), so the prefix is the whole channel: `WorkflowExecutor.recordMcpMutationRefusals` finds it in the step's streamed tool results and records an `MCP_MUTATION_REFUSED` event, which becomes the "completed with warnings" notice when it lands in the final step's last pass. Build a new mutation refusal with `buildMcpMutationRefusalMessage`; a plain `Error` text is invisible to the host and the run will report success after being told no.
- Append validation is best-effort against `.ctrlyoke/capabilities.json`; that file is produced by the VS Code-side settings sync and may be absent early in workspace setup.
- `submit_commit_message` writes to `CTRLYOKE_COMMIT_OUTPUT` when present; this is the structured capture path used by commit-message generation.
  </mcpServer>

<relatedFiles>
- `src/ui/CtrlYokeWebviewProvider.ts` — panel shell and outbound UI transport
- `src/core/WorkflowOrchestrator.ts` — main lifecycle owner created by `activate()`
- `src/scm/ScmCommitCommand.ts` — SCM command implementation registered from `extension.ts`
</relatedFiles>
