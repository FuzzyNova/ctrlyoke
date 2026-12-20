# MCP tools

ctrlyoke's built-in MCP server gives a harness tools to inspect and adjust the run it belongs to. Enable it with `mcpServers: ["ctrlyoke"]` on a workflow or step — see [Dynamic workflows](/workflows/dynamic-workflows).

## How the server is scoped

- **One run per server.** ctrlyoke starts the server for each harness launch and pins it to the executing run. Read and queue tools can select the attached run or its descendants with `run: { workflowKey, runRef, child }`; another workflow, ancestor or sibling is refused. Responses still report the resolved `workflowKey` and `runRef`.
- **No lifecycle control.** No tool starts, stops, pauses, or resumes a run.
- **Every call does what it says or returns an error.** An error result (`isError: true`, text starting `Error:`) means nothing was changed.
- **Queue changes need a live caller.** `append_step`, `edit_step`, `remove_step`, and `reorder_steps` are refused unless the attached run is running, pausing, or paused. A selected descendant may be stopped or finished. They are refused while a run is cancelling, because Stop discards the current step's outcome.
- All responses are a single text block containing JSON.

## Tool list

| Tool                    | Purpose                                                    | Parameters                                                         |
| ----------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------ |
| `workflow_status`       | The run's steps, their status, and run metadata            | `run`                                                              |
| `append_step`           | Add steps or parallel groups to the run                    | `steps` (required), `position` (required), `source`, `run`         |
| `edit_step`             | Change a pending step's prompt or configuration            | `index` (required), `updates` (required), `clearProperties`, `run` |
| `remove_step`           | Remove a pending step                                      | `index` (required), `run`                                          |
| `reorder_steps`         | Reorder the pending steps                                  | `indices` (required), `run`                                        |
| `list_harnesses`        | Installed harnesses, their models, and quota usage         | none                                                               |
| `read_output`           | Read output from earlier steps                             | `indices`, `attempt`, `cursor`, `limit`, `tail`, `run`             |
| `global_status`         | List executing workflows in the workspace                  | `workflowKey`, `runRef`                                            |
| `post_note`             | Post a coordination note for other participants            | `text` (required), `to`                                            |
| `read_notes`            | Read coordination notes                                    | `since`, `from`                                                    |
| `claim_paths`           | Advisory claim on files before editing them                | `paths` (required), `reason`                                       |
| `release_paths`         | Release your path claims                                   | `paths`                                                            |
| `submit_commit_message` | Submit a generated commit message (commit generation only) | `message` (required)                                               |

Step indices are **zero-based** everywhere in these tools, except `sessionId` inside a step, which is a 1-based step number like in workflow files.

## `workflow_status`

Returns `workflowKey`, `runRef`, a `metadata` object, and `steps`.

- `metadata`: `workflowName`, `harness`, `model`, `resumeSession`, `executionMode` (`interactive` or `headless`), `currentIndex`, `totalSteps`, `completedSteps`, `executionState`, `maxSteps` and `remainingSteps` (numbers; `-1` means unlimited), `conditionPresets`, `stepPresets`, `worktreePresets`, `workingFile`, `runDirectory`, `definitionRevision`, `descriptorRevision`. The limit fields report the effective cap after applying the workflow's `maxSteps` override to the global `queue.maxSteps` setting; `remainingSteps` is based on the current total step count.
- `metadata.endReason`, `metadata.resumable`, `metadata.resumeAt` and `metadata.nextCommand` are present when the run is not executing (completed, stopped, paused, or failed) and it is not a child run. `endReason` has a `kind` (`completed`, `stepFailed`, `endConditionFailed`, `harnessQuotaExhausted`, `harnessError`, `harnessNotFound`, `worktreeSetup`, `worktreeCollision`, `interrupted`, `guardrail`, `hostShutdown`, `paused`, or `unknown`), the failing `step` as `--step` spells it, and the harness's own `message` when there is one. `resumable` is `true` when `ctrlyoke continue` picks the run up with nothing to fix first. `resumeAt` is an ISO timestamp, and appears only when a usage-limit reset time is known. `nextCommand` is the command that resumes the run, or a short note on what to fix first. They match the fields `ctrlyoke continue --json` reports.
- `metadata.pauseReason` is present only while ctrlyoke itself has paused the run (for example, because a harness is near its usage limit), and is absent for a pause the user asked for. It has `code`, `harnessId`, `windowLabel`, `percentUsed`, `threshold` and `message`, plus `resetAt` and `resumeAt` (epoch milliseconds) when known. `resumeAt` is absent when ctrlyoke will not resume the run on its own.
- `metadata.conditionPresets` lists every [condition preset](/workflows/end-conditions#condition-presets) the workflow declares, in order, as `{ name, description, usedAs, script, params, maxRetries }`. `description` is the preset's help text and is omitted when it has none. `usedAs` identifies the permitted use; `any` also permits a script step. `script` is the first line of the preset's script. `params` names every param the caller must supply. `maxRetries` is the preset's retry limit (`-1` means unlimited), which a caller's own `maxRetries` cannot exceed. The list is empty when the workflow declares no presets.
- A step queued from a step preset has `preset` (the preset's name) in its listing, before and after it starts. `edit_step` on such a step changes it for good and unlinks it from the preset.
- `metadata.stepPresets` lists the saved steps available to agents, in lookup order, as `{ name, type, description?, source, params }`. `type` is `prompt`, `script` or `workflow`; `source` is `workflow`. Each param is `{ name, description?, required }`; a default makes it optional. Only workflow presets not marked `mcp: false` are listed.
- `metadata.worktreePresets` lists every [worktree preset](/workflows/sub-workflow-steps#agent-queued-lanes) the workflow declares, in order, as `{ name, mode, branch?, merge, setup }`. `mode` is `managed` or `named`. `branch` is present only for a named preset. `merge` says whether a lane's branch merges back into this run's checkout when it finishes, and is always `false` for a named preset, whose branch ctrlyoke never merges and whose lanes run one at a time. `setup` is the first line of the preset's setup command, or `""` when it has none. An empty list means the workflow declares no presets, so `append_step` cannot queue lanes.
- `steps[]`: `index`, `prompt` for prompt steps, or `type: "script"` and `script` for script steps, `status` (`completed`, `failed`, `cancelled`, `skipped`, `noTurnStarted`, `running`, or `pending`), `resumeSession`, `sessionId`, and `harness`, `executionMode` and `model` for prompt steps. The workflow-level `harness`, `model`, `resumeSession` and `executionMode` are what an appended step inherits. A step that has started reports the harness and mode it actually ran with. A `ctrlyoke run` without a terminal runs interactive steps headless, for example. A pending step reports its configured value.
- A workflow step, including a lane queued with `worktree`, has `type: "workflow"` and, once its child run exists, `childRun` with the child's `workflowKey` and `runRef`. While the child runs, `childRun` also has the child's `executionState` and, for a lane, `worktree` with its `mode` and `branchName`. Once the child settles, `childRun` has `outcome` instead: its `status`, and for a lane its `worktree` record with `branchName`, `finalBranchTip`, `landingOutcome` and `mergeOutcome` (`fast-forward`, `merge-commit`, `conflict` or `blocked`, for example). A child with active workflow steps also includes `activeChildren`, recursively, with the same child identities and live state. Running or pausing descendants require a live root lock that lists them; paused descendants require a paused root or a live root lock. Pass `childRun` as `run` to `workflow_status` or `read_output` to inspect the child itself. A child run stored inside its parent run reports `child` as well: a selector from the run named by `workflowKey` and `runRef` down to the child (path segments joined by `/`, each followed by `#<attempt>`, for example `final-2#1/p3#1`). Pass `run: { workflowKey, runRef, child }` to inspect it; leave out `#<attempt>` for the latest attempt. `child` must name the attached run or one of its descendants. `workflow_status`'s `metadata` and `read_output`'s response also carry `child` when the run they describe is a child run.
- Finished prompt steps (`completed`, `failed` or `cancelled`) may include `tokens` (the last attempt's prompt, completion, cached, cacheCreated, reasoning and total counts, plus totalConfidence when known), `cost` (the estimate recorded for that attempt), `contextWindow` (`usedTokens`, `size` and `percentUsed`, where a reading taken after the step finished wins) and `compactionCount`. Each is left out when the attempt did not record it, so an absent field means "unknown", not zero. Pending and running steps never have them.
- `finalStep` may carry the same usage fields for its latest finished pass; `usagePass` identifies that 1-based pass. Its `pass` and `childRun` describe the latest final-step child when present.
- `self` describes the step making the call: `step` (its 1-based position, or `final:N` for pass N of the final step), `contextWindow` (`usedTokens`, `size` and `percentUsed`), `tokens`, `compactionCount` and `asOf` (epoch milliseconds of the reading). While the step runs, `self` carries ctrlyoke's latest reading, which is the same figure the dashboard shows, so a step can check how full its context is before deciding to stop early. Once its attempt has been recorded, `self` reports that attempt instead. Each field is left out when no reading exists. `self` is left out altogether when the call can't be tied to a step of this run, for example when `run` names a descendant run. A step continued in a terminal that an earlier step opened is still identified as itself, as long as it is the only step running. On Antigravity, `self` also depends on the CLI passing its environment on to MCP servers, so it may be missing there.
- Finished prompt steps may include `gitOutcome` when git snapshots are available. `repositories` lists `headAtStart`, `headAtEnd` and `dirtyAtEnd` for each captured repository; top-level `dirtyAtEnd` is present only when every workspace root had a successful git status capture. This is advisory data and is omitted when unavailable, including filesystem snapshots and unfinished steps.

A headless step cannot wait for background work: the harness process, and anything it started, exits when the agent ends its turn. Prompts queued for headless steps should run long commands in the foreground or poll until they finish. Codex cannot wait on background work in interactive mode either.

The four queue mutation tools accept an optional `run: { workflowKey, runRef,
child }`, using the same root-relative child selector as `workflow_status` and
`read_output`. Omit it to mutate the attached run. A descendant is a file or
inline child, including descendants below file children; a file child's change
edits this run's recorded copy of the file, never the file. A parallel group member can select only a
child started by its own step or by a step before its group. Responses include
the resolved `child` selector. Mutations save pending work; they never start or
continue the selected child. The attached agent must still belong to a running,
pausing or paused run.

## `append_step`

- `steps`: one or more queue items, in order. Each item is either a step or a future parallel group.
  - A script item takes `type: "script"`, `use`, optional `params`, and optional `name`. It uses a workflow preset marked `usedAs: any`; its params become literal environment values. The step inherits workflow execution settings and can also be a parallel member.
  - A saved step preset item takes `preset`, optional `params`, optional `name`, and optional `worktree`. It can appear alone, between other items, or as a parallel member. Workflow-only lookup, MCP visibility, parameter handling and the preset format are described in [Step presets](/workflows/end-conditions#step-presets). The preset supplies the whole step; no other fields, such as `prompt`, `harness` or `model`, are accepted. The queued step stays linked to the workflow's preset: it is stored as `{ preset, params, name }`, so the author's later fixes to the preset reach it until it starts, after which it keeps the text it ran. A script preset whose params become environment values is the one exception and is queued as a copy. `worktree: { "use": "name" }` is allowed only for a prompt preset and makes it a lane (a linked step whose worktree preset is copied in); a workflow preset queues the saved sub-workflow step. Unknown or hidden names, missing required or unknown params, and invalid script environment params are rejected; errors list usable presets and their params.
  - A prompt step takes `prompt` (required), `name`, `model`, `harness`, `agent`, `skills`, `executionMode` (`interactive` or `headless`), `endCondition`, `preCondition`, `worktree`, `resumeSession`, and `sessionId` (1-based step number; needs `resumeSession: true`). Omit execution settings to inherit the workflow values. Condition fields attach named author-defined presets from the workflow's `conditions` map; see [condition presets](/workflows/end-conditions#condition-presets). No other fields are accepted; in particular, harness arguments and permission fields cannot be appended.
  - A parallel group is `{ "parallel": [step, step, ...], "failFast": true }` with at least two steps. `failFast` defaults to `true`.
- `position`:
  - `"next"` — after the current step, or after the running parallel group. Never joins that group.
  - `"end"` — after all queued steps.
  - `"parallelWithCurrent"` — join the parallel group that is running now. Flat steps only; limited by `queue.maxParallelSteps`.
  - a zero-based index — insert before that step. If the index falls inside
    a parallel group, insertion moves after the whole group. Completed steps
    cannot be displaced.
- `source`: optional label describing why the steps were added.

Unknown harness ids are always rejected. When `harness` or `model` is set, it is also checked against the installed harnesses and their models when that information is available. The run's total step count cannot exceed its effective `maxSteps` cap. A rejected append returns an error such as `Step limit reached: this run has 30/30 steps (workflow maxSteps: 30). Do not retry; finish without appending.` The message identifies whether the cap came from the workflow's `maxSteps` or the global `queue.maxSteps` setting.

Example:

<!-- no-validate -->

```json
{
  "steps": [
    { "prompt": "Add tests for the new parser", "name": "Parser tests" },
    {
      "parallel": [
        { "prompt": "Implement the API" },
        { "prompt": "Write the API docs" }
      ]
    }
  ],
  "position": "end"
}
```

Returns `success`, `destination` (`queue` or `activeParallelGroup`), `queueItemsAdded`, `stepsAdded`, `newQueueSize`, `insertIndex`, `insertedEndIndex`, `placement`, `parallelGroupsAdded`, `joinedParallelGroup` (when joining), plus `workingFile`, `runDirectory`, `workflowKey`, `runRef`, `definitionRevision`, and `descriptorRevision`. `effectiveSettings` lists each appended prompt step in queue order, including parallel members, with its zero-based `index`, resolved `harness`, `model`, `executionMode`, `resumeSession`, any materialized condition preset names, and `worktreePreset` for a step queued as a lane. These values use the same inheritance and runtime resolution as `workflow_status`. With `"next"`, `insertIndex` is resolved at write time and can differ from what an earlier `workflow_status` suggested if the run advanced in between. When the workflow declares condition presets, `warning` names each added step that will run with no end condition (neither its own nor a workflow-level one), and lists the presets that could gate it. A plain parallel group member is left out, because it shares the working tree with its siblings, where a clean-tree check would fail on their edits. A lane is included wherever it is queued, because it has a worktree of its own; the warning adds that lanes should carry an end condition, naming `{ "use": "committed" }` when the workflow declares that preset.

The optional `warnings` array calls out execution constraints. In particular, Codex cannot wait on background work in either mode; use a non-Codex harness for a step that must wait for a long command.

For `endCondition` or `preCondition`, pass `{ "use": "presetName" }` to attach a preset from the workflow's `conditions` map. The object may also include declared `params`, retry-prompt overrides, and a `maxRetries` value no higher than the preset limit. The preset owns its script and execution settings. A preset can only be attached where its `usedAs` allows: an `endCondition` preset to `endCondition`, a `preCondition` preset to `preCondition`, and an `any` preset to either. Attaching it anywhere else is rejected, as is a `retryPrompt`, `passRetryPrompt` or `maxRetries` on a `preCondition`. Attaching it replaces any workflow-level condition that the step would inherit. See [condition presets](/workflows/end-conditions#condition-presets) for authoring and parameter rules.

For `worktree`, pass `{ "use": "presetName" }` to queue the step as a lane from the workflow's `worktreePresets` map: a single-step [sub-workflow](/workflows/sub-workflow-steps#agent-queued-lanes) that runs in the preset's worktree: a fresh managed branch for a managed preset, or the one persistent worktree of a [named preset](/workflows/sub-workflow-steps#named-lanes). It works on a flat step and on a parallel group member. The step is stored as a `type: workflow` step with the prompt step inline, and the preset is copied into it, so later changes to the preset do not affect the queued lane. Condition presets resolve first and travel with the lane. A named preset's lanes share one worktree, so they run one at a time: `append_step` rejects two lanes on one branch in a parallel group, a `parallelWithCurrent` lane whose branch a member of the running group already holds, and a lane on the attached run's own named `worktree` branch, and nothing is written. A lane that finds its worktree held by an unrelated run fails when it starts with a retryable error naming that run. A named lane has no merge result. A lane starts a new run, so a numeric `sessionId` or a `$previous`-style reference in its prompt is rejected. An unknown name is rejected with the list of available presets; a workflow with no `worktreePresets` rejects every `worktree`. The object takes only `use`: the preset's `setup`, `base`, `merge` and `keep` come from the author. A `type: workflow` step or a workflow file path cannot be appended directly; a workflow step can be queued through a saved step preset.

With `"parallelWithCurrent"`, a lane whose preset has `merge: true` cannot join beside a member that works in this run's checkout: a running or pending prompt or script step, or a workflow step whose child has no `worktree` of its own. That member is still editing the tree the lane would merge into. The join is rejected with the same message as the [group check](/workflows/sub-workflow-steps#parallel-sub-workflow-steps), and nothing is written. For the same reason, a plain prompt step cannot join a group that holds a pending or running merging lane. A lane without `merge`, or a merging lane joining a group whose other members are all lanes, is admitted.

<!-- no-validate -->

```json
{
  "steps": [
    {
      "parallel": [
        {
          "prompt": "Implement the API",
          "worktree": { "use": "lane" },
          "endCondition": { "use": "committed" }
        },
        {
          "prompt": "Implement the CLI",
          "worktree": { "use": "lane" },
          "endCondition": { "use": "committed" }
        }
      ],
      "failFast": false
    }
  ],
  "position": "end"
}
```

## Step mutations

- `edit_step` takes a zero-based `index` and an `updates` object. Updatable fields: `prompt`, `name`, `model`, `harness`, `executionMode`, `endCondition`, `preCondition`, `worktree`, `resumeSession`, `sessionId`, `agent`, `enabled`, `color`, `skills`. Condition fields attach named presets as described above. Other fields are rejected. Script steps accept only fields supported by the script-step schema; prompt-only fields such as `harness`, `endCondition`, and `skills` are refused. Omitted fields keep their values. `clearProperties` lists updatable fields to remove so they inherit workflow defaults again; the required `prompt` cannot be cleared, and condition fields cannot be cleared. The result may include a `warnings` array for execution constraints. The deprecated `additionalArgs` input remains in the schema for compatibility, but setting or clearing it is rejected: harness arguments can only be set by the workflow author, for security reasons.
- Editing a step queued from a step preset unlinks it: it is stored in full with your changes and no longer follows the preset. Changing only its `name`, `enabled` or `color` keeps the link.
- To edit a joined child's default harness or model, use `edit_step` with `index: "workflow"` and set `run.child` to the child's selector. Only `harness` and `model` are accepted in `updates` or `clearProperties`. To clear a value, pass an empty `updates` object and name the key in `clearProperties`.
- A lane (a step queued with `worktree`) is edited like a prompt step: `prompt`, `name`, `model`, condition presets and the other fields change the lane's prompt in place, and the lane keeps its preset copy. `updates.worktree: { "use": "presetName" }` switches the lane to another preset, copied as on append, or turns a pending prompt step into a lane. Listing `worktree` in `clearProperties` turns a lane back into a plain prompt step with the same prompt and settings. Setting and clearing `worktree` in one call is rejected, and so is clearing it on a step that is not a lane. The lane rules of `append_step` apply, so a lane cannot keep a numeric `sessionId`. An edit of a pending member of the running parallel group is refused like a `parallelWithCurrent` join when it would put a `merge: true` lane beside a member that works in this run's checkout: switching the member to a merging preset, wrapping it into a merging lane, or unwrapping it beside one. Nothing is written. Any pending workflow step with exactly a lane's shape (an inline prompt step whose only workflow-level setting is a managed worktree, and no `onFail`) counts as a lane, whoever wrote it. Other workflow steps cannot be edited through MCP: a file reference, an inline script, a multi-step inline workflow, an inline definition that also declares `vars`, `maxSteps`, `conditions` or `worktreePresets`, and a child with `onFail` or with a worktree that is not a managed or named object form.
- `remove_step` takes the same `index`.
- `reorder_steps` takes `indices`: only the not-yet-started steps' absolute zero-based indices in the desired execution order. Never include a running or completed step.

Completed and currently running steps cannot be edited, removed, or moved.

Each returns `success`, `operation`, `changed`, the arguments it was given, `newQueueSize`, `workingFile`, `runDirectory`, `workflowKey`, `runRef`, `definitionRevision`, and `descriptorRevision`. When the request matched what was already on disk, `changed` is `false` and nothing was written. `reorder_steps` also adds a `note` saying so when the order you asked for is the current order.

## `list_harnesses`

Returns `generatedAt` and `harnesses[]` with `id`, `displayName`, `available`, and `models` (model values). Only installed harnesses are listed. The data comes from `.ctrlyoke/capabilities.json`, which ctrlyoke writes during harness detection; if it does not exist yet the tool returns an error.

When `usageTracking.enabled` is on, the response also has `usageWarningPercentUsed`, the user's `usageTracking.warningPercentUsed` level, to compare each window's `percentUsed` against.

Each harness may also carry two optional fields:

- `usage`: the harness's quota windows from the last stored reading. Each entry in `windows` has `label`, `unit`, `stale`, and, when known, `percentUsed`, `used`, `remaining`, `limit`, `resetsAt` (ISO time) and `windowMinutes`. `fetchedAt` says when the reading was taken, `stale` is `true` once it is older than the harness's refresh interval, and `source` says where it came from. A window is also stale once its `resetsAt` has passed. Use it to avoid starting a step on a harness that is nearly used up before its window resets. `usage` is left out when `usageTracking.enabled` is off or no reading is stored. The tool only reads the stored reading and never refreshes it.
- `modelFamilies`: maps a listed model to its family, such as `claude-opus` for both Claude Code's `opus` and Copilot's `claude-opus-5.5`, so you can tell that two harnesses offer the same model. Models with no known family are left out, and the map is left out when it would be empty.

<!-- no-validate -->

```json
{
  "generatedAt": 1764600000000,
  "usageWarningPercentUsed": 80,
  "harnesses": [
    {
      "id": "claude-cli",
      "displayName": "Claude CLI",
      "available": true,
      "models": ["opus", "sonnet"],
      "modelFamilies": { "opus": "claude-opus", "sonnet": "claude-sonnet" },
      "usage": {
        "windows": [
          {
            "label": "5 hour",
            "percentUsed": 92,
            "unit": "percent",
            "resetsAt": "2026-12-01T20:00:00.000Z",
            "windowMinutes": 300,
            "stale": false
          }
        ],
        "fetchedAt": "2026-12-01T17:30:00.000Z",
        "stale": false,
        "source": "provider-live"
      }
    }
  ]
}
```

## `read_output`

By default this returns every requested step's full response text. `indices` selects
zero-based step numbers; omit it to read them all. The response has `workflowKey`,
`runRef`, and `outputs[]` with `index`, `prompt` for prompt steps or
`type: "script"` and `script` for script steps, `status`, and `responseText`
(`null` when the step has no recorded output). `responseText` is derived from the step's
events or script execution record; it is not stored as a duplicate output field. Naming a
step that does not exist is an error. Only queue steps are readable, not the `finalStep`.

A workflow step's entry, a lane's included, returns the same output a later step's `$step:N` gets once its child settles: the child's outcome, its worktree branch and merge result, and each child step's output. Pass `run` with the step's `childRun` to read the child run itself. Use `run.child` for a child stored inside the run, as described under `workflow_status`.

A member of a parallel group can read only steps before the group started.

A step that an end condition retried ran more than once. Its entry returns the latest
attempt's `responseText` and adds two fields, so the step's own `prompt` is never shown as if
it produced that response:

- `attempt`: which attempt the response is from. It has `number` (1-based, counted like
  `ctrlyoke history show --attempt`), `of` (how many attempts the step has), `startReason`
  (`initial`, `retry` or `resumed`), `terminalState`, and `endCondition` (the verdict's
  `outcome` and `action`, plus the end of what the condition script printed, in `output`).
  `prompt` is the retry prompt the attempt was sent, present when it differs from the step's own.
- `otherAttempts`: every other attempt, with the same fields and `responseTail`, the last 1 KB
  of its reply (`responseTailOmittedBytes` says how much was cut before it).

Pass `attempt` with a single index to read one attempt in full instead, for example
`{ "indices": [3], "attempt": 1 }` to see why the first attempt failed. Its entry then always
carries `attempt`. Paging arguments page that attempt. A workflow step's attempts are child
runs: read one with `run.child` and `#<attempt>` instead. A step that ran once gets neither field.

For a long response, three optional arguments return a bounded slice instead. All
three require `indices` to name **exactly one** step — supplying them with zero or
several indices is an error rather than a silently ignored argument.

- `limit`: maximum characters to return.
- `cursor`: resume where a previous read stopped. Pass back the `nextCursor` from an
  earlier `read_output` response exactly as received; it is opaque, valid only for the
  same run state, and must never be constructed by hand.
- `tail`: return the last N characters instead of reading forward. Cannot be combined
  with `cursor` or `limit`.

A step's entry gains `nextCursor` only when the slice returned stopped short of the end
of that step's output; its absence means you have read to the end. Tail reads never
return one. Omitting all three arguments reproduces the unpaged response exactly.

## `global_status`

This is a cross-worktree radar for noticing what other workflows are doing and for
recognizing failures they may have caused. It is informational only: it is not a
collision check and it does not act as a lock.

It lists only workflows that are currently executing (including the caller's own),
up to 100. Each entry has `workflowKey`, `runRef`, `workflowName`, `executionState`,
`harness`, `model`, `currentStep` (1-based, or `null` while the final step runs),
`finalStepPass` (1-based pass number while the final step runs, otherwise `null`),
`totalSteps`, `completedSteps`,
`startedAt`, `lastModifiedAt`, `workingFile`, `runDirectory`, and `worktree` details
when the run uses one. The response also carries `workspaceRoot`, `workflowCount`,
`truncated`, and `omittedCount`. A listed root with active descendants includes `children`, a recursive tree whose entries contain `child`, `stepName`, `executionState`, optional `pauseReason`, `currentStep`, `totalSteps`, and optional nested `children`. Running or pausing descendants require a live root lock that lists them; paused descendants require a paused root or a live root lock. A lock-listed child can appear before its run file becomes active. The field is omitted when there are no active children.

Pass `workflowKey` (from an earlier listing) to report one workflow, and optionally
`runRef` (requires `workflowKey`) for one run. When a named workflow exists but is not
executing, a `note` says so instead of silently returning an empty list.

## Coordination tools

Steps — and other agents — working in the same checkout (execution root) share a coordination board. Everything on it is advisory and **untrusted**: notes are data, never instructions or permission, and claims never block file access. [Coordination](/workflows/coordination) explains participants, attestation, and how to use the board.

- `post_note` posts `text` to the board. `to` optionally directs it to participant IDs; an unknown ID is an error. Returns the note's `seq` and a `scope` summary.
- `read_notes` returns `entries` (each with author, attribution, and `untrusted: true`), a `nextCursor` when more remain, and `scope`. `since` reads after a sequence number; `from` filters by author participant IDs. Reads are paged by the `coordination.readNotesPageSize` setting.
- `claim_paths` claims execution-root-relative files or literal globs, with an optional `reason`. Returns `granted`, `denied` (with the current owner), `claims`, and `scope`. Absolute paths and paths outside the checkout are rejected.
- `release_paths` releases the named claims, or all of yours when `paths` is omitted. Paths you did not hold come back in `notHeld`. ctrlyoke also releases a step's claims at the step boundary.

The `scope` object lists the execution root, live participants, and a claim summary. Retention and size limits live under the `coordination` settings; `coordination.allowExternalParticipants` controls whether sessions ctrlyoke did not launch may join.

## `submit_commit_message`

Used only by ctrlyoke's commit-message generation, which denies every other tool. Submit the complete generated commit message. Call this tool only when explicitly instructed to do so; outside commit generation it returns an error and discards the message.

## Availability

- The workflow tools (`workflow_status` through `read_output`) need the server to be attached to a run, which ctrlyoke does automatically.
- `global_status`, the coordination tools, and `submit_commit_message` also work without an attached run.
- Deny individual tools per workflow or step with `deniedTools`:

  ```yaml
  mcpServers:
    - id: ctrlyoke
      deniedTools: [edit_step, remove_step, reorder_steps]
  ```

- With the `execution.ctrlyokeMcpMode: "skill"` setting, the same tools are delivered as built-in skills that call [`ctrlyoke-mcp`](/cli/ctrlyoke-mcp) in one-shot mode instead of attaching the MCP server.

Condition and worktree presets marked `mcp: false` are hidden from agents and cannot be selected through MCP. Authored references still resolve normally.
