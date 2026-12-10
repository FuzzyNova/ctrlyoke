import {
  BUILT_IN_STEP_PRESETS,
  getBuiltInStepPresetNames,
} from "../../types/BuiltInStepPresets";
import {
  BUILT_IN_CONDITION_PRESETS,
  getBuiltInConditionPresetNames,
} from "../../types/BuiltInConditionPresets";
import * as assert from "assert";
import * as fs from "fs";
import * as path from "path";
import Ajv from "ajv/dist/2020";
import addFormats from "ajv-formats";
import * as yaml from "js-yaml";
import { PromptFileParser } from "../../core/PromptFileParser";
import { buildAuthoredWorkflow } from "../../core/WorkflowStepSanitizer";
import { formatRunRef } from "../../utils/WorkflowPaths";
import {
  CTRLYOKE_FILE_KINDS,
  EXECUTION_STATES,
  HARNESS_IDS,
  PERMISSION_MODES,
  STATUS_LINE_HARNESS_IDS,
  WORKTREE_MODES,
  PROMPT_TERMINAL_STATUS,
} from "../../types/DashboardConstants";
import { VARIABLE_NAME_PATTERN_SOURCE } from "../../utils/KeyValueKeyKinds";
import { CTRLYOKE_SETTINGS_DEFAULTS } from "../../types/CtrlYokeSettings";

suite("Workflow template schema", () => {
  const schemaPath = path.resolve(
    __dirname,
    "../../../schemas/workflow-schema.json"
  );
  const schema = JSON.parse(fs.readFileSync(schemaPath, "utf-8"));
  const workflowAjv = new Ajv({ allErrors: true, allowUnionTypes: true });
  addFormats(workflowAjv);
  const validate = workflowAjv.compile(schema);

  test("preserves step presets and template metadata through load and save", async () => {
    const source = {
      _templateMeta: { stepPresets: ["fix-tests"] },
      stepPresets: { fix: { step: { prompt: "fix it" } } },
      steps: [{ prompt: "hello" }],
    };
    const loaded = await new PromptFileParser().validateAndNormalize(
      source,
      "/tmp/preset.ctrlyoke.json"
    );
    const saved = buildAuthoredWorkflow(loaded);
    assert.deepStrictEqual(saved._templateMeta, source._templateMeta);
    assert.deepStrictEqual(saved.stepPresets, source.stepPresets);
  });

  test("preserves preset visibility through load and save", async () => {
    const source = {
      conditions: {
        gate: { usedAs: "endCondition", script: "true", mcp: false },
      },
      worktreePresets: { lane: { mode: "managed", mcp: false } },
      steps: [{ prompt: "hello", endCondition: { use: "gate" } }],
    };
    const loaded = await new PromptFileParser().validateAndNormalize(
      source,
      "/tmp/preset.ctrlyoke.json"
    );
    const saved = buildAuthoredWorkflow(loaded);
    assert.deepStrictEqual(saved.conditions, source.conditions);
    assert.deepStrictEqual(saved.worktreePresets, source.worktreePresets);
  });

  test("validates step presets at workflow roots, inline roots and in settings", () => {
    const preset = {
      params: { branch: { type: "text", default: "main" } },
      step: { prompt: "Merge {branch}" },
    };
    const root = (stepPresets: unknown) => ({
      steps: [{ prompt: "hello" }],
      stepPresets,
    });
    assert.strictEqual(
      validate(root({ merge: preset })),
      true,
      JSON.stringify(validate.errors)
    );
    assert.strictEqual(
      validate({
        steps: [
          {
            type: "workflow",
            workflow: {
              steps: [{ prompt: "hello" }],
              stepPresets: { merge: preset },
            },
          },
        ],
      }),
      true,
      JSON.stringify(validate.errors)
    );
    for (const invalid of [
      { "bad name": preset },
      { merge: { ...preset, params: { branch: { type: "model" } } } },
      { merge: { description: "missing step" } },
    ]) {
      assert.strictEqual(validate(root(invalid)), false);
    }
    const presetValidator = workflowAjv.compile({
      $ref: `${schema.$id}#/$defs/stepPreset`,
    });
    for (const builtIn of Object.values(BUILT_IN_STEP_PRESETS))
      assert.strictEqual(
        presetValidator(builtIn),
        true,
        JSON.stringify(presetValidator.errors)
      );
    const settingsSchema = JSON.parse(
      fs.readFileSync(
        path.resolve(__dirname, "../../../schemas/settings-schema.json"),
        "utf8"
      )
    );
    const settingsAjv = new Ajv({ allErrors: true });
    addFormats(settingsAjv);
    settingsAjv.addSchema(schema, schema.$id);
    const settings = settingsAjv.compile(settingsSchema);
    assert.strictEqual(
      settings({ stepPresets: { merge: preset } }),
      true,
      JSON.stringify(settings.errors)
    );
    // Built-in names are not reserved: a library entry of that name replaces
    // the built-in, so adding a built-in never needs a settings schema bump.
    for (const name of getBuiltInStepPresetNames()) {
      assert.strictEqual(
        settings({ stepPresets: { [name]: preset } }),
        true,
        JSON.stringify(settings.errors)
      );
    }
    assert.strictEqual(
      settings({ stepPresets: { merge: { description: "missing step" } } }),
      false
    );
  });

  test("retains released root behavior across authored arms", () => {
    for (const [document, expected] of [
      [{ prompt: "hello", harness: "{h}" }, false],
      [{ _templateMeta: {}, prompt: "hello", harness: "{h}" }, true],
      [
        {
          type: "script",
          script: "echo ok",
          ignoreCase: true,
          errorBehavior: { onError: "continue" },
        },
        true,
      ],
      [{ type: "script", script: "echo ok", conditions: {} }, false],
      [
        { type: "workflow", workflow: "child.yaml", worktreePresets: {} },
        false,
      ],
      [{ steps: [], finalStep: { prompt: "finish" } }, true],
    ] as const) {
      assert.strictEqual(
        validate(document),
        expected,
        JSON.stringify(validate.errors)
      );
    }
  });

  test("script step references allow only step fields beside use", () => {
    const conditions = {
      typecheck: { usedAs: "any", script: "true", onFail: "stopWorkflow" },
    };
    const withStep = (step: Record<string, unknown>) => ({
      conditions,
      steps: [{ prompt: "work" }, step],
      finalStep: step,
    });
    const reference = { type: "script", use: "typecheck" };

    for (const step of [
      reference,
      { ...reference, params: { TARGET: "src" } },
      {
        ...reference,
        name: "Type check",
        enabled: false,
        color: "#336699",
        executionMode: "headless",
        errorBehavior: { onError: "continue" },
        secrets: ["TOKEN"],
        mcpLiteralEnvKeys: ["TARGET"],
      },
    ]) {
      assert.strictEqual(
        validate(withStep(step)),
        true,
        JSON.stringify(validate.errors)
      );
    }
    assert.strictEqual(
      validate({
        conditions,
        steps: [{ parallel: [{ prompt: "a" }, reference] }],
      }),
      true,
      JSON.stringify(validate.errors)
    );

    for (const extra of [
      { script: "echo hi" },
      { env: { A: "b" } },
      { compareSource: "stdout" },
      { returns: "x" },
      { operator: "eq" },
      { expected: "0" },
      { ignoreCase: true },
      { timeoutSec: 5 },
      { shell: "bash" },
      { onPass: "continue" },
      { onFail: "continue" },
    ]) {
      assert.strictEqual(
        validate(withStep({ ...reference, ...extra })),
        false,
        JSON.stringify(extra)
      );
    }
    // `params` means nothing without `use`.
    assert.strictEqual(
      validate(
        withStep({ type: "script", script: "true", params: { A: "b" } })
      ),
      false
    );
    assert.strictEqual(validate(withStep({ type: "script" })), false);
  });

  test("a root script step file and an authored script step cannot use a reference", () => {
    assert.strictEqual(
      validate({ type: "script", use: "typecheck" }),
      false,
      "root script step file"
    );
    assert.strictEqual(
      validate({ type: "script", script: "true", use: "typecheck" }),
      false
    );
  });

  test("reports inline harness placeholders only outside templates", () => {
    const parser = new PromptFileParser();
    const workflow = {
      harness: "{h}",
      steps: [
        { prompt: "x", harness: "{h}" },
        { parallel: [{ prompt: "a", harness: "{h}" }, { prompt: "b" }] },
      ],
      finalStep: { prompt: "end", harness: "{h}" },
    };
    const doc = { steps: [{ type: "workflow", workflow }] };
    const check = (value: object) =>
      parser
        .validateWorkflowText(
          JSON.stringify(value),
          CTRLYOKE_FILE_KINDS.WORKFLOW_JSON
        )
        .issues.filter((i) =>
          i.message.includes("Inline harness template placeholders")
        );
    assert.strictEqual(check(doc).length, 4);
    assert.strictEqual(check({ ...doc, _templateMeta: {} }).length, 0);
  });

  test("preserves outer template context for semantic step validation", async () => {
    const parser = new PromptFileParser();
    const doc = {
      _templateMeta: {},
      steps: [
        { type: "workflow", workflow: { prompt: "child", harness: "{h}" } },
      ],
    };
    const parsed = await parser.validateAndNormalize(
      doc,
      "/tmp/template.ctrlyoke.json"
    );
    assert.strictEqual(parsed.outerTemplate, true);
    assert.strictEqual(
      parser.validateWorkflowSteps(parsed.steps ?? [], {
        outerTemplate: parsed.outerTemplate,
      }).valid,
      true
    );
    assert.strictEqual(
      parser.validateWorkflowSteps(parsed.steps ?? []).valid,
      false
    );
  });

  test("accepts the bundled Template Starter", () => {
    const templatePath = path.resolve(
      __dirname,
      "../../../src/templates/workflows/template-starter.ctrlyoke.yaml"
    );
    const template = yaml.load(fs.readFileSync(templatePath, "utf-8"));
    assert.strictEqual(
      (template as { schemaVersion?: number }).schemaVersion,
      2
    );

    assert.strictEqual(
      validate(template),
      true,
      JSON.stringify(validate.errors)
    );
  });

  test("accepts workflow steps in steps, finalStep, and the single-step root", () => {
    for (const document of [
      { steps: [{ type: "workflow", workflow: "child.ctrlyoke.yaml" }] },
      {
        steps: [{ prompt: "parent" }],
        finalStep: { type: "workflow", workflow: "child.ctrlyoke.yaml" },
      },
      {
        type: "workflow",
        workflow: "child.ctrlyoke.yaml",
        worktree: true,
      },
      { type: "workflow", workflow: { prompt: "root inline" } },
    ]) {
      assert.strictEqual(
        validate(document),
        true,
        JSON.stringify(validate.errors)
      );
    }
  });

  test("accepts inline prompt and script definitions with optional worktree", () => {
    for (const workflow of [
      { prompt: "implement this" },
      { prompt: "implement this", worktree: true },
      { type: "script", script: "npm test" },
      { type: "script", script: "npm test", worktree: { mode: "managed" } },
    ]) {
      assert.strictEqual(
        validate({ steps: [{ type: "workflow", workflow }] }),
        true,
        JSON.stringify(validate.errors)
      );
    }
  });

  test("accepts recursive authored inline workflows and preserves file roots", () => {
    const lane = (workflow: object) => ({ type: "workflow", workflow });
    const nested = lane({
      steps: [lane({ steps: [lane({ prompt: "deep" })] })],
    });
    for (const document of [
      { prompt: "root", harness: "codex-cli" },
      { type: "script", script: "echo root" },
      { steps: [{ prompt: "root" }] },
      {
        steps: [],
        finalStep: { prompt: "finish" },
        _runtime: { currentIndex: 0, executionState: EXECUTION_STATES.RUNNING },
      },
      { _templateMeta: {}, prompt: "template", harness: "{harness}" },
      {
        steps: [lane({ prompt: "lane", harness: "codex-cli", worktree: true })],
      },
      {
        steps: [
          lane({
            type: "script",
            script: "echo x",
            ignoreCase: true,
            errorBehavior: { onError: "stopWorkflow" },
          }),
        ],
      },
      {
        steps: [
          lane({
            steps: [{ parallel: [{ prompt: "a" }, { prompt: "b" }] }],
            finalStep: { prompt: "finish" },
            conditions: {},
            worktreePresets: {},
          }),
        ],
      },
      { steps: [lane({ steps: [], finalStep: { prompt: "finish" } })] },
      { steps: [nested] },
      {
        type: "workflow",
        workflow: { type: "workflow", workflow: { prompt: "deep" } },
      },
    ]) {
      assert.strictEqual(
        validate(document),
        true,
        JSON.stringify(validate.errors)
      );
    }
  });

  test("rejects file metadata and run bookkeeping inside inline definitions", () => {
    for (const key of [
      "$schema",
      "schemaVersion",
      "_templateMeta",
      "trustedExternalRoots",
      "parallelGroups",
      "_runtime",
      "startedAt",
      "definitionRevision",
    ]) {
      const workflow = { steps: [], [key]: key === "schemaVersion" ? 1 : {} };
      assert.strictEqual(
        validate({ steps: [{ type: "workflow", workflow }] }),
        false,
        key
      );
    }
  });

  test("inline shorthand arms accept preset maps; script and workflow file roots reject them", () => {
    const maps = { conditions: {}, worktreePresets: {}, stepPresets: {} };
    for (const step of [
      { prompt: "x" },
      { type: "script", use: "check" },
      { type: "workflow", workflow: "child.yaml" },
    ]) {
      assert.strictEqual(
        validate({
          steps: [{ type: "workflow", workflow: { ...step, ...maps } }],
        }),
        true
      );
      for (const [name, value] of Object.entries(maps)) {
        assert.strictEqual(
          validate({ ...step, [name]: value }),
          !("type" in step),
          `${JSON.stringify(step)} ${name}`
        );
      }
    }
  });

  test("rejects incompatible and unknown inline definition shapes", () => {
    for (const workflow of [
      { prompt: "x", steps: [{ prompt: "nested" }] },
      { prompt: "x", finalStep: { prompt: "nested" } },
      { prompt: "x", parallel: [] },
      { prompt: "x", trustedExternalRoots: [] },
      { prompt: "x", _runtime: { sessionId: "parent-session" } },
      { prompt: "x", additionalWorkflowKey: true },
    ]) {
      assert.strictEqual(
        validate({ steps: [{ type: "workflow", workflow }] }),
        false,
        JSON.stringify(workflow)
      );
    }
  });

  test("accepts queue lifecycle fields on every step kind's runtime", () => {
    // `failureKind` and `rewoundFailure` live on StepLifecycleRuntime, which
    // PromptQueue writes for prompt, script and workflow steps alike.
    const lifecycle = {
      stepId: "s1",
      terminalStatus: "failed",
      failureKind: "unknown",
      rewoundFailure: true,
    };
    for (const step of [
      { prompt: "x", _runtime: lifecycle },
      { type: "script", script: "exit 1", _runtime: lifecycle },
      {
        type: "workflow",
        workflow: "child.ctrlyoke.yaml",
        _runtime: { ...lifecycle, childRun: { attempt: 1 } },
      },
    ]) {
      assert.strictEqual(
        validate({ steps: [step] }),
        true,
        JSON.stringify(validate.errors)
      );
    }
  });

  test("rejects invalid workflow step fields and runtime metadata", () => {
    for (const document of [
      { steps: [{ type: "workflow", workflow: "child", worktree: true }] },
      { steps: [{ type: "workflow", workflow: "child", unexpected: true }] },
      { steps: [{ type: "workflow", workflow: "" }] },
      {
        steps: [
          {
            type: "workflow",
            workflow: "child",
            _runtime: { unexpected: true },
          },
        ],
      },
    ]) {
      assert.strictEqual(validate(document), false, JSON.stringify(document));
    }
  });

  test("accepts managed and named worktree presets only at a steps or prompt root", async () => {
    const lane = { mode: "managed", merge: true, setup: "npm ci" };
    const docs = { mode: "named", branch: "agent/docs", setup: "npm ci" };
    for (const document of [
      { steps: [{ prompt: "x" }], worktreePresets: { lane, docs } },
      { steps: [{ prompt: "x" }], worktreePresets: { lane } },
      { prompt: "x", worktreePresets: { lane, scratch: { mode: "managed" } } },
      { steps: [{ prompt: "x" }], worktreePresets: {} },
    ]) {
      assert.strictEqual(
        validate(document),
        true,
        JSON.stringify(validate.errors)
      );
    }
    for (const worktreePresets of [
      { lane: true },
      { lane: "feature/x" },
      { lane: { mode: "managed", branch: "feature/x" } },
      { lane: { mode: "named" } },
      { lane: { use: "other" } },
      { lane: { merge: true } },
      { "bad name": { mode: "managed" } },
      { lane: { mode: "managed", setup: "{{laneSetup}}", extra: 1 } },
    ]) {
      assert.strictEqual(
        validate({ steps: [{ prompt: "x" }], worktreePresets }),
        false,
        JSON.stringify(worktreePresets)
      );
    }
    // R9: a root workflow or script step has no agent to use presets.
    for (const root of [
      { type: "script", script: "npm test" },
      { type: "workflow", workflow: "child.ctrlyoke.yaml" },
    ]) {
      assert.strictEqual(
        validate({ ...root, worktreePresets: { lane } }),
        false,
        JSON.stringify(root)
      );
    }

    const parsed = await new PromptFileParser().validateAndNormalize(
      { steps: [{ prompt: "x" }], worktreePresets: { lane } },
      process.cwd()
    );
    assert.deepStrictEqual(parsed.worktreePresets, { lane });
  });

  test("accepts preset references only where a worktree preset catalog can be declared", () => {
    const use = { use: "lane" };
    for (const document of [
      {
        steps: [{ prompt: "x" }],
        worktreePresets: { lane: { mode: "managed" } },
        worktree: use,
      },
      {
        prompt: "x",
        worktreePresets: { lane: { mode: "managed" } },
        worktree: use,
      },
      {
        steps: [{ type: "workflow", workflow: { prompt: "x", worktree: use } }],
      },
      {
        steps: [
          {
            type: "workflow",
            workflow: { steps: [{ prompt: "x" }], worktree: use },
          },
        ],
      },
      {
        steps: [
          {
            type: "workflow",
            workflow: { type: "script", script: "true", worktree: use },
          },
        ],
      },
    ]) {
      assert.strictEqual(
        validate(document),
        true,
        `${JSON.stringify(document)} ${JSON.stringify(validate.errors)}`
      );
    }
    for (const document of [
      { type: "script", script: "npm test", worktree: use },
      { type: "workflow", workflow: "child.ctrlyoke.yaml", worktree: use },
    ]) {
      assert.strictEqual(
        validate(document),
        false,
        `${JSON.stringify(document)} ${JSON.stringify(validate.errors)}`
      );
    }
    for (const worktree of [
      { use: "lane", base: "main" },
      { use: "lane", setup: "npm ci" },
      { use: "lane", mode: "managed" },
      { use: "" },
      { use: "bad name" },
      { use: 1 },
      {},
    ]) {
      assert.strictEqual(
        validate({ steps: [{ prompt: "x" }], worktree }),
        false,
        JSON.stringify(worktree)
      );
    }
    assert.ok(
      schema.$defs.worktreeConfig.oneOf.some(
        (variant: { $ref?: string }) =>
          variant.$ref === "#/$defs/worktreePresetReference"
      )
    );
    assert.ok(
      schema.$defs.worktreeConfigForm.oneOf.every(
        (variant: { $ref?: string }) =>
          variant.$ref !== "#/$defs/worktreePresetReference"
      )
    );
  });

  test("keeps every existing worktree form valid", () => {
    for (const worktree of [
      false,
      true,
      "feature/x",
      { mode: "managed" },
      { mode: "managed", merge: true, keep: true, base: "main", setup: "x" },
      { mode: "named", branch: "feature/x" },
      { mode: "named", branch: "x", directory: "d", base: "main", setup: "y" },
    ]) {
      assert.strictEqual(
        validate({ steps: [{ prompt: "x" }], worktree }),
        true,
        JSON.stringify(worktree)
      );
    }
  });

  test("validates and preserves the workflow usage guard", async () => {
    const usageGuard = { pauseAtPercentUsed: 90, resumeAtReset: false };
    const document = { steps: [{ prompt: "x" }], usageGuard };
    assert.strictEqual(
      validate(document),
      true,
      JSON.stringify(validate.errors)
    );
    const parsed = await new PromptFileParser().validateAndNormalize(
      document,
      process.cwd()
    );
    assert.deepStrictEqual(parsed.usageGuard, usageGuard);
    for (const invalid of [
      { pauseAtPercentUsed: 0 },
      { pauseAtPercentUsed: 90, extra: true },
    ]) {
      assert.strictEqual(validate({ ...document, usageGuard: invalid }), false);
    }
  });

  test("accepts and preserves usageGuard: null, which turns off the settings default", async () => {
    const document = { steps: [{ prompt: "x" }], usageGuard: null };
    assert.strictEqual(
      validate(document),
      true,
      JSON.stringify(validate.errors)
    );
    const parsed = await new PromptFileParser().validateAndNormalize(
      document,
      process.cwd()
    );
    assert.strictEqual(parsed.usageGuard, null);
  });

  test("validates and preserves usage guard fallback harnesses", async () => {
    const usageGuard = {
      pauseAtPercentUsed: 90,
      fallbackHarnesses: ["copilot-cli", "codex-cli"],
    };
    const document = { steps: [{ prompt: "x" }], usageGuard };
    assert.strictEqual(
      validate(document),
      true,
      JSON.stringify(validate.errors)
    );
    const parsed = await new PromptFileParser().validateAndNormalize(
      document,
      process.cwd()
    );
    assert.deepStrictEqual(parsed.usageGuard, usageGuard);
    for (const fallbackHarnesses of [
      [],
      ["copilot-cli", "copilot-cli"],
      ["not-a-harness"],
      "copilot-cli",
    ]) {
      assert.strictEqual(
        validate({
          ...document,
          usageGuard: { pauseAtPercentUsed: 90, fallbackHarnesses },
        }),
        false,
        JSON.stringify(fallbackHarnesses)
      );
    }
  });

  test("stamps every bundled workflow template with schemaVersion 2", () => {
    const workflowsDirectory = path.resolve(
      __dirname,
      "../../../src/templates/workflows"
    );
    const templateFiles = fs
      .readdirSync(workflowsDirectory)
      .filter((fileName) => fileName.endsWith(".ctrlyoke.yaml"));
    assert.ok(templateFiles.length > 0);
    for (const fileName of templateFiles) {
      const template = yaml.load(
        fs.readFileSync(path.join(workflowsDirectory, fileName), "utf8")
      ) as { schemaVersion?: number };
      const source = fs.readFileSync(
        path.join(workflowsDirectory, fileName),
        "utf8"
      );
      assert.strictEqual(template.schemaVersion, 2, fileName);
      // An in-file schema link would override the extension's bundled
      // yamlValidation association and fetch the remote schema instead.
      assert.ok(
        !source.includes("yaml-language-server"),
        `${fileName} should rely on the bundled schema association`
      );
    }
  });

  test("no oneOf has overlapping branches that accept varPlaceholder", () => {
    const seen = new Set<object>();
    const canReachVarPlaceholder = (node: unknown): boolean => {
      if (!node || typeof node !== "object") return false;
      if (seen.has(node)) return false;
      seen.add(node);
      const schemaNode = node as Record<string, unknown>;
      if (schemaNode.$ref === "#/$defs/varPlaceholder") return true;
      if (typeof schemaNode.$ref === "string") {
        const target = schemaNode.$ref
          .slice(2)
          .split("/")
          .reduce<unknown>(
            (current, key) =>
              (current as Record<string, unknown> | undefined)?.[key],
            schema
          );
        if (canReachVarPlaceholder(target)) return true;
      }
      return ["oneOf", "anyOf"].some((composition) =>
        ((schemaNode[composition] as unknown[] | undefined) ?? []).some(
          canReachVarPlaceholder
        )
      );
    };
    const findOverlaps = (node: unknown, pointer: string): string[] => {
      if (!node || typeof node !== "object") return [];
      const schemaNode = node as Record<string, unknown>;
      const overlaps: string[] = [];
      if (Array.isArray(schemaNode.oneOf)) {
        const acceptingBranches = schemaNode.oneOf.filter((branch) => {
          seen.clear();
          return canReachVarPlaceholder(branch);
        });
        if (acceptingBranches.length > 1) overlaps.push(pointer);
      }
      for (const [key, child] of Object.entries(schemaNode)) {
        if (child && typeof child === "object") {
          overlaps.push(...findOverlaps(child, `${pointer}/${key}`));
        }
      }
      return overlaps;
    };

    assert.deepStrictEqual(findOverlaps(schema, "#"), []);
  });

  test("requires the prompt field on prompt steps", () => {
    assert.strictEqual(
      validate({ steps: [{ prompt: "Test prompt" }] }),
      true,
      JSON.stringify(validate.errors)
    );
    assert.strictEqual(
      validate({ steps: [{ endCondition: { script: "test.py" } }] }),
      false
    );
  });

  test("preserves extracted step schema definitions and their strictness", () => {
    const validWorkflow = {
      steps: [
        {
          prompt: "Prompt",
          name: "Prompt name",
          enabled: true,
          color: "#123456",
        },
        {
          type: "script",
          script: "npm test",
          name: "Script name",
          enabled: "{{runScript}}",
          color: "#abcdef",
          onFail: "continue",
          _runtime: {
            stepId: "step-1",
            startedAt: 1,
            completedAt: 2,
            terminalStatus: "completed",
            elapsed: 1,
            failureMessage: "",
            terminalFailure: false,
          },
        },
      ],
      worktree: {
        mode: "managed",
        merge: false,
        keep: true,
        base: "main",
        setup: "npm ci",
      },
    };
    assert.strictEqual(
      validate(validWorkflow),
      true,
      JSON.stringify(validate.errors)
    );
    assert.strictEqual(
      validate({
        steps: [{ type: "script", script: "x", onFail: "{{action}}" }],
      }),
      true,
      JSON.stringify(validate.errors)
    );

    const invalids = [
      { steps: [{ prompt: "x", unknownDisplay: true }] },
      { steps: [{ type: "script", script: "x", unknownDisplay: true }] },
      { steps: [{ type: "script", script: "x", onFail: "unknown" }] },
      {
        worktree: { mode: "managed", unknown: true },
        steps: [{ prompt: "x" }],
      },
      { steps: [{ prompt: "x", _runtime: { stepId: "x", unknown: true } }] },
    ];
    for (const invalid of invalids) {
      assert.strictEqual(validate(invalid), false, JSON.stringify(invalid));
    }

    // worktreePresets (D14) reuse this def, so it must be the managed object
    // arm of the non-reference worktree form, not the named-branch shorthand.
    const managed = schema.$defs.managedWorktreeConfig;
    assert.strictEqual(managed.type, "object");
    assert.strictEqual(managed.properties.mode.const, "managed");
    assert.ok(
      schema.$defs.worktreeConfigForm.oneOf.some(
        (variant: { $ref?: string }) =>
          variant.$ref === "#/$defs/managedWorktreeConfig"
      )
    );
    assert.strictEqual(
      validate({ worktree: "feature/x", steps: [{ prompt: "x" }] }),
      true,
      JSON.stringify(validate.errors)
    );
  });

  test("accepts schemaVersion and $schema on every closed workflow root and settings root", () => {
    const roots = [
      {
        $schema: "https://ctrlyoke.dev/schema/v1/workflow.json",
        schemaVersion: 1,
        steps: [{ prompt: "multi-step root" }],
      },
      {
        $schema: "https://ctrlyoke.dev/schema/v1/workflow.json",
        schemaVersion: 1,
        prompt: "single prompt root",
      },
      {
        $schema: "https://ctrlyoke.dev/schema/v1/workflow.json",
        schemaVersion: 1,
        type: "script",
        script: "echo root script",
      },
    ];
    for (const root of roots) {
      assert.strictEqual(validate(root), true, JSON.stringify(validate.errors));
    }

    const settingsSchema = JSON.parse(
      fs.readFileSync(
        path.resolve(__dirname, "../../../schemas/settings-schema.json"),
        "utf8"
      )
    );
    const settingsAjv = new Ajv({ allErrors: true });
    addFormats(settingsAjv);
    settingsAjv.addSchema(schema, schema.$id);
    const validateSettings = settingsAjv.compile(settingsSchema);
    assert.strictEqual(
      validateSettings({
        $schema: "https://ctrlyoke.dev/schema/v3/settings.json",
        schemaVersion: 3,
      }),
      true,
      JSON.stringify(validateSettings.errors)
    );
    const preset = {
      usedAs: "any",
      script: "npm test",
      onFail: "stopWorkflow",
    };
    assert.strictEqual(
      validateSettings({
        conditionPresets: { test: preset },
        defaults: { conditions: ["test", "committed"] },
      }),
      true,
      JSON.stringify(validateSettings.errors)
    );
    // Built-in names aren't reserved: a library entry replaces the built-in.
    for (const name of ["isolated", "merge-back"]) {
      assert.strictEqual(
        validateSettings({ worktreePresets: { [name]: { mode: "managed" } } }),
        true,
        JSON.stringify(validateSettings.errors)
      );
    }
    assert.strictEqual(
      validateSettings({
        worktreePresets: { lane: { mode: "named", branch: "agent/lane" } },
        defaults: { worktreePresets: ["lane"] },
      }),
      true,
      JSON.stringify(validateSettings.errors)
    );
    assert.strictEqual(
      validateSettings({ conditionPresets: { committed: preset } }),
      true,
      JSON.stringify(validateSettings.errors)
    );
    assert.strictEqual(
      validateSettings({ conditionPresets: { test: { script: "npm test" } } }),
      false
    );
    assert.strictEqual(
      validateSettings({ defaults: { conditions: ["test", "test"] } }),
      false
    );
    // Settings v3: a default condition may name a preset, with the same
    // override fields as an authored reference.
    for (const key of ["endCondition", "preCondition"] as const) {
      assert.strictEqual(
        validateSettings({ defaults: { [key]: { use: "committed" } } }),
        true,
        JSON.stringify(validateSettings.errors)
      );
      assert.strictEqual(
        validateSettings({ defaults: { [key]: { use: "1bad" } } }),
        false,
        `${key}: a reference names a valid preset`
      );
      assert.strictEqual(
        validateSettings({
          defaults: { [key]: { use: "committed", script: "x" } },
        }),
        false,
        `${key}: a reference has no check fields`
      );
    }
    assert.strictEqual(
      validateSettings({
        defaults: {
          endCondition: {
            use: "committed",
            maxRetries: 1,
            retryPrompt: "Fix it",
            params: { A: "b" },
          },
        },
      }),
      true,
      JSON.stringify(validateSettings.errors)
    );
    // No preset library reserves built-in names (see settingsPresetLibrary).
    for (const library of [
      "conditionPresets",
      "worktreePresets",
      "stepPresets",
    ] as const) {
      assert.strictEqual(
        settingsSchema.properties[library].propertyNames.not,
        undefined,
        `${library} must not reserve built-in names`
      );
    }
    for (const name of getBuiltInConditionPresetNames()) {
      assert.strictEqual(
        validateSettings({
          conditionPresets: {
            // An edited copy: a pre-condition preset may not carry maxRetries.
            [name]: { ...BUILT_IN_CONDITION_PRESETS[name], timeoutSec: 30 },
          },
        }),
        true,
        JSON.stringify(validateSettings.errors)
      );
    }
    assert.strictEqual(
      validateSettings({ defaults: { harness: "not-a-harness" } }),
      false,
      "the settings schema should resolve workflow.json by its $id"
    );
    assert.strictEqual(
      validate({ schemaVersion: 0, steps: [{ prompt: "x" }] }),
      false
    );
  });

  test("refuses newer workflow versions before schema validation for YAML, JSON, and Markdown", async () => {
    const tempDir = fs.mkdtempSync(path.join(__dirname, "schema-refusal-"));
    try {
      const cases = [
        [
          "deploy.ctrlyoke.yaml",
          "schemaVersion: 3\nunknownFutureField: true\n",
        ],
        [
          "deploy.ctrlyoke.json",
          JSON.stringify({ schemaVersion: 3, future: true }),
        ],
        [
          "deploy.prompt.md",
          "---\nschemaVersion: 3\nfuture: true\n---\nDo the work",
        ],
      ] as const;
      for (const [fileName, content] of cases) {
        const filePath = path.join(tempDir, fileName);
        fs.writeFileSync(filePath, content, "utf8");
        const parser = new PromptFileParser();
        assert.strictEqual(await parser.parsePromptFile(filePath), null);
        assert.match(
          parser.lastNewerSchemaError?.message ?? "",
          new RegExp(
            `${fileName.replaceAll(".", "\\.")} \\([^)]+\\) uses workflow format 3`
          )
        );
        assert.match(
          parser.lastNewerSchemaError?.message ?? "",
          /supports format 2/u
        );
        assert.match(
          parser.lastNewerSchemaError?.message ?? "",
          /this version \([^)]+\)/u
        );
        assert.match(
          parser.lastNewerSchemaError?.message ?? "",
          /Update ctrlyoke to open it\./u
        );
      }
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test("uses the shared variable-name pattern and rejects case collisions", async () => {
    assert.strictEqual(
      schema.$defs.varsConfig.propertyNames.pattern,
      `^${VARIABLE_NAME_PATTERN_SOURCE}$`
    );
    assert.strictEqual(
      validate({ vars: { valid_name2: "ok" }, steps: [{ prompt: "hi" }] }),
      true,
      JSON.stringify(validate.errors)
    );
    assert.strictEqual(
      validate({ vars: { "bad-name": "no" }, steps: [{ prompt: "hi" }] }),
      false
    );

    await assert.rejects(
      new PromptFileParser().validateAndNormalize(
        { vars: { foo: "one", FOO: "two" }, steps: [{ prompt: "hi" }] },
        process.cwd()
      ),
      /vars: Variable names must not differ only by case/
    );
  });

  test("accepts visibility flags on every preset kind", () => {
    for (const usedAs of ["endCondition", "preCondition", "any"]) {
      for (const mode of [WORKTREE_MODES.MANAGED, WORKTREE_MODES.NAMED]) {
        assert.strictEqual(
          validate({
            steps: [{ prompt: "x" }],
            conditions: {
              gate: { usedAs, script: "true", onFail: "continue", mcp: false },
            },
            worktreePresets: {
              lane: {
                mode,
                ...(mode === WORKTREE_MODES.NAMED ? { branch: "lane" } : {}),
                mcp: false,
              },
            },
          }),
          true,
          JSON.stringify(validate.errors)
        );
      }
    }
  });

  test("enforces condition preset use restrictions", () => {
    const check = (preset: object) =>
      validate({
        steps: [{ prompt: "x" }],
        conditions: { gate: { script: "true", ...preset } },
      });
    for (const field of ["onPass", "onFail"]) {
      for (const [usedAs, action] of [
        ["endCondition", "skipPrompt"],
        ["preCondition", "retry"],
        ["any", "retry"],
        ["any", "skipPrompt"],
      ]) {
        assert.strictEqual(
          check({ usedAs, onFail: "stopWorkflow", [field]: action }),
          false,
          `${usedAs} ${field} ${action}`
        );
      }
    }
    for (const usedAs of ["preCondition", "any"]) {
      for (const field of [
        "maxRetries",
        "retryPrompt",
        "passRetryPrompt",
        "resumeSessionOnRetry",
      ]) {
        assert.strictEqual(
          check({
            usedAs,
            onFail: "stopWorkflow",
            [field]:
              field === "maxRetries"
                ? 1
                : field === "resumeSessionOnRetry"
                  ? true
                  : "x",
          }),
          false,
          `${usedAs} ${field}`
        );
      }
    }
    assert.strictEqual(check({ usedAs: "any" }), false);
    assert.strictEqual(check({ usedAs: "any", onFail: "stopWorkflow" }), true);
  });

  test("validates named condition presets and confines params to presets", async () => {
    const preset = {
      usedAs: "preCondition",
      script: 'test -f "$BUG_FILE"',
      params: ["BUG_FILE"],
      env: { CI: "1" },
      onFail: "skipPrompt",
    };
    assert.strictEqual(
      validate({
        steps: [{ prompt: "work" }],
        conditions: { bugStillOpen: preset },
      }),
      true,
      JSON.stringify(validate.errors)
    );

    for (const conditions of [
      { "bad preset": preset },
      { duplicate: { script: "echo ok", params: ["BUG_FILE", "BUG_FILE"] } },
      { invalidParam: { script: "echo ok", params: ["not-valid"] } },
    ]) {
      assert.strictEqual(
        validate({ steps: [{ prompt: "work" }], conditions }),
        false,
        JSON.stringify(conditions)
      );
    }

    const parser = new PromptFileParser();
    await assert.rejects(
      parser.validateAndNormalize(
        {
          steps: [{ prompt: "work" }],
          conditions: {
            bugStillOpen: {
              ...preset,
              env: { BUG_FILE: "author value" },
            },
          },
        },
        process.cwd()
      ),
      /collides with a key in the preset's env/
    );
    await assert.rejects(
      parser.validateAndNormalize(
        {
          steps: [{ prompt: "work" }],
          conditions: {
            bugStillOpen: {
              usedAs: "endCondition",
              script: "echo ok",
              params: ["BUG_FILE", "bug_file"],
            },
          },
        },
        process.cwd()
      ),
      /duplicates another parameter name/
    );
    // Unknown keys are forward-compatible warnings, never errors: step-level
    // params is reported, and stays inert because only a preset's params are
    // ever copied into a condition's env.
    const stepParams = await parser.validateAndNormalize(
      {
        steps: [
          {
            prompt: "work",
            endCondition: { script: "echo ok", params: ["BUG_FILE"] },
          },
        ],
      },
      process.cwd()
    );
    assert.ok(
      stepParams.warnings?.some(
        (warning) => warning.propertyPointer === "/steps/0/endCondition/params"
      ),
      JSON.stringify(stepParams.warnings)
    );
  });

  test("requires exactly one MCP command or URL", () => {
    const workflow = (entry: Record<string, unknown>) => ({
      mcpServers: [{ id: "server", ...entry }],
      steps: [{ prompt: "hi" }],
    });

    assert.strictEqual(validate(workflow({ command: "node" })), true);
    assert.strictEqual(
      validate(workflow({ url: "https://example.test" })),
      true
    );
    assert.strictEqual(
      validate(workflow({ command: "node", url: "https://example.test" })),
      false
    );
    assert.strictEqual(validate(workflow({})), false);
    assert.strictEqual(
      validate({
        mcpServers: [{ id: "ctrlyoke", command: "node" }],
        steps: [{ prompt: "hi" }],
      }),
      false,
      "the built-in server entry must not also match a user-defined config"
    );
  });

  test("parses the documented built-in ctrlyoke denied-tools entry at workflow and step level", async () => {
    const deniedTools = [
      "append_step",
      "edit_step",
      "remove_step",
      "reorder_steps",
    ];
    const mcpServers = [{ id: "ctrlyoke", deniedTools }];
    const parser = new PromptFileParser();

    for (const workflow of [
      { mcpServers, steps: [{ prompt: "Read the queue." }] },
      {
        steps: [{ prompt: "Read the queue.", mcpServers }],
      },
    ]) {
      const parsed = await parser.validateAndNormalize(
        workflow,
        "workflow.ctrlyoke.yaml"
      );
      const firstStep = parsed.steps?.[0];
      const parsedServers =
        "mcpServers" in workflow
          ? parsed.mcpServers
          : firstStep && "mcpServers" in firstStep
            ? firstStep.mcpServers
            : undefined;
      assert.deepStrictEqual(parsedServers, mcpServers);
    }
  });

  test("tightens integer fields, ports, and workflow run addresses", () => {
    for (const value of [-1, 1, 30]) {
      assert.strictEqual(
        validate({ steps: [{ prompt: "hi" }], maxSteps: value }),
        true
      );
    }
    for (const value of [0, -2, null]) {
      assert.strictEqual(
        validate({ steps: [{ prompt: "hi" }], maxSteps: value }),
        false
      );
    }
    assert.strictEqual(
      validate({
        steps: [{ prompt: "hi" }],
        endCondition: { script: "true", maxRetries: 0 },
      }),
      true
    );
    assert.strictEqual(
      validate({ steps: [{ prompt: "hi", sessionId: 1 }] }),
      true
    );
    assert.strictEqual(
      validate({ steps: [{ prompt: "hi", sessionId: 1.5 }] }),
      false
    );
    assert.strictEqual(
      validate({ steps: [{ prompt: "hi", sessionId: 0 }] }),
      false
    );
    assert.strictEqual(
      validate({
        steps: [{ prompt: "hi" }],
        endCondition: { script: "true", maxRetries: 1.5 },
      }),
      false
    );
    assert.strictEqual(
      validate({
        steps: [{ prompt: "hi" }],
        hooks: [{ event: "stop", command: "x", timeoutSec: 0 }],
      }),
      false
    );

    for (const workflowKey of [".", ".."])
      assert.strictEqual(
        validate({
          steps: [
            {
              prompt: "hi",
              priorContext: {
                workflowKey,
                runRef: formatRunRef(Date.UTC(2026, 8, 23)),
              },
            },
          ],
        }),
        false,
        workflowKey
      );
  });

  test("uses positive fractional seconds for workflow script and retry timeouts", () => {
    const validWorkflow = {
      steps: [
        {
          type: "script",
          script: "true",
          timeoutSec: 0.25,
        },
        {
          prompt: "hi",
          endCondition: { script: "true", timeoutSec: 1.25 },
          preCondition: { script: "true", timeoutSec: 0.5 },
          errorBehavior: {
            onError: "retry",
            retryDelaySec: 0.75,
          },
        },
      ],
    };
    assert.strictEqual(
      validate(validWorkflow),
      true,
      JSON.stringify(validate.errors)
    );

    for (const timeoutSec of [0, -0.5]) {
      assert.strictEqual(
        validate({ steps: [{ type: "script", script: "true", timeoutSec }] }),
        false
      );
      assert.strictEqual(
        validate({
          steps: [
            { prompt: "hi", endCondition: { script: "true", timeoutSec } },
          ],
        }),
        false
      );
      assert.strictEqual(
        validate({
          steps: [
            {
              prompt: "hi",
              errorBehavior: { onError: "retry", retryDelaySec: timeoutSec },
            },
          ],
        }),
        false
      );
    }

    assert.strictEqual(
      validate({
        hooks: [{ event: "stop", command: "true", timeoutSec: 1.5 }],
        steps: [{ prompt: "hi" }],
      }),
      false
    );
    assert.strictEqual(
      validate({
        hooks: [{ event: "stop", command: "true", timeoutSec: 1 }],
        steps: [{ prompt: "hi" }],
      }),
      true
    );
  });

  test("tightens settings numbers without invalidating defaults", () => {
    const settingsSchema = JSON.parse(
      fs.readFileSync(
        path.resolve(__dirname, "../../../schemas/settings-schema.json"),
        "utf-8"
      )
    );
    const settingsAjv = new Ajv({ allErrors: true });
    addFormats(settingsAjv);
    settingsAjv.addSchema(schema, schema.$id);
    const validateSettings = settingsAjv.compile(settingsSchema);
    const { execution, queue, runs, terminal, ui, server } =
      CTRLYOKE_SETTINGS_DEFAULTS;
    const defaults = {
      execution: {
        maxPromptTimeoutSec: execution.maxPromptTimeoutSec,
        scriptTimeoutSec: execution.scriptTimeoutSec,
      },
      queue: {
        maxSteps: queue.maxSteps,
        maxWorkflowExecutionTimeSec: queue.maxWorkflowExecutionTimeSec,
      },
      runs: { maxRuns: runs.maxRuns },
      terminal: { scrollback: terminal.scrollback },
      ui: {
        outputVirtualizationRowThreshold: ui.outputVirtualizationRowThreshold,
      },
      server: {
        port: server.port,
        fallbackPorts: server.fallbackPorts,
      },
    };
    assert.strictEqual(
      validateSettings(defaults),
      true,
      JSON.stringify(validateSettings.errors)
    );
    assert.strictEqual(validateSettings({ server: { port: 65536 } }), false);
    assert.strictEqual(validateSettings({ server: { port: 0 } }), false);
    assert.strictEqual(validateSettings({ queue: { maxSteps: 1.5 } }), false);
    assert.strictEqual(
      validateSettings({ execution: { maxPromptTimeoutSec: 1.5 } }),
      false
    );
    assert.strictEqual(
      validateSettings({ queue: { maxWorkflowExecutionTimeSec: 1.5 } }),
      false
    );
    assert.strictEqual(validateSettings({ runs: { maxRuns: -2 } }), false);
    assert.strictEqual(validateSettings({ runs: { maxRuns: 1.5 } }), false);
    for (const value of [0, -2, null]) {
      assert.strictEqual(
        validateSettings({ queue: { maxSteps: value } }),
        false
      );
    }
    for (const value of [-1, 1, 30]) {
      assert.strictEqual(
        validateSettings({ queue: { maxSteps: value } }),
        true
      );
    }
    assert.strictEqual(
      validateSettings({ execution: { maxPromptTimeoutSec: 0 } }),
      false
    );
    assert.strictEqual(
      validateSettings({ queue: { maxWorkflowExecutionTimeSec: 0 } }),
      false
    );
    assert.strictEqual(validateSettings({ runs: { maxRuns: 0 } }), false);
    assert.strictEqual(
      validateSettings({ server: { fallbackPorts: [65536] } }),
      false
    );
    assert.strictEqual(
      validateSettings({ defaults: { priorContext: "all" } }),
      true
    );
    assert.strictEqual(
      validateSettings({ defaults: { priorContext: [1, 3] } }),
      true
    );
    assert.strictEqual(
      validateSettings({
        defaults: {
          priorContext: {
            workflowKey: "example",
            runRef: formatRunRef(Date.UTC(2026, 8, 23)),
          },
        },
      }),
      false
    );
  });

  test("keeps harness-keyed schema properties aligned with supported harnesses", () => {
    const settingsSchema = JSON.parse(
      fs.readFileSync(
        path.resolve(__dirname, "../../../schemas/settings-schema.json"),
        "utf-8"
      )
    );
    const expectedHarnessIds = Object.values(HARNESS_IDS);
    const sortedHarnessIds = [...expectedHarnessIds].sort();
    const harnessKeyedSchemaPaths: Array<{
      path: string[];
      expected: string[];
    }> = [
      {
        path: ["properties", "defaults", "properties", "models"],
        expected: sortedHarnessIds,
      },
      {
        path: ["properties", "defaults", "properties", "additionalArgs"],
        expected: sortedHarnessIds,
      },
      {
        path: ["properties", "statusLine", "properties", "byHarness"],
        expected: Object.values(STATUS_LINE_HARNESS_IDS).sort(),
      },
      {
        path: [
          "properties",
          "ui",
          "properties",
          "harnessColors",
          "properties",
          "byHarness",
        ],
        expected: sortedHarnessIds,
      },
    ];
    const getSchemaAtPath = (
      source: Record<string, unknown>,
      schemaPath: string[]
    ): Record<string, unknown> =>
      schemaPath.reduce<Record<string, unknown>>(
        (current, segment) => current[segment] as Record<string, unknown>,
        source
      );

    for (const { path: schemaPath, expected } of harnessKeyedSchemaPaths) {
      const keyedObject = getSchemaAtPath(settingsSchema, schemaPath);
      assert.deepStrictEqual(
        Object.keys(keyedObject.properties as Record<string, unknown>).sort(),
        expected,
        schemaPath.join(".")
      );
    }

    assert.deepStrictEqual(schema.$defs.harnessId.enum, expectedHarnessIds);
  });

  test("accepts every execution state the run file can persist", () => {
    assert.deepStrictEqual(
      schema.$defs.runtimeMetadata.properties.executionState.enum,
      Object.values(EXECUTION_STATES)
    );
  });

  test("accepts toolPermissions mode none and rejects passthrough", () => {
    const workflow = (mode: string) => ({
      toolPermissions: { mode },
      steps: [{ prompt: "hi" }],
    });
    assert.strictEqual(
      validate(workflow(PERMISSION_MODES.NONE)),
      true,
      JSON.stringify(validate.errors)
    );
    assert.strictEqual(validate(workflow("passthrough")), false);
  });

  test("closes conditions while accepting every script property", () => {
    const scriptProperties = {
      script: "echo ready",
      env: { CHECK_MODE: "strict" },
      shell: "pwsh",
    };
    assert.strictEqual(
      validate({
        endCondition: { ...scriptProperties, onPass: "continue" },
        preCondition: { ...scriptProperties, onFail: "skipPrompt" },
        steps: [{ prompt: "hi" }],
      }),
      true,
      JSON.stringify(validate.errors)
    );

    assert.strictEqual(
      validate({
        endCondition: { ...scriptProperties, unknown: true },
        steps: [{ prompt: "hi" }],
      }),
      false
    );
    assert.strictEqual(
      validate({
        preCondition: { ...scriptProperties, unknown: true },
        steps: [{ prompt: "hi" }],
      }),
      false
    );
  });

  test("parses and validates every bundled workflow template", async () => {
    const workflowsDirectory = path.resolve(
      __dirname,
      "../../../src/templates/workflows"
    );
    const templateFiles = fs
      .readdirSync(workflowsDirectory)
      .filter(
        (fileName) =>
          fileName.endsWith(".ctrlyoke.yaml") ||
          fileName.endsWith(".ctrlyoke.yml") ||
          fileName.endsWith(".ctrlyoke.json")
      )
      .sort();
    const parser = new PromptFileParser();

    for (const fileName of templateFiles) {
      const filePath = path.join(workflowsDirectory, fileName);
      const parsed = await parser.parsePromptFile(filePath);
      assert.ok(parsed, `${fileName} should parse`);
      const validation = parser.validateWorkflowSteps(parsed.steps ?? [], {
        finalStep: parsed.finalStep,
        parallelGroups: parsed.parallelGroups,
        workflowProperties: parsed,
      });
      // Bundled templates are the examples users copy, so they must be free of
      // warnings as well as errors — a shipped template that quietly falls back
      // to "exits 0" teaches the wrong thing.
      assert.deepStrictEqual(
        validation,
        { valid: true, errors: [], warnings: [] },
        `${fileName}: ${[
          ...validation.errors,
          ...validation.warnings.map((warning) => warning.message),
        ].join("; ")}`
      );
    }
  });

  test("accepts template worktree preset names", () => {
    assert.strictEqual(
      validate({
        _templateMeta: { worktreePresets: ["isolated", "merge-back"] },
        steps: [{ prompt: "work" }],
      }),
      true,
      JSON.stringify(validate.errors)
    );
  });

  test("accepts a harness placeholder in a declared template", () => {
    const valid = validate({
      _templateMeta: {
        name: "Harness template",
        variables: {
          selectedHarness: {
            type: "harness",
            default: "claude-cli",
          },
        },
      },
      steps: [
        {
          prompt: "Implement the change",
          harness: "{selectedHarness}",
        },
      ],
    });

    assert.strictEqual(valid, true, JSON.stringify(validate.errors));
  });

  test("accepts a harness placeholder inside a declared template group", () => {
    const valid = validate({
      _templateMeta: {
        name: "Parallel harness template",
        variables: {
          selectedHarness: { type: "harness" },
        },
      },
      steps: [
        {
          parallel: [
            { prompt: "Research one", harness: "{selectedHarness}" },
            { prompt: "Research two", harness: "{selectedHarness}" },
          ],
        },
      ],
    });
    assert.strictEqual(valid, true, JSON.stringify(validate.errors));
  });

  test("accepts file and inline workflow members inside parallel", () => {
    const valid = validate({
      steps: [
        {
          parallel: [
            { type: "workflow", workflow: "lanes/one.ctrlyoke.yaml" },
            { type: "workflow", workflow: { prompt: "inline lane" } },
            { prompt: "plain member" },
          ],
          failFast: true,
        },
      ],
    });
    assert.strictEqual(valid, true, JSON.stringify(validate.errors));
  });

  test("accepts flat parallel members and rejects unsupported parallel shapes", () => {
    const valid = validate({
      steps: [
        { prompt: "before" },
        {
          parallel: [{ prompt: "one" }, { type: "script", script: "npm test" }],
          failFast: false,
        },
        { prompt: "after" },
      ],
    });
    assert.strictEqual(valid, true, JSON.stringify(validate.errors));

    const invalidWorkflows = [
      {
        steps: [
          {
            parallel: [{ prompt: "one" }, { parallel: [{ prompt: "nested" }] }],
          },
        ],
      },
      {
        steps: [{ parallel: [{ prompt: "only member" }] }],
      },
      {
        steps: [{ prompt: "queue step" }],
        finalStep: { parallel: [{ prompt: "one" }, { prompt: "two" }] },
      },
      {
        steps: [
          {
            parallel: [
              { prompt: "one", harness: "{selectedHarness}" },
              { prompt: "two" },
            ],
          },
        ],
      },
    ];

    for (const workflow of invalidWorkflows) {
      assert.strictEqual(
        validate(workflow),
        false,
        JSON.stringify(validate.errors)
      );
    }
  });

  test("accepts valid secret grants on prompt and script steps", () => {
    const valid = validate({
      secrets: ["SUPABASE_PAT", "API_2"],
      steps: [
        { prompt: "Use !SUPABASE_PAT", secrets: ["PROMPT_SECRET"] },
        { type: "script", script: "npm test", secrets: ["SCRIPT_SECRET"] },
      ],
    });

    assert.strictEqual(valid, true, JSON.stringify(validate.errors));
  });

  test("accepts notification hooks and rejects unknown hook events", () => {
    const valid = validate({
      steps: [
        {
          prompt: "Wait for input",
          hooks: [{ event: "notification", command: "node notify.js" }],
        },
      ],
    });
    assert.strictEqual(valid, true, JSON.stringify(validate.errors));

    const invalid = validate({
      steps: [
        {
          prompt: "Wait for input",
          hooks: [{ event: "notARealHook", command: "node notify.js" }],
        },
      ],
    });
    assert.strictEqual(invalid, false);
  });

  test("rejects secret grants with invalid names", () => {
    for (const name of ["lowercase", "1START", "HAS-DASH", ""]) {
      const valid = validate({
        steps: [{ prompt: "prompt", secrets: [name] }],
      });
      assert.strictEqual(valid, false, name);
    }
  });

  test("keeps ordinary workflows restricted to real harness IDs", () => {
    const invalidWorkflows = [
      {
        harness: "{selectedHarness}",
        steps: [{ prompt: "Implement the change" }],
      },
      {
        steps: [
          {
            prompt: "Implement the change",
            harness: "{selectedHarness}",
          },
        ],
      },
      {
        steps: [],
        finalStep: {
          prompt: "Review the change",
          harness: "{selectedHarness}",
        },
      },
    ];

    for (const workflow of invalidWorkflows) {
      assert.strictEqual(validate(workflow), false);
    }
  });

  test("rejects malformed template placeholders", () => {
    const valid = validate({
      _templateMeta: {
        variables: {
          selectedHarness: { type: "harness" },
        },
      },
      steps: [
        {
          prompt: "Implement the change",
          harness: "{Selected-Harness}",
        },
      ],
    });

    assert.strictEqual(valid, false);
  });

  test("validates template variable metadata", () => {
    const valid = validate({
      _templateMeta: {
        variables: {
          selectedHarness: {
            type: "unknown-control",
          },
        },
      },
      steps: [{ prompt: "Implement the change" }],
    });

    assert.strictEqual(valid, false);
  });

  test("accepts all persisted workflow timing metadata", () => {
    const valid = validate({
      steps: [{ prompt: "Implement the change" }],
      _runtime: {
        currentIndex: 1,
        executionState: "completed",
        startTime: 100,
        pausedTime: 200,
        totalPausedDuration: 50,
        executionEndTime: 300,
      },
    });

    assert.strictEqual(valid, true, JSON.stringify(validate.errors));
  });

  test("accepts the runtime metadata ctrlyoke writes to run files", () => {
    const worktree = {
      schemaVersion: 1,
      mode: "managed",
      origin: "created",
      branchName: "ctrlyoke/run-1",
      worktreePath: "/worktrees/run-1",
      executionRoot: "/worktrees/run-1",
      executionCheckoutRoot: "/worktrees/run-1",
      sourceCheckoutRoot: "/repo",
      namedWorkspaceRoots: [{ name: "repo", fsPath: "/repo" }],
      baseCommit: "abc123",
      lifecycleOwner: "ctrlyoke",
      lifecycleState: "settled",
      setupOutcome: "succeeded",
      landingOutcome: "landed",
      mergeOutcome: "fast-forward",
      directoryState: "removed",
      branchState: "present",
      conflictFiles: [],
      updatedAt: 400,
    };
    const runFile = {
      startedAt: 100,
      definitionRevision: 3,
      steps: [
        {
          prompt: "Implement the change",
          _runtime: {
            elapsed: 12,
            contextWindowUsed: 10,
            contextWindowSize: 20,
          },
        },
      ],
      _runtime: {
        schemaVersion: 2,
        currentIndex: 1,
        executionState: "completed",
        worktree,
        worktreeNotice: "Inherited worktree default degraded to none.",
      },
    };

    assert.strictEqual(
      validate(runFile),
      true,
      JSON.stringify(validate.errors)
    );
    assert.strictEqual(
      validate({
        ...runFile,
        _runtime: { ...runFile._runtime, worktree: { ...worktree, extra: 1 } },
      }),
      false
    );
    assert.strictEqual(validate({ ...runFile, definitionRevision: 0 }), false);
  });

  test("accepts every workflow-only root property on a single-step script workflow", () => {
    const scriptRoot = {
      type: "script",
      script: "npm test",
      worktree: "feature/script",
      vars: { target: "ci" },
      trustedExternalRoots: ["/shared/fixtures"],
    };
    assert.strictEqual(
      validate(scriptRoot),
      true,
      JSON.stringify(validate.errors)
    );
    assert.strictEqual(
      validate({ ...scriptRoot, trustedExternalRoots: null }),
      true,
      JSON.stringify(validate.errors)
    );
    assert.strictEqual(
      validate({ ...scriptRoot, _templateMeta: { name: "Script check" } }),
      true,
      JSON.stringify(validate.errors)
    );
    assert.strictEqual(
      validate({ ...scriptRoot, trustedExternalRoots: [""] }),
      false
    );
  });

  test("accepts the schema closure probe shapes and repository workflows", async () => {
    const validProbes = [
      {
        steps: [
          {
            prompt: "Implement the change",
            preCondition: { script: "npm test" },
            endCondition: { script: "npm test", expected: 0 },
          },
          {
            parallel: [
              { prompt: "Review the implementation" },
              { type: "script", script: "npm run lint" },
            ],
            failFast: true,
          },
        ],
        finalStep: { prompt: "Summarize the result" },
      },
      {
        prompt: "Use a single-step prompt workflow",
        worktree: true,
        vars: { target: "workspace" },
        trustedExternalRoots: ["/shared/fixtures"],
      },
      {
        type: "script",
        script: "npm test",
        _templateMeta: { name: "Script check" },
      },
      {
        _templateMeta: { name: "Harness template" },
        steps: [{ prompt: "Work with {harness}", harness: "{harness}" }],
      },
      {
        steps: [
          {
            prompt: "Run file step",
            _runtime: {
              harness: "claude-cli",
              sessionId: "session",
              startedAt: 1,
              completedAt: 2,
              terminalStatus: PROMPT_TERMINAL_STATUS.NO_TURN_STARTED,
            },
          },
        ],
        parallelGroups: [],
        startedAt: 1,
        definitionRevision: 1,
        _runtime: {
          schemaVersion: 1,
          currentIndex: 1,
          executionState: "completed",
        },
      },
    ];

    for (const probe of validProbes) {
      assert.strictEqual(
        validate(probe),
        true,
        JSON.stringify(validate.errors)
      );
    }

    const parser = new PromptFileParser();
    const templateDirectory = path.resolve(
      __dirname,
      "../../../src/templates/workflows"
    );
    const repoWorkflowDirectory = path.resolve(
      __dirname,
      "../../../.ctrlyoke/workflows"
    );
    const templateFiles = fs
      .readdirSync(templateDirectory)
      .filter((name) => /\.ctrlyoke\.(?:ya?ml|json)$/u.test(name))
      .map((name) => path.join(templateDirectory, name));
    const repoWorkflowFiles = fs.existsSync(repoWorkflowDirectory)
      ? fs
          .readdirSync(repoWorkflowDirectory)
          .filter((name) => /\.ctrlyoke\.(?:ya?ml|json)$/u.test(name))
          .map((name) => path.join(repoWorkflowDirectory, name))
      : [];

    for (const filePath of [...templateFiles, ...repoWorkflowFiles]) {
      const parsed = await parser.parsePromptFile(filePath);
      assert.ok(parsed, `${filePath} should parse`);
      if (templateFiles.includes(filePath)) {
        assert.deepStrictEqual(
          parsed.warnings,
          [],
          `${filePath} should not have warnings`
        );
      }
    }
  });

  test("downgrades only unknown-key closure failures and reports exact paths", async () => {
    const tempDirectory = fs.mkdtempSync(
      path.join(require("os").tmpdir(), "ctrlyoke-schema-closure-")
    );
    const parser = new PromptFileParser();
    const cases: Array<{ document: unknown; path: string }> = [
      {
        document: { steps: [{ prompt: "Do work", endConditon: {} }] },
        path: "/steps/0/endConditon",
      },
      {
        document: { steps: [{ prompt: "Do work" }], endConditon: {} },
        path: "/endConditon",
      },
      {
        document: { prompt: "Do work", endConditon: {} },
        path: "/endConditon",
      },
      {
        document: { type: "script", script: "npm test", scriptt: true },
        path: "/scriptt",
      },
      {
        document: {
          steps: [{ prompt: "Do work" }],
          finalStep: { prompt: "Finish", endConditon: {} },
        },
        path: "/finalStep/endConditon",
      },
      {
        document: {
          steps: [
            {
              parallel: [
                { prompt: "Do work", endConditon: {} },
                { prompt: "Review" },
              ],
            },
          ],
        },
        path: "/steps/0/parallel/0/endConditon",
      },
      {
        document: {
          steps: [{ prompt: "Do work", _runtime: { elasped: 1 } }],
        },
        path: "/steps/0/_runtime/elasped",
      },
      {
        document: {
          steps: [
            {
              parallel: [{ prompt: "One" }, { prompt: "Two" }],
              failfast: false,
            },
          ],
        },
        path: "/steps/0/failfast",
      },
    ];

    try {
      for (const [index, { document, path: expectedPath }] of cases.entries()) {
        assert.strictEqual(
          validate(document),
          false,
          `probe ${index} must fail strict schema validation`
        );
        const filePath = path.join(
          tempDirectory,
          `probe-${index}.ctrlyoke.json`
        );
        fs.writeFileSync(filePath, JSON.stringify(document), "utf8");
        const parsed = await parser.parsePromptFile(filePath);
        assert.ok(parsed, `probe ${index} should load with warnings`);
        assert.deepStrictEqual(
          parsed.warnings.map((warning) => warning.propertyPointer),
          [expectedPath],
          `probe ${index} warning path`
        );
        assert.ok(parsed.warnings[0].message.includes("newer ctrlyoke"));
      }

      for (const document of [
        { steps: [{ prompt: "Do work", script: "npm test" }] },
        { steps: [{ prompt: "Do work", worktree: true }] },
      ]) {
        assert.strictEqual(validate(document), false);
        const filePath = path.join(tempDirectory, "hard-error.ctrlyoke.json");
        fs.writeFileSync(filePath, JSON.stringify(document), "utf8");
        assert.strictEqual(await parser.parsePromptFile(filePath), null);
      }
    } finally {
      fs.rmSync(tempDirectory, { recursive: true, force: true });
    }
  });

  test("accepts managed shorthand and object forms at both workflow roots", () => {
    const validWorkflows = [
      { prompt: "Implement the change", worktree: true },
      {
        steps: [{ prompt: "Implement the change" }],
        worktree: {
          mode: "managed",
          merge: true,
          keep: true,
          base: "main",
          setup: "npm ci",
        },
      },
      { type: "script", script: "npm test", worktree: { mode: "managed" } },
    ];

    for (const workflow of validWorkflows) {
      assert.strictEqual(
        validate(workflow),
        true,
        JSON.stringify(validate.errors)
      );
    }
  });

  test("accepts managed merge and rejects named and nested worktree locations", () => {
    const invalidWorkflows = [
      {
        prompt: "Implement the change",
        worktree: { mode: "managed", branch: "feature" },
      },
      {
        prompt: "Implement the change",
        worktree: { mode: "named", branch: "feature", merge: true },
      },
      {
        steps: [
          {
            prompt: "Implement the change",
            worktree: { mode: "managed", merge: true },
          },
        ],
      },
      {
        steps: [{ prompt: "Implement the change" }],
        finalStep: { prompt: "Review", worktree: true },
      },
      {
        steps: [{ prompt: "Implement the change" }],
        finalStep: {
          type: "script",
          script: "npm test",
          worktree: { mode: "managed", merge: true },
        },
      },
      {
        prompt: "Implement the change",
        _runtime: { worktree: { mode: "managed", merge: true } },
      },
    ];

    for (const workflow of invalidWorkflows) {
      assert.strictEqual(
        validate(workflow),
        false,
        JSON.stringify(validate.errors)
      );
    }
  });

  test("accepts a run source by workflow, with a run number, run ref, or neither", () => {
    const withSource = (priorContext: object) => ({
      steps: [{ prompt: "Continue", priorContext }],
    });

    for (const source of [
      { workflow: "my-flow" },
      { workflow: "My Flow", run: 3 },
      { workflow: "my-flow", run: formatRunRef(Date.UTC(2026, 8, 23)) },
    ]) {
      assert.strictEqual(
        validate(withSource(source)),
        true,
        JSON.stringify(validate.errors)
      );
    }

    for (const source of [
      { workflow: "" },
      { run: 3 },
      { workflow: "my-flow", run: 0 },
      { workflow: "my-flow", run: "run-2026-09-23" },
      { workflow: "my-flow", run: "run-2026-09-23T10:11:12.123Z" },
      { workflowKey: "my-flow", runRef: formatRunRef(Date.UTC(2026, 8, 23)) },
    ]) {
      assert.strictEqual(
        validate(withSource(source)),
        false,
        JSON.stringify(source)
      );
    }
  });
});
