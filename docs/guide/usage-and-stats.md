# Usage and statistics

ctrlyoke keeps track of what your workflows cost you: tokens, estimated cost and,
where the harness reports it, how much of your plan's quota is left. Everything
is collected locally from the harness sessions ctrlyoke starts. Nothing is
uploaded.

You'll see it in three places:

- next to each harness in the harness pickers, as a quota percentage
- on the **Stats & Usage** settings tab
- in each harness's own terminal UI, through the status line ctrlyoke installs
  (see [Status line](#status-line))

## Quota in the harness picker {#harness-picker}

The **Harness** picker in Workflow Properties and the harness quick picker in
the prompt editor footer show a percentage beside each harness that reports a
quota, such as **Codex 12%**. The badge follows **Quota percent direction**
and shows the fullest quota window. Hover it for every quota window, labeled
as **used** or **remaining**, when each one resets, and when the numbers were
last read, for example "Available | 12% used 5h | 2% used week, resets
11:11 AM 10/18 (updated …)".

## Near-limit warning

When you start a run, ctrlyoke checks the harness of every AI step still
queued. If one of them has a quota window at or above the **Usage warning
threshold** (80% by default), ctrlyoke shows a warning such as "Quota warning: 3
remaining AI attempts queued. Claude Code's 5h window is 86% used and resets at
…". The run still starts; the warning never blocks it. Only fresh quota data
counts, so a value read long ago doesn't trigger it.

## The Stats & Usage tab

Open **Settings → Stats & Usage**.

### Usage collection

![The Usage collection section: Track harness usage, Refresh quota from provider and Save usage history are all checked, Usage warning threshold is 80, and Quota percent direction is set to Used](/screenshots/stats-usage-collection-1344x1036.png)

| Setting                         | What it does                                                                                                                                                                                           |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Track harness usage**         | Records token, cost and quota usage for the harness sessions ctrlyoke starts. It applies to every workspace on this machine, so it is a user setting only.                                             |
| **Refresh quota from provider** | Lets ctrlyoke ask each harness's CLI for your current quota, so the numbers stay up to date between runs. Not every harness can be asked; see [What each harness reports](#what-each-harness-reports). |
| **Save usage history**          | Keeps usage with the project's run history, so totals survive a restart. Off keeps them in memory for this session only.                                                                               |
| **Usage warning threshold**     | The quota percentage at which the [near-limit warning](#near-limit-warning) appears.                                                                                                                   |
| **Quota percent direction**     | Show quota as the percentage **Used** or **Remaining**, on this tab and in the status line.                                                                                                            |

### Workspace statistics

![Workspace statistics for one workspace: tiles for 12 workflows (21 runs), 36 AI steps, 2.2M total tokens, an estimated cost of at least $6.37, 1h 15m executing and 21 run outcomes (19 completed and 2 stopped), then a Harness share bar ranked by AI steps with Claude Code at 33.3%, Copilot CLI 16.7%, Codex 13.9%, Qwen Code 13.9%, OpenCode 11.1% and Antigravity CLI 11.1%](/screenshots/stats-usage-workspace-1344x1456.png)

These totals cover the current workspace's run history:

- **Workflows** (and how many runs), **AI steps**, **Total tokens**,
  **Estimated cost**, **Time executing** and **Run outcomes** (completed,
  stopped and failed).
- **Harness share** compares the harnesses you used, **By AI steps** or **By
  tokens**, with each harness's steps, tokens and estimated cost.

**Refresh** recomputes the statistics (or run **ctrlyoke: Refresh Workspace
Statistics**). Its menu exports them: **Copy summary (Markdown)**, **Download
Markdown** or **Download JSON**.

### Usage per harness

![Usage cards for Copilot CLI and Claude Code. Copilot's quota source is "live from provider · updated 1 minute ago", with daily, weekly and monthly tokens, a note that Copilot bills in AI credits or premium requests, and an AI credits bar at 6594 of 7000. Claude Code's is "live from provider · updated 16 minutes ago", with daily, weekly and monthly tokens and bars for a 5h window at 9% and a week window at 13%, each with its reset time](/screenshots/stats-usage-harness-cards-1344x988.png)

Each harness has a card with the tokens ctrlyoke observed today, this week and
this month, and a bar for each quota window it reports, with its reset time.
The **Quota source** says where the quota came from:

| Quota source                 | Meaning                                                                               |
| ---------------------------- | ------------------------------------------------------------------------------------- |
| **live from provider**       | Read from the harness or provider directly.                                           |
| **from provider logs**       | Read from the harness's local session log, not a live request.                        |
| **enterprise API**           | Read from your organization's enterprise usage API.                                   |
| **not reported by provider** | The harness doesn't expose a quota. Only ctrlyoke's own token counts are shown.       |
| **no data yet**              | Nothing read yet. For a harness that reports quota only during a session, run a step. |

Run **ctrlyoke: Refresh Harness Usage** to read quotas again.

All of these numbers come only from sessions ctrlyoke started. Work you do in a
harness outside ctrlyoke isn't counted.

### Cost estimates

ctrlyoke estimates cost from each step's token counts at API list prices, or
uses the cost the harness itself reports when it reports one. It is not your
subscription spend: on a subscription plan, an estimate shows what the same
tokens would cost at API prices. **≈** marks an estimate. **≥** marks a lower
bound: some steps had no cost, for example because their model has no known
price, so the real figure is higher.

Cache reads and cache writes are priced at their own rates. Claude Code writes
its prompt cache with a 1-hour lifetime, which Anthropic bills at twice the
input rate rather than the usual cache-write rate, so ctrlyoke prices those
writes at twice the model's input rate.

Some models have no known cache-read price. ctrlyoke then prices their cache
reads at the full input rate, and the cost tooltip says the estimate is an
upper bound, because most providers charge less for cache hits. For an exact
figure, add a [model pricing override](#model-pricing-overrides) with the
**Cached input** rate.

List prices come from [models.dev](https://models.dev), an open-source model
pricing database. Each ctrlyoke release bundles a copy, so ctrlyoke never
fetches prices while you work. The Stats tab names this source too.

To hide every cost estimate, in the dashboard and in the CLI, turn off **Show
token cost estimates** on the **General** tab
([`ui.showCostEstimates`](/reference/settings#ui-showcostestimates)).

### Model pricing overrides

ctrlyoke ships a price table for known models. If a model is missing, or you
pay a different rate, add an override under **Model pricing overrides**: pick
a harness, choose or enter a model ID, and enter the rates in US dollars per
million tokens. **Input** and **Output** are required; leave **Cached input**,
**Cache write** and **Reasoning** blank when the harness doesn't report them
separately.

The same overrides in `~/.ctrlyoke/settings.json`
([`modelPricing`](/reference/settings#modelpricing)):

```json
{
  "modelPricing": {
    "codex-cli": {
      "gpt-6-luna": { "inputPerMTok": 1.25, "outputPerMTok": 10 }
    },
    "claude-cli": {
      "claude-haiku-5-5": {
        "inputPerMTok": 1,
        "outputPerMTok": 5,
        "cachedInputPerMTok": 0.1,
        "cacheWritePerMTok": 1.25
      }
    }
  }
}
```

The model ID must match the one the harness reports for the step, which can
differ from what you picked. Claude Code, for example, reports
`claude-haiku-5-5` for the `haiku` alias. Where the editor offers a list of
discovered models, pick from it rather than typing. An override replaces the
built-in price for that model completely, and it also takes priority over a
cost the harness reports itself, as Claude Code does in headless runs and
OpenCode always does. **Cache write** is the standard rate; Claude Code's
1-hour cache writes are priced at twice your **Input** rate.

## Reading a step's token counts {#token-counts}

Hover over the context or total figure in a step's stats row to see its token
counts. A Claude Code step, for example:

```text
Current context window: 119.5k/1M (12%)
Current context window is the last turn only; attempt total sums every turn.
Attempt total: 90.1k tokens
Tokens: 20 in / 4.8k out / 90.1k total | 1M cached | 85.3k cache-created
Compactions: 0
≈$0.73 at API list prices.
```

And a Codex step:

```text
Current context window: 133k/258.4k (51%)
Current context window is the last turn only; attempt total sums every turn.
Cache-read tokens are netted out of the attempt total for this harness.
Attempt total: 165.1k tokens
Tokens: 11.2M in (11M cached) / 22.9k out / 165.1k total
Compactions: 0
≈$0.14 at API list prices.
```

| Line                       | Meaning                                                                                                                                                                                                        |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Current context window** | How much of the model's context window the step's **last** model call used. It is a snapshot, not a sum.                                                                                                       |
| **Attempt total**          | The tokens of every model call in this attempt, added up, **not counting cache reads** (see below). Cache writes are counted. Workspace statistics and the per-harness cards add up these totals.              |
| **Tokens**                 | The parts the total is made of: input (**in**), output (**out**), cache reads (**cached**) and cache writes (**cache-created**), each summed over every model call. Which parts appear depends on the harness. |
| **Compactions**            | How many times the harness compacted its conversation during the step.                                                                                                                                         |
| Cost                       | The [cost estimate](#cost-estimates), with cache reads and writes priced at their own rates.                                                                                                                   |

### Why the numbers don't add up {#why-the-numbers-dont-add-up}

A single step is many model calls: the harness calls the model, runs the tools
it asked for, then calls it again with the results, until the work is done.
Every call sends the **whole conversation so far** again. Providers keep a
prompt cache, so the part of the conversation the model has already seen is
read from the cache instead of being processed again, at a fraction of the
price.

So adding up the input of every call counts the same conversation over and
over. A step that makes 100 model calls while its conversation averages 110k
tokens sends 11 million input tokens, nearly all of them cache hits. That is
what Codex's **11.2M in (11M cached)** means. Counting all of it would make a
long step look hundreds of times bigger than the work in it, so the attempt
total leaves cache reads out. The **cached** figure is still shown, and it
still counts toward the cost estimate. Cache writes stay in the total: they are
input the model processed for the first time.

The context window is different again: it measures the last call only, cache
included, which is why it can be far larger than the attempt total.

The terms:

- **cached** (cache read): input tokens served from the prompt cache.
- **cache-created** (cache write): input tokens written to the prompt cache
  for the first time. Anthropic models charge extra for these. Most other
  providers cache automatically and don't report them.
- **in**: input tokens. Whether it includes the two cache counts depends on
  the harness, as the table below shows.
- **out**: output tokens. Reasoning tokens are part of it for every harness
  except OpenCode, which reports them separately and adds them to the total.

### How each harness reports tokens {#harness-token-reporting}

Each harness takes these numbers from its model provider, and providers split
input differently. Anthropic counts cache reads, cache writes and the rest of
the input separately; OpenAI counts cached tokens as part of the input.
ctrlyoke keeps each harness's own split, so the figures mean slightly
different things:

| Harness     | **in** includes cached?               | Reports cache-created | Attempt total                                          |
| ----------- | ------------------------------------- | --------------------- | ------------------------------------------------------ |
| Claude Code | No                                    | Yes                   | in + cache-created + out                               |
| Codex       | Yes, shown as "11.2M in (11M cached)" | No                    | in − cached + out                                      |
| Qwen Code   | Yes, shown as "… in (… cached)"       | No                    | in − cached + out                                      |
| Copilot     | No                                    | Yes                   | in + cache-created + out                               |
| OpenCode    | No                                    | Yes                   | in + cache-created + out + reasoning                   |
| Antigravity | No                                    | Yes                   | in + cache-created + out, sometimes from the last call |

Codex and Qwen Code count cache writes as part of **in**, so subtracting the
cache reads leaves exactly the new input. The others report cache writes on
their own, so ctrlyoke adds them back.

Claude Code caches almost the entire conversation, so its **in** is often tiny:
in the example above only 20 input tokens were neither read from nor written
to the cache. The 85.3k cache-created tokens are what was new to the model in
that attempt (the prompt, files read, tool output), and the 1M cached tokens
are the conversation being read back on each call. The 90.1k attempt total is
those 85.3k new tokens plus 20 in and 4.8k out.

Runs recorded by ctrlyoke 0.2.1 or earlier left cache writes out of these totals, so
their Claude Code, Copilot, OpenCode and Antigravity figures read lower.

Foreground subagent output and usage are included where the harness exposes a
linked child transcript or event stream. Claude Code counts foreground child
transcripts in both modes; Copilot counts child calls in its event and usage
streams; Codex follows linked child rollouts and skips replayed parent history;
Qwen follows foreground child logs in both modes. Headless Qwen totals come
from process-wide usage, which also includes background memory and extraction
calls. Interactive Qwen has no equivalent process-wide usage total, so those
background calls are not counted. OpenCode and Antigravity include child
output and usage from their linked child sources.

When Antigravity's counts come only from its status line, they can cover the
last model call rather than the whole attempt.

## Status line {#status-line}

Claude Code, Copilot, Qwen Code and Antigravity can show a status line at the
bottom of their terminal UI. Antigravity reports its quota _only_ there, and
Claude Code does too in interactive steps, so ctrlyoke installs its own status
line command for each of these four harnesses. It is how quota tracking works
for them, and you also get a live summary of the model, context and quota
inside the harness. Headless Claude Code steps report their quota in their own
output instead.

::: warning This changes your global harness settings
The status line lives in the harness's machine-wide settings file, for example
`~/.claude/settings.json`. ctrlyoke changes it the first time it runs that
harness, and the change stays in place between runs. If you already had a
status line command, ctrlyoke keeps running it underneath. See
[Files ctrlyoke writes](/harnesses/files-ctrlyoke-writes#status-line) for each
file and how to undo it.
:::

OpenCode and Codex don't support a custom status line.

Configure it in **Settings → Status Line**. These are user settings only, since
the files they change are shared by every project.

![The Status Line tab. "Use a different status line format per harness" is off, so a Shared Status Line Format editor lists seven rows in order: Model, a separator, Context usage, a separator, Usage window 1, a separator and Usage window 2, each with a color picker and a delete button. Below are Add custom text, Reset to default, and Available fields: Peak usage %, CLI version, Directory, Session ID, Git branch, Date and Time. The Claude Code section has statusline tracking enabled, an empty custom statusline command, Use ctrlyoke-style statusline checked, and a live preview reading "cached model · 80.0k/200.0k ctx (40%)"](/screenshots/status-line-tab-1344x1978.png)

### The format

The status line is a row of segments. Drag a row by its handle to reorder it,
pick a color, or delete it. Add a field from **Available fields**, or add your
own text with **Add custom text**. **Reset to default** goes back to the
built-in format: model, context usage and peak usage, ending with a gray
"edit in ctrlyoke" reminder of where to change it. Delete that segment like
any other.

| Field                                  | Shows                                                             |
| -------------------------------------- | ----------------------------------------------------------------- |
| **Model**                              | The model in use                                                  |
| **Context usage**                      | Tokens used against the context window; changes color as it fills |
| **Peak usage %**                       | Whichever quota window is closest to its limit                    |
| **Usage window 1**, **Usage window 2** | The first and second quota windows, with their short labels       |
| **CLI version**                        | The harness's version                                             |
| **Directory**                          | The working directory's name                                      |
| **Session ID**                         | A shortened session ID                                            |
| **Git branch**, **Date**, **Time**     | As named                                                          |

Context usage and the usage fields have an optional label box; leave it empty
for the default label. A color you choose overrides a field's automatic colors.

By default every harness uses the same **Shared Status Line Format**. Turn on
**Use a different status line format per harness** to give each harness its
own.

### Per harness

Each harness has its own section:

- **Enable … statusline tracking** turns ctrlyoke's status line on or off for
  that harness. Turning it off asks whether to restore your previous status
  line command, and stops quota tracking for Antigravity and for interactive
  Claude Code steps.
- **Custom statusline command** is your own status line command, which
  ctrlyoke runs underneath. If you already had one, ctrlyoke fills this in when
  it installs its own.
- **Use ctrlyoke-style statusline** shows ctrlyoke's format. Turn it off to show
  your custom command's output instead, or nothing if there is none. Usage
  tracking keeps working either way.
- **Live preview** renders the format with the harness's latest usage.

## What each harness reports {#what-each-harness-reports}

| Harness     | Quota                                                              | Refresh on demand            |
| ----------- | ------------------------------------------------------------------ | ---------------------------- |
| Copilot     | Monthly premium requests or AI credits; chat and completions       | Yes                          |
| Claude Code | 5-hour and weekly windows, from headless output or the status line | No; updates during a session |
| Codex       | Its rate-limit windows, usually a short one and a weekly one       | Yes, on Codex 0.146 or newer |
| Antigravity | A quota per model tier, through the status line                    | No; updates during a session |
| OpenCode    | None; token counts only                                            | —                            |
| Qwen Code   | None; token counts only                                            | —                            |

Each harness page has the details under **Usage and rate limits**, for example
[Claude Code](/harnesses/claude-cli#usage-and-rate-limits).

## Related

- [Files ctrlyoke writes](/harnesses/files-ctrlyoke-writes#status-line)
- [Compatibility matrix](/harnesses/compatibility)
- [Settings reference: `usageTracking`](/reference/settings#usagetracking)
- [Settings reference: `statusLine`](/reference/settings#statusline)
- [Settings reference: `modelPricing`](/reference/settings#modelpricing)
