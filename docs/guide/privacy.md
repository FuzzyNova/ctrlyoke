# Privacy and telemetry

ctrlyoke runs on your machine. Your prompts, code and AI output stay between you and the harness
CLIs you choose to run; ctrlyoke doesn't send them to us. This page is the practical summary. The
[Privacy Policy](https://ctrlyoke.dev/privacy) is the authoritative text.

## What ctrlyoke never sends to us {#what-never-leaves-your-machine}

ctrlyoke doesn't send any of this to Fuzzy Nova. Optional features you choose to use can
contact other services directly; see [Other network requests](#other-network-requests).

- prompt text, workflow files, and AI output
- source code, file contents, file paths, and workspace or repository names
- run history, session IDs, and workflow identifiers
- secrets, which stay on your machine, in your OS credential store or your environment
- names of agents, skills, MCP servers and end-condition scripts

The harnesses are separate programs. Copilot CLI, Claude Code, Codex, OpenCode, Qwen Code and
Antigravity send your prompts and code to their own providers under your own accounts, following
their own privacy policies.

## Telemetry

Only the **VS Code extension** sends telemetry, through Microsoft's `@vscode/extension-telemetry`
library. It contains operational data: which harness and execution mode ran, counts and durations,
feature flags, outcome and error type names, and the extension, VS Code and OS versions. When
the extension hits an unexpected error, VS Code also reports its message and stack trace, with
file paths and other personal-looking values redacted. The library adds pseudonymous VS Code
machine and device IDs and a per-launch session ID. The Privacy Policy lists every category.

**To turn it off**, set VS Code's `telemetry.telemetryLevel` to `off`. ctrlyoke follows that
setting; there is no separate ctrlyoke switch.

The **headless `ctrlyoke` commands other than `ctrlyoke server`,
`ctrlyoke license activate`, `ctrlyoke license deactivate`, and
`ctrlyoke-mcp` send no telemetry and make no network requests of their own**.
`ctrlyoke license status` checks the stored license locally. `ctrlyoke server`
checks the Pro license for remote access, including LAN HTTPS, and may contact
Keygen to refresh a cached online Pro license. When push notifications are
enabled, it also sends notifications to browser push services. If you agree to
automatic update checks, or choose **Check for updates**, it asks the npm
registry for the latest ctrlyoke version. See [Other network
requests](#other-network-requests).

## Other network requests

_Last updated: December 31, 2026_

Each of these happens only after you take the action in the first column. The update check and
push notifications then continue until you turn them off. The services named may log your IP
address under their own privacy policies.

| When                                                                                                                                         | Contacts                                               | What is sent                                                                                                                |
| -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------- |
| You activate, refresh or deactivate a Pro license online                                                                                     | Keygen (license service)                               | License key, a machine identifier, OS platform, and your IP address                                                         |
| You open the **MCP Registry** tab in the MCP manager, search it, or page through it                                                          | `registry.modelcontextprotocol.io`                     | Your search text and your IP address                                                                                        |
| You choose **Browse skills.sh** in the Agent & Skills Manager, or search it                                                                  | `skills.sh` (run by Vercel)                            | Your search text, the public `owner/repo` and name of each result shown (to fetch its security audits), and your IP address |
| You review or install a skill from skills.sh                                                                                                 | `api.github.com`, `raw.githubusercontent.com`          | The skill's public `owner/repo` and file paths, and your IP address                                                         |
| You check skills from skills.sh for updates                                                                                                  | `api.github.com`, `raw.githubusercontent.com`          | The public `owner/repo` of each installed skill, and your IP address                                                        |
| You choose **Browse community templates** or **Refresh** in Settings → Templates, or install a community template                            | `cdn.jsdelivr.net`                                     | The library's index and template file names, and your IP address                                                            |
| You agree to automatic update checks for `ctrlyoke server` (shortly after it starts, then about once a day), or choose **Check for updates** | `registry.npmjs.org` (run by npm, Inc., United States) | The name of the ctrlyoke package and your IP address                                                                        |
| Push notifications are on (Pro)                                                                                                              | Your browser vendor's push service                     | An encrypted notification for your subscribed browser or phone, and the IP address of the machine running ctrlyoke          |

Activating Pro offline with a signed license file sends nothing. The 14-day remote-access trial
is tracked locally and sends nothing.

## The hosted dashboard

The browser dashboard is served **from your own machine**. Its traffic never passes through
Fuzzy Nova's servers.

- By default it listens only on `localhost`.
- LAN and remote access (Pro) exposes it to other devices that can reach your machine. Anyone
  with the dashboard URL, which includes its access token, can see and control your workflows,
  including prompts and output. Treat that URL like a password, and use HTTPS for anything beyond
  a trusted network.

## Local files

ctrlyoke writes logs to `.ctrlyoke/logs/` in the workspace, and run history under
`~/.ctrlyoke` (or `.ctrlyoke/.runs/` in workspace storage mode). They contain your prompts and
output and stay local. Delete them whenever you like; `ctrlyoke history prune` removes history for
projects that no longer exist. Runs and workflows you delete from the dashboard first go to
Recently deleted (a `.trash` directory beside the run history) and are removed for good after
`storage.trashRetentionDays`; `ctrlyoke history trash empty` removes them sooner.
