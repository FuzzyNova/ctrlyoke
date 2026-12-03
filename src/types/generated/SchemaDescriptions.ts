// AUTO-GENERATED from schemas/settings-schema.json and schemas/workflow-schema.json. Do not edit by hand.

export const SCHEMA_DESCRIPTIONS: Readonly<Record<string, string>> = {
  "$schema": "Schema URL used by JSON-aware editors for validation and completion.",
  "_runtime": "Per-prompt runtime execution metadata (optional, added automatically during execution). Not substituted: This structural field or identity value stays as authored.",
  "_runtime.activeParallelGroup": "Durable admission state for the currently executing parallel group",
  "_runtime.additionalArgs": "Additional CLI flags appended to ctrlyoke's standard argument set. ctrlyoke continues to manage model, permissions, workspace dirs, and session flags normally. Tokens are injected before the tool permission args. Applies to all harnesses (copilot-cli, claude-cli, codex-cli, opencode-cli, qwen-cli, antigravity-cli). Flags are harness-specific, so workflow-level additionalArgs apply only to steps that run on the workflow's harness; a step on another harness that omits additionalArgs uses that harness's defaults.additionalArgs setting. On a step, null (None in the step properties) disables additional args even if the workflow or settings define some. Example: \"--effort high --max-turns 10\"",
  "_runtime.agent": "Portable ctrlyoke prompt attachment. Specify ONLY the agent name without file extensions (e.g., 'ctrlyoke-workflow-composer' for file 'ctrlyoke-workflow-composer.agent.md'). ctrlyoke attaches the agent's content to the prompt wrapped in <agentInstructions> tags, so it works the same on every harness. Native harness agent discovery is managed separately in the Agents & Skills settings page and does not determine workflow agent support. On a step, null (None in the step properties) disables the agent inherited from the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "_runtime.childRunRef": "Run reference of the child run, used to locate its output and history.",
  "_runtime.childWorkflowKey": "Lineage key of the child run.",
  "_runtime.cliVarNames": "Names in vars whose value came from the CLI's --var rather than the workflow's author, sorted; empty when there were none. Writing one of them explicitly removes it from the list. Run bookkeeping: an extracted or copied workflow never carries these values.",
  "_runtime.completedAt": "Timestamp when this prompt completed execution (set for all terminal states, not just successful completion)",
  "_runtime.contextWindowSize": "Context window size in tokens, captured from the last completed output",
  "_runtime.contextWindowUsed": "Context window tokens in use, captured from the last completed output",
  "_runtime.currentIndex": "Index of currently executing prompt (0-based)",
  "_runtime.elapsed": "Completed prompt duration in seconds",
  "_runtime.endCondition": "End condition validation to run after this prompt completes. On a step, null (None in the step properties) disables the inherited workflow end condition, even if the workflow defines one. Omitting this field inherits the workflow-level end condition (if any).",
  "_runtime.endCondition.compareSource": "Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "_runtime.endCondition.env": "Environment map consumed by the script process. Secret references are allowed only as ${secret:NAME} values.",
  "_runtime.endCondition.expected": "Value the compare source is compared against. Omit it to pass when the script exits 0 — there is no boolean form, and 'true'/'false' are not accepted as exit-code values. Omitting it while `compareSource` or `operator` states a comparison is allowed but ignores that comparison and still falls back to exit code 0; the dashboard flags this as a warning rather than refusing the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "_runtime.endCondition.ignoreCase": "Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "_runtime.endCondition.maxRetries": "Maximum number of retry attempts. `-1` means unlimited. 0 means no retries by default, or 1-100 for a specific limit. When onPass or onFail is 'retry' and this field is omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "_runtime.endCondition.mcpLiteralEnvKeys": "Internal provenance for MCP supplied literal env values.",
  "_runtime.endCondition.onFail": "What to do when end condition fails. 'retry': re-run the AI prompt (up to maxRetries times); if retryPrompt is omitted, a fallback prompt includes the expected and actual values and script output. When maxRetries is omitted, one retry is allowed. 'continue': advance to the next step even if validation fails. 'stopWorkflow': halt execution at the first failure, even when retryPrompt is set. When onFail is omitted, a retryPrompt with a non-zero maxRetries (on the condition or in defaults.endCondition.maxRetries) retries before stopping; without one the workflow stops. An explicit onFail always wins over retryPrompt. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "_runtime.endCondition.onPass": "What to do when the end condition passes. 'continue': advance to the next step (default). 'retry': re-run the step's prompt while the condition keeps passing, up to maxRetries; exhausting the retries advances to the next step. A failure during the loop is handled by onFail. 'stopWorkflow': halt execution immediately. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "_runtime.endCondition.operator": "How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "_runtime.endCondition.params": "Values for the preset's declared environment parameters.",
  "_runtime.endCondition.passRetryPrompt": "Template for the prompt sent after the end condition passes and onPass is 'retry'. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource); both prefixes are substituted on a pass retry. If omitted, the step's own prompt is re-sent.",
  "_runtime.endCondition.resumeSessionOnRetry": "Whether retries continue in the same session. Default: true (retries resume the existing session for context continuity). Set to false to start a fresh session for each retry.",
  "_runtime.endCondition.retryPrompt": "Template for retry prompt. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource). $preCondition:* works in the step and retry prompts; $endCondition:* is only available in the retry prompt.",
  "_runtime.endCondition.returns": "Removed — renamed to `expected`, and 'true'/'false' are no longer mapped onto exit codes. Omit it entirely to pass on exit code 0.",
  "_runtime.endCondition.script": "Shell command or path to script. Relative paths are checked in this order: execution directory, workspace root, `.ctrlyoke/`, then `~/.ctrlyoke/scripts/`.",
  "_runtime.endCondition.shell": "Pin the shell that runs this script's inline text. Used only when `script` is inline text rather than a path to a script file with a known extension. Free-form executable name or path, e.g. \"pwsh\", \"bash\", \"cmd\". Overrides the `terminal.shellExecutable` setting for this one script; falls back to it, then platform auto-detect, when omitted. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "_runtime.endCondition.timeoutSec": "Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "_runtime.endCondition.use": "Name of the workflow condition preset.",
  "_runtime.errorBehavior": "Internal-error policy for every step phase: pre-conditions, prompts/harnesses, end-conditions, and script steps. Resolves prompt → workflow → the `defaults.errorBehavior` setting. Worktree setup is outside this policy: setup runs before any step is in flight, so a non-succeeded setup blocks the worktree and the next Run is the recovery gesture. Use null to explicitly disable an inherited policy.",
  "_runtime.errorBehavior.maxRetries": "Maximum retry attempts when onError is retry or retryPhase. When omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "_runtime.errorBehavior.onError": "What to do when a step phase cannot run or otherwise encounters an internal error. 'stopWorkflow': fail the step and stop the workflow (default). 'retry': re-run the whole step from its pre-condition, starting a fresh harness session; a harness error while sending an end-condition retry prompt also restarts the whole step. 'retryPhase': re-run only the phase that errored — an errored end-condition re-runs just its script against the existing response without another AI call, and a failed prompt is re-sent in a fresh harness session without re-running the pre-condition; if an end-condition retry prompt send fails, that retry prompt is resent in the existing session when available, otherwise a fresh session. For pre-conditions and script steps, retryPhase behaves like retry. 'continue': proceed as if the phase had not errored and record a warning. Each phase keeps its own retry count. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "_runtime.errorBehavior.retryDelaySec": "Delay before retrying, in seconds. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "_runtime.executionEndTime": "Wall-clock timestamp when workflow execution reached a terminal state",
  "_runtime.executionMode": "Where this step runs. 'interactive' uses a live PTY/TUI; 'headless' runs in the background with output in the Output panel. Pre/end-condition scripts always run headless. Omitting this field inherits the workflow/global default. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "_runtime.executionState": "Current execution state",
  "_runtime.failureKind": "Structured classification of the last failure for this step.",
  "_runtime.failureMessage": "Human-readable message describing the last harness/session failure.",
  "_runtime.finalStep": "Runtime metadata for final step execution state (optional, added automatically during execution)",
  "_runtime.finalStep.completedAt": "Timestamp when final step execution completed",
  "_runtime.finalStep.endCondition": "Latest end-condition evaluation retained for the final step's automation result projection",
  "_runtime.finalStep.endCondition.action": "Populated for pre-conditions, where it explains the gate decision.",
  "_runtime.finalStep.endCondition.operator": "How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "_runtime.finalStep.failureKind": "Structured classification for the latest final-step failure",
  "_runtime.finalStep.failureMessage": "Human-readable reason for the latest final-step failure",
  "_runtime.finalStep.loopCount": "0-based index of the current final-step pass (pass N is loopCount N-1)",
  "_runtime.finalStep.phase": "Current workflow execution phase",
  "_runtime.finalStep.preCondition": "Latest pre-condition evaluation retained for the final step's automation result projection",
  "_runtime.finalStep.preCondition.action": "Populated for pre-conditions, where it explains the gate decision.",
  "_runtime.finalStep.preCondition.operator": "How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "_runtime.finalStep.startedAt": "Timestamp when final step execution started",
  "_runtime.finalStep.status": "Current final step status",
  "_runtime.harness": "Harness to use for this prompt. Determines which AI CLI executes the prompt. Optional - defaults to the `defaults.harness` setting.",
  "_runtime.hooks": "User-defined hooks run alongside ctrlyoke's completion-detection hooks. Supported events vary by harness; unsupported events are silently skipped.",
  "_runtime.hooks[].command": "Command to execute. Resolved relative to workspace root if not absolute.",
  "_runtime.hooks[].env": "Each hook receives only its own env values, merged over the harness environment when it runs. These values are not added to the harness process environment, but are written to a per-step temp file readable by the local user, so they are not hidden from a model with shell access. Secret references are allowed only as ${secret:NAME} values.",
  "_runtime.hooks[].event": "Logical hook event. Unsupported events for the active harness are silently skipped. 'stop' maps to Stop (Claude/Qwen/Antigravity), Stop (Codex), agentStop (Copilot). 'notification' maps to Notification (Claude/Qwen), notification (Copilot), and is n/a for Codex/Antigravity/OpenCode.",
  "_runtime.hooks[].timeoutSec": "Maximum time a user hook may run, in seconds. Applied by Copilot, Claude Code, Codex, Qwen Code, Antigravity, and OpenCode; harnesses that do not support per-hook timeouts use their own limit.",
  "_runtime.lastActivityAt": "Latest persisted activity for the run, including an appended step that has not started yet.",
  "_runtime.mcpServers": "MCP servers to attach to the harness for this prompt/workflow. Registry IDs resolve against ctrlyoke's managed MCP registry. Include \"ctrlyoke\" to let the harness append steps through ctrlyoke's MCP server (a dynamic workflow). Use /mcp:<server-id> in the prompt to force-attach a managed server; an inline reference wins over null, which otherwise explicitly disables inherited servers. Not substituted: Entries launch programs and carry authored secret grants.",
  "_runtime.mcpServers[]": "A well-known MCP server ID, a user-defined server configuration, or the built-in `ctrlyoke` server with optional deniedTools. For the built-in server, deniedTools lists bare tool names to disable (for example, [\"append_step\"]).",
  "_runtime.mcpServers[].args": "Arguments to pass to the command (stdio servers only)",
  "_runtime.mcpServers[].autoApprove": "Tools to auto-approve from this MCP server: true = all tools, string[] = tool names. For Copilot CLI, server IDs must not match built-in permission kinds or contain whitespace, parentheses, or commas, and tool names must not contain parentheses or commas.",
  "_runtime.mcpServers[].command": "Command to run the MCP server process (stdio servers, e.g. \"npx\" or \"node\")",
  "_runtime.mcpServers[].deniedTools": "Tool names from this server to deny at execution time. Use bare tool names without the mcp__<serverid>__ prefix (e.g. [\"append_step\"]). Translated to mcp__<id>__<tool> deny patterns and merged into the harness permission args. Supported on harnesses that accept tool deny patterns.",
  "_runtime.mcpServers[].description": "Human-readable description shown in MCP Manager. ctrlyoke-only metadata — deliberately omitted by every harness export path so it never leaks an unrecognized key into an external tool's native config file.",
  "_runtime.mcpServers[].env": "Environment variables for the server process (stdio servers only)",
  "_runtime.mcpServers[].headers": "HTTP headers to send with every request (remote servers only, e.g. { \"Authorization\": \"Bearer token\" }). Secret references are allowed as ${secret:NAME} values.",
  "_runtime.mcpServers[].id": "Unique server identifier",
  "_runtime.mcpServers[].transport": "Transport protocol for remote servers. Defaults to \"streamable-http\".",
  "_runtime.mcpServers[].url": "Remote endpoint URL for streamable-http or SSE servers (e.g. \"https://mcp.example.com\")",
  "_runtime.model": "AI model to use for this prompt. Model IDs are harness-specific, so a workflow-level model applies only to steps that run on the workflow's harness; a step on another harness that omits model uses that harness's defaults.models setting. Some harnesses replace a model they don't support with their default and log a warning, while others pass it through and the harness CLI may reject it. 'none' (None (harness default) in the dashboard) passes no model flag, so the harness CLI uses its own configured default model; it is also the out-of-the-box defaults.models value for every harness. Use it as well when you pass the model yourself in additionalArgs (e.g. a custom Bedrock model string). Optional - defaults to the harness's defaults.models setting.",
  "_runtime.pauseReason": "Why ctrlyoke itself paused the run at a step boundary. Present only while the run is pausing or paused, and cleared on resume.",
  "_runtime.pauseReason.harnessId": "Harness whose quota window triggered the pause.",
  "_runtime.pauseReason.message": "Human-readable explanation of the pause.",
  "_runtime.pauseReason.percentUsed": "Percent of the window used when the pause was requested.",
  "_runtime.pauseReason.resetAt": "Epoch milliseconds when the quota window resets, when known.",
  "_runtime.pauseReason.resumeAt": "Epoch milliseconds when ctrlyoke will resume the run on its own; absent when it will not.",
  "_runtime.pauseReason.threshold": "Configured percent-used threshold.",
  "_runtime.pauseReason.windowLabel": "Label of the quota window at or over the threshold.",
  "_runtime.pausedTime": "Wall-clock timestamp when the current pause began",
  "_runtime.pendingRewind": "Durable marker for an in-place, nonzero rewind. The full pre-rewind file is kept beside the run until the continuation is committed or discarded.",
  "_runtime.pendingRewind.baseDefinitionRevision": "Definition revision the rewind was taken from",
  "_runtime.pendingRewind.fromStepIndex": "0-based index of the first rewound step",
  "_runtime.preCondition": "Script gate that runs before the prompt. Determines whether to run the prompt, skip it, or stop the workflow. When set at workflow level, all prompts inherit it unless overridden. On a step, null (None in the step properties) disables an inherited pre-condition.",
  "_runtime.preCondition.compareSource": "Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "_runtime.preCondition.env": "Environment map consumed by the script process. Secret references are allowed only as ${secret:NAME} values.",
  "_runtime.preCondition.expected": "Value the compare source is compared against. Omit it to pass when the script exits 0 — there is no boolean form, and 'true'/'false' are not accepted as exit-code values. Omitting it while `compareSource` or `operator` states a comparison is allowed but ignores that comparison and still falls back to exit code 0; the dashboard flags this as a warning rather than refusing the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "_runtime.preCondition.ignoreCase": "Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "_runtime.preCondition.maxRetries": "Maximum number of retry attempts. `-1` means unlimited. 0 means no retries by default, or 1-100 for a specific limit. When onPass or onFail is 'retry' and this field is omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "_runtime.preCondition.mcpLiteralEnvKeys": "Internal provenance for MCP supplied literal env values.",
  "_runtime.preCondition.onFail": "What to do when the pre-condition check fails. 'continue': run the prompt anyway (pre-condition is advisory). 'skipPrompt': skip this prompt and advance the queue (default). 'stopWorkflow': halt execution. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "_runtime.preCondition.onPass": "What to do when the pre-condition check passes (script exits 0 / returns matches). 'continue': run the prompt (default). 'skipPrompt': skip this prompt and advance the queue. 'stopWorkflow': halt execution. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "_runtime.preCondition.operator": "How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "_runtime.preCondition.params": "Values for the preset's declared environment parameters.",
  "_runtime.preCondition.passRetryPrompt": "Template for the prompt sent after the end condition passes and onPass is 'retry'. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource); both prefixes are substituted on a pass retry. If omitted, the step's own prompt is re-sent.",
  "_runtime.preCondition.retryPrompt": "Template for retry prompt. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource). $preCondition:* works in the step and retry prompts; $endCondition:* is only available in the retry prompt.",
  "_runtime.preCondition.returns": "Removed — renamed to `expected`, and 'true'/'false' are no longer mapped onto exit codes. Omit it entirely to pass on exit code 0.",
  "_runtime.preCondition.script": "Shell command or path to script. Relative paths are checked in this order: execution directory, workspace root, `.ctrlyoke/`, then `~/.ctrlyoke/scripts/`.",
  "_runtime.preCondition.shell": "Pin the shell that runs this script's inline text. Used only when `script` is inline text rather than a path to a script file with a known extension. Free-form executable name or path, e.g. \"pwsh\", \"bash\", \"cmd\". Overrides the `terminal.shellExecutable` setting for this one script; falls back to it, then platform auto-detect, when omitted. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "_runtime.preCondition.timeoutSec": "Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "_runtime.preCondition.use": "Name of the workflow condition preset.",
  "_runtime.priorContext": "Controls injection of prior prompt outputs into this prompt's text before sending to the AI. 'all' injects all prior queue prompt outputs; 'previous' injects the immediately preceding queue prompt output; 'none' disables injection; 'finalStepAll' injects all previous final-step pass outputs; 'finalStepPrevious' injects the immediately preceding final-step pass output; { previous: N } injects the last N queue outputs before this prompt; an array of integers ([1, 3]) injects specific prompts by 1-based index; or { workflow, run? } imports resolved output from a completed run of another workflow in this workspace. 'workflow' accepts the workflow's name, workflow key, or key without its timestamp suffix; 'run' is an optional run number or stable run reference. When 'run' is omitted, the workflow's latest completed run is used. Addresses never contain local paths. When omitted, no context is injected. Note: combining with resumeSession:true may duplicate context (accepted limitation). Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "_runtime.priorContext.parent": "Which of the parent workflow's outputs to include, chosen like a same-run priorContext: a keyword, step numbers in the parent's own numbering, or { previous: N }. It does not take another run or a nested { parent }.",
  "_runtime.priorContext.parent.previous": "How many of the most recent earlier outputs to include",
  "_runtime.priorContext.parent[]": "1-based prompt number",
  "_runtime.priorContext.previous": "How many of the most recent earlier outputs to include",
  "_runtime.priorContext.run": "Which run of the workflow to import: its number, or its run reference. Omit it to use the workflow's latest completed run, which moves on as new runs complete. A run named here cannot be deleted while a workflow references it. A string placeholder resolves at dispatch and must become an integer or stable run reference.",
  "_runtime.priorContext.workflow": "The workflow to import from, in this workspace: its workflow key (Copy Workflow Key in the workflow list's context menu), its name, or its key without the timestamp suffix. Names are matched case-insensitively, and a name shared by several workflows is an error at execution, so use the key to be exact.",
  "_runtime.priorContextDetail": "How much prior output to include. 'full' includes the complete bounded transcript; 'summary' includes the authored prompt head, changed files, and text tail. Resolves prompt → workflow. Inline :summary references ($previous:summary, $step:summary:1,3) select summary for that reference. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "_runtime.priorContext[]": "1-based prompt number",
  "_runtime.resolvedWorkflowPath": "Absolute path the workflow reference resolved to when the child launched.",
  "_runtime.resumeSession": "Whether this step continues an earlier step's conversation instead of starting a new session. When omitted, a step inherits the workflow's value and a workflow inherits the `defaults.resumeSession` setting (default: true). Without a sessionId, a resuming step continues the most recent earlier step on the same harness, skipping steps that ran on other harnesses; the first step always starts a new session. Set false where each step must start fresh, such as orchestrated loops whose steps are self-contained. Retries continue in the same session by default; set endCondition.resumeSessionOnRetry=false to start a fresh session for each retry. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "_runtime.retryCount": "Number of retry attempts for this prompt",
  "_runtime.rewoundFailure": "Set when a failed step was rewound to pending, so its earlier history stays owned by this queue position.",
  "_runtime.sandbox": "Terminal-command containment, separate from tool approval. `true` turns the harness's sandbox on: terminal commands may write only what `sandboxMode` allows. `false` (the shipped `defaults.sandbox`) turns the harness's sandbox off, overriding a sandbox you enabled in the harness's own settings: Codex gets `-s danger-full-access`, Claude Code `sandbox.enabled: false`, Copilot CLI `--no-sandbox` and Qwen Code `--sandbox=false` with `QWEN_SANDBOX=false`; Antigravity CLI and OpenCode have nothing to turn off. An organization or managed policy that forces a sandbox still wins. `null` (None) passes no sandbox flags, so the harness's own settings apply; with `toolPermissions` mode `none` it hands both axes to the harness. When absent, inherits the workflow, then `defaults.sandbox`. Network access, harness file tools and MCP servers follow each harness's own sandbox policy. Only Codex CLI and Claude Code support `true`: on Copilot CLI, Antigravity CLI, Qwen Code and OpenCode a `true` written in the workflow or step fails the step at launch, while one inherited from `defaults.sandbox` is skipped with a warning and the harness's own settings apply. Not substituted: Permission posture must match the reviewed value.",
  "_runtime.sandboxMode": "How strict `sandbox: true` is. `workspace-write` (the default) lets terminal commands write the workspace roots, approved external roots, temp directories and the harness's own caches. `read-only` lets them write none of the workspace: Codex runs `-s read-only` (which also covers its file edits), and Claude Code denies Bash writes to the workspace roots, while its built-in Write and Edit tools still follow tool permissions. Has no effect unless `sandbox` resolves to `true`. Resolves step → workflow → the `defaults.sandboxMode` setting. Not substituted: Permission posture must match the reviewed value.",
  "_runtime.schemaVersion": "Run-file format version for _runtime metadata and run bookkeeping, stamped on every write. It is independent of the root schemaVersion, which versions the workflow definition format. A file written by a newer ctrlyoke is refused rather than overwritten. Not substituted: This structural field or identity value stays as authored.",
  "_runtime.secrets": "Secret environment-variable names granted to this prompt or workflow. Prompt-level secrets replace workflow-level secrets (no merging). Use null to explicitly disable an inherited grant array; inline !NAME references in prompt text remain authoritative grants. Not substituted: Secret grant approval is keyed to authored grant names.",
  "_runtime.sessionId": "Session ID for resuming CLI conversations. Can be: a string (exact CLI session ID to resume), a number (prompt reference: 1 = use session from first prompt), or the special value \"finalStep\" (resume the session established by the most recent final step execution — works on any prompt, not just the final step itself; on first pass when no final step session exists yet, a new session starts). When omitted and resumeSession=true, automatically resumes previous prompt's session. Working file runtime metadata stores the actual session ID used during execution. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "_runtime.settingsDefaultedKeys": "Workflow-level properties whose value was filled in from settings rather than written by the author, sorted. Writing one of them explicitly removes it from the list.",
  "_runtime.skills": "Portable ctrlyoke prompt attachments. For skills found inside a trusted root, ctrlyoke adds the skill name, path, and description to the prompt so the harness can read the SKILL.md file when it uses the skill; skill files outside trusted roots are read and embedded. This makes workflow skills available on every harness. The Agents & Skills settings page separately manages optional harness-native discovery directories whose behavior varies by harness; native discovery does not determine workflow skills support. Prompt-level skills replace workflow-level skills (no merging). On a step, null (None in the step properties) disables inherited workflow skills; skills declared by the selected agent still attach. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "_runtime.startTime": "Wall-clock timestamp when active workflow execution timing began",
  "_runtime.startedAt": "Timestamp when the executor claimed this step for dispatch",
  "_runtime.stepId": "Stable internal identity for this queue step within its run",
  "_runtime.stopReason": "Structured reason when a run ended because an execution guardrail fired.",
  "_runtime.stopReason.message": "Canonical human-readable message for the stop.",
  "_runtime.stopReason.observed": "Observed value in the unit named by `unit`.",
  "_runtime.stopReason.threshold": "Configured guardrail threshold in the unit named by `unit`.",
  "_runtime.terminalFailure": "Whether a failed member remains terminal for its parallel group. False when a per-step continue policy resolved the failure.",
  "_runtime.terminalStatus": "Terminal state of this prompt. Absent or 'completed' means successful completion. 'noTurnStarted' means the harness handled submitted input without beginning an AI turn. Used to restore the correct visual status after a working file reload.",
  "_runtime.tokenTotals": "Latest run-scoped token aggregate projected from timeline history (working files only, written automatically during execution)",
  "_runtime.tokenTotals.byHarness": "Same aggregate partitioned by the harness recorded on each immutable attempt output.",
  "_runtime.tokenTotals.byHarness.*": "Per-harness token subtotal within a run aggregate.",
  "_runtime.tokenTotals.byLocalDay": "Same per-harness subtotals partitioned by the attempt start's local day (YYYY-MM-DD).",
  "_runtime.tokenTotals.byLocalDay.*.*": "Per-harness token subtotal within a run aggregate.",
  "_runtime.tokenTotals.coverage": "'complete' only when every executed AI attempt reported a usable total",
  "_runtime.tokenTotals.isFinal": "False while the run can still add usage",
  "_runtime.tokenTotals.total": "Sum of every AI attempt's token total observed in this run",
  "_runtime.toolPermissions": "Tool permission overrides for this prompt/workflow. Resolves prompt → workflow → the `defaults.toolPermissions` setting. Set mode to 'none' to pass no permission flags and rely entirely on the harness's own local configuration; null behaves the same as mode 'none'. Not substituted: Permission posture must match the reviewed value.",
  "_runtime.toolPermissions.allowedTools": "Tool patterns to allow (used in custom mode). Supported by Copilot CLI, Claude CLI, Qwen Code, OpenCode, and Antigravity. Qwen uses inline granular support. OpenCode delivers permissions through OPENCODE_CONFIG_CONTENT and writes no workspace opencode.json. Antigravity cannot translate web search or subagent tools, or allow a command chain piecemeal. Codex has no allow list, so Allowed Tools are NOT ENFORCED there; its sandbox and approval modes decide what runs.",
  "_runtime.toolPermissions.deniedTools": "Tool patterns to deny (takes precedence over allow list). Supported by Copilot CLI, Claude CLI, Qwen Code, OpenCode, and Antigravity. Qwen uses inline granular support. OpenCode delivers permissions through OPENCODE_CONFIG_CONTENT and writes no workspace opencode.json. Antigravity cannot translate web search, subagent, or list/search denials. Codex enforces only `mcp__<server>__<tool>` entries for MCP servers the workflow attaches, passed as that server's `disabled_tools`; it does NOT ENFORCE shell or other tool patterns.",
  "_runtime.toolPermissions.headlessApprovalTimeoutSec": "Maximum time in seconds to wait for a dashboard response to a headless approval request. Qwen Code may impose a lower limit on older versions.",
  "_runtime.toolPermissions.headlessApprovals": "How a headless step handles a tool approval request. `deny` answers immediately; `ask` publishes a request to connected dashboards and denies if no dashboard can answer. Applies to Claude Code `custom` requests and `auto` judge escalations, Qwen Code approval requests, Codex CLI 0.146.0+ command, file-change and permission requests, Copilot CLI 1.0.112+ ACP requests in `custom` mode, and OpenCode 2.3.0+ plugin requests when using its private standalone server. OpenCode 1 and OpenCode 2 versions before 2.3.0 continue to reject headless approval requests; an explicit `--server` also disables the per-process control channel. Copilot `auto` stays on its assisted-approval path and does not use this ACP channel. No allow-always option is offered.",
  "_runtime.toolPermissions.mode": "Permission mode. 'dangerouslyAllowAll' bypasses all restrictions. 'allowAll' auto-grants all but respects the deny list. 'auto' lets the harness's own safety judge approve or block each request; the deny list always blocks, while the allow list pre-approves tools without limiting what runs. Unsupported harnesses run with custom tool permissions and report a warning. Codex auto review can approve sandbox escalations. 'custom' uses allowedTools + deniedTools. 'none' passes no permission flags at all — it does not deny tools; the harness applies whatever permissions are configured in its own local settings (e.g. ~/.claude/settings.json, Copilot CLI config). Not substituted: This structural field or identity value stays as authored.",
  "_runtime.totalPausedDuration": "Accumulated time spent paused before the current pause, in milliseconds",
  "_runtime.worktree": "Disk-authoritative lifecycle metadata for a worktree-backed run. Distinct from the authored root `worktree` setting: this records the checkout the run actually used.",
  "_runtime.worktree.changedFileCount": "Number of files in the landed branch diff from baseCommit, when known",
  "_runtime.worktree.comparisonBaseLabel": "Recorded comparison base used for named-branch divergence, when known",
  "_runtime.worktree.directory": "The authored named-worktree `directory` this run used, when configured.",
  "_runtime.worktree.dirty": "Whether the named checkout had uncommitted changes at run start",
  "_runtime.worktree.origin": "Whether ctrlyoke created the worktree, found it already present, or recovered it after an interrupted run",
  "_runtime.worktree.previousBranch": "Branch the named directory held before this run switched it, when applicable.",
  "_runtime.worktree.sourceCheckoutDirty": "Whether source checkout changes existed when the managed worktree was created",
  "_runtime.worktreeNotice": "Durable notice recorded when an inherited worktree default degraded to ordinary execution",
  "_templateMeta": "Marks the file as a reusable template and describes its placeholders. Removed when the template is instantiated. Not substituted: This structural field or identity value stays as authored.",
  "_templateMeta.author": "Who wrote the template, such as a GitHub handle. Shown in the community template gallery. Free text; ctrlyoke does not verify it.",
  "_templateMeta.communityInstallFile": "Internal filename recorded when ctrlyoke installs this template from the community library.",
  "_templateMeta.description": "Short explanation shown in the template picker.",
  "_templateMeta.name": "Display name shown in the template picker. Not substituted: This structural field or identity value stays as authored.",
  "_templateMeta.tags": "Short keywords for filtering the community template gallery, such as `review` or `testing`.",
  "_templateMeta.variables": "Metadata for placeholders used by this template, keyed by variable name.",
  "_templateMeta.variables.*.autoFillFilename": "Use the selected file or directory basename as the initial workflow name.",
  "_templateMeta.variables.*.default": "Initial value used when the user leaves the variable unchanged.",
  "_templateMeta.variables.*.description": "Help text shown below the variable control.",
  "_templateMeta.variables.*.fileFilter": "File-picker glob patterns used by file variables.",
  "_templateMeta.variables.*.harness": "For a `model` variable: the name of the `harness` variable whose models it offers. Changing that harness resets this model to the harness's default model.",
  "_templateMeta.variables.*.multiline": "Render a text variable as a multiline input.",
  "_templateMeta.variables.*.options": "Available values for a select variable.",
  "_templateMeta.variables.*.required": "Require a non-blank value for this variable before creating a workflow.",
  "_templateMeta.variables.*.type": "Control used to collect this variable in the template dialog. A `model` variable shows the models of the harness variable named by `harness`, beside that harness picker. Not substituted: This structural field or identity value stays as authored.",
  "additionalArgs": "Additional CLI flags appended to ctrlyoke's standard argument set. ctrlyoke continues to manage model, permissions, workspace dirs, and session flags normally. Tokens are injected before the tool permission args. Applies to all harnesses (copilot-cli, claude-cli, codex-cli, opencode-cli, qwen-cli, antigravity-cli). Flags are harness-specific, so workflow-level additionalArgs apply only to steps that run on the workflow's harness; a step on another harness that omits additionalArgs uses that harness's defaults.additionalArgs setting. On a step, null (None in the step properties) disables additional args even if the workflow or settings define some. Example: \"--effort high --max-turns 10\"",
  "agent": "Portable ctrlyoke prompt attachment. Specify ONLY the agent name without file extensions (e.g., 'ctrlyoke-workflow-composer' for file 'ctrlyoke-workflow-composer.agent.md'). ctrlyoke attaches the agent's content to the prompt wrapped in <agentInstructions> tags, so it works the same on every harness. Native harness agent discovery is managed separately in the Agents & Skills settings page and does not determine workflow agent support. On a step, null (None in the step properties) disables the agent inherited from the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "color": "Optional authored identity colour for this step. Not substituted: This structural field or identity value stays as authored.",
  "commit": "Commit message generation settings.",
  "commit.harness": "Harness to use for commit message generation. Empty = use the workspace default harness.",
  "commit.model": "Model override for commit message generation. Empty = use the commit harness default.",
  "commit.systemPrompt": "System prompt sent before the git diff. The diff is appended automatically.",
  "compareSource": "Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "conditions": "Named condition presets that MCP agents may attach to steps by name. Authors define every script; MCP agents can choose a preset but can never supply or override its scripts. Preset scripts that use declared params must quote each value (for example, `\"$BUG_FILE\"`) because values are passed through environment variables. A param name may not collide with a key in that preset's own `env`. Not substituted: Preset definitions and parameter names are author-only contracts.",
  "conditions.*": "Author-defined condition preset available to MCP steps.",
  "conditions.*.compareSource": "Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "conditions.*.env": "Environment map consumed by the script process. Secret references are allowed only as ${secret:NAME} values.",
  "conditions.*.expected": "Value the compare source is compared against. Omit it to pass when the script exits 0 — there is no boolean form, and 'true'/'false' are not accepted as exit-code values. Omitting it while `compareSource` or `operator` states a comparison is allowed but ignores that comparison and still falls back to exit code 0; the dashboard flags this as a warning rather than refusing the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "conditions.*.ignoreCase": "Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "conditions.*.maxRetries": "Maximum number of retry attempts. `-1` means unlimited. 0 means no retries by default, or 1-100 for a specific limit. When onPass or onFail is 'retry' and this field is omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch. Only allowed when usedAs is endCondition.",
  "conditions.*.onFail": "Action on failure: continue or stopWorkflow for any; retry is also allowed for endCondition, and skipPrompt for preCondition. Required for any because defaults differ by use; otherwise the condition kind supplies its default.",
  "conditions.*.onPass": "Action on pass: continue or stopWorkflow for any; retry is also allowed for endCondition, and skipPrompt for preCondition. Default: continue.",
  "conditions.*.operator": "How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "conditions.*.params": "Environment-variable names whose values MCP agents may supply when attaching this preset. Not substituted: Parameter names are an author-only contract with condition presets.",
  "conditions.*.passRetryPrompt": "Template for the prompt sent after the end condition passes and onPass is 'retry'. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource); both prefixes are substituted on a pass retry. If omitted, the step's own prompt is re-sent. Only allowed when usedAs is endCondition.",
  "conditions.*.resumeSessionOnRetry": "Whether retries continue in the same session. Default: true (retries resume the existing session for context continuity). Set to false to start a fresh session for each retry. Only allowed when usedAs is endCondition.",
  "conditions.*.retryPrompt": "Template for retry prompt. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource). $preCondition:* works in the step and retry prompts; $endCondition:* is only available in the retry prompt. Only allowed when usedAs is endCondition.",
  "conditions.*.returns": "Removed — renamed to `expected`, and 'true'/'false' are no longer mapped onto exit codes. Omit it entirely to pass on exit code 0.",
  "conditions.*.script": "Shell command or path to script. Relative paths are checked in this order: execution directory, workspace root, `.ctrlyoke/`, then `~/.ctrlyoke/scripts/`.",
  "conditions.*.shell": "Pin the shell that runs this script's inline text. Used only when `script` is inline text rather than a path to a script file with a known extension. Free-form executable name or path, e.g. \"pwsh\", \"bash\", \"cmd\". Overrides the `terminal.shellExecutable` setting for this one script; falls back to it, then platform auto-detect, when omitted. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "conditions.*.timeoutSec": "Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "conditions.*.usedAs": "Where this preset may be used: endCondition, preCondition, or any (end condition, pre-condition, or script step).",
  "coordination": "Retention and participant settings for the execution-root coordination board.",
  "coordination.allowExternalParticipants": "Allow participants not launched by ctrlyoke to join the coordination board.",
  "coordination.cliParticipantTtlMinutes": "Lease lifetime for participants delivered through the CLI or built-in skill.",
  "coordination.maxBoardBytes": "Hard maximum size of the coordination board in bytes.",
  "coordination.maxEntries": "Maximum number of coordination entries retained after compaction.",
  "coordination.maxNoteAgeHours": "Hours a coordination note stays relevant once its author has left the board. Older notes from departed authors are hidden from read_notes and removed during compaction; notes from authors still on the board are kept until they leave.",
  "coordination.maxNoteLength": "Maximum number of characters in a coordination note.",
  "coordination.readNotesPageSize": "Maximum number of coordination entries returned by one read_notes page. Reads are always paged.",
  "defaults": "Default execution properties applied to all new workflows (mirrors ExecutionProperties).",
  "defaults.additionalArgs": "The default additional CLI arguments for each harness for new workflows. A workspace-scope value takes effect only after you approve that exact value on this machine, through the VS Code prompt or `ctrlyoke trust-workspace-settings`; until then the user value applies.",
  "defaults.agent": "Default portable ctrlyoke workflow agent attachment for new workflows. Native harness agent discovery is managed separately by the Agents & Skills settings page.",
  "defaults.endCondition": "Default end condition for new workflows. `null` (the default) means new workflows have no end condition. A workspace-scope value takes effect only after you approve that exact value on this machine, through the VS Code prompt or `ctrlyoke trust-workspace-settings`; until then the user value applies.",
  "defaults.endCondition.compareSource": "Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "defaults.endCondition.env": "Environment map consumed by the script process. Secret references are allowed only as ${secret:NAME} values.",
  "defaults.endCondition.expected": "Value the compare source is compared against. Omit it to pass when the script exits 0 — there is no boolean form, and 'true'/'false' are not accepted as exit-code values. Omitting it while `compareSource` or `operator` states a comparison is allowed but ignores that comparison and still falls back to exit code 0; the dashboard flags this as a warning rather than refusing the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "defaults.endCondition.ignoreCase": "Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "defaults.endCondition.maxRetries": "Maximum number of retry attempts. `-1` means unlimited. 0 means no retries by default, or 1-100 for a specific limit. When onPass or onFail is 'retry' and this field is omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "defaults.endCondition.mcpLiteralEnvKeys": "Internal provenance for MCP supplied literal env values.",
  "defaults.endCondition.onFail": "What to do when end condition fails. 'retry': re-run the AI prompt (up to maxRetries times); if retryPrompt is omitted, a fallback prompt includes the expected and actual values and script output. When maxRetries is omitted, one retry is allowed. 'continue': advance to the next step even if validation fails. 'stopWorkflow': halt execution at the first failure, even when retryPrompt is set. When onFail is omitted, a retryPrompt with a non-zero maxRetries (on the condition or in defaults.endCondition.maxRetries) retries before stopping; without one the workflow stops. An explicit onFail always wins over retryPrompt. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "defaults.endCondition.onPass": "What to do when the end condition passes. 'continue': advance to the next step (default). 'retry': re-run the step's prompt while the condition keeps passing, up to maxRetries; exhausting the retries advances to the next step. A failure during the loop is handled by onFail. 'stopWorkflow': halt execution immediately. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "defaults.endCondition.operator": "How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "defaults.endCondition.passRetryPrompt": "Template for the prompt sent after the end condition passes and onPass is 'retry'. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource); both prefixes are substituted on a pass retry. If omitted, the step's own prompt is re-sent.",
  "defaults.endCondition.resumeSessionOnRetry": "Whether retries continue in the same session. Default: true (retries resume the existing session for context continuity). Set to false to start a fresh session for each retry.",
  "defaults.endCondition.retryPrompt": "Template for retry prompt. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource). $preCondition:* works in the step and retry prompts; $endCondition:* is only available in the retry prompt.",
  "defaults.endCondition.returns": "Removed — renamed to `expected`, and 'true'/'false' are no longer mapped onto exit codes. Omit it entirely to pass on exit code 0.",
  "defaults.endCondition.script": "Shell command or path to script. Relative paths are checked in this order: execution directory, workspace root, `.ctrlyoke/`, then `~/.ctrlyoke/scripts/`.",
  "defaults.endCondition.shell": "Pin the shell that runs this script's inline text. Used only when `script` is inline text rather than a path to a script file with a known extension. Free-form executable name or path, e.g. \"pwsh\", \"bash\", \"cmd\". Overrides the `terminal.shellExecutable` setting for this one script; falls back to it, then platform auto-detect, when omitted. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "defaults.endCondition.timeoutSec": "Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "defaults.errorBehavior": "Default policy for internal errors in any step phase. `null` (the default) stops the workflow unless the workflow or step sets its own policy.",
  "defaults.errorBehavior.maxRetries": "Maximum retry attempts when onError is retry or retryPhase. When omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "defaults.errorBehavior.onError": "What to do when a step phase cannot run or otherwise encounters an internal error. 'stopWorkflow': fail the step and stop the workflow (default). 'retry': re-run the whole step from its pre-condition, starting a fresh harness session; a harness error while sending an end-condition retry prompt also restarts the whole step. 'retryPhase': re-run only the phase that errored — an errored end-condition re-runs just its script against the existing response without another AI call, and a failed prompt is re-sent in a fresh harness session without re-running the pre-condition; if an end-condition retry prompt send fails, that retry prompt is resent in the existing session when available, otherwise a fresh session. For pre-conditions and script steps, retryPhase behaves like retry. 'continue': proceed as if the phase had not errored and record a warning. Each phase keeps its own retry count. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "defaults.errorBehavior.retryDelaySec": "Delay before retrying, in seconds. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "defaults.executionMode": "Default execution mode for new workflows. 'interactive' spawns a live terminal (TUI) the user can steer; 'headless' runs in the background with output in the Output panel. Workflows and individual steps can override this.",
  "defaults.harness": "The default harness for workflows and steps that do not name one. Empty = auto-detect: the first installed harness in alphabetical order (antigravity-cli, claude-cli, codex-cli, copilot-cli, opencode-cli, qwen-cli).",
  "defaults.hooks": "User-defined hooks to run at various execution lifecycle points. A workspace-scope hook takes effect only after you approve that exact hook on this machine, through the VS Code prompt or `ctrlyoke trust-workspace-settings`; until then the user value applies.",
  "defaults.hooks[].command": "Command to execute. Resolved relative to workspace root if not absolute.",
  "defaults.hooks[].env": "Each hook receives only its own env values, merged over the harness environment when it runs. These values are not added to the harness process environment, but are written to a per-step temp file readable by the local user, so they are not hidden from a model with shell access. Secret references are allowed only as ${secret:NAME} values.",
  "defaults.hooks[].event": "Logical hook event. Unsupported events for the active harness are silently skipped. 'stop' maps to Stop (Claude/Qwen/Antigravity), Stop (Codex), agentStop (Copilot). 'notification' maps to Notification (Claude/Qwen), notification (Copilot), and is n/a for Codex/Antigravity/OpenCode.",
  "defaults.hooks[].timeoutSec": "Maximum time a user hook may run, in seconds. Applied by Copilot, Claude Code, Codex, Qwen Code, Antigravity, and OpenCode; harnesses that do not support per-hook timeouts use their own limit.",
  "defaults.mcpServers": "Default MCP servers to attach to each prompt execution. A workspace-scope entry that launches a command takes effect only after you approve that exact entry on this machine, through the VS Code prompt or `ctrlyoke trust-workspace-settings`; until then the user value applies.",
  "defaults.mcpServers[]": "A well-known MCP server ID, a user-defined server configuration, or the built-in `ctrlyoke` server with optional deniedTools. For the built-in server, deniedTools lists bare tool names to disable (for example, [\"append_step\"]).",
  "defaults.mcpServers[].args": "Arguments to pass to the command (stdio servers only)",
  "defaults.mcpServers[].autoApprove": "Tools to auto-approve from this MCP server: true = all tools, string[] = tool names. For Copilot CLI, server IDs must not match built-in permission kinds or contain whitespace, parentheses, or commas, and tool names must not contain parentheses or commas.",
  "defaults.mcpServers[].command": "Command to run the MCP server process (stdio servers, e.g. \"npx\" or \"node\")",
  "defaults.mcpServers[].deniedTools": "Tool names from this server to deny at execution time. Use bare tool names without the mcp__<serverid>__ prefix (e.g. [\"append_step\"]). Translated to mcp__<id>__<tool> deny patterns and merged into the harness permission args. Supported on harnesses that accept tool deny patterns.",
  "defaults.mcpServers[].description": "Human-readable description shown in MCP Manager. ctrlyoke-only metadata — deliberately omitted by every harness export path so it never leaks an unrecognized key into an external tool's native config file.",
  "defaults.mcpServers[].env": "Environment variables for the server process (stdio servers only)",
  "defaults.mcpServers[].headers": "HTTP headers to send with every request (remote servers only, e.g. { \"Authorization\": \"Bearer token\" }). Secret references are allowed as ${secret:NAME} values.",
  "defaults.mcpServers[].id": "Unique server identifier",
  "defaults.mcpServers[].transport": "Transport protocol for remote servers. Defaults to \"streamable-http\".",
  "defaults.mcpServers[].url": "Remote endpoint URL for streamable-http or SSE servers (e.g. \"https://mcp.example.com\")",
  "defaults.models": "The model each harness uses when neither the step nor the workflow names one. Unset: ctrlyoke's built-in recommendation for that harness, which is `none` for every harness: no `--model` is passed, so the harness CLI uses its own configured default. The built-in recommendation can change between releases.",
  "defaults.preCondition": "Default pre-condition for new workflows. `null` (the default) means new workflows have no pre-condition. A workspace-scope value takes effect only after you approve that exact value on this machine, through the VS Code prompt or `ctrlyoke trust-workspace-settings`; until then the user value applies.",
  "defaults.preCondition.compareSource": "Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "defaults.preCondition.env": "Environment map consumed by the script process. Secret references are allowed only as ${secret:NAME} values.",
  "defaults.preCondition.expected": "Value the compare source is compared against. Omit it to pass when the script exits 0 — there is no boolean form, and 'true'/'false' are not accepted as exit-code values. Omitting it while `compareSource` or `operator` states a comparison is allowed but ignores that comparison and still falls back to exit code 0; the dashboard flags this as a warning rather than refusing the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "defaults.preCondition.ignoreCase": "Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "defaults.preCondition.mcpLiteralEnvKeys": "Internal provenance for MCP supplied literal env values.",
  "defaults.preCondition.onFail": "What to do when the pre-condition check fails. 'continue': run the prompt anyway (pre-condition is advisory). 'skipPrompt': skip this prompt and advance the queue (default). 'stopWorkflow': halt execution. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "defaults.preCondition.onPass": "What to do when the pre-condition check passes (script exits 0 / returns matches). 'continue': run the prompt (default). 'skipPrompt': skip this prompt and advance the queue. 'stopWorkflow': halt execution. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "defaults.preCondition.operator": "How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "defaults.preCondition.returns": "Removed — renamed to `expected`, and 'true'/'false' are no longer mapped onto exit codes. Omit it entirely to pass on exit code 0.",
  "defaults.preCondition.script": "Shell command or path to script. Relative paths are checked in this order: execution directory, workspace root, `.ctrlyoke/`, then `~/.ctrlyoke/scripts/`.",
  "defaults.preCondition.shell": "Pin the shell that runs this script's inline text. Used only when `script` is inline text rather than a path to a script file with a known extension. Free-form executable name or path, e.g. \"pwsh\", \"bash\", \"cmd\". Overrides the `terminal.shellExecutable` setting for this one script; falls back to it, then platform auto-detect, when omitted. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "defaults.preCondition.timeoutSec": "Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "defaults.priorContext": "Default priorContext for every step that doesn't set its own.",
  "defaults.priorContext.previous": "How many of the most recent earlier outputs to include",
  "defaults.priorContext[]": "1-based prompt number",
  "defaults.resumeSession": "Default for whether a step continues an earlier step's conversation instead of starting a new session. With no sessionId, a step continues the most recent earlier step on the same harness; the first step always starts a new session. Workflows and individual steps can override this, e.g. set resumeSession: false at the workflow level for loops whose steps must each start fresh.",
  "defaults.sandbox": "Default terminal-command containment for workflows and steps that omit sandbox. `false` (the default) turns each harness's sandbox off, `true` turns it on where the harness supports it and skips the others with a warning, and `null` passes no sandbox flags so each harness's own settings apply. A workspace-scope value that is less contained than your user value (`false` or `null` while yours is `true`, or `false` while yours is `null`) takes effect only after you approve that exact value on this machine, through the VS Code prompt or `ctrlyoke trust-workspace-settings`; until then the user value applies.",
  "defaults.sandboxMode": "How strict `sandbox: true` is for workflows and steps that omit sandboxMode. Replaces `permissions.codexSandboxMode`. A workspace-scope `workspace-write` while your user value is `read-only` takes effect only after you approve it on this machine, through the VS Code prompt or `ctrlyoke trust-workspace-settings`; until then the user value applies.",
  "defaults.secrets": "Default secret environment-variable names inherited by workflows that set no secrets of their own. Values are resolved by the execution host and never stored in workflow definitions.",
  "defaults.skills": "Default portable ctrlyoke workflow skill attachments for new workflows. Native harness skill discovery is managed separately by the Agents & Skills settings page and does not determine workflow skill support.",
  "defaults.toolPermissions": "Default tool permission settings for prompt execution. In auto mode, the harness's own safety judge approves or blocks each request; the deny list always blocks, while the allow list pre-approves tools without limiting what runs. Unsupported harnesses run with custom tool permissions and report a warning. Codex auto review can approve sandbox escalations. `headlessApprovals` controls human approval requests on headless Claude Code and Qwen Code steps, Codex CLI 0.146.0+ steps, Copilot CLI 1.0.112+ ACP requests in `custom` mode, and OpenCode 2.3.0+ plugin requests when using its private standalone server; OpenCode 1 and OpenCode 2 versions before 2.3.0 continue to reject these requests. Copilot `auto` remains on its assisted-approval path. `headlessApprovalTimeoutSec` bounds the dashboard wait. Allowed Tools and Denied Tools are supported by Copilot CLI, Claude CLI, Qwen Code, OpenCode, and Antigravity; Qwen is inline granular support, OpenCode uses OPENCODE_CONFIG_CONTENT without writing a workspace opencode.json, and Antigravity cannot translate web search or subagent tools. Codex has no allow list and does NOT ENFORCE Allowed Tools; of Denied Tools it enforces only `mcp__<server>__<tool>` entries for MCP servers the workflow attaches. While a list is still the shipped default, a harness that can't enforce it reports an information note rather than a compatibility warning. A workspace-scope value that grants more than your user value (a broader mode, an allowed tool your custom list lacks, a denied tool removed, or `none`/`null` while yours is managed) takes effect only after you approve that exact value on this machine, through the VS Code prompt or `ctrlyoke trust-workspace-settings`; until then the user value applies. A workspace value that only narrows permissions applies without asking.",
  "defaults.toolPermissions.allowedTools": "Tool patterns to allow (used in custom mode). Supported by Copilot CLI, Claude CLI, Qwen Code, OpenCode, and Antigravity. Qwen uses inline granular support. OpenCode delivers permissions through OPENCODE_CONFIG_CONTENT and writes no workspace opencode.json. Antigravity cannot translate web search or subagent tools, or allow a command chain piecemeal. Codex has no allow list, so Allowed Tools are NOT ENFORCED there; its sandbox and approval modes decide what runs.",
  "defaults.toolPermissions.deniedTools": "Tool patterns to deny (takes precedence over allow list). Supported by Copilot CLI, Claude CLI, Qwen Code, OpenCode, and Antigravity. Qwen uses inline granular support. OpenCode delivers permissions through OPENCODE_CONFIG_CONTENT and writes no workspace opencode.json. Antigravity cannot translate web search, subagent, or list/search denials. Codex enforces only `mcp__<server>__<tool>` entries for MCP servers the workflow attaches, passed as that server's `disabled_tools`; it does NOT ENFORCE shell or other tool patterns.",
  "defaults.toolPermissions.headlessApprovalTimeoutSec": "Maximum time in seconds to wait for a dashboard response to a headless approval request. Qwen Code may impose a lower limit on older versions.",
  "defaults.toolPermissions.headlessApprovals": "How a headless step handles a tool approval request. `deny` answers immediately; `ask` publishes a request to connected dashboards and denies if no dashboard can answer. Applies to Claude Code `custom` requests and `auto` judge escalations, Qwen Code approval requests, Codex CLI 0.146.0+ command, file-change and permission requests, Copilot CLI 1.0.112+ ACP requests in `custom` mode, and OpenCode 2.3.0+ plugin requests when using its private standalone server. OpenCode 1 and OpenCode 2 versions before 2.3.0 continue to reject headless approval requests; an explicit `--server` also disables the per-process control channel. Copilot `auto` stays on its assisted-approval path and does not use this ACP channel. No allow-always option is offered.",
  "defaults.toolPermissions.mode": "Permission mode. 'dangerouslyAllowAll' bypasses all restrictions. 'allowAll' auto-grants all but respects the deny list. 'auto' lets the harness's own safety judge approve or block each request; the deny list always blocks, while the allow list pre-approves tools without limiting what runs. Unsupported harnesses run with custom tool permissions and report a warning. Codex auto review can approve sandbox escalations. 'custom' uses allowedTools + deniedTools. 'none' passes no permission flags at all — it does not deny tools; the harness applies whatever permissions are configured in its own local settings (e.g. ~/.claude/settings.json, Copilot CLI config). Not substituted: This structural field or identity value stays as authored.",
  "defaults.usageGuard": "Quota guard that new workflows start with, and that a workflow file (or sub-workflow) setting no `usageGuard` of its own gets when it is loaded; changing it does not change workflows already created. Before each prompt step starts, the run pauses at its boundary (or moves the step to a `fallbackHarnesses` entry) when the step's harness has a fresh quota window at or above `pauseAtPercentUsed`. `null` (the default) turns the guard off; a workflow's own `usageGuard: null` turns it off over this default.",
  "defaults.usageGuard.fallbackHarnesses": "Harnesses to move a step to instead of pausing, tried in order. A fallback is used only when it is not the step's own harness, is ready, has no fresh quota window at or above the threshold (missing or stale quota counts as room), and offers a model of the same family as the step's model, such as Copilot's `claude-opus-5.5` for Claude Code's `opus`. The first model of that family in the fallback's model list is used. A step with no model, or a model with no known family, never falls back, and a step that would resume a session never falls back. The move applies to that dispatch and its retries only; the workflow is not edited, and the step's run record shows the harness and model that ran. In a parallel group each member falls back on its own, and the group pauses if any member over the threshold can't. When no fallback qualifies, the run pauses.",
  "defaults.usageGuard.pauseAtPercentUsed": "Pause when a fresh quota window is at or above this percentage used.",
  "defaults.usageGuard.resumeAtReset": "The host that owns the run resumes it about a minute after the window resets.",
  "defaults.worktree": "Default worktree behavior for workflows that omit a root worktree value. Uses the same false, shorthand, and object forms as workflow worktree; an inherited value degrades to ordinary execution when the workspace is not eligible. A workspace-scope value with a `setup` command or path-form `directory` takes effect only after you approve that exact value on this machine, through the VS Code prompt or `ctrlyoke trust-workspace-settings`; until then the user value applies. A bare-name directory applies without asking. A value without setup or a path directory, or one whose setup command and path directory match your user value's, applies without asking.",
  "defaults.worktree.base": "Optional Git ref resolved to a commit when the worktree is created.",
  "defaults.worktree.branch": "Local Git branch name for the named worktree.",
  "defaults.worktree.directory": "Optional long-lived directory for this named worktree, so one directory can hold different branches over time. Use an absolute path, a ~-prefixed path, or a bare name with no slash or backslash; relative paths containing separators are rejected. A bare name reuses the registered linked worktree whose directory has that exact name (or the directory ctrlyoke derived for a branch of that name); otherwise ctrlyoke creates the directory as `<worktree root>/<name>`, with no hash suffix, or as `<worktrees.root>/<repository>-<hash>/<name>` when the shared `worktrees.root` setting is set. When `branch` differs from the branch the directory holds, ctrlyoke switches it only when it is clean and never switches it back. Omit to derive the directory from the branch.",
  "defaults.worktree.keep": "Keeps the managed worktree directory after the run instead of removing it. Without it, appending a follow-up prompt recreates the directory from the branch; ignored files such as node_modules are gone and the setup command runs again, so a long setup pays that cost on every append. Removing the directory also ends filesystem undo for that run. Not substituted: This structural field or identity value stays as authored.",
  "defaults.worktree.merge": "Merge the managed branch into the captured source checkout after the run. Not substituted: This structural field or identity value stays as authored.",
  "defaults.worktree.mode": "Always `managed`: a fresh worktree and branch for each run.",
  "defaults.worktree.setup": "Optional setup command run after a new managed worktree is created. Setup is outside the step-scoped errorBehavior policy: it runs before any step is in flight, so a non-succeeded setup blocks the worktree and the next Run re-runs it; a succeeded outcome is skipped.",
  "definitionRevision": "Monotonic optimistic-concurrency counter, bumped on every definition-changing edit and not on runtime-only writes. Starts at 1; each promoted run restarts its own sequence at 1 (working files only).",
  "diagnostics": "Logging and diagnostic output settings.",
  "diagnostics.logRawCliOutput": "Log raw CLI output to the extension output channel.",
  "diagnostics.verboseLogging": "Enable verbose diagnostic logging for troubleshooting.",
  "enabled": "Whether this step executes. A whole-value {{name}} placeholder is coerced to boolean and validated at run start.",
  "endCondition": "End condition validation to run after this prompt completes. On a step, null (None in the step properties) disables the inherited workflow end condition, even if the workflow defines one. Omitting this field inherits the workflow-level end condition (if any).",
  "endCondition.compareSource": "Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "endCondition.env": "Environment map consumed by the script process. Secret references are allowed only as ${secret:NAME} values.",
  "endCondition.expected": "Value the compare source is compared against. Omit it to pass when the script exits 0 — there is no boolean form, and 'true'/'false' are not accepted as exit-code values. Omitting it while `compareSource` or `operator` states a comparison is allowed but ignores that comparison and still falls back to exit code 0; the dashboard flags this as a warning rather than refusing the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "endCondition.ignoreCase": "Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "endCondition.maxRetries": "Maximum number of retry attempts. `-1` means unlimited. 0 means no retries by default, or 1-100 for a specific limit. When onPass or onFail is 'retry' and this field is omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "endCondition.mcpLiteralEnvKeys": "Internal provenance for MCP supplied literal env values.",
  "endCondition.onFail": "What to do when end condition fails. 'retry': re-run the AI prompt (up to maxRetries times); if retryPrompt is omitted, a fallback prompt includes the expected and actual values and script output. When maxRetries is omitted, one retry is allowed. 'continue': advance to the next step even if validation fails. 'stopWorkflow': halt execution at the first failure, even when retryPrompt is set. When onFail is omitted, a retryPrompt with a non-zero maxRetries (on the condition or in defaults.endCondition.maxRetries) retries before stopping; without one the workflow stops. An explicit onFail always wins over retryPrompt. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "endCondition.onPass": "What to do when the end condition passes. 'continue': advance to the next step (default). 'retry': re-run the step's prompt while the condition keeps passing, up to maxRetries; exhausting the retries advances to the next step. A failure during the loop is handled by onFail. 'stopWorkflow': halt execution immediately. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "endCondition.operator": "How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "endCondition.params": "Values for the preset's declared environment parameters.",
  "endCondition.passRetryPrompt": "Template for the prompt sent after the end condition passes and onPass is 'retry'. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource); both prefixes are substituted on a pass retry. If omitted, the step's own prompt is re-sent.",
  "endCondition.resumeSessionOnRetry": "Whether retries continue in the same session. Default: true (retries resume the existing session for context continuity). Set to false to start a fresh session for each retry.",
  "endCondition.retryPrompt": "Template for retry prompt. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource). $preCondition:* works in the step and retry prompts; $endCondition:* is only available in the retry prompt.",
  "endCondition.returns": "Removed — renamed to `expected`, and 'true'/'false' are no longer mapped onto exit codes. Omit it entirely to pass on exit code 0.",
  "endCondition.script": "Shell command or path to script. Relative paths are checked in this order: execution directory, workspace root, `.ctrlyoke/`, then `~/.ctrlyoke/scripts/`.",
  "endCondition.shell": "Pin the shell that runs this script's inline text. Used only when `script` is inline text rather than a path to a script file with a known extension. Free-form executable name or path, e.g. \"pwsh\", \"bash\", \"cmd\". Overrides the `terminal.shellExecutable` setting for this one script; falls back to it, then platform auto-detect, when omitted. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "endCondition.timeoutSec": "Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "endCondition.use": "Name of the workflow condition preset.",
  "env": "Environment map consumed by the script process. Secret references are allowed only as ${secret:NAME} values.",
  "errorBehavior": "Internal-error policy for every step phase: pre-conditions, prompts/harnesses, end-conditions, and script steps. Resolves prompt → workflow → the `defaults.errorBehavior` setting. Worktree setup is outside this policy: setup runs before any step is in flight, so a non-succeeded setup blocks the worktree and the next Run is the recovery gesture. Use null to explicitly disable an inherited policy.",
  "errorBehavior.maxRetries": "Maximum retry attempts when onError is retry or retryPhase. When omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "errorBehavior.onError": "What to do when a step phase cannot run or otherwise encounters an internal error. 'stopWorkflow': fail the step and stop the workflow (default). 'retry': re-run the whole step from its pre-condition, starting a fresh harness session; a harness error while sending an end-condition retry prompt also restarts the whole step. 'retryPhase': re-run only the phase that errored — an errored end-condition re-runs just its script against the existing response without another AI call, and a failed prompt is re-sent in a fresh harness session without re-running the pre-condition; if an end-condition retry prompt send fails, that retry prompt is resent in the existing session when available, otherwise a fresh session. For pre-conditions and script steps, retryPhase behaves like retry. 'continue': proceed as if the phase had not errored and record a warning. Each phase keeps its own retry count. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "errorBehavior.retryDelaySec": "Delay before retrying, in seconds. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "execution": "Execution settings.",
  "execution.autoDeleteTempFiles": "Automatically delete categorized prompt temp files after execution. Set to false to retain files in .ctrlyoke/temp/ for debugging.",
  "execution.closeTerminalOnComplete": "Automatically close the interactive terminal when execution completes. Turning this on disables `execution.reuseRunningTerminal`.",
  "execution.contextResolutionFailure": "How to handle a declared reference that fails to resolve: a missing/invalid secret (!NAME), an unknown skill (/skill:) or MCP server (/mcp:), an unresolved @file/@dir/#selection/#sym reference, or an unresolved ~diff/~staged/~stash/~<hash> git reference. 'warn' (default) reports a diagnostic and lets the step run anyway. 'fail' stops the step before the harness spawns, naming the unresolved reference.",
  "execution.ctrlyokeMcpMode": "Whether ctrlyoke's own MCP server is attached natively or replaced with the built-in MCP tools skill. Only affects ctrlyoke's server, not other MCP servers configured in a workflow.",
  "execution.inlineGeneratedPromptOnStdin": "Inline generated prompt sections into the first message for headless harnesses that support it. Turn off to use categorized temporary files and references.",
  "execution.maxPromptTimeoutSec": "Maximum time in seconds for one harness prompt to complete. A finite value stops the prompt when its execution budget expires; `-1` disables the prompt timeout.",
  "execution.regexTimeoutSec": "Maximum time in seconds for each `matches` regex comparison. A timeout is an evaluation error handled by the step's `errorBehavior`.",
  "execution.reuseRunningTerminal": "When true, a step that resumes a session whose terminal is still open types its prompt into that running terminal instead of restarting the harness with a resume, which is faster. Interactive steps only, and only when the step's start-up properties (model, tool permissions, hooks, MCP servers, additional args, secrets) match the running process; otherwise a new process starts. Whether terminals stay open after a step is set by `execution.closeTerminalOnComplete`, so this has no effect while that is on.",
  "execution.scriptTimeoutSec": "Maximum time in seconds for pre-condition, end-condition, and script-step scripts, and for a worktree's setup command, to run. This setting must be greater than zero and has no unlimited value. A script's own `timeoutSec` (in seconds) overrides it.",
  "executionMode": "Where this step runs. 'interactive' uses a live PTY/TUI; 'headless' runs in the background with output in the Output panel. Pre/end-condition scripts always run headless. Omitting this field inherits the workflow/global default. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "expected": "Value the compare source is compared against. Omit it to pass when the script exits 0 — there is no boolean form, and 'true'/'false' are not accepted as exit-code values. Omitting it while `compareSource` or `operator` states a comparison is allowed but ignores that comparison and still falls back to exit code 0; the dashboard flags this as a warning rather than refusing the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "finalStep": "A step that always runs after all queued prompts complete. Can be an AI prompt or a script step. If mcpServers includes \"ctrlyoke\" and the finalStep appends prompts, those prompts run before finalStep executes again. Working files store resolved harness/model/session metadata on finalStep._runtime; workflow phase/status remains in the root _runtime.finalStep block.",
  "finalStep._runtime": "Per-prompt runtime execution metadata (optional, added automatically during execution). Not substituted: This structural field or identity value stays as authored.",
  "finalStep._runtime.additionalArgs": "Additional CLI flags appended to ctrlyoke's standard argument set. ctrlyoke continues to manage model, permissions, workspace dirs, and session flags normally. Tokens are injected before the tool permission args. Applies to all harnesses (copilot-cli, claude-cli, codex-cli, opencode-cli, qwen-cli, antigravity-cli). Flags are harness-specific, so workflow-level additionalArgs apply only to steps that run on the workflow's harness; a step on another harness that omits additionalArgs uses that harness's defaults.additionalArgs setting. On a step, null (None in the step properties) disables additional args even if the workflow or settings define some. Example: \"--effort high --max-turns 10\"",
  "finalStep._runtime.agent": "Portable ctrlyoke prompt attachment. Specify ONLY the agent name without file extensions (e.g., 'ctrlyoke-workflow-composer' for file 'ctrlyoke-workflow-composer.agent.md'). ctrlyoke attaches the agent's content to the prompt wrapped in <agentInstructions> tags, so it works the same on every harness. Native harness agent discovery is managed separately in the Agents & Skills settings page and does not determine workflow agent support. On a step, null (None in the step properties) disables the agent inherited from the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "finalStep._runtime.childRunRef": "Run reference of the child run, used to locate its output and history.",
  "finalStep._runtime.childWorkflowKey": "Lineage key of the child run.",
  "finalStep._runtime.completedAt": "Timestamp when this prompt completed execution (set for all terminal states, not just successful completion)",
  "finalStep._runtime.contextWindowSize": "Context window size in tokens, captured from the last completed output",
  "finalStep._runtime.contextWindowUsed": "Context window tokens in use, captured from the last completed output",
  "finalStep._runtime.elapsed": "Completed prompt duration in seconds",
  "finalStep._runtime.endCondition": "End condition validation to run after this prompt completes. On a step, null (None in the step properties) disables the inherited workflow end condition, even if the workflow defines one. Omitting this field inherits the workflow-level end condition (if any).",
  "finalStep._runtime.endCondition.compareSource": "Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep._runtime.endCondition.env": "Environment map consumed by the script process. Secret references are allowed only as ${secret:NAME} values.",
  "finalStep._runtime.endCondition.expected": "Value the compare source is compared against. Omit it to pass when the script exits 0 — there is no boolean form, and 'true'/'false' are not accepted as exit-code values. Omitting it while `compareSource` or `operator` states a comparison is allowed but ignores that comparison and still falls back to exit code 0; the dashboard flags this as a warning rather than refusing the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "finalStep._runtime.endCondition.ignoreCase": "Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep._runtime.endCondition.maxRetries": "Maximum number of retry attempts. `-1` means unlimited. 0 means no retries by default, or 1-100 for a specific limit. When onPass or onFail is 'retry' and this field is omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep._runtime.endCondition.mcpLiteralEnvKeys": "Internal provenance for MCP supplied literal env values.",
  "finalStep._runtime.endCondition.onFail": "What to do when end condition fails. 'retry': re-run the AI prompt (up to maxRetries times); if retryPrompt is omitted, a fallback prompt includes the expected and actual values and script output. When maxRetries is omitted, one retry is allowed. 'continue': advance to the next step even if validation fails. 'stopWorkflow': halt execution at the first failure, even when retryPrompt is set. When onFail is omitted, a retryPrompt with a non-zero maxRetries (on the condition or in defaults.endCondition.maxRetries) retries before stopping; without one the workflow stops. An explicit onFail always wins over retryPrompt. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep._runtime.endCondition.onPass": "What to do when the end condition passes. 'continue': advance to the next step (default). 'retry': re-run the step's prompt while the condition keeps passing, up to maxRetries; exhausting the retries advances to the next step. A failure during the loop is handled by onFail. 'stopWorkflow': halt execution immediately. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep._runtime.endCondition.operator": "How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep._runtime.endCondition.params": "Values for the preset's declared environment parameters.",
  "finalStep._runtime.endCondition.passRetryPrompt": "Template for the prompt sent after the end condition passes and onPass is 'retry'. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource); both prefixes are substituted on a pass retry. If omitted, the step's own prompt is re-sent.",
  "finalStep._runtime.endCondition.resumeSessionOnRetry": "Whether retries continue in the same session. Default: true (retries resume the existing session for context continuity). Set to false to start a fresh session for each retry.",
  "finalStep._runtime.endCondition.retryPrompt": "Template for retry prompt. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource). $preCondition:* works in the step and retry prompts; $endCondition:* is only available in the retry prompt.",
  "finalStep._runtime.endCondition.returns": "Removed — renamed to `expected`, and 'true'/'false' are no longer mapped onto exit codes. Omit it entirely to pass on exit code 0.",
  "finalStep._runtime.endCondition.script": "Shell command or path to script. Relative paths are checked in this order: execution directory, workspace root, `.ctrlyoke/`, then `~/.ctrlyoke/scripts/`.",
  "finalStep._runtime.endCondition.shell": "Pin the shell that runs this script's inline text. Used only when `script` is inline text rather than a path to a script file with a known extension. Free-form executable name or path, e.g. \"pwsh\", \"bash\", \"cmd\". Overrides the `terminal.shellExecutable` setting for this one script; falls back to it, then platform auto-detect, when omitted. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "finalStep._runtime.endCondition.timeoutSec": "Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep._runtime.endCondition.use": "Name of the workflow condition preset.",
  "finalStep._runtime.errorBehavior": "Internal-error policy for every step phase: pre-conditions, prompts/harnesses, end-conditions, and script steps. Resolves prompt → workflow → the `defaults.errorBehavior` setting. Worktree setup is outside this policy: setup runs before any step is in flight, so a non-succeeded setup blocks the worktree and the next Run is the recovery gesture. Use null to explicitly disable an inherited policy.",
  "finalStep._runtime.errorBehavior.maxRetries": "Maximum retry attempts when onError is retry or retryPhase. When omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep._runtime.errorBehavior.onError": "What to do when a step phase cannot run or otherwise encounters an internal error. 'stopWorkflow': fail the step and stop the workflow (default). 'retry': re-run the whole step from its pre-condition, starting a fresh harness session; a harness error while sending an end-condition retry prompt also restarts the whole step. 'retryPhase': re-run only the phase that errored — an errored end-condition re-runs just its script against the existing response without another AI call, and a failed prompt is re-sent in a fresh harness session without re-running the pre-condition; if an end-condition retry prompt send fails, that retry prompt is resent in the existing session when available, otherwise a fresh session. For pre-conditions and script steps, retryPhase behaves like retry. 'continue': proceed as if the phase had not errored and record a warning. Each phase keeps its own retry count. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep._runtime.errorBehavior.retryDelaySec": "Delay before retrying, in seconds. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep._runtime.executionMode": "Where this step runs. 'interactive' uses a live PTY/TUI; 'headless' runs in the background with output in the Output panel. Pre/end-condition scripts always run headless. Omitting this field inherits the workflow/global default. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep._runtime.failureKind": "Structured classification of the last failure for this step.",
  "finalStep._runtime.failureMessage": "Human-readable message describing the last harness/session failure.",
  "finalStep._runtime.harness": "Harness to use for this prompt. Determines which AI CLI executes the prompt. Optional - defaults to the `defaults.harness` setting.",
  "finalStep._runtime.hooks": "User-defined hooks run alongside ctrlyoke's completion-detection hooks. Supported events vary by harness; unsupported events are silently skipped.",
  "finalStep._runtime.hooks[].command": "Command to execute. Resolved relative to workspace root if not absolute.",
  "finalStep._runtime.hooks[].env": "Each hook receives only its own env values, merged over the harness environment when it runs. These values are not added to the harness process environment, but are written to a per-step temp file readable by the local user, so they are not hidden from a model with shell access. Secret references are allowed only as ${secret:NAME} values.",
  "finalStep._runtime.hooks[].event": "Logical hook event. Unsupported events for the active harness are silently skipped. 'stop' maps to Stop (Claude/Qwen/Antigravity), Stop (Codex), agentStop (Copilot). 'notification' maps to Notification (Claude/Qwen), notification (Copilot), and is n/a for Codex/Antigravity/OpenCode.",
  "finalStep._runtime.hooks[].timeoutSec": "Maximum time a user hook may run, in seconds. Applied by Copilot, Claude Code, Codex, Qwen Code, Antigravity, and OpenCode; harnesses that do not support per-hook timeouts use their own limit.",
  "finalStep._runtime.mcpServers": "MCP servers to attach to the harness for this prompt/workflow. Registry IDs resolve against ctrlyoke's managed MCP registry. Include \"ctrlyoke\" to let the harness append steps through ctrlyoke's MCP server (a dynamic workflow). Use /mcp:<server-id> in the prompt to force-attach a managed server; an inline reference wins over null, which otherwise explicitly disables inherited servers. Not substituted: Entries launch programs and carry authored secret grants.",
  "finalStep._runtime.mcpServers[]": "A well-known MCP server ID, a user-defined server configuration, or the built-in `ctrlyoke` server with optional deniedTools. For the built-in server, deniedTools lists bare tool names to disable (for example, [\"append_step\"]).",
  "finalStep._runtime.mcpServers[].args": "Arguments to pass to the command (stdio servers only)",
  "finalStep._runtime.mcpServers[].autoApprove": "Tools to auto-approve from this MCP server: true = all tools, string[] = tool names. For Copilot CLI, server IDs must not match built-in permission kinds or contain whitespace, parentheses, or commas, and tool names must not contain parentheses or commas.",
  "finalStep._runtime.mcpServers[].command": "Command to run the MCP server process (stdio servers, e.g. \"npx\" or \"node\")",
  "finalStep._runtime.mcpServers[].deniedTools": "Tool names from this server to deny at execution time. Use bare tool names without the mcp__<serverid>__ prefix (e.g. [\"append_step\"]). Translated to mcp__<id>__<tool> deny patterns and merged into the harness permission args. Supported on harnesses that accept tool deny patterns.",
  "finalStep._runtime.mcpServers[].description": "Human-readable description shown in MCP Manager. ctrlyoke-only metadata — deliberately omitted by every harness export path so it never leaks an unrecognized key into an external tool's native config file.",
  "finalStep._runtime.mcpServers[].env": "Environment variables for the server process (stdio servers only)",
  "finalStep._runtime.mcpServers[].headers": "HTTP headers to send with every request (remote servers only, e.g. { \"Authorization\": \"Bearer token\" }). Secret references are allowed as ${secret:NAME} values.",
  "finalStep._runtime.mcpServers[].id": "Unique server identifier",
  "finalStep._runtime.mcpServers[].transport": "Transport protocol for remote servers. Defaults to \"streamable-http\".",
  "finalStep._runtime.mcpServers[].url": "Remote endpoint URL for streamable-http or SSE servers (e.g. \"https://mcp.example.com\")",
  "finalStep._runtime.model": "AI model to use for this prompt. Model IDs are harness-specific, so a workflow-level model applies only to steps that run on the workflow's harness; a step on another harness that omits model uses that harness's defaults.models setting. Some harnesses replace a model they don't support with their default and log a warning, while others pass it through and the harness CLI may reject it. 'none' (None (harness default) in the dashboard) passes no model flag, so the harness CLI uses its own configured default model; it is also the out-of-the-box defaults.models value for every harness. Use it as well when you pass the model yourself in additionalArgs (e.g. a custom Bedrock model string). Optional - defaults to the harness's defaults.models setting.",
  "finalStep._runtime.preCondition": "Script gate that runs before the prompt. Determines whether to run the prompt, skip it, or stop the workflow. When set at workflow level, all prompts inherit it unless overridden. On a step, null (None in the step properties) disables an inherited pre-condition.",
  "finalStep._runtime.preCondition.compareSource": "Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep._runtime.preCondition.env": "Environment map consumed by the script process. Secret references are allowed only as ${secret:NAME} values.",
  "finalStep._runtime.preCondition.expected": "Value the compare source is compared against. Omit it to pass when the script exits 0 — there is no boolean form, and 'true'/'false' are not accepted as exit-code values. Omitting it while `compareSource` or `operator` states a comparison is allowed but ignores that comparison and still falls back to exit code 0; the dashboard flags this as a warning rather than refusing the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "finalStep._runtime.preCondition.ignoreCase": "Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep._runtime.preCondition.maxRetries": "Maximum number of retry attempts. `-1` means unlimited. 0 means no retries by default, or 1-100 for a specific limit. When onPass or onFail is 'retry' and this field is omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep._runtime.preCondition.mcpLiteralEnvKeys": "Internal provenance for MCP supplied literal env values.",
  "finalStep._runtime.preCondition.onFail": "What to do when the pre-condition check fails. 'continue': run the prompt anyway (pre-condition is advisory). 'skipPrompt': skip this prompt and advance the queue (default). 'stopWorkflow': halt execution. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep._runtime.preCondition.onPass": "What to do when the pre-condition check passes (script exits 0 / returns matches). 'continue': run the prompt (default). 'skipPrompt': skip this prompt and advance the queue. 'stopWorkflow': halt execution. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep._runtime.preCondition.operator": "How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep._runtime.preCondition.params": "Values for the preset's declared environment parameters.",
  "finalStep._runtime.preCondition.passRetryPrompt": "Template for the prompt sent after the end condition passes and onPass is 'retry'. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource); both prefixes are substituted on a pass retry. If omitted, the step's own prompt is re-sent.",
  "finalStep._runtime.preCondition.retryPrompt": "Template for retry prompt. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource). $preCondition:* works in the step and retry prompts; $endCondition:* is only available in the retry prompt.",
  "finalStep._runtime.preCondition.returns": "Removed — renamed to `expected`, and 'true'/'false' are no longer mapped onto exit codes. Omit it entirely to pass on exit code 0.",
  "finalStep._runtime.preCondition.script": "Shell command or path to script. Relative paths are checked in this order: execution directory, workspace root, `.ctrlyoke/`, then `~/.ctrlyoke/scripts/`.",
  "finalStep._runtime.preCondition.shell": "Pin the shell that runs this script's inline text. Used only when `script` is inline text rather than a path to a script file with a known extension. Free-form executable name or path, e.g. \"pwsh\", \"bash\", \"cmd\". Overrides the `terminal.shellExecutable` setting for this one script; falls back to it, then platform auto-detect, when omitted. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "finalStep._runtime.preCondition.timeoutSec": "Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep._runtime.preCondition.use": "Name of the workflow condition preset.",
  "finalStep._runtime.priorContext": "Controls injection of prior prompt outputs into this prompt's text before sending to the AI. 'all' injects all prior queue prompt outputs; 'previous' injects the immediately preceding queue prompt output; 'none' disables injection; 'finalStepAll' injects all previous final-step pass outputs; 'finalStepPrevious' injects the immediately preceding final-step pass output; { previous: N } injects the last N queue outputs before this prompt; an array of integers ([1, 3]) injects specific prompts by 1-based index; or { workflow, run? } imports resolved output from a completed run of another workflow in this workspace. 'workflow' accepts the workflow's name, workflow key, or key without its timestamp suffix; 'run' is an optional run number or stable run reference. When 'run' is omitted, the workflow's latest completed run is used. Addresses never contain local paths. When omitted, no context is injected. Note: combining with resumeSession:true may duplicate context (accepted limitation). Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "finalStep._runtime.priorContext.parent": "Which of the parent workflow's outputs to include, chosen like a same-run priorContext: a keyword, step numbers in the parent's own numbering, or { previous: N }. It does not take another run or a nested { parent }.",
  "finalStep._runtime.priorContext.parent.previous": "How many of the most recent earlier outputs to include",
  "finalStep._runtime.priorContext.parent[]": "1-based prompt number",
  "finalStep._runtime.priorContext.previous": "How many of the most recent earlier outputs to include",
  "finalStep._runtime.priorContext.run": "Which run of the workflow to import: its number, or its run reference. Omit it to use the workflow's latest completed run, which moves on as new runs complete. A run named here cannot be deleted while a workflow references it. A string placeholder resolves at dispatch and must become an integer or stable run reference.",
  "finalStep._runtime.priorContext.workflow": "The workflow to import from, in this workspace: its workflow key (Copy Workflow Key in the workflow list's context menu), its name, or its key without the timestamp suffix. Names are matched case-insensitively, and a name shared by several workflows is an error at execution, so use the key to be exact.",
  "finalStep._runtime.priorContextDetail": "How much prior output to include. 'full' includes the complete bounded transcript; 'summary' includes the authored prompt head, changed files, and text tail. Resolves prompt → workflow. Inline :summary references ($previous:summary, $step:summary:1,3) select summary for that reference. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep._runtime.priorContext[]": "1-based prompt number",
  "finalStep._runtime.resolvedWorkflowPath": "Absolute path the workflow reference resolved to when the child launched.",
  "finalStep._runtime.resumeSession": "Whether this step continues an earlier step's conversation instead of starting a new session. When omitted, a step inherits the workflow's value and a workflow inherits the `defaults.resumeSession` setting (default: true). Without a sessionId, a resuming step continues the most recent earlier step on the same harness, skipping steps that ran on other harnesses; the first step always starts a new session. Set false where each step must start fresh, such as orchestrated loops whose steps are self-contained. Retries continue in the same session by default; set endCondition.resumeSessionOnRetry=false to start a fresh session for each retry. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep._runtime.retryCount": "Number of retry attempts for this prompt",
  "finalStep._runtime.rewoundFailure": "Set when a failed step was rewound to pending, so its earlier history stays owned by this queue position.",
  "finalStep._runtime.sandbox": "Terminal-command containment, separate from tool approval. `true` turns the harness's sandbox on: terminal commands may write only what `sandboxMode` allows. `false` (the shipped `defaults.sandbox`) turns the harness's sandbox off, overriding a sandbox you enabled in the harness's own settings: Codex gets `-s danger-full-access`, Claude Code `sandbox.enabled: false`, Copilot CLI `--no-sandbox` and Qwen Code `--sandbox=false` with `QWEN_SANDBOX=false`; Antigravity CLI and OpenCode have nothing to turn off. An organization or managed policy that forces a sandbox still wins. `null` (None) passes no sandbox flags, so the harness's own settings apply; with `toolPermissions` mode `none` it hands both axes to the harness. When absent, inherits the workflow, then `defaults.sandbox`. Network access, harness file tools and MCP servers follow each harness's own sandbox policy. Only Codex CLI and Claude Code support `true`: on Copilot CLI, Antigravity CLI, Qwen Code and OpenCode a `true` written in the workflow or step fails the step at launch, while one inherited from `defaults.sandbox` is skipped with a warning and the harness's own settings apply. Not substituted: Permission posture must match the reviewed value.",
  "finalStep._runtime.sandboxMode": "How strict `sandbox: true` is. `workspace-write` (the default) lets terminal commands write the workspace roots, approved external roots, temp directories and the harness's own caches. `read-only` lets them write none of the workspace: Codex runs `-s read-only` (which also covers its file edits), and Claude Code denies Bash writes to the workspace roots, while its built-in Write and Edit tools still follow tool permissions. Has no effect unless `sandbox` resolves to `true`. Resolves step → workflow → the `defaults.sandboxMode` setting. Not substituted: Permission posture must match the reviewed value.",
  "finalStep._runtime.secrets": "Secret environment-variable names granted to this prompt or workflow. Prompt-level secrets replace workflow-level secrets (no merging). Use null to explicitly disable an inherited grant array; inline !NAME references in prompt text remain authoritative grants. Not substituted: Secret grant approval is keyed to authored grant names.",
  "finalStep._runtime.sessionId": "Session ID for resuming CLI conversations. Can be: a string (exact CLI session ID to resume), a number (prompt reference: 1 = use session from first prompt), or the special value \"finalStep\" (resume the session established by the most recent final step execution — works on any prompt, not just the final step itself; on first pass when no final step session exists yet, a new session starts). When omitted and resumeSession=true, automatically resumes previous prompt's session. Working file runtime metadata stores the actual session ID used during execution. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "finalStep._runtime.skills": "Portable ctrlyoke prompt attachments. For skills found inside a trusted root, ctrlyoke adds the skill name, path, and description to the prompt so the harness can read the SKILL.md file when it uses the skill; skill files outside trusted roots are read and embedded. This makes workflow skills available on every harness. The Agents & Skills settings page separately manages optional harness-native discovery directories whose behavior varies by harness; native discovery does not determine workflow skills support. Prompt-level skills replace workflow-level skills (no merging). On a step, null (None in the step properties) disables inherited workflow skills; skills declared by the selected agent still attach. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "finalStep._runtime.startedAt": "Timestamp when the executor claimed this step for dispatch",
  "finalStep._runtime.stepId": "Stable internal identity for this queue step within its run",
  "finalStep._runtime.terminalFailure": "Whether a failed member remains terminal for its parallel group. False when a per-step continue policy resolved the failure.",
  "finalStep._runtime.terminalStatus": "Terminal state of this prompt. Absent or 'completed' means successful completion. 'noTurnStarted' means the harness handled submitted input without beginning an AI turn. Used to restore the correct visual status after a working file reload.",
  "finalStep._runtime.toolPermissions": "Tool permission overrides for this prompt/workflow. Resolves prompt → workflow → the `defaults.toolPermissions` setting. Set mode to 'none' to pass no permission flags and rely entirely on the harness's own local configuration; null behaves the same as mode 'none'. Not substituted: Permission posture must match the reviewed value.",
  "finalStep._runtime.toolPermissions.allowedTools": "Tool patterns to allow (used in custom mode). Supported by Copilot CLI, Claude CLI, Qwen Code, OpenCode, and Antigravity. Qwen uses inline granular support. OpenCode delivers permissions through OPENCODE_CONFIG_CONTENT and writes no workspace opencode.json. Antigravity cannot translate web search or subagent tools, or allow a command chain piecemeal. Codex has no allow list, so Allowed Tools are NOT ENFORCED there; its sandbox and approval modes decide what runs.",
  "finalStep._runtime.toolPermissions.deniedTools": "Tool patterns to deny (takes precedence over allow list). Supported by Copilot CLI, Claude CLI, Qwen Code, OpenCode, and Antigravity. Qwen uses inline granular support. OpenCode delivers permissions through OPENCODE_CONFIG_CONTENT and writes no workspace opencode.json. Antigravity cannot translate web search, subagent, or list/search denials. Codex enforces only `mcp__<server>__<tool>` entries for MCP servers the workflow attaches, passed as that server's `disabled_tools`; it does NOT ENFORCE shell or other tool patterns.",
  "finalStep._runtime.toolPermissions.headlessApprovalTimeoutSec": "Maximum time in seconds to wait for a dashboard response to a headless approval request. Qwen Code may impose a lower limit on older versions.",
  "finalStep._runtime.toolPermissions.headlessApprovals": "How a headless step handles a tool approval request. `deny` answers immediately; `ask` publishes a request to connected dashboards and denies if no dashboard can answer. Applies to Claude Code `custom` requests and `auto` judge escalations, Qwen Code approval requests, Codex CLI 0.146.0+ command, file-change and permission requests, Copilot CLI 1.0.112+ ACP requests in `custom` mode, and OpenCode 2.3.0+ plugin requests when using its private standalone server. OpenCode 1 and OpenCode 2 versions before 2.3.0 continue to reject headless approval requests; an explicit `--server` also disables the per-process control channel. Copilot `auto` stays on its assisted-approval path and does not use this ACP channel. No allow-always option is offered.",
  "finalStep._runtime.toolPermissions.mode": "Permission mode. 'dangerouslyAllowAll' bypasses all restrictions. 'allowAll' auto-grants all but respects the deny list. 'auto' lets the harness's own safety judge approve or block each request; the deny list always blocks, while the allow list pre-approves tools without limiting what runs. Unsupported harnesses run with custom tool permissions and report a warning. Codex auto review can approve sandbox escalations. 'custom' uses allowedTools + deniedTools. 'none' passes no permission flags at all — it does not deny tools; the harness applies whatever permissions are configured in its own local settings (e.g. ~/.claude/settings.json, Copilot CLI config). Not substituted: This structural field or identity value stays as authored.",
  "finalStep.additionalArgs": "Additional CLI flags appended to ctrlyoke's standard argument set. ctrlyoke continues to manage model, permissions, workspace dirs, and session flags normally. Tokens are injected before the tool permission args. Applies to all harnesses (copilot-cli, claude-cli, codex-cli, opencode-cli, qwen-cli, antigravity-cli). Flags are harness-specific, so workflow-level additionalArgs apply only to steps that run on the workflow's harness; a step on another harness that omits additionalArgs uses that harness's defaults.additionalArgs setting. On a step, null (None in the step properties) disables additional args even if the workflow or settings define some. Example: \"--effort high --max-turns 10\"",
  "finalStep.agent": "Portable ctrlyoke prompt attachment. Specify ONLY the agent name without file extensions (e.g., 'ctrlyoke-workflow-composer' for file 'ctrlyoke-workflow-composer.agent.md'). ctrlyoke attaches the agent's content to the prompt wrapped in <agentInstructions> tags, so it works the same on every harness. Native harness agent discovery is managed separately in the Agents & Skills settings page and does not determine workflow agent support. On a step, null (None in the step properties) disables the agent inherited from the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "finalStep.color": "Optional authored identity colour for this step. Not substituted: This structural field or identity value stays as authored.",
  "finalStep.compareSource": "Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.enabled": "Whether this step executes. A whole-value {{name}} placeholder is coerced to boolean and validated at run start.",
  "finalStep.endCondition": "End condition validation to run after this prompt completes. On a step, null (None in the step properties) disables the inherited workflow end condition, even if the workflow defines one. Omitting this field inherits the workflow-level end condition (if any).",
  "finalStep.endCondition.compareSource": "Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.endCondition.env": "Environment map consumed by the script process. Secret references are allowed only as ${secret:NAME} values.",
  "finalStep.endCondition.expected": "Value the compare source is compared against. Omit it to pass when the script exits 0 — there is no boolean form, and 'true'/'false' are not accepted as exit-code values. Omitting it while `compareSource` or `operator` states a comparison is allowed but ignores that comparison and still falls back to exit code 0; the dashboard flags this as a warning rather than refusing the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "finalStep.endCondition.ignoreCase": "Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.endCondition.maxRetries": "Maximum number of retry attempts. `-1` means unlimited. 0 means no retries by default, or 1-100 for a specific limit. When onPass or onFail is 'retry' and this field is omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.endCondition.mcpLiteralEnvKeys": "Internal provenance for MCP supplied literal env values.",
  "finalStep.endCondition.onFail": "What to do when end condition fails. 'retry': re-run the AI prompt (up to maxRetries times); if retryPrompt is omitted, a fallback prompt includes the expected and actual values and script output. When maxRetries is omitted, one retry is allowed. 'continue': advance to the next step even if validation fails. 'stopWorkflow': halt execution at the first failure, even when retryPrompt is set. When onFail is omitted, a retryPrompt with a non-zero maxRetries (on the condition or in defaults.endCondition.maxRetries) retries before stopping; without one the workflow stops. An explicit onFail always wins over retryPrompt. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.endCondition.onPass": "What to do when the end condition passes. 'continue': advance to the next step (default). 'retry': re-run the step's prompt while the condition keeps passing, up to maxRetries; exhausting the retries advances to the next step. A failure during the loop is handled by onFail. 'stopWorkflow': halt execution immediately. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.endCondition.operator": "How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.endCondition.params": "Values for the preset's declared environment parameters.",
  "finalStep.endCondition.passRetryPrompt": "Template for the prompt sent after the end condition passes and onPass is 'retry'. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource); both prefixes are substituted on a pass retry. If omitted, the step's own prompt is re-sent.",
  "finalStep.endCondition.resumeSessionOnRetry": "Whether retries continue in the same session. Default: true (retries resume the existing session for context continuity). Set to false to start a fresh session for each retry.",
  "finalStep.endCondition.retryPrompt": "Template for retry prompt. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource). $preCondition:* works in the step and retry prompts; $endCondition:* is only available in the retry prompt.",
  "finalStep.endCondition.returns": "Removed — renamed to `expected`, and 'true'/'false' are no longer mapped onto exit codes. Omit it entirely to pass on exit code 0.",
  "finalStep.endCondition.script": "Shell command or path to script. Relative paths are checked in this order: execution directory, workspace root, `.ctrlyoke/`, then `~/.ctrlyoke/scripts/`.",
  "finalStep.endCondition.shell": "Pin the shell that runs this script's inline text. Used only when `script` is inline text rather than a path to a script file with a known extension. Free-form executable name or path, e.g. \"pwsh\", \"bash\", \"cmd\". Overrides the `terminal.shellExecutable` setting for this one script; falls back to it, then platform auto-detect, when omitted. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "finalStep.endCondition.timeoutSec": "Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.endCondition.use": "Name of the workflow condition preset.",
  "finalStep.env": "Environment map consumed by the script process. Secret references are allowed only as ${secret:NAME} values.",
  "finalStep.errorBehavior": "Internal-error policy for every step phase: pre-conditions, prompts/harnesses, end-conditions, and script steps. Resolves prompt → workflow → the `defaults.errorBehavior` setting. Worktree setup is outside this policy: setup runs before any step is in flight, so a non-succeeded setup blocks the worktree and the next Run is the recovery gesture. Use null to explicitly disable an inherited policy.",
  "finalStep.errorBehavior.maxRetries": "Maximum retry attempts when onError is retry or retryPhase. When omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.errorBehavior.onError": "What to do when a step phase cannot run or otherwise encounters an internal error. 'stopWorkflow': fail the step and stop the workflow (default). 'retry': re-run the whole step from its pre-condition, starting a fresh harness session; a harness error while sending an end-condition retry prompt also restarts the whole step. 'retryPhase': re-run only the phase that errored — an errored end-condition re-runs just its script against the existing response without another AI call, and a failed prompt is re-sent in a fresh harness session without re-running the pre-condition; if an end-condition retry prompt send fails, that retry prompt is resent in the existing session when available, otherwise a fresh session. For pre-conditions and script steps, retryPhase behaves like retry. 'continue': proceed as if the phase had not errored and record a warning. Each phase keeps its own retry count. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.errorBehavior.retryDelaySec": "Delay before retrying, in seconds. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.executionMode": "Where this step runs. 'interactive' uses a live PTY/TUI; 'headless' runs in the background with output in the Output panel. Pre/end-condition scripts always run headless. Omitting this field inherits the workflow/global default. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.expected": "Value the compare source is compared against. Omit it to pass when the script exits 0 — there is no boolean form, and 'true'/'false' are not accepted as exit-code values. Omitting it while `compareSource` or `operator` states a comparison is allowed but ignores that comparison and still falls back to exit code 0; the dashboard flags this as a warning rather than refusing the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "finalStep.harness": "Harness to use for this prompt. Determines which AI CLI executes the prompt. Optional - defaults to the `defaults.harness` setting.",
  "finalStep.hooks": "User-defined hooks run alongside ctrlyoke's completion-detection hooks. Supported events vary by harness; unsupported events are silently skipped.",
  "finalStep.hooks[].command": "Command to execute. Resolved relative to workspace root if not absolute.",
  "finalStep.hooks[].env": "Each hook receives only its own env values, merged over the harness environment when it runs. These values are not added to the harness process environment, but are written to a per-step temp file readable by the local user, so they are not hidden from a model with shell access. Secret references are allowed only as ${secret:NAME} values.",
  "finalStep.hooks[].event": "Logical hook event. Unsupported events for the active harness are silently skipped. 'stop' maps to Stop (Claude/Qwen/Antigravity), Stop (Codex), agentStop (Copilot). 'notification' maps to Notification (Claude/Qwen), notification (Copilot), and is n/a for Codex/Antigravity/OpenCode.",
  "finalStep.hooks[].timeoutSec": "Maximum time a user hook may run, in seconds. Applied by Copilot, Claude Code, Codex, Qwen Code, Antigravity, and OpenCode; harnesses that do not support per-hook timeouts use their own limit.",
  "finalStep.ignoreCase": "Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.mcpServers": "MCP servers to attach to the harness for this prompt/workflow. Registry IDs resolve against ctrlyoke's managed MCP registry. Include \"ctrlyoke\" to let the harness append steps through ctrlyoke's MCP server (a dynamic workflow). Use /mcp:<server-id> in the prompt to force-attach a managed server; an inline reference wins over null, which otherwise explicitly disables inherited servers. Not substituted: Entries launch programs and carry authored secret grants.",
  "finalStep.mcpServers[]": "A well-known MCP server ID, a user-defined server configuration, or the built-in `ctrlyoke` server with optional deniedTools. For the built-in server, deniedTools lists bare tool names to disable (for example, [\"append_step\"]).",
  "finalStep.mcpServers[].args": "Arguments to pass to the command (stdio servers only)",
  "finalStep.mcpServers[].autoApprove": "Tools to auto-approve from this MCP server: true = all tools, string[] = tool names. For Copilot CLI, server IDs must not match built-in permission kinds or contain whitespace, parentheses, or commas, and tool names must not contain parentheses or commas.",
  "finalStep.mcpServers[].command": "Command to run the MCP server process (stdio servers, e.g. \"npx\" or \"node\")",
  "finalStep.mcpServers[].deniedTools": "Tool names from this server to deny at execution time. Use bare tool names without the mcp__<serverid>__ prefix (e.g. [\"append_step\"]). Translated to mcp__<id>__<tool> deny patterns and merged into the harness permission args. Supported on harnesses that accept tool deny patterns.",
  "finalStep.mcpServers[].description": "Human-readable description shown in MCP Manager. ctrlyoke-only metadata — deliberately omitted by every harness export path so it never leaks an unrecognized key into an external tool's native config file.",
  "finalStep.mcpServers[].env": "Environment variables for the server process (stdio servers only)",
  "finalStep.mcpServers[].headers": "HTTP headers to send with every request (remote servers only, e.g. { \"Authorization\": \"Bearer token\" }). Secret references are allowed as ${secret:NAME} values.",
  "finalStep.mcpServers[].id": "Unique server identifier",
  "finalStep.mcpServers[].transport": "Transport protocol for remote servers. Defaults to \"streamable-http\".",
  "finalStep.mcpServers[].url": "Remote endpoint URL for streamable-http or SSE servers (e.g. \"https://mcp.example.com\")",
  "finalStep.model": "AI model to use for this prompt. Model IDs are harness-specific, so a workflow-level model applies only to steps that run on the workflow's harness; a step on another harness that omits model uses that harness's defaults.models setting. Some harnesses replace a model they don't support with their default and log a warning, while others pass it through and the harness CLI may reject it. 'none' (None (harness default) in the dashboard) passes no model flag, so the harness CLI uses its own configured default model; it is also the out-of-the-box defaults.models value for every harness. Use it as well when you pass the model yourself in additionalArgs (e.g. a custom Bedrock model string). Optional - defaults to the harness's defaults.models setting.",
  "finalStep.name": "Optional human-readable display label shown in the ctrlyoke dashboard. If omitted, the dashboard shows a preview of the step's prompt or script text. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "finalStep.onFail": "What to do when the script fails or its `returns` check does not match. 'continue': log a warning and advance the queue. 'stopWorkflow': halt execution (default). A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.onPass": "What to do when the script passes (exit 0 / returns matches). 'continue': advance the queue (default). 'stopWorkflow': halt execution immediately. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.operator": "How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.preCondition": "Script gate that runs before the prompt. Determines whether to run the prompt, skip it, or stop the workflow. When set at workflow level, all prompts inherit it unless overridden. On a step, null (None in the step properties) disables an inherited pre-condition.",
  "finalStep.preCondition.compareSource": "Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.preCondition.env": "Environment map consumed by the script process. Secret references are allowed only as ${secret:NAME} values.",
  "finalStep.preCondition.expected": "Value the compare source is compared against. Omit it to pass when the script exits 0 — there is no boolean form, and 'true'/'false' are not accepted as exit-code values. Omitting it while `compareSource` or `operator` states a comparison is allowed but ignores that comparison and still falls back to exit code 0; the dashboard flags this as a warning rather than refusing the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "finalStep.preCondition.ignoreCase": "Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.preCondition.maxRetries": "Maximum number of retry attempts. `-1` means unlimited. 0 means no retries by default, or 1-100 for a specific limit. When onPass or onFail is 'retry' and this field is omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.preCondition.mcpLiteralEnvKeys": "Internal provenance for MCP supplied literal env values.",
  "finalStep.preCondition.onFail": "What to do when the pre-condition check fails. 'continue': run the prompt anyway (pre-condition is advisory). 'skipPrompt': skip this prompt and advance the queue (default). 'stopWorkflow': halt execution. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.preCondition.onPass": "What to do when the pre-condition check passes (script exits 0 / returns matches). 'continue': run the prompt (default). 'skipPrompt': skip this prompt and advance the queue. 'stopWorkflow': halt execution. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.preCondition.operator": "How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.preCondition.params": "Values for the preset's declared environment parameters.",
  "finalStep.preCondition.passRetryPrompt": "Template for the prompt sent after the end condition passes and onPass is 'retry'. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource); both prefixes are substituted on a pass retry. If omitted, the step's own prompt is re-sent.",
  "finalStep.preCondition.retryPrompt": "Template for retry prompt. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource). $preCondition:* works in the step and retry prompts; $endCondition:* is only available in the retry prompt.",
  "finalStep.preCondition.returns": "Removed — renamed to `expected`, and 'true'/'false' are no longer mapped onto exit codes. Omit it entirely to pass on exit code 0.",
  "finalStep.preCondition.script": "Shell command or path to script. Relative paths are checked in this order: execution directory, workspace root, `.ctrlyoke/`, then `~/.ctrlyoke/scripts/`.",
  "finalStep.preCondition.shell": "Pin the shell that runs this script's inline text. Used only when `script` is inline text rather than a path to a script file with a known extension. Free-form executable name or path, e.g. \"pwsh\", \"bash\", \"cmd\". Overrides the `terminal.shellExecutable` setting for this one script; falls back to it, then platform auto-detect, when omitted. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "finalStep.preCondition.timeoutSec": "Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.preCondition.use": "Name of the workflow condition preset.",
  "finalStep.priorContext": "Controls injection of prior prompt outputs into this prompt's text before sending to the AI. 'all' injects all prior queue prompt outputs; 'previous' injects the immediately preceding queue prompt output; 'none' disables injection; 'finalStepAll' injects all previous final-step pass outputs; 'finalStepPrevious' injects the immediately preceding final-step pass output; { previous: N } injects the last N queue outputs before this prompt; an array of integers ([1, 3]) injects specific prompts by 1-based index; or { workflow, run? } imports resolved output from a completed run of another workflow in this workspace. 'workflow' accepts the workflow's name, workflow key, or key without its timestamp suffix; 'run' is an optional run number or stable run reference. When 'run' is omitted, the workflow's latest completed run is used. Addresses never contain local paths. When omitted, no context is injected. Note: combining with resumeSession:true may duplicate context (accepted limitation). Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "finalStep.priorContext.parent": "Which of the parent workflow's outputs to include, chosen like a same-run priorContext: a keyword, step numbers in the parent's own numbering, or { previous: N }. It does not take another run or a nested { parent }.",
  "finalStep.priorContext.parent.previous": "How many of the most recent earlier outputs to include",
  "finalStep.priorContext.parent[]": "1-based prompt number",
  "finalStep.priorContext.previous": "How many of the most recent earlier outputs to include",
  "finalStep.priorContext.run": "Which run of the workflow to import: its number, or its run reference. Omit it to use the workflow's latest completed run, which moves on as new runs complete. A run named here cannot be deleted while a workflow references it. A string placeholder resolves at dispatch and must become an integer or stable run reference.",
  "finalStep.priorContext.workflow": "The workflow to import from, in this workspace: its workflow key (Copy Workflow Key in the workflow list's context menu), its name, or its key without the timestamp suffix. Names are matched case-insensitively, and a name shared by several workflows is an error at execution, so use the key to be exact.",
  "finalStep.priorContextDetail": "How much prior output to include. 'full' includes the complete bounded transcript; 'summary' includes the authored prompt head, changed files, and text tail. Resolves prompt → workflow. Inline :summary references ($previous:summary, $step:summary:1,3) select summary for that reference. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.priorContext[]": "1-based prompt number",
  "finalStep.prompt": "The prompt text to send to the AI. Can be either: (1) Final-form prompt text with context references expanded inline before sending — use @path/to/file or @path/to/dir/ for files/directories, and #selection:path:line-line or #sym.<kind>:path:symbol:line-line for file excerpts and symbols. ctrlyoke inserts the kinded #sym.<kind>: form; hand-authored #sym:path:symbol:line-line remains valid and generic. OR (2) A file path to a .prompt.md, .md, or .txt file containing the prompt. File paths are resolved relative to the prompt file's directory, then workspace root, then .ctrlyoke directory. Absolute paths are also supported.",
  "finalStep.resumeSession": "Whether this step continues an earlier step's conversation instead of starting a new session. When omitted, a step inherits the workflow's value and a workflow inherits the `defaults.resumeSession` setting (default: true). Without a sessionId, a resuming step continues the most recent earlier step on the same harness, skipping steps that ran on other harnesses; the first step always starts a new session. Set false where each step must start fresh, such as orchestrated loops whose steps are self-contained. Retries continue in the same session by default; set endCondition.resumeSessionOnRetry=false to start a fresh session for each retry. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.returns": "Removed — renamed to `expected`, and 'true'/'false' are no longer mapped onto exit codes. Omit it entirely to pass on exit code 0.",
  "finalStep.sandbox": "Terminal-command containment, separate from tool approval. `true` turns the harness's sandbox on: terminal commands may write only what `sandboxMode` allows. `false` (the shipped `defaults.sandbox`) turns the harness's sandbox off, overriding a sandbox you enabled in the harness's own settings: Codex gets `-s danger-full-access`, Claude Code `sandbox.enabled: false`, Copilot CLI `--no-sandbox` and Qwen Code `--sandbox=false` with `QWEN_SANDBOX=false`; Antigravity CLI and OpenCode have nothing to turn off. An organization or managed policy that forces a sandbox still wins. `null` (None) passes no sandbox flags, so the harness's own settings apply; with `toolPermissions` mode `none` it hands both axes to the harness. When absent, inherits the workflow, then `defaults.sandbox`. Network access, harness file tools and MCP servers follow each harness's own sandbox policy. Only Codex CLI and Claude Code support `true`: on Copilot CLI, Antigravity CLI, Qwen Code and OpenCode a `true` written in the workflow or step fails the step at launch, while one inherited from `defaults.sandbox` is skipped with a warning and the harness's own settings apply. Not substituted: Permission posture must match the reviewed value.",
  "finalStep.sandboxMode": "How strict `sandbox: true` is. `workspace-write` (the default) lets terminal commands write the workspace roots, approved external roots, temp directories and the harness's own caches. `read-only` lets them write none of the workspace: Codex runs `-s read-only` (which also covers its file edits), and Claude Code denies Bash writes to the workspace roots, while its built-in Write and Edit tools still follow tool permissions. Has no effect unless `sandbox` resolves to `true`. Resolves step → workflow → the `defaults.sandboxMode` setting. Not substituted: Permission posture must match the reviewed value.",
  "finalStep.script": "Shell command or path to script. Relative paths are checked in this order: execution directory, workspace root, `.ctrlyoke/`, then `~/.ctrlyoke/scripts/`.",
  "finalStep.secrets": "Secret environment-variable names granted to this prompt or workflow. Prompt-level secrets replace workflow-level secrets (no merging). Use null to explicitly disable an inherited grant array; inline !NAME references in prompt text remain authoritative grants. Not substituted: Secret grant approval is keyed to authored grant names.",
  "finalStep.sessionId": "Session ID for resuming CLI conversations. Can be: a string (exact CLI session ID to resume), a number (prompt reference: 1 = use session from first prompt), or the special value \"finalStep\" (resume the session established by the most recent final step execution — works on any prompt, not just the final step itself; on first pass when no final step session exists yet, a new session starts). When omitted and resumeSession=true, automatically resumes previous prompt's session. Working file runtime metadata stores the actual session ID used during execution. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "finalStep.shell": "Pin the shell that runs this script's inline text. Used only when `script` is inline text rather than a path to a script file with a known extension. Free-form executable name or path, e.g. \"pwsh\", \"bash\", \"cmd\". Overrides the `terminal.shellExecutable` setting for this one script; falls back to it, then platform auto-detect, when omitted. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "finalStep.skills": "Portable ctrlyoke prompt attachments. For skills found inside a trusted root, ctrlyoke adds the skill name, path, and description to the prompt so the harness can read the SKILL.md file when it uses the skill; skill files outside trusted roots are read and embedded. This makes workflow skills available on every harness. The Agents & Skills settings page separately manages optional harness-native discovery directories whose behavior varies by harness; native discovery does not determine workflow skills support. Prompt-level skills replace workflow-level skills (no merging). On a step, null (None in the step properties) disables inherited workflow skills; skills declared by the selected agent still attach. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "finalStep.timeoutSec": "Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.toolPermissions": "Tool permission overrides for this prompt/workflow. Resolves prompt → workflow → the `defaults.toolPermissions` setting. Set mode to 'none' to pass no permission flags and rely entirely on the harness's own local configuration; null behaves the same as mode 'none'. Not substituted: Permission posture must match the reviewed value.",
  "finalStep.toolPermissions.allowedTools": "Tool patterns to allow (used in custom mode). Supported by Copilot CLI, Claude CLI, Qwen Code, OpenCode, and Antigravity. Qwen uses inline granular support. OpenCode delivers permissions through OPENCODE_CONFIG_CONTENT and writes no workspace opencode.json. Antigravity cannot translate web search or subagent tools, or allow a command chain piecemeal. Codex has no allow list, so Allowed Tools are NOT ENFORCED there; its sandbox and approval modes decide what runs.",
  "finalStep.toolPermissions.deniedTools": "Tool patterns to deny (takes precedence over allow list). Supported by Copilot CLI, Claude CLI, Qwen Code, OpenCode, and Antigravity. Qwen uses inline granular support. OpenCode delivers permissions through OPENCODE_CONFIG_CONTENT and writes no workspace opencode.json. Antigravity cannot translate web search, subagent, or list/search denials. Codex enforces only `mcp__<server>__<tool>` entries for MCP servers the workflow attaches, passed as that server's `disabled_tools`; it does NOT ENFORCE shell or other tool patterns.",
  "finalStep.toolPermissions.headlessApprovalTimeoutSec": "Maximum time in seconds to wait for a dashboard response to a headless approval request. Qwen Code may impose a lower limit on older versions.",
  "finalStep.toolPermissions.headlessApprovals": "How a headless step handles a tool approval request. `deny` answers immediately; `ask` publishes a request to connected dashboards and denies if no dashboard can answer. Applies to Claude Code `custom` requests and `auto` judge escalations, Qwen Code approval requests, Codex CLI 0.146.0+ command, file-change and permission requests, Copilot CLI 1.0.112+ ACP requests in `custom` mode, and OpenCode 2.3.0+ plugin requests when using its private standalone server. OpenCode 1 and OpenCode 2 versions before 2.3.0 continue to reject headless approval requests; an explicit `--server` also disables the per-process control channel. Copilot `auto` stays on its assisted-approval path and does not use this ACP channel. No allow-always option is offered.",
  "finalStep.toolPermissions.mode": "Permission mode. 'dangerouslyAllowAll' bypasses all restrictions. 'allowAll' auto-grants all but respects the deny list. 'auto' lets the harness's own safety judge approve or block each request; the deny list always blocks, while the allow list pre-approves tools without limiting what runs. Unsupported harnesses run with custom tool permissions and report a warning. Codex auto review can approve sandbox escalations. 'custom' uses allowedTools + deniedTools. 'none' passes no permission flags at all — it does not deny tools; the harness applies whatever permissions are configured in its own local settings (e.g. ~/.claude/settings.json, Copilot CLI config). Not substituted: This structural field or identity value stays as authored.",
  "finalStep.type": "Optional step type discriminator. When omitted, the step is treated as an AI prompt (backwards compatible). Not substituted: This structural field or identity value stays as authored.",
  "finalStep.workflow": "A workflow file path (not variable-substituted), or an authored inline workflow definition. Inline workflows may contain their own steps, parallel groups, final step and nested workflows.",
  "finalStep.workflow._runtime": "Per-prompt runtime execution metadata (optional, added automatically during execution). Not substituted: This structural field or identity value stays as authored.",
  "finalStep.workflow._runtime.additionalArgs": "Additional CLI flags appended to ctrlyoke's standard argument set. ctrlyoke continues to manage model, permissions, workspace dirs, and session flags normally. Tokens are injected before the tool permission args. Applies to all harnesses (copilot-cli, claude-cli, codex-cli, opencode-cli, qwen-cli, antigravity-cli). Flags are harness-specific, so workflow-level additionalArgs apply only to steps that run on the workflow's harness; a step on another harness that omits additionalArgs uses that harness's defaults.additionalArgs setting. On a step, null (None in the step properties) disables additional args even if the workflow or settings define some. Example: \"--effort high --max-turns 10\"",
  "finalStep.workflow._runtime.agent": "Portable ctrlyoke prompt attachment. Specify ONLY the agent name without file extensions (e.g., 'ctrlyoke-workflow-composer' for file 'ctrlyoke-workflow-composer.agent.md'). ctrlyoke attaches the agent's content to the prompt wrapped in <agentInstructions> tags, so it works the same on every harness. Native harness agent discovery is managed separately in the Agents & Skills settings page and does not determine workflow agent support. On a step, null (None in the step properties) disables the agent inherited from the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "finalStep.workflow._runtime.childRunRef": "Run reference of the child run, used to locate its output and history.",
  "finalStep.workflow._runtime.childWorkflowKey": "Lineage key of the child run.",
  "finalStep.workflow._runtime.completedAt": "Timestamp when this prompt completed execution (set for all terminal states, not just successful completion)",
  "finalStep.workflow._runtime.contextWindowSize": "Context window size in tokens, captured from the last completed output",
  "finalStep.workflow._runtime.contextWindowUsed": "Context window tokens in use, captured from the last completed output",
  "finalStep.workflow._runtime.elapsed": "Completed prompt duration in seconds",
  "finalStep.workflow._runtime.endCondition": "End condition validation to run after this prompt completes. On a step, null (None in the step properties) disables the inherited workflow end condition, even if the workflow defines one. Omitting this field inherits the workflow-level end condition (if any).",
  "finalStep.workflow._runtime.endCondition.compareSource": "Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.workflow._runtime.endCondition.env": "Environment map consumed by the script process. Secret references are allowed only as ${secret:NAME} values.",
  "finalStep.workflow._runtime.endCondition.expected": "Value the compare source is compared against. Omit it to pass when the script exits 0 — there is no boolean form, and 'true'/'false' are not accepted as exit-code values. Omitting it while `compareSource` or `operator` states a comparison is allowed but ignores that comparison and still falls back to exit code 0; the dashboard flags this as a warning rather than refusing the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "finalStep.workflow._runtime.endCondition.ignoreCase": "Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.workflow._runtime.endCondition.maxRetries": "Maximum number of retry attempts. `-1` means unlimited. 0 means no retries by default, or 1-100 for a specific limit. When onPass or onFail is 'retry' and this field is omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.workflow._runtime.endCondition.mcpLiteralEnvKeys": "Internal provenance for MCP supplied literal env values.",
  "finalStep.workflow._runtime.endCondition.onFail": "What to do when end condition fails. 'retry': re-run the AI prompt (up to maxRetries times); if retryPrompt is omitted, a fallback prompt includes the expected and actual values and script output. When maxRetries is omitted, one retry is allowed. 'continue': advance to the next step even if validation fails. 'stopWorkflow': halt execution at the first failure, even when retryPrompt is set. When onFail is omitted, a retryPrompt with a non-zero maxRetries (on the condition or in defaults.endCondition.maxRetries) retries before stopping; without one the workflow stops. An explicit onFail always wins over retryPrompt. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.workflow._runtime.endCondition.onPass": "What to do when the end condition passes. 'continue': advance to the next step (default). 'retry': re-run the step's prompt while the condition keeps passing, up to maxRetries; exhausting the retries advances to the next step. A failure during the loop is handled by onFail. 'stopWorkflow': halt execution immediately. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.workflow._runtime.endCondition.operator": "How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.workflow._runtime.endCondition.params": "Values for the preset's declared environment parameters.",
  "finalStep.workflow._runtime.endCondition.passRetryPrompt": "Template for the prompt sent after the end condition passes and onPass is 'retry'. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource); both prefixes are substituted on a pass retry. If omitted, the step's own prompt is re-sent.",
  "finalStep.workflow._runtime.endCondition.resumeSessionOnRetry": "Whether retries continue in the same session. Default: true (retries resume the existing session for context continuity). Set to false to start a fresh session for each retry.",
  "finalStep.workflow._runtime.endCondition.retryPrompt": "Template for retry prompt. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource). $preCondition:* works in the step and retry prompts; $endCondition:* is only available in the retry prompt.",
  "finalStep.workflow._runtime.endCondition.returns": "Removed — renamed to `expected`, and 'true'/'false' are no longer mapped onto exit codes. Omit it entirely to pass on exit code 0.",
  "finalStep.workflow._runtime.endCondition.script": "Shell command or path to script. Relative paths are checked in this order: execution directory, workspace root, `.ctrlyoke/`, then `~/.ctrlyoke/scripts/`.",
  "finalStep.workflow._runtime.endCondition.shell": "Pin the shell that runs this script's inline text. Used only when `script` is inline text rather than a path to a script file with a known extension. Free-form executable name or path, e.g. \"pwsh\", \"bash\", \"cmd\". Overrides the `terminal.shellExecutable` setting for this one script; falls back to it, then platform auto-detect, when omitted. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "finalStep.workflow._runtime.endCondition.timeoutSec": "Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.workflow._runtime.endCondition.use": "Name of the workflow condition preset.",
  "finalStep.workflow._runtime.errorBehavior": "Internal-error policy for every step phase: pre-conditions, prompts/harnesses, end-conditions, and script steps. Resolves prompt → workflow → the `defaults.errorBehavior` setting. Worktree setup is outside this policy: setup runs before any step is in flight, so a non-succeeded setup blocks the worktree and the next Run is the recovery gesture. Use null to explicitly disable an inherited policy.",
  "finalStep.workflow._runtime.errorBehavior.maxRetries": "Maximum retry attempts when onError is retry or retryPhase. When omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.workflow._runtime.errorBehavior.onError": "What to do when a step phase cannot run or otherwise encounters an internal error. 'stopWorkflow': fail the step and stop the workflow (default). 'retry': re-run the whole step from its pre-condition, starting a fresh harness session; a harness error while sending an end-condition retry prompt also restarts the whole step. 'retryPhase': re-run only the phase that errored — an errored end-condition re-runs just its script against the existing response without another AI call, and a failed prompt is re-sent in a fresh harness session without re-running the pre-condition; if an end-condition retry prompt send fails, that retry prompt is resent in the existing session when available, otherwise a fresh session. For pre-conditions and script steps, retryPhase behaves like retry. 'continue': proceed as if the phase had not errored and record a warning. Each phase keeps its own retry count. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.workflow._runtime.errorBehavior.retryDelaySec": "Delay before retrying, in seconds. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.workflow._runtime.executionMode": "Where this step runs. 'interactive' uses a live PTY/TUI; 'headless' runs in the background with output in the Output panel. Pre/end-condition scripts always run headless. Omitting this field inherits the workflow/global default. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.workflow._runtime.failureKind": "Structured classification of the last failure for this step.",
  "finalStep.workflow._runtime.failureMessage": "Human-readable message describing the last harness/session failure.",
  "finalStep.workflow._runtime.harness": "Harness to use for this prompt. Determines which AI CLI executes the prompt. Optional - defaults to the `defaults.harness` setting.",
  "finalStep.workflow._runtime.hooks": "User-defined hooks run alongside ctrlyoke's completion-detection hooks. Supported events vary by harness; unsupported events are silently skipped.",
  "finalStep.workflow._runtime.hooks[].command": "Command to execute. Resolved relative to workspace root if not absolute.",
  "finalStep.workflow._runtime.hooks[].env": "Each hook receives only its own env values, merged over the harness environment when it runs. These values are not added to the harness process environment, but are written to a per-step temp file readable by the local user, so they are not hidden from a model with shell access. Secret references are allowed only as ${secret:NAME} values.",
  "finalStep.workflow._runtime.hooks[].event": "Logical hook event. Unsupported events for the active harness are silently skipped. 'stop' maps to Stop (Claude/Qwen/Antigravity), Stop (Codex), agentStop (Copilot). 'notification' maps to Notification (Claude/Qwen), notification (Copilot), and is n/a for Codex/Antigravity/OpenCode.",
  "finalStep.workflow._runtime.hooks[].timeoutSec": "Maximum time a user hook may run, in seconds. Applied by Copilot, Claude Code, Codex, Qwen Code, Antigravity, and OpenCode; harnesses that do not support per-hook timeouts use their own limit.",
  "finalStep.workflow._runtime.mcpServers": "MCP servers to attach to the harness for this prompt/workflow. Registry IDs resolve against ctrlyoke's managed MCP registry. Include \"ctrlyoke\" to let the harness append steps through ctrlyoke's MCP server (a dynamic workflow). Use /mcp:<server-id> in the prompt to force-attach a managed server; an inline reference wins over null, which otherwise explicitly disables inherited servers. Not substituted: Entries launch programs and carry authored secret grants.",
  "finalStep.workflow._runtime.mcpServers[]": "A well-known MCP server ID, a user-defined server configuration, or the built-in `ctrlyoke` server with optional deniedTools. For the built-in server, deniedTools lists bare tool names to disable (for example, [\"append_step\"]).",
  "finalStep.workflow._runtime.mcpServers[].args": "Arguments to pass to the command (stdio servers only)",
  "finalStep.workflow._runtime.mcpServers[].autoApprove": "Tools to auto-approve from this MCP server: true = all tools, string[] = tool names. For Copilot CLI, server IDs must not match built-in permission kinds or contain whitespace, parentheses, or commas, and tool names must not contain parentheses or commas.",
  "finalStep.workflow._runtime.mcpServers[].command": "Command to run the MCP server process (stdio servers, e.g. \"npx\" or \"node\")",
  "finalStep.workflow._runtime.mcpServers[].deniedTools": "Tool names from this server to deny at execution time. Use bare tool names without the mcp__<serverid>__ prefix (e.g. [\"append_step\"]). Translated to mcp__<id>__<tool> deny patterns and merged into the harness permission args. Supported on harnesses that accept tool deny patterns.",
  "finalStep.workflow._runtime.mcpServers[].description": "Human-readable description shown in MCP Manager. ctrlyoke-only metadata — deliberately omitted by every harness export path so it never leaks an unrecognized key into an external tool's native config file.",
  "finalStep.workflow._runtime.mcpServers[].env": "Environment variables for the server process (stdio servers only)",
  "finalStep.workflow._runtime.mcpServers[].headers": "HTTP headers to send with every request (remote servers only, e.g. { \"Authorization\": \"Bearer token\" }). Secret references are allowed as ${secret:NAME} values.",
  "finalStep.workflow._runtime.mcpServers[].id": "Unique server identifier",
  "finalStep.workflow._runtime.mcpServers[].transport": "Transport protocol for remote servers. Defaults to \"streamable-http\".",
  "finalStep.workflow._runtime.mcpServers[].url": "Remote endpoint URL for streamable-http or SSE servers (e.g. \"https://mcp.example.com\")",
  "finalStep.workflow._runtime.model": "AI model to use for this prompt. Model IDs are harness-specific, so a workflow-level model applies only to steps that run on the workflow's harness; a step on another harness that omits model uses that harness's defaults.models setting. Some harnesses replace a model they don't support with their default and log a warning, while others pass it through and the harness CLI may reject it. 'none' (None (harness default) in the dashboard) passes no model flag, so the harness CLI uses its own configured default model; it is also the out-of-the-box defaults.models value for every harness. Use it as well when you pass the model yourself in additionalArgs (e.g. a custom Bedrock model string). Optional - defaults to the harness's defaults.models setting.",
  "finalStep.workflow._runtime.preCondition": "Script gate that runs before the prompt. Determines whether to run the prompt, skip it, or stop the workflow. When set at workflow level, all prompts inherit it unless overridden. On a step, null (None in the step properties) disables an inherited pre-condition.",
  "finalStep.workflow._runtime.preCondition.compareSource": "Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.workflow._runtime.preCondition.env": "Environment map consumed by the script process. Secret references are allowed only as ${secret:NAME} values.",
  "finalStep.workflow._runtime.preCondition.expected": "Value the compare source is compared against. Omit it to pass when the script exits 0 — there is no boolean form, and 'true'/'false' are not accepted as exit-code values. Omitting it while `compareSource` or `operator` states a comparison is allowed but ignores that comparison and still falls back to exit code 0; the dashboard flags this as a warning rather than refusing the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "finalStep.workflow._runtime.preCondition.ignoreCase": "Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.workflow._runtime.preCondition.maxRetries": "Maximum number of retry attempts. `-1` means unlimited. 0 means no retries by default, or 1-100 for a specific limit. When onPass or onFail is 'retry' and this field is omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.workflow._runtime.preCondition.mcpLiteralEnvKeys": "Internal provenance for MCP supplied literal env values.",
  "finalStep.workflow._runtime.preCondition.onFail": "What to do when the pre-condition check fails. 'continue': run the prompt anyway (pre-condition is advisory). 'skipPrompt': skip this prompt and advance the queue (default). 'stopWorkflow': halt execution. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.workflow._runtime.preCondition.onPass": "What to do when the pre-condition check passes (script exits 0 / returns matches). 'continue': run the prompt (default). 'skipPrompt': skip this prompt and advance the queue. 'stopWorkflow': halt execution. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.workflow._runtime.preCondition.operator": "How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.workflow._runtime.preCondition.params": "Values for the preset's declared environment parameters.",
  "finalStep.workflow._runtime.preCondition.passRetryPrompt": "Template for the prompt sent after the end condition passes and onPass is 'retry'. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource); both prefixes are substituted on a pass retry. If omitted, the step's own prompt is re-sent.",
  "finalStep.workflow._runtime.preCondition.retryPrompt": "Template for retry prompt. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource). $preCondition:* works in the step and retry prompts; $endCondition:* is only available in the retry prompt.",
  "finalStep.workflow._runtime.preCondition.returns": "Removed — renamed to `expected`, and 'true'/'false' are no longer mapped onto exit codes. Omit it entirely to pass on exit code 0.",
  "finalStep.workflow._runtime.preCondition.script": "Shell command or path to script. Relative paths are checked in this order: execution directory, workspace root, `.ctrlyoke/`, then `~/.ctrlyoke/scripts/`.",
  "finalStep.workflow._runtime.preCondition.shell": "Pin the shell that runs this script's inline text. Used only when `script` is inline text rather than a path to a script file with a known extension. Free-form executable name or path, e.g. \"pwsh\", \"bash\", \"cmd\". Overrides the `terminal.shellExecutable` setting for this one script; falls back to it, then platform auto-detect, when omitted. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "finalStep.workflow._runtime.preCondition.timeoutSec": "Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.workflow._runtime.preCondition.use": "Name of the workflow condition preset.",
  "finalStep.workflow._runtime.priorContext": "Controls injection of prior prompt outputs into this prompt's text before sending to the AI. 'all' injects all prior queue prompt outputs; 'previous' injects the immediately preceding queue prompt output; 'none' disables injection; 'finalStepAll' injects all previous final-step pass outputs; 'finalStepPrevious' injects the immediately preceding final-step pass output; { previous: N } injects the last N queue outputs before this prompt; an array of integers ([1, 3]) injects specific prompts by 1-based index; or { workflow, run? } imports resolved output from a completed run of another workflow in this workspace. 'workflow' accepts the workflow's name, workflow key, or key without its timestamp suffix; 'run' is an optional run number or stable run reference. When 'run' is omitted, the workflow's latest completed run is used. Addresses never contain local paths. When omitted, no context is injected. Note: combining with resumeSession:true may duplicate context (accepted limitation). Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "finalStep.workflow._runtime.priorContext.parent": "Which of the parent workflow's outputs to include, chosen like a same-run priorContext: a keyword, step numbers in the parent's own numbering, or { previous: N }. It does not take another run or a nested { parent }.",
  "finalStep.workflow._runtime.priorContext.parent.previous": "How many of the most recent earlier outputs to include",
  "finalStep.workflow._runtime.priorContext.parent[]": "1-based prompt number",
  "finalStep.workflow._runtime.priorContext.previous": "How many of the most recent earlier outputs to include",
  "finalStep.workflow._runtime.priorContext.run": "Which run of the workflow to import: its number, or its run reference. Omit it to use the workflow's latest completed run, which moves on as new runs complete. A run named here cannot be deleted while a workflow references it. A string placeholder resolves at dispatch and must become an integer or stable run reference.",
  "finalStep.workflow._runtime.priorContext.workflow": "The workflow to import from, in this workspace: its workflow key (Copy Workflow Key in the workflow list's context menu), its name, or its key without the timestamp suffix. Names are matched case-insensitively, and a name shared by several workflows is an error at execution, so use the key to be exact.",
  "finalStep.workflow._runtime.priorContextDetail": "How much prior output to include. 'full' includes the complete bounded transcript; 'summary' includes the authored prompt head, changed files, and text tail. Resolves prompt → workflow. Inline :summary references ($previous:summary, $step:summary:1,3) select summary for that reference. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.workflow._runtime.priorContext[]": "1-based prompt number",
  "finalStep.workflow._runtime.resolvedWorkflowPath": "Absolute path the workflow reference resolved to when the child launched.",
  "finalStep.workflow._runtime.resumeSession": "Whether this step continues an earlier step's conversation instead of starting a new session. When omitted, a step inherits the workflow's value and a workflow inherits the `defaults.resumeSession` setting (default: true). Without a sessionId, a resuming step continues the most recent earlier step on the same harness, skipping steps that ran on other harnesses; the first step always starts a new session. Set false where each step must start fresh, such as orchestrated loops whose steps are self-contained. Retries continue in the same session by default; set endCondition.resumeSessionOnRetry=false to start a fresh session for each retry. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.workflow._runtime.retryCount": "Number of retry attempts for this prompt",
  "finalStep.workflow._runtime.rewoundFailure": "Set when a failed step was rewound to pending, so its earlier history stays owned by this queue position.",
  "finalStep.workflow._runtime.sandbox": "Terminal-command containment, separate from tool approval. `true` turns the harness's sandbox on: terminal commands may write only what `sandboxMode` allows. `false` (the shipped `defaults.sandbox`) turns the harness's sandbox off, overriding a sandbox you enabled in the harness's own settings: Codex gets `-s danger-full-access`, Claude Code `sandbox.enabled: false`, Copilot CLI `--no-sandbox` and Qwen Code `--sandbox=false` with `QWEN_SANDBOX=false`; Antigravity CLI and OpenCode have nothing to turn off. An organization or managed policy that forces a sandbox still wins. `null` (None) passes no sandbox flags, so the harness's own settings apply; with `toolPermissions` mode `none` it hands both axes to the harness. When absent, inherits the workflow, then `defaults.sandbox`. Network access, harness file tools and MCP servers follow each harness's own sandbox policy. Only Codex CLI and Claude Code support `true`: on Copilot CLI, Antigravity CLI, Qwen Code and OpenCode a `true` written in the workflow or step fails the step at launch, while one inherited from `defaults.sandbox` is skipped with a warning and the harness's own settings apply. Not substituted: Permission posture must match the reviewed value.",
  "finalStep.workflow._runtime.sandboxMode": "How strict `sandbox: true` is. `workspace-write` (the default) lets terminal commands write the workspace roots, approved external roots, temp directories and the harness's own caches. `read-only` lets them write none of the workspace: Codex runs `-s read-only` (which also covers its file edits), and Claude Code denies Bash writes to the workspace roots, while its built-in Write and Edit tools still follow tool permissions. Has no effect unless `sandbox` resolves to `true`. Resolves step → workflow → the `defaults.sandboxMode` setting. Not substituted: Permission posture must match the reviewed value.",
  "finalStep.workflow._runtime.secrets": "Secret environment-variable names granted to this prompt or workflow. Prompt-level secrets replace workflow-level secrets (no merging). Use null to explicitly disable an inherited grant array; inline !NAME references in prompt text remain authoritative grants. Not substituted: Secret grant approval is keyed to authored grant names.",
  "finalStep.workflow._runtime.sessionId": "Session ID for resuming CLI conversations. Can be: a string (exact CLI session ID to resume), a number (prompt reference: 1 = use session from first prompt), or the special value \"finalStep\" (resume the session established by the most recent final step execution — works on any prompt, not just the final step itself; on first pass when no final step session exists yet, a new session starts). When omitted and resumeSession=true, automatically resumes previous prompt's session. Working file runtime metadata stores the actual session ID used during execution. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "finalStep.workflow._runtime.skills": "Portable ctrlyoke prompt attachments. For skills found inside a trusted root, ctrlyoke adds the skill name, path, and description to the prompt so the harness can read the SKILL.md file when it uses the skill; skill files outside trusted roots are read and embedded. This makes workflow skills available on every harness. The Agents & Skills settings page separately manages optional harness-native discovery directories whose behavior varies by harness; native discovery does not determine workflow skills support. Prompt-level skills replace workflow-level skills (no merging). On a step, null (None in the step properties) disables inherited workflow skills; skills declared by the selected agent still attach. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "finalStep.workflow._runtime.startedAt": "Timestamp when the executor claimed this step for dispatch",
  "finalStep.workflow._runtime.stepId": "Stable internal identity for this queue step within its run",
  "finalStep.workflow._runtime.terminalFailure": "Whether a failed member remains terminal for its parallel group. False when a per-step continue policy resolved the failure.",
  "finalStep.workflow._runtime.terminalStatus": "Terminal state of this prompt. Absent or 'completed' means successful completion. 'noTurnStarted' means the harness handled submitted input without beginning an AI turn. Used to restore the correct visual status after a working file reload.",
  "finalStep.workflow._runtime.toolPermissions": "Tool permission overrides for this prompt/workflow. Resolves prompt → workflow → the `defaults.toolPermissions` setting. Set mode to 'none' to pass no permission flags and rely entirely on the harness's own local configuration; null behaves the same as mode 'none'. Not substituted: Permission posture must match the reviewed value.",
  "finalStep.workflow._runtime.toolPermissions.allowedTools": "Tool patterns to allow (used in custom mode). Supported by Copilot CLI, Claude CLI, Qwen Code, OpenCode, and Antigravity. Qwen uses inline granular support. OpenCode delivers permissions through OPENCODE_CONFIG_CONTENT and writes no workspace opencode.json. Antigravity cannot translate web search or subagent tools, or allow a command chain piecemeal. Codex has no allow list, so Allowed Tools are NOT ENFORCED there; its sandbox and approval modes decide what runs.",
  "finalStep.workflow._runtime.toolPermissions.deniedTools": "Tool patterns to deny (takes precedence over allow list). Supported by Copilot CLI, Claude CLI, Qwen Code, OpenCode, and Antigravity. Qwen uses inline granular support. OpenCode delivers permissions through OPENCODE_CONFIG_CONTENT and writes no workspace opencode.json. Antigravity cannot translate web search, subagent, or list/search denials. Codex enforces only `mcp__<server>__<tool>` entries for MCP servers the workflow attaches, passed as that server's `disabled_tools`; it does NOT ENFORCE shell or other tool patterns.",
  "finalStep.workflow._runtime.toolPermissions.headlessApprovalTimeoutSec": "Maximum time in seconds to wait for a dashboard response to a headless approval request. Qwen Code may impose a lower limit on older versions.",
  "finalStep.workflow._runtime.toolPermissions.headlessApprovals": "How a headless step handles a tool approval request. `deny` answers immediately; `ask` publishes a request to connected dashboards and denies if no dashboard can answer. Applies to Claude Code `custom` requests and `auto` judge escalations, Qwen Code approval requests, Codex CLI 0.146.0+ command, file-change and permission requests, Copilot CLI 1.0.112+ ACP requests in `custom` mode, and OpenCode 2.3.0+ plugin requests when using its private standalone server. OpenCode 1 and OpenCode 2 versions before 2.3.0 continue to reject headless approval requests; an explicit `--server` also disables the per-process control channel. Copilot `auto` stays on its assisted-approval path and does not use this ACP channel. No allow-always option is offered.",
  "finalStep.workflow._runtime.toolPermissions.mode": "Permission mode. 'dangerouslyAllowAll' bypasses all restrictions. 'allowAll' auto-grants all but respects the deny list. 'auto' lets the harness's own safety judge approve or block each request; the deny list always blocks, while the allow list pre-approves tools without limiting what runs. Unsupported harnesses run with custom tool permissions and report a warning. Codex auto review can approve sandbox escalations. 'custom' uses allowedTools + deniedTools. 'none' passes no permission flags at all — it does not deny tools; the harness applies whatever permissions are configured in its own local settings (e.g. ~/.claude/settings.json, Copilot CLI config). Not substituted: This structural field or identity value stays as authored.",
  "finalStep.workflow.additionalArgs": "Additional CLI flags appended to ctrlyoke's standard argument set. ctrlyoke continues to manage model, permissions, workspace dirs, and session flags normally. Tokens are injected before the tool permission args. Applies to all harnesses (copilot-cli, claude-cli, codex-cli, opencode-cli, qwen-cli, antigravity-cli). Flags are harness-specific, so workflow-level additionalArgs apply only to steps that run on the workflow's harness; a step on another harness that omits additionalArgs uses that harness's defaults.additionalArgs setting. On a step, null (None in the step properties) disables additional args even if the workflow or settings define some. Example: \"--effort high --max-turns 10\"",
  "finalStep.workflow.agent": "Portable ctrlyoke prompt attachment. Specify ONLY the agent name without file extensions (e.g., 'ctrlyoke-workflow-composer' for file 'ctrlyoke-workflow-composer.agent.md'). ctrlyoke attaches the agent's content to the prompt wrapped in <agentInstructions> tags, so it works the same on every harness. Native harness agent discovery is managed separately in the Agents & Skills settings page and does not determine workflow agent support. On a step, null (None in the step properties) disables the agent inherited from the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "finalStep.workflow.color": "Optional authored identity colour for this step. Not substituted: This structural field or identity value stays as authored.",
  "finalStep.workflow.compareSource": "Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.workflow.conditions": "Named condition presets that MCP agents may attach to steps by name. Authors define every script; MCP agents can choose a preset but can never supply or override its scripts. Preset scripts that use declared params must quote each value (for example, `\"$BUG_FILE\"`) because values are passed through environment variables. A param name may not collide with a key in that preset's own `env`. Not substituted: Preset definitions and parameter names are author-only contracts.",
  "finalStep.workflow.conditions.*": "Author-defined condition preset available to MCP steps.",
  "finalStep.workflow.conditions.*.compareSource": "Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.workflow.conditions.*.env": "Environment map consumed by the script process. Secret references are allowed only as ${secret:NAME} values.",
  "finalStep.workflow.conditions.*.expected": "Value the compare source is compared against. Omit it to pass when the script exits 0 — there is no boolean form, and 'true'/'false' are not accepted as exit-code values. Omitting it while `compareSource` or `operator` states a comparison is allowed but ignores that comparison and still falls back to exit code 0; the dashboard flags this as a warning rather than refusing the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "finalStep.workflow.conditions.*.ignoreCase": "Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.workflow.conditions.*.maxRetries": "Maximum number of retry attempts. `-1` means unlimited. 0 means no retries by default, or 1-100 for a specific limit. When onPass or onFail is 'retry' and this field is omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch. Only allowed when usedAs is endCondition.",
  "finalStep.workflow.conditions.*.onFail": "Action on failure: continue or stopWorkflow for any; retry is also allowed for endCondition, and skipPrompt for preCondition. Required for any because defaults differ by use; otherwise the condition kind supplies its default.",
  "finalStep.workflow.conditions.*.onPass": "Action on pass: continue or stopWorkflow for any; retry is also allowed for endCondition, and skipPrompt for preCondition. Default: continue.",
  "finalStep.workflow.conditions.*.operator": "How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.workflow.conditions.*.params": "Environment-variable names whose values MCP agents may supply when attaching this preset. Not substituted: Parameter names are an author-only contract with condition presets.",
  "finalStep.workflow.conditions.*.passRetryPrompt": "Template for the prompt sent after the end condition passes and onPass is 'retry'. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource); both prefixes are substituted on a pass retry. If omitted, the step's own prompt is re-sent. Only allowed when usedAs is endCondition.",
  "finalStep.workflow.conditions.*.resumeSessionOnRetry": "Whether retries continue in the same session. Default: true (retries resume the existing session for context continuity). Set to false to start a fresh session for each retry. Only allowed when usedAs is endCondition.",
  "finalStep.workflow.conditions.*.retryPrompt": "Template for retry prompt. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource). $preCondition:* works in the step and retry prompts; $endCondition:* is only available in the retry prompt. Only allowed when usedAs is endCondition.",
  "finalStep.workflow.conditions.*.returns": "Removed — renamed to `expected`, and 'true'/'false' are no longer mapped onto exit codes. Omit it entirely to pass on exit code 0.",
  "finalStep.workflow.conditions.*.script": "Shell command or path to script. Relative paths are checked in this order: execution directory, workspace root, `.ctrlyoke/`, then `~/.ctrlyoke/scripts/`.",
  "finalStep.workflow.conditions.*.shell": "Pin the shell that runs this script's inline text. Used only when `script` is inline text rather than a path to a script file with a known extension. Free-form executable name or path, e.g. \"pwsh\", \"bash\", \"cmd\". Overrides the `terminal.shellExecutable` setting for this one script; falls back to it, then platform auto-detect, when omitted. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "finalStep.workflow.conditions.*.timeoutSec": "Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.workflow.conditions.*.usedAs": "Where this preset may be used: endCondition, preCondition, or any (end condition, pre-condition, or script step).",
  "finalStep.workflow.enabled": "Whether this step executes. A whole-value {{name}} placeholder is coerced to boolean and validated at run start.",
  "finalStep.workflow.endCondition": "End condition validation to run after this prompt completes. On a step, null (None in the step properties) disables the inherited workflow end condition, even if the workflow defines one. Omitting this field inherits the workflow-level end condition (if any).",
  "finalStep.workflow.endCondition.compareSource": "Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.workflow.endCondition.env": "Environment map consumed by the script process. Secret references are allowed only as ${secret:NAME} values.",
  "finalStep.workflow.endCondition.expected": "Value the compare source is compared against. Omit it to pass when the script exits 0 — there is no boolean form, and 'true'/'false' are not accepted as exit-code values. Omitting it while `compareSource` or `operator` states a comparison is allowed but ignores that comparison and still falls back to exit code 0; the dashboard flags this as a warning rather than refusing the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "finalStep.workflow.endCondition.ignoreCase": "Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.workflow.endCondition.maxRetries": "Maximum number of retry attempts. `-1` means unlimited. 0 means no retries by default, or 1-100 for a specific limit. When onPass or onFail is 'retry' and this field is omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.workflow.endCondition.mcpLiteralEnvKeys": "Internal provenance for MCP supplied literal env values.",
  "finalStep.workflow.endCondition.onFail": "What to do when end condition fails. 'retry': re-run the AI prompt (up to maxRetries times); if retryPrompt is omitted, a fallback prompt includes the expected and actual values and script output. When maxRetries is omitted, one retry is allowed. 'continue': advance to the next step even if validation fails. 'stopWorkflow': halt execution at the first failure, even when retryPrompt is set. When onFail is omitted, a retryPrompt with a non-zero maxRetries (on the condition or in defaults.endCondition.maxRetries) retries before stopping; without one the workflow stops. An explicit onFail always wins over retryPrompt. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.workflow.endCondition.onPass": "What to do when the end condition passes. 'continue': advance to the next step (default). 'retry': re-run the step's prompt while the condition keeps passing, up to maxRetries; exhausting the retries advances to the next step. A failure during the loop is handled by onFail. 'stopWorkflow': halt execution immediately. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.workflow.endCondition.operator": "How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.workflow.endCondition.params": "Values for the preset's declared environment parameters.",
  "finalStep.workflow.endCondition.passRetryPrompt": "Template for the prompt sent after the end condition passes and onPass is 'retry'. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource); both prefixes are substituted on a pass retry. If omitted, the step's own prompt is re-sent.",
  "finalStep.workflow.endCondition.resumeSessionOnRetry": "Whether retries continue in the same session. Default: true (retries resume the existing session for context continuity). Set to false to start a fresh session for each retry.",
  "finalStep.workflow.endCondition.retryPrompt": "Template for retry prompt. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource). $preCondition:* works in the step and retry prompts; $endCondition:* is only available in the retry prompt.",
  "finalStep.workflow.endCondition.returns": "Removed — renamed to `expected`, and 'true'/'false' are no longer mapped onto exit codes. Omit it entirely to pass on exit code 0.",
  "finalStep.workflow.endCondition.script": "Shell command or path to script. Relative paths are checked in this order: execution directory, workspace root, `.ctrlyoke/`, then `~/.ctrlyoke/scripts/`.",
  "finalStep.workflow.endCondition.shell": "Pin the shell that runs this script's inline text. Used only when `script` is inline text rather than a path to a script file with a known extension. Free-form executable name or path, e.g. \"pwsh\", \"bash\", \"cmd\". Overrides the `terminal.shellExecutable` setting for this one script; falls back to it, then platform auto-detect, when omitted. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "finalStep.workflow.endCondition.timeoutSec": "Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.workflow.endCondition.use": "Name of the workflow condition preset.",
  "finalStep.workflow.env": "Environment map consumed by the script process. Secret references are allowed only as ${secret:NAME} values.",
  "finalStep.workflow.errorBehavior": "Internal-error policy for every step phase: pre-conditions, prompts/harnesses, end-conditions, and script steps. Resolves prompt → workflow → the `defaults.errorBehavior` setting. Worktree setup is outside this policy: setup runs before any step is in flight, so a non-succeeded setup blocks the worktree and the next Run is the recovery gesture. Use null to explicitly disable an inherited policy.",
  "finalStep.workflow.errorBehavior.maxRetries": "Maximum retry attempts when onError is retry or retryPhase. When omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.workflow.errorBehavior.onError": "What to do when a step phase cannot run or otherwise encounters an internal error. 'stopWorkflow': fail the step and stop the workflow (default). 'retry': re-run the whole step from its pre-condition, starting a fresh harness session; a harness error while sending an end-condition retry prompt also restarts the whole step. 'retryPhase': re-run only the phase that errored — an errored end-condition re-runs just its script against the existing response without another AI call, and a failed prompt is re-sent in a fresh harness session without re-running the pre-condition; if an end-condition retry prompt send fails, that retry prompt is resent in the existing session when available, otherwise a fresh session. For pre-conditions and script steps, retryPhase behaves like retry. 'continue': proceed as if the phase had not errored and record a warning. Each phase keeps its own retry count. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.workflow.errorBehavior.retryDelaySec": "Delay before retrying, in seconds. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.workflow.executionMode": "Where this step runs. 'interactive' uses a live PTY/TUI; 'headless' runs in the background with output in the Output panel. Pre/end-condition scripts always run headless. Omitting this field inherits the workflow/global default. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.workflow.expected": "Value the compare source is compared against. Omit it to pass when the script exits 0 — there is no boolean form, and 'true'/'false' are not accepted as exit-code values. Omitting it while `compareSource` or `operator` states a comparison is allowed but ignores that comparison and still falls back to exit code 0; the dashboard flags this as a warning rather than refusing the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "finalStep.workflow.harness": "Harness to use for this prompt. Determines which AI CLI executes the prompt. Optional - defaults to the `defaults.harness` setting.",
  "finalStep.workflow.hooks": "User-defined hooks run alongside ctrlyoke's completion-detection hooks. Supported events vary by harness; unsupported events are silently skipped.",
  "finalStep.workflow.hooks[].command": "Command to execute. Resolved relative to workspace root if not absolute.",
  "finalStep.workflow.hooks[].env": "Each hook receives only its own env values, merged over the harness environment when it runs. These values are not added to the harness process environment, but are written to a per-step temp file readable by the local user, so they are not hidden from a model with shell access. Secret references are allowed only as ${secret:NAME} values.",
  "finalStep.workflow.hooks[].event": "Logical hook event. Unsupported events for the active harness are silently skipped. 'stop' maps to Stop (Claude/Qwen/Antigravity), Stop (Codex), agentStop (Copilot). 'notification' maps to Notification (Claude/Qwen), notification (Copilot), and is n/a for Codex/Antigravity/OpenCode.",
  "finalStep.workflow.hooks[].timeoutSec": "Maximum time a user hook may run, in seconds. Applied by Copilot, Claude Code, Codex, Qwen Code, Antigravity, and OpenCode; harnesses that do not support per-hook timeouts use their own limit.",
  "finalStep.workflow.ignoreCase": "Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.workflow.maxSteps": "Maximum number of entries in the run steps array. A whole-value {{name}} placeholder is coerced and validated at run start.",
  "finalStep.workflow.mcpServers": "MCP servers to attach to the harness for this prompt/workflow. Registry IDs resolve against ctrlyoke's managed MCP registry. Include \"ctrlyoke\" to let the harness append steps through ctrlyoke's MCP server (a dynamic workflow). Use /mcp:<server-id> in the prompt to force-attach a managed server; an inline reference wins over null, which otherwise explicitly disables inherited servers. Not substituted: Entries launch programs and carry authored secret grants.",
  "finalStep.workflow.mcpServers[]": "A well-known MCP server ID, a user-defined server configuration, or the built-in `ctrlyoke` server with optional deniedTools. For the built-in server, deniedTools lists bare tool names to disable (for example, [\"append_step\"]).",
  "finalStep.workflow.mcpServers[].args": "Arguments to pass to the command (stdio servers only)",
  "finalStep.workflow.mcpServers[].autoApprove": "Tools to auto-approve from this MCP server: true = all tools, string[] = tool names. For Copilot CLI, server IDs must not match built-in permission kinds or contain whitespace, parentheses, or commas, and tool names must not contain parentheses or commas.",
  "finalStep.workflow.mcpServers[].command": "Command to run the MCP server process (stdio servers, e.g. \"npx\" or \"node\")",
  "finalStep.workflow.mcpServers[].deniedTools": "Tool names from this server to deny at execution time. Use bare tool names without the mcp__<serverid>__ prefix (e.g. [\"append_step\"]). Translated to mcp__<id>__<tool> deny patterns and merged into the harness permission args. Supported on harnesses that accept tool deny patterns.",
  "finalStep.workflow.mcpServers[].description": "Human-readable description shown in MCP Manager. ctrlyoke-only metadata — deliberately omitted by every harness export path so it never leaks an unrecognized key into an external tool's native config file.",
  "finalStep.workflow.mcpServers[].env": "Environment variables for the server process (stdio servers only)",
  "finalStep.workflow.mcpServers[].headers": "HTTP headers to send with every request (remote servers only, e.g. { \"Authorization\": \"Bearer token\" }). Secret references are allowed as ${secret:NAME} values.",
  "finalStep.workflow.mcpServers[].id": "Unique server identifier",
  "finalStep.workflow.mcpServers[].transport": "Transport protocol for remote servers. Defaults to \"streamable-http\".",
  "finalStep.workflow.mcpServers[].url": "Remote endpoint URL for streamable-http or SSE servers (e.g. \"https://mcp.example.com\")",
  "finalStep.workflow.model": "AI model to use for this prompt. Model IDs are harness-specific, so a workflow-level model applies only to steps that run on the workflow's harness; a step on another harness that omits model uses that harness's defaults.models setting. Some harnesses replace a model they don't support with their default and log a warning, while others pass it through and the harness CLI may reject it. 'none' (None (harness default) in the dashboard) passes no model flag, so the harness CLI uses its own configured default model; it is also the out-of-the-box defaults.models value for every harness. Use it as well when you pass the model yourself in additionalArgs (e.g. a custom Bedrock model string). Optional - defaults to the harness's defaults.models setting.",
  "finalStep.workflow.name": "Optional human-readable display label shown in the ctrlyoke dashboard. If omitted, the dashboard shows a preview of the step's prompt or script text. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "finalStep.workflow.onFail": "What to do when the script fails or its `returns` check does not match. 'continue': log a warning and advance the queue. 'stopWorkflow': halt execution (default). A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.workflow.onPass": "What to do when the script passes (exit 0 / returns matches). 'continue': advance the queue (default). 'stopWorkflow': halt execution immediately. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.workflow.operator": "How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.workflow.preCondition": "Script gate that runs before the prompt. Determines whether to run the prompt, skip it, or stop the workflow. When set at workflow level, all prompts inherit it unless overridden. On a step, null (None in the step properties) disables an inherited pre-condition.",
  "finalStep.workflow.preCondition.compareSource": "Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.workflow.preCondition.env": "Environment map consumed by the script process. Secret references are allowed only as ${secret:NAME} values.",
  "finalStep.workflow.preCondition.expected": "Value the compare source is compared against. Omit it to pass when the script exits 0 — there is no boolean form, and 'true'/'false' are not accepted as exit-code values. Omitting it while `compareSource` or `operator` states a comparison is allowed but ignores that comparison and still falls back to exit code 0; the dashboard flags this as a warning rather than refusing the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "finalStep.workflow.preCondition.ignoreCase": "Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.workflow.preCondition.maxRetries": "Maximum number of retry attempts. `-1` means unlimited. 0 means no retries by default, or 1-100 for a specific limit. When onPass or onFail is 'retry' and this field is omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.workflow.preCondition.mcpLiteralEnvKeys": "Internal provenance for MCP supplied literal env values.",
  "finalStep.workflow.preCondition.onFail": "What to do when the pre-condition check fails. 'continue': run the prompt anyway (pre-condition is advisory). 'skipPrompt': skip this prompt and advance the queue (default). 'stopWorkflow': halt execution. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.workflow.preCondition.onPass": "What to do when the pre-condition check passes (script exits 0 / returns matches). 'continue': run the prompt (default). 'skipPrompt': skip this prompt and advance the queue. 'stopWorkflow': halt execution. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.workflow.preCondition.operator": "How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.workflow.preCondition.params": "Values for the preset's declared environment parameters.",
  "finalStep.workflow.preCondition.passRetryPrompt": "Template for the prompt sent after the end condition passes and onPass is 'retry'. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource); both prefixes are substituted on a pass retry. If omitted, the step's own prompt is re-sent.",
  "finalStep.workflow.preCondition.retryPrompt": "Template for retry prompt. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource). $preCondition:* works in the step and retry prompts; $endCondition:* is only available in the retry prompt.",
  "finalStep.workflow.preCondition.returns": "Removed — renamed to `expected`, and 'true'/'false' are no longer mapped onto exit codes. Omit it entirely to pass on exit code 0.",
  "finalStep.workflow.preCondition.script": "Shell command or path to script. Relative paths are checked in this order: execution directory, workspace root, `.ctrlyoke/`, then `~/.ctrlyoke/scripts/`.",
  "finalStep.workflow.preCondition.shell": "Pin the shell that runs this script's inline text. Used only when `script` is inline text rather than a path to a script file with a known extension. Free-form executable name or path, e.g. \"pwsh\", \"bash\", \"cmd\". Overrides the `terminal.shellExecutable` setting for this one script; falls back to it, then platform auto-detect, when omitted. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "finalStep.workflow.preCondition.timeoutSec": "Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.workflow.preCondition.use": "Name of the workflow condition preset.",
  "finalStep.workflow.priorContext": "Controls injection of prior prompt outputs into this prompt's text before sending to the AI. 'all' injects all prior queue prompt outputs; 'previous' injects the immediately preceding queue prompt output; 'none' disables injection; 'finalStepAll' injects all previous final-step pass outputs; 'finalStepPrevious' injects the immediately preceding final-step pass output; { previous: N } injects the last N queue outputs before this prompt; an array of integers ([1, 3]) injects specific prompts by 1-based index; or { workflow, run? } imports resolved output from a completed run of another workflow in this workspace. 'workflow' accepts the workflow's name, workflow key, or key without its timestamp suffix; 'run' is an optional run number or stable run reference. When 'run' is omitted, the workflow's latest completed run is used. Addresses never contain local paths. When omitted, no context is injected. Note: combining with resumeSession:true may duplicate context (accepted limitation). Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "finalStep.workflow.priorContext.parent": "Which of the parent workflow's outputs to include, chosen like a same-run priorContext: a keyword, step numbers in the parent's own numbering, or { previous: N }. It does not take another run or a nested { parent }.",
  "finalStep.workflow.priorContext.parent.previous": "How many of the most recent earlier outputs to include",
  "finalStep.workflow.priorContext.parent[]": "1-based prompt number",
  "finalStep.workflow.priorContext.previous": "How many of the most recent earlier outputs to include",
  "finalStep.workflow.priorContext.run": "Which run of the workflow to import: its number, or its run reference. Omit it to use the workflow's latest completed run, which moves on as new runs complete. A run named here cannot be deleted while a workflow references it. A string placeholder resolves at dispatch and must become an integer or stable run reference.",
  "finalStep.workflow.priorContext.workflow": "The workflow to import from, in this workspace: its workflow key (Copy Workflow Key in the workflow list's context menu), its name, or its key without the timestamp suffix. Names are matched case-insensitively, and a name shared by several workflows is an error at execution, so use the key to be exact.",
  "finalStep.workflow.priorContextDetail": "How much prior output to include. 'full' includes the complete bounded transcript; 'summary' includes the authored prompt head, changed files, and text tail. Resolves prompt → workflow. Inline :summary references ($previous:summary, $step:summary:1,3) select summary for that reference. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.workflow.priorContext[]": "1-based prompt number",
  "finalStep.workflow.prompt": "The prompt text to send to the AI. Can be either: (1) Final-form prompt text with context references expanded inline before sending — use @path/to/file or @path/to/dir/ for files/directories, and #selection:path:line-line or #sym.<kind>:path:symbol:line-line for file excerpts and symbols. ctrlyoke inserts the kinded #sym.<kind>: form; hand-authored #sym:path:symbol:line-line remains valid and generic. OR (2) A file path to a .prompt.md, .md, or .txt file containing the prompt. File paths are resolved relative to the prompt file's directory, then workspace root, then .ctrlyoke directory. Absolute paths are also supported.",
  "finalStep.workflow.resumeSession": "Whether this step continues an earlier step's conversation instead of starting a new session. When omitted, a step inherits the workflow's value and a workflow inherits the `defaults.resumeSession` setting (default: true). Without a sessionId, a resuming step continues the most recent earlier step on the same harness, skipping steps that ran on other harnesses; the first step always starts a new session. Set false where each step must start fresh, such as orchestrated loops whose steps are self-contained. Retries continue in the same session by default; set endCondition.resumeSessionOnRetry=false to start a fresh session for each retry. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.workflow.returns": "Removed — renamed to `expected`, and 'true'/'false' are no longer mapped onto exit codes. Omit it entirely to pass on exit code 0.",
  "finalStep.workflow.sandbox": "Terminal-command containment, separate from tool approval. `true` turns the harness's sandbox on: terminal commands may write only what `sandboxMode` allows. `false` (the shipped `defaults.sandbox`) turns the harness's sandbox off, overriding a sandbox you enabled in the harness's own settings: Codex gets `-s danger-full-access`, Claude Code `sandbox.enabled: false`, Copilot CLI `--no-sandbox` and Qwen Code `--sandbox=false` with `QWEN_SANDBOX=false`; Antigravity CLI and OpenCode have nothing to turn off. An organization or managed policy that forces a sandbox still wins. `null` (None) passes no sandbox flags, so the harness's own settings apply; with `toolPermissions` mode `none` it hands both axes to the harness. When absent, inherits the workflow, then `defaults.sandbox`. Network access, harness file tools and MCP servers follow each harness's own sandbox policy. Only Codex CLI and Claude Code support `true`: on Copilot CLI, Antigravity CLI, Qwen Code and OpenCode a `true` written in the workflow or step fails the step at launch, while one inherited from `defaults.sandbox` is skipped with a warning and the harness's own settings apply. Not substituted: Permission posture must match the reviewed value.",
  "finalStep.workflow.sandboxMode": "How strict `sandbox: true` is. `workspace-write` (the default) lets terminal commands write the workspace roots, approved external roots, temp directories and the harness's own caches. `read-only` lets them write none of the workspace: Codex runs `-s read-only` (which also covers its file edits), and Claude Code denies Bash writes to the workspace roots, while its built-in Write and Edit tools still follow tool permissions. Has no effect unless `sandbox` resolves to `true`. Resolves step → workflow → the `defaults.sandboxMode` setting. Not substituted: Permission posture must match the reviewed value.",
  "finalStep.workflow.script": "Shell command or path to script. Relative paths are checked in this order: execution directory, workspace root, `.ctrlyoke/`, then `~/.ctrlyoke/scripts/`.",
  "finalStep.workflow.secrets": "Secret environment-variable names granted to this prompt or workflow. Prompt-level secrets replace workflow-level secrets (no merging). Use null to explicitly disable an inherited grant array; inline !NAME references in prompt text remain authoritative grants. Not substituted: Secret grant approval is keyed to authored grant names.",
  "finalStep.workflow.sessionId": "Session ID for resuming CLI conversations. Can be: a string (exact CLI session ID to resume), a number (prompt reference: 1 = use session from first prompt), or the special value \"finalStep\" (resume the session established by the most recent final step execution — works on any prompt, not just the final step itself; on first pass when no final step session exists yet, a new session starts). When omitted and resumeSession=true, automatically resumes previous prompt's session. Working file runtime metadata stores the actual session ID used during execution. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "finalStep.workflow.shell": "Pin the shell that runs this script's inline text. Used only when `script` is inline text rather than a path to a script file with a known extension. Free-form executable name or path, e.g. \"pwsh\", \"bash\", \"cmd\". Overrides the `terminal.shellExecutable` setting for this one script; falls back to it, then platform auto-detect, when omitted. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "finalStep.workflow.skills": "Portable ctrlyoke prompt attachments. For skills found inside a trusted root, ctrlyoke adds the skill name, path, and description to the prompt so the harness can read the SKILL.md file when it uses the skill; skill files outside trusted roots are read and embedded. This makes workflow skills available on every harness. The Agents & Skills settings page separately manages optional harness-native discovery directories whose behavior varies by harness; native discovery does not determine workflow skills support. Prompt-level skills replace workflow-level skills (no merging). On a step, null (None in the step properties) disables inherited workflow skills; skills declared by the selected agent still attach. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "finalStep.workflow.timeoutSec": "Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "finalStep.workflow.toolPermissions": "Tool permission overrides for this prompt/workflow. Resolves prompt → workflow → the `defaults.toolPermissions` setting. Set mode to 'none' to pass no permission flags and rely entirely on the harness's own local configuration; null behaves the same as mode 'none'. Not substituted: Permission posture must match the reviewed value.",
  "finalStep.workflow.toolPermissions.allowedTools": "Tool patterns to allow (used in custom mode). Supported by Copilot CLI, Claude CLI, Qwen Code, OpenCode, and Antigravity. Qwen uses inline granular support. OpenCode delivers permissions through OPENCODE_CONFIG_CONTENT and writes no workspace opencode.json. Antigravity cannot translate web search or subagent tools, or allow a command chain piecemeal. Codex has no allow list, so Allowed Tools are NOT ENFORCED there; its sandbox and approval modes decide what runs.",
  "finalStep.workflow.toolPermissions.deniedTools": "Tool patterns to deny (takes precedence over allow list). Supported by Copilot CLI, Claude CLI, Qwen Code, OpenCode, and Antigravity. Qwen uses inline granular support. OpenCode delivers permissions through OPENCODE_CONFIG_CONTENT and writes no workspace opencode.json. Antigravity cannot translate web search, subagent, or list/search denials. Codex enforces only `mcp__<server>__<tool>` entries for MCP servers the workflow attaches, passed as that server's `disabled_tools`; it does NOT ENFORCE shell or other tool patterns.",
  "finalStep.workflow.toolPermissions.headlessApprovalTimeoutSec": "Maximum time in seconds to wait for a dashboard response to a headless approval request. Qwen Code may impose a lower limit on older versions.",
  "finalStep.workflow.toolPermissions.headlessApprovals": "How a headless step handles a tool approval request. `deny` answers immediately; `ask` publishes a request to connected dashboards and denies if no dashboard can answer. Applies to Claude Code `custom` requests and `auto` judge escalations, Qwen Code approval requests, Codex CLI 0.146.0+ command, file-change and permission requests, Copilot CLI 1.0.112+ ACP requests in `custom` mode, and OpenCode 2.3.0+ plugin requests when using its private standalone server. OpenCode 1 and OpenCode 2 versions before 2.3.0 continue to reject headless approval requests; an explicit `--server` also disables the per-process control channel. Copilot `auto` stays on its assisted-approval path and does not use this ACP channel. No allow-always option is offered.",
  "finalStep.workflow.toolPermissions.mode": "Permission mode. 'dangerouslyAllowAll' bypasses all restrictions. 'allowAll' auto-grants all but respects the deny list. 'auto' lets the harness's own safety judge approve or block each request; the deny list always blocks, while the allow list pre-approves tools without limiting what runs. Unsupported harnesses run with custom tool permissions and report a warning. Codex auto review can approve sandbox escalations. 'custom' uses allowedTools + deniedTools. 'none' passes no permission flags at all — it does not deny tools; the harness applies whatever permissions are configured in its own local settings (e.g. ~/.claude/settings.json, Copilot CLI config). Not substituted: This structural field or identity value stays as authored.",
  "finalStep.workflow.type": "Optional step type discriminator. When omitted, the step is treated as an AI prompt (backwards compatible). Not substituted: This structural field or identity value stays as authored.",
  "finalStep.workflow.usageGuard": "Before each prompt step starts, pause at its boundary if its harness has a fresh quota window at or above the threshold, or move the step to a `fallbackHarnesses` entry with room. Omitted, the workflow uses `defaults.usageGuard` from settings (off unless you set one); `null` turns the guard off even when settings has a default. A child workflow uses its own value, or the settings default when it sets none; it never inherits its parent's. Stale or missing quota data, or disabled usageTracking.enabled, never pauses.",
  "finalStep.workflow.usageGuard.fallbackHarnesses": "Harnesses to move a step to instead of pausing, tried in order. A fallback is used only when it is not the step's own harness, is ready, has no fresh quota window at or above the threshold (missing or stale quota counts as room), and offers a model of the same family as the step's model, such as Copilot's `claude-opus-5.5` for Claude Code's `opus`. The first model of that family in the fallback's model list is used. A step with no model, or a model with no known family, never falls back, and a step that would resume a session never falls back. The move applies to that dispatch and its retries only; the workflow is not edited, and the step's run record shows the harness and model that ran. In a parallel group each member falls back on its own, and the group pauses if any member over the threshold can't. When no fallback qualifies, the run pauses.",
  "finalStep.workflow.usageGuard.pauseAtPercentUsed": "Pause when a fresh quota window is at or above this percentage used.",
  "finalStep.workflow.usageGuard.resumeAtReset": "The host that owns the run resumes it about a minute after the window resets.",
  "finalStep.workflow.vars": "Default values for `{{varName}}` substitutions. Not substituted: Variables are not recursively expanded.",
  "finalStep.workflow.workflow": "A workflow file path (not variable-substituted), or an authored inline workflow definition. Inline workflows may contain their own steps, parallel groups, final step and nested workflows.",
  "finalStep.workflow.worktree": "Run the workflow in the working checkout or in a Git worktree. When omitted, the `defaults.worktree` setting applies.",
  "finalStep.workflow.worktree.base": "Optional Git ref resolved to a commit when the worktree is created.",
  "finalStep.workflow.worktree.branch": "Local Git branch name for the named worktree.",
  "finalStep.workflow.worktree.directory": "Optional long-lived directory for this named worktree, so one directory can hold different branches over time. Use an absolute path, a ~-prefixed path, or a bare name with no slash or backslash; relative paths containing separators are rejected. A bare name reuses the registered linked worktree whose directory has that exact name (or the directory ctrlyoke derived for a branch of that name); otherwise ctrlyoke creates the directory as `<worktree root>/<name>`, with no hash suffix, or as `<worktrees.root>/<repository>-<hash>/<name>` when the shared `worktrees.root` setting is set. When `branch` differs from the branch the directory holds, ctrlyoke switches it only when it is clean and never switches it back. Omit to derive the directory from the branch.",
  "finalStep.workflow.worktree.keep": "Keeps the managed worktree directory after the run instead of removing it. Without it, appending a follow-up prompt recreates the directory from the branch; ignored files such as node_modules are gone and the setup command runs again, so a long setup pays that cost on every append. Removing the directory also ends filesystem undo for that run. Not substituted: This structural field or identity value stays as authored.",
  "finalStep.workflow.worktree.merge": "Merge the managed branch into the captured source checkout after the run. Not substituted: This structural field or identity value stays as authored.",
  "finalStep.workflow.worktree.mode": "Always `managed`: a fresh worktree and branch for each run.",
  "finalStep.workflow.worktree.setup": "Optional setup command run after a new managed worktree is created. Setup is outside the step-scoped errorBehavior policy: it runs before any step is in flight, so a non-succeeded setup blocks the worktree and the next Run re-runs it; a succeeded outcome is skipped.",
  "finalStep.workflow.worktreePresets": "Named worktree presets that MCP agents may attach to an appended step by name (`worktree: { use: \"<name>\" }`), queuing it as a lane: a single-step sub-workflow that runs in its own managed worktree. Only the managed object form is accepted, so every use creates a fresh branch. Agents can choose a preset but can never supply or override its fields, including `setup`. The preset is copied into the lane when it is queued, so later edits do not change lanes already queued. Without this property, agents cannot queue steps in their own worktree. Not substituted: Preset definitions are author-only contracts; a preset's base and setup are substituted by the lane once copied into its worktree.",
  "finalStep.workflow.worktreePresets.*": "Managed creates a throw-away worktree and branch per run and removes the directory when the workflow completes, leaving the branch for review; pick it for isolated runs you will not follow up on.",
  "finalStep.workflow.worktreePresets.*.base": "Optional Git ref resolved to a commit when the worktree is created.",
  "finalStep.workflow.worktreePresets.*.keep": "Keeps the managed worktree directory after the run instead of removing it. Without it, appending a follow-up prompt recreates the directory from the branch; ignored files such as node_modules are gone and the setup command runs again, so a long setup pays that cost on every append. Removing the directory also ends filesystem undo for that run. Not substituted: This structural field or identity value stays as authored.",
  "finalStep.workflow.worktreePresets.*.merge": "Merge the managed branch into the captured source checkout after the run. Not substituted: This structural field or identity value stays as authored.",
  "finalStep.workflow.worktreePresets.*.mode": "Always `managed`: a fresh worktree and branch for each run.",
  "finalStep.workflow.worktreePresets.*.setup": "Optional setup command run after a new managed worktree is created. Setup is outside the step-scoped errorBehavior policy: it runs before any step is in flight, so a non-succeeded setup blocks the worktree and the next Run re-runs it; a succeeded outcome is skipped.",
  "general": "General format, template, and behavior settings.",
  "general.autoLoadRecentSession": "When a window opens, reopen the workflow the dashboard was last showing, or the most recently modified workflow if there is none or its run no longer exists. When off, every new window starts on a new workflow, and a hosted browser without a workflow in its URL shows the same workflow as the VS Code panel. Reloading the dashboard later in the same session always keeps its current workflow.",
  "general.defaultFormat": "Default file format for new workflows.",
  "general.defaultTemplate": "Default template to use for new workflows.",
  "general.omitPreviouslyAttachedAgentsSkillsOnResume": "When resuming an existing session, omit only agent/skill declarations that were already attached earlier in that same session.",
  "harness": "Harness to use for this prompt. Determines which AI CLI executes the prompt. Optional - defaults to the `defaults.harness` setting.",
  "hooks": "User-defined hooks run alongside ctrlyoke's completion-detection hooks. Supported events vary by harness; unsupported events are silently skipped.",
  "hooks[].command": "Command to execute. Resolved relative to workspace root if not absolute.",
  "hooks[].env": "Each hook receives only its own env values, merged over the harness environment when it runs. These values are not added to the harness process environment, but are written to a per-step temp file readable by the local user, so they are not hidden from a model with shell access. Secret references are allowed only as ${secret:NAME} values.",
  "hooks[].event": "Logical hook event. Unsupported events for the active harness are silently skipped. 'stop' maps to Stop (Claude/Qwen/Antigravity), Stop (Codex), agentStop (Copilot). 'notification' maps to Notification (Claude/Qwen), notification (Copilot), and is n/a for Codex/Antigravity/OpenCode.",
  "hooks[].timeoutSec": "Maximum time a user hook may run, in seconds. Applied by Copilot, Claude Code, Codex, Qwen Code, Antigravity, and OpenCode; harnesses that do not support per-hook timeouts use their own limit.",
  "ignoreCase": "Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "languageServers": "Managed language server definitions and language selections for the workspace editor.",
  "languageServers.definitions": "Server id to command definition. Workspace definitions remain pending until the user approves them.",
  "languageServers.definitions.*": "Command, supported languages, and root markers for one managed language server.",
  "languageServers.definitions.*.command": "Executable followed by its arguments. For example: [\"pyright-langserver\", \"--stdio\"].",
  "languageServers.definitions.*.env": "Environment variables passed to the server process.",
  "languageServers.definitions.*.extensions": "File extensions served, without a leading dot.",
  "languageServers.definitions.*.languages": "LSP language ids served by this definition.",
  "languageServers.definitions.*.rootMarkers": "Files or directories used to find the project root.",
  "languageServers.idleShutdownMinutes": "User-only idle timeout in minutes before a server without open documents is stopped. 0 disables idle shutdown.",
  "languageServers.maxRunning": "User-only maximum number of concurrently running language servers.",
  "languageServers.settings": "Server id to LSP initialization and workspace/configuration settings.",
  "languageServers.startOnLaunch": "User-only opt-in to start selected language servers when the hosted server launches. Defaults to lazy startup.",
  "languageServers.use": "Language id to selected server id, or false to disable language intelligence. Workspace scope may select available servers.",
  "maxSteps": "Maximum number of entries in the run steps array. A whole-value {{name}} placeholder is coerced and validated at run start.",
  "mcpServers": "MCP servers to attach to the harness for this prompt/workflow. Registry IDs resolve against ctrlyoke's managed MCP registry. Include \"ctrlyoke\" to let the harness append steps through ctrlyoke's MCP server (a dynamic workflow). Use /mcp:<server-id> in the prompt to force-attach a managed server; an inline reference wins over null, which otherwise explicitly disables inherited servers. Not substituted: Entries launch programs and carry authored secret grants.",
  "mcpServers[]": "A well-known MCP server ID, a user-defined server configuration, or the built-in `ctrlyoke` server with optional deniedTools. For the built-in server, deniedTools lists bare tool names to disable (for example, [\"append_step\"]).",
  "mcpServers[].args": "Arguments to pass to the command (stdio servers only)",
  "mcpServers[].autoApprove": "Tools to auto-approve from this MCP server: true = all tools, string[] = tool names. For Copilot CLI, server IDs must not match built-in permission kinds or contain whitespace, parentheses, or commas, and tool names must not contain parentheses or commas.",
  "mcpServers[].command": "Command to run the MCP server process (stdio servers, e.g. \"npx\" or \"node\")",
  "mcpServers[].deniedTools": "Tool names from this server to deny at execution time. Use bare tool names without the mcp__<serverid>__ prefix (e.g. [\"append_step\"]). Translated to mcp__<id>__<tool> deny patterns and merged into the harness permission args. Supported on harnesses that accept tool deny patterns.",
  "mcpServers[].description": "Human-readable description shown in MCP Manager. ctrlyoke-only metadata — deliberately omitted by every harness export path so it never leaks an unrecognized key into an external tool's native config file.",
  "mcpServers[].env": "Environment variables for the server process (stdio servers only)",
  "mcpServers[].headers": "HTTP headers to send with every request (remote servers only, e.g. { \"Authorization\": \"Bearer token\" }). Secret references are allowed as ${secret:NAME} values.",
  "mcpServers[].id": "Unique server identifier",
  "mcpServers[].transport": "Transport protocol for remote servers. Defaults to \"streamable-http\".",
  "mcpServers[].url": "Remote endpoint URL for streamable-http or SSE servers (e.g. \"https://mcp.example.com\")",
  "model": "AI model to use for this prompt. Model IDs are harness-specific, so a workflow-level model applies only to steps that run on the workflow's harness; a step on another harness that omits model uses that harness's defaults.models setting. Some harnesses replace a model they don't support with their default and log a warning, while others pass it through and the harness CLI may reject it. 'none' (None (harness default) in the dashboard) passes no model flag, so the harness CLI uses its own configured default model; it is also the out-of-the-box defaults.models value for every harness. Use it as well when you pass the model yourself in additionalArgs (e.g. a custom Bedrock model string). Optional - defaults to the harness's defaults.models setting.",
  "modelPricing": "Optional per-harness/per-model USD pricing overrides. User and workspace scopes merge per model, with workspace rates taking precedence for the same model. Rates are USD per one million tokens.",
  "name": "Optional human-readable display label shown in the ctrlyoke dashboard. If omitted, the dashboard shows a preview of the step's prompt or script text. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "notifications": "Notification settings.",
  "notifications.browser": "Browser notification settings.",
  "notifications.browser.mode": "When to send browser notifications. 'connectedOnly' fires while the hosted dashboard is open; 'push' enables background push notifications.",
  "notifications.events": "Which events trigger notifications.",
  "notifications.events.awaitingInput": "Notify once each time the harness stops to ask you something: a permission prompt or a question. ctrlyoke listens to the one native hook that means this on each harness: permission and question notifications on Copilot CLI, Claude Code and Qwen Code, and permission requests on Codex CLI and OpenCode. Idle notifications and tool calls the harness approves on its own don't notify. Antigravity provides no such hook.",
  "notifications.events.hookEvents": "Which hook events trigger notifications. All default to false (opt-in).",
  "notifications.events.hookEvents.error": "Notify when the harness reports a session-level error.",
  "notifications.events.hookEvents.notification": "Notify when the harness displays a notification, including prompts that may require user input.",
  "notifications.events.hookEvents.permissionRequest": "Notify when the AI requests permission to perform an action.",
  "notifications.events.hookEvents.postToolUse": "Notify after the AI receives the result of a tool call.",
  "notifications.events.hookEvents.preToolUse": "Notify before the AI invokes a tool.",
  "notifications.events.hookEvents.sessionStart": "Notify when a new AI session is created.",
  "notifications.events.hookEvents.stop": "Notify when the AI agent finishes responding.",
  "notifications.events.hookEvents.userPromptSubmit": "Notify when a user prompt is submitted to the AI.",
  "notifications.events.promptComplete": "When to notify on individual prompt completion.",
  "notifications.events.workflowComplete": "When to notify on workflow completion.",
  "notifications.includePromptName": "Include the prompt name in the notification message.",
  "notifications.includeWorkflowName": "Include the workflow name in the notification message.",
  "notifications.onlyWhenWindowUnfocused": "Suppress notifications while the VS Code window or hosted dashboard is focused.",
  "notifications.toastLevel": "Minimum severity for operational toast/feedback popups, such as action results (save failures and validation errors); separate from completion notifications.",
  "notifications.vscode": "VS Code notification settings.",
  "notifications.vscode.enabled": "Show VS Code notification popups for workflow and step completion and for hook events. Operational messages are controlled by `notifications.toastLevel` instead.",
  "onFail": "What to do when the script fails or its `returns` check does not match. 'continue': log a warning and advance the queue. 'stopWorkflow': halt execution (default). A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "onPass": "What to do when the script passes (exit 0 / returns matches). 'continue': advance the queue (default). 'stopWorkflow': halt execution immediately. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "operator": "How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "parallelGroups": "Normalized working-file topology for authored parallel groups.",
  "parallelGroups[]": "Normalized working-file topology for one authored parallel group.",
  "permissions": "Path trust and secret redaction settings.",
  "permissions.heuristicSecretRedactionEnabled": "Apply pattern-based heuristics (e.g. 'token=...', 'Bearer ...', private-key blocks) when redacting logs, transports, exports, and history, in addition to exact matches of resolved managed/env secret values. Exact-value redaction of secrets ctrlyoke actually resolved always stays on regardless of this setting. Disable this if the heuristics are over-matching and corrupting legitimate output, such as code samples or public identifiers that merely look like credentials.",
  "permissions.trustedExternalRoots": "Absolute directory paths outside the workspace that ctrlyoke may read for prompt attachments and open from file links. Workspace files are always allowed. User-scope entries are trusted immediately; workspace-scope entries require a one-time batch approval before they take effect. Approved roots are also passed to the harness, and become extra writable roots of its sandbox when `sandbox` resolves to true (none under `sandboxMode: read-only`); they do not limit terminal commands while the sandbox is off.",
  "preCondition": "Script gate that runs before the prompt. Determines whether to run the prompt, skip it, or stop the workflow. When set at workflow level, all prompts inherit it unless overridden. On a step, null (None in the step properties) disables an inherited pre-condition.",
  "preCondition.compareSource": "Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "preCondition.env": "Environment map consumed by the script process. Secret references are allowed only as ${secret:NAME} values.",
  "preCondition.expected": "Value the compare source is compared against. Omit it to pass when the script exits 0 — there is no boolean form, and 'true'/'false' are not accepted as exit-code values. Omitting it while `compareSource` or `operator` states a comparison is allowed but ignores that comparison and still falls back to exit code 0; the dashboard flags this as a warning rather than refusing the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "preCondition.ignoreCase": "Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "preCondition.maxRetries": "Maximum number of retry attempts. `-1` means unlimited. 0 means no retries by default, or 1-100 for a specific limit. When onPass or onFail is 'retry' and this field is omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "preCondition.mcpLiteralEnvKeys": "Internal provenance for MCP supplied literal env values.",
  "preCondition.onFail": "What to do when the pre-condition check fails. 'continue': run the prompt anyway (pre-condition is advisory). 'skipPrompt': skip this prompt and advance the queue (default). 'stopWorkflow': halt execution. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "preCondition.onPass": "What to do when the pre-condition check passes (script exits 0 / returns matches). 'continue': run the prompt (default). 'skipPrompt': skip this prompt and advance the queue. 'stopWorkflow': halt execution. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "preCondition.operator": "How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "preCondition.params": "Values for the preset's declared environment parameters.",
  "preCondition.passRetryPrompt": "Template for the prompt sent after the end condition passes and onPass is 'retry'. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource); both prefixes are substituted on a pass retry. If omitted, the step's own prompt is re-sent.",
  "preCondition.retryPrompt": "Template for retry prompt. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource). $preCondition:* works in the step and retry prompts; $endCondition:* is only available in the retry prompt.",
  "preCondition.returns": "Removed — renamed to `expected`, and 'true'/'false' are no longer mapped onto exit codes. Omit it entirely to pass on exit code 0.",
  "preCondition.script": "Shell command or path to script. Relative paths are checked in this order: execution directory, workspace root, `.ctrlyoke/`, then `~/.ctrlyoke/scripts/`.",
  "preCondition.shell": "Pin the shell that runs this script's inline text. Used only when `script` is inline text rather than a path to a script file with a known extension. Free-form executable name or path, e.g. \"pwsh\", \"bash\", \"cmd\". Overrides the `terminal.shellExecutable` setting for this one script; falls back to it, then platform auto-detect, when omitted. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "preCondition.timeoutSec": "Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "preCondition.use": "Name of the workflow condition preset.",
  "priorContext": "Controls injection of prior prompt outputs into this prompt's text before sending to the AI. 'all' injects all prior queue prompt outputs; 'previous' injects the immediately preceding queue prompt output; 'none' disables injection; 'finalStepAll' injects all previous final-step pass outputs; 'finalStepPrevious' injects the immediately preceding final-step pass output; { previous: N } injects the last N queue outputs before this prompt; an array of integers ([1, 3]) injects specific prompts by 1-based index; or { workflow, run? } imports resolved output from a completed run of another workflow in this workspace. 'workflow' accepts the workflow's name, workflow key, or key without its timestamp suffix; 'run' is an optional run number or stable run reference. When 'run' is omitted, the workflow's latest completed run is used. Addresses never contain local paths. When omitted, no context is injected. Note: combining with resumeSession:true may duplicate context (accepted limitation). Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "priorContext.parent": "Which of the parent workflow's outputs to include, chosen like a same-run priorContext: a keyword, step numbers in the parent's own numbering, or { previous: N }. It does not take another run or a nested { parent }.",
  "priorContext.parent.previous": "How many of the most recent earlier outputs to include",
  "priorContext.parent[]": "1-based prompt number",
  "priorContext.previous": "How many of the most recent earlier outputs to include",
  "priorContext.run": "Which run of the workflow to import: its number, or its run reference. Omit it to use the workflow's latest completed run, which moves on as new runs complete. A run named here cannot be deleted while a workflow references it. A string placeholder resolves at dispatch and must become an integer or stable run reference.",
  "priorContext.workflow": "The workflow to import from, in this workspace: its workflow key (Copy Workflow Key in the workflow list's context menu), its name, or its key without the timestamp suffix. Names are matched case-insensitively, and a name shared by several workflows is an error at execution, so use the key to be exact.",
  "priorContextDetail": "How much prior output to include. 'full' includes the complete bounded transcript; 'summary' includes the authored prompt head, changed files, and text tail. Resolves prompt → workflow. Inline :summary references ($previous:summary, $step:summary:1,3) select summary for that reference. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "priorContext[]": "1-based prompt number",
  "prompt": "The prompt text to send to the AI. Can be either: (1) Final-form prompt text with context references expanded inline before sending — use @path/to/file or @path/to/dir/ for files/directories, and #selection:path:line-line or #sym.<kind>:path:symbol:line-line for file excerpts and symbols. ctrlyoke inserts the kinded #sym.<kind>: form; hand-authored #sym:path:symbol:line-line remains valid and generic. OR (2) A file path to a .prompt.md, .md, or .txt file containing the prompt. File paths are resolved relative to the prompt file's directory, then workspace root, then .ctrlyoke directory. Absolute paths are also supported.",
  "queue": "Queue management settings.",
  "queue.maxParallelSteps": "Maximum number of active members in a parallel step group.",
  "queue.maxSteps": "Maximum number of entries in the run's steps array, including disabled steps and each member of a parallel group. Checked before execution starts and after steps are appended; retries and final-step passes do not add entries. A workflow's own `maxSteps` replaces this value for that workflow, so a workflow `maxSteps: -1` lifts this cap. Dashboard appends, MCP `append_step`, and run continuation enforce the same resolved limit. `-1` disables the queue-size limit.",
  "queue.maxWorkflowExecutionTimeSec": "Maximum active execution time in seconds for a workflow. Checked at safe step, parallel-group, final-step, and retry boundaries; paused time is excluded. `-1` disables the workflow-time limit.",
  "resumeSession": "Whether this step continues an earlier step's conversation instead of starting a new session. When omitted, a step inherits the workflow's value and a workflow inherits the `defaults.resumeSession` setting (default: true). Without a sessionId, a resuming step continues the most recent earlier step on the same harness, skipping steps that ran on other harnesses; the first step always starts a new session. Set false where each step must start fresh, such as orchestrated loops whose steps are self-contained. Retries continue in the same session by default; set endCondition.resumeSessionOnRetry=false to start a fresh session for each retry. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "returns": "Removed — renamed to `expected`, and 'true'/'false' are no longer mapped onto exit codes. Omit it entirely to pass on exit code 0.",
  "runs": "Execution run retention settings. History is always on.",
  "runs.historySearchCacheMb": "Approximate working-set budget in MB for caching parsed history-search documents from the most recent runs, evicted oldest-first when exceeded. Bounds real extension-host process memory (RSS), not a literal byte count — actual RSS runs above this number due to V8 overhead the estimate can't see, so the default is calibrated from measured RSS on a real index rather than the byte math alone. 0 disables the cache.",
  "runs.maxRuns": "Maximum runs kept per workflow. When a new run starts, that workflow's oldest runs are permanently deleted, definition and output together, without passing through Recently deleted. Running runs and runs another workflow uses as prior context are kept, so the count can briefly exceed the limit. `-1` means unlimited.",
  "sandbox": "Terminal-command containment, separate from tool approval. `true` turns the harness's sandbox on: terminal commands may write only what `sandboxMode` allows. `false` (the shipped `defaults.sandbox`) turns the harness's sandbox off, overriding a sandbox you enabled in the harness's own settings: Codex gets `-s danger-full-access`, Claude Code `sandbox.enabled: false`, Copilot CLI `--no-sandbox` and Qwen Code `--sandbox=false` with `QWEN_SANDBOX=false`; Antigravity CLI and OpenCode have nothing to turn off. An organization or managed policy that forces a sandbox still wins. `null` (None) passes no sandbox flags, so the harness's own settings apply; with `toolPermissions` mode `none` it hands both axes to the harness. When absent, inherits the workflow, then `defaults.sandbox`. Network access, harness file tools and MCP servers follow each harness's own sandbox policy. Only Codex CLI and Claude Code support `true`: on Copilot CLI, Antigravity CLI, Qwen Code and OpenCode a `true` written in the workflow or step fails the step at launch, while one inherited from `defaults.sandbox` is skipped with a warning and the harness's own settings apply. Not substituted: Permission posture must match the reviewed value.",
  "sandboxMode": "How strict `sandbox: true` is. `workspace-write` (the default) lets terminal commands write the workspace roots, approved external roots, temp directories and the harness's own caches. `read-only` lets them write none of the workspace: Codex runs `-s read-only` (which also covers its file edits), and Claude Code denies Bash writes to the workspace roots, while its built-in Write and Edit tools still follow tool permissions. Has no effect unless `sandbox` resolves to `true`. Resolves step → workflow → the `defaults.sandboxMode` setting. Not substituted: Permission posture must match the reviewed value.",
  "schemaVersion": "Settings format version. Absent means format 1. ctrlyoke stamps this field when it writes settings; an older host reads newer settings best-effort but refuses to write them.",
  "script": "Shell command or path to script. Relative paths are checked in this order: execution directory, workspace root, `.ctrlyoke/`, then `~/.ctrlyoke/scripts/`.",
  "secrets": "Secret environment-variable names granted to this prompt or workflow. Prompt-level secrets replace workflow-level secrets (no merging). Use null to explicitly disable an inherited grant array; inline !NAME references in prompt text remain authoritative grants. Not substituted: Secret grant approval is keyed to authored grant names.",
  "server": "ctrlyoke hosted server settings.",
  "server.autoStart": "Automatically start the hosted dashboard server when the VS Code extension activates. This is read at activation time; change it before reloading the window to affect startup.",
  "server.bindAddress": "Network interface to bind the server to. Use '127.0.0.1' for localhost only or '0.0.0.0' for all interfaces. The address is selected when the server starts; restart the hosted server after changing it.",
  "server.fallbackPorts": "Ordered ports to try, in order, if 'port' is already in use, before falling back to an OS-assigned port. Useful for a stable, bookmarkable URL across restarts when 'port' is often taken by another running instance. These ports are selected when the server starts; restart the hosted server after changing them.",
  "server.iconBgColor": "Background color for the workspace icon (hex, e.g. '#1076ba'). Applies to the SVG favicon and PWA homescreen icon.",
  "server.iconFgColor": "Foreground (path/stroke) color for the workspace icon (hex, e.g. '#ffffff'). Applies to the SVG favicon and PWA homescreen icon.",
  "server.port": "Port for the ctrlyoke hosted server. The port is selected when the server starts; restart the hosted server after changing it.",
  "server.publicHostname": "Hostname other devices use to reach this computer from outside your network, such as a Tailscale MagicDNS name, a dynamic DNS name, or a public IPv4 address. Just the name: no https://, port, or path. Used only when the server listens on all interfaces: it is added to a generated HTTPS certificate (generate the certificate again after changing it) and offered under Connect via for the link and QR code. Leave empty to use only this computer's detected network addresses.",
  "server.theme": "Color theme for the hosted server UI.",
  "server.tls": "TLS configuration for the hosted server.",
  "server.tls.certPath": "Path to the TLS certificate file.",
  "server.tls.enabled": "Whether TLS is enabled.",
  "server.tls.keyPath": "Path to the TLS private key file.",
  "sessionId": "Session ID for resuming CLI conversations. Can be: a string (exact CLI session ID to resume), a number (prompt reference: 1 = use session from first prompt), or the special value \"finalStep\" (resume the session established by the most recent final step execution — works on any prompt, not just the final step itself; on first pass when no final step session exists yet, a new session starts). When omitted and resumeSession=true, automatically resumes previous prompt's session. Working file runtime metadata stores the actual session ID used during execution. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "shell": "Pin the shell that runs this script's inline text. Used only when `script` is inline text rather than a path to a script file with a known extension. Free-form executable name or path, e.g. \"pwsh\", \"bash\", \"cmd\". Overrides the `terminal.shellExecutable` setting for this one script; falls back to it, then platform auto-detect, when omitted. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "skills": "Portable ctrlyoke prompt attachments. For skills found inside a trusted root, ctrlyoke adds the skill name, path, and description to the prompt so the harness can read the SKILL.md file when it uses the skill; skill files outside trusted roots are read and embedded. This makes workflow skills available on every harness. The Agents & Skills settings page separately manages optional harness-native discovery directories whose behavior varies by harness; native discovery does not determine workflow skills support. Prompt-level skills replace workflow-level skills (no merging). On a step, null (None in the step properties) disables inherited workflow skills; skills declared by the selected agent still attach. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "spelling": "Spell checking in the prompt editor.",
  "spelling.enabled": "Underline misspelled words in the prompt editor and offer spelling fixes. When off, the dictionary is not loaded at all.",
  "spelling.words": "Custom words the spell checker always accepts, added from the editor with **Add to dictionary**. User and workspace lists are combined, so a team can share project terms in the workspace file while each person keeps a personal list. A word saved in lowercase matches any capitalization (`ctrlyoke` also accepts `Ctrlyoke` and `CTRLYOKE`); a word with a capital letter must match exactly (`GitHub` does not accept `github`).",
  "startedAt": "Timestamp when workflow started (working files only)",
  "statusLine": "Machine-only settings for providers that install a global statusline command.",
  "statusLine.byHarness": "Statusline configuration keyed by ctrlyoke harness ID.",
  "statusLine.byHarness.antigravity-cli": "Statusline settings for Antigravity CLI.",
  "statusLine.byHarness.antigravity-cli.customCommand": "Command to run for the provider's statusline output.",
  "statusLine.byHarness.antigravity-cli.enabled": "Install ctrlyoke's statusline command for this harness.",
  "statusLine.byHarness.antigravity-cli.format": "Statusline format for this harness, used only while 'useDifferentFormatPerHarness' is true.",
  "statusLine.byHarness.antigravity-cli.useCtrlyokeStyle": "Show ctrlyoke's branded statusline instead of custom-command output.",
  "statusLine.byHarness.claude-cli": "Statusline settings for Claude CLI.",
  "statusLine.byHarness.claude-cli.customCommand": "Command to run for the provider's statusline output.",
  "statusLine.byHarness.claude-cli.enabled": "Install ctrlyoke's statusline command for this harness.",
  "statusLine.byHarness.claude-cli.format": "Statusline format for this harness, used only while 'useDifferentFormatPerHarness' is true.",
  "statusLine.byHarness.claude-cli.useCtrlyokeStyle": "Show ctrlyoke's branded statusline instead of custom-command output.",
  "statusLine.byHarness.copilot-cli": "Statusline settings for Copilot CLI.",
  "statusLine.byHarness.copilot-cli.customCommand": "Command to run for the provider's statusline output.",
  "statusLine.byHarness.copilot-cli.enabled": "Install ctrlyoke's statusline command for this harness.",
  "statusLine.byHarness.copilot-cli.format": "Statusline format for this harness, used only while 'useDifferentFormatPerHarness' is true.",
  "statusLine.byHarness.copilot-cli.useCtrlyokeStyle": "Show ctrlyoke's branded statusline instead of custom-command output.",
  "statusLine.byHarness.qwen-cli": "Statusline settings for Qwen Code.",
  "statusLine.byHarness.qwen-cli.customCommand": "Command to run for the provider's statusline output.",
  "statusLine.byHarness.qwen-cli.enabled": "Install ctrlyoke's statusline command for this harness.",
  "statusLine.byHarness.qwen-cli.format": "Statusline format for this harness, used only while 'useDifferentFormatPerHarness' is true.",
  "statusLine.byHarness.qwen-cli.useCtrlyokeStyle": "Show ctrlyoke's branded statusline instead of custom-command output.",
  "statusLine.sharedFormat": "Statusline format every harness renders while 'useDifferentFormatPerHarness' is false.",
  "statusLine.useDifferentFormatPerHarness": "Configure each harness's statusline format independently. When false (the default), every harness renders 'sharedFormat' and the per-harness 'format' values are left untouched but unused.",
  "steps": "The ordered step queue. Each item is a prompt step, a script step, or a parallel group.",
  "steps[]": "Shared execution configuration properties used across workflow-level defaults, prompt-level overrides, and runtime metadata",
  "steps[]._runtime": "Per-prompt runtime execution metadata (optional, added automatically during execution). Not substituted: This structural field or identity value stays as authored.",
  "steps[]._runtime.additionalArgs": "Additional CLI flags appended to ctrlyoke's standard argument set. ctrlyoke continues to manage model, permissions, workspace dirs, and session flags normally. Tokens are injected before the tool permission args. Applies to all harnesses (copilot-cli, claude-cli, codex-cli, opencode-cli, qwen-cli, antigravity-cli). Flags are harness-specific, so workflow-level additionalArgs apply only to steps that run on the workflow's harness; a step on another harness that omits additionalArgs uses that harness's defaults.additionalArgs setting. On a step, null (None in the step properties) disables additional args even if the workflow or settings define some. Example: \"--effort high --max-turns 10\"",
  "steps[]._runtime.agent": "Portable ctrlyoke prompt attachment. Specify ONLY the agent name without file extensions (e.g., 'ctrlyoke-workflow-composer' for file 'ctrlyoke-workflow-composer.agent.md'). ctrlyoke attaches the agent's content to the prompt wrapped in <agentInstructions> tags, so it works the same on every harness. Native harness agent discovery is managed separately in the Agents & Skills settings page and does not determine workflow agent support. On a step, null (None in the step properties) disables the agent inherited from the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[]._runtime.childRunRef": "Run reference of the child run, used to locate its output and history.",
  "steps[]._runtime.childWorkflowKey": "Lineage key of the child run.",
  "steps[]._runtime.completedAt": "Timestamp when this prompt completed execution (set for all terminal states, not just successful completion)",
  "steps[]._runtime.contextWindowSize": "Context window size in tokens, captured from the last completed output",
  "steps[]._runtime.contextWindowUsed": "Context window tokens in use, captured from the last completed output",
  "steps[]._runtime.elapsed": "Completed prompt duration in seconds",
  "steps[]._runtime.endCondition": "End condition validation to run after this prompt completes. On a step, null (None in the step properties) disables the inherited workflow end condition, even if the workflow defines one. Omitting this field inherits the workflow-level end condition (if any).",
  "steps[]._runtime.endCondition.compareSource": "Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[]._runtime.endCondition.env": "Environment map consumed by the script process. Secret references are allowed only as ${secret:NAME} values.",
  "steps[]._runtime.endCondition.expected": "Value the compare source is compared against. Omit it to pass when the script exits 0 — there is no boolean form, and 'true'/'false' are not accepted as exit-code values. Omitting it while `compareSource` or `operator` states a comparison is allowed but ignores that comparison and still falls back to exit code 0; the dashboard flags this as a warning rather than refusing the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[]._runtime.endCondition.ignoreCase": "Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[]._runtime.endCondition.maxRetries": "Maximum number of retry attempts. `-1` means unlimited. 0 means no retries by default, or 1-100 for a specific limit. When onPass or onFail is 'retry' and this field is omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[]._runtime.endCondition.mcpLiteralEnvKeys": "Internal provenance for MCP supplied literal env values.",
  "steps[]._runtime.endCondition.onFail": "What to do when end condition fails. 'retry': re-run the AI prompt (up to maxRetries times); if retryPrompt is omitted, a fallback prompt includes the expected and actual values and script output. When maxRetries is omitted, one retry is allowed. 'continue': advance to the next step even if validation fails. 'stopWorkflow': halt execution at the first failure, even when retryPrompt is set. When onFail is omitted, a retryPrompt with a non-zero maxRetries (on the condition or in defaults.endCondition.maxRetries) retries before stopping; without one the workflow stops. An explicit onFail always wins over retryPrompt. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[]._runtime.endCondition.onPass": "What to do when the end condition passes. 'continue': advance to the next step (default). 'retry': re-run the step's prompt while the condition keeps passing, up to maxRetries; exhausting the retries advances to the next step. A failure during the loop is handled by onFail. 'stopWorkflow': halt execution immediately. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[]._runtime.endCondition.operator": "How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[]._runtime.endCondition.params": "Values for the preset's declared environment parameters.",
  "steps[]._runtime.endCondition.passRetryPrompt": "Template for the prompt sent after the end condition passes and onPass is 'retry'. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource); both prefixes are substituted on a pass retry. If omitted, the step's own prompt is re-sent.",
  "steps[]._runtime.endCondition.resumeSessionOnRetry": "Whether retries continue in the same session. Default: true (retries resume the existing session for context continuity). Set to false to start a fresh session for each retry.",
  "steps[]._runtime.endCondition.retryPrompt": "Template for retry prompt. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource). $preCondition:* works in the step and retry prompts; $endCondition:* is only available in the retry prompt.",
  "steps[]._runtime.endCondition.returns": "Removed — renamed to `expected`, and 'true'/'false' are no longer mapped onto exit codes. Omit it entirely to pass on exit code 0.",
  "steps[]._runtime.endCondition.script": "Shell command or path to script. Relative paths are checked in this order: execution directory, workspace root, `.ctrlyoke/`, then `~/.ctrlyoke/scripts/`.",
  "steps[]._runtime.endCondition.shell": "Pin the shell that runs this script's inline text. Used only when `script` is inline text rather than a path to a script file with a known extension. Free-form executable name or path, e.g. \"pwsh\", \"bash\", \"cmd\". Overrides the `terminal.shellExecutable` setting for this one script; falls back to it, then platform auto-detect, when omitted. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[]._runtime.endCondition.timeoutSec": "Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[]._runtime.endCondition.use": "Name of the workflow condition preset.",
  "steps[]._runtime.errorBehavior": "Internal-error policy for every step phase: pre-conditions, prompts/harnesses, end-conditions, and script steps. Resolves prompt → workflow → the `defaults.errorBehavior` setting. Worktree setup is outside this policy: setup runs before any step is in flight, so a non-succeeded setup blocks the worktree and the next Run is the recovery gesture. Use null to explicitly disable an inherited policy.",
  "steps[]._runtime.errorBehavior.maxRetries": "Maximum retry attempts when onError is retry or retryPhase. When omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[]._runtime.errorBehavior.onError": "What to do when a step phase cannot run or otherwise encounters an internal error. 'stopWorkflow': fail the step and stop the workflow (default). 'retry': re-run the whole step from its pre-condition, starting a fresh harness session; a harness error while sending an end-condition retry prompt also restarts the whole step. 'retryPhase': re-run only the phase that errored — an errored end-condition re-runs just its script against the existing response without another AI call, and a failed prompt is re-sent in a fresh harness session without re-running the pre-condition; if an end-condition retry prompt send fails, that retry prompt is resent in the existing session when available, otherwise a fresh session. For pre-conditions and script steps, retryPhase behaves like retry. 'continue': proceed as if the phase had not errored and record a warning. Each phase keeps its own retry count. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[]._runtime.errorBehavior.retryDelaySec": "Delay before retrying, in seconds. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[]._runtime.executionMode": "Where this step runs. 'interactive' uses a live PTY/TUI; 'headless' runs in the background with output in the Output panel. Pre/end-condition scripts always run headless. Omitting this field inherits the workflow/global default. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[]._runtime.failureKind": "Structured classification of the last failure for this step.",
  "steps[]._runtime.failureMessage": "Human-readable message describing the last harness/session failure.",
  "steps[]._runtime.harness": "Harness to use for this prompt. Determines which AI CLI executes the prompt. Optional - defaults to the `defaults.harness` setting.",
  "steps[]._runtime.hooks": "User-defined hooks run alongside ctrlyoke's completion-detection hooks. Supported events vary by harness; unsupported events are silently skipped.",
  "steps[]._runtime.hooks[].command": "Command to execute. Resolved relative to workspace root if not absolute.",
  "steps[]._runtime.hooks[].env": "Each hook receives only its own env values, merged over the harness environment when it runs. These values are not added to the harness process environment, but are written to a per-step temp file readable by the local user, so they are not hidden from a model with shell access. Secret references are allowed only as ${secret:NAME} values.",
  "steps[]._runtime.hooks[].event": "Logical hook event. Unsupported events for the active harness are silently skipped. 'stop' maps to Stop (Claude/Qwen/Antigravity), Stop (Codex), agentStop (Copilot). 'notification' maps to Notification (Claude/Qwen), notification (Copilot), and is n/a for Codex/Antigravity/OpenCode.",
  "steps[]._runtime.hooks[].timeoutSec": "Maximum time a user hook may run, in seconds. Applied by Copilot, Claude Code, Codex, Qwen Code, Antigravity, and OpenCode; harnesses that do not support per-hook timeouts use their own limit.",
  "steps[]._runtime.mcpServers": "MCP servers to attach to the harness for this prompt/workflow. Registry IDs resolve against ctrlyoke's managed MCP registry. Include \"ctrlyoke\" to let the harness append steps through ctrlyoke's MCP server (a dynamic workflow). Use /mcp:<server-id> in the prompt to force-attach a managed server; an inline reference wins over null, which otherwise explicitly disables inherited servers. Not substituted: Entries launch programs and carry authored secret grants.",
  "steps[]._runtime.mcpServers[]": "A well-known MCP server ID, a user-defined server configuration, or the built-in `ctrlyoke` server with optional deniedTools. For the built-in server, deniedTools lists bare tool names to disable (for example, [\"append_step\"]).",
  "steps[]._runtime.mcpServers[].args": "Arguments to pass to the command (stdio servers only)",
  "steps[]._runtime.mcpServers[].autoApprove": "Tools to auto-approve from this MCP server: true = all tools, string[] = tool names. For Copilot CLI, server IDs must not match built-in permission kinds or contain whitespace, parentheses, or commas, and tool names must not contain parentheses or commas.",
  "steps[]._runtime.mcpServers[].command": "Command to run the MCP server process (stdio servers, e.g. \"npx\" or \"node\")",
  "steps[]._runtime.mcpServers[].deniedTools": "Tool names from this server to deny at execution time. Use bare tool names without the mcp__<serverid>__ prefix (e.g. [\"append_step\"]). Translated to mcp__<id>__<tool> deny patterns and merged into the harness permission args. Supported on harnesses that accept tool deny patterns.",
  "steps[]._runtime.mcpServers[].description": "Human-readable description shown in MCP Manager. ctrlyoke-only metadata — deliberately omitted by every harness export path so it never leaks an unrecognized key into an external tool's native config file.",
  "steps[]._runtime.mcpServers[].env": "Environment variables for the server process (stdio servers only)",
  "steps[]._runtime.mcpServers[].headers": "HTTP headers to send with every request (remote servers only, e.g. { \"Authorization\": \"Bearer token\" }). Secret references are allowed as ${secret:NAME} values.",
  "steps[]._runtime.mcpServers[].id": "Unique server identifier",
  "steps[]._runtime.mcpServers[].transport": "Transport protocol for remote servers. Defaults to \"streamable-http\".",
  "steps[]._runtime.mcpServers[].url": "Remote endpoint URL for streamable-http or SSE servers (e.g. \"https://mcp.example.com\")",
  "steps[]._runtime.model": "AI model to use for this prompt. Model IDs are harness-specific, so a workflow-level model applies only to steps that run on the workflow's harness; a step on another harness that omits model uses that harness's defaults.models setting. Some harnesses replace a model they don't support with their default and log a warning, while others pass it through and the harness CLI may reject it. 'none' (None (harness default) in the dashboard) passes no model flag, so the harness CLI uses its own configured default model; it is also the out-of-the-box defaults.models value for every harness. Use it as well when you pass the model yourself in additionalArgs (e.g. a custom Bedrock model string). Optional - defaults to the harness's defaults.models setting.",
  "steps[]._runtime.preCondition": "Script gate that runs before the prompt. Determines whether to run the prompt, skip it, or stop the workflow. When set at workflow level, all prompts inherit it unless overridden. On a step, null (None in the step properties) disables an inherited pre-condition.",
  "steps[]._runtime.preCondition.compareSource": "Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[]._runtime.preCondition.env": "Environment map consumed by the script process. Secret references are allowed only as ${secret:NAME} values.",
  "steps[]._runtime.preCondition.expected": "Value the compare source is compared against. Omit it to pass when the script exits 0 — there is no boolean form, and 'true'/'false' are not accepted as exit-code values. Omitting it while `compareSource` or `operator` states a comparison is allowed but ignores that comparison and still falls back to exit code 0; the dashboard flags this as a warning rather than refusing the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[]._runtime.preCondition.ignoreCase": "Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[]._runtime.preCondition.maxRetries": "Maximum number of retry attempts. `-1` means unlimited. 0 means no retries by default, or 1-100 for a specific limit. When onPass or onFail is 'retry' and this field is omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[]._runtime.preCondition.mcpLiteralEnvKeys": "Internal provenance for MCP supplied literal env values.",
  "steps[]._runtime.preCondition.onFail": "What to do when the pre-condition check fails. 'continue': run the prompt anyway (pre-condition is advisory). 'skipPrompt': skip this prompt and advance the queue (default). 'stopWorkflow': halt execution. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[]._runtime.preCondition.onPass": "What to do when the pre-condition check passes (script exits 0 / returns matches). 'continue': run the prompt (default). 'skipPrompt': skip this prompt and advance the queue. 'stopWorkflow': halt execution. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[]._runtime.preCondition.operator": "How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[]._runtime.preCondition.params": "Values for the preset's declared environment parameters.",
  "steps[]._runtime.preCondition.passRetryPrompt": "Template for the prompt sent after the end condition passes and onPass is 'retry'. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource); both prefixes are substituted on a pass retry. If omitted, the step's own prompt is re-sent.",
  "steps[]._runtime.preCondition.retryPrompt": "Template for retry prompt. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource). $preCondition:* works in the step and retry prompts; $endCondition:* is only available in the retry prompt.",
  "steps[]._runtime.preCondition.returns": "Removed — renamed to `expected`, and 'true'/'false' are no longer mapped onto exit codes. Omit it entirely to pass on exit code 0.",
  "steps[]._runtime.preCondition.script": "Shell command or path to script. Relative paths are checked in this order: execution directory, workspace root, `.ctrlyoke/`, then `~/.ctrlyoke/scripts/`.",
  "steps[]._runtime.preCondition.shell": "Pin the shell that runs this script's inline text. Used only when `script` is inline text rather than a path to a script file with a known extension. Free-form executable name or path, e.g. \"pwsh\", \"bash\", \"cmd\". Overrides the `terminal.shellExecutable` setting for this one script; falls back to it, then platform auto-detect, when omitted. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[]._runtime.preCondition.timeoutSec": "Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[]._runtime.preCondition.use": "Name of the workflow condition preset.",
  "steps[]._runtime.priorContext": "Controls injection of prior prompt outputs into this prompt's text before sending to the AI. 'all' injects all prior queue prompt outputs; 'previous' injects the immediately preceding queue prompt output; 'none' disables injection; 'finalStepAll' injects all previous final-step pass outputs; 'finalStepPrevious' injects the immediately preceding final-step pass output; { previous: N } injects the last N queue outputs before this prompt; an array of integers ([1, 3]) injects specific prompts by 1-based index; or { workflow, run? } imports resolved output from a completed run of another workflow in this workspace. 'workflow' accepts the workflow's name, workflow key, or key without its timestamp suffix; 'run' is an optional run number or stable run reference. When 'run' is omitted, the workflow's latest completed run is used. Addresses never contain local paths. When omitted, no context is injected. Note: combining with resumeSession:true may duplicate context (accepted limitation). Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[]._runtime.priorContext.parent": "Which of the parent workflow's outputs to include, chosen like a same-run priorContext: a keyword, step numbers in the parent's own numbering, or { previous: N }. It does not take another run or a nested { parent }.",
  "steps[]._runtime.priorContext.parent.previous": "How many of the most recent earlier outputs to include",
  "steps[]._runtime.priorContext.parent[]": "1-based prompt number",
  "steps[]._runtime.priorContext.previous": "How many of the most recent earlier outputs to include",
  "steps[]._runtime.priorContext.run": "Which run of the workflow to import: its number, or its run reference. Omit it to use the workflow's latest completed run, which moves on as new runs complete. A run named here cannot be deleted while a workflow references it. A string placeholder resolves at dispatch and must become an integer or stable run reference.",
  "steps[]._runtime.priorContext.workflow": "The workflow to import from, in this workspace: its workflow key (Copy Workflow Key in the workflow list's context menu), its name, or its key without the timestamp suffix. Names are matched case-insensitively, and a name shared by several workflows is an error at execution, so use the key to be exact.",
  "steps[]._runtime.priorContextDetail": "How much prior output to include. 'full' includes the complete bounded transcript; 'summary' includes the authored prompt head, changed files, and text tail. Resolves prompt → workflow. Inline :summary references ($previous:summary, $step:summary:1,3) select summary for that reference. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[]._runtime.priorContext[]": "1-based prompt number",
  "steps[]._runtime.resolvedWorkflowPath": "Absolute path the workflow reference resolved to when the child launched.",
  "steps[]._runtime.resumeSession": "Whether this step continues an earlier step's conversation instead of starting a new session. When omitted, a step inherits the workflow's value and a workflow inherits the `defaults.resumeSession` setting (default: true). Without a sessionId, a resuming step continues the most recent earlier step on the same harness, skipping steps that ran on other harnesses; the first step always starts a new session. Set false where each step must start fresh, such as orchestrated loops whose steps are self-contained. Retries continue in the same session by default; set endCondition.resumeSessionOnRetry=false to start a fresh session for each retry. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[]._runtime.retryCount": "Number of retry attempts for this prompt",
  "steps[]._runtime.rewoundFailure": "Set when a failed step was rewound to pending, so its earlier history stays owned by this queue position.",
  "steps[]._runtime.sandbox": "Terminal-command containment, separate from tool approval. `true` turns the harness's sandbox on: terminal commands may write only what `sandboxMode` allows. `false` (the shipped `defaults.sandbox`) turns the harness's sandbox off, overriding a sandbox you enabled in the harness's own settings: Codex gets `-s danger-full-access`, Claude Code `sandbox.enabled: false`, Copilot CLI `--no-sandbox` and Qwen Code `--sandbox=false` with `QWEN_SANDBOX=false`; Antigravity CLI and OpenCode have nothing to turn off. An organization or managed policy that forces a sandbox still wins. `null` (None) passes no sandbox flags, so the harness's own settings apply; with `toolPermissions` mode `none` it hands both axes to the harness. When absent, inherits the workflow, then `defaults.sandbox`. Network access, harness file tools and MCP servers follow each harness's own sandbox policy. Only Codex CLI and Claude Code support `true`: on Copilot CLI, Antigravity CLI, Qwen Code and OpenCode a `true` written in the workflow or step fails the step at launch, while one inherited from `defaults.sandbox` is skipped with a warning and the harness's own settings apply. Not substituted: Permission posture must match the reviewed value.",
  "steps[]._runtime.sandboxMode": "How strict `sandbox: true` is. `workspace-write` (the default) lets terminal commands write the workspace roots, approved external roots, temp directories and the harness's own caches. `read-only` lets them write none of the workspace: Codex runs `-s read-only` (which also covers its file edits), and Claude Code denies Bash writes to the workspace roots, while its built-in Write and Edit tools still follow tool permissions. Has no effect unless `sandbox` resolves to `true`. Resolves step → workflow → the `defaults.sandboxMode` setting. Not substituted: Permission posture must match the reviewed value.",
  "steps[]._runtime.secrets": "Secret environment-variable names granted to this prompt or workflow. Prompt-level secrets replace workflow-level secrets (no merging). Use null to explicitly disable an inherited grant array; inline !NAME references in prompt text remain authoritative grants. Not substituted: Secret grant approval is keyed to authored grant names.",
  "steps[]._runtime.sessionId": "Session ID for resuming CLI conversations. Can be: a string (exact CLI session ID to resume), a number (prompt reference: 1 = use session from first prompt), or the special value \"finalStep\" (resume the session established by the most recent final step execution — works on any prompt, not just the final step itself; on first pass when no final step session exists yet, a new session starts). When omitted and resumeSession=true, automatically resumes previous prompt's session. Working file runtime metadata stores the actual session ID used during execution. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[]._runtime.skills": "Portable ctrlyoke prompt attachments. For skills found inside a trusted root, ctrlyoke adds the skill name, path, and description to the prompt so the harness can read the SKILL.md file when it uses the skill; skill files outside trusted roots are read and embedded. This makes workflow skills available on every harness. The Agents & Skills settings page separately manages optional harness-native discovery directories whose behavior varies by harness; native discovery does not determine workflow skills support. Prompt-level skills replace workflow-level skills (no merging). On a step, null (None in the step properties) disables inherited workflow skills; skills declared by the selected agent still attach. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[]._runtime.startedAt": "Timestamp when the executor claimed this step for dispatch",
  "steps[]._runtime.stepId": "Stable internal identity for this queue step within its run",
  "steps[]._runtime.terminalFailure": "Whether a failed member remains terminal for its parallel group. False when a per-step continue policy resolved the failure.",
  "steps[]._runtime.terminalStatus": "Terminal state of this prompt. Absent or 'completed' means successful completion. 'noTurnStarted' means the harness handled submitted input without beginning an AI turn. Used to restore the correct visual status after a working file reload.",
  "steps[]._runtime.toolPermissions": "Tool permission overrides for this prompt/workflow. Resolves prompt → workflow → the `defaults.toolPermissions` setting. Set mode to 'none' to pass no permission flags and rely entirely on the harness's own local configuration; null behaves the same as mode 'none'. Not substituted: Permission posture must match the reviewed value.",
  "steps[]._runtime.toolPermissions.allowedTools": "Tool patterns to allow (used in custom mode). Supported by Copilot CLI, Claude CLI, Qwen Code, OpenCode, and Antigravity. Qwen uses inline granular support. OpenCode delivers permissions through OPENCODE_CONFIG_CONTENT and writes no workspace opencode.json. Antigravity cannot translate web search or subagent tools, or allow a command chain piecemeal. Codex has no allow list, so Allowed Tools are NOT ENFORCED there; its sandbox and approval modes decide what runs.",
  "steps[]._runtime.toolPermissions.deniedTools": "Tool patterns to deny (takes precedence over allow list). Supported by Copilot CLI, Claude CLI, Qwen Code, OpenCode, and Antigravity. Qwen uses inline granular support. OpenCode delivers permissions through OPENCODE_CONFIG_CONTENT and writes no workspace opencode.json. Antigravity cannot translate web search, subagent, or list/search denials. Codex enforces only `mcp__<server>__<tool>` entries for MCP servers the workflow attaches, passed as that server's `disabled_tools`; it does NOT ENFORCE shell or other tool patterns.",
  "steps[]._runtime.toolPermissions.headlessApprovalTimeoutSec": "Maximum time in seconds to wait for a dashboard response to a headless approval request. Qwen Code may impose a lower limit on older versions.",
  "steps[]._runtime.toolPermissions.headlessApprovals": "How a headless step handles a tool approval request. `deny` answers immediately; `ask` publishes a request to connected dashboards and denies if no dashboard can answer. Applies to Claude Code `custom` requests and `auto` judge escalations, Qwen Code approval requests, Codex CLI 0.146.0+ command, file-change and permission requests, Copilot CLI 1.0.112+ ACP requests in `custom` mode, and OpenCode 2.3.0+ plugin requests when using its private standalone server. OpenCode 1 and OpenCode 2 versions before 2.3.0 continue to reject headless approval requests; an explicit `--server` also disables the per-process control channel. Copilot `auto` stays on its assisted-approval path and does not use this ACP channel. No allow-always option is offered.",
  "steps[]._runtime.toolPermissions.mode": "Permission mode. 'dangerouslyAllowAll' bypasses all restrictions. 'allowAll' auto-grants all but respects the deny list. 'auto' lets the harness's own safety judge approve or block each request; the deny list always blocks, while the allow list pre-approves tools without limiting what runs. Unsupported harnesses run with custom tool permissions and report a warning. Codex auto review can approve sandbox escalations. 'custom' uses allowedTools + deniedTools. 'none' passes no permission flags at all — it does not deny tools; the harness applies whatever permissions are configured in its own local settings (e.g. ~/.claude/settings.json, Copilot CLI config). Not substituted: This structural field or identity value stays as authored.",
  "steps[].additionalArgs": "Additional CLI flags appended to ctrlyoke's standard argument set. ctrlyoke continues to manage model, permissions, workspace dirs, and session flags normally. Tokens are injected before the tool permission args. Applies to all harnesses (copilot-cli, claude-cli, codex-cli, opencode-cli, qwen-cli, antigravity-cli). Flags are harness-specific, so workflow-level additionalArgs apply only to steps that run on the workflow's harness; a step on another harness that omits additionalArgs uses that harness's defaults.additionalArgs setting. On a step, null (None in the step properties) disables additional args even if the workflow or settings define some. Example: \"--effort high --max-turns 10\"",
  "steps[].agent": "Portable ctrlyoke prompt attachment. Specify ONLY the agent name without file extensions (e.g., 'ctrlyoke-workflow-composer' for file 'ctrlyoke-workflow-composer.agent.md'). ctrlyoke attaches the agent's content to the prompt wrapped in <agentInstructions> tags, so it works the same on every harness. Native harness agent discovery is managed separately in the Agents & Skills settings page and does not determine workflow agent support. On a step, null (None in the step properties) disables the agent inherited from the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].color": "Optional authored identity colour for this step. Not substituted: This structural field or identity value stays as authored.",
  "steps[].compareSource": "Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].enabled": "Whether this step executes. A whole-value {{name}} placeholder is coerced to boolean and validated at run start.",
  "steps[].endCondition": "End condition validation to run after this prompt completes. On a step, null (None in the step properties) disables the inherited workflow end condition, even if the workflow defines one. Omitting this field inherits the workflow-level end condition (if any).",
  "steps[].endCondition.compareSource": "Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].endCondition.env": "Environment map consumed by the script process. Secret references are allowed only as ${secret:NAME} values.",
  "steps[].endCondition.expected": "Value the compare source is compared against. Omit it to pass when the script exits 0 — there is no boolean form, and 'true'/'false' are not accepted as exit-code values. Omitting it while `compareSource` or `operator` states a comparison is allowed but ignores that comparison and still falls back to exit code 0; the dashboard flags this as a warning rather than refusing the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].endCondition.ignoreCase": "Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].endCondition.maxRetries": "Maximum number of retry attempts. `-1` means unlimited. 0 means no retries by default, or 1-100 for a specific limit. When onPass or onFail is 'retry' and this field is omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].endCondition.mcpLiteralEnvKeys": "Internal provenance for MCP supplied literal env values.",
  "steps[].endCondition.onFail": "What to do when end condition fails. 'retry': re-run the AI prompt (up to maxRetries times); if retryPrompt is omitted, a fallback prompt includes the expected and actual values and script output. When maxRetries is omitted, one retry is allowed. 'continue': advance to the next step even if validation fails. 'stopWorkflow': halt execution at the first failure, even when retryPrompt is set. When onFail is omitted, a retryPrompt with a non-zero maxRetries (on the condition or in defaults.endCondition.maxRetries) retries before stopping; without one the workflow stops. An explicit onFail always wins over retryPrompt. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].endCondition.onPass": "What to do when the end condition passes. 'continue': advance to the next step (default). 'retry': re-run the step's prompt while the condition keeps passing, up to maxRetries; exhausting the retries advances to the next step. A failure during the loop is handled by onFail. 'stopWorkflow': halt execution immediately. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].endCondition.operator": "How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].endCondition.params": "Values for the preset's declared environment parameters.",
  "steps[].endCondition.passRetryPrompt": "Template for the prompt sent after the end condition passes and onPass is 'retry'. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource); both prefixes are substituted on a pass retry. If omitted, the step's own prompt is re-sent.",
  "steps[].endCondition.resumeSessionOnRetry": "Whether retries continue in the same session. Default: true (retries resume the existing session for context continuity). Set to false to start a fresh session for each retry.",
  "steps[].endCondition.retryPrompt": "Template for retry prompt. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource). $preCondition:* works in the step and retry prompts; $endCondition:* is only available in the retry prompt.",
  "steps[].endCondition.returns": "Removed — renamed to `expected`, and 'true'/'false' are no longer mapped onto exit codes. Omit it entirely to pass on exit code 0.",
  "steps[].endCondition.script": "Shell command or path to script. Relative paths are checked in this order: execution directory, workspace root, `.ctrlyoke/`, then `~/.ctrlyoke/scripts/`.",
  "steps[].endCondition.shell": "Pin the shell that runs this script's inline text. Used only when `script` is inline text rather than a path to a script file with a known extension. Free-form executable name or path, e.g. \"pwsh\", \"bash\", \"cmd\". Overrides the `terminal.shellExecutable` setting for this one script; falls back to it, then platform auto-detect, when omitted. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].endCondition.timeoutSec": "Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].endCondition.use": "Name of the workflow condition preset.",
  "steps[].env": "Environment map consumed by the script process. Secret references are allowed only as ${secret:NAME} values.",
  "steps[].errorBehavior": "Internal-error policy for every step phase: pre-conditions, prompts/harnesses, end-conditions, and script steps. Resolves prompt → workflow → the `defaults.errorBehavior` setting. Worktree setup is outside this policy: setup runs before any step is in flight, so a non-succeeded setup blocks the worktree and the next Run is the recovery gesture. Use null to explicitly disable an inherited policy.",
  "steps[].errorBehavior.maxRetries": "Maximum retry attempts when onError is retry or retryPhase. When omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].errorBehavior.onError": "What to do when a step phase cannot run or otherwise encounters an internal error. 'stopWorkflow': fail the step and stop the workflow (default). 'retry': re-run the whole step from its pre-condition, starting a fresh harness session; a harness error while sending an end-condition retry prompt also restarts the whole step. 'retryPhase': re-run only the phase that errored — an errored end-condition re-runs just its script against the existing response without another AI call, and a failed prompt is re-sent in a fresh harness session without re-running the pre-condition; if an end-condition retry prompt send fails, that retry prompt is resent in the existing session when available, otherwise a fresh session. For pre-conditions and script steps, retryPhase behaves like retry. 'continue': proceed as if the phase had not errored and record a warning. Each phase keeps its own retry count. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].errorBehavior.retryDelaySec": "Delay before retrying, in seconds. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].executionMode": "Where this step runs. 'interactive' uses a live PTY/TUI; 'headless' runs in the background with output in the Output panel. Pre/end-condition scripts always run headless. Omitting this field inherits the workflow/global default. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].expected": "Value the compare source is compared against. Omit it to pass when the script exits 0 — there is no boolean form, and 'true'/'false' are not accepted as exit-code values. Omitting it while `compareSource` or `operator` states a comparison is allowed but ignores that comparison and still falls back to exit code 0; the dashboard flags this as a warning rather than refusing the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].failFast": "Stop the remaining members as soon as one member fails. Default: true. Not substituted: This structural field or identity value stays as authored.",
  "steps[].harness": "Harness to use for this prompt. Determines which AI CLI executes the prompt. Optional - defaults to the `defaults.harness` setting.",
  "steps[].hooks": "User-defined hooks run alongside ctrlyoke's completion-detection hooks. Supported events vary by harness; unsupported events are silently skipped.",
  "steps[].hooks[].command": "Command to execute. Resolved relative to workspace root if not absolute.",
  "steps[].hooks[].env": "Each hook receives only its own env values, merged over the harness environment when it runs. These values are not added to the harness process environment, but are written to a per-step temp file readable by the local user, so they are not hidden from a model with shell access. Secret references are allowed only as ${secret:NAME} values.",
  "steps[].hooks[].event": "Logical hook event. Unsupported events for the active harness are silently skipped. 'stop' maps to Stop (Claude/Qwen/Antigravity), Stop (Codex), agentStop (Copilot). 'notification' maps to Notification (Claude/Qwen), notification (Copilot), and is n/a for Codex/Antigravity/OpenCode.",
  "steps[].hooks[].timeoutSec": "Maximum time a user hook may run, in seconds. Applied by Copilot, Claude Code, Codex, Qwen Code, Antigravity, and OpenCode; harnesses that do not support per-hook timeouts use their own limit.",
  "steps[].ignoreCase": "Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].mcpServers": "MCP servers to attach to the harness for this prompt/workflow. Registry IDs resolve against ctrlyoke's managed MCP registry. Include \"ctrlyoke\" to let the harness append steps through ctrlyoke's MCP server (a dynamic workflow). Use /mcp:<server-id> in the prompt to force-attach a managed server; an inline reference wins over null, which otherwise explicitly disables inherited servers. Not substituted: Entries launch programs and carry authored secret grants.",
  "steps[].mcpServers[]": "A well-known MCP server ID, a user-defined server configuration, or the built-in `ctrlyoke` server with optional deniedTools. For the built-in server, deniedTools lists bare tool names to disable (for example, [\"append_step\"]).",
  "steps[].mcpServers[].args": "Arguments to pass to the command (stdio servers only)",
  "steps[].mcpServers[].autoApprove": "Tools to auto-approve from this MCP server: true = all tools, string[] = tool names. For Copilot CLI, server IDs must not match built-in permission kinds or contain whitespace, parentheses, or commas, and tool names must not contain parentheses or commas.",
  "steps[].mcpServers[].command": "Command to run the MCP server process (stdio servers, e.g. \"npx\" or \"node\")",
  "steps[].mcpServers[].deniedTools": "Tool names from this server to deny at execution time. Use bare tool names without the mcp__<serverid>__ prefix (e.g. [\"append_step\"]). Translated to mcp__<id>__<tool> deny patterns and merged into the harness permission args. Supported on harnesses that accept tool deny patterns.",
  "steps[].mcpServers[].description": "Human-readable description shown in MCP Manager. ctrlyoke-only metadata — deliberately omitted by every harness export path so it never leaks an unrecognized key into an external tool's native config file.",
  "steps[].mcpServers[].env": "Environment variables for the server process (stdio servers only)",
  "steps[].mcpServers[].headers": "HTTP headers to send with every request (remote servers only, e.g. { \"Authorization\": \"Bearer token\" }). Secret references are allowed as ${secret:NAME} values.",
  "steps[].mcpServers[].id": "Unique server identifier",
  "steps[].mcpServers[].transport": "Transport protocol for remote servers. Defaults to \"streamable-http\".",
  "steps[].mcpServers[].url": "Remote endpoint URL for streamable-http or SSE servers (e.g. \"https://mcp.example.com\")",
  "steps[].model": "AI model to use for this prompt. Model IDs are harness-specific, so a workflow-level model applies only to steps that run on the workflow's harness; a step on another harness that omits model uses that harness's defaults.models setting. Some harnesses replace a model they don't support with their default and log a warning, while others pass it through and the harness CLI may reject it. 'none' (None (harness default) in the dashboard) passes no model flag, so the harness CLI uses its own configured default model; it is also the out-of-the-box defaults.models value for every harness. Use it as well when you pass the model yourself in additionalArgs (e.g. a custom Bedrock model string). Optional - defaults to the harness's defaults.models setting.",
  "steps[].name": "Optional human-readable display label shown in the ctrlyoke dashboard. If omitted, the dashboard shows a preview of the step's prompt or script text. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].onFail": "What to do when the script fails or its `returns` check does not match. 'continue': log a warning and advance the queue. 'stopWorkflow': halt execution (default). A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].onPass": "What to do when the script passes (exit 0 / returns matches). 'continue': advance the queue (default). 'stopWorkflow': halt execution immediately. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].operator": "How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel": "The prompt, script or workflow steps that run concurrently. Groups cannot be nested. Not substituted: This structural field or identity value stays as authored.",
  "steps[].parallel[]": "Shared execution configuration properties used across workflow-level defaults, prompt-level overrides, and runtime metadata",
  "steps[].parallel[]._runtime": "Per-prompt runtime execution metadata (optional, added automatically during execution). Not substituted: This structural field or identity value stays as authored.",
  "steps[].parallel[]._runtime.additionalArgs": "Additional CLI flags appended to ctrlyoke's standard argument set. ctrlyoke continues to manage model, permissions, workspace dirs, and session flags normally. Tokens are injected before the tool permission args. Applies to all harnesses (copilot-cli, claude-cli, codex-cli, opencode-cli, qwen-cli, antigravity-cli). Flags are harness-specific, so workflow-level additionalArgs apply only to steps that run on the workflow's harness; a step on another harness that omits additionalArgs uses that harness's defaults.additionalArgs setting. On a step, null (None in the step properties) disables additional args even if the workflow or settings define some. Example: \"--effort high --max-turns 10\"",
  "steps[].parallel[]._runtime.agent": "Portable ctrlyoke prompt attachment. Specify ONLY the agent name without file extensions (e.g., 'ctrlyoke-workflow-composer' for file 'ctrlyoke-workflow-composer.agent.md'). ctrlyoke attaches the agent's content to the prompt wrapped in <agentInstructions> tags, so it works the same on every harness. Native harness agent discovery is managed separately in the Agents & Skills settings page and does not determine workflow agent support. On a step, null (None in the step properties) disables the agent inherited from the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].parallel[]._runtime.childRunRef": "Run reference of the child run, used to locate its output and history.",
  "steps[].parallel[]._runtime.childWorkflowKey": "Lineage key of the child run.",
  "steps[].parallel[]._runtime.completedAt": "Timestamp when this prompt completed execution (set for all terminal states, not just successful completion)",
  "steps[].parallel[]._runtime.contextWindowSize": "Context window size in tokens, captured from the last completed output",
  "steps[].parallel[]._runtime.contextWindowUsed": "Context window tokens in use, captured from the last completed output",
  "steps[].parallel[]._runtime.elapsed": "Completed prompt duration in seconds",
  "steps[].parallel[]._runtime.endCondition": "End condition validation to run after this prompt completes. On a step, null (None in the step properties) disables the inherited workflow end condition, even if the workflow defines one. Omitting this field inherits the workflow-level end condition (if any).",
  "steps[].parallel[]._runtime.endCondition.compareSource": "Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[]._runtime.endCondition.env": "Environment map consumed by the script process. Secret references are allowed only as ${secret:NAME} values.",
  "steps[].parallel[]._runtime.endCondition.expected": "Value the compare source is compared against. Omit it to pass when the script exits 0 — there is no boolean form, and 'true'/'false' are not accepted as exit-code values. Omitting it while `compareSource` or `operator` states a comparison is allowed but ignores that comparison and still falls back to exit code 0; the dashboard flags this as a warning rather than refusing the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].parallel[]._runtime.endCondition.ignoreCase": "Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[]._runtime.endCondition.maxRetries": "Maximum number of retry attempts. `-1` means unlimited. 0 means no retries by default, or 1-100 for a specific limit. When onPass or onFail is 'retry' and this field is omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[]._runtime.endCondition.mcpLiteralEnvKeys": "Internal provenance for MCP supplied literal env values.",
  "steps[].parallel[]._runtime.endCondition.onFail": "What to do when end condition fails. 'retry': re-run the AI prompt (up to maxRetries times); if retryPrompt is omitted, a fallback prompt includes the expected and actual values and script output. When maxRetries is omitted, one retry is allowed. 'continue': advance to the next step even if validation fails. 'stopWorkflow': halt execution at the first failure, even when retryPrompt is set. When onFail is omitted, a retryPrompt with a non-zero maxRetries (on the condition or in defaults.endCondition.maxRetries) retries before stopping; without one the workflow stops. An explicit onFail always wins over retryPrompt. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[]._runtime.endCondition.onPass": "What to do when the end condition passes. 'continue': advance to the next step (default). 'retry': re-run the step's prompt while the condition keeps passing, up to maxRetries; exhausting the retries advances to the next step. A failure during the loop is handled by onFail. 'stopWorkflow': halt execution immediately. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[]._runtime.endCondition.operator": "How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[]._runtime.endCondition.params": "Values for the preset's declared environment parameters.",
  "steps[].parallel[]._runtime.endCondition.passRetryPrompt": "Template for the prompt sent after the end condition passes and onPass is 'retry'. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource); both prefixes are substituted on a pass retry. If omitted, the step's own prompt is re-sent.",
  "steps[].parallel[]._runtime.endCondition.resumeSessionOnRetry": "Whether retries continue in the same session. Default: true (retries resume the existing session for context continuity). Set to false to start a fresh session for each retry.",
  "steps[].parallel[]._runtime.endCondition.retryPrompt": "Template for retry prompt. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource). $preCondition:* works in the step and retry prompts; $endCondition:* is only available in the retry prompt.",
  "steps[].parallel[]._runtime.endCondition.returns": "Removed — renamed to `expected`, and 'true'/'false' are no longer mapped onto exit codes. Omit it entirely to pass on exit code 0.",
  "steps[].parallel[]._runtime.endCondition.script": "Shell command or path to script. Relative paths are checked in this order: execution directory, workspace root, `.ctrlyoke/`, then `~/.ctrlyoke/scripts/`.",
  "steps[].parallel[]._runtime.endCondition.shell": "Pin the shell that runs this script's inline text. Used only when `script` is inline text rather than a path to a script file with a known extension. Free-form executable name or path, e.g. \"pwsh\", \"bash\", \"cmd\". Overrides the `terminal.shellExecutable` setting for this one script; falls back to it, then platform auto-detect, when omitted. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].parallel[]._runtime.endCondition.timeoutSec": "Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[]._runtime.endCondition.use": "Name of the workflow condition preset.",
  "steps[].parallel[]._runtime.errorBehavior": "Internal-error policy for every step phase: pre-conditions, prompts/harnesses, end-conditions, and script steps. Resolves prompt → workflow → the `defaults.errorBehavior` setting. Worktree setup is outside this policy: setup runs before any step is in flight, so a non-succeeded setup blocks the worktree and the next Run is the recovery gesture. Use null to explicitly disable an inherited policy.",
  "steps[].parallel[]._runtime.errorBehavior.maxRetries": "Maximum retry attempts when onError is retry or retryPhase. When omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[]._runtime.errorBehavior.onError": "What to do when a step phase cannot run or otherwise encounters an internal error. 'stopWorkflow': fail the step and stop the workflow (default). 'retry': re-run the whole step from its pre-condition, starting a fresh harness session; a harness error while sending an end-condition retry prompt also restarts the whole step. 'retryPhase': re-run only the phase that errored — an errored end-condition re-runs just its script against the existing response without another AI call, and a failed prompt is re-sent in a fresh harness session without re-running the pre-condition; if an end-condition retry prompt send fails, that retry prompt is resent in the existing session when available, otherwise a fresh session. For pre-conditions and script steps, retryPhase behaves like retry. 'continue': proceed as if the phase had not errored and record a warning. Each phase keeps its own retry count. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[]._runtime.errorBehavior.retryDelaySec": "Delay before retrying, in seconds. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[]._runtime.executionMode": "Where this step runs. 'interactive' uses a live PTY/TUI; 'headless' runs in the background with output in the Output panel. Pre/end-condition scripts always run headless. Omitting this field inherits the workflow/global default. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[]._runtime.failureKind": "Structured classification of the last failure for this step.",
  "steps[].parallel[]._runtime.failureMessage": "Human-readable message describing the last harness/session failure.",
  "steps[].parallel[]._runtime.harness": "Harness to use for this prompt. Determines which AI CLI executes the prompt. Optional - defaults to the `defaults.harness` setting.",
  "steps[].parallel[]._runtime.hooks": "User-defined hooks run alongside ctrlyoke's completion-detection hooks. Supported events vary by harness; unsupported events are silently skipped.",
  "steps[].parallel[]._runtime.hooks[].command": "Command to execute. Resolved relative to workspace root if not absolute.",
  "steps[].parallel[]._runtime.hooks[].env": "Each hook receives only its own env values, merged over the harness environment when it runs. These values are not added to the harness process environment, but are written to a per-step temp file readable by the local user, so they are not hidden from a model with shell access. Secret references are allowed only as ${secret:NAME} values.",
  "steps[].parallel[]._runtime.hooks[].event": "Logical hook event. Unsupported events for the active harness are silently skipped. 'stop' maps to Stop (Claude/Qwen/Antigravity), Stop (Codex), agentStop (Copilot). 'notification' maps to Notification (Claude/Qwen), notification (Copilot), and is n/a for Codex/Antigravity/OpenCode.",
  "steps[].parallel[]._runtime.hooks[].timeoutSec": "Maximum time a user hook may run, in seconds. Applied by Copilot, Claude Code, Codex, Qwen Code, Antigravity, and OpenCode; harnesses that do not support per-hook timeouts use their own limit.",
  "steps[].parallel[]._runtime.mcpServers": "MCP servers to attach to the harness for this prompt/workflow. Registry IDs resolve against ctrlyoke's managed MCP registry. Include \"ctrlyoke\" to let the harness append steps through ctrlyoke's MCP server (a dynamic workflow). Use /mcp:<server-id> in the prompt to force-attach a managed server; an inline reference wins over null, which otherwise explicitly disables inherited servers. Not substituted: Entries launch programs and carry authored secret grants.",
  "steps[].parallel[]._runtime.mcpServers[]": "A well-known MCP server ID, a user-defined server configuration, or the built-in `ctrlyoke` server with optional deniedTools. For the built-in server, deniedTools lists bare tool names to disable (for example, [\"append_step\"]).",
  "steps[].parallel[]._runtime.mcpServers[].args": "Arguments to pass to the command (stdio servers only)",
  "steps[].parallel[]._runtime.mcpServers[].autoApprove": "Tools to auto-approve from this MCP server: true = all tools, string[] = tool names. For Copilot CLI, server IDs must not match built-in permission kinds or contain whitespace, parentheses, or commas, and tool names must not contain parentheses or commas.",
  "steps[].parallel[]._runtime.mcpServers[].command": "Command to run the MCP server process (stdio servers, e.g. \"npx\" or \"node\")",
  "steps[].parallel[]._runtime.mcpServers[].deniedTools": "Tool names from this server to deny at execution time. Use bare tool names without the mcp__<serverid>__ prefix (e.g. [\"append_step\"]). Translated to mcp__<id>__<tool> deny patterns and merged into the harness permission args. Supported on harnesses that accept tool deny patterns.",
  "steps[].parallel[]._runtime.mcpServers[].description": "Human-readable description shown in MCP Manager. ctrlyoke-only metadata — deliberately omitted by every harness export path so it never leaks an unrecognized key into an external tool's native config file.",
  "steps[].parallel[]._runtime.mcpServers[].env": "Environment variables for the server process (stdio servers only)",
  "steps[].parallel[]._runtime.mcpServers[].headers": "HTTP headers to send with every request (remote servers only, e.g. { \"Authorization\": \"Bearer token\" }). Secret references are allowed as ${secret:NAME} values.",
  "steps[].parallel[]._runtime.mcpServers[].id": "Unique server identifier",
  "steps[].parallel[]._runtime.mcpServers[].transport": "Transport protocol for remote servers. Defaults to \"streamable-http\".",
  "steps[].parallel[]._runtime.mcpServers[].url": "Remote endpoint URL for streamable-http or SSE servers (e.g. \"https://mcp.example.com\")",
  "steps[].parallel[]._runtime.model": "AI model to use for this prompt. Model IDs are harness-specific, so a workflow-level model applies only to steps that run on the workflow's harness; a step on another harness that omits model uses that harness's defaults.models setting. Some harnesses replace a model they don't support with their default and log a warning, while others pass it through and the harness CLI may reject it. 'none' (None (harness default) in the dashboard) passes no model flag, so the harness CLI uses its own configured default model; it is also the out-of-the-box defaults.models value for every harness. Use it as well when you pass the model yourself in additionalArgs (e.g. a custom Bedrock model string). Optional - defaults to the harness's defaults.models setting.",
  "steps[].parallel[]._runtime.preCondition": "Script gate that runs before the prompt. Determines whether to run the prompt, skip it, or stop the workflow. When set at workflow level, all prompts inherit it unless overridden. On a step, null (None in the step properties) disables an inherited pre-condition.",
  "steps[].parallel[]._runtime.preCondition.compareSource": "Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[]._runtime.preCondition.env": "Environment map consumed by the script process. Secret references are allowed only as ${secret:NAME} values.",
  "steps[].parallel[]._runtime.preCondition.expected": "Value the compare source is compared against. Omit it to pass when the script exits 0 — there is no boolean form, and 'true'/'false' are not accepted as exit-code values. Omitting it while `compareSource` or `operator` states a comparison is allowed but ignores that comparison and still falls back to exit code 0; the dashboard flags this as a warning rather than refusing the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].parallel[]._runtime.preCondition.ignoreCase": "Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[]._runtime.preCondition.maxRetries": "Maximum number of retry attempts. `-1` means unlimited. 0 means no retries by default, or 1-100 for a specific limit. When onPass or onFail is 'retry' and this field is omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[]._runtime.preCondition.mcpLiteralEnvKeys": "Internal provenance for MCP supplied literal env values.",
  "steps[].parallel[]._runtime.preCondition.onFail": "What to do when the pre-condition check fails. 'continue': run the prompt anyway (pre-condition is advisory). 'skipPrompt': skip this prompt and advance the queue (default). 'stopWorkflow': halt execution. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[]._runtime.preCondition.onPass": "What to do when the pre-condition check passes (script exits 0 / returns matches). 'continue': run the prompt (default). 'skipPrompt': skip this prompt and advance the queue. 'stopWorkflow': halt execution. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[]._runtime.preCondition.operator": "How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[]._runtime.preCondition.params": "Values for the preset's declared environment parameters.",
  "steps[].parallel[]._runtime.preCondition.passRetryPrompt": "Template for the prompt sent after the end condition passes and onPass is 'retry'. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource); both prefixes are substituted on a pass retry. If omitted, the step's own prompt is re-sent.",
  "steps[].parallel[]._runtime.preCondition.retryPrompt": "Template for retry prompt. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource). $preCondition:* works in the step and retry prompts; $endCondition:* is only available in the retry prompt.",
  "steps[].parallel[]._runtime.preCondition.returns": "Removed — renamed to `expected`, and 'true'/'false' are no longer mapped onto exit codes. Omit it entirely to pass on exit code 0.",
  "steps[].parallel[]._runtime.preCondition.script": "Shell command or path to script. Relative paths are checked in this order: execution directory, workspace root, `.ctrlyoke/`, then `~/.ctrlyoke/scripts/`.",
  "steps[].parallel[]._runtime.preCondition.shell": "Pin the shell that runs this script's inline text. Used only when `script` is inline text rather than a path to a script file with a known extension. Free-form executable name or path, e.g. \"pwsh\", \"bash\", \"cmd\". Overrides the `terminal.shellExecutable` setting for this one script; falls back to it, then platform auto-detect, when omitted. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].parallel[]._runtime.preCondition.timeoutSec": "Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[]._runtime.preCondition.use": "Name of the workflow condition preset.",
  "steps[].parallel[]._runtime.priorContext": "Controls injection of prior prompt outputs into this prompt's text before sending to the AI. 'all' injects all prior queue prompt outputs; 'previous' injects the immediately preceding queue prompt output; 'none' disables injection; 'finalStepAll' injects all previous final-step pass outputs; 'finalStepPrevious' injects the immediately preceding final-step pass output; { previous: N } injects the last N queue outputs before this prompt; an array of integers ([1, 3]) injects specific prompts by 1-based index; or { workflow, run? } imports resolved output from a completed run of another workflow in this workspace. 'workflow' accepts the workflow's name, workflow key, or key without its timestamp suffix; 'run' is an optional run number or stable run reference. When 'run' is omitted, the workflow's latest completed run is used. Addresses never contain local paths. When omitted, no context is injected. Note: combining with resumeSession:true may duplicate context (accepted limitation). Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].parallel[]._runtime.priorContext.parent": "Which of the parent workflow's outputs to include, chosen like a same-run priorContext: a keyword, step numbers in the parent's own numbering, or { previous: N }. It does not take another run or a nested { parent }.",
  "steps[].parallel[]._runtime.priorContext.parent.previous": "How many of the most recent earlier outputs to include",
  "steps[].parallel[]._runtime.priorContext.parent[]": "1-based prompt number",
  "steps[].parallel[]._runtime.priorContext.previous": "How many of the most recent earlier outputs to include",
  "steps[].parallel[]._runtime.priorContext.run": "Which run of the workflow to import: its number, or its run reference. Omit it to use the workflow's latest completed run, which moves on as new runs complete. A run named here cannot be deleted while a workflow references it. A string placeholder resolves at dispatch and must become an integer or stable run reference.",
  "steps[].parallel[]._runtime.priorContext.workflow": "The workflow to import from, in this workspace: its workflow key (Copy Workflow Key in the workflow list's context menu), its name, or its key without the timestamp suffix. Names are matched case-insensitively, and a name shared by several workflows is an error at execution, so use the key to be exact.",
  "steps[].parallel[]._runtime.priorContextDetail": "How much prior output to include. 'full' includes the complete bounded transcript; 'summary' includes the authored prompt head, changed files, and text tail. Resolves prompt → workflow. Inline :summary references ($previous:summary, $step:summary:1,3) select summary for that reference. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[]._runtime.priorContext[]": "1-based prompt number",
  "steps[].parallel[]._runtime.resolvedWorkflowPath": "Absolute path the workflow reference resolved to when the child launched.",
  "steps[].parallel[]._runtime.resumeSession": "Whether this step continues an earlier step's conversation instead of starting a new session. When omitted, a step inherits the workflow's value and a workflow inherits the `defaults.resumeSession` setting (default: true). Without a sessionId, a resuming step continues the most recent earlier step on the same harness, skipping steps that ran on other harnesses; the first step always starts a new session. Set false where each step must start fresh, such as orchestrated loops whose steps are self-contained. Retries continue in the same session by default; set endCondition.resumeSessionOnRetry=false to start a fresh session for each retry. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[]._runtime.retryCount": "Number of retry attempts for this prompt",
  "steps[].parallel[]._runtime.rewoundFailure": "Set when a failed step was rewound to pending, so its earlier history stays owned by this queue position.",
  "steps[].parallel[]._runtime.sandbox": "Terminal-command containment, separate from tool approval. `true` turns the harness's sandbox on: terminal commands may write only what `sandboxMode` allows. `false` (the shipped `defaults.sandbox`) turns the harness's sandbox off, overriding a sandbox you enabled in the harness's own settings: Codex gets `-s danger-full-access`, Claude Code `sandbox.enabled: false`, Copilot CLI `--no-sandbox` and Qwen Code `--sandbox=false` with `QWEN_SANDBOX=false`; Antigravity CLI and OpenCode have nothing to turn off. An organization or managed policy that forces a sandbox still wins. `null` (None) passes no sandbox flags, so the harness's own settings apply; with `toolPermissions` mode `none` it hands both axes to the harness. When absent, inherits the workflow, then `defaults.sandbox`. Network access, harness file tools and MCP servers follow each harness's own sandbox policy. Only Codex CLI and Claude Code support `true`: on Copilot CLI, Antigravity CLI, Qwen Code and OpenCode a `true` written in the workflow or step fails the step at launch, while one inherited from `defaults.sandbox` is skipped with a warning and the harness's own settings apply. Not substituted: Permission posture must match the reviewed value.",
  "steps[].parallel[]._runtime.sandboxMode": "How strict `sandbox: true` is. `workspace-write` (the default) lets terminal commands write the workspace roots, approved external roots, temp directories and the harness's own caches. `read-only` lets them write none of the workspace: Codex runs `-s read-only` (which also covers its file edits), and Claude Code denies Bash writes to the workspace roots, while its built-in Write and Edit tools still follow tool permissions. Has no effect unless `sandbox` resolves to `true`. Resolves step → workflow → the `defaults.sandboxMode` setting. Not substituted: Permission posture must match the reviewed value.",
  "steps[].parallel[]._runtime.secrets": "Secret environment-variable names granted to this prompt or workflow. Prompt-level secrets replace workflow-level secrets (no merging). Use null to explicitly disable an inherited grant array; inline !NAME references in prompt text remain authoritative grants. Not substituted: Secret grant approval is keyed to authored grant names.",
  "steps[].parallel[]._runtime.sessionId": "Session ID for resuming CLI conversations. Can be: a string (exact CLI session ID to resume), a number (prompt reference: 1 = use session from first prompt), or the special value \"finalStep\" (resume the session established by the most recent final step execution — works on any prompt, not just the final step itself; on first pass when no final step session exists yet, a new session starts). When omitted and resumeSession=true, automatically resumes previous prompt's session. Working file runtime metadata stores the actual session ID used during execution. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].parallel[]._runtime.skills": "Portable ctrlyoke prompt attachments. For skills found inside a trusted root, ctrlyoke adds the skill name, path, and description to the prompt so the harness can read the SKILL.md file when it uses the skill; skill files outside trusted roots are read and embedded. This makes workflow skills available on every harness. The Agents & Skills settings page separately manages optional harness-native discovery directories whose behavior varies by harness; native discovery does not determine workflow skills support. Prompt-level skills replace workflow-level skills (no merging). On a step, null (None in the step properties) disables inherited workflow skills; skills declared by the selected agent still attach. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].parallel[]._runtime.startedAt": "Timestamp when the executor claimed this step for dispatch",
  "steps[].parallel[]._runtime.stepId": "Stable internal identity for this queue step within its run",
  "steps[].parallel[]._runtime.terminalFailure": "Whether a failed member remains terminal for its parallel group. False when a per-step continue policy resolved the failure.",
  "steps[].parallel[]._runtime.terminalStatus": "Terminal state of this prompt. Absent or 'completed' means successful completion. 'noTurnStarted' means the harness handled submitted input without beginning an AI turn. Used to restore the correct visual status after a working file reload.",
  "steps[].parallel[]._runtime.toolPermissions": "Tool permission overrides for this prompt/workflow. Resolves prompt → workflow → the `defaults.toolPermissions` setting. Set mode to 'none' to pass no permission flags and rely entirely on the harness's own local configuration; null behaves the same as mode 'none'. Not substituted: Permission posture must match the reviewed value.",
  "steps[].parallel[]._runtime.toolPermissions.allowedTools": "Tool patterns to allow (used in custom mode). Supported by Copilot CLI, Claude CLI, Qwen Code, OpenCode, and Antigravity. Qwen uses inline granular support. OpenCode delivers permissions through OPENCODE_CONFIG_CONTENT and writes no workspace opencode.json. Antigravity cannot translate web search or subagent tools, or allow a command chain piecemeal. Codex has no allow list, so Allowed Tools are NOT ENFORCED there; its sandbox and approval modes decide what runs.",
  "steps[].parallel[]._runtime.toolPermissions.deniedTools": "Tool patterns to deny (takes precedence over allow list). Supported by Copilot CLI, Claude CLI, Qwen Code, OpenCode, and Antigravity. Qwen uses inline granular support. OpenCode delivers permissions through OPENCODE_CONFIG_CONTENT and writes no workspace opencode.json. Antigravity cannot translate web search, subagent, or list/search denials. Codex enforces only `mcp__<server>__<tool>` entries for MCP servers the workflow attaches, passed as that server's `disabled_tools`; it does NOT ENFORCE shell or other tool patterns.",
  "steps[].parallel[]._runtime.toolPermissions.headlessApprovalTimeoutSec": "Maximum time in seconds to wait for a dashboard response to a headless approval request. Qwen Code may impose a lower limit on older versions.",
  "steps[].parallel[]._runtime.toolPermissions.headlessApprovals": "How a headless step handles a tool approval request. `deny` answers immediately; `ask` publishes a request to connected dashboards and denies if no dashboard can answer. Applies to Claude Code `custom` requests and `auto` judge escalations, Qwen Code approval requests, Codex CLI 0.146.0+ command, file-change and permission requests, Copilot CLI 1.0.112+ ACP requests in `custom` mode, and OpenCode 2.3.0+ plugin requests when using its private standalone server. OpenCode 1 and OpenCode 2 versions before 2.3.0 continue to reject headless approval requests; an explicit `--server` also disables the per-process control channel. Copilot `auto` stays on its assisted-approval path and does not use this ACP channel. No allow-always option is offered.",
  "steps[].parallel[]._runtime.toolPermissions.mode": "Permission mode. 'dangerouslyAllowAll' bypasses all restrictions. 'allowAll' auto-grants all but respects the deny list. 'auto' lets the harness's own safety judge approve or block each request; the deny list always blocks, while the allow list pre-approves tools without limiting what runs. Unsupported harnesses run with custom tool permissions and report a warning. Codex auto review can approve sandbox escalations. 'custom' uses allowedTools + deniedTools. 'none' passes no permission flags at all — it does not deny tools; the harness applies whatever permissions are configured in its own local settings (e.g. ~/.claude/settings.json, Copilot CLI config). Not substituted: This structural field or identity value stays as authored.",
  "steps[].parallel[].additionalArgs": "Additional CLI flags appended to ctrlyoke's standard argument set. ctrlyoke continues to manage model, permissions, workspace dirs, and session flags normally. Tokens are injected before the tool permission args. Applies to all harnesses (copilot-cli, claude-cli, codex-cli, opencode-cli, qwen-cli, antigravity-cli). Flags are harness-specific, so workflow-level additionalArgs apply only to steps that run on the workflow's harness; a step on another harness that omits additionalArgs uses that harness's defaults.additionalArgs setting. On a step, null (None in the step properties) disables additional args even if the workflow or settings define some. Example: \"--effort high --max-turns 10\"",
  "steps[].parallel[].agent": "Portable ctrlyoke prompt attachment. Specify ONLY the agent name without file extensions (e.g., 'ctrlyoke-workflow-composer' for file 'ctrlyoke-workflow-composer.agent.md'). ctrlyoke attaches the agent's content to the prompt wrapped in <agentInstructions> tags, so it works the same on every harness. Native harness agent discovery is managed separately in the Agents & Skills settings page and does not determine workflow agent support. On a step, null (None in the step properties) disables the agent inherited from the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].parallel[].color": "Optional authored identity colour for this step. Not substituted: This structural field or identity value stays as authored.",
  "steps[].parallel[].compareSource": "Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].enabled": "Whether this step executes. A whole-value {{name}} placeholder is coerced to boolean and validated at run start.",
  "steps[].parallel[].endCondition": "End condition validation to run after this prompt completes. On a step, null (None in the step properties) disables the inherited workflow end condition, even if the workflow defines one. Omitting this field inherits the workflow-level end condition (if any).",
  "steps[].parallel[].endCondition.compareSource": "Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].endCondition.env": "Environment map consumed by the script process. Secret references are allowed only as ${secret:NAME} values.",
  "steps[].parallel[].endCondition.expected": "Value the compare source is compared against. Omit it to pass when the script exits 0 — there is no boolean form, and 'true'/'false' are not accepted as exit-code values. Omitting it while `compareSource` or `operator` states a comparison is allowed but ignores that comparison and still falls back to exit code 0; the dashboard flags this as a warning rather than refusing the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].parallel[].endCondition.ignoreCase": "Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].endCondition.maxRetries": "Maximum number of retry attempts. `-1` means unlimited. 0 means no retries by default, or 1-100 for a specific limit. When onPass or onFail is 'retry' and this field is omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].endCondition.mcpLiteralEnvKeys": "Internal provenance for MCP supplied literal env values.",
  "steps[].parallel[].endCondition.onFail": "What to do when end condition fails. 'retry': re-run the AI prompt (up to maxRetries times); if retryPrompt is omitted, a fallback prompt includes the expected and actual values and script output. When maxRetries is omitted, one retry is allowed. 'continue': advance to the next step even if validation fails. 'stopWorkflow': halt execution at the first failure, even when retryPrompt is set. When onFail is omitted, a retryPrompt with a non-zero maxRetries (on the condition or in defaults.endCondition.maxRetries) retries before stopping; without one the workflow stops. An explicit onFail always wins over retryPrompt. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].endCondition.onPass": "What to do when the end condition passes. 'continue': advance to the next step (default). 'retry': re-run the step's prompt while the condition keeps passing, up to maxRetries; exhausting the retries advances to the next step. A failure during the loop is handled by onFail. 'stopWorkflow': halt execution immediately. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].endCondition.operator": "How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].endCondition.params": "Values for the preset's declared environment parameters.",
  "steps[].parallel[].endCondition.passRetryPrompt": "Template for the prompt sent after the end condition passes and onPass is 'retry'. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource); both prefixes are substituted on a pass retry. If omitted, the step's own prompt is re-sent.",
  "steps[].parallel[].endCondition.resumeSessionOnRetry": "Whether retries continue in the same session. Default: true (retries resume the existing session for context continuity). Set to false to start a fresh session for each retry.",
  "steps[].parallel[].endCondition.retryPrompt": "Template for retry prompt. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource). $preCondition:* works in the step and retry prompts; $endCondition:* is only available in the retry prompt.",
  "steps[].parallel[].endCondition.returns": "Removed — renamed to `expected`, and 'true'/'false' are no longer mapped onto exit codes. Omit it entirely to pass on exit code 0.",
  "steps[].parallel[].endCondition.script": "Shell command or path to script. Relative paths are checked in this order: execution directory, workspace root, `.ctrlyoke/`, then `~/.ctrlyoke/scripts/`.",
  "steps[].parallel[].endCondition.shell": "Pin the shell that runs this script's inline text. Used only when `script` is inline text rather than a path to a script file with a known extension. Free-form executable name or path, e.g. \"pwsh\", \"bash\", \"cmd\". Overrides the `terminal.shellExecutable` setting for this one script; falls back to it, then platform auto-detect, when omitted. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].parallel[].endCondition.timeoutSec": "Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].endCondition.use": "Name of the workflow condition preset.",
  "steps[].parallel[].env": "Environment map consumed by the script process. Secret references are allowed only as ${secret:NAME} values.",
  "steps[].parallel[].errorBehavior": "Internal-error policy for every step phase: pre-conditions, prompts/harnesses, end-conditions, and script steps. Resolves prompt → workflow → the `defaults.errorBehavior` setting. Worktree setup is outside this policy: setup runs before any step is in flight, so a non-succeeded setup blocks the worktree and the next Run is the recovery gesture. Use null to explicitly disable an inherited policy.",
  "steps[].parallel[].errorBehavior.maxRetries": "Maximum retry attempts when onError is retry or retryPhase. When omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].errorBehavior.onError": "What to do when a step phase cannot run or otherwise encounters an internal error. 'stopWorkflow': fail the step and stop the workflow (default). 'retry': re-run the whole step from its pre-condition, starting a fresh harness session; a harness error while sending an end-condition retry prompt also restarts the whole step. 'retryPhase': re-run only the phase that errored — an errored end-condition re-runs just its script against the existing response without another AI call, and a failed prompt is re-sent in a fresh harness session without re-running the pre-condition; if an end-condition retry prompt send fails, that retry prompt is resent in the existing session when available, otherwise a fresh session. For pre-conditions and script steps, retryPhase behaves like retry. 'continue': proceed as if the phase had not errored and record a warning. Each phase keeps its own retry count. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].errorBehavior.retryDelaySec": "Delay before retrying, in seconds. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].executionMode": "Where this step runs. 'interactive' uses a live PTY/TUI; 'headless' runs in the background with output in the Output panel. Pre/end-condition scripts always run headless. Omitting this field inherits the workflow/global default. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].expected": "Value the compare source is compared against. Omit it to pass when the script exits 0 — there is no boolean form, and 'true'/'false' are not accepted as exit-code values. Omitting it while `compareSource` or `operator` states a comparison is allowed but ignores that comparison and still falls back to exit code 0; the dashboard flags this as a warning rather than refusing the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].parallel[].harness": "Harness to use for this prompt. Determines which AI CLI executes the prompt. Optional - defaults to the `defaults.harness` setting.",
  "steps[].parallel[].hooks": "User-defined hooks run alongside ctrlyoke's completion-detection hooks. Supported events vary by harness; unsupported events are silently skipped.",
  "steps[].parallel[].hooks[].command": "Command to execute. Resolved relative to workspace root if not absolute.",
  "steps[].parallel[].hooks[].env": "Each hook receives only its own env values, merged over the harness environment when it runs. These values are not added to the harness process environment, but are written to a per-step temp file readable by the local user, so they are not hidden from a model with shell access. Secret references are allowed only as ${secret:NAME} values.",
  "steps[].parallel[].hooks[].event": "Logical hook event. Unsupported events for the active harness are silently skipped. 'stop' maps to Stop (Claude/Qwen/Antigravity), Stop (Codex), agentStop (Copilot). 'notification' maps to Notification (Claude/Qwen), notification (Copilot), and is n/a for Codex/Antigravity/OpenCode.",
  "steps[].parallel[].hooks[].timeoutSec": "Maximum time a user hook may run, in seconds. Applied by Copilot, Claude Code, Codex, Qwen Code, Antigravity, and OpenCode; harnesses that do not support per-hook timeouts use their own limit.",
  "steps[].parallel[].ignoreCase": "Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].mcpServers": "MCP servers to attach to the harness for this prompt/workflow. Registry IDs resolve against ctrlyoke's managed MCP registry. Include \"ctrlyoke\" to let the harness append steps through ctrlyoke's MCP server (a dynamic workflow). Use /mcp:<server-id> in the prompt to force-attach a managed server; an inline reference wins over null, which otherwise explicitly disables inherited servers. Not substituted: Entries launch programs and carry authored secret grants.",
  "steps[].parallel[].mcpServers[]": "A well-known MCP server ID, a user-defined server configuration, or the built-in `ctrlyoke` server with optional deniedTools. For the built-in server, deniedTools lists bare tool names to disable (for example, [\"append_step\"]).",
  "steps[].parallel[].mcpServers[].args": "Arguments to pass to the command (stdio servers only)",
  "steps[].parallel[].mcpServers[].autoApprove": "Tools to auto-approve from this MCP server: true = all tools, string[] = tool names. For Copilot CLI, server IDs must not match built-in permission kinds or contain whitespace, parentheses, or commas, and tool names must not contain parentheses or commas.",
  "steps[].parallel[].mcpServers[].command": "Command to run the MCP server process (stdio servers, e.g. \"npx\" or \"node\")",
  "steps[].parallel[].mcpServers[].deniedTools": "Tool names from this server to deny at execution time. Use bare tool names without the mcp__<serverid>__ prefix (e.g. [\"append_step\"]). Translated to mcp__<id>__<tool> deny patterns and merged into the harness permission args. Supported on harnesses that accept tool deny patterns.",
  "steps[].parallel[].mcpServers[].description": "Human-readable description shown in MCP Manager. ctrlyoke-only metadata — deliberately omitted by every harness export path so it never leaks an unrecognized key into an external tool's native config file.",
  "steps[].parallel[].mcpServers[].env": "Environment variables for the server process (stdio servers only)",
  "steps[].parallel[].mcpServers[].headers": "HTTP headers to send with every request (remote servers only, e.g. { \"Authorization\": \"Bearer token\" }). Secret references are allowed as ${secret:NAME} values.",
  "steps[].parallel[].mcpServers[].id": "Unique server identifier",
  "steps[].parallel[].mcpServers[].transport": "Transport protocol for remote servers. Defaults to \"streamable-http\".",
  "steps[].parallel[].mcpServers[].url": "Remote endpoint URL for streamable-http or SSE servers (e.g. \"https://mcp.example.com\")",
  "steps[].parallel[].model": "AI model to use for this prompt. Model IDs are harness-specific, so a workflow-level model applies only to steps that run on the workflow's harness; a step on another harness that omits model uses that harness's defaults.models setting. Some harnesses replace a model they don't support with their default and log a warning, while others pass it through and the harness CLI may reject it. 'none' (None (harness default) in the dashboard) passes no model flag, so the harness CLI uses its own configured default model; it is also the out-of-the-box defaults.models value for every harness. Use it as well when you pass the model yourself in additionalArgs (e.g. a custom Bedrock model string). Optional - defaults to the harness's defaults.models setting.",
  "steps[].parallel[].name": "Optional human-readable display label shown in the ctrlyoke dashboard. If omitted, the dashboard shows a preview of the step's prompt or script text. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].parallel[].onFail": "What to do when the script fails or its `returns` check does not match. 'continue': log a warning and advance the queue. 'stopWorkflow': halt execution (default). A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].onPass": "What to do when the script passes (exit 0 / returns matches). 'continue': advance the queue (default). 'stopWorkflow': halt execution immediately. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].operator": "How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].preCondition": "Script gate that runs before the prompt. Determines whether to run the prompt, skip it, or stop the workflow. When set at workflow level, all prompts inherit it unless overridden. On a step, null (None in the step properties) disables an inherited pre-condition.",
  "steps[].parallel[].preCondition.compareSource": "Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].preCondition.env": "Environment map consumed by the script process. Secret references are allowed only as ${secret:NAME} values.",
  "steps[].parallel[].preCondition.expected": "Value the compare source is compared against. Omit it to pass when the script exits 0 — there is no boolean form, and 'true'/'false' are not accepted as exit-code values. Omitting it while `compareSource` or `operator` states a comparison is allowed but ignores that comparison and still falls back to exit code 0; the dashboard flags this as a warning rather than refusing the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].parallel[].preCondition.ignoreCase": "Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].preCondition.maxRetries": "Maximum number of retry attempts. `-1` means unlimited. 0 means no retries by default, or 1-100 for a specific limit. When onPass or onFail is 'retry' and this field is omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].preCondition.mcpLiteralEnvKeys": "Internal provenance for MCP supplied literal env values.",
  "steps[].parallel[].preCondition.onFail": "What to do when the pre-condition check fails. 'continue': run the prompt anyway (pre-condition is advisory). 'skipPrompt': skip this prompt and advance the queue (default). 'stopWorkflow': halt execution. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].preCondition.onPass": "What to do when the pre-condition check passes (script exits 0 / returns matches). 'continue': run the prompt (default). 'skipPrompt': skip this prompt and advance the queue. 'stopWorkflow': halt execution. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].preCondition.operator": "How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].preCondition.params": "Values for the preset's declared environment parameters.",
  "steps[].parallel[].preCondition.passRetryPrompt": "Template for the prompt sent after the end condition passes and onPass is 'retry'. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource); both prefixes are substituted on a pass retry. If omitted, the step's own prompt is re-sent.",
  "steps[].parallel[].preCondition.retryPrompt": "Template for retry prompt. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource). $preCondition:* works in the step and retry prompts; $endCondition:* is only available in the retry prompt.",
  "steps[].parallel[].preCondition.returns": "Removed — renamed to `expected`, and 'true'/'false' are no longer mapped onto exit codes. Omit it entirely to pass on exit code 0.",
  "steps[].parallel[].preCondition.script": "Shell command or path to script. Relative paths are checked in this order: execution directory, workspace root, `.ctrlyoke/`, then `~/.ctrlyoke/scripts/`.",
  "steps[].parallel[].preCondition.shell": "Pin the shell that runs this script's inline text. Used only when `script` is inline text rather than a path to a script file with a known extension. Free-form executable name or path, e.g. \"pwsh\", \"bash\", \"cmd\". Overrides the `terminal.shellExecutable` setting for this one script; falls back to it, then platform auto-detect, when omitted. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].parallel[].preCondition.timeoutSec": "Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].preCondition.use": "Name of the workflow condition preset.",
  "steps[].parallel[].priorContext": "Controls injection of prior prompt outputs into this prompt's text before sending to the AI. 'all' injects all prior queue prompt outputs; 'previous' injects the immediately preceding queue prompt output; 'none' disables injection; 'finalStepAll' injects all previous final-step pass outputs; 'finalStepPrevious' injects the immediately preceding final-step pass output; { previous: N } injects the last N queue outputs before this prompt; an array of integers ([1, 3]) injects specific prompts by 1-based index; or { workflow, run? } imports resolved output from a completed run of another workflow in this workspace. 'workflow' accepts the workflow's name, workflow key, or key without its timestamp suffix; 'run' is an optional run number or stable run reference. When 'run' is omitted, the workflow's latest completed run is used. Addresses never contain local paths. When omitted, no context is injected. Note: combining with resumeSession:true may duplicate context (accepted limitation). Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].parallel[].priorContext.parent": "Which of the parent workflow's outputs to include, chosen like a same-run priorContext: a keyword, step numbers in the parent's own numbering, or { previous: N }. It does not take another run or a nested { parent }.",
  "steps[].parallel[].priorContext.parent.previous": "How many of the most recent earlier outputs to include",
  "steps[].parallel[].priorContext.parent[]": "1-based prompt number",
  "steps[].parallel[].priorContext.previous": "How many of the most recent earlier outputs to include",
  "steps[].parallel[].priorContext.run": "Which run of the workflow to import: its number, or its run reference. Omit it to use the workflow's latest completed run, which moves on as new runs complete. A run named here cannot be deleted while a workflow references it. A string placeholder resolves at dispatch and must become an integer or stable run reference.",
  "steps[].parallel[].priorContext.workflow": "The workflow to import from, in this workspace: its workflow key (Copy Workflow Key in the workflow list's context menu), its name, or its key without the timestamp suffix. Names are matched case-insensitively, and a name shared by several workflows is an error at execution, so use the key to be exact.",
  "steps[].parallel[].priorContextDetail": "How much prior output to include. 'full' includes the complete bounded transcript; 'summary' includes the authored prompt head, changed files, and text tail. Resolves prompt → workflow. Inline :summary references ($previous:summary, $step:summary:1,3) select summary for that reference. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].priorContext[]": "1-based prompt number",
  "steps[].parallel[].prompt": "The prompt text to send to the AI. Can be either: (1) Final-form prompt text with context references expanded inline before sending — use @path/to/file or @path/to/dir/ for files/directories, and #selection:path:line-line or #sym.<kind>:path:symbol:line-line for file excerpts and symbols. ctrlyoke inserts the kinded #sym.<kind>: form; hand-authored #sym:path:symbol:line-line remains valid and generic. OR (2) A file path to a .prompt.md, .md, or .txt file containing the prompt. File paths are resolved relative to the prompt file's directory, then workspace root, then .ctrlyoke directory. Absolute paths are also supported.",
  "steps[].parallel[].resumeSession": "Whether this step continues an earlier step's conversation instead of starting a new session. When omitted, a step inherits the workflow's value and a workflow inherits the `defaults.resumeSession` setting (default: true). Without a sessionId, a resuming step continues the most recent earlier step on the same harness, skipping steps that ran on other harnesses; the first step always starts a new session. Set false where each step must start fresh, such as orchestrated loops whose steps are self-contained. Retries continue in the same session by default; set endCondition.resumeSessionOnRetry=false to start a fresh session for each retry. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].returns": "Removed — renamed to `expected`, and 'true'/'false' are no longer mapped onto exit codes. Omit it entirely to pass on exit code 0.",
  "steps[].parallel[].sandbox": "Terminal-command containment, separate from tool approval. `true` turns the harness's sandbox on: terminal commands may write only what `sandboxMode` allows. `false` (the shipped `defaults.sandbox`) turns the harness's sandbox off, overriding a sandbox you enabled in the harness's own settings: Codex gets `-s danger-full-access`, Claude Code `sandbox.enabled: false`, Copilot CLI `--no-sandbox` and Qwen Code `--sandbox=false` with `QWEN_SANDBOX=false`; Antigravity CLI and OpenCode have nothing to turn off. An organization or managed policy that forces a sandbox still wins. `null` (None) passes no sandbox flags, so the harness's own settings apply; with `toolPermissions` mode `none` it hands both axes to the harness. When absent, inherits the workflow, then `defaults.sandbox`. Network access, harness file tools and MCP servers follow each harness's own sandbox policy. Only Codex CLI and Claude Code support `true`: on Copilot CLI, Antigravity CLI, Qwen Code and OpenCode a `true` written in the workflow or step fails the step at launch, while one inherited from `defaults.sandbox` is skipped with a warning and the harness's own settings apply. Not substituted: Permission posture must match the reviewed value.",
  "steps[].parallel[].sandboxMode": "How strict `sandbox: true` is. `workspace-write` (the default) lets terminal commands write the workspace roots, approved external roots, temp directories and the harness's own caches. `read-only` lets them write none of the workspace: Codex runs `-s read-only` (which also covers its file edits), and Claude Code denies Bash writes to the workspace roots, while its built-in Write and Edit tools still follow tool permissions. Has no effect unless `sandbox` resolves to `true`. Resolves step → workflow → the `defaults.sandboxMode` setting. Not substituted: Permission posture must match the reviewed value.",
  "steps[].parallel[].script": "Shell command or path to script. Relative paths are checked in this order: execution directory, workspace root, `.ctrlyoke/`, then `~/.ctrlyoke/scripts/`.",
  "steps[].parallel[].secrets": "Secret environment-variable names granted to this prompt or workflow. Prompt-level secrets replace workflow-level secrets (no merging). Use null to explicitly disable an inherited grant array; inline !NAME references in prompt text remain authoritative grants. Not substituted: Secret grant approval is keyed to authored grant names.",
  "steps[].parallel[].sessionId": "Session ID for resuming CLI conversations. Can be: a string (exact CLI session ID to resume), a number (prompt reference: 1 = use session from first prompt), or the special value \"finalStep\" (resume the session established by the most recent final step execution — works on any prompt, not just the final step itself; on first pass when no final step session exists yet, a new session starts). When omitted and resumeSession=true, automatically resumes previous prompt's session. Working file runtime metadata stores the actual session ID used during execution. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].parallel[].shell": "Pin the shell that runs this script's inline text. Used only when `script` is inline text rather than a path to a script file with a known extension. Free-form executable name or path, e.g. \"pwsh\", \"bash\", \"cmd\". Overrides the `terminal.shellExecutable` setting for this one script; falls back to it, then platform auto-detect, when omitted. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].parallel[].skills": "Portable ctrlyoke prompt attachments. For skills found inside a trusted root, ctrlyoke adds the skill name, path, and description to the prompt so the harness can read the SKILL.md file when it uses the skill; skill files outside trusted roots are read and embedded. This makes workflow skills available on every harness. The Agents & Skills settings page separately manages optional harness-native discovery directories whose behavior varies by harness; native discovery does not determine workflow skills support. Prompt-level skills replace workflow-level skills (no merging). On a step, null (None in the step properties) disables inherited workflow skills; skills declared by the selected agent still attach. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].parallel[].timeoutSec": "Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].toolPermissions": "Tool permission overrides for this prompt/workflow. Resolves prompt → workflow → the `defaults.toolPermissions` setting. Set mode to 'none' to pass no permission flags and rely entirely on the harness's own local configuration; null behaves the same as mode 'none'. Not substituted: Permission posture must match the reviewed value.",
  "steps[].parallel[].toolPermissions.allowedTools": "Tool patterns to allow (used in custom mode). Supported by Copilot CLI, Claude CLI, Qwen Code, OpenCode, and Antigravity. Qwen uses inline granular support. OpenCode delivers permissions through OPENCODE_CONFIG_CONTENT and writes no workspace opencode.json. Antigravity cannot translate web search or subagent tools, or allow a command chain piecemeal. Codex has no allow list, so Allowed Tools are NOT ENFORCED there; its sandbox and approval modes decide what runs.",
  "steps[].parallel[].toolPermissions.deniedTools": "Tool patterns to deny (takes precedence over allow list). Supported by Copilot CLI, Claude CLI, Qwen Code, OpenCode, and Antigravity. Qwen uses inline granular support. OpenCode delivers permissions through OPENCODE_CONFIG_CONTENT and writes no workspace opencode.json. Antigravity cannot translate web search, subagent, or list/search denials. Codex enforces only `mcp__<server>__<tool>` entries for MCP servers the workflow attaches, passed as that server's `disabled_tools`; it does NOT ENFORCE shell or other tool patterns.",
  "steps[].parallel[].toolPermissions.headlessApprovalTimeoutSec": "Maximum time in seconds to wait for a dashboard response to a headless approval request. Qwen Code may impose a lower limit on older versions.",
  "steps[].parallel[].toolPermissions.headlessApprovals": "How a headless step handles a tool approval request. `deny` answers immediately; `ask` publishes a request to connected dashboards and denies if no dashboard can answer. Applies to Claude Code `custom` requests and `auto` judge escalations, Qwen Code approval requests, Codex CLI 0.146.0+ command, file-change and permission requests, Copilot CLI 1.0.112+ ACP requests in `custom` mode, and OpenCode 2.3.0+ plugin requests when using its private standalone server. OpenCode 1 and OpenCode 2 versions before 2.3.0 continue to reject headless approval requests; an explicit `--server` also disables the per-process control channel. Copilot `auto` stays on its assisted-approval path and does not use this ACP channel. No allow-always option is offered.",
  "steps[].parallel[].toolPermissions.mode": "Permission mode. 'dangerouslyAllowAll' bypasses all restrictions. 'allowAll' auto-grants all but respects the deny list. 'auto' lets the harness's own safety judge approve or block each request; the deny list always blocks, while the allow list pre-approves tools without limiting what runs. Unsupported harnesses run with custom tool permissions and report a warning. Codex auto review can approve sandbox escalations. 'custom' uses allowedTools + deniedTools. 'none' passes no permission flags at all — it does not deny tools; the harness applies whatever permissions are configured in its own local settings (e.g. ~/.claude/settings.json, Copilot CLI config). Not substituted: This structural field or identity value stays as authored.",
  "steps[].parallel[].type": "Optional step type discriminator. When omitted, the step is treated as an AI prompt (backwards compatible). Not substituted: This structural field or identity value stays as authored.",
  "steps[].parallel[].workflow": "A workflow file path (not variable-substituted), or an authored inline workflow definition. Inline workflows may contain their own steps, parallel groups, final step and nested workflows.",
  "steps[].parallel[].workflow._runtime": "Per-prompt runtime execution metadata (optional, added automatically during execution). Not substituted: This structural field or identity value stays as authored.",
  "steps[].parallel[].workflow._runtime.additionalArgs": "Additional CLI flags appended to ctrlyoke's standard argument set. ctrlyoke continues to manage model, permissions, workspace dirs, and session flags normally. Tokens are injected before the tool permission args. Applies to all harnesses (copilot-cli, claude-cli, codex-cli, opencode-cli, qwen-cli, antigravity-cli). Flags are harness-specific, so workflow-level additionalArgs apply only to steps that run on the workflow's harness; a step on another harness that omits additionalArgs uses that harness's defaults.additionalArgs setting. On a step, null (None in the step properties) disables additional args even if the workflow or settings define some. Example: \"--effort high --max-turns 10\"",
  "steps[].parallel[].workflow._runtime.agent": "Portable ctrlyoke prompt attachment. Specify ONLY the agent name without file extensions (e.g., 'ctrlyoke-workflow-composer' for file 'ctrlyoke-workflow-composer.agent.md'). ctrlyoke attaches the agent's content to the prompt wrapped in <agentInstructions> tags, so it works the same on every harness. Native harness agent discovery is managed separately in the Agents & Skills settings page and does not determine workflow agent support. On a step, null (None in the step properties) disables the agent inherited from the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].parallel[].workflow._runtime.childRunRef": "Run reference of the child run, used to locate its output and history.",
  "steps[].parallel[].workflow._runtime.childWorkflowKey": "Lineage key of the child run.",
  "steps[].parallel[].workflow._runtime.completedAt": "Timestamp when this prompt completed execution (set for all terminal states, not just successful completion)",
  "steps[].parallel[].workflow._runtime.contextWindowSize": "Context window size in tokens, captured from the last completed output",
  "steps[].parallel[].workflow._runtime.contextWindowUsed": "Context window tokens in use, captured from the last completed output",
  "steps[].parallel[].workflow._runtime.elapsed": "Completed prompt duration in seconds",
  "steps[].parallel[].workflow._runtime.endCondition": "End condition validation to run after this prompt completes. On a step, null (None in the step properties) disables the inherited workflow end condition, even if the workflow defines one. Omitting this field inherits the workflow-level end condition (if any).",
  "steps[].parallel[].workflow._runtime.endCondition.compareSource": "Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].workflow._runtime.endCondition.env": "Environment map consumed by the script process. Secret references are allowed only as ${secret:NAME} values.",
  "steps[].parallel[].workflow._runtime.endCondition.expected": "Value the compare source is compared against. Omit it to pass when the script exits 0 — there is no boolean form, and 'true'/'false' are not accepted as exit-code values. Omitting it while `compareSource` or `operator` states a comparison is allowed but ignores that comparison and still falls back to exit code 0; the dashboard flags this as a warning rather than refusing the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].parallel[].workflow._runtime.endCondition.ignoreCase": "Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].workflow._runtime.endCondition.maxRetries": "Maximum number of retry attempts. `-1` means unlimited. 0 means no retries by default, or 1-100 for a specific limit. When onPass or onFail is 'retry' and this field is omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].workflow._runtime.endCondition.mcpLiteralEnvKeys": "Internal provenance for MCP supplied literal env values.",
  "steps[].parallel[].workflow._runtime.endCondition.onFail": "What to do when end condition fails. 'retry': re-run the AI prompt (up to maxRetries times); if retryPrompt is omitted, a fallback prompt includes the expected and actual values and script output. When maxRetries is omitted, one retry is allowed. 'continue': advance to the next step even if validation fails. 'stopWorkflow': halt execution at the first failure, even when retryPrompt is set. When onFail is omitted, a retryPrompt with a non-zero maxRetries (on the condition or in defaults.endCondition.maxRetries) retries before stopping; without one the workflow stops. An explicit onFail always wins over retryPrompt. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].workflow._runtime.endCondition.onPass": "What to do when the end condition passes. 'continue': advance to the next step (default). 'retry': re-run the step's prompt while the condition keeps passing, up to maxRetries; exhausting the retries advances to the next step. A failure during the loop is handled by onFail. 'stopWorkflow': halt execution immediately. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].workflow._runtime.endCondition.operator": "How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].workflow._runtime.endCondition.params": "Values for the preset's declared environment parameters.",
  "steps[].parallel[].workflow._runtime.endCondition.passRetryPrompt": "Template for the prompt sent after the end condition passes and onPass is 'retry'. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource); both prefixes are substituted on a pass retry. If omitted, the step's own prompt is re-sent.",
  "steps[].parallel[].workflow._runtime.endCondition.resumeSessionOnRetry": "Whether retries continue in the same session. Default: true (retries resume the existing session for context continuity). Set to false to start a fresh session for each retry.",
  "steps[].parallel[].workflow._runtime.endCondition.retryPrompt": "Template for retry prompt. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource). $preCondition:* works in the step and retry prompts; $endCondition:* is only available in the retry prompt.",
  "steps[].parallel[].workflow._runtime.endCondition.returns": "Removed — renamed to `expected`, and 'true'/'false' are no longer mapped onto exit codes. Omit it entirely to pass on exit code 0.",
  "steps[].parallel[].workflow._runtime.endCondition.script": "Shell command or path to script. Relative paths are checked in this order: execution directory, workspace root, `.ctrlyoke/`, then `~/.ctrlyoke/scripts/`.",
  "steps[].parallel[].workflow._runtime.endCondition.shell": "Pin the shell that runs this script's inline text. Used only when `script` is inline text rather than a path to a script file with a known extension. Free-form executable name or path, e.g. \"pwsh\", \"bash\", \"cmd\". Overrides the `terminal.shellExecutable` setting for this one script; falls back to it, then platform auto-detect, when omitted. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].parallel[].workflow._runtime.endCondition.timeoutSec": "Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].workflow._runtime.endCondition.use": "Name of the workflow condition preset.",
  "steps[].parallel[].workflow._runtime.errorBehavior": "Internal-error policy for every step phase: pre-conditions, prompts/harnesses, end-conditions, and script steps. Resolves prompt → workflow → the `defaults.errorBehavior` setting. Worktree setup is outside this policy: setup runs before any step is in flight, so a non-succeeded setup blocks the worktree and the next Run is the recovery gesture. Use null to explicitly disable an inherited policy.",
  "steps[].parallel[].workflow._runtime.errorBehavior.maxRetries": "Maximum retry attempts when onError is retry or retryPhase. When omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].workflow._runtime.errorBehavior.onError": "What to do when a step phase cannot run or otherwise encounters an internal error. 'stopWorkflow': fail the step and stop the workflow (default). 'retry': re-run the whole step from its pre-condition, starting a fresh harness session; a harness error while sending an end-condition retry prompt also restarts the whole step. 'retryPhase': re-run only the phase that errored — an errored end-condition re-runs just its script against the existing response without another AI call, and a failed prompt is re-sent in a fresh harness session without re-running the pre-condition; if an end-condition retry prompt send fails, that retry prompt is resent in the existing session when available, otherwise a fresh session. For pre-conditions and script steps, retryPhase behaves like retry. 'continue': proceed as if the phase had not errored and record a warning. Each phase keeps its own retry count. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].workflow._runtime.errorBehavior.retryDelaySec": "Delay before retrying, in seconds. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].workflow._runtime.executionMode": "Where this step runs. 'interactive' uses a live PTY/TUI; 'headless' runs in the background with output in the Output panel. Pre/end-condition scripts always run headless. Omitting this field inherits the workflow/global default. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].workflow._runtime.failureKind": "Structured classification of the last failure for this step.",
  "steps[].parallel[].workflow._runtime.failureMessage": "Human-readable message describing the last harness/session failure.",
  "steps[].parallel[].workflow._runtime.harness": "Harness to use for this prompt. Determines which AI CLI executes the prompt. Optional - defaults to the `defaults.harness` setting.",
  "steps[].parallel[].workflow._runtime.hooks": "User-defined hooks run alongside ctrlyoke's completion-detection hooks. Supported events vary by harness; unsupported events are silently skipped.",
  "steps[].parallel[].workflow._runtime.hooks[].command": "Command to execute. Resolved relative to workspace root if not absolute.",
  "steps[].parallel[].workflow._runtime.hooks[].env": "Each hook receives only its own env values, merged over the harness environment when it runs. These values are not added to the harness process environment, but are written to a per-step temp file readable by the local user, so they are not hidden from a model with shell access. Secret references are allowed only as ${secret:NAME} values.",
  "steps[].parallel[].workflow._runtime.hooks[].event": "Logical hook event. Unsupported events for the active harness are silently skipped. 'stop' maps to Stop (Claude/Qwen/Antigravity), Stop (Codex), agentStop (Copilot). 'notification' maps to Notification (Claude/Qwen), notification (Copilot), and is n/a for Codex/Antigravity/OpenCode.",
  "steps[].parallel[].workflow._runtime.hooks[].timeoutSec": "Maximum time a user hook may run, in seconds. Applied by Copilot, Claude Code, Codex, Qwen Code, Antigravity, and OpenCode; harnesses that do not support per-hook timeouts use their own limit.",
  "steps[].parallel[].workflow._runtime.mcpServers": "MCP servers to attach to the harness for this prompt/workflow. Registry IDs resolve against ctrlyoke's managed MCP registry. Include \"ctrlyoke\" to let the harness append steps through ctrlyoke's MCP server (a dynamic workflow). Use /mcp:<server-id> in the prompt to force-attach a managed server; an inline reference wins over null, which otherwise explicitly disables inherited servers. Not substituted: Entries launch programs and carry authored secret grants.",
  "steps[].parallel[].workflow._runtime.mcpServers[]": "A well-known MCP server ID, a user-defined server configuration, or the built-in `ctrlyoke` server with optional deniedTools. For the built-in server, deniedTools lists bare tool names to disable (for example, [\"append_step\"]).",
  "steps[].parallel[].workflow._runtime.mcpServers[].args": "Arguments to pass to the command (stdio servers only)",
  "steps[].parallel[].workflow._runtime.mcpServers[].autoApprove": "Tools to auto-approve from this MCP server: true = all tools, string[] = tool names. For Copilot CLI, server IDs must not match built-in permission kinds or contain whitespace, parentheses, or commas, and tool names must not contain parentheses or commas.",
  "steps[].parallel[].workflow._runtime.mcpServers[].command": "Command to run the MCP server process (stdio servers, e.g. \"npx\" or \"node\")",
  "steps[].parallel[].workflow._runtime.mcpServers[].deniedTools": "Tool names from this server to deny at execution time. Use bare tool names without the mcp__<serverid>__ prefix (e.g. [\"append_step\"]). Translated to mcp__<id>__<tool> deny patterns and merged into the harness permission args. Supported on harnesses that accept tool deny patterns.",
  "steps[].parallel[].workflow._runtime.mcpServers[].description": "Human-readable description shown in MCP Manager. ctrlyoke-only metadata — deliberately omitted by every harness export path so it never leaks an unrecognized key into an external tool's native config file.",
  "steps[].parallel[].workflow._runtime.mcpServers[].env": "Environment variables for the server process (stdio servers only)",
  "steps[].parallel[].workflow._runtime.mcpServers[].headers": "HTTP headers to send with every request (remote servers only, e.g. { \"Authorization\": \"Bearer token\" }). Secret references are allowed as ${secret:NAME} values.",
  "steps[].parallel[].workflow._runtime.mcpServers[].id": "Unique server identifier",
  "steps[].parallel[].workflow._runtime.mcpServers[].transport": "Transport protocol for remote servers. Defaults to \"streamable-http\".",
  "steps[].parallel[].workflow._runtime.mcpServers[].url": "Remote endpoint URL for streamable-http or SSE servers (e.g. \"https://mcp.example.com\")",
  "steps[].parallel[].workflow._runtime.model": "AI model to use for this prompt. Model IDs are harness-specific, so a workflow-level model applies only to steps that run on the workflow's harness; a step on another harness that omits model uses that harness's defaults.models setting. Some harnesses replace a model they don't support with their default and log a warning, while others pass it through and the harness CLI may reject it. 'none' (None (harness default) in the dashboard) passes no model flag, so the harness CLI uses its own configured default model; it is also the out-of-the-box defaults.models value for every harness. Use it as well when you pass the model yourself in additionalArgs (e.g. a custom Bedrock model string). Optional - defaults to the harness's defaults.models setting.",
  "steps[].parallel[].workflow._runtime.preCondition": "Script gate that runs before the prompt. Determines whether to run the prompt, skip it, or stop the workflow. When set at workflow level, all prompts inherit it unless overridden. On a step, null (None in the step properties) disables an inherited pre-condition.",
  "steps[].parallel[].workflow._runtime.preCondition.compareSource": "Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].workflow._runtime.preCondition.env": "Environment map consumed by the script process. Secret references are allowed only as ${secret:NAME} values.",
  "steps[].parallel[].workflow._runtime.preCondition.expected": "Value the compare source is compared against. Omit it to pass when the script exits 0 — there is no boolean form, and 'true'/'false' are not accepted as exit-code values. Omitting it while `compareSource` or `operator` states a comparison is allowed but ignores that comparison and still falls back to exit code 0; the dashboard flags this as a warning rather than refusing the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].parallel[].workflow._runtime.preCondition.ignoreCase": "Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].workflow._runtime.preCondition.maxRetries": "Maximum number of retry attempts. `-1` means unlimited. 0 means no retries by default, or 1-100 for a specific limit. When onPass or onFail is 'retry' and this field is omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].workflow._runtime.preCondition.mcpLiteralEnvKeys": "Internal provenance for MCP supplied literal env values.",
  "steps[].parallel[].workflow._runtime.preCondition.onFail": "What to do when the pre-condition check fails. 'continue': run the prompt anyway (pre-condition is advisory). 'skipPrompt': skip this prompt and advance the queue (default). 'stopWorkflow': halt execution. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].workflow._runtime.preCondition.onPass": "What to do when the pre-condition check passes (script exits 0 / returns matches). 'continue': run the prompt (default). 'skipPrompt': skip this prompt and advance the queue. 'stopWorkflow': halt execution. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].workflow._runtime.preCondition.operator": "How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].workflow._runtime.preCondition.params": "Values for the preset's declared environment parameters.",
  "steps[].parallel[].workflow._runtime.preCondition.passRetryPrompt": "Template for the prompt sent after the end condition passes and onPass is 'retry'. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource); both prefixes are substituted on a pass retry. If omitted, the step's own prompt is re-sent.",
  "steps[].parallel[].workflow._runtime.preCondition.retryPrompt": "Template for retry prompt. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource). $preCondition:* works in the step and retry prompts; $endCondition:* is only available in the retry prompt.",
  "steps[].parallel[].workflow._runtime.preCondition.returns": "Removed — renamed to `expected`, and 'true'/'false' are no longer mapped onto exit codes. Omit it entirely to pass on exit code 0.",
  "steps[].parallel[].workflow._runtime.preCondition.script": "Shell command or path to script. Relative paths are checked in this order: execution directory, workspace root, `.ctrlyoke/`, then `~/.ctrlyoke/scripts/`.",
  "steps[].parallel[].workflow._runtime.preCondition.shell": "Pin the shell that runs this script's inline text. Used only when `script` is inline text rather than a path to a script file with a known extension. Free-form executable name or path, e.g. \"pwsh\", \"bash\", \"cmd\". Overrides the `terminal.shellExecutable` setting for this one script; falls back to it, then platform auto-detect, when omitted. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].parallel[].workflow._runtime.preCondition.timeoutSec": "Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].workflow._runtime.preCondition.use": "Name of the workflow condition preset.",
  "steps[].parallel[].workflow._runtime.priorContext": "Controls injection of prior prompt outputs into this prompt's text before sending to the AI. 'all' injects all prior queue prompt outputs; 'previous' injects the immediately preceding queue prompt output; 'none' disables injection; 'finalStepAll' injects all previous final-step pass outputs; 'finalStepPrevious' injects the immediately preceding final-step pass output; { previous: N } injects the last N queue outputs before this prompt; an array of integers ([1, 3]) injects specific prompts by 1-based index; or { workflow, run? } imports resolved output from a completed run of another workflow in this workspace. 'workflow' accepts the workflow's name, workflow key, or key without its timestamp suffix; 'run' is an optional run number or stable run reference. When 'run' is omitted, the workflow's latest completed run is used. Addresses never contain local paths. When omitted, no context is injected. Note: combining with resumeSession:true may duplicate context (accepted limitation). Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].parallel[].workflow._runtime.priorContext.parent": "Which of the parent workflow's outputs to include, chosen like a same-run priorContext: a keyword, step numbers in the parent's own numbering, or { previous: N }. It does not take another run or a nested { parent }.",
  "steps[].parallel[].workflow._runtime.priorContext.parent.previous": "How many of the most recent earlier outputs to include",
  "steps[].parallel[].workflow._runtime.priorContext.parent[]": "1-based prompt number",
  "steps[].parallel[].workflow._runtime.priorContext.previous": "How many of the most recent earlier outputs to include",
  "steps[].parallel[].workflow._runtime.priorContext.run": "Which run of the workflow to import: its number, or its run reference. Omit it to use the workflow's latest completed run, which moves on as new runs complete. A run named here cannot be deleted while a workflow references it. A string placeholder resolves at dispatch and must become an integer or stable run reference.",
  "steps[].parallel[].workflow._runtime.priorContext.workflow": "The workflow to import from, in this workspace: its workflow key (Copy Workflow Key in the workflow list's context menu), its name, or its key without the timestamp suffix. Names are matched case-insensitively, and a name shared by several workflows is an error at execution, so use the key to be exact.",
  "steps[].parallel[].workflow._runtime.priorContextDetail": "How much prior output to include. 'full' includes the complete bounded transcript; 'summary' includes the authored prompt head, changed files, and text tail. Resolves prompt → workflow. Inline :summary references ($previous:summary, $step:summary:1,3) select summary for that reference. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].workflow._runtime.priorContext[]": "1-based prompt number",
  "steps[].parallel[].workflow._runtime.resolvedWorkflowPath": "Absolute path the workflow reference resolved to when the child launched.",
  "steps[].parallel[].workflow._runtime.resumeSession": "Whether this step continues an earlier step's conversation instead of starting a new session. When omitted, a step inherits the workflow's value and a workflow inherits the `defaults.resumeSession` setting (default: true). Without a sessionId, a resuming step continues the most recent earlier step on the same harness, skipping steps that ran on other harnesses; the first step always starts a new session. Set false where each step must start fresh, such as orchestrated loops whose steps are self-contained. Retries continue in the same session by default; set endCondition.resumeSessionOnRetry=false to start a fresh session for each retry. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].workflow._runtime.retryCount": "Number of retry attempts for this prompt",
  "steps[].parallel[].workflow._runtime.rewoundFailure": "Set when a failed step was rewound to pending, so its earlier history stays owned by this queue position.",
  "steps[].parallel[].workflow._runtime.sandbox": "Terminal-command containment, separate from tool approval. `true` turns the harness's sandbox on: terminal commands may write only what `sandboxMode` allows. `false` (the shipped `defaults.sandbox`) turns the harness's sandbox off, overriding a sandbox you enabled in the harness's own settings: Codex gets `-s danger-full-access`, Claude Code `sandbox.enabled: false`, Copilot CLI `--no-sandbox` and Qwen Code `--sandbox=false` with `QWEN_SANDBOX=false`; Antigravity CLI and OpenCode have nothing to turn off. An organization or managed policy that forces a sandbox still wins. `null` (None) passes no sandbox flags, so the harness's own settings apply; with `toolPermissions` mode `none` it hands both axes to the harness. When absent, inherits the workflow, then `defaults.sandbox`. Network access, harness file tools and MCP servers follow each harness's own sandbox policy. Only Codex CLI and Claude Code support `true`: on Copilot CLI, Antigravity CLI, Qwen Code and OpenCode a `true` written in the workflow or step fails the step at launch, while one inherited from `defaults.sandbox` is skipped with a warning and the harness's own settings apply. Not substituted: Permission posture must match the reviewed value.",
  "steps[].parallel[].workflow._runtime.sandboxMode": "How strict `sandbox: true` is. `workspace-write` (the default) lets terminal commands write the workspace roots, approved external roots, temp directories and the harness's own caches. `read-only` lets them write none of the workspace: Codex runs `-s read-only` (which also covers its file edits), and Claude Code denies Bash writes to the workspace roots, while its built-in Write and Edit tools still follow tool permissions. Has no effect unless `sandbox` resolves to `true`. Resolves step → workflow → the `defaults.sandboxMode` setting. Not substituted: Permission posture must match the reviewed value.",
  "steps[].parallel[].workflow._runtime.secrets": "Secret environment-variable names granted to this prompt or workflow. Prompt-level secrets replace workflow-level secrets (no merging). Use null to explicitly disable an inherited grant array; inline !NAME references in prompt text remain authoritative grants. Not substituted: Secret grant approval is keyed to authored grant names.",
  "steps[].parallel[].workflow._runtime.sessionId": "Session ID for resuming CLI conversations. Can be: a string (exact CLI session ID to resume), a number (prompt reference: 1 = use session from first prompt), or the special value \"finalStep\" (resume the session established by the most recent final step execution — works on any prompt, not just the final step itself; on first pass when no final step session exists yet, a new session starts). When omitted and resumeSession=true, automatically resumes previous prompt's session. Working file runtime metadata stores the actual session ID used during execution. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].parallel[].workflow._runtime.skills": "Portable ctrlyoke prompt attachments. For skills found inside a trusted root, ctrlyoke adds the skill name, path, and description to the prompt so the harness can read the SKILL.md file when it uses the skill; skill files outside trusted roots are read and embedded. This makes workflow skills available on every harness. The Agents & Skills settings page separately manages optional harness-native discovery directories whose behavior varies by harness; native discovery does not determine workflow skills support. Prompt-level skills replace workflow-level skills (no merging). On a step, null (None in the step properties) disables inherited workflow skills; skills declared by the selected agent still attach. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].parallel[].workflow._runtime.startedAt": "Timestamp when the executor claimed this step for dispatch",
  "steps[].parallel[].workflow._runtime.stepId": "Stable internal identity for this queue step within its run",
  "steps[].parallel[].workflow._runtime.terminalFailure": "Whether a failed member remains terminal for its parallel group. False when a per-step continue policy resolved the failure.",
  "steps[].parallel[].workflow._runtime.terminalStatus": "Terminal state of this prompt. Absent or 'completed' means successful completion. 'noTurnStarted' means the harness handled submitted input without beginning an AI turn. Used to restore the correct visual status after a working file reload.",
  "steps[].parallel[].workflow._runtime.toolPermissions": "Tool permission overrides for this prompt/workflow. Resolves prompt → workflow → the `defaults.toolPermissions` setting. Set mode to 'none' to pass no permission flags and rely entirely on the harness's own local configuration; null behaves the same as mode 'none'. Not substituted: Permission posture must match the reviewed value.",
  "steps[].parallel[].workflow._runtime.toolPermissions.allowedTools": "Tool patterns to allow (used in custom mode). Supported by Copilot CLI, Claude CLI, Qwen Code, OpenCode, and Antigravity. Qwen uses inline granular support. OpenCode delivers permissions through OPENCODE_CONFIG_CONTENT and writes no workspace opencode.json. Antigravity cannot translate web search or subagent tools, or allow a command chain piecemeal. Codex has no allow list, so Allowed Tools are NOT ENFORCED there; its sandbox and approval modes decide what runs.",
  "steps[].parallel[].workflow._runtime.toolPermissions.deniedTools": "Tool patterns to deny (takes precedence over allow list). Supported by Copilot CLI, Claude CLI, Qwen Code, OpenCode, and Antigravity. Qwen uses inline granular support. OpenCode delivers permissions through OPENCODE_CONFIG_CONTENT and writes no workspace opencode.json. Antigravity cannot translate web search, subagent, or list/search denials. Codex enforces only `mcp__<server>__<tool>` entries for MCP servers the workflow attaches, passed as that server's `disabled_tools`; it does NOT ENFORCE shell or other tool patterns.",
  "steps[].parallel[].workflow._runtime.toolPermissions.headlessApprovalTimeoutSec": "Maximum time in seconds to wait for a dashboard response to a headless approval request. Qwen Code may impose a lower limit on older versions.",
  "steps[].parallel[].workflow._runtime.toolPermissions.headlessApprovals": "How a headless step handles a tool approval request. `deny` answers immediately; `ask` publishes a request to connected dashboards and denies if no dashboard can answer. Applies to Claude Code `custom` requests and `auto` judge escalations, Qwen Code approval requests, Codex CLI 0.146.0+ command, file-change and permission requests, Copilot CLI 1.0.112+ ACP requests in `custom` mode, and OpenCode 2.3.0+ plugin requests when using its private standalone server. OpenCode 1 and OpenCode 2 versions before 2.3.0 continue to reject headless approval requests; an explicit `--server` also disables the per-process control channel. Copilot `auto` stays on its assisted-approval path and does not use this ACP channel. No allow-always option is offered.",
  "steps[].parallel[].workflow._runtime.toolPermissions.mode": "Permission mode. 'dangerouslyAllowAll' bypasses all restrictions. 'allowAll' auto-grants all but respects the deny list. 'auto' lets the harness's own safety judge approve or block each request; the deny list always blocks, while the allow list pre-approves tools without limiting what runs. Unsupported harnesses run with custom tool permissions and report a warning. Codex auto review can approve sandbox escalations. 'custom' uses allowedTools + deniedTools. 'none' passes no permission flags at all — it does not deny tools; the harness applies whatever permissions are configured in its own local settings (e.g. ~/.claude/settings.json, Copilot CLI config). Not substituted: This structural field or identity value stays as authored.",
  "steps[].parallel[].workflow.additionalArgs": "Additional CLI flags appended to ctrlyoke's standard argument set. ctrlyoke continues to manage model, permissions, workspace dirs, and session flags normally. Tokens are injected before the tool permission args. Applies to all harnesses (copilot-cli, claude-cli, codex-cli, opencode-cli, qwen-cli, antigravity-cli). Flags are harness-specific, so workflow-level additionalArgs apply only to steps that run on the workflow's harness; a step on another harness that omits additionalArgs uses that harness's defaults.additionalArgs setting. On a step, null (None in the step properties) disables additional args even if the workflow or settings define some. Example: \"--effort high --max-turns 10\"",
  "steps[].parallel[].workflow.agent": "Portable ctrlyoke prompt attachment. Specify ONLY the agent name without file extensions (e.g., 'ctrlyoke-workflow-composer' for file 'ctrlyoke-workflow-composer.agent.md'). ctrlyoke attaches the agent's content to the prompt wrapped in <agentInstructions> tags, so it works the same on every harness. Native harness agent discovery is managed separately in the Agents & Skills settings page and does not determine workflow agent support. On a step, null (None in the step properties) disables the agent inherited from the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].parallel[].workflow.color": "Optional authored identity colour for this step. Not substituted: This structural field or identity value stays as authored.",
  "steps[].parallel[].workflow.compareSource": "Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].workflow.conditions": "Named condition presets that MCP agents may attach to steps by name. Authors define every script; MCP agents can choose a preset but can never supply or override its scripts. Preset scripts that use declared params must quote each value (for example, `\"$BUG_FILE\"`) because values are passed through environment variables. A param name may not collide with a key in that preset's own `env`. Not substituted: Preset definitions and parameter names are author-only contracts.",
  "steps[].parallel[].workflow.conditions.*": "Author-defined condition preset available to MCP steps.",
  "steps[].parallel[].workflow.conditions.*.compareSource": "Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].workflow.conditions.*.env": "Environment map consumed by the script process. Secret references are allowed only as ${secret:NAME} values.",
  "steps[].parallel[].workflow.conditions.*.expected": "Value the compare source is compared against. Omit it to pass when the script exits 0 — there is no boolean form, and 'true'/'false' are not accepted as exit-code values. Omitting it while `compareSource` or `operator` states a comparison is allowed but ignores that comparison and still falls back to exit code 0; the dashboard flags this as a warning rather than refusing the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].parallel[].workflow.conditions.*.ignoreCase": "Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].workflow.conditions.*.maxRetries": "Maximum number of retry attempts. `-1` means unlimited. 0 means no retries by default, or 1-100 for a specific limit. When onPass or onFail is 'retry' and this field is omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch. Only allowed when usedAs is endCondition.",
  "steps[].parallel[].workflow.conditions.*.onFail": "Action on failure: continue or stopWorkflow for any; retry is also allowed for endCondition, and skipPrompt for preCondition. Required for any because defaults differ by use; otherwise the condition kind supplies its default.",
  "steps[].parallel[].workflow.conditions.*.onPass": "Action on pass: continue or stopWorkflow for any; retry is also allowed for endCondition, and skipPrompt for preCondition. Default: continue.",
  "steps[].parallel[].workflow.conditions.*.operator": "How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].workflow.conditions.*.params": "Environment-variable names whose values MCP agents may supply when attaching this preset. Not substituted: Parameter names are an author-only contract with condition presets.",
  "steps[].parallel[].workflow.conditions.*.passRetryPrompt": "Template for the prompt sent after the end condition passes and onPass is 'retry'. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource); both prefixes are substituted on a pass retry. If omitted, the step's own prompt is re-sent. Only allowed when usedAs is endCondition.",
  "steps[].parallel[].workflow.conditions.*.resumeSessionOnRetry": "Whether retries continue in the same session. Default: true (retries resume the existing session for context continuity). Set to false to start a fresh session for each retry. Only allowed when usedAs is endCondition.",
  "steps[].parallel[].workflow.conditions.*.retryPrompt": "Template for retry prompt. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource). $preCondition:* works in the step and retry prompts; $endCondition:* is only available in the retry prompt. Only allowed when usedAs is endCondition.",
  "steps[].parallel[].workflow.conditions.*.returns": "Removed — renamed to `expected`, and 'true'/'false' are no longer mapped onto exit codes. Omit it entirely to pass on exit code 0.",
  "steps[].parallel[].workflow.conditions.*.script": "Shell command or path to script. Relative paths are checked in this order: execution directory, workspace root, `.ctrlyoke/`, then `~/.ctrlyoke/scripts/`.",
  "steps[].parallel[].workflow.conditions.*.shell": "Pin the shell that runs this script's inline text. Used only when `script` is inline text rather than a path to a script file with a known extension. Free-form executable name or path, e.g. \"pwsh\", \"bash\", \"cmd\". Overrides the `terminal.shellExecutable` setting for this one script; falls back to it, then platform auto-detect, when omitted. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].parallel[].workflow.conditions.*.timeoutSec": "Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].workflow.conditions.*.usedAs": "Where this preset may be used: endCondition, preCondition, or any (end condition, pre-condition, or script step).",
  "steps[].parallel[].workflow.enabled": "Whether this step executes. A whole-value {{name}} placeholder is coerced to boolean and validated at run start.",
  "steps[].parallel[].workflow.endCondition": "End condition validation to run after this prompt completes. On a step, null (None in the step properties) disables the inherited workflow end condition, even if the workflow defines one. Omitting this field inherits the workflow-level end condition (if any).",
  "steps[].parallel[].workflow.endCondition.compareSource": "Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].workflow.endCondition.env": "Environment map consumed by the script process. Secret references are allowed only as ${secret:NAME} values.",
  "steps[].parallel[].workflow.endCondition.expected": "Value the compare source is compared against. Omit it to pass when the script exits 0 — there is no boolean form, and 'true'/'false' are not accepted as exit-code values. Omitting it while `compareSource` or `operator` states a comparison is allowed but ignores that comparison and still falls back to exit code 0; the dashboard flags this as a warning rather than refusing the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].parallel[].workflow.endCondition.ignoreCase": "Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].workflow.endCondition.maxRetries": "Maximum number of retry attempts. `-1` means unlimited. 0 means no retries by default, or 1-100 for a specific limit. When onPass or onFail is 'retry' and this field is omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].workflow.endCondition.mcpLiteralEnvKeys": "Internal provenance for MCP supplied literal env values.",
  "steps[].parallel[].workflow.endCondition.onFail": "What to do when end condition fails. 'retry': re-run the AI prompt (up to maxRetries times); if retryPrompt is omitted, a fallback prompt includes the expected and actual values and script output. When maxRetries is omitted, one retry is allowed. 'continue': advance to the next step even if validation fails. 'stopWorkflow': halt execution at the first failure, even when retryPrompt is set. When onFail is omitted, a retryPrompt with a non-zero maxRetries (on the condition or in defaults.endCondition.maxRetries) retries before stopping; without one the workflow stops. An explicit onFail always wins over retryPrompt. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].workflow.endCondition.onPass": "What to do when the end condition passes. 'continue': advance to the next step (default). 'retry': re-run the step's prompt while the condition keeps passing, up to maxRetries; exhausting the retries advances to the next step. A failure during the loop is handled by onFail. 'stopWorkflow': halt execution immediately. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].workflow.endCondition.operator": "How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].workflow.endCondition.params": "Values for the preset's declared environment parameters.",
  "steps[].parallel[].workflow.endCondition.passRetryPrompt": "Template for the prompt sent after the end condition passes and onPass is 'retry'. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource); both prefixes are substituted on a pass retry. If omitted, the step's own prompt is re-sent.",
  "steps[].parallel[].workflow.endCondition.resumeSessionOnRetry": "Whether retries continue in the same session. Default: true (retries resume the existing session for context continuity). Set to false to start a fresh session for each retry.",
  "steps[].parallel[].workflow.endCondition.retryPrompt": "Template for retry prompt. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource). $preCondition:* works in the step and retry prompts; $endCondition:* is only available in the retry prompt.",
  "steps[].parallel[].workflow.endCondition.returns": "Removed — renamed to `expected`, and 'true'/'false' are no longer mapped onto exit codes. Omit it entirely to pass on exit code 0.",
  "steps[].parallel[].workflow.endCondition.script": "Shell command or path to script. Relative paths are checked in this order: execution directory, workspace root, `.ctrlyoke/`, then `~/.ctrlyoke/scripts/`.",
  "steps[].parallel[].workflow.endCondition.shell": "Pin the shell that runs this script's inline text. Used only when `script` is inline text rather than a path to a script file with a known extension. Free-form executable name or path, e.g. \"pwsh\", \"bash\", \"cmd\". Overrides the `terminal.shellExecutable` setting for this one script; falls back to it, then platform auto-detect, when omitted. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].parallel[].workflow.endCondition.timeoutSec": "Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].workflow.endCondition.use": "Name of the workflow condition preset.",
  "steps[].parallel[].workflow.env": "Environment map consumed by the script process. Secret references are allowed only as ${secret:NAME} values.",
  "steps[].parallel[].workflow.errorBehavior": "Internal-error policy for every step phase: pre-conditions, prompts/harnesses, end-conditions, and script steps. Resolves prompt → workflow → the `defaults.errorBehavior` setting. Worktree setup is outside this policy: setup runs before any step is in flight, so a non-succeeded setup blocks the worktree and the next Run is the recovery gesture. Use null to explicitly disable an inherited policy.",
  "steps[].parallel[].workflow.errorBehavior.maxRetries": "Maximum retry attempts when onError is retry or retryPhase. When omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].workflow.errorBehavior.onError": "What to do when a step phase cannot run or otherwise encounters an internal error. 'stopWorkflow': fail the step and stop the workflow (default). 'retry': re-run the whole step from its pre-condition, starting a fresh harness session; a harness error while sending an end-condition retry prompt also restarts the whole step. 'retryPhase': re-run only the phase that errored — an errored end-condition re-runs just its script against the existing response without another AI call, and a failed prompt is re-sent in a fresh harness session without re-running the pre-condition; if an end-condition retry prompt send fails, that retry prompt is resent in the existing session when available, otherwise a fresh session. For pre-conditions and script steps, retryPhase behaves like retry. 'continue': proceed as if the phase had not errored and record a warning. Each phase keeps its own retry count. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].workflow.errorBehavior.retryDelaySec": "Delay before retrying, in seconds. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].workflow.executionMode": "Where this step runs. 'interactive' uses a live PTY/TUI; 'headless' runs in the background with output in the Output panel. Pre/end-condition scripts always run headless. Omitting this field inherits the workflow/global default. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].workflow.expected": "Value the compare source is compared against. Omit it to pass when the script exits 0 — there is no boolean form, and 'true'/'false' are not accepted as exit-code values. Omitting it while `compareSource` or `operator` states a comparison is allowed but ignores that comparison and still falls back to exit code 0; the dashboard flags this as a warning rather than refusing the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].parallel[].workflow.harness": "Harness to use for this prompt. Determines which AI CLI executes the prompt. Optional - defaults to the `defaults.harness` setting.",
  "steps[].parallel[].workflow.hooks": "User-defined hooks run alongside ctrlyoke's completion-detection hooks. Supported events vary by harness; unsupported events are silently skipped.",
  "steps[].parallel[].workflow.hooks[].command": "Command to execute. Resolved relative to workspace root if not absolute.",
  "steps[].parallel[].workflow.hooks[].env": "Each hook receives only its own env values, merged over the harness environment when it runs. These values are not added to the harness process environment, but are written to a per-step temp file readable by the local user, so they are not hidden from a model with shell access. Secret references are allowed only as ${secret:NAME} values.",
  "steps[].parallel[].workflow.hooks[].event": "Logical hook event. Unsupported events for the active harness are silently skipped. 'stop' maps to Stop (Claude/Qwen/Antigravity), Stop (Codex), agentStop (Copilot). 'notification' maps to Notification (Claude/Qwen), notification (Copilot), and is n/a for Codex/Antigravity/OpenCode.",
  "steps[].parallel[].workflow.hooks[].timeoutSec": "Maximum time a user hook may run, in seconds. Applied by Copilot, Claude Code, Codex, Qwen Code, Antigravity, and OpenCode; harnesses that do not support per-hook timeouts use their own limit.",
  "steps[].parallel[].workflow.ignoreCase": "Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].workflow.maxSteps": "Maximum number of entries in the run steps array. A whole-value {{name}} placeholder is coerced and validated at run start.",
  "steps[].parallel[].workflow.mcpServers": "MCP servers to attach to the harness for this prompt/workflow. Registry IDs resolve against ctrlyoke's managed MCP registry. Include \"ctrlyoke\" to let the harness append steps through ctrlyoke's MCP server (a dynamic workflow). Use /mcp:<server-id> in the prompt to force-attach a managed server; an inline reference wins over null, which otherwise explicitly disables inherited servers. Not substituted: Entries launch programs and carry authored secret grants.",
  "steps[].parallel[].workflow.mcpServers[]": "A well-known MCP server ID, a user-defined server configuration, or the built-in `ctrlyoke` server with optional deniedTools. For the built-in server, deniedTools lists bare tool names to disable (for example, [\"append_step\"]).",
  "steps[].parallel[].workflow.mcpServers[].args": "Arguments to pass to the command (stdio servers only)",
  "steps[].parallel[].workflow.mcpServers[].autoApprove": "Tools to auto-approve from this MCP server: true = all tools, string[] = tool names. For Copilot CLI, server IDs must not match built-in permission kinds or contain whitespace, parentheses, or commas, and tool names must not contain parentheses or commas.",
  "steps[].parallel[].workflow.mcpServers[].command": "Command to run the MCP server process (stdio servers, e.g. \"npx\" or \"node\")",
  "steps[].parallel[].workflow.mcpServers[].deniedTools": "Tool names from this server to deny at execution time. Use bare tool names without the mcp__<serverid>__ prefix (e.g. [\"append_step\"]). Translated to mcp__<id>__<tool> deny patterns and merged into the harness permission args. Supported on harnesses that accept tool deny patterns.",
  "steps[].parallel[].workflow.mcpServers[].description": "Human-readable description shown in MCP Manager. ctrlyoke-only metadata — deliberately omitted by every harness export path so it never leaks an unrecognized key into an external tool's native config file.",
  "steps[].parallel[].workflow.mcpServers[].env": "Environment variables for the server process (stdio servers only)",
  "steps[].parallel[].workflow.mcpServers[].headers": "HTTP headers to send with every request (remote servers only, e.g. { \"Authorization\": \"Bearer token\" }). Secret references are allowed as ${secret:NAME} values.",
  "steps[].parallel[].workflow.mcpServers[].id": "Unique server identifier",
  "steps[].parallel[].workflow.mcpServers[].transport": "Transport protocol for remote servers. Defaults to \"streamable-http\".",
  "steps[].parallel[].workflow.mcpServers[].url": "Remote endpoint URL for streamable-http or SSE servers (e.g. \"https://mcp.example.com\")",
  "steps[].parallel[].workflow.model": "AI model to use for this prompt. Model IDs are harness-specific, so a workflow-level model applies only to steps that run on the workflow's harness; a step on another harness that omits model uses that harness's defaults.models setting. Some harnesses replace a model they don't support with their default and log a warning, while others pass it through and the harness CLI may reject it. 'none' (None (harness default) in the dashboard) passes no model flag, so the harness CLI uses its own configured default model; it is also the out-of-the-box defaults.models value for every harness. Use it as well when you pass the model yourself in additionalArgs (e.g. a custom Bedrock model string). Optional - defaults to the harness's defaults.models setting.",
  "steps[].parallel[].workflow.name": "Optional human-readable display label shown in the ctrlyoke dashboard. If omitted, the dashboard shows a preview of the step's prompt or script text. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].parallel[].workflow.onFail": "What to do when the script fails or its `returns` check does not match. 'continue': log a warning and advance the queue. 'stopWorkflow': halt execution (default). A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].workflow.onPass": "What to do when the script passes (exit 0 / returns matches). 'continue': advance the queue (default). 'stopWorkflow': halt execution immediately. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].workflow.operator": "How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].workflow.preCondition": "Script gate that runs before the prompt. Determines whether to run the prompt, skip it, or stop the workflow. When set at workflow level, all prompts inherit it unless overridden. On a step, null (None in the step properties) disables an inherited pre-condition.",
  "steps[].parallel[].workflow.preCondition.compareSource": "Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].workflow.preCondition.env": "Environment map consumed by the script process. Secret references are allowed only as ${secret:NAME} values.",
  "steps[].parallel[].workflow.preCondition.expected": "Value the compare source is compared against. Omit it to pass when the script exits 0 — there is no boolean form, and 'true'/'false' are not accepted as exit-code values. Omitting it while `compareSource` or `operator` states a comparison is allowed but ignores that comparison and still falls back to exit code 0; the dashboard flags this as a warning rather than refusing the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].parallel[].workflow.preCondition.ignoreCase": "Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].workflow.preCondition.maxRetries": "Maximum number of retry attempts. `-1` means unlimited. 0 means no retries by default, or 1-100 for a specific limit. When onPass or onFail is 'retry' and this field is omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].workflow.preCondition.mcpLiteralEnvKeys": "Internal provenance for MCP supplied literal env values.",
  "steps[].parallel[].workflow.preCondition.onFail": "What to do when the pre-condition check fails. 'continue': run the prompt anyway (pre-condition is advisory). 'skipPrompt': skip this prompt and advance the queue (default). 'stopWorkflow': halt execution. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].workflow.preCondition.onPass": "What to do when the pre-condition check passes (script exits 0 / returns matches). 'continue': run the prompt (default). 'skipPrompt': skip this prompt and advance the queue. 'stopWorkflow': halt execution. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].workflow.preCondition.operator": "How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].workflow.preCondition.params": "Values for the preset's declared environment parameters.",
  "steps[].parallel[].workflow.preCondition.passRetryPrompt": "Template for the prompt sent after the end condition passes and onPass is 'retry'. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource); both prefixes are substituted on a pass retry. If omitted, the step's own prompt is re-sent.",
  "steps[].parallel[].workflow.preCondition.retryPrompt": "Template for retry prompt. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource). $preCondition:* works in the step and retry prompts; $endCondition:* is only available in the retry prompt.",
  "steps[].parallel[].workflow.preCondition.returns": "Removed — renamed to `expected`, and 'true'/'false' are no longer mapped onto exit codes. Omit it entirely to pass on exit code 0.",
  "steps[].parallel[].workflow.preCondition.script": "Shell command or path to script. Relative paths are checked in this order: execution directory, workspace root, `.ctrlyoke/`, then `~/.ctrlyoke/scripts/`.",
  "steps[].parallel[].workflow.preCondition.shell": "Pin the shell that runs this script's inline text. Used only when `script` is inline text rather than a path to a script file with a known extension. Free-form executable name or path, e.g. \"pwsh\", \"bash\", \"cmd\". Overrides the `terminal.shellExecutable` setting for this one script; falls back to it, then platform auto-detect, when omitted. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].parallel[].workflow.preCondition.timeoutSec": "Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].workflow.preCondition.use": "Name of the workflow condition preset.",
  "steps[].parallel[].workflow.priorContext": "Controls injection of prior prompt outputs into this prompt's text before sending to the AI. 'all' injects all prior queue prompt outputs; 'previous' injects the immediately preceding queue prompt output; 'none' disables injection; 'finalStepAll' injects all previous final-step pass outputs; 'finalStepPrevious' injects the immediately preceding final-step pass output; { previous: N } injects the last N queue outputs before this prompt; an array of integers ([1, 3]) injects specific prompts by 1-based index; or { workflow, run? } imports resolved output from a completed run of another workflow in this workspace. 'workflow' accepts the workflow's name, workflow key, or key without its timestamp suffix; 'run' is an optional run number or stable run reference. When 'run' is omitted, the workflow's latest completed run is used. Addresses never contain local paths. When omitted, no context is injected. Note: combining with resumeSession:true may duplicate context (accepted limitation). Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].parallel[].workflow.priorContext.parent": "Which of the parent workflow's outputs to include, chosen like a same-run priorContext: a keyword, step numbers in the parent's own numbering, or { previous: N }. It does not take another run or a nested { parent }.",
  "steps[].parallel[].workflow.priorContext.parent.previous": "How many of the most recent earlier outputs to include",
  "steps[].parallel[].workflow.priorContext.parent[]": "1-based prompt number",
  "steps[].parallel[].workflow.priorContext.previous": "How many of the most recent earlier outputs to include",
  "steps[].parallel[].workflow.priorContext.run": "Which run of the workflow to import: its number, or its run reference. Omit it to use the workflow's latest completed run, which moves on as new runs complete. A run named here cannot be deleted while a workflow references it. A string placeholder resolves at dispatch and must become an integer or stable run reference.",
  "steps[].parallel[].workflow.priorContext.workflow": "The workflow to import from, in this workspace: its workflow key (Copy Workflow Key in the workflow list's context menu), its name, or its key without the timestamp suffix. Names are matched case-insensitively, and a name shared by several workflows is an error at execution, so use the key to be exact.",
  "steps[].parallel[].workflow.priorContextDetail": "How much prior output to include. 'full' includes the complete bounded transcript; 'summary' includes the authored prompt head, changed files, and text tail. Resolves prompt → workflow. Inline :summary references ($previous:summary, $step:summary:1,3) select summary for that reference. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].workflow.priorContext[]": "1-based prompt number",
  "steps[].parallel[].workflow.prompt": "The prompt text to send to the AI. Can be either: (1) Final-form prompt text with context references expanded inline before sending — use @path/to/file or @path/to/dir/ for files/directories, and #selection:path:line-line or #sym.<kind>:path:symbol:line-line for file excerpts and symbols. ctrlyoke inserts the kinded #sym.<kind>: form; hand-authored #sym:path:symbol:line-line remains valid and generic. OR (2) A file path to a .prompt.md, .md, or .txt file containing the prompt. File paths are resolved relative to the prompt file's directory, then workspace root, then .ctrlyoke directory. Absolute paths are also supported.",
  "steps[].parallel[].workflow.resumeSession": "Whether this step continues an earlier step's conversation instead of starting a new session. When omitted, a step inherits the workflow's value and a workflow inherits the `defaults.resumeSession` setting (default: true). Without a sessionId, a resuming step continues the most recent earlier step on the same harness, skipping steps that ran on other harnesses; the first step always starts a new session. Set false where each step must start fresh, such as orchestrated loops whose steps are self-contained. Retries continue in the same session by default; set endCondition.resumeSessionOnRetry=false to start a fresh session for each retry. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].workflow.returns": "Removed — renamed to `expected`, and 'true'/'false' are no longer mapped onto exit codes. Omit it entirely to pass on exit code 0.",
  "steps[].parallel[].workflow.sandbox": "Terminal-command containment, separate from tool approval. `true` turns the harness's sandbox on: terminal commands may write only what `sandboxMode` allows. `false` (the shipped `defaults.sandbox`) turns the harness's sandbox off, overriding a sandbox you enabled in the harness's own settings: Codex gets `-s danger-full-access`, Claude Code `sandbox.enabled: false`, Copilot CLI `--no-sandbox` and Qwen Code `--sandbox=false` with `QWEN_SANDBOX=false`; Antigravity CLI and OpenCode have nothing to turn off. An organization or managed policy that forces a sandbox still wins. `null` (None) passes no sandbox flags, so the harness's own settings apply; with `toolPermissions` mode `none` it hands both axes to the harness. When absent, inherits the workflow, then `defaults.sandbox`. Network access, harness file tools and MCP servers follow each harness's own sandbox policy. Only Codex CLI and Claude Code support `true`: on Copilot CLI, Antigravity CLI, Qwen Code and OpenCode a `true` written in the workflow or step fails the step at launch, while one inherited from `defaults.sandbox` is skipped with a warning and the harness's own settings apply. Not substituted: Permission posture must match the reviewed value.",
  "steps[].parallel[].workflow.sandboxMode": "How strict `sandbox: true` is. `workspace-write` (the default) lets terminal commands write the workspace roots, approved external roots, temp directories and the harness's own caches. `read-only` lets them write none of the workspace: Codex runs `-s read-only` (which also covers its file edits), and Claude Code denies Bash writes to the workspace roots, while its built-in Write and Edit tools still follow tool permissions. Has no effect unless `sandbox` resolves to `true`. Resolves step → workflow → the `defaults.sandboxMode` setting. Not substituted: Permission posture must match the reviewed value.",
  "steps[].parallel[].workflow.script": "Shell command or path to script. Relative paths are checked in this order: execution directory, workspace root, `.ctrlyoke/`, then `~/.ctrlyoke/scripts/`.",
  "steps[].parallel[].workflow.secrets": "Secret environment-variable names granted to this prompt or workflow. Prompt-level secrets replace workflow-level secrets (no merging). Use null to explicitly disable an inherited grant array; inline !NAME references in prompt text remain authoritative grants. Not substituted: Secret grant approval is keyed to authored grant names.",
  "steps[].parallel[].workflow.sessionId": "Session ID for resuming CLI conversations. Can be: a string (exact CLI session ID to resume), a number (prompt reference: 1 = use session from first prompt), or the special value \"finalStep\" (resume the session established by the most recent final step execution — works on any prompt, not just the final step itself; on first pass when no final step session exists yet, a new session starts). When omitted and resumeSession=true, automatically resumes previous prompt's session. Working file runtime metadata stores the actual session ID used during execution. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].parallel[].workflow.shell": "Pin the shell that runs this script's inline text. Used only when `script` is inline text rather than a path to a script file with a known extension. Free-form executable name or path, e.g. \"pwsh\", \"bash\", \"cmd\". Overrides the `terminal.shellExecutable` setting for this one script; falls back to it, then platform auto-detect, when omitted. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].parallel[].workflow.skills": "Portable ctrlyoke prompt attachments. For skills found inside a trusted root, ctrlyoke adds the skill name, path, and description to the prompt so the harness can read the SKILL.md file when it uses the skill; skill files outside trusted roots are read and embedded. This makes workflow skills available on every harness. The Agents & Skills settings page separately manages optional harness-native discovery directories whose behavior varies by harness; native discovery does not determine workflow skills support. Prompt-level skills replace workflow-level skills (no merging). On a step, null (None in the step properties) disables inherited workflow skills; skills declared by the selected agent still attach. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].parallel[].workflow.timeoutSec": "Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].parallel[].workflow.toolPermissions": "Tool permission overrides for this prompt/workflow. Resolves prompt → workflow → the `defaults.toolPermissions` setting. Set mode to 'none' to pass no permission flags and rely entirely on the harness's own local configuration; null behaves the same as mode 'none'. Not substituted: Permission posture must match the reviewed value.",
  "steps[].parallel[].workflow.toolPermissions.allowedTools": "Tool patterns to allow (used in custom mode). Supported by Copilot CLI, Claude CLI, Qwen Code, OpenCode, and Antigravity. Qwen uses inline granular support. OpenCode delivers permissions through OPENCODE_CONFIG_CONTENT and writes no workspace opencode.json. Antigravity cannot translate web search or subagent tools, or allow a command chain piecemeal. Codex has no allow list, so Allowed Tools are NOT ENFORCED there; its sandbox and approval modes decide what runs.",
  "steps[].parallel[].workflow.toolPermissions.deniedTools": "Tool patterns to deny (takes precedence over allow list). Supported by Copilot CLI, Claude CLI, Qwen Code, OpenCode, and Antigravity. Qwen uses inline granular support. OpenCode delivers permissions through OPENCODE_CONFIG_CONTENT and writes no workspace opencode.json. Antigravity cannot translate web search, subagent, or list/search denials. Codex enforces only `mcp__<server>__<tool>` entries for MCP servers the workflow attaches, passed as that server's `disabled_tools`; it does NOT ENFORCE shell or other tool patterns.",
  "steps[].parallel[].workflow.toolPermissions.headlessApprovalTimeoutSec": "Maximum time in seconds to wait for a dashboard response to a headless approval request. Qwen Code may impose a lower limit on older versions.",
  "steps[].parallel[].workflow.toolPermissions.headlessApprovals": "How a headless step handles a tool approval request. `deny` answers immediately; `ask` publishes a request to connected dashboards and denies if no dashboard can answer. Applies to Claude Code `custom` requests and `auto` judge escalations, Qwen Code approval requests, Codex CLI 0.146.0+ command, file-change and permission requests, Copilot CLI 1.0.112+ ACP requests in `custom` mode, and OpenCode 2.3.0+ plugin requests when using its private standalone server. OpenCode 1 and OpenCode 2 versions before 2.3.0 continue to reject headless approval requests; an explicit `--server` also disables the per-process control channel. Copilot `auto` stays on its assisted-approval path and does not use this ACP channel. No allow-always option is offered.",
  "steps[].parallel[].workflow.toolPermissions.mode": "Permission mode. 'dangerouslyAllowAll' bypasses all restrictions. 'allowAll' auto-grants all but respects the deny list. 'auto' lets the harness's own safety judge approve or block each request; the deny list always blocks, while the allow list pre-approves tools without limiting what runs. Unsupported harnesses run with custom tool permissions and report a warning. Codex auto review can approve sandbox escalations. 'custom' uses allowedTools + deniedTools. 'none' passes no permission flags at all — it does not deny tools; the harness applies whatever permissions are configured in its own local settings (e.g. ~/.claude/settings.json, Copilot CLI config). Not substituted: This structural field or identity value stays as authored.",
  "steps[].parallel[].workflow.type": "Optional step type discriminator. When omitted, the step is treated as an AI prompt (backwards compatible). Not substituted: This structural field or identity value stays as authored.",
  "steps[].parallel[].workflow.usageGuard": "Before each prompt step starts, pause at its boundary if its harness has a fresh quota window at or above the threshold, or move the step to a `fallbackHarnesses` entry with room. Omitted, the workflow uses `defaults.usageGuard` from settings (off unless you set one); `null` turns the guard off even when settings has a default. A child workflow uses its own value, or the settings default when it sets none; it never inherits its parent's. Stale or missing quota data, or disabled usageTracking.enabled, never pauses.",
  "steps[].parallel[].workflow.usageGuard.fallbackHarnesses": "Harnesses to move a step to instead of pausing, tried in order. A fallback is used only when it is not the step's own harness, is ready, has no fresh quota window at or above the threshold (missing or stale quota counts as room), and offers a model of the same family as the step's model, such as Copilot's `claude-opus-5.5` for Claude Code's `opus`. The first model of that family in the fallback's model list is used. A step with no model, or a model with no known family, never falls back, and a step that would resume a session never falls back. The move applies to that dispatch and its retries only; the workflow is not edited, and the step's run record shows the harness and model that ran. In a parallel group each member falls back on its own, and the group pauses if any member over the threshold can't. When no fallback qualifies, the run pauses.",
  "steps[].parallel[].workflow.usageGuard.pauseAtPercentUsed": "Pause when a fresh quota window is at or above this percentage used.",
  "steps[].parallel[].workflow.usageGuard.resumeAtReset": "The host that owns the run resumes it about a minute after the window resets.",
  "steps[].parallel[].workflow.vars": "Default values for `{{varName}}` substitutions. Not substituted: Variables are not recursively expanded.",
  "steps[].parallel[].workflow.workflow": "A workflow file path (not variable-substituted), or an authored inline workflow definition. Inline workflows may contain their own steps, parallel groups, final step and nested workflows.",
  "steps[].parallel[].workflow.worktree": "Run the workflow in the working checkout or in a Git worktree. When omitted, the `defaults.worktree` setting applies.",
  "steps[].parallel[].workflow.worktree.base": "Optional Git ref resolved to a commit when the worktree is created.",
  "steps[].parallel[].workflow.worktree.branch": "Local Git branch name for the named worktree.",
  "steps[].parallel[].workflow.worktree.directory": "Optional long-lived directory for this named worktree, so one directory can hold different branches over time. Use an absolute path, a ~-prefixed path, or a bare name with no slash or backslash; relative paths containing separators are rejected. A bare name reuses the registered linked worktree whose directory has that exact name (or the directory ctrlyoke derived for a branch of that name); otherwise ctrlyoke creates the directory as `<worktree root>/<name>`, with no hash suffix, or as `<worktrees.root>/<repository>-<hash>/<name>` when the shared `worktrees.root` setting is set. When `branch` differs from the branch the directory holds, ctrlyoke switches it only when it is clean and never switches it back. Omit to derive the directory from the branch.",
  "steps[].parallel[].workflow.worktree.keep": "Keeps the managed worktree directory after the run instead of removing it. Without it, appending a follow-up prompt recreates the directory from the branch; ignored files such as node_modules are gone and the setup command runs again, so a long setup pays that cost on every append. Removing the directory also ends filesystem undo for that run. Not substituted: This structural field or identity value stays as authored.",
  "steps[].parallel[].workflow.worktree.merge": "Merge the managed branch into the captured source checkout after the run. Not substituted: This structural field or identity value stays as authored.",
  "steps[].parallel[].workflow.worktree.mode": "Always `managed`: a fresh worktree and branch for each run.",
  "steps[].parallel[].workflow.worktree.setup": "Optional setup command run after a new managed worktree is created. Setup is outside the step-scoped errorBehavior policy: it runs before any step is in flight, so a non-succeeded setup blocks the worktree and the next Run re-runs it; a succeeded outcome is skipped.",
  "steps[].parallel[].workflow.worktreePresets": "Named worktree presets that MCP agents may attach to an appended step by name (`worktree: { use: \"<name>\" }`), queuing it as a lane: a single-step sub-workflow that runs in its own managed worktree. Only the managed object form is accepted, so every use creates a fresh branch. Agents can choose a preset but can never supply or override its fields, including `setup`. The preset is copied into the lane when it is queued, so later edits do not change lanes already queued. Without this property, agents cannot queue steps in their own worktree. Not substituted: Preset definitions are author-only contracts; a preset's base and setup are substituted by the lane once copied into its worktree.",
  "steps[].parallel[].workflow.worktreePresets.*": "Managed creates a throw-away worktree and branch per run and removes the directory when the workflow completes, leaving the branch for review; pick it for isolated runs you will not follow up on.",
  "steps[].parallel[].workflow.worktreePresets.*.base": "Optional Git ref resolved to a commit when the worktree is created.",
  "steps[].parallel[].workflow.worktreePresets.*.keep": "Keeps the managed worktree directory after the run instead of removing it. Without it, appending a follow-up prompt recreates the directory from the branch; ignored files such as node_modules are gone and the setup command runs again, so a long setup pays that cost on every append. Removing the directory also ends filesystem undo for that run. Not substituted: This structural field or identity value stays as authored.",
  "steps[].parallel[].workflow.worktreePresets.*.merge": "Merge the managed branch into the captured source checkout after the run. Not substituted: This structural field or identity value stays as authored.",
  "steps[].parallel[].workflow.worktreePresets.*.mode": "Always `managed`: a fresh worktree and branch for each run.",
  "steps[].parallel[].workflow.worktreePresets.*.setup": "Optional setup command run after a new managed worktree is created. Setup is outside the step-scoped errorBehavior policy: it runs before any step is in flight, so a non-succeeded setup blocks the worktree and the next Run re-runs it; a succeeded outcome is skipped.",
  "steps[].preCondition": "Script gate that runs before the prompt. Determines whether to run the prompt, skip it, or stop the workflow. When set at workflow level, all prompts inherit it unless overridden. On a step, null (None in the step properties) disables an inherited pre-condition.",
  "steps[].preCondition.compareSource": "Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].preCondition.env": "Environment map consumed by the script process. Secret references are allowed only as ${secret:NAME} values.",
  "steps[].preCondition.expected": "Value the compare source is compared against. Omit it to pass when the script exits 0 — there is no boolean form, and 'true'/'false' are not accepted as exit-code values. Omitting it while `compareSource` or `operator` states a comparison is allowed but ignores that comparison and still falls back to exit code 0; the dashboard flags this as a warning rather than refusing the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].preCondition.ignoreCase": "Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].preCondition.maxRetries": "Maximum number of retry attempts. `-1` means unlimited. 0 means no retries by default, or 1-100 for a specific limit. When onPass or onFail is 'retry' and this field is omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].preCondition.mcpLiteralEnvKeys": "Internal provenance for MCP supplied literal env values.",
  "steps[].preCondition.onFail": "What to do when the pre-condition check fails. 'continue': run the prompt anyway (pre-condition is advisory). 'skipPrompt': skip this prompt and advance the queue (default). 'stopWorkflow': halt execution. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].preCondition.onPass": "What to do when the pre-condition check passes (script exits 0 / returns matches). 'continue': run the prompt (default). 'skipPrompt': skip this prompt and advance the queue. 'stopWorkflow': halt execution. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].preCondition.operator": "How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].preCondition.params": "Values for the preset's declared environment parameters.",
  "steps[].preCondition.passRetryPrompt": "Template for the prompt sent after the end condition passes and onPass is 'retry'. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource); both prefixes are substituted on a pass retry. If omitted, the step's own prompt is re-sent.",
  "steps[].preCondition.retryPrompt": "Template for retry prompt. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource). $preCondition:* works in the step and retry prompts; $endCondition:* is only available in the retry prompt.",
  "steps[].preCondition.returns": "Removed — renamed to `expected`, and 'true'/'false' are no longer mapped onto exit codes. Omit it entirely to pass on exit code 0.",
  "steps[].preCondition.script": "Shell command or path to script. Relative paths are checked in this order: execution directory, workspace root, `.ctrlyoke/`, then `~/.ctrlyoke/scripts/`.",
  "steps[].preCondition.shell": "Pin the shell that runs this script's inline text. Used only when `script` is inline text rather than a path to a script file with a known extension. Free-form executable name or path, e.g. \"pwsh\", \"bash\", \"cmd\". Overrides the `terminal.shellExecutable` setting for this one script; falls back to it, then platform auto-detect, when omitted. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].preCondition.timeoutSec": "Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].preCondition.use": "Name of the workflow condition preset.",
  "steps[].priorContext": "Controls injection of prior prompt outputs into this prompt's text before sending to the AI. 'all' injects all prior queue prompt outputs; 'previous' injects the immediately preceding queue prompt output; 'none' disables injection; 'finalStepAll' injects all previous final-step pass outputs; 'finalStepPrevious' injects the immediately preceding final-step pass output; { previous: N } injects the last N queue outputs before this prompt; an array of integers ([1, 3]) injects specific prompts by 1-based index; or { workflow, run? } imports resolved output from a completed run of another workflow in this workspace. 'workflow' accepts the workflow's name, workflow key, or key without its timestamp suffix; 'run' is an optional run number or stable run reference. When 'run' is omitted, the workflow's latest completed run is used. Addresses never contain local paths. When omitted, no context is injected. Note: combining with resumeSession:true may duplicate context (accepted limitation). Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].priorContext.parent": "Which of the parent workflow's outputs to include, chosen like a same-run priorContext: a keyword, step numbers in the parent's own numbering, or { previous: N }. It does not take another run or a nested { parent }.",
  "steps[].priorContext.parent.previous": "How many of the most recent earlier outputs to include",
  "steps[].priorContext.parent[]": "1-based prompt number",
  "steps[].priorContext.previous": "How many of the most recent earlier outputs to include",
  "steps[].priorContext.run": "Which run of the workflow to import: its number, or its run reference. Omit it to use the workflow's latest completed run, which moves on as new runs complete. A run named here cannot be deleted while a workflow references it. A string placeholder resolves at dispatch and must become an integer or stable run reference.",
  "steps[].priorContext.workflow": "The workflow to import from, in this workspace: its workflow key (Copy Workflow Key in the workflow list's context menu), its name, or its key without the timestamp suffix. Names are matched case-insensitively, and a name shared by several workflows is an error at execution, so use the key to be exact.",
  "steps[].priorContextDetail": "How much prior output to include. 'full' includes the complete bounded transcript; 'summary' includes the authored prompt head, changed files, and text tail. Resolves prompt → workflow. Inline :summary references ($previous:summary, $step:summary:1,3) select summary for that reference. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].priorContext[]": "1-based prompt number",
  "steps[].prompt": "The prompt text to send to the AI. Can be either: (1) Final-form prompt text with context references expanded inline before sending — use @path/to/file or @path/to/dir/ for files/directories, and #selection:path:line-line or #sym.<kind>:path:symbol:line-line for file excerpts and symbols. ctrlyoke inserts the kinded #sym.<kind>: form; hand-authored #sym:path:symbol:line-line remains valid and generic. OR (2) A file path to a .prompt.md, .md, or .txt file containing the prompt. File paths are resolved relative to the prompt file's directory, then workspace root, then .ctrlyoke directory. Absolute paths are also supported.",
  "steps[].resumeSession": "Whether this step continues an earlier step's conversation instead of starting a new session. When omitted, a step inherits the workflow's value and a workflow inherits the `defaults.resumeSession` setting (default: true). Without a sessionId, a resuming step continues the most recent earlier step on the same harness, skipping steps that ran on other harnesses; the first step always starts a new session. Set false where each step must start fresh, such as orchestrated loops whose steps are self-contained. Retries continue in the same session by default; set endCondition.resumeSessionOnRetry=false to start a fresh session for each retry. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].returns": "Removed — renamed to `expected`, and 'true'/'false' are no longer mapped onto exit codes. Omit it entirely to pass on exit code 0.",
  "steps[].sandbox": "Terminal-command containment, separate from tool approval. `true` turns the harness's sandbox on: terminal commands may write only what `sandboxMode` allows. `false` (the shipped `defaults.sandbox`) turns the harness's sandbox off, overriding a sandbox you enabled in the harness's own settings: Codex gets `-s danger-full-access`, Claude Code `sandbox.enabled: false`, Copilot CLI `--no-sandbox` and Qwen Code `--sandbox=false` with `QWEN_SANDBOX=false`; Antigravity CLI and OpenCode have nothing to turn off. An organization or managed policy that forces a sandbox still wins. `null` (None) passes no sandbox flags, so the harness's own settings apply; with `toolPermissions` mode `none` it hands both axes to the harness. When absent, inherits the workflow, then `defaults.sandbox`. Network access, harness file tools and MCP servers follow each harness's own sandbox policy. Only Codex CLI and Claude Code support `true`: on Copilot CLI, Antigravity CLI, Qwen Code and OpenCode a `true` written in the workflow or step fails the step at launch, while one inherited from `defaults.sandbox` is skipped with a warning and the harness's own settings apply. Not substituted: Permission posture must match the reviewed value.",
  "steps[].sandboxMode": "How strict `sandbox: true` is. `workspace-write` (the default) lets terminal commands write the workspace roots, approved external roots, temp directories and the harness's own caches. `read-only` lets them write none of the workspace: Codex runs `-s read-only` (which also covers its file edits), and Claude Code denies Bash writes to the workspace roots, while its built-in Write and Edit tools still follow tool permissions. Has no effect unless `sandbox` resolves to `true`. Resolves step → workflow → the `defaults.sandboxMode` setting. Not substituted: Permission posture must match the reviewed value.",
  "steps[].script": "Shell command or path to script. Relative paths are checked in this order: execution directory, workspace root, `.ctrlyoke/`, then `~/.ctrlyoke/scripts/`.",
  "steps[].secrets": "Secret environment-variable names granted to this prompt or workflow. Prompt-level secrets replace workflow-level secrets (no merging). Use null to explicitly disable an inherited grant array; inline !NAME references in prompt text remain authoritative grants. Not substituted: Secret grant approval is keyed to authored grant names.",
  "steps[].sessionId": "Session ID for resuming CLI conversations. Can be: a string (exact CLI session ID to resume), a number (prompt reference: 1 = use session from first prompt), or the special value \"finalStep\" (resume the session established by the most recent final step execution — works on any prompt, not just the final step itself; on first pass when no final step session exists yet, a new session starts). When omitted and resumeSession=true, automatically resumes previous prompt's session. Working file runtime metadata stores the actual session ID used during execution. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].shell": "Pin the shell that runs this script's inline text. Used only when `script` is inline text rather than a path to a script file with a known extension. Free-form executable name or path, e.g. \"pwsh\", \"bash\", \"cmd\". Overrides the `terminal.shellExecutable` setting for this one script; falls back to it, then platform auto-detect, when omitted. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].skills": "Portable ctrlyoke prompt attachments. For skills found inside a trusted root, ctrlyoke adds the skill name, path, and description to the prompt so the harness can read the SKILL.md file when it uses the skill; skill files outside trusted roots are read and embedded. This makes workflow skills available on every harness. The Agents & Skills settings page separately manages optional harness-native discovery directories whose behavior varies by harness; native discovery does not determine workflow skills support. Prompt-level skills replace workflow-level skills (no merging). On a step, null (None in the step properties) disables inherited workflow skills; skills declared by the selected agent still attach. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].timeoutSec": "Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].toolPermissions": "Tool permission overrides for this prompt/workflow. Resolves prompt → workflow → the `defaults.toolPermissions` setting. Set mode to 'none' to pass no permission flags and rely entirely on the harness's own local configuration; null behaves the same as mode 'none'. Not substituted: Permission posture must match the reviewed value.",
  "steps[].toolPermissions.allowedTools": "Tool patterns to allow (used in custom mode). Supported by Copilot CLI, Claude CLI, Qwen Code, OpenCode, and Antigravity. Qwen uses inline granular support. OpenCode delivers permissions through OPENCODE_CONFIG_CONTENT and writes no workspace opencode.json. Antigravity cannot translate web search or subagent tools, or allow a command chain piecemeal. Codex has no allow list, so Allowed Tools are NOT ENFORCED there; its sandbox and approval modes decide what runs.",
  "steps[].toolPermissions.deniedTools": "Tool patterns to deny (takes precedence over allow list). Supported by Copilot CLI, Claude CLI, Qwen Code, OpenCode, and Antigravity. Qwen uses inline granular support. OpenCode delivers permissions through OPENCODE_CONFIG_CONTENT and writes no workspace opencode.json. Antigravity cannot translate web search, subagent, or list/search denials. Codex enforces only `mcp__<server>__<tool>` entries for MCP servers the workflow attaches, passed as that server's `disabled_tools`; it does NOT ENFORCE shell or other tool patterns.",
  "steps[].toolPermissions.headlessApprovalTimeoutSec": "Maximum time in seconds to wait for a dashboard response to a headless approval request. Qwen Code may impose a lower limit on older versions.",
  "steps[].toolPermissions.headlessApprovals": "How a headless step handles a tool approval request. `deny` answers immediately; `ask` publishes a request to connected dashboards and denies if no dashboard can answer. Applies to Claude Code `custom` requests and `auto` judge escalations, Qwen Code approval requests, Codex CLI 0.146.0+ command, file-change and permission requests, Copilot CLI 1.0.112+ ACP requests in `custom` mode, and OpenCode 2.3.0+ plugin requests when using its private standalone server. OpenCode 1 and OpenCode 2 versions before 2.3.0 continue to reject headless approval requests; an explicit `--server` also disables the per-process control channel. Copilot `auto` stays on its assisted-approval path and does not use this ACP channel. No allow-always option is offered.",
  "steps[].toolPermissions.mode": "Permission mode. 'dangerouslyAllowAll' bypasses all restrictions. 'allowAll' auto-grants all but respects the deny list. 'auto' lets the harness's own safety judge approve or block each request; the deny list always blocks, while the allow list pre-approves tools without limiting what runs. Unsupported harnesses run with custom tool permissions and report a warning. Codex auto review can approve sandbox escalations. 'custom' uses allowedTools + deniedTools. 'none' passes no permission flags at all — it does not deny tools; the harness applies whatever permissions are configured in its own local settings (e.g. ~/.claude/settings.json, Copilot CLI config). Not substituted: This structural field or identity value stays as authored.",
  "steps[].type": "Optional step type discriminator. When omitted, the step is treated as an AI prompt (backwards compatible). Not substituted: This structural field or identity value stays as authored.",
  "steps[].workflow": "A workflow file path (not variable-substituted), or an authored inline workflow definition. Inline workflows may contain their own steps, parallel groups, final step and nested workflows.",
  "steps[].workflow._runtime": "Per-prompt runtime execution metadata (optional, added automatically during execution). Not substituted: This structural field or identity value stays as authored.",
  "steps[].workflow._runtime.additionalArgs": "Additional CLI flags appended to ctrlyoke's standard argument set. ctrlyoke continues to manage model, permissions, workspace dirs, and session flags normally. Tokens are injected before the tool permission args. Applies to all harnesses (copilot-cli, claude-cli, codex-cli, opencode-cli, qwen-cli, antigravity-cli). Flags are harness-specific, so workflow-level additionalArgs apply only to steps that run on the workflow's harness; a step on another harness that omits additionalArgs uses that harness's defaults.additionalArgs setting. On a step, null (None in the step properties) disables additional args even if the workflow or settings define some. Example: \"--effort high --max-turns 10\"",
  "steps[].workflow._runtime.agent": "Portable ctrlyoke prompt attachment. Specify ONLY the agent name without file extensions (e.g., 'ctrlyoke-workflow-composer' for file 'ctrlyoke-workflow-composer.agent.md'). ctrlyoke attaches the agent's content to the prompt wrapped in <agentInstructions> tags, so it works the same on every harness. Native harness agent discovery is managed separately in the Agents & Skills settings page and does not determine workflow agent support. On a step, null (None in the step properties) disables the agent inherited from the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].workflow._runtime.childRunRef": "Run reference of the child run, used to locate its output and history.",
  "steps[].workflow._runtime.childWorkflowKey": "Lineage key of the child run.",
  "steps[].workflow._runtime.completedAt": "Timestamp when this prompt completed execution (set for all terminal states, not just successful completion)",
  "steps[].workflow._runtime.contextWindowSize": "Context window size in tokens, captured from the last completed output",
  "steps[].workflow._runtime.contextWindowUsed": "Context window tokens in use, captured from the last completed output",
  "steps[].workflow._runtime.elapsed": "Completed prompt duration in seconds",
  "steps[].workflow._runtime.endCondition": "End condition validation to run after this prompt completes. On a step, null (None in the step properties) disables the inherited workflow end condition, even if the workflow defines one. Omitting this field inherits the workflow-level end condition (if any).",
  "steps[].workflow._runtime.endCondition.compareSource": "Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].workflow._runtime.endCondition.env": "Environment map consumed by the script process. Secret references are allowed only as ${secret:NAME} values.",
  "steps[].workflow._runtime.endCondition.expected": "Value the compare source is compared against. Omit it to pass when the script exits 0 — there is no boolean form, and 'true'/'false' are not accepted as exit-code values. Omitting it while `compareSource` or `operator` states a comparison is allowed but ignores that comparison and still falls back to exit code 0; the dashboard flags this as a warning rather than refusing the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].workflow._runtime.endCondition.ignoreCase": "Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].workflow._runtime.endCondition.maxRetries": "Maximum number of retry attempts. `-1` means unlimited. 0 means no retries by default, or 1-100 for a specific limit. When onPass or onFail is 'retry' and this field is omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].workflow._runtime.endCondition.mcpLiteralEnvKeys": "Internal provenance for MCP supplied literal env values.",
  "steps[].workflow._runtime.endCondition.onFail": "What to do when end condition fails. 'retry': re-run the AI prompt (up to maxRetries times); if retryPrompt is omitted, a fallback prompt includes the expected and actual values and script output. When maxRetries is omitted, one retry is allowed. 'continue': advance to the next step even if validation fails. 'stopWorkflow': halt execution at the first failure, even when retryPrompt is set. When onFail is omitted, a retryPrompt with a non-zero maxRetries (on the condition or in defaults.endCondition.maxRetries) retries before stopping; without one the workflow stops. An explicit onFail always wins over retryPrompt. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].workflow._runtime.endCondition.onPass": "What to do when the end condition passes. 'continue': advance to the next step (default). 'retry': re-run the step's prompt while the condition keeps passing, up to maxRetries; exhausting the retries advances to the next step. A failure during the loop is handled by onFail. 'stopWorkflow': halt execution immediately. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].workflow._runtime.endCondition.operator": "How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].workflow._runtime.endCondition.params": "Values for the preset's declared environment parameters.",
  "steps[].workflow._runtime.endCondition.passRetryPrompt": "Template for the prompt sent after the end condition passes and onPass is 'retry'. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource); both prefixes are substituted on a pass retry. If omitted, the step's own prompt is re-sent.",
  "steps[].workflow._runtime.endCondition.resumeSessionOnRetry": "Whether retries continue in the same session. Default: true (retries resume the existing session for context continuity). Set to false to start a fresh session for each retry.",
  "steps[].workflow._runtime.endCondition.retryPrompt": "Template for retry prompt. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource). $preCondition:* works in the step and retry prompts; $endCondition:* is only available in the retry prompt.",
  "steps[].workflow._runtime.endCondition.returns": "Removed — renamed to `expected`, and 'true'/'false' are no longer mapped onto exit codes. Omit it entirely to pass on exit code 0.",
  "steps[].workflow._runtime.endCondition.script": "Shell command or path to script. Relative paths are checked in this order: execution directory, workspace root, `.ctrlyoke/`, then `~/.ctrlyoke/scripts/`.",
  "steps[].workflow._runtime.endCondition.shell": "Pin the shell that runs this script's inline text. Used only when `script` is inline text rather than a path to a script file with a known extension. Free-form executable name or path, e.g. \"pwsh\", \"bash\", \"cmd\". Overrides the `terminal.shellExecutable` setting for this one script; falls back to it, then platform auto-detect, when omitted. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].workflow._runtime.endCondition.timeoutSec": "Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].workflow._runtime.endCondition.use": "Name of the workflow condition preset.",
  "steps[].workflow._runtime.errorBehavior": "Internal-error policy for every step phase: pre-conditions, prompts/harnesses, end-conditions, and script steps. Resolves prompt → workflow → the `defaults.errorBehavior` setting. Worktree setup is outside this policy: setup runs before any step is in flight, so a non-succeeded setup blocks the worktree and the next Run is the recovery gesture. Use null to explicitly disable an inherited policy.",
  "steps[].workflow._runtime.errorBehavior.maxRetries": "Maximum retry attempts when onError is retry or retryPhase. When omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].workflow._runtime.errorBehavior.onError": "What to do when a step phase cannot run or otherwise encounters an internal error. 'stopWorkflow': fail the step and stop the workflow (default). 'retry': re-run the whole step from its pre-condition, starting a fresh harness session; a harness error while sending an end-condition retry prompt also restarts the whole step. 'retryPhase': re-run only the phase that errored — an errored end-condition re-runs just its script against the existing response without another AI call, and a failed prompt is re-sent in a fresh harness session without re-running the pre-condition; if an end-condition retry prompt send fails, that retry prompt is resent in the existing session when available, otherwise a fresh session. For pre-conditions and script steps, retryPhase behaves like retry. 'continue': proceed as if the phase had not errored and record a warning. Each phase keeps its own retry count. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].workflow._runtime.errorBehavior.retryDelaySec": "Delay before retrying, in seconds. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].workflow._runtime.executionMode": "Where this step runs. 'interactive' uses a live PTY/TUI; 'headless' runs in the background with output in the Output panel. Pre/end-condition scripts always run headless. Omitting this field inherits the workflow/global default. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].workflow._runtime.failureKind": "Structured classification of the last failure for this step.",
  "steps[].workflow._runtime.failureMessage": "Human-readable message describing the last harness/session failure.",
  "steps[].workflow._runtime.harness": "Harness to use for this prompt. Determines which AI CLI executes the prompt. Optional - defaults to the `defaults.harness` setting.",
  "steps[].workflow._runtime.hooks": "User-defined hooks run alongside ctrlyoke's completion-detection hooks. Supported events vary by harness; unsupported events are silently skipped.",
  "steps[].workflow._runtime.hooks[].command": "Command to execute. Resolved relative to workspace root if not absolute.",
  "steps[].workflow._runtime.hooks[].env": "Each hook receives only its own env values, merged over the harness environment when it runs. These values are not added to the harness process environment, but are written to a per-step temp file readable by the local user, so they are not hidden from a model with shell access. Secret references are allowed only as ${secret:NAME} values.",
  "steps[].workflow._runtime.hooks[].event": "Logical hook event. Unsupported events for the active harness are silently skipped. 'stop' maps to Stop (Claude/Qwen/Antigravity), Stop (Codex), agentStop (Copilot). 'notification' maps to Notification (Claude/Qwen), notification (Copilot), and is n/a for Codex/Antigravity/OpenCode.",
  "steps[].workflow._runtime.hooks[].timeoutSec": "Maximum time a user hook may run, in seconds. Applied by Copilot, Claude Code, Codex, Qwen Code, Antigravity, and OpenCode; harnesses that do not support per-hook timeouts use their own limit.",
  "steps[].workflow._runtime.mcpServers": "MCP servers to attach to the harness for this prompt/workflow. Registry IDs resolve against ctrlyoke's managed MCP registry. Include \"ctrlyoke\" to let the harness append steps through ctrlyoke's MCP server (a dynamic workflow). Use /mcp:<server-id> in the prompt to force-attach a managed server; an inline reference wins over null, which otherwise explicitly disables inherited servers. Not substituted: Entries launch programs and carry authored secret grants.",
  "steps[].workflow._runtime.mcpServers[]": "A well-known MCP server ID, a user-defined server configuration, or the built-in `ctrlyoke` server with optional deniedTools. For the built-in server, deniedTools lists bare tool names to disable (for example, [\"append_step\"]).",
  "steps[].workflow._runtime.mcpServers[].args": "Arguments to pass to the command (stdio servers only)",
  "steps[].workflow._runtime.mcpServers[].autoApprove": "Tools to auto-approve from this MCP server: true = all tools, string[] = tool names. For Copilot CLI, server IDs must not match built-in permission kinds or contain whitespace, parentheses, or commas, and tool names must not contain parentheses or commas.",
  "steps[].workflow._runtime.mcpServers[].command": "Command to run the MCP server process (stdio servers, e.g. \"npx\" or \"node\")",
  "steps[].workflow._runtime.mcpServers[].deniedTools": "Tool names from this server to deny at execution time. Use bare tool names without the mcp__<serverid>__ prefix (e.g. [\"append_step\"]). Translated to mcp__<id>__<tool> deny patterns and merged into the harness permission args. Supported on harnesses that accept tool deny patterns.",
  "steps[].workflow._runtime.mcpServers[].description": "Human-readable description shown in MCP Manager. ctrlyoke-only metadata — deliberately omitted by every harness export path so it never leaks an unrecognized key into an external tool's native config file.",
  "steps[].workflow._runtime.mcpServers[].env": "Environment variables for the server process (stdio servers only)",
  "steps[].workflow._runtime.mcpServers[].headers": "HTTP headers to send with every request (remote servers only, e.g. { \"Authorization\": \"Bearer token\" }). Secret references are allowed as ${secret:NAME} values.",
  "steps[].workflow._runtime.mcpServers[].id": "Unique server identifier",
  "steps[].workflow._runtime.mcpServers[].transport": "Transport protocol for remote servers. Defaults to \"streamable-http\".",
  "steps[].workflow._runtime.mcpServers[].url": "Remote endpoint URL for streamable-http or SSE servers (e.g. \"https://mcp.example.com\")",
  "steps[].workflow._runtime.model": "AI model to use for this prompt. Model IDs are harness-specific, so a workflow-level model applies only to steps that run on the workflow's harness; a step on another harness that omits model uses that harness's defaults.models setting. Some harnesses replace a model they don't support with their default and log a warning, while others pass it through and the harness CLI may reject it. 'none' (None (harness default) in the dashboard) passes no model flag, so the harness CLI uses its own configured default model; it is also the out-of-the-box defaults.models value for every harness. Use it as well when you pass the model yourself in additionalArgs (e.g. a custom Bedrock model string). Optional - defaults to the harness's defaults.models setting.",
  "steps[].workflow._runtime.preCondition": "Script gate that runs before the prompt. Determines whether to run the prompt, skip it, or stop the workflow. When set at workflow level, all prompts inherit it unless overridden. On a step, null (None in the step properties) disables an inherited pre-condition.",
  "steps[].workflow._runtime.preCondition.compareSource": "Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].workflow._runtime.preCondition.env": "Environment map consumed by the script process. Secret references are allowed only as ${secret:NAME} values.",
  "steps[].workflow._runtime.preCondition.expected": "Value the compare source is compared against. Omit it to pass when the script exits 0 — there is no boolean form, and 'true'/'false' are not accepted as exit-code values. Omitting it while `compareSource` or `operator` states a comparison is allowed but ignores that comparison and still falls back to exit code 0; the dashboard flags this as a warning rather than refusing the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].workflow._runtime.preCondition.ignoreCase": "Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].workflow._runtime.preCondition.maxRetries": "Maximum number of retry attempts. `-1` means unlimited. 0 means no retries by default, or 1-100 for a specific limit. When onPass or onFail is 'retry' and this field is omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].workflow._runtime.preCondition.mcpLiteralEnvKeys": "Internal provenance for MCP supplied literal env values.",
  "steps[].workflow._runtime.preCondition.onFail": "What to do when the pre-condition check fails. 'continue': run the prompt anyway (pre-condition is advisory). 'skipPrompt': skip this prompt and advance the queue (default). 'stopWorkflow': halt execution. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].workflow._runtime.preCondition.onPass": "What to do when the pre-condition check passes (script exits 0 / returns matches). 'continue': run the prompt (default). 'skipPrompt': skip this prompt and advance the queue. 'stopWorkflow': halt execution. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].workflow._runtime.preCondition.operator": "How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].workflow._runtime.preCondition.params": "Values for the preset's declared environment parameters.",
  "steps[].workflow._runtime.preCondition.passRetryPrompt": "Template for the prompt sent after the end condition passes and onPass is 'retry'. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource); both prefixes are substituted on a pass retry. If omitted, the step's own prompt is re-sent.",
  "steps[].workflow._runtime.preCondition.retryPrompt": "Template for retry prompt. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource). $preCondition:* works in the step and retry prompts; $endCondition:* is only available in the retry prompt.",
  "steps[].workflow._runtime.preCondition.returns": "Removed — renamed to `expected`, and 'true'/'false' are no longer mapped onto exit codes. Omit it entirely to pass on exit code 0.",
  "steps[].workflow._runtime.preCondition.script": "Shell command or path to script. Relative paths are checked in this order: execution directory, workspace root, `.ctrlyoke/`, then `~/.ctrlyoke/scripts/`.",
  "steps[].workflow._runtime.preCondition.shell": "Pin the shell that runs this script's inline text. Used only when `script` is inline text rather than a path to a script file with a known extension. Free-form executable name or path, e.g. \"pwsh\", \"bash\", \"cmd\". Overrides the `terminal.shellExecutable` setting for this one script; falls back to it, then platform auto-detect, when omitted. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].workflow._runtime.preCondition.timeoutSec": "Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].workflow._runtime.preCondition.use": "Name of the workflow condition preset.",
  "steps[].workflow._runtime.priorContext": "Controls injection of prior prompt outputs into this prompt's text before sending to the AI. 'all' injects all prior queue prompt outputs; 'previous' injects the immediately preceding queue prompt output; 'none' disables injection; 'finalStepAll' injects all previous final-step pass outputs; 'finalStepPrevious' injects the immediately preceding final-step pass output; { previous: N } injects the last N queue outputs before this prompt; an array of integers ([1, 3]) injects specific prompts by 1-based index; or { workflow, run? } imports resolved output from a completed run of another workflow in this workspace. 'workflow' accepts the workflow's name, workflow key, or key without its timestamp suffix; 'run' is an optional run number or stable run reference. When 'run' is omitted, the workflow's latest completed run is used. Addresses never contain local paths. When omitted, no context is injected. Note: combining with resumeSession:true may duplicate context (accepted limitation). Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].workflow._runtime.priorContext.parent": "Which of the parent workflow's outputs to include, chosen like a same-run priorContext: a keyword, step numbers in the parent's own numbering, or { previous: N }. It does not take another run or a nested { parent }.",
  "steps[].workflow._runtime.priorContext.parent.previous": "How many of the most recent earlier outputs to include",
  "steps[].workflow._runtime.priorContext.parent[]": "1-based prompt number",
  "steps[].workflow._runtime.priorContext.previous": "How many of the most recent earlier outputs to include",
  "steps[].workflow._runtime.priorContext.run": "Which run of the workflow to import: its number, or its run reference. Omit it to use the workflow's latest completed run, which moves on as new runs complete. A run named here cannot be deleted while a workflow references it. A string placeholder resolves at dispatch and must become an integer or stable run reference.",
  "steps[].workflow._runtime.priorContext.workflow": "The workflow to import from, in this workspace: its workflow key (Copy Workflow Key in the workflow list's context menu), its name, or its key without the timestamp suffix. Names are matched case-insensitively, and a name shared by several workflows is an error at execution, so use the key to be exact.",
  "steps[].workflow._runtime.priorContextDetail": "How much prior output to include. 'full' includes the complete bounded transcript; 'summary' includes the authored prompt head, changed files, and text tail. Resolves prompt → workflow. Inline :summary references ($previous:summary, $step:summary:1,3) select summary for that reference. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].workflow._runtime.priorContext[]": "1-based prompt number",
  "steps[].workflow._runtime.resolvedWorkflowPath": "Absolute path the workflow reference resolved to when the child launched.",
  "steps[].workflow._runtime.resumeSession": "Whether this step continues an earlier step's conversation instead of starting a new session. When omitted, a step inherits the workflow's value and a workflow inherits the `defaults.resumeSession` setting (default: true). Without a sessionId, a resuming step continues the most recent earlier step on the same harness, skipping steps that ran on other harnesses; the first step always starts a new session. Set false where each step must start fresh, such as orchestrated loops whose steps are self-contained. Retries continue in the same session by default; set endCondition.resumeSessionOnRetry=false to start a fresh session for each retry. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].workflow._runtime.retryCount": "Number of retry attempts for this prompt",
  "steps[].workflow._runtime.rewoundFailure": "Set when a failed step was rewound to pending, so its earlier history stays owned by this queue position.",
  "steps[].workflow._runtime.sandbox": "Terminal-command containment, separate from tool approval. `true` turns the harness's sandbox on: terminal commands may write only what `sandboxMode` allows. `false` (the shipped `defaults.sandbox`) turns the harness's sandbox off, overriding a sandbox you enabled in the harness's own settings: Codex gets `-s danger-full-access`, Claude Code `sandbox.enabled: false`, Copilot CLI `--no-sandbox` and Qwen Code `--sandbox=false` with `QWEN_SANDBOX=false`; Antigravity CLI and OpenCode have nothing to turn off. An organization or managed policy that forces a sandbox still wins. `null` (None) passes no sandbox flags, so the harness's own settings apply; with `toolPermissions` mode `none` it hands both axes to the harness. When absent, inherits the workflow, then `defaults.sandbox`. Network access, harness file tools and MCP servers follow each harness's own sandbox policy. Only Codex CLI and Claude Code support `true`: on Copilot CLI, Antigravity CLI, Qwen Code and OpenCode a `true` written in the workflow or step fails the step at launch, while one inherited from `defaults.sandbox` is skipped with a warning and the harness's own settings apply. Not substituted: Permission posture must match the reviewed value.",
  "steps[].workflow._runtime.sandboxMode": "How strict `sandbox: true` is. `workspace-write` (the default) lets terminal commands write the workspace roots, approved external roots, temp directories and the harness's own caches. `read-only` lets them write none of the workspace: Codex runs `-s read-only` (which also covers its file edits), and Claude Code denies Bash writes to the workspace roots, while its built-in Write and Edit tools still follow tool permissions. Has no effect unless `sandbox` resolves to `true`. Resolves step → workflow → the `defaults.sandboxMode` setting. Not substituted: Permission posture must match the reviewed value.",
  "steps[].workflow._runtime.secrets": "Secret environment-variable names granted to this prompt or workflow. Prompt-level secrets replace workflow-level secrets (no merging). Use null to explicitly disable an inherited grant array; inline !NAME references in prompt text remain authoritative grants. Not substituted: Secret grant approval is keyed to authored grant names.",
  "steps[].workflow._runtime.sessionId": "Session ID for resuming CLI conversations. Can be: a string (exact CLI session ID to resume), a number (prompt reference: 1 = use session from first prompt), or the special value \"finalStep\" (resume the session established by the most recent final step execution — works on any prompt, not just the final step itself; on first pass when no final step session exists yet, a new session starts). When omitted and resumeSession=true, automatically resumes previous prompt's session. Working file runtime metadata stores the actual session ID used during execution. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].workflow._runtime.skills": "Portable ctrlyoke prompt attachments. For skills found inside a trusted root, ctrlyoke adds the skill name, path, and description to the prompt so the harness can read the SKILL.md file when it uses the skill; skill files outside trusted roots are read and embedded. This makes workflow skills available on every harness. The Agents & Skills settings page separately manages optional harness-native discovery directories whose behavior varies by harness; native discovery does not determine workflow skills support. Prompt-level skills replace workflow-level skills (no merging). On a step, null (None in the step properties) disables inherited workflow skills; skills declared by the selected agent still attach. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].workflow._runtime.startedAt": "Timestamp when the executor claimed this step for dispatch",
  "steps[].workflow._runtime.stepId": "Stable internal identity for this queue step within its run",
  "steps[].workflow._runtime.terminalFailure": "Whether a failed member remains terminal for its parallel group. False when a per-step continue policy resolved the failure.",
  "steps[].workflow._runtime.terminalStatus": "Terminal state of this prompt. Absent or 'completed' means successful completion. 'noTurnStarted' means the harness handled submitted input without beginning an AI turn. Used to restore the correct visual status after a working file reload.",
  "steps[].workflow._runtime.toolPermissions": "Tool permission overrides for this prompt/workflow. Resolves prompt → workflow → the `defaults.toolPermissions` setting. Set mode to 'none' to pass no permission flags and rely entirely on the harness's own local configuration; null behaves the same as mode 'none'. Not substituted: Permission posture must match the reviewed value.",
  "steps[].workflow._runtime.toolPermissions.allowedTools": "Tool patterns to allow (used in custom mode). Supported by Copilot CLI, Claude CLI, Qwen Code, OpenCode, and Antigravity. Qwen uses inline granular support. OpenCode delivers permissions through OPENCODE_CONFIG_CONTENT and writes no workspace opencode.json. Antigravity cannot translate web search or subagent tools, or allow a command chain piecemeal. Codex has no allow list, so Allowed Tools are NOT ENFORCED there; its sandbox and approval modes decide what runs.",
  "steps[].workflow._runtime.toolPermissions.deniedTools": "Tool patterns to deny (takes precedence over allow list). Supported by Copilot CLI, Claude CLI, Qwen Code, OpenCode, and Antigravity. Qwen uses inline granular support. OpenCode delivers permissions through OPENCODE_CONFIG_CONTENT and writes no workspace opencode.json. Antigravity cannot translate web search, subagent, or list/search denials. Codex enforces only `mcp__<server>__<tool>` entries for MCP servers the workflow attaches, passed as that server's `disabled_tools`; it does NOT ENFORCE shell or other tool patterns.",
  "steps[].workflow._runtime.toolPermissions.headlessApprovalTimeoutSec": "Maximum time in seconds to wait for a dashboard response to a headless approval request. Qwen Code may impose a lower limit on older versions.",
  "steps[].workflow._runtime.toolPermissions.headlessApprovals": "How a headless step handles a tool approval request. `deny` answers immediately; `ask` publishes a request to connected dashboards and denies if no dashboard can answer. Applies to Claude Code `custom` requests and `auto` judge escalations, Qwen Code approval requests, Codex CLI 0.146.0+ command, file-change and permission requests, Copilot CLI 1.0.112+ ACP requests in `custom` mode, and OpenCode 2.3.0+ plugin requests when using its private standalone server. OpenCode 1 and OpenCode 2 versions before 2.3.0 continue to reject headless approval requests; an explicit `--server` also disables the per-process control channel. Copilot `auto` stays on its assisted-approval path and does not use this ACP channel. No allow-always option is offered.",
  "steps[].workflow._runtime.toolPermissions.mode": "Permission mode. 'dangerouslyAllowAll' bypasses all restrictions. 'allowAll' auto-grants all but respects the deny list. 'auto' lets the harness's own safety judge approve or block each request; the deny list always blocks, while the allow list pre-approves tools without limiting what runs. Unsupported harnesses run with custom tool permissions and report a warning. Codex auto review can approve sandbox escalations. 'custom' uses allowedTools + deniedTools. 'none' passes no permission flags at all — it does not deny tools; the harness applies whatever permissions are configured in its own local settings (e.g. ~/.claude/settings.json, Copilot CLI config). Not substituted: This structural field or identity value stays as authored.",
  "steps[].workflow.additionalArgs": "Additional CLI flags appended to ctrlyoke's standard argument set. ctrlyoke continues to manage model, permissions, workspace dirs, and session flags normally. Tokens are injected before the tool permission args. Applies to all harnesses (copilot-cli, claude-cli, codex-cli, opencode-cli, qwen-cli, antigravity-cli). Flags are harness-specific, so workflow-level additionalArgs apply only to steps that run on the workflow's harness; a step on another harness that omits additionalArgs uses that harness's defaults.additionalArgs setting. On a step, null (None in the step properties) disables additional args even if the workflow or settings define some. Example: \"--effort high --max-turns 10\"",
  "steps[].workflow.agent": "Portable ctrlyoke prompt attachment. Specify ONLY the agent name without file extensions (e.g., 'ctrlyoke-workflow-composer' for file 'ctrlyoke-workflow-composer.agent.md'). ctrlyoke attaches the agent's content to the prompt wrapped in <agentInstructions> tags, so it works the same on every harness. Native harness agent discovery is managed separately in the Agents & Skills settings page and does not determine workflow agent support. On a step, null (None in the step properties) disables the agent inherited from the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].workflow.color": "Optional authored identity colour for this step. Not substituted: This structural field or identity value stays as authored.",
  "steps[].workflow.compareSource": "Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].workflow.conditions": "Named condition presets that MCP agents may attach to steps by name. Authors define every script; MCP agents can choose a preset but can never supply or override its scripts. Preset scripts that use declared params must quote each value (for example, `\"$BUG_FILE\"`) because values are passed through environment variables. A param name may not collide with a key in that preset's own `env`. Not substituted: Preset definitions and parameter names are author-only contracts.",
  "steps[].workflow.conditions.*": "Author-defined condition preset available to MCP steps.",
  "steps[].workflow.conditions.*.compareSource": "Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].workflow.conditions.*.env": "Environment map consumed by the script process. Secret references are allowed only as ${secret:NAME} values.",
  "steps[].workflow.conditions.*.expected": "Value the compare source is compared against. Omit it to pass when the script exits 0 — there is no boolean form, and 'true'/'false' are not accepted as exit-code values. Omitting it while `compareSource` or `operator` states a comparison is allowed but ignores that comparison and still falls back to exit code 0; the dashboard flags this as a warning rather than refusing the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].workflow.conditions.*.ignoreCase": "Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].workflow.conditions.*.maxRetries": "Maximum number of retry attempts. `-1` means unlimited. 0 means no retries by default, or 1-100 for a specific limit. When onPass or onFail is 'retry' and this field is omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch. Only allowed when usedAs is endCondition.",
  "steps[].workflow.conditions.*.onFail": "Action on failure: continue or stopWorkflow for any; retry is also allowed for endCondition, and skipPrompt for preCondition. Required for any because defaults differ by use; otherwise the condition kind supplies its default.",
  "steps[].workflow.conditions.*.onPass": "Action on pass: continue or stopWorkflow for any; retry is also allowed for endCondition, and skipPrompt for preCondition. Default: continue.",
  "steps[].workflow.conditions.*.operator": "How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].workflow.conditions.*.params": "Environment-variable names whose values MCP agents may supply when attaching this preset. Not substituted: Parameter names are an author-only contract with condition presets.",
  "steps[].workflow.conditions.*.passRetryPrompt": "Template for the prompt sent after the end condition passes and onPass is 'retry'. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource); both prefixes are substituted on a pass retry. If omitted, the step's own prompt is re-sent. Only allowed when usedAs is endCondition.",
  "steps[].workflow.conditions.*.resumeSessionOnRetry": "Whether retries continue in the same session. Default: true (retries resume the existing session for context continuity). Set to false to start a fresh session for each retry. Only allowed when usedAs is endCondition.",
  "steps[].workflow.conditions.*.retryPrompt": "Template for retry prompt. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource). $preCondition:* works in the step and retry prompts; $endCondition:* is only available in the retry prompt. Only allowed when usedAs is endCondition.",
  "steps[].workflow.conditions.*.returns": "Removed — renamed to `expected`, and 'true'/'false' are no longer mapped onto exit codes. Omit it entirely to pass on exit code 0.",
  "steps[].workflow.conditions.*.script": "Shell command or path to script. Relative paths are checked in this order: execution directory, workspace root, `.ctrlyoke/`, then `~/.ctrlyoke/scripts/`.",
  "steps[].workflow.conditions.*.shell": "Pin the shell that runs this script's inline text. Used only when `script` is inline text rather than a path to a script file with a known extension. Free-form executable name or path, e.g. \"pwsh\", \"bash\", \"cmd\". Overrides the `terminal.shellExecutable` setting for this one script; falls back to it, then platform auto-detect, when omitted. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].workflow.conditions.*.timeoutSec": "Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].workflow.conditions.*.usedAs": "Where this preset may be used: endCondition, preCondition, or any (end condition, pre-condition, or script step).",
  "steps[].workflow.enabled": "Whether this step executes. A whole-value {{name}} placeholder is coerced to boolean and validated at run start.",
  "steps[].workflow.endCondition": "End condition validation to run after this prompt completes. On a step, null (None in the step properties) disables the inherited workflow end condition, even if the workflow defines one. Omitting this field inherits the workflow-level end condition (if any).",
  "steps[].workflow.endCondition.compareSource": "Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].workflow.endCondition.env": "Environment map consumed by the script process. Secret references are allowed only as ${secret:NAME} values.",
  "steps[].workflow.endCondition.expected": "Value the compare source is compared against. Omit it to pass when the script exits 0 — there is no boolean form, and 'true'/'false' are not accepted as exit-code values. Omitting it while `compareSource` or `operator` states a comparison is allowed but ignores that comparison and still falls back to exit code 0; the dashboard flags this as a warning rather than refusing the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].workflow.endCondition.ignoreCase": "Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].workflow.endCondition.maxRetries": "Maximum number of retry attempts. `-1` means unlimited. 0 means no retries by default, or 1-100 for a specific limit. When onPass or onFail is 'retry' and this field is omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].workflow.endCondition.mcpLiteralEnvKeys": "Internal provenance for MCP supplied literal env values.",
  "steps[].workflow.endCondition.onFail": "What to do when end condition fails. 'retry': re-run the AI prompt (up to maxRetries times); if retryPrompt is omitted, a fallback prompt includes the expected and actual values and script output. When maxRetries is omitted, one retry is allowed. 'continue': advance to the next step even if validation fails. 'stopWorkflow': halt execution at the first failure, even when retryPrompt is set. When onFail is omitted, a retryPrompt with a non-zero maxRetries (on the condition or in defaults.endCondition.maxRetries) retries before stopping; without one the workflow stops. An explicit onFail always wins over retryPrompt. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].workflow.endCondition.onPass": "What to do when the end condition passes. 'continue': advance to the next step (default). 'retry': re-run the step's prompt while the condition keeps passing, up to maxRetries; exhausting the retries advances to the next step. A failure during the loop is handled by onFail. 'stopWorkflow': halt execution immediately. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].workflow.endCondition.operator": "How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].workflow.endCondition.params": "Values for the preset's declared environment parameters.",
  "steps[].workflow.endCondition.passRetryPrompt": "Template for the prompt sent after the end condition passes and onPass is 'retry'. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource); both prefixes are substituted on a pass retry. If omitted, the step's own prompt is re-sent.",
  "steps[].workflow.endCondition.resumeSessionOnRetry": "Whether retries continue in the same session. Default: true (retries resume the existing session for context continuity). Set to false to start a fresh session for each retry.",
  "steps[].workflow.endCondition.retryPrompt": "Template for retry prompt. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource). $preCondition:* works in the step and retry prompts; $endCondition:* is only available in the retry prompt.",
  "steps[].workflow.endCondition.returns": "Removed — renamed to `expected`, and 'true'/'false' are no longer mapped onto exit codes. Omit it entirely to pass on exit code 0.",
  "steps[].workflow.endCondition.script": "Shell command or path to script. Relative paths are checked in this order: execution directory, workspace root, `.ctrlyoke/`, then `~/.ctrlyoke/scripts/`.",
  "steps[].workflow.endCondition.shell": "Pin the shell that runs this script's inline text. Used only when `script` is inline text rather than a path to a script file with a known extension. Free-form executable name or path, e.g. \"pwsh\", \"bash\", \"cmd\". Overrides the `terminal.shellExecutable` setting for this one script; falls back to it, then platform auto-detect, when omitted. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].workflow.endCondition.timeoutSec": "Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].workflow.endCondition.use": "Name of the workflow condition preset.",
  "steps[].workflow.env": "Environment map consumed by the script process. Secret references are allowed only as ${secret:NAME} values.",
  "steps[].workflow.errorBehavior": "Internal-error policy for every step phase: pre-conditions, prompts/harnesses, end-conditions, and script steps. Resolves prompt → workflow → the `defaults.errorBehavior` setting. Worktree setup is outside this policy: setup runs before any step is in flight, so a non-succeeded setup blocks the worktree and the next Run is the recovery gesture. Use null to explicitly disable an inherited policy.",
  "steps[].workflow.errorBehavior.maxRetries": "Maximum retry attempts when onError is retry or retryPhase. When omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].workflow.errorBehavior.onError": "What to do when a step phase cannot run or otherwise encounters an internal error. 'stopWorkflow': fail the step and stop the workflow (default). 'retry': re-run the whole step from its pre-condition, starting a fresh harness session; a harness error while sending an end-condition retry prompt also restarts the whole step. 'retryPhase': re-run only the phase that errored — an errored end-condition re-runs just its script against the existing response without another AI call, and a failed prompt is re-sent in a fresh harness session without re-running the pre-condition; if an end-condition retry prompt send fails, that retry prompt is resent in the existing session when available, otherwise a fresh session. For pre-conditions and script steps, retryPhase behaves like retry. 'continue': proceed as if the phase had not errored and record a warning. Each phase keeps its own retry count. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].workflow.errorBehavior.retryDelaySec": "Delay before retrying, in seconds. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].workflow.executionMode": "Where this step runs. 'interactive' uses a live PTY/TUI; 'headless' runs in the background with output in the Output panel. Pre/end-condition scripts always run headless. Omitting this field inherits the workflow/global default. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].workflow.expected": "Value the compare source is compared against. Omit it to pass when the script exits 0 — there is no boolean form, and 'true'/'false' are not accepted as exit-code values. Omitting it while `compareSource` or `operator` states a comparison is allowed but ignores that comparison and still falls back to exit code 0; the dashboard flags this as a warning rather than refusing the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].workflow.harness": "Harness to use for this prompt. Determines which AI CLI executes the prompt. Optional - defaults to the `defaults.harness` setting.",
  "steps[].workflow.hooks": "User-defined hooks run alongside ctrlyoke's completion-detection hooks. Supported events vary by harness; unsupported events are silently skipped.",
  "steps[].workflow.hooks[].command": "Command to execute. Resolved relative to workspace root if not absolute.",
  "steps[].workflow.hooks[].env": "Each hook receives only its own env values, merged over the harness environment when it runs. These values are not added to the harness process environment, but are written to a per-step temp file readable by the local user, so they are not hidden from a model with shell access. Secret references are allowed only as ${secret:NAME} values.",
  "steps[].workflow.hooks[].event": "Logical hook event. Unsupported events for the active harness are silently skipped. 'stop' maps to Stop (Claude/Qwen/Antigravity), Stop (Codex), agentStop (Copilot). 'notification' maps to Notification (Claude/Qwen), notification (Copilot), and is n/a for Codex/Antigravity/OpenCode.",
  "steps[].workflow.hooks[].timeoutSec": "Maximum time a user hook may run, in seconds. Applied by Copilot, Claude Code, Codex, Qwen Code, Antigravity, and OpenCode; harnesses that do not support per-hook timeouts use their own limit.",
  "steps[].workflow.ignoreCase": "Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].workflow.maxSteps": "Maximum number of entries in the run steps array. A whole-value {{name}} placeholder is coerced and validated at run start.",
  "steps[].workflow.mcpServers": "MCP servers to attach to the harness for this prompt/workflow. Registry IDs resolve against ctrlyoke's managed MCP registry. Include \"ctrlyoke\" to let the harness append steps through ctrlyoke's MCP server (a dynamic workflow). Use /mcp:<server-id> in the prompt to force-attach a managed server; an inline reference wins over null, which otherwise explicitly disables inherited servers. Not substituted: Entries launch programs and carry authored secret grants.",
  "steps[].workflow.mcpServers[]": "A well-known MCP server ID, a user-defined server configuration, or the built-in `ctrlyoke` server with optional deniedTools. For the built-in server, deniedTools lists bare tool names to disable (for example, [\"append_step\"]).",
  "steps[].workflow.mcpServers[].args": "Arguments to pass to the command (stdio servers only)",
  "steps[].workflow.mcpServers[].autoApprove": "Tools to auto-approve from this MCP server: true = all tools, string[] = tool names. For Copilot CLI, server IDs must not match built-in permission kinds or contain whitespace, parentheses, or commas, and tool names must not contain parentheses or commas.",
  "steps[].workflow.mcpServers[].command": "Command to run the MCP server process (stdio servers, e.g. \"npx\" or \"node\")",
  "steps[].workflow.mcpServers[].deniedTools": "Tool names from this server to deny at execution time. Use bare tool names without the mcp__<serverid>__ prefix (e.g. [\"append_step\"]). Translated to mcp__<id>__<tool> deny patterns and merged into the harness permission args. Supported on harnesses that accept tool deny patterns.",
  "steps[].workflow.mcpServers[].description": "Human-readable description shown in MCP Manager. ctrlyoke-only metadata — deliberately omitted by every harness export path so it never leaks an unrecognized key into an external tool's native config file.",
  "steps[].workflow.mcpServers[].env": "Environment variables for the server process (stdio servers only)",
  "steps[].workflow.mcpServers[].headers": "HTTP headers to send with every request (remote servers only, e.g. { \"Authorization\": \"Bearer token\" }). Secret references are allowed as ${secret:NAME} values.",
  "steps[].workflow.mcpServers[].id": "Unique server identifier",
  "steps[].workflow.mcpServers[].transport": "Transport protocol for remote servers. Defaults to \"streamable-http\".",
  "steps[].workflow.mcpServers[].url": "Remote endpoint URL for streamable-http or SSE servers (e.g. \"https://mcp.example.com\")",
  "steps[].workflow.model": "AI model to use for this prompt. Model IDs are harness-specific, so a workflow-level model applies only to steps that run on the workflow's harness; a step on another harness that omits model uses that harness's defaults.models setting. Some harnesses replace a model they don't support with their default and log a warning, while others pass it through and the harness CLI may reject it. 'none' (None (harness default) in the dashboard) passes no model flag, so the harness CLI uses its own configured default model; it is also the out-of-the-box defaults.models value for every harness. Use it as well when you pass the model yourself in additionalArgs (e.g. a custom Bedrock model string). Optional - defaults to the harness's defaults.models setting.",
  "steps[].workflow.name": "Optional human-readable display label shown in the ctrlyoke dashboard. If omitted, the dashboard shows a preview of the step's prompt or script text. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].workflow.onFail": "What to do when the script fails or its `returns` check does not match. 'continue': log a warning and advance the queue. 'stopWorkflow': halt execution (default). A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].workflow.onPass": "What to do when the script passes (exit 0 / returns matches). 'continue': advance the queue (default). 'stopWorkflow': halt execution immediately. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].workflow.operator": "How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].workflow.preCondition": "Script gate that runs before the prompt. Determines whether to run the prompt, skip it, or stop the workflow. When set at workflow level, all prompts inherit it unless overridden. On a step, null (None in the step properties) disables an inherited pre-condition.",
  "steps[].workflow.preCondition.compareSource": "Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].workflow.preCondition.env": "Environment map consumed by the script process. Secret references are allowed only as ${secret:NAME} values.",
  "steps[].workflow.preCondition.expected": "Value the compare source is compared against. Omit it to pass when the script exits 0 — there is no boolean form, and 'true'/'false' are not accepted as exit-code values. Omitting it while `compareSource` or `operator` states a comparison is allowed but ignores that comparison and still falls back to exit code 0; the dashboard flags this as a warning rather than refusing the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].workflow.preCondition.ignoreCase": "Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].workflow.preCondition.maxRetries": "Maximum number of retry attempts. `-1` means unlimited. 0 means no retries by default, or 1-100 for a specific limit. When onPass or onFail is 'retry' and this field is omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].workflow.preCondition.mcpLiteralEnvKeys": "Internal provenance for MCP supplied literal env values.",
  "steps[].workflow.preCondition.onFail": "What to do when the pre-condition check fails. 'continue': run the prompt anyway (pre-condition is advisory). 'skipPrompt': skip this prompt and advance the queue (default). 'stopWorkflow': halt execution. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].workflow.preCondition.onPass": "What to do when the pre-condition check passes (script exits 0 / returns matches). 'continue': run the prompt (default). 'skipPrompt': skip this prompt and advance the queue. 'stopWorkflow': halt execution. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].workflow.preCondition.operator": "How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].workflow.preCondition.params": "Values for the preset's declared environment parameters.",
  "steps[].workflow.preCondition.passRetryPrompt": "Template for the prompt sent after the end condition passes and onPass is 'retry'. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource); both prefixes are substituted on a pass retry. If omitted, the step's own prompt is re-sent.",
  "steps[].workflow.preCondition.retryPrompt": "Template for retry prompt. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource). $preCondition:* works in the step and retry prompts; $endCondition:* is only available in the retry prompt.",
  "steps[].workflow.preCondition.returns": "Removed — renamed to `expected`, and 'true'/'false' are no longer mapped onto exit codes. Omit it entirely to pass on exit code 0.",
  "steps[].workflow.preCondition.script": "Shell command or path to script. Relative paths are checked in this order: execution directory, workspace root, `.ctrlyoke/`, then `~/.ctrlyoke/scripts/`.",
  "steps[].workflow.preCondition.shell": "Pin the shell that runs this script's inline text. Used only when `script` is inline text rather than a path to a script file with a known extension. Free-form executable name or path, e.g. \"pwsh\", \"bash\", \"cmd\". Overrides the `terminal.shellExecutable` setting for this one script; falls back to it, then platform auto-detect, when omitted. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].workflow.preCondition.timeoutSec": "Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].workflow.preCondition.use": "Name of the workflow condition preset.",
  "steps[].workflow.priorContext": "Controls injection of prior prompt outputs into this prompt's text before sending to the AI. 'all' injects all prior queue prompt outputs; 'previous' injects the immediately preceding queue prompt output; 'none' disables injection; 'finalStepAll' injects all previous final-step pass outputs; 'finalStepPrevious' injects the immediately preceding final-step pass output; { previous: N } injects the last N queue outputs before this prompt; an array of integers ([1, 3]) injects specific prompts by 1-based index; or { workflow, run? } imports resolved output from a completed run of another workflow in this workspace. 'workflow' accepts the workflow's name, workflow key, or key without its timestamp suffix; 'run' is an optional run number or stable run reference. When 'run' is omitted, the workflow's latest completed run is used. Addresses never contain local paths. When omitted, no context is injected. Note: combining with resumeSession:true may duplicate context (accepted limitation). Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].workflow.priorContext.parent": "Which of the parent workflow's outputs to include, chosen like a same-run priorContext: a keyword, step numbers in the parent's own numbering, or { previous: N }. It does not take another run or a nested { parent }.",
  "steps[].workflow.priorContext.parent.previous": "How many of the most recent earlier outputs to include",
  "steps[].workflow.priorContext.parent[]": "1-based prompt number",
  "steps[].workflow.priorContext.previous": "How many of the most recent earlier outputs to include",
  "steps[].workflow.priorContext.run": "Which run of the workflow to import: its number, or its run reference. Omit it to use the workflow's latest completed run, which moves on as new runs complete. A run named here cannot be deleted while a workflow references it. A string placeholder resolves at dispatch and must become an integer or stable run reference.",
  "steps[].workflow.priorContext.workflow": "The workflow to import from, in this workspace: its workflow key (Copy Workflow Key in the workflow list's context menu), its name, or its key without the timestamp suffix. Names are matched case-insensitively, and a name shared by several workflows is an error at execution, so use the key to be exact.",
  "steps[].workflow.priorContextDetail": "How much prior output to include. 'full' includes the complete bounded transcript; 'summary' includes the authored prompt head, changed files, and text tail. Resolves prompt → workflow. Inline :summary references ($previous:summary, $step:summary:1,3) select summary for that reference. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].workflow.priorContext[]": "1-based prompt number",
  "steps[].workflow.prompt": "The prompt text to send to the AI. Can be either: (1) Final-form prompt text with context references expanded inline before sending — use @path/to/file or @path/to/dir/ for files/directories, and #selection:path:line-line or #sym.<kind>:path:symbol:line-line for file excerpts and symbols. ctrlyoke inserts the kinded #sym.<kind>: form; hand-authored #sym:path:symbol:line-line remains valid and generic. OR (2) A file path to a .prompt.md, .md, or .txt file containing the prompt. File paths are resolved relative to the prompt file's directory, then workspace root, then .ctrlyoke directory. Absolute paths are also supported.",
  "steps[].workflow.resumeSession": "Whether this step continues an earlier step's conversation instead of starting a new session. When omitted, a step inherits the workflow's value and a workflow inherits the `defaults.resumeSession` setting (default: true). Without a sessionId, a resuming step continues the most recent earlier step on the same harness, skipping steps that ran on other harnesses; the first step always starts a new session. Set false where each step must start fresh, such as orchestrated loops whose steps are self-contained. Retries continue in the same session by default; set endCondition.resumeSessionOnRetry=false to start a fresh session for each retry. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].workflow.returns": "Removed — renamed to `expected`, and 'true'/'false' are no longer mapped onto exit codes. Omit it entirely to pass on exit code 0.",
  "steps[].workflow.sandbox": "Terminal-command containment, separate from tool approval. `true` turns the harness's sandbox on: terminal commands may write only what `sandboxMode` allows. `false` (the shipped `defaults.sandbox`) turns the harness's sandbox off, overriding a sandbox you enabled in the harness's own settings: Codex gets `-s danger-full-access`, Claude Code `sandbox.enabled: false`, Copilot CLI `--no-sandbox` and Qwen Code `--sandbox=false` with `QWEN_SANDBOX=false`; Antigravity CLI and OpenCode have nothing to turn off. An organization or managed policy that forces a sandbox still wins. `null` (None) passes no sandbox flags, so the harness's own settings apply; with `toolPermissions` mode `none` it hands both axes to the harness. When absent, inherits the workflow, then `defaults.sandbox`. Network access, harness file tools and MCP servers follow each harness's own sandbox policy. Only Codex CLI and Claude Code support `true`: on Copilot CLI, Antigravity CLI, Qwen Code and OpenCode a `true` written in the workflow or step fails the step at launch, while one inherited from `defaults.sandbox` is skipped with a warning and the harness's own settings apply. Not substituted: Permission posture must match the reviewed value.",
  "steps[].workflow.sandboxMode": "How strict `sandbox: true` is. `workspace-write` (the default) lets terminal commands write the workspace roots, approved external roots, temp directories and the harness's own caches. `read-only` lets them write none of the workspace: Codex runs `-s read-only` (which also covers its file edits), and Claude Code denies Bash writes to the workspace roots, while its built-in Write and Edit tools still follow tool permissions. Has no effect unless `sandbox` resolves to `true`. Resolves step → workflow → the `defaults.sandboxMode` setting. Not substituted: Permission posture must match the reviewed value.",
  "steps[].workflow.script": "Shell command or path to script. Relative paths are checked in this order: execution directory, workspace root, `.ctrlyoke/`, then `~/.ctrlyoke/scripts/`.",
  "steps[].workflow.secrets": "Secret environment-variable names granted to this prompt or workflow. Prompt-level secrets replace workflow-level secrets (no merging). Use null to explicitly disable an inherited grant array; inline !NAME references in prompt text remain authoritative grants. Not substituted: Secret grant approval is keyed to authored grant names.",
  "steps[].workflow.sessionId": "Session ID for resuming CLI conversations. Can be: a string (exact CLI session ID to resume), a number (prompt reference: 1 = use session from first prompt), or the special value \"finalStep\" (resume the session established by the most recent final step execution — works on any prompt, not just the final step itself; on first pass when no final step session exists yet, a new session starts). When omitted and resumeSession=true, automatically resumes previous prompt's session. Working file runtime metadata stores the actual session ID used during execution. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].workflow.shell": "Pin the shell that runs this script's inline text. Used only when `script` is inline text rather than a path to a script file with a known extension. Free-form executable name or path, e.g. \"pwsh\", \"bash\", \"cmd\". Overrides the `terminal.shellExecutable` setting for this one script; falls back to it, then platform auto-detect, when omitted. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].workflow.skills": "Portable ctrlyoke prompt attachments. For skills found inside a trusted root, ctrlyoke adds the skill name, path, and description to the prompt so the harness can read the SKILL.md file when it uses the skill; skill files outside trusted roots are read and embedded. This makes workflow skills available on every harness. The Agents & Skills settings page separately manages optional harness-native discovery directories whose behavior varies by harness; native discovery does not determine workflow skills support. Prompt-level skills replace workflow-level skills (no merging). On a step, null (None in the step properties) disables inherited workflow skills; skills declared by the selected agent still attach. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "steps[].workflow.timeoutSec": "Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "steps[].workflow.toolPermissions": "Tool permission overrides for this prompt/workflow. Resolves prompt → workflow → the `defaults.toolPermissions` setting. Set mode to 'none' to pass no permission flags and rely entirely on the harness's own local configuration; null behaves the same as mode 'none'. Not substituted: Permission posture must match the reviewed value.",
  "steps[].workflow.toolPermissions.allowedTools": "Tool patterns to allow (used in custom mode). Supported by Copilot CLI, Claude CLI, Qwen Code, OpenCode, and Antigravity. Qwen uses inline granular support. OpenCode delivers permissions through OPENCODE_CONFIG_CONTENT and writes no workspace opencode.json. Antigravity cannot translate web search or subagent tools, or allow a command chain piecemeal. Codex has no allow list, so Allowed Tools are NOT ENFORCED there; its sandbox and approval modes decide what runs.",
  "steps[].workflow.toolPermissions.deniedTools": "Tool patterns to deny (takes precedence over allow list). Supported by Copilot CLI, Claude CLI, Qwen Code, OpenCode, and Antigravity. Qwen uses inline granular support. OpenCode delivers permissions through OPENCODE_CONFIG_CONTENT and writes no workspace opencode.json. Antigravity cannot translate web search, subagent, or list/search denials. Codex enforces only `mcp__<server>__<tool>` entries for MCP servers the workflow attaches, passed as that server's `disabled_tools`; it does NOT ENFORCE shell or other tool patterns.",
  "steps[].workflow.toolPermissions.headlessApprovalTimeoutSec": "Maximum time in seconds to wait for a dashboard response to a headless approval request. Qwen Code may impose a lower limit on older versions.",
  "steps[].workflow.toolPermissions.headlessApprovals": "How a headless step handles a tool approval request. `deny` answers immediately; `ask` publishes a request to connected dashboards and denies if no dashboard can answer. Applies to Claude Code `custom` requests and `auto` judge escalations, Qwen Code approval requests, Codex CLI 0.146.0+ command, file-change and permission requests, Copilot CLI 1.0.112+ ACP requests in `custom` mode, and OpenCode 2.3.0+ plugin requests when using its private standalone server. OpenCode 1 and OpenCode 2 versions before 2.3.0 continue to reject headless approval requests; an explicit `--server` also disables the per-process control channel. Copilot `auto` stays on its assisted-approval path and does not use this ACP channel. No allow-always option is offered.",
  "steps[].workflow.toolPermissions.mode": "Permission mode. 'dangerouslyAllowAll' bypasses all restrictions. 'allowAll' auto-grants all but respects the deny list. 'auto' lets the harness's own safety judge approve or block each request; the deny list always blocks, while the allow list pre-approves tools without limiting what runs. Unsupported harnesses run with custom tool permissions and report a warning. Codex auto review can approve sandbox escalations. 'custom' uses allowedTools + deniedTools. 'none' passes no permission flags at all — it does not deny tools; the harness applies whatever permissions are configured in its own local settings (e.g. ~/.claude/settings.json, Copilot CLI config). Not substituted: This structural field or identity value stays as authored.",
  "steps[].workflow.type": "Optional step type discriminator. When omitted, the step is treated as an AI prompt (backwards compatible). Not substituted: This structural field or identity value stays as authored.",
  "steps[].workflow.usageGuard": "Before each prompt step starts, pause at its boundary if its harness has a fresh quota window at or above the threshold, or move the step to a `fallbackHarnesses` entry with room. Omitted, the workflow uses `defaults.usageGuard` from settings (off unless you set one); `null` turns the guard off even when settings has a default. A child workflow uses its own value, or the settings default when it sets none; it never inherits its parent's. Stale or missing quota data, or disabled usageTracking.enabled, never pauses.",
  "steps[].workflow.usageGuard.fallbackHarnesses": "Harnesses to move a step to instead of pausing, tried in order. A fallback is used only when it is not the step's own harness, is ready, has no fresh quota window at or above the threshold (missing or stale quota counts as room), and offers a model of the same family as the step's model, such as Copilot's `claude-opus-5.5` for Claude Code's `opus`. The first model of that family in the fallback's model list is used. A step with no model, or a model with no known family, never falls back, and a step that would resume a session never falls back. The move applies to that dispatch and its retries only; the workflow is not edited, and the step's run record shows the harness and model that ran. In a parallel group each member falls back on its own, and the group pauses if any member over the threshold can't. When no fallback qualifies, the run pauses.",
  "steps[].workflow.usageGuard.pauseAtPercentUsed": "Pause when a fresh quota window is at or above this percentage used.",
  "steps[].workflow.usageGuard.resumeAtReset": "The host that owns the run resumes it about a minute after the window resets.",
  "steps[].workflow.vars": "Default values for `{{varName}}` substitutions. Not substituted: Variables are not recursively expanded.",
  "steps[].workflow.workflow": "A workflow file path (not variable-substituted), or an authored inline workflow definition. Inline workflows may contain their own steps, parallel groups, final step and nested workflows.",
  "steps[].workflow.worktree": "Run the workflow in the working checkout or in a Git worktree. When omitted, the `defaults.worktree` setting applies.",
  "steps[].workflow.worktree.base": "Optional Git ref resolved to a commit when the worktree is created.",
  "steps[].workflow.worktree.branch": "Local Git branch name for the named worktree.",
  "steps[].workflow.worktree.directory": "Optional long-lived directory for this named worktree, so one directory can hold different branches over time. Use an absolute path, a ~-prefixed path, or a bare name with no slash or backslash; relative paths containing separators are rejected. A bare name reuses the registered linked worktree whose directory has that exact name (or the directory ctrlyoke derived for a branch of that name); otherwise ctrlyoke creates the directory as `<worktree root>/<name>`, with no hash suffix, or as `<worktrees.root>/<repository>-<hash>/<name>` when the shared `worktrees.root` setting is set. When `branch` differs from the branch the directory holds, ctrlyoke switches it only when it is clean and never switches it back. Omit to derive the directory from the branch.",
  "steps[].workflow.worktree.keep": "Keeps the managed worktree directory after the run instead of removing it. Without it, appending a follow-up prompt recreates the directory from the branch; ignored files such as node_modules are gone and the setup command runs again, so a long setup pays that cost on every append. Removing the directory also ends filesystem undo for that run. Not substituted: This structural field or identity value stays as authored.",
  "steps[].workflow.worktree.merge": "Merge the managed branch into the captured source checkout after the run. Not substituted: This structural field or identity value stays as authored.",
  "steps[].workflow.worktree.mode": "Always `managed`: a fresh worktree and branch for each run.",
  "steps[].workflow.worktree.setup": "Optional setup command run after a new managed worktree is created. Setup is outside the step-scoped errorBehavior policy: it runs before any step is in flight, so a non-succeeded setup blocks the worktree and the next Run re-runs it; a succeeded outcome is skipped.",
  "steps[].workflow.worktreePresets": "Named worktree presets that MCP agents may attach to an appended step by name (`worktree: { use: \"<name>\" }`), queuing it as a lane: a single-step sub-workflow that runs in its own managed worktree. Only the managed object form is accepted, so every use creates a fresh branch. Agents can choose a preset but can never supply or override its fields, including `setup`. The preset is copied into the lane when it is queued, so later edits do not change lanes already queued. Without this property, agents cannot queue steps in their own worktree. Not substituted: Preset definitions are author-only contracts; a preset's base and setup are substituted by the lane once copied into its worktree.",
  "steps[].workflow.worktreePresets.*": "Managed creates a throw-away worktree and branch per run and removes the directory when the workflow completes, leaving the branch for review; pick it for isolated runs you will not follow up on.",
  "steps[].workflow.worktreePresets.*.base": "Optional Git ref resolved to a commit when the worktree is created.",
  "steps[].workflow.worktreePresets.*.keep": "Keeps the managed worktree directory after the run instead of removing it. Without it, appending a follow-up prompt recreates the directory from the branch; ignored files such as node_modules are gone and the setup command runs again, so a long setup pays that cost on every append. Removing the directory also ends filesystem undo for that run. Not substituted: This structural field or identity value stays as authored.",
  "steps[].workflow.worktreePresets.*.merge": "Merge the managed branch into the captured source checkout after the run. Not substituted: This structural field or identity value stays as authored.",
  "steps[].workflow.worktreePresets.*.mode": "Always `managed`: a fresh worktree and branch for each run.",
  "steps[].workflow.worktreePresets.*.setup": "Optional setup command run after a new managed worktree is created. Setup is outside the step-scoped errorBehavior policy: it runs before any step is in flight, so a non-succeeded setup blocks the worktree and the next Run re-runs it; a succeeded outcome is skipped.",
  "storage": "User-only storage location configuration.",
  "storage.runHistoryLocation": "Store run history under the user state home or beside the workspace. Recently deleted runs, observed usage, and the history search index move with it. User scope only. Takes effect after a window reload, and existing history is not moved: the other location appears as a separate history, and switching back restores it. With `workspace`, each run's live definition sits where any agent with write access to the workspace can edit it, including a pending step's scripts and permissions. ctrlyoke keeps a record of every definition it writes under the user state home: a running workflow ignores a change made outside ctrlyoke, and a run with one cannot run or be edited until you accept or restore it. Choose `workspace` only for agents and repositories you trust.",
  "storage.trashRetentionDays": "Days a deleted run or workflow stays in Recently deleted before it is permanently removed. Every history delete, including Clear all history, moves runs to Recently deleted, where they can be restored until then.",
  "templates": "Template-specific settings.",
  "templates.variableDefaults": "Saved defaults for declared template variables. Workspace values override User values per variable. A harness and its linked model variables resolve together from one scope; if that scope has no model value, the model uses the template's authored default. Unknown or invalid values are ignored until corrected or the template definition changes.",
  "terminal": "Embedded terminal settings.",
  "terminal.cursorBlink": "Blink the terminal cursor.",
  "terminal.cursorStyle": "Terminal cursor shape.",
  "terminal.fontSize": "Terminal font size in pixels. The font family is VS Code's `terminal.integrated.fontFamily`, or the editor font when that is empty; this size applies either way.",
  "terminal.lineHeight": "Terminal line height multiplier.",
  "terminal.macOptionIsMeta": "Treat the macOS Option key as Meta.",
  "terminal.mobileBarLayout": "Which keys the mobile terminal control bar shows: 'bar' keys are always visible, 'popup' keys sit behind the More menu, and 'hidden' keys are not shown. Each entry is a key ID: `modifier:ctrl` (a one-shot Ctrl toggle); `key:esc`, `key:tab`, `key:up`, `key:down`, `key:left`, `key:right`, or `key:enter`; `shortcut:shift-tab`, `shortcut:ctrl-c`, `shortcut:ctrl-z`, `shortcut:ctrl-l`, `shortcut:ctrl-r`, or `shortcut:ctrl-a`; or the `id` of an entry in `terminal.mobileCustomShortcuts`. Unknown IDs are dropped, and a known key missing from all three lists is added to 'popup'.",
  "terminal.mobileBarLayout.bar": "Key IDs always visible on the bar, in order. `modifier:ctrl` is kept here unless it is hidden.",
  "terminal.mobileBarLayout.hidden": "Key IDs not shown anywhere.",
  "terminal.mobileBarLayout.popup": "Key IDs shown in the More menu, in order. The menu shows shortcuts only, and `modifier:ctrl` placed here moves to 'bar'.",
  "terminal.mobileControlBar": "When to show the mobile terminal control bar.",
  "terminal.mobileCustomShortcuts": "Custom shortcuts in the mobile terminal control bar More menu.",
  "terminal.replayBufferKb": "Output replayed on webview reconnect, in KB.",
  "terminal.scrollback": "Maximum scrollback lines retained in memory.",
  "terminal.shellExecutable": "Override the shell spawned for user terminal sessions and for inline script text. Empty means auto-detect. A workspace-scope value takes effect only after you approve that exact value on this machine, through the VS Code prompt or `ctrlyoke trust-workspace-settings`; until then the user value applies.",
  "terminal.wordSeparators": "Characters treated as word boundaries on double-click selection.",
  "timeoutSec": "Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "toolPermissions": "Tool permission overrides for this prompt/workflow. Resolves prompt → workflow → the `defaults.toolPermissions` setting. Set mode to 'none' to pass no permission flags and rely entirely on the harness's own local configuration; null behaves the same as mode 'none'. Not substituted: Permission posture must match the reviewed value.",
  "toolPermissions.allowedTools": "Tool patterns to allow (used in custom mode). Supported by Copilot CLI, Claude CLI, Qwen Code, OpenCode, and Antigravity. Qwen uses inline granular support. OpenCode delivers permissions through OPENCODE_CONFIG_CONTENT and writes no workspace opencode.json. Antigravity cannot translate web search or subagent tools, or allow a command chain piecemeal. Codex has no allow list, so Allowed Tools are NOT ENFORCED there; its sandbox and approval modes decide what runs.",
  "toolPermissions.deniedTools": "Tool patterns to deny (takes precedence over allow list). Supported by Copilot CLI, Claude CLI, Qwen Code, OpenCode, and Antigravity. Qwen uses inline granular support. OpenCode delivers permissions through OPENCODE_CONFIG_CONTENT and writes no workspace opencode.json. Antigravity cannot translate web search, subagent, or list/search denials. Codex enforces only `mcp__<server>__<tool>` entries for MCP servers the workflow attaches, passed as that server's `disabled_tools`; it does NOT ENFORCE shell or other tool patterns.",
  "toolPermissions.headlessApprovalTimeoutSec": "Maximum time in seconds to wait for a dashboard response to a headless approval request. Qwen Code may impose a lower limit on older versions.",
  "toolPermissions.headlessApprovals": "How a headless step handles a tool approval request. `deny` answers immediately; `ask` publishes a request to connected dashboards and denies if no dashboard can answer. Applies to Claude Code `custom` requests and `auto` judge escalations, Qwen Code approval requests, Codex CLI 0.146.0+ command, file-change and permission requests, Copilot CLI 1.0.112+ ACP requests in `custom` mode, and OpenCode 2.3.0+ plugin requests when using its private standalone server. OpenCode 1 and OpenCode 2 versions before 2.3.0 continue to reject headless approval requests; an explicit `--server` also disables the per-process control channel. Copilot `auto` stays on its assisted-approval path and does not use this ACP channel. No allow-always option is offered.",
  "toolPermissions.mode": "Permission mode. 'dangerouslyAllowAll' bypasses all restrictions. 'allowAll' auto-grants all but respects the deny list. 'auto' lets the harness's own safety judge approve or block each request; the deny list always blocks, while the allow list pre-approves tools without limiting what runs. Unsupported harnesses run with custom tool permissions and report a warning. Codex auto review can approve sandbox escalations. 'custom' uses allowedTools + deniedTools. 'none' passes no permission flags at all — it does not deny tools; the harness applies whatever permissions are configured in its own local settings (e.g. ~/.claude/settings.json, Copilot CLI config). Not substituted: This structural field or identity value stays as authored.",
  "trustedExternalRoots": "Restricts, extends, or disables this workflow's external-root access relative to the user/workspace defaults. Omit this field entirely to inherit the live union of approved user + workspace permissions.trustedExternalRoots (today's behavior, unchanged). When set, the array REPLACES that inherited union rather than adding to it — it may contain brand-new roots this workflow alone needs (widening, without growing the user/workspace list for every other workflow) and/or a deliberately narrowed subset of already-trusted roots (restricting a risky workflow to less than the everyday default); either way every root in the array still needs its own one-time approval unless already approved at a broader scope. These roots bound where terminal commands can write only while `sandbox` resolves to true (they become the sandbox's extra writable roots, none under `sandboxMode: read-only`); with the sandbox off or None they limit the directories given to ctrlyoke and the harness's file tools, not what a shell command can reach. Not substituted: Approval is keyed to the authored value.",
  "type": "Optional step type discriminator. When omitted, the step is treated as an AI prompt (backwards compatible). Not substituted: This structural field or identity value stays as authored.",
  "ui": "UI display settings.",
  "ui.accessibility": "Screen-reader support in the dashboard.",
  "ui.accessibility.outputAnnouncements": "What a screen reader is told about a run while you work elsewhere in the dashboard. 'completions' (the default) announces when a step starts, finishes or fails, when the AI asks a question or is waiting for input, and the final text of each response once it finishes. 'streaming' also reads the response a paragraph at a time while it arrives, at most one announcement every few seconds. 'none' announces nothing. Tool calls, thinking and diffs are only summarized (\"edited 3 files\"), never read out. Alt+L reads the last response on demand in every mode.",
  "ui.accessibility.terminalScreenReaderMode": "Turn on screen-reader mode in the dashboard's Terminal tab, so a screen reader can read the terminal's text and follow new output. Browsers can't detect a screen reader, so this is off until you turn it on.",
  "ui.atomicContextReferences": "In the prompt editor, treat @file/#symbol/~git/$context references as single units: arrow keys skip over them and Backspace/Delete removes the whole reference at once. In output, format clickable local references as compact chips. Clicking or tapping a chip opens it, and right-clicking or long-pressing it offers Go to Reference, Copy Reference, and Send as Plain Text; when off, editor references edit character by character and output uses ordinary text links.",
  "ui.autoExpandEditorWhenTyping": "Automatically grow the editor panel as you type past its current height, up to 60% of the available area. Shrinks back when text is deleted or the prompt is submitted.",
  "ui.autoFocusOutputOnExecution": "Automatically expand the output section and switch to the relevant output view when a prompt starts. Headless runs show Output; interactive and terminal-reuse runs show Terminal.",
  "ui.collapsedToolOutputLineCount": "Approximate number of wrapped lines shown for Bash and generic tool results before they collapse.",
  "ui.confirmContinuationDiscardOperations": "Show a confirmation dialog before discarding a continuation's edited suffix (Discard Continuation, Start New Run Instead).",
  "ui.confirmDeleteOperations": "Show a confirmation dialog before delete operations like removing prompts, deleting workflow history, or discarding untracked files.",
  "ui.confirmRerunOperations": "When to show a confirmation dialog before Re-run starts a new run of the workflow from its first step. 'always' asks for every workflow, 'exceptFavorites' (the default) asks for every workflow except favorites, so the workflows you re-run on purpose start straight away, and 'never' re-runs without asking.",
  "ui.confirmResetOperations": "Show a confirmation dialog before resetting workflow start position.",
  "ui.editorFontSize": "Font size of the prompt editor, retry prompts, condition and script-step scripts, and the workspace file editor, in pixels. 'vscode' matches the VS Code editor font size; a browser connected to the ctrlyoke server uses 14px for 'vscode' because it cannot read VS Code's setting. One-line form fields such as additional arguments, hook commands, and permission lists keep their own fixed size.",
  "ui.harnessColors": "Controls the per-harness identity colors used to correlate workflow steps across the dashboard.",
  "ui.harnessColors.byHarness": "Optional hex color overrides for each harness. Remove an override to follow the built-in theme-aware chart color.",
  "ui.harnessColors.script": "Hex color used for script steps.",
  "ui.hideGitIgnoredFiles": "Hide files and directories ignored by .gitignore in the workspace file explorer and workflow file picker.",
  "ui.offerTrustForUntrustedFileLinks": "Allow AI-generated file links outside trusted roots to offer a Trust Parent Folder action. Untrusted paths are always blocked unless their parent is explicitly trusted; this only controls whether the trust offer appears.",
  "ui.openPromptsInSecondGroup": "Open prompt files in a second editor group.",
  "ui.outputFontSize": "Output pane font size in pixels. The output toolbar's − and + buttons change this setting.",
  "ui.outputVirtualizationRowThreshold": "Minimum projected output row count before the Output panel uses virtualization. 0 means always virtualize. `-1` means never.",
  "ui.respectGitignoreForCompletions": "Filter file completions using .gitignore rules.",
  "ui.showCliCommand": "Show the CLI command being executed.",
  "ui.showCostEstimates": "Show token cost estimates in dashboard and CLI statistics.",
  "ui.showHeadlessPermissionWarning": "Show a warning when headless execution uses limited tool permissions.",
  "ui.stepColorMode": "Choose how workflow step identity colors are rendered: none uses status colors only, harness uses harness colors, and unique assigns a distinct color to each step.",
  "ui.useAbsolutePathReferences": "Send absolute file paths to the harness/model instead of relative paths. Stored workflow text stays relative regardless of this setting. Forced on in multi-root workspaces and for OpenCode, Antigravity and Qwen, whose models often fail to resolve relative paths.",
  "ui.wordWrap": "Wrap long lines in code views: the workspace file editor, script and condition editors, and diffs. When off, long lines extend past the view and scroll horizontally. The prompt editor always wraps.",
  "usageGuard": "Before each prompt step starts, pause at its boundary if its harness has a fresh quota window at or above the threshold, or move the step to a `fallbackHarnesses` entry with room. Omitted, the workflow uses `defaults.usageGuard` from settings (off unless you set one); `null` turns the guard off even when settings has a default. A child workflow uses its own value, or the settings default when it sets none; it never inherits its parent's. Stale or missing quota data, or disabled usageTracking.enabled, never pauses.",
  "usageGuard.fallbackHarnesses": "Harnesses to move a step to instead of pausing, tried in order. A fallback is used only when it is not the step's own harness, is ready, has no fresh quota window at or above the threshold (missing or stale quota counts as room), and offers a model of the same family as the step's model, such as Copilot's `claude-opus-5.5` for Claude Code's `opus`. The first model of that family in the fallback's model list is used. A step with no model, or a model with no known family, never falls back, and a step that would resume a session never falls back. The move applies to that dispatch and its retries only; the workflow is not edited, and the step's run record shows the harness and model that ran. In a parallel group each member falls back on its own, and the group pauses if any member over the threshold can't. When no fallback qualifies, the run pauses.",
  "usageGuard.pauseAtPercentUsed": "Pause when a fresh quota window is at or above this percentage used.",
  "usageGuard.resumeAtReset": "The host that owns the run resumes it about a minute after the window resets.",
  "usageTracking": "Controls provider quota and observed-usage collection.",
  "usageTracking.enabled": "Enable usage collection for ctrlyoke-started harness sessions.",
  "usageTracking.percentDirection": "Whether quota percentages are displayed as used or remaining.",
  "usageTracking.persistObservedUsage": "Save observed usage and lifetime statistics with this project's run history, so they survive a restart. The location follows `storage.runHistoryLocation`. Requires `usageTracking.enabled`.",
  "usageTracking.providerRefreshEnabled": "Allow provider quota refreshes from configured collectors. Requires `usageTracking.enabled`.",
  "usageTracking.warningPercentUsed": "Quota usage percentage at which ctrlyoke starts warning that a provider limit is close.",
  "vars": "Default values for `{{varName}}` substitutions. Not substituted: Variables are not recursively expanded.",
  "workflow": "A workflow file path (not variable-substituted), or an authored inline workflow definition. Inline workflows may contain their own steps, parallel groups, final step and nested workflows.",
  "workflow._runtime": "Per-prompt runtime execution metadata (optional, added automatically during execution). Not substituted: This structural field or identity value stays as authored.",
  "workflow._runtime.additionalArgs": "Additional CLI flags appended to ctrlyoke's standard argument set. ctrlyoke continues to manage model, permissions, workspace dirs, and session flags normally. Tokens are injected before the tool permission args. Applies to all harnesses (copilot-cli, claude-cli, codex-cli, opencode-cli, qwen-cli, antigravity-cli). Flags are harness-specific, so workflow-level additionalArgs apply only to steps that run on the workflow's harness; a step on another harness that omits additionalArgs uses that harness's defaults.additionalArgs setting. On a step, null (None in the step properties) disables additional args even if the workflow or settings define some. Example: \"--effort high --max-turns 10\"",
  "workflow._runtime.agent": "Portable ctrlyoke prompt attachment. Specify ONLY the agent name without file extensions (e.g., 'ctrlyoke-workflow-composer' for file 'ctrlyoke-workflow-composer.agent.md'). ctrlyoke attaches the agent's content to the prompt wrapped in <agentInstructions> tags, so it works the same on every harness. Native harness agent discovery is managed separately in the Agents & Skills settings page and does not determine workflow agent support. On a step, null (None in the step properties) disables the agent inherited from the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow._runtime.completedAt": "Timestamp when this prompt completed execution (set for all terminal states, not just successful completion)",
  "workflow._runtime.contextWindowSize": "Context window size in tokens, captured from the last completed output",
  "workflow._runtime.contextWindowUsed": "Context window tokens in use, captured from the last completed output",
  "workflow._runtime.elapsed": "Completed prompt duration in seconds",
  "workflow._runtime.endCondition": "End condition validation to run after this prompt completes. On a step, null (None in the step properties) disables the inherited workflow end condition, even if the workflow defines one. Omitting this field inherits the workflow-level end condition (if any).",
  "workflow._runtime.endCondition.compareSource": "Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow._runtime.endCondition.env": "Environment map consumed by the script process. Secret references are allowed only as ${secret:NAME} values.",
  "workflow._runtime.endCondition.expected": "Value the compare source is compared against. Omit it to pass when the script exits 0 — there is no boolean form, and 'true'/'false' are not accepted as exit-code values. Omitting it while `compareSource` or `operator` states a comparison is allowed but ignores that comparison and still falls back to exit code 0; the dashboard flags this as a warning rather than refusing the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow._runtime.endCondition.ignoreCase": "Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow._runtime.endCondition.maxRetries": "Maximum number of retry attempts. `-1` means unlimited. 0 means no retries by default, or 1-100 for a specific limit. When onPass or onFail is 'retry' and this field is omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow._runtime.endCondition.mcpLiteralEnvKeys": "Internal provenance for MCP supplied literal env values.",
  "workflow._runtime.endCondition.onFail": "What to do when end condition fails. 'retry': re-run the AI prompt (up to maxRetries times); if retryPrompt is omitted, a fallback prompt includes the expected and actual values and script output. When maxRetries is omitted, one retry is allowed. 'continue': advance to the next step even if validation fails. 'stopWorkflow': halt execution at the first failure, even when retryPrompt is set. When onFail is omitted, a retryPrompt with a non-zero maxRetries (on the condition or in defaults.endCondition.maxRetries) retries before stopping; without one the workflow stops. An explicit onFail always wins over retryPrompt. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow._runtime.endCondition.onPass": "What to do when the end condition passes. 'continue': advance to the next step (default). 'retry': re-run the step's prompt while the condition keeps passing, up to maxRetries; exhausting the retries advances to the next step. A failure during the loop is handled by onFail. 'stopWorkflow': halt execution immediately. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow._runtime.endCondition.operator": "How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow._runtime.endCondition.params": "Values for the preset's declared environment parameters.",
  "workflow._runtime.endCondition.passRetryPrompt": "Template for the prompt sent after the end condition passes and onPass is 'retry'. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource); both prefixes are substituted on a pass retry. If omitted, the step's own prompt is re-sent.",
  "workflow._runtime.endCondition.resumeSessionOnRetry": "Whether retries continue in the same session. Default: true (retries resume the existing session for context continuity). Set to false to start a fresh session for each retry.",
  "workflow._runtime.endCondition.retryPrompt": "Template for retry prompt. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource). $preCondition:* works in the step and retry prompts; $endCondition:* is only available in the retry prompt.",
  "workflow._runtime.endCondition.returns": "Removed — renamed to `expected`, and 'true'/'false' are no longer mapped onto exit codes. Omit it entirely to pass on exit code 0.",
  "workflow._runtime.endCondition.script": "Shell command or path to script. Relative paths are checked in this order: execution directory, workspace root, `.ctrlyoke/`, then `~/.ctrlyoke/scripts/`.",
  "workflow._runtime.endCondition.shell": "Pin the shell that runs this script's inline text. Used only when `script` is inline text rather than a path to a script file with a known extension. Free-form executable name or path, e.g. \"pwsh\", \"bash\", \"cmd\". Overrides the `terminal.shellExecutable` setting for this one script; falls back to it, then platform auto-detect, when omitted. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow._runtime.endCondition.timeoutSec": "Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow._runtime.endCondition.use": "Name of the workflow condition preset.",
  "workflow._runtime.errorBehavior": "Internal-error policy for every step phase: pre-conditions, prompts/harnesses, end-conditions, and script steps. Resolves prompt → workflow → the `defaults.errorBehavior` setting. Worktree setup is outside this policy: setup runs before any step is in flight, so a non-succeeded setup blocks the worktree and the next Run is the recovery gesture. Use null to explicitly disable an inherited policy.",
  "workflow._runtime.errorBehavior.maxRetries": "Maximum retry attempts when onError is retry or retryPhase. When omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow._runtime.errorBehavior.onError": "What to do when a step phase cannot run or otherwise encounters an internal error. 'stopWorkflow': fail the step and stop the workflow (default). 'retry': re-run the whole step from its pre-condition, starting a fresh harness session; a harness error while sending an end-condition retry prompt also restarts the whole step. 'retryPhase': re-run only the phase that errored — an errored end-condition re-runs just its script against the existing response without another AI call, and a failed prompt is re-sent in a fresh harness session without re-running the pre-condition; if an end-condition retry prompt send fails, that retry prompt is resent in the existing session when available, otherwise a fresh session. For pre-conditions and script steps, retryPhase behaves like retry. 'continue': proceed as if the phase had not errored and record a warning. Each phase keeps its own retry count. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow._runtime.errorBehavior.retryDelaySec": "Delay before retrying, in seconds. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow._runtime.executionMode": "Where this step runs. 'interactive' uses a live PTY/TUI; 'headless' runs in the background with output in the Output panel. Pre/end-condition scripts always run headless. Omitting this field inherits the workflow/global default. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow._runtime.failureKind": "Structured classification of the last failure for this step.",
  "workflow._runtime.failureMessage": "Human-readable message describing the last harness/session failure.",
  "workflow._runtime.harness": "Harness to use for this prompt. Determines which AI CLI executes the prompt. Optional - defaults to the `defaults.harness` setting.",
  "workflow._runtime.hooks": "User-defined hooks run alongside ctrlyoke's completion-detection hooks. Supported events vary by harness; unsupported events are silently skipped.",
  "workflow._runtime.hooks[].command": "Command to execute. Resolved relative to workspace root if not absolute.",
  "workflow._runtime.hooks[].env": "Each hook receives only its own env values, merged over the harness environment when it runs. These values are not added to the harness process environment, but are written to a per-step temp file readable by the local user, so they are not hidden from a model with shell access. Secret references are allowed only as ${secret:NAME} values.",
  "workflow._runtime.hooks[].event": "Logical hook event. Unsupported events for the active harness are silently skipped. 'stop' maps to Stop (Claude/Qwen/Antigravity), Stop (Codex), agentStop (Copilot). 'notification' maps to Notification (Claude/Qwen), notification (Copilot), and is n/a for Codex/Antigravity/OpenCode.",
  "workflow._runtime.hooks[].timeoutSec": "Maximum time a user hook may run, in seconds. Applied by Copilot, Claude Code, Codex, Qwen Code, Antigravity, and OpenCode; harnesses that do not support per-hook timeouts use their own limit.",
  "workflow._runtime.mcpServers": "MCP servers to attach to the harness for this prompt/workflow. Registry IDs resolve against ctrlyoke's managed MCP registry. Include \"ctrlyoke\" to let the harness append steps through ctrlyoke's MCP server (a dynamic workflow). Use /mcp:<server-id> in the prompt to force-attach a managed server; an inline reference wins over null, which otherwise explicitly disables inherited servers. Not substituted: Entries launch programs and carry authored secret grants.",
  "workflow._runtime.mcpServers[]": "A well-known MCP server ID, a user-defined server configuration, or the built-in `ctrlyoke` server with optional deniedTools. For the built-in server, deniedTools lists bare tool names to disable (for example, [\"append_step\"]).",
  "workflow._runtime.mcpServers[].args": "Arguments to pass to the command (stdio servers only)",
  "workflow._runtime.mcpServers[].autoApprove": "Tools to auto-approve from this MCP server: true = all tools, string[] = tool names. For Copilot CLI, server IDs must not match built-in permission kinds or contain whitespace, parentheses, or commas, and tool names must not contain parentheses or commas.",
  "workflow._runtime.mcpServers[].command": "Command to run the MCP server process (stdio servers, e.g. \"npx\" or \"node\")",
  "workflow._runtime.mcpServers[].deniedTools": "Tool names from this server to deny at execution time. Use bare tool names without the mcp__<serverid>__ prefix (e.g. [\"append_step\"]). Translated to mcp__<id>__<tool> deny patterns and merged into the harness permission args. Supported on harnesses that accept tool deny patterns.",
  "workflow._runtime.mcpServers[].description": "Human-readable description shown in MCP Manager. ctrlyoke-only metadata — deliberately omitted by every harness export path so it never leaks an unrecognized key into an external tool's native config file.",
  "workflow._runtime.mcpServers[].env": "Environment variables for the server process (stdio servers only)",
  "workflow._runtime.mcpServers[].headers": "HTTP headers to send with every request (remote servers only, e.g. { \"Authorization\": \"Bearer token\" }). Secret references are allowed as ${secret:NAME} values.",
  "workflow._runtime.mcpServers[].id": "Unique server identifier",
  "workflow._runtime.mcpServers[].transport": "Transport protocol for remote servers. Defaults to \"streamable-http\".",
  "workflow._runtime.mcpServers[].url": "Remote endpoint URL for streamable-http or SSE servers (e.g. \"https://mcp.example.com\")",
  "workflow._runtime.model": "AI model to use for this prompt. Model IDs are harness-specific, so a workflow-level model applies only to steps that run on the workflow's harness; a step on another harness that omits model uses that harness's defaults.models setting. Some harnesses replace a model they don't support with their default and log a warning, while others pass it through and the harness CLI may reject it. 'none' (None (harness default) in the dashboard) passes no model flag, so the harness CLI uses its own configured default model; it is also the out-of-the-box defaults.models value for every harness. Use it as well when you pass the model yourself in additionalArgs (e.g. a custom Bedrock model string). Optional - defaults to the harness's defaults.models setting.",
  "workflow._runtime.preCondition": "Script gate that runs before the prompt. Determines whether to run the prompt, skip it, or stop the workflow. When set at workflow level, all prompts inherit it unless overridden. On a step, null (None in the step properties) disables an inherited pre-condition.",
  "workflow._runtime.preCondition.compareSource": "Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow._runtime.preCondition.env": "Environment map consumed by the script process. Secret references are allowed only as ${secret:NAME} values.",
  "workflow._runtime.preCondition.expected": "Value the compare source is compared against. Omit it to pass when the script exits 0 — there is no boolean form, and 'true'/'false' are not accepted as exit-code values. Omitting it while `compareSource` or `operator` states a comparison is allowed but ignores that comparison and still falls back to exit code 0; the dashboard flags this as a warning rather than refusing the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow._runtime.preCondition.ignoreCase": "Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow._runtime.preCondition.maxRetries": "Maximum number of retry attempts. `-1` means unlimited. 0 means no retries by default, or 1-100 for a specific limit. When onPass or onFail is 'retry' and this field is omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow._runtime.preCondition.mcpLiteralEnvKeys": "Internal provenance for MCP supplied literal env values.",
  "workflow._runtime.preCondition.onFail": "What to do when the pre-condition check fails. 'continue': run the prompt anyway (pre-condition is advisory). 'skipPrompt': skip this prompt and advance the queue (default). 'stopWorkflow': halt execution. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow._runtime.preCondition.onPass": "What to do when the pre-condition check passes (script exits 0 / returns matches). 'continue': run the prompt (default). 'skipPrompt': skip this prompt and advance the queue. 'stopWorkflow': halt execution. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow._runtime.preCondition.operator": "How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow._runtime.preCondition.params": "Values for the preset's declared environment parameters.",
  "workflow._runtime.preCondition.passRetryPrompt": "Template for the prompt sent after the end condition passes and onPass is 'retry'. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource); both prefixes are substituted on a pass retry. If omitted, the step's own prompt is re-sent.",
  "workflow._runtime.preCondition.retryPrompt": "Template for retry prompt. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource). $preCondition:* works in the step and retry prompts; $endCondition:* is only available in the retry prompt.",
  "workflow._runtime.preCondition.returns": "Removed — renamed to `expected`, and 'true'/'false' are no longer mapped onto exit codes. Omit it entirely to pass on exit code 0.",
  "workflow._runtime.preCondition.script": "Shell command or path to script. Relative paths are checked in this order: execution directory, workspace root, `.ctrlyoke/`, then `~/.ctrlyoke/scripts/`.",
  "workflow._runtime.preCondition.shell": "Pin the shell that runs this script's inline text. Used only when `script` is inline text rather than a path to a script file with a known extension. Free-form executable name or path, e.g. \"pwsh\", \"bash\", \"cmd\". Overrides the `terminal.shellExecutable` setting for this one script; falls back to it, then platform auto-detect, when omitted. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow._runtime.preCondition.timeoutSec": "Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow._runtime.preCondition.use": "Name of the workflow condition preset.",
  "workflow._runtime.priorContext": "Controls injection of prior prompt outputs into this prompt's text before sending to the AI. 'all' injects all prior queue prompt outputs; 'previous' injects the immediately preceding queue prompt output; 'none' disables injection; 'finalStepAll' injects all previous final-step pass outputs; 'finalStepPrevious' injects the immediately preceding final-step pass output; { previous: N } injects the last N queue outputs before this prompt; an array of integers ([1, 3]) injects specific prompts by 1-based index; or { workflow, run? } imports resolved output from a completed run of another workflow in this workspace. 'workflow' accepts the workflow's name, workflow key, or key without its timestamp suffix; 'run' is an optional run number or stable run reference. When 'run' is omitted, the workflow's latest completed run is used. Addresses never contain local paths. When omitted, no context is injected. Note: combining with resumeSession:true may duplicate context (accepted limitation). Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow._runtime.priorContext.parent": "Which of the parent workflow's outputs to include, chosen like a same-run priorContext: a keyword, step numbers in the parent's own numbering, or { previous: N }. It does not take another run or a nested { parent }.",
  "workflow._runtime.priorContext.parent.previous": "How many of the most recent earlier outputs to include",
  "workflow._runtime.priorContext.parent[]": "1-based prompt number",
  "workflow._runtime.priorContext.previous": "How many of the most recent earlier outputs to include",
  "workflow._runtime.priorContext.run": "Which run of the workflow to import: its number, or its run reference. Omit it to use the workflow's latest completed run, which moves on as new runs complete. A run named here cannot be deleted while a workflow references it. A string placeholder resolves at dispatch and must become an integer or stable run reference.",
  "workflow._runtime.priorContext.workflow": "The workflow to import from, in this workspace: its workflow key (Copy Workflow Key in the workflow list's context menu), its name, or its key without the timestamp suffix. Names are matched case-insensitively, and a name shared by several workflows is an error at execution, so use the key to be exact.",
  "workflow._runtime.priorContextDetail": "How much prior output to include. 'full' includes the complete bounded transcript; 'summary' includes the authored prompt head, changed files, and text tail. Resolves prompt → workflow. Inline :summary references ($previous:summary, $step:summary:1,3) select summary for that reference. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow._runtime.priorContext[]": "1-based prompt number",
  "workflow._runtime.resumeSession": "Whether this step continues an earlier step's conversation instead of starting a new session. When omitted, a step inherits the workflow's value and a workflow inherits the `defaults.resumeSession` setting (default: true). Without a sessionId, a resuming step continues the most recent earlier step on the same harness, skipping steps that ran on other harnesses; the first step always starts a new session. Set false where each step must start fresh, such as orchestrated loops whose steps are self-contained. Retries continue in the same session by default; set endCondition.resumeSessionOnRetry=false to start a fresh session for each retry. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow._runtime.retryCount": "Number of retry attempts for this prompt",
  "workflow._runtime.rewoundFailure": "Set when a failed step was rewound to pending, so its earlier history stays owned by this queue position.",
  "workflow._runtime.sandbox": "Terminal-command containment, separate from tool approval. `true` turns the harness's sandbox on: terminal commands may write only what `sandboxMode` allows. `false` (the shipped `defaults.sandbox`) turns the harness's sandbox off, overriding a sandbox you enabled in the harness's own settings: Codex gets `-s danger-full-access`, Claude Code `sandbox.enabled: false`, Copilot CLI `--no-sandbox` and Qwen Code `--sandbox=false` with `QWEN_SANDBOX=false`; Antigravity CLI and OpenCode have nothing to turn off. An organization or managed policy that forces a sandbox still wins. `null` (None) passes no sandbox flags, so the harness's own settings apply; with `toolPermissions` mode `none` it hands both axes to the harness. When absent, inherits the workflow, then `defaults.sandbox`. Network access, harness file tools and MCP servers follow each harness's own sandbox policy. Only Codex CLI and Claude Code support `true`: on Copilot CLI, Antigravity CLI, Qwen Code and OpenCode a `true` written in the workflow or step fails the step at launch, while one inherited from `defaults.sandbox` is skipped with a warning and the harness's own settings apply. Not substituted: Permission posture must match the reviewed value.",
  "workflow._runtime.sandboxMode": "How strict `sandbox: true` is. `workspace-write` (the default) lets terminal commands write the workspace roots, approved external roots, temp directories and the harness's own caches. `read-only` lets them write none of the workspace: Codex runs `-s read-only` (which also covers its file edits), and Claude Code denies Bash writes to the workspace roots, while its built-in Write and Edit tools still follow tool permissions. Has no effect unless `sandbox` resolves to `true`. Resolves step → workflow → the `defaults.sandboxMode` setting. Not substituted: Permission posture must match the reviewed value.",
  "workflow._runtime.secrets": "Secret environment-variable names granted to this prompt or workflow. Prompt-level secrets replace workflow-level secrets (no merging). Use null to explicitly disable an inherited grant array; inline !NAME references in prompt text remain authoritative grants. Not substituted: Secret grant approval is keyed to authored grant names.",
  "workflow._runtime.sessionId": "Session ID for resuming CLI conversations. Can be: a string (exact CLI session ID to resume), a number (prompt reference: 1 = use session from first prompt), or the special value \"finalStep\" (resume the session established by the most recent final step execution — works on any prompt, not just the final step itself; on first pass when no final step session exists yet, a new session starts). When omitted and resumeSession=true, automatically resumes previous prompt's session. Working file runtime metadata stores the actual session ID used during execution. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow._runtime.skills": "Portable ctrlyoke prompt attachments. For skills found inside a trusted root, ctrlyoke adds the skill name, path, and description to the prompt so the harness can read the SKILL.md file when it uses the skill; skill files outside trusted roots are read and embedded. This makes workflow skills available on every harness. The Agents & Skills settings page separately manages optional harness-native discovery directories whose behavior varies by harness; native discovery does not determine workflow skills support. Prompt-level skills replace workflow-level skills (no merging). On a step, null (None in the step properties) disables inherited workflow skills; skills declared by the selected agent still attach. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow._runtime.startedAt": "Timestamp when the executor claimed this step for dispatch",
  "workflow._runtime.stepId": "Stable internal identity for this queue step within its run",
  "workflow._runtime.terminalFailure": "Whether a failed member remains terminal for its parallel group. False when a per-step continue policy resolved the failure.",
  "workflow._runtime.terminalStatus": "Terminal state of this prompt. Absent or 'completed' means successful completion. 'noTurnStarted' means the harness handled submitted input without beginning an AI turn. Used to restore the correct visual status after a working file reload.",
  "workflow._runtime.toolPermissions": "Tool permission overrides for this prompt/workflow. Resolves prompt → workflow → the `defaults.toolPermissions` setting. Set mode to 'none' to pass no permission flags and rely entirely on the harness's own local configuration; null behaves the same as mode 'none'. Not substituted: Permission posture must match the reviewed value.",
  "workflow._runtime.toolPermissions.allowedTools": "Tool patterns to allow (used in custom mode). Supported by Copilot CLI, Claude CLI, Qwen Code, OpenCode, and Antigravity. Qwen uses inline granular support. OpenCode delivers permissions through OPENCODE_CONFIG_CONTENT and writes no workspace opencode.json. Antigravity cannot translate web search or subagent tools, or allow a command chain piecemeal. Codex has no allow list, so Allowed Tools are NOT ENFORCED there; its sandbox and approval modes decide what runs.",
  "workflow._runtime.toolPermissions.deniedTools": "Tool patterns to deny (takes precedence over allow list). Supported by Copilot CLI, Claude CLI, Qwen Code, OpenCode, and Antigravity. Qwen uses inline granular support. OpenCode delivers permissions through OPENCODE_CONFIG_CONTENT and writes no workspace opencode.json. Antigravity cannot translate web search, subagent, or list/search denials. Codex enforces only `mcp__<server>__<tool>` entries for MCP servers the workflow attaches, passed as that server's `disabled_tools`; it does NOT ENFORCE shell or other tool patterns.",
  "workflow._runtime.toolPermissions.headlessApprovalTimeoutSec": "Maximum time in seconds to wait for a dashboard response to a headless approval request. Qwen Code may impose a lower limit on older versions.",
  "workflow._runtime.toolPermissions.headlessApprovals": "How a headless step handles a tool approval request. `deny` answers immediately; `ask` publishes a request to connected dashboards and denies if no dashboard can answer. Applies to Claude Code `custom` requests and `auto` judge escalations, Qwen Code approval requests, Codex CLI 0.146.0+ command, file-change and permission requests, Copilot CLI 1.0.112+ ACP requests in `custom` mode, and OpenCode 2.3.0+ plugin requests when using its private standalone server. OpenCode 1 and OpenCode 2 versions before 2.3.0 continue to reject headless approval requests; an explicit `--server` also disables the per-process control channel. Copilot `auto` stays on its assisted-approval path and does not use this ACP channel. No allow-always option is offered.",
  "workflow._runtime.toolPermissions.mode": "Permission mode. 'dangerouslyAllowAll' bypasses all restrictions. 'allowAll' auto-grants all but respects the deny list. 'auto' lets the harness's own safety judge approve or block each request; the deny list always blocks, while the allow list pre-approves tools without limiting what runs. Unsupported harnesses run with custom tool permissions and report a warning. Codex auto review can approve sandbox escalations. 'custom' uses allowedTools + deniedTools. 'none' passes no permission flags at all — it does not deny tools; the harness applies whatever permissions are configured in its own local settings (e.g. ~/.claude/settings.json, Copilot CLI config). Not substituted: This structural field or identity value stays as authored.",
  "workflow.additionalArgs": "Additional CLI flags appended to ctrlyoke's standard argument set. ctrlyoke continues to manage model, permissions, workspace dirs, and session flags normally. Tokens are injected before the tool permission args. Applies to all harnesses (copilot-cli, claude-cli, codex-cli, opencode-cli, qwen-cli, antigravity-cli). Flags are harness-specific, so workflow-level additionalArgs apply only to steps that run on the workflow's harness; a step on another harness that omits additionalArgs uses that harness's defaults.additionalArgs setting. On a step, null (None in the step properties) disables additional args even if the workflow or settings define some. Example: \"--effort high --max-turns 10\"",
  "workflow.agent": "Portable ctrlyoke prompt attachment. Specify ONLY the agent name without file extensions (e.g., 'ctrlyoke-workflow-composer' for file 'ctrlyoke-workflow-composer.agent.md'). ctrlyoke attaches the agent's content to the prompt wrapped in <agentInstructions> tags, so it works the same on every harness. Native harness agent discovery is managed separately in the Agents & Skills settings page and does not determine workflow agent support. On a step, null (None in the step properties) disables the agent inherited from the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow.color": "Optional authored identity colour for this step. Not substituted: This structural field or identity value stays as authored.",
  "workflow.compareSource": "Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.conditions": "Named condition presets that MCP agents may attach to steps by name. Authors define every script; MCP agents can choose a preset but can never supply or override its scripts. Preset scripts that use declared params must quote each value (for example, `\"$BUG_FILE\"`) because values are passed through environment variables. A param name may not collide with a key in that preset's own `env`. Not substituted: Preset definitions and parameter names are author-only contracts.",
  "workflow.conditions.*": "Author-defined condition preset available to MCP steps.",
  "workflow.conditions.*.compareSource": "Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.conditions.*.env": "Environment map consumed by the script process. Secret references are allowed only as ${secret:NAME} values.",
  "workflow.conditions.*.expected": "Value the compare source is compared against. Omit it to pass when the script exits 0 — there is no boolean form, and 'true'/'false' are not accepted as exit-code values. Omitting it while `compareSource` or `operator` states a comparison is allowed but ignores that comparison and still falls back to exit code 0; the dashboard flags this as a warning rather than refusing the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow.conditions.*.ignoreCase": "Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.conditions.*.maxRetries": "Maximum number of retry attempts. `-1` means unlimited. 0 means no retries by default, or 1-100 for a specific limit. When onPass or onFail is 'retry' and this field is omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch. Only allowed when usedAs is endCondition.",
  "workflow.conditions.*.onFail": "Action on failure: continue or stopWorkflow for any; retry is also allowed for endCondition, and skipPrompt for preCondition. Required for any because defaults differ by use; otherwise the condition kind supplies its default.",
  "workflow.conditions.*.onPass": "Action on pass: continue or stopWorkflow for any; retry is also allowed for endCondition, and skipPrompt for preCondition. Default: continue.",
  "workflow.conditions.*.operator": "How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.conditions.*.params": "Environment-variable names whose values MCP agents may supply when attaching this preset. Not substituted: Parameter names are an author-only contract with condition presets.",
  "workflow.conditions.*.passRetryPrompt": "Template for the prompt sent after the end condition passes and onPass is 'retry'. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource); both prefixes are substituted on a pass retry. If omitted, the step's own prompt is re-sent. Only allowed when usedAs is endCondition.",
  "workflow.conditions.*.resumeSessionOnRetry": "Whether retries continue in the same session. Default: true (retries resume the existing session for context continuity). Set to false to start a fresh session for each retry. Only allowed when usedAs is endCondition.",
  "workflow.conditions.*.retryPrompt": "Template for retry prompt. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource). $preCondition:* works in the step and retry prompts; $endCondition:* is only available in the retry prompt. Only allowed when usedAs is endCondition.",
  "workflow.conditions.*.returns": "Removed — renamed to `expected`, and 'true'/'false' are no longer mapped onto exit codes. Omit it entirely to pass on exit code 0.",
  "workflow.conditions.*.script": "Shell command or path to script. Relative paths are checked in this order: execution directory, workspace root, `.ctrlyoke/`, then `~/.ctrlyoke/scripts/`.",
  "workflow.conditions.*.shell": "Pin the shell that runs this script's inline text. Used only when `script` is inline text rather than a path to a script file with a known extension. Free-form executable name or path, e.g. \"pwsh\", \"bash\", \"cmd\". Overrides the `terminal.shellExecutable` setting for this one script; falls back to it, then platform auto-detect, when omitted. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow.conditions.*.timeoutSec": "Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.conditions.*.usedAs": "Where this preset may be used: endCondition, preCondition, or any (end condition, pre-condition, or script step).",
  "workflow.enabled": "Whether this step executes. A whole-value {{name}} placeholder is coerced to boolean and validated at run start.",
  "workflow.endCondition": "End condition validation to run after this prompt completes. On a step, null (None in the step properties) disables the inherited workflow end condition, even if the workflow defines one. Omitting this field inherits the workflow-level end condition (if any).",
  "workflow.endCondition.compareSource": "Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.endCondition.env": "Environment map consumed by the script process. Secret references are allowed only as ${secret:NAME} values.",
  "workflow.endCondition.expected": "Value the compare source is compared against. Omit it to pass when the script exits 0 — there is no boolean form, and 'true'/'false' are not accepted as exit-code values. Omitting it while `compareSource` or `operator` states a comparison is allowed but ignores that comparison and still falls back to exit code 0; the dashboard flags this as a warning rather than refusing the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow.endCondition.ignoreCase": "Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.endCondition.maxRetries": "Maximum number of retry attempts. `-1` means unlimited. 0 means no retries by default, or 1-100 for a specific limit. When onPass or onFail is 'retry' and this field is omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.endCondition.mcpLiteralEnvKeys": "Internal provenance for MCP supplied literal env values.",
  "workflow.endCondition.onFail": "What to do when end condition fails. 'retry': re-run the AI prompt (up to maxRetries times); if retryPrompt is omitted, a fallback prompt includes the expected and actual values and script output. When maxRetries is omitted, one retry is allowed. 'continue': advance to the next step even if validation fails. 'stopWorkflow': halt execution at the first failure, even when retryPrompt is set. When onFail is omitted, a retryPrompt with a non-zero maxRetries (on the condition or in defaults.endCondition.maxRetries) retries before stopping; without one the workflow stops. An explicit onFail always wins over retryPrompt. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.endCondition.onPass": "What to do when the end condition passes. 'continue': advance to the next step (default). 'retry': re-run the step's prompt while the condition keeps passing, up to maxRetries; exhausting the retries advances to the next step. A failure during the loop is handled by onFail. 'stopWorkflow': halt execution immediately. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.endCondition.operator": "How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.endCondition.params": "Values for the preset's declared environment parameters.",
  "workflow.endCondition.passRetryPrompt": "Template for the prompt sent after the end condition passes and onPass is 'retry'. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource); both prefixes are substituted on a pass retry. If omitted, the step's own prompt is re-sent.",
  "workflow.endCondition.resumeSessionOnRetry": "Whether retries continue in the same session. Default: true (retries resume the existing session for context continuity). Set to false to start a fresh session for each retry.",
  "workflow.endCondition.retryPrompt": "Template for retry prompt. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource). $preCondition:* works in the step and retry prompts; $endCondition:* is only available in the retry prompt.",
  "workflow.endCondition.returns": "Removed — renamed to `expected`, and 'true'/'false' are no longer mapped onto exit codes. Omit it entirely to pass on exit code 0.",
  "workflow.endCondition.script": "Shell command or path to script. Relative paths are checked in this order: execution directory, workspace root, `.ctrlyoke/`, then `~/.ctrlyoke/scripts/`.",
  "workflow.endCondition.shell": "Pin the shell that runs this script's inline text. Used only when `script` is inline text rather than a path to a script file with a known extension. Free-form executable name or path, e.g. \"pwsh\", \"bash\", \"cmd\". Overrides the `terminal.shellExecutable` setting for this one script; falls back to it, then platform auto-detect, when omitted. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow.endCondition.timeoutSec": "Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.endCondition.use": "Name of the workflow condition preset.",
  "workflow.env": "Environment map consumed by the script process. Secret references are allowed only as ${secret:NAME} values.",
  "workflow.errorBehavior": "Internal-error policy for every step phase: pre-conditions, prompts/harnesses, end-conditions, and script steps. Resolves prompt → workflow → the `defaults.errorBehavior` setting. Worktree setup is outside this policy: setup runs before any step is in flight, so a non-succeeded setup blocks the worktree and the next Run is the recovery gesture. Use null to explicitly disable an inherited policy.",
  "workflow.errorBehavior.maxRetries": "Maximum retry attempts when onError is retry or retryPhase. When omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.errorBehavior.onError": "What to do when a step phase cannot run or otherwise encounters an internal error. 'stopWorkflow': fail the step and stop the workflow (default). 'retry': re-run the whole step from its pre-condition, starting a fresh harness session; a harness error while sending an end-condition retry prompt also restarts the whole step. 'retryPhase': re-run only the phase that errored — an errored end-condition re-runs just its script against the existing response without another AI call, and a failed prompt is re-sent in a fresh harness session without re-running the pre-condition; if an end-condition retry prompt send fails, that retry prompt is resent in the existing session when available, otherwise a fresh session. For pre-conditions and script steps, retryPhase behaves like retry. 'continue': proceed as if the phase had not errored and record a warning. Each phase keeps its own retry count. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.errorBehavior.retryDelaySec": "Delay before retrying, in seconds. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.executionMode": "Where this step runs. 'interactive' uses a live PTY/TUI; 'headless' runs in the background with output in the Output panel. Pre/end-condition scripts always run headless. Omitting this field inherits the workflow/global default. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.expected": "Value the compare source is compared against. Omit it to pass when the script exits 0 — there is no boolean form, and 'true'/'false' are not accepted as exit-code values. Omitting it while `compareSource` or `operator` states a comparison is allowed but ignores that comparison and still falls back to exit code 0; the dashboard flags this as a warning rather than refusing the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow.finalStep": "A step that always runs after all queued prompts complete. Can be an AI prompt or a script step. If mcpServers includes \"ctrlyoke\" and the finalStep appends prompts, those prompts run before finalStep executes again. Working files store resolved harness/model/session metadata on finalStep._runtime; workflow phase/status remains in the root _runtime.finalStep block.",
  "workflow.finalStep._runtime": "Per-prompt runtime execution metadata (optional, added automatically during execution). Not substituted: This structural field or identity value stays as authored.",
  "workflow.finalStep._runtime.additionalArgs": "Additional CLI flags appended to ctrlyoke's standard argument set. ctrlyoke continues to manage model, permissions, workspace dirs, and session flags normally. Tokens are injected before the tool permission args. Applies to all harnesses (copilot-cli, claude-cli, codex-cli, opencode-cli, qwen-cli, antigravity-cli). Flags are harness-specific, so workflow-level additionalArgs apply only to steps that run on the workflow's harness; a step on another harness that omits additionalArgs uses that harness's defaults.additionalArgs setting. On a step, null (None in the step properties) disables additional args even if the workflow or settings define some. Example: \"--effort high --max-turns 10\"",
  "workflow.finalStep._runtime.agent": "Portable ctrlyoke prompt attachment. Specify ONLY the agent name without file extensions (e.g., 'ctrlyoke-workflow-composer' for file 'ctrlyoke-workflow-composer.agent.md'). ctrlyoke attaches the agent's content to the prompt wrapped in <agentInstructions> tags, so it works the same on every harness. Native harness agent discovery is managed separately in the Agents & Skills settings page and does not determine workflow agent support. On a step, null (None in the step properties) disables the agent inherited from the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow.finalStep._runtime.childRunRef": "Run reference of the child run, used to locate its output and history.",
  "workflow.finalStep._runtime.childWorkflowKey": "Lineage key of the child run.",
  "workflow.finalStep._runtime.completedAt": "Timestamp when this prompt completed execution (set for all terminal states, not just successful completion)",
  "workflow.finalStep._runtime.contextWindowSize": "Context window size in tokens, captured from the last completed output",
  "workflow.finalStep._runtime.contextWindowUsed": "Context window tokens in use, captured from the last completed output",
  "workflow.finalStep._runtime.elapsed": "Completed prompt duration in seconds",
  "workflow.finalStep._runtime.endCondition": "End condition validation to run after this prompt completes. On a step, null (None in the step properties) disables the inherited workflow end condition, even if the workflow defines one. Omitting this field inherits the workflow-level end condition (if any).",
  "workflow.finalStep._runtime.endCondition.compareSource": "Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.finalStep._runtime.endCondition.env": "Environment map consumed by the script process. Secret references are allowed only as ${secret:NAME} values.",
  "workflow.finalStep._runtime.endCondition.expected": "Value the compare source is compared against. Omit it to pass when the script exits 0 — there is no boolean form, and 'true'/'false' are not accepted as exit-code values. Omitting it while `compareSource` or `operator` states a comparison is allowed but ignores that comparison and still falls back to exit code 0; the dashboard flags this as a warning rather than refusing the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow.finalStep._runtime.endCondition.ignoreCase": "Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.finalStep._runtime.endCondition.maxRetries": "Maximum number of retry attempts. `-1` means unlimited. 0 means no retries by default, or 1-100 for a specific limit. When onPass or onFail is 'retry' and this field is omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.finalStep._runtime.endCondition.mcpLiteralEnvKeys": "Internal provenance for MCP supplied literal env values.",
  "workflow.finalStep._runtime.endCondition.onFail": "What to do when end condition fails. 'retry': re-run the AI prompt (up to maxRetries times); if retryPrompt is omitted, a fallback prompt includes the expected and actual values and script output. When maxRetries is omitted, one retry is allowed. 'continue': advance to the next step even if validation fails. 'stopWorkflow': halt execution at the first failure, even when retryPrompt is set. When onFail is omitted, a retryPrompt with a non-zero maxRetries (on the condition or in defaults.endCondition.maxRetries) retries before stopping; without one the workflow stops. An explicit onFail always wins over retryPrompt. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.finalStep._runtime.endCondition.onPass": "What to do when the end condition passes. 'continue': advance to the next step (default). 'retry': re-run the step's prompt while the condition keeps passing, up to maxRetries; exhausting the retries advances to the next step. A failure during the loop is handled by onFail. 'stopWorkflow': halt execution immediately. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.finalStep._runtime.endCondition.operator": "How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.finalStep._runtime.endCondition.params": "Values for the preset's declared environment parameters.",
  "workflow.finalStep._runtime.endCondition.passRetryPrompt": "Template for the prompt sent after the end condition passes and onPass is 'retry'. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource); both prefixes are substituted on a pass retry. If omitted, the step's own prompt is re-sent.",
  "workflow.finalStep._runtime.endCondition.resumeSessionOnRetry": "Whether retries continue in the same session. Default: true (retries resume the existing session for context continuity). Set to false to start a fresh session for each retry.",
  "workflow.finalStep._runtime.endCondition.retryPrompt": "Template for retry prompt. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource). $preCondition:* works in the step and retry prompts; $endCondition:* is only available in the retry prompt.",
  "workflow.finalStep._runtime.endCondition.returns": "Removed — renamed to `expected`, and 'true'/'false' are no longer mapped onto exit codes. Omit it entirely to pass on exit code 0.",
  "workflow.finalStep._runtime.endCondition.script": "Shell command or path to script. Relative paths are checked in this order: execution directory, workspace root, `.ctrlyoke/`, then `~/.ctrlyoke/scripts/`.",
  "workflow.finalStep._runtime.endCondition.shell": "Pin the shell that runs this script's inline text. Used only when `script` is inline text rather than a path to a script file with a known extension. Free-form executable name or path, e.g. \"pwsh\", \"bash\", \"cmd\". Overrides the `terminal.shellExecutable` setting for this one script; falls back to it, then platform auto-detect, when omitted. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow.finalStep._runtime.endCondition.timeoutSec": "Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.finalStep._runtime.endCondition.use": "Name of the workflow condition preset.",
  "workflow.finalStep._runtime.errorBehavior": "Internal-error policy for every step phase: pre-conditions, prompts/harnesses, end-conditions, and script steps. Resolves prompt → workflow → the `defaults.errorBehavior` setting. Worktree setup is outside this policy: setup runs before any step is in flight, so a non-succeeded setup blocks the worktree and the next Run is the recovery gesture. Use null to explicitly disable an inherited policy.",
  "workflow.finalStep._runtime.errorBehavior.maxRetries": "Maximum retry attempts when onError is retry or retryPhase. When omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.finalStep._runtime.errorBehavior.onError": "What to do when a step phase cannot run or otherwise encounters an internal error. 'stopWorkflow': fail the step and stop the workflow (default). 'retry': re-run the whole step from its pre-condition, starting a fresh harness session; a harness error while sending an end-condition retry prompt also restarts the whole step. 'retryPhase': re-run only the phase that errored — an errored end-condition re-runs just its script against the existing response without another AI call, and a failed prompt is re-sent in a fresh harness session without re-running the pre-condition; if an end-condition retry prompt send fails, that retry prompt is resent in the existing session when available, otherwise a fresh session. For pre-conditions and script steps, retryPhase behaves like retry. 'continue': proceed as if the phase had not errored and record a warning. Each phase keeps its own retry count. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.finalStep._runtime.errorBehavior.retryDelaySec": "Delay before retrying, in seconds. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.finalStep._runtime.executionMode": "Where this step runs. 'interactive' uses a live PTY/TUI; 'headless' runs in the background with output in the Output panel. Pre/end-condition scripts always run headless. Omitting this field inherits the workflow/global default. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.finalStep._runtime.failureKind": "Structured classification of the last failure for this step.",
  "workflow.finalStep._runtime.failureMessage": "Human-readable message describing the last harness/session failure.",
  "workflow.finalStep._runtime.harness": "Harness to use for this prompt. Determines which AI CLI executes the prompt. Optional - defaults to the `defaults.harness` setting.",
  "workflow.finalStep._runtime.hooks": "User-defined hooks run alongside ctrlyoke's completion-detection hooks. Supported events vary by harness; unsupported events are silently skipped.",
  "workflow.finalStep._runtime.hooks[].command": "Command to execute. Resolved relative to workspace root if not absolute.",
  "workflow.finalStep._runtime.hooks[].env": "Each hook receives only its own env values, merged over the harness environment when it runs. These values are not added to the harness process environment, but are written to a per-step temp file readable by the local user, so they are not hidden from a model with shell access. Secret references are allowed only as ${secret:NAME} values.",
  "workflow.finalStep._runtime.hooks[].event": "Logical hook event. Unsupported events for the active harness are silently skipped. 'stop' maps to Stop (Claude/Qwen/Antigravity), Stop (Codex), agentStop (Copilot). 'notification' maps to Notification (Claude/Qwen), notification (Copilot), and is n/a for Codex/Antigravity/OpenCode.",
  "workflow.finalStep._runtime.hooks[].timeoutSec": "Maximum time a user hook may run, in seconds. Applied by Copilot, Claude Code, Codex, Qwen Code, Antigravity, and OpenCode; harnesses that do not support per-hook timeouts use their own limit.",
  "workflow.finalStep._runtime.mcpServers": "MCP servers to attach to the harness for this prompt/workflow. Registry IDs resolve against ctrlyoke's managed MCP registry. Include \"ctrlyoke\" to let the harness append steps through ctrlyoke's MCP server (a dynamic workflow). Use /mcp:<server-id> in the prompt to force-attach a managed server; an inline reference wins over null, which otherwise explicitly disables inherited servers. Not substituted: Entries launch programs and carry authored secret grants.",
  "workflow.finalStep._runtime.mcpServers[]": "A well-known MCP server ID, a user-defined server configuration, or the built-in `ctrlyoke` server with optional deniedTools. For the built-in server, deniedTools lists bare tool names to disable (for example, [\"append_step\"]).",
  "workflow.finalStep._runtime.mcpServers[].args": "Arguments to pass to the command (stdio servers only)",
  "workflow.finalStep._runtime.mcpServers[].autoApprove": "Tools to auto-approve from this MCP server: true = all tools, string[] = tool names. For Copilot CLI, server IDs must not match built-in permission kinds or contain whitespace, parentheses, or commas, and tool names must not contain parentheses or commas.",
  "workflow.finalStep._runtime.mcpServers[].command": "Command to run the MCP server process (stdio servers, e.g. \"npx\" or \"node\")",
  "workflow.finalStep._runtime.mcpServers[].deniedTools": "Tool names from this server to deny at execution time. Use bare tool names without the mcp__<serverid>__ prefix (e.g. [\"append_step\"]). Translated to mcp__<id>__<tool> deny patterns and merged into the harness permission args. Supported on harnesses that accept tool deny patterns.",
  "workflow.finalStep._runtime.mcpServers[].description": "Human-readable description shown in MCP Manager. ctrlyoke-only metadata — deliberately omitted by every harness export path so it never leaks an unrecognized key into an external tool's native config file.",
  "workflow.finalStep._runtime.mcpServers[].env": "Environment variables for the server process (stdio servers only)",
  "workflow.finalStep._runtime.mcpServers[].headers": "HTTP headers to send with every request (remote servers only, e.g. { \"Authorization\": \"Bearer token\" }). Secret references are allowed as ${secret:NAME} values.",
  "workflow.finalStep._runtime.mcpServers[].id": "Unique server identifier",
  "workflow.finalStep._runtime.mcpServers[].transport": "Transport protocol for remote servers. Defaults to \"streamable-http\".",
  "workflow.finalStep._runtime.mcpServers[].url": "Remote endpoint URL for streamable-http or SSE servers (e.g. \"https://mcp.example.com\")",
  "workflow.finalStep._runtime.model": "AI model to use for this prompt. Model IDs are harness-specific, so a workflow-level model applies only to steps that run on the workflow's harness; a step on another harness that omits model uses that harness's defaults.models setting. Some harnesses replace a model they don't support with their default and log a warning, while others pass it through and the harness CLI may reject it. 'none' (None (harness default) in the dashboard) passes no model flag, so the harness CLI uses its own configured default model; it is also the out-of-the-box defaults.models value for every harness. Use it as well when you pass the model yourself in additionalArgs (e.g. a custom Bedrock model string). Optional - defaults to the harness's defaults.models setting.",
  "workflow.finalStep._runtime.preCondition": "Script gate that runs before the prompt. Determines whether to run the prompt, skip it, or stop the workflow. When set at workflow level, all prompts inherit it unless overridden. On a step, null (None in the step properties) disables an inherited pre-condition.",
  "workflow.finalStep._runtime.preCondition.compareSource": "Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.finalStep._runtime.preCondition.env": "Environment map consumed by the script process. Secret references are allowed only as ${secret:NAME} values.",
  "workflow.finalStep._runtime.preCondition.expected": "Value the compare source is compared against. Omit it to pass when the script exits 0 — there is no boolean form, and 'true'/'false' are not accepted as exit-code values. Omitting it while `compareSource` or `operator` states a comparison is allowed but ignores that comparison and still falls back to exit code 0; the dashboard flags this as a warning rather than refusing the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow.finalStep._runtime.preCondition.ignoreCase": "Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.finalStep._runtime.preCondition.maxRetries": "Maximum number of retry attempts. `-1` means unlimited. 0 means no retries by default, or 1-100 for a specific limit. When onPass or onFail is 'retry' and this field is omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.finalStep._runtime.preCondition.mcpLiteralEnvKeys": "Internal provenance for MCP supplied literal env values.",
  "workflow.finalStep._runtime.preCondition.onFail": "What to do when the pre-condition check fails. 'continue': run the prompt anyway (pre-condition is advisory). 'skipPrompt': skip this prompt and advance the queue (default). 'stopWorkflow': halt execution. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.finalStep._runtime.preCondition.onPass": "What to do when the pre-condition check passes (script exits 0 / returns matches). 'continue': run the prompt (default). 'skipPrompt': skip this prompt and advance the queue. 'stopWorkflow': halt execution. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.finalStep._runtime.preCondition.operator": "How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.finalStep._runtime.preCondition.params": "Values for the preset's declared environment parameters.",
  "workflow.finalStep._runtime.preCondition.passRetryPrompt": "Template for the prompt sent after the end condition passes and onPass is 'retry'. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource); both prefixes are substituted on a pass retry. If omitted, the step's own prompt is re-sent.",
  "workflow.finalStep._runtime.preCondition.retryPrompt": "Template for retry prompt. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource). $preCondition:* works in the step and retry prompts; $endCondition:* is only available in the retry prompt.",
  "workflow.finalStep._runtime.preCondition.returns": "Removed — renamed to `expected`, and 'true'/'false' are no longer mapped onto exit codes. Omit it entirely to pass on exit code 0.",
  "workflow.finalStep._runtime.preCondition.script": "Shell command or path to script. Relative paths are checked in this order: execution directory, workspace root, `.ctrlyoke/`, then `~/.ctrlyoke/scripts/`.",
  "workflow.finalStep._runtime.preCondition.shell": "Pin the shell that runs this script's inline text. Used only when `script` is inline text rather than a path to a script file with a known extension. Free-form executable name or path, e.g. \"pwsh\", \"bash\", \"cmd\". Overrides the `terminal.shellExecutable` setting for this one script; falls back to it, then platform auto-detect, when omitted. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow.finalStep._runtime.preCondition.timeoutSec": "Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.finalStep._runtime.preCondition.use": "Name of the workflow condition preset.",
  "workflow.finalStep._runtime.priorContext": "Controls injection of prior prompt outputs into this prompt's text before sending to the AI. 'all' injects all prior queue prompt outputs; 'previous' injects the immediately preceding queue prompt output; 'none' disables injection; 'finalStepAll' injects all previous final-step pass outputs; 'finalStepPrevious' injects the immediately preceding final-step pass output; { previous: N } injects the last N queue outputs before this prompt; an array of integers ([1, 3]) injects specific prompts by 1-based index; or { workflow, run? } imports resolved output from a completed run of another workflow in this workspace. 'workflow' accepts the workflow's name, workflow key, or key without its timestamp suffix; 'run' is an optional run number or stable run reference. When 'run' is omitted, the workflow's latest completed run is used. Addresses never contain local paths. When omitted, no context is injected. Note: combining with resumeSession:true may duplicate context (accepted limitation). Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow.finalStep._runtime.priorContext.parent": "Which of the parent workflow's outputs to include, chosen like a same-run priorContext: a keyword, step numbers in the parent's own numbering, or { previous: N }. It does not take another run or a nested { parent }.",
  "workflow.finalStep._runtime.priorContext.parent.previous": "How many of the most recent earlier outputs to include",
  "workflow.finalStep._runtime.priorContext.parent[]": "1-based prompt number",
  "workflow.finalStep._runtime.priorContext.previous": "How many of the most recent earlier outputs to include",
  "workflow.finalStep._runtime.priorContext.run": "Which run of the workflow to import: its number, or its run reference. Omit it to use the workflow's latest completed run, which moves on as new runs complete. A run named here cannot be deleted while a workflow references it. A string placeholder resolves at dispatch and must become an integer or stable run reference.",
  "workflow.finalStep._runtime.priorContext.workflow": "The workflow to import from, in this workspace: its workflow key (Copy Workflow Key in the workflow list's context menu), its name, or its key without the timestamp suffix. Names are matched case-insensitively, and a name shared by several workflows is an error at execution, so use the key to be exact.",
  "workflow.finalStep._runtime.priorContextDetail": "How much prior output to include. 'full' includes the complete bounded transcript; 'summary' includes the authored prompt head, changed files, and text tail. Resolves prompt → workflow. Inline :summary references ($previous:summary, $step:summary:1,3) select summary for that reference. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.finalStep._runtime.priorContext[]": "1-based prompt number",
  "workflow.finalStep._runtime.resolvedWorkflowPath": "Absolute path the workflow reference resolved to when the child launched.",
  "workflow.finalStep._runtime.resumeSession": "Whether this step continues an earlier step's conversation instead of starting a new session. When omitted, a step inherits the workflow's value and a workflow inherits the `defaults.resumeSession` setting (default: true). Without a sessionId, a resuming step continues the most recent earlier step on the same harness, skipping steps that ran on other harnesses; the first step always starts a new session. Set false where each step must start fresh, such as orchestrated loops whose steps are self-contained. Retries continue in the same session by default; set endCondition.resumeSessionOnRetry=false to start a fresh session for each retry. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.finalStep._runtime.retryCount": "Number of retry attempts for this prompt",
  "workflow.finalStep._runtime.rewoundFailure": "Set when a failed step was rewound to pending, so its earlier history stays owned by this queue position.",
  "workflow.finalStep._runtime.sandbox": "Terminal-command containment, separate from tool approval. `true` turns the harness's sandbox on: terminal commands may write only what `sandboxMode` allows. `false` (the shipped `defaults.sandbox`) turns the harness's sandbox off, overriding a sandbox you enabled in the harness's own settings: Codex gets `-s danger-full-access`, Claude Code `sandbox.enabled: false`, Copilot CLI `--no-sandbox` and Qwen Code `--sandbox=false` with `QWEN_SANDBOX=false`; Antigravity CLI and OpenCode have nothing to turn off. An organization or managed policy that forces a sandbox still wins. `null` (None) passes no sandbox flags, so the harness's own settings apply; with `toolPermissions` mode `none` it hands both axes to the harness. When absent, inherits the workflow, then `defaults.sandbox`. Network access, harness file tools and MCP servers follow each harness's own sandbox policy. Only Codex CLI and Claude Code support `true`: on Copilot CLI, Antigravity CLI, Qwen Code and OpenCode a `true` written in the workflow or step fails the step at launch, while one inherited from `defaults.sandbox` is skipped with a warning and the harness's own settings apply. Not substituted: Permission posture must match the reviewed value.",
  "workflow.finalStep._runtime.sandboxMode": "How strict `sandbox: true` is. `workspace-write` (the default) lets terminal commands write the workspace roots, approved external roots, temp directories and the harness's own caches. `read-only` lets them write none of the workspace: Codex runs `-s read-only` (which also covers its file edits), and Claude Code denies Bash writes to the workspace roots, while its built-in Write and Edit tools still follow tool permissions. Has no effect unless `sandbox` resolves to `true`. Resolves step → workflow → the `defaults.sandboxMode` setting. Not substituted: Permission posture must match the reviewed value.",
  "workflow.finalStep._runtime.secrets": "Secret environment-variable names granted to this prompt or workflow. Prompt-level secrets replace workflow-level secrets (no merging). Use null to explicitly disable an inherited grant array; inline !NAME references in prompt text remain authoritative grants. Not substituted: Secret grant approval is keyed to authored grant names.",
  "workflow.finalStep._runtime.sessionId": "Session ID for resuming CLI conversations. Can be: a string (exact CLI session ID to resume), a number (prompt reference: 1 = use session from first prompt), or the special value \"finalStep\" (resume the session established by the most recent final step execution — works on any prompt, not just the final step itself; on first pass when no final step session exists yet, a new session starts). When omitted and resumeSession=true, automatically resumes previous prompt's session. Working file runtime metadata stores the actual session ID used during execution. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow.finalStep._runtime.skills": "Portable ctrlyoke prompt attachments. For skills found inside a trusted root, ctrlyoke adds the skill name, path, and description to the prompt so the harness can read the SKILL.md file when it uses the skill; skill files outside trusted roots are read and embedded. This makes workflow skills available on every harness. The Agents & Skills settings page separately manages optional harness-native discovery directories whose behavior varies by harness; native discovery does not determine workflow skills support. Prompt-level skills replace workflow-level skills (no merging). On a step, null (None in the step properties) disables inherited workflow skills; skills declared by the selected agent still attach. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow.finalStep._runtime.startedAt": "Timestamp when the executor claimed this step for dispatch",
  "workflow.finalStep._runtime.stepId": "Stable internal identity for this queue step within its run",
  "workflow.finalStep._runtime.terminalFailure": "Whether a failed member remains terminal for its parallel group. False when a per-step continue policy resolved the failure.",
  "workflow.finalStep._runtime.terminalStatus": "Terminal state of this prompt. Absent or 'completed' means successful completion. 'noTurnStarted' means the harness handled submitted input without beginning an AI turn. Used to restore the correct visual status after a working file reload.",
  "workflow.finalStep._runtime.toolPermissions": "Tool permission overrides for this prompt/workflow. Resolves prompt → workflow → the `defaults.toolPermissions` setting. Set mode to 'none' to pass no permission flags and rely entirely on the harness's own local configuration; null behaves the same as mode 'none'. Not substituted: Permission posture must match the reviewed value.",
  "workflow.finalStep._runtime.toolPermissions.allowedTools": "Tool patterns to allow (used in custom mode). Supported by Copilot CLI, Claude CLI, Qwen Code, OpenCode, and Antigravity. Qwen uses inline granular support. OpenCode delivers permissions through OPENCODE_CONFIG_CONTENT and writes no workspace opencode.json. Antigravity cannot translate web search or subagent tools, or allow a command chain piecemeal. Codex has no allow list, so Allowed Tools are NOT ENFORCED there; its sandbox and approval modes decide what runs.",
  "workflow.finalStep._runtime.toolPermissions.deniedTools": "Tool patterns to deny (takes precedence over allow list). Supported by Copilot CLI, Claude CLI, Qwen Code, OpenCode, and Antigravity. Qwen uses inline granular support. OpenCode delivers permissions through OPENCODE_CONFIG_CONTENT and writes no workspace opencode.json. Antigravity cannot translate web search, subagent, or list/search denials. Codex enforces only `mcp__<server>__<tool>` entries for MCP servers the workflow attaches, passed as that server's `disabled_tools`; it does NOT ENFORCE shell or other tool patterns.",
  "workflow.finalStep._runtime.toolPermissions.headlessApprovalTimeoutSec": "Maximum time in seconds to wait for a dashboard response to a headless approval request. Qwen Code may impose a lower limit on older versions.",
  "workflow.finalStep._runtime.toolPermissions.headlessApprovals": "How a headless step handles a tool approval request. `deny` answers immediately; `ask` publishes a request to connected dashboards and denies if no dashboard can answer. Applies to Claude Code `custom` requests and `auto` judge escalations, Qwen Code approval requests, Codex CLI 0.146.0+ command, file-change and permission requests, Copilot CLI 1.0.112+ ACP requests in `custom` mode, and OpenCode 2.3.0+ plugin requests when using its private standalone server. OpenCode 1 and OpenCode 2 versions before 2.3.0 continue to reject headless approval requests; an explicit `--server` also disables the per-process control channel. Copilot `auto` stays on its assisted-approval path and does not use this ACP channel. No allow-always option is offered.",
  "workflow.finalStep._runtime.toolPermissions.mode": "Permission mode. 'dangerouslyAllowAll' bypasses all restrictions. 'allowAll' auto-grants all but respects the deny list. 'auto' lets the harness's own safety judge approve or block each request; the deny list always blocks, while the allow list pre-approves tools without limiting what runs. Unsupported harnesses run with custom tool permissions and report a warning. Codex auto review can approve sandbox escalations. 'custom' uses allowedTools + deniedTools. 'none' passes no permission flags at all — it does not deny tools; the harness applies whatever permissions are configured in its own local settings (e.g. ~/.claude/settings.json, Copilot CLI config). Not substituted: This structural field or identity value stays as authored.",
  "workflow.finalStep.additionalArgs": "Additional CLI flags appended to ctrlyoke's standard argument set. ctrlyoke continues to manage model, permissions, workspace dirs, and session flags normally. Tokens are injected before the tool permission args. Applies to all harnesses (copilot-cli, claude-cli, codex-cli, opencode-cli, qwen-cli, antigravity-cli). Flags are harness-specific, so workflow-level additionalArgs apply only to steps that run on the workflow's harness; a step on another harness that omits additionalArgs uses that harness's defaults.additionalArgs setting. On a step, null (None in the step properties) disables additional args even if the workflow or settings define some. Example: \"--effort high --max-turns 10\"",
  "workflow.finalStep.agent": "Portable ctrlyoke prompt attachment. Specify ONLY the agent name without file extensions (e.g., 'ctrlyoke-workflow-composer' for file 'ctrlyoke-workflow-composer.agent.md'). ctrlyoke attaches the agent's content to the prompt wrapped in <agentInstructions> tags, so it works the same on every harness. Native harness agent discovery is managed separately in the Agents & Skills settings page and does not determine workflow agent support. On a step, null (None in the step properties) disables the agent inherited from the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow.finalStep.color": "Optional authored identity colour for this step. Not substituted: This structural field or identity value stays as authored.",
  "workflow.finalStep.compareSource": "Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.finalStep.enabled": "Whether this step executes. A whole-value {{name}} placeholder is coerced to boolean and validated at run start.",
  "workflow.finalStep.endCondition": "End condition validation to run after this prompt completes. On a step, null (None in the step properties) disables the inherited workflow end condition, even if the workflow defines one. Omitting this field inherits the workflow-level end condition (if any).",
  "workflow.finalStep.endCondition.compareSource": "Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.finalStep.endCondition.env": "Environment map consumed by the script process. Secret references are allowed only as ${secret:NAME} values.",
  "workflow.finalStep.endCondition.expected": "Value the compare source is compared against. Omit it to pass when the script exits 0 — there is no boolean form, and 'true'/'false' are not accepted as exit-code values. Omitting it while `compareSource` or `operator` states a comparison is allowed but ignores that comparison and still falls back to exit code 0; the dashboard flags this as a warning rather than refusing the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow.finalStep.endCondition.ignoreCase": "Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.finalStep.endCondition.maxRetries": "Maximum number of retry attempts. `-1` means unlimited. 0 means no retries by default, or 1-100 for a specific limit. When onPass or onFail is 'retry' and this field is omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.finalStep.endCondition.mcpLiteralEnvKeys": "Internal provenance for MCP supplied literal env values.",
  "workflow.finalStep.endCondition.onFail": "What to do when end condition fails. 'retry': re-run the AI prompt (up to maxRetries times); if retryPrompt is omitted, a fallback prompt includes the expected and actual values and script output. When maxRetries is omitted, one retry is allowed. 'continue': advance to the next step even if validation fails. 'stopWorkflow': halt execution at the first failure, even when retryPrompt is set. When onFail is omitted, a retryPrompt with a non-zero maxRetries (on the condition or in defaults.endCondition.maxRetries) retries before stopping; without one the workflow stops. An explicit onFail always wins over retryPrompt. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.finalStep.endCondition.onPass": "What to do when the end condition passes. 'continue': advance to the next step (default). 'retry': re-run the step's prompt while the condition keeps passing, up to maxRetries; exhausting the retries advances to the next step. A failure during the loop is handled by onFail. 'stopWorkflow': halt execution immediately. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.finalStep.endCondition.operator": "How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.finalStep.endCondition.params": "Values for the preset's declared environment parameters.",
  "workflow.finalStep.endCondition.passRetryPrompt": "Template for the prompt sent after the end condition passes and onPass is 'retry'. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource); both prefixes are substituted on a pass retry. If omitted, the step's own prompt is re-sent.",
  "workflow.finalStep.endCondition.resumeSessionOnRetry": "Whether retries continue in the same session. Default: true (retries resume the existing session for context continuity). Set to false to start a fresh session for each retry.",
  "workflow.finalStep.endCondition.retryPrompt": "Template for retry prompt. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource). $preCondition:* works in the step and retry prompts; $endCondition:* is only available in the retry prompt.",
  "workflow.finalStep.endCondition.returns": "Removed — renamed to `expected`, and 'true'/'false' are no longer mapped onto exit codes. Omit it entirely to pass on exit code 0.",
  "workflow.finalStep.endCondition.script": "Shell command or path to script. Relative paths are checked in this order: execution directory, workspace root, `.ctrlyoke/`, then `~/.ctrlyoke/scripts/`.",
  "workflow.finalStep.endCondition.shell": "Pin the shell that runs this script's inline text. Used only when `script` is inline text rather than a path to a script file with a known extension. Free-form executable name or path, e.g. \"pwsh\", \"bash\", \"cmd\". Overrides the `terminal.shellExecutable` setting for this one script; falls back to it, then platform auto-detect, when omitted. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow.finalStep.endCondition.timeoutSec": "Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.finalStep.endCondition.use": "Name of the workflow condition preset.",
  "workflow.finalStep.env": "Environment map consumed by the script process. Secret references are allowed only as ${secret:NAME} values.",
  "workflow.finalStep.errorBehavior": "Internal-error policy for every step phase: pre-conditions, prompts/harnesses, end-conditions, and script steps. Resolves prompt → workflow → the `defaults.errorBehavior` setting. Worktree setup is outside this policy: setup runs before any step is in flight, so a non-succeeded setup blocks the worktree and the next Run is the recovery gesture. Use null to explicitly disable an inherited policy.",
  "workflow.finalStep.errorBehavior.maxRetries": "Maximum retry attempts when onError is retry or retryPhase. When omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.finalStep.errorBehavior.onError": "What to do when a step phase cannot run or otherwise encounters an internal error. 'stopWorkflow': fail the step and stop the workflow (default). 'retry': re-run the whole step from its pre-condition, starting a fresh harness session; a harness error while sending an end-condition retry prompt also restarts the whole step. 'retryPhase': re-run only the phase that errored — an errored end-condition re-runs just its script against the existing response without another AI call, and a failed prompt is re-sent in a fresh harness session without re-running the pre-condition; if an end-condition retry prompt send fails, that retry prompt is resent in the existing session when available, otherwise a fresh session. For pre-conditions and script steps, retryPhase behaves like retry. 'continue': proceed as if the phase had not errored and record a warning. Each phase keeps its own retry count. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.finalStep.errorBehavior.retryDelaySec": "Delay before retrying, in seconds. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.finalStep.executionMode": "Where this step runs. 'interactive' uses a live PTY/TUI; 'headless' runs in the background with output in the Output panel. Pre/end-condition scripts always run headless. Omitting this field inherits the workflow/global default. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.finalStep.expected": "Value the compare source is compared against. Omit it to pass when the script exits 0 — there is no boolean form, and 'true'/'false' are not accepted as exit-code values. Omitting it while `compareSource` or `operator` states a comparison is allowed but ignores that comparison and still falls back to exit code 0; the dashboard flags this as a warning rather than refusing the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow.finalStep.harness": "Harness to use for this prompt. Determines which AI CLI executes the prompt. Optional - defaults to the `defaults.harness` setting.",
  "workflow.finalStep.hooks": "User-defined hooks run alongside ctrlyoke's completion-detection hooks. Supported events vary by harness; unsupported events are silently skipped.",
  "workflow.finalStep.hooks[].command": "Command to execute. Resolved relative to workspace root if not absolute.",
  "workflow.finalStep.hooks[].env": "Each hook receives only its own env values, merged over the harness environment when it runs. These values are not added to the harness process environment, but are written to a per-step temp file readable by the local user, so they are not hidden from a model with shell access. Secret references are allowed only as ${secret:NAME} values.",
  "workflow.finalStep.hooks[].event": "Logical hook event. Unsupported events for the active harness are silently skipped. 'stop' maps to Stop (Claude/Qwen/Antigravity), Stop (Codex), agentStop (Copilot). 'notification' maps to Notification (Claude/Qwen), notification (Copilot), and is n/a for Codex/Antigravity/OpenCode.",
  "workflow.finalStep.hooks[].timeoutSec": "Maximum time a user hook may run, in seconds. Applied by Copilot, Claude Code, Codex, Qwen Code, Antigravity, and OpenCode; harnesses that do not support per-hook timeouts use their own limit.",
  "workflow.finalStep.ignoreCase": "Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.finalStep.mcpServers": "MCP servers to attach to the harness for this prompt/workflow. Registry IDs resolve against ctrlyoke's managed MCP registry. Include \"ctrlyoke\" to let the harness append steps through ctrlyoke's MCP server (a dynamic workflow). Use /mcp:<server-id> in the prompt to force-attach a managed server; an inline reference wins over null, which otherwise explicitly disables inherited servers. Not substituted: Entries launch programs and carry authored secret grants.",
  "workflow.finalStep.mcpServers[]": "A well-known MCP server ID, a user-defined server configuration, or the built-in `ctrlyoke` server with optional deniedTools. For the built-in server, deniedTools lists bare tool names to disable (for example, [\"append_step\"]).",
  "workflow.finalStep.mcpServers[].args": "Arguments to pass to the command (stdio servers only)",
  "workflow.finalStep.mcpServers[].autoApprove": "Tools to auto-approve from this MCP server: true = all tools, string[] = tool names. For Copilot CLI, server IDs must not match built-in permission kinds or contain whitespace, parentheses, or commas, and tool names must not contain parentheses or commas.",
  "workflow.finalStep.mcpServers[].command": "Command to run the MCP server process (stdio servers, e.g. \"npx\" or \"node\")",
  "workflow.finalStep.mcpServers[].deniedTools": "Tool names from this server to deny at execution time. Use bare tool names without the mcp__<serverid>__ prefix (e.g. [\"append_step\"]). Translated to mcp__<id>__<tool> deny patterns and merged into the harness permission args. Supported on harnesses that accept tool deny patterns.",
  "workflow.finalStep.mcpServers[].description": "Human-readable description shown in MCP Manager. ctrlyoke-only metadata — deliberately omitted by every harness export path so it never leaks an unrecognized key into an external tool's native config file.",
  "workflow.finalStep.mcpServers[].env": "Environment variables for the server process (stdio servers only)",
  "workflow.finalStep.mcpServers[].headers": "HTTP headers to send with every request (remote servers only, e.g. { \"Authorization\": \"Bearer token\" }). Secret references are allowed as ${secret:NAME} values.",
  "workflow.finalStep.mcpServers[].id": "Unique server identifier",
  "workflow.finalStep.mcpServers[].transport": "Transport protocol for remote servers. Defaults to \"streamable-http\".",
  "workflow.finalStep.mcpServers[].url": "Remote endpoint URL for streamable-http or SSE servers (e.g. \"https://mcp.example.com\")",
  "workflow.finalStep.model": "AI model to use for this prompt. Model IDs are harness-specific, so a workflow-level model applies only to steps that run on the workflow's harness; a step on another harness that omits model uses that harness's defaults.models setting. Some harnesses replace a model they don't support with their default and log a warning, while others pass it through and the harness CLI may reject it. 'none' (None (harness default) in the dashboard) passes no model flag, so the harness CLI uses its own configured default model; it is also the out-of-the-box defaults.models value for every harness. Use it as well when you pass the model yourself in additionalArgs (e.g. a custom Bedrock model string). Optional - defaults to the harness's defaults.models setting.",
  "workflow.finalStep.name": "Optional human-readable display label shown in the ctrlyoke dashboard. If omitted, the dashboard shows a preview of the step's prompt or script text. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow.finalStep.onFail": "What to do when the script fails or its `returns` check does not match. 'continue': log a warning and advance the queue. 'stopWorkflow': halt execution (default). A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.finalStep.onPass": "What to do when the script passes (exit 0 / returns matches). 'continue': advance the queue (default). 'stopWorkflow': halt execution immediately. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.finalStep.operator": "How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.finalStep.preCondition": "Script gate that runs before the prompt. Determines whether to run the prompt, skip it, or stop the workflow. When set at workflow level, all prompts inherit it unless overridden. On a step, null (None in the step properties) disables an inherited pre-condition.",
  "workflow.finalStep.preCondition.compareSource": "Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.finalStep.preCondition.env": "Environment map consumed by the script process. Secret references are allowed only as ${secret:NAME} values.",
  "workflow.finalStep.preCondition.expected": "Value the compare source is compared against. Omit it to pass when the script exits 0 — there is no boolean form, and 'true'/'false' are not accepted as exit-code values. Omitting it while `compareSource` or `operator` states a comparison is allowed but ignores that comparison and still falls back to exit code 0; the dashboard flags this as a warning rather than refusing the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow.finalStep.preCondition.ignoreCase": "Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.finalStep.preCondition.maxRetries": "Maximum number of retry attempts. `-1` means unlimited. 0 means no retries by default, or 1-100 for a specific limit. When onPass or onFail is 'retry' and this field is omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.finalStep.preCondition.mcpLiteralEnvKeys": "Internal provenance for MCP supplied literal env values.",
  "workflow.finalStep.preCondition.onFail": "What to do when the pre-condition check fails. 'continue': run the prompt anyway (pre-condition is advisory). 'skipPrompt': skip this prompt and advance the queue (default). 'stopWorkflow': halt execution. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.finalStep.preCondition.onPass": "What to do when the pre-condition check passes (script exits 0 / returns matches). 'continue': run the prompt (default). 'skipPrompt': skip this prompt and advance the queue. 'stopWorkflow': halt execution. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.finalStep.preCondition.operator": "How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.finalStep.preCondition.params": "Values for the preset's declared environment parameters.",
  "workflow.finalStep.preCondition.passRetryPrompt": "Template for the prompt sent after the end condition passes and onPass is 'retry'. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource); both prefixes are substituted on a pass retry. If omitted, the step's own prompt is re-sent.",
  "workflow.finalStep.preCondition.retryPrompt": "Template for retry prompt. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource). $preCondition:* works in the step and retry prompts; $endCondition:* is only available in the retry prompt.",
  "workflow.finalStep.preCondition.returns": "Removed — renamed to `expected`, and 'true'/'false' are no longer mapped onto exit codes. Omit it entirely to pass on exit code 0.",
  "workflow.finalStep.preCondition.script": "Shell command or path to script. Relative paths are checked in this order: execution directory, workspace root, `.ctrlyoke/`, then `~/.ctrlyoke/scripts/`.",
  "workflow.finalStep.preCondition.shell": "Pin the shell that runs this script's inline text. Used only when `script` is inline text rather than a path to a script file with a known extension. Free-form executable name or path, e.g. \"pwsh\", \"bash\", \"cmd\". Overrides the `terminal.shellExecutable` setting for this one script; falls back to it, then platform auto-detect, when omitted. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow.finalStep.preCondition.timeoutSec": "Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.finalStep.preCondition.use": "Name of the workflow condition preset.",
  "workflow.finalStep.priorContext": "Controls injection of prior prompt outputs into this prompt's text before sending to the AI. 'all' injects all prior queue prompt outputs; 'previous' injects the immediately preceding queue prompt output; 'none' disables injection; 'finalStepAll' injects all previous final-step pass outputs; 'finalStepPrevious' injects the immediately preceding final-step pass output; { previous: N } injects the last N queue outputs before this prompt; an array of integers ([1, 3]) injects specific prompts by 1-based index; or { workflow, run? } imports resolved output from a completed run of another workflow in this workspace. 'workflow' accepts the workflow's name, workflow key, or key without its timestamp suffix; 'run' is an optional run number or stable run reference. When 'run' is omitted, the workflow's latest completed run is used. Addresses never contain local paths. When omitted, no context is injected. Note: combining with resumeSession:true may duplicate context (accepted limitation). Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow.finalStep.priorContext.parent": "Which of the parent workflow's outputs to include, chosen like a same-run priorContext: a keyword, step numbers in the parent's own numbering, or { previous: N }. It does not take another run or a nested { parent }.",
  "workflow.finalStep.priorContext.parent.previous": "How many of the most recent earlier outputs to include",
  "workflow.finalStep.priorContext.parent[]": "1-based prompt number",
  "workflow.finalStep.priorContext.previous": "How many of the most recent earlier outputs to include",
  "workflow.finalStep.priorContext.run": "Which run of the workflow to import: its number, or its run reference. Omit it to use the workflow's latest completed run, which moves on as new runs complete. A run named here cannot be deleted while a workflow references it. A string placeholder resolves at dispatch and must become an integer or stable run reference.",
  "workflow.finalStep.priorContext.workflow": "The workflow to import from, in this workspace: its workflow key (Copy Workflow Key in the workflow list's context menu), its name, or its key without the timestamp suffix. Names are matched case-insensitively, and a name shared by several workflows is an error at execution, so use the key to be exact.",
  "workflow.finalStep.priorContextDetail": "How much prior output to include. 'full' includes the complete bounded transcript; 'summary' includes the authored prompt head, changed files, and text tail. Resolves prompt → workflow. Inline :summary references ($previous:summary, $step:summary:1,3) select summary for that reference. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.finalStep.priorContext[]": "1-based prompt number",
  "workflow.finalStep.prompt": "The prompt text to send to the AI. Can be either: (1) Final-form prompt text with context references expanded inline before sending — use @path/to/file or @path/to/dir/ for files/directories, and #selection:path:line-line or #sym.<kind>:path:symbol:line-line for file excerpts and symbols. ctrlyoke inserts the kinded #sym.<kind>: form; hand-authored #sym:path:symbol:line-line remains valid and generic. OR (2) A file path to a .prompt.md, .md, or .txt file containing the prompt. File paths are resolved relative to the prompt file's directory, then workspace root, then .ctrlyoke directory. Absolute paths are also supported.",
  "workflow.finalStep.resumeSession": "Whether this step continues an earlier step's conversation instead of starting a new session. When omitted, a step inherits the workflow's value and a workflow inherits the `defaults.resumeSession` setting (default: true). Without a sessionId, a resuming step continues the most recent earlier step on the same harness, skipping steps that ran on other harnesses; the first step always starts a new session. Set false where each step must start fresh, such as orchestrated loops whose steps are self-contained. Retries continue in the same session by default; set endCondition.resumeSessionOnRetry=false to start a fresh session for each retry. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.finalStep.returns": "Removed — renamed to `expected`, and 'true'/'false' are no longer mapped onto exit codes. Omit it entirely to pass on exit code 0.",
  "workflow.finalStep.sandbox": "Terminal-command containment, separate from tool approval. `true` turns the harness's sandbox on: terminal commands may write only what `sandboxMode` allows. `false` (the shipped `defaults.sandbox`) turns the harness's sandbox off, overriding a sandbox you enabled in the harness's own settings: Codex gets `-s danger-full-access`, Claude Code `sandbox.enabled: false`, Copilot CLI `--no-sandbox` and Qwen Code `--sandbox=false` with `QWEN_SANDBOX=false`; Antigravity CLI and OpenCode have nothing to turn off. An organization or managed policy that forces a sandbox still wins. `null` (None) passes no sandbox flags, so the harness's own settings apply; with `toolPermissions` mode `none` it hands both axes to the harness. When absent, inherits the workflow, then `defaults.sandbox`. Network access, harness file tools and MCP servers follow each harness's own sandbox policy. Only Codex CLI and Claude Code support `true`: on Copilot CLI, Antigravity CLI, Qwen Code and OpenCode a `true` written in the workflow or step fails the step at launch, while one inherited from `defaults.sandbox` is skipped with a warning and the harness's own settings apply. Not substituted: Permission posture must match the reviewed value.",
  "workflow.finalStep.sandboxMode": "How strict `sandbox: true` is. `workspace-write` (the default) lets terminal commands write the workspace roots, approved external roots, temp directories and the harness's own caches. `read-only` lets them write none of the workspace: Codex runs `-s read-only` (which also covers its file edits), and Claude Code denies Bash writes to the workspace roots, while its built-in Write and Edit tools still follow tool permissions. Has no effect unless `sandbox` resolves to `true`. Resolves step → workflow → the `defaults.sandboxMode` setting. Not substituted: Permission posture must match the reviewed value.",
  "workflow.finalStep.script": "Shell command or path to script. Relative paths are checked in this order: execution directory, workspace root, `.ctrlyoke/`, then `~/.ctrlyoke/scripts/`.",
  "workflow.finalStep.secrets": "Secret environment-variable names granted to this prompt or workflow. Prompt-level secrets replace workflow-level secrets (no merging). Use null to explicitly disable an inherited grant array; inline !NAME references in prompt text remain authoritative grants. Not substituted: Secret grant approval is keyed to authored grant names.",
  "workflow.finalStep.sessionId": "Session ID for resuming CLI conversations. Can be: a string (exact CLI session ID to resume), a number (prompt reference: 1 = use session from first prompt), or the special value \"finalStep\" (resume the session established by the most recent final step execution — works on any prompt, not just the final step itself; on first pass when no final step session exists yet, a new session starts). When omitted and resumeSession=true, automatically resumes previous prompt's session. Working file runtime metadata stores the actual session ID used during execution. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow.finalStep.shell": "Pin the shell that runs this script's inline text. Used only when `script` is inline text rather than a path to a script file with a known extension. Free-form executable name or path, e.g. \"pwsh\", \"bash\", \"cmd\". Overrides the `terminal.shellExecutable` setting for this one script; falls back to it, then platform auto-detect, when omitted. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow.finalStep.skills": "Portable ctrlyoke prompt attachments. For skills found inside a trusted root, ctrlyoke adds the skill name, path, and description to the prompt so the harness can read the SKILL.md file when it uses the skill; skill files outside trusted roots are read and embedded. This makes workflow skills available on every harness. The Agents & Skills settings page separately manages optional harness-native discovery directories whose behavior varies by harness; native discovery does not determine workflow skills support. Prompt-level skills replace workflow-level skills (no merging). On a step, null (None in the step properties) disables inherited workflow skills; skills declared by the selected agent still attach. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow.finalStep.timeoutSec": "Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.finalStep.toolPermissions": "Tool permission overrides for this prompt/workflow. Resolves prompt → workflow → the `defaults.toolPermissions` setting. Set mode to 'none' to pass no permission flags and rely entirely on the harness's own local configuration; null behaves the same as mode 'none'. Not substituted: Permission posture must match the reviewed value.",
  "workflow.finalStep.toolPermissions.allowedTools": "Tool patterns to allow (used in custom mode). Supported by Copilot CLI, Claude CLI, Qwen Code, OpenCode, and Antigravity. Qwen uses inline granular support. OpenCode delivers permissions through OPENCODE_CONFIG_CONTENT and writes no workspace opencode.json. Antigravity cannot translate web search or subagent tools, or allow a command chain piecemeal. Codex has no allow list, so Allowed Tools are NOT ENFORCED there; its sandbox and approval modes decide what runs.",
  "workflow.finalStep.toolPermissions.deniedTools": "Tool patterns to deny (takes precedence over allow list). Supported by Copilot CLI, Claude CLI, Qwen Code, OpenCode, and Antigravity. Qwen uses inline granular support. OpenCode delivers permissions through OPENCODE_CONFIG_CONTENT and writes no workspace opencode.json. Antigravity cannot translate web search, subagent, or list/search denials. Codex enforces only `mcp__<server>__<tool>` entries for MCP servers the workflow attaches, passed as that server's `disabled_tools`; it does NOT ENFORCE shell or other tool patterns.",
  "workflow.finalStep.toolPermissions.headlessApprovalTimeoutSec": "Maximum time in seconds to wait for a dashboard response to a headless approval request. Qwen Code may impose a lower limit on older versions.",
  "workflow.finalStep.toolPermissions.headlessApprovals": "How a headless step handles a tool approval request. `deny` answers immediately; `ask` publishes a request to connected dashboards and denies if no dashboard can answer. Applies to Claude Code `custom` requests and `auto` judge escalations, Qwen Code approval requests, Codex CLI 0.146.0+ command, file-change and permission requests, Copilot CLI 1.0.112+ ACP requests in `custom` mode, and OpenCode 2.3.0+ plugin requests when using its private standalone server. OpenCode 1 and OpenCode 2 versions before 2.3.0 continue to reject headless approval requests; an explicit `--server` also disables the per-process control channel. Copilot `auto` stays on its assisted-approval path and does not use this ACP channel. No allow-always option is offered.",
  "workflow.finalStep.toolPermissions.mode": "Permission mode. 'dangerouslyAllowAll' bypasses all restrictions. 'allowAll' auto-grants all but respects the deny list. 'auto' lets the harness's own safety judge approve or block each request; the deny list always blocks, while the allow list pre-approves tools without limiting what runs. Unsupported harnesses run with custom tool permissions and report a warning. Codex auto review can approve sandbox escalations. 'custom' uses allowedTools + deniedTools. 'none' passes no permission flags at all — it does not deny tools; the harness applies whatever permissions are configured in its own local settings (e.g. ~/.claude/settings.json, Copilot CLI config). Not substituted: This structural field or identity value stays as authored.",
  "workflow.finalStep.type": "Optional step type discriminator. When omitted, the step is treated as an AI prompt (backwards compatible). Not substituted: This structural field or identity value stays as authored.",
  "workflow.finalStep.workflow": "A workflow file path (not variable-substituted), or an authored inline workflow definition. Inline workflows may contain their own steps, parallel groups, final step and nested workflows.",
  "workflow.harness": "Harness to use for this prompt. Determines which AI CLI executes the prompt. Optional - defaults to the `defaults.harness` setting.",
  "workflow.hooks": "User-defined hooks run alongside ctrlyoke's completion-detection hooks. Supported events vary by harness; unsupported events are silently skipped.",
  "workflow.hooks[].command": "Command to execute. Resolved relative to workspace root if not absolute.",
  "workflow.hooks[].env": "Each hook receives only its own env values, merged over the harness environment when it runs. These values are not added to the harness process environment, but are written to a per-step temp file readable by the local user, so they are not hidden from a model with shell access. Secret references are allowed only as ${secret:NAME} values.",
  "workflow.hooks[].event": "Logical hook event. Unsupported events for the active harness are silently skipped. 'stop' maps to Stop (Claude/Qwen/Antigravity), Stop (Codex), agentStop (Copilot). 'notification' maps to Notification (Claude/Qwen), notification (Copilot), and is n/a for Codex/Antigravity/OpenCode.",
  "workflow.hooks[].timeoutSec": "Maximum time a user hook may run, in seconds. Applied by Copilot, Claude Code, Codex, Qwen Code, Antigravity, and OpenCode; harnesses that do not support per-hook timeouts use their own limit.",
  "workflow.ignoreCase": "Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.maxSteps": "Maximum number of entries in the run steps array. A whole-value {{name}} placeholder is coerced and validated at run start.",
  "workflow.mcpServers": "MCP servers to attach to the harness for this prompt/workflow. Registry IDs resolve against ctrlyoke's managed MCP registry. Include \"ctrlyoke\" to let the harness append steps through ctrlyoke's MCP server (a dynamic workflow). Use /mcp:<server-id> in the prompt to force-attach a managed server; an inline reference wins over null, which otherwise explicitly disables inherited servers. Not substituted: Entries launch programs and carry authored secret grants.",
  "workflow.mcpServers[]": "A well-known MCP server ID, a user-defined server configuration, or the built-in `ctrlyoke` server with optional deniedTools. For the built-in server, deniedTools lists bare tool names to disable (for example, [\"append_step\"]).",
  "workflow.mcpServers[].args": "Arguments to pass to the command (stdio servers only)",
  "workflow.mcpServers[].autoApprove": "Tools to auto-approve from this MCP server: true = all tools, string[] = tool names. For Copilot CLI, server IDs must not match built-in permission kinds or contain whitespace, parentheses, or commas, and tool names must not contain parentheses or commas.",
  "workflow.mcpServers[].command": "Command to run the MCP server process (stdio servers, e.g. \"npx\" or \"node\")",
  "workflow.mcpServers[].deniedTools": "Tool names from this server to deny at execution time. Use bare tool names without the mcp__<serverid>__ prefix (e.g. [\"append_step\"]). Translated to mcp__<id>__<tool> deny patterns and merged into the harness permission args. Supported on harnesses that accept tool deny patterns.",
  "workflow.mcpServers[].description": "Human-readable description shown in MCP Manager. ctrlyoke-only metadata — deliberately omitted by every harness export path so it never leaks an unrecognized key into an external tool's native config file.",
  "workflow.mcpServers[].env": "Environment variables for the server process (stdio servers only)",
  "workflow.mcpServers[].headers": "HTTP headers to send with every request (remote servers only, e.g. { \"Authorization\": \"Bearer token\" }). Secret references are allowed as ${secret:NAME} values.",
  "workflow.mcpServers[].id": "Unique server identifier",
  "workflow.mcpServers[].transport": "Transport protocol for remote servers. Defaults to \"streamable-http\".",
  "workflow.mcpServers[].url": "Remote endpoint URL for streamable-http or SSE servers (e.g. \"https://mcp.example.com\")",
  "workflow.model": "AI model to use for this prompt. Model IDs are harness-specific, so a workflow-level model applies only to steps that run on the workflow's harness; a step on another harness that omits model uses that harness's defaults.models setting. Some harnesses replace a model they don't support with their default and log a warning, while others pass it through and the harness CLI may reject it. 'none' (None (harness default) in the dashboard) passes no model flag, so the harness CLI uses its own configured default model; it is also the out-of-the-box defaults.models value for every harness. Use it as well when you pass the model yourself in additionalArgs (e.g. a custom Bedrock model string). Optional - defaults to the harness's defaults.models setting.",
  "workflow.name": "Optional workflow display name shown in the dashboard heading, recent workflows and history. If omitted, the file name without its extension is used. Renaming the workflow in the dashboard does not edit this file; the next Save writes the current name back here. In a single-step file (a root `prompt` or `script`), `name` labels that step instead. Not substituted: This structural field or identity value stays as authored.",
  "workflow.onFail": "What to do when the script fails or its `returns` check does not match. 'continue': log a warning and advance the queue. 'stopWorkflow': halt execution (default). A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.onPass": "What to do when the script passes (exit 0 / returns matches). 'continue': advance the queue (default). 'stopWorkflow': halt execution immediately. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.operator": "How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.preCondition": "Script gate that runs before the prompt. Determines whether to run the prompt, skip it, or stop the workflow. When set at workflow level, all prompts inherit it unless overridden. On a step, null (None in the step properties) disables an inherited pre-condition.",
  "workflow.preCondition.compareSource": "Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.preCondition.env": "Environment map consumed by the script process. Secret references are allowed only as ${secret:NAME} values.",
  "workflow.preCondition.expected": "Value the compare source is compared against. Omit it to pass when the script exits 0 — there is no boolean form, and 'true'/'false' are not accepted as exit-code values. Omitting it while `compareSource` or `operator` states a comparison is allowed but ignores that comparison and still falls back to exit code 0; the dashboard flags this as a warning rather than refusing the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow.preCondition.ignoreCase": "Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.preCondition.maxRetries": "Maximum number of retry attempts. `-1` means unlimited. 0 means no retries by default, or 1-100 for a specific limit. When onPass or onFail is 'retry' and this field is omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.preCondition.mcpLiteralEnvKeys": "Internal provenance for MCP supplied literal env values.",
  "workflow.preCondition.onFail": "What to do when the pre-condition check fails. 'continue': run the prompt anyway (pre-condition is advisory). 'skipPrompt': skip this prompt and advance the queue (default). 'stopWorkflow': halt execution. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.preCondition.onPass": "What to do when the pre-condition check passes (script exits 0 / returns matches). 'continue': run the prompt (default). 'skipPrompt': skip this prompt and advance the queue. 'stopWorkflow': halt execution. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.preCondition.operator": "How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.preCondition.params": "Values for the preset's declared environment parameters.",
  "workflow.preCondition.passRetryPrompt": "Template for the prompt sent after the end condition passes and onPass is 'retry'. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource); both prefixes are substituted on a pass retry. If omitted, the step's own prompt is re-sent.",
  "workflow.preCondition.retryPrompt": "Template for retry prompt. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource). $preCondition:* works in the step and retry prompts; $endCondition:* is only available in the retry prompt.",
  "workflow.preCondition.returns": "Removed — renamed to `expected`, and 'true'/'false' are no longer mapped onto exit codes. Omit it entirely to pass on exit code 0.",
  "workflow.preCondition.script": "Shell command or path to script. Relative paths are checked in this order: execution directory, workspace root, `.ctrlyoke/`, then `~/.ctrlyoke/scripts/`.",
  "workflow.preCondition.shell": "Pin the shell that runs this script's inline text. Used only when `script` is inline text rather than a path to a script file with a known extension. Free-form executable name or path, e.g. \"pwsh\", \"bash\", \"cmd\". Overrides the `terminal.shellExecutable` setting for this one script; falls back to it, then platform auto-detect, when omitted. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow.preCondition.timeoutSec": "Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.preCondition.use": "Name of the workflow condition preset.",
  "workflow.priorContext": "Controls injection of prior prompt outputs into this prompt's text before sending to the AI. 'all' injects all prior queue prompt outputs; 'previous' injects the immediately preceding queue prompt output; 'none' disables injection; 'finalStepAll' injects all previous final-step pass outputs; 'finalStepPrevious' injects the immediately preceding final-step pass output; { previous: N } injects the last N queue outputs before this prompt; an array of integers ([1, 3]) injects specific prompts by 1-based index; or { workflow, run? } imports resolved output from a completed run of another workflow in this workspace. 'workflow' accepts the workflow's name, workflow key, or key without its timestamp suffix; 'run' is an optional run number or stable run reference. When 'run' is omitted, the workflow's latest completed run is used. Addresses never contain local paths. When omitted, no context is injected. Note: combining with resumeSession:true may duplicate context (accepted limitation). Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow.priorContext.parent": "Which of the parent workflow's outputs to include, chosen like a same-run priorContext: a keyword, step numbers in the parent's own numbering, or { previous: N }. It does not take another run or a nested { parent }.",
  "workflow.priorContext.parent.previous": "How many of the most recent earlier outputs to include",
  "workflow.priorContext.parent[]": "1-based prompt number",
  "workflow.priorContext.previous": "How many of the most recent earlier outputs to include",
  "workflow.priorContext.run": "Which run of the workflow to import: its number, or its run reference. Omit it to use the workflow's latest completed run, which moves on as new runs complete. A run named here cannot be deleted while a workflow references it. A string placeholder resolves at dispatch and must become an integer or stable run reference.",
  "workflow.priorContext.workflow": "The workflow to import from, in this workspace: its workflow key (Copy Workflow Key in the workflow list's context menu), its name, or its key without the timestamp suffix. Names are matched case-insensitively, and a name shared by several workflows is an error at execution, so use the key to be exact.",
  "workflow.priorContextDetail": "How much prior output to include. 'full' includes the complete bounded transcript; 'summary' includes the authored prompt head, changed files, and text tail. Resolves prompt → workflow. Inline :summary references ($previous:summary, $step:summary:1,3) select summary for that reference. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.priorContext[]": "1-based prompt number",
  "workflow.prompt": "The prompt text to send to the AI. Can be either: (1) Final-form prompt text with context references expanded inline before sending — use @path/to/file or @path/to/dir/ for files/directories, and #selection:path:line-line or #sym.<kind>:path:symbol:line-line for file excerpts and symbols. ctrlyoke inserts the kinded #sym.<kind>: form; hand-authored #sym:path:symbol:line-line remains valid and generic. OR (2) A file path to a .prompt.md, .md, or .txt file containing the prompt. File paths are resolved relative to the prompt file's directory, then workspace root, then .ctrlyoke directory. Absolute paths are also supported.",
  "workflow.resumeSession": "Whether this step continues an earlier step's conversation instead of starting a new session. When omitted, a step inherits the workflow's value and a workflow inherits the `defaults.resumeSession` setting (default: true). Without a sessionId, a resuming step continues the most recent earlier step on the same harness, skipping steps that ran on other harnesses; the first step always starts a new session. Set false where each step must start fresh, such as orchestrated loops whose steps are self-contained. Retries continue in the same session by default; set endCondition.resumeSessionOnRetry=false to start a fresh session for each retry. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.returns": "Removed — renamed to `expected`, and 'true'/'false' are no longer mapped onto exit codes. Omit it entirely to pass on exit code 0.",
  "workflow.sandbox": "Terminal-command containment, separate from tool approval. `true` turns the harness's sandbox on: terminal commands may write only what `sandboxMode` allows. `false` (the shipped `defaults.sandbox`) turns the harness's sandbox off, overriding a sandbox you enabled in the harness's own settings: Codex gets `-s danger-full-access`, Claude Code `sandbox.enabled: false`, Copilot CLI `--no-sandbox` and Qwen Code `--sandbox=false` with `QWEN_SANDBOX=false`; Antigravity CLI and OpenCode have nothing to turn off. An organization or managed policy that forces a sandbox still wins. `null` (None) passes no sandbox flags, so the harness's own settings apply; with `toolPermissions` mode `none` it hands both axes to the harness. When absent, inherits the workflow, then `defaults.sandbox`. Network access, harness file tools and MCP servers follow each harness's own sandbox policy. Only Codex CLI and Claude Code support `true`: on Copilot CLI, Antigravity CLI, Qwen Code and OpenCode a `true` written in the workflow or step fails the step at launch, while one inherited from `defaults.sandbox` is skipped with a warning and the harness's own settings apply. Not substituted: Permission posture must match the reviewed value.",
  "workflow.sandboxMode": "How strict `sandbox: true` is. `workspace-write` (the default) lets terminal commands write the workspace roots, approved external roots, temp directories and the harness's own caches. `read-only` lets them write none of the workspace: Codex runs `-s read-only` (which also covers its file edits), and Claude Code denies Bash writes to the workspace roots, while its built-in Write and Edit tools still follow tool permissions. Has no effect unless `sandbox` resolves to `true`. Resolves step → workflow → the `defaults.sandboxMode` setting. Not substituted: Permission posture must match the reviewed value.",
  "workflow.script": "Shell command or path to script. Relative paths are checked in this order: execution directory, workspace root, `.ctrlyoke/`, then `~/.ctrlyoke/scripts/`.",
  "workflow.secrets": "Secret environment-variable names granted to this prompt or workflow. Prompt-level secrets replace workflow-level secrets (no merging). Use null to explicitly disable an inherited grant array; inline !NAME references in prompt text remain authoritative grants. Not substituted: Secret grant approval is keyed to authored grant names.",
  "workflow.sessionId": "Session ID for resuming CLI conversations. Can be: a string (exact CLI session ID to resume), a number (prompt reference: 1 = use session from first prompt), or the special value \"finalStep\" (resume the session established by the most recent final step execution — works on any prompt, not just the final step itself; on first pass when no final step session exists yet, a new session starts). When omitted and resumeSession=true, automatically resumes previous prompt's session. Working file runtime metadata stores the actual session ID used during execution. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow.shell": "Pin the shell that runs this script's inline text. Used only when `script` is inline text rather than a path to a script file with a known extension. Free-form executable name or path, e.g. \"pwsh\", \"bash\", \"cmd\". Overrides the `terminal.shellExecutable` setting for this one script; falls back to it, then platform auto-detect, when omitted. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow.skills": "Portable ctrlyoke prompt attachments. For skills found inside a trusted root, ctrlyoke adds the skill name, path, and description to the prompt so the harness can read the SKILL.md file when it uses the skill; skill files outside trusted roots are read and embedded. This makes workflow skills available on every harness. The Agents & Skills settings page separately manages optional harness-native discovery directories whose behavior varies by harness; native discovery does not determine workflow skills support. Prompt-level skills replace workflow-level skills (no merging). On a step, null (None in the step properties) disables inherited workflow skills; skills declared by the selected agent still attach. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow.steps": "The ordered step queue. Each item is a prompt step, a script step, or a parallel group.",
  "workflow.steps[]": "Shared execution configuration properties used across workflow-level defaults, prompt-level overrides, and runtime metadata",
  "workflow.steps[]._runtime": "Per-prompt runtime execution metadata (optional, added automatically during execution). Not substituted: This structural field or identity value stays as authored.",
  "workflow.steps[]._runtime.additionalArgs": "Additional CLI flags appended to ctrlyoke's standard argument set. ctrlyoke continues to manage model, permissions, workspace dirs, and session flags normally. Tokens are injected before the tool permission args. Applies to all harnesses (copilot-cli, claude-cli, codex-cli, opencode-cli, qwen-cli, antigravity-cli). Flags are harness-specific, so workflow-level additionalArgs apply only to steps that run on the workflow's harness; a step on another harness that omits additionalArgs uses that harness's defaults.additionalArgs setting. On a step, null (None in the step properties) disables additional args even if the workflow or settings define some. Example: \"--effort high --max-turns 10\"",
  "workflow.steps[]._runtime.agent": "Portable ctrlyoke prompt attachment. Specify ONLY the agent name without file extensions (e.g., 'ctrlyoke-workflow-composer' for file 'ctrlyoke-workflow-composer.agent.md'). ctrlyoke attaches the agent's content to the prompt wrapped in <agentInstructions> tags, so it works the same on every harness. Native harness agent discovery is managed separately in the Agents & Skills settings page and does not determine workflow agent support. On a step, null (None in the step properties) disables the agent inherited from the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow.steps[]._runtime.childRunRef": "Run reference of the child run, used to locate its output and history.",
  "workflow.steps[]._runtime.childWorkflowKey": "Lineage key of the child run.",
  "workflow.steps[]._runtime.completedAt": "Timestamp when this prompt completed execution (set for all terminal states, not just successful completion)",
  "workflow.steps[]._runtime.contextWindowSize": "Context window size in tokens, captured from the last completed output",
  "workflow.steps[]._runtime.contextWindowUsed": "Context window tokens in use, captured from the last completed output",
  "workflow.steps[]._runtime.elapsed": "Completed prompt duration in seconds",
  "workflow.steps[]._runtime.endCondition": "End condition validation to run after this prompt completes. On a step, null (None in the step properties) disables the inherited workflow end condition, even if the workflow defines one. Omitting this field inherits the workflow-level end condition (if any).",
  "workflow.steps[]._runtime.endCondition.compareSource": "Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[]._runtime.endCondition.env": "Environment map consumed by the script process. Secret references are allowed only as ${secret:NAME} values.",
  "workflow.steps[]._runtime.endCondition.expected": "Value the compare source is compared against. Omit it to pass when the script exits 0 — there is no boolean form, and 'true'/'false' are not accepted as exit-code values. Omitting it while `compareSource` or `operator` states a comparison is allowed but ignores that comparison and still falls back to exit code 0; the dashboard flags this as a warning rather than refusing the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow.steps[]._runtime.endCondition.ignoreCase": "Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[]._runtime.endCondition.maxRetries": "Maximum number of retry attempts. `-1` means unlimited. 0 means no retries by default, or 1-100 for a specific limit. When onPass or onFail is 'retry' and this field is omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[]._runtime.endCondition.mcpLiteralEnvKeys": "Internal provenance for MCP supplied literal env values.",
  "workflow.steps[]._runtime.endCondition.onFail": "What to do when end condition fails. 'retry': re-run the AI prompt (up to maxRetries times); if retryPrompt is omitted, a fallback prompt includes the expected and actual values and script output. When maxRetries is omitted, one retry is allowed. 'continue': advance to the next step even if validation fails. 'stopWorkflow': halt execution at the first failure, even when retryPrompt is set. When onFail is omitted, a retryPrompt with a non-zero maxRetries (on the condition or in defaults.endCondition.maxRetries) retries before stopping; without one the workflow stops. An explicit onFail always wins over retryPrompt. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[]._runtime.endCondition.onPass": "What to do when the end condition passes. 'continue': advance to the next step (default). 'retry': re-run the step's prompt while the condition keeps passing, up to maxRetries; exhausting the retries advances to the next step. A failure during the loop is handled by onFail. 'stopWorkflow': halt execution immediately. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[]._runtime.endCondition.operator": "How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[]._runtime.endCondition.params": "Values for the preset's declared environment parameters.",
  "workflow.steps[]._runtime.endCondition.passRetryPrompt": "Template for the prompt sent after the end condition passes and onPass is 'retry'. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource); both prefixes are substituted on a pass retry. If omitted, the step's own prompt is re-sent.",
  "workflow.steps[]._runtime.endCondition.resumeSessionOnRetry": "Whether retries continue in the same session. Default: true (retries resume the existing session for context continuity). Set to false to start a fresh session for each retry.",
  "workflow.steps[]._runtime.endCondition.retryPrompt": "Template for retry prompt. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource). $preCondition:* works in the step and retry prompts; $endCondition:* is only available in the retry prompt.",
  "workflow.steps[]._runtime.endCondition.returns": "Removed — renamed to `expected`, and 'true'/'false' are no longer mapped onto exit codes. Omit it entirely to pass on exit code 0.",
  "workflow.steps[]._runtime.endCondition.script": "Shell command or path to script. Relative paths are checked in this order: execution directory, workspace root, `.ctrlyoke/`, then `~/.ctrlyoke/scripts/`.",
  "workflow.steps[]._runtime.endCondition.shell": "Pin the shell that runs this script's inline text. Used only when `script` is inline text rather than a path to a script file with a known extension. Free-form executable name or path, e.g. \"pwsh\", \"bash\", \"cmd\". Overrides the `terminal.shellExecutable` setting for this one script; falls back to it, then platform auto-detect, when omitted. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow.steps[]._runtime.endCondition.timeoutSec": "Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[]._runtime.endCondition.use": "Name of the workflow condition preset.",
  "workflow.steps[]._runtime.errorBehavior": "Internal-error policy for every step phase: pre-conditions, prompts/harnesses, end-conditions, and script steps. Resolves prompt → workflow → the `defaults.errorBehavior` setting. Worktree setup is outside this policy: setup runs before any step is in flight, so a non-succeeded setup blocks the worktree and the next Run is the recovery gesture. Use null to explicitly disable an inherited policy.",
  "workflow.steps[]._runtime.errorBehavior.maxRetries": "Maximum retry attempts when onError is retry or retryPhase. When omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[]._runtime.errorBehavior.onError": "What to do when a step phase cannot run or otherwise encounters an internal error. 'stopWorkflow': fail the step and stop the workflow (default). 'retry': re-run the whole step from its pre-condition, starting a fresh harness session; a harness error while sending an end-condition retry prompt also restarts the whole step. 'retryPhase': re-run only the phase that errored — an errored end-condition re-runs just its script against the existing response without another AI call, and a failed prompt is re-sent in a fresh harness session without re-running the pre-condition; if an end-condition retry prompt send fails, that retry prompt is resent in the existing session when available, otherwise a fresh session. For pre-conditions and script steps, retryPhase behaves like retry. 'continue': proceed as if the phase had not errored and record a warning. Each phase keeps its own retry count. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[]._runtime.errorBehavior.retryDelaySec": "Delay before retrying, in seconds. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[]._runtime.executionMode": "Where this step runs. 'interactive' uses a live PTY/TUI; 'headless' runs in the background with output in the Output panel. Pre/end-condition scripts always run headless. Omitting this field inherits the workflow/global default. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[]._runtime.failureKind": "Structured classification of the last failure for this step.",
  "workflow.steps[]._runtime.failureMessage": "Human-readable message describing the last harness/session failure.",
  "workflow.steps[]._runtime.harness": "Harness to use for this prompt. Determines which AI CLI executes the prompt. Optional - defaults to the `defaults.harness` setting.",
  "workflow.steps[]._runtime.hooks": "User-defined hooks run alongside ctrlyoke's completion-detection hooks. Supported events vary by harness; unsupported events are silently skipped.",
  "workflow.steps[]._runtime.hooks[].command": "Command to execute. Resolved relative to workspace root if not absolute.",
  "workflow.steps[]._runtime.hooks[].env": "Each hook receives only its own env values, merged over the harness environment when it runs. These values are not added to the harness process environment, but are written to a per-step temp file readable by the local user, so they are not hidden from a model with shell access. Secret references are allowed only as ${secret:NAME} values.",
  "workflow.steps[]._runtime.hooks[].event": "Logical hook event. Unsupported events for the active harness are silently skipped. 'stop' maps to Stop (Claude/Qwen/Antigravity), Stop (Codex), agentStop (Copilot). 'notification' maps to Notification (Claude/Qwen), notification (Copilot), and is n/a for Codex/Antigravity/OpenCode.",
  "workflow.steps[]._runtime.hooks[].timeoutSec": "Maximum time a user hook may run, in seconds. Applied by Copilot, Claude Code, Codex, Qwen Code, Antigravity, and OpenCode; harnesses that do not support per-hook timeouts use their own limit.",
  "workflow.steps[]._runtime.mcpServers": "MCP servers to attach to the harness for this prompt/workflow. Registry IDs resolve against ctrlyoke's managed MCP registry. Include \"ctrlyoke\" to let the harness append steps through ctrlyoke's MCP server (a dynamic workflow). Use /mcp:<server-id> in the prompt to force-attach a managed server; an inline reference wins over null, which otherwise explicitly disables inherited servers. Not substituted: Entries launch programs and carry authored secret grants.",
  "workflow.steps[]._runtime.mcpServers[]": "A well-known MCP server ID, a user-defined server configuration, or the built-in `ctrlyoke` server with optional deniedTools. For the built-in server, deniedTools lists bare tool names to disable (for example, [\"append_step\"]).",
  "workflow.steps[]._runtime.mcpServers[].args": "Arguments to pass to the command (stdio servers only)",
  "workflow.steps[]._runtime.mcpServers[].autoApprove": "Tools to auto-approve from this MCP server: true = all tools, string[] = tool names. For Copilot CLI, server IDs must not match built-in permission kinds or contain whitespace, parentheses, or commas, and tool names must not contain parentheses or commas.",
  "workflow.steps[]._runtime.mcpServers[].command": "Command to run the MCP server process (stdio servers, e.g. \"npx\" or \"node\")",
  "workflow.steps[]._runtime.mcpServers[].deniedTools": "Tool names from this server to deny at execution time. Use bare tool names without the mcp__<serverid>__ prefix (e.g. [\"append_step\"]). Translated to mcp__<id>__<tool> deny patterns and merged into the harness permission args. Supported on harnesses that accept tool deny patterns.",
  "workflow.steps[]._runtime.mcpServers[].description": "Human-readable description shown in MCP Manager. ctrlyoke-only metadata — deliberately omitted by every harness export path so it never leaks an unrecognized key into an external tool's native config file.",
  "workflow.steps[]._runtime.mcpServers[].env": "Environment variables for the server process (stdio servers only)",
  "workflow.steps[]._runtime.mcpServers[].headers": "HTTP headers to send with every request (remote servers only, e.g. { \"Authorization\": \"Bearer token\" }). Secret references are allowed as ${secret:NAME} values.",
  "workflow.steps[]._runtime.mcpServers[].id": "Unique server identifier",
  "workflow.steps[]._runtime.mcpServers[].transport": "Transport protocol for remote servers. Defaults to \"streamable-http\".",
  "workflow.steps[]._runtime.mcpServers[].url": "Remote endpoint URL for streamable-http or SSE servers (e.g. \"https://mcp.example.com\")",
  "workflow.steps[]._runtime.model": "AI model to use for this prompt. Model IDs are harness-specific, so a workflow-level model applies only to steps that run on the workflow's harness; a step on another harness that omits model uses that harness's defaults.models setting. Some harnesses replace a model they don't support with their default and log a warning, while others pass it through and the harness CLI may reject it. 'none' (None (harness default) in the dashboard) passes no model flag, so the harness CLI uses its own configured default model; it is also the out-of-the-box defaults.models value for every harness. Use it as well when you pass the model yourself in additionalArgs (e.g. a custom Bedrock model string). Optional - defaults to the harness's defaults.models setting.",
  "workflow.steps[]._runtime.preCondition": "Script gate that runs before the prompt. Determines whether to run the prompt, skip it, or stop the workflow. When set at workflow level, all prompts inherit it unless overridden. On a step, null (None in the step properties) disables an inherited pre-condition.",
  "workflow.steps[]._runtime.preCondition.compareSource": "Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[]._runtime.preCondition.env": "Environment map consumed by the script process. Secret references are allowed only as ${secret:NAME} values.",
  "workflow.steps[]._runtime.preCondition.expected": "Value the compare source is compared against. Omit it to pass when the script exits 0 — there is no boolean form, and 'true'/'false' are not accepted as exit-code values. Omitting it while `compareSource` or `operator` states a comparison is allowed but ignores that comparison and still falls back to exit code 0; the dashboard flags this as a warning rather than refusing the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow.steps[]._runtime.preCondition.ignoreCase": "Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[]._runtime.preCondition.maxRetries": "Maximum number of retry attempts. `-1` means unlimited. 0 means no retries by default, or 1-100 for a specific limit. When onPass or onFail is 'retry' and this field is omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[]._runtime.preCondition.mcpLiteralEnvKeys": "Internal provenance for MCP supplied literal env values.",
  "workflow.steps[]._runtime.preCondition.onFail": "What to do when the pre-condition check fails. 'continue': run the prompt anyway (pre-condition is advisory). 'skipPrompt': skip this prompt and advance the queue (default). 'stopWorkflow': halt execution. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[]._runtime.preCondition.onPass": "What to do when the pre-condition check passes (script exits 0 / returns matches). 'continue': run the prompt (default). 'skipPrompt': skip this prompt and advance the queue. 'stopWorkflow': halt execution. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[]._runtime.preCondition.operator": "How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[]._runtime.preCondition.params": "Values for the preset's declared environment parameters.",
  "workflow.steps[]._runtime.preCondition.passRetryPrompt": "Template for the prompt sent after the end condition passes and onPass is 'retry'. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource); both prefixes are substituted on a pass retry. If omitted, the step's own prompt is re-sent.",
  "workflow.steps[]._runtime.preCondition.retryPrompt": "Template for retry prompt. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource). $preCondition:* works in the step and retry prompts; $endCondition:* is only available in the retry prompt.",
  "workflow.steps[]._runtime.preCondition.returns": "Removed — renamed to `expected`, and 'true'/'false' are no longer mapped onto exit codes. Omit it entirely to pass on exit code 0.",
  "workflow.steps[]._runtime.preCondition.script": "Shell command or path to script. Relative paths are checked in this order: execution directory, workspace root, `.ctrlyoke/`, then `~/.ctrlyoke/scripts/`.",
  "workflow.steps[]._runtime.preCondition.shell": "Pin the shell that runs this script's inline text. Used only when `script` is inline text rather than a path to a script file with a known extension. Free-form executable name or path, e.g. \"pwsh\", \"bash\", \"cmd\". Overrides the `terminal.shellExecutable` setting for this one script; falls back to it, then platform auto-detect, when omitted. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow.steps[]._runtime.preCondition.timeoutSec": "Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[]._runtime.preCondition.use": "Name of the workflow condition preset.",
  "workflow.steps[]._runtime.priorContext": "Controls injection of prior prompt outputs into this prompt's text before sending to the AI. 'all' injects all prior queue prompt outputs; 'previous' injects the immediately preceding queue prompt output; 'none' disables injection; 'finalStepAll' injects all previous final-step pass outputs; 'finalStepPrevious' injects the immediately preceding final-step pass output; { previous: N } injects the last N queue outputs before this prompt; an array of integers ([1, 3]) injects specific prompts by 1-based index; or { workflow, run? } imports resolved output from a completed run of another workflow in this workspace. 'workflow' accepts the workflow's name, workflow key, or key without its timestamp suffix; 'run' is an optional run number or stable run reference. When 'run' is omitted, the workflow's latest completed run is used. Addresses never contain local paths. When omitted, no context is injected. Note: combining with resumeSession:true may duplicate context (accepted limitation). Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow.steps[]._runtime.priorContext.parent": "Which of the parent workflow's outputs to include, chosen like a same-run priorContext: a keyword, step numbers in the parent's own numbering, or { previous: N }. It does not take another run or a nested { parent }.",
  "workflow.steps[]._runtime.priorContext.parent.previous": "How many of the most recent earlier outputs to include",
  "workflow.steps[]._runtime.priorContext.parent[]": "1-based prompt number",
  "workflow.steps[]._runtime.priorContext.previous": "How many of the most recent earlier outputs to include",
  "workflow.steps[]._runtime.priorContext.run": "Which run of the workflow to import: its number, or its run reference. Omit it to use the workflow's latest completed run, which moves on as new runs complete. A run named here cannot be deleted while a workflow references it. A string placeholder resolves at dispatch and must become an integer or stable run reference.",
  "workflow.steps[]._runtime.priorContext.workflow": "The workflow to import from, in this workspace: its workflow key (Copy Workflow Key in the workflow list's context menu), its name, or its key without the timestamp suffix. Names are matched case-insensitively, and a name shared by several workflows is an error at execution, so use the key to be exact.",
  "workflow.steps[]._runtime.priorContextDetail": "How much prior output to include. 'full' includes the complete bounded transcript; 'summary' includes the authored prompt head, changed files, and text tail. Resolves prompt → workflow. Inline :summary references ($previous:summary, $step:summary:1,3) select summary for that reference. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[]._runtime.priorContext[]": "1-based prompt number",
  "workflow.steps[]._runtime.resolvedWorkflowPath": "Absolute path the workflow reference resolved to when the child launched.",
  "workflow.steps[]._runtime.resumeSession": "Whether this step continues an earlier step's conversation instead of starting a new session. When omitted, a step inherits the workflow's value and a workflow inherits the `defaults.resumeSession` setting (default: true). Without a sessionId, a resuming step continues the most recent earlier step on the same harness, skipping steps that ran on other harnesses; the first step always starts a new session. Set false where each step must start fresh, such as orchestrated loops whose steps are self-contained. Retries continue in the same session by default; set endCondition.resumeSessionOnRetry=false to start a fresh session for each retry. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[]._runtime.retryCount": "Number of retry attempts for this prompt",
  "workflow.steps[]._runtime.rewoundFailure": "Set when a failed step was rewound to pending, so its earlier history stays owned by this queue position.",
  "workflow.steps[]._runtime.sandbox": "Terminal-command containment, separate from tool approval. `true` turns the harness's sandbox on: terminal commands may write only what `sandboxMode` allows. `false` (the shipped `defaults.sandbox`) turns the harness's sandbox off, overriding a sandbox you enabled in the harness's own settings: Codex gets `-s danger-full-access`, Claude Code `sandbox.enabled: false`, Copilot CLI `--no-sandbox` and Qwen Code `--sandbox=false` with `QWEN_SANDBOX=false`; Antigravity CLI and OpenCode have nothing to turn off. An organization or managed policy that forces a sandbox still wins. `null` (None) passes no sandbox flags, so the harness's own settings apply; with `toolPermissions` mode `none` it hands both axes to the harness. When absent, inherits the workflow, then `defaults.sandbox`. Network access, harness file tools and MCP servers follow each harness's own sandbox policy. Only Codex CLI and Claude Code support `true`: on Copilot CLI, Antigravity CLI, Qwen Code and OpenCode a `true` written in the workflow or step fails the step at launch, while one inherited from `defaults.sandbox` is skipped with a warning and the harness's own settings apply. Not substituted: Permission posture must match the reviewed value.",
  "workflow.steps[]._runtime.sandboxMode": "How strict `sandbox: true` is. `workspace-write` (the default) lets terminal commands write the workspace roots, approved external roots, temp directories and the harness's own caches. `read-only` lets them write none of the workspace: Codex runs `-s read-only` (which also covers its file edits), and Claude Code denies Bash writes to the workspace roots, while its built-in Write and Edit tools still follow tool permissions. Has no effect unless `sandbox` resolves to `true`. Resolves step → workflow → the `defaults.sandboxMode` setting. Not substituted: Permission posture must match the reviewed value.",
  "workflow.steps[]._runtime.secrets": "Secret environment-variable names granted to this prompt or workflow. Prompt-level secrets replace workflow-level secrets (no merging). Use null to explicitly disable an inherited grant array; inline !NAME references in prompt text remain authoritative grants. Not substituted: Secret grant approval is keyed to authored grant names.",
  "workflow.steps[]._runtime.sessionId": "Session ID for resuming CLI conversations. Can be: a string (exact CLI session ID to resume), a number (prompt reference: 1 = use session from first prompt), or the special value \"finalStep\" (resume the session established by the most recent final step execution — works on any prompt, not just the final step itself; on first pass when no final step session exists yet, a new session starts). When omitted and resumeSession=true, automatically resumes previous prompt's session. Working file runtime metadata stores the actual session ID used during execution. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow.steps[]._runtime.skills": "Portable ctrlyoke prompt attachments. For skills found inside a trusted root, ctrlyoke adds the skill name, path, and description to the prompt so the harness can read the SKILL.md file when it uses the skill; skill files outside trusted roots are read and embedded. This makes workflow skills available on every harness. The Agents & Skills settings page separately manages optional harness-native discovery directories whose behavior varies by harness; native discovery does not determine workflow skills support. Prompt-level skills replace workflow-level skills (no merging). On a step, null (None in the step properties) disables inherited workflow skills; skills declared by the selected agent still attach. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow.steps[]._runtime.startedAt": "Timestamp when the executor claimed this step for dispatch",
  "workflow.steps[]._runtime.stepId": "Stable internal identity for this queue step within its run",
  "workflow.steps[]._runtime.terminalFailure": "Whether a failed member remains terminal for its parallel group. False when a per-step continue policy resolved the failure.",
  "workflow.steps[]._runtime.terminalStatus": "Terminal state of this prompt. Absent or 'completed' means successful completion. 'noTurnStarted' means the harness handled submitted input without beginning an AI turn. Used to restore the correct visual status after a working file reload.",
  "workflow.steps[]._runtime.toolPermissions": "Tool permission overrides for this prompt/workflow. Resolves prompt → workflow → the `defaults.toolPermissions` setting. Set mode to 'none' to pass no permission flags and rely entirely on the harness's own local configuration; null behaves the same as mode 'none'. Not substituted: Permission posture must match the reviewed value.",
  "workflow.steps[]._runtime.toolPermissions.allowedTools": "Tool patterns to allow (used in custom mode). Supported by Copilot CLI, Claude CLI, Qwen Code, OpenCode, and Antigravity. Qwen uses inline granular support. OpenCode delivers permissions through OPENCODE_CONFIG_CONTENT and writes no workspace opencode.json. Antigravity cannot translate web search or subagent tools, or allow a command chain piecemeal. Codex has no allow list, so Allowed Tools are NOT ENFORCED there; its sandbox and approval modes decide what runs.",
  "workflow.steps[]._runtime.toolPermissions.deniedTools": "Tool patterns to deny (takes precedence over allow list). Supported by Copilot CLI, Claude CLI, Qwen Code, OpenCode, and Antigravity. Qwen uses inline granular support. OpenCode delivers permissions through OPENCODE_CONFIG_CONTENT and writes no workspace opencode.json. Antigravity cannot translate web search, subagent, or list/search denials. Codex enforces only `mcp__<server>__<tool>` entries for MCP servers the workflow attaches, passed as that server's `disabled_tools`; it does NOT ENFORCE shell or other tool patterns.",
  "workflow.steps[]._runtime.toolPermissions.headlessApprovalTimeoutSec": "Maximum time in seconds to wait for a dashboard response to a headless approval request. Qwen Code may impose a lower limit on older versions.",
  "workflow.steps[]._runtime.toolPermissions.headlessApprovals": "How a headless step handles a tool approval request. `deny` answers immediately; `ask` publishes a request to connected dashboards and denies if no dashboard can answer. Applies to Claude Code `custom` requests and `auto` judge escalations, Qwen Code approval requests, Codex CLI 0.146.0+ command, file-change and permission requests, Copilot CLI 1.0.112+ ACP requests in `custom` mode, and OpenCode 2.3.0+ plugin requests when using its private standalone server. OpenCode 1 and OpenCode 2 versions before 2.3.0 continue to reject headless approval requests; an explicit `--server` also disables the per-process control channel. Copilot `auto` stays on its assisted-approval path and does not use this ACP channel. No allow-always option is offered.",
  "workflow.steps[]._runtime.toolPermissions.mode": "Permission mode. 'dangerouslyAllowAll' bypasses all restrictions. 'allowAll' auto-grants all but respects the deny list. 'auto' lets the harness's own safety judge approve or block each request; the deny list always blocks, while the allow list pre-approves tools without limiting what runs. Unsupported harnesses run with custom tool permissions and report a warning. Codex auto review can approve sandbox escalations. 'custom' uses allowedTools + deniedTools. 'none' passes no permission flags at all — it does not deny tools; the harness applies whatever permissions are configured in its own local settings (e.g. ~/.claude/settings.json, Copilot CLI config). Not substituted: This structural field or identity value stays as authored.",
  "workflow.steps[].additionalArgs": "Additional CLI flags appended to ctrlyoke's standard argument set. ctrlyoke continues to manage model, permissions, workspace dirs, and session flags normally. Tokens are injected before the tool permission args. Applies to all harnesses (copilot-cli, claude-cli, codex-cli, opencode-cli, qwen-cli, antigravity-cli). Flags are harness-specific, so workflow-level additionalArgs apply only to steps that run on the workflow's harness; a step on another harness that omits additionalArgs uses that harness's defaults.additionalArgs setting. On a step, null (None in the step properties) disables additional args even if the workflow or settings define some. Example: \"--effort high --max-turns 10\"",
  "workflow.steps[].agent": "Portable ctrlyoke prompt attachment. Specify ONLY the agent name without file extensions (e.g., 'ctrlyoke-workflow-composer' for file 'ctrlyoke-workflow-composer.agent.md'). ctrlyoke attaches the agent's content to the prompt wrapped in <agentInstructions> tags, so it works the same on every harness. Native harness agent discovery is managed separately in the Agents & Skills settings page and does not determine workflow agent support. On a step, null (None in the step properties) disables the agent inherited from the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow.steps[].color": "Optional authored identity colour for this step. Not substituted: This structural field or identity value stays as authored.",
  "workflow.steps[].compareSource": "Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].enabled": "Whether this step executes. A whole-value {{name}} placeholder is coerced to boolean and validated at run start.",
  "workflow.steps[].endCondition": "End condition validation to run after this prompt completes. On a step, null (None in the step properties) disables the inherited workflow end condition, even if the workflow defines one. Omitting this field inherits the workflow-level end condition (if any).",
  "workflow.steps[].endCondition.compareSource": "Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].endCondition.env": "Environment map consumed by the script process. Secret references are allowed only as ${secret:NAME} values.",
  "workflow.steps[].endCondition.expected": "Value the compare source is compared against. Omit it to pass when the script exits 0 — there is no boolean form, and 'true'/'false' are not accepted as exit-code values. Omitting it while `compareSource` or `operator` states a comparison is allowed but ignores that comparison and still falls back to exit code 0; the dashboard flags this as a warning rather than refusing the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow.steps[].endCondition.ignoreCase": "Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].endCondition.maxRetries": "Maximum number of retry attempts. `-1` means unlimited. 0 means no retries by default, or 1-100 for a specific limit. When onPass or onFail is 'retry' and this field is omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].endCondition.mcpLiteralEnvKeys": "Internal provenance for MCP supplied literal env values.",
  "workflow.steps[].endCondition.onFail": "What to do when end condition fails. 'retry': re-run the AI prompt (up to maxRetries times); if retryPrompt is omitted, a fallback prompt includes the expected and actual values and script output. When maxRetries is omitted, one retry is allowed. 'continue': advance to the next step even if validation fails. 'stopWorkflow': halt execution at the first failure, even when retryPrompt is set. When onFail is omitted, a retryPrompt with a non-zero maxRetries (on the condition or in defaults.endCondition.maxRetries) retries before stopping; without one the workflow stops. An explicit onFail always wins over retryPrompt. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].endCondition.onPass": "What to do when the end condition passes. 'continue': advance to the next step (default). 'retry': re-run the step's prompt while the condition keeps passing, up to maxRetries; exhausting the retries advances to the next step. A failure during the loop is handled by onFail. 'stopWorkflow': halt execution immediately. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].endCondition.operator": "How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].endCondition.params": "Values for the preset's declared environment parameters.",
  "workflow.steps[].endCondition.passRetryPrompt": "Template for the prompt sent after the end condition passes and onPass is 'retry'. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource); both prefixes are substituted on a pass retry. If omitted, the step's own prompt is re-sent.",
  "workflow.steps[].endCondition.resumeSessionOnRetry": "Whether retries continue in the same session. Default: true (retries resume the existing session for context continuity). Set to false to start a fresh session for each retry.",
  "workflow.steps[].endCondition.retryPrompt": "Template for retry prompt. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource). $preCondition:* works in the step and retry prompts; $endCondition:* is only available in the retry prompt.",
  "workflow.steps[].endCondition.returns": "Removed — renamed to `expected`, and 'true'/'false' are no longer mapped onto exit codes. Omit it entirely to pass on exit code 0.",
  "workflow.steps[].endCondition.script": "Shell command or path to script. Relative paths are checked in this order: execution directory, workspace root, `.ctrlyoke/`, then `~/.ctrlyoke/scripts/`.",
  "workflow.steps[].endCondition.shell": "Pin the shell that runs this script's inline text. Used only when `script` is inline text rather than a path to a script file with a known extension. Free-form executable name or path, e.g. \"pwsh\", \"bash\", \"cmd\". Overrides the `terminal.shellExecutable` setting for this one script; falls back to it, then platform auto-detect, when omitted. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow.steps[].endCondition.timeoutSec": "Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].endCondition.use": "Name of the workflow condition preset.",
  "workflow.steps[].env": "Environment map consumed by the script process. Secret references are allowed only as ${secret:NAME} values.",
  "workflow.steps[].errorBehavior": "Internal-error policy for every step phase: pre-conditions, prompts/harnesses, end-conditions, and script steps. Resolves prompt → workflow → the `defaults.errorBehavior` setting. Worktree setup is outside this policy: setup runs before any step is in flight, so a non-succeeded setup blocks the worktree and the next Run is the recovery gesture. Use null to explicitly disable an inherited policy.",
  "workflow.steps[].errorBehavior.maxRetries": "Maximum retry attempts when onError is retry or retryPhase. When omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].errorBehavior.onError": "What to do when a step phase cannot run or otherwise encounters an internal error. 'stopWorkflow': fail the step and stop the workflow (default). 'retry': re-run the whole step from its pre-condition, starting a fresh harness session; a harness error while sending an end-condition retry prompt also restarts the whole step. 'retryPhase': re-run only the phase that errored — an errored end-condition re-runs just its script against the existing response without another AI call, and a failed prompt is re-sent in a fresh harness session without re-running the pre-condition; if an end-condition retry prompt send fails, that retry prompt is resent in the existing session when available, otherwise a fresh session. For pre-conditions and script steps, retryPhase behaves like retry. 'continue': proceed as if the phase had not errored and record a warning. Each phase keeps its own retry count. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].errorBehavior.retryDelaySec": "Delay before retrying, in seconds. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].executionMode": "Where this step runs. 'interactive' uses a live PTY/TUI; 'headless' runs in the background with output in the Output panel. Pre/end-condition scripts always run headless. Omitting this field inherits the workflow/global default. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].expected": "Value the compare source is compared against. Omit it to pass when the script exits 0 — there is no boolean form, and 'true'/'false' are not accepted as exit-code values. Omitting it while `compareSource` or `operator` states a comparison is allowed but ignores that comparison and still falls back to exit code 0; the dashboard flags this as a warning rather than refusing the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow.steps[].failFast": "Stop the remaining members as soon as one member fails. Default: true. Not substituted: This structural field or identity value stays as authored.",
  "workflow.steps[].harness": "Harness to use for this prompt. Determines which AI CLI executes the prompt. Optional - defaults to the `defaults.harness` setting.",
  "workflow.steps[].hooks": "User-defined hooks run alongside ctrlyoke's completion-detection hooks. Supported events vary by harness; unsupported events are silently skipped.",
  "workflow.steps[].hooks[].command": "Command to execute. Resolved relative to workspace root if not absolute.",
  "workflow.steps[].hooks[].env": "Each hook receives only its own env values, merged over the harness environment when it runs. These values are not added to the harness process environment, but are written to a per-step temp file readable by the local user, so they are not hidden from a model with shell access. Secret references are allowed only as ${secret:NAME} values.",
  "workflow.steps[].hooks[].event": "Logical hook event. Unsupported events for the active harness are silently skipped. 'stop' maps to Stop (Claude/Qwen/Antigravity), Stop (Codex), agentStop (Copilot). 'notification' maps to Notification (Claude/Qwen), notification (Copilot), and is n/a for Codex/Antigravity/OpenCode.",
  "workflow.steps[].hooks[].timeoutSec": "Maximum time a user hook may run, in seconds. Applied by Copilot, Claude Code, Codex, Qwen Code, Antigravity, and OpenCode; harnesses that do not support per-hook timeouts use their own limit.",
  "workflow.steps[].ignoreCase": "Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].mcpServers": "MCP servers to attach to the harness for this prompt/workflow. Registry IDs resolve against ctrlyoke's managed MCP registry. Include \"ctrlyoke\" to let the harness append steps through ctrlyoke's MCP server (a dynamic workflow). Use /mcp:<server-id> in the prompt to force-attach a managed server; an inline reference wins over null, which otherwise explicitly disables inherited servers. Not substituted: Entries launch programs and carry authored secret grants.",
  "workflow.steps[].mcpServers[]": "A well-known MCP server ID, a user-defined server configuration, or the built-in `ctrlyoke` server with optional deniedTools. For the built-in server, deniedTools lists bare tool names to disable (for example, [\"append_step\"]).",
  "workflow.steps[].mcpServers[].args": "Arguments to pass to the command (stdio servers only)",
  "workflow.steps[].mcpServers[].autoApprove": "Tools to auto-approve from this MCP server: true = all tools, string[] = tool names. For Copilot CLI, server IDs must not match built-in permission kinds or contain whitespace, parentheses, or commas, and tool names must not contain parentheses or commas.",
  "workflow.steps[].mcpServers[].command": "Command to run the MCP server process (stdio servers, e.g. \"npx\" or \"node\")",
  "workflow.steps[].mcpServers[].deniedTools": "Tool names from this server to deny at execution time. Use bare tool names without the mcp__<serverid>__ prefix (e.g. [\"append_step\"]). Translated to mcp__<id>__<tool> deny patterns and merged into the harness permission args. Supported on harnesses that accept tool deny patterns.",
  "workflow.steps[].mcpServers[].description": "Human-readable description shown in MCP Manager. ctrlyoke-only metadata — deliberately omitted by every harness export path so it never leaks an unrecognized key into an external tool's native config file.",
  "workflow.steps[].mcpServers[].env": "Environment variables for the server process (stdio servers only)",
  "workflow.steps[].mcpServers[].headers": "HTTP headers to send with every request (remote servers only, e.g. { \"Authorization\": \"Bearer token\" }). Secret references are allowed as ${secret:NAME} values.",
  "workflow.steps[].mcpServers[].id": "Unique server identifier",
  "workflow.steps[].mcpServers[].transport": "Transport protocol for remote servers. Defaults to \"streamable-http\".",
  "workflow.steps[].mcpServers[].url": "Remote endpoint URL for streamable-http or SSE servers (e.g. \"https://mcp.example.com\")",
  "workflow.steps[].model": "AI model to use for this prompt. Model IDs are harness-specific, so a workflow-level model applies only to steps that run on the workflow's harness; a step on another harness that omits model uses that harness's defaults.models setting. Some harnesses replace a model they don't support with their default and log a warning, while others pass it through and the harness CLI may reject it. 'none' (None (harness default) in the dashboard) passes no model flag, so the harness CLI uses its own configured default model; it is also the out-of-the-box defaults.models value for every harness. Use it as well when you pass the model yourself in additionalArgs (e.g. a custom Bedrock model string). Optional - defaults to the harness's defaults.models setting.",
  "workflow.steps[].name": "Optional human-readable display label shown in the ctrlyoke dashboard. If omitted, the dashboard shows a preview of the step's prompt or script text. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow.steps[].onFail": "What to do when the script fails or its `returns` check does not match. 'continue': log a warning and advance the queue. 'stopWorkflow': halt execution (default). A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].onPass": "What to do when the script passes (exit 0 / returns matches). 'continue': advance the queue (default). 'stopWorkflow': halt execution immediately. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].operator": "How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].parallel": "The prompt, script or workflow steps that run concurrently. Groups cannot be nested. Not substituted: This structural field or identity value stays as authored.",
  "workflow.steps[].parallel[]": "Shared execution configuration properties used across workflow-level defaults, prompt-level overrides, and runtime metadata",
  "workflow.steps[].parallel[]._runtime": "Per-prompt runtime execution metadata (optional, added automatically during execution). Not substituted: This structural field or identity value stays as authored.",
  "workflow.steps[].parallel[]._runtime.additionalArgs": "Additional CLI flags appended to ctrlyoke's standard argument set. ctrlyoke continues to manage model, permissions, workspace dirs, and session flags normally. Tokens are injected before the tool permission args. Applies to all harnesses (copilot-cli, claude-cli, codex-cli, opencode-cli, qwen-cli, antigravity-cli). Flags are harness-specific, so workflow-level additionalArgs apply only to steps that run on the workflow's harness; a step on another harness that omits additionalArgs uses that harness's defaults.additionalArgs setting. On a step, null (None in the step properties) disables additional args even if the workflow or settings define some. Example: \"--effort high --max-turns 10\"",
  "workflow.steps[].parallel[]._runtime.agent": "Portable ctrlyoke prompt attachment. Specify ONLY the agent name without file extensions (e.g., 'ctrlyoke-workflow-composer' for file 'ctrlyoke-workflow-composer.agent.md'). ctrlyoke attaches the agent's content to the prompt wrapped in <agentInstructions> tags, so it works the same on every harness. Native harness agent discovery is managed separately in the Agents & Skills settings page and does not determine workflow agent support. On a step, null (None in the step properties) disables the agent inherited from the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow.steps[].parallel[]._runtime.childRunRef": "Run reference of the child run, used to locate its output and history.",
  "workflow.steps[].parallel[]._runtime.childWorkflowKey": "Lineage key of the child run.",
  "workflow.steps[].parallel[]._runtime.completedAt": "Timestamp when this prompt completed execution (set for all terminal states, not just successful completion)",
  "workflow.steps[].parallel[]._runtime.contextWindowSize": "Context window size in tokens, captured from the last completed output",
  "workflow.steps[].parallel[]._runtime.contextWindowUsed": "Context window tokens in use, captured from the last completed output",
  "workflow.steps[].parallel[]._runtime.elapsed": "Completed prompt duration in seconds",
  "workflow.steps[].parallel[]._runtime.endCondition": "End condition validation to run after this prompt completes. On a step, null (None in the step properties) disables the inherited workflow end condition, even if the workflow defines one. Omitting this field inherits the workflow-level end condition (if any).",
  "workflow.steps[].parallel[]._runtime.endCondition.compareSource": "Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].parallel[]._runtime.endCondition.env": "Environment map consumed by the script process. Secret references are allowed only as ${secret:NAME} values.",
  "workflow.steps[].parallel[]._runtime.endCondition.expected": "Value the compare source is compared against. Omit it to pass when the script exits 0 — there is no boolean form, and 'true'/'false' are not accepted as exit-code values. Omitting it while `compareSource` or `operator` states a comparison is allowed but ignores that comparison and still falls back to exit code 0; the dashboard flags this as a warning rather than refusing the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow.steps[].parallel[]._runtime.endCondition.ignoreCase": "Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].parallel[]._runtime.endCondition.maxRetries": "Maximum number of retry attempts. `-1` means unlimited. 0 means no retries by default, or 1-100 for a specific limit. When onPass or onFail is 'retry' and this field is omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].parallel[]._runtime.endCondition.mcpLiteralEnvKeys": "Internal provenance for MCP supplied literal env values.",
  "workflow.steps[].parallel[]._runtime.endCondition.onFail": "What to do when end condition fails. 'retry': re-run the AI prompt (up to maxRetries times); if retryPrompt is omitted, a fallback prompt includes the expected and actual values and script output. When maxRetries is omitted, one retry is allowed. 'continue': advance to the next step even if validation fails. 'stopWorkflow': halt execution at the first failure, even when retryPrompt is set. When onFail is omitted, a retryPrompt with a non-zero maxRetries (on the condition or in defaults.endCondition.maxRetries) retries before stopping; without one the workflow stops. An explicit onFail always wins over retryPrompt. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].parallel[]._runtime.endCondition.onPass": "What to do when the end condition passes. 'continue': advance to the next step (default). 'retry': re-run the step's prompt while the condition keeps passing, up to maxRetries; exhausting the retries advances to the next step. A failure during the loop is handled by onFail. 'stopWorkflow': halt execution immediately. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].parallel[]._runtime.endCondition.operator": "How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].parallel[]._runtime.endCondition.params": "Values for the preset's declared environment parameters.",
  "workflow.steps[].parallel[]._runtime.endCondition.passRetryPrompt": "Template for the prompt sent after the end condition passes and onPass is 'retry'. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource); both prefixes are substituted on a pass retry. If omitted, the step's own prompt is re-sent.",
  "workflow.steps[].parallel[]._runtime.endCondition.resumeSessionOnRetry": "Whether retries continue in the same session. Default: true (retries resume the existing session for context continuity). Set to false to start a fresh session for each retry.",
  "workflow.steps[].parallel[]._runtime.endCondition.retryPrompt": "Template for retry prompt. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource). $preCondition:* works in the step and retry prompts; $endCondition:* is only available in the retry prompt.",
  "workflow.steps[].parallel[]._runtime.endCondition.returns": "Removed — renamed to `expected`, and 'true'/'false' are no longer mapped onto exit codes. Omit it entirely to pass on exit code 0.",
  "workflow.steps[].parallel[]._runtime.endCondition.script": "Shell command or path to script. Relative paths are checked in this order: execution directory, workspace root, `.ctrlyoke/`, then `~/.ctrlyoke/scripts/`.",
  "workflow.steps[].parallel[]._runtime.endCondition.shell": "Pin the shell that runs this script's inline text. Used only when `script` is inline text rather than a path to a script file with a known extension. Free-form executable name or path, e.g. \"pwsh\", \"bash\", \"cmd\". Overrides the `terminal.shellExecutable` setting for this one script; falls back to it, then platform auto-detect, when omitted. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow.steps[].parallel[]._runtime.endCondition.timeoutSec": "Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].parallel[]._runtime.endCondition.use": "Name of the workflow condition preset.",
  "workflow.steps[].parallel[]._runtime.errorBehavior": "Internal-error policy for every step phase: pre-conditions, prompts/harnesses, end-conditions, and script steps. Resolves prompt → workflow → the `defaults.errorBehavior` setting. Worktree setup is outside this policy: setup runs before any step is in flight, so a non-succeeded setup blocks the worktree and the next Run is the recovery gesture. Use null to explicitly disable an inherited policy.",
  "workflow.steps[].parallel[]._runtime.errorBehavior.maxRetries": "Maximum retry attempts when onError is retry or retryPhase. When omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].parallel[]._runtime.errorBehavior.onError": "What to do when a step phase cannot run or otherwise encounters an internal error. 'stopWorkflow': fail the step and stop the workflow (default). 'retry': re-run the whole step from its pre-condition, starting a fresh harness session; a harness error while sending an end-condition retry prompt also restarts the whole step. 'retryPhase': re-run only the phase that errored — an errored end-condition re-runs just its script against the existing response without another AI call, and a failed prompt is re-sent in a fresh harness session without re-running the pre-condition; if an end-condition retry prompt send fails, that retry prompt is resent in the existing session when available, otherwise a fresh session. For pre-conditions and script steps, retryPhase behaves like retry. 'continue': proceed as if the phase had not errored and record a warning. Each phase keeps its own retry count. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].parallel[]._runtime.errorBehavior.retryDelaySec": "Delay before retrying, in seconds. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].parallel[]._runtime.executionMode": "Where this step runs. 'interactive' uses a live PTY/TUI; 'headless' runs in the background with output in the Output panel. Pre/end-condition scripts always run headless. Omitting this field inherits the workflow/global default. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].parallel[]._runtime.failureKind": "Structured classification of the last failure for this step.",
  "workflow.steps[].parallel[]._runtime.failureMessage": "Human-readable message describing the last harness/session failure.",
  "workflow.steps[].parallel[]._runtime.harness": "Harness to use for this prompt. Determines which AI CLI executes the prompt. Optional - defaults to the `defaults.harness` setting.",
  "workflow.steps[].parallel[]._runtime.hooks": "User-defined hooks run alongside ctrlyoke's completion-detection hooks. Supported events vary by harness; unsupported events are silently skipped.",
  "workflow.steps[].parallel[]._runtime.hooks[].command": "Command to execute. Resolved relative to workspace root if not absolute.",
  "workflow.steps[].parallel[]._runtime.hooks[].env": "Each hook receives only its own env values, merged over the harness environment when it runs. These values are not added to the harness process environment, but are written to a per-step temp file readable by the local user, so they are not hidden from a model with shell access. Secret references are allowed only as ${secret:NAME} values.",
  "workflow.steps[].parallel[]._runtime.hooks[].event": "Logical hook event. Unsupported events for the active harness are silently skipped. 'stop' maps to Stop (Claude/Qwen/Antigravity), Stop (Codex), agentStop (Copilot). 'notification' maps to Notification (Claude/Qwen), notification (Copilot), and is n/a for Codex/Antigravity/OpenCode.",
  "workflow.steps[].parallel[]._runtime.hooks[].timeoutSec": "Maximum time a user hook may run, in seconds. Applied by Copilot, Claude Code, Codex, Qwen Code, Antigravity, and OpenCode; harnesses that do not support per-hook timeouts use their own limit.",
  "workflow.steps[].parallel[]._runtime.mcpServers": "MCP servers to attach to the harness for this prompt/workflow. Registry IDs resolve against ctrlyoke's managed MCP registry. Include \"ctrlyoke\" to let the harness append steps through ctrlyoke's MCP server (a dynamic workflow). Use /mcp:<server-id> in the prompt to force-attach a managed server; an inline reference wins over null, which otherwise explicitly disables inherited servers. Not substituted: Entries launch programs and carry authored secret grants.",
  "workflow.steps[].parallel[]._runtime.mcpServers[]": "A well-known MCP server ID, a user-defined server configuration, or the built-in `ctrlyoke` server with optional deniedTools. For the built-in server, deniedTools lists bare tool names to disable (for example, [\"append_step\"]).",
  "workflow.steps[].parallel[]._runtime.mcpServers[].args": "Arguments to pass to the command (stdio servers only)",
  "workflow.steps[].parallel[]._runtime.mcpServers[].autoApprove": "Tools to auto-approve from this MCP server: true = all tools, string[] = tool names. For Copilot CLI, server IDs must not match built-in permission kinds or contain whitespace, parentheses, or commas, and tool names must not contain parentheses or commas.",
  "workflow.steps[].parallel[]._runtime.mcpServers[].command": "Command to run the MCP server process (stdio servers, e.g. \"npx\" or \"node\")",
  "workflow.steps[].parallel[]._runtime.mcpServers[].deniedTools": "Tool names from this server to deny at execution time. Use bare tool names without the mcp__<serverid>__ prefix (e.g. [\"append_step\"]). Translated to mcp__<id>__<tool> deny patterns and merged into the harness permission args. Supported on harnesses that accept tool deny patterns.",
  "workflow.steps[].parallel[]._runtime.mcpServers[].description": "Human-readable description shown in MCP Manager. ctrlyoke-only metadata — deliberately omitted by every harness export path so it never leaks an unrecognized key into an external tool's native config file.",
  "workflow.steps[].parallel[]._runtime.mcpServers[].env": "Environment variables for the server process (stdio servers only)",
  "workflow.steps[].parallel[]._runtime.mcpServers[].headers": "HTTP headers to send with every request (remote servers only, e.g. { \"Authorization\": \"Bearer token\" }). Secret references are allowed as ${secret:NAME} values.",
  "workflow.steps[].parallel[]._runtime.mcpServers[].id": "Unique server identifier",
  "workflow.steps[].parallel[]._runtime.mcpServers[].transport": "Transport protocol for remote servers. Defaults to \"streamable-http\".",
  "workflow.steps[].parallel[]._runtime.mcpServers[].url": "Remote endpoint URL for streamable-http or SSE servers (e.g. \"https://mcp.example.com\")",
  "workflow.steps[].parallel[]._runtime.model": "AI model to use for this prompt. Model IDs are harness-specific, so a workflow-level model applies only to steps that run on the workflow's harness; a step on another harness that omits model uses that harness's defaults.models setting. Some harnesses replace a model they don't support with their default and log a warning, while others pass it through and the harness CLI may reject it. 'none' (None (harness default) in the dashboard) passes no model flag, so the harness CLI uses its own configured default model; it is also the out-of-the-box defaults.models value for every harness. Use it as well when you pass the model yourself in additionalArgs (e.g. a custom Bedrock model string). Optional - defaults to the harness's defaults.models setting.",
  "workflow.steps[].parallel[]._runtime.preCondition": "Script gate that runs before the prompt. Determines whether to run the prompt, skip it, or stop the workflow. When set at workflow level, all prompts inherit it unless overridden. On a step, null (None in the step properties) disables an inherited pre-condition.",
  "workflow.steps[].parallel[]._runtime.preCondition.compareSource": "Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].parallel[]._runtime.preCondition.env": "Environment map consumed by the script process. Secret references are allowed only as ${secret:NAME} values.",
  "workflow.steps[].parallel[]._runtime.preCondition.expected": "Value the compare source is compared against. Omit it to pass when the script exits 0 — there is no boolean form, and 'true'/'false' are not accepted as exit-code values. Omitting it while `compareSource` or `operator` states a comparison is allowed but ignores that comparison and still falls back to exit code 0; the dashboard flags this as a warning rather than refusing the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow.steps[].parallel[]._runtime.preCondition.ignoreCase": "Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].parallel[]._runtime.preCondition.maxRetries": "Maximum number of retry attempts. `-1` means unlimited. 0 means no retries by default, or 1-100 for a specific limit. When onPass or onFail is 'retry' and this field is omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].parallel[]._runtime.preCondition.mcpLiteralEnvKeys": "Internal provenance for MCP supplied literal env values.",
  "workflow.steps[].parallel[]._runtime.preCondition.onFail": "What to do when the pre-condition check fails. 'continue': run the prompt anyway (pre-condition is advisory). 'skipPrompt': skip this prompt and advance the queue (default). 'stopWorkflow': halt execution. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].parallel[]._runtime.preCondition.onPass": "What to do when the pre-condition check passes (script exits 0 / returns matches). 'continue': run the prompt (default). 'skipPrompt': skip this prompt and advance the queue. 'stopWorkflow': halt execution. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].parallel[]._runtime.preCondition.operator": "How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].parallel[]._runtime.preCondition.params": "Values for the preset's declared environment parameters.",
  "workflow.steps[].parallel[]._runtime.preCondition.passRetryPrompt": "Template for the prompt sent after the end condition passes and onPass is 'retry'. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource); both prefixes are substituted on a pass retry. If omitted, the step's own prompt is re-sent.",
  "workflow.steps[].parallel[]._runtime.preCondition.retryPrompt": "Template for retry prompt. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource). $preCondition:* works in the step and retry prompts; $endCondition:* is only available in the retry prompt.",
  "workflow.steps[].parallel[]._runtime.preCondition.returns": "Removed — renamed to `expected`, and 'true'/'false' are no longer mapped onto exit codes. Omit it entirely to pass on exit code 0.",
  "workflow.steps[].parallel[]._runtime.preCondition.script": "Shell command or path to script. Relative paths are checked in this order: execution directory, workspace root, `.ctrlyoke/`, then `~/.ctrlyoke/scripts/`.",
  "workflow.steps[].parallel[]._runtime.preCondition.shell": "Pin the shell that runs this script's inline text. Used only when `script` is inline text rather than a path to a script file with a known extension. Free-form executable name or path, e.g. \"pwsh\", \"bash\", \"cmd\". Overrides the `terminal.shellExecutable` setting for this one script; falls back to it, then platform auto-detect, when omitted. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow.steps[].parallel[]._runtime.preCondition.timeoutSec": "Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].parallel[]._runtime.preCondition.use": "Name of the workflow condition preset.",
  "workflow.steps[].parallel[]._runtime.priorContext": "Controls injection of prior prompt outputs into this prompt's text before sending to the AI. 'all' injects all prior queue prompt outputs; 'previous' injects the immediately preceding queue prompt output; 'none' disables injection; 'finalStepAll' injects all previous final-step pass outputs; 'finalStepPrevious' injects the immediately preceding final-step pass output; { previous: N } injects the last N queue outputs before this prompt; an array of integers ([1, 3]) injects specific prompts by 1-based index; or { workflow, run? } imports resolved output from a completed run of another workflow in this workspace. 'workflow' accepts the workflow's name, workflow key, or key without its timestamp suffix; 'run' is an optional run number or stable run reference. When 'run' is omitted, the workflow's latest completed run is used. Addresses never contain local paths. When omitted, no context is injected. Note: combining with resumeSession:true may duplicate context (accepted limitation). Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow.steps[].parallel[]._runtime.priorContext.parent": "Which of the parent workflow's outputs to include, chosen like a same-run priorContext: a keyword, step numbers in the parent's own numbering, or { previous: N }. It does not take another run or a nested { parent }.",
  "workflow.steps[].parallel[]._runtime.priorContext.parent.previous": "How many of the most recent earlier outputs to include",
  "workflow.steps[].parallel[]._runtime.priorContext.parent[]": "1-based prompt number",
  "workflow.steps[].parallel[]._runtime.priorContext.previous": "How many of the most recent earlier outputs to include",
  "workflow.steps[].parallel[]._runtime.priorContext.run": "Which run of the workflow to import: its number, or its run reference. Omit it to use the workflow's latest completed run, which moves on as new runs complete. A run named here cannot be deleted while a workflow references it. A string placeholder resolves at dispatch and must become an integer or stable run reference.",
  "workflow.steps[].parallel[]._runtime.priorContext.workflow": "The workflow to import from, in this workspace: its workflow key (Copy Workflow Key in the workflow list's context menu), its name, or its key without the timestamp suffix. Names are matched case-insensitively, and a name shared by several workflows is an error at execution, so use the key to be exact.",
  "workflow.steps[].parallel[]._runtime.priorContextDetail": "How much prior output to include. 'full' includes the complete bounded transcript; 'summary' includes the authored prompt head, changed files, and text tail. Resolves prompt → workflow. Inline :summary references ($previous:summary, $step:summary:1,3) select summary for that reference. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].parallel[]._runtime.priorContext[]": "1-based prompt number",
  "workflow.steps[].parallel[]._runtime.resolvedWorkflowPath": "Absolute path the workflow reference resolved to when the child launched.",
  "workflow.steps[].parallel[]._runtime.resumeSession": "Whether this step continues an earlier step's conversation instead of starting a new session. When omitted, a step inherits the workflow's value and a workflow inherits the `defaults.resumeSession` setting (default: true). Without a sessionId, a resuming step continues the most recent earlier step on the same harness, skipping steps that ran on other harnesses; the first step always starts a new session. Set false where each step must start fresh, such as orchestrated loops whose steps are self-contained. Retries continue in the same session by default; set endCondition.resumeSessionOnRetry=false to start a fresh session for each retry. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].parallel[]._runtime.retryCount": "Number of retry attempts for this prompt",
  "workflow.steps[].parallel[]._runtime.rewoundFailure": "Set when a failed step was rewound to pending, so its earlier history stays owned by this queue position.",
  "workflow.steps[].parallel[]._runtime.sandbox": "Terminal-command containment, separate from tool approval. `true` turns the harness's sandbox on: terminal commands may write only what `sandboxMode` allows. `false` (the shipped `defaults.sandbox`) turns the harness's sandbox off, overriding a sandbox you enabled in the harness's own settings: Codex gets `-s danger-full-access`, Claude Code `sandbox.enabled: false`, Copilot CLI `--no-sandbox` and Qwen Code `--sandbox=false` with `QWEN_SANDBOX=false`; Antigravity CLI and OpenCode have nothing to turn off. An organization or managed policy that forces a sandbox still wins. `null` (None) passes no sandbox flags, so the harness's own settings apply; with `toolPermissions` mode `none` it hands both axes to the harness. When absent, inherits the workflow, then `defaults.sandbox`. Network access, harness file tools and MCP servers follow each harness's own sandbox policy. Only Codex CLI and Claude Code support `true`: on Copilot CLI, Antigravity CLI, Qwen Code and OpenCode a `true` written in the workflow or step fails the step at launch, while one inherited from `defaults.sandbox` is skipped with a warning and the harness's own settings apply. Not substituted: Permission posture must match the reviewed value.",
  "workflow.steps[].parallel[]._runtime.sandboxMode": "How strict `sandbox: true` is. `workspace-write` (the default) lets terminal commands write the workspace roots, approved external roots, temp directories and the harness's own caches. `read-only` lets them write none of the workspace: Codex runs `-s read-only` (which also covers its file edits), and Claude Code denies Bash writes to the workspace roots, while its built-in Write and Edit tools still follow tool permissions. Has no effect unless `sandbox` resolves to `true`. Resolves step → workflow → the `defaults.sandboxMode` setting. Not substituted: Permission posture must match the reviewed value.",
  "workflow.steps[].parallel[]._runtime.secrets": "Secret environment-variable names granted to this prompt or workflow. Prompt-level secrets replace workflow-level secrets (no merging). Use null to explicitly disable an inherited grant array; inline !NAME references in prompt text remain authoritative grants. Not substituted: Secret grant approval is keyed to authored grant names.",
  "workflow.steps[].parallel[]._runtime.sessionId": "Session ID for resuming CLI conversations. Can be: a string (exact CLI session ID to resume), a number (prompt reference: 1 = use session from first prompt), or the special value \"finalStep\" (resume the session established by the most recent final step execution — works on any prompt, not just the final step itself; on first pass when no final step session exists yet, a new session starts). When omitted and resumeSession=true, automatically resumes previous prompt's session. Working file runtime metadata stores the actual session ID used during execution. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow.steps[].parallel[]._runtime.skills": "Portable ctrlyoke prompt attachments. For skills found inside a trusted root, ctrlyoke adds the skill name, path, and description to the prompt so the harness can read the SKILL.md file when it uses the skill; skill files outside trusted roots are read and embedded. This makes workflow skills available on every harness. The Agents & Skills settings page separately manages optional harness-native discovery directories whose behavior varies by harness; native discovery does not determine workflow skills support. Prompt-level skills replace workflow-level skills (no merging). On a step, null (None in the step properties) disables inherited workflow skills; skills declared by the selected agent still attach. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow.steps[].parallel[]._runtime.startedAt": "Timestamp when the executor claimed this step for dispatch",
  "workflow.steps[].parallel[]._runtime.stepId": "Stable internal identity for this queue step within its run",
  "workflow.steps[].parallel[]._runtime.terminalFailure": "Whether a failed member remains terminal for its parallel group. False when a per-step continue policy resolved the failure.",
  "workflow.steps[].parallel[]._runtime.terminalStatus": "Terminal state of this prompt. Absent or 'completed' means successful completion. 'noTurnStarted' means the harness handled submitted input without beginning an AI turn. Used to restore the correct visual status after a working file reload.",
  "workflow.steps[].parallel[]._runtime.toolPermissions": "Tool permission overrides for this prompt/workflow. Resolves prompt → workflow → the `defaults.toolPermissions` setting. Set mode to 'none' to pass no permission flags and rely entirely on the harness's own local configuration; null behaves the same as mode 'none'. Not substituted: Permission posture must match the reviewed value.",
  "workflow.steps[].parallel[]._runtime.toolPermissions.allowedTools": "Tool patterns to allow (used in custom mode). Supported by Copilot CLI, Claude CLI, Qwen Code, OpenCode, and Antigravity. Qwen uses inline granular support. OpenCode delivers permissions through OPENCODE_CONFIG_CONTENT and writes no workspace opencode.json. Antigravity cannot translate web search or subagent tools, or allow a command chain piecemeal. Codex has no allow list, so Allowed Tools are NOT ENFORCED there; its sandbox and approval modes decide what runs.",
  "workflow.steps[].parallel[]._runtime.toolPermissions.deniedTools": "Tool patterns to deny (takes precedence over allow list). Supported by Copilot CLI, Claude CLI, Qwen Code, OpenCode, and Antigravity. Qwen uses inline granular support. OpenCode delivers permissions through OPENCODE_CONFIG_CONTENT and writes no workspace opencode.json. Antigravity cannot translate web search, subagent, or list/search denials. Codex enforces only `mcp__<server>__<tool>` entries for MCP servers the workflow attaches, passed as that server's `disabled_tools`; it does NOT ENFORCE shell or other tool patterns.",
  "workflow.steps[].parallel[]._runtime.toolPermissions.headlessApprovalTimeoutSec": "Maximum time in seconds to wait for a dashboard response to a headless approval request. Qwen Code may impose a lower limit on older versions.",
  "workflow.steps[].parallel[]._runtime.toolPermissions.headlessApprovals": "How a headless step handles a tool approval request. `deny` answers immediately; `ask` publishes a request to connected dashboards and denies if no dashboard can answer. Applies to Claude Code `custom` requests and `auto` judge escalations, Qwen Code approval requests, Codex CLI 0.146.0+ command, file-change and permission requests, Copilot CLI 1.0.112+ ACP requests in `custom` mode, and OpenCode 2.3.0+ plugin requests when using its private standalone server. OpenCode 1 and OpenCode 2 versions before 2.3.0 continue to reject headless approval requests; an explicit `--server` also disables the per-process control channel. Copilot `auto` stays on its assisted-approval path and does not use this ACP channel. No allow-always option is offered.",
  "workflow.steps[].parallel[]._runtime.toolPermissions.mode": "Permission mode. 'dangerouslyAllowAll' bypasses all restrictions. 'allowAll' auto-grants all but respects the deny list. 'auto' lets the harness's own safety judge approve or block each request; the deny list always blocks, while the allow list pre-approves tools without limiting what runs. Unsupported harnesses run with custom tool permissions and report a warning. Codex auto review can approve sandbox escalations. 'custom' uses allowedTools + deniedTools. 'none' passes no permission flags at all — it does not deny tools; the harness applies whatever permissions are configured in its own local settings (e.g. ~/.claude/settings.json, Copilot CLI config). Not substituted: This structural field or identity value stays as authored.",
  "workflow.steps[].parallel[].additionalArgs": "Additional CLI flags appended to ctrlyoke's standard argument set. ctrlyoke continues to manage model, permissions, workspace dirs, and session flags normally. Tokens are injected before the tool permission args. Applies to all harnesses (copilot-cli, claude-cli, codex-cli, opencode-cli, qwen-cli, antigravity-cli). Flags are harness-specific, so workflow-level additionalArgs apply only to steps that run on the workflow's harness; a step on another harness that omits additionalArgs uses that harness's defaults.additionalArgs setting. On a step, null (None in the step properties) disables additional args even if the workflow or settings define some. Example: \"--effort high --max-turns 10\"",
  "workflow.steps[].parallel[].agent": "Portable ctrlyoke prompt attachment. Specify ONLY the agent name without file extensions (e.g., 'ctrlyoke-workflow-composer' for file 'ctrlyoke-workflow-composer.agent.md'). ctrlyoke attaches the agent's content to the prompt wrapped in <agentInstructions> tags, so it works the same on every harness. Native harness agent discovery is managed separately in the Agents & Skills settings page and does not determine workflow agent support. On a step, null (None in the step properties) disables the agent inherited from the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow.steps[].parallel[].color": "Optional authored identity colour for this step. Not substituted: This structural field or identity value stays as authored.",
  "workflow.steps[].parallel[].compareSource": "Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].parallel[].enabled": "Whether this step executes. A whole-value {{name}} placeholder is coerced to boolean and validated at run start.",
  "workflow.steps[].parallel[].endCondition": "End condition validation to run after this prompt completes. On a step, null (None in the step properties) disables the inherited workflow end condition, even if the workflow defines one. Omitting this field inherits the workflow-level end condition (if any).",
  "workflow.steps[].parallel[].endCondition.compareSource": "Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].parallel[].endCondition.env": "Environment map consumed by the script process. Secret references are allowed only as ${secret:NAME} values.",
  "workflow.steps[].parallel[].endCondition.expected": "Value the compare source is compared against. Omit it to pass when the script exits 0 — there is no boolean form, and 'true'/'false' are not accepted as exit-code values. Omitting it while `compareSource` or `operator` states a comparison is allowed but ignores that comparison and still falls back to exit code 0; the dashboard flags this as a warning rather than refusing the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow.steps[].parallel[].endCondition.ignoreCase": "Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].parallel[].endCondition.maxRetries": "Maximum number of retry attempts. `-1` means unlimited. 0 means no retries by default, or 1-100 for a specific limit. When onPass or onFail is 'retry' and this field is omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].parallel[].endCondition.mcpLiteralEnvKeys": "Internal provenance for MCP supplied literal env values.",
  "workflow.steps[].parallel[].endCondition.onFail": "What to do when end condition fails. 'retry': re-run the AI prompt (up to maxRetries times); if retryPrompt is omitted, a fallback prompt includes the expected and actual values and script output. When maxRetries is omitted, one retry is allowed. 'continue': advance to the next step even if validation fails. 'stopWorkflow': halt execution at the first failure, even when retryPrompt is set. When onFail is omitted, a retryPrompt with a non-zero maxRetries (on the condition or in defaults.endCondition.maxRetries) retries before stopping; without one the workflow stops. An explicit onFail always wins over retryPrompt. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].parallel[].endCondition.onPass": "What to do when the end condition passes. 'continue': advance to the next step (default). 'retry': re-run the step's prompt while the condition keeps passing, up to maxRetries; exhausting the retries advances to the next step. A failure during the loop is handled by onFail. 'stopWorkflow': halt execution immediately. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].parallel[].endCondition.operator": "How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].parallel[].endCondition.params": "Values for the preset's declared environment parameters.",
  "workflow.steps[].parallel[].endCondition.passRetryPrompt": "Template for the prompt sent after the end condition passes and onPass is 'retry'. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource); both prefixes are substituted on a pass retry. If omitted, the step's own prompt is re-sent.",
  "workflow.steps[].parallel[].endCondition.resumeSessionOnRetry": "Whether retries continue in the same session. Default: true (retries resume the existing session for context continuity). Set to false to start a fresh session for each retry.",
  "workflow.steps[].parallel[].endCondition.retryPrompt": "Template for retry prompt. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource). $preCondition:* works in the step and retry prompts; $endCondition:* is only available in the retry prompt.",
  "workflow.steps[].parallel[].endCondition.returns": "Removed — renamed to `expected`, and 'true'/'false' are no longer mapped onto exit codes. Omit it entirely to pass on exit code 0.",
  "workflow.steps[].parallel[].endCondition.script": "Shell command or path to script. Relative paths are checked in this order: execution directory, workspace root, `.ctrlyoke/`, then `~/.ctrlyoke/scripts/`.",
  "workflow.steps[].parallel[].endCondition.shell": "Pin the shell that runs this script's inline text. Used only when `script` is inline text rather than a path to a script file with a known extension. Free-form executable name or path, e.g. \"pwsh\", \"bash\", \"cmd\". Overrides the `terminal.shellExecutable` setting for this one script; falls back to it, then platform auto-detect, when omitted. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow.steps[].parallel[].endCondition.timeoutSec": "Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].parallel[].endCondition.use": "Name of the workflow condition preset.",
  "workflow.steps[].parallel[].env": "Environment map consumed by the script process. Secret references are allowed only as ${secret:NAME} values.",
  "workflow.steps[].parallel[].errorBehavior": "Internal-error policy for every step phase: pre-conditions, prompts/harnesses, end-conditions, and script steps. Resolves prompt → workflow → the `defaults.errorBehavior` setting. Worktree setup is outside this policy: setup runs before any step is in flight, so a non-succeeded setup blocks the worktree and the next Run is the recovery gesture. Use null to explicitly disable an inherited policy.",
  "workflow.steps[].parallel[].errorBehavior.maxRetries": "Maximum retry attempts when onError is retry or retryPhase. When omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].parallel[].errorBehavior.onError": "What to do when a step phase cannot run or otherwise encounters an internal error. 'stopWorkflow': fail the step and stop the workflow (default). 'retry': re-run the whole step from its pre-condition, starting a fresh harness session; a harness error while sending an end-condition retry prompt also restarts the whole step. 'retryPhase': re-run only the phase that errored — an errored end-condition re-runs just its script against the existing response without another AI call, and a failed prompt is re-sent in a fresh harness session without re-running the pre-condition; if an end-condition retry prompt send fails, that retry prompt is resent in the existing session when available, otherwise a fresh session. For pre-conditions and script steps, retryPhase behaves like retry. 'continue': proceed as if the phase had not errored and record a warning. Each phase keeps its own retry count. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].parallel[].errorBehavior.retryDelaySec": "Delay before retrying, in seconds. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].parallel[].executionMode": "Where this step runs. 'interactive' uses a live PTY/TUI; 'headless' runs in the background with output in the Output panel. Pre/end-condition scripts always run headless. Omitting this field inherits the workflow/global default. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].parallel[].expected": "Value the compare source is compared against. Omit it to pass when the script exits 0 — there is no boolean form, and 'true'/'false' are not accepted as exit-code values. Omitting it while `compareSource` or `operator` states a comparison is allowed but ignores that comparison and still falls back to exit code 0; the dashboard flags this as a warning rather than refusing the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow.steps[].parallel[].harness": "Harness to use for this prompt. Determines which AI CLI executes the prompt. Optional - defaults to the `defaults.harness` setting.",
  "workflow.steps[].parallel[].hooks": "User-defined hooks run alongside ctrlyoke's completion-detection hooks. Supported events vary by harness; unsupported events are silently skipped.",
  "workflow.steps[].parallel[].hooks[].command": "Command to execute. Resolved relative to workspace root if not absolute.",
  "workflow.steps[].parallel[].hooks[].env": "Each hook receives only its own env values, merged over the harness environment when it runs. These values are not added to the harness process environment, but are written to a per-step temp file readable by the local user, so they are not hidden from a model with shell access. Secret references are allowed only as ${secret:NAME} values.",
  "workflow.steps[].parallel[].hooks[].event": "Logical hook event. Unsupported events for the active harness are silently skipped. 'stop' maps to Stop (Claude/Qwen/Antigravity), Stop (Codex), agentStop (Copilot). 'notification' maps to Notification (Claude/Qwen), notification (Copilot), and is n/a for Codex/Antigravity/OpenCode.",
  "workflow.steps[].parallel[].hooks[].timeoutSec": "Maximum time a user hook may run, in seconds. Applied by Copilot, Claude Code, Codex, Qwen Code, Antigravity, and OpenCode; harnesses that do not support per-hook timeouts use their own limit.",
  "workflow.steps[].parallel[].ignoreCase": "Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].parallel[].mcpServers": "MCP servers to attach to the harness for this prompt/workflow. Registry IDs resolve against ctrlyoke's managed MCP registry. Include \"ctrlyoke\" to let the harness append steps through ctrlyoke's MCP server (a dynamic workflow). Use /mcp:<server-id> in the prompt to force-attach a managed server; an inline reference wins over null, which otherwise explicitly disables inherited servers. Not substituted: Entries launch programs and carry authored secret grants.",
  "workflow.steps[].parallel[].mcpServers[]": "A well-known MCP server ID, a user-defined server configuration, or the built-in `ctrlyoke` server with optional deniedTools. For the built-in server, deniedTools lists bare tool names to disable (for example, [\"append_step\"]).",
  "workflow.steps[].parallel[].mcpServers[].args": "Arguments to pass to the command (stdio servers only)",
  "workflow.steps[].parallel[].mcpServers[].autoApprove": "Tools to auto-approve from this MCP server: true = all tools, string[] = tool names. For Copilot CLI, server IDs must not match built-in permission kinds or contain whitespace, parentheses, or commas, and tool names must not contain parentheses or commas.",
  "workflow.steps[].parallel[].mcpServers[].command": "Command to run the MCP server process (stdio servers, e.g. \"npx\" or \"node\")",
  "workflow.steps[].parallel[].mcpServers[].deniedTools": "Tool names from this server to deny at execution time. Use bare tool names without the mcp__<serverid>__ prefix (e.g. [\"append_step\"]). Translated to mcp__<id>__<tool> deny patterns and merged into the harness permission args. Supported on harnesses that accept tool deny patterns.",
  "workflow.steps[].parallel[].mcpServers[].description": "Human-readable description shown in MCP Manager. ctrlyoke-only metadata — deliberately omitted by every harness export path so it never leaks an unrecognized key into an external tool's native config file.",
  "workflow.steps[].parallel[].mcpServers[].env": "Environment variables for the server process (stdio servers only)",
  "workflow.steps[].parallel[].mcpServers[].headers": "HTTP headers to send with every request (remote servers only, e.g. { \"Authorization\": \"Bearer token\" }). Secret references are allowed as ${secret:NAME} values.",
  "workflow.steps[].parallel[].mcpServers[].id": "Unique server identifier",
  "workflow.steps[].parallel[].mcpServers[].transport": "Transport protocol for remote servers. Defaults to \"streamable-http\".",
  "workflow.steps[].parallel[].mcpServers[].url": "Remote endpoint URL for streamable-http or SSE servers (e.g. \"https://mcp.example.com\")",
  "workflow.steps[].parallel[].model": "AI model to use for this prompt. Model IDs are harness-specific, so a workflow-level model applies only to steps that run on the workflow's harness; a step on another harness that omits model uses that harness's defaults.models setting. Some harnesses replace a model they don't support with their default and log a warning, while others pass it through and the harness CLI may reject it. 'none' (None (harness default) in the dashboard) passes no model flag, so the harness CLI uses its own configured default model; it is also the out-of-the-box defaults.models value for every harness. Use it as well when you pass the model yourself in additionalArgs (e.g. a custom Bedrock model string). Optional - defaults to the harness's defaults.models setting.",
  "workflow.steps[].parallel[].name": "Optional human-readable display label shown in the ctrlyoke dashboard. If omitted, the dashboard shows a preview of the step's prompt or script text. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow.steps[].parallel[].onFail": "What to do when the script fails or its `returns` check does not match. 'continue': log a warning and advance the queue. 'stopWorkflow': halt execution (default). A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].parallel[].onPass": "What to do when the script passes (exit 0 / returns matches). 'continue': advance the queue (default). 'stopWorkflow': halt execution immediately. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].parallel[].operator": "How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].parallel[].preCondition": "Script gate that runs before the prompt. Determines whether to run the prompt, skip it, or stop the workflow. When set at workflow level, all prompts inherit it unless overridden. On a step, null (None in the step properties) disables an inherited pre-condition.",
  "workflow.steps[].parallel[].preCondition.compareSource": "Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].parallel[].preCondition.env": "Environment map consumed by the script process. Secret references are allowed only as ${secret:NAME} values.",
  "workflow.steps[].parallel[].preCondition.expected": "Value the compare source is compared against. Omit it to pass when the script exits 0 — there is no boolean form, and 'true'/'false' are not accepted as exit-code values. Omitting it while `compareSource` or `operator` states a comparison is allowed but ignores that comparison and still falls back to exit code 0; the dashboard flags this as a warning rather than refusing the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow.steps[].parallel[].preCondition.ignoreCase": "Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].parallel[].preCondition.maxRetries": "Maximum number of retry attempts. `-1` means unlimited. 0 means no retries by default, or 1-100 for a specific limit. When onPass or onFail is 'retry' and this field is omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].parallel[].preCondition.mcpLiteralEnvKeys": "Internal provenance for MCP supplied literal env values.",
  "workflow.steps[].parallel[].preCondition.onFail": "What to do when the pre-condition check fails. 'continue': run the prompt anyway (pre-condition is advisory). 'skipPrompt': skip this prompt and advance the queue (default). 'stopWorkflow': halt execution. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].parallel[].preCondition.onPass": "What to do when the pre-condition check passes (script exits 0 / returns matches). 'continue': run the prompt (default). 'skipPrompt': skip this prompt and advance the queue. 'stopWorkflow': halt execution. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].parallel[].preCondition.operator": "How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].parallel[].preCondition.params": "Values for the preset's declared environment parameters.",
  "workflow.steps[].parallel[].preCondition.passRetryPrompt": "Template for the prompt sent after the end condition passes and onPass is 'retry'. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource); both prefixes are substituted on a pass retry. If omitted, the step's own prompt is re-sent.",
  "workflow.steps[].parallel[].preCondition.retryPrompt": "Template for retry prompt. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource). $preCondition:* works in the step and retry prompts; $endCondition:* is only available in the retry prompt.",
  "workflow.steps[].parallel[].preCondition.returns": "Removed — renamed to `expected`, and 'true'/'false' are no longer mapped onto exit codes. Omit it entirely to pass on exit code 0.",
  "workflow.steps[].parallel[].preCondition.script": "Shell command or path to script. Relative paths are checked in this order: execution directory, workspace root, `.ctrlyoke/`, then `~/.ctrlyoke/scripts/`.",
  "workflow.steps[].parallel[].preCondition.shell": "Pin the shell that runs this script's inline text. Used only when `script` is inline text rather than a path to a script file with a known extension. Free-form executable name or path, e.g. \"pwsh\", \"bash\", \"cmd\". Overrides the `terminal.shellExecutable` setting for this one script; falls back to it, then platform auto-detect, when omitted. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow.steps[].parallel[].preCondition.timeoutSec": "Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].parallel[].preCondition.use": "Name of the workflow condition preset.",
  "workflow.steps[].parallel[].priorContext": "Controls injection of prior prompt outputs into this prompt's text before sending to the AI. 'all' injects all prior queue prompt outputs; 'previous' injects the immediately preceding queue prompt output; 'none' disables injection; 'finalStepAll' injects all previous final-step pass outputs; 'finalStepPrevious' injects the immediately preceding final-step pass output; { previous: N } injects the last N queue outputs before this prompt; an array of integers ([1, 3]) injects specific prompts by 1-based index; or { workflow, run? } imports resolved output from a completed run of another workflow in this workspace. 'workflow' accepts the workflow's name, workflow key, or key without its timestamp suffix; 'run' is an optional run number or stable run reference. When 'run' is omitted, the workflow's latest completed run is used. Addresses never contain local paths. When omitted, no context is injected. Note: combining with resumeSession:true may duplicate context (accepted limitation). Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow.steps[].parallel[].priorContext.parent": "Which of the parent workflow's outputs to include, chosen like a same-run priorContext: a keyword, step numbers in the parent's own numbering, or { previous: N }. It does not take another run or a nested { parent }.",
  "workflow.steps[].parallel[].priorContext.parent.previous": "How many of the most recent earlier outputs to include",
  "workflow.steps[].parallel[].priorContext.parent[]": "1-based prompt number",
  "workflow.steps[].parallel[].priorContext.previous": "How many of the most recent earlier outputs to include",
  "workflow.steps[].parallel[].priorContext.run": "Which run of the workflow to import: its number, or its run reference. Omit it to use the workflow's latest completed run, which moves on as new runs complete. A run named here cannot be deleted while a workflow references it. A string placeholder resolves at dispatch and must become an integer or stable run reference.",
  "workflow.steps[].parallel[].priorContext.workflow": "The workflow to import from, in this workspace: its workflow key (Copy Workflow Key in the workflow list's context menu), its name, or its key without the timestamp suffix. Names are matched case-insensitively, and a name shared by several workflows is an error at execution, so use the key to be exact.",
  "workflow.steps[].parallel[].priorContextDetail": "How much prior output to include. 'full' includes the complete bounded transcript; 'summary' includes the authored prompt head, changed files, and text tail. Resolves prompt → workflow. Inline :summary references ($previous:summary, $step:summary:1,3) select summary for that reference. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].parallel[].priorContext[]": "1-based prompt number",
  "workflow.steps[].parallel[].prompt": "The prompt text to send to the AI. Can be either: (1) Final-form prompt text with context references expanded inline before sending — use @path/to/file or @path/to/dir/ for files/directories, and #selection:path:line-line or #sym.<kind>:path:symbol:line-line for file excerpts and symbols. ctrlyoke inserts the kinded #sym.<kind>: form; hand-authored #sym:path:symbol:line-line remains valid and generic. OR (2) A file path to a .prompt.md, .md, or .txt file containing the prompt. File paths are resolved relative to the prompt file's directory, then workspace root, then .ctrlyoke directory. Absolute paths are also supported.",
  "workflow.steps[].parallel[].resumeSession": "Whether this step continues an earlier step's conversation instead of starting a new session. When omitted, a step inherits the workflow's value and a workflow inherits the `defaults.resumeSession` setting (default: true). Without a sessionId, a resuming step continues the most recent earlier step on the same harness, skipping steps that ran on other harnesses; the first step always starts a new session. Set false where each step must start fresh, such as orchestrated loops whose steps are self-contained. Retries continue in the same session by default; set endCondition.resumeSessionOnRetry=false to start a fresh session for each retry. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].parallel[].returns": "Removed — renamed to `expected`, and 'true'/'false' are no longer mapped onto exit codes. Omit it entirely to pass on exit code 0.",
  "workflow.steps[].parallel[].sandbox": "Terminal-command containment, separate from tool approval. `true` turns the harness's sandbox on: terminal commands may write only what `sandboxMode` allows. `false` (the shipped `defaults.sandbox`) turns the harness's sandbox off, overriding a sandbox you enabled in the harness's own settings: Codex gets `-s danger-full-access`, Claude Code `sandbox.enabled: false`, Copilot CLI `--no-sandbox` and Qwen Code `--sandbox=false` with `QWEN_SANDBOX=false`; Antigravity CLI and OpenCode have nothing to turn off. An organization or managed policy that forces a sandbox still wins. `null` (None) passes no sandbox flags, so the harness's own settings apply; with `toolPermissions` mode `none` it hands both axes to the harness. When absent, inherits the workflow, then `defaults.sandbox`. Network access, harness file tools and MCP servers follow each harness's own sandbox policy. Only Codex CLI and Claude Code support `true`: on Copilot CLI, Antigravity CLI, Qwen Code and OpenCode a `true` written in the workflow or step fails the step at launch, while one inherited from `defaults.sandbox` is skipped with a warning and the harness's own settings apply. Not substituted: Permission posture must match the reviewed value.",
  "workflow.steps[].parallel[].sandboxMode": "How strict `sandbox: true` is. `workspace-write` (the default) lets terminal commands write the workspace roots, approved external roots, temp directories and the harness's own caches. `read-only` lets them write none of the workspace: Codex runs `-s read-only` (which also covers its file edits), and Claude Code denies Bash writes to the workspace roots, while its built-in Write and Edit tools still follow tool permissions. Has no effect unless `sandbox` resolves to `true`. Resolves step → workflow → the `defaults.sandboxMode` setting. Not substituted: Permission posture must match the reviewed value.",
  "workflow.steps[].parallel[].script": "Shell command or path to script. Relative paths are checked in this order: execution directory, workspace root, `.ctrlyoke/`, then `~/.ctrlyoke/scripts/`.",
  "workflow.steps[].parallel[].secrets": "Secret environment-variable names granted to this prompt or workflow. Prompt-level secrets replace workflow-level secrets (no merging). Use null to explicitly disable an inherited grant array; inline !NAME references in prompt text remain authoritative grants. Not substituted: Secret grant approval is keyed to authored grant names.",
  "workflow.steps[].parallel[].sessionId": "Session ID for resuming CLI conversations. Can be: a string (exact CLI session ID to resume), a number (prompt reference: 1 = use session from first prompt), or the special value \"finalStep\" (resume the session established by the most recent final step execution — works on any prompt, not just the final step itself; on first pass when no final step session exists yet, a new session starts). When omitted and resumeSession=true, automatically resumes previous prompt's session. Working file runtime metadata stores the actual session ID used during execution. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow.steps[].parallel[].shell": "Pin the shell that runs this script's inline text. Used only when `script` is inline text rather than a path to a script file with a known extension. Free-form executable name or path, e.g. \"pwsh\", \"bash\", \"cmd\". Overrides the `terminal.shellExecutable` setting for this one script; falls back to it, then platform auto-detect, when omitted. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow.steps[].parallel[].skills": "Portable ctrlyoke prompt attachments. For skills found inside a trusted root, ctrlyoke adds the skill name, path, and description to the prompt so the harness can read the SKILL.md file when it uses the skill; skill files outside trusted roots are read and embedded. This makes workflow skills available on every harness. The Agents & Skills settings page separately manages optional harness-native discovery directories whose behavior varies by harness; native discovery does not determine workflow skills support. Prompt-level skills replace workflow-level skills (no merging). On a step, null (None in the step properties) disables inherited workflow skills; skills declared by the selected agent still attach. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow.steps[].parallel[].timeoutSec": "Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].parallel[].toolPermissions": "Tool permission overrides for this prompt/workflow. Resolves prompt → workflow → the `defaults.toolPermissions` setting. Set mode to 'none' to pass no permission flags and rely entirely on the harness's own local configuration; null behaves the same as mode 'none'. Not substituted: Permission posture must match the reviewed value.",
  "workflow.steps[].parallel[].toolPermissions.allowedTools": "Tool patterns to allow (used in custom mode). Supported by Copilot CLI, Claude CLI, Qwen Code, OpenCode, and Antigravity. Qwen uses inline granular support. OpenCode delivers permissions through OPENCODE_CONFIG_CONTENT and writes no workspace opencode.json. Antigravity cannot translate web search or subagent tools, or allow a command chain piecemeal. Codex has no allow list, so Allowed Tools are NOT ENFORCED there; its sandbox and approval modes decide what runs.",
  "workflow.steps[].parallel[].toolPermissions.deniedTools": "Tool patterns to deny (takes precedence over allow list). Supported by Copilot CLI, Claude CLI, Qwen Code, OpenCode, and Antigravity. Qwen uses inline granular support. OpenCode delivers permissions through OPENCODE_CONFIG_CONTENT and writes no workspace opencode.json. Antigravity cannot translate web search, subagent, or list/search denials. Codex enforces only `mcp__<server>__<tool>` entries for MCP servers the workflow attaches, passed as that server's `disabled_tools`; it does NOT ENFORCE shell or other tool patterns.",
  "workflow.steps[].parallel[].toolPermissions.headlessApprovalTimeoutSec": "Maximum time in seconds to wait for a dashboard response to a headless approval request. Qwen Code may impose a lower limit on older versions.",
  "workflow.steps[].parallel[].toolPermissions.headlessApprovals": "How a headless step handles a tool approval request. `deny` answers immediately; `ask` publishes a request to connected dashboards and denies if no dashboard can answer. Applies to Claude Code `custom` requests and `auto` judge escalations, Qwen Code approval requests, Codex CLI 0.146.0+ command, file-change and permission requests, Copilot CLI 1.0.112+ ACP requests in `custom` mode, and OpenCode 2.3.0+ plugin requests when using its private standalone server. OpenCode 1 and OpenCode 2 versions before 2.3.0 continue to reject headless approval requests; an explicit `--server` also disables the per-process control channel. Copilot `auto` stays on its assisted-approval path and does not use this ACP channel. No allow-always option is offered.",
  "workflow.steps[].parallel[].toolPermissions.mode": "Permission mode. 'dangerouslyAllowAll' bypasses all restrictions. 'allowAll' auto-grants all but respects the deny list. 'auto' lets the harness's own safety judge approve or block each request; the deny list always blocks, while the allow list pre-approves tools without limiting what runs. Unsupported harnesses run with custom tool permissions and report a warning. Codex auto review can approve sandbox escalations. 'custom' uses allowedTools + deniedTools. 'none' passes no permission flags at all — it does not deny tools; the harness applies whatever permissions are configured in its own local settings (e.g. ~/.claude/settings.json, Copilot CLI config). Not substituted: This structural field or identity value stays as authored.",
  "workflow.steps[].parallel[].type": "Optional step type discriminator. When omitted, the step is treated as an AI prompt (backwards compatible). Not substituted: This structural field or identity value stays as authored.",
  "workflow.steps[].parallel[].workflow": "A workflow file path (not variable-substituted), or an authored inline workflow definition. Inline workflows may contain their own steps, parallel groups, final step and nested workflows.",
  "workflow.steps[].preCondition": "Script gate that runs before the prompt. Determines whether to run the prompt, skip it, or stop the workflow. When set at workflow level, all prompts inherit it unless overridden. On a step, null (None in the step properties) disables an inherited pre-condition.",
  "workflow.steps[].preCondition.compareSource": "Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].preCondition.env": "Environment map consumed by the script process. Secret references are allowed only as ${secret:NAME} values.",
  "workflow.steps[].preCondition.expected": "Value the compare source is compared against. Omit it to pass when the script exits 0 — there is no boolean form, and 'true'/'false' are not accepted as exit-code values. Omitting it while `compareSource` or `operator` states a comparison is allowed but ignores that comparison and still falls back to exit code 0; the dashboard flags this as a warning rather than refusing the workflow. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow.steps[].preCondition.ignoreCase": "Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].preCondition.maxRetries": "Maximum number of retry attempts. `-1` means unlimited. 0 means no retries by default, or 1-100 for a specific limit. When onPass or onFail is 'retry' and this field is omitted, one retry is allowed. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].preCondition.mcpLiteralEnvKeys": "Internal provenance for MCP supplied literal env values.",
  "workflow.steps[].preCondition.onFail": "What to do when the pre-condition check fails. 'continue': run the prompt anyway (pre-condition is advisory). 'skipPrompt': skip this prompt and advance the queue (default). 'stopWorkflow': halt execution. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].preCondition.onPass": "What to do when the pre-condition check passes (script exits 0 / returns matches). 'continue': run the prompt (default). 'skipPrompt': skip this prompt and advance the queue. 'stopWorkflow': halt execution. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].preCondition.operator": "How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].preCondition.params": "Values for the preset's declared environment parameters.",
  "workflow.steps[].preCondition.passRetryPrompt": "Template for the prompt sent after the end condition passes and onPass is 'retry'. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource); both prefixes are substituted on a pass retry. If omitted, the step's own prompt is re-sent.",
  "workflow.steps[].preCondition.retryPrompt": "Template for retry prompt. Supports $preCondition:<field> and $endCondition:<field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource). $preCondition:* works in the step and retry prompts; $endCondition:* is only available in the retry prompt.",
  "workflow.steps[].preCondition.returns": "Removed — renamed to `expected`, and 'true'/'false' are no longer mapped onto exit codes. Omit it entirely to pass on exit code 0.",
  "workflow.steps[].preCondition.script": "Shell command or path to script. Relative paths are checked in this order: execution directory, workspace root, `.ctrlyoke/`, then `~/.ctrlyoke/scripts/`.",
  "workflow.steps[].preCondition.shell": "Pin the shell that runs this script's inline text. Used only when `script` is inline text rather than a path to a script file with a known extension. Free-form executable name or path, e.g. \"pwsh\", \"bash\", \"cmd\". Overrides the `terminal.shellExecutable` setting for this one script; falls back to it, then platform auto-detect, when omitted. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow.steps[].preCondition.timeoutSec": "Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].preCondition.use": "Name of the workflow condition preset.",
  "workflow.steps[].priorContext": "Controls injection of prior prompt outputs into this prompt's text before sending to the AI. 'all' injects all prior queue prompt outputs; 'previous' injects the immediately preceding queue prompt output; 'none' disables injection; 'finalStepAll' injects all previous final-step pass outputs; 'finalStepPrevious' injects the immediately preceding final-step pass output; { previous: N } injects the last N queue outputs before this prompt; an array of integers ([1, 3]) injects specific prompts by 1-based index; or { workflow, run? } imports resolved output from a completed run of another workflow in this workspace. 'workflow' accepts the workflow's name, workflow key, or key without its timestamp suffix; 'run' is an optional run number or stable run reference. When 'run' is omitted, the workflow's latest completed run is used. Addresses never contain local paths. When omitted, no context is injected. Note: combining with resumeSession:true may duplicate context (accepted limitation). Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow.steps[].priorContext.parent": "Which of the parent workflow's outputs to include, chosen like a same-run priorContext: a keyword, step numbers in the parent's own numbering, or { previous: N }. It does not take another run or a nested { parent }.",
  "workflow.steps[].priorContext.parent.previous": "How many of the most recent earlier outputs to include",
  "workflow.steps[].priorContext.parent[]": "1-based prompt number",
  "workflow.steps[].priorContext.previous": "How many of the most recent earlier outputs to include",
  "workflow.steps[].priorContext.run": "Which run of the workflow to import: its number, or its run reference. Omit it to use the workflow's latest completed run, which moves on as new runs complete. A run named here cannot be deleted while a workflow references it. A string placeholder resolves at dispatch and must become an integer or stable run reference.",
  "workflow.steps[].priorContext.workflow": "The workflow to import from, in this workspace: its workflow key (Copy Workflow Key in the workflow list's context menu), its name, or its key without the timestamp suffix. Names are matched case-insensitively, and a name shared by several workflows is an error at execution, so use the key to be exact.",
  "workflow.steps[].priorContextDetail": "How much prior output to include. 'full' includes the complete bounded transcript; 'summary' includes the authored prompt head, changed files, and text tail. Resolves prompt → workflow. Inline :summary references ($previous:summary, $step:summary:1,3) select summary for that reference. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].priorContext[]": "1-based prompt number",
  "workflow.steps[].prompt": "The prompt text to send to the AI. Can be either: (1) Final-form prompt text with context references expanded inline before sending — use @path/to/file or @path/to/dir/ for files/directories, and #selection:path:line-line or #sym.<kind>:path:symbol:line-line for file excerpts and symbols. ctrlyoke inserts the kinded #sym.<kind>: form; hand-authored #sym:path:symbol:line-line remains valid and generic. OR (2) A file path to a .prompt.md, .md, or .txt file containing the prompt. File paths are resolved relative to the prompt file's directory, then workspace root, then .ctrlyoke directory. Absolute paths are also supported.",
  "workflow.steps[].resumeSession": "Whether this step continues an earlier step's conversation instead of starting a new session. When omitted, a step inherits the workflow's value and a workflow inherits the `defaults.resumeSession` setting (default: true). Without a sessionId, a resuming step continues the most recent earlier step on the same harness, skipping steps that ran on other harnesses; the first step always starts a new session. Set false where each step must start fresh, such as orchestrated loops whose steps are self-contained. Retries continue in the same session by default; set endCondition.resumeSessionOnRetry=false to start a fresh session for each retry. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].returns": "Removed — renamed to `expected`, and 'true'/'false' are no longer mapped onto exit codes. Omit it entirely to pass on exit code 0.",
  "workflow.steps[].sandbox": "Terminal-command containment, separate from tool approval. `true` turns the harness's sandbox on: terminal commands may write only what `sandboxMode` allows. `false` (the shipped `defaults.sandbox`) turns the harness's sandbox off, overriding a sandbox you enabled in the harness's own settings: Codex gets `-s danger-full-access`, Claude Code `sandbox.enabled: false`, Copilot CLI `--no-sandbox` and Qwen Code `--sandbox=false` with `QWEN_SANDBOX=false`; Antigravity CLI and OpenCode have nothing to turn off. An organization or managed policy that forces a sandbox still wins. `null` (None) passes no sandbox flags, so the harness's own settings apply; with `toolPermissions` mode `none` it hands both axes to the harness. When absent, inherits the workflow, then `defaults.sandbox`. Network access, harness file tools and MCP servers follow each harness's own sandbox policy. Only Codex CLI and Claude Code support `true`: on Copilot CLI, Antigravity CLI, Qwen Code and OpenCode a `true` written in the workflow or step fails the step at launch, while one inherited from `defaults.sandbox` is skipped with a warning and the harness's own settings apply. Not substituted: Permission posture must match the reviewed value.",
  "workflow.steps[].sandboxMode": "How strict `sandbox: true` is. `workspace-write` (the default) lets terminal commands write the workspace roots, approved external roots, temp directories and the harness's own caches. `read-only` lets them write none of the workspace: Codex runs `-s read-only` (which also covers its file edits), and Claude Code denies Bash writes to the workspace roots, while its built-in Write and Edit tools still follow tool permissions. Has no effect unless `sandbox` resolves to `true`. Resolves step → workflow → the `defaults.sandboxMode` setting. Not substituted: Permission posture must match the reviewed value.",
  "workflow.steps[].script": "Shell command or path to script. Relative paths are checked in this order: execution directory, workspace root, `.ctrlyoke/`, then `~/.ctrlyoke/scripts/`.",
  "workflow.steps[].secrets": "Secret environment-variable names granted to this prompt or workflow. Prompt-level secrets replace workflow-level secrets (no merging). Use null to explicitly disable an inherited grant array; inline !NAME references in prompt text remain authoritative grants. Not substituted: Secret grant approval is keyed to authored grant names.",
  "workflow.steps[].sessionId": "Session ID for resuming CLI conversations. Can be: a string (exact CLI session ID to resume), a number (prompt reference: 1 = use session from first prompt), or the special value \"finalStep\" (resume the session established by the most recent final step execution — works on any prompt, not just the final step itself; on first pass when no final step session exists yet, a new session starts). When omitted and resumeSession=true, automatically resumes previous prompt's session. Working file runtime metadata stores the actual session ID used during execution. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow.steps[].shell": "Pin the shell that runs this script's inline text. Used only when `script` is inline text rather than a path to a script file with a known extension. Free-form executable name or path, e.g. \"pwsh\", \"bash\", \"cmd\". Overrides the `terminal.shellExecutable` setting for this one script; falls back to it, then platform auto-detect, when omitted. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow.steps[].skills": "Portable ctrlyoke prompt attachments. For skills found inside a trusted root, ctrlyoke adds the skill name, path, and description to the prompt so the harness can read the SKILL.md file when it uses the skill; skill files outside trusted roots are read and embedded. This makes workflow skills available on every harness. The Agents & Skills settings page separately manages optional harness-native discovery directories whose behavior varies by harness; native discovery does not determine workflow skills support. Prompt-level skills replace workflow-level skills (no merging). On a step, null (None in the step properties) disables inherited workflow skills; skills declared by the selected agent still attach. Variable substitution: step text accepts {{name}} and resolves at dispatch; unresolved placeholders fail before execution.",
  "workflow.steps[].timeoutSec": "Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.steps[].toolPermissions": "Tool permission overrides for this prompt/workflow. Resolves prompt → workflow → the `defaults.toolPermissions` setting. Set mode to 'none' to pass no permission flags and rely entirely on the harness's own local configuration; null behaves the same as mode 'none'. Not substituted: Permission posture must match the reviewed value.",
  "workflow.steps[].toolPermissions.allowedTools": "Tool patterns to allow (used in custom mode). Supported by Copilot CLI, Claude CLI, Qwen Code, OpenCode, and Antigravity. Qwen uses inline granular support. OpenCode delivers permissions through OPENCODE_CONFIG_CONTENT and writes no workspace opencode.json. Antigravity cannot translate web search or subagent tools, or allow a command chain piecemeal. Codex has no allow list, so Allowed Tools are NOT ENFORCED there; its sandbox and approval modes decide what runs.",
  "workflow.steps[].toolPermissions.deniedTools": "Tool patterns to deny (takes precedence over allow list). Supported by Copilot CLI, Claude CLI, Qwen Code, OpenCode, and Antigravity. Qwen uses inline granular support. OpenCode delivers permissions through OPENCODE_CONFIG_CONTENT and writes no workspace opencode.json. Antigravity cannot translate web search, subagent, or list/search denials. Codex enforces only `mcp__<server>__<tool>` entries for MCP servers the workflow attaches, passed as that server's `disabled_tools`; it does NOT ENFORCE shell or other tool patterns.",
  "workflow.steps[].toolPermissions.headlessApprovalTimeoutSec": "Maximum time in seconds to wait for a dashboard response to a headless approval request. Qwen Code may impose a lower limit on older versions.",
  "workflow.steps[].toolPermissions.headlessApprovals": "How a headless step handles a tool approval request. `deny` answers immediately; `ask` publishes a request to connected dashboards and denies if no dashboard can answer. Applies to Claude Code `custom` requests and `auto` judge escalations, Qwen Code approval requests, Codex CLI 0.146.0+ command, file-change and permission requests, Copilot CLI 1.0.112+ ACP requests in `custom` mode, and OpenCode 2.3.0+ plugin requests when using its private standalone server. OpenCode 1 and OpenCode 2 versions before 2.3.0 continue to reject headless approval requests; an explicit `--server` also disables the per-process control channel. Copilot `auto` stays on its assisted-approval path and does not use this ACP channel. No allow-always option is offered.",
  "workflow.steps[].toolPermissions.mode": "Permission mode. 'dangerouslyAllowAll' bypasses all restrictions. 'allowAll' auto-grants all but respects the deny list. 'auto' lets the harness's own safety judge approve or block each request; the deny list always blocks, while the allow list pre-approves tools without limiting what runs. Unsupported harnesses run with custom tool permissions and report a warning. Codex auto review can approve sandbox escalations. 'custom' uses allowedTools + deniedTools. 'none' passes no permission flags at all — it does not deny tools; the harness applies whatever permissions are configured in its own local settings (e.g. ~/.claude/settings.json, Copilot CLI config). Not substituted: This structural field or identity value stays as authored.",
  "workflow.steps[].type": "Optional step type discriminator. When omitted, the step is treated as an AI prompt (backwards compatible). Not substituted: This structural field or identity value stays as authored.",
  "workflow.steps[].workflow": "A workflow file path (not variable-substituted), or an authored inline workflow definition. Inline workflows may contain their own steps, parallel groups, final step and nested workflows.",
  "workflow.timeoutSec": "Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies. A whole-value {{name}} placeholder is coerced and validated before dispatch.",
  "workflow.toolPermissions": "Tool permission overrides for this prompt/workflow. Resolves prompt → workflow → the `defaults.toolPermissions` setting. Set mode to 'none' to pass no permission flags and rely entirely on the harness's own local configuration; null behaves the same as mode 'none'. Not substituted: Permission posture must match the reviewed value.",
  "workflow.toolPermissions.allowedTools": "Tool patterns to allow (used in custom mode). Supported by Copilot CLI, Claude CLI, Qwen Code, OpenCode, and Antigravity. Qwen uses inline granular support. OpenCode delivers permissions through OPENCODE_CONFIG_CONTENT and writes no workspace opencode.json. Antigravity cannot translate web search or subagent tools, or allow a command chain piecemeal. Codex has no allow list, so Allowed Tools are NOT ENFORCED there; its sandbox and approval modes decide what runs.",
  "workflow.toolPermissions.deniedTools": "Tool patterns to deny (takes precedence over allow list). Supported by Copilot CLI, Claude CLI, Qwen Code, OpenCode, and Antigravity. Qwen uses inline granular support. OpenCode delivers permissions through OPENCODE_CONFIG_CONTENT and writes no workspace opencode.json. Antigravity cannot translate web search, subagent, or list/search denials. Codex enforces only `mcp__<server>__<tool>` entries for MCP servers the workflow attaches, passed as that server's `disabled_tools`; it does NOT ENFORCE shell or other tool patterns.",
  "workflow.toolPermissions.headlessApprovalTimeoutSec": "Maximum time in seconds to wait for a dashboard response to a headless approval request. Qwen Code may impose a lower limit on older versions.",
  "workflow.toolPermissions.headlessApprovals": "How a headless step handles a tool approval request. `deny` answers immediately; `ask` publishes a request to connected dashboards and denies if no dashboard can answer. Applies to Claude Code `custom` requests and `auto` judge escalations, Qwen Code approval requests, Codex CLI 0.146.0+ command, file-change and permission requests, Copilot CLI 1.0.112+ ACP requests in `custom` mode, and OpenCode 2.3.0+ plugin requests when using its private standalone server. OpenCode 1 and OpenCode 2 versions before 2.3.0 continue to reject headless approval requests; an explicit `--server` also disables the per-process control channel. Copilot `auto` stays on its assisted-approval path and does not use this ACP channel. No allow-always option is offered.",
  "workflow.toolPermissions.mode": "Permission mode. 'dangerouslyAllowAll' bypasses all restrictions. 'allowAll' auto-grants all but respects the deny list. 'auto' lets the harness's own safety judge approve or block each request; the deny list always blocks, while the allow list pre-approves tools without limiting what runs. Unsupported harnesses run with custom tool permissions and report a warning. Codex auto review can approve sandbox escalations. 'custom' uses allowedTools + deniedTools. 'none' passes no permission flags at all — it does not deny tools; the harness applies whatever permissions are configured in its own local settings (e.g. ~/.claude/settings.json, Copilot CLI config). Not substituted: This structural field or identity value stays as authored.",
  "workflow.type": "Optional step type discriminator. When omitted, the step is treated as an AI prompt (backwards compatible). Not substituted: This structural field or identity value stays as authored.",
  "workflow.usageGuard": "Before each prompt step starts, pause at its boundary if its harness has a fresh quota window at or above the threshold, or move the step to a `fallbackHarnesses` entry with room. Omitted, the workflow uses `defaults.usageGuard` from settings (off unless you set one); `null` turns the guard off even when settings has a default. A child workflow uses its own value, or the settings default when it sets none; it never inherits its parent's. Stale or missing quota data, or disabled usageTracking.enabled, never pauses.",
  "workflow.usageGuard.fallbackHarnesses": "Harnesses to move a step to instead of pausing, tried in order. A fallback is used only when it is not the step's own harness, is ready, has no fresh quota window at or above the threshold (missing or stale quota counts as room), and offers a model of the same family as the step's model, such as Copilot's `claude-opus-5.5` for Claude Code's `opus`. The first model of that family in the fallback's model list is used. A step with no model, or a model with no known family, never falls back, and a step that would resume a session never falls back. The move applies to that dispatch and its retries only; the workflow is not edited, and the step's run record shows the harness and model that ran. In a parallel group each member falls back on its own, and the group pauses if any member over the threshold can't. When no fallback qualifies, the run pauses.",
  "workflow.usageGuard.pauseAtPercentUsed": "Pause when a fresh quota window is at or above this percentage used.",
  "workflow.usageGuard.resumeAtReset": "The host that owns the run resumes it about a minute after the window resets.",
  "workflow.vars": "Default values for `{{varName}}` substitutions. Not substituted: Variables are not recursively expanded.",
  "workflow.worktree": "Run the workflow in the working checkout or in a Git worktree. When omitted, the `defaults.worktree` setting applies.",
  "workflow.worktree.base": "Optional Git ref resolved to a commit when the worktree is created.",
  "workflow.worktree.branch": "Local Git branch name for the named worktree.",
  "workflow.worktree.directory": "Optional long-lived directory for this named worktree, so one directory can hold different branches over time. Use an absolute path, a ~-prefixed path, or a bare name with no slash or backslash; relative paths containing separators are rejected. A bare name reuses the registered linked worktree whose directory has that exact name (or the directory ctrlyoke derived for a branch of that name); otherwise ctrlyoke creates the directory as `<worktree root>/<name>`, with no hash suffix, or as `<worktrees.root>/<repository>-<hash>/<name>` when the shared `worktrees.root` setting is set. When `branch` differs from the branch the directory holds, ctrlyoke switches it only when it is clean and never switches it back. Omit to derive the directory from the branch.",
  "workflow.worktree.keep": "Keeps the managed worktree directory after the run instead of removing it. Without it, appending a follow-up prompt recreates the directory from the branch; ignored files such as node_modules are gone and the setup command runs again, so a long setup pays that cost on every append. Removing the directory also ends filesystem undo for that run. Not substituted: This structural field or identity value stays as authored.",
  "workflow.worktree.merge": "Merge the managed branch into the captured source checkout after the run. Not substituted: This structural field or identity value stays as authored.",
  "workflow.worktree.mode": "Always `managed`: a fresh worktree and branch for each run.",
  "workflow.worktree.setup": "Optional setup command run after a new managed worktree is created. Setup is outside the step-scoped errorBehavior policy: it runs before any step is in flight, so a non-succeeded setup blocks the worktree and the next Run re-runs it; a succeeded outcome is skipped.",
  "workflow.worktreePresets": "Named worktree presets that MCP agents may attach to an appended step by name (`worktree: { use: \"<name>\" }`), queuing it as a lane: a single-step sub-workflow that runs in its own managed worktree. Only the managed object form is accepted, so every use creates a fresh branch. Agents can choose a preset but can never supply or override its fields, including `setup`. The preset is copied into the lane when it is queued, so later edits do not change lanes already queued. Without this property, agents cannot queue steps in their own worktree. Not substituted: Preset definitions are author-only contracts; a preset's base and setup are substituted by the lane once copied into its worktree.",
  "workflow.worktreePresets.*": "Managed creates a throw-away worktree and branch per run and removes the directory when the workflow completes, leaving the branch for review; pick it for isolated runs you will not follow up on.",
  "workflow.worktreePresets.*.base": "Optional Git ref resolved to a commit when the worktree is created.",
  "workflow.worktreePresets.*.keep": "Keeps the managed worktree directory after the run instead of removing it. Without it, appending a follow-up prompt recreates the directory from the branch; ignored files such as node_modules are gone and the setup command runs again, so a long setup pays that cost on every append. Removing the directory also ends filesystem undo for that run. Not substituted: This structural field or identity value stays as authored.",
  "workflow.worktreePresets.*.merge": "Merge the managed branch into the captured source checkout after the run. Not substituted: This structural field or identity value stays as authored.",
  "workflow.worktreePresets.*.mode": "Always `managed`: a fresh worktree and branch for each run.",
  "workflow.worktreePresets.*.setup": "Optional setup command run after a new managed worktree is created. Setup is outside the step-scoped errorBehavior policy: it runs before any step is in flight, so a non-succeeded setup blocks the worktree and the next Run re-runs it; a succeeded outcome is skipped.",
  "worktree": "Run the workflow in the working checkout or in a Git worktree. When omitted, the `defaults.worktree` setting applies.",
  "worktree.base": "Optional Git ref resolved to a commit when the worktree is created.",
  "worktree.branch": "Local Git branch name for the named worktree.",
  "worktree.directory": "Optional long-lived directory for this named worktree, so one directory can hold different branches over time. Use an absolute path, a ~-prefixed path, or a bare name with no slash or backslash; relative paths containing separators are rejected. A bare name reuses the registered linked worktree whose directory has that exact name (or the directory ctrlyoke derived for a branch of that name); otherwise ctrlyoke creates the directory as `<worktree root>/<name>`, with no hash suffix, or as `<worktrees.root>/<repository>-<hash>/<name>` when the shared `worktrees.root` setting is set. When `branch` differs from the branch the directory holds, ctrlyoke switches it only when it is clean and never switches it back. Omit to derive the directory from the branch.",
  "worktree.keep": "Keeps the managed worktree directory after the run instead of removing it. Without it, appending a follow-up prompt recreates the directory from the branch; ignored files such as node_modules are gone and the setup command runs again, so a long setup pays that cost on every append. Removing the directory also ends filesystem undo for that run. Not substituted: This structural field or identity value stays as authored.",
  "worktree.merge": "Merge the managed branch into the captured source checkout after the run. Not substituted: This structural field or identity value stays as authored.",
  "worktree.mode": "Always `managed`: a fresh worktree and branch for each run.",
  "worktree.setup": "Optional setup command run after a new managed worktree is created. Setup is outside the step-scoped errorBehavior policy: it runs before any step is in flight, so a non-succeeded setup blocks the worktree and the next Run re-runs it; a succeeded outcome is skipped.",
  "worktreePresets": "Named worktree presets that MCP agents may attach to an appended step by name (`worktree: { use: \"<name>\" }`), queuing it as a lane: a single-step sub-workflow that runs in its own managed worktree. Only the managed object form is accepted, so every use creates a fresh branch. Agents can choose a preset but can never supply or override its fields, including `setup`. The preset is copied into the lane when it is queued, so later edits do not change lanes already queued. Without this property, agents cannot queue steps in their own worktree. Not substituted: Preset definitions are author-only contracts; a preset's base and setup are substituted by the lane once copied into its worktree.",
  "worktreePresets.*": "Managed creates a throw-away worktree and branch per run and removes the directory when the workflow completes, leaving the branch for review; pick it for isolated runs you will not follow up on.",
  "worktreePresets.*.base": "Optional Git ref resolved to a commit when the worktree is created.",
  "worktreePresets.*.keep": "Keeps the managed worktree directory after the run instead of removing it. Without it, appending a follow-up prompt recreates the directory from the branch; ignored files such as node_modules are gone and the setup command runs again, so a long setup pays that cost on every append. Removing the directory also ends filesystem undo for that run. Not substituted: This structural field or identity value stays as authored.",
  "worktreePresets.*.merge": "Merge the managed branch into the captured source checkout after the run. Not substituted: This structural field or identity value stays as authored.",
  "worktreePresets.*.mode": "Always `managed`: a fresh worktree and branch for each run.",
  "worktreePresets.*.setup": "Optional setup command run after a new managed worktree is created. Setup is outside the step-scoped errorBehavior policy: it runs before any step is in flight, so a non-succeeded setup blocks the worktree and the next Run re-runs it; a succeeded outcome is skipped.",
  "worktrees": "User-only worktree checkout placement configuration.",
  "worktrees.root": "Absolute or ~-prefixed directory where ctrlyoke creates worktrees. Every repository shares it, so a new bare-name `directory` goes in a `<repository>-<hash>` folder inside it."
};

export const SCHEMA_ENUMS: Readonly<Record<string, readonly (string | number | boolean | null)[]>> = {
  "_runtime.activeParallelGroup.admission": [
    "accepting",
    "closing"
  ],
  "_runtime.agent": [
    ""
  ],
  "_runtime.endCondition.compareSource": [
    "stdout",
    "stderr",
    "exitCode"
  ],
  "_runtime.endCondition.maxRetries": [
    -1
  ],
  "_runtime.endCondition.onFail": [
    "continue",
    "retry",
    "stopWorkflow"
  ],
  "_runtime.endCondition.onPass": [
    "continue",
    "retry",
    "stopWorkflow"
  ],
  "_runtime.endCondition.operator": [
    "eq",
    "ne",
    "contains",
    "notContains",
    "gte",
    "gt",
    "lte",
    "lt",
    "matches",
    "isEmpty",
    "isNotEmpty"
  ],
  "_runtime.errorBehavior.onError": [
    "stopWorkflow",
    "retry",
    "retryPhase",
    "continue"
  ],
  "_runtime.executionMode": [
    "interactive",
    "headless"
  ],
  "_runtime.executionState": [
    "idle",
    "running",
    "pausing",
    "paused",
    "stopped",
    "cancelling",
    "completed",
    "error"
  ],
  "_runtime.failureKind": [
    "userCancelled",
    "processExit",
    "harnessError",
    "harnessNotInstalled",
    "timeout",
    "unknown"
  ],
  "_runtime.finalStep.endCondition.action": [
    "continue",
    "stopWorkflow",
    "retry",
    "skipPrompt"
  ],
  "_runtime.finalStep.endCondition.operator": [
    "eq",
    "ne",
    "contains",
    "notContains",
    "gte",
    "gt",
    "lte",
    "lt",
    "matches",
    "isEmpty",
    "isNotEmpty"
  ],
  "_runtime.finalStep.failureKind": [
    "userCancelled",
    "processExit",
    "harnessError",
    "harnessNotInstalled",
    "timeout",
    "unknown"
  ],
  "_runtime.finalStep.phase": [
    "queue",
    "finalStep"
  ],
  "_runtime.finalStep.preCondition.action": [
    "continue",
    "stopWorkflow",
    "retry",
    "skipPrompt"
  ],
  "_runtime.finalStep.preCondition.operator": [
    "eq",
    "ne",
    "contains",
    "notContains",
    "gte",
    "gt",
    "lte",
    "lt",
    "matches",
    "isEmpty",
    "isNotEmpty"
  ],
  "_runtime.finalStep.status": [
    "pending",
    "sent",
    "running",
    "completed",
    "failed",
    "cancelled",
    "skipped"
  ],
  "_runtime.harness": [
    "copilot-cli",
    "claude-cli",
    "codex-cli",
    "opencode-cli",
    "qwen-cli",
    "antigravity-cli"
  ],
  "_runtime.hooks[].event": [
    "stop",
    "sessionStart",
    "preToolUse",
    "postToolUse",
    "userPromptSubmit",
    "permissionRequest",
    "notification",
    "error"
  ],
  "_runtime.mcpServers[].id": [
    "ctrlyoke"
  ],
  "_runtime.mcpServers[].transport": [
    "streamable-http",
    "sse"
  ],
  "_runtime.pauseReason.code": [
    "usage-guard"
  ],
  "_runtime.preCondition.compareSource": [
    "stdout",
    "stderr",
    "exitCode"
  ],
  "_runtime.preCondition.maxRetries": [
    -1
  ],
  "_runtime.preCondition.onFail": [
    "continue",
    "skipPrompt",
    "stopWorkflow"
  ],
  "_runtime.preCondition.onPass": [
    "continue",
    "skipPrompt",
    "stopWorkflow"
  ],
  "_runtime.preCondition.operator": [
    "eq",
    "ne",
    "contains",
    "notContains",
    "gte",
    "gt",
    "lte",
    "lt",
    "matches",
    "isEmpty",
    "isNotEmpty"
  ],
  "_runtime.priorContext": [
    "all",
    "previous",
    "none",
    "finalStepAll",
    "finalStepPrevious"
  ],
  "_runtime.priorContext.parent": [
    "all",
    "previous",
    "none",
    "finalStepAll",
    "finalStepPrevious"
  ],
  "_runtime.priorContextDetail": [
    "full",
    "summary"
  ],
  "_runtime.sandboxMode": [
    "workspace-write",
    "read-only"
  ],
  "_runtime.stopReason.code": [
    "queue-size-limit",
    "workflow-time-limit",
    "prompt-timeout"
  ],
  "_runtime.stopReason.unit": [
    "steps",
    "seconds"
  ],
  "_runtime.terminalStatus": [
    "completed",
    "cancelled",
    "failed",
    "skipped",
    "noTurnStarted"
  ],
  "_runtime.tokenTotals.byHarness.*.costSources[]": [
    "harness-reported",
    "price-table",
    "user-override"
  ],
  "_runtime.tokenTotals.byHarness.*.coverage": [
    "complete",
    "partial"
  ],
  "_runtime.tokenTotals.byLocalDay.*.*.costSources[]": [
    "harness-reported",
    "price-table",
    "user-override"
  ],
  "_runtime.tokenTotals.byLocalDay.*.*.coverage": [
    "complete",
    "partial"
  ],
  "_runtime.tokenTotals.costSources[]": [
    "harness-reported",
    "price-table",
    "user-override"
  ],
  "_runtime.tokenTotals.coverage": [
    "complete",
    "partial"
  ],
  "_runtime.toolPermissions.headlessApprovals": [
    "deny",
    "ask"
  ],
  "_runtime.toolPermissions.mode": [
    "dangerouslyAllowAll",
    "allowAll",
    "auto",
    "custom",
    "none"
  ],
  "_runtime.worktree.branchState": [
    "present",
    "deleted",
    "missing"
  ],
  "_runtime.worktree.directoryState": [
    "present",
    "removed",
    "missing",
    "remove-failed"
  ],
  "_runtime.worktree.landingOutcome": [
    "landed",
    "no-changes",
    "blocked"
  ],
  "_runtime.worktree.lifecycleOwner": [
    "ctrlyoke",
    "user"
  ],
  "_runtime.worktree.lifecycleState": [
    "provisioning",
    "ready",
    "finalizing",
    "settled",
    "blocked",
    "orphaned"
  ],
  "_runtime.worktree.mergeOutcome": [
    "fast-forward",
    "merge-commit",
    "conflict",
    "blocked",
    "abort-failed"
  ],
  "_runtime.worktree.mode": [
    "managed",
    "named"
  ],
  "_runtime.worktree.origin": [
    "created",
    "discovered",
    "recovered"
  ],
  "_runtime.worktree.schemaVersion": [
    1
  ],
  "_runtime.worktree.setupOutcome": [
    "pending",
    "running",
    "succeeded",
    "failed"
  ],
  "_templateMeta.variables.*.type": [
    "text",
    "file",
    "directory",
    "select",
    "harness",
    "model"
  ],
  "agent": [
    ""
  ],
  "commit.harness": [
    "copilot-cli",
    "claude-cli",
    "codex-cli",
    "opencode-cli",
    "qwen-cli",
    "antigravity-cli",
    ""
  ],
  "compareSource": [
    "stdout",
    "stderr",
    "exitCode"
  ],
  "conditions.*.compareSource": [
    "stdout",
    "stderr",
    "exitCode"
  ],
  "conditions.*.maxRetries": [
    -1
  ],
  "conditions.*.onFail": [
    "continue",
    "retry",
    "skipPrompt",
    "stopWorkflow"
  ],
  "conditions.*.onPass": [
    "continue",
    "retry",
    "skipPrompt",
    "stopWorkflow"
  ],
  "conditions.*.operator": [
    "eq",
    "ne",
    "contains",
    "notContains",
    "gte",
    "gt",
    "lte",
    "lt",
    "matches",
    "isEmpty",
    "isNotEmpty"
  ],
  "conditions.*.usedAs": [
    "endCondition",
    "preCondition",
    "any"
  ],
  "defaults.agent": [
    ""
  ],
  "defaults.endCondition.compareSource": [
    "stdout",
    "stderr",
    "exitCode"
  ],
  "defaults.endCondition.maxRetries": [
    -1
  ],
  "defaults.endCondition.onFail": [
    "continue",
    "retry",
    "stopWorkflow"
  ],
  "defaults.endCondition.onPass": [
    "continue",
    "retry",
    "stopWorkflow"
  ],
  "defaults.endCondition.operator": [
    "eq",
    "ne",
    "contains",
    "notContains",
    "gte",
    "gt",
    "lte",
    "lt",
    "matches",
    "isEmpty",
    "isNotEmpty"
  ],
  "defaults.errorBehavior.onError": [
    "stopWorkflow",
    "retry",
    "retryPhase",
    "continue"
  ],
  "defaults.executionMode": [
    "interactive",
    "headless"
  ],
  "defaults.harness": [
    "copilot-cli",
    "claude-cli",
    "codex-cli",
    "opencode-cli",
    "qwen-cli",
    "antigravity-cli",
    ""
  ],
  "defaults.hooks[].event": [
    "stop",
    "sessionStart",
    "preToolUse",
    "postToolUse",
    "userPromptSubmit",
    "permissionRequest",
    "notification",
    "error"
  ],
  "defaults.mcpServers[].id": [
    "ctrlyoke"
  ],
  "defaults.mcpServers[].transport": [
    "streamable-http",
    "sse"
  ],
  "defaults.preCondition.compareSource": [
    "stdout",
    "stderr",
    "exitCode"
  ],
  "defaults.preCondition.onFail": [
    "continue",
    "skipPrompt",
    "stopWorkflow"
  ],
  "defaults.preCondition.onPass": [
    "continue",
    "skipPrompt",
    "stopWorkflow"
  ],
  "defaults.preCondition.operator": [
    "eq",
    "ne",
    "contains",
    "notContains",
    "gte",
    "gt",
    "lte",
    "lt",
    "matches",
    "isEmpty",
    "isNotEmpty"
  ],
  "defaults.priorContext": [
    "all",
    "previous",
    "none",
    "finalStepAll",
    "finalStepPrevious"
  ],
  "defaults.sandboxMode": [
    "workspace-write",
    "read-only"
  ],
  "defaults.toolPermissions.headlessApprovals": [
    "deny",
    "ask"
  ],
  "defaults.toolPermissions.mode": [
    "dangerouslyAllowAll",
    "allowAll",
    "auto",
    "custom",
    "none"
  ],
  "defaults.usageGuard.fallbackHarnesses[]": [
    "copilot-cli",
    "claude-cli",
    "codex-cli",
    "opencode-cli",
    "qwen-cli",
    "antigravity-cli"
  ],
  "defaults.worktree": [
    false,
    true
  ],
  "defaults.worktree.mode": [
    "managed",
    "named"
  ],
  "endCondition.compareSource": [
    "stdout",
    "stderr",
    "exitCode"
  ],
  "endCondition.maxRetries": [
    -1
  ],
  "endCondition.onFail": [
    "continue",
    "retry",
    "stopWorkflow"
  ],
  "endCondition.onPass": [
    "continue",
    "retry",
    "stopWorkflow"
  ],
  "endCondition.operator": [
    "eq",
    "ne",
    "contains",
    "notContains",
    "gte",
    "gt",
    "lte",
    "lt",
    "matches",
    "isEmpty",
    "isNotEmpty"
  ],
  "errorBehavior.onError": [
    "stopWorkflow",
    "retry",
    "retryPhase",
    "continue"
  ],
  "execution.contextResolutionFailure": [
    "warn",
    "fail"
  ],
  "execution.ctrlyokeMcpMode": [
    "native",
    "skill"
  ],
  "execution.maxPromptTimeoutSec": [
    -1
  ],
  "executionMode": [
    "interactive",
    "headless"
  ],
  "finalStep._runtime.agent": [
    ""
  ],
  "finalStep._runtime.endCondition.compareSource": [
    "stdout",
    "stderr",
    "exitCode"
  ],
  "finalStep._runtime.endCondition.maxRetries": [
    -1
  ],
  "finalStep._runtime.endCondition.onFail": [
    "continue",
    "retry",
    "stopWorkflow"
  ],
  "finalStep._runtime.endCondition.onPass": [
    "continue",
    "retry",
    "stopWorkflow"
  ],
  "finalStep._runtime.endCondition.operator": [
    "eq",
    "ne",
    "contains",
    "notContains",
    "gte",
    "gt",
    "lte",
    "lt",
    "matches",
    "isEmpty",
    "isNotEmpty"
  ],
  "finalStep._runtime.errorBehavior.onError": [
    "stopWorkflow",
    "retry",
    "retryPhase",
    "continue"
  ],
  "finalStep._runtime.executionMode": [
    "interactive",
    "headless"
  ],
  "finalStep._runtime.failureKind": [
    "userCancelled",
    "processExit",
    "harnessError",
    "harnessNotInstalled",
    "timeout",
    "unknown"
  ],
  "finalStep._runtime.harness": [
    "copilot-cli",
    "claude-cli",
    "codex-cli",
    "opencode-cli",
    "qwen-cli",
    "antigravity-cli"
  ],
  "finalStep._runtime.hooks[].event": [
    "stop",
    "sessionStart",
    "preToolUse",
    "postToolUse",
    "userPromptSubmit",
    "permissionRequest",
    "notification",
    "error"
  ],
  "finalStep._runtime.mcpServers[].id": [
    "ctrlyoke"
  ],
  "finalStep._runtime.mcpServers[].transport": [
    "streamable-http",
    "sse"
  ],
  "finalStep._runtime.preCondition.compareSource": [
    "stdout",
    "stderr",
    "exitCode"
  ],
  "finalStep._runtime.preCondition.maxRetries": [
    -1
  ],
  "finalStep._runtime.preCondition.onFail": [
    "continue",
    "skipPrompt",
    "stopWorkflow"
  ],
  "finalStep._runtime.preCondition.onPass": [
    "continue",
    "skipPrompt",
    "stopWorkflow"
  ],
  "finalStep._runtime.preCondition.operator": [
    "eq",
    "ne",
    "contains",
    "notContains",
    "gte",
    "gt",
    "lte",
    "lt",
    "matches",
    "isEmpty",
    "isNotEmpty"
  ],
  "finalStep._runtime.priorContext": [
    "all",
    "previous",
    "none",
    "finalStepAll",
    "finalStepPrevious"
  ],
  "finalStep._runtime.priorContext.parent": [
    "all",
    "previous",
    "none",
    "finalStepAll",
    "finalStepPrevious"
  ],
  "finalStep._runtime.priorContextDetail": [
    "full",
    "summary"
  ],
  "finalStep._runtime.sandboxMode": [
    "workspace-write",
    "read-only"
  ],
  "finalStep._runtime.terminalStatus": [
    "completed",
    "cancelled",
    "failed",
    "skipped",
    "noTurnStarted"
  ],
  "finalStep._runtime.toolPermissions.headlessApprovals": [
    "deny",
    "ask"
  ],
  "finalStep._runtime.toolPermissions.mode": [
    "dangerouslyAllowAll",
    "allowAll",
    "auto",
    "custom",
    "none"
  ],
  "finalStep.agent": [
    ""
  ],
  "finalStep.compareSource": [
    "stdout",
    "stderr",
    "exitCode"
  ],
  "finalStep.endCondition.compareSource": [
    "stdout",
    "stderr",
    "exitCode"
  ],
  "finalStep.endCondition.maxRetries": [
    -1
  ],
  "finalStep.endCondition.onFail": [
    "continue",
    "retry",
    "stopWorkflow"
  ],
  "finalStep.endCondition.onPass": [
    "continue",
    "retry",
    "stopWorkflow"
  ],
  "finalStep.endCondition.operator": [
    "eq",
    "ne",
    "contains",
    "notContains",
    "gte",
    "gt",
    "lte",
    "lt",
    "matches",
    "isEmpty",
    "isNotEmpty"
  ],
  "finalStep.errorBehavior.onError": [
    "stopWorkflow",
    "retry",
    "retryPhase",
    "continue"
  ],
  "finalStep.executionMode": [
    "interactive",
    "headless"
  ],
  "finalStep.harness": [
    "copilot-cli",
    "claude-cli",
    "codex-cli",
    "opencode-cli",
    "qwen-cli",
    "antigravity-cli"
  ],
  "finalStep.hooks[].event": [
    "stop",
    "sessionStart",
    "preToolUse",
    "postToolUse",
    "userPromptSubmit",
    "permissionRequest",
    "notification",
    "error"
  ],
  "finalStep.mcpServers[].id": [
    "ctrlyoke"
  ],
  "finalStep.mcpServers[].transport": [
    "streamable-http",
    "sse"
  ],
  "finalStep.onFail": [
    "continue",
    "stopWorkflow"
  ],
  "finalStep.onPass": [
    "continue",
    "stopWorkflow"
  ],
  "finalStep.operator": [
    "eq",
    "ne",
    "contains",
    "notContains",
    "gte",
    "gt",
    "lte",
    "lt",
    "matches",
    "isEmpty",
    "isNotEmpty"
  ],
  "finalStep.preCondition.compareSource": [
    "stdout",
    "stderr",
    "exitCode"
  ],
  "finalStep.preCondition.maxRetries": [
    -1
  ],
  "finalStep.preCondition.onFail": [
    "continue",
    "skipPrompt",
    "stopWorkflow"
  ],
  "finalStep.preCondition.onPass": [
    "continue",
    "skipPrompt",
    "stopWorkflow"
  ],
  "finalStep.preCondition.operator": [
    "eq",
    "ne",
    "contains",
    "notContains",
    "gte",
    "gt",
    "lte",
    "lt",
    "matches",
    "isEmpty",
    "isNotEmpty"
  ],
  "finalStep.priorContext": [
    "all",
    "previous",
    "none",
    "finalStepAll",
    "finalStepPrevious"
  ],
  "finalStep.priorContext.parent": [
    "all",
    "previous",
    "none",
    "finalStepAll",
    "finalStepPrevious"
  ],
  "finalStep.priorContextDetail": [
    "full",
    "summary"
  ],
  "finalStep.sandboxMode": [
    "workspace-write",
    "read-only"
  ],
  "finalStep.toolPermissions.headlessApprovals": [
    "deny",
    "ask"
  ],
  "finalStep.toolPermissions.mode": [
    "dangerouslyAllowAll",
    "allowAll",
    "auto",
    "custom",
    "none"
  ],
  "finalStep.type": [
    "prompt",
    "script",
    "workflow"
  ],
  "finalStep.workflow._runtime.agent": [
    ""
  ],
  "finalStep.workflow._runtime.endCondition.compareSource": [
    "stdout",
    "stderr",
    "exitCode"
  ],
  "finalStep.workflow._runtime.endCondition.maxRetries": [
    -1
  ],
  "finalStep.workflow._runtime.endCondition.onFail": [
    "continue",
    "retry",
    "stopWorkflow"
  ],
  "finalStep.workflow._runtime.endCondition.onPass": [
    "continue",
    "retry",
    "stopWorkflow"
  ],
  "finalStep.workflow._runtime.endCondition.operator": [
    "eq",
    "ne",
    "contains",
    "notContains",
    "gte",
    "gt",
    "lte",
    "lt",
    "matches",
    "isEmpty",
    "isNotEmpty"
  ],
  "finalStep.workflow._runtime.errorBehavior.onError": [
    "stopWorkflow",
    "retry",
    "retryPhase",
    "continue"
  ],
  "finalStep.workflow._runtime.executionMode": [
    "interactive",
    "headless"
  ],
  "finalStep.workflow._runtime.failureKind": [
    "userCancelled",
    "processExit",
    "harnessError",
    "harnessNotInstalled",
    "timeout",
    "unknown"
  ],
  "finalStep.workflow._runtime.harness": [
    "copilot-cli",
    "claude-cli",
    "codex-cli",
    "opencode-cli",
    "qwen-cli",
    "antigravity-cli"
  ],
  "finalStep.workflow._runtime.hooks[].event": [
    "stop",
    "sessionStart",
    "preToolUse",
    "postToolUse",
    "userPromptSubmit",
    "permissionRequest",
    "notification",
    "error"
  ],
  "finalStep.workflow._runtime.mcpServers[].id": [
    "ctrlyoke"
  ],
  "finalStep.workflow._runtime.mcpServers[].transport": [
    "streamable-http",
    "sse"
  ],
  "finalStep.workflow._runtime.preCondition.compareSource": [
    "stdout",
    "stderr",
    "exitCode"
  ],
  "finalStep.workflow._runtime.preCondition.maxRetries": [
    -1
  ],
  "finalStep.workflow._runtime.preCondition.onFail": [
    "continue",
    "skipPrompt",
    "stopWorkflow"
  ],
  "finalStep.workflow._runtime.preCondition.onPass": [
    "continue",
    "skipPrompt",
    "stopWorkflow"
  ],
  "finalStep.workflow._runtime.preCondition.operator": [
    "eq",
    "ne",
    "contains",
    "notContains",
    "gte",
    "gt",
    "lte",
    "lt",
    "matches",
    "isEmpty",
    "isNotEmpty"
  ],
  "finalStep.workflow._runtime.priorContext": [
    "all",
    "previous",
    "none",
    "finalStepAll",
    "finalStepPrevious"
  ],
  "finalStep.workflow._runtime.priorContext.parent": [
    "all",
    "previous",
    "none",
    "finalStepAll",
    "finalStepPrevious"
  ],
  "finalStep.workflow._runtime.priorContextDetail": [
    "full",
    "summary"
  ],
  "finalStep.workflow._runtime.sandboxMode": [
    "workspace-write",
    "read-only"
  ],
  "finalStep.workflow._runtime.terminalStatus": [
    "completed",
    "cancelled",
    "failed",
    "skipped",
    "noTurnStarted"
  ],
  "finalStep.workflow._runtime.toolPermissions.headlessApprovals": [
    "deny",
    "ask"
  ],
  "finalStep.workflow._runtime.toolPermissions.mode": [
    "dangerouslyAllowAll",
    "allowAll",
    "auto",
    "custom",
    "none"
  ],
  "finalStep.workflow.agent": [
    ""
  ],
  "finalStep.workflow.compareSource": [
    "stdout",
    "stderr",
    "exitCode"
  ],
  "finalStep.workflow.conditions.*.compareSource": [
    "stdout",
    "stderr",
    "exitCode"
  ],
  "finalStep.workflow.conditions.*.maxRetries": [
    -1
  ],
  "finalStep.workflow.conditions.*.onFail": [
    "continue",
    "retry",
    "skipPrompt",
    "stopWorkflow"
  ],
  "finalStep.workflow.conditions.*.onPass": [
    "continue",
    "retry",
    "skipPrompt",
    "stopWorkflow"
  ],
  "finalStep.workflow.conditions.*.operator": [
    "eq",
    "ne",
    "contains",
    "notContains",
    "gte",
    "gt",
    "lte",
    "lt",
    "matches",
    "isEmpty",
    "isNotEmpty"
  ],
  "finalStep.workflow.conditions.*.usedAs": [
    "endCondition",
    "preCondition",
    "any"
  ],
  "finalStep.workflow.endCondition.compareSource": [
    "stdout",
    "stderr",
    "exitCode"
  ],
  "finalStep.workflow.endCondition.maxRetries": [
    -1
  ],
  "finalStep.workflow.endCondition.onFail": [
    "continue",
    "retry",
    "stopWorkflow"
  ],
  "finalStep.workflow.endCondition.onPass": [
    "continue",
    "retry",
    "stopWorkflow"
  ],
  "finalStep.workflow.endCondition.operator": [
    "eq",
    "ne",
    "contains",
    "notContains",
    "gte",
    "gt",
    "lte",
    "lt",
    "matches",
    "isEmpty",
    "isNotEmpty"
  ],
  "finalStep.workflow.errorBehavior.onError": [
    "stopWorkflow",
    "retry",
    "retryPhase",
    "continue"
  ],
  "finalStep.workflow.executionMode": [
    "interactive",
    "headless"
  ],
  "finalStep.workflow.harness": [
    "copilot-cli",
    "claude-cli",
    "codex-cli",
    "opencode-cli",
    "qwen-cli",
    "antigravity-cli"
  ],
  "finalStep.workflow.hooks[].event": [
    "stop",
    "sessionStart",
    "preToolUse",
    "postToolUse",
    "userPromptSubmit",
    "permissionRequest",
    "notification",
    "error"
  ],
  "finalStep.workflow.maxSteps": [
    -1
  ],
  "finalStep.workflow.mcpServers[].id": [
    "ctrlyoke"
  ],
  "finalStep.workflow.mcpServers[].transport": [
    "streamable-http",
    "sse"
  ],
  "finalStep.workflow.onFail": [
    "continue",
    "stopWorkflow"
  ],
  "finalStep.workflow.onPass": [
    "continue",
    "stopWorkflow"
  ],
  "finalStep.workflow.operator": [
    "eq",
    "ne",
    "contains",
    "notContains",
    "gte",
    "gt",
    "lte",
    "lt",
    "matches",
    "isEmpty",
    "isNotEmpty"
  ],
  "finalStep.workflow.preCondition.compareSource": [
    "stdout",
    "stderr",
    "exitCode"
  ],
  "finalStep.workflow.preCondition.maxRetries": [
    -1
  ],
  "finalStep.workflow.preCondition.onFail": [
    "continue",
    "skipPrompt",
    "stopWorkflow"
  ],
  "finalStep.workflow.preCondition.onPass": [
    "continue",
    "skipPrompt",
    "stopWorkflow"
  ],
  "finalStep.workflow.preCondition.operator": [
    "eq",
    "ne",
    "contains",
    "notContains",
    "gte",
    "gt",
    "lte",
    "lt",
    "matches",
    "isEmpty",
    "isNotEmpty"
  ],
  "finalStep.workflow.priorContext": [
    "all",
    "previous",
    "none",
    "finalStepAll",
    "finalStepPrevious"
  ],
  "finalStep.workflow.priorContext.parent": [
    "all",
    "previous",
    "none",
    "finalStepAll",
    "finalStepPrevious"
  ],
  "finalStep.workflow.priorContextDetail": [
    "full",
    "summary"
  ],
  "finalStep.workflow.sandboxMode": [
    "workspace-write",
    "read-only"
  ],
  "finalStep.workflow.toolPermissions.headlessApprovals": [
    "deny",
    "ask"
  ],
  "finalStep.workflow.toolPermissions.mode": [
    "dangerouslyAllowAll",
    "allowAll",
    "auto",
    "custom",
    "none"
  ],
  "finalStep.workflow.type": [
    "prompt",
    "script",
    "workflow"
  ],
  "finalStep.workflow.usageGuard.fallbackHarnesses[]": [
    "copilot-cli",
    "claude-cli",
    "codex-cli",
    "opencode-cli",
    "qwen-cli",
    "antigravity-cli"
  ],
  "finalStep.workflow.worktree": [
    false,
    true
  ],
  "finalStep.workflow.worktree.mode": [
    "managed",
    "named"
  ],
  "finalStep.workflow.worktreePresets.*.mode": [
    "managed"
  ],
  "general.defaultFormat": [
    "yaml",
    "json"
  ],
  "harness": [
    "copilot-cli",
    "claude-cli",
    "codex-cli",
    "opencode-cli",
    "qwen-cli",
    "antigravity-cli"
  ],
  "hooks[].event": [
    "stop",
    "sessionStart",
    "preToolUse",
    "postToolUse",
    "userPromptSubmit",
    "permissionRequest",
    "notification",
    "error"
  ],
  "languageServers.use.*": [
    false
  ],
  "maxSteps": [
    -1
  ],
  "mcpServers[].id": [
    "ctrlyoke"
  ],
  "mcpServers[].transport": [
    "streamable-http",
    "sse"
  ],
  "notifications.browser.mode": [
    "never",
    "connectedOnly",
    "push"
  ],
  "notifications.events.promptComplete": [
    "all",
    "failuresOnly",
    "none"
  ],
  "notifications.events.workflowComplete": [
    "all",
    "failuresOnly",
    "none"
  ],
  "notifications.toastLevel": [
    "all",
    "warningAndError",
    "errorOnly",
    "none"
  ],
  "onFail": [
    "continue",
    "stopWorkflow"
  ],
  "onPass": [
    "continue",
    "stopWorkflow"
  ],
  "operator": [
    "eq",
    "ne",
    "contains",
    "notContains",
    "gte",
    "gt",
    "lte",
    "lt",
    "matches",
    "isEmpty",
    "isNotEmpty"
  ],
  "preCondition.compareSource": [
    "stdout",
    "stderr",
    "exitCode"
  ],
  "preCondition.maxRetries": [
    -1
  ],
  "preCondition.onFail": [
    "continue",
    "skipPrompt",
    "stopWorkflow"
  ],
  "preCondition.onPass": [
    "continue",
    "skipPrompt",
    "stopWorkflow"
  ],
  "preCondition.operator": [
    "eq",
    "ne",
    "contains",
    "notContains",
    "gte",
    "gt",
    "lte",
    "lt",
    "matches",
    "isEmpty",
    "isNotEmpty"
  ],
  "priorContext": [
    "all",
    "previous",
    "none",
    "finalStepAll",
    "finalStepPrevious"
  ],
  "priorContext.parent": [
    "all",
    "previous",
    "none",
    "finalStepAll",
    "finalStepPrevious"
  ],
  "priorContextDetail": [
    "full",
    "summary"
  ],
  "queue.maxSteps": [
    -1
  ],
  "queue.maxWorkflowExecutionTimeSec": [
    -1
  ],
  "runs.maxRuns": [
    -1
  ],
  "sandboxMode": [
    "workspace-write",
    "read-only"
  ],
  "server.theme": [
    "auto",
    "light",
    "dark"
  ],
  "statusLine.byHarness.antigravity-cli.format[].color": [
    "default",
    "red",
    "yellow",
    "green",
    "cyan",
    "blue",
    "magenta",
    "white",
    "gray"
  ],
  "statusLine.byHarness.antigravity-cli.format[].field": [
    "brand",
    "model",
    "context",
    "usage",
    "usage1",
    "usage2",
    "version",
    "cwd",
    "sessionId",
    "branch",
    "date",
    "time"
  ],
  "statusLine.byHarness.antigravity-cli.format[].type": [
    "field",
    "literal"
  ],
  "statusLine.byHarness.claude-cli.format[].color": [
    "default",
    "red",
    "yellow",
    "green",
    "cyan",
    "blue",
    "magenta",
    "white",
    "gray"
  ],
  "statusLine.byHarness.claude-cli.format[].field": [
    "brand",
    "model",
    "context",
    "usage",
    "usage1",
    "usage2",
    "version",
    "cwd",
    "sessionId",
    "branch",
    "date",
    "time"
  ],
  "statusLine.byHarness.claude-cli.format[].type": [
    "field",
    "literal"
  ],
  "statusLine.byHarness.copilot-cli.format[].color": [
    "default",
    "red",
    "yellow",
    "green",
    "cyan",
    "blue",
    "magenta",
    "white",
    "gray"
  ],
  "statusLine.byHarness.copilot-cli.format[].field": [
    "brand",
    "model",
    "context",
    "usage",
    "usage1",
    "usage2",
    "version",
    "cwd",
    "sessionId",
    "branch",
    "date",
    "time"
  ],
  "statusLine.byHarness.copilot-cli.format[].type": [
    "field",
    "literal"
  ],
  "statusLine.byHarness.qwen-cli.format[].color": [
    "default",
    "red",
    "yellow",
    "green",
    "cyan",
    "blue",
    "magenta",
    "white",
    "gray"
  ],
  "statusLine.byHarness.qwen-cli.format[].field": [
    "brand",
    "model",
    "context",
    "usage",
    "usage1",
    "usage2",
    "version",
    "cwd",
    "sessionId",
    "branch",
    "date",
    "time"
  ],
  "statusLine.byHarness.qwen-cli.format[].type": [
    "field",
    "literal"
  ],
  "statusLine.sharedFormat[].color": [
    "default",
    "red",
    "yellow",
    "green",
    "cyan",
    "blue",
    "magenta",
    "white",
    "gray"
  ],
  "statusLine.sharedFormat[].field": [
    "brand",
    "model",
    "context",
    "usage",
    "usage1",
    "usage2",
    "version",
    "cwd",
    "sessionId",
    "branch",
    "date",
    "time"
  ],
  "statusLine.sharedFormat[].type": [
    "field",
    "literal"
  ],
  "steps[]._runtime.agent": [
    ""
  ],
  "steps[]._runtime.endCondition.compareSource": [
    "stdout",
    "stderr",
    "exitCode"
  ],
  "steps[]._runtime.endCondition.maxRetries": [
    -1
  ],
  "steps[]._runtime.endCondition.onFail": [
    "continue",
    "retry",
    "stopWorkflow"
  ],
  "steps[]._runtime.endCondition.onPass": [
    "continue",
    "retry",
    "stopWorkflow"
  ],
  "steps[]._runtime.endCondition.operator": [
    "eq",
    "ne",
    "contains",
    "notContains",
    "gte",
    "gt",
    "lte",
    "lt",
    "matches",
    "isEmpty",
    "isNotEmpty"
  ],
  "steps[]._runtime.errorBehavior.onError": [
    "stopWorkflow",
    "retry",
    "retryPhase",
    "continue"
  ],
  "steps[]._runtime.executionMode": [
    "interactive",
    "headless"
  ],
  "steps[]._runtime.failureKind": [
    "userCancelled",
    "processExit",
    "harnessError",
    "harnessNotInstalled",
    "timeout",
    "unknown"
  ],
  "steps[]._runtime.harness": [
    "copilot-cli",
    "claude-cli",
    "codex-cli",
    "opencode-cli",
    "qwen-cli",
    "antigravity-cli"
  ],
  "steps[]._runtime.hooks[].event": [
    "stop",
    "sessionStart",
    "preToolUse",
    "postToolUse",
    "userPromptSubmit",
    "permissionRequest",
    "notification",
    "error"
  ],
  "steps[]._runtime.mcpServers[].id": [
    "ctrlyoke"
  ],
  "steps[]._runtime.mcpServers[].transport": [
    "streamable-http",
    "sse"
  ],
  "steps[]._runtime.preCondition.compareSource": [
    "stdout",
    "stderr",
    "exitCode"
  ],
  "steps[]._runtime.preCondition.maxRetries": [
    -1
  ],
  "steps[]._runtime.preCondition.onFail": [
    "continue",
    "skipPrompt",
    "stopWorkflow"
  ],
  "steps[]._runtime.preCondition.onPass": [
    "continue",
    "skipPrompt",
    "stopWorkflow"
  ],
  "steps[]._runtime.preCondition.operator": [
    "eq",
    "ne",
    "contains",
    "notContains",
    "gte",
    "gt",
    "lte",
    "lt",
    "matches",
    "isEmpty",
    "isNotEmpty"
  ],
  "steps[]._runtime.priorContext": [
    "all",
    "previous",
    "none",
    "finalStepAll",
    "finalStepPrevious"
  ],
  "steps[]._runtime.priorContext.parent": [
    "all",
    "previous",
    "none",
    "finalStepAll",
    "finalStepPrevious"
  ],
  "steps[]._runtime.priorContextDetail": [
    "full",
    "summary"
  ],
  "steps[]._runtime.sandboxMode": [
    "workspace-write",
    "read-only"
  ],
  "steps[]._runtime.terminalStatus": [
    "completed",
    "cancelled",
    "failed",
    "skipped",
    "noTurnStarted"
  ],
  "steps[]._runtime.toolPermissions.headlessApprovals": [
    "deny",
    "ask"
  ],
  "steps[]._runtime.toolPermissions.mode": [
    "dangerouslyAllowAll",
    "allowAll",
    "auto",
    "custom",
    "none"
  ],
  "steps[].agent": [
    ""
  ],
  "steps[].compareSource": [
    "stdout",
    "stderr",
    "exitCode"
  ],
  "steps[].endCondition.compareSource": [
    "stdout",
    "stderr",
    "exitCode"
  ],
  "steps[].endCondition.maxRetries": [
    -1
  ],
  "steps[].endCondition.onFail": [
    "continue",
    "retry",
    "stopWorkflow"
  ],
  "steps[].endCondition.onPass": [
    "continue",
    "retry",
    "stopWorkflow"
  ],
  "steps[].endCondition.operator": [
    "eq",
    "ne",
    "contains",
    "notContains",
    "gte",
    "gt",
    "lte",
    "lt",
    "matches",
    "isEmpty",
    "isNotEmpty"
  ],
  "steps[].errorBehavior.onError": [
    "stopWorkflow",
    "retry",
    "retryPhase",
    "continue"
  ],
  "steps[].executionMode": [
    "interactive",
    "headless"
  ],
  "steps[].harness": [
    "copilot-cli",
    "claude-cli",
    "codex-cli",
    "opencode-cli",
    "qwen-cli",
    "antigravity-cli"
  ],
  "steps[].hooks[].event": [
    "stop",
    "sessionStart",
    "preToolUse",
    "postToolUse",
    "userPromptSubmit",
    "permissionRequest",
    "notification",
    "error"
  ],
  "steps[].mcpServers[].id": [
    "ctrlyoke"
  ],
  "steps[].mcpServers[].transport": [
    "streamable-http",
    "sse"
  ],
  "steps[].onFail": [
    "continue",
    "stopWorkflow"
  ],
  "steps[].onPass": [
    "continue",
    "stopWorkflow"
  ],
  "steps[].operator": [
    "eq",
    "ne",
    "contains",
    "notContains",
    "gte",
    "gt",
    "lte",
    "lt",
    "matches",
    "isEmpty",
    "isNotEmpty"
  ],
  "steps[].parallel[]._runtime.agent": [
    ""
  ],
  "steps[].parallel[]._runtime.endCondition.compareSource": [
    "stdout",
    "stderr",
    "exitCode"
  ],
  "steps[].parallel[]._runtime.endCondition.maxRetries": [
    -1
  ],
  "steps[].parallel[]._runtime.endCondition.onFail": [
    "continue",
    "retry",
    "stopWorkflow"
  ],
  "steps[].parallel[]._runtime.endCondition.onPass": [
    "continue",
    "retry",
    "stopWorkflow"
  ],
  "steps[].parallel[]._runtime.endCondition.operator": [
    "eq",
    "ne",
    "contains",
    "notContains",
    "gte",
    "gt",
    "lte",
    "lt",
    "matches",
    "isEmpty",
    "isNotEmpty"
  ],
  "steps[].parallel[]._runtime.errorBehavior.onError": [
    "stopWorkflow",
    "retry",
    "retryPhase",
    "continue"
  ],
  "steps[].parallel[]._runtime.executionMode": [
    "interactive",
    "headless"
  ],
  "steps[].parallel[]._runtime.failureKind": [
    "userCancelled",
    "processExit",
    "harnessError",
    "harnessNotInstalled",
    "timeout",
    "unknown"
  ],
  "steps[].parallel[]._runtime.harness": [
    "copilot-cli",
    "claude-cli",
    "codex-cli",
    "opencode-cli",
    "qwen-cli",
    "antigravity-cli"
  ],
  "steps[].parallel[]._runtime.hooks[].event": [
    "stop",
    "sessionStart",
    "preToolUse",
    "postToolUse",
    "userPromptSubmit",
    "permissionRequest",
    "notification",
    "error"
  ],
  "steps[].parallel[]._runtime.mcpServers[].id": [
    "ctrlyoke"
  ],
  "steps[].parallel[]._runtime.mcpServers[].transport": [
    "streamable-http",
    "sse"
  ],
  "steps[].parallel[]._runtime.preCondition.compareSource": [
    "stdout",
    "stderr",
    "exitCode"
  ],
  "steps[].parallel[]._runtime.preCondition.maxRetries": [
    -1
  ],
  "steps[].parallel[]._runtime.preCondition.onFail": [
    "continue",
    "skipPrompt",
    "stopWorkflow"
  ],
  "steps[].parallel[]._runtime.preCondition.onPass": [
    "continue",
    "skipPrompt",
    "stopWorkflow"
  ],
  "steps[].parallel[]._runtime.preCondition.operator": [
    "eq",
    "ne",
    "contains",
    "notContains",
    "gte",
    "gt",
    "lte",
    "lt",
    "matches",
    "isEmpty",
    "isNotEmpty"
  ],
  "steps[].parallel[]._runtime.priorContext": [
    "all",
    "previous",
    "none",
    "finalStepAll",
    "finalStepPrevious"
  ],
  "steps[].parallel[]._runtime.priorContext.parent": [
    "all",
    "previous",
    "none",
    "finalStepAll",
    "finalStepPrevious"
  ],
  "steps[].parallel[]._runtime.priorContextDetail": [
    "full",
    "summary"
  ],
  "steps[].parallel[]._runtime.sandboxMode": [
    "workspace-write",
    "read-only"
  ],
  "steps[].parallel[]._runtime.terminalStatus": [
    "completed",
    "cancelled",
    "failed",
    "skipped",
    "noTurnStarted"
  ],
  "steps[].parallel[]._runtime.toolPermissions.headlessApprovals": [
    "deny",
    "ask"
  ],
  "steps[].parallel[]._runtime.toolPermissions.mode": [
    "dangerouslyAllowAll",
    "allowAll",
    "auto",
    "custom",
    "none"
  ],
  "steps[].parallel[].agent": [
    ""
  ],
  "steps[].parallel[].compareSource": [
    "stdout",
    "stderr",
    "exitCode"
  ],
  "steps[].parallel[].endCondition.compareSource": [
    "stdout",
    "stderr",
    "exitCode"
  ],
  "steps[].parallel[].endCondition.maxRetries": [
    -1
  ],
  "steps[].parallel[].endCondition.onFail": [
    "continue",
    "retry",
    "stopWorkflow"
  ],
  "steps[].parallel[].endCondition.onPass": [
    "continue",
    "retry",
    "stopWorkflow"
  ],
  "steps[].parallel[].endCondition.operator": [
    "eq",
    "ne",
    "contains",
    "notContains",
    "gte",
    "gt",
    "lte",
    "lt",
    "matches",
    "isEmpty",
    "isNotEmpty"
  ],
  "steps[].parallel[].errorBehavior.onError": [
    "stopWorkflow",
    "retry",
    "retryPhase",
    "continue"
  ],
  "steps[].parallel[].executionMode": [
    "interactive",
    "headless"
  ],
  "steps[].parallel[].harness": [
    "copilot-cli",
    "claude-cli",
    "codex-cli",
    "opencode-cli",
    "qwen-cli",
    "antigravity-cli"
  ],
  "steps[].parallel[].hooks[].event": [
    "stop",
    "sessionStart",
    "preToolUse",
    "postToolUse",
    "userPromptSubmit",
    "permissionRequest",
    "notification",
    "error"
  ],
  "steps[].parallel[].mcpServers[].id": [
    "ctrlyoke"
  ],
  "steps[].parallel[].mcpServers[].transport": [
    "streamable-http",
    "sse"
  ],
  "steps[].parallel[].onFail": [
    "continue",
    "stopWorkflow"
  ],
  "steps[].parallel[].onPass": [
    "continue",
    "stopWorkflow"
  ],
  "steps[].parallel[].operator": [
    "eq",
    "ne",
    "contains",
    "notContains",
    "gte",
    "gt",
    "lte",
    "lt",
    "matches",
    "isEmpty",
    "isNotEmpty"
  ],
  "steps[].parallel[].preCondition.compareSource": [
    "stdout",
    "stderr",
    "exitCode"
  ],
  "steps[].parallel[].preCondition.maxRetries": [
    -1
  ],
  "steps[].parallel[].preCondition.onFail": [
    "continue",
    "skipPrompt",
    "stopWorkflow"
  ],
  "steps[].parallel[].preCondition.onPass": [
    "continue",
    "skipPrompt",
    "stopWorkflow"
  ],
  "steps[].parallel[].preCondition.operator": [
    "eq",
    "ne",
    "contains",
    "notContains",
    "gte",
    "gt",
    "lte",
    "lt",
    "matches",
    "isEmpty",
    "isNotEmpty"
  ],
  "steps[].parallel[].priorContext": [
    "all",
    "previous",
    "none",
    "finalStepAll",
    "finalStepPrevious"
  ],
  "steps[].parallel[].priorContext.parent": [
    "all",
    "previous",
    "none",
    "finalStepAll",
    "finalStepPrevious"
  ],
  "steps[].parallel[].priorContextDetail": [
    "full",
    "summary"
  ],
  "steps[].parallel[].sandboxMode": [
    "workspace-write",
    "read-only"
  ],
  "steps[].parallel[].toolPermissions.headlessApprovals": [
    "deny",
    "ask"
  ],
  "steps[].parallel[].toolPermissions.mode": [
    "dangerouslyAllowAll",
    "allowAll",
    "auto",
    "custom",
    "none"
  ],
  "steps[].parallel[].type": [
    "prompt",
    "script",
    "workflow"
  ],
  "steps[].parallel[].workflow._runtime.agent": [
    ""
  ],
  "steps[].parallel[].workflow._runtime.endCondition.compareSource": [
    "stdout",
    "stderr",
    "exitCode"
  ],
  "steps[].parallel[].workflow._runtime.endCondition.maxRetries": [
    -1
  ],
  "steps[].parallel[].workflow._runtime.endCondition.onFail": [
    "continue",
    "retry",
    "stopWorkflow"
  ],
  "steps[].parallel[].workflow._runtime.endCondition.onPass": [
    "continue",
    "retry",
    "stopWorkflow"
  ],
  "steps[].parallel[].workflow._runtime.endCondition.operator": [
    "eq",
    "ne",
    "contains",
    "notContains",
    "gte",
    "gt",
    "lte",
    "lt",
    "matches",
    "isEmpty",
    "isNotEmpty"
  ],
  "steps[].parallel[].workflow._runtime.errorBehavior.onError": [
    "stopWorkflow",
    "retry",
    "retryPhase",
    "continue"
  ],
  "steps[].parallel[].workflow._runtime.executionMode": [
    "interactive",
    "headless"
  ],
  "steps[].parallel[].workflow._runtime.failureKind": [
    "userCancelled",
    "processExit",
    "harnessError",
    "harnessNotInstalled",
    "timeout",
    "unknown"
  ],
  "steps[].parallel[].workflow._runtime.harness": [
    "copilot-cli",
    "claude-cli",
    "codex-cli",
    "opencode-cli",
    "qwen-cli",
    "antigravity-cli"
  ],
  "steps[].parallel[].workflow._runtime.hooks[].event": [
    "stop",
    "sessionStart",
    "preToolUse",
    "postToolUse",
    "userPromptSubmit",
    "permissionRequest",
    "notification",
    "error"
  ],
  "steps[].parallel[].workflow._runtime.mcpServers[].id": [
    "ctrlyoke"
  ],
  "steps[].parallel[].workflow._runtime.mcpServers[].transport": [
    "streamable-http",
    "sse"
  ],
  "steps[].parallel[].workflow._runtime.preCondition.compareSource": [
    "stdout",
    "stderr",
    "exitCode"
  ],
  "steps[].parallel[].workflow._runtime.preCondition.maxRetries": [
    -1
  ],
  "steps[].parallel[].workflow._runtime.preCondition.onFail": [
    "continue",
    "skipPrompt",
    "stopWorkflow"
  ],
  "steps[].parallel[].workflow._runtime.preCondition.onPass": [
    "continue",
    "skipPrompt",
    "stopWorkflow"
  ],
  "steps[].parallel[].workflow._runtime.preCondition.operator": [
    "eq",
    "ne",
    "contains",
    "notContains",
    "gte",
    "gt",
    "lte",
    "lt",
    "matches",
    "isEmpty",
    "isNotEmpty"
  ],
  "steps[].parallel[].workflow._runtime.priorContext": [
    "all",
    "previous",
    "none",
    "finalStepAll",
    "finalStepPrevious"
  ],
  "steps[].parallel[].workflow._runtime.priorContext.parent": [
    "all",
    "previous",
    "none",
    "finalStepAll",
    "finalStepPrevious"
  ],
  "steps[].parallel[].workflow._runtime.priorContextDetail": [
    "full",
    "summary"
  ],
  "steps[].parallel[].workflow._runtime.sandboxMode": [
    "workspace-write",
    "read-only"
  ],
  "steps[].parallel[].workflow._runtime.terminalStatus": [
    "completed",
    "cancelled",
    "failed",
    "skipped",
    "noTurnStarted"
  ],
  "steps[].parallel[].workflow._runtime.toolPermissions.headlessApprovals": [
    "deny",
    "ask"
  ],
  "steps[].parallel[].workflow._runtime.toolPermissions.mode": [
    "dangerouslyAllowAll",
    "allowAll",
    "auto",
    "custom",
    "none"
  ],
  "steps[].parallel[].workflow.agent": [
    ""
  ],
  "steps[].parallel[].workflow.compareSource": [
    "stdout",
    "stderr",
    "exitCode"
  ],
  "steps[].parallel[].workflow.conditions.*.compareSource": [
    "stdout",
    "stderr",
    "exitCode"
  ],
  "steps[].parallel[].workflow.conditions.*.maxRetries": [
    -1
  ],
  "steps[].parallel[].workflow.conditions.*.onFail": [
    "continue",
    "retry",
    "skipPrompt",
    "stopWorkflow"
  ],
  "steps[].parallel[].workflow.conditions.*.onPass": [
    "continue",
    "retry",
    "skipPrompt",
    "stopWorkflow"
  ],
  "steps[].parallel[].workflow.conditions.*.operator": [
    "eq",
    "ne",
    "contains",
    "notContains",
    "gte",
    "gt",
    "lte",
    "lt",
    "matches",
    "isEmpty",
    "isNotEmpty"
  ],
  "steps[].parallel[].workflow.conditions.*.usedAs": [
    "endCondition",
    "preCondition",
    "any"
  ],
  "steps[].parallel[].workflow.endCondition.compareSource": [
    "stdout",
    "stderr",
    "exitCode"
  ],
  "steps[].parallel[].workflow.endCondition.maxRetries": [
    -1
  ],
  "steps[].parallel[].workflow.endCondition.onFail": [
    "continue",
    "retry",
    "stopWorkflow"
  ],
  "steps[].parallel[].workflow.endCondition.onPass": [
    "continue",
    "retry",
    "stopWorkflow"
  ],
  "steps[].parallel[].workflow.endCondition.operator": [
    "eq",
    "ne",
    "contains",
    "notContains",
    "gte",
    "gt",
    "lte",
    "lt",
    "matches",
    "isEmpty",
    "isNotEmpty"
  ],
  "steps[].parallel[].workflow.errorBehavior.onError": [
    "stopWorkflow",
    "retry",
    "retryPhase",
    "continue"
  ],
  "steps[].parallel[].workflow.executionMode": [
    "interactive",
    "headless"
  ],
  "steps[].parallel[].workflow.harness": [
    "copilot-cli",
    "claude-cli",
    "codex-cli",
    "opencode-cli",
    "qwen-cli",
    "antigravity-cli"
  ],
  "steps[].parallel[].workflow.hooks[].event": [
    "stop",
    "sessionStart",
    "preToolUse",
    "postToolUse",
    "userPromptSubmit",
    "permissionRequest",
    "notification",
    "error"
  ],
  "steps[].parallel[].workflow.maxSteps": [
    -1
  ],
  "steps[].parallel[].workflow.mcpServers[].id": [
    "ctrlyoke"
  ],
  "steps[].parallel[].workflow.mcpServers[].transport": [
    "streamable-http",
    "sse"
  ],
  "steps[].parallel[].workflow.onFail": [
    "continue",
    "stopWorkflow"
  ],
  "steps[].parallel[].workflow.onPass": [
    "continue",
    "stopWorkflow"
  ],
  "steps[].parallel[].workflow.operator": [
    "eq",
    "ne",
    "contains",
    "notContains",
    "gte",
    "gt",
    "lte",
    "lt",
    "matches",
    "isEmpty",
    "isNotEmpty"
  ],
  "steps[].parallel[].workflow.preCondition.compareSource": [
    "stdout",
    "stderr",
    "exitCode"
  ],
  "steps[].parallel[].workflow.preCondition.maxRetries": [
    -1
  ],
  "steps[].parallel[].workflow.preCondition.onFail": [
    "continue",
    "skipPrompt",
    "stopWorkflow"
  ],
  "steps[].parallel[].workflow.preCondition.onPass": [
    "continue",
    "skipPrompt",
    "stopWorkflow"
  ],
  "steps[].parallel[].workflow.preCondition.operator": [
    "eq",
    "ne",
    "contains",
    "notContains",
    "gte",
    "gt",
    "lte",
    "lt",
    "matches",
    "isEmpty",
    "isNotEmpty"
  ],
  "steps[].parallel[].workflow.priorContext": [
    "all",
    "previous",
    "none",
    "finalStepAll",
    "finalStepPrevious"
  ],
  "steps[].parallel[].workflow.priorContext.parent": [
    "all",
    "previous",
    "none",
    "finalStepAll",
    "finalStepPrevious"
  ],
  "steps[].parallel[].workflow.priorContextDetail": [
    "full",
    "summary"
  ],
  "steps[].parallel[].workflow.sandboxMode": [
    "workspace-write",
    "read-only"
  ],
  "steps[].parallel[].workflow.toolPermissions.headlessApprovals": [
    "deny",
    "ask"
  ],
  "steps[].parallel[].workflow.toolPermissions.mode": [
    "dangerouslyAllowAll",
    "allowAll",
    "auto",
    "custom",
    "none"
  ],
  "steps[].parallel[].workflow.type": [
    "prompt",
    "script",
    "workflow"
  ],
  "steps[].parallel[].workflow.usageGuard.fallbackHarnesses[]": [
    "copilot-cli",
    "claude-cli",
    "codex-cli",
    "opencode-cli",
    "qwen-cli",
    "antigravity-cli"
  ],
  "steps[].parallel[].workflow.worktree": [
    false,
    true
  ],
  "steps[].parallel[].workflow.worktree.mode": [
    "managed",
    "named"
  ],
  "steps[].parallel[].workflow.worktreePresets.*.mode": [
    "managed"
  ],
  "steps[].preCondition.compareSource": [
    "stdout",
    "stderr",
    "exitCode"
  ],
  "steps[].preCondition.maxRetries": [
    -1
  ],
  "steps[].preCondition.onFail": [
    "continue",
    "skipPrompt",
    "stopWorkflow"
  ],
  "steps[].preCondition.onPass": [
    "continue",
    "skipPrompt",
    "stopWorkflow"
  ],
  "steps[].preCondition.operator": [
    "eq",
    "ne",
    "contains",
    "notContains",
    "gte",
    "gt",
    "lte",
    "lt",
    "matches",
    "isEmpty",
    "isNotEmpty"
  ],
  "steps[].priorContext": [
    "all",
    "previous",
    "none",
    "finalStepAll",
    "finalStepPrevious"
  ],
  "steps[].priorContext.parent": [
    "all",
    "previous",
    "none",
    "finalStepAll",
    "finalStepPrevious"
  ],
  "steps[].priorContextDetail": [
    "full",
    "summary"
  ],
  "steps[].sandboxMode": [
    "workspace-write",
    "read-only"
  ],
  "steps[].toolPermissions.headlessApprovals": [
    "deny",
    "ask"
  ],
  "steps[].toolPermissions.mode": [
    "dangerouslyAllowAll",
    "allowAll",
    "auto",
    "custom",
    "none"
  ],
  "steps[].type": [
    "prompt",
    "script",
    "workflow"
  ],
  "steps[].workflow._runtime.agent": [
    ""
  ],
  "steps[].workflow._runtime.endCondition.compareSource": [
    "stdout",
    "stderr",
    "exitCode"
  ],
  "steps[].workflow._runtime.endCondition.maxRetries": [
    -1
  ],
  "steps[].workflow._runtime.endCondition.onFail": [
    "continue",
    "retry",
    "stopWorkflow"
  ],
  "steps[].workflow._runtime.endCondition.onPass": [
    "continue",
    "retry",
    "stopWorkflow"
  ],
  "steps[].workflow._runtime.endCondition.operator": [
    "eq",
    "ne",
    "contains",
    "notContains",
    "gte",
    "gt",
    "lte",
    "lt",
    "matches",
    "isEmpty",
    "isNotEmpty"
  ],
  "steps[].workflow._runtime.errorBehavior.onError": [
    "stopWorkflow",
    "retry",
    "retryPhase",
    "continue"
  ],
  "steps[].workflow._runtime.executionMode": [
    "interactive",
    "headless"
  ],
  "steps[].workflow._runtime.failureKind": [
    "userCancelled",
    "processExit",
    "harnessError",
    "harnessNotInstalled",
    "timeout",
    "unknown"
  ],
  "steps[].workflow._runtime.harness": [
    "copilot-cli",
    "claude-cli",
    "codex-cli",
    "opencode-cli",
    "qwen-cli",
    "antigravity-cli"
  ],
  "steps[].workflow._runtime.hooks[].event": [
    "stop",
    "sessionStart",
    "preToolUse",
    "postToolUse",
    "userPromptSubmit",
    "permissionRequest",
    "notification",
    "error"
  ],
  "steps[].workflow._runtime.mcpServers[].id": [
    "ctrlyoke"
  ],
  "steps[].workflow._runtime.mcpServers[].transport": [
    "streamable-http",
    "sse"
  ],
  "steps[].workflow._runtime.preCondition.compareSource": [
    "stdout",
    "stderr",
    "exitCode"
  ],
  "steps[].workflow._runtime.preCondition.maxRetries": [
    -1
  ],
  "steps[].workflow._runtime.preCondition.onFail": [
    "continue",
    "skipPrompt",
    "stopWorkflow"
  ],
  "steps[].workflow._runtime.preCondition.onPass": [
    "continue",
    "skipPrompt",
    "stopWorkflow"
  ],
  "steps[].workflow._runtime.preCondition.operator": [
    "eq",
    "ne",
    "contains",
    "notContains",
    "gte",
    "gt",
    "lte",
    "lt",
    "matches",
    "isEmpty",
    "isNotEmpty"
  ],
  "steps[].workflow._runtime.priorContext": [
    "all",
    "previous",
    "none",
    "finalStepAll",
    "finalStepPrevious"
  ],
  "steps[].workflow._runtime.priorContext.parent": [
    "all",
    "previous",
    "none",
    "finalStepAll",
    "finalStepPrevious"
  ],
  "steps[].workflow._runtime.priorContextDetail": [
    "full",
    "summary"
  ],
  "steps[].workflow._runtime.sandboxMode": [
    "workspace-write",
    "read-only"
  ],
  "steps[].workflow._runtime.terminalStatus": [
    "completed",
    "cancelled",
    "failed",
    "skipped",
    "noTurnStarted"
  ],
  "steps[].workflow._runtime.toolPermissions.headlessApprovals": [
    "deny",
    "ask"
  ],
  "steps[].workflow._runtime.toolPermissions.mode": [
    "dangerouslyAllowAll",
    "allowAll",
    "auto",
    "custom",
    "none"
  ],
  "steps[].workflow.agent": [
    ""
  ],
  "steps[].workflow.compareSource": [
    "stdout",
    "stderr",
    "exitCode"
  ],
  "steps[].workflow.conditions.*.compareSource": [
    "stdout",
    "stderr",
    "exitCode"
  ],
  "steps[].workflow.conditions.*.maxRetries": [
    -1
  ],
  "steps[].workflow.conditions.*.onFail": [
    "continue",
    "retry",
    "skipPrompt",
    "stopWorkflow"
  ],
  "steps[].workflow.conditions.*.onPass": [
    "continue",
    "retry",
    "skipPrompt",
    "stopWorkflow"
  ],
  "steps[].workflow.conditions.*.operator": [
    "eq",
    "ne",
    "contains",
    "notContains",
    "gte",
    "gt",
    "lte",
    "lt",
    "matches",
    "isEmpty",
    "isNotEmpty"
  ],
  "steps[].workflow.conditions.*.usedAs": [
    "endCondition",
    "preCondition",
    "any"
  ],
  "steps[].workflow.endCondition.compareSource": [
    "stdout",
    "stderr",
    "exitCode"
  ],
  "steps[].workflow.endCondition.maxRetries": [
    -1
  ],
  "steps[].workflow.endCondition.onFail": [
    "continue",
    "retry",
    "stopWorkflow"
  ],
  "steps[].workflow.endCondition.onPass": [
    "continue",
    "retry",
    "stopWorkflow"
  ],
  "steps[].workflow.endCondition.operator": [
    "eq",
    "ne",
    "contains",
    "notContains",
    "gte",
    "gt",
    "lte",
    "lt",
    "matches",
    "isEmpty",
    "isNotEmpty"
  ],
  "steps[].workflow.errorBehavior.onError": [
    "stopWorkflow",
    "retry",
    "retryPhase",
    "continue"
  ],
  "steps[].workflow.executionMode": [
    "interactive",
    "headless"
  ],
  "steps[].workflow.harness": [
    "copilot-cli",
    "claude-cli",
    "codex-cli",
    "opencode-cli",
    "qwen-cli",
    "antigravity-cli"
  ],
  "steps[].workflow.hooks[].event": [
    "stop",
    "sessionStart",
    "preToolUse",
    "postToolUse",
    "userPromptSubmit",
    "permissionRequest",
    "notification",
    "error"
  ],
  "steps[].workflow.maxSteps": [
    -1
  ],
  "steps[].workflow.mcpServers[].id": [
    "ctrlyoke"
  ],
  "steps[].workflow.mcpServers[].transport": [
    "streamable-http",
    "sse"
  ],
  "steps[].workflow.onFail": [
    "continue",
    "stopWorkflow"
  ],
  "steps[].workflow.onPass": [
    "continue",
    "stopWorkflow"
  ],
  "steps[].workflow.operator": [
    "eq",
    "ne",
    "contains",
    "notContains",
    "gte",
    "gt",
    "lte",
    "lt",
    "matches",
    "isEmpty",
    "isNotEmpty"
  ],
  "steps[].workflow.preCondition.compareSource": [
    "stdout",
    "stderr",
    "exitCode"
  ],
  "steps[].workflow.preCondition.maxRetries": [
    -1
  ],
  "steps[].workflow.preCondition.onFail": [
    "continue",
    "skipPrompt",
    "stopWorkflow"
  ],
  "steps[].workflow.preCondition.onPass": [
    "continue",
    "skipPrompt",
    "stopWorkflow"
  ],
  "steps[].workflow.preCondition.operator": [
    "eq",
    "ne",
    "contains",
    "notContains",
    "gte",
    "gt",
    "lte",
    "lt",
    "matches",
    "isEmpty",
    "isNotEmpty"
  ],
  "steps[].workflow.priorContext": [
    "all",
    "previous",
    "none",
    "finalStepAll",
    "finalStepPrevious"
  ],
  "steps[].workflow.priorContext.parent": [
    "all",
    "previous",
    "none",
    "finalStepAll",
    "finalStepPrevious"
  ],
  "steps[].workflow.priorContextDetail": [
    "full",
    "summary"
  ],
  "steps[].workflow.sandboxMode": [
    "workspace-write",
    "read-only"
  ],
  "steps[].workflow.toolPermissions.headlessApprovals": [
    "deny",
    "ask"
  ],
  "steps[].workflow.toolPermissions.mode": [
    "dangerouslyAllowAll",
    "allowAll",
    "auto",
    "custom",
    "none"
  ],
  "steps[].workflow.type": [
    "prompt",
    "script",
    "workflow"
  ],
  "steps[].workflow.usageGuard.fallbackHarnesses[]": [
    "copilot-cli",
    "claude-cli",
    "codex-cli",
    "opencode-cli",
    "qwen-cli",
    "antigravity-cli"
  ],
  "steps[].workflow.worktree": [
    false,
    true
  ],
  "steps[].workflow.worktree.mode": [
    "managed",
    "named"
  ],
  "steps[].workflow.worktreePresets.*.mode": [
    "managed"
  ],
  "storage.runHistoryLocation": [
    "user",
    "workspace"
  ],
  "terminal.cursorStyle": [
    "block",
    "underline",
    "bar"
  ],
  "terminal.mobileControlBar": [
    "auto",
    "always",
    "never"
  ],
  "toolPermissions.headlessApprovals": [
    "deny",
    "ask"
  ],
  "toolPermissions.mode": [
    "dangerouslyAllowAll",
    "allowAll",
    "auto",
    "custom",
    "none"
  ],
  "type": [
    "prompt",
    "script",
    "workflow"
  ],
  "ui.accessibility.outputAnnouncements": [
    "none",
    "completions",
    "streaming"
  ],
  "ui.confirmRerunOperations": [
    "always",
    "exceptFavorites",
    "never"
  ],
  "ui.editorFontSize": [
    "vscode"
  ],
  "ui.outputVirtualizationRowThreshold": [
    -1
  ],
  "ui.stepColorMode": [
    "none",
    "harness",
    "unique"
  ],
  "usageGuard.fallbackHarnesses[]": [
    "copilot-cli",
    "claude-cli",
    "codex-cli",
    "opencode-cli",
    "qwen-cli",
    "antigravity-cli"
  ],
  "usageTracking.percentDirection": [
    "used",
    "remaining"
  ],
  "workflow._runtime.agent": [
    ""
  ],
  "workflow._runtime.endCondition.compareSource": [
    "stdout",
    "stderr",
    "exitCode"
  ],
  "workflow._runtime.endCondition.maxRetries": [
    -1
  ],
  "workflow._runtime.endCondition.onFail": [
    "continue",
    "retry",
    "stopWorkflow"
  ],
  "workflow._runtime.endCondition.onPass": [
    "continue",
    "retry",
    "stopWorkflow"
  ],
  "workflow._runtime.endCondition.operator": [
    "eq",
    "ne",
    "contains",
    "notContains",
    "gte",
    "gt",
    "lte",
    "lt",
    "matches",
    "isEmpty",
    "isNotEmpty"
  ],
  "workflow._runtime.errorBehavior.onError": [
    "stopWorkflow",
    "retry",
    "retryPhase",
    "continue"
  ],
  "workflow._runtime.executionMode": [
    "interactive",
    "headless"
  ],
  "workflow._runtime.failureKind": [
    "userCancelled",
    "processExit",
    "harnessError",
    "harnessNotInstalled",
    "timeout",
    "unknown"
  ],
  "workflow._runtime.harness": [
    "copilot-cli",
    "claude-cli",
    "codex-cli",
    "opencode-cli",
    "qwen-cli",
    "antigravity-cli"
  ],
  "workflow._runtime.hooks[].event": [
    "stop",
    "sessionStart",
    "preToolUse",
    "postToolUse",
    "userPromptSubmit",
    "permissionRequest",
    "notification",
    "error"
  ],
  "workflow._runtime.mcpServers[].id": [
    "ctrlyoke"
  ],
  "workflow._runtime.mcpServers[].transport": [
    "streamable-http",
    "sse"
  ],
  "workflow._runtime.preCondition.compareSource": [
    "stdout",
    "stderr",
    "exitCode"
  ],
  "workflow._runtime.preCondition.maxRetries": [
    -1
  ],
  "workflow._runtime.preCondition.onFail": [
    "continue",
    "skipPrompt",
    "stopWorkflow"
  ],
  "workflow._runtime.preCondition.onPass": [
    "continue",
    "skipPrompt",
    "stopWorkflow"
  ],
  "workflow._runtime.preCondition.operator": [
    "eq",
    "ne",
    "contains",
    "notContains",
    "gte",
    "gt",
    "lte",
    "lt",
    "matches",
    "isEmpty",
    "isNotEmpty"
  ],
  "workflow._runtime.priorContext": [
    "all",
    "previous",
    "none",
    "finalStepAll",
    "finalStepPrevious"
  ],
  "workflow._runtime.priorContext.parent": [
    "all",
    "previous",
    "none",
    "finalStepAll",
    "finalStepPrevious"
  ],
  "workflow._runtime.priorContextDetail": [
    "full",
    "summary"
  ],
  "workflow._runtime.sandboxMode": [
    "workspace-write",
    "read-only"
  ],
  "workflow._runtime.terminalStatus": [
    "completed",
    "cancelled",
    "failed",
    "skipped",
    "noTurnStarted"
  ],
  "workflow._runtime.toolPermissions.headlessApprovals": [
    "deny",
    "ask"
  ],
  "workflow._runtime.toolPermissions.mode": [
    "dangerouslyAllowAll",
    "allowAll",
    "auto",
    "custom",
    "none"
  ],
  "workflow.agent": [
    ""
  ],
  "workflow.compareSource": [
    "stdout",
    "stderr",
    "exitCode"
  ],
  "workflow.conditions.*.compareSource": [
    "stdout",
    "stderr",
    "exitCode"
  ],
  "workflow.conditions.*.maxRetries": [
    -1
  ],
  "workflow.conditions.*.onFail": [
    "continue",
    "retry",
    "skipPrompt",
    "stopWorkflow"
  ],
  "workflow.conditions.*.onPass": [
    "continue",
    "retry",
    "skipPrompt",
    "stopWorkflow"
  ],
  "workflow.conditions.*.operator": [
    "eq",
    "ne",
    "contains",
    "notContains",
    "gte",
    "gt",
    "lte",
    "lt",
    "matches",
    "isEmpty",
    "isNotEmpty"
  ],
  "workflow.conditions.*.usedAs": [
    "endCondition",
    "preCondition",
    "any"
  ],
  "workflow.endCondition.compareSource": [
    "stdout",
    "stderr",
    "exitCode"
  ],
  "workflow.endCondition.maxRetries": [
    -1
  ],
  "workflow.endCondition.onFail": [
    "continue",
    "retry",
    "stopWorkflow"
  ],
  "workflow.endCondition.onPass": [
    "continue",
    "retry",
    "stopWorkflow"
  ],
  "workflow.endCondition.operator": [
    "eq",
    "ne",
    "contains",
    "notContains",
    "gte",
    "gt",
    "lte",
    "lt",
    "matches",
    "isEmpty",
    "isNotEmpty"
  ],
  "workflow.errorBehavior.onError": [
    "stopWorkflow",
    "retry",
    "retryPhase",
    "continue"
  ],
  "workflow.executionMode": [
    "interactive",
    "headless"
  ],
  "workflow.finalStep._runtime.agent": [
    ""
  ],
  "workflow.finalStep._runtime.endCondition.compareSource": [
    "stdout",
    "stderr",
    "exitCode"
  ],
  "workflow.finalStep._runtime.endCondition.maxRetries": [
    -1
  ],
  "workflow.finalStep._runtime.endCondition.onFail": [
    "continue",
    "retry",
    "stopWorkflow"
  ],
  "workflow.finalStep._runtime.endCondition.onPass": [
    "continue",
    "retry",
    "stopWorkflow"
  ],
  "workflow.finalStep._runtime.endCondition.operator": [
    "eq",
    "ne",
    "contains",
    "notContains",
    "gte",
    "gt",
    "lte",
    "lt",
    "matches",
    "isEmpty",
    "isNotEmpty"
  ],
  "workflow.finalStep._runtime.errorBehavior.onError": [
    "stopWorkflow",
    "retry",
    "retryPhase",
    "continue"
  ],
  "workflow.finalStep._runtime.executionMode": [
    "interactive",
    "headless"
  ],
  "workflow.finalStep._runtime.failureKind": [
    "userCancelled",
    "processExit",
    "harnessError",
    "harnessNotInstalled",
    "timeout",
    "unknown"
  ],
  "workflow.finalStep._runtime.harness": [
    "copilot-cli",
    "claude-cli",
    "codex-cli",
    "opencode-cli",
    "qwen-cli",
    "antigravity-cli"
  ],
  "workflow.finalStep._runtime.hooks[].event": [
    "stop",
    "sessionStart",
    "preToolUse",
    "postToolUse",
    "userPromptSubmit",
    "permissionRequest",
    "notification",
    "error"
  ],
  "workflow.finalStep._runtime.mcpServers[].id": [
    "ctrlyoke"
  ],
  "workflow.finalStep._runtime.mcpServers[].transport": [
    "streamable-http",
    "sse"
  ],
  "workflow.finalStep._runtime.preCondition.compareSource": [
    "stdout",
    "stderr",
    "exitCode"
  ],
  "workflow.finalStep._runtime.preCondition.maxRetries": [
    -1
  ],
  "workflow.finalStep._runtime.preCondition.onFail": [
    "continue",
    "skipPrompt",
    "stopWorkflow"
  ],
  "workflow.finalStep._runtime.preCondition.onPass": [
    "continue",
    "skipPrompt",
    "stopWorkflow"
  ],
  "workflow.finalStep._runtime.preCondition.operator": [
    "eq",
    "ne",
    "contains",
    "notContains",
    "gte",
    "gt",
    "lte",
    "lt",
    "matches",
    "isEmpty",
    "isNotEmpty"
  ],
  "workflow.finalStep._runtime.priorContext": [
    "all",
    "previous",
    "none",
    "finalStepAll",
    "finalStepPrevious"
  ],
  "workflow.finalStep._runtime.priorContext.parent": [
    "all",
    "previous",
    "none",
    "finalStepAll",
    "finalStepPrevious"
  ],
  "workflow.finalStep._runtime.priorContextDetail": [
    "full",
    "summary"
  ],
  "workflow.finalStep._runtime.sandboxMode": [
    "workspace-write",
    "read-only"
  ],
  "workflow.finalStep._runtime.terminalStatus": [
    "completed",
    "cancelled",
    "failed",
    "skipped",
    "noTurnStarted"
  ],
  "workflow.finalStep._runtime.toolPermissions.headlessApprovals": [
    "deny",
    "ask"
  ],
  "workflow.finalStep._runtime.toolPermissions.mode": [
    "dangerouslyAllowAll",
    "allowAll",
    "auto",
    "custom",
    "none"
  ],
  "workflow.finalStep.agent": [
    ""
  ],
  "workflow.finalStep.compareSource": [
    "stdout",
    "stderr",
    "exitCode"
  ],
  "workflow.finalStep.endCondition.compareSource": [
    "stdout",
    "stderr",
    "exitCode"
  ],
  "workflow.finalStep.endCondition.maxRetries": [
    -1
  ],
  "workflow.finalStep.endCondition.onFail": [
    "continue",
    "retry",
    "stopWorkflow"
  ],
  "workflow.finalStep.endCondition.onPass": [
    "continue",
    "retry",
    "stopWorkflow"
  ],
  "workflow.finalStep.endCondition.operator": [
    "eq",
    "ne",
    "contains",
    "notContains",
    "gte",
    "gt",
    "lte",
    "lt",
    "matches",
    "isEmpty",
    "isNotEmpty"
  ],
  "workflow.finalStep.errorBehavior.onError": [
    "stopWorkflow",
    "retry",
    "retryPhase",
    "continue"
  ],
  "workflow.finalStep.executionMode": [
    "interactive",
    "headless"
  ],
  "workflow.finalStep.harness": [
    "copilot-cli",
    "claude-cli",
    "codex-cli",
    "opencode-cli",
    "qwen-cli",
    "antigravity-cli"
  ],
  "workflow.finalStep.hooks[].event": [
    "stop",
    "sessionStart",
    "preToolUse",
    "postToolUse",
    "userPromptSubmit",
    "permissionRequest",
    "notification",
    "error"
  ],
  "workflow.finalStep.mcpServers[].id": [
    "ctrlyoke"
  ],
  "workflow.finalStep.mcpServers[].transport": [
    "streamable-http",
    "sse"
  ],
  "workflow.finalStep.onFail": [
    "continue",
    "stopWorkflow"
  ],
  "workflow.finalStep.onPass": [
    "continue",
    "stopWorkflow"
  ],
  "workflow.finalStep.operator": [
    "eq",
    "ne",
    "contains",
    "notContains",
    "gte",
    "gt",
    "lte",
    "lt",
    "matches",
    "isEmpty",
    "isNotEmpty"
  ],
  "workflow.finalStep.preCondition.compareSource": [
    "stdout",
    "stderr",
    "exitCode"
  ],
  "workflow.finalStep.preCondition.maxRetries": [
    -1
  ],
  "workflow.finalStep.preCondition.onFail": [
    "continue",
    "skipPrompt",
    "stopWorkflow"
  ],
  "workflow.finalStep.preCondition.onPass": [
    "continue",
    "skipPrompt",
    "stopWorkflow"
  ],
  "workflow.finalStep.preCondition.operator": [
    "eq",
    "ne",
    "contains",
    "notContains",
    "gte",
    "gt",
    "lte",
    "lt",
    "matches",
    "isEmpty",
    "isNotEmpty"
  ],
  "workflow.finalStep.priorContext": [
    "all",
    "previous",
    "none",
    "finalStepAll",
    "finalStepPrevious"
  ],
  "workflow.finalStep.priorContext.parent": [
    "all",
    "previous",
    "none",
    "finalStepAll",
    "finalStepPrevious"
  ],
  "workflow.finalStep.priorContextDetail": [
    "full",
    "summary"
  ],
  "workflow.finalStep.sandboxMode": [
    "workspace-write",
    "read-only"
  ],
  "workflow.finalStep.toolPermissions.headlessApprovals": [
    "deny",
    "ask"
  ],
  "workflow.finalStep.toolPermissions.mode": [
    "dangerouslyAllowAll",
    "allowAll",
    "auto",
    "custom",
    "none"
  ],
  "workflow.finalStep.type": [
    "prompt",
    "script",
    "workflow"
  ],
  "workflow.harness": [
    "copilot-cli",
    "claude-cli",
    "codex-cli",
    "opencode-cli",
    "qwen-cli",
    "antigravity-cli"
  ],
  "workflow.hooks[].event": [
    "stop",
    "sessionStart",
    "preToolUse",
    "postToolUse",
    "userPromptSubmit",
    "permissionRequest",
    "notification",
    "error"
  ],
  "workflow.maxSteps": [
    -1
  ],
  "workflow.mcpServers[].id": [
    "ctrlyoke"
  ],
  "workflow.mcpServers[].transport": [
    "streamable-http",
    "sse"
  ],
  "workflow.onFail": [
    "continue",
    "stopWorkflow"
  ],
  "workflow.onPass": [
    "continue",
    "stopWorkflow"
  ],
  "workflow.operator": [
    "eq",
    "ne",
    "contains",
    "notContains",
    "gte",
    "gt",
    "lte",
    "lt",
    "matches",
    "isEmpty",
    "isNotEmpty"
  ],
  "workflow.preCondition.compareSource": [
    "stdout",
    "stderr",
    "exitCode"
  ],
  "workflow.preCondition.maxRetries": [
    -1
  ],
  "workflow.preCondition.onFail": [
    "continue",
    "skipPrompt",
    "stopWorkflow"
  ],
  "workflow.preCondition.onPass": [
    "continue",
    "skipPrompt",
    "stopWorkflow"
  ],
  "workflow.preCondition.operator": [
    "eq",
    "ne",
    "contains",
    "notContains",
    "gte",
    "gt",
    "lte",
    "lt",
    "matches",
    "isEmpty",
    "isNotEmpty"
  ],
  "workflow.priorContext": [
    "all",
    "previous",
    "none",
    "finalStepAll",
    "finalStepPrevious"
  ],
  "workflow.priorContext.parent": [
    "all",
    "previous",
    "none",
    "finalStepAll",
    "finalStepPrevious"
  ],
  "workflow.priorContextDetail": [
    "full",
    "summary"
  ],
  "workflow.sandboxMode": [
    "workspace-write",
    "read-only"
  ],
  "workflow.steps[]._runtime.agent": [
    ""
  ],
  "workflow.steps[]._runtime.endCondition.compareSource": [
    "stdout",
    "stderr",
    "exitCode"
  ],
  "workflow.steps[]._runtime.endCondition.maxRetries": [
    -1
  ],
  "workflow.steps[]._runtime.endCondition.onFail": [
    "continue",
    "retry",
    "stopWorkflow"
  ],
  "workflow.steps[]._runtime.endCondition.onPass": [
    "continue",
    "retry",
    "stopWorkflow"
  ],
  "workflow.steps[]._runtime.endCondition.operator": [
    "eq",
    "ne",
    "contains",
    "notContains",
    "gte",
    "gt",
    "lte",
    "lt",
    "matches",
    "isEmpty",
    "isNotEmpty"
  ],
  "workflow.steps[]._runtime.errorBehavior.onError": [
    "stopWorkflow",
    "retry",
    "retryPhase",
    "continue"
  ],
  "workflow.steps[]._runtime.executionMode": [
    "interactive",
    "headless"
  ],
  "workflow.steps[]._runtime.failureKind": [
    "userCancelled",
    "processExit",
    "harnessError",
    "harnessNotInstalled",
    "timeout",
    "unknown"
  ],
  "workflow.steps[]._runtime.harness": [
    "copilot-cli",
    "claude-cli",
    "codex-cli",
    "opencode-cli",
    "qwen-cli",
    "antigravity-cli"
  ],
  "workflow.steps[]._runtime.hooks[].event": [
    "stop",
    "sessionStart",
    "preToolUse",
    "postToolUse",
    "userPromptSubmit",
    "permissionRequest",
    "notification",
    "error"
  ],
  "workflow.steps[]._runtime.mcpServers[].id": [
    "ctrlyoke"
  ],
  "workflow.steps[]._runtime.mcpServers[].transport": [
    "streamable-http",
    "sse"
  ],
  "workflow.steps[]._runtime.preCondition.compareSource": [
    "stdout",
    "stderr",
    "exitCode"
  ],
  "workflow.steps[]._runtime.preCondition.maxRetries": [
    -1
  ],
  "workflow.steps[]._runtime.preCondition.onFail": [
    "continue",
    "skipPrompt",
    "stopWorkflow"
  ],
  "workflow.steps[]._runtime.preCondition.onPass": [
    "continue",
    "skipPrompt",
    "stopWorkflow"
  ],
  "workflow.steps[]._runtime.preCondition.operator": [
    "eq",
    "ne",
    "contains",
    "notContains",
    "gte",
    "gt",
    "lte",
    "lt",
    "matches",
    "isEmpty",
    "isNotEmpty"
  ],
  "workflow.steps[]._runtime.priorContext": [
    "all",
    "previous",
    "none",
    "finalStepAll",
    "finalStepPrevious"
  ],
  "workflow.steps[]._runtime.priorContext.parent": [
    "all",
    "previous",
    "none",
    "finalStepAll",
    "finalStepPrevious"
  ],
  "workflow.steps[]._runtime.priorContextDetail": [
    "full",
    "summary"
  ],
  "workflow.steps[]._runtime.sandboxMode": [
    "workspace-write",
    "read-only"
  ],
  "workflow.steps[]._runtime.terminalStatus": [
    "completed",
    "cancelled",
    "failed",
    "skipped",
    "noTurnStarted"
  ],
  "workflow.steps[]._runtime.toolPermissions.headlessApprovals": [
    "deny",
    "ask"
  ],
  "workflow.steps[]._runtime.toolPermissions.mode": [
    "dangerouslyAllowAll",
    "allowAll",
    "auto",
    "custom",
    "none"
  ],
  "workflow.steps[].agent": [
    ""
  ],
  "workflow.steps[].compareSource": [
    "stdout",
    "stderr",
    "exitCode"
  ],
  "workflow.steps[].endCondition.compareSource": [
    "stdout",
    "stderr",
    "exitCode"
  ],
  "workflow.steps[].endCondition.maxRetries": [
    -1
  ],
  "workflow.steps[].endCondition.onFail": [
    "continue",
    "retry",
    "stopWorkflow"
  ],
  "workflow.steps[].endCondition.onPass": [
    "continue",
    "retry",
    "stopWorkflow"
  ],
  "workflow.steps[].endCondition.operator": [
    "eq",
    "ne",
    "contains",
    "notContains",
    "gte",
    "gt",
    "lte",
    "lt",
    "matches",
    "isEmpty",
    "isNotEmpty"
  ],
  "workflow.steps[].errorBehavior.onError": [
    "stopWorkflow",
    "retry",
    "retryPhase",
    "continue"
  ],
  "workflow.steps[].executionMode": [
    "interactive",
    "headless"
  ],
  "workflow.steps[].harness": [
    "copilot-cli",
    "claude-cli",
    "codex-cli",
    "opencode-cli",
    "qwen-cli",
    "antigravity-cli"
  ],
  "workflow.steps[].hooks[].event": [
    "stop",
    "sessionStart",
    "preToolUse",
    "postToolUse",
    "userPromptSubmit",
    "permissionRequest",
    "notification",
    "error"
  ],
  "workflow.steps[].mcpServers[].id": [
    "ctrlyoke"
  ],
  "workflow.steps[].mcpServers[].transport": [
    "streamable-http",
    "sse"
  ],
  "workflow.steps[].onFail": [
    "continue",
    "stopWorkflow"
  ],
  "workflow.steps[].onPass": [
    "continue",
    "stopWorkflow"
  ],
  "workflow.steps[].operator": [
    "eq",
    "ne",
    "contains",
    "notContains",
    "gte",
    "gt",
    "lte",
    "lt",
    "matches",
    "isEmpty",
    "isNotEmpty"
  ],
  "workflow.steps[].parallel[]._runtime.agent": [
    ""
  ],
  "workflow.steps[].parallel[]._runtime.endCondition.compareSource": [
    "stdout",
    "stderr",
    "exitCode"
  ],
  "workflow.steps[].parallel[]._runtime.endCondition.maxRetries": [
    -1
  ],
  "workflow.steps[].parallel[]._runtime.endCondition.onFail": [
    "continue",
    "retry",
    "stopWorkflow"
  ],
  "workflow.steps[].parallel[]._runtime.endCondition.onPass": [
    "continue",
    "retry",
    "stopWorkflow"
  ],
  "workflow.steps[].parallel[]._runtime.endCondition.operator": [
    "eq",
    "ne",
    "contains",
    "notContains",
    "gte",
    "gt",
    "lte",
    "lt",
    "matches",
    "isEmpty",
    "isNotEmpty"
  ],
  "workflow.steps[].parallel[]._runtime.errorBehavior.onError": [
    "stopWorkflow",
    "retry",
    "retryPhase",
    "continue"
  ],
  "workflow.steps[].parallel[]._runtime.executionMode": [
    "interactive",
    "headless"
  ],
  "workflow.steps[].parallel[]._runtime.failureKind": [
    "userCancelled",
    "processExit",
    "harnessError",
    "harnessNotInstalled",
    "timeout",
    "unknown"
  ],
  "workflow.steps[].parallel[]._runtime.harness": [
    "copilot-cli",
    "claude-cli",
    "codex-cli",
    "opencode-cli",
    "qwen-cli",
    "antigravity-cli"
  ],
  "workflow.steps[].parallel[]._runtime.hooks[].event": [
    "stop",
    "sessionStart",
    "preToolUse",
    "postToolUse",
    "userPromptSubmit",
    "permissionRequest",
    "notification",
    "error"
  ],
  "workflow.steps[].parallel[]._runtime.mcpServers[].id": [
    "ctrlyoke"
  ],
  "workflow.steps[].parallel[]._runtime.mcpServers[].transport": [
    "streamable-http",
    "sse"
  ],
  "workflow.steps[].parallel[]._runtime.preCondition.compareSource": [
    "stdout",
    "stderr",
    "exitCode"
  ],
  "workflow.steps[].parallel[]._runtime.preCondition.maxRetries": [
    -1
  ],
  "workflow.steps[].parallel[]._runtime.preCondition.onFail": [
    "continue",
    "skipPrompt",
    "stopWorkflow"
  ],
  "workflow.steps[].parallel[]._runtime.preCondition.onPass": [
    "continue",
    "skipPrompt",
    "stopWorkflow"
  ],
  "workflow.steps[].parallel[]._runtime.preCondition.operator": [
    "eq",
    "ne",
    "contains",
    "notContains",
    "gte",
    "gt",
    "lte",
    "lt",
    "matches",
    "isEmpty",
    "isNotEmpty"
  ],
  "workflow.steps[].parallel[]._runtime.priorContext": [
    "all",
    "previous",
    "none",
    "finalStepAll",
    "finalStepPrevious"
  ],
  "workflow.steps[].parallel[]._runtime.priorContext.parent": [
    "all",
    "previous",
    "none",
    "finalStepAll",
    "finalStepPrevious"
  ],
  "workflow.steps[].parallel[]._runtime.priorContextDetail": [
    "full",
    "summary"
  ],
  "workflow.steps[].parallel[]._runtime.sandboxMode": [
    "workspace-write",
    "read-only"
  ],
  "workflow.steps[].parallel[]._runtime.terminalStatus": [
    "completed",
    "cancelled",
    "failed",
    "skipped",
    "noTurnStarted"
  ],
  "workflow.steps[].parallel[]._runtime.toolPermissions.headlessApprovals": [
    "deny",
    "ask"
  ],
  "workflow.steps[].parallel[]._runtime.toolPermissions.mode": [
    "dangerouslyAllowAll",
    "allowAll",
    "auto",
    "custom",
    "none"
  ],
  "workflow.steps[].parallel[].agent": [
    ""
  ],
  "workflow.steps[].parallel[].compareSource": [
    "stdout",
    "stderr",
    "exitCode"
  ],
  "workflow.steps[].parallel[].endCondition.compareSource": [
    "stdout",
    "stderr",
    "exitCode"
  ],
  "workflow.steps[].parallel[].endCondition.maxRetries": [
    -1
  ],
  "workflow.steps[].parallel[].endCondition.onFail": [
    "continue",
    "retry",
    "stopWorkflow"
  ],
  "workflow.steps[].parallel[].endCondition.onPass": [
    "continue",
    "retry",
    "stopWorkflow"
  ],
  "workflow.steps[].parallel[].endCondition.operator": [
    "eq",
    "ne",
    "contains",
    "notContains",
    "gte",
    "gt",
    "lte",
    "lt",
    "matches",
    "isEmpty",
    "isNotEmpty"
  ],
  "workflow.steps[].parallel[].errorBehavior.onError": [
    "stopWorkflow",
    "retry",
    "retryPhase",
    "continue"
  ],
  "workflow.steps[].parallel[].executionMode": [
    "interactive",
    "headless"
  ],
  "workflow.steps[].parallel[].harness": [
    "copilot-cli",
    "claude-cli",
    "codex-cli",
    "opencode-cli",
    "qwen-cli",
    "antigravity-cli"
  ],
  "workflow.steps[].parallel[].hooks[].event": [
    "stop",
    "sessionStart",
    "preToolUse",
    "postToolUse",
    "userPromptSubmit",
    "permissionRequest",
    "notification",
    "error"
  ],
  "workflow.steps[].parallel[].mcpServers[].id": [
    "ctrlyoke"
  ],
  "workflow.steps[].parallel[].mcpServers[].transport": [
    "streamable-http",
    "sse"
  ],
  "workflow.steps[].parallel[].onFail": [
    "continue",
    "stopWorkflow"
  ],
  "workflow.steps[].parallel[].onPass": [
    "continue",
    "stopWorkflow"
  ],
  "workflow.steps[].parallel[].operator": [
    "eq",
    "ne",
    "contains",
    "notContains",
    "gte",
    "gt",
    "lte",
    "lt",
    "matches",
    "isEmpty",
    "isNotEmpty"
  ],
  "workflow.steps[].parallel[].preCondition.compareSource": [
    "stdout",
    "stderr",
    "exitCode"
  ],
  "workflow.steps[].parallel[].preCondition.maxRetries": [
    -1
  ],
  "workflow.steps[].parallel[].preCondition.onFail": [
    "continue",
    "skipPrompt",
    "stopWorkflow"
  ],
  "workflow.steps[].parallel[].preCondition.onPass": [
    "continue",
    "skipPrompt",
    "stopWorkflow"
  ],
  "workflow.steps[].parallel[].preCondition.operator": [
    "eq",
    "ne",
    "contains",
    "notContains",
    "gte",
    "gt",
    "lte",
    "lt",
    "matches",
    "isEmpty",
    "isNotEmpty"
  ],
  "workflow.steps[].parallel[].priorContext": [
    "all",
    "previous",
    "none",
    "finalStepAll",
    "finalStepPrevious"
  ],
  "workflow.steps[].parallel[].priorContext.parent": [
    "all",
    "previous",
    "none",
    "finalStepAll",
    "finalStepPrevious"
  ],
  "workflow.steps[].parallel[].priorContextDetail": [
    "full",
    "summary"
  ],
  "workflow.steps[].parallel[].sandboxMode": [
    "workspace-write",
    "read-only"
  ],
  "workflow.steps[].parallel[].toolPermissions.headlessApprovals": [
    "deny",
    "ask"
  ],
  "workflow.steps[].parallel[].toolPermissions.mode": [
    "dangerouslyAllowAll",
    "allowAll",
    "auto",
    "custom",
    "none"
  ],
  "workflow.steps[].parallel[].type": [
    "prompt",
    "script",
    "workflow"
  ],
  "workflow.steps[].preCondition.compareSource": [
    "stdout",
    "stderr",
    "exitCode"
  ],
  "workflow.steps[].preCondition.maxRetries": [
    -1
  ],
  "workflow.steps[].preCondition.onFail": [
    "continue",
    "skipPrompt",
    "stopWorkflow"
  ],
  "workflow.steps[].preCondition.onPass": [
    "continue",
    "skipPrompt",
    "stopWorkflow"
  ],
  "workflow.steps[].preCondition.operator": [
    "eq",
    "ne",
    "contains",
    "notContains",
    "gte",
    "gt",
    "lte",
    "lt",
    "matches",
    "isEmpty",
    "isNotEmpty"
  ],
  "workflow.steps[].priorContext": [
    "all",
    "previous",
    "none",
    "finalStepAll",
    "finalStepPrevious"
  ],
  "workflow.steps[].priorContext.parent": [
    "all",
    "previous",
    "none",
    "finalStepAll",
    "finalStepPrevious"
  ],
  "workflow.steps[].priorContextDetail": [
    "full",
    "summary"
  ],
  "workflow.steps[].sandboxMode": [
    "workspace-write",
    "read-only"
  ],
  "workflow.steps[].toolPermissions.headlessApprovals": [
    "deny",
    "ask"
  ],
  "workflow.steps[].toolPermissions.mode": [
    "dangerouslyAllowAll",
    "allowAll",
    "auto",
    "custom",
    "none"
  ],
  "workflow.steps[].type": [
    "prompt",
    "script",
    "workflow"
  ],
  "workflow.toolPermissions.headlessApprovals": [
    "deny",
    "ask"
  ],
  "workflow.toolPermissions.mode": [
    "dangerouslyAllowAll",
    "allowAll",
    "auto",
    "custom",
    "none"
  ],
  "workflow.type": [
    "prompt",
    "script"
  ],
  "workflow.usageGuard.fallbackHarnesses[]": [
    "copilot-cli",
    "claude-cli",
    "codex-cli",
    "opencode-cli",
    "qwen-cli",
    "antigravity-cli"
  ],
  "workflow.worktree": [
    false,
    true
  ],
  "workflow.worktree.mode": [
    "managed",
    "named"
  ],
  "workflow.worktreePresets.*.mode": [
    "managed"
  ],
  "worktree": [
    false,
    true
  ],
  "worktree.mode": [
    "managed",
    "named"
  ],
  "worktreePresets.*.mode": [
    "managed"
  ]
};

/** Descriptions of oneOf/anyOf branches, keyed by property path, then by the literal that selects the branch. */
export const SCHEMA_VARIANT_DESCRIPTIONS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  "_runtime.agent": {
    "": "Empty string means no agent — the form the dashboard's \"None\" selection serializes to. Distinct from null, which explicitly disables an inherited agent."
  },
  "_runtime.endCondition.maxRetries": {
    "-1": "Unlimited."
  },
  "_runtime.mcpServers[]": {
    "ctrlyoke": "Configure the built-in ctrlyoke server. Omit deniedTools to enable all tools, or list bare tool names to disable selected tools."
  },
  "_runtime.preCondition.maxRetries": {
    "-1": "Unlimited."
  },
  "agent": {
    "": "Empty string means no agent — the form the dashboard's \"None\" selection serializes to. Distinct from null, which explicitly disables an inherited agent."
  },
  "conditions.*.maxRetries": {
    "-1": "Unlimited."
  },
  "defaults.agent": {
    "": "Empty string means no agent — the form the dashboard's \"None\" selection serializes to. Distinct from null, which explicitly disables an inherited agent."
  },
  "defaults.endCondition.maxRetries": {
    "-1": "Unlimited."
  },
  "defaults.mcpServers[]": {
    "ctrlyoke": "Configure the built-in ctrlyoke server. Omit deniedTools to enable all tools, or list bare tool names to disable selected tools."
  },
  "defaults.worktree": {
    "false": "No worktree: the workflow runs directly in the ordinary workspace checkout, sharing it with your own edits.",
    "true": "Managed-worktree shorthand.",
    "managed": "Managed creates a throw-away worktree and branch per run and removes the directory when the workflow completes, leaving the branch for review; pick it for isolated runs you will not follow up on.",
    "named": "Named targets a persistent worktree you own, which ctrlyoke never commits, merges, or removes; pick it for conversational workflows you will append to."
  },
  "endCondition.maxRetries": {
    "-1": "Unlimited."
  },
  "execution.maxPromptTimeoutSec": {
    "-1": "Unlimited."
  },
  "finalStep": {
    "script": "A workflow step that runs a shell script/command with no AI interaction.",
    "workflow": "Runs another ctrlyoke workflow, a file or an inline definition, to completion as its own child run, with its own lineage and run history. A file child keeps its own harness, vars, and finalStep; an inline child inherits the parent's workflow-level settings and variables. If the child has no worktree key, it runs in the parent's execution root; otherwise its worktree setting is honoured. The parent step waits until the child run ends. A stopped child always stops the parent; onFail controls failed children."
  },
  "finalStep._runtime.agent": {
    "": "Empty string means no agent — the form the dashboard's \"None\" selection serializes to. Distinct from null, which explicitly disables an inherited agent."
  },
  "finalStep._runtime.endCondition.maxRetries": {
    "-1": "Unlimited."
  },
  "finalStep._runtime.mcpServers[]": {
    "ctrlyoke": "Configure the built-in ctrlyoke server. Omit deniedTools to enable all tools, or list bare tool names to disable selected tools."
  },
  "finalStep._runtime.preCondition.maxRetries": {
    "-1": "Unlimited."
  },
  "finalStep.agent": {
    "": "Empty string means no agent — the form the dashboard's \"None\" selection serializes to. Distinct from null, which explicitly disables an inherited agent."
  },
  "finalStep.endCondition.maxRetries": {
    "-1": "Unlimited."
  },
  "finalStep.mcpServers[]": {
    "ctrlyoke": "Configure the built-in ctrlyoke server. Omit deniedTools to enable all tools, or list bare tool names to disable selected tools."
  },
  "finalStep.preCondition.maxRetries": {
    "-1": "Unlimited."
  },
  "finalStep.workflow._runtime.agent": {
    "": "Empty string means no agent — the form the dashboard's \"None\" selection serializes to. Distinct from null, which explicitly disables an inherited agent."
  },
  "finalStep.workflow._runtime.endCondition.maxRetries": {
    "-1": "Unlimited."
  },
  "finalStep.workflow._runtime.mcpServers[]": {
    "ctrlyoke": "Configure the built-in ctrlyoke server. Omit deniedTools to enable all tools, or list bare tool names to disable selected tools."
  },
  "finalStep.workflow._runtime.preCondition.maxRetries": {
    "-1": "Unlimited."
  },
  "finalStep.workflow.agent": {
    "": "Empty string means no agent — the form the dashboard's \"None\" selection serializes to. Distinct from null, which explicitly disables an inherited agent."
  },
  "finalStep.workflow.conditions.*.maxRetries": {
    "-1": "Unlimited."
  },
  "finalStep.workflow.endCondition.maxRetries": {
    "-1": "Unlimited."
  },
  "finalStep.workflow.maxSteps": {
    "-1": "Unlimited."
  },
  "finalStep.workflow.mcpServers[]": {
    "ctrlyoke": "Configure the built-in ctrlyoke server. Omit deniedTools to enable all tools, or list bare tool names to disable selected tools."
  },
  "finalStep.workflow.preCondition.maxRetries": {
    "-1": "Unlimited."
  },
  "finalStep.workflow.worktree": {
    "false": "No worktree: the workflow runs directly in the ordinary workspace checkout, sharing it with your own edits.",
    "true": "Managed-worktree shorthand.",
    "managed": "Managed creates a throw-away worktree and branch per run and removes the directory when the workflow completes, leaving the branch for review; pick it for isolated runs you will not follow up on.",
    "named": "Named targets a persistent worktree you own, which ctrlyoke never commits, merges, or removes; pick it for conversational workflows you will append to."
  },
  "maxSteps": {
    "-1": "Unlimited."
  },
  "mcpServers[]": {
    "ctrlyoke": "Configure the built-in ctrlyoke server. Omit deniedTools to enable all tools, or list bare tool names to disable selected tools."
  },
  "preCondition.maxRetries": {
    "-1": "Unlimited."
  },
  "queue.maxSteps": {
    "-1": "Unlimited."
  },
  "queue.maxWorkflowExecutionTimeSec": {
    "-1": "Unlimited."
  },
  "runs.maxRuns": {
    "-1": "Unlimited."
  },
  "steps[]": {
    "script": "A workflow step that runs a shell script/command with no AI interaction.",
    "workflow": "Runs another ctrlyoke workflow, a file or an inline definition, to completion as its own child run, with its own lineage and run history. A file child keeps its own harness, vars, and finalStep; an inline child inherits the parent's workflow-level settings and variables. If the child has no worktree key, it runs in the parent's execution root; otherwise its worktree setting is honoured. The parent step waits until the child run ends. A stopped child always stops the parent; onFail controls failed children."
  },
  "steps[]._runtime.agent": {
    "": "Empty string means no agent — the form the dashboard's \"None\" selection serializes to. Distinct from null, which explicitly disables an inherited agent."
  },
  "steps[]._runtime.endCondition.maxRetries": {
    "-1": "Unlimited."
  },
  "steps[]._runtime.mcpServers[]": {
    "ctrlyoke": "Configure the built-in ctrlyoke server. Omit deniedTools to enable all tools, or list bare tool names to disable selected tools."
  },
  "steps[]._runtime.preCondition.maxRetries": {
    "-1": "Unlimited."
  },
  "steps[].agent": {
    "": "Empty string means no agent — the form the dashboard's \"None\" selection serializes to. Distinct from null, which explicitly disables an inherited agent."
  },
  "steps[].endCondition.maxRetries": {
    "-1": "Unlimited."
  },
  "steps[].mcpServers[]": {
    "ctrlyoke": "Configure the built-in ctrlyoke server. Omit deniedTools to enable all tools, or list bare tool names to disable selected tools."
  },
  "steps[].parallel[]": {
    "script": "A workflow step that runs a shell script/command with no AI interaction.",
    "workflow": "Runs another ctrlyoke workflow, a file or an inline definition, to completion as its own child run, with its own lineage and run history. A file child keeps its own harness, vars, and finalStep; an inline child inherits the parent's workflow-level settings and variables. If the child has no worktree key, it runs in the parent's execution root; otherwise its worktree setting is honoured. The parent step waits until the child run ends. A stopped child always stops the parent; onFail controls failed children."
  },
  "steps[].parallel[]._runtime.agent": {
    "": "Empty string means no agent — the form the dashboard's \"None\" selection serializes to. Distinct from null, which explicitly disables an inherited agent."
  },
  "steps[].parallel[]._runtime.endCondition.maxRetries": {
    "-1": "Unlimited."
  },
  "steps[].parallel[]._runtime.mcpServers[]": {
    "ctrlyoke": "Configure the built-in ctrlyoke server. Omit deniedTools to enable all tools, or list bare tool names to disable selected tools."
  },
  "steps[].parallel[]._runtime.preCondition.maxRetries": {
    "-1": "Unlimited."
  },
  "steps[].parallel[].agent": {
    "": "Empty string means no agent — the form the dashboard's \"None\" selection serializes to. Distinct from null, which explicitly disables an inherited agent."
  },
  "steps[].parallel[].endCondition.maxRetries": {
    "-1": "Unlimited."
  },
  "steps[].parallel[].mcpServers[]": {
    "ctrlyoke": "Configure the built-in ctrlyoke server. Omit deniedTools to enable all tools, or list bare tool names to disable selected tools."
  },
  "steps[].parallel[].preCondition.maxRetries": {
    "-1": "Unlimited."
  },
  "steps[].parallel[].workflow._runtime.agent": {
    "": "Empty string means no agent — the form the dashboard's \"None\" selection serializes to. Distinct from null, which explicitly disables an inherited agent."
  },
  "steps[].parallel[].workflow._runtime.endCondition.maxRetries": {
    "-1": "Unlimited."
  },
  "steps[].parallel[].workflow._runtime.mcpServers[]": {
    "ctrlyoke": "Configure the built-in ctrlyoke server. Omit deniedTools to enable all tools, or list bare tool names to disable selected tools."
  },
  "steps[].parallel[].workflow._runtime.preCondition.maxRetries": {
    "-1": "Unlimited."
  },
  "steps[].parallel[].workflow.agent": {
    "": "Empty string means no agent — the form the dashboard's \"None\" selection serializes to. Distinct from null, which explicitly disables an inherited agent."
  },
  "steps[].parallel[].workflow.conditions.*.maxRetries": {
    "-1": "Unlimited."
  },
  "steps[].parallel[].workflow.endCondition.maxRetries": {
    "-1": "Unlimited."
  },
  "steps[].parallel[].workflow.maxSteps": {
    "-1": "Unlimited."
  },
  "steps[].parallel[].workflow.mcpServers[]": {
    "ctrlyoke": "Configure the built-in ctrlyoke server. Omit deniedTools to enable all tools, or list bare tool names to disable selected tools."
  },
  "steps[].parallel[].workflow.preCondition.maxRetries": {
    "-1": "Unlimited."
  },
  "steps[].parallel[].workflow.worktree": {
    "false": "No worktree: the workflow runs directly in the ordinary workspace checkout, sharing it with your own edits.",
    "true": "Managed-worktree shorthand.",
    "managed": "Managed creates a throw-away worktree and branch per run and removes the directory when the workflow completes, leaving the branch for review; pick it for isolated runs you will not follow up on.",
    "named": "Named targets a persistent worktree you own, which ctrlyoke never commits, merges, or removes; pick it for conversational workflows you will append to."
  },
  "steps[].preCondition.maxRetries": {
    "-1": "Unlimited."
  },
  "steps[].workflow._runtime.agent": {
    "": "Empty string means no agent — the form the dashboard's \"None\" selection serializes to. Distinct from null, which explicitly disables an inherited agent."
  },
  "steps[].workflow._runtime.endCondition.maxRetries": {
    "-1": "Unlimited."
  },
  "steps[].workflow._runtime.mcpServers[]": {
    "ctrlyoke": "Configure the built-in ctrlyoke server. Omit deniedTools to enable all tools, or list bare tool names to disable selected tools."
  },
  "steps[].workflow._runtime.preCondition.maxRetries": {
    "-1": "Unlimited."
  },
  "steps[].workflow.agent": {
    "": "Empty string means no agent — the form the dashboard's \"None\" selection serializes to. Distinct from null, which explicitly disables an inherited agent."
  },
  "steps[].workflow.conditions.*.maxRetries": {
    "-1": "Unlimited."
  },
  "steps[].workflow.endCondition.maxRetries": {
    "-1": "Unlimited."
  },
  "steps[].workflow.maxSteps": {
    "-1": "Unlimited."
  },
  "steps[].workflow.mcpServers[]": {
    "ctrlyoke": "Configure the built-in ctrlyoke server. Omit deniedTools to enable all tools, or list bare tool names to disable selected tools."
  },
  "steps[].workflow.preCondition.maxRetries": {
    "-1": "Unlimited."
  },
  "steps[].workflow.worktree": {
    "false": "No worktree: the workflow runs directly in the ordinary workspace checkout, sharing it with your own edits.",
    "true": "Managed-worktree shorthand.",
    "managed": "Managed creates a throw-away worktree and branch per run and removes the directory when the workflow completes, leaving the branch for review; pick it for isolated runs you will not follow up on.",
    "named": "Named targets a persistent worktree you own, which ctrlyoke never commits, merges, or removes; pick it for conversational workflows you will append to."
  },
  "ui.outputVirtualizationRowThreshold": {
    "-1": "Unlimited."
  },
  "workflow._runtime.agent": {
    "": "Empty string means no agent — the form the dashboard's \"None\" selection serializes to. Distinct from null, which explicitly disables an inherited agent."
  },
  "workflow._runtime.endCondition.maxRetries": {
    "-1": "Unlimited."
  },
  "workflow._runtime.mcpServers[]": {
    "ctrlyoke": "Configure the built-in ctrlyoke server. Omit deniedTools to enable all tools, or list bare tool names to disable selected tools."
  },
  "workflow._runtime.preCondition.maxRetries": {
    "-1": "Unlimited."
  },
  "workflow.agent": {
    "": "Empty string means no agent — the form the dashboard's \"None\" selection serializes to. Distinct from null, which explicitly disables an inherited agent."
  },
  "workflow.conditions.*.maxRetries": {
    "-1": "Unlimited."
  },
  "workflow.endCondition.maxRetries": {
    "-1": "Unlimited."
  },
  "workflow.finalStep": {
    "script": "A workflow step that runs a shell script/command with no AI interaction.",
    "workflow": "Runs another ctrlyoke workflow, a file or an inline definition, to completion as its own child run, with its own lineage and run history. A file child keeps its own harness, vars, and finalStep; an inline child inherits the parent's workflow-level settings and variables. If the child has no worktree key, it runs in the parent's execution root; otherwise its worktree setting is honoured. The parent step waits until the child run ends. A stopped child always stops the parent; onFail controls failed children."
  },
  "workflow.finalStep._runtime.agent": {
    "": "Empty string means no agent — the form the dashboard's \"None\" selection serializes to. Distinct from null, which explicitly disables an inherited agent."
  },
  "workflow.finalStep._runtime.endCondition.maxRetries": {
    "-1": "Unlimited."
  },
  "workflow.finalStep._runtime.mcpServers[]": {
    "ctrlyoke": "Configure the built-in ctrlyoke server. Omit deniedTools to enable all tools, or list bare tool names to disable selected tools."
  },
  "workflow.finalStep._runtime.preCondition.maxRetries": {
    "-1": "Unlimited."
  },
  "workflow.finalStep.agent": {
    "": "Empty string means no agent — the form the dashboard's \"None\" selection serializes to. Distinct from null, which explicitly disables an inherited agent."
  },
  "workflow.finalStep.endCondition.maxRetries": {
    "-1": "Unlimited."
  },
  "workflow.finalStep.mcpServers[]": {
    "ctrlyoke": "Configure the built-in ctrlyoke server. Omit deniedTools to enable all tools, or list bare tool names to disable selected tools."
  },
  "workflow.finalStep.preCondition.maxRetries": {
    "-1": "Unlimited."
  },
  "workflow.maxSteps": {
    "-1": "Unlimited."
  },
  "workflow.mcpServers[]": {
    "ctrlyoke": "Configure the built-in ctrlyoke server. Omit deniedTools to enable all tools, or list bare tool names to disable selected tools."
  },
  "workflow.preCondition.maxRetries": {
    "-1": "Unlimited."
  },
  "workflow.steps[]": {
    "script": "A workflow step that runs a shell script/command with no AI interaction.",
    "workflow": "Runs another ctrlyoke workflow, a file or an inline definition, to completion as its own child run, with its own lineage and run history. A file child keeps its own harness, vars, and finalStep; an inline child inherits the parent's workflow-level settings and variables. If the child has no worktree key, it runs in the parent's execution root; otherwise its worktree setting is honoured. The parent step waits until the child run ends. A stopped child always stops the parent; onFail controls failed children."
  },
  "workflow.steps[]._runtime.agent": {
    "": "Empty string means no agent — the form the dashboard's \"None\" selection serializes to. Distinct from null, which explicitly disables an inherited agent."
  },
  "workflow.steps[]._runtime.endCondition.maxRetries": {
    "-1": "Unlimited."
  },
  "workflow.steps[]._runtime.mcpServers[]": {
    "ctrlyoke": "Configure the built-in ctrlyoke server. Omit deniedTools to enable all tools, or list bare tool names to disable selected tools."
  },
  "workflow.steps[]._runtime.preCondition.maxRetries": {
    "-1": "Unlimited."
  },
  "workflow.steps[].agent": {
    "": "Empty string means no agent — the form the dashboard's \"None\" selection serializes to. Distinct from null, which explicitly disables an inherited agent."
  },
  "workflow.steps[].endCondition.maxRetries": {
    "-1": "Unlimited."
  },
  "workflow.steps[].mcpServers[]": {
    "ctrlyoke": "Configure the built-in ctrlyoke server. Omit deniedTools to enable all tools, or list bare tool names to disable selected tools."
  },
  "workflow.steps[].parallel[]": {
    "script": "A workflow step that runs a shell script/command with no AI interaction.",
    "workflow": "Runs another ctrlyoke workflow, a file or an inline definition, to completion as its own child run, with its own lineage and run history. A file child keeps its own harness, vars, and finalStep; an inline child inherits the parent's workflow-level settings and variables. If the child has no worktree key, it runs in the parent's execution root; otherwise its worktree setting is honoured. The parent step waits until the child run ends. A stopped child always stops the parent; onFail controls failed children."
  },
  "workflow.steps[].parallel[]._runtime.agent": {
    "": "Empty string means no agent — the form the dashboard's \"None\" selection serializes to. Distinct from null, which explicitly disables an inherited agent."
  },
  "workflow.steps[].parallel[]._runtime.endCondition.maxRetries": {
    "-1": "Unlimited."
  },
  "workflow.steps[].parallel[]._runtime.mcpServers[]": {
    "ctrlyoke": "Configure the built-in ctrlyoke server. Omit deniedTools to enable all tools, or list bare tool names to disable selected tools."
  },
  "workflow.steps[].parallel[]._runtime.preCondition.maxRetries": {
    "-1": "Unlimited."
  },
  "workflow.steps[].parallel[].agent": {
    "": "Empty string means no agent — the form the dashboard's \"None\" selection serializes to. Distinct from null, which explicitly disables an inherited agent."
  },
  "workflow.steps[].parallel[].endCondition.maxRetries": {
    "-1": "Unlimited."
  },
  "workflow.steps[].parallel[].mcpServers[]": {
    "ctrlyoke": "Configure the built-in ctrlyoke server. Omit deniedTools to enable all tools, or list bare tool names to disable selected tools."
  },
  "workflow.steps[].parallel[].preCondition.maxRetries": {
    "-1": "Unlimited."
  },
  "workflow.steps[].preCondition.maxRetries": {
    "-1": "Unlimited."
  },
  "workflow.worktree": {
    "false": "No worktree: the workflow runs directly in the ordinary workspace checkout, sharing it with your own edits.",
    "true": "Managed-worktree shorthand.",
    "managed": "Managed creates a throw-away worktree and branch per run and removes the directory when the workflow completes, leaving the branch for review; pick it for isolated runs you will not follow up on.",
    "named": "Named targets a persistent worktree you own, which ctrlyoke never commits, merges, or removes; pick it for conversational workflows you will append to."
  },
  "worktree": {
    "false": "No worktree: the workflow runs directly in the ordinary workspace checkout, sharing it with your own edits.",
    "true": "Managed-worktree shorthand.",
    "managed": "Managed creates a throw-away worktree and branch per run and removes the directory when the workflow completes, leaving the branch for review; pick it for isolated runs you will not follow up on.",
    "named": "Named targets a persistent worktree you own, which ctrlyoke never commits, merges, or removes; pick it for conversational workflows you will append to."
  }
};
