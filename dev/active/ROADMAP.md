# ctrlyoke Strategic Roadmap

**Last updated:** October 10, 2026

**Current version:** 0.2.0, the first public release (October 20, 2026): public
Marketplace listing, `ctrlyoke@0.2.0` on npm, public GitHub repo, and ctrlyoke.dev
launched. Earlier tags `v0.1.1` and `v0.1.2` were private-listing releases.

**Status:** Released — `0.2.0` shipped publicly on October 20, 2026 (Marketplace,
npm, public repo). The pre-release compatibility budget is spent: breaking
changes to workflow files, settings, persisted run state or the CLI/MCP contracts
now need a schema bump or format version plus a migration (see "Project Status"
in `CLAUDE.md`). The "P0 — Pre-release one-way doors" section below is kept as a
record.

> **2026-10-10 audit:** All three pre-release one-way doors are closed. User-scoped run
> history, secrets/redaction, and the full `/skill:` syntax shipped, and their plans are in
> `dev/implemented/`. Plans that moved from `dev/backlog/` to `dev/implemented/` are now marked
> shipped, with links fixed: worktree support, workflow variants, notification hook event,
> telemetry, MCP output paging, script-field completions, and browser user feedback (including
> Phase 4). The rebrand-cutover link is fixed too. The landing/docs, rebrand, and npm CLI ship
> gates are marked done. Milestone 0.2 no longer lists the rejected MCP lifecycle control. Open
> launch work is in `RELEASE_CHECKLIST.md`.

---

## Product Direction

ctrlyoke is a workflow orchestrator for AI coding harnesses. Its durable product
boundary is:

- author and validate repeatable workflows;
- execute them across supported harnesses;
- control sessions, retries, conditions, permissions, and concurrency;
- expose live output, history, diffs, and recovery controls;
- make local and unattended automation safe and inspectable.

The product should not become a general-purpose source-code editor, a
harness-specific feature layer, or a branded methodology bundle. The custom
prompt editor is a core product surface. New work should strengthen
orchestration, automation, safety, observability, or workflow authoring across
harnesses.

The engine is already substantial. ctrlyoke supports Copilot CLI, Claude Code,
Codex CLI, OpenCode CLI, Qwen Code, and Antigravity CLI; sequential workflows;
parallel workflows; prompt and script steps; pre/end conditions; retries and
error behavior; dynamic queue extension; per-step sessions; agents, skills, MCP
servers, harness-specific permissions and hooks; a React dashboard; run history
and search; diffs and undo; a hosted browser dashboard; a standalone CLI; and an
MCP entrypoint. Shared workflow fields do not imply identical native harness
capabilities; unsupported and lossy translations must be visible before
execution.

The priority is no longer adding surface area before anyone can install the
product. Finish the release, then make the existing automation safer and easier
to drive.

---

## Priority Summary

### P0 — Ship 0.1.0

1. Finish the external launch checklist: production site/docs verification,
   Marketplace publisher setup, final VSIX smoke test, and publish.
2. Resolve the commercial-launch gate in
   [`PRO_LICENSE_PLAN.md`](../implemented/PRO_LICENSE_PLAN.md). The current strategy requires
   Pro at launch; if that work would materially delay release, make an explicit
   decision to ship a free public beta instead. Do not publish pricing and Pro
   promises that the extension cannot enforce.
3. Correct release artifacts that are populated but stale: `CHANGELOG.md` still
   dates its `[0.1.0]` entry 2026-05-12, even though nothing has been publicly
   released. It now also carries `[0.1.1]` and `[0.1.2]` entries from the private
   tag-driven releases. (Its Copilot
   Chat support claim has been removed, along with the stale harness lists in
   `QUICK_START.md` and the landing/docs plans.)
4. Close release-critical accessibility, security, and regression gaps. Use
   [`TESTING_GAPS.md`](../backlog/TESTING_GAPS.md) as generated input, not as a
   percentage target that blocks forever.
5. Complete harness compatibility and tool-permission parity: **phase 1** of
   [`HARNESS_COMPATIBILITY_PORTABILITY_PLAN.md`](../implemented/HARNESS_COMPATIBILITY_PORTABILITY_PLAN.md)
   plus all of
   [`TOOL_PERMISSION_PARITY_PLAN.md`](../implemented/TOOL_PERMISSION_PARITY_PLAN.md).
   ctrlyoke must not ship claiming granular Allowed/Denied Tools support that a
   harness does not enforce, and must not silently replace one running
   workflow's security policy with another's. This remains a
   full-implementation gate rather than an honest-messaging slice, so the
   capability registry and behavioral verification land before launch instead
   of the interim wording becoming the shipped behavior. Compatibility phase 2
   (dry run, portability report, CLI/MCP serialization) was descoped to P1 on
   2026-07-31: it makes existing truth more visible rather than preventing a
   dishonest claim or an unsafe mutation. Implementation order — including why
   [`BROWSER_USER_FEEDBACK_PLAN.md`](../implemented/BROWSER_USER_FEEDBACK_PLAN.md)
   is _not_ a prerequisite — was in
   [`COMPATIBILITY_AND_FEEDBACK_STAGING.md`](../implemented/COMPATIBILITY_AND_FEEDBACK_STAGING.md)
   and is now carried forward by
   [`FEEDBACK_AUTOMATION_COMPATIBILITY_STAGING.md`](../implemented/FEEDBACK_AUTOMATION_COMPATIBILITY_STAGING.md).
6. **Automation API structured results — COMPLETE (2026-08-02).** The versioned
   per-step JSON contract in
   [`AUTOMATION_API_PLAN.md`](../implemented/AUTOMATION_API_PLAN.md) shipped as
   `src/cli/CliJsonResultBuilder.ts` (staging Stage B), and the plan has moved to
   `dev/implemented/`. Retained here only to record why it was promoted: the MCP
   lifecycle control surface was rejected on the grounds that
   `ctrlyoke run --headless --json` already serves external automation, so
   shipping without the per-step contract would have removed the alternative
   without delivering the replacement.

### P0 — Pre-release one-way doors

Everything above is launch-checklist work. These three are a different kind of
gate: each changes a **persisted format, an authored syntax, or an irreversible
disclosure**, and publishing 0.1.0 is what creates the installed base that turns
them into migrations. They gate _publishing_, not the checklist, and they are
cheap now and permanently expensive after the first published build.

The test applied: _what does shipping this after 1.0 cost that shipping it before
does not?_ A plan that is purely additive to a schema — a new enum value, a new
`oneOf` variant, a new optional field — fails that test and stays where it is;
see "Correctly deferred one-way-door candidates" below so those are not
re-litigated.

**All three are closed (verified 2026-10-10).** The text below records why each
was a gate.

1. **User-scoped run history — DONE (implemented 2026-08-15).** Moved run storage
   out of the workspace before there was an installed base.
   ([plan](../implemented/USER_SCOPED_RUN_HISTORY_PLAN.md))
   Implementation-ready, and previously absent from this roadmap entirely. Its
   §5.3 explicitly spends the pre-release budget: no read-through fallback, no
   first-load migration prompt, no deprecation window, no permanent old-layout
   compatibility suite. After publication all four have to be built. It also
   introduces the `storage.runHistoryLocation` **settings key** — its own durable
   contract, whose user-only enforcement (§5.4) is much harder to impose once
   hand-authored workspace `storage` objects exist in the wild.

2. **Secrets and redaction — promoted from P1. DONE (all six phases landed;
   plan moved to `dev/implemented/` 2026-08-18).**
   ([plan](../implemented/SECRETS_AND_REDACTION_PLAN.md))
   The only item here whose failure mode is _irreversible_ rather than merely
   expensive. Every unredacted `events.jsonl`, log line, and CLI JSON result
   written before the redaction pipeline exists is a permanent artifact on a
   user's disk and in their git history; adding redaction later protects future
   writes only. This is sharper than when the plan was filed, because the
   Automation API v1 contract has now **shipped** (item 6 above) and freezes
   "stdout, stderr, exit code… emitted exactly as produced; no CLI-only
   truncation" as a versioned promise for pre-condition, end-condition, and
   script steps. Script stdout is a routine secret-leak vector. The contract
   deliberately excludes `responseText`, raw event streams, and configuration, so
   the exposure is narrower than it first looks — but verbatim passthrough is now
   a v1 behavior that redaction has to break.

3. **Reserve the `/skill:` namespace — a slice of a P3 plan. DONE, and exceeded:**
   the whole `/skill:` and `/mcp:` syntax shipped (2026-08-15:
   `src/completions/SlashTokenCompletionHelpers.ts`, `PromptLinkProvider.ts`), so
   the namespace now has its intended meaning and no longer needs reserving.
   ([plan](../implemented/SKILL_SLASH_COMMANDS_PLAN.md))
   The original scope was not the feature, only the reservation: reject or warn on `/skill:` in prompt
   bodies so the namespace cannot acquire accidental user meaning before the
   syntax exists. Prompt bodies are authored, committed, and shared as templates.
   The blast radius is genuinely small — nobody writes `/skill:` today — which is
   exactly why the reservation is cheap. The completions and editor work stay P3.

#### Correctly deferred one-way-door candidates

Audited 2026-08-14 and deliberately left in place. Each touches a durable
contract but does so **additively**, so an existing workflow, template, or
settings file stays valid without migration code:

| Plan                           | Why deferring is safe                                                                                           |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| `PARALLEL_STEPS_PLAN`          | Re-audited 2026-08-14 and cleared — see the note below                                                          |
| `WORKFLOW_STEP_PLAN`           | `workflowStep`'s inner `oneOf` gains a third arm; existing files stay valid                                     |
| `WORKFLOW_SCHEDULING_PLAN`     | Additive `schedule` definition; the plan already makes the timezone field optional "so no migration"            |
| `NOTIFICATION_HOOK_EVENT_PLAN` | Enum addition; the plan states no persisted-settings migration is needed (deep-merge inherits `false`)          |
| `CLINE_INTEGRATION_PLAN`       | `HARNESS_IDS` additions are additive                                                                            |
| `MCP_OUTPUT_PAGING_PLAN`       | Additive parameters on an existing tool                                                                         |
| `TELEMETRY_PLAN`               | VS Code owns consent; the only pre-release argument is having a launch-cohort baseline, which is weak           |
| `RUN_EXPORT_PLAN`              | Bundle format is versioned from day one and nothing exists yet — safe post-release _if_ redaction ships with it |

_2026-10-10:_ Five rows have since shipped and their plans are in `dev/implemented/`:
`PARALLEL_STEPS_PLAN`, `NOTIFICATION_HOOK_EVENT_PLAN`, `MCP_OUTPUT_PAGING_PLAN`,
`TELEMETRY_PLAN`, and `WORKFLOW_VARIANTS_PLAN` (in the P2 list below). The rest
are still in `dev/backlog/`.

**Parallel steps was briefly promoted here on 2026-08-14 and demoted the same
day.** The promotion argued that its "normalized storage: flat steps plus group
definitions" was a second persisted queue format that had to land pre-release.
Re-reading the plan's §2 shows otherwise, and the distinction is worth recording
so it is not re-raised: `groups?: ParallelGroupDefinition[]` is an **optional**
addition to `PromptFile`, `PromptFile.steps` stays `WorkflowStep[]`,
`WorkflowStep` is unchanged, and there is deliberately no `STEP_TYPES.PARALLEL`.
A workflow with no parallel group therefore serializes identically before and
after, and a definition revision persisted today reads back as "no groups" — the
correct answer. The normalization applies to the _authored_ `parallel:`
container, not to the queue representation generally.

The `parallel:` authored key also needs no pre-emptive reservation, unlike
`/skill:` above: step objects in `schemas/workflow-schema.json` use
`additionalProperties: false`, so a `parallel:` key is rejected today rather than
silently accepted with a meaning that could change later. A closed schema
reserves its own namespace; free-text prompt bodies do not, which is the whole
difference between these two cases.

Parallel steps is therefore ordinary P2 feature work, gated by the engineering
constraints its own plan names — per-step snapshot and undo attribution are
incorrect under concurrency — and by the "safe concurrency" chain below, not by
the release date.

### P1 — Stabilize and complete the automation foundation

These are the best post-launch investments. They improve the workflows users
already have instead of introducing new execution models.

Tool-permission parity and compatibility **phase 1** were previously listed here;
both are now P0 release gates (see above). Their capability registry, shared
compatibility analyzer, and pure effective-property resolver therefore already
exist for the items below — dry-run preview in particular consumes them rather
than reimplementing them. Compatibility **phase 2** is descoped to this list.

MCP lifecycle control was previously listed first here; it is now rejected (see
"Rejected and Removed Scope"). External automation is served by
`ctrlyoke run --headless --json`, and sub-workflow composition by
[`WORKFLOW_STEP_PLAN.md`](../implemented/WORKFLOW_STEP_PLAN.md).

**Secrets and redaction was previously listed first here.** It is now a P0
one-way door (see above) on irreversibility grounds. One useful side effect: the
redaction dependency that dry-run preview and compatibility phase 2's dry-run leg
both carry is satisfied by that promotion rather than blocking them.

1. **Dry-run preview** — show the categorized payload, provider translation,
   compatibility diagnostics, workspace side effects, and command without
   invoking a harness. Implemented.
   ([plan](../implemented/DRY_RUN_PREVIEW_PLAN.md))
2. **Compatibility phase 2** — Implemented (the plan is complete as of 2026-08-18). Integrate the shipped analyzer with dry-run
   preview and CLI validation, add the installed-harness portability report, and
   serialize capability data for MCP consumers. Descoped from P0 on 2026-07-31;
   pairs with dry-run preview above. Its remaining unblocked leg is staged as
   Stage D in
   [`FEEDBACK_AUTOMATION_COMPATIBILITY_STAGING.md`](../implemented/FEEDBACK_AUTOMATION_COMPATIBILITY_STAGING.md).
   ([plan](../implemented/HARNESS_COMPATIBILITY_PORTABILITY_PLAN.md))
3. **Template required variables + Feature-Driven Loop** — fix unresolved
   optional placeholders, validate required template input, and add the
   idea-to-plan orchestrator template without arbitrary setup scripts.
   ([plan](../backlog/TEMPLATE_REQUIRED_VARIABLES_PLAN.md))
4. **Native diagnostics gates** — implement phases 1–2 only: VS Code diagnostics
   as an end condition and retry context. Defer the generic IDE MCP bridge.
   ([plan](../backlog/VSCODE_LSP_MCP_PLAN.md))
5. **Attention-needed notifications** — add the canonical harness
   `notification` event so remote/unfocused users know when a workflow is
   waiting for input. Implemented (`HOOK_EVENT_NAMES.NOTIFICATION`). The follow-on
   ctrlyoke-side "waiting for input" notification has not started.
   ([plan](../implemented/NOTIFICATION_HOOK_EVENT_PLAN.md),
   [follow-on](../backlog/AWAITING_INPUT_NOTIFICATION_PLAN.md))
6. **Accessibility and semantic testability** — keyboard parity, accessible
   names/states, landmarks, and resilient role-based tests. Implemented.
   ([plan](../implemented/ACCESSIBILITY_AND_TESTABILITY_PLAN.md))
7. **Expand capability domains** — phase 3 of the compatibility plan: hooks,
   MCP per-server tool filtering, images, and generated compatibility
   documentation. Completed in Stage G.
   ([plan](../implemented/HARNESS_COMPATIBILITY_PORTABILITY_PLAN.md))
8. **Interactive choices over the feedback transport** — the
   `USER_INTERACTION_REQUEST` correlation contract and the six surviving
   action-bearing message sites. Staged as Stage F. Implemented: Phases 1–6 are
   complete, and the plan moved to `dev/implemented/` on 2026-08-17.
   ([plan](../implemented/BROWSER_USER_FEEDBACK_PLAN.md))
9. **Run history lifecycle and platform decoupling** — `history prune` /
   `history relink` ship with the P0 storage move, and the Node-only runtime
   graph is the shared foundation for `ctrlyoke server`.
   ([plans](../implemented/USER_SCOPED_RUN_HISTORY_PLAN.md),
   [decoupling](../implemented/VSCODE_DEPENDENCY_DECOUPLING_PLAN.md))

### P2 — Strategic differentiators

Start these after real launch feedback and the P1 safety contracts exist.

1. **Worktree isolation** — the strongest next product differentiator. Safely
   isolate concurrent or unattended work, preserve results as branches, and
   avoid agents trampling one checkout. Implemented: Phases 1–4 shipped, and
   Phase 5 is deferred inside the plan.
   ([plan](../implemented/WORKTREE_SUPPORT_PLAN.md))
2. **Workflow variants / lightweight harness comparison** — duplicate a draft
   or fork an exact stored run into a new independent workflow, optionally
   changing harness/model, then use existing run navigation and hosted browser
   tabs for comparison. Do not add a native split view; coordinated racing
   waits for worktree isolation. Implemented (Phases 1–3).
   ([plan](../implemented/WORKFLOW_VARIANTS_PLAN.md))
3. **Global execution-limit hardening** — consolidate and test the existing
   settings-level prompt, script, queue-size, and workflow-time enforcement.
   Do not add workflow or per-step limit properties. Implemented: the existing
   controls are single-sourced, audited, and surfaced with structured stop
   reasons across the dashboard, CLI, MCP, logs, and notifications.
   ([plan](../implemented/EXECUTION_GUARDRAILS_PLAN.md))
4. **Standalone server** — reuse the shipped hosted dashboard without requiring
   VS Code. **Implemented 2026-10-07** (`ctrlyoke server`). Phone, second-OS,
   and certificate-install checks remain open in the plan's verification
   checklist.
   ([plan](../implemented/STANDALONE_SERVER_PLAN.md),
   [staging](../implemented/STANDALONE_STAGING_PLAN.md))
5. **Workflow scheduling** — use the existing global execution limits and
   secrets. Keep the decided orchestrator-bound model; ctrlyoke must be running.
   Shipped (v1, 2026-11-11). ([plan](../implemented/WORKFLOW_SCHEDULING_PLAN.md))
6. **Parallel steps** — valuable for independent research/test branches, but
   only after worktree isolation and a feature-owned global concurrency cap
   define safe concurrency. Shipped (Stages 1–6), with `queue.maxParallelSteps`
   as the concurrency cap.
   ([plan](../implemented/PARALLEL_STEPS_PLAN.md))
7. **Cumulative prompt and workflow usage** — distinguish current context
   fullness from total usage across compactions, then surface each run's
   observed workflow total in the workflow list for lightweight comparison.
   Implemented.
   ([plan](../implemented/PROMPT_TOTAL_TOKEN_USAGE_PLAN.md))
8. **Harness usage/quota view** — show observed usage and clearly labeled
   last-known quota; never fabricate precision. Implemented.
   ([plan](../implemented/HARNESS_USAGE_TRACKING_PLAN.md))
9. **Privacy-respecting telemetry** — preserve VS Code's telemetry controls, and
   never collect user content or paths. Implemented (verified against the code
   2026-09-15). Follow-ups are in
   [`TELEMETRY_FOLLOWUPS_PLAN.md`](../backlog/TELEMETRY_FOLLOWUPS_PLAN.md).
   ([plan](../implemented/TELEMETRY_PLAN.md))
10. **Prompt authoring suggestions** — manual continuation first, followed by
    opt-in automatic ghost text. Keep the service provider-neutral and
    `CodeMirrorEditor.tsx` as a thin integration point.
    ([plan](../backlog/PROMPT_AUTHORING_SUGGESTIONS_PLAN.md))

### P3 — Demand-driven parking lot

Do not schedule these until users demonstrate the pain:

| Candidate                                                                             | Disposition                                                                                                                                             |
| ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Skill `/skill:` syntax](../implemented/SKILL_SLASH_COMMANDS_PLAN.md)                 | **Shipped** 2026-08-15 (`/skill:` and `/mcp:` tokens).                                                                                                  |
| [Script-field completions](../implemented/SCRIPT_FIELD_COMPLETIONS_PLAN.md)           | **Shipped** 2026-08-17 (script and branch-name completions).                                                                                            |
| [Harness session import](../backlog/HARNESS_SESSION_IMPORT_PLAN.md)                   | Powerful but parser-heavy and dependent on unstable native logs.                                                                                        |
| [Workflow-step composition](../implemented/WORKFLOW_STEP_PLAN.md)                     | **Shipped** 2026-11-27 (`type: workflow` steps, parallel lanes, agent-queued lanes).                                                                    |
| [Cline integration](../backlog/CLINE_INTEGRATION_PLAN.md)                             | Add another harness only when user demand justifies its maintenance matrix.                                                                             |
| [VS Code LM API features](../backlog/VSCODE_LM_API_FEATURES.md)                       | Keep ctrlyoke harness-neutral; revisit focused uses such as prompt improvement.                                                                         |
| [E2E automation via MCP](../rejected/VSCODE_TESTING_E2E_MCP.md)                       | Obsolete: superseded by the hosted dashboard + Playwright MCP and the `dev:host:*` scripts.                                                             |
| [Accounts, license portal, workspace directory](../backlog/CTRLYOKE_ACCOUNTS_PLAN.md) | North star once there is paying demand: self-service Enterprise seat management and one home page for every running workspace. Needs a managed backend. |
| [Native mobile app](../backlog/NATIVE_MOBILE_APP.md)                                  | Revived 2026-10-16 as a thin launcher + WebView shell (cert pinning, native push, one app for every workspace); depends on the accounts directory.      |

`TESTING_GAPS.md` is generated engineering input, not a feature. Business/legal
reference material (trademark filing, LLC formation) lives in the Fuzzy Nova LLC
business Drive, not this repo.

---

## Launch Readiness

### Implemented or verified

- Production package installation and smoke verification — marked done.
- macOS testing — marked done.
- Marketplace description, keywords, and gallery banner are populated.
- `CHANGELOG.md` is populated, though its release date and feature list need a
  final correction.
- Astro landing site, VitePress docs, deploy workflows, pricing, privacy, terms,
  Enterprise legal pages (`/dpa`, `/enterprise-terms`, `/trust`), and Pro
  documentation exist. `ctrlyoke.dev` and `/docs/` are live, and `deploy.yml`
  runs green on `main`.
- Tag-driven `release.yml` has run end to end: `v0.1.2` packaged, published to
  the private Marketplace listing, created a GitHub Release, and staged npm.
  `ctrlyoke@0.1.2` is live on npm.
- Native Getting Started walkthrough, harness preflight, built-in template
  cleanup, tech-support agent, and Antigravity harness work are implemented.
- The hosted browser dashboard is implemented with token access, TLS options,
  mobile layout, push notifications, and workspace-viewer support.

### Remaining ship gates

| Gate                                                                      | Status                                                                             | Source                                                                                                                            |
| ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Harness capability registry and compatibility diagnostics (phase 1)       | Implemented — Stage 1 release gate complete                                        | [`HARNESS_COMPATIBILITY_PORTABILITY_PLAN.md`](../implemented/HARNESS_COMPATIBILITY_PORTABILITY_PLAN.md)                           |
| Qwen/OpenCode permission parity and behavioral verification               | Implemented — pinned fixtures, run on request                                      | [`TOOL_PERMISSION_PARITY_PLAN.md`](../implemented/TOOL_PERMISSION_PARITY_PLAN.md)                                                 |
| Tool-permission honesty UI (compatibility phase 1C)                       | Implemented — Stage 1 release gate complete                                        | [`TOOL_PERMISSION_PARITY_PLAN.md`](../implemented/TOOL_PERMISSION_PARITY_PLAN.md)                                                 |
| Antigravity global statusline lease safety                                | Implemented — path baselines and file locking                                      | [`TOOL_PERMISSION_PARITY_PLAN.md`](../implemented/TOOL_PERMISSION_PARITY_PLAN.md)                                                 |
| Per-step CLI `--json` result contract                                     | Implemented — Stage B complete                                                     | [`AUTOMATION_API_PLAN.md`](../implemented/AUTOMATION_API_PLAN.md)                                                                 |
| Final release artifact audit                                              | In progress                                                                        | [`RELEASE_CHECKLIST.md`](RELEASE_CHECKLIST.md), [`RELEASE_PLAN.md`](../implemented/RELEASE_PLAN.md)                               |
| Landing/docs production deployment and DNS verification                   | Done — site and `/docs/` live; `LAUNCHED`/`CHECKOUT_URL` flip remains (Phase 9)    | [`LANDING_PAGE_PLAN.md`](../implemented/LANDING_PAGE_PLAN.md), [`DOCUMENTATION_STRATEGY_PLAN.md`](DOCUMENTATION_STRATEGY_PLAN.md) |
| Pro license provider, entitlement service, activation, and feature gating | Implemented — vendor legal/pricing follow-ups remain (see RELEASE_CHECKLIST.md)    | [`PRO_LICENSE_PLAN.md`](../implemented/PRO_LICENSE_PLAN.md)                                                                       |
| Rebrand/external identity cutover                                         | Done (verified 2026-09-15)                                                         | [`CTRLYOKE_REBRAND_CUTOVER.md`](../implemented/CTRLYOKE_REBRAND_CUTOVER.md)                                                       |
| Marketplace/Open VSX publisher authentication and publish                 | Marketplace: PAT + `release.yml` working, listing still private; Open VSX not done | [`RELEASE_CHECKLIST.md`](RELEASE_CHECKLIST.md) Phases 9, 13                                                                       |
| Separate npm CLI packaging                                                | Done — `ctrlyoke@0.1.2` on npm via staged publishing                               | [`CLI_DISTRIBUTION_PLAN.md`](../implemented/CLI_DISTRIBUTION_PLAN.md)                                                             |

### Launch sequence

1. Decide commercial launch versus free public beta.
2. Finish or explicitly defer Pro activation/gating based on that decision.
3. ~~Land the capability registry, analyzer, and honest permission UI.~~ Done
   (2026-08-18). Behavioral allow/deny verification for Qwen and OpenCode is
   also done.
4. Correct CHANGELOG, README, supported-harness claims, screenshots, and demo.
5. Deploy and verify `ctrlyoke.dev` plus `/docs/`.
6. Build the final VSIX, repeat the short smoke matrix, publish to Marketplace
   and Open VSX, then tag the actual release.
7. Publish the npm CLI separately only after its package contents and support
   promise are verified; it must not hold the VS Code release hostage. Done:
   `release.yml` stages it from the same tag, and `0.1.2` is live.

---

## Implemented Roadmap Items

The roadmap tracks outcomes, while completed implementation plans live in
`dev/implemented/`.

| Outcome                                      | Evidence                                                                                                |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Completion notifications                     | [`COMPLETION_NOTIFICATIONS_PLAN.md`](../implemented/COMPLETION_NOTIFICATIONS_PLAN.md)                   |
| Backtick context suppression                 | [`BACKTICK_CONTEXT_SUPPRESSION_PLAN.md`](../implemented/BACKTICK_CONTEXT_SUPPRESSION_PLAN.md)           |
| Workflow favorites                           | [`WORKFLOW_FAVORITES_PLAN.md`](../implemented/WORKFLOW_FAVORITES_PLAN.md)                               |
| SCM commit-message action                    | [`SCM_COMMIT_MESSAGE_BUTTON.md`](../implemented/SCM_COMMIT_MESSAGE_BUTTON.md)                           |
| Error behavior and failure routing           | [`ERROR_BEHAVIOR_PLAN.md`](../implemented/ERROR_BEHAVIOR_PLAN.md)                                       |
| Inline prior context                         | [`INLINE_PRIOR_CONTEXT_PLAN.md`](../implemented/INLINE_PRIOR_CONTEXT_PLAN.md)                           |
| Dropdown/multi-select validation styling     | [`DROPDOWN_VALIDATION_STYLING_PLAN.md`](../implemented/DROPDOWN_VALIDATION_STYLING_PLAN.md)             |
| Terminal follow-up tracking                  | [`TERMINAL_FOLLOWUP_TRACKING_PLAN.md`](../implemented/TERMINAL_FOLLOWUP_TRACKING_PLAN.md)               |
| Generic hook-event notification pipeline     | [`HOOK_EVENT_NOTIFICATIONS_PLAN.md`](../implemented/HOOK_EVENT_NOTIFICATIONS_PLAN.md)                   |
| Native onboarding walkthrough                | [`ONBOARDING_TOUR_PLAN.md`](../implemented/ONBOARDING_TOUR_PLAN.md)                                     |
| Harness preflight                            | [`HARNESS_PREFLIGHT_PLAN.md`](../implemented/HARNESS_PREFLIGHT_PLAN.md)                                 |
| Hosted browser server and security hardening | [`SERVER_SECURITY_PLAN.md`](../implemented/SERVER_SECURITY_PLAN.md)                                     |
| Per-step CLI JSON automation contract        | [`AUTOMATION_API_PLAN.md`](../implemented/AUTOMATION_API_PLAN.md)                                       |
| Client-scoped dashboard feedback routing     | [`BROWSER_USER_FEEDBACK_PLAN.md`](../implemented/BROWSER_USER_FEEDBACK_PLAN.md) Phases 1–6              |
| User-scoped run history                      | [`USER_SCOPED_RUN_HISTORY_PLAN.md`](../implemented/USER_SCOPED_RUN_HISTORY_PLAN.md)                     |
| Secrets and redaction                        | [`SECRETS_AND_REDACTION_PLAN.md`](../implemented/SECRETS_AND_REDACTION_PLAN.md)                         |
| `/skill:` and `/mcp:` invocation syntax      | [`SKILL_SLASH_COMMANDS_PLAN.md`](../implemented/SKILL_SLASH_COMMANDS_PLAN.md)                           |
| Dry-run preview                              | [`DRY_RUN_PREVIEW_PLAN.md`](../implemented/DRY_RUN_PREVIEW_PLAN.md)                                     |
| Harness compatibility phases 1–3             | [`HARNESS_COMPATIBILITY_PORTABILITY_PLAN.md`](../implemented/HARNESS_COMPATIBILITY_PORTABILITY_PLAN.md) |
| Tool-permission parity                       | [`TOOL_PERMISSION_PARITY_PLAN.md`](../implemented/TOOL_PERMISSION_PARITY_PLAN.md)                       |
| `notification` hook event                    | [`NOTIFICATION_HOOK_EVENT_PLAN.md`](../implemented/NOTIFICATION_HOOK_EVENT_PLAN.md)                     |
| Accessibility and semantic testability       | [`ACCESSIBILITY_AND_TESTABILITY_PLAN.md`](../implemented/ACCESSIBILITY_AND_TESTABILITY_PLAN.md)         |
| Worktree isolation                           | [`WORKTREE_SUPPORT_PLAN.md`](../implemented/WORKTREE_SUPPORT_PLAN.md)                                   |
| Workflow variants                            | [`WORKFLOW_VARIANTS_PLAN.md`](../implemented/WORKFLOW_VARIANTS_PLAN.md)                                 |
| Parallel steps                               | [`PARALLEL_STEPS_PLAN.md`](../implemented/PARALLEL_STEPS_PLAN.md)                                       |
| Cumulative prompt/workflow usage             | [`PROMPT_TOTAL_TOKEN_USAGE_PLAN.md`](../implemented/PROMPT_TOTAL_TOKEN_USAGE_PLAN.md)                   |
| Harness usage/quota view                     | [`HARNESS_USAGE_TRACKING_PLAN.md`](../implemented/HARNESS_USAGE_TRACKING_PLAN.md)                       |
| Telemetry                                    | [`TELEMETRY_PLAN.md`](../implemented/TELEMETRY_PLAN.md)                                                 |
| MCP output paging                            | [`MCP_OUTPUT_PAGING_PLAN.md`](../implemented/MCP_OUTPUT_PAGING_PLAN.md)                                 |
| Script/branch field completions              | [`SCRIPT_FIELD_COMPLETIONS_PLAN.md`](../implemented/SCRIPT_FIELD_COMPLETIONS_PLAN.md)                   |
| VS Code dependency decoupling                | [`VSCODE_DEPENDENCY_DECOUPLING_PLAN.md`](../implemented/VSCODE_DEPENDENCY_DECOUPLING_PLAN.md)           |
| Standalone server (`ctrlyoke server`)        | [`STANDALONE_SERVER_PLAN.md`](../implemented/STANDALONE_SERVER_PLAN.md)                                 |
| Pro licensing                                | [`PRO_LICENSE_PLAN.md`](../implemented/PRO_LICENSE_PLAN.md)                                             |
| CLI distribution (VSIX `PATH` + npm)         | [`CLI_DISTRIBUTION_PLAN.md`](../implemented/CLI_DISTRIBUTION_PLAN.md)                                   |
| External rebrand cutover                     | [`CTRLYOKE_REBRAND_CUTOVER.md`](../implemented/CTRLYOKE_REBRAND_CUTOVER.md)                             |

Known limitation: Antigravity's available logs do not currently provide reliable
context-window usage, so ctrlyoke cannot display that metric with the same
confidence as other harnesses.

---

## Rejected and Removed Scope

Rejected plans remain in `dev/rejected/` so decisions and prior research are not
lost.

| Removed item                                                                   | Reason                                                                                                                                                                                                                                                                     |
| ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [BMAD templates](../rejected/BMAD_FOR_CTRLYOKE.md)                             | Built-in linear and orchestrator templates cover the patterns without third-party methodology/trademark coupling.                                                                                                                                                          |
| [Raw prompt mode](../rejected/RAW_PROMPT_MODE_PLAN.md)                         | A bypass execution path weakens consistent preparation; fenced suppression and dry-run preview address the real needs.                                                                                                                                                     |
| [Template setup scripts](../rejected/TEMPLATE_SETUP_SCRIPTS.md)                | Arbitrary template code creates avoidable trust and portability costs; typed variables are sufficient.                                                                                                                                                                     |
| [AGENTS.md generation/injection](../rejected/AGENTS_MD_GENERATION.md)          | Risks duplicate harness-native instructions; generation can remain a template/workflow concern.                                                                                                                                                                            |
| [Additional instructions channel](../rejected/ADDITIONAL_INSTRUCTIONS_PLAN.md) | Duplicates agents, skills, workflow defaults, and project instruction files.                                                                                                                                                                                               |
| [Conditional steps](../rejected/CONDITIONAL_STEPS_PLAN.md)                     | External scripts and programmatic orchestration avoid a workflow expression language.                                                                                                                                                                                      |
| [Quick-picker workflow scope](../rejected/QUICK_PICKER_IMPROVEMENTS_PLAN.md)   | Built and reverted (`597a50f99`): a workflow scope in the step editor's pickers hid what a pick changed. The pickers stay step-only, and an "Edit workflow value" button on the Inherit row will lead to the Workflow Properties panel.                                    |
| [Mobile header redesign](../rejected/MOBILE_HEADER_REDESIGN_PLAN.md)           | Superseded by the implemented mobile layout.                                                                                                                                                                                                                               |
| [MCP lifecycle control surface](../rejected/MCP_CONTROL_SURFACE_PLAN.md)       | The built-in MCP server is blanket auto-approved and scoped to its own run; auto-approved start/cancel/pause would be an unbounded spawn and DoS primitive and duplicate the CLI's control plane. Cursor-based output paging was harvested to `MCP_OUTPUT_PAGING_PLAN.md`. |

AI-generated workflow scaffolding is also removed as a separate roadmap feature:
the built-in workflow-composer/workflow-orchestrator agents and
`spec-driven-loop.ctrlyoke.yaml` already provide the useful behavior without a
new core subsystem.

---

## Dependencies and Sequencing

```text
0.1.0 release
  ├─ commercial launch? ── yes ─► Pro activation + gating
  │                       no  ─► explicit free-beta messaging
  ├─ pure effective-property resolver ─► capability registry + analyzer
  │                                        ├─► honest permission UI
  │                                        ├─► permission parity (Qwen/OpenCode
  │                                        │    workspace config + behavioral tests)
  │                                        └─► portability report
  ├─ one-way doors (must precede the first published build)
  │    ├─ user-scoped run history ──► history prune/relink
  │    ├─ secrets/redaction ────────► dry-run preview + compat phase 2 dry-run leg
  │    └─ reserve the `/skill:` namespace
  └─ site/docs + release artifacts + publisher setup ─► publish

Post-launch automation foundation
  ├─ global execution-limit hardening ────────────┬─► scheduling
  ├─ standalone server ◄── vscode decoupling ─────┘
  └─ required template variables + diagnostics gates

Safe concurrency
  worktree isolation ─────────────┐
  feature-owned concurrency cap ──┼─► parallel steps
  cumulative usage ───────────────┘
```

---

## Milestones

| Milestone                                    | Outcome                                                                                                                                                                     |
| -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **0.1.0 — Public launch**                    | Installable, documented, correctly licensed, and published with capability diagnostics, behaviorally verified permission parity, and every pre-release one-way door closed. |
| **0.1.x — Trust and automation**             | Required template input remains. Dry-run preview, compatibility phase 2, and interactive feedback choices shipped before launch.                                            |
| **0.2 — Authoring and comparison**           | Prompt suggestions remain. Workflow variants and per-step CLI JSON results shipped. MCP lifecycle control was rejected (see below).                                         |
| **0.3 — Isolated execution**                 | Shipped pre-launch: worktree-backed workflows with recovery and branch landing (worktree Phase 5 is deferred).                                                              |
| **0.4 — Long-running automation**            | Hardened global limits and orchestrator-bound scheduling remain. The standalone server shipped 2026-10-07.                                                                  |
| **0.5 — Safe concurrency and observability** | Shipped pre-launch: parallel steps plus cumulative usage/quota views.                                                                                                       |

No calendar dates are assigned until 0.1.0 is published. Sequence and exit
criteria matter more than speculative dates.

---

## Plan Index

### Active

| Plan                                                                                                          | Current outcome                                                                                                                                |
| ------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| [`RELEASE_CHECKLIST.md`](RELEASE_CHECKLIST.md)                                                                | Canonical external launch checklist                                                                                                            |
| [`RELEASE_PLAN.md`](../implemented/RELEASE_PLAN.md)                                                           | Marketplace/package release work                                                                                                               |
| [`LANDING_PAGE_PLAN.md`](../implemented/LANDING_PAGE_PLAN.md)                                                 | Implemented: site live, deploys green; launch-day `LAUNCHED`/`CHECKOUT_URL` flip is tracked in the release checklist                           |
| [`DOCUMENTATION_STRATEGY_PLAN.md`](DOCUMENTATION_STRATEGY_PLAN.md)                                            | Infrastructure/content exists; freshness and deployment remain                                                                                 |
| [`PRO_LICENSE_PLAN.md`](../implemented/PRO_LICENSE_PLAN.md)                                                   | **Implemented.** LicenseService, both activation flows, and all gate sites shipped; Phase 2 accounts and the Enterprise SKU remain future work |
| [`CTRLYOKE_REBRAND_CUTOVER.md`](../implemented/CTRLYOKE_REBRAND_CUTOVER.md)                                   | **Implemented** (verified 2026-09-15)                                                                                                          |
| [`AUTOMATION_API_PLAN.md`](../implemented/AUTOMATION_API_PLAN.md)                                             | **Implemented.** Per-step JSON shipped; SDK/MCP launch rejected                                                                                |
| [`BROWSER_USER_FEEDBACK_PLAN.md`](../implemented/BROWSER_USER_FEEDBACK_PLAN.md)                               | **Implemented.** Phases 1–6 shipped, including Phase 4 interactive choices (Stage F)                                                           |
| [`FEEDBACK_AUTOMATION_COMPATIBILITY_STAGING.md`](../implemented/FEEDBACK_AUTOMATION_COMPATIBILITY_STAGING.md) | **Implemented.** Stages A–G are complete; retained as the closure record                                                                       |
| [`COMPATIBILITY_AND_FEEDBACK_STAGING.md`](../implemented/COMPATIBILITY_AND_FEEDBACK_STAGING.md)               | Superseded record of how the 0.1.0 permission gate was sequenced                                                                               |

### Prioritized backlog

| Plan                                                                                                              | Priority                                                            |
| ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| [`EXECUTION_GUARDRAILS_PLAN.md`](../implemented/EXECUTION_GUARDRAILS_PLAN.md)                                     | Implemented                                                         |
| [`HARNESS_COMPATIBILITY_PORTABILITY_PLAN.md`](../implemented/HARNESS_COMPATIBILITY_PORTABILITY_PLAN.md)           | P0/P1 compatibility phases complete; retained as the closure record |
| [`TOOL_PERMISSION_PARITY_PLAN.md`](../implemented/TOOL_PERMISSION_PARITY_PLAN.md)                                 | P0 — shipped                                                        |
| [`USER_SCOPED_RUN_HISTORY_PLAN.md`](../implemented/USER_SCOPED_RUN_HISTORY_PLAN.md)                               | **P0** (one-way door) — shipped 2026-08-15                          |
| [`SECRETS_AND_REDACTION_PLAN.md`](../implemented/SECRETS_AND_REDACTION_PLAN.md)                                   | **P0** (one-way door; was P1) — shipped                             |
| [`DRY_RUN_PREVIEW_PLAN.md`](../implemented/DRY_RUN_PREVIEW_PLAN.md)                                               | P1 — shipped                                                        |
| [`TEMPLATE_REQUIRED_VARIABLES_PLAN.md`](../backlog/TEMPLATE_REQUIRED_VARIABLES_PLAN.md)                           | P1                                                                  |
| [`VSCODE_LSP_MCP_PLAN.md`](../backlog/VSCODE_LSP_MCP_PLAN.md)                                                     | P1 (phases 1–2)                                                     |
| [`NOTIFICATION_HOOK_EVENT_PLAN.md`](../implemented/NOTIFICATION_HOOK_EVENT_PLAN.md)                               | P1 — shipped                                                        |
| [`AWAITING_INPUT_NOTIFICATION_PLAN.md`](../backlog/AWAITING_INPUT_NOTIFICATION_PLAN.md)                           | P1 follow-on (not started)                                          |
| [`ACCESSIBILITY_AND_TESTABILITY_PLAN.md`](../implemented/ACCESSIBILITY_AND_TESTABILITY_PLAN.md)                   | P1 — shipped                                                        |
| [`WORKTREE_SUPPORT_PLAN.md`](../implemented/WORKTREE_SUPPORT_PLAN.md)                                             | P2 — shipped (Phase 5 deferred)                                     |
| [`WORKFLOW_VARIANTS_PLAN.md`](../implemented/WORKFLOW_VARIANTS_PLAN.md)                                           | P2 — shipped                                                        |
| [`STANDALONE_SERVER_PLAN.md`](../implemented/STANDALONE_SERVER_PLAN.md)                                           | P2 (implemented 2026-10-07)                                         |
| [`STANDALONE_STAGING_PLAN.md`](../implemented/STANDALONE_STAGING_PLAN.md)                                         | P2 (implemented 2026-10-08)                                         |
| [`WORKSPACE_EDITOR_LANGUAGE_INTELLIGENCE_PLAN.md`](../implemented/WORKSPACE_EDITOR_LANGUAGE_INTELLIGENCE_PLAN.md) | P2 (implemented 2026-10-08)                                         |
| [`WORKFLOW_SCHEDULING_PLAN.md`](../implemented/WORKFLOW_SCHEDULING_PLAN.md)                                       | P2 — shipped 2026-11-11                                             |
| [`MCP_OUTPUT_PAGING_PLAN.md`](../implemented/MCP_OUTPUT_PAGING_PLAN.md)                                           | P2 — shipped 2026-09-05                                             |
| [`PARALLEL_STEPS_PLAN.md`](../implemented/PARALLEL_STEPS_PLAN.md)                                                 | Shipped                                                             |
| [`VSCODE_DEPENDENCY_DECOUPLING_PLAN.md`](../implemented/VSCODE_DEPENDENCY_DECOUPLING_PLAN.md)                     | Shipped 2026-10-06 (shim retirement moved to standalone plan)       |
| [`RUN_EXPORT_PLAN.md`](../implemented/RUN_EXPORT_PLAN.md)                                                         | P2 — shipped (implemented 2026-11-02)                               |
| [`PROMPT_TOTAL_TOKEN_USAGE_PLAN.md`](../implemented/PROMPT_TOTAL_TOKEN_USAGE_PLAN.md)                             | P2 — shipped                                                        |
| [`HARNESS_USAGE_TRACKING_PLAN.md`](../implemented/HARNESS_USAGE_TRACKING_PLAN.md)                                 | P2 — shipped                                                        |
| [`TELEMETRY_PLAN.md`](../implemented/TELEMETRY_PLAN.md)                                                           | P2 — shipped (verified 2026-09-15)                                  |
| [`PROMPT_AUTHORING_SUGGESTIONS_PLAN.md`](../backlog/PROMPT_AUTHORING_SUGGESTIONS_PLAN.md)                         | P2                                                                  |
| [`SKILL_SLASH_COMMANDS_PLAN.md`](../implemented/SKILL_SLASH_COMMANDS_PLAN.md)                                     | Shipped 2026-08-15 (whole feature, not just the P0 reservation)     |
| [`SCRIPT_FIELD_COMPLETIONS_PLAN.md`](../implemented/SCRIPT_FIELD_COMPLETIONS_PLAN.md)                             | P3 — shipped                                                        |
| [`QUICK_PICKER_IMPROVEMENTS_PLAN.md`](../rejected/QUICK_PICKER_IMPROVEMENTS_PLAN.md)                              | Rejected 2026-12-18                                                 |
| [`HARNESS_SESSION_IMPORT_PLAN.md`](../backlog/HARNESS_SESSION_IMPORT_PLAN.md)                                     | P3                                                                  |
| [`WORKFLOW_STEP_PLAN.md`](../implemented/WORKFLOW_STEP_PLAN.md)                                                   | P3 — shipped                                                        |
| [`CLINE_INTEGRATION_PLAN.md`](../backlog/CLINE_INTEGRATION_PLAN.md)                                               | P3                                                                  |
| [`VSCODE_LM_API_FEATURES.md`](../backlog/VSCODE_LM_API_FEATURES.md)                                               | P3                                                                  |
| [`VSCODE_TESTING_E2E_MCP.md`](../rejected/VSCODE_TESTING_E2E_MCP.md)                                              | Rejected (obsolete)                                                 |

### Operational references

- [`TESTING_GAPS.md`](../backlog/TESTING_GAPS.md)
