---
description: "Every field a ctrlyoke workflow file accepts, generated from schemas/workflow-schema.json."
editLink: false
---

<!-- AUTO-GENERATED from the JSON schemas — edit the schema descriptions or docs/reference/_partials/, then run `npm run generate-schema-docs` -->

# Workflow schema reference

A workflow file is YAML, JSON, or a `.prompt.md` file. It is checked against
`schemas/workflow-schema.json`. A multi-step workflow looks like this:

```yaml
harness: claude-cli
model: sonnet
steps:
  - name: Review
    prompt: Review @src/ for error-handling gaps.
  - type: script
    script: npm test
finalStep:
  prompt: Summarize what changed.
```

A file with a single step can drop `steps` and put the prompt step or script
step fields at the root.

### How values are inherited

Most fields are [execution properties](#execution-properties). You can set
them in three places. When a field appears in more than one place, the most
specific one wins:

1. A step's own value.
2. The workflow root.
3. The matching [`defaults.*` setting](/reference/settings#defaults).

On most fields, `null` means "turn off what would be inherited". Omitting a
field means "inherit it". Where `null` is allowed, the field's accepted forms
say what it does.

| Section | Purpose |
| --- | --- |
| [Inline workflow definition](#inline-workflow-definition) | Use the fields described in [Workflow file](#workflow-file), [Execution properties](#execution-properties), [Prompt step](#prompt-step), [Script step](#script-step), [Sub-workflow step](#sub-workflow-step), and [Linked step](#linked-step). |
| [Workflow file](#workflow-file) | Root fields of a multi-step workflow file. |
| [Execution properties](#execution-properties) | Shared execution configuration properties used across workflow-level defaults, prompt-level overrides, and runtime metadata |
| [Prompt step](#prompt-step) | A step that sends a prompt to a harness. |
| [Script step](#script-step) | A workflow step that runs a shell script/command with no AI interaction. |
| [Sub-workflow step](#sub-workflow-step) | A step that runs a referenced workflow file or an authored inline workflow as a child run. |
| [Parallel group](#parallel-group) | An authored group of prompt, script or workflow steps. |
| [Pre-condition](#pre-condition) | Script gate that runs before the prompt. |
| [End condition](#end-condition) | Validation that runs after the prompt completes. |
| [Condition presets](#condition-presets) | Author-defined named conditions available to workflow authors and MCP agents. |
| [Step presets](#step-presets) | A reusable queue step. |
| [Linked step](#linked-step) | A step linked to a step preset: `{ preset, params? }` plus optional display fields. |
| [Condition reference](#condition-reference) | A reference to a preset declared in this workflow's conditions map. |
| [Shared script fields](#script-fields) | Shared script execution properties used by endCondition, preCondition, and scriptStep. |
| [Error behavior](#error-behavior) | Policy for internal errors in any step phase, including pre-conditions, prompts/harnesses, end-conditions, and script steps. |
| [Usage guard](#usage-guard) | The value of a workflow's `usageGuard` and the `defaults.usageGuard` setting. |
| [Prompt Markdown frontmatter](#prompt-file-frontmatter) | The optional YAML frontmatter block at the top of a `.prompt.md` file. |
| [Worktree](#worktree) | Where the workflow runs: the working checkout or a Git worktree. |
| [Variables](#vars) | Workflow-level variable defaults for <code v-pre>{{varName}}</code> substitution. |
| [Hook entry](#hook-entry) | One user-defined hook in a `hooks` array. |
| [MCP server entry](#mcp-server-entry) | User-defined MCP server configuration. |
| [Run source](#run-source) | Selects another workflow's completed run for `priorContext` imports. |
| [Harness IDs](#harness-ids) | The harnesses a workflow or step can select. |
| [Template metadata](#template-metadata) | Authoring metadata for a reusable workflow template. |
| [Template variable](#template-variable) | One entry in `_templateMeta.variables`. |
| [Template placeholder](#template-placeholder) | A template variable placeholder such as {harness}. |

## Inline workflow definition {#inline-workflow-definition}

An authored inline workflow: a prompt, script, workflow step, or a queue with an optional final step. File metadata, external trust roots and run bookkeeping belong to the enclosing file and are excluded.

An inline definition uses the fields for its chosen shape: a [workflow file](#workflow-file), [prompt step](#prompt-step), [script step](#script-step), or [sub-workflow step](#sub-workflow-step). Prompt and workflow definitions may also use [execution properties](#execution-properties).

## Workflow file {#workflow-file}

Properties authored only at the workflow root.

### `name` {#workflow-file-name}

- **Type:** `string`

Optional workflow display name shown in the dashboard heading, recent workflows and history. If omitted, the file name without its extension is used. Renaming the workflow in the dashboard does not edit this file; the next Save writes the current name back here. In a single-step file (a root `prompt` or `script`), `name` labels that step instead. Not substituted: This structural field or identity value stays as authored.

### `steps` {#workflow-file-steps}

- **Type:** array of ([Prompt step](#prompt-step) or [Script step](#script-step) or [Sub-workflow step](#sub-workflow-step) or [Parallel group](#parallel-group) or [Linked step](#linked-step))

The ordered step queue. Each item is a prompt, script or workflow step, a step linked to a step preset (`{ preset, params? }`), or a parallel group.

### `finalStep` {#workflow-file-finalstep}

- **Type:** [Prompt step](#prompt-step) or [Script step](#script-step) or [Sub-workflow step](#sub-workflow-step) or [Linked step](#linked-step)

A step that always runs after all queued prompts complete. Can be an AI prompt, a script step, a workflow step or a step linked to a step preset; a linked final step stays linked, so each pass runs the preset as it is then. If mcpServers includes "ctrlyoke" and the finalStep appends prompts, those prompts run before finalStep executes again. Working files store resolved harness/model/session metadata on finalStep.\_runtime; workflow phase/status remains in the root \_runtime.finalStep block.

### `maxSteps` {#workflow-file-maxsteps}

- **Type:** `-1` or `integer` or `string`

Maximum number of entries in the run steps array. A whole-value <code v-pre>{{name}}</code> placeholder is coerced and validated at run start.

Accepted forms:

- `-1` or `integer` — Maximum number of entries in the run's `steps` array, regardless of who queued them, including parallel members and disabled steps. `finalStep` iterations and retries are not counted. When omitted, a run copies `queue.maxSteps` when it starts, so changing the setting doesn't affect a run already in progress. `-1` means unlimited.
- `string` matching `^\{\{\w+\}\}$` — A whole-value workflow variable placeholder. See https://ctrlyoke.dev/docs/workflows/variables#where-substituted.

### `worktree` {#workflow-file-worktree}

- **Type:** [Worktree](#worktree)
- **Settings default:** [`defaults.worktree`](/reference/settings#defaults-worktree)

Run the workflow in the working checkout or in a Git worktree, or name a preset from `worktreePresets` with `{ use: "<name>" }`. When omitted, the `defaults.worktree` setting applies. A reference is resolved where the worktree is prepared (run start for the workflow root, child launch for a sub-workflow step), not when the file loads. A top-level workflow, or a root workflow or script step file, resolves it against its own `worktreePresets`, with no fallback to settings or built-ins. An inline child's root reference resolves against the `worktreePresets` of the workflow that contains the inline definition, because the parent creates the child's worktree before the child exists; a file-referenced child resolves against its own file's map. An undefined name fails the run, or the sub-workflow step at launch, before any step runs.

### `vars` {#workflow-file-vars}

- **Type:** [Variables](#vars)

Default values for <code v-pre>{{varName}}</code> substitutions. Not substituted: Variables are not recursively expanded.

### `conditions` {#workflow-file-conditions}

- **Type:** map of [Condition presets](#condition-presets)
- **Settings default:** [`defaults.conditions`](/reference/settings#defaults-conditions)

Named condition presets that MCP agents may attach to steps by name. Authors define every script; MCP agents can choose a preset but can never supply or override its scripts. Preset scripts that use declared params must quote each value (for example, `"$BUG_FILE"`) because values are passed through environment variables. A param name may not collide with a key in that preset's own `env`. Not substituted: Preset definitions and parameter names are author-only contracts.

### `usageGuard` {#workflow-file-usageguard}

- **Type:** [Usage guard](#usage-guard) or `null`
- **Settings default:** [`defaults.usageGuard`](/reference/settings#defaults-usageguard)

Before each prompt step starts, pause at its boundary if its harness has a fresh quota window at or above the threshold, or move the step to a `fallbackHarnesses` entry with room. Omitted, the workflow uses `defaults.usageGuard` from settings (off unless you set one); `null` turns the guard off even when settings has a default. A child workflow uses its own value, or the settings default when it sets none; it never inherits its parent's. Stale or missing quota data, or disabled usageTracking.enabled, never pauses.

### `worktreePresets` {#workflow-file-worktreepresets}

- **Type:** map of (`{ mode: "managed", merge?, keep?, … }` or `{ mode: "named", branch, directory?, … }`)
- **Settings default:** [`defaults.worktreePresets`](/reference/settings#defaults-worktreepresets)

Named worktree presets, each the managed or the named object form (`worktree: { use: "<name>" }`). MCP agents may attach one to an appended step by name, queuing it as a lane: a single-step sub-workflow in that worktree. Authored `worktree` values can reference a preset the same way. Agents can choose a preset but can never supply or override its fields, including `setup`. A lane holds a copy taken when it is queued, so later edits do not change lanes already queued. Agents can use only presets defined here and not marked `mcp: false`. A managed preset gives every use a fresh branch. A named preset targets one persistent worktree that ctrlyoke never commits, merges or removes: lanes from it share that worktree, so they run one at a time (two members of one parallel group may not use it, and a lane fails at start while another run holds that worktree), each starts where the last one left off, with its commits and any uncommitted changes, and the branch is never merged. Use a managed preset for parallel lanes. Not substituted: Preset definitions are author-only contracts; a preset's base and setup are substituted by the lane once copied into its worktree.

**When `mode` is `"managed"`:**

#### `worktreePresets.*.merge` {#workflow-file-worktreepresets-items-managed-merge}

- **Type:** `boolean`

Merge the managed branch into the captured source checkout after the run. Not substituted: This structural field or identity value stays as authored.

#### `worktreePresets.*.keep` {#workflow-file-worktreepresets-items-managed-keep}

- **Type:** `boolean`

Keeps the managed worktree directory after the run instead of removing it. Without it, appending a follow-up prompt recreates the directory from the branch; ignored files such as node\_modules are gone and the setup command runs again, so a long setup pays that cost on every append. Removing the directory also ends filesystem undo for that run. Not substituted: This structural field or identity value stays as authored.

#### `worktreePresets.*.base` {#workflow-file-worktreepresets-items-managed-base}

- **Type:** `string`
- **Constraints:** at least 1 character(s)

Optional Git ref resolved to a commit when the worktree is created.

#### `worktreePresets.*.setup` {#workflow-file-worktreepresets-items-managed-setup}

- **Type:** `string`

Optional setup command run after a new managed worktree is created. Setup is outside the step-scoped errorBehavior policy: it runs before any step is in flight, so a non-succeeded setup blocks the worktree and the next Run re-runs it; a succeeded outcome is skipped.

#### `worktreePresets.*.mcp` {#workflow-file-worktreepresets-items-managed-mcp}

- **Type:** `boolean`
- **Default:** `true`

Whether agents may use this preset.

**When `mode` is `"named"`:**

#### `worktreePresets.*.branch` {#workflow-file-worktreepresets-items-named-branch}

- **Type:** `string`
- **Required:** yes
- **Constraints:** at least 1 character(s)

Local Git branch name for the named worktree.

#### `worktreePresets.*.directory` {#workflow-file-worktreepresets-items-named-directory}

- **Type:** `string`
- **Constraints:** at least 1 character(s) · pattern `^(?:~[/\\].*|/.*|[A-Za-z]:[/\\].*|\\\\.*|[^/\\]+)$`

Optional long-lived directory for this named worktree, so one directory can hold different branches over time. Use an absolute path, a ~-prefixed path, or a bare name with no slash or backslash; relative paths containing separators are rejected. A bare name reuses the registered linked worktree whose directory has that exact name (or the directory ctrlyoke derived for a branch of that name); otherwise ctrlyoke creates the directory as `<worktree root>/<name>`, with no hash suffix, or as `<worktrees.root>/<repository>-<hash>/<name>` when the shared `worktrees.root` setting is set. When `branch` differs from the branch the directory holds, ctrlyoke switches it only when it is clean and never switches it back. Omit to derive the directory from the branch.

#### `worktreePresets.*.base` {#workflow-file-worktreepresets-items-named-base}

- **Type:** `string`
- **Constraints:** at least 1 character(s)

Optional Git ref resolved to a commit when the worktree is created.

#### `worktreePresets.*.setup` {#workflow-file-worktreepresets-items-named-setup}

- **Type:** `string`

Optional setup command run in the named worktree at the start of every run, such as `npm ci` to pick up dependency changes since the last run. Resuming or continuing a run whose setup already succeeded does not run it again. Omit it for no setup. Setup is outside the step-scoped errorBehavior policy: it runs before any step is in flight, so a failed setup blocks the worktree and the next Run re-runs it.

#### `worktreePresets.*.mcp` {#workflow-file-worktreepresets-items-named-mcp}

- **Type:** `boolean`
- **Default:** `true`

Whether agents may use this preset.

### `trustedExternalRoots` {#workflow-file-trustedexternalroots}

- **Type:** `string[]` or `null`
- **Settings default:** [`defaults.trustedExternalRoots`](/reference/settings#defaults-trustedexternalroots)

Restricts, extends, or disables this workflow's external-root access relative to the user/workspace defaults. Omit this field entirely to inherit the live union of approved user + workspace permissions.trustedExternalRoots (today's behavior, unchanged). When set, the array REPLACES that inherited union rather than adding to it — it may contain brand-new roots this workflow alone needs (widening, without growing the user/workspace list for every other workflow) and/or a deliberately narrowed subset of already-trusted roots (restricting a risky workflow to less than the everyday default); either way every root in the array still needs its own one-time approval unless already approved at a broader scope. These roots bound where terminal commands can write only while `sandbox` resolves to true (they become the sandbox's extra writable roots, none under `sandboxMode: read-only`); with the sandbox off or None they limit the directories given to ctrlyoke and the harness's file tools, not what a shell command can reach. Not substituted: Approval is keyed to the authored value.

Accepted forms:

- `string[]` — Absolute external directory roots this workflow is restricted to. REPLACES (does not add to) the workspace's approved permissions.trustedExternalRoots for this workflow's runs — a root already approved at user or workspace scope needs no separate approval, but this array is the complete set; roots trusted broadly but omitted here are not accessible to this workflow. Declaring a new root here only registers a request — it never grants access by itself. Before this workflow first runs (or is loaded in VS Code) with a newly declared root, a one-time batch approval is required: a VS Code prompt, or `ctrlyoke trust-workflow-external-roots <file>` for the standalone CLI. Execution fails closed until every declared root has a recorded decision for this workflow file's identity.
- `null` — Explicitly disables all external-root access for this workflow, regardless of user/workspace-scope trusted roots. Only workspace files are accessible. Use this to run a specific workflow with no external directories at all.

### `stepPresets` {#workflow-file-steppresets}

- **Type:** map of [Step presets](#step-presets)
- **Settings default:** [`defaults.stepPresets`](/reference/settings#defaults-steppresets)

Named step presets. Choosing one copies it into a step, or links the step to it: a linked step (`{ preset, params? }`) resolves against this map and picks up every edit to the preset until it starts. Agents can use only presets defined here and not marked `mcp: false`.

### `_templateMeta` {#workflow-file-templatemeta}

- **Type:** [Template metadata](#template-metadata)

Marks the file as a reusable template and describes its placeholders. Removed when the template is instantiated. Not substituted: This structural field or identity value stays as authored.

## Execution properties {#execution-properties}

Shared execution configuration properties used across workflow-level defaults, prompt-level overrides, and runtime metadata

### `harness` {#execution-properties-harness}

- **Type:** [Harness IDs](#harness-ids) or [Template placeholder](#template-placeholder) or `string`
- **Settings default:** [`defaults.harness`](/reference/settings#defaults-harness)

Harness to use for this prompt. Determines which AI CLI executes the prompt. Optional - defaults to the `defaults.harness` setting.

Accepted forms:

- [Harness IDs](#harness-ids)
- [Template placeholder](#template-placeholder)
- `string` matching `^\{\{\w+\}\}$` — A whole-value workflow variable placeholder. See https://ctrlyoke.dev/docs/workflows/variables#where-substituted.

### `model` {#execution-properties-model}

- **Type:** `string`

AI model to use for this prompt. Model IDs are harness-specific, so a workflow-level model applies only to steps that run on the workflow's harness; a step on another harness that omits model uses that harness's defaults.models setting. Some harnesses replace a model they don't support with their default and log a warning, while others pass it through and the harness CLI may reject it. 'none' (None (harness default) in the dashboard) passes no model flag, so the harness CLI uses its own configured default model; it is also the out-of-the-box defaults.models value for every harness. Use it as well when you pass the model yourself in additionalArgs (e.g. a custom Bedrock model string). Optional - defaults to the harness's defaults.models setting.

### `executionMode` {#execution-properties-executionmode}

- **Type:** `"interactive" | "headless"` or `string`
- **Settings default:** [`defaults.executionMode`](/reference/settings#defaults-executionmode)

Where this step runs. 'interactive' uses a live PTY/TUI; 'headless' runs in the background with output in the Output panel. Pre/end-condition scripts always run headless. Omitting this field inherits the workflow/global default. A whole-value <code v-pre>{{name}}</code> placeholder is coerced and validated before dispatch.

Accepted forms:

- `"interactive" | "headless"` — Where this step runs. 'interactive' uses a live PTY/TUI; 'headless' runs in the background with output in the Output panel. Pre/end-condition scripts always run headless. Omitting this field inherits the workflow/global default.
- `string` matching `^\{\{\w+\}\}$` — A whole-value workflow variable placeholder. See https://ctrlyoke.dev/docs/workflows/variables#where-substituted.

### `agent` {#execution-properties-agent}

- **Type:** `string` or `""` or `null`
- **Settings default:** [`defaults.agent`](/reference/settings#defaults-agent)

Portable ctrlyoke prompt attachment. Specify ONLY the agent name without file extensions (e.g., 'ctrlyoke-workflow-composer' for file 'ctrlyoke-workflow-composer.agent.md'). ctrlyoke attaches the agent's content to the prompt wrapped in &lt;agentInstructions> tags, so it works the same on every harness. Native harness agent discovery is managed separately in the Agents & Skills settings page and does not determine workflow agent support. On a step, null (None in the step properties) disables the agent inherited from the workflow. Variable substitution: step text accepts <code v-pre>{{name}}</code> and resolves at dispatch; unresolved placeholders fail before execution.

Accepted forms:

- `string` matching `^[a-zA-Z0-9-_]+$`
- `""` — Empty string means no agent — the form the dashboard's "None" selection serializes to. Distinct from null, which explicitly disables an inherited agent.
- `null`

### `resumeSession` {#execution-properties-resumesession}

- **Type:** `boolean` or `string`
- **Settings default:** [`defaults.resumeSession`](/reference/settings#defaults-resumesession)

Whether this step continues an earlier step's conversation instead of starting a new session. When omitted, a step inherits the workflow's value and a workflow inherits the `defaults.resumeSession` setting (default: true). Without a sessionId, a resuming step continues the most recent earlier step on the same harness, skipping steps that ran on other harnesses; the first step always starts a new session. Set false where each step must start fresh, such as orchestrated loops whose steps are self-contained. Retries continue in the same session by default; set endCondition.resumeSessionOnRetry=false to start a fresh session for each retry. A whole-value <code v-pre>{{name}}</code> placeholder is coerced and validated before dispatch.

Accepted forms:

- `boolean` — Whether this step continues an earlier step's conversation instead of starting a new session. When omitted, a step inherits the workflow's value and a workflow inherits the `defaults.resumeSession` setting (default: true). Without a sessionId, a resuming step continues the most recent earlier step on the same harness, skipping steps that ran on other harnesses; the first step always starts a new session. Set false where each step must start fresh, such as orchestrated loops whose steps are self-contained. Retries continue in the same session by default; set endCondition.resumeSessionOnRetry=false to start a fresh session for each retry.
- `string` matching `^\{\{\w+\}\}$` — A whole-value workflow variable placeholder. See https://ctrlyoke.dev/docs/workflows/variables#where-substituted.

### `mcpServers` {#execution-properties-mcpservers}

- **Type:** array of (`string` or `{ id: "ctrlyoke", deniedTools? }` or [MCP server entry](#mcp-server-entry)) or `null`
- **Settings default:** [`defaults.mcpServers`](/reference/settings#defaults-mcpservers)

MCP servers to attach to the harness for this prompt/workflow. Registry IDs resolve against ctrlyoke's managed MCP registry. Include "ctrlyoke" to let the harness append steps through ctrlyoke's MCP server (a dynamic workflow). Use /mcp:&lt;server-id> in the prompt to force-attach a managed server; an inline reference wins over null, which otherwise explicitly disables inherited servers. Not substituted: Entries launch programs and carry authored secret grants.

Accepted forms:

- array of (`string` or `{ id: "ctrlyoke", deniedTools? }` or [MCP server entry](#mcp-server-entry)) — MCP servers to attach. Registry IDs resolve against ctrlyoke's managed MCP registry; include "ctrlyoke" to let the harness append steps (a dynamic workflow).
- `null` — Explicitly disable inherited MCP servers.

Fields:

- `deniedTools` · `string[]`

### `hooks` {#execution-properties-hooks}

- **Type:** array of [Hook entry](#hook-entry) or `null`
- **Settings default:** [`defaults.hooks`](/reference/settings#defaults-hooks)

User-defined hooks run alongside ctrlyoke's completion-detection hooks. Supported events vary by harness; unsupported events are silently skipped.

Accepted forms:

- array of [Hook entry](#hook-entry) — User-defined hooks. A step's hooks replace the workflow's hooks for each event it defines; other workflow events inherit. A workflow's hooks array replaces defaults.hooks from settings entirely.
- `null` — Explicitly disables all hooks for this prompt/workflow.

### `sessionId` {#execution-properties-sessionid}

- **Type:** `string` or `integer`

Session ID for resuming CLI conversations. Can be: a string (exact CLI session ID to resume), a number (prompt reference: 1 = use session from first prompt), or the special value "finalStep" (resume the session established by the most recent final step execution — works on any prompt, not just the final step itself; on first pass when no final step session exists yet, a new session starts). When omitted and resumeSession=true, automatically resumes previous prompt's session. Working file runtime metadata stores the actual session ID used during execution. Variable substitution: step text accepts <code v-pre>{{name}}</code> and resolves at dispatch; unresolved placeholders fail before execution.

### `skills` {#execution-properties-skills}

- **Type:** `string[]` or `null`
- **Settings default:** [`defaults.skills`](/reference/settings#defaults-skills)

Portable ctrlyoke prompt attachments. For skills found inside a trusted root, ctrlyoke adds the skill name, path, and description to the prompt so the harness can read the SKILL.md file when it uses the skill; skill files outside trusted roots are read and embedded. This makes workflow skills available on every harness. The Agents & Skills settings page separately manages optional harness-native discovery directories whose behavior varies by harness; native discovery does not determine workflow skills support. Prompt-level skills replace workflow-level skills (no merging). On a step, null (None in the step properties) disables inherited workflow skills; skills declared by the selected agent still attach. Variable substitution: step text accepts <code v-pre>{{name}}</code> and resolves at dispatch; unresolved placeholders fail before execution.

### `secrets` {#execution-properties-secrets}

- **Type:** `string[]` or `null`
- **Settings default:** [`defaults.secrets`](/reference/settings#defaults-secrets)

Secret environment-variable names granted to this prompt or workflow. Prompt-level secrets replace workflow-level secrets (no merging). Use null to explicitly disable an inherited grant array; inline !NAME references in prompt text remain authoritative grants. Not substituted: Secret grant approval is keyed to authored grant names.

### `endCondition` {#execution-properties-endcondition}

- **Type:** [End condition](#end-condition) or [Condition reference](#condition-reference) or `null`
- **Settings default:** [`defaults.endCondition`](/reference/settings#defaults-endcondition)

End condition validation to run after this prompt completes. On a step, null (None in the step properties) disables the inherited workflow end condition, even if the workflow defines one. Omitting this field inherits the workflow-level end condition (if any).

### `preCondition` {#execution-properties-precondition}

- **Type:** [Pre-condition](#pre-condition) or [Condition reference](#condition-reference) or `null`
- **Settings default:** [`defaults.preCondition`](/reference/settings#defaults-precondition)

Script gate that runs before the prompt. Determines whether to run the prompt, skip it, or stop the workflow. When set at workflow level, all prompts inherit it unless overridden. On a step, null (None in the step properties) disables an inherited pre-condition.

### `priorContext` {#execution-properties-priorcontext}

- **Type:** `"all" | "previous" | "none" | "finalStepAll" | "finalStepPrevious"` or `integer[]` or `{ previous }` or [Run source](#run-source) or `{ parent }`
- **Settings default:** [`defaults.priorContext`](/reference/settings#defaults-priorcontext)

Controls injection of prior prompt outputs into this prompt's text before sending to the AI. 'all' injects all prior queue prompt outputs; 'previous' injects the immediately preceding queue prompt output; 'none' disables injection; 'finalStepAll' injects all previous final-step pass outputs; 'finalStepPrevious' injects the immediately preceding final-step pass output; { previous: N } injects the last N queue outputs before this prompt; an array of integers ([1, 3]) injects specific prompts by 1-based index; or { workflow, run? } imports resolved output from a completed run of another workflow in this workspace. 'workflow' accepts the workflow's name, workflow key, or key without its timestamp suffix; 'run' is an optional run number or stable run reference. When 'run' is omitted, the workflow's latest completed run is used. Addresses never contain local paths. When omitted, no context is injected. Note: combining with resumeSession:true may duplicate context (accepted limitation). Variable substitution: step text accepts <code v-pre>{{name}}</code> and resolves at dispatch; unresolved placeholders fail before execution.

Accepted forms:

- `"all" | "previous" | "none" | "finalStepAll" | "finalStepPrevious"` — Keyword shorthand: 'all' = all prior queue prompt outputs, 'previous' = immediately preceding queue prompt output, 'none' = no injection, 'finalStepAll' = all previous final-step pass outputs, 'finalStepPrevious' = immediately preceding final-step pass output
- `integer[]` — Specific prior prompt numbers to include (1-based, e.g. [1, 3] includes prompts 1 and 3)
- `{ previous }` — The last N queue prompt outputs before this prompt, oldest first (e.g. { previous: 3 }). Counted relative to the prompt, so it stays correct when steps are inserted or reordered. Like 'previous', steps that produced no output are skipped rather than counted; { previous: 1 } is the same as 'previous'. Inline equivalent: $previous:N.
- [Run source](#run-source) — Import all resolved queue and final-step output from a completed run of another workflow in this same workspace.
- `{ parent }` — Output of the workflow that launched this one, as it was when this run was launched: only the parent steps before the launching workflow step (before its parallel group, for a lane), and only final-step passes before the launching one. A run with no parent fails a step that uses it, and a parent step number outside what was visible at launch is an error.

### `priorContext.previous` {#execution-properties-priorcontext-previous}

- **Type:** `integer`
- **Required:** yes
- **Constraints:** minimum 1

How many of the most recent earlier outputs to include

### `priorContext.parent` {#execution-properties-priorcontext-parent}

- **Type:** `"all" | "previous" | "none" | "finalStepAll" | "finalStepPrevious"` or `integer[]` or `{ previous }`
- **Required:** yes

Which of the parent workflow's outputs to include, chosen like a same-run priorContext: a keyword, step numbers in the parent's own numbering, or { previous: N }. It does not take another run or a nested { parent }.

### `priorContext.parent.previous` {#execution-properties-priorcontext-parent-previous}

- **Type:** `integer`
- **Required:** yes
- **Constraints:** minimum 1

How many of the most recent earlier outputs to include

### `priorContextDetail` {#execution-properties-priorcontextdetail}

- **Type:** `"full" | "summary"` or `string`

How much prior output to include. 'full' includes the complete bounded transcript; 'summary' includes the authored prompt head, changed files, and text tail. Resolves prompt → workflow. Inline :summary references ($previous:summary, $step:summary:1,3) select summary for that reference. A whole-value <code v-pre>{{name}}</code> placeholder is coerced and validated before dispatch.

Accepted forms:

- `"full" | "summary"` — How much prior output to include. 'full' includes the complete bounded transcript; 'summary' includes the authored prompt head, changed files, and text tail. Resolves prompt → workflow. Inline :summary references ($previous:summary, $step:summary:1,3) select summary for that reference.
- `string` matching `^\{\{\w+\}\}$` — A whole-value workflow variable placeholder. See https://ctrlyoke.dev/docs/workflows/variables#where-substituted.

### `additionalArgs` {#execution-properties-additionalargs}

- **Type:** `string` or `null`
- **Settings default:** [`defaults.additionalArgs`](/reference/settings#defaults-additionalargs)

Additional CLI flags appended to ctrlyoke's standard argument set. ctrlyoke continues to manage model, permissions, workspace dirs, and session flags normally. Tokens are injected before the tool permission args. Applies to all harnesses (copilot-cli, claude-cli, codex-cli, opencode-cli, qwen-cli, antigravity-cli). Flags are harness-specific, so workflow-level additionalArgs apply only to steps that run on the workflow's harness; a step on another harness that omits additionalArgs uses that harness's defaults.additionalArgs setting. On a step, null (None in the step properties) disables additional args even if the workflow or settings define some. Example: "--max-turns 10". To set the reasoning effort, use `reasoningEffort` instead

### `toolPermissions` {#execution-properties-toolpermissions}

- **Type:** `{ mode?, allowedTools?, deniedTools?, … }` or `null`
- **Settings default:** [`defaults.toolPermissions`](/reference/settings#defaults-toolpermissions)

Tool permission overrides for this prompt/workflow. Resolves prompt → workflow → the `defaults.toolPermissions` setting. Set mode to 'none' to pass no permission flags and rely entirely on the harness's own local configuration; null behaves the same as mode 'none'. Not substituted: Permission posture must match the reviewed value.

Accepted forms:

- `{ mode?, allowedTools?, deniedTools?, … }` — Per-workflow/prompt tool permission overrides. Follows three-tier precedence: prompt > workflow > the `defaults.toolPermissions` setting.
- `null`

### `toolPermissions.mode` {#execution-properties-toolpermissions-mode}

- **Type:** `"dangerouslyAllowAll" | "allowAll" | "auto" | "custom" | "none"`

Permission mode. 'dangerouslyAllowAll' bypasses all restrictions. 'allowAll' auto-grants all but respects the deny list. 'auto' lets the harness's own safety judge approve or block each request; the deny list always blocks, while the allow list pre-approves tools without limiting what runs. Unsupported harnesses run with custom tool permissions and report a warning. Codex auto review can approve sandbox escalations. 'custom' uses allowedTools + deniedTools. 'none' passes no permission flags at all — it does not deny tools; the harness applies whatever permissions are configured in its own local settings (e.g. ~/.claude/settings.json, Copilot CLI config). Not substituted: This structural field or identity value stays as authored.

### `toolPermissions.allowedTools` {#execution-properties-toolpermissions-allowedtools}

- **Type:** `string[]`

Tool patterns to allow (used in custom mode). Supported by Copilot CLI, Claude CLI, Qwen Code, OpenCode, and Antigravity. Qwen uses inline granular support. OpenCode delivers permissions through OPENCODE\_CONFIG\_CONTENT and writes no workspace opencode.json. Antigravity cannot translate web search or subagent tools, or allow a command chain piecemeal. Codex has no allow list, so Allowed Tools are NOT ENFORCED there; its sandbox and approval modes decide what runs.

### `toolPermissions.deniedTools` {#execution-properties-toolpermissions-deniedtools}

- **Type:** `string[]`

Tool patterns to deny (takes precedence over allow list). Supported by Copilot CLI, Claude CLI, Qwen Code, OpenCode, and Antigravity. Qwen uses inline granular support. OpenCode delivers permissions through OPENCODE\_CONFIG\_CONTENT and writes no workspace opencode.json. Antigravity cannot translate web search, subagent, or list/search denials. Codex enforces only `mcp__<server>__<tool>` entries for MCP servers the workflow attaches, passed as that server's `disabled_tools`; it does NOT ENFORCE shell or other tool patterns.

### `toolPermissions.headlessApprovals` {#execution-properties-toolpermissions-headlessapprovals}

- **Type:** `"deny" | "ask"`

How a headless step handles a tool approval request. `deny` answers immediately; `ask` publishes a request to connected dashboards and denies if no dashboard can answer. Applies to Claude Code `custom` requests and `auto` judge escalations, Qwen Code approval requests, Codex CLI 0.146.0+ command, file-change and permission requests, Copilot CLI 1.0.112+ ACP requests in `custom` mode, and OpenCode 2.3.0+ plugin requests when using its private standalone server. OpenCode 1 and OpenCode 2 versions before 2.3.0 continue to reject headless approval requests; an explicit `--server` also disables the per-process control channel. Copilot `auto` stays on its assisted-approval path and does not use this ACP channel. No allow-always option is offered.

### `toolPermissions.headlessApprovalTimeoutSec` {#execution-properties-toolpermissions-headlessapprovaltimeoutsec}

- **Type:** `integer`
- **Constraints:** minimum 1 · maximum 600

Maximum time in seconds to wait for a dashboard response to a headless approval request. Qwen Code may impose a lower limit on older versions.

### `sandbox` {#execution-properties-sandbox}

- **Type:** `boolean` or `null`
- **Settings default:** [`defaults.sandbox`](/reference/settings#defaults-sandbox)

Terminal-command containment, separate from tool approval. `true` turns the harness's sandbox on: terminal commands may write only what `sandboxMode` allows. `false` (the shipped `defaults.sandbox`) turns the harness's sandbox off, overriding a sandbox you enabled in the harness's own settings: Codex gets `-s danger-full-access`, Claude Code `sandbox.enabled: false`, Copilot CLI `--no-sandbox` and Qwen Code `--sandbox=false` with `QWEN_SANDBOX=false`; Antigravity CLI and OpenCode have nothing to turn off. An organization or managed policy that forces a sandbox still wins. `null` (None) passes no sandbox flags, so the harness's own settings apply; with `toolPermissions` mode `none` it hands both axes to the harness. When absent, inherits the workflow, then `defaults.sandbox`. Network access, harness file tools and MCP servers follow each harness's own sandbox policy. Only Codex CLI and Claude Code support `true`: on Copilot CLI, Antigravity CLI, Qwen Code and OpenCode a `true` written in the workflow or step fails the step at launch, while one inherited from `defaults.sandbox` is skipped with a warning and the harness's own settings apply. Not substituted: Permission posture must match the reviewed value.

### `sandboxMode` {#execution-properties-sandboxmode}

- **Type:** `"workspace-write" | "read-only"`
- **Settings default:** [`defaults.sandboxMode`](/reference/settings#defaults-sandboxmode)

How strict `sandbox: true` is. `workspace-write` (the default) lets terminal commands write the workspace roots, approved external roots, temp directories and the harness's own caches. `read-only` lets them write none of the workspace: Codex runs `-s read-only` (which also covers its file edits), and Claude Code denies Bash writes to the workspace roots, while its built-in Write and Edit tools still follow tool permissions. Has no effect unless `sandbox` resolves to `true`. Resolves step → workflow → the `defaults.sandboxMode` setting. Not substituted: Permission posture must match the reviewed value.

### `reasoningEffort` {#execution-properties-reasoningeffort}

- **Type:** `null` or `string`

Reasoning effort requested from the harness. When absent, inherits step → workflow → the step's harness entry in `defaults.reasoningEfforts`. Like model, a workflow-level value applies only to steps on the workflow's harness; a step on another harness that omits reasoningEffort uses that harness's default. `null` (None) passes nothing so the harness decides; a string requests that level. The level `none` means no reasoning and differs from null (None). Known levels are suggestions; other lowercase tokens are accepted.

Accepted forms:

- `null`
- `string` matching `^[a-z][a-z0-9-]*$`

### `errorBehavior` {#execution-properties-errorbehavior}

- **Type:** [Error behavior](#error-behavior) or `null`
- **Settings default:** [`defaults.errorBehavior`](/reference/settings#defaults-errorbehavior)

Internal-error policy for every step phase: pre-conditions, prompts/harnesses, end-conditions, and script steps. Resolves prompt → workflow → the `defaults.errorBehavior` setting. Worktree setup is outside this policy: setup runs before any step is in flight, so a non-succeeded setup blocks the worktree and the next Run is the recovery gesture. Use null to explicitly disable an inherited policy.

## Prompt step {#prompt-step}

A step that sends a prompt to a harness.

Also includes every field from [Execution properties](#execution-properties).

### `type` {#prompt-step-type}

- **Type:** `"prompt"`

Optional step type discriminator. When omitted, the step is treated as an AI prompt (backwards compatible). Not substituted: This structural field or identity value stays as authored.

### `prompt` {#prompt-step-prompt}

- **Type:** `string`
- **Required:** yes

The prompt text to send to the AI. Can be either: (1) Final-form prompt text with context references expanded inline before sending — use @path/to/file or @path/to/dir/ for files/directories, and #selection:path:line-line or #sym.&lt;kind>:path:symbol:line-line for file excerpts and symbols. ctrlyoke inserts the kinded #sym.&lt;kind>: form; hand-authored #sym:path:symbol:line-line remains valid and generic. OR (2) A file path to a .prompt.md, .md, or .txt file containing the prompt. File paths are resolved relative to the prompt file's directory, then workspace root, then .ctrlyoke directory. Absolute paths are also supported.

### `_runtime` {#prompt-step-runtime}

- **Type:** [Step runtime](/reference/run-files#step-runtime)

Per-prompt runtime execution metadata (optional, added automatically during execution). Not substituted: This structural field or identity value stays as authored.

### `name` {#prompt-step-name}

- **Type:** `string`
- **Constraints:** at most 100 characters

Optional human-readable display label shown in the ctrlyoke dashboard. If omitted, the dashboard shows a preview of the step's prompt or script text. Variable substitution: step text accepts <code v-pre>{{name}}</code> and resolves at dispatch; unresolved placeholders fail before execution.

### `enabled` {#prompt-step-enabled}

- **Type:** `boolean` or `string`

Whether this step executes. A whole-value <code v-pre>{{name}}</code> placeholder is coerced to boolean and validated at run start.

Accepted forms:

- `boolean` — Whether this step executes. When omitted, the step is enabled. Set to false to keep the step in the workflow but skip execution.
- `string` matching `^\{\{\w+\}\}$` — A whole-value workflow variable placeholder. See https://ctrlyoke.dev/docs/workflows/variables#where-substituted.

### `color` {#prompt-step-color}

- **Type:** `string`
- **Constraints:** pattern `^#[0-9a-fA-F]{6}$`

Optional authored identity colour for this step. Not substituted: This structural field or identity value stays as authored.

## Script step {#script-step}

A workflow step that runs a shell script/command with no AI interaction. Give it either a `script` (with its optional comparison fields) or `use`, the name of an `any` preset in this workflow's `conditions` map, but not both: with `use` the check fields (script, env, compareSource, returns, operator, expected, ignoreCase, timeoutSec, shell, onPass, onFail) come from the preset and are not allowed beside it, while `name`, `enabled`, `color`, `executionMode`, `errorBehavior` and `secrets` stay on the step. A preset used by a script step must have `usedAs: any`.

### `use` {#script-step-use}

- **Type:** `string`
- **Constraints:** at least 1 character(s)

Name of an `any` preset in this workflow's `conditions` map that supplies this step's script and check. Resolved against the workflow that contains the step (an inline workflow uses its own map); a missing name or a preset that is not `usedAs: any` is a warning when the workflow loads and an internal error, handled by `errorBehavior`, when the step runs. Not allowed with script, env, compareSource, returns, operator, expected, ignoreCase, timeoutSec, shell, onPass or onFail. Not substituted: This structural field or identity value stays as authored.

### `params` {#script-step-params}

- **Type:** map of `string`

Values for the preset's declared `params`, supplied to the script as environment variables. Only allowed with `use`. Values take <code v-pre>{{var}}</code> substitution like env values do.

### `mcpLiteralEnvKeys` {#script-step-mcpliteralenvkeys}

- **Type:** `string[]`

Internal provenance for MCP supplied literal env values.

### `type` {#script-step-type}

- **Type:** `"script"`
- **Required:** yes

Step type discriminator. Required, and must be "script", for script steps. Not substituted: This structural field or identity value stays as authored.

### `executionMode` {#script-step-executionmode}

- **Type:** `"interactive" | "headless"` or `string`

Where this script step runs. 'interactive' uses a live PTY/TUI; 'headless' runs in the background with output in the Output panel. Pre/end-condition scripts always run headless. Omitting this field inherits the workflow's executionMode, then the defaults.executionMode setting. A whole-value <code v-pre>{{name}}</code> placeholder is coerced and validated before dispatch.

Accepted forms:

- `"interactive" | "headless"` — Where this script step runs. 'interactive' uses a live PTY/TUI; 'headless' runs in the background with output in the Output panel. Pre/end-condition scripts always run headless. Omitting this field inherits the workflow's executionMode, then the defaults.executionMode setting.
- `string` matching `^\{\{\w+\}\}$` — A whole-value workflow variable placeholder. See https://ctrlyoke.dev/docs/workflows/variables#where-substituted.

### `script` {#script-step-script}

- **Type:** `string`

Shell command or path to script. Relative paths are checked in this order: execution directory, workspace root, `.ctrlyoke/`, then `~/.ctrlyoke/scripts/`.

### `env` {#script-step-env}

- **Type:** map of `string`

Environment map consumed by the script process. Secret references are allowed only as ${secret:NAME} values.

### `compareSource` {#script-step-comparesource}

- **Type:** `"stdout" | "stderr" | "exitCode"` or `string`

Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison. A whole-value <code v-pre>{{name}}</code> placeholder is coerced and validated before dispatch.

Accepted forms:

- `"stdout" | "stderr" | "exitCode"` — Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison.
- `string` matching `^\{\{\w+\}\}$` — A whole-value workflow variable placeholder. See https://ctrlyoke.dev/docs/workflows/variables#where-substituted.

### `timeoutSec` {#script-step-timeoutsec}

- **Type:** `number` or `string`

Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies. A whole-value <code v-pre>{{name}}</code> placeholder is coerced and validated before dispatch.

Accepted forms:

- `number` — Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies.
- `string` matching `^\{\{\w+\}\}$` — A whole-value workflow variable placeholder. See https://ctrlyoke.dev/docs/workflows/variables#where-substituted.

### `shell` {#script-step-shell}

- **Type:** `string`

Pin the shell that runs this script's inline text. Used only when `script` is inline text rather than a path to a script file with a known extension. Free-form executable name or path, e.g. "pwsh", "bash", "cmd". Overrides the `terminal.shellExecutable` setting for this one script; falls back to it, then platform auto-detect, when omitted. Variable substitution: step text accepts <code v-pre>{{name}}</code> and resolves at dispatch; unresolved placeholders fail before execution.

### `errorBehavior` {#script-step-errorbehavior}

- **Type:** [Error behavior](#error-behavior) or `null`

Internal-error policy for this script step when it cannot run or evaluation breaks. Use null to explicitly disable an inherited workflow policy.

### `secrets` {#script-step-secrets}

- **Type:** `string[]` or `null`

Secret environment-variable names granted to this script step. Use null to explicitly disable an inherited grant array. Not substituted: Secret grant approval is keyed to authored grant names.

### `onPass` {#script-step-onpass}

- **Type:** `"continue" | "stopWorkflow"` or `string`

What to do when the script passes (exit 0 / returns matches). 'continue': advance the queue (default). 'stopWorkflow': halt execution immediately. A whole-value <code v-pre>{{name}}</code> placeholder is coerced and validated before dispatch.

Accepted forms:

- `"continue" | "stopWorkflow"` — What to do when the script passes (exit 0 / returns matches). 'continue': advance the queue (default). 'stopWorkflow': halt execution immediately.
- `string` matching `^\{\{\w+\}\}$` — A whole-value workflow variable placeholder. See https://ctrlyoke.dev/docs/workflows/variables#where-substituted.

### `onFail` {#script-step-onfail}

- **Type:** `"continue" | "stopWorkflow"` or `string`

What to do when the script fails or its `returns` check does not match. 'continue': log a warning and advance the queue. 'stopWorkflow': halt execution (default). A whole-value <code v-pre>{{name}}</code> placeholder is coerced and validated before dispatch.

Accepted forms:

- `"continue" | "stopWorkflow"` — What to do when the step fails. 'continue': log a warning and advance the queue. 'stopWorkflow': halt execution (default).
- `string` matching `^\{\{\w+\}\}$` — A whole-value workflow variable placeholder. See https://ctrlyoke.dev/docs/workflows/variables#where-substituted.

### `_runtime` {#script-step-runtime}

- **Type:** [Step runtime](/reference/run-files#step-runtime)

Per-step runtime execution metadata (optional, added automatically during execution). Not substituted: This structural field or identity value stays as authored.

### `operator` {#script-step-operator}

- **Type:** `"eq" | "ne" | "contains" | "notContains" | "gte" | "gt" | "lte" | "lt" | "matches" | "isEmpty" | "isNotEmpty"` or `string`

How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors. A whole-value <code v-pre>{{name}}</code> placeholder is coerced and validated before dispatch.

Accepted forms:

- `"eq" | "ne" | "contains" | "notContains" | "gte" | "gt" | "lte" | "lt" | "matches" | "isEmpty" | "isNotEmpty"` — How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors.
- `string` matching `^\{\{\w+\}\}$` — A whole-value workflow variable placeholder. See https://ctrlyoke.dev/docs/workflows/variables#where-substituted.

### `expected` {#script-step-expected}

- **Type:** `string` or `number`

Value the compare source is compared against. Omit it to pass when the script exits 0 — there is no boolean form, and 'true'/'false' are not accepted as exit-code values. Omitting it while `compareSource` or `operator` states a comparison is allowed but ignores that comparison and still falls back to exit code 0; the dashboard flags this as a warning rather than refusing the workflow. Variable substitution: step text accepts <code v-pre>{{name}}</code> and resolves at dispatch; unresolved placeholders fail before execution.

### `ignoreCase` {#script-step-ignorecase}

- **Type:** `boolean` or `string`

Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false. A whole-value <code v-pre>{{name}}</code> placeholder is coerced and validated before dispatch.

Accepted forms:

- `boolean` — Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false.
- `string` matching `^\{\{\w+\}\}$` — A whole-value workflow variable placeholder. See https://ctrlyoke.dev/docs/workflows/variables#where-substituted.

### `returns` {#script-step-returns}

- **Type:** removed

Removed — renamed to `expected`, and 'true'/'false' are no longer mapped onto exit codes. Omit it entirely to pass on exit code 0.

### `name` {#script-step-name}

- **Type:** `string`
- **Constraints:** at most 100 characters

Optional human-readable display label shown in the ctrlyoke dashboard. If omitted, the dashboard shows a preview of the step's prompt or script text. Variable substitution: step text accepts <code v-pre>{{name}}</code> and resolves at dispatch; unresolved placeholders fail before execution.

### `enabled` {#script-step-enabled}

- **Type:** `boolean` or `string`

Whether this step executes. A whole-value <code v-pre>{{name}}</code> placeholder is coerced to boolean and validated at run start.

Accepted forms:

- `boolean` — Whether this step executes. When omitted, the step is enabled. Set to false to keep the step in the workflow but skip execution.
- `string` matching `^\{\{\w+\}\}$` — A whole-value workflow variable placeholder. See https://ctrlyoke.dev/docs/workflows/variables#where-substituted.

### `color` {#script-step-color}

- **Type:** `string`
- **Constraints:** pattern `^#[0-9a-fA-F]{6}$`

Optional authored identity colour for this step. Not substituted: This structural field or identity value stays as authored.

## Sub-workflow step {#sub-workflow-step}

Runs another ctrlyoke workflow, a file or an inline definition, to completion as its own child run, stored inside the parent run. A file child keeps its own harness, vars, and finalStep; an inline child inherits the parent's workflow-level settings and variables. If the child has no worktree key, it runs in the parent's execution root; otherwise its worktree setting is honoured. The parent step waits until the child run ends. A stopped child always stops the parent; onFail controls failed children.

### `type` {#sub-workflow-step-type}

- **Type:** `"workflow"`
- **Required:** yes

Marks this step as a sub-workflow step.

### `workflow` {#sub-workflow-step-workflow}

- **Type:** `string` or [Inline workflow definition](#inline-workflow-definition)
- **Required:** yes

A workflow file path (not variable-substituted), or an authored inline workflow definition. Inline workflows may contain their own steps, parallel groups, final step and nested workflows.

### `onFail` {#sub-workflow-step-onfail}

- **Type:** `"continue" | "stopWorkflow"` or `string`

What to do when the child run fails or cannot start. 'stopWorkflow' fails this step and stops the parent; 'continue' records the failure on the step and advances. A stopped child always stops the parent.

Accepted forms:

- `"continue" | "stopWorkflow"` — What to do when the step fails. 'continue': log a warning and advance the queue. 'stopWorkflow': halt execution (default).
- `string` matching `^\{\{\w+\}\}$` — A whole-value workflow variable placeholder. See https://ctrlyoke.dev/docs/workflows/variables#where-substituted.

### `resolvedWorkflow` {#sub-workflow-step-resolvedworkflow}

- **Type:** [Step runtime](/reference/run-files#step-runtime)

Written by ctrlyoke in run files only, never authored: the definition of the file named by a string `workflow`, as this run read it. Authored files, MCP tool arguments and queued workflows that carry it are rejected. Not substituted: This structural field or identity value stays as authored.

### `_runtime` {#sub-workflow-step-runtime}

- **Type:** [Step runtime](/reference/run-files#step-runtime)

Per-step runtime linkage to the child run (added automatically during execution). Not substituted: This structural field or identity value stays as authored.

### `name` {#sub-workflow-step-name}

- **Type:** `string`
- **Constraints:** at most 100 characters

Optional human-readable display label shown in the ctrlyoke dashboard. If omitted, the dashboard shows a preview of the step's prompt or script text. Variable substitution: step text accepts <code v-pre>{{name}}</code> and resolves at dispatch; unresolved placeholders fail before execution.

### `enabled` {#sub-workflow-step-enabled}

- **Type:** `boolean` or `string`

Whether this step executes. A whole-value <code v-pre>{{name}}</code> placeholder is coerced to boolean and validated at run start.

Accepted forms:

- `boolean` — Whether this step executes. When omitted, the step is enabled. Set to false to keep the step in the workflow but skip execution.
- `string` matching `^\{\{\w+\}\}$` — A whole-value workflow variable placeholder. See https://ctrlyoke.dev/docs/workflows/variables#where-substituted.

### `color` {#sub-workflow-step-color}

- **Type:** `string`
- **Constraints:** pattern `^#[0-9a-fA-F]{6}$`

Optional authored identity colour for this step. Not substituted: This structural field or identity value stays as authored.

## Parallel group {#parallel-group}

An authored group of prompt, script or workflow steps. Groups are flattened into steps plus parallelGroups when loaded. Prompt and script members share the workflow's workspace and its one managed or named worktree; ctrlyoke does not isolate them or merge their work, so give each member independent work. A workflow member is its own child run, so a child with its own `worktree` works in its own checkout. The `queue.maxParallelSteps` setting caps how many members run at once. Groups cannot be nested, and finalStep cannot be a group. A numeric priorContext or sessionId in a member cannot point at another member of the same group, and two members cannot resolve to the same harness session. Members may use the built-in ctrlyoke MCP server.

```yaml
steps:
  - parallel:
      - name: inspect-api
        prompt: Inspect the API surface.
      - name: inspect-ui
        prompt: Inspect the dashboard surface.
    failFast: true
```

See [Dynamic workflows: parallel groups](/workflows/dynamic-workflows#parallel-groups) for what a
member can do through the `ctrlyoke` MCP server.

### `parallel` {#parallel-group-parallel}

- **Type:** array of ([Prompt step](#prompt-step) or [Script step](#script-step) or [Sub-workflow step](#sub-workflow-step) or [Linked step](#linked-step))
- **Required:** yes
- **Constraints:** at least 2 item(s)

The prompt, script, workflow or linked steps that run concurrently. Groups cannot be nested. Not substituted: This structural field or identity value stays as authored.

### `failFast` {#parallel-group-failfast}

- **Type:** `boolean`
- **Default:** `true`

Stop the remaining members as soon as one member fails. Default: true. Not substituted: This structural field or identity value stays as authored.

### `_runtime` {#parallel-group-runtime}

- **Type:** `{ groupId? }`

Written by ctrlyoke in run files only, inside an inline workflow definition: the group's stable id. An authored file cannot carry it. Not substituted: This structural field or identity value stays as authored.

### `_runtime.groupId` {#parallel-group-runtime-groupid}

- **Type:** `string`
- **Constraints:** at least 1 character(s)

The group's stable id within its inline workflow definition. Not substituted: This structural field or identity value stays as authored.

## Pre-condition {#pre-condition}

Script gate that runs before the prompt. Determines whether to run the prompt, skip it, or stop the workflow.

Also includes every field from [Shared script fields](#script-fields).

### `mcpLiteralEnvKeys` {#pre-condition-mcpliteralenvkeys}

- **Type:** `string[]`

Internal provenance for MCP supplied literal env values.

### `script` {#pre-condition-script}

- **Type:** `string`
- **Required:** yes

Shell command or path to script. Relative paths are checked in this order: execution directory, workspace root, `.ctrlyoke/`, then `~/.ctrlyoke/scripts/`.

### `env` {#pre-condition-env}

- **Type:** map of `string`

Environment map consumed by the script process. Secret references are allowed only as ${secret:NAME} values.

### `compareSource` {#pre-condition-comparesource}

- **Type:** `"stdout" | "stderr" | "exitCode"` or `string`

Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison. A whole-value <code v-pre>{{name}}</code> placeholder is coerced and validated before dispatch.

Accepted forms:

- `"stdout" | "stderr" | "exitCode"` — Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison.
- `string` matching `^\{\{\w+\}\}$` — A whole-value workflow variable placeholder. See https://ctrlyoke.dev/docs/workflows/variables#where-substituted.

### `returns` {#pre-condition-returns}

- **Type:** removed

Removed — renamed to `expected`, and 'true'/'false' are no longer mapped onto exit codes. Omit it entirely to pass on exit code 0.

### `timeoutSec` {#pre-condition-timeoutsec}

- **Type:** `number` or `string`

Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies. A whole-value <code v-pre>{{name}}</code> placeholder is coerced and validated before dispatch.

Accepted forms:

- `number` — Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies.
- `string` matching `^\{\{\w+\}\}$` — A whole-value workflow variable placeholder. See https://ctrlyoke.dev/docs/workflows/variables#where-substituted.

### `shell` {#pre-condition-shell}

- **Type:** `string`

Pin the shell that runs this script's inline text. Used only when `script` is inline text rather than a path to a script file with a known extension. Free-form executable name or path, e.g. "pwsh", "bash", "cmd". Overrides the `terminal.shellExecutable` setting for this one script; falls back to it, then platform auto-detect, when omitted. Variable substitution: step text accepts <code v-pre>{{name}}</code> and resolves at dispatch; unresolved placeholders fail before execution.

### `operator` {#pre-condition-operator}

- **Type:** `"eq" | "ne" | "contains" | "notContains" | "gte" | "gt" | "lte" | "lt" | "matches" | "isEmpty" | "isNotEmpty"` or `string`

How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors. A whole-value <code v-pre>{{name}}</code> placeholder is coerced and validated before dispatch.

Accepted forms:

- `"eq" | "ne" | "contains" | "notContains" | "gte" | "gt" | "lte" | "lt" | "matches" | "isEmpty" | "isNotEmpty"` — How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors.
- `string` matching `^\{\{\w+\}\}$` — A whole-value workflow variable placeholder. See https://ctrlyoke.dev/docs/workflows/variables#where-substituted.

### `expected` {#pre-condition-expected}

- **Type:** `string` or `number`

Value the compare source is compared against. Omit it to pass when the script exits 0 — there is no boolean form, and 'true'/'false' are not accepted as exit-code values. Omitting it while `compareSource` or `operator` states a comparison is allowed but ignores that comparison and still falls back to exit code 0; the dashboard flags this as a warning rather than refusing the workflow. Variable substitution: step text accepts <code v-pre>{{name}}</code> and resolves at dispatch; unresolved placeholders fail before execution.

### `ignoreCase` {#pre-condition-ignorecase}

- **Type:** `boolean` or `string`

Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false. A whole-value <code v-pre>{{name}}</code> placeholder is coerced and validated before dispatch.

Accepted forms:

- `boolean` — Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false.
- `string` matching `^\{\{\w+\}\}$` — A whole-value workflow variable placeholder. See https://ctrlyoke.dev/docs/workflows/variables#where-substituted.

### `onPass` {#pre-condition-onpass}

- **Type:** `"continue" | "skipPrompt" | "stopWorkflow"` or `string`

What to do when the pre-condition check passes (script exits 0 / returns matches). 'continue': run the prompt (default). 'skipPrompt': skip this prompt and advance the queue. 'stopWorkflow': halt execution. A whole-value <code v-pre>{{name}}</code> placeholder is coerced and validated before dispatch.

Accepted forms:

- `"continue" | "skipPrompt" | "stopWorkflow"` — What to do when the pre-condition check passes (script exits 0 / returns matches). 'continue': run the prompt (default). 'skipPrompt': skip this prompt and advance the queue. 'stopWorkflow': halt execution.
- `string` matching `^\{\{\w+\}\}$` — A whole-value workflow variable placeholder. See https://ctrlyoke.dev/docs/workflows/variables#where-substituted.

### `onFail` {#pre-condition-onfail}

- **Type:** `"continue" | "skipPrompt" | "stopWorkflow"` or `string`

What to do when the pre-condition check fails. 'continue': run the prompt anyway (pre-condition is advisory). 'skipPrompt': skip this prompt and advance the queue (default). 'stopWorkflow': halt execution. A whole-value <code v-pre>{{name}}</code> placeholder is coerced and validated before dispatch.

Accepted forms:

- `"continue" | "skipPrompt" | "stopWorkflow"` — What to do when the pre-condition check fails. 'continue': run the prompt anyway (pre-condition is advisory). 'skipPrompt': skip this prompt and advance the queue (default). 'stopWorkflow': halt execution.
- `string` matching `^\{\{\w+\}\}$` — A whole-value workflow variable placeholder. See https://ctrlyoke.dev/docs/workflows/variables#where-substituted.

## End condition {#end-condition}

Validation that runs after the prompt completes. Shares script/env/compareSource/operator/expected/timeoutSec with preCondition and scriptStep via scriptProperties.

Also includes every field from [Shared script fields](#script-fields).

### `mcpLiteralEnvKeys` {#end-condition-mcpliteralenvkeys}

- **Type:** `string[]`

Internal provenance for MCP supplied literal env values.

### `script` {#end-condition-script}

- **Type:** `string`
- **Required:** yes

Shell command or path to script. Relative paths are checked in this order: execution directory, workspace root, `.ctrlyoke/`, then `~/.ctrlyoke/scripts/`.

### `env` {#end-condition-env}

- **Type:** map of `string`

Environment map consumed by the script process. Secret references are allowed only as ${secret:NAME} values.

### `compareSource` {#end-condition-comparesource}

- **Type:** `"stdout" | "stderr" | "exitCode"` or `string`

Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison. A whole-value <code v-pre>{{name}}</code> placeholder is coerced and validated before dispatch.

Accepted forms:

- `"stdout" | "stderr" | "exitCode"` — Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison.
- `string` matching `^\{\{\w+\}\}$` — A whole-value workflow variable placeholder. See https://ctrlyoke.dev/docs/workflows/variables#where-substituted.

### `returns` {#end-condition-returns}

- **Type:** removed

Removed — renamed to `expected`, and 'true'/'false' are no longer mapped onto exit codes. Omit it entirely to pass on exit code 0.

### `timeoutSec` {#end-condition-timeoutsec}

- **Type:** `number` or `string`

Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies. A whole-value <code v-pre>{{name}}</code> placeholder is coerced and validated before dispatch.

Accepted forms:

- `number` — Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies.
- `string` matching `^\{\{\w+\}\}$` — A whole-value workflow variable placeholder. See https://ctrlyoke.dev/docs/workflows/variables#where-substituted.

### `shell` {#end-condition-shell}

- **Type:** `string`

Pin the shell that runs this script's inline text. Used only when `script` is inline text rather than a path to a script file with a known extension. Free-form executable name or path, e.g. "pwsh", "bash", "cmd". Overrides the `terminal.shellExecutable` setting for this one script; falls back to it, then platform auto-detect, when omitted. Variable substitution: step text accepts <code v-pre>{{name}}</code> and resolves at dispatch; unresolved placeholders fail before execution.

### `operator` {#end-condition-operator}

- **Type:** `"eq" | "ne" | "contains" | "notContains" | "gte" | "gt" | "lte" | "lt" | "matches" | "isEmpty" | "isNotEmpty"` or `string`

How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors. A whole-value <code v-pre>{{name}}</code> placeholder is coerced and validated before dispatch.

Accepted forms:

- `"eq" | "ne" | "contains" | "notContains" | "gte" | "gt" | "lte" | "lt" | "matches" | "isEmpty" | "isNotEmpty"` — How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors.
- `string` matching `^\{\{\w+\}\}$` — A whole-value workflow variable placeholder. See https://ctrlyoke.dev/docs/workflows/variables#where-substituted.

### `expected` {#end-condition-expected}

- **Type:** `string` or `number`

Value the compare source is compared against. Omit it to pass when the script exits 0 — there is no boolean form, and 'true'/'false' are not accepted as exit-code values. Omitting it while `compareSource` or `operator` states a comparison is allowed but ignores that comparison and still falls back to exit code 0; the dashboard flags this as a warning rather than refusing the workflow. Variable substitution: step text accepts <code v-pre>{{name}}</code> and resolves at dispatch; unresolved placeholders fail before execution.

### `ignoreCase` {#end-condition-ignorecase}

- **Type:** `boolean` or `string`

Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false. A whole-value <code v-pre>{{name}}</code> placeholder is coerced and validated before dispatch.

Accepted forms:

- `boolean` — Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false.
- `string` matching `^\{\{\w+\}\}$` — A whole-value workflow variable placeholder. See https://ctrlyoke.dev/docs/workflows/variables#where-substituted.

### `maxRetries` {#end-condition-maxretries}

- **Type:** `-1` or `integer` or `string`

Maximum number of retry attempts. `-1` means unlimited. 0 means no retries by default, or 1-100 for a specific limit. When onPass or onFail is 'retry' and this field is omitted, one retry is allowed. A whole-value <code v-pre>{{name}}</code> placeholder is coerced and validated before dispatch.

Accepted forms:

- `-1` or `integer` — Maximum number of retry attempts. `-1` means unlimited. 0 means no retries by default, or 1-100 for a specific limit. When onPass or onFail is 'retry' and this field is omitted, one retry is allowed.
- `string` matching `^\{\{\w+\}\}$` — A whole-value workflow variable placeholder. See https://ctrlyoke.dev/docs/workflows/variables#where-substituted.

### `retryPrompt` {#end-condition-retryprompt}

- **Type:** `string`

Template for retry prompt. Supports $preCondition:&lt;field> and $endCondition:&lt;field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource). $preCondition:\* works in the step and retry prompts; $endCondition:\* is only available in the retry prompt.

### `passRetryPrompt` {#end-condition-passretryprompt}

- **Type:** `string`

Template for the prompt sent after the end condition passes and onPass is 'retry'. Supports $preCondition:&lt;field> and $endCondition:&lt;field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource); both prefixes are substituted on a pass retry. If omitted, the step's own prompt is re-sent.

### `resumeSessionOnRetry` {#end-condition-resumesessiononretry}

- **Type:** `boolean`

Whether retries continue in the same session. Default: true (retries resume the existing session for context continuity). Set to false to start a fresh session for each retry.

### `onPass` {#end-condition-onpass}

- **Type:** `"continue" | "retry" | "stopWorkflow"` or `string`

What to do when the end condition passes. 'continue': advance to the next step (default). 'retry': re-run the step's prompt while the condition keeps passing, up to maxRetries; exhausting the retries advances to the next step. A failure during the loop is handled by onFail. 'stopWorkflow': halt execution immediately. A whole-value <code v-pre>{{name}}</code> placeholder is coerced and validated before dispatch.

Accepted forms:

- `"continue" | "retry" | "stopWorkflow"` — What to do when the end condition passes. 'continue': advance to the next step (default). 'retry': re-run the step's prompt while the condition keeps passing, up to maxRetries; exhausting the retries advances to the next step. A failure during the loop is handled by onFail. 'stopWorkflow': halt execution immediately.
- `string` matching `^\{\{\w+\}\}$` — A whole-value workflow variable placeholder. See https://ctrlyoke.dev/docs/workflows/variables#where-substituted.

### `onFail` {#end-condition-onfail}

- **Type:** `"continue" | "retry" | "stopWorkflow"` or `string`

What to do when end condition fails. 'retry': re-run the AI prompt (up to maxRetries times); if retryPrompt is omitted, a fallback prompt includes the expected and actual values and script output. When maxRetries is omitted, one retry is allowed. 'continue': advance to the next step even if validation fails. 'stopWorkflow': halt execution at the first failure, even when retryPrompt is set. When onFail is omitted, a retryPrompt with a non-zero maxRetries (on the condition or in defaults.endCondition.maxRetries) retries before stopping; without one the workflow stops. An explicit onFail always wins over retryPrompt. A whole-value <code v-pre>{{name}}</code> placeholder is coerced and validated before dispatch.

Accepted forms:

- `"continue" | "retry" | "stopWorkflow"` — What to do when end condition fails. 'retry': re-run the AI prompt (up to maxRetries times); if retryPrompt is omitted, a fallback prompt includes the expected and actual values and script output. When maxRetries is omitted, one retry is allowed. 'continue': advance to the next step even if validation fails. 'stopWorkflow': halt execution at the first failure, even when retryPrompt is set. When onFail is omitted, a retryPrompt with a non-zero maxRetries (on the condition or in defaults.endCondition.maxRetries) retries before stopping; without one the workflow stops. An explicit onFail always wins over retryPrompt.
- `string` matching `^\{\{\w+\}\}$` — A whole-value workflow variable placeholder. See https://ctrlyoke.dev/docs/workflows/variables#where-substituted.

## Condition presets {#condition-presets}

Author-defined condition preset available to MCP steps.

Also includes every field from [Shared script fields](#script-fields).

### `description` {#condition-presets-description}

- **Type:** `string`

Help text shown with the preset in the dashboard and listed for agents in workflow\_status. It is not part of the condition: a step that uses the preset, or a condition copied from it, does not carry it.

### `mcp` {#condition-presets-mcp}

- **Type:** `boolean`
- **Default:** `true`

Whether agents may use this preset.

### `usedAs` {#condition-presets-usedas}

- **Type:** `"endCondition" | "preCondition" | "any"`
- **Required:** yes

Where this preset may be used: endCondition, preCondition, or any (end condition, pre-condition, or script step).

### `script` {#condition-presets-script}

- **Type:** `string`
- **Required:** yes

Shell command or path to script. Relative paths are checked in this order: execution directory, workspace root, `.ctrlyoke/`, then `~/.ctrlyoke/scripts/`.

### `env` {#condition-presets-env}

- **Type:** map of `string`

Environment map consumed by the script process. Secret references are allowed only as ${secret:NAME} values.

### `compareSource` {#condition-presets-comparesource}

- **Type:** `"stdout" | "stderr" | "exitCode"` or `string`

Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison. A whole-value <code v-pre>{{name}}</code> placeholder is coerced and validated before dispatch.

Accepted forms:

- `"stdout" | "stderr" | "exitCode"` — Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison.
- `string` matching `^\{\{\w+\}\}$` — A whole-value workflow variable placeholder. See https://ctrlyoke.dev/docs/workflows/variables#where-substituted.

### `returns` {#condition-presets-returns}

- **Type:** removed

Removed — renamed to `expected`, and 'true'/'false' are no longer mapped onto exit codes. Omit it entirely to pass on exit code 0.

### `timeoutSec` {#condition-presets-timeoutsec}

- **Type:** `number` or `string`

Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies. A whole-value <code v-pre>{{name}}</code> placeholder is coerced and validated before dispatch.

Accepted forms:

- `number` — Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies.
- `string` matching `^\{\{\w+\}\}$` — A whole-value workflow variable placeholder. See https://ctrlyoke.dev/docs/workflows/variables#where-substituted.

### `shell` {#condition-presets-shell}

- **Type:** `string`

Pin the shell that runs this script's inline text. Used only when `script` is inline text rather than a path to a script file with a known extension. Free-form executable name or path, e.g. "pwsh", "bash", "cmd". Overrides the `terminal.shellExecutable` setting for this one script; falls back to it, then platform auto-detect, when omitted. Variable substitution: step text accepts <code v-pre>{{name}}</code> and resolves at dispatch; unresolved placeholders fail before execution.

### `operator` {#condition-presets-operator}

- **Type:** `"eq" | "ne" | "contains" | "notContains" | "gte" | "gt" | "lte" | "lt" | "matches" | "isEmpty" | "isNotEmpty"` or `string`

How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors. A whole-value <code v-pre>{{name}}</code> placeholder is coerced and validated before dispatch.

Accepted forms:

- `"eq" | "ne" | "contains" | "notContains" | "gte" | "gt" | "lte" | "lt" | "matches" | "isEmpty" | "isNotEmpty"` — How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors.
- `string` matching `^\{\{\w+\}\}$` — A whole-value workflow variable placeholder. See https://ctrlyoke.dev/docs/workflows/variables#where-substituted.

### `expected` {#condition-presets-expected}

- **Type:** `string` or `number`

Value the compare source is compared against. Omit it to pass when the script exits 0 — there is no boolean form, and 'true'/'false' are not accepted as exit-code values. Omitting it while `compareSource` or `operator` states a comparison is allowed but ignores that comparison and still falls back to exit code 0; the dashboard flags this as a warning rather than refusing the workflow. Variable substitution: step text accepts <code v-pre>{{name}}</code> and resolves at dispatch; unresolved placeholders fail before execution.

### `ignoreCase` {#condition-presets-ignorecase}

- **Type:** `boolean` or `string`

Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false. A whole-value <code v-pre>{{name}}</code> placeholder is coerced and validated before dispatch.

Accepted forms:

- `boolean` — Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false.
- `string` matching `^\{\{\w+\}\}$` — A whole-value workflow variable placeholder. See https://ctrlyoke.dev/docs/workflows/variables#where-substituted.

### `maxRetries` {#condition-presets-maxretries}

- **Type:** `-1` or `integer` or `string`

Maximum number of retry attempts. `-1` means unlimited. 0 means no retries by default, or 1-100 for a specific limit. When onPass or onFail is 'retry' and this field is omitted, one retry is allowed. A whole-value <code v-pre>{{name}}</code> placeholder is coerced and validated before dispatch. Only allowed when usedAs is endCondition.

Accepted forms:

- `-1` or `integer` — Maximum number of retry attempts. `-1` means unlimited. 0 means no retries by default, or 1-100 for a specific limit. When onPass or onFail is 'retry' and this field is omitted, one retry is allowed.
- `string` matching `^\{\{\w+\}\}$` — A whole-value workflow variable placeholder. See https://ctrlyoke.dev/docs/workflows/variables#where-substituted.

### `retryPrompt` {#condition-presets-retryprompt}

- **Type:** `string`

Template for retry prompt. Supports $preCondition:&lt;field> and $endCondition:&lt;field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource). $preCondition:\* works in the step and retry prompts; $endCondition:\* is only available in the retry prompt. Only allowed when usedAs is endCondition.

### `passRetryPrompt` {#condition-presets-passretryprompt}

- **Type:** `string`

Template for the prompt sent after the end condition passes and onPass is 'retry'. Supports $preCondition:&lt;field> and $endCondition:&lt;field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource); both prefixes are substituted on a pass retry. If omitted, the step's own prompt is re-sent. Only allowed when usedAs is endCondition.

### `resumeSessionOnRetry` {#condition-presets-resumesessiononretry}

- **Type:** `boolean`

Whether retries continue in the same session. Default: true (retries resume the existing session for context continuity). Set to false to start a fresh session for each retry. Only allowed when usedAs is endCondition.

### `onPass` {#condition-presets-onpass}

- **Type:** `"continue" | "retry" | "skipPrompt" | "stopWorkflow"`

Action on pass: continue or stopWorkflow for any; retry is also allowed for endCondition, and skipPrompt for preCondition. Default: continue.

### `onFail` {#condition-presets-onfail}

- **Type:** `"continue" | "retry" | "skipPrompt" | "stopWorkflow"`

Action on failure: continue or stopWorkflow for any; retry is also allowed for endCondition, and skipPrompt for preCondition. Required for any because defaults differ by use; otherwise the condition kind supplies its default.

### `params` {#condition-presets-params}

- **Type:** `string[]`

Environment-variable names whose values MCP agents may supply when attaching this preset. Not substituted: Parameter names are an author-only contract with condition presets.

## Step presets {#step-presets}

A reusable queue step. A step can be copied from it or stay linked to it with `{ preset, params? }`; a linked step resolves against the map of the definition it is written in and picks up changes to the preset until it starts.

### `description` {#step-presets-description}

- **Type:** `string`

Help text shown when choosing the preset.

### `params` {#step-presets-params}

- **Type:** map of `{ type?, description?, default?, … }`

Declared placeholders filled when the step is copied or a linked step is expanded; a parameter without a default is required. Prompt presets substitute params in prompt text and names. Script presets substitute params in existing inline env values or script reference params; inline params with no matching env placeholder become env entries. A name is a letter followed by letters, digits or underscores, so it is also a valid environment variable name for an inline script preset.

### `params.*.type` {#step-presets-params-items-type}

- **Type:** `"text" | "file" | "directory" | "select"`

Control used to collect this parameter when the preset is copied.

### `params.*.description` {#step-presets-params-items-description}

- **Type:** `string`

Help text shown below the variable control.

### `params.*.default` {#step-presets-params-items-default}

- **Type:** `string`

Initial value used when the user leaves the variable unchanged.

### `params.*.options` {#step-presets-params-items-options}

- **Type:** `string[]`
- **Constraints:** at least 1 item(s)

Available values for a select variable.

### `params.*.multiline` {#step-presets-params-items-multiline}

- **Type:** `boolean`

Render a text variable as a multiline input.

### `mcp` {#step-presets-mcp}

- **Type:** `boolean`
- **Default:** `true`

Whether agents may use this preset.

### `conditions` {#step-presets-conditions}

- **Type:** map of [Condition presets](#condition-presets)

Condition presets carried into the workflow when the step is copied.

### `step` {#step-presets-step}

- **Type:** [Prompt step](#prompt-step) or [Script step](#script-step) or [Sub-workflow step](#sub-workflow-step)
- **Required:** yes

The queue step the preset stands for. It cannot itself be a linked step: no preset refers to another.

## Linked step {#linked-step}

A step linked to a step preset: `{ preset, params? }` plus optional display fields. ctrlyoke expands it into the preset's step when it loads the workflow, and an edit to the preset reaches every linked step that has not started yet, including the pending steps of a run in progress. Once a step starts it keeps what it ran. To change anything but the display fields for one step, unlink it. A reference that names no preset in its map, or lacks a required param, loads as an unfinished step.

### `preset` {#linked-step-preset}

- **Type:** `string`
- **Constraints:** pattern `^[A-Za-z][A-Za-z0-9_-]*$`

Name of a step preset in the `stepPresets` map of the definition this step is written in: the workflow's own map for a queue step, a parallel member or the `finalStep`, a multi-step inline workflow's own map for a step inside it, and the containing workflow's map for a single-step inline workflow. There is no fallback to the preset library or the built-ins. The step takes everything except `name`, `enabled` and `color` from the preset, and picks up a change to the preset until it starts. Not substituted: This structural field or identity value stays as authored.

### `params` {#linked-step-params}

- **Type:** map of `string`

Values for the preset's declared params, substituted into its prompt text and name (a prompt preset) or its env (a script preset). A declared param without a default is required. Not substituted: The values flow into the preset's prompt text or env, where the usual rules apply.

### `name` {#linked-step-name}

- **Type:** `string`
- **Constraints:** at most 100 characters

Display label for this step, overriding the preset's.

### `enabled` {#linked-step-enabled}

- **Type:** `boolean` or `string`

When false, the step stays in the workflow but never executes. Overrides the preset's.

Accepted forms:

- `boolean` — Whether this step executes. When omitted, the step is enabled. Set to false to keep the step in the workflow but skip execution.
- `string` matching `^\{\{\w+\}\}$` — A whole-value workflow variable placeholder. See https://ctrlyoke.dev/docs/workflows/variables#where-substituted.

### `color` {#linked-step-color}

- **Type:** `string`
- **Constraints:** pattern `^#[0-9a-fA-F]{6}$`

Identity colour for this step, overriding the preset's.

## Condition reference {#condition-reference}

A reference to a preset declared in this workflow's conditions map.

### `use` {#condition-reference-use}

- **Type:** `string`
- **Required:** yes
- **Constraints:** at least 1 character(s)

Name of the workflow condition preset.

### `params` {#condition-reference-params}

- **Type:** map of `string`

Values for the preset's declared environment parameters.

### `retryPrompt` {#condition-reference-retryprompt}

- **Type:** `string`

Template for retry prompt. Supports $preCondition:&lt;field> and $endCondition:&lt;field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource). $preCondition:\* works in the step and retry prompts; $endCondition:\* is only available in the retry prompt.

### `passRetryPrompt` {#condition-reference-passretryprompt}

- **Type:** `string`

Template for the prompt sent after the end condition passes and onPass is 'retry'. Supports $preCondition:&lt;field> and $endCondition:&lt;field> for condition output fields (stdout, stderr, exitCode, actual, expected, compareSource); both prefixes are substituted on a pass retry. If omitted, the step's own prompt is re-sent.

### `maxRetries` {#condition-reference-maxretries}

- **Type:** `-1` or `integer` or `string`

Maximum number of retry attempts. `-1` means unlimited. 0 means no retries by default, or 1-100 for a specific limit. When onPass or onFail is 'retry' and this field is omitted, one retry is allowed. A whole-value <code v-pre>{{name}}</code> placeholder is coerced and validated before dispatch.

Accepted forms:

- `-1` or `integer` — Maximum number of retry attempts. `-1` means unlimited. 0 means no retries by default, or 1-100 for a specific limit. When onPass or onFail is 'retry' and this field is omitted, one retry is allowed.
- `string` matching `^\{\{\w+\}\}$` — A whole-value workflow variable placeholder. See https://ctrlyoke.dev/docs/workflows/variables#where-substituted.

## Shared script fields {#script-fields}

Shared script execution properties used by endCondition, preCondition, and scriptStep.

### `script` {#script-fields-script}

- **Type:** `string`
- **Required:** yes

Shell command or path to script. Relative paths are checked in this order: execution directory, workspace root, `.ctrlyoke/`, then `~/.ctrlyoke/scripts/`.

### `env` {#script-fields-env}

- **Type:** map of `string`

Environment map consumed by the script process. Secret references are allowed only as ${secret:NAME} values.

### `compareSource` {#script-fields-comparesource}

- **Type:** `"stdout" | "stderr" | "exitCode"` or `string`

Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison. A whole-value <code v-pre>{{name}}</code> placeholder is coerced and validated before dispatch.

Accepted forms:

- `"stdout" | "stderr" | "exitCode"` — Which output the comparison reads. Default: 'exitCode'. 'stdout'/'stderr' compare the trimmed text; 'exitCode' compares the numeric exit code. There is no implicit clean-exit requirement layered onto a text comparison.
- `string` matching `^\{\{\w+\}\}$` — A whole-value workflow variable placeholder. See https://ctrlyoke.dev/docs/workflows/variables#where-substituted.

### `returns` {#script-fields-returns}

- **Type:** removed

Removed — renamed to `expected`, and 'true'/'false' are no longer mapped onto exit codes. Omit it entirely to pass on exit code 0.

### `timeoutSec` {#script-fields-timeoutsec}

- **Type:** `number` or `string`

Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies. A whole-value <code v-pre>{{name}}</code> placeholder is coerced and validated before dispatch.

Accepted forms:

- `number` — Timeout in seconds. When omitted, the `execution.scriptTimeoutSec` setting applies.
- `string` matching `^\{\{\w+\}\}$` — A whole-value workflow variable placeholder. See https://ctrlyoke.dev/docs/workflows/variables#where-substituted.

### `shell` {#script-fields-shell}

- **Type:** `string`

Pin the shell that runs this script's inline text. Used only when `script` is inline text rather than a path to a script file with a known extension. Free-form executable name or path, e.g. "pwsh", "bash", "cmd". Overrides the `terminal.shellExecutable` setting for this one script; falls back to it, then platform auto-detect, when omitted. Variable substitution: step text accepts <code v-pre>{{name}}</code> and resolves at dispatch; unresolved placeholders fail before execution.

### `operator` {#script-fields-operator}

- **Type:** `"eq" | "ne" | "contains" | "notContains" | "gte" | "gt" | "lte" | "lt" | "matches" | "isEmpty" | "isNotEmpty"` or `string`

How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors. A whole-value <code v-pre>{{name}}</code> placeholder is coerced and validated before dispatch.

Accepted forms:

- `"eq" | "ne" | "contains" | "notContains" | "gte" | "gt" | "lte" | "lt" | "matches" | "isEmpty" | "isNotEmpty"` — How the compare source is compared against `expected`. Default: 'eq' (whole-value literal match on trimmed text; numeric when compareSource is exitCode). 'contains'/'notContains' are substring tests. 'gte'/'gt'/'lte'/'lt' are numeric and fail when either side is not a number. 'matches' treats `expected` as an unanchored regular expression — add ^ and $ to require a full match. Every `matches` comparison runs in a worker bounded by `execution.regexTimeoutSec`; a timeout is an evaluation error handled by `errorBehavior`. 'isEmpty'/'isNotEmpty' take no `expected`. Use word tokens such as `gte` and `ne`; `operator: >=` and `operator: !=` are YAML parse errors.
- `string` matching `^\{\{\w+\}\}$` — A whole-value workflow variable placeholder. See https://ctrlyoke.dev/docs/workflows/variables#where-substituted.

### `expected` {#script-fields-expected}

- **Type:** `string` or `number`

Value the compare source is compared against. Omit it to pass when the script exits 0 — there is no boolean form, and 'true'/'false' are not accepted as exit-code values. Omitting it while `compareSource` or `operator` states a comparison is allowed but ignores that comparison and still falls back to exit code 0; the dashboard flags this as a warning rather than refusing the workflow. Variable substitution: step text accepts <code v-pre>{{name}}</code> and resolves at dispatch; unresolved placeholders fail before execution.

### `ignoreCase` {#script-fields-ignorecase}

- **Type:** `boolean` or `string`

Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false. A whole-value <code v-pre>{{name}}</code> placeholder is coerced and validated before dispatch.

Accepted forms:

- `boolean` — Compare text case-insensitively. Applies only to eq/ne/contains/notContains. Default: false.
- `string` matching `^\{\{\w+\}\}$` — A whole-value workflow variable placeholder. See https://ctrlyoke.dev/docs/workflows/variables#where-substituted.

## Error behavior {#error-behavior}

Policy for internal errors in any step phase, including pre-conditions, prompts/harnesses, end-conditions, and script steps. Worktree setup is outside this policy: setup runs before any step is in flight, so a non-succeeded setup blocks the worktree and the next Run is the recovery gesture.

### `onError` {#error-behavior-onerror}

- **Type:** `"stopWorkflow" | "retry" | "retryPhase" | "continue"` or `string`
- **Required:** yes

What to do when a step phase cannot run or otherwise encounters an internal error. 'stopWorkflow': fail the step and stop the workflow (default). 'retry': re-run the whole step from its pre-condition, starting a fresh harness session; a harness error while sending an end-condition retry prompt also restarts the whole step. 'retryPhase': re-run only the phase that errored — an errored end-condition re-runs just its script against the existing response without another AI call, and a failed prompt is re-sent in a fresh harness session without re-running the pre-condition; if an end-condition retry prompt send fails, that retry prompt is resent in the existing session when available, otherwise a fresh session. For pre-conditions and script steps, retryPhase behaves like retry. 'continue': proceed as if the phase had not errored and record a warning. Each phase keeps its own retry count. A whole-value <code v-pre>{{name}}</code> placeholder is coerced and validated before dispatch.

Accepted forms:

- `"stopWorkflow" | "retry" | "retryPhase" | "continue"` — What to do when a step phase cannot run or otherwise encounters an internal error. 'stopWorkflow': fail the step and stop the workflow (default). 'retry': re-run the whole step from its pre-condition, starting a fresh harness session; a harness error while sending an end-condition retry prompt also restarts the whole step. 'retryPhase': re-run only the phase that errored — an errored end-condition re-runs just its script against the existing response without another AI call, and a failed prompt is re-sent in a fresh harness session without re-running the pre-condition; if an end-condition retry prompt send fails, that retry prompt is resent in the existing session when available, otherwise a fresh session. For pre-conditions and script steps, retryPhase behaves like retry. 'continue': proceed as if the phase had not errored and record a warning. Each phase keeps its own retry count.
- `string` matching `^\{\{\w+\}\}$` — A whole-value workflow variable placeholder. See https://ctrlyoke.dev/docs/workflows/variables#where-substituted.

### `maxRetries` {#error-behavior-maxretries}

- **Type:** `integer` or `string`

Maximum retry attempts when onError is retry or retryPhase. When omitted, one retry is allowed. A whole-value <code v-pre>{{name}}</code> placeholder is coerced and validated before dispatch.

Accepted forms:

- `integer` — Maximum retry attempts when onError is retry or retryPhase. When omitted, one retry is allowed.
- `string` matching `^\{\{\w+\}\}$` — A whole-value workflow variable placeholder. See https://ctrlyoke.dev/docs/workflows/variables#where-substituted.

### `retryDelaySec` {#error-behavior-retrydelaysec}

- **Type:** `number` or `string`

Delay before retrying, in seconds. A whole-value <code v-pre>{{name}}</code> placeholder is coerced and validated before dispatch.

Accepted forms:

- `number` — Delay before retrying, in seconds.
- `string` matching `^\{\{\w+\}\}$` — A whole-value workflow variable placeholder. See https://ctrlyoke.dev/docs/workflows/variables#where-substituted.

## Usage guard {#usage-guard}

The quota guard's settings: the pause threshold, whether to resume at the window's reset, and the harnesses to move a step to instead of pausing.

### `pauseAtPercentUsed` {#usage-guard-pauseatpercentused}

- **Type:** `integer`
- **Required:** yes
- **Default:** `90`
- **Constraints:** minimum 1 · maximum 100

Pause when a fresh quota window is at or above this percentage used.

### `resumeAtReset` {#usage-guard-resumeatreset}

- **Type:** `boolean`
- **Default:** `true`

The host that owns the run resumes it about a minute after the window resets.

### `fallbackHarnesses` {#usage-guard-fallbackharnesses}

- **Type:** array of [Harness IDs](#harness-ids)
- **Constraints:** at least 1 item(s)

Harnesses to move a step to instead of pausing, tried in order. A fallback is used only when it is not the step's own harness, is ready, has no fresh quota window at or above the threshold (missing or stale quota counts as room), and offers a model of the same family as the step's model, such as Copilot's `claude-opus-5.5` for Claude Code's `opus`. The first model of that family in the fallback's model list is used. A step with no model, or a model with no known family, never falls back, and a step that would resume a session never falls back. The move applies to that dispatch and its retries only; the workflow is not edited, and the step's run record shows the harness and model that ran. In a parallel group each member falls back on its own, and the group pauses if any member over the threshold can't. When no fallback qualifies, the run pauses.

## Prompt Markdown frontmatter {#prompt-file-frontmatter}

The optional YAML frontmatter block at the top of a `.prompt.md` file. ctrlyoke reads only the fields listed here and ignores any other key, so a prompt file written for another tool (for example a GitHub Copilot prompt file with `model`, `tools` or `agent`) still loads. The block is never sent to the harness, whether the file runs on its own or a step's `prompt` names it.

### `schemaVersion` {#prompt-file-frontmatter-schemaversion}

- **Type:** `integer`
- **Constraints:** minimum 1

Workflow definition format version. Absent means format 1. An older ctrlyoke refuses to load a file with a newer version. Not substituted: This structural field or identity value stays as authored.

### `name` {#prompt-file-frontmatter-name}

- **Type:** `string`

Workflow display name used when the file runs on its own (cut to 100 characters). If omitted, the file name without `.prompt.md` is used. It is display metadata only and is never sent to the harness. Not substituted: This structural field or identity value stays as authored.

### `description` {#prompt-file-frontmatter-description}

- **Type:** `string`

Short summary of the prompt. When the file runs on its own, it becomes the step's `name` in the dashboard (cut to 100 characters). It is display metadata only and is never sent to the harness.

## Worktree {#worktree}

Where the workflow runs: the working checkout or a Git worktree.

- **Type:** `false` or `true` or `string` or `{ mode: "managed", merge?, keep?, … }` or `{ mode: "named", branch, directory?, … }` or `{ use }`

Accepted forms:

- `false` — No worktree: the workflow runs directly in the ordinary workspace checkout, sharing it with your own edits.
- `true` — Managed-worktree shorthand.
- `string` — Named-worktree branch shorthand. The value must be a valid local Git branch name.
- `{ mode: "managed", merge?, keep?, … }` — Managed creates a throw-away worktree and branch per run and removes the directory when the workflow completes, leaving the branch for review; pick it for isolated runs you will not follow up on.
- `{ mode: "named", branch, directory?, … }` — Named targets a persistent worktree you own, which ctrlyoke never commits, merges, or removes; pick it for conversational workflows you will append to.
- `{ use }` — A reference to a preset declared in a `worktreePresets` map. It has no override fields: a worktree has no params or retry prompts, and overriding `base` or `setup` would be a copy of the preset; write the worktree out instead. Resolved where the worktree is prepared (run start for a root, child launch for a sub-workflow step), never when the file loads.

**When `mode` is `"managed"`:**

### `worktree.merge` {#worktree-managed-merge}

- **Type:** `boolean`

Merge the managed branch into the captured source checkout after the run. Not substituted: This structural field or identity value stays as authored.

### `worktree.keep` {#worktree-managed-keep}

- **Type:** `boolean`

Keeps the managed worktree directory after the run instead of removing it. Without it, appending a follow-up prompt recreates the directory from the branch; ignored files such as node\_modules are gone and the setup command runs again, so a long setup pays that cost on every append. Removing the directory also ends filesystem undo for that run. Not substituted: This structural field or identity value stays as authored.

### `worktree.base` {#worktree-managed-base}

- **Type:** `string`
- **Constraints:** at least 1 character(s)

Optional Git ref resolved to a commit when the worktree is created.

### `worktree.setup` {#worktree-managed-setup}

- **Type:** `string`

Optional setup command run after a new managed worktree is created. Setup is outside the step-scoped errorBehavior policy: it runs before any step is in flight, so a non-succeeded setup blocks the worktree and the next Run re-runs it; a succeeded outcome is skipped.

**When `mode` is `"named"`:**

### `worktree.branch` {#worktree-named-branch}

- **Type:** `string`
- **Required:** yes
- **Constraints:** at least 1 character(s)

Local Git branch name for the named worktree.

### `worktree.directory` {#worktree-named-directory}

- **Type:** `string`
- **Constraints:** at least 1 character(s) · pattern `^(?:~[/\\].*|/.*|[A-Za-z]:[/\\].*|\\\\.*|[^/\\]+)$`

Optional long-lived directory for this named worktree, so one directory can hold different branches over time. Use an absolute path, a ~-prefixed path, or a bare name with no slash or backslash; relative paths containing separators are rejected. A bare name reuses the registered linked worktree whose directory has that exact name (or the directory ctrlyoke derived for a branch of that name); otherwise ctrlyoke creates the directory as `<worktree root>/<name>`, with no hash suffix, or as `<worktrees.root>/<repository>-<hash>/<name>` when the shared `worktrees.root` setting is set. When `branch` differs from the branch the directory holds, ctrlyoke switches it only when it is clean and never switches it back. Omit to derive the directory from the branch.

### `worktree.base` {#worktree-named-base}

- **Type:** `string`
- **Constraints:** at least 1 character(s)

Optional Git ref resolved to a commit when the worktree is created.

### `worktree.setup` {#worktree-named-setup}

- **Type:** `string`

Optional setup command run in the named worktree at the start of every run, such as `npm ci` to pick up dependency changes since the last run. Resuming or continuing a run whose setup already succeeded does not run it again. Omit it for no setup. Setup is outside the step-scoped errorBehavior policy: it runs before any step is in flight, so a failed setup blocks the worktree and the next Run re-runs it.

## `worktree.use` {#worktree-use}

- **Type:** `string`
- **Required:** yes
- **Constraints:** pattern `^[A-Za-z][A-Za-z0-9_-]*$`

Name of a preset in the `worktreePresets` map that applies to this worktree. A root or a file-referenced child uses its own file's map; an inline child's root reference uses the map of the workflow that contains the inline definition. A name that is not defined fails the run (or the sub-workflow step) before any step runs; it never falls back to the plain checkout. Not substituted: This structural field or identity value stays as authored.

## Variables {#vars}

Workflow-level variable defaults for <code v-pre>{{varName}}</code> substitution. CLI --var key=value flags override these at runtime. Substituted at run start: defaults.worktree.base, defaults.worktree.branch, defaults.worktree.directory, harness, maxSteps, steps[].enabled, steps[].harness, worktree.base, worktree.branch, worktree.directory. Substituted at dispatch: defaults.worktree.setup, endCondition.compareSource, endCondition.env.\*, endCondition.ignoreCase, endCondition.maxRetries, endCondition.onFail, endCondition.onPass, endCondition.operator, endCondition.passRetryPrompt, endCondition.retryPrompt, endCondition.script, endCondition.timeoutSec, errorBehavior.maxRetries, errorBehavior.onError, errorBehavior.retryDelaySec, executionMode, hooks[].command, hooks[].env.\*, preCondition.compareSource, preCondition.env.\*, preCondition.ignoreCase, preCondition.onFail, preCondition.onPass, preCondition.operator, preCondition.script, preCondition.timeoutSec, priorContextDetail, resumeSession, scriptStep.env.\*, scriptStep.script, steps[].additionalArgs, steps[].agent, steps[].compareSource, steps[].errorBehavior.maxRetries, steps[].errorBehavior.onError, steps[].errorBehavior.retryDelaySec, steps[].executionMode, steps[].expected, steps[].ignoreCase, steps[].model, steps[].name, steps[].onFail, steps[].onPass, steps[].operator, steps[].priorContext.run, steps[].priorContext.workflow, steps[].prompt, steps[].sessionId, steps[].shell, steps[].skills[], steps[].timeoutSec, worktree.setup. Fields without a steps[] prefix (executionMode, errorBehavior.\*, preCondition.\*, endCondition.\* and the rest) are substituted in the effective value, so they cover a placeholder authored on a step, the finalStep, the workflow root or a settings default. Condition references substitute preCondition.params.\* and endCondition.params.\* as environment values, and their retry overrides use the endCondition fields listed above. A script step reference substitutes scriptStep.params.\* as environment values, like scriptStep.env.\*. Values are validated against the field schema after substitution. Excluded fields include approval and permission settings, MCP server definitions, condition preset contracts, vars themselves, and structural or identity fields.

- **Type:** map of `string`

## Hook entry {#hook-entry}

One user-defined hook in a `hooks` array.

### `event` {#hook-entry-event}

- **Type:** `"stop" | "sessionStart" | "preToolUse" | "postToolUse" | "userPromptSubmit" | "permissionRequest" | "notification" | "error"`
- **Required:** yes

Logical hook event. Unsupported events for the active harness are silently skipped. 'stop' maps to Stop (Claude/Qwen/Antigravity), Stop (Codex), agentStop (Copilot). 'notification' maps to Notification (Claude/Qwen), notification (Copilot), and is n/a for Codex/Antigravity/OpenCode.

### `command` {#hook-entry-command}

- **Type:** `string`
- **Required:** yes

Command to execute. Resolved relative to workspace root if not absolute.

### `env` {#hook-entry-env}

- **Type:** map of `string`

Each hook receives only its own env values, merged over the harness environment when it runs. These values are not added to the harness process environment, but are written to a per-step temp file readable by the local user, so they are not hidden from a model with shell access. Secret references are allowed only as ${secret:NAME} values.

### `timeoutSec` {#hook-entry-timeoutsec}

- **Type:** `integer`
- **Constraints:** minimum 1

Maximum time a user hook may run, in seconds. Applied by Copilot, Claude Code, Codex, Qwen Code, Antigravity, and OpenCode; harnesses that do not support per-hook timeouts use their own limit.

## MCP server entry {#mcp-server-entry}

User-defined MCP server configuration. Exactly one of `command` (stdio) or `url` (remote) must be set. The built-in `ctrlyoke` server is configured by its ID and can use `deniedTools` to disable selected built-in tools.

### `id` {#mcp-server-entry-id}

- **Type:** `string`
- **Required:** yes

Unique server identifier

### `description` {#mcp-server-entry-description}

- **Type:** `string`

Human-readable description shown in MCP Manager. ctrlyoke-only metadata — deliberately omitted by every harness export path so it never leaks an unrecognized key into an external tool's native config file.

### `command` {#mcp-server-entry-command}

- **Type:** `string`

Command to run the MCP server process (stdio servers, e.g. "npx" or "node")

### `args` {#mcp-server-entry-args}

- **Type:** `string[]`

Arguments to pass to the command (stdio servers only)

### `env` {#mcp-server-entry-env}

- **Type:** map of `string`

Environment variables for the server process (stdio servers only)

### `autoApprove` {#mcp-server-entry-autoapprove}

- **Type:** `boolean` or `string[]`

Tools to auto-approve from this MCP server: true = all tools, string[] = tool names. For Copilot CLI, server IDs must not match built-in permission kinds or contain whitespace, parentheses, or commas, and tool names must not contain parentheses or commas.

### `url` {#mcp-server-entry-url}

- **Type:** `string`

Remote endpoint URL for streamable-http or SSE servers (e.g. "https://mcp.example.com")

### `transport` {#mcp-server-entry-transport}

- **Type:** `"streamable-http" | "sse"`

Transport protocol for remote servers. Defaults to "streamable-http".

### `headers` {#mcp-server-entry-headers}

- **Type:** map of `string`

HTTP headers to send with every request (remote servers only, e.g. { "Authorization": "Bearer token" }). Secret references are allowed as ${secret:NAME} values.

### `deniedTools` {#mcp-server-entry-deniedtools}

- **Type:** `string[]`

Tool names from this server to deny at execution time. Use bare tool names without the mcp\_\_&lt;serverid>\_\_ prefix (e.g. ["append\_step"]). Translated to mcp\_\_&lt;id>\_\_&lt;tool> deny patterns and merged into the harness permission args. Supported on harnesses that accept tool deny patterns.

## Run source {#run-source}

Selects another workflow's completed run for `priorContext` imports.

### `workflow` {#run-source-workflow}

- **Type:** `string`
- **Required:** yes
- **Constraints:** at least 1 character(s)

The workflow to import from, in this workspace: its workflow key (Copy Workflow Key in the workflow list's context menu), its name, or its key without the timestamp suffix. Names are matched case-insensitively, and a name shared by several workflows is an error at execution, so use the key to be exact.

### `run` {#run-source-run}

- **Type:** `integer` or `string`

Which run of the workflow to import: its number, or its run reference. Omit it to use the workflow's latest completed run, which moves on as new runs complete. A run named here cannot be deleted while a workflow references it. A string placeholder resolves at dispatch and must become an integer or stable run reference.

Accepted forms:

- `integer` — The run's number, as shown in the run list.
- `string` matching `^(run-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z|\{\{\w+\}\})$` — The run's stable run reference. May also be one whole <code v-pre>{{name}}</code> placeholder, validated after substitution.

## Harness IDs {#harness-ids}

The harnesses a workflow or step can select.

- **Type:** `"copilot-cli" | "claude-cli" | "codex-cli" | "opencode-cli" | "qwen-cli" | "antigravity-cli"`

## Template metadata {#template-metadata}

Authoring metadata for a reusable workflow template. Removed when the template is instantiated.

### `name` {#template-metadata-name}

- **Type:** `string`

Display name shown in the template picker. Not substituted: This structural field or identity value stays as authored.

### `description` {#template-metadata-description}

- **Type:** `string`

Short explanation shown in the template picker.

### `author` {#template-metadata-author}

- **Type:** `string`

Who wrote the template, such as a GitHub handle. Shown in the community template gallery. Free text; ctrlyoke does not verify it.

### `tags` {#template-metadata-tags}

- **Type:** `string[]`

Short keywords for filtering the community template gallery, such as `review` or `testing`.

### `communityInstallFile` {#template-metadata-communityinstallfile}

- **Type:** `string`

Internal filename recorded when ctrlyoke installs this template from the community library.

### `conditions` {#template-metadata-conditions}

- **Type:** `string[]`

Names of built-in condition presets copied into the workflow. An authored preset of the same name takes precedence. Unknown names fail instantiation.

### `worktreePresets` {#template-metadata-worktreepresets}

- **Type:** `string[]`

Names of built-in worktree presets copied into the workflow. An authored preset of the same name takes precedence. Unknown names fail instantiation.

### `variables` {#template-metadata-variables}

- **Type:** map of [Template variable](#template-variable)

Metadata for placeholders used by this template, keyed by variable name.

### `stepPresets` {#template-metadata-steppresets}

- **Type:** `string[]`

Names of built-in step presets copied into the workflow. An authored preset of the same name takes precedence. Unknown names fail instantiation.

## Template variable {#template-variable}

One entry in `_templateMeta.variables`.

### `type` {#template-variable-type}

- **Type:** `"text" | "file" | "directory" | "select" | "harness" | "model"`

Control used to collect this variable in the template dialog. A `model` variable shows the models of the harness variable named by `harness`, beside that harness picker. Not substituted: This structural field or identity value stays as authored.

### `harness` {#template-variable-harness}

- **Type:** `string`
- **Constraints:** pattern `^[a-z][a-zA-Z0-9]*$`

For a `model` variable: the name of the `harness` variable whose models it offers. Changing that harness resets this model to the harness's default model.

### `fileFilter` {#template-variable-filefilter}

- **Type:** `string[]`

File-picker glob patterns used by file variables.

### `options` {#template-variable-options}

- **Type:** `string[]`
- **Constraints:** at least 1 item(s)

Available values for a select variable.

### `autoFillFilename` {#template-variable-autofillfilename}

- **Type:** `boolean`

Use the selected file or directory basename as the initial workflow name.

### `description` {#template-variable-description}

- **Type:** `string`

Help text shown below the variable control.

### `default` {#template-variable-default}

- **Type:** `string`

Initial value used when the user leaves the variable unchanged.

### `multiline` {#template-variable-multiline}

- **Type:** `boolean`

Render a text variable as a multiline input.

### `required` {#template-variable-required}

- **Type:** `boolean`

Require a non-blank value for this variable before creating a workflow.

### `allowEmpty` {#template-variable-allowempty}

- **Type:** `boolean`

Preserve an explicitly blank value as an empty string instead of using the default. Mutually exclusive with `required`.

## Template placeholder {#template-placeholder}

A template variable placeholder such as {harness}. Only accepted in authoring files that declare \_templateMeta.

- **Type:** `string`
- **Constraints:** pattern `^\{[a-z][a-zA-Z0-9]*\}$`
