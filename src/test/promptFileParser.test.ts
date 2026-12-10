import type { EndCondition } from "../types/CtrlYokeTypes";
import * as assert from "assert";
import { executionStepText } from "./helpers/stepAssertions";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import * as yaml from "js-yaml";
import { PromptFileParser } from "../core/PromptFileParser";
import { buildAuthoredWorkflow } from "../core/WorkflowStepSanitizer";
import { normalizeInlineWorkflowDefinition } from "../core/InlineWorkflowNormalizer";
import {
  isSubWorkflowStep,
  type AuthoredInlineWorkflowDefinition,
  type PromptFile,
  type PromptStep,
  type WorkflowStep,
} from "../types/CtrlYokeTypes";
import {
  CTRLYOKE_FILE_KINDS,
  EXECUTION_STATES,
  FINAL_STEP_PHASES,
  PRIOR_CONTEXT_KEYWORDS,
  WORKFLOW_VALIDATION_WARNING_CODES,
} from "../types/DashboardConstants";

suite("PromptFileParser Tests", () => {
  let parser: PromptFileParser;
  // Fixtures are in src/test/fixtures, but tests run from out/test
  // So we need to navigate from out/test to src/test/fixtures
  const fixturesPath = path.join(
    __dirname,
    "..",
    "..",
    "src",
    "test",
    "fixtures",
    "prompts"
  );

  /**
   * Helper to assert result is valid and has prompts
   */
  function assertValidResult(result: any): asserts result is {
    steps: any[];
    errorBehavior?: unknown;
    hooks?: unknown;
  } {
    assert.ok(result, "Result should not be null");
    assert.ok(result.steps, "Should have prompts array");
    assert.ok(result.steps.length > 0, "Should have at least one prompt");
  }

  setup(() => {
    parser = new PromptFileParser();
  });

  test("round-trips authored inline workflow forms", async () => {
    const filePath = path.join(fixturesPath, "inline-authored.ctrlyoke.json");
    const authored = JSON.parse(await fs.readFile(filePath, "utf8"));
    const parsed = await parser.parsePromptFile(filePath);
    assert.ok(parsed, parser.lastParseError?.message ?? "Parse failed");
    const saved = buildAuthoredWorkflow(parsed);
    assert.deepStrictEqual(saved.steps, authored.steps);
  });

  test("loads and saves preset maps on every inline shorthand", async () => {
    const maps = {
      conditions: {
        check: { usedAs: "any", script: "true", onFail: "stopWorkflow" },
      },
      worktreePresets: { lane: { mode: "managed" } },
      stepPresets: { task: { step: { prompt: "task" } } },
    };
    for (const step of [
      { prompt: "go", endCondition: { use: "check" } },
      { type: "script", use: "check" },
      {
        type: "workflow",
        workflow: "child.ctrlyoke.yaml",
        preCondition: { use: "check" },
      },
    ]) {
      for (const [key, value] of Object.entries(maps)) {
        const inline = { ...step, [key]: value };
        const document = { steps: [{ type: "workflow", workflow: inline }] };
        const parsed = await parser.validateAndNormalize(
          document,
          "workflow.ctrlyoke.json"
        );
        assert.deepStrictEqual(
          buildAuthoredWorkflow(parsed).steps,
          document.steps,
          `${step.type ?? "prompt"}: ${key}`
        );
      }
    }
  });

  test("loads each released file root and a template root beside an inline lane", async () => {
    const lane = { type: "workflow", workflow: { prompt: "lane" } };
    const roots: Array<[string, Record<string, unknown>]> = [
      ["prompt root", { prompt: "root prompt", harness: "codex-cli" }],
      ["script root", { type: "script", script: "echo root" }],
      ["steps root", { steps: [{ prompt: "one" }, lane] }],
      ["workflow root", { type: "workflow", workflow: { prompt: "lane" } }],
      [
        "template root",
        {
          _templateMeta: { name: "Template" },
          harness: "{harness}",
          steps: [{ prompt: "one" }, lane],
        },
      ],
    ];
    for (const [name, document] of roots) {
      const parsed = await parser.validateAndNormalize(
        document,
        "workflow.ctrlyoke.json"
      );
      assert.ok(parsed.steps && parsed.steps.length > 0, name);
      const hasLane = parsed.steps.some(
        (step) => isSubWorkflowStep(step) && typeof step.workflow === "object"
      );
      assert.strictEqual(
        hasLane,
        name !== "prompt root" && name !== "script root",
        name
      );
      if (name === "template root") {
        assert.strictEqual(parsed.harness, "{harness}");
      }
    }
    // A harness placeholder is a template-only root form.
    await assert.rejects(
      parser.validateAndNormalize(
        { harness: "{harness}", steps: [{ prompt: "one" }] },
        "workflow.ctrlyoke.json"
      ),
      /Validation failed/
    );
  });

  suite("run-start variable schema", () => {
    test("accepts {{harness}} without template metadata and still rejects typed exclusions", () => {
      assert.deepStrictEqual(
        parser.getSchemaWarnings({
          harness: "{{harness}}",
          steps: [{ prompt: "x" }],
        }),
        []
      );
      assert.deepStrictEqual(
        parser.validateWorkflowText(
          JSON.stringify({ harness: "{{harness}}", steps: [{ prompt: "x" }] }),
          CTRLYOKE_FILE_KINDS.WORKFLOW_JSON
        ).issues,
        []
      );
      assert.deepStrictEqual(
        parser.validateWorkflowText(
          JSON.stringify({ steps: [{ prompt: "x", harness: "{{harness}}" }] }),
          CTRLYOKE_FILE_KINDS.WORKFLOW_JSON
        ).issues,
        []
      );
      const result = parser.validateWorkflowText(
        JSON.stringify({ steps: [{ prompt: "x", sandboxMode: "{{x}}" }] }),
        CTRLYOKE_FILE_KINDS.WORKFLOW_JSON
      );
      assert.ok(result.issues.some((issue) => issue.severity === "error"));
    });
  });

  suite("unknown root property warnings", () => {
    const workflow = {
      harness: "claude-cli",
      steps: [{ type: "script", script: "echo 1" }],
    };

    test("does not flag valid workflow keys beside an unknown root key", () => {
      const warnings = parser.getSchemaWarnings({ ...workflow, label: "k" });

      assert.deepStrictEqual(
        warnings.map((warning) => warning.propertyPointer),
        ["/label"]
      );
      assert.ok(!warnings[0].message.includes("Did you mean 'label'?"));
    });

    test("accepts a root workflow name", () => {
      assert.deepStrictEqual(
        parser.getSchemaWarnings({ ...workflow, name: "Release prep" }),
        []
      );
    });

    test("flags only color when it is the only unknown root key", () => {
      const warnings = parser.getSchemaWarnings({
        ...workflow,
        color: "#ff0000",
      });

      assert.deepStrictEqual(
        warnings.map((warning) => warning.propertyPointer),
        ["/color"]
      );
    });

    test("reports only truly unknown root keys", () => {
      const warnings = parser.getSchemaWarnings({
        ...workflow,
        name: "k",
        label: "k",
        color: "#ff0000",
      });

      assert.deepStrictEqual(
        warnings.map((warning) => warning.propertyPointer).sort(),
        ["/color", "/label"]
      );
    });
  });

  suite("inline definition unknown property suggestions", () => {
    const wrap = (workflow: unknown) => ({
      steps: [{ type: "workflow", workflow }],
    });
    function suggestion(document: unknown, pointer: string): string {
      const warning = parser
        .getSchemaWarnings(document)
        .find((candidate) => candidate.propertyPointer === pointer);
      assert.ok(warning, `no warning at ${pointer}`);
      return warning.message;
    }

    test("suggests the queue keys of an inline queue definition", () => {
      const message = suggestion(
        wrap({ steps: [{ prompt: "a" }], finalStp: { prompt: "b" } }),
        "/steps/0/workflow/finalStp"
      );
      assert.ok(message.includes("Did you mean 'finalStep'?"), message);
      const presets = suggestion(
        wrap({ steps: [{ prompt: "a" }], worktreePreset: {} }),
        "/steps/0/workflow/worktreePreset"
      );
      assert.ok(presets.includes("Did you mean 'worktreePresets'?"), presets);
    });

    test("picks the inline arm the authored keys decide", () => {
      const prompt = suggestion(
        wrap({ prompt: "a", harnes: "claude-cli", shel: "bash" }),
        "/steps/0/workflow/harnes"
      );
      assert.ok(prompt.includes("Did you mean 'harness'?"), prompt);
      assert.ok(
        !suggestion(
          wrap({ prompt: "a", shel: "bash" }),
          "/steps/0/workflow/shel"
        ).includes("Did you mean 'shell'?")
      );
      assert.ok(
        suggestion(
          wrap({ type: "script", script: "echo", shel: "bash" }),
          "/steps/0/workflow/shel"
        ).includes("Did you mean 'shell'?")
      );
      assert.ok(
        suggestion(
          wrap({ type: "workflow", workflow: "a.ctrlyoke.yaml", onFial: "x" }),
          "/steps/0/workflow/onFial"
        ).includes("Did you mean 'onFail'?")
      );
    });

    test("suggests step keys in inline queue steps, parallel members and finalStep", () => {
      const inlineQueue = wrap({
        steps: [
          { prompt: "a", harnes: "claude-cli" },
          {
            parallel: [
              { prompt: "b" },
              { type: "script", script: "echo", shel: "bash" },
            ],
          },
        ],
        finalStep: { prompt: "c", harnes: "claude-cli" },
      });
      for (const [pointer, expected] of [
        ["/steps/0/workflow/steps/0/harnes", "harness"],
        ["/steps/0/workflow/steps/1/parallel/1/shel", "shell"],
        ["/steps/0/workflow/finalStep/harnes", "harness"],
      ]) {
        assert.ok(
          suggestion(inlineQueue, pointer).includes(
            `Did you mean '${expected}'?`
          ),
          pointer
        );
      }
    });

    test("never suggests file-only keys inside an inline definition", () => {
      const control = parser
        .getSchemaWarnings({ prompt: "a", schemaVersoin: 1 })
        .find((warning) => warning.propertyPointer === "/schemaVersoin");
      assert.ok(control?.message.includes("Did you mean 'schemaVersion'?"));

      for (const [typo, excluded] of [
        ["schemaVersoin", "schemaVersion"],
        ["trustedExternalRoot", "trustedExternalRoots"],
        ["parallelGroup", "parallelGroups"],
      ]) {
        for (const workflow of [
          { prompt: "a", [typo]: 1 },
          { steps: [{ prompt: "a" }], [typo]: 1 },
        ]) {
          const message = suggestion(
            wrap(workflow),
            `/steps/0/workflow/${typo}`
          );
          assert.ok(!message.includes(`'${excluded}'`), message);
        }
      }
    });

    test("finds keys at any nesting depth without expanding the recursive schema", () => {
      let workflow: Record<string, unknown> = {
        prompt: "deep",
        harnes: "claude-cli",
      };
      let pointer = "/harnes";
      for (let level = 0; level < 6; level++) {
        workflow = { steps: [{ type: "workflow", workflow }] };
        pointer = `/steps/0/workflow${pointer}`;
      }
      const message = suggestion(wrap(workflow), `/steps/0/workflow${pointer}`);
      assert.ok(message.includes("Did you mean 'harness'?"), message);
    });
  });

  suite("step-kind-specific unknown property suggestions", () => {
    function warningFor(step: Record<string, unknown>, property: string) {
      const warnings = parser.getSchemaWarnings({ steps: [step] });
      return warnings.find((warning) =>
        warning.propertyPointer.endsWith(`/${property}`)
      );
    }

    test("does not suggest prompt-only keys for script steps", () => {
      const harnessTypo = warningFor(
        { type: "script", script: "echo hi", harnes: "claude-cli" },
        "harnes"
      );
      const conditionTypo = warningFor(
        {
          type: "script",
          script: "echo hi",
          preCondition: { script: "exit 0" },
        },
        "preCondition"
      );

      assert.ok(harnessTypo);
      assert.ok(!harnessTypo.message.includes("Did you mean 'harness'?"));
      assert.ok(conditionTypo);
      assert.ok(
        !conditionTypo.message.includes("Did you mean 'endCondition'?")
      );
    });

    test("does not suggest script-only keys for prompt steps", () => {
      const warning = warningFor({ prompt: "hello", shel: "bash" }, "shel");

      assert.ok(warning);
      assert.ok(!warning.message.includes("Did you mean 'shell'?"));
    });

    test("suggests keys valid for each step kind", () => {
      const promptTypo = warningFor(
        { prompt: "hello", harnes: "claude-cli" },
        "harnes"
      );
      const scriptTypo = warningFor(
        { type: "script", script: "echo hi", shel: "bash" },
        "shel"
      );

      assert.ok(promptTypo?.message.includes("Did you mean 'harness'?"));
      assert.ok(scriptTypo?.message.includes("Did you mean 'shell'?"));
    });

    test("uses the authored kind for single-step root suggestions", () => {
      const scriptWrongKind = parser
        .getSchemaWarnings({
          type: "script",
          script: "echo hi",
          harnes: "claude-cli",
        })
        .find((warning) => warning.propertyPointer === "/harnes");
      const promptWrongKind = parser
        .getSchemaWarnings({
          prompt: "hello",
          shel: "bash",
        })
        .find((warning) => warning.propertyPointer === "/shel");
      const promptTypo = parser
        .getSchemaWarnings({
          prompt: "hi",
          harnes: "claude-cli",
        })
        .find((warning) => warning.propertyPointer === "/harnes");
      const scriptTypo = parser
        .getSchemaWarnings({
          type: "script",
          script: "x",
          shel: "bash",
        })
        .find((warning) => warning.propertyPointer === "/shel");

      assert.ok(scriptWrongKind);
      assert.ok(!scriptWrongKind.message.includes("Did you mean 'harness'?"));
      assert.ok(promptWrongKind);
      assert.ok(!promptWrongKind.message.includes("Did you mean 'shell'?"));
      assert.ok(promptTypo?.message.includes("Did you mean 'harness'?"));
      assert.ok(scriptTypo?.message.includes("Did you mean 'shell'?"));
      const workflowTypo = parser
        .getSchemaWarnings({
          type: "workflow",
          workflow: "child.ctrlyoke.yaml",
          onFial: "continue",
        })
        .find((warning) => warning.propertyPointer === "/onFial");
      assert.ok(workflowTypo?.message.includes("Did you mean 'onFail'?"));
    });

    test("warns for an other-kind key on a single-step root", () => {
      const warnings = parser.getSchemaWarnings({
        prompt: "hello",
        shell: "bash",
      });

      assert.deepStrictEqual(
        warnings.map((warning) => warning.propertyPointer),
        ["/shell"]
      );
    });
  });

  suite("parsePromptFile - JSON Format", () => {
    test("normalizes workflow steps, finalStep, and a single-step root", async () => {
      const tempDir = await fs.mkdtemp(
        path.join(os.tmpdir(), "ctrlyoke-subworkflow-parser-")
      );
      try {
        await fs.writeFile(
          path.join(tempDir, "child.ctrlyoke.yaml"),
          "steps:\n  - prompt: child\n",
          "utf8"
        );
        for (const [name, source, expectedType] of [
          [
            "steps",
            {
              steps: [
                {
                  type: "workflow",
                  workflow: "child.ctrlyoke.yaml",
                  name: "child",
                },
              ],
            },
            "steps",
          ],
          [
            "final",
            {
              steps: [{ prompt: "parent" }],
              finalStep: { type: "workflow", workflow: "child.ctrlyoke.yaml" },
            },
            "finalStep",
          ],
          [
            "root",
            {
              type: "workflow",
              workflow: "child.ctrlyoke.yaml",
              worktree: true,
            },
            "steps",
          ],
        ] as const) {
          const filePath = path.join(tempDir, `${name}.ctrlyoke.json`);
          await fs.writeFile(filePath, JSON.stringify(source), "utf8");
          const result = await parser.parsePromptFile(filePath);
          assert.ok(
            result,
            parser.lastParseError?.message ?? `Failed to parse ${name}`
          );
          const workflowStep =
            expectedType === "finalStep" ? result.finalStep : result.steps?.[0];
          assert.strictEqual(workflowStep?.type, "workflow");
          assert.strictEqual(workflowStep?.workflow, "child.ctrlyoke.yaml");
          if (name === "steps") assert.strictEqual(workflowStep?.name, "child");
          if (name === "root")
            assert.deepStrictEqual(result.worktree, { mode: "managed" });
        }
      } finally {
        await fs.rm(tempDir, { recursive: true, force: true });
      }
    });

    test("retains inline sub-workflow definitions verbatim through parse and save shape", async () => {
      const tempDir = await fs.mkdtemp(
        path.join(os.tmpdir(), "ctrlyoke-inline-subworkflow-")
      );
      try {
        const inline = {
          prompt: "Implement the requested change",
          name: "Implementation lane",
          worktree: true,
        };
        const filePath = path.join(tempDir, "parent.ctrlyoke.json");
        await fs.writeFile(
          filePath,
          JSON.stringify({
            steps: [{ type: "workflow", workflow: inline }],
          }),
          "utf8"
        );
        const result = await parser.parsePromptFile(filePath);
        assert.ok(result, parser.lastParseError?.message ?? "Parse failed");
        const parsedStep = result.steps?.[0];
        assert.ok(parsedStep && isSubWorkflowStep(parsedStep));
        assert.deepStrictEqual(parsedStep.workflow, inline);
        assert.deepStrictEqual(
          JSON.parse(JSON.stringify(result.steps?.[0])).workflow,
          inline
        );
      } finally {
        await fs.rm(tempDir, { recursive: true, force: true });
      }
    });

    test("rejects inline references that cross the child run boundary", async () => {
      const cases = [
        { prompt: "child", sessionId: 2 },
        { prompt: "child", sessionId: FINAL_STEP_PHASES.FINAL_STEP },
        { prompt: "child", priorContext: [1] },
        { prompt: "child", priorContext: PRIOR_CONTEXT_KEYWORDS.ALL },
        { prompt: "child", priorContext: PRIOR_CONTEXT_KEYWORDS.PREVIOUS },
        {
          prompt: "child",
          priorContext: PRIOR_CONTEXT_KEYWORDS.FINAL_STEP_ALL,
        },
        {
          prompt: "child",
          priorContext: PRIOR_CONTEXT_KEYWORDS.FINAL_STEP_PREVIOUS,
        },
        { prompt: "child", priorContext: { previous: 2 } },
        {
          prompt: `use $previous and $step:1 and $all and $${FINAL_STEP_PHASES.FINAL_STEP} and $allFinalStep`,
        },
        { prompt: "child", endCondition: { retryPrompt: "again $previous" } },
        {
          prompt: "child",
          endCondition: { passRetryPrompt: "again $allFinalStep" },
        },
      ];
      for (const workflow of cases) {
        const result = parser.validateWorkflowText(
          JSON.stringify({ steps: [{ type: "workflow", workflow }] }),
          CTRLYOKE_FILE_KINDS.WORKFLOW_JSON
        );
        assert.ok(
          result.issues.some((issue) => /run boundary/i.test(issue.message)),
          JSON.stringify(result.issues)
        );
      }
      const allowedRunAddress = parser.validateWorkflowText(
        JSON.stringify({
          steps: [
            {
              type: "workflow",
              workflow: {
                prompt: "child",
                priorContext: { workflow: "release", run: 2 },
              },
            },
          ],
        }),
        CTRLYOKE_FILE_KINDS.WORKFLOW_JSON
      );
      assert.ok(
        !allowedRunAddress.issues.some((issue) =>
          /run boundary/i.test(issue.message)
        )
      );
      const ignoredReferences = parser.validateWorkflowText(
        JSON.stringify({
          steps: [
            {
              type: "workflow",
              workflow: {
                prompt: "price$previous ` $step:1 `\n```\n$all\n```",
                endCondition: {
                  retryPrompt: "price$allFinalStep ` $previous `",
                },
              },
            },
          ],
        }),
        CTRLYOKE_FILE_KINDS.WORKFLOW_JSON
      );
      assert.ok(
        !ignoredReferences.issues.some((issue) =>
          /run boundary/i.test(issue.message)
        ),
        JSON.stringify(ignoredReferences.issues)
      );
    });

    test("editor validation names a malformed inline definition first", () => {
      for (const workflow of [null, {}, { name: "lane" }]) {
        const result = parser.validateWorkflowText(
          JSON.stringify({
            steps: [{ prompt: "one" }, { type: "workflow", workflow }],
          }),
          CTRLYOKE_FILE_KINDS.WORKFLOW_JSON
        );
        assert.strictEqual(
          result.issues[0]?.instancePath,
          "/steps/1/workflow",
          JSON.stringify(result.issues)
        );
        assert.match(
          result.issues[0].message,
          /^Step 2: (A workflow step needs a workflow file path|Inline workflow definition needs steps or a finalStep, or a step with non-empty prompt text)/
        );
      }
    });

    suite("forbidden inline definition keys", () => {
      // One value of a valid type per key the inline definition rejects.
      const forbiddenRootKeys: Record<string, unknown> = {
        $schema: "https://example.test/workflow-schema.json",
        schemaVersion: 1,
        _templateMeta: { name: "t" },
        trustedExternalRoots: [],
        parallelGroups: [],
        definitionRevision: 1,
        startedAt: 1,
        _runtime: {},
      };
      const inlineQueue = (extra: Record<string, unknown> = {}) => ({
        steps: [{ prompt: "child" }],
        ...extra,
      });
      const workflowStep = (workflow: unknown) => ({
        type: "workflow",
        workflow,
      });

      function errorPaths(
        document: unknown,
        kind: (typeof CTRLYOKE_FILE_KINDS)[keyof typeof CTRLYOKE_FILE_KINDS] = CTRLYOKE_FILE_KINDS.WORKFLOW_JSON
      ): string[] {
        const text =
          kind === CTRLYOKE_FILE_KINDS.WORKFLOW_JSON
            ? JSON.stringify(document)
            : yaml.dump(document);
        return parser
          .validateWorkflowText(text, kind)
          .issues.filter((issue) => issue.severity === "error")
          .map((issue) => issue.instancePath);
      }

      const placements: Array<{
        name: string;
        keys: string[];
        build: (key: string) => unknown;
        pointer: (key: string) => string;
      }> = [
        {
          name: "inline root",
          keys: Object.keys(forbiddenRootKeys),
          build: (key) => ({
            steps: [
              workflowStep(inlineQueue({ [key]: forbiddenRootKeys[key] })),
            ],
          }),
          pointer: (key) => `/steps/0/workflow/${key}`,
        },
        {
          name: "inline single-step root",
          keys: Object.keys(forbiddenRootKeys).filter(
            (key) => key !== "_runtime"
          ),
          build: (key) => ({
            steps: [
              workflowStep({ prompt: "child", [key]: forbiddenRootKeys[key] }),
            ],
          }),
          pointer: (key) => `/steps/0/workflow/${key}`,
        },
        {
          name: "inline queue step",
          keys: ["_runtime"],
          build: () => ({
            steps: [
              workflowStep({
                steps: [{ prompt: "a" }, { prompt: "b", _runtime: {} }],
              }),
            ],
          }),
          pointer: (key) => `/steps/0/workflow/steps/1/${key}`,
        },
        {
          name: "inline parallel member",
          keys: ["_runtime"],
          build: () => ({
            steps: [
              workflowStep({
                steps: [
                  {
                    parallel: [{ prompt: "a" }, { prompt: "b", _runtime: {} }],
                  },
                ],
              }),
            ],
          }),
          pointer: (key) => `/steps/0/workflow/steps/0/parallel/1/${key}`,
        },
        {
          name: "inline finalStep",
          keys: ["_runtime"],
          build: () => ({
            steps: [
              workflowStep({ finalStep: { prompt: "wrap up", _runtime: {} } }),
            ],
          }),
          pointer: (key) => `/steps/0/workflow/finalStep/${key}`,
        },
        {
          name: "inline definition two levels deep",
          keys: Object.keys(forbiddenRootKeys),
          build: (key) => ({
            steps: [
              workflowStep({
                steps: [
                  {
                    parallel: [
                      { prompt: "a" },
                      workflowStep(
                        inlineQueue({ [key]: forbiddenRootKeys[key] })
                      ),
                    ],
                  },
                ],
              }),
            ],
          }),
          pointer: (key) =>
            `/steps/0/workflow/steps/0/parallel/1/workflow/${key}`,
        },
        {
          name: "nested wrapper step",
          keys: ["_runtime"],
          build: () => ({
            steps: [
              workflowStep({
                steps: [
                  {
                    ...workflowStep({ steps: [{ prompt: "x" }] }),
                    _runtime: {},
                  },
                ],
              }),
            ],
          }),
          pointer: (key) => `/steps/0/workflow/steps/0/${key}`,
        },
        {
          name: "nested finalStep two levels deep",
          keys: ["_runtime"],
          build: () => ({
            steps: [
              workflowStep({
                steps: [
                  workflowStep({
                    steps: [{ prompt: "x" }],
                    finalStep: { prompt: "y", _runtime: {} },
                  }),
                ],
              }),
            ],
          }),
          pointer: (key) =>
            `/steps/0/workflow/steps/0/workflow/finalStep/${key}`,
        },
        {
          name: "top-level finalStep inline definition",
          keys: Object.keys(forbiddenRootKeys),
          build: (key) => ({
            steps: [{ prompt: "a" }],
            finalStep: workflowStep(
              inlineQueue({ [key]: forbiddenRootKeys[key] })
            ),
          }),
          pointer: (key) => `/finalStep/workflow/${key}`,
        },
        {
          name: "root workflow step",
          keys: Object.keys(forbiddenRootKeys),
          build: (key) => ({
            ...workflowStep(inlineQueue({ [key]: forbiddenRootKeys[key] })),
          }),
          pointer: (key) => `/workflow/${key}`,
        },
      ];

      for (const placement of placements) {
        test(`rejects ${placement.keys.join(", ")} in an ${placement.name}`, async () => {
          for (const key of placement.keys) {
            const document = placement.build(key);
            const expected = placement.pointer(key);
            // Strict: the document is otherwise valid.
            const strictPaths = errorPaths(document);
            assert.ok(
              strictPaths.includes(expected),
              `${key}: expected ${expected} in ${JSON.stringify(strictPaths)}`
            );
            // Relaxed: an unknown sibling key forces the relaxed validator,
            // which only warns about closures, yet the key is still an error.
            const withUnknownKey = {
              ...(document as Record<string, unknown>),
              bogusKey: true,
            };
            const relaxed = parser
              .validateWorkflowText(
                JSON.stringify(withUnknownKey),
                CTRLYOKE_FILE_KINDS.WORKFLOW_JSON
              )
              .issues.filter((issue) => issue.instancePath !== "/bogusKey");
            assert.ok(
              relaxed.some(
                (issue) =>
                  issue.instancePath === expected &&
                  issue.severity === "error" &&
                  issue.message.includes(`'${key}'`)
              ),
              `${key} (relaxed): ${JSON.stringify(relaxed)}`
            );
            assert.ok(
              errorPaths(document, CTRLYOKE_FILE_KINDS.WORKFLOW_YAML).includes(
                expected
              ),
              `${key} (yaml)`
            );
          }
        });
      }

      test("fails a normal load of a file with a forbidden inline key", async () => {
        const tempDir = await fs.mkdtemp(
          path.join(os.tmpdir(), "ctrlyoke-inline-forbidden-")
        );
        try {
          for (const [name, document] of [
            [
              "root",
              { steps: [workflowStep(inlineQueue({ schemaVersion: 1 }))] },
            ],
            [
              "nested-runtime",
              {
                steps: [
                  workflowStep({
                    steps: [{ prompt: "a", _runtime: {} }],
                  }),
                ],
              },
            ],
            [
              "with-unknown-key",
              {
                bogusKey: true,
                steps: [
                  workflowStep({ finalStep: { prompt: "a", _runtime: {} } }),
                ],
              },
            ],
          ] as const) {
            const filePath = path.join(tempDir, `${name}.ctrlyoke.json`);
            await fs.writeFile(filePath, JSON.stringify(document), "utf8");
            const parsed = await parser.parsePromptFile(filePath);
            assert.strictEqual(parsed, null, name);
            assert.match(
              parser.lastParseError?.message ?? "",
              /Inline workflow definitions cannot/,
              name
            );
          }
        } finally {
          await fs.rm(tempDir, { recursive: true, force: true });
        }
      });

      test("validateWorkflowSteps rejects forbidden keys with the source pointer", () => {
        const step = workflowStep({
          steps: [{ parallel: [{ prompt: "a", _runtime: {} }] }],
          trustedExternalRoots: [],
        }) as WorkflowStep;
        const validation = parser.validateWorkflowSteps([step], {
          finalStep: workflowStep({
            finalStep: { prompt: "z", _runtime: {} },
          }) as WorkflowStep,
        });
        assert.strictEqual(validation.valid, false);
        for (const expected of [
          "Step 1: Inline workflow definitions cannot declare file-level, trust or run-bookkeeping keys: 'trustedExternalRoots' (at /workflow/trustedExternalRoots)",
          "Step 1: Inline workflow definitions cannot contain run metadata: '_runtime' (at /workflow/steps/0/parallel/0/_runtime)",
          "Final step: Inline workflow definitions cannot contain run metadata: '_runtime' (at /workflow/finalStep/_runtime)",
        ]) {
          assert.ok(
            validation.errors.includes(expected),
            `${expected} in ${JSON.stringify(validation.errors)}`
          );
        }
      });

      test("accepts variables and env named like reserved keys", () => {
        const document = {
          steps: [
            workflowStep({
              vars: { schemaVersion: "1", trustedExternalRoots: "x" },
              steps: [
                { prompt: "a", env: { _runtime: "x", schemaVersion: "2" } },
                workflowStep({
                  vars: { definitionRevision: "3" },
                  steps: [{ prompt: "b" }],
                }),
              ],
            }),
          ],
        };
        const result = parser.validateWorkflowText(
          JSON.stringify(document),
          CTRLYOKE_FILE_KINDS.WORKFLOW_JSON
        );
        assert.deepStrictEqual(
          result.issues.filter((issue) => issue.severity === "error"),
          []
        );
      });

      test("still loads a run working file whose sub-workflow step carries _runtime, ignoring the removed child lineage link", async () => {
        const tempDir = await fs.mkdtemp(
          path.join(os.tmpdir(), "ctrlyoke-inline-working-file-")
        );
        try {
          const filePath = path.join(tempDir, "workflow.ctrlyoke.json");
          const inline = inlineQueue({ vars: { _runtime: "kept" } });
          await fs.writeFile(
            filePath,
            JSON.stringify({
              definitionRevision: 1,
              startedAt: 1,
              _runtime: {
                currentIndex: 0,
                executionState: EXECUTION_STATES.RUNNING,
              },
              steps: [
                {
                  ...workflowStep(inline),
                  _runtime: {
                    childWorkflowKey: "child",
                    childRunRef: "run-1",
                    stepId: "step-1",
                  },
                },
              ],
            }),
            "utf8"
          );
          const parsed = await parser.parsePromptFile(filePath);
          assert.ok(parsed, parser.lastParseError?.message ?? "Parse failed");
          const step = parsed.steps?.[0];
          assert.ok(step && isSubWorkflowStep(step));
          assert.strictEqual(step._runtime?.stepId, "step-1");
          assert.deepStrictEqual(step.workflow, inline);
        } finally {
          await fs.rm(tempDir, { recursive: true, force: true });
        }
      });

      test("converting a working file to authored content strips inline run metadata", () => {
        const authored = buildAuthoredWorkflow({
          _runtime: {},
          steps: [
            {
              ...workflowStep({
                steps: [{ prompt: "a", _runtime: { stepId: "x" } }],
                finalStep: workflowStep({
                  steps: [{ prompt: "b" }],
                  _runtime: {},
                }),
                vars: { _runtime: "kept" },
              }),
              _runtime: { childRun: { attempt: 1 } },
            },
          ],
          finalStep: workflowStep({ prompt: "c", _runtime: {} }),
        });
        assert.deepStrictEqual(authored.steps, [
          workflowStep({
            steps: [{ prompt: "a" }],
            finalStep: workflowStep({ steps: [{ prompt: "b" }] }),
            vars: { _runtime: "kept" },
          }),
        ]);
        assert.deepStrictEqual(
          authored.finalStep,
          workflowStep({ prompt: "c" })
        );
      });

      test("lists the same forbidden root keys as the working-file arm adds", async () => {
        const schema = JSON.parse(
          await fs.readFile(
            path.join(__dirname, "..", "..", "schemas", "workflow-schema.json"),
            "utf8"
          )
        );
        const workingFileOnly = Object.keys(
          schema.oneOf[1].allOf[2].properties
        );
        assert.ok(workingFileOnly.includes("definitionRevision"));
        for (const key of workingFileOnly) {
          assert.ok(
            key in forbiddenRootKeys,
            `${key} is working-file-only but not rejected inline`
          );
        }
      });
    });

    test("reports a missing sub-workflow file", async () => {
      const tempDir = await fs.mkdtemp(
        path.join(os.tmpdir(), "ctrlyoke-subworkflow-missing-")
      );
      try {
        const filePath = path.join(tempDir, "parent.ctrlyoke.json");
        await fs.writeFile(
          filePath,
          JSON.stringify({
            steps: [{ type: "workflow", workflow: "missing.ctrlyoke.yaml" }],
          }),
          "utf8"
        );
        assert.strictEqual(await parser.parsePromptFile(filePath), null);
        assert.match(
          parser.lastParseError?.message ?? "",
          /workflow|file|resolve/i
        );
      } finally {
        await fs.rm(tempDir, { recursive: true, force: true });
      }
    });

    test("preserves a script step shell override", async () => {
      const tempDir = await fs.mkdtemp(
        path.join(os.tmpdir(), "ctrlyoke-parser-script-shell-")
      );
      const filePath = path.join(tempDir, "shell.ctrlyoke.json");

      try {
        await fs.writeFile(
          filePath,
          JSON.stringify({
            steps: [{ type: "script", script: "echo shell", shell: "bash" }],
          }),
          "utf8"
        );

        const result = await parser.parsePromptFile(filePath);

        assert.ok(result);
        const scriptStep = result.steps?.[0];
        assert.ok(scriptStep && "shell" in scriptStep);
        assert.strictEqual(scriptStep.shell, "bash");
      } finally {
        await fs.rm(tempDir, { recursive: true, force: true });
      }
    });

    test("reads the workflow name from a multi-step root only", async () => {
      const tempDir = await fs.mkdtemp(
        path.join(os.tmpdir(), "ctrlyoke-parser-workflow-name-")
      );

      try {
        const multi = path.join(tempDir, "multi.ctrlyoke.json");
        await fs.writeFile(
          multi,
          JSON.stringify({
            name: "  Release prep  ",
            steps: [{ name: "Bump", prompt: "bump" }],
          }),
          "utf8"
        );
        const single = path.join(tempDir, "single.ctrlyoke.json");
        await fs.writeFile(
          single,
          JSON.stringify({ name: "Only step", prompt: "do it" }),
          "utf8"
        );

        const multiResult = await parser.parsePromptFile(multi);
        assertValidResult(multiResult);
        assert.strictEqual(multiResult.name, "Release prep");
        assert.strictEqual(multiResult.steps[0].name, "Bump");

        const singleResult = await parser.parsePromptFile(single);
        assertValidResult(singleResult);
        assert.strictEqual(singleResult.name, undefined);
        assert.strictEqual(singleResult.steps[0].name, "Only step");
      } finally {
        await fs.rm(tempDir, { recursive: true, force: true });
      }
    });

    test("round-trips authored colors for prompt and script steps", async () => {
      const tempDir = await fs.mkdtemp(
        path.join(os.tmpdir(), "ctrlyoke-parser-step-color-")
      );
      const filePath = path.join(tempDir, "colors.ctrlyoke.json");

      try {
        await fs.writeFile(
          filePath,
          JSON.stringify({
            steps: [
              { prompt: "prompt", color: "#A1b2C3" },
              { type: "script", script: "npm test", color: "#123456" },
            ],
            finalStep: { prompt: "final", color: "#abcdef" },
          }),
          "utf8"
        );

        const result = await parser.parsePromptFile(filePath);

        assert.ok(result);
        assert.ok(result.steps);
        assert.strictEqual(result.steps[0].color, "#A1b2C3");
        assert.strictEqual(result.steps[1].color, "#123456");
        assert.strictEqual(result.finalStep?.color, "#abcdef");
      } finally {
        await fs.rm(tempDir, { recursive: true, force: true });
      }
    });

    test("should parse single prompt format", async () => {
      const filePath = path.join(fixturesPath, "single.ctrlyoke.json");
      const result = await parser.parsePromptFile(filePath);

      assert.ok(result, "Result should not be null");
      assert.ok(result.steps, "Should have prompts array");
      assert.strictEqual(result.steps.length, 1);
      assert.strictEqual(
        (result.steps[0] as PromptStep).prompt,
        "Explain this code and suggest improvements"
      );
      assert.strictEqual(
        (result.steps[0] as PromptStep).model,
        "claude-sonnet-4.5"
      );
    });

    test("should parse multiple prompts format", async () => {
      const filePath = path.join(fixturesPath, "multi.ctrlyoke.json");
      const result = await parser.parsePromptFile(filePath);

      assert.ok(result, "Result should not be null");
      assert.ok(result.steps, "Should have prompts array");
      assert.strictEqual(result.steps.length, 2);
      assert.strictEqual(
        (result.steps[0] as PromptStep).prompt,
        "Step 1: Analyze code structure"
      );
      assert.strictEqual(
        (result.steps[1] as PromptStep).prompt,
        "Step 2: Implement improvements"
      );
    });

    test("should return null for invalid JSON", async () => {
      // Test error handling for non-existent files
      const filePath = path.join(fixturesPath, "nonexistent.ctrlyoke.json");
      const result = await parser.parsePromptFile(filePath);
      assert.strictEqual(result, null);
    });

    test("should normalize single prompt to prompts array", async () => {
      const filePath = path.join(fixturesPath, "single.ctrlyoke.json");
      const result = await parser.parsePromptFile(filePath);

      assert.ok(result);
      assert.ok(Array.isArray(result.steps));
      assert.strictEqual(result.steps.length, 1);
    });

    test("should preserve endCondition in parsed result", async () => {
      const filePath = path.join(fixturesPath, "single.ctrlyoke.json");
      const result = await parser.parsePromptFile(filePath);

      assertValidResult(result);
      const endCondition = result.steps[0].endCondition;
      assert.ok(endCondition);
      assert.strictEqual(endCondition.script, "check_explanation.py");
      assert.strictEqual(endCondition.expected, undefined);
      assert.strictEqual(endCondition.timeoutSec, 30);
    });

    test("should preserve errorBehavior in parsed result", async () => {
      const tempDir = await fs.mkdtemp(
        path.join(os.tmpdir(), "ctrlyoke-parser-error-behavior-")
      );
      const filePath = path.join(tempDir, "error-behavior.ctrlyoke.json");

      try {
        await fs.writeFile(
          filePath,
          JSON.stringify(
            {
              errorBehavior: {
                onError: "retry",
                maxRetries: 3,
                retryDelaySec: 1,
              },
              hooks: [{ event: "error", command: "echo hook" }],
              steps: [
                {
                  prompt: "Test prompt",
                  errorBehavior: { onError: "continue" },
                },
              ],
            },
            null,
            2
          ),
          "utf8"
        );

        const result = await parser.parsePromptFile(filePath);

        assertValidResult(result);
        assert.deepStrictEqual(result.errorBehavior, {
          onError: "retry",
          maxRetries: 3,
          retryDelaySec: 1,
        });
        assert.deepStrictEqual(result.hooks, [
          { event: "error", command: "echo hook" },
        ]);
        assert.deepStrictEqual(result.steps[0].errorBehavior, {
          onError: "continue",
        });
      } finally {
        await fs.rm(tempDir, { recursive: true, force: true });
      }
    });

    test("should reject invalid errorBehavior values", async () => {
      const tempDir = await fs.mkdtemp(
        path.join(os.tmpdir(), "ctrlyoke-parser-error-behavior-invalid-")
      );
      const filePath = path.join(
        tempDir,
        "invalid-error-behavior.ctrlyoke.json"
      );

      try {
        await fs.writeFile(
          filePath,
          JSON.stringify(
            {
              steps: [
                {
                  prompt: "Test prompt",
                  errorBehavior: { onError: "explode" },
                },
              ],
            },
            null,
            2
          ),
          "utf8"
        );

        const result = await parser.parsePromptFile(filePath);
        assert.strictEqual(result, null);
      } finally {
        await fs.rm(tempDir, { recursive: true, force: true });
      }
    });

    test("should accept onPass retry and preserve the action", async () => {
      const tempDir = await fs.mkdtemp(
        path.join(os.tmpdir(), "ctrlyoke-parser-on-pass-retry-")
      );
      const filePath = path.join(tempDir, "on-pass-retry.ctrlyoke.json");

      try {
        await fs.writeFile(
          filePath,
          JSON.stringify(
            {
              steps: [
                {
                  prompt: "Test prompt",
                  endCondition: {
                    script: "npm test",
                    onPass: "retry",
                  },
                },
              ],
            },
            null,
            2
          ),
          "utf8"
        );

        const result = await parser.parsePromptFile(filePath);
        assertValidResult(result);
        assert.strictEqual(
          ((result.steps[0] as PromptStep).endCondition as EndCondition).onPass,
          "retry"
        );
      } finally {
        await fs.rm(tempDir, { recursive: true, force: true });
      }
    });

    test("should keep resumeSession undefined when not explicitly set (uses global setting at execution time)", async () => {
      const filePath = path.join(fixturesPath, "multi.ctrlyoke.json");
      const result = await parser.parsePromptFile(filePath);

      assertValidResult(result);
      // Prompts without explicit resumeSession should be undefined (will use global setting at execution time)
      assert.strictEqual(result.steps[0].resumeSession, undefined);
      assert.strictEqual(result.steps[1].resumeSession, undefined);
    });

    test("should preserve enabled on prompt steps, script steps, and finalStep", async () => {
      const tempDir = await fs.mkdtemp(
        path.join(os.tmpdir(), "ctrlyoke-parser-enabled-")
      );
      const filePath = path.join(tempDir, "enabled.ctrlyoke.json");

      try {
        await fs.writeFile(
          filePath,
          JSON.stringify(
            {
              steps: [
                { prompt: "enabled prompt", enabled: false },
                { type: "script", script: "echo hi", enabled: false },
              ],
              finalStep: { prompt: "final prompt", enabled: false },
            },
            null,
            2
          ),
          "utf8"
        );

        const result = await parser.parsePromptFile(filePath);

        assertValidResult(result);
        assert.strictEqual(result.steps[0].enabled, false);
        assert.strictEqual(result.steps[1].enabled, false);
        assert.strictEqual((result as any).finalStep?.enabled, false);
      } finally {
        await fs.rm(tempDir, { recursive: true, force: true });
      }
    });
  });

  suite("parallel groups", () => {
    async function writeWorkflow(
      extension: ".ctrlyoke.json" | ".ctrlyoke.yaml",
      content: string
    ): Promise<{ tempDir: string; filePath: string }> {
      const tempDir = await fs.mkdtemp(
        path.join(os.tmpdir(), "ctrlyoke-parser-parallel-")
      );
      const filePath = path.join(tempDir, `parallel${extension}`);
      await fs.writeFile(filePath, content, "utf8");
      return { tempDir, filePath };
    }

    test("should flatten JSON parallel containers and assign flat indices", async () => {
      const { tempDir, filePath } = await writeWorkflow(
        ".ctrlyoke.json",
        JSON.stringify({
          steps: [
            { prompt: "before" },
            {
              parallel: [
                { prompt: "parallel prompt" },
                { type: "script", script: "echo parallel script" },
              ],
              failFast: false,
            },
            { prompt: "after" },
          ],
        })
      );

      try {
        const result = await parser.parsePromptFile(filePath);

        assert.ok(result);
        assert.deepStrictEqual(
          result.steps?.map((step) => executionStepText(step)),
          ["before", "parallel prompt", "echo parallel script", "after"]
        );
        assert.strictEqual(result.parallelGroups?.length, 1);
        assert.deepStrictEqual(result.parallelGroups?.[0], {
          id: result.parallelGroups?.[0].id,
          startIndex: 1,
          endIndex: 2,
          failFast: false,
        });
        assert.match(result.parallelGroups?.[0].id ?? "", /^[0-9a-f-]{36}$/);
      } finally {
        await fs.rm(tempDir, { recursive: true, force: true });
      }
    });

    test("should parse YAML groups at index zero and default failFast", async () => {
      const { tempDir, filePath } = await writeWorkflow(
        ".ctrlyoke.yaml",
        [
          "steps:",
          "  - parallel:",
          "      - prompt: first",
          "      - prompt: second",
          "  - prompt: after",
        ].join("\n")
      );

      try {
        const result = await parser.parsePromptFile(filePath);

        assert.ok(result);
        assert.strictEqual(result.steps?.length, 3);
        assert.deepStrictEqual(result.parallelGroups?.[0], {
          id: result.parallelGroups?.[0].id,
          startIndex: 0,
          endIndex: 1,
          failFast: true,
        });
      } finally {
        await fs.rm(tempDir, { recursive: true, force: true });
      }
    });

    test("accepts file and inline workflow members (P1)", async () => {
      const { tempDir, filePath } = await writeWorkflow(
        ".ctrlyoke.yaml",
        [
          "steps:",
          "  - parallel:",
          "      - type: workflow",
          "        workflow: child.ctrlyoke.yaml",
          "        onFail: continue",
          "      - type: workflow",
          "        name: lane",
          "        workflow:",
          "          type: script",
          "          script: echo lane",
          "          worktree: { mode: managed }",
          "    failFast: false",
        ].join("\n")
      );
      await fs.writeFile(
        path.join(tempDir, "child.ctrlyoke.yaml"),
        "prompt: child\n",
        "utf8"
      );

      try {
        const result = await parser.parsePromptFile(filePath);

        assert.ok(result, String(parser.lastParseError));
        assert.deepStrictEqual(result.steps?.[0], {
          type: "workflow",
          workflow: "child.ctrlyoke.yaml",
          onFail: "continue",
        });
        assert.deepStrictEqual(result.steps?.[1], {
          type: "workflow",
          name: "lane",
          workflow: {
            type: "script",
            script: "echo lane",
            worktree: { mode: "managed" },
          },
        });
        assert.deepStrictEqual(result.parallelGroups?.[0], {
          id: result.parallelGroups?.[0].id,
          startIndex: 0,
          endIndex: 1,
          failFast: false,
        });
      } finally {
        await fs.rm(tempDir, { recursive: true, force: true });
      }
    });

    test("loads a queue file to the same PromptFile the inline normalizer builds", async () => {
      const authoredQueue = {
        name: "Queue",
        harness: "codex-cli",
        worktree: true,
        vars: { A: "1" },
        maxSteps: 7,
        steps: [
          { prompt: "before" },
          {
            parallel: [
              { prompt: "left" },
              { type: "script", script: "echo right" },
            ],
            failFast: false,
          },
          { prompt: "after" },
        ],
        finalStep: { prompt: "wrap up" },
      };
      const { tempDir, filePath } = await writeWorkflow(
        ".ctrlyoke.json",
        JSON.stringify(authoredQueue)
      );
      // Generated group ids and the file's own `schemaVersion` are not normalization output.
      const withoutIds = ({
        schemaVersion: _version,
        ...file
      }: PromptFile) => ({
        ...file,
        parallelGroups: file.parallelGroups?.map(
          ({ id: _id, ...range }) => range
        ),
      });

      try {
        const loaded = await parser.parsePromptFile(filePath);

        assert.ok(loaded, String(parser.lastParseError));
        assert.deepStrictEqual(
          withoutIds(loaded),
          withoutIds(
            normalizeInlineWorkflowDefinition(
              authoredQueue as AuthoredInlineWorkflowDefinition
            ).promptFile
          )
        );
        assert.deepStrictEqual(withoutIds(loaded).parallelGroups, [
          { startIndex: 1, endIndex: 2, failFast: false },
        ]);
        assert.strictEqual(loaded.name, "Queue");
        assert.deepStrictEqual(loaded.worktree, { mode: "managed" });
        assert.deepStrictEqual(loaded.finalStep, { prompt: "wrap up" });
      } finally {
        await fs.rm(tempDir, { recursive: true, force: true });
      }
    });

    test("reports inline boundary errors on a parallel member at its own pointer", () => {
      const result = parser.validateWorkflowText(
        [
          "steps:",
          "  - prompt: first",
          "  - parallel:",
          "      - prompt: sibling",
          "      - type: workflow",
          "        workflow:",
          "          prompt: Fix $previous",
        ].join("\n"),
        CTRLYOKE_FILE_KINDS.WORKFLOW_YAML
      );

      const issue = result.issues.find(
        (candidate) => candidate.instancePath === "/steps/1/parallel/1/workflow"
      );
      assert.ok(issue, JSON.stringify(result.issues));
      assert.strictEqual(issue.severity, "error");
      assert.match(issue.message, /^Step 3: Inline sub-workflow/);
    });

    test("merges YAML step defaults and lets explicit step values override them", async () => {
      const { tempDir, filePath } = await writeWorkflow(
        ".ctrlyoke.yaml",
        [
          "x-defaults: &defaults",
          "  model: gpt-5",
          "  name: default name",
          "steps:",
          "  - <<: *defaults",
          "    name: explicit name",
          "    prompt: merged step",
        ].join("\n")
      );

      try {
        const result = await parser.parsePromptFile(filePath);

        assert.ok(result);
        assert.strictEqual((result.steps?.[0] as PromptStep).model, "gpt-5");
        assert.strictEqual(result.steps?.[0].name, "explicit name");
        assert.strictEqual(
          (result.steps?.[0] as PromptStep).prompt,
          "merged step"
        );
      } finally {
        await fs.rm(tempDir, { recursive: true, force: true });
      }
    });

    test("merges a step from an anchored step with only a name override", async () => {
      const { tempDir, filePath } = await writeWorkflow(
        ".ctrlyoke.yaml",
        [
          "steps:",
          "  - &s1",
          "    prompt: anchored prompt",
          "    model: gpt-5",
          "  - <<: *s1",
          "    name: copied step",
        ].join("\n")
      );

      try {
        const result = await parser.parsePromptFile(filePath);

        assert.ok(result);
        assert.strictEqual(
          (result.steps?.[1] as PromptStep).prompt,
          "anchored prompt"
        );
        assert.strictEqual((result.steps?.[1] as PromptStep).model, "gpt-5");
        assert.strictEqual(result.steps?.[1].name, "copied step");
      } finally {
        await fs.rm(tempDir, { recursive: true, force: true });
      }
    });

    const invalidCases: Array<{
      name: string;
      workflow: unknown;
      message: RegExp;
    }> = [
      {
        name: "root parallel property",
        workflow: {
          parallel: [{ prompt: "one" }, { prompt: "two" }],
        },
        message: /parallel.*only accepted.*root `steps` array/i,
      },
      {
        name: "single-member group",
        workflow: {
          steps: [{ parallel: [{ prompt: "only" }] }],
        },
        message: /Step 1: parallel must contain at least two/i,
      },
      {
        name: "nested group",
        workflow: {
          steps: [
            {
              parallel: [
                { prompt: "one" },
                {
                  parallel: [
                    { prompt: "nested one" },
                    { prompt: "nested two" },
                  ],
                },
              ],
            },
          ],
        },
        message: /nested parallel container/i,
      },
      {
        name: "parallel final step",
        workflow: {
          steps: [{ prompt: "queued" }],
          finalStep: {
            parallel: [{ prompt: "one" }, { prompt: "two" }],
          },
        },
        message: /finalStep cannot be parallel/i,
      },
      {
        name: "mixed authored and normalized groups",
        workflow: {
          steps: [
            {
              parallel: [{ prompt: "one" }, { prompt: "two" }],
            },
          ],
          parallelGroups: [
            { id: "existing", startIndex: 0, endIndex: 1, failFast: true },
          ],
        },
        message: /both `parallel:` items and root `parallelGroups`/i,
      },
      {
        name: "invalid normalized range",
        workflow: {
          steps: [{ prompt: "one" }, { prompt: "two" }],
          parallelGroups: [
            { id: "invalid", startIndex: 0, endIndex: 0, failFast: true },
          ],
        },
        message: /must contain at least two steps/i,
      },
      {
        name: "numeric priorContext sibling",
        workflow: {
          steps: [
            {
              parallel: [
                { prompt: "one", priorContext: [2] },
                { prompt: "two" },
              ],
            },
          ],
        },
        message: /Step 1: Numeric priorContext reference 2.*steps 1, 2/i,
      },
      {
        name: "inline summary priorContext sibling",
        workflow: {
          steps: [
            {
              parallel: [{ prompt: "one $step:summary:2" }, { prompt: "two" }],
            },
          ],
        },
        message: /Inline priorContext reference 2.*steps 1, 2/i,
      },
      {
        name: "numeric sessionId sibling",
        workflow: {
          steps: [
            {
              parallel: [{ prompt: "one", sessionId: 2 }, { prompt: "two" }],
            },
          ],
        },
        message: /Step 1: Numeric sessionId reference 2.*steps 1, 2/i,
      },
      {
        name: "unsupported member type",
        workflow: {
          steps: [
            {
              parallel: [
                { prompt: "one" },
                { type: "userInput", prompt: "unsupported" },
              ],
            },
          ],
        },
        message: /parallel member 2 must be a prompt, script or workflow step/i,
      },
      {
        name: "workflow member with a missing file",
        workflow: {
          steps: [
            {
              parallel: [
                { prompt: "one" },
                { type: "workflow", workflow: "missing-child.ctrlyoke.yaml" },
              ],
            },
          ],
        },
        message:
          /Sub-workflow file reference "missing-child.ctrlyoke.yaml" could not be found/i,
      },
      {
        name: "inline workflow member addressing the parent run",
        workflow: {
          steps: [
            {
              parallel: [
                { prompt: "one" },
                {
                  type: "workflow",
                  workflow: { prompt: "two", sessionId: 1 },
                },
              ],
            },
          ],
        },
        message: /Step 2: Inline sub-workflow starts a new run boundary/i,
      },
      {
        name: "null inline workflow",
        workflow: { steps: [{ type: "workflow", workflow: null }] },
        message:
          /^Error: Validation failed: \/steps\/0\/workflow: Step 1: A workflow step needs a workflow file path or an inline definition/,
      },
      {
        name: "empty inline workflow",
        workflow: { steps: [{ type: "workflow", workflow: {} }] },
        message:
          /^Error: Validation failed: \/steps\/0\/workflow: Step 1: Inline workflow definition needs steps or a finalStep, or a step with non-empty prompt text, or type: script with a script/,
      },
      {
        name: "name-only inline workflow",
        workflow: {
          steps: [{ type: "workflow", workflow: { name: "lane" } }],
        },
        message:
          /^Error: Validation failed: \/steps\/0\/workflow: Step 1: Inline workflow definition needs steps or a finalStep, or a step with non-empty prompt text/,
      },
    ];

    for (const invalidCase of invalidCases) {
      test(`should reject ${invalidCase.name}`, async () => {
        await assert.rejects(
          () =>
            parser.validateAndNormalize(
              invalidCase.workflow,
              path.join(os.tmpdir(), "parallel-validation.ctrlyoke.json")
            ),
          invalidCase.message
        );
      });
    }
  });

  suite("BOM-prefixed workflow files", () => {
    test("strips a leading BOM before parsing JSON workflows", async () => {
      const tempDir = await fs.mkdtemp(
        path.join(os.tmpdir(), "ctrlyoke-parser-json-bom-")
      );
      const filePath = path.join(tempDir, "workflow.ctrlyoke.json");

      try {
        await fs.writeFile(
          filePath,
          `\uFEFF${JSON.stringify({ prompt: "JSON workflow" })}`,
          "utf8"
        );

        const result = await parser.parsePromptFile(filePath);

        assertValidResult(result);
        assert.strictEqual(result.steps[0].prompt, "JSON workflow");
      } finally {
        await fs.rm(tempDir, { recursive: true, force: true });
      }
    });

    test("strips a leading BOM before parsing YAML workflows", async () => {
      const tempDir = await fs.mkdtemp(
        path.join(os.tmpdir(), "ctrlyoke-parser-yaml-bom-")
      );
      const filePath = path.join(tempDir, "workflow.ctrlyoke.yaml");

      try {
        await fs.writeFile(
          filePath,
          "\uFEFFsteps:\n  - prompt: YAML workflow\n",
          "utf8"
        );

        const result = await parser.parsePromptFile(filePath);

        assertValidResult(result);
        assert.strictEqual(result.steps[0].prompt, "YAML workflow");
      } finally {
        await fs.rm(tempDir, { recursive: true, force: true });
      }
    });

    test("strips a leading BOM before applying Markdown frontmatter", async () => {
      const tempDir = await fs.mkdtemp(
        path.join(os.tmpdir(), "ctrlyoke-parser-markdown-bom-")
      );
      const filePath = path.join(tempDir, "workflow.prompt.md");

      try {
        await fs.writeFile(
          filePath,
          "\uFEFF---\r\nschemaVersion: 1\r\n---\r\nMarkdown workflow\r\n",
          "utf8"
        );

        const result = await parser.parsePromptFile(filePath);

        assertValidResult(result);
        assert.strictEqual(result.schemaVersion, 2);
        assert.strictEqual(
          (result.steps[0] as PromptStep).prompt,
          "Markdown workflow"
        );
      } finally {
        await fs.rm(tempDir, { recursive: true, force: true });
      }
    });
  });

  suite("parseMarkdownPromptFile", () => {
    test("strips an empty leading frontmatter block", async () => {
      const tempDir = await fs.mkdtemp(
        path.join(os.tmpdir(), "ctrlyoke-parser-markdown-empty-frontmatter-")
      );
      const filePath = path.join(tempDir, "workflow.prompt.md");

      try {
        await fs.writeFile(filePath, "---\n---\nHello world", "utf8");

        const result = await parser.parsePromptFile(filePath);

        assertValidResult(result);
        assert.strictEqual(
          (result.steps[0] as PromptStep).prompt,
          "Hello world"
        );
      } finally {
        await fs.rm(tempDir, { recursive: true, force: true });
      }
    });

    test("preserves prose after empty frontmatter before a later delimiter", async () => {
      const tempDir = await fs.mkdtemp(
        path.join(os.tmpdir(), "ctrlyoke-parser-markdown-empty-frontmatter-")
      );
      const filePath = path.join(tempDir, "workflow.prompt.md");

      try {
        await fs.writeFile(
          filePath,
          "---\n---\nIntro text\n\n---\n\nMore text",
          "utf8"
        );

        const result = await parser.parsePromptFile(filePath);

        assertValidResult(result);
        assert.strictEqual(
          (result.steps[0] as PromptStep).prompt,
          "Intro text\n\n---\n\nMore text"
        );
      } finally {
        await fs.rm(tempDir, { recursive: true, force: true });
      }
    });

    test("rejects non-object frontmatter with a clear error", async () => {
      const tempDir = await fs.mkdtemp(
        path.join(os.tmpdir(), "ctrlyoke-parser-markdown-invalid-frontmatter-")
      );
      const filePath = path.join(tempDir, "workflow.prompt.md");

      try {
        await fs.writeFile(
          filePath,
          "---\njust a scalar\n---\nHello world",
          "utf8"
        );

        assert.strictEqual(await parser.parsePromptFile(filePath), null);
        assert.match(
          parser.lastParseError?.message ?? "",
          /Markdown frontmatter must contain a YAML mapping or null/
        );
      } finally {
        await fs.rm(tempDir, { recursive: true, force: true });
      }
    });

    test("continues to parse normal frontmatter", async () => {
      const tempDir = await fs.mkdtemp(
        path.join(os.tmpdir(), "ctrlyoke-parser-markdown-frontmatter-")
      );
      const filePath = path.join(tempDir, "workflow.prompt.md");

      try {
        await fs.writeFile(
          filePath,
          "---\nschemaVersion: 1\n---\nMarkdown workflow",
          "utf8"
        );

        const result = await parser.parsePromptFile(filePath);

        assertValidResult(result);
        assert.strictEqual(result.schemaVersion, 2);
        assert.strictEqual(
          (result.steps[0] as PromptStep).prompt,
          "Markdown workflow"
        );
      } finally {
        await fs.rm(tempDir, { recursive: true, force: true });
      }
    });

    test("names the step from the frontmatter description and ignores foreign keys", async () => {
      const tempDir = await fs.mkdtemp(
        path.join(os.tmpdir(), "ctrlyoke-parser-markdown-description-")
      );

      try {
        const described = path.join(tempDir, "described.prompt.md");
        await fs.writeFile(
          described,
          "---\ndescription: |\n  Review the\n  staged diff\nmodel: GPT-4o\ntools: [codebase]\nagent: agent\n---\nReview it.",
          "utf8"
        );
        const long = path.join(tempDir, "long.prompt.md");
        await fs.writeFile(
          long,
          `---\ndescription: ${"x".repeat(150)}\n---\nBody`,
          "utf8"
        );
        const nonString = path.join(tempDir, "non-string.prompt.md");
        await fs.writeFile(
          nonString,
          "---\ndescription: 42\n---\nBody",
          "utf8"
        );

        const describedResult = await parser.parsePromptFile(described);
        assertValidResult(describedResult);
        const step = describedResult.steps[0] as PromptStep;
        assert.strictEqual(step.name, "Review the staged diff");
        assert.strictEqual(step.prompt, "Review it.");
        assert.strictEqual(step.model, undefined);
        assert.strictEqual(step.agent, undefined);

        const longResult = await parser.parsePromptFile(long);
        assertValidResult(longResult);
        const longName = (longResult.steps[0] as PromptStep).name ?? "";
        assert.strictEqual(longName.length, 100);
        assert.ok(longName.endsWith("…"));

        const nonStringResult = await parser.parsePromptFile(nonString);
        assertValidResult(nonStringResult);
        assert.strictEqual(
          (nonStringResult.steps[0] as PromptStep).name,
          undefined
        );
      } finally {
        await fs.rm(tempDir, { recursive: true, force: true });
      }
    });

    test("names the workflow from the frontmatter name", async () => {
      const tempDir = await fs.mkdtemp(
        path.join(os.tmpdir(), "ctrlyoke-parser-markdown-name-")
      );

      try {
        const named = path.join(tempDir, "named.prompt.md");
        await fs.writeFile(
          named,
          "---\nname: Review\n  staged diff\ndescription: Check it\n---\nReview it.",
          "utf8"
        );
        const unnamed = path.join(tempDir, "unnamed.prompt.md");
        await fs.writeFile(unnamed, "---\nname: 42\n---\nBody", "utf8");

        const namedResult = await parser.parsePromptFile(named);
        assertValidResult(namedResult);
        assert.strictEqual(namedResult.name, "Review staged diff");
        assert.strictEqual(
          (namedResult.steps[0] as PromptStep).name,
          "Check it"
        );

        const unnamedResult = await parser.parsePromptFile(unnamed);
        assertValidResult(unnamedResult);
        assert.strictEqual(unnamedResult.name, undefined);
      } finally {
        await fs.rm(tempDir, { recursive: true, force: true });
      }
    });

    test("parses empty frontmatter and closing fences with trailing whitespace", async () => {
      const tempDir = await fs.mkdtemp(
        path.join(os.tmpdir(), "ctrlyoke-parser-markdown-frontmatter-shapes-")
      );

      try {
        const emptyFrontmatterPath = path.join(tempDir, "empty.prompt.md");
        await fs.writeFile(
          emptyFrontmatterPath,
          "---\n---\nEmpty metadata body",
          "utf8"
        );
        const emptyFrontmatterResult =
          await parser.parsePromptFile(emptyFrontmatterPath);
        assertValidResult(emptyFrontmatterResult);
        assert.strictEqual(
          (emptyFrontmatterResult.steps[0] as PromptStep).prompt,
          "Empty metadata body"
        );

        const paddedFencePath = path.join(tempDir, "padded.prompt.md");
        await fs.writeFile(
          paddedFencePath,
          "---\nschemaVersion: 1\n--- \t\nPadded metadata body",
          "utf8"
        );
        const paddedFenceResult = await parser.parsePromptFile(paddedFencePath);
        assertValidResult(paddedFenceResult);
        assert.strictEqual(
          (paddedFenceResult.steps[0] as PromptStep).prompt,
          "Padded metadata body"
        );
      } finally {
        await fs.rm(tempDir, { recursive: true, force: true });
      }
    });

    test("parses comment-only frontmatter as an absent YAML document", async () => {
      const tempDir = await fs.mkdtemp(
        path.join(os.tmpdir(), "ctrlyoke-parser-markdown-comment-frontmatter-")
      );
      const filePath = path.join(tempDir, "comment.prompt.md");
      try {
        await fs.writeFile(
          filePath,
          "---\n# Metadata intentionally omitted\n---\nPrompt body",
          "utf8"
        );
        const result = await parser.parsePromptFile(filePath);
        assertValidResult(result);
        assert.strictEqual(
          (result.steps[0] as PromptStep).prompt,
          "Prompt body"
        );
      } finally {
        await fs.rm(tempDir, { recursive: true, force: true });
      }
    });

    test("keeps the friendly error for an empty workflow YAML file", async () => {
      const tempDir = await fs.mkdtemp(
        path.join(os.tmpdir(), "ctrlyoke-parser-empty-workflow-yaml-")
      );
      const filePath = path.join(tempDir, "empty.ctrlyoke.yaml");
      try {
        await fs.writeFile(filePath, "# no workflow yet\n", "utf8");
        assert.strictEqual(await parser.parsePromptFile(filePath), null);
        assert.ok(parser.lastParseError);
        assert.ok(
          !parser.lastParseError.message.includes("expected a document")
        );
      } finally {
        await fs.rm(tempDir, { recursive: true, force: true });
      }
    });

    test("should parse .prompt.md file as single prompt", async () => {
      const filePath = path.join(fixturesPath, "simple.prompt.md");
      const result = await parser.parsePromptFile(filePath);

      assert.ok(result, "Result should not be null");
      assert.ok(result.steps, "Should have prompts array");
      assert.strictEqual(result.steps.length, 1);
      assert.ok(
        (result.steps[0] as PromptStep).prompt.includes(
          "simple markdown prompt"
        )
      );
    });

    test("should trim whitespace from prompt text", async () => {
      const filePath = path.join(fixturesPath, "simple.prompt.md");
      const result = await parser.parsePromptFile(filePath);

      assertValidResult(result);
      // Should be trimmed - no leading/trailing whitespace
      const promptText = (result.steps[0] as PromptStep).prompt;
      assert.strictEqual(promptText, promptText.trim());
    });

    test("should return null for empty file", async () => {
      const filePath = path.join(fixturesPath, "empty.prompt.md");
      const result = await parser.parsePromptFile(filePath);

      // Empty file should return null (error case)
      assert.strictEqual(result, null);
    });

    test("should preserve newlines in prompt content", async () => {
      const filePath = path.join(fixturesPath, "simple.prompt.md");
      const result = await parser.parsePromptFile(filePath);

      assertValidResult(result);
      // The fixture has multiple lines
      assert.ok(result.steps[0].prompt.includes("\n"));
    });

    test("should not have endCondition for markdown files", async () => {
      const filePath = path.join(fixturesPath, "simple.prompt.md");
      const result = await parser.parsePromptFile(filePath);

      assertValidResult(result);
      assert.strictEqual(result.steps[0].endCondition, undefined);
    });
  });

  suite("looksLikeFilePath - Heuristic Detection", () => {
    // These test the private method behavior through parsing
    // We can test indirectly by checking what the parser does with different prompt values

    test("should recognize ./relative/path.prompt.md as file path", async () => {
      // Test via the with-file-reference.json fixture
      const filePath = path.join(fixturesPath, "with-file-reference.json");
      const result = await parser.parsePromptFile(filePath);

      assertValidResult(result);
      // The authored lone path is retained for just-in-time resolution.
      assert.strictEqual(
        (result.steps[0] as PromptStep).prompt,
        "./external-prompt.prompt.md"
      );
    });

    test("should preserve prompt text as-is when not a file path", async () => {
      // The single.ctrlyoke.json contains a regular prompt - it should be preserved
      const filePath = path.join(fixturesPath, "single.ctrlyoke.json");
      const result = await parser.parsePromptFile(filePath);

      assertValidResult(result);
      // The prompt text should be preserved as-is, not treated as a file path
      assert.ok(result.steps[0].prompt.includes("Explain this code"));
    });
  });

  suite("File Path Resolution Order", () => {
    test("should resolve paths relative to prompt file directory", async () => {
      const filePath = path.join(fixturesPath, "with-file-reference.json");
      const result = await parser.parsePromptFile(filePath);

      assertValidResult(result);
      // The external-prompt.prompt.md is validated relative to the definition,
      // but the authored path remains the persisted prompt value.
      assert.strictEqual(
        (result.steps[0] as PromptStep).prompt,
        "./external-prompt.prompt.md"
      );
    });

    test("should reject an intentional missing prompt-file reference", async () => {
      const tempDir = await fs.mkdtemp(
        path.join(os.tmpdir(), "ctrlyoke-parser-missing-reference-")
      );
      const filePath = path.join(tempDir, "workflow.ctrlyoke.json");
      try {
        await fs.writeFile(
          filePath,
          JSON.stringify({ prompt: "./missing.prompt.md" }),
          "utf8"
        );
        assert.strictEqual(await parser.parsePromptFile(filePath), null);
      } finally {
        await fs.rm(tempDir, { recursive: true, force: true });
      }
    });

    test("retains a variable-backed prompt-file reference for runtime resolution", async () => {
      const tempDir = await fs.mkdtemp(
        path.join(os.tmpdir(), "ctrlyoke-parser-variable-reference-")
      );
      const filePath = path.join(tempDir, "workflow.ctrlyoke.json");
      try {
        await fs.writeFile(
          filePath,
          JSON.stringify({
            vars: { promptName: "current" },
            prompt: "./{{promptName}}.prompt.md",
          }),
          "utf8"
        );
        const result = await parser.parsePromptFile(filePath);
        assertValidResult(result);
        assert.strictEqual(
          (result.steps[0] as PromptStep).prompt,
          "./{{promptName}}.prompt.md"
        );
      } finally {
        await fs.rm(tempDir, { recursive: true, force: true });
      }
    });
  });

  test("loads condition references and warns only in the workflow where they fail to resolve", async () => {
    const parsed = await parser.validateAndNormalize(
      {
        schemaVersion: 2,
        conditions: { committed: { usedAs: "endCondition", script: "true" } },
        endCondition: { use: "committed" },
        steps: [
          { prompt: "wrong site", preCondition: { use: "committed" } },
          {
            type: "workflow",
            workflow: {
              steps: [
                {
                  prompt: "no parent fallback",
                  endCondition: { use: "committed" },
                },
              ],
            },
          },
        ],
      },
      "references.ctrlyoke.yaml"
    );
    assert.deepStrictEqual(parsed.endCondition, { use: "committed" });
    const warnings = parsed.warnings.filter(
      ({ code }) =>
        code === WORKFLOW_VALIDATION_WARNING_CODES.CONDITION_PRESET_UNRESOLVED
    );
    assert.deepStrictEqual(
      warnings.map(({ propertyPointer }) => propertyPointer),
      ["/steps/0/preCondition", "/steps/1/workflow/steps/0/endCondition"]
    );
    assert.match(warnings[0].message, /used as an end condition/);
    assert.match(warnings[1].message, /unknown condition preset 'committed'/);
  });

  test("warns when a ctrlyoke: script names no built-in check", async () => {
    const parsed = await parser.validateAndNormalize(
      {
        schemaVersion: 2,
        conditions: {
          ghost: { usedAs: "endCondition", script: "ctrlyoke:ghost" },
          plain: { usedAs: "endCondition", script: "npm test" },
        },
        steps: [
          {
            prompt: "gated",
            preCondition: { script: "ctrlyoke:also-missing" },
            endCondition: { script: "ctrlyoke:nope" },
          },
          { type: "script", script: "ctrlyoke:step-missing" },
          { type: "script", script: "echo ctrlyoke:not-a-reference" },
        ],
      },
      "unknown-checker.ctrlyoke.yaml"
    );
    const warnings = parsed.warnings.filter(
      ({ code }) =>
        code === WORKFLOW_VALIDATION_WARNING_CODES.UNKNOWN_BUILT_IN_CHECK
    );
    assert.deepStrictEqual(
      warnings.map(({ propertyPointer }) => propertyPointer).sort(),
      [
        "/conditions/ghost/script",
        "/steps/0/endCondition/script",
        "/steps/0/preCondition/script",
        "/steps/1/script",
      ]
    );
    assert.match(warnings[0].message, /unknown built-in check 'ctrlyoke:/);
  });

  test("keeps worktree preset references and warns by their scope: own catalog at the root, the parent's for an inline child", async () => {
    const parsed = await parser.validateAndNormalize(
      {
        schemaVersion: 2,
        worktreePresets: { lane: { mode: "managed", merge: true } },
        worktree: { use: "lane" },
        steps: [
          {
            // Resolves against the root's catalog: no warning.
            type: "workflow",
            workflow: {
              worktree: { use: "lane" },
              steps: [{ prompt: "a" }, { prompt: "b" }],
            },
          },
          {
            // Its own catalog does not count for its own root.
            type: "workflow",
            workflow: {
              worktree: { use: "own" },
              worktreePresets: { own: { mode: "managed" } },
              steps: [
                {
                  // A grandchild resolves against this definition's catalog.
                  type: "workflow",
                  workflow: {
                    worktree: { use: "own" },
                    steps: [{ prompt: "c" }],
                  },
                },
                { prompt: "d" },
              ],
            },
          },
        ],
      },
      "worktree-references.ctrlyoke.yaml"
    );
    assert.deepStrictEqual(parsed.worktree, { use: "lane" });
    const warnings = parsed.warnings.filter(
      ({ code }) =>
        code === WORKFLOW_VALIDATION_WARNING_CODES.WORKTREE_PRESET_UNRESOLVED
    );
    assert.deepStrictEqual(
      warnings.map(({ propertyPointer, message }) => [
        propertyPointer,
        message,
      ]),
      [
        [
          "/steps/1/workflow/worktree",
          "Preset 'own' isn't defined in this workflow.",
        ],
      ]
    );
  });

  test("rejects worktree preset references in root workflow and script step files", async () => {
    for (const document of [
      { type: "script", script: "npm test", worktree: { use: "lane" } },
      {
        type: "workflow",
        workflow: "child.ctrlyoke.yaml",
        worktree: { use: "lane" },
      },
    ]) {
      await assert.rejects(
        () => parser.validateAndNormalize(document, "root-step.ctrlyoke.yaml"),
        /Validation failed/
      );
    }
  });

  test("warns about a root worktree reference its own catalog lacks", async () => {
    const parsed = await parser.validateAndNormalize(
      {
        schemaVersion: 2,
        worktree: { use: "missing" },
        steps: [{ prompt: "go" }],
      },
      "dangling-worktree.ctrlyoke.yaml"
    );
    assert.deepStrictEqual(parsed.worktree, { use: "missing" });
    assert.deepStrictEqual(
      parsed.warnings
        .filter(
          ({ code }) =>
            code ===
            WORKFLOW_VALIDATION_WARNING_CODES.WORKTREE_PRESET_UNRESOLVED
        )
        .map(({ propertyPointer, message }) => [propertyPointer, message]),
      [["/worktree", "Preset 'missing' isn't defined in this workflow."]]
    );
  });

  test("loads script step references and warns where they fail to resolve", async () => {
    const parsed = await parser.validateAndNormalize(
      {
        schemaVersion: 2,
        conditions: {
          typecheck: {
            usedAs: "any",
            script: "npm run typecheck",
            onFail: "stopWorkflow",
          },
          gate: { usedAs: "endCondition", script: "true" },
        },
        steps: [
          { type: "script", use: "typecheck", name: "Type check" },
          { type: "script", use: "gate" },
          {
            parallel: [{ prompt: "work" }, { type: "script", use: "missing" }],
          },
          {
            type: "workflow",
            workflow: {
              steps: [{ type: "script", use: "typecheck" }],
            },
          },
        ],
      },
      "script-references.ctrlyoke.yaml"
    );
    assert.deepStrictEqual(parsed.steps?.[0], {
      type: "script",
      use: "typecheck",
      name: "Type check",
    });
    const warnings = parsed.warnings.filter(
      ({ code }) =>
        code === WORKFLOW_VALIDATION_WARNING_CODES.CONDITION_PRESET_UNRESOLVED
    );
    assert.deepStrictEqual(
      warnings.map(({ propertyPointer }) => propertyPointer),
      [
        "/steps/1/use",
        "/steps/2/parallel/1/use",
        "/steps/3/workflow/steps/0/use",
      ]
    );
    assert.match(warnings[0].message, /used as an end condition/);
    assert.match(warnings[1].message, /unknown condition preset 'missing'/);
    assert.match(warnings[2].message, /unknown condition preset 'typecheck'/);
  });

  suite("validateWorkflowSteps", () => {
    test("should validate valid prompt items", () => {
      const items = [{ prompt: "First prompt" }, { prompt: "Second prompt" }];
      const result = parser.validateWorkflowSteps(items);
      assert.strictEqual(result.valid, true);
      assert.strictEqual(result.errors.length, 0);
    });

    test("warns without invalidating when a comparison has no value to apply", () => {
      const result = parser.validateWorkflowSteps(
        [
          {
            prompt: "Test",
            endCondition: { script: "check.js", compareSource: "stdout" },
          },
          { type: "script", script: "npm test", operator: "contains" },
          { prompt: "Fine", endCondition: { script: "check.js" } },
        ] as WorkflowStep[],
        {
          finalStep: {
            prompt: "Wrap up",
            preCondition: { script: "gate.js", operator: "gte" },
          } as WorkflowStep,
        }
      );

      assert.strictEqual(result.valid, true, "a warning never blocks the load");
      assert.strictEqual(result.errors.length, 0);
      assert.deepStrictEqual(
        result.warnings.map((warning) => warning.propertyPointer),
        [
          "/steps/0/endCondition/expected",
          "/steps/1/expected",
          "/finalStep/preCondition/expected",
        ],
        "the third step's bare endCondition is the documented default, not a warning"
      );
      assert.ok(
        result.warnings.every(
          (warning) =>
            warning.code ===
            WORKFLOW_VALIDATION_WARNING_CODES.SCRIPT_COMPARISON_INCOMPLETE
        )
      );
      assert.match(result.warnings[0].message, /^Step 1: /u);
      assert.match(result.warnings[2].message, /^Final step: /u);
    });

    test("should reject empty prompts array", () => {
      const result = parser.validateWorkflowSteps([]);
      assert.strictEqual(result.valid, false);
      assert.ok(result.errors.some((e) => e.includes("No steps found")));
    });

    test("should accept an empty steps array when a finalStep is present", () => {
      const result = parser.validateWorkflowSteps([], {
        finalStep: { prompt: "Orchestrate the work" },
      });
      assert.strictEqual(result.valid, true);
      assert.strictEqual(result.errors.length, 0);
    });

    test("should still validate queued steps alongside a finalStep", () => {
      const result = parser.validateWorkflowSteps([{ prompt: "  " }], {
        finalStep: { prompt: "Orchestrate the work" },
      });
      assert.strictEqual(result.valid, false);
      assert.ok(result.errors.some((e) => e.includes("Empty prompt")));
    });

    test("should reject prompts with empty text", () => {
      const items = [{ prompt: "" }, { prompt: "Valid" }];
      const result = parser.validateWorkflowSteps(items);
      assert.strictEqual(result.valid, false);
      assert.ok(result.errors.some((e) => e.includes("Empty prompt")));
    });

    test("should reject prompts with only whitespace", () => {
      const items = [{ prompt: "   " }];
      const result = parser.validateWorkflowSteps(items);
      assert.strictEqual(result.valid, false);
    });

    test("should validate endCondition when present", () => {
      const items = [
        {
          prompt: "Test",
          endCondition: {
            script: "test.py",
            expected: "true",
          },
        },
      ];
      const result = parser.validateWorkflowSteps(items);
      assert.strictEqual(result.valid, true);
    });

    test("should reject endCondition missing script", () => {
      const items = [
        {
          prompt: "Test",
          endCondition: {
            expected: "true",
          } as any,
        },
      ];
      const result = parser.validateWorkflowSteps(items);
      assert.strictEqual(result.valid, false);
      assert.ok(result.errors.some((e) => e.includes("script")));
    });

    test("should accept an endCondition with no comparison value", () => {
      // No `expected` means "pass when the script exits 0".
      const items = [
        {
          prompt: "Test",
          endCondition: {
            script: "test.py",
          } as any,
        },
      ];
      const result = parser.validateWorkflowSteps(items);
      assert.strictEqual(result.valid, true);
    });

    test("should reject the renamed `returns` key", () => {
      const items = [
        {
          prompt: "Test",
          endCondition: {
            script: "test.py",
            returns: "true",
          } as any,
        },
      ];
      const result = parser.validateWorkflowSteps(items);
      assert.strictEqual(result.valid, false);
      assert.ok(result.errors.some((e) => e.includes("expected")));
    });
  });

  suite("Error Handling", () => {
    test("should handle file read errors gracefully", async () => {
      const nonexistentPath = path.join(
        fixturesPath,
        "does-not-exist.prompt.json"
      );
      const result = await parser.parsePromptFile(nonexistentPath);
      assert.strictEqual(result, null);
    });

    test("should handle directory instead of file", async () => {
      const result = await parser.parsePromptFile(fixturesPath);
      assert.strictEqual(result, null);
    });
  });

  suite("isPromptFile Detection", () => {
    // Test the isPromptFile method indirectly through expected behavior
    test("should accept .ctrlyoke.json files", async () => {
      const filePath = path.join(fixturesPath, "single.ctrlyoke.json");
      const result = await parser.parsePromptFile(filePath);
      assert.ok(result, "Should parse .ctrlyoke.json files");
    });

    test("should accept .ctrlyoke.yaml files", async () => {
      const filePath = path.join(fixturesPath, "single.ctrlyoke.yaml");
      const result = await parser.parsePromptFile(filePath);
      assert.ok(result, "Should parse .ctrlyoke.yaml files");
    });

    test("should accept .prompt.md files", async () => {
      const filePath = path.join(fixturesPath, "simple.prompt.md");
      const result = await parser.parsePromptFile(filePath);
      assert.ok(result, "Should parse .prompt.md files");
    });
  });
});
