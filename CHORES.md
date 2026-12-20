# ctrlyoke Developer Chores

Regular maintenance tasks for ctrlyoke development. These are manual tasks that don't happen automatically during builds.

**Scope**: everything in this document except the skills.sh snapshot (chore #7, which needs a
Vercel login) is safe to run unattended (e.g. on a schedule) —
`npm update` only moves within the semver ranges already declared in `package.json`, so it never
silently jumps a major version. Deliberate major-version dependency bumps (TypeScript, etc.) live
in [`MAJOR_DEPENDENCY_UPGRADES.md`](MAJOR_DEPENDENCY_UPGRADES.md) instead — nothing in this file
runs one, and nothing here should.

## Quick Start

Run the automated chore script:

```bash
# Run all chores
npm run chores -- --task all

# Run specific chore
npm run chores -- --task update-clis
npm run chores -- --task sync-models
npm run chores -- --task update-deps
npm run chores -- --task check-all
```

## Manual Chore Checklist

### 1. Update CLI Tools

**Frequency**: Monthly, and **right before each release**

Update to the latest versions of the CLI tools ctrlyoke integrates with. Before a release, follow
this with one `npm run test:harness` run and set each provider's `versionPolicy.testedWith` to the
versions it passed against (see "Before each ctrlyoke release" in
[`dev/reference/HARNESS_VERSION_SUPPORT.md`](dev/reference/HARNESS_VERSION_SUPPORT.md)). This is
safe to do late: users are never warned for being behind `testedWith`, only for being below the
minimum.

#### Copilot CLI

Use the built-in update command, which works however the CLI was installed:

```bash
# Check current version
copilot --version

# Update to latest
copilot update
```

#### Claude Code CLI

Use the built-in update command (native installs also update themselves in the background):

```bash
# Check current version
claude --version

# Update to latest
claude update
```

#### Codex CLI

Use the built-in update command; it runs `npm install -g @openai/codex@latest` itself for an npm
install:

```bash
# Check current version
codex --version

# Update to latest
codex update
```

#### Qwen CLI

Qwen CLI is installed from npm (`@qwen-code/qwen-code`) on the development machine:

```bash
# Check current version
qwen --version

# Update to latest
npm install -g @qwen-code/qwen-code@latest
```

**Note**: for an npm install, `qwen update` only _checks_ for an update and prints the npm
install command above — it does not install the update itself (confirmed 2026-09-15). Run the
`npm install -g` command directly. `qwen update` does install the update for a copy installed by
Qwen's standalone installer. Such a copy (`~/.local/bin/qwen`) can sit ahead of the npm one on
`PATH`, so `npm install -g` alone leaves `qwen --version` unchanged (2026-12-19, macOS); check
`which -a qwen`. `--task update-clis` runs both updaters.

#### OpenCode CLI

Test against OpenCode 2. `opencode upgrade` only updates within the major version that is
installed: a copy from the `opencode-ai` npm package or `opencode.ai/install` stays on 1.x (npm's
`opencode-ai` stops at 1.19.5), and `npm outdated -g` reports it as current. If
`opencode --version` prints 1.x, replace it with the OpenCode 2 package first:

```bash
# Check current version
opencode --version

# One time, if it is 1.x: switch to OpenCode 2
npm uninstall -g opencode-ai
npm install -g @opencode/cli

# Update to latest
opencode upgrade
```

#### Antigravity CLI

Antigravity CLI comes from Google's native installer (it is not on npm). Use the built-in update
command:

```bash
# Check current version
agy --version

# Update to latest
agy update
```

**After updating**: Test CLI integrations with manual test files in `manual-test/`. Before a
release, also run `npm run test:harness` and refresh `versionPolicy.testedWith` as described in
[`dev/reference/HARNESS_VERSION_SUPPORT.md`](dev/reference/HARNESS_VERSION_SUPPORT.md). Updating
CLIs never moves `versionPolicy.minimum`; that rolls separately, early in a cycle.

---

### 2. Update Models

**Frequency**: When new Copilot/Claude/Codex/Gemini models are released

Model lists split into three tracks with different levels of automation. Copilot CLI and
Antigravity CLI models are fully scriptable; Codex/Claude models are inherently manual
because those vendor CLIs have no scriptable "list models" command; Qwen and OpenCode
resolve their model list at runtime, so their `ModelConstants.ts` entries are fallback-only
and rarely need hand updates. ctrlyoke does not query VS Code's Language Model API or
support a chat harness — every model list here is a CLI-facing constant.

#### 2a. Copilot CLI + Antigravity CLI models — fully automated

`COPILOT_CLI_MODEL_IDS` comes straight from `copilot help config`, and
`ANTIGRAVITY_CLI_MODELS`/`ANTIGRAVITY_CLI_MODEL_LABELS` come straight from `agy models`
(the only source that gives verbatim display labels for Antigravity) — both are plain CLI
commands that can be run headlessly with no manual step at all:

```bash
npm run sync-models:discover   # updates COPILOT_CLI_MODEL_IDS and
                                # ANTIGRAVITY_CLI_MODELS/ANTIGRAVITY_CLI_MODEL_LABELS
npm run sync-models            # auto-derives COPILOT_CLI_MODEL_LABELS, propagates to
                                # package.json + workflow-schema.json
```

Or just run `npm run chores -- --task sync-models`, which does both automatically.

**Watch for a removed default.** Discovery replaces the lists wholesale, so a model that `agy`
or `copilot` stops offering simply disappears. If it was a default, `npm run typecheck` fails
(for example `ModelConstants.test.ts` asserting a default is still listed). The Antigravity
default lives in `DEFAULT_MODELS` in `src/types/DashboardConstants.ts`; the same ID also appears
in `schemas/settings-schema.json`, `docs/harnesses/antigravity-cli.md`,
`docs/reference/settings.md`, and the Antigravity bullets in
`.github/instructions/harness-adapters.instructions.md`. Update all of them together.

#### 2b. Codex / Claude CLI models — inherently manual

Neither has a scriptable model-list command to discover from:

- **Codex CLI**: the model list only surfaces via the interactive `/model` slash command
  inside a session — there's no headless `codex <flag>` equivalent to `copilot help config`.
- **Claude CLI**: has no list-models command at all (see the note in `ModelRegistry.ts`);
  its aliases (`sonnet`/`opus`/`haiku`) rarely change.

When these change, update `CODEX_CLI_MODELS` or `CLAUDE_CLI_MODELS`
in `src/utils/ModelConstants.ts` directly, based on vendor release notes or docs, then run
`npm run sync-models` to propagate the change.

#### 2c. Qwen / OpenCode CLI models — resolved at runtime, no chore needed

`QWEN_CLI_MODELS` (fallback list is read from `~/.qwen/settings.json` `modelProviders` at
runtime) and `OPENCODE_CLI_FALLBACK_MODELS` (real list comes from `opencode models`,
user-specific) are both fallback-only constants in `ModelConstants.ts`. Do not hand-maintain
a full model list for either — `sync-models` reports their current fallback entry counts for
visibility but does not (and should not) rewrite them.

#### 2d. Model pricing — fully automated, no hand-maintained table

`src/utils/ModelPricing.ts` has **no hand-typed price table for any harness.** Every harness
(Copilot, Claude, Codex, OpenCode, Qwen, Antigravity) is priced by looking the model up in a
downloaded registry snapshot via `getModelPricingFromRegistry()`
(`src/utils/ModelPricingRegistry.ts`). Adding/removing a model ID in `ModelConstants.ts` never
requires touching `ModelPricing.ts` — there's nothing to edit there.

The registry comes from [models.dev](https://models.dev) — a single, MIT-licensed,
community-maintained model/pricing database
([source](https://github.com/anomalyco/models.dev)) that covers every vendor ctrlyoke's six
harnesses touch, including a `github-copilot` provider bucket that tracks GitHub's own Copilot
billing docs and an `opencode` provider bucket that is the literal upstream catalog OpenCode's
own CLI uses for its model list and cost display (confirmed 2026-08-21) — so OpenCode's own
`<provider>/<model>` IDs match its provider buckets natively.

```bash
npm run sync-model-pricing                      # re-downloads models.dev, regenerates the snapshot
npm run chores -- --task sync-model-pricing      # same, via chores
```

This writes `src/utils/generated/modelPricingRegistryData.json` — a trimmed (cost-fields-only)
snapshot of the full registry, committed to the repo. It is **read at build time via a normal
`import`, never fetched over the network at runtime** — ctrlyoke's cost estimation stays offline
by design (see the "Cost is not spend" notes in
`dev/implemented/PROMPT_TOTAL_TOKEN_USAGE_PLAN.md`). Re-run the sync task periodically (it's
covered by `--task all`) to pick up new models/rates; there is no per-model editing to do by hand
for any harness.

`src/utils/ModelPricingRegistry.ts` matches ctrlyoke's internal model IDs against the registry
per harness:

- **Copilot CLI**: exact/near-exact match against the `github-copilot` provider bucket.
- **Codex CLI**: exact match against the `openai` provider bucket (Codex's own model IDs are
  already fully versioned, e.g. `gpt-5.6-sol`).
- **Claude CLI**: its short aliases (`sonnet`/`opus`/`haiku`/`fable`, plus the `[1m]` variants)
  name a _family_, not a specific dated model — the resolver picks whichever version of that
  family is newest in the `anthropic` bucket every time pricing is resolved, so there's no
  "current version" fact to hand-update as Anthropic ships new models.
- **OpenCode**: its own model IDs are literally `<provider>/<model>` — the resolver uses that
  prefix as an explicit provider hint straight into the matching bucket.
- **Qwen**: matched against the `alibaba` provider bucket.
- **Antigravity**: strips its own reasoning-effort ID suffix (`-high`/`-medium`/`-low`/
  `-thinking`) before matching across the `anthropic`/`google`/`groq` buckets (its fixed model
  list spans those three vendors).

Every match falls back to an exact-only sweep across the rest of the registry as a last resort,
so an unexpected new model ID still has a chance of resolving even before the buckets above are
updated.

**This does not, by itself, unlock cost estimates for Qwen/Antigravity.** Both still have
`HARNESS_TOKEN_SEMANTICS` set to `UNKNOWN` in `ModelPricing.ts` (cache-read/reasoning-token
relationships unverified against a live CLI run — see `dev/implemented/SETTINGS_UI_PARITY_PLAN.md`
and `dev/implemented/PROMPT_TOTAL_TOKEN_USAGE_PLAN.md`), and `calculateAttemptCost` refuses to
compute a cost whenever semantics are `UNKNOWN`, on purpose — a guessed cache/reasoning formula
would produce a confidently wrong number, which is worse than no estimate. What the registry
does change is the _reason_ shown when cost is unavailable, from "unknown model" to "unverified
token semantics" — and once someone verifies those semantics against a live run and updates
`HARNESS_TOKEN_SEMANTICS`, estimates start flowing immediately with no further pricing work
needed. OpenCode doesn't have this blocker in practice: `OpenCodeLogParser` already reads a
self-reported `part.cost` per attempt, which `calculateAttemptCost` prefers over any registry
price, so the registry only matters there as a rare gap-filler when `part.cost` is missing.

Run `npm test` (`src/test/unit/ModelPricing.test.ts` and
`src/test/unit/ModelPricingRegistry.test.ts`) after re-syncing pricing.

#### Verify + commit (all tracks)

1. **Verify changes**:
   - Check `src/utils/ModelConstants.ts`
   - Check `src/utils/generated/modelPricingRegistryData.json` if 2d was re-run
   - Check `package.json` settings
   - Check `schemas/workflow-schema.json`
   - Check `schemas/workflow-schema.yaml`

   **Note**: The YAML schema is auto-generated during the next `npm run compile`.

2. **Commit all updated files**:
   ```bash
   git add src/utils/ModelConstants.ts src/utils/generated/ package.json schemas/
   git commit -m "chore: update model registry with latest models"
   ```

---

### 3. Update VS Code Commands

**Frequency**: When VS Code updates or when we need to refresh the command reference

Keep the checked-in VS Code command dump up-to-date. This is purely a reference artifact —
ctrlyoke doesn't drive VS Code commands as part of any harness.

#### Steps:

1. **Launch extension in dev mode**:
   - Press `F5` in VS Code

2. **List all VS Code commands**:
   - Open Command Palette (`Ctrl+Shift+P` / `Cmd+Shift+P`)
   - Run: `ctrlyoke: List All Commands`
   - This writes the full command list to `dev/reference/VSCODE_COMMANDS.md`

3. **Commit the updated reference file**.

---

### 4. Update Dependencies

**Frequency**: Monthly or when security vulnerabilities are reported

Keep dependencies up-to-date and secure.

#### Steps:

1. **Check for outdated packages**:

   ```bash
   npm outdated
   ```

2. **Update dependencies**:

   ```bash
   # Update all minor/patch versions (stays within package.json's declared ranges)
   npm update

   # Or update a specific package, same constraint
   npm update <package-name>
   ```

   For a major-version bump (`npm install <package-name>@latest` past the declared range), see
   [`MAJOR_DEPENDENCY_UPGRADES.md`](MAJOR_DEPENDENCY_UPGRADES.md) instead.

3. **Run security audit**:

   ```bash
   npm audit

   # Auto-fix vulnerabilities
   npm audit fix

   # Force fix (may introduce breaking changes)
   npm audit fix --force
   ```

4. **Test after updates**:

   ```bash
   # Compile
   npm run compile

   # Run tests
   npm test

   # Run lint
   npm run lint

   # Format code
   npm run format
   ```

   **Note**: A Prettier version bump can shift its output slightly, making
   `format:check` flag files that were already clean under the old version —
   this is expected and `npm run format` fixes it. Watch for a rarer
   Prettier (3.9.6, confirmed 2026-09-15) markdown bug: a **second
   block-level element inside a `- [ ]`/`- [x]` list item** (a paragraph or
   table that starts after a blank line, as opposed to a wrapped line of
   the item's own text) is non-idempotent when authored at the "aligned"
   6-space indent under a checkbox marker — each `--write` pass re-indents
   it further instead of converging. The fix (already applied to the two
   files that had this, `dev/implemented/COPILOT_USAGE_PERIOD_PLAN.md` and
   `dev/implemented/WORKFLOW_CONTEXT_MENU_PLAN.md`) is to author that
   second block at **2-space** indent instead of 6 — Prettier's own
   canonical width for list-item continuation content, which it reprints
   stably. If `format:check` still flags a file immediately after
   `--write` ran on it, don't keep re-running `--write` (the indent just
   keeps growing); `git checkout -- <file>` to discard the drift, then
   dedent the offending block to 2 spaces by hand.

5. **Commit changes**:
   ```bash
   git add package.json package-lock.json
   git commit -m "chore: update dependencies"
   ```

**Not included here**: forcing `typescript`, `@types/vscode`, or any other package to `@latest`
past what `npm update` would pick — that's a deliberate major-version bump, not a routine chore.
See [`MAJOR_DEPENDENCY_UPGRADES.md`](MAJOR_DEPENDENCY_UPGRADES.md).

---

### 5. Sync Models Between Components

**Frequency**: After updating ModelConstants.ts or when models are out of sync

Ensures model definitions are consistent across:

- `src/utils/ModelConstants.ts` (source of truth)
- `package.json` (settings enums)
- `schemas/workflow-schema.json` (validation examples)

```bash
# Check if models are in sync
npm run sync-models:check

# Sync models
npm run sync-models
```

---

### 6. Marketplace PNG Icon

**Frequency**: Only when the icon artwork changes

The Marketplace icon is already in place: `package.json` has `"icon": "images/icon.png"`, a
512x512 PNG. When the artwork changes, re-export `images/icon.png` at 512x512 from the current
master (`images/ctrlyoke-logo-master.svg`), then verify with `vsce package` and a local VSIX
install.

### 7. skills.sh Top Skills Snapshot

**Frequency**: Before each release that isn't a patch release

The Agent & Skills Manager's skills.sh tab lists the top skills before the user searches. skills.sh
serves its leaderboard only to callers holding a Vercel OIDC token, so ctrlyoke bundles a snapshot,
`src/utils/generated/skillsShTopSkills.json`, and labels it with the date it was taken. Refreshing
it needs that token, so it isn't part of `--task all` and can't run unattended.

**One-time setup on each machine** (the `.vercel/` link and the token are gitignored, so they
don't follow you between machines):

```bash
npm i -g vercel        # the Vercel CLI
vercel login           # opens the browser; or pass --token <account API token> to each command below
vercel link            # from the repo root; pick or create any project (it never needs deploying)
```

`vercel link` writes `.vercel/` and offers to add `.env*` to `.gitignore`. Decline, or remove the
line afterwards: `.env` and `.env.*` are already ignored, and a later `.env*` would also cancel
the `!.env.example` exception.

**Each refresh**:

```bash
npm run vercel:env-pull             # writes VERCEL_OIDC_TOKEN; it expires after ~12 hours
npm run sync-skills-snapshot        # or: npm run chores -- --task sync-skills-snapshot
```

`vercel:env-pull` runs `vercel env pull .env.local` and then undoes the `.env*` line Vercel
appends to `.gitignore` on every pull (see the one-time setup above for why it must not stay). If
the pull changed `.gitignore` in any other way, it leaves the file alone and warns. Run it instead
of a bare `vercel env pull`.

The script reads `VERCEL_OIDC_TOKEN` from the environment or from `.env.local` (not `.env`).
An account API token is **not** an OIDC token: skills.sh answers 401 to it. If the script reports
HTTP 401, the OIDC token has expired, so pull it again. If `env pull` writes no
`VERCEL_OIDC_TOKEN`, turn on OIDC Federation under the project's Settings in the Vercel dashboard.

Then check the diff before committing: `generatedAt` is today, there are 100 skills sorted by
installs, and nothing looks out of place. The script drops skills that skills.sh flags as
duplicates, skills not hosted on GitHub, and every skill whose name (slug) a more-installed skill
already has, since copies republished under other owners aren't always flagged. Commit the JSON on its own (`chore: refresh skills.sh
top skills snapshot`).

---

## Pre-Release Checklist

Before releasing a new version, run these tasks:

- [ ] Update CLI tools to latest (chore #1), run `npm run test:harness` once, and set each
      provider's `versionPolicy.testedWith` to the versions that passed
- [ ] Update models (`npm run chores -- --task sync-models`)
- [ ] Refresh the skills.sh top skills snapshot (chore #7; needs a Vercel login)
- [ ] Update VS Code commands (list and document)
- [ ] Update dependencies (`npm update` + `npm audit`)
- [ ] Review [`MAJOR_DEPENDENCY_UPGRADES.md`](MAJOR_DEPENDENCY_UPGRADES.md) for anything worth
      tackling before this release (optional, not blocking)
- [ ] Run full test suite (`npm test`)
- [ ] Run linter (`npm run lint:fix`)
- [ ] Format code (`npm run format`)
- [ ] Build production package (`npm run package`)
- [ ] Test extension manually with various workflows
- [ ] Re-export the PNG icon if the artwork changed (see chore #6)
- [ ] Update CHANGELOG.md with changes
- [ ] Update version in package.json
- [ ] Create .vscodeignore file (if first release)
- [ ] Package VSIX and test locally
- [ ] Tag release and push to GitHub

See "Cutting a release" in [`CONTRIBUTING.md`](CONTRIBUTING.md#cutting-a-release-maintainers)
for the release steps themselves; `release.yml` runs CI (`ci.yml`, every test suite) before it publishes.

---

## Automation Script

The `scripts/chores.mjs` script automates common chores:

```bash
# Run all chores
npm run chores -- --task all

# Run specific tasks
npm run chores -- --task sync-models
npm run chores -- --task sync-model-pricing
npm run chores -- --task sync-skills-snapshot
npm run chores -- --task update-clis
npm run chores -- --task check-clis
npm run chores -- --task update-deps
npm run chores -- --task check-all
```

**Available tasks**:

- `sync-models` - Discover Copilot CLI models (`copilot help config`), auto-derive their
  display labels, and sync the model registry to `package.json`/schema
- `sync-model-pricing` - Re-download the models.dev registry snapshot used to price every
  harness's models (see section 2d)
- `sync-skills-snapshot` - Snapshot the skills.sh leaderboard shown before a skills search.
  Needs a Vercel OIDC token, so `all` skips it (see section 7)
- `update-clis` - Update CLI tools (copilot, claude, codex, qwen, opencode, antigravity)
  via their built-in updaters (npm for Qwen)
- `check-clis` - Check installed CLI tool versions
- `update-deps` - Update and audit dependencies
- `check-all` - Run all checks (lint, format, tests)
- `all` - Run all automated chores (CLI tools, model sync, fallback pricing sync, deps, checks)

---

## Tips

- **Schedule regular maintenance**: Set a monthly reminder to run through these chores
- **After VS Code updates**: Check for new commands and API changes
- **After Copilot updates**: Copilot CLI models refresh automatically via `sync-models`
- **Before major releases**: Run all chores and full test suite
- **Document breaking changes**: Update CHANGELOG.md when CLIs introduce breaking changes

---

## Troubleshooting

### Models not showing in autocomplete

Run the model update workflow (chore #2)

### CLI integration not working

Check CLI versions against the supported minimum (`npm run harness:version-floors`) and update
the CLI (chore #1)

### Security vulnerabilities

Run `npm audit fix` (chore #4)

### Schema or icon changes not appearing

Run `npm run compile` to regenerate schemas and icons (happens automatically during build)
