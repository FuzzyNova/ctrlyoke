---
applyTo: "src/templates/**"
---

<purpose>
Bundled source assets for workflow templates, built-in agents, and starter end-condition scripts.
Runtime code reads the built copies from `out/templates/`, never `src/templates/` directly.
</purpose>

<entryPoints>
- `src/core/TemplateManager.ts` owns built-in workflow IDs, `_templateMeta` parsing, placeholder extraction/replacement, and workflow creation.
- `src/core/orchestration/TemplateImporter.ts` uses `workflows/manifest.json` to populate the workflow-template import UI and copy files into a workspace.
- `src/utils/AgentDiscovery.ts` discovers each bundled `.agent.md` directly from its frontmatter; it exposes these immutable fallbacks while `AgentSkillsManagerSection` exports copies for customization or native harness use.
</entryPoints>

<workflowTemplates>
- Built-in workflow files here are YAML; `TemplateManager` treats them as the source of truth for built-ins (`template-starter`, `simple-feature`, `fix-tests`, `full-feature`, `spec-driven-loop`, `large-spec-loop`, `feature-driven-loop`, `parallel-research`, `bug-hunt-loop`, `bug-drain-loop`). `blank` is special-cased in code and has no file here.
- Workspace and user custom templates are discovered from `.ctrlyoke/templates/*.ctrlyoke.{yaml,yml,json}` as scope-qualified custom IDs. A basename is unique within a scope regardless of format. Do not assume files under `src/templates/workflows/` cover all available templates.
- `_templateMeta` is authoring-only metadata for the picker UI; `createWorkflow()` strips it before writing the real workflow file.
- `spec-driven-loop` is the canonical example of `finalStep` orchestration: its visible `plan` step uses `ctrlyoke-workflow-orchestrator` to stage work, and its `review` finalStep resumes that session with `sessionId: 1`. `feature-driven-loop` is the plan-first variant: it writes a plan document before the orchestrator step, so its review finalStep resumes `sessionId: 2`. Both rely on `agent`, `mcpServers: [ctrlyoke]`, and `resumeSession: true`; the resumed session (not `priorContext`) carries the plan across loops. `large-spec-loop` is the opposite trade-off for large specs: final-step-only, a fresh session every pass, and the spec's `## Progress` section (which only the orchestrator edits) carries the plan, so each pass reviews just one round and a stopped run can be restarted.
- A final-step-only workflow is valid everywhere — empty `steps` plus a `finalStep` passes both schema validation and `validateWorkflowSteps`. See the `hasExecutableSteps` bullet in `core.instructions.md` before adding any new "does this workflow have work" check.
</workflowTemplates>

<templateVariables>
- Supported placeholders are `{name}`, `{text:name}`, and `{file:name}`. Extraction is regex-based, so keep names simple (`[a-z][a-zA-Z0-9]*`).
- The workflow schema treats `_templateMeta` as the authoring marker: valid `{variableName}` placeholders are accepted in enum-constrained template fields such as `harness`, while ordinary workflows without `_templateMeta` remain restricted to concrete runtime values.
- File variables belong in prompt text as `@{file:name}` — the `@` stays outside the braces so substitution still produces a valid attachment reference.
- `_templateMeta.variables` can enrich extracted variables with `type`, `fileFilter`, and `autoFillFilename`; only the first variable marked `autoFillFilename: true` wins.
- A `model` variable names its `harness` variable. `TemplateManager.mergeVariablesWithMeta` drops a `harness` link that doesn't name a harness variable, so `TemplateModal` trusts any link it receives: it renders the model beside its harness, lists that harness's models, and resets the model to the harness default (`defaultModelForHarness`) when the harness changes. An unlinked model variable is a plain text input. Give a model variable a `default` that fits its harness's `default`; the modal fills a blank one, but no other path does.
- Condition output references use `$preCondition:<field>` and `$endCondition:<field>` with fields `stdout`, `stderr`, `expected`, `actual`, `exitCode`, and `compareSource`; they are runtime values, not template-input variables. `$preCondition:*` works in step and retry prompts, while `$endCondition:*` is only available in retry prompts.
</templateVariables>

<manifests>
- Keep `workflows/manifest.json` in sync with the actual workflow files it exposes; `TemplateImporter` trusts its `file` names when copying.
- The workflow manifest is the curated import surface. Adding/removing a built-in workflow also requires updating `TemplateManager.BUILT_IN_TEMPLATE_IDS`.
- Community templates (Settings → Templates → Discover) come from a separate repository, `FuzzyNova/ctrlyoke-templates`, whose generated `index.json` is a cross-repo contract: its `schemaVersion` (`INDEX_SCHEMA_VERSION` in that repo's `scripts/lib.mjs`) must equal `COMMUNITY_TEMPLATES.indexSchemaVersion`, and `CommunityTemplateClient` refuses any other value rather than guessing. That repo's CI validates against the workflow schema of the latest **release tag**, so a new `_templateMeta` field is usable there only after a ctrlyoke release ships it.
</manifests>

<agentsAndScripts>
- Built-in `.agent.md` files are the single source of their own identity and description: `AgentDiscovery` scans the bundled directory and reads `name`/`description` from frontmatter. The Agent & Skills Manager can copy them verbatim into `.ctrlyoke/agents/` for customization or into harness directories for native subagent use; frontmatter and body style are never normalized during copying.
- Built-in skills follow the same immutable-fallback discovery pattern, but `ctrlyoke-mcp-tools` is special: `SkillExpander` appends its MCP tool reference from the live `MCP_TOOL_DEFINITIONS` at prompt-expansion time. Keep only its static usage prose in `SKILL.md`; do not hand-maintain the generated per-tool section.
- An agent's frontmatter `skills:` (YAML list or comma-separated string) is honored: `HarnessIntegration.buildPromptSections` merges it into the step's skills whenever the agent runs, so every bundled agent declares `ctrlyoke-syntax` instead of carrying its own copy of the reference syntax. Built-in skills sit outside the trusted roots, so `SkillExpander` embeds their full `SKILL.md` in the prompt rather than a lazy path — keep `ctrlyoke-syntax` short.
- `ReferenceSyntaxSkill.test.ts` (runtime parsers) and `referenceSyntaxSkill.test.ts` (output-pane parser) parse every inline-code span in `ctrlyoke-syntax/SKILL.md` that starts with `@ # ~ $ / !`, so each such span must be a complete, working reference; describe a prefix in prose ("file references") rather than as a bare `` `@` ``. A deliberate non-example goes in the test's `DOCUMENTED_NON_REFERENCES`.
- `check_condition.*` files are starter examples for `endCondition.script`. Keep them portable, simple, and aligned with the runtime contract: compare output deterministically and return `"true"` on success.
</agentsAndScripts>

<build>
Edit `src/templates/**`, not `out/templates/**`.
</build>
