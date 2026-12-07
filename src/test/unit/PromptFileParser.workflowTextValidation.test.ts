import * as assert from "assert";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { setup, suite, teardown, test } from "mocha";
import {
  inlineForbiddenKeyIssues,
  PromptFileParser,
} from "../../core/PromptFileParser";
import type { WorkflowKey } from "../../types/CtrlYokeTypes";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import {
  COMPATIBILITY_DIAGNOSTIC_SEVERITIES,
  CTRLYOKE_FILE_KINDS,
  WORKFLOW_VALIDATION_WARNING_CODES,
} from "../../types/DashboardConstants";

suite("PromptFileParser.validateWorkflowText", () => {
  const parser = new PromptFileParser();

  test("reuses compiled workflow validators across parser instances", () => {
    const first = new PromptFileParser() as any;
    const second = new PromptFileParser() as any;

    assert.strictEqual(second.strictValidator, first.strictValidator);
    assert.strictEqual(second.relaxedValidator, first.relaxedValidator);
  });

  test("accepts a valid workflow without normalizing it", () => {
    assert.deepStrictEqual(
      parser.validateWorkflowText(
        "steps:\n  - prompt: ship it\n",
        CTRLYOKE_FILE_KINDS.WORKFLOW_YAML
      ),
      { issues: [] }
    );
  });

  test("parses the reported YAML with a literal sibling reference in inline code", async () => {
    const directory = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-parser-")
    );
    const filePath = path.join(directory, "t.ctrlyoke.yaml");
    try {
      await fs.writeFile(
        filePath,
        'name: t\nsteps:\n  - parallel:\n      - prompt: "Explain what `$step:2` means in ctrlyoke"\n      - prompt: "Do something else"\n'
      );
      const parsed = await parser.parsePromptFile(filePath);
      assert.ok(parsed);
    } finally {
      await fs.rm(directory, { recursive: true, force: true });
    }
  });

  test("parse-level empty-inline leniency can be explicitly refused for working files", async () => {
    const directory = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-parser-empty-inline-")
    );
    const filePath = WorkflowPaths.draftFilePath(
      directory,
      "inline-parser-2026-11-30T12-00-00Z" as WorkflowKey
    );
    try {
      await fs.mkdir(path.dirname(filePath), { recursive: true });
      await fs.writeFile(
        filePath,
        JSON.stringify({
          steps: [{ type: "workflow", workflow: { steps: [] } }],
        })
      );
      const lenient = await parser.parsePromptFile(filePath);
      assert.ok(lenient);
      assert.ok(
        lenient.warnings?.some(
          (warning) =>
            warning.code ===
            WORKFLOW_VALIDATION_WARNING_CODES.EMPTY_INLINE_WORKFLOW
        )
      );

      const strict = await parser.parsePromptFile(filePath, {
        refuseEmptyInlineWorkflows: true,
      });
      assert.strictEqual(strict, null);
      assert.match(parser.lastParseError?.message ?? "", /No steps found/);
    } finally {
      await fs.rm(directory, { recursive: true, force: true });
    }
  });

  test("an empty prompt or script step loads from a working file with a warning, and is refused by step validation outside one", async () => {
    const directory = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-parser-empty-step-")
    );
    const draftPath = WorkflowPaths.draftFilePath(
      directory,
      "empty-step-2026-12-06T12-00-00Z" as WorkflowKey
    );
    const definition = JSON.stringify({
      steps: [
        { prompt: "" },
        { type: "script", script: "  " },
        { prompt: "written" },
      ],
    });
    try {
      await fs.mkdir(path.dirname(draftPath), { recursive: true });
      await fs.writeFile(draftPath, definition);

      const lenient = await parser.parsePromptFile(draftPath);
      assert.ok(lenient, "a draft with unfinished steps loads");
      const emptyWarnings = (lenient.warnings ?? []).filter(
        (warning) =>
          warning.code === WORKFLOW_VALIDATION_WARNING_CODES.EMPTY_STEP
      );
      assert.deepStrictEqual(
        emptyWarnings.map((warning) => warning.propertyPointer),
        ["/steps/0", "/steps/1"]
      );
      assert.match(emptyWarnings[0].message, /Step 1 is empty/);

      // The loader's step validation tolerates them in a working file only.
      assert.strictEqual(
        parser.validateWorkflowSteps(lenient.steps ?? [], { workingFile: true })
          .valid,
        true
      );
      for (const options of [{}, { workingFile: false }]) {
        const refused = parser.validateWorkflowSteps(
          lenient.steps ?? [],
          options
        );
        assert.strictEqual(refused.valid, false);
        assert.ok(refused.errors.some((e) => /Empty prompt text/.test(e)));
        assert.ok(refused.errors.some((e) => /Empty script command/.test(e)));
      }
    } finally {
      await fs.rm(directory, { recursive: true, force: true });
    }
  });

  test("an empty script reference stays an error in a working file", async () => {
    const directory = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-parser-empty-use-")
    );
    const draftPath = WorkflowPaths.draftFilePath(
      directory,
      "empty-use-2026-12-06T12-00-00Z" as WorkflowKey
    );
    try {
      await fs.mkdir(path.dirname(draftPath), { recursive: true });
      await fs.writeFile(
        draftPath,
        JSON.stringify({ steps: [{ type: "script", use: "" }] })
      );
      // Not an unfinished step but a broken reference.
      assert.strictEqual(await parser.parsePromptFile(draftPath), null);
    } finally {
      await fs.rm(directory, { recursive: true, force: true });
    }
  });

  test("returns schema errors with instance paths", () => {
    const result = parser.validateWorkflowText(
      "steps:\n  - endCondition:\n      script: check.sh\n",
      CTRLYOKE_FILE_KINDS.WORKFLOW_YAML
    );
    assert.ok(result.issues.some((issue) => issue.severity === "error"));
    assert.ok(result.issues.some((issue) => issue.instancePath === "/steps/0"));
  });

  test("keeps unknown-key closure findings as warnings", () => {
    const result = parser.validateWorkflowText(
      JSON.stringify({ steps: [{ prompt: "ship it", promtp: "typo" }] }),
      CTRLYOKE_FILE_KINDS.WORKFLOW_JSON
    );
    assert.ok(
      result.issues.some(
        (issue) =>
          issue.severity === COMPATIBILITY_DIAGNOSTIC_SEVERITIES.WARNING
      )
    );
    assert.ok(
      result.issues.some((issue) => issue.instancePath === "/steps/0/promtp")
    );
  });

  test("flags queue entries over the supplied global limit, including disabled and parallel steps", () => {
    const result = parser.validateWorkflowText(
      "steps:\n  - prompt: first\n    enabled: false\n  - parallel:\n      - prompt: second\n      - prompt: third\n",
      CTRLYOKE_FILE_KINDS.WORKFLOW_YAML,
      2
    );
    const limitIssue = result.issues.find((issue) =>
      issue.message.includes("Step limit reached")
    );
    assert.ok(limitIssue);
    assert.strictEqual(limitIssue.severity, "warning");
    assert.strictEqual(limitIssue.instancePath, "/steps");
    assert.match(limitIssue.message, /3\/2 steps/);
  });

  test("uses an authored maxSteps override instead of the supplied global limit", () => {
    const result = parser.validateWorkflowText(
      "maxSteps: 4\nsteps:\n  - prompt: first\n  - prompt: second\n",
      CTRLYOKE_FILE_KINDS.WORKFLOW_YAML,
      1
    );
    assert.ok(
      result.issues.some((issue) =>
        issue.message.includes("Step limit reached")
      ) === false
    );
  });

  test("reports YAML syntax errors with a source position and no feedback", () => {
    const notifications: unknown[] = [];
    const feedbackParser = new PromptFileParser(undefined, {
      notify: (notification) => notifications.push(notification),
    });
    const result = feedbackParser.validateWorkflowText(
      "steps:\n  - prompt: [\n",
      CTRLYOKE_FILE_KINDS.WORKFLOW_YAML
    );
    assert.strictEqual(result.issues[0].severity, "error");
    assert.ok(result.issues[0].position);
    assert.deepStrictEqual(notifications, []);
  });

  test("accepts prompt markdown frontmatter using the loader's metadata rules", () => {
    assert.deepStrictEqual(
      parser.validateWorkflowText(
        "---\ndescription: A prompt\n---\nBody\n",
        CTRLYOKE_FILE_KINDS.PROMPT_MARKDOWN
      ),
      { issues: [] }
    );
    const nonStringDescription = parser.validateWorkflowText(
      "---\ndescription: [bad]\n---\nBody\n",
      CTRLYOKE_FILE_KINDS.PROMPT_MARKDOWN
    );
    assert.deepStrictEqual(nonStringDescription, { issues: [] });
  });

  test("accepts empty and comment-only prompt markdown frontmatter", () => {
    for (const frontmatter of [
      "",
      "   \n",
      "# metadata intentionally omitted\n",
    ]) {
      assert.deepStrictEqual(
        parser.validateWorkflowText(
          `---\n${frontmatter}---\nBody\n`,
          CTRLYOKE_FILE_KINDS.PROMPT_MARKDOWN
        ),
        { issues: [] }
      );
    }
  });

  test("uses the same pre-normalization checks as workflow loading", async () => {
    const invalidVars = "steps:\n  - prompt: hi\nvars:\n  bad-key: value\n";
    assert.ok(
      parser
        .validateWorkflowText(invalidVars, CTRLYOKE_FILE_KINDS.WORKFLOW_YAML)
        .issues.some((issue) => issue.instancePath === "/vars")
    );
    await assert.rejects(
      parser.validateAndNormalize(
        { steps: [{ prompt: "hi" }], vars: { "bad-key": "value" } },
        "workflow.ctrlyoke.json"
      ),
      /bad-key/
    );
    const parallel = parser.validateWorkflowText(
      "steps:\n  - parallel: nope\n",
      CTRLYOKE_FILE_KINDS.WORKFLOW_YAML
    );
    assert.ok(
      parallel.issues.some(
        (issue) =>
          issue.instancePath === "/steps/0/parallel" &&
          issue.message.includes("parallel")
      )
    );
    const newer = JSON.stringify({
      schemaVersion: 999,
      steps: [{ prompt: "hi" }],
    });
    assert.ok(
      parser
        .validateWorkflowText(newer, CTRLYOKE_FILE_KINDS.WORKFLOW_JSON)
        .issues.some((issue) => issue.message.toLowerCase().includes("newer"))
    );
    await assert.rejects(
      parser.validateAndNormalize(
        { schemaVersion: 999, steps: [{ prompt: "hi" }] },
        "workflow.ctrlyoke.json"
      ),
      /newer/i
    );
  });

  test("accepts non-string prompt markdown descriptions like the loader", () => {
    assert.deepStrictEqual(
      parser.validateWorkflowText(
        "---\ndescription: [metadata]\n---\nBody\n",
        CTRLYOKE_FILE_KINDS.PROMPT_MARKDOWN
      ),
      { issues: [] }
    );
  });

  test("deduplicates identical schema issues and names unknown properties", () => {
    const result = parser.validateWorkflowText(
      "steps:\n  - prompt: hi\n    promtp: typo\n",
      CTRLYOKE_FILE_KINDS.WORKFLOW_YAML
    );
    const duplicates = result.issues.filter((issue) =>
      issue.message.includes("promtp")
    );
    assert.strictEqual(duplicates.length, 1);
    assert.ok(duplicates[0].message.includes("promtp"));
    assert.strictEqual(duplicates[0].severity, "warning");
  });

  suite("stable inline ids", () => {
    const WORKFLOW_KEY = "inline-ids-2026-11-30T12-00-00Z" as WorkflowKey;
    let directory: string;

    setup(async () => {
      directory = await fs.mkdtemp(path.join(os.tmpdir(), "ctrlyoke-ids-"));
    });

    teardown(async () => {
      await fs.rm(directory, { recursive: true, force: true });
    });

    /** A wrapper whose body holds ids, plus an arbitrary extra step runtime. */
    function document(stepRuntime: object = { stepId: "p1" }): string {
      return JSON.stringify({
        steps: [
          {
            type: "workflow",
            workflow: {
              steps: [
                { prompt: "a", _runtime: stepRuntime },
                {
                  parallel: [
                    { prompt: "b", _runtime: { stepId: "p2.1" } },
                    { prompt: "c", _runtime: { stepId: "p2.2" } },
                  ],
                  _runtime: { groupId: "inline-1" },
                },
              ],
            },
          },
        ],
      });
    }

    async function parseAt(
      filePath: string,
      text: string,
      options?: { refuseEmptyInlineWorkflows?: boolean }
    ) {
      await fs.mkdir(path.dirname(filePath), { recursive: true });
      await fs.writeFile(filePath, text);
      return parser.parsePromptFile(filePath, options);
    }

    test("a run file with exactly the two id shapes loads cleanly, also when loaded to run", async () => {
      const filePath = WorkflowPaths.draftFilePath(directory, WORKFLOW_KEY);
      for (const options of [undefined, { refuseEmptyInlineWorkflows: true }]) {
        const parsed = await parseAt(filePath, document(), options);
        assert.ok(parsed, parser.lastParseError?.message ?? "parse failed");
        assert.deepStrictEqual(
          (parsed.warnings ?? []).filter((warning) =>
            warning.message.includes("_runtime")
          ),
          []
        );
      }
    });

    test("authored input with an id in a body is refused", async () => {
      const filePath = path.join(directory, "authored.ctrlyoke.json");
      assert.strictEqual(await parseAt(filePath, document()), null);
      assert.match(parser.lastParseError?.message ?? "", /_runtime/);
    });

    test("a run file with any other runtime in a body is refused", async () => {
      const filePath = WorkflowPaths.draftFilePath(directory, WORKFLOW_KEY);
      for (const runtime of [
        { stepId: "p1", sessionId: "s-1" },
        { sessionId: "s-1" },
        { stepId: "" },
        { groupId: "inline-1" },
      ]) {
        assert.strictEqual(
          await parseAt(filePath, document(runtime)),
          null,
          JSON.stringify(runtime)
        );
        assert.match(parser.lastParseError?.message ?? "", /_runtime/);
      }
    });

    test("a step id on a parallel item or a group id on a step is refused", async () => {
      const filePath = WorkflowPaths.draftFilePath(directory, WORKFLOW_KEY);
      const swapped = JSON.stringify({
        steps: [
          {
            type: "workflow",
            workflow: {
              steps: [
                { prompt: "a", _runtime: { groupId: "inline-1" } },
                { prompt: "b" },
              ],
            },
          },
        ],
      });
      assert.strictEqual(await parseAt(filePath, swapped), null);
      const onItem = JSON.stringify({
        steps: [
          {
            type: "workflow",
            workflow: {
              steps: [
                {
                  parallel: [{ prompt: "b" }, { prompt: "c" }],
                  _runtime: { stepId: "p1" },
                },
              ],
            },
          },
        ],
      });
      assert.strictEqual(await parseAt(filePath, onItem), null);
    });

    test("run-file identities belong only to step boundaries, never definition roots", () => {
      for (const workflow of [
        { prompt: "shorthand", _runtime: { stepId: "p1" } },
        { steps: [{ prompt: "queue" }], _runtime: { stepId: "p1" } },
        { steps: [{ prompt: "queue" }], _runtime: { groupId: "inline-1" } },
      ]) {
        assert.ok(
          inlineForbiddenKeyIssues(
            { type: "workflow", workflow },
            "",
            false,
            true
          ).length > 0,
          JSON.stringify(workflow)
        );
      }
      assert.strictEqual(
        parser.validateWorkflowSteps(
          [
            {
              type: "workflow",
              workflow: {
                steps: [{ prompt: "queue", _runtime: { stepId: "p1" } }],
              },
            },
          ],
          { runFile: true }
        ).valid,
        true
      );
    });

    test("a finalStep never carries an id", async () => {
      const filePath = WorkflowPaths.draftFilePath(directory, WORKFLOW_KEY);
      const text = JSON.stringify({
        steps: [
          {
            type: "workflow",
            workflow: {
              steps: [{ prompt: "a" }],
              finalStep: { prompt: "z", _runtime: { stepId: "p9" } },
            },
          },
        ],
      });
      assert.strictEqual(await parseAt(filePath, text), null);
    });

    test("only the run-file option lets validateWorkflowSteps accept ids", () => {
      const steps = JSON.parse(document()).steps;
      assert.strictEqual(
        parser.validateWorkflowSteps(steps, { runFile: true }).valid,
        true
      );
      assert.strictEqual(parser.validateWorkflowSteps(steps).valid, false);
      assert.strictEqual(
        parser.validateWorkflowSteps(steps, { workingFile: true }).valid,
        false
      );
    });
  });
});

suite("PromptFileParser empty steps", () => {
  const parser = new PromptFileParser();
  const WORKFLOW_KEY = "empty-steps-2026-12-07T12-00-00Z" as WorkflowKey;
  let directory: string;

  setup(async () => {
    directory = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-parser-empty-steps-")
    );
  });

  teardown(async () => {
    await fs.rm(directory, { recursive: true, force: true });
  });

  async function writeAndParse(
    kind: "working" | "authored",
    definition: unknown,
    options?: { refuseEmptyInlineWorkflows?: boolean }
  ) {
    const filePath =
      kind === "working"
        ? WorkflowPaths.draftFilePath(directory, WORKFLOW_KEY)
        : path.join(directory, "authored.ctrlyoke.json");
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, JSON.stringify(definition));
    return parser.parsePromptFile(filePath, options);
  }

  function emptyStepWarnings(
    parsed: Awaited<ReturnType<typeof writeAndParse>>
  ) {
    return (parsed?.warnings ?? []).filter(
      (warning) => warning.code === WORKFLOW_VALIDATION_WARNING_CODES.EMPTY_STEP
    );
  }

  test("a working-file load reports exactly one warning per empty step, numbered flat across parallel groups", async () => {
    const parsed = await writeAndParse("working", {
      steps: [
        { prompt: "written" },
        {
          parallel: [
            { prompt: "" },
            { prompt: "written" },
            { type: "script", script: "" },
          ],
        },
        { prompt: "   " },
      ],
    });
    assert.ok(parsed, parser.lastParseError?.message ?? "parse failed");
    const warnings = emptyStepWarnings(parsed);
    assert.deepStrictEqual(
      warnings.map((warning) => warning.message.split(" is empty")[0]),
      ["Step 2", "Step 4", "Step 5"]
    );
    assert.deepStrictEqual(
      warnings.map((warning) => warning.propertyPointer),
      ["/steps/1/parallel/0", "/steps/1/parallel/2", "/steps/2"]
    );
  });

  test("a launch parse, a working file and an authored file all load an empty step with its warning", async () => {
    const definition = { steps: [{ prompt: "" }, { prompt: "ok" }] };
    const launch = await writeAndParse("working", definition, {
      refuseEmptyInlineWorkflows: true,
    });
    assert.ok(launch);
    assert.strictEqual(emptyStepWarnings(launch).length, 1);
    const authored = await writeAndParse("authored", definition);
    assert.ok(authored, parser.lastParseError?.message ?? "parse failed");
    assert.deepStrictEqual(
      emptyStepWarnings(authored).map((warning) => warning.propertyPointer),
      ["/steps/0"]
    );
    // Step validation called directly (no caller opted in) still rejects it.
    for (const parsed of [launch, authored]) {
      const result = parser.validateWorkflowSteps(parsed.steps ?? []);
      assert.strictEqual(result.valid, false);
      assert.ok(result.errors.some((error) => /Empty prompt text/.test(error)));
    }
  });

  test("an authored file loads an empty script step, an empty finalStep prompt and an empty inline workflow with warnings", async () => {
    const parsed = await writeAndParse("authored", {
      steps: [
        { type: "script", script: "" },
        { type: "workflow", workflow: { steps: [] } },
        { prompt: "ok" },
      ],
      finalStep: { prompt: "" },
    });
    assert.ok(parsed, parser.lastParseError?.message ?? "parse failed");
    assert.deepStrictEqual(
      emptyStepWarnings(parsed).map((warning) => warning.propertyPointer),
      ["/steps/0", "/finalStep"]
    );
    assert.ok(
      parsed.warnings?.some(
        (warning) =>
          warning.code ===
          WORKFLOW_VALIDATION_WARNING_CODES.EMPTY_INLINE_WORKFLOW
      )
    );
  });

  test("a launch parse still refuses an empty inline workflow in an authored file", async () => {
    const definition = {
      steps: [{ type: "workflow", workflow: { steps: [] } }],
    };
    assert.ok(await writeAndParse("authored", definition));
    assert.strictEqual(
      await writeAndParse("authored", definition, {
        refuseEmptyInlineWorkflows: true,
      }),
      null
    );
    assert.match(parser.lastParseError?.message ?? "", /No steps found/);
  });

  test("a disabled empty step is fine in a working file and in an authored file", async () => {
    const definition = {
      steps: [
        { prompt: "", enabled: false },
        { type: "script", script: "", enabled: false },
        { prompt: "ok" },
      ],
      finalStep: { prompt: "", enabled: false },
    };
    for (const kind of ["working", "authored"] as const) {
      const parsed = await writeAndParse(kind, definition);
      assert.ok(parsed, `${kind}: ${parser.lastParseError?.message}`);
      assert.deepStrictEqual(emptyStepWarnings(parsed), [], kind);
      const result = parser.validateWorkflowSteps(parsed.steps ?? [], {
        finalStep: parsed.finalStep,
      });
      assert.strictEqual(result.valid, true, `${kind}: ${result.errors}`);
    }
  });

  test("an empty finalStep prompt warns on load and is an error from direct step validation", async () => {
    const definition = { steps: [{ prompt: "ok" }], finalStep: { prompt: "" } };
    const working = await writeAndParse("working", definition);
    assert.ok(working);
    const warnings = emptyStepWarnings(working);
    assert.strictEqual(warnings.length, 1);
    assert.match(warnings[0].message, /^Final step is empty/);
    assert.strictEqual(warnings[0].propertyPointer, "/finalStep");
    assert.strictEqual(
      parser.validateWorkflowSteps(working.steps ?? [], {
        finalStep: working.finalStep,
        workingFile: true,
      }).valid,
      true
    );
    const refused = parser.validateWorkflowSteps(working.steps ?? [], {
      finalStep: working.finalStep,
    });
    assert.strictEqual(refused.valid, false);
    assert.ok(refused.errors.some((e) => /Final step: Empty prompt/.test(e)));
  });

  test("an empty step inside a multi-step inline definition follows the same rule", async () => {
    const definition = {
      steps: [
        {
          type: "workflow",
          workflow: {
            steps: [
              { prompt: "ok" },
              { parallel: [{ prompt: "" }, { prompt: "ok" }] },
            ],
            finalStep: { prompt: " " },
          },
        },
      ],
    };
    const working = await writeAndParse("working", definition);
    assert.ok(working, parser.lastParseError?.message ?? "parse failed");
    const warnings = emptyStepWarnings(working);
    assert.deepStrictEqual(
      warnings.map((warning) => warning.message.split(" is empty")[0]),
      ["Step 1 → inline Step 2", "Step 1 → inline Final step"]
    );
    assert.deepStrictEqual(
      warnings.map((warning) => warning.propertyPointer),
      ["/steps/0/workflow/steps/1/parallel/0", "/steps/0/workflow/finalStep"]
    );
    assert.strictEqual(
      parser.validateWorkflowSteps(working.steps ?? [], { workingFile: true })
        .valid,
      true
    );
    // Step validation called directly still refuses it; every load keeps it.
    assert.strictEqual(
      parser.validateWorkflowSteps(working.steps ?? []).valid,
      false
    );
    assert.strictEqual(
      await writeAndParse("working", definition).then(
        (parsed) => emptyStepWarnings(parsed).length
      ),
      2
    );
    // A launch parse refuses an unfinished step inside an inline definition
    // outright, as it does an empty inline workflow.
    assert.strictEqual(
      await writeAndParse("working", definition, {
        refuseEmptyInlineWorkflows: true,
      }),
      null
    );
    const authored = await writeAndParse("authored", definition);
    assert.strictEqual(emptyStepWarnings(authored).length, 2);
  });

  test("a script reference with an empty use stays an error, even in a working file and when disabled", async () => {
    for (const enabled of [true, false]) {
      const result = parser.validateWorkflowSteps(
        [{ type: "script", use: "  ", enabled } as never],
        { workingFile: true }
      );
      assert.strictEqual(result.valid, false, `enabled: ${enabled}`);
      assert.ok(result.errors.some((e) => /Empty script command/.test(e)));
    }
  });
});
