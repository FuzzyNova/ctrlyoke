# Variables

Workflow variables let you write a workflow once and change a few values per
run, such as a target directory, a ticket number or a model. Declare defaults
under `vars`, reference them as <code v-pre>{{name}}</code>, and override them
from the CLI with `--var`.

```yaml
vars:
  module: src/parser
  ticket: ABC-123

steps:
  - name: fix
    prompt: Fix ticket {{ticket}}. Keep changes inside @{{module}}/.

  - name: test
    type: script
    script: npm test -- {{module}}
```

```sh
ctrlyoke run fix-ticket.ctrlyoke.yaml --var ticket=ABC-456 --var module=src/lexer
```

## Declaring variables

`vars` is a workflow-level map of names to **string** values. It can only be
set at the workflow root, not on a step.

- Names may contain letters, digits and underscores (`^\w+$`).
- Names must be unique ignoring case: `Module` and `module` can't both be
  declared, because each variable is also exported as an upper-case environment
  variable (see [below](#environment-variables)).
- Quote values that YAML would otherwise read as a number or boolean, such as
  `"8080"` or `"true"`.

In the dashboard, edit them under **Variables** on the
[Definitions page](/workflows/properties-panel#definitions) of the workflow
properties panel.
**Bulk edit** takes several `name=value` lines at once.

## Where <code v-pre>{{name}}</code> is substituted {#where-substituted}

The policy table below is the complete set of fields where ctrlyoke replaces
<code v-pre>{{name}}</code>. Run-start fields resolve once, when a run starts
or continues, before any preflight. Dispatch fields resolve just before a step
or attempt runs; worktree setup resolves when the worktree is prepared.

A field without a `steps[]` prefix, such as `executionMode`,
`errorBehavior.maxRetries` or `endCondition.onFail`, is substituted in the
value the step inherits, so a placeholder works wherever that value is
authored: on the step, on `finalStep`, at the workflow root, or as a settings
default.

```yaml
vars:
  mode: headless
  retries: "2"

executionMode: "{{mode}}"
errorBehavior:
  onError: retry
  maxRetries: "{{retries}}"

steps:
  - prompt: Fix the failing test.
```

| Phase     | Fields                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Run start | `defaults.worktree.base`, `defaults.worktree.branch`, `defaults.worktree.directory`, `harness`, `maxSteps`, `steps[].enabled`, `steps[].harness`, `worktree.base`, `worktree.branch`, `worktree.directory`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Dispatch  | `defaults.worktree.setup`, `endCondition.compareSource`, `endCondition.env.*`, `endCondition.ignoreCase`, `endCondition.maxRetries`, `endCondition.onFail`, `endCondition.onPass`, `endCondition.operator`, `endCondition.passRetryPrompt`, `endCondition.retryPrompt`, `endCondition.script`, `endCondition.timeoutSec`, `errorBehavior.maxRetries`, `errorBehavior.onError`, `errorBehavior.retryDelaySec`, `executionMode`, `hooks[].command`, `hooks[].env.*`, `preCondition.compareSource`, `preCondition.env.*`, `preCondition.ignoreCase`, `preCondition.onFail`, `preCondition.onPass`, `preCondition.operator`, `preCondition.script`, `preCondition.timeoutSec`, `priorContextDetail`, `resumeSession`, `scriptStep.env.*`, `scriptStep.script`, `steps[].additionalArgs`, `steps[].agent`, `steps[].compareSource`, `steps[].errorBehavior.maxRetries`, `steps[].errorBehavior.onError`, `steps[].errorBehavior.retryDelaySec`, `steps[].executionMode`, `steps[].expected`, `steps[].ignoreCase`, `steps[].model`, `steps[].name`, `steps[].onFail`, `steps[].onPass`, `steps[].operator`, `steps[].priorContext.run`, `steps[].priorContext.workflow`, `steps[].prompt`, `steps[].sessionId`, `steps[].shell`, `steps[].skills[]`, `steps[].timeoutSec`, `worktree.setup` |

Authored condition references also substitute `preCondition.params.*` and
`endCondition.params.*` as environment values. End-condition reference
overrides use the retry prompt and `maxRetries` rules in the table.

A `value` field must contain one whole-value placeholder; ctrlyoke coerces its string to the field type and validates it against the workflow schema before the run-start side effects or step dispatch. Invalid dispatch values fail before the step starts an external process. Dispatch text fields resolve for each attempt. `expected` is substituted only
when authored as text; numeric values stay numeric. `sessionId` is substituted
only in its string form; numeric step references stay numeric. `priorContext.run`
must resolve to a run number or stable run reference. Execution labels use the
resolved name; the saved definition keeps its authored placeholder.

### When a substituted value is invalid {#substitution-failures}

A `value` field whose variable does not fit the field's type, or a
placeholder that names no variable in a field that requires one, is a
substitution failure. The message names the field, the variable and its
value, for example
`steps[2].timeoutSec: variable "timeout" is "soon", expected a number greater than 0.`

- **Run-start fields** fail the run start, or the continue, before anything
  else happens: no secret approval, runner lock, worktree or step.
- **Dispatch fields** fail the step before it does anything: no harness
  launch, script, hook or pre-condition. The failure appears on the step and
  in its output, and the step's effective `errorBehavior` decides what
  happens next, as for any other step error: `retry` and `retryPhase` retry
  the step up to `maxRetries` after `retryDelaySec`, `continue` marks the step
  failed and moves on, and `stopWorkflow` stops the run. Retrying only helps
  when the definition is edited meanwhile, because variables do not change
  during a run.
- If the failing field is part of `errorBehavior` itself, the next level is
  used instead: the workflow's `errorBehavior`, then the settings default,
  then the built-in default, which stops the run.
- A parallel group member that fails substitution fails on its own, under its
  own `errorBehavior`; the group's other members are not affected.
- `ctrlyoke run --dry-run` reports the same failures and exits with code 2.
  The dashboard's Dry Run lists them as blockers at the top of the preview,
  and leaves a blocked step out of the step list.

In the dashboard, a typed field (a picker, checkbox or limit) whose value is
a whole <code v-pre>{{name}}</code> shows it as a read-only
<code v-pre>{{name}} → value</code> chip with the current value from the
workflow's `vars`; **Clear** returns the field to its picker. Number fields
such as **Timeout** and **Max Retries** accept a typed
<code v-pre>{{name}}</code> as well as a number. Dry Run shows each
substituted value next to the field it fills, with the authored text beside
it.

### Not substituted

These values stay as authored so runtime behavior cannot drift from what was
approved or reviewed:

- `trustedExternalRoots` and `secrets`: approval is keyed to authored roots
  and secret grant names.
- `toolPermissions`, `sandbox`, and `sandboxMode`: permission posture must
  match the reviewed value.
- `mcpServers`: entries launch programs and carry authored secret grants.
- Condition preset parameter declarations and reference names stay literal.
  Parameter values supplied through MCP also stay literal.
- `vars`: variables are not recursively expanded.
- Structural and identity fields, including `type`, `parallel`, `failFast`,
  worktree `mode`/`merge`/`keep`, workflow names, map keys, `color`,
  schema metadata, runtime metadata, and bookkeeping fields, do not accept
  substitution.

The corresponding CLI help and schema description use the same field list.

### Placeholders that are left alone

- **Undefined names.** A <code v-pre>{{name}}</code> with no matching variable
  is left in the text as-is, and the run shows a warning naming the placeholder
  and the field it was found in. The step still runs, so a workflow that talks
  about <code v-pre>{{name}}</code> syntax in a prompt keeps working.
- **Fenced code blocks.** Nothing inside a fenced code block (` ``` `) in prompt
  text is substituted. Script and environment text is substituted inside
  fences too. Use a fence in a prompt when it needs to show literal syntax.
- **Inline code is not protected.** <code v-pre>`{{module}}`</code> in single
  backticks _is_ substituted. Scripts use backticks for command substitution,
  so authors deliberately put variables inside them.

The prompt editor highlights exactly the placeholders that will be substituted,
so what you see there matches what runs. The CLI warns on stderr when a `--var`
name appears in no workflow field; this warning does not fail the run.

### Variables can't create secret references

A variable value may not contain `${secret:`. A step whose substituted text
would gain a managed-secret reference from a variable fails before anything
runs. Reference secrets directly in `env` instead; see
[Secrets](/workflows/secrets).

## Overriding from the CLI

`ctrlyoke run` takes `--var key=value`, repeatable. A CLI value replaces the
workflow's own default for that name, and new names are added:

```sh
ctrlyoke run release.ctrlyoke.yaml --var version=2.4.0 --var channel=beta
```

Everything after the first `=` is the value, so values may contain `=`. A
missing `=` or an invalid name exits with code 2 before the run starts. See
[`ctrlyoke run`](/cli/ctrlyoke).

The overrides also reach every [sub-workflow](/workflows/sub-workflow-steps)
file the run launches, at any depth, and replace that file's own default the
same way.

## Environment variables {#environment-variables}

Every script ctrlyoke runs itself — script steps, pre-conditions, end
conditions and worktree setup — also gets each variable as an environment variable
named `CTRLYOKE_VAR_<NAME>`, with the name upper-cased. This happens whether or
not the script text uses <code v-pre>{{name}}</code>:

```yaml
vars:
  module: src/parser

steps:
  - name: lint module
    type: script
    script: node scripts/lint.js # reads process.env.CTRLYOKE_VAR_MODULE
```

Reading the environment variable is the safer choice when a value might
contain quotes, spaces or shell metacharacters, because it is never spliced
into a command line. A key in a step's own `env` with the same name wins over
the exported variable, and the editor warns when one shadows the other.

### `CTRLYOKE_STEP_START_HEAD` {#step-start-head}

Those same scripts also get `CTRLYOKE_STEP_START_HEAD`, the commit `HEAD`
pointed at when the step started. It stays the same through retries, Stop and
Continue, so a condition can compare against it even after the step has made
commits, for example `git diff "$CTRLYOKE_STEP_START_HEAD"`. It is unset
outside a git repository and before the first commit.

## Variables vs template placeholders

[Templates](/workflows/templates) use single braces, `{name}`, and are a
different mechanism:

|                       | Template `{name}`                                | Workflow <code v-pre>{{name}}</code> |
| --------------------- | ------------------------------------------------ | ------------------------------------ |
| Filled in             | Once, when you create a workflow from a template | Every run, just before each step     |
| Values from           | The New Workflow from Template form              | `vars`, overridden by `--var`        |
| In the saved workflow | Replaced by the value you entered                | Kept as a placeholder                |

A template can contain <code v-pre>{{name}}</code> placeholders; they pass
through untouched and become variables of the generated workflow.

## See also

- [`vars` in the workflow schema](/reference/workflow-schema#workflow-file-vars)
- [Script steps](/workflows/script-steps): how scripts run and receive their environment.
- [Secrets](/workflows/secrets): passing credentials without putting them in variables.
