# Marketing Improvements

**Status:** Backlog
**Context:** Follow-ups to the December 2026 switch from "One workflow engine for every CLI coding agent" back to "One interface for every CLI coding agent". See [Why "interface" and not "workflow engine"](../reference/CORE_FEATURES.md#why-interface-and-not-workflow-engine) in `CORE_FEATURES.md`.

## The problem these address

An AI assistant asked "should I install ctrlyoke on my headless server to talk to my agents remotely?" recommended against it. It believed that:

1. ctrlyoke is mainly for running YAML workflows, not one-off conversations;
2. the remote dashboard is behind a paywall; and
3. tmux, a vendor's remote control, or a mobile SSH app would do the job better.

Point 1 came from our own copy: the README, the docs home, the meta description, and the package description all opened with "workflow engine". The tagline pass fixed those surfaces. The items below are what the pass left out: changes to media, page structure, or positioning that need more than a copy edit.

## 1. Hero media: a conversation first, then a workflow

The landing hero video (`hero-*` in `images/screenshots/`) and the README GIF (`readme-demo-900x600.gif`) both show a six-step multi-harness workflow. That is the first thing a visitor sees, and it says "workflow tool" louder than any headline.

Re-record so the first beat is a conversation and the second is a workflow:

1. Type one prompt in the editor with a file chip, a selection chip, and a pasted image; the token estimate updates.
2. Send it to Claude Code; the answer streams, an edit lands as a diff, and one edit is undone.
3. Ask a follow-up in the same session.
4. Cut to the Large Spec Loop template: queued steps on Codex and Copilot CLI, the final step reviewing and appending the next round.

An alternative is a two-tab hero ("A conversation" / "A whole spec") using `ScreenshotTabs`-style switching over two `DemoVideo`s. Either way the capture belongs in `npm run media` (`media/README.md`), and the README GIF should follow the same sequence.

**Decided and captured 2026-12-15 (hero video, poster and README GIF in `images/screenshots/`; details in "Retake pass for the December UI" in [`SCREENSHOTS_AND_MEDIA_PLAN.md`](../implemented/SCREENSHOTS_AND_MEDIA_PLAN.md)):** one continuous clip, both halves replayed, so retakes cost nothing. First a conversation with Claude Code (`media/fixtures/runs/conversation`, recorded once live in the capture host): a selection chip, a pasted screenshot and a file reference, the answer streaming at real speed so the output's fade-in and scroll show, then "Looks good, commit it." Then a card ("…or hand it a whole workflow") and the existing six-harness hero workflow, sped up, with one minimap jump. The Large Spec Loop was set aside for the hero: replay can't reproduce its `append_step` calls (the MCP server never runs under replay, so no steps get queued), its defaults put one harness on every step, and a pass is mostly review text. It suits a clip of its own once replay re-creates appended steps. The undo beat was dropped: Undo opens a confirmation dialog that prints absolute paths, and the "Every result, with undo" section already shows it.

## 2. A "What your CLI doesn't do" section

Gather the features the native CLIs lack into one comparison on the landing page, right after the harness deck and the "Your CLI and your account" strip. Today they are spread across six sections, and a reader skimming for "why not just use the CLI?" never sees them side by side.

Draft:

| In the terminal                                                         | In ctrlyoke                                                                                                                                                                         |
| ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A text box                                                              | A prompt editor with references to files, symbols, selections, commits, earlier steps, secrets, skills, and MCP servers; completions, token estimates, image paste, and spell check |
| MCP servers and skills configured separately in each CLI's config files | One manager: browse the MCP Registry and skills.sh, import from your configs, export to any harness                                                                                 |
| Each CLI's own transcript folder                                        | One searchable history across every run on every harness                                                                                                                            |
| Quota shown per CLI, if at all                                          | Quota beside every harness in one picker, and a usage guard that pauses a run near a limit and resumes it after the reset                                                           |
| `git diff` after the fact                                               | A diff on every edit, with undo per edit, per file, or for the whole run                                                                                                            |
| SSH and tmux                                                            | A browser workspace with an editor, language servers, source control, and the live terminal                                                                                         |
| Retyping last week's prompt                                             | Favorites, templates, presets, and one-click re-run with a different harness                                                                                                        |

Before publishing:

- Check every left-column claim against the current release of Claude Code, Codex CLI, and Copilot CLI. Vendors add features quickly, and a stale "the CLI can't do X" costs credibility.
- Follow the guardrails in `CORE_FEATURES.md`: say "in the terminal" or "the native CLI", never "no other tool"; qualify quota as "where the harness reports it"; qualify remote access with "when hosted access is configured".
- Consider making "The interface your coding agents are missing" the section heading.

## 3. Hero badge that doesn't exclude headless servers

The **VS Code Extension** badge above the headline tells a reader on a Linux server that ctrlyoke isn't for them, but `ctrlyoke server` runs the full dashboard without VS Code. Options:

- Change the badge to "VS Code extension · CLI · Browser".
- Keep the badge and add a line under the CTAs: "No VS Code? Run `npx ctrlyoke server`." (`docs/cli/server.md` confirms `npx ctrlyoke` works.)

Whichever we pick, update the "VS Code identity" section of `CORE_FEATURES.md` to match.

## 4. A headless-server and remote-access story

Point 3 of the problem is partly a pricing decision (remote access is Pro) and partly missing copy. Make the trade clear where an evaluator looks:

- State in the README's opening section, not only under "Browser dashboard", that the dashboard on `localhost` is free and remote access has a 14-day trial with no card.
- Add a docs page or landing section that answers the headless-server question head-on: install the CLIs and ctrlyoke on the server, run `ctrlyoke server`, and connect from a laptop or phone. Compare it honestly with tmux + SSH and with single-vendor remote control. Lead with what those don't give you: one interface for several harnesses, the prompt editor, history, undo, and the workspace viewer.
- `dev/implemented/HEADLESS_SERVER_FIRST_RUN_PLAN.md` and `DOCKER_SERVER_IMAGE_PLAN.md` cover the product side; this item is only the marketing side.

## 5. Proof from dogfooding

ctrlyoke is built in ctrlyoke: day-to-day development happens in conversations in its dashboard, and large features ship through the Large Spec Loop. A short, true line such as "ctrlyoke is built in ctrlyoke, one conversation and one spec loop at a time" makes the conversation use case concrete. Use it in body copy, a launch post, or the closing CTA, not in the hero.

## 6. "How it works" strip and remaining body copy

After the hero change, reread the landing page top to bottom for workflow-first wording:

- "How it works" step 2 ("Steer") and step 3 ("Automate") are fine, but step 1 could mention that a single prompt is a complete way to use ctrlyoke.
- The "Prompt editor" section sits below "Build visually, or edit as YAML". Consider swapping them so the everyday feature comes before the automation one, matching the messaging hierarchy in `CORE_FEATURES.md`.
- The features grid ("The same tools, whichever harness runs") could gain a toolkit-manager card linking to the MCP and skills managers, plus a usage and quota card.

## 7. Marketplace listing and launch copy

- The Marketplace page comes from the root `package.json` and `README.md`. The npm page is separate: `scripts/build-npm-package.mjs` writes its description and keywords and copies `scripts/npm-package/README.md`. Both were updated to the new positioning, and the npm README now carries the hero GIF. Check how each renders after the next release (`npm view ctrlyoke description`), and keep the two READMEs in step when the hero media is re-recorded.
- The GitHub repository's "About" description and topics are set in GitHub's settings, not in the repo; update them to the new tagline by hand.
- Re-upload `images/social-preview.png` as the GitHub social preview (Settings → General → Social preview); the file itself was regenerated in the tagline pass.
