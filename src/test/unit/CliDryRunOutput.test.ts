import * as assert from "assert";
import { execFileSync } from "child_process";
import chalk from "chalk";
import * as path from "path";
import { suite, test, setup, teardown } from "mocha";
import { buildCliPreviewJsonResult } from "../../cli/CliJsonResultBuilder";
import { CliTerminalFormatter } from "../../cli/CliTerminalFormatter";
import type {
  InlineChildPreview,
  WorkflowExecutionPreview,
} from "../../types/ExecutionPreviewTypes";
import {
  PREVIEW_PROMPT_CATEGORIES,
  PREVIEW_PROMPT_CATEGORY_LABELS,
  PREVIEW_TRUNCATION_REASON_COPY,
  PREVIEW_TRUNCATION_REASONS,
  type PreviewPromptCategory,
} from "../../types/DashboardConstants";

function previewFixture(): WorkflowExecutionPreview {
  return {
    parallelGroups: [],
    parallelGroupPreflights: [],
    workflow: {
      name: "fixture",
      stepCount: 1,
      harnessIds: ["claude-cli"],
      totalByteCount: 12,
      totalTokenEstimate: 3,
      workspaceMutationCount: 0,
    },
    diagnostics: [
      {
        code: "compatibility.example",
        severity: "warning",
        harnessId: "claude-cli",
        capability: "permissions",
        state: {
          fidelity: "partial",
          mechanism: "native",
          verification: "verified",
        },
        message: "A shared diagnostic",
      },
    ],
    steps: [
      {
        stepIndex: 0,
        type: "prompt",
        resolvedProperties: {
          harnessId: "claude-cli",
          executionMode: "headless",
          continuationMode: "new-session",
          session: { present: false },
          skills: [],
          mcpServerIds: ["private"],
          hooks: [],
          permissions: { allowedRules: [], deniedRules: [] },
          limits: {
            maxQueueSteps: -1,
            maxExecutionSeconds: 900,
            maxPromptTimeoutSeconds: -1,
            scriptTimeoutSeconds: 3600,
            violations: [],
            maxStepsSource: "setting queue.maxSteps",
          },
          conditions: { pre: [], end: [], retry: { maxAttempts: 1 } },
          propertySources: {},
        },
        command: {
          executable: "claude",
          args: ["--header", "Bearer abcdefghijklmnopqrst"],
          displayCommand: "claude --header Bearer abcdefghijklmnopqrst",
          displayShell: "posix",
          requiresShellVerbatimArgs: false,
          cwd: "workspace",
          environmentKeys: ["PRIVATE_API_KEY"],
        },
        mcpApplication: {
          injectionMethod: "inline-cli-config",
          servers: [
            {
              id: "private",
              transport: "stdio",
              toolFilters: [],
              environmentKeys: ["PRIVATE_API_KEY"],
              inlineConfigFragment: '{"api_key":"super-secret-value"}',
            },
          ],
        },
        workspaceMutations: [],
        variables: [],
        conditions: { pre: [], end: [], retry: { maxAttempts: 1 } },
        diagnostics: [],
      },
    ],
  };
}

/** `out/test/unit` -> `out`: these cases require the compiled formatter. */
const COMPILED_ROOT = path.resolve(__dirname, "..", "..");

/**
 * Runs `body` in a child Node process with the compiled formatter and
 * `CLI_EVENT_TYPES` already required, and returns everything it wrote to
 * stdout.
 *
 * `FORCE_COLOR: "0"` is the load-bearing part. See the suite's `setup` below:
 * the child inherits the environment, so without this it colours its output
 * exactly when the developer's terminal is a TTY.
 */
function runFormatterScript(body: string): string {
  const requirePath = (...segments: string[]): string =>
    JSON.stringify(path.join(COMPILED_ROOT, ...segments));
  return execFileSync(
    process.execPath,
    [
      "-e",
      `const { CliTerminalFormatter } = require(${requirePath("cli", "CliTerminalFormatter.js")});
const { CLI_EVENT_TYPES, OPERATION_STATUS, COMPACTION_TRIGGERS, SCRIPT_OUTPUT_SOURCES, WORKTREE_MERGE_OUTCOMES, WORKTREE_LANDING_OUTCOMES, WORKTREE_DIRECTORY_STATES, WORKFLOW_TOKEN_COVERAGE } = require(${requirePath("types", "DashboardConstants.js")});
${body}`,
    ],
    { encoding: "utf8", env: { ...process.env, FORCE_COLOR: "0" } }
  );
}

suite("CLI dry-run output", () => {
  /**
   * These cases assert on the formatter's *structure* — heading text, ordering,
   * indentation — so they must see it uncoloured, and chalk's level is ambient:
   * `npm` exports `FORCE_COLOR` to the scripts it runs whenever its own stdout
   * is a TTY, and chalk honours that in preference to `isTTY`. That is why a
   * bare `npm test` failed here while `npm test > out.log` passed — the
   * redirect is what stopped npm exporting the variable. Pin the level instead
   * of inheriting it; the one case that needs colour turns it back on itself.
   */
  let previousChalkLevel: typeof chalk.level;

  setup(() => {
    previousChalkLevel = chalk.level;
    chalk.level = 0;
  });

  teardown(() => {
    chalk.level = previousChalkLevel;
  });

  /**
   * `--no-color` used to be implemented as `process.env.NO_COLOR = "1"` inside
   * the command action, which never took effect: chalk 5 resolves its level
   * once while the module initializes, and in the bundle that is long before
   * any action runs. The flag therefore did nothing in a TTY — the only place
   * it could have mattered, since a redirected stream is already uncoloured.
   * These two cases pin the mechanism rather than the symptom.
   */
  test("setColorEnabled(false) strips colour from subsequent chalk calls", () => {
    chalk.level = 3;
    process.env.NO_COLOR = "1";
    try {
      assert.strictEqual(
        chalk.red("x"),
        "\u001b[31mx\u001b[39m",
        "an env write after chalk initialized must not be what disables colour"
      );

      CliTerminalFormatter.setColorEnabled(false);

      assert.strictEqual(chalk.level, 0);
      assert.strictEqual(chalk.red("x"), "x");
      assert.strictEqual(chalk.bold(chalk.dim("y")), "y");
      assert.strictEqual(chalk.hex("#ff0000")("z"), "z");
    } finally {
      delete process.env.NO_COLOR;
    }
  });

  test("setColorEnabled(true) leaves chalk's own stream detection alone", () => {
    chalk.level = 0;
    CliTerminalFormatter.setColorEnabled(true);
    assert.strictEqual(
      chalk.level,
      0,
      "omitting --no-color must not force colour onto a redirected stream"
    );
  });

  test("keeps concurrent headless bursts identified by target", () => {
    const output = runFormatterScript(
      `CliTerminalFormatter.renderEvents([{ type: CLI_EVENT_TYPES.TEXT, data: { text: "research" } }], { stepIndex: 1, stepName: "research-auth" });
CliTerminalFormatter.renderEvents([{ type: CLI_EVENT_TYPES.TEXT, data: { text: "done" } }], { stepIndex: 2, stepName: "unit-tests" });
CliTerminalFormatter.flushStreamingBuffer();`
    );

    assert.ok(output.includes("[2 research-auth] research"));
    assert.ok(output.includes("[3 unit-tests] done"));
  });

  test("prints spawn labels and keeps interleaved child text attributed", () => {
    const output = runFormatterScript(`
const target = { stepIndex: 0, stepName: "work" };
CliTerminalFormatter.renderEvents([
  { type: CLI_EVENT_TYPES.TEXT, timestamp: 0, data: { text: "parent\\n" } },
  { type: CLI_EVENT_TYPES.TOOL_CALL, timestamp: 1, data: { id: "spawn", name: "Agent", parameters: { description: "Inspect tests" }, subagentSpawn: { state: "running", children: [{ agentId: "a", label: "researcher" }, { agentId: "b", label: "tester" }] } } },
], target);
CliTerminalFormatter.renderEvents([
  { type: CLI_EVENT_TYPES.TOOL_CALL, timestamp: 4, data: { id: "spawn", name: "Agent", parameters: { description: "Inspect tests" }, result: { success: true }, subagentSpawn: { state: "completed", children: [{ agentId: "a", label: "researcher" }, { agentId: "b", label: "tester" }] } } },
  { type: CLI_EVENT_TYPES.TEXT, timestamp: 2, subagent: { parentToolCallId: "spawn", agentId: "a" }, data: { text: "research\\n" } },
  { type: CLI_EVENT_TYPES.TEXT, timestamp: 3, subagent: { parentToolCallId: "spawn", agentId: "b" }, data: { text: "testing\\n" } },
], target);
CliTerminalFormatter.flushStreamingBuffer(target);
`);
    assert.ok(output.includes("Agent · researcher, tester …"));
    assert.ok(output.includes("[researcher] research"));
    assert.ok(output.includes("[tester] testing"));
    assert.ok(output.includes("[1 work] parent"));
    assert.ok(output.includes("Subagents completed"));
  });

  test("increases indentation for nested subagents", () => {
    const output = runFormatterScript(`
const target = { stepIndex: 0, stepName: "work" };
CliTerminalFormatter.renderEvents([
  { type: CLI_EVENT_TYPES.TOOL_CALL, data: { id: "root", name: "Agent", parameters: {}, subagentSpawn: { state: "running", children: [{ agentId: "a", label: "researcher" }] } } },
  { type: CLI_EVENT_TYPES.TOOL_CALL, subagent: { parentToolCallId: "root", agentId: "a" }, data: { id: "nested", name: "Agent", parameters: {}, subagentSpawn: { state: "running", children: [{ agentId: "g", label: "grandchild" }] } } },
  { type: CLI_EVENT_TYPES.TEXT, subagent: { parentToolCallId: "nested", agentId: "g" }, data: { text: "nested work" } },
], target);
CliTerminalFormatter.flushStreamingBuffer(target);
`);
    assert.ok(output.includes("    [grandchild] nested work"));
  });

  test("renders user steers once and preserves event order without dangling prefixes", () => {
    const output = runFormatterScript(
      `const target = { stepIndex: 1, stepName: "recall-info" };
CliTerminalFormatter.renderEvents([
  { type: CLI_EVENT_TYPES.USER_STEER, data: { text: "What is my favorite color?" } },
  { type: CLI_EVENT_TYPES.FILE_READ, data: { path: "notes.md", status: OPERATION_STATUS.INITIATED } },
  { type: CLI_EVENT_TYPES.TEXT, data: { text: "Orange." } },
], target);
CliTerminalFormatter.flushStreamingBuffer();`
    );

    assert.strictEqual(
      (output.match(/What is my favorite color\?/g) ?? []).length,
      1
    );
    assert.ok(output.includes("[2 recall-info]"));
    assert.ok(
      output.indexOf("[2 recall-info]") < output.indexOf("User message")
    );
    assert.ok(output.indexOf("User message") < output.indexOf("Orange."));
    assert.ok(output.includes("[2 recall-info] Orange."));
    assert.strictEqual((output.match(/\[2 recall-info\]/g) ?? []).length, 3);
  });

  test("renders status messages on a new line after streamed text", () => {
    const output = runFormatterScript(
      `CliTerminalFormatter.renderStreamingChunk("the response");
CliTerminalFormatter.renderStatusMessage("Attempt completed", "info");`
    );

    assert.match(output, /the response\n\n│ ℹ Attempt completed/u);
  });

  test("renders MCP parameters and results in terminal output", () => {
    const output = runFormatterScript(
      `CliTerminalFormatter.renderEvent({
  type: CLI_EVENT_TYPES.MCP_TOOL_CALL,
  data: {
    server: "queue",
    tool: "append",
    parameters: { prompt: "terminal parameter output" },
    result: { success: true, output: "terminal result output" },
  },
});`
    );

    assert.ok(output.includes("MCP: queue.append"));
    assert.ok(output.includes('{"prompt":"terminal parameter output"}'));
    assert.ok(output.includes("⎿  terminal result output"));
  });

  test("renders ctrlyoke MCP summaries and terminal bodies from settled results", () => {
    const output = runFormatterScript(`CliTerminalFormatter.renderEvents([
  { type: CLI_EVENT_TYPES.MCP_TOOL_CALL, data: {
    server: "ctrlyoke", tool: "post_note",
    result: { success: true, output: JSON.stringify({ text: "Recorded note body" }) }
  } },
  { type: CLI_EVENT_TYPES.MCP_TOOL_CALL, data: {
    server: "ctrlyoke", tool: "append_step", parameters: { steps: [{ prompt: "Implement feature", name: "Feature" }] },
    result: { success: true, output: JSON.stringify({ success: true, stepsAdded: 1, insertIndex: 0, insertedEndIndex: 0, destination: "queue", placement: { insertedIndex: 0 }, parallelGroupsAdded: [] }) }
  } },
]);`);

    assert.ok(output.includes("Note → all"));
    assert.ok(output.includes("Recorded note body"));
    assert.ok(output.includes("Appended 1 step at #1"));
    assert.ok(output.includes("#1 · Feature"));
  });

  test("falls back to generic MCP results when parsing fails or the tool errors", () => {
    const output = runFormatterScript(`CliTerminalFormatter.renderEvents([
  { type: CLI_EVENT_TYPES.MCP_TOOL_CALL, data: {
    server: "ctrlyoke", tool: "post_note", parameters: { text: "bad params" },
    result: { success: true, output: "not valid result json" }
  } },
  { type: CLI_EVENT_TYPES.MCP_TOOL_CALL, data: {
    server: "ctrlyoke", tool: "post_note", parameters: { text: "failed" },
    result: { success: false, error: "Error: unavailable" }
  } },
]);`);

    assert.ok(output.includes('MCP: ctrlyoke.post_note {"text":"bad params"}'));
    assert.ok(output.includes("not valid result json"));
    assert.ok(output.includes("Error: unavailable"));
  });

  test("streams a Bash command once across initiated and completed batches", () => {
    const output = runFormatterScript(`
const target = { stepIndex: 0, stepName: "build", key: "queue:0" };
CliTerminalFormatter.renderEvents([{ type: CLI_EVENT_TYPES.BASH_COMMAND, data: {
  status: OPERATION_STATUS.INITIATED, command: "echo hello"
} }], target);
CliTerminalFormatter.renderEvents([{ type: CLI_EVENT_TYPES.BASH_COMMAND, data: {
  status: OPERATION_STATUS.COMPLETED, command: "echo hello", output: "hello\\n", exitCode: 0
} }], target);
`);

    assert.strictEqual((output.match(/\$ echo hello/g) ?? []).length, 1);
    assert.ok(output.includes("$ echo hello …"));
    assert.ok(output.includes("hello\n"));
  });

  test("renders a same-batch Bash operation as one settled block", () => {
    const output = runFormatterScript(`
CliTerminalFormatter.renderEvents([
  { type: CLI_EVENT_TYPES.BASH_COMMAND, data: { status: OPERATION_STATUS.INITIATED, command: "echo hello" } },
  { type: CLI_EVENT_TYPES.BASH_COMMAND, data: { status: OPERATION_STATUS.COMPLETED, command: "echo hello", output: "hello\\n", exitCode: 0 } },
], { stepIndex: 0, stepName: "build", key: "queue:0" });
`);

    assert.strictEqual((output.match(/\$ echo hello/g) ?? []).length, 1);
    assert.ok(!output.includes("…"));
  });

  test("renders execution guardrails with one unlimited label and shared stop messages", () => {
    const output = runFormatterScript(`
CliTerminalFormatter.renderExecutionPreview(${JSON.stringify(previewFixture())});
`);
    assert.ok(output.includes("Execution guardrails"));
    assert.ok(output.includes("Queue steps: unlimited"));
    assert.ok(output.includes("Workflow duration: 900 seconds"));
    assert.ok(output.includes("Prompt timeout: unlimited"));
    assert.ok(output.includes("Script timeout: 3600 seconds"));
  });

  test("lists unfinished steps ahead of the step list", () => {
    const preview = {
      ...previewFixture(),
      unfinishedSteps: [
        {
          stepIndex: 1,
          message:
            "Step 2 is empty, so it can't run until it is written or disabled",
        },
      ],
    };
    const output = runFormatterScript(`
CliTerminalFormatter.renderExecutionPreview(${JSON.stringify(preview)});
`);
    assert.ok(output.includes("Unfinished steps"));
    assert.ok(output.includes("⚠ Step 2 is empty, so it can't run"));
    assert.ok(output.indexOf("Unfinished steps") < output.indexOf("Steps\n"));
  });

  test("renders a file workflow step as 'Runs <file>' and an inline one as its child run", () => {
    const fixture = previewFixture();
    const [prompt] = fixture.steps;
    fixture.steps = [
      {
        ...prompt,
        stepIndex: 0,
        type: "workflow",
        stepName: "verify",
        command: undefined,
        mcpApplication: undefined,
        subWorkflow: { source: "file", workflowPath: "flows/verify.yaml" },
      },
      {
        ...prompt,
        stepIndex: 1,
        subWorkflow: {
          source: "inline",
          childName: "Release · step 2",
          worktree: {
            mode: "named",
            origin: "authored",
            branch: "lane/docs",
            eligible: true,
            plannedDirectoryIsExact: false,
          },
        },
      },
    ];
    const output = runFormatterScript(`
CliTerminalFormatter.renderExecutionPreview(${JSON.stringify(fixture)});
`);
    const lines = output.split("\n");
    const file = lines.indexOf("Step 1 — verify (workflow)");
    assert.ok(file >= 0, output);
    assert.strictEqual(lines[file + 1], "  Runs flows/verify.yaml");
    assert.strictEqual(lines[file + 2], "");
    const inline = lines.indexOf("Step 2 (prompt)");
    assert.strictEqual(
      lines[inline + 1],
      "  Child run: Release · step 2 · runs in its own worktree (lane/docs)"
    );
    assert.strictEqual(lines[inline + 2], "  Harness: claude-cli");
  });

  test("indents a nested inline child's steps, groups and final step under its child run line", () => {
    const fixture = previewFixture();
    const [prompt] = fixture.steps;
    const leaf = (stepIndex: number, stepName: string) => ({
      ...prompt,
      stepIndex,
      stepName,
      command: undefined,
      mcpApplication: undefined,
    });
    const inner: InlineChildPreview = {
      summary: "Inline workflow: 1 step",
      queueStepCount: 1,
      finalStepOnly: false,
      steps: [leaf(0, "deep")],
      parallelGroups: [],
      parallelGroupPreflights: [],
    };
    const outer: InlineChildPreview = {
      summary: "Inline workflow: 3 steps + final step",
      queueStepCount: 3,
      finalStepOnly: false,
      steps: [
        {
          ...leaf(0, "inner"),
          type: "workflow",
          subWorkflow: { source: "inline", childName: "inner", nested: inner },
        },
        { ...leaf(1, "a"), parallelGroupId: "g" },
        { ...leaf(2, "b"), parallelGroupId: "g" },
      ],
      finalStep: leaf(3, "wrap"),
      parallelGroups: [{ id: "g", startIndex: 1, endIndex: 2, failFast: true }],
      parallelGroupPreflights: [
        { parallelGroupId: "g", effectiveWidth: 2, executableMemberCount: 2 },
      ],
    };
    fixture.steps = [
      {
        ...leaf(0, "lane"),
        type: "workflow",
        subWorkflow: { source: "inline", childName: "lane", nested: outer },
      },
    ];
    const output = runFormatterScript(`
CliTerminalFormatter.renderExecutionPreview(${JSON.stringify(fixture)});
`);
    const lines = output.split("\n");
    const start = lines.indexOf("Step 1 — lane (workflow)");
    assert.ok(start >= 0, output);
    assert.deepStrictEqual(lines.slice(start + 1, start + 8), [
      "  Child run: lane",
      "  Inline workflow: 3 steps + final step",
      "    Step 1 — inner (workflow)",
      "      Child run: inner",
      "      Inline workflow: 1 step",
      "        Step 1 — deep (prompt)",
      "          Harness: claude-cli",
    ]);
    const group = lines.indexOf("    Parallel steps 2–3 (failFast)");
    assert.ok(group >= 0, output);
    assert.strictEqual(
      lines[group + 1],
      "      2 of 2 will run concurrently (width 2)"
    );
    assert.strictEqual(lines[group + 2], "      Step 2 — a (prompt)");
    assert.ok(lines.includes("    Final Step Pass 1 — wrap (prompt)"), output);
  });

  test("prints the pause reason message in the run summary", () => {
    const output = runFormatterScript(`
CliTerminalFormatter.renderPauseReason({ code: "usage-guard", harnessId: "claude-cli", windowLabel: "5 hour", percentUsed: 93, threshold: 90, message: "Paused: claude-cli 5 hour window is 93% used" });
`);
    assert.ok(
      output.includes("Paused: claude-cli 5 hour window is 93% used"),
      output
    );
  });

  test("prints the shared message for every guardrail stop code", () => {
    const output = runFormatterScript(`
for (const code of ["queue-size-limit", "workflow-time-limit", "prompt-timeout"]) {
  CliTerminalFormatter.renderGuardrailStopReason({ code, threshold: 10, observed: 11, unit: code === "queue-size-limit" ? "steps" : "seconds", message: code + " shared message" });
}
`);
    for (const code of [
      "queue-size-limit",
      "workflow-time-limit",
      "prompt-timeout",
    ]) {
      assert.ok(output.includes(`${code} shared message`));
    }
  });

  test("renders a superseded Bash completion as the initiated slot body", () => {
    const output = runFormatterScript(`
CliTerminalFormatter.renderEvents([
  { type: CLI_EVENT_TYPES.BASH_COMMAND, data: { status: OPERATION_STATUS.INITIATED, command: "git status --short", toolCallId: "start" } },
  { type: CLI_EVENT_TYPES.BASH_COMMAND, data: { status: OPERATION_STATUS.COMPLETED, command: "git status --short", output: "clean\\n", exitCode: 0, toolCallId: "finish" } },
], { stepIndex: 0, stepName: "build", key: "queue:0" });
`);

    assert.strictEqual(
      (output.match(/\$ git status --short/g) ?? []).length,
      1
    );
    assert.ok(output.includes("$ git status --short …"));
    assert.ok(output.includes("clean\n"));
  });

  test("re-emits the compact Bash header after another target prints", () => {
    const output = runFormatterScript(`
const first = { stepIndex: 0, stepName: "first", key: "queue:0" };
const second = { stepIndex: 1, stepName: "second", key: "queue:1" };
CliTerminalFormatter.renderEvents([{ type: CLI_EVENT_TYPES.BASH_COMMAND, data: {
  status: OPERATION_STATUS.INITIATED, command: "echo first"
} }], first);
CliTerminalFormatter.renderEvents([{ type: CLI_EVENT_TYPES.FILE_DELETE, data: { path: "other.txt", success: true } }], second);
CliTerminalFormatter.renderEvents([{ type: CLI_EVENT_TYPES.BASH_COMMAND, data: {
  status: OPERATION_STATUS.COMPLETED, command: "echo first", output: "first\\n", exitCode: 0
} }], first);
`);

    assert.strictEqual((output.match(/\$ echo first/g) ?? []).length, 2);
    assert.ok(output.includes("[1 first] $ echo first"));
  });

  test("prints a late FILE_EDIT diff once after TOOL_RESULT settled its slot", () => {
    const output = runFormatterScript(`
const target = { stepIndex: 0, stepName: "edit", key: "queue:0" };
CliTerminalFormatter.renderEvents([{ type: CLI_EVENT_TYPES.FILE_EDIT, data: {
  status: OPERATION_STATUS.INITIATED, path: "notes.md"
} }], target);
CliTerminalFormatter.renderEvents([{ type: CLI_EVENT_TYPES.TOOL_RESULT, data: {
  result: { success: true, output: "done" }
} }], target);
CliTerminalFormatter.renderEvents([{ type: CLI_EVENT_TYPES.FILE_EDIT, data: {
  status: OPERATION_STATUS.COMPLETED, path: "notes.md",
  structuredPatch: [{ oldStart: 1, newStart: 1, lines: ["-old", "+new"] }]
} }], target);
`);

    assert.strictEqual((output.match(/\+ new/g) ?? []).length, 1);
    assert.ok(output.includes("- old"));
  });

  test("keeps a late FILE_EDIT diff when TOOL_RESULT settled the slot in the same batch", () => {
    const output = runFormatterScript(`
const target = { stepIndex: 0, stepName: "edit", key: "queue:0" };
CliTerminalFormatter.renderEvents([
  { type: CLI_EVENT_TYPES.FILE_EDIT, data: { status: OPERATION_STATUS.INITIATED, path: "notes.md" } },
  { type: CLI_EVENT_TYPES.TOOL_RESULT, data: { result: { success: true, output: "done" } } },
], target);
CliTerminalFormatter.renderEvents([{ type: CLI_EVENT_TYPES.FILE_EDIT, data: {
  status: OPERATION_STATUS.COMPLETED, path: "notes.md",
  structuredPatch: [{ oldStart: 1, newStart: 1, lines: ["-old", "+new"] }]
} }], target);
`);

    assert.strictEqual((output.match(/\+ new/g) ?? []).length, 1);
    assert.ok(!output.includes("(no diff recorded)"));
  });

  test("prints the no-diff line on finish when an edit's completion never arrives", () => {
    const output = runFormatterScript(`
const target = { stepIndex: 0, stepName: "edit", key: "queue:0" };
CliTerminalFormatter.renderEvents([
  { type: CLI_EVENT_TYPES.FILE_EDIT, data: { status: OPERATION_STATUS.INITIATED, path: "notes.md" } },
  { type: CLI_EVENT_TYPES.TOOL_RESULT, data: { result: { success: true, output: "done" } } },
], target);
CliTerminalFormatter.finishEventStream(target);
CliTerminalFormatter.finishEventStream(target);
`);

    assert.strictEqual((output.match(/\(no diff recorded\)/g) ?? []).length, 1);
  });

  test("a retried finalStep pass does not pair its output with the failed attempt's open command", () => {
    const output = runFormatterScript(`
const target = { stepIndex: 0, stepName: "Final pass 1", key: "final:0" };
const bash = (status, toolCallId, output) => ({ type: CLI_EVENT_TYPES.BASH_COMMAND, data: {
  status, command: "npm test", toolCallId, ...(output ? { output, exitCode: 0 } : {})
} });
CliTerminalFormatter.replaceEventStream(target);
CliTerminalFormatter.renderEvents([bash(OPERATION_STATUS.INITIATED, "t1")], target);
CliTerminalFormatter.finishEventStream(target);
CliTerminalFormatter.replaceEventStream(target);
CliTerminalFormatter.renderEvents([{ type: CLI_EVENT_TYPES.TEXT, data: { text: "retrying\\n" } }], target);
CliTerminalFormatter.renderEvents([bash(OPERATION_STATUS.INITIATED, "t2")], target);
CliTerminalFormatter.renderEvents([bash(OPERATION_STATUS.COMPLETED, "t2", "retry ok\\n")], target);
`);

    // A shared stream treats the retry as superseding the first attempt's
    // open command and re-emits that command's header above the body.
    assert.strictEqual((output.match(/\$ npm test/g) ?? []).length, 2);
    assert.match(output, /\$ npm test …\nretry ok/);
  });

  test("prints a Bash body once when a duplicate completion merges into a settled slot", () => {
    const output = runFormatterScript(`
const target = { stepIndex: 0, stepName: "build", key: "queue:0" };
const completed = { type: CLI_EVENT_TYPES.BASH_COMMAND, data: {
  status: OPERATION_STATUS.COMPLETED, command: "npm run lint", output: "lint ok\\n", exitCode: 0, toolCallId: "lint"
} };
CliTerminalFormatter.renderEvents([{ type: CLI_EVENT_TYPES.BASH_COMMAND, data: {
  status: OPERATION_STATUS.INITIATED, command: "npm run lint", toolCallId: "lint"
} }], target);
CliTerminalFormatter.renderEvents([completed], target);
CliTerminalFormatter.renderEvents([{ ...completed, data: { ...completed.data, output: "lint ok\\nagain\\n" } }], target);
`);

    assert.strictEqual((output.match(/lint ok/g) ?? []).length, 1);
  });

  test("renders ask-user-question prompts, options, and resolution", () => {
    const output = runFormatterScript(
      `CliTerminalFormatter.renderEvent({
  type: CLI_EVENT_TYPES.ASK_USER_QUESTION,
  data: {
    status: OPERATION_STATUS.INITIATED,
    questions: [{
      question: "Which deployment target?",
      options: [
        { label: "Staging", description: "Shared test environment" },
        { label: "Production", description: "Live environment" },
      ],
    }],
  },
});
CliTerminalFormatter.renderEvent({
  type: CLI_EVENT_TYPES.ASK_USER_QUESTION,
  data: {
    status: OPERATION_STATUS.COMPLETED,
    questions: [{
      question: "Which deployment target?",
      options: [{ label: "Staging" }, { label: "Production" }],
      answer: "Staging",
    }],
  },
});
CliTerminalFormatter.renderEvent({
  type: CLI_EVENT_TYPES.ASK_USER_QUESTION,
  data: {
    status: OPERATION_STATUS.FAILED,
    questions: [{ question: "Continue?", options: [] }],
    declined: { reason: "rejected" },
  },
});`
    );

    assert.ok(output.includes("Asked 1 question"));
    assert.ok(output.includes("Which deployment target?"));
    assert.ok(output.includes("Staging"));
    assert.ok(output.includes("Answered 1 question"));
    assert.ok(output.includes("Answer: Staging"));
    assert.ok(output.includes("Question declined"));
    assert.ok(output.includes("⎿ Question declined"));
  });

  test("truncates ask-user-question preview art with a notice", () => {
    const output = runFormatterScript(
      `CliTerminalFormatter.renderEvent({
  type: CLI_EVENT_TYPES.ASK_USER_QUESTION,
  data: {
    questions: [{
      question: "Choose a layout",
      options: [{
        label: "Grid",
        preview: Array.from({ length: 10 }, (_, index) => "preview line " + index).join("\\n"),
      }],
    }],
  },
});`
    );

    assert.ok(output.includes("preview line 7"));
    assert.ok(!output.includes("preview line 8"));
    assert.ok(output.includes("… 2 more lines"));
  });

  test("renders compaction details and truncates its summary with a notice", () => {
    const output = runFormatterScript(
      `CliTerminalFormatter.renderEvent({
  type: CLI_EVENT_TYPES.COMPACTION,
  data: {
    trigger: COMPACTION_TRIGGERS.AUTO,
    preTokens: 12000,
    postTokens: 2400,
    summary: Array.from({ length: 10 }, (_, index) => "summary line " + index).join("\\n"),
  },
});`
    );

    assert.ok(output.includes("Conversation compacted (auto)"));
    assert.ok(output.includes("12,000 → 2,400 tokens"));
    assert.ok(output.includes("summary line 7"));
    assert.ok(!output.includes("summary line 8"));
    assert.ok(output.includes("… 2 more lines"));
  });

  test("renders a follow-up-resumed divider", () => {
    const output = runFormatterScript(
      `CliTerminalFormatter.renderEvent({
  type: CLI_EVENT_TYPES.FOLLOW_UP_RESUMED,
  data: { resumedAt: 0 },
});`
    );

    assert.ok(output.includes("Follow-up resumed"));
  });

  test("renders pass, fail, and errored script verdicts", () => {
    const output = runFormatterScript(`
CliTerminalFormatter.renderScriptOutput({
  source: SCRIPT_OUTPUT_SOURCES.PRE_CONDITION,
  response: "ok",
  elapsed: 0.012,
  isStreaming: false,
  scriptVerdict: {
    compareSource: "stdout",
    operator: "eq",
    expected: "ok",
    actual: "ok",
    exitCode: 0,
    outcome: "passed",
    action: "continue",
    durationMs: 12,
  },
}, { stepIndex: 0, stepName: "pre-condition", key: "pass" });
CliTerminalFormatter.renderScriptOutput({
  source: SCRIPT_OUTPUT_SOURCES.END_CONDITION,
  response: "bad",
  elapsed: 0.034,
  isStreaming: false,
  scriptVerdict: {
    compareSource: "stdout",
    operator: "eq",
    expected: "ok",
    actual: "bad",
    exitCode: 1,
    outcome: "failed",
    action: "retry",
    actionDetail: "retry 1 of 3",
    durationMs: 34,
  },
}, { stepIndex: 1, stepName: "end-condition", key: "fail" });
CliTerminalFormatter.renderScriptOutput({
  source: SCRIPT_OUTPUT_SOURCES.WORKTREE_SETUP,
  response: "spawn failed",
  elapsed: 0.056,
  isStreaming: false,
  scriptVerdict: {
    compareSource: "exitCode",
    operator: "eq",
    actual: "",
    outcome: "errored",
    action: "stopWorkflow",
    durationMs: 56,
    timedOut: true,
    error: "spawn failed",
  },
}, { stepIndex: 2, stepName: "worktree-setup", key: "error" });`);

    assert.ok(output.includes("Passed"));
    assert.ok(output.includes("Failed"));
    assert.ok(output.includes("Errored"));
    assert.ok(output.includes("Compare: stdout == ok"));
    assert.ok(output.includes("Expected: ok"));
    assert.ok(output.includes("Actual: bad"));
    assert.ok(output.includes("Action: retry (retry 1 of 3)"));
    assert.ok(output.includes("Timed out: yes"));
    assert.ok(output.includes("Error: spawn failed"));
  });

  test("uses the expected field name in the default script verdict text", () => {
    const output = runFormatterScript(`
CliTerminalFormatter.renderScriptOutput({
  source: SCRIPT_OUTPUT_SOURCES.SCRIPT_STEP,
  response: "",
  elapsed: 0,
  isStreaming: false,
  scriptVerdict: {
    compareSource: "exitCode",
    operator: "eq",
    actual: "0",
    exitCode: 0,
    outcome: "passed",
    action: "continue",
    durationMs: 1,
  },
}, { stepIndex: 0, stepName: "script", key: "default-expected" });`);

    assert.ok(output.includes("Expected: 0"));
    assert.ok(output.includes("Actual: 0"));
    assert.ok(!output.includes("returns"));
  });

  test("bounds streamed script output with an explicit notice", () => {
    const output = runFormatterScript(`
const chunk = Array.from({ length: 240 }, (_, index) => "line " + index + "\\n").join("");
CliTerminalFormatter.renderScriptOutput({ source: SCRIPT_OUTPUT_SOURCES.SCRIPT_STEP, response: "", elapsed: 0, isStreaming: true, cliCommand: "check.sh" }, { stepIndex: 0, stepName: "script", key: "bounded" });
CliTerminalFormatter.renderScriptOutput({ source: SCRIPT_OUTPUT_SOURCES.SCRIPT_STEP, response: chunk, elapsed: 0, isStreaming: true }, { stepIndex: 0, stepName: "script", key: "bounded" });
CliTerminalFormatter.renderScriptOutput({ source: SCRIPT_OUTPUT_SOURCES.SCRIPT_STEP, elapsed: 0, isStreaming: false, scriptVerdict: { compareSource: "stdout", actual: "ok", actualSource: "stdout", outcome: "passed", matchRule: "exact", action: "continue", durationMs: 1 } }, { stepIndex: 0, stepName: "script", key: "bounded" }, { command: "check.sh", stdout: chunk, stderr: "", exitCode: 0 });`);

    assert.ok(output.includes("line 199"));
    assert.ok(!output.includes("line 200"));
    assert.ok(output.includes("script output truncated"));
    assert.ok(output.includes("40 more lines"));
  });

  test("prints streamed stdout and completed stderr exactly once", () => {
    const output = runFormatterScript(`
const target = { stepIndex: 0, stepName: "script", key: "stdout-stderr" };
CliTerminalFormatter.renderScriptOutput({ source: SCRIPT_OUTPUT_SOURCES.SCRIPT_STEP, isStreaming: true, elapsed: 0, scriptOutput: { command: "check.sh", stdout: "out-marker\\n", stderr: "", exitCode: 0 } }, target);
CliTerminalFormatter.renderScriptOutput({ source: SCRIPT_OUTPUT_SOURCES.SCRIPT_STEP, isStreaming: false, elapsed: 0 }, target, { command: "check.sh", stdout: "out-marker\\n", stderr: "err-marker", exitCode: 0 });`);

    assert.strictEqual((output.match(/out-marker/g) ?? []).length, 1);
    assert.strictEqual((output.match(/err-marker/g) ?? []).length, 1);
    assert.ok(!output.includes("script output truncated"));
  });

  test("counts only omitted streamed output when stderr exceeds the line cap", () => {
    const output = runFormatterScript(`
const chunk = Array.from({ length: 240 }, (_, index) => "line " + index + "\\n").join("");
const target = { stepIndex: 0, stepName: "script", key: "bounded-stdout-stderr" };
CliTerminalFormatter.renderScriptOutput({ source: SCRIPT_OUTPUT_SOURCES.SCRIPT_STEP, response: "", elapsed: 0, isStreaming: true }, target);
CliTerminalFormatter.renderScriptOutput({ source: SCRIPT_OUTPUT_SOURCES.SCRIPT_STEP, isStreaming: true, elapsed: 0, scriptOutput: { command: "check.sh", stdout: chunk, stderr: "", exitCode: 0 } }, target);
CliTerminalFormatter.renderScriptOutput({ source: SCRIPT_OUTPUT_SOURCES.SCRIPT_STEP, elapsed: 0, isStreaming: false }, target, { command: "check.sh", stdout: chunk, stderr: "err-marker", exitCode: 0 });`);

    assert.ok(output.includes("line 199"));
    assert.ok(!output.includes("line 200"));
    assert.ok(
      output.includes(
        "script output truncated: 41 more lines, 371 more characters"
      )
    );
  });

  test("prints completed stdout and stderr exactly once when nothing streamed", () => {
    const output = runFormatterScript(`
const target = { stepIndex: 0, stepName: "script", key: "completed-only" };
CliTerminalFormatter.renderScriptOutput({ source: SCRIPT_OUTPUT_SOURCES.SCRIPT_STEP, isStreaming: false, elapsed: 0 }, target, { command: "check.sh", stdout: "out-marker\\n", stderr: "err-marker", exitCode: 0 });`);

    assert.strictEqual((output.match(/out-marker/g) ?? []).length, 1);
    assert.strictEqual((output.match(/err-marker/g) ?? []).length, 1);
  });

  test("does not count single-character chunks as separate script lines", () => {
    const output = runFormatterScript(`
CliTerminalFormatter.renderScriptOutput({ source: SCRIPT_OUTPUT_SOURCES.SCRIPT_STEP, response: "", elapsed: 0, isStreaming: true }, { stepIndex: 0, stepName: "script", key: "single-char" });
for (let index = 0; index < 300; index++) {
  CliTerminalFormatter.renderScriptOutput({ source: SCRIPT_OUTPUT_SOURCES.SCRIPT_STEP, response: ".", elapsed: 0, isStreaming: true }, { stepIndex: 0, stepName: "script", key: "single-char" });
}
CliTerminalFormatter.renderScriptOutput({ source: SCRIPT_OUTPUT_SOURCES.SCRIPT_STEP, elapsed: 0, isStreaming: false }, { stepIndex: 0, stepName: "script", key: "single-char" }, { command: "check.sh", stdout: ".".repeat(300), stderr: "", exitCode: 0 });`);

    assert.ok(output.includes(".".repeat(300)));
    assert.ok(!output.includes("script output truncated"));
  });

  test("counts a line split across chunks once", () => {
    const output = runFormatterScript(`
const firstChunk = Array.from({ length: 199 }, (_, index) => "line " + index + "\\n").join("");
CliTerminalFormatter.renderScriptOutput({ source: SCRIPT_OUTPUT_SOURCES.SCRIPT_STEP, response: "", elapsed: 0, isStreaming: true }, { stepIndex: 0, stepName: "script", key: "split-line" });
CliTerminalFormatter.renderScriptOutput({ source: SCRIPT_OUTPUT_SOURCES.SCRIPT_STEP, response: firstChunk, elapsed: 0, isStreaming: true }, { stepIndex: 0, stepName: "script", key: "split-line" });
CliTerminalFormatter.renderScriptOutput({ source: SCRIPT_OUTPUT_SOURCES.SCRIPT_STEP, response: "split ", elapsed: 0, isStreaming: true }, { stepIndex: 0, stepName: "script", key: "split-line" });
CliTerminalFormatter.renderScriptOutput({ source: SCRIPT_OUTPUT_SOURCES.SCRIPT_STEP, response: "line\\nlast\\n", elapsed: 0, isStreaming: true }, { stepIndex: 0, stepName: "script", key: "split-line" });
CliTerminalFormatter.renderScriptOutput({ source: SCRIPT_OUTPUT_SOURCES.SCRIPT_STEP, elapsed: 0, isStreaming: false }, { stepIndex: 0, stepName: "script", key: "split-line" }, { command: "check.sh", stdout: firstChunk + "split line\\nlast\\n", stderr: "", exitCode: 0 });`);

    assert.ok(output.includes("split line"));
    assert.ok(output.includes("script output truncated: 1 more lines"));
    assert.ok(!output.includes("script output truncated: 2 more lines"));
  });

  test("labels condition, worktree-setup, and ordinary script headers", () => {
    const output = runFormatterScript(`
const verdict = { compareSource: "exitCode", actual: "0", actualSource: "exitCode", outcome: "passed", matchRule: "exitCode", action: "continue", durationMs: 1 };
CliTerminalFormatter.renderScriptOutput({ source: SCRIPT_OUTPUT_SOURCES.PRE_CONDITION, response: "ok", elapsed: 0, isStreaming: false, scriptVerdict: verdict }, { stepIndex: 0, stepName: "build", key: "pre" });
CliTerminalFormatter.renderScriptOutput({ source: SCRIPT_OUTPUT_SOURCES.END_CONDITION, response: "ok", elapsed: 0, isStreaming: false, attemptIndex: 1, scriptVerdict: verdict }, { stepIndex: 0, stepName: "build", key: "end" });
CliTerminalFormatter.renderScriptOutput({ source: SCRIPT_OUTPUT_SOURCES.WORKTREE_SETUP, response: "ok", elapsed: 0, isStreaming: false, scriptVerdict: verdict }, { stepIndex: 0, stepName: "setup", key: "setup" });
CliTerminalFormatter.renderScriptOutput({ source: SCRIPT_OUTPUT_SOURCES.SCRIPT_STEP, response: "ok", elapsed: 0, isStreaming: false, scriptVerdict: verdict }, { stepIndex: 0, stepName: "script", key: "script" });`);

    assert.ok(output.includes("[Pre-condition] build"));
    assert.ok(output.includes("[End condition retry 2] build"));
    assert.ok(output.includes("[Worktree setup] setup"));
    assert.ok(output.includes("[Script step] script"));
  });

  test("labels final-step passes", () => {
    const output = runFormatterScript(
      `CliTerminalFormatter.renderFinalStepLabel(2);`
    );

    assert.ok(output.includes("Final Step Pass 3"));
  });

  test("shows per-attempt harness and model with a bounded prompt preview", () => {
    const output = runFormatterScript(`
const prompt = Array.from({ length: 25 }, (_, index) => "prompt line " + index).join("\\n");
CliTerminalFormatter.renderPromptHeader({ stepIndex: 0, totalSteps: 1, stepName: "override", promptText: prompt, attemptIndex: 1, runIndex: 0, harness: "claude-cli", model: "claude-sonnet-4.5" });`);

    assert.ok(output.includes("Harness: claude-cli"));
    assert.ok(output.includes("Model: claude-sonnet-4.5"));
    assert.ok(output.includes("prompt line 19"));
    assert.ok(!output.includes("prompt line 20"));
    assert.ok(
      output.includes("… 5 more lines (see .ctrlyoke/.runs/…/events.jsonl)")
    );
  });

  test("bounds tool detail by lines while retaining full short result text", () => {
    const output = runFormatterScript(`
CliTerminalFormatter.renderEvent({
  type: CLI_EVENT_TYPES.FILE_EDIT,
  data: { path: "large.ts", status: OPERATION_STATUS.COMPLETED, oldContent: "", newContent: Array.from({ length: 70 }, (_, index) => "added " + index).join("\\n") },
});
const long = "x".repeat(150);
CliTerminalFormatter.renderEvent({ type: CLI_EVENT_TYPES.MCP_TOOL_CALL, data: { server: "queue", tool: "append", parameters: { value: long } } });
CliTerminalFormatter.renderEvent({ type: CLI_EVENT_TYPES.TOOL_RESULT, data: { result: { success: true, output: long } } });`);

    assert.ok(
      output.includes("… 10 more lines (see .ctrlyoke/.runs/…/events.jsonl)")
    );
    assert.ok(output.includes("x".repeat(150)));
    assert.ok(
      output.includes("more characters (see .ctrlyoke/.runs/…/events.jsonl)")
    );
  });

  test("bounds Bash output at 200 lines and points to the event log", () => {
    const output = runFormatterScript(`
CliTerminalFormatter.renderEvent({
  type: CLI_EVENT_TYPES.BASH_COMMAND,
  data: { command: "large command", output: Array.from({ length: 201 }, (_, index) => "line " + index).join("\\n") },
});`);

    assert.ok(output.includes("line 199"));
    assert.ok(!output.includes("line 200"));
    assert.ok(
      output.includes("… 1 more lines (see .ctrlyoke/.runs/…/events.jsonl)")
    );
  });

  test("formats exact Bash truncation details for combined and single counts", () => {
    const output = runFormatterScript(`
const cases = [
  ["both", Array.from({ length: 250 }, () => "x".repeat(90) + "\\n").join("")],
  ["lines", "\\n".repeat(201)],
  ["characters", "x".repeat(20_001)],
];
for (const [command, value] of cases) {
  CliTerminalFormatter.renderEvent({
    type: CLI_EVENT_TYPES.BASH_COMMAND,
    data: { command, output: value },
  });
}`);

    const lines = output.split("\n");
    const noticeSuffix = "(see .ctrlyoke/.runs/…/events.jsonl)";
    assert.ok(
      lines.includes(`… 20 more lines, 2750 more characters ${noticeSuffix}`)
    );
    assert.ok(lines.includes(`… 1 more lines ${noticeSuffix}`));
    assert.ok(lines.includes(`… 1 more characters ${noticeSuffix}`));
  });

  test("formats exact streamed script truncation details for combined and single counts", () => {
    const output = runFormatterScript(`
const cases = [
  ["both", Array.from({ length: 250 }, () => "x".repeat(90) + "\\n").join("")],
  ["characters", "x".repeat(20_001)],
];
for (const [key, chunk] of cases) {
  const target = { stepIndex: 0, stepName: "script", key };
  CliTerminalFormatter.renderScriptOutput({
    source: SCRIPT_OUTPUT_SOURCES.SCRIPT_STEP,
    elapsed: 0,
    isStreaming: true,
    scriptOutput: { command: "check.sh", stdout: chunk, stderr: "", exitCode: 0 },
  }, target);
  CliTerminalFormatter.renderScriptOutput({
    source: SCRIPT_OUTPUT_SOURCES.SCRIPT_STEP,
    elapsed: 0,
    isStreaming: false,
  }, target, { command: "check.sh", stdout: chunk, stderr: "", exitCode: 0 });
}`);

    assert.ok(
      output.includes(
        "│ … script output truncated: 50 more lines, 4551 more characters (see .ctrlyoke/.runs/…/events.jsonl)"
      )
    );
    assert.ok(
      output.includes(
        "│ … script output truncated: 1 more characters (see .ctrlyoke/.runs/…/events.jsonl)"
      )
    );
  });

  test("formats exact verdict-field truncation details for combined and single counts", () => {
    const output = runFormatterScript(`
const cases = [
  ["both", Array.from({ length: 30 }, () => "x".repeat(150) + "\\n").join("")],
  ["characters", "x".repeat(4_001)],
];
for (const [key, actual] of cases) {
  CliTerminalFormatter.renderScriptOutput({
    source: SCRIPT_OUTPUT_SOURCES.SCRIPT_STEP,
    elapsed: 0,
    isStreaming: false,
    scriptVerdict: {
      compareSource: "stdout",
      operator: "eq",
      expected: "expected",
      actual,
      outcome: "passed",
      action: "continue",
      durationMs: 1,
    },
  }, { stepIndex: 0, stepName: "script", key });
}`);

    const lines = output.split("\n");
    const noticeSuffix = "(see .ctrlyoke/.runs/…/events.jsonl)";
    assert.deepStrictEqual(
      lines.filter((line) => line.includes("more characters (see")),
      [
        `│     … 11 more lines, 1511 more characters ${noticeSuffix}`,
        `│     … 1 more characters ${noticeSuffix}`,
      ]
    );
  });

  test("prints a ranged FILE_READ header", () => {
    const output = runFormatterScript(`
CliTerminalFormatter.renderEvent({
  type: CLI_EVENT_TYPES.FILE_READ,
  data: { path: "src/example.ts", lineStart: 12, lineEnd: 40, status: OPERATION_STATUS.COMPLETED },
});`);

    assert.ok(output.includes("#selection:src/example.ts:12-40"));
  });

  test("renders bounded FILE_WRITE content as added diff lines", () => {
    const output = runFormatterScript(`
CliTerminalFormatter.renderEvent({
  type: CLI_EVENT_TYPES.FILE_WRITE,
  data: { path: "created.txt", content: Array.from({ length: 70 }, (_, index) => "added " + index).join("\\n"), status: OPERATION_STATUS.COMPLETED },
});`);

    assert.ok(output.includes("+ added 0"));
    assert.ok(output.includes("+ added 59"));
    assert.ok(!output.includes("+ added 60"));
    assert.ok(
      output.includes("… 10 more lines (see .ctrlyoke/.runs/…/events.jsonl)")
    );
  });

  test("prints a placeholder when FILE_EDIT has no recorded diff", () => {
    const output = runFormatterScript(`
CliTerminalFormatter.renderEvent({
  type: CLI_EVENT_TYPES.FILE_EDIT,
  data: { path: "src/unknown.ts", status: OPERATION_STATUS.COMPLETED },
});`);

    assert.ok(output.includes("(no diff recorded)"));
  });

  test("skips structured diff metadata without consuming line numbers", () => {
    const output = runFormatterScript(`
CliTerminalFormatter.renderEvent({ type: CLI_EVENT_TYPES.FILE_EDIT, data: {
  path: "notes.md", status: OPERATION_STATUS.COMPLETED,
  structuredPatch: [{ oldStart: 4, oldLines: 1, newStart: 7, newLines: 1, lines: [
    "\\\\ No newline at end of file", "@@ -4 +7 @@", "diff --git a/notes.md b/notes.md",
    "index abc..def 100644", " context"
  ] }]
}});`);

    assert.ok(output.includes("  4   7   context"));
    assert.ok(!output.includes("No newline"));
    assert.ok(!output.includes("diff --git"));
    assert.ok(!output.includes("index abc"));
  });

  test("normalizes duplicate structured hunks before rendering", () => {
    const output = runFormatterScript(`
const hunk = { oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: ["-old", "+new"] };
CliTerminalFormatter.renderEvent({ type: CLI_EVENT_TYPES.FILE_EDIT, data: {
  path: "notes.md", status: OPERATION_STATUS.COMPLETED, structuredPatch: [hunk, hunk]
}});`);

    assert.strictEqual((output.match(/- old/g) ?? []).length, 1);
    assert.strictEqual((output.match(/\+ new/g) ?? []).length, 1);
  });

  test("normalizes CRLF in raw-content diffs", () => {
    const output = runFormatterScript(`
CliTerminalFormatter.renderEvent({ type: CLI_EVENT_TYPES.FILE_EDIT, data: {
  path: "notes.md", status: OPERATION_STATUS.COMPLETED,
  oldContent: "first\\r\\nsecond\\n", newContent: "first\\nsecond\\r\\n"
}});`);

    assert.ok(output.includes("1   1   first"));
    assert.ok(output.includes("2   2   second"));
    assert.ok(!output.includes("+ first"));
    assert.ok(!output.includes("- first"));
  });

  test("keeps ordinary structured add, remove, and context rendering unchanged", () => {
    const output = runFormatterScript(`
CliTerminalFormatter.renderEvent({ type: CLI_EVENT_TYPES.FILE_EDIT, data: {
  path: "notes.md", status: OPERATION_STATUS.COMPLETED,
  structuredPatch: [{ oldStart: 2, oldLines: 2, newStart: 2, newLines: 2, lines: [" keep", "-old", "+new"] }]
}});`);

    assert.match(output, /2\s+2\s+keep/u);
    assert.match(output, /3\s+- old/u);
    assert.match(output, /3\s+\+ new/u);
  });

  test("prints errors from failed tool results and web searches", () => {
    const output = runFormatterScript(`
CliTerminalFormatter.renderEvent({
  type: CLI_EVENT_TYPES.TOOL_RESULT,
  data: { result: { success: false, error: "tool failed with useful detail" } },
});
CliTerminalFormatter.renderEvent({
  type: CLI_EVENT_TYPES.WEB_SEARCH,
  data: { query: "current release", error: "search service unavailable" },
});`);

    assert.ok(output.includes("tool failed with useful detail"));
    assert.ok(output.includes('✗ "current release"'));
    assert.ok(output.includes("search service unavailable"));
  });

  test("renders parallel-group tally transitions, including a failed branch", () => {
    const output = runFormatterScript(`
CliTerminalFormatter.renderParallelGroupHeader({ id: "research", startIndex: 0, endIndex: 1, failFast: false }, 2);
CliTerminalFormatter.renderParallelGroupProgress("research", 1, 0, 0);
CliTerminalFormatter.renderParallelGroupProgress("research", 1, 1, 0);
CliTerminalFormatter.renderParallelGroupProgress("research", 0, 1, 1);`);

    assert.ok(output.includes("Parallel group research — 2 member(s)"));
    assert.ok(
      output.includes("Parallel group research: 1 running · 0 done · 0 failed")
    );
    assert.ok(
      output.includes("Parallel group research: 1 running · 1 done · 0 failed")
    );
    assert.ok(
      output.includes("Parallel group research: 0 running · 1 done · 1 failed")
    );
  });

  test("renders the closing retry-attempt aggregate", () => {
    const output = runFormatterScript(
      `CliTerminalFormatter.renderAttemptGroupSummary("compile", 3, 12.75);`
    );

    assert.ok(output.includes("↻ compile: 3 attempts · 12.75s total"));
  });

  test("includes the retry attempts' token total", () => {
    const output = runFormatterScript(
      `CliTerminalFormatter.renderAttemptGroupSummary("compile", 3, 12.75, [{ prompt: 150_000, completion: 50_000, total: 200_000 }, { prompt: 140_000, completion: 70_000, total: 210_000 }, { prompt: 0, completion: 0 }]);`
    );

    assert.ok(output.includes("3 attempts · 410k total · 12.75s total"));
  });

  test("renders shared command lines for prompts and scripts", () => {
    const output = runFormatterScript(`
CliTerminalFormatter.renderPromptHeader({ stepIndex: 0, totalSteps: 1, stepName: "command", promptText: "do work", attemptIndex: 0, runIndex: 0, cliCommand: "codex exec", workingDirectory: "src/worktree" });
CliTerminalFormatter.renderPromptHeader({ stepIndex: 0, totalSteps: 1, stepName: "sent", promptText: "do work", attemptIndex: 0, runIndex: 0, cliCommand: "the sent prompt", cliCommandSentToRunningTerminal: true });
CliTerminalFormatter.renderScriptOutput({ source: SCRIPT_OUTPUT_SOURCES.SCRIPT_STEP, response: "", elapsed: 0, isStreaming: true, cliCommand: "npm test", workingDirectory: "scripts" }, { stepIndex: 0, stepName: "script", key: "script-directory" });`);

    assert.ok(output.includes("src/worktree> codex exec"));
    const lines = output.split("\n");
    const headerIndex = lines.findIndex((line) =>
      line.includes("Prompt sent to running terminal:")
    );
    assert.ok(headerIndex >= 0);
    assert.ok(lines[headerIndex + 1].includes("the sent prompt"));
    assert.ok(output.includes("scripts> npm test"));
  });

  test("prints run identity, token totals, worktree details and each outcome", () => {
    const output = runFormatterScript(`
const base = { mode: "managed", branchName: "feature/parity", worktreePath: "/workspace/.ctrlyoke/worktrees/run", sourceCheckoutRoot: "/workspace", directoryState: WORKTREE_DIRECTORY_STATES.PRESENT };
CliTerminalFormatter.renderRunSummary("run-2026-10-04T12-00-00-000Z", { total: 123_000, coverage: WORKFLOW_TOKEN_COVERAGE.COMPLETE }, undefined);
for (const [mergeOutcome, landingOutcome, directoryState] of [
  [WORKTREE_MERGE_OUTCOMES.FAST_FORWARD, undefined, WORKTREE_DIRECTORY_STATES.PRESENT],
  [WORKTREE_MERGE_OUTCOMES.MERGE_COMMIT, undefined, WORKTREE_DIRECTORY_STATES.PRESENT],
  [WORKTREE_MERGE_OUTCOMES.CONFLICT, undefined, WORKTREE_DIRECTORY_STATES.PRESENT],
  [WORKTREE_MERGE_OUTCOMES.BLOCKED, undefined, WORKTREE_DIRECTORY_STATES.PRESENT],
  [WORKTREE_MERGE_OUTCOMES.ABORT_FAILED, undefined, WORKTREE_DIRECTORY_STATES.PRESENT],
  [undefined, undefined, WORKTREE_DIRECTORY_STATES.REMOVE_FAILED],
  [undefined, WORKTREE_LANDING_OUTCOMES.LANDED, WORKTREE_DIRECTORY_STATES.PRESENT],
  [undefined, WORKTREE_LANDING_OUTCOMES.NO_CHANGES, WORKTREE_DIRECTORY_STATES.PRESENT],
  [undefined, WORKTREE_LANDING_OUTCOMES.BLOCKED, WORKTREE_DIRECTORY_STATES.PRESENT],
]) {
  CliTerminalFormatter.renderRunSummary(undefined, undefined, { ...base, mergeOutcome, landingOutcome, directoryState, changedFileCount: 2 });
}`);

    assert.ok(output.includes("Run ID: run-2026-10-04T12-00-00-000Z"));
    assert.ok(output.includes("Tokens: 123k total"));
    assert.ok(output.includes("Worktree: /workspace/.ctrlyoke/worktrees/run"));
    assert.ok(output.includes("Branch: feature/parity"));
    for (const outcome of [
      "Merged (fast-forward)",
      "Merged (merge commit)",
      "Merge conflict — branch preserved",
      "Auto merge blocked — source branch changed or checkout is dirty",
      "Worktree removal failed — branch safe, directory kept",
      "Branch ready — 2 files",
      "No changes",
      "Commit blocked — worktree kept at /workspace/.ctrlyoke/worktrees/run",
    ]) {
      assert.ok(
        output.includes(outcome),
        `missing worktree outcome: ${outcome}`
      );
    }
  });

  test("keeps a single non-parallel, non-retried prompt byte-for-byte unchanged", () => {
    const output = runFormatterScript(`
CliTerminalFormatter.renderPromptHeader({ stepIndex: 0, totalSteps: 1, stepName: "single", promptText: "do work", attemptIndex: 0, runIndex: 0 });
CliTerminalFormatter.renderPromptHeader({ stepIndex: 0, totalSteps: 1, stepName: "single", promptText: "do work", attemptIndex: 0, runIndex: 0, cliCommand: "harness run" });`);

    assert.strictEqual(
      output,
      [
        "",
        "─".repeat(52),
        "│ Step 1/1 — single",
        "│ do work",
        "",
        "│ workspace> harness run",
        "",
        "",
      ].join("\n")
    );
  });

  test("keeps category labels exhaustive", () => {
    const labels: Record<PreviewPromptCategory, string> =
      PREVIEW_PROMPT_CATEGORY_LABELS;
    assert.deepStrictEqual(
      Object.keys(labels).sort(),
      Object.values(PREVIEW_PROMPT_CATEGORIES).sort()
    );
  });

  test("redacts again at the JSON output boundary without changing the contract", () => {
    const output = buildCliPreviewJsonResult(previewFixture());
    const serialized = JSON.stringify(output);

    assert.ok(serialized.includes("compatibility.example"));
    assert.ok(serialized.includes("PRIVATE_API_KEY"));
    assert.ok(!serialized.includes("abcdefghijklmnopqrst"));
    assert.ok(!serialized.includes("super-secret-value"));
  });

  test("prints diagnostics before step details and describes truncation precisely", () => {
    const preview = previewFixture();
    preview.steps[0].prompt = {
      sections: [
        {
          category: "prompt-text",
          byteCount: 20,
          lineCount: 1,
          tokenEstimate: 5,
          chunkIndex: 0,
          contentHash: "hash",
          body: "visible",
          truncationReason: "body-budget",
        },
      ],
      totalByteCount: 20,
      includedBodyByteCount: 7,
      bodyBudgetBytes: 7,
    };

    const lines: string[] = [];
    CliTerminalFormatter.renderExecutionPreview(preview, (line) =>
      lines.push(line)
    );

    const diagnosticIndex = lines.findIndex((line) =>
      line.includes("compatibility.example")
    );
    const stepIndex = lines.findIndex((line) => line === "Steps");
    assert.ok(diagnosticIndex >= 0);
    assert.ok(stepIndex > diagnosticIndex);
    assert.ok(
      lines.some((line) =>
        line.includes("showing 7 of 20 bytes; reason=body-budget")
      )
    );
  });

  test("renders parallel group headings and indents members", () => {
    const preview = previewFixture();
    preview.workflow.stepCount = 2;
    preview.parallelGroups = [
      {
        id: "group",
        startIndex: 0,
        endIndex: 1,
        failFast: true,
      },
    ];
    preview.parallelGroupPreflights = [
      {
        parallelGroupId: "group",
        effectiveWidth: 1,
        executableMemberCount: 2,
      },
    ];
    preview.steps[0].parallelGroupId = "group";
    preview.steps.push({
      ...preview.steps[0],
      stepIndex: 1,
      parallelGroupId: "group",
    });

    const lines: string[] = [];
    CliTerminalFormatter.renderExecutionPreview(preview, (line) =>
      lines.push(line)
    );

    assert.ok(lines.includes("Parallel steps 1–2 (failFast)"));
    assert.ok(lines.includes("  runs sequentially"));
    assert.ok(lines.some((line) => line.startsWith("  Step 1")));
    assert.ok(lines.some((line) => line.startsWith("  Step 2")));
  });

  test("renders not-yet-available prior context neutrally with distinct delivery copy", () => {
    const previousLevel = chalk.level;
    chalk.level = 1;
    try {
      const preview = previewFixture();
      preview.steps[0].prompt = {
        sections: [
          {
            category: PREVIEW_PROMPT_CATEGORIES.PRIOR_CONTEXT,
            byteCount: 0,
            lineCount: null,
            tokenEstimate: 0,
            chunkIndex: 0,
            contentHash: null,
            truncationReason: PREVIEW_TRUNCATION_REASONS.NOT_YET_AVAILABLE,
          },
        ],
        totalByteCount: 0,
        includedBodyByteCount: 0,
        bodyBudgetBytes: 7,
      };

      const lines: string[] = [];
      CliTerminalFormatter.renderExecutionPreview(preview, (line) =>
        lines.push(line)
      );

      const delivery = lines.find((line) =>
        line.includes("reason=not-yet-available")
      );
      assert.ok(delivery);
      assert.ok(
        delivery.includes(
          PREVIEW_TRUNCATION_REASON_COPY[
            PREVIEW_TRUNCATION_REASONS.NOT_YET_AVAILABLE
          ]
        )
      );
      assert.ok(
        !delivery.includes("the harness receives the provider reference")
      );
      assert.ok(
        !delivery.includes("the full planned payload remains available")
      );
      assert.ok(!delivery.includes("\u001b[33m"));
      assert.ok(lines.some((line) => line.includes("Prior context")));
    } finally {
      chalk.level = previousLevel;
    }
  });

  test("shares direct-reference delivery copy with the dashboard", () => {
    const preview = previewFixture();
    preview.steps[0].prompt = {
      sections: [
        {
          category: PREVIEW_PROMPT_CATEGORIES.FILE_REFERENCE,
          byteCount: 24,
          lineCount: null,
          tokenEstimate: 6,
          chunkIndex: 0,
          contentHash: null,
          truncationReason: PREVIEW_TRUNCATION_REASONS.REFERENCE,
          path: "C:\\workspace\\README.md",
        },
      ],
      totalByteCount: 24,
      includedBodyByteCount: 0,
      bodyBudgetBytes: 7,
    };

    const lines: string[] = [];
    CliTerminalFormatter.renderExecutionPreview(preview, (line) =>
      lines.push(line)
    );

    assert.ok(
      lines.some((line) =>
        line.includes(
          PREVIEW_TRUNCATION_REASON_COPY[PREVIEW_TRUNCATION_REASONS.REFERENCE]
        )
      )
    );
  });
});
