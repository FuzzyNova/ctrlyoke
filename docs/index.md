---
layout: home

hero:
  name: ctrlyoke
  text: One interface for every CLI coding agent
  tagline: Have a conversation with your coding agent (Claude Code, Codex, Copilot CLI, and more) in a prompt editor that understands your project. Or hand it a whole spec and let a workflow run it until it's done.
  actions:
    - theme: brand
      text: Quick start
      link: /guide/quick-start
    - theme: alt
      text: Installation
      link: /guide/installation
    - theme: alt
      text: Prompt editor
      link: /guide/prompt-editor
    - theme: alt
      text: GitHub
      link: https://github.com/FuzzyNova/ctrlyoke

features:
  - title: A prompt editor that knows your project
    details: Reference files, symbols, selections, commits, earlier output, skills, and MCP servers with completions. Paste images, see token estimates that include the attached context, and spell check as you type.
    link: /guide/prompt-editor
  - title: Six harnesses, one way of working
    details: Each CLI coding agent you run through ctrlyoke is a harness. Use Antigravity CLI, Claude Code, Codex CLI, Copilot CLI, OpenCode, and Qwen Code with the same editor, output view, and controls.
    link: /harnesses/
  - title: Your toolkit in one place
    details: Find and install MCP servers and skills, manage agents and hooks, and use them with every harness instead of copying them into each CLI's config.
    link: /workflows/mcp-servers
  - title: Every session, searchable
    details: Search prompts, answers, commands, and diffs across every run on every harness, then reopen the run, continue its session, or run it again.
    link: /guide/history
  - title: Usage and quota in one view
    details: See tokens, estimated cost, and each harness's quota where it reports one, and let the usage guard pause a run when a quota window is nearly used up and resume it after the reset.
    link: /guide/usage-and-stats
  - title: Workflows when you need them
    details: Chain prompt and script steps across harnesses, check each step with your own scripts, and let a final step queue more work until the spec is done.
    link: /workflows/
---

## What ctrlyoke is for

ctrlyoke is one interface for every harness you use, whether you're having a conversation with one or running a long workflow. You type a prompt in the dashboard's editor, and completions help you [reference the context it needs](/workflows/context-files): files, folders, symbols, editor selections, Git changes and earlier steps' output. ctrlyoke expands those references, sends the prompt to the harness you pick, and keeps the output, file changes and session history together.

ctrlyoke is not an AI agent and doesn't include one. It calls the harness CLIs you've installed and signed in to, and those keep talking to their own providers under your account. See [How ctrlyoke talks to a harness](/harnesses/#how-ctrlyoke-talks-to-a-harness).

It works the same way however much you send:

- **A conversation**: one prompt at a time, the way you would use the harness on its own, with the editor, history, diffs, and undo around it.
- **A workflow**: prompt and script steps run in order, each on any harness, with [end conditions](/workflows/end-conditions) that check the result before moving on.
- **A dynamic workflow**: a final step reviews the run and [appends more steps](/workflows/dynamic-workflows) until the work is done, for example a plan–implement–review loop or a bug hunt that keeps going.

Build a workflow visually in the dashboard or write it as YAML or JSON, whichever you prefer. Either way it's a file you can run again, share, or run in CI. A single prompt can also be saved as a Markdown file.

It ships in two forms:

| Form              | What it is                                                                                                                                                              |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| VS Code extension | Dashboard UI, prompt editor, embedded terminal, schema validation, and harness orchestration inside VS Code                                                             |
| `ctrlyoke` CLI    | Headless or interactive workflow execution from a terminal or CI job, and [`ctrlyoke server`](/cli/server), which opens the same dashboard in a browser without VS Code |

To open the dashboard without VS Code, run `npx ctrlyoke server --open` in your project folder. See [Installation](/guide/installation) for both options.

Both include a built-in MCP server, [`ctrlyoke-mcp`](/cli/ctrlyoke-mcp), and a set of built-in skills. A step that enables `ctrlyoke-mcp` can work on its own run: it can read earlier steps' output, [append more steps](/workflows/dynamic-workflows) (this is how a final step keeps a review or bug-hunt loop going), and coordinate with the other steps in its [parallel group](/workflows/parallel-steps).

## Where to start

- New here: [Installation](/guide/installation) and [Quick start](/guide/quick-start)
- Writing workflows: [Workflow overview](/workflows/) and [YAML format](/workflows/yaml-format)
- Choosing a harness: [Harness overview](/harnesses/)
- Looking up fields: [Workflow schema reference](/reference/workflow-schema)
