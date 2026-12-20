import * as assert from "assert";
import { presetConditionFields } from "../../types/ConditionPresetResolver";
import * as fs from "fs";
import * as path from "path";
import * as jsYaml from "js-yaml";
import { suite, teardown, test } from "mocha";
import { TemplateManager } from "../../core/TemplateManager";
import {
  collapseLinkedSteps,
  expandStepPresetReferences,
} from "../../types/StepPresetLinks";
import {
  HARNESS_IDS,
  SETTING_SCOPES,
  TEMPLATE_SCOPES,
  TEMPLATE_VARIABLE_DEFAULT_SOURCES,
  WORKFLOW_FILE_FORMATS,
  buildCustomTemplateId,
  type SettingWriteScope,
} from "../../types/DashboardConstants";
import { MockPlatform } from "../helpers/mockHarness";
import {
  EXECUTION_PROPERTY_KEYS,
  type ParsedPromptFile,
} from "../../types/CtrlYokeTypes";
import { BUILT_IN_CONDITION_PRESETS } from "../../types/BuiltInConditionPresets";
import {
  type ExecutionPropertyDefaults,
  resolveExecutionProperties,
} from "../../types/ExecutionPropertyResolver";
import { parseAtReferences } from "../../utils/FileReferenceParser";
import {
  makeTempDir as createTempDir,
  removeTempDir,
} from "../helpers/tempWorkspace";

function createExecutionDefaults(): ExecutionPropertyDefaults {
  return {
    harness: HARNESS_IDS.CLAUDE_CLI,
    modelsByHarness: {},
    additionalArgsByHarness: {},
    executionMode: "headless",
    resumeSession: false,
  };
}

// parseTemplateMeta and mergeVariablesWithMeta are private but pure — they operate
// only on strings/objects and never touch the ExtensionContext — so we construct a
// manager with a stub context and reach the methods via `as any` to unit-test the
// variable metadata model without needing a workspace or file system.
function makeManager(
  getVariableDefaults?: (
    scope: SettingWriteScope
  ) =>
    Record<string, Record<string, string | undefined> | undefined> | undefined,
  workspaceRoot: string | undefined = process.cwd()
): any {
  return new TemplateManager(
    process.cwd(),
    () => workspaceRoot,
    new MockPlatform(),
    getVariableDefaults
  );
}

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = createTempDir("ctrlyoke-template-test-");
  tempDirs.push(dir);
  return dir;
}

teardown(() => {
  for (const dir of tempDirs.splice(0)) {
    removeTempDir(dir);
  }
});

suite("TemplateManager inline harness placeholders", () => {
  test("substitutes nested harnesses and validates concrete results", async () => {
    const tm = makeManager();
    tm.getTemplateContent = async () =>
      JSON.stringify({
        _templateMeta: {},
        steps: [
          {
            type: "workflow",
            workflow: { steps: [{ prompt: "child", harness: "{h}" }] },
          },
        ],
      });
    const result = await tm.createWorkflow("custom:test", { h: "codex-cli" });
    assert.strictEqual(result.steps[0].workflow.steps[0].harness, "codex-cli");
    await assert.rejects(
      tm.createWorkflow("custom:test", { h: "{other}" }),
      /Inline harness template placeholders/
    );
  });
});

suite("TemplateManager variable metadata", () => {
  suite("variable default overlays", () => {
    test("applies user and per-variable workspace values with authored metadata", () => {
      const tm = makeManager((scope) =>
        scope === SETTING_SCOPES.USER
          ? { demo: { first: "user-first", second: "user-second" } }
          : { demo: { first: "workspace-first" } }
      );
      const variables = tm.mergeTemplateVariables(
        [{ name: "first" }, { name: "second" }],
        {
          first: { type: "text", default: "authored-first" },
          second: { default: "authored-second" },
        },
        "demo"
      );
      assert.deepStrictEqual(
        variables.map((variable: any) => [
          variable.default,
          variable.authoredDefault,
          variable.defaultSource,
        ]),
        [
          [
            "workspace-first",
            "authored-first",
            TEMPLATE_VARIABLE_DEFAULT_SOURCES.WORKSPACE,
          ],
          [
            "user-second",
            "authored-second",
            TEMPLATE_VARIABLE_DEFAULT_SOURCES.USER,
          ],
        ]
      );
    });

    test("ignores stale and invalid saved values", () => {
      const tm = makeManager((scope) =>
        scope === SETTING_SCOPES.USER
          ? {
              demo: {
                removed: "old",
                harness: "gone-cli",
                model: "old-model",
                choice: "unknown",
              },
            }
          : undefined
      );
      const variables = tm.mergeTemplateVariables(
        [{ name: "harness" }, { name: "model" }, { name: "choice" }],
        {
          harness: { type: "harness", default: "claude-cli" },
          model: { type: "model", harness: "harness", default: "opus" },
          choice: { type: "select", options: ["one", "two"], default: "one" },
        },
        "demo"
      );
      assert.deepStrictEqual(
        variables.map((variable: any) => variable.default),
        ["claude-cli", "opus", "one"]
      );
    });

    test("does not read workspace values when there is no workspace", () => {
      let workspaceReads = 0;
      const tm = makeManager((scope) => {
        if (scope === SETTING_SCOPES.WORKSPACE) workspaceReads += 1;
        return { demo: { value: "saved" } };
      }, "");
      const [variable] = tm.mergeTemplateVariables(
        [{ name: "value" }],
        { value: { default: "authored" } },
        "demo"
      );
      assert.strictEqual(workspaceReads, 0);
      assert.strictEqual(variable.default, "saved");
    });

    test("uses a saved default when createWorkflow's caller omits the variable", async () => {
      const tm = makeManager((scope) =>
        scope === SETTING_SCOPES.USER
          ? { "custom:user:demo": { feature: "saved-value" } }
          : undefined
      );
      tm.getTemplateContent = async () =>
        [
          "_templateMeta:",
          "  variables:",
          "    feature:",
          "      default: authored-value",
          "steps:",
          "  - prompt: Build {feature}",
        ].join("\n");
      const workflow = await tm.createWorkflow("custom:user:demo", {});
      assert.strictEqual(
        (workflow.steps[0] as { prompt: string }).prompt,
        "Build saved-value"
      );
    });

    test("uses the full custom id when discovering an overlay", async () => {
      const tm = makeManager((scope) =>
        scope === SETTING_SCOPES.USER
          ? { "custom:user:custom-demo": { value: "custom-saved" } }
          : undefined
      );
      const templateDir = makeTempDir();
      await fs.promises.writeFile(
        path.join(templateDir, "custom-demo.ctrlyoke.yaml"),
        "_templateMeta:\n  variables:\n    value:\n      default: authored\nsteps:\n  - prompt: '{value}'\n",
        "utf-8"
      );
      const [template] = await tm.discoverTemplatesInDir(
        templateDir,
        TEMPLATE_SCOPES.USER
      );
      assert.strictEqual(template.variables[0].default, "custom-saved");
    });

    test("workspace harness does not inherit user model and invalid harness drops its model", () => {
      const tm = makeManager((scope) =>
        scope === SETTING_SCOPES.USER
          ? { demo: { harness: "codex-cli", model: "gpt-6-luna" } }
          : { demo: { harness: "claude-cli" } }
      );
      const vars = [
        { name: "harness", type: "harness" },
        { name: "model", type: "model", harness: "harness" },
      ];
      const workspacePair = tm.mergeTemplateVariables(
        vars,
        { harness: { default: "codex-cli" }, model: { default: "opus" } },
        "demo"
      );
      assert.deepStrictEqual(
        workspacePair.map((variable: any) => variable.default),
        ["claude-cli", "opus"]
      );

      const invalid = makeManager((scope: SettingWriteScope) =>
        scope === SETTING_SCOPES.WORKSPACE
          ? { demo: { harness: "removed", model: "invalid-model" } }
          : undefined
      ).mergeTemplateVariables(
        vars,
        { harness: { default: "claude-cli" }, model: { default: "opus" } },
        "demo"
      );
      assert.deepStrictEqual(
        invalid.map((variable: any) => variable.default),
        ["claude-cli", "opus"]
      );
    });
  });

  suite("parseTemplateMeta", () => {
    test("parses type, fileFilter, autoFillFilename, description, default, multiline", () => {
      const tm = makeManager();
      const content = [
        "_templateMeta:",
        "  name: Demo",
        "  description: A demo",
        "  variables:",
        "    specFile:",
        "      type: file",
        "      fileFilter:",
        '        - "**/*.md"',
        "      autoFillFilename: true",
        "    testCommand:",
        "      type: text",
        "      default: npm test",
        "      description: The test command.",
        "      multiline: true",
        "      required: true",
        "    optionalEmpty:",
        "      allowEmpty: true",
        "steps:",
        "  - prompt: hi",
        "",
      ].join("\n");

      const meta = tm.parseTemplateMeta(content);
      assert.strictEqual(meta.name, "Demo");
      assert.strictEqual(meta.description, "A demo");
      assert.deepStrictEqual(meta.variables.specFile, {
        type: "file",
        fileFilter: ["**/*.md"],
        autoFillFilename: true,
      });
      assert.deepStrictEqual(meta.variables.testCommand, {
        type: "text",
        default: "npm test",
        description: "The test command.",
        multiline: true,
        required: true,
      });
      assert.deepStrictEqual(meta.variables.optionalEmpty, {
        allowEmpty: true,
      });
    });

    test("returns empty variables when _templateMeta is absent or malformed", () => {
      const tm = makeManager();
      assert.deepStrictEqual(tm.parseTemplateMeta("steps: []").variables, {});
      assert.deepStrictEqual(
        tm.parseTemplateMeta("::: not : yaml :").variables,
        {}
      );
    });

    test("parses select (with options) and directory types", () => {
      const tm = makeManager();
      const content = [
        "_templateMeta:",
        "  variables:",
        "    logLevel:",
        "      type: select",
        "      options:",
        "        - debug",
        "        - info",
        "      default: info",
        "    outputDir:",
        "      type: directory",
        "steps: []",
      ].join("\n");
      const meta = tm.parseTemplateMeta(content);
      assert.deepStrictEqual(meta.variables.logLevel, {
        type: "select",
        options: ["debug", "info"],
        default: "info",
      });
      assert.deepStrictEqual(meta.variables.outputDir, { type: "directory" });
    });

    test("rejects an options array containing non-strings", () => {
      const tm = makeManager();
      const content = [
        "_templateMeta:",
        "  variables:",
        "    x:",
        "      type: select",
        "      options:",
        "        - ok",
        "        - 5",
        "steps: []",
      ].join("\n");
      const entry = tm.parseTemplateMeta(content).variables.x;
      assert.strictEqual(entry.type, "select");
      assert.strictEqual(entry.options, undefined);
    });

    test("ignores non-string default and non-true boolean fields", () => {
      const tm = makeManager();
      const content = [
        "_templateMeta:",
        "  variables:",
        "    x:",
        "      default: 123",
        "      multiline: false",
        "      required: yes",
        "steps: []",
      ].join("\n");
      const entry = tm.parseTemplateMeta(content).variables.x;
      assert.strictEqual(entry.default, undefined);
      assert.strictEqual(entry.multiline, undefined);
      assert.strictEqual(entry.required, undefined);
    });
  });

  suite("mergeVariablesWithMeta", () => {
    test("enriches extracted variables by name (type, default, description, multiline, required)", () => {
      const tm = makeManager();
      const extracted = [
        { name: "featureDescription" },
        { name: "planDocument" },
      ];
      const meta = {
        featureDescription: {
          type: "text",
          multiline: true,
          required: true,
          description: "What to build",
        },
        planDocument: { type: "text", default: "docs/plan.md" },
      };
      const merged = tm.mergeVariablesWithMeta(extracted, meta, "demo");
      assert.deepStrictEqual(merged[0], {
        name: "featureDescription",
        type: "text",
        multiline: true,
        required: true,
        description: "What to build",
      });
      assert.deepStrictEqual(merged[1], {
        name: "planDocument",
        type: "text",
        default: "docs/plan.md",
      });
    });

    test("enriches with select options and directory type", () => {
      const tm = makeManager();
      const merged = tm.mergeVariablesWithMeta(
        [{ name: "logLevel" }, { name: "outDir" }],
        {
          logLevel: { type: "select", options: ["a", "b"], default: "a" },
          outDir: { type: "directory" },
        },
        "demo"
      );
      assert.deepStrictEqual(merged[0], {
        name: "logLevel",
        type: "select",
        options: ["a", "b"],
        default: "a",
      });
      assert.deepStrictEqual(merged[1], { name: "outDir", type: "directory" });
    });

    test("only the first autoFillFilename wins", () => {
      const tm = makeManager();
      const extracted = [{ name: "a" }, { name: "b" }];
      const meta = {
        a: { type: "file", autoFillFilename: true },
        b: { type: "file", autoFillFilename: true },
      };
      const merged = tm.mergeVariablesWithMeta(extracted, meta, "demo");
      assert.strictEqual(merged[0].autoFillFilename, true);
      assert.strictEqual(merged[1].autoFillFilename, undefined);
    });

    test("pairs a model variable only with a harness variable", () => {
      const tm = makeManager();
      const merged = tm.mergeVariablesWithMeta(
        [
          { name: "fixerHarness" },
          { name: "fixerModel" },
          { name: "testCommand" },
          { name: "strayModel" },
        ],
        tm.parseTemplateMeta(
          [
            "_templateMeta:",
            "  variables:",
            "    fixerHarness: { type: harness }",
            "    fixerModel: { type: model, harness: fixerHarness }",
            "    strayModel: { type: model, harness: testCommand }",
          ].join("\n")
        ).variables,
        "demo"
      );
      assert.deepStrictEqual(merged[1], {
        name: "fixerModel",
        type: "model",
        harness: "fixerHarness",
      });
      assert.deepStrictEqual(merged[2], { name: "strayModel", type: "model" });
    });

    test("leaves variables without matching meta untouched", () => {
      const tm = makeManager();
      const extracted = [{ name: "loneVar" }];
      const merged = tm.mergeVariablesWithMeta(extracted, {}, "demo");
      assert.deepStrictEqual(merged, [{ name: "loneVar" }]);
    });
  });

  suite("extractVariables", () => {
    test("extracts template variables without treating condition refs as variables", () => {
      const tm = makeManager();
      const vars = tm.extractVariables(
        "Run {testCommand}; see @{file:specFile}; note $preCondition:stdout"
      );
      const byName = Object.fromEntries(
        vars.map((v: { name: string }) => [v.name, v])
      );
      assert.ok(byName.testCommand, "plain token extracted");
      assert.strictEqual(byName.specFile.type, "file", "typed token → file");
      assert.strictEqual(
        byName.stdout,
        undefined,
        "condition-output reference is not a template variable"
      );
    });

    test("does not extract runtime double-brace workflow variables", () => {
      const tm = makeManager();
      assert.deepStrictEqual(tm.extractVariables("Use {{var}} here"), []);
    });

    test("extracts single-brace variables alongside runtime variables", () => {
      const tm = makeManager();
      assert.deepStrictEqual(tm.extractVariables("Use {{a}} and {b}"), [
        { name: "b" },
      ]);
    });
  });

  suite("replaceVariables", () => {
    test("preserves runtime double-brace variables verbatim", () => {
      const tm = makeManager();
      assert.strictEqual(
        tm.replaceVariables("Use {{var}} here", { var: "value" }),
        "Use {{var}} here"
      );
    });

    test("replaces single-brace variables beside runtime variables", () => {
      const tm = makeManager();
      assert.strictEqual(
        tm.replaceVariables("Use {{a}} and {b}", { a: "one", b: "two" }),
        "Use {{a}} and two"
      );
    });

    test("quotes file and directory values used as @ references", async () => {
      const tm = makeManager();
      tm.getWorkspaceRoot = () => process.cwd();
      tm.getTemplateContent = async () =>
        [
          "steps:",
          '  - prompt: "Read @{file:specFile} and inspect @{dir}"',
          "",
        ].join("\n");

      const workflow = await tm.createWorkflow("custom:test", {
        specFile: "docs/my spec.md",
        dir: "docs/my dir/",
      });
      const prompt = (workflow.steps[0] as { prompt: string }).prompt;
      assert.deepStrictEqual(
        parseAtReferences(prompt).map((reference) => reference.path),
        ["docs/my spec.md", "docs/my dir/"]
      );
    });
  });

  suite("custom template ID scope encoding", () => {
    test("buildCustomTemplateId round-trips through parseCustomTemplateId", () => {
      const tm = makeManager();
      const workspaceId = buildCustomTemplateId(
        TEMPLATE_SCOPES.WORKSPACE,
        "my-template"
      );
      assert.strictEqual(workspaceId, "custom:workspace:my-template");
      assert.deepStrictEqual(tm.parseCustomTemplateId(workspaceId), {
        scope: TEMPLATE_SCOPES.WORKSPACE,
        name: "my-template",
      });

      const userId = buildCustomTemplateId(
        TEMPLATE_SCOPES.USER,
        "shared-template"
      );
      assert.strictEqual(userId, "custom:user:shared-template");
      assert.deepStrictEqual(tm.parseCustomTemplateId(userId), {
        scope: TEMPLATE_SCOPES.USER,
        name: "shared-template",
      });
    });

    test("throws on malformed or unscoped custom template IDs", () => {
      const tm = makeManager();
      assert.throws(() => tm.parseCustomTemplateId("custom:no-scope-here"));
      assert.throws(() => tm.parseCustomTemplateId("custom:bogus-scope:name"));
    });
  });

  suite("custom template persistence", () => {
    test("clones the selected base as YAML and renames its metadata", async () => {
      const tm = makeManager();
      const templateDir = makeTempDir();
      tm.getTemplatesPathForScope = () => templateDir;
      tm.getTemplateInfo = async () => ({ id: "base", variables: [] });
      tm.getTemplateContent = async () =>
        [
          "_templateMeta:",
          "  name: Base",
          "  description: Keep me",
          "  variables:",
          "    feature:",
          "      type: text",
          "steps:",
          "  - prompt: Build {feature}",
          "",
        ].join("\n");

      const createdPath = await tm.createCustomTemplate(
        "My Copy",
        TEMPLATE_SCOPES.WORKSPACE,
        WORKFLOW_FILE_FORMATS.YAML,
        "base"
      );

      assert.strictEqual(
        createdPath,
        path.join(templateDir, "My Copy.ctrlyoke.yaml")
      );
      const parsed = jsYaml.load(
        await fs.promises.readFile(createdPath, "utf-8")
      ) as any;
      const source = await fs.promises.readFile(createdPath, "utf-8");
      assert.ok(!source.includes("yaml-language-server"));
      assert.strictEqual(parsed._templateMeta.name, "My Copy");
      assert.strictEqual(parsed._templateMeta.description, "Keep me");
      assert.strictEqual(parsed._templateMeta.variables.feature.type, "text");
      assert.strictEqual(parsed.steps[0].prompt, "Build {feature}");
    });

    test("does not copy community install provenance into a new template", async () => {
      const tm = makeManager();
      const templateDir = makeTempDir();
      tm.getTemplatesPathForScope = () => templateDir;
      tm.getTemplateInfo = async () => ({ id: "base", variables: [] });
      tm.getTemplateContent = async () =>
        [
          "_templateMeta:",
          "  name: Installed",
          "  communityInstallFile: Installed.ctrlyoke.yaml",
          "steps: []",
          "",
        ].join("\n");

      const createdPath = await tm.createCustomTemplate(
        "Copy",
        TEMPLATE_SCOPES.USER,
        WORKFLOW_FILE_FORMATS.YAML,
        "base"
      );
      const copied = jsYaml.load(
        await fs.promises.readFile(createdPath, "utf-8")
      ) as any;
      assert.strictEqual(copied._templateMeta.communityInstallFile, undefined);
      await assert.rejects(
        tm.uninstallCommunityTemplate("Copy", TEMPLATE_SCOPES.USER),
        /not recorded as a community install/
      );
    });

    test("copies user and workspace saved values into authored defaults without changing the source overlay", async () => {
      const userValues = { base: { userValue: "user-saved" } };
      const workspaceValues = { base: { workspaceValue: "workspace-saved" } };
      const tm = makeManager((scope) =>
        scope === SETTING_SCOPES.USER ? userValues : workspaceValues
      );
      const templateDir = makeTempDir();
      tm.getTemplatesPathForScope = () => templateDir;
      tm.getAvailableTemplates = async () => [
        {
          id: "base",
          variables: [
            {
              name: "userValue",
              default: "user-saved",
              defaultSource: TEMPLATE_VARIABLE_DEFAULT_SOURCES.USER,
            },
            {
              name: "workspaceValue",
              default: "workspace-saved",
              defaultSource: TEMPLATE_VARIABLE_DEFAULT_SOURCES.WORKSPACE,
            },
          ],
        },
      ];
      tm.getTemplateContent = async () =>
        [
          "_templateMeta:",
          "  description: Keep this metadata",
          "steps:",
          '  - prompt: "{userValue} {workspaceValue}"',
        ].join("\n");

      const createdPath = await tm.createCustomTemplate(
        "Copy",
        TEMPLATE_SCOPES.USER,
        WORKFLOW_FILE_FORMATS.YAML,
        "base"
      );
      const copied = jsYaml.load(
        await fs.promises.readFile(createdPath, "utf-8")
      ) as any;

      assert.deepStrictEqual(copied._templateMeta, {
        description: "Keep this metadata",
        name: "Copy",
        variables: {
          userValue: { default: "user-saved" },
          workspaceValue: { default: "workspace-saved" },
        },
      });
      assert.deepStrictEqual(userValues, { base: { userValue: "user-saved" } });
      assert.deepStrictEqual(workspaceValues, {
        base: { workspaceValue: "workspace-saved" },
      });
    });

    test("leaves variable metadata unchanged when a base has no saved values", async () => {
      const tm = makeManager();
      const templateDir = makeTempDir();
      tm.getTemplatesPathForScope = () => templateDir;
      tm.getTemplateInfo = async () => ({
        id: "base",
        variables: [
          {
            name: "feature",
            default: "authored",
            defaultSource: TEMPLATE_VARIABLE_DEFAULT_SOURCES.TEMPLATE,
          },
        ],
      });
      tm.getTemplateContent = async () =>
        [
          "_templateMeta:",
          "  variables:",
          "    feature:",
          "      type: text",
          "      default: authored",
          "steps:",
          '  - prompt: "{feature}"',
        ].join("\n");

      const createdPath = await tm.createCustomTemplate(
        "Copy",
        TEMPLATE_SCOPES.WORKSPACE,
        WORKFLOW_FILE_FORMATS.YAML,
        "base"
      );
      const copied = jsYaml.load(
        await fs.promises.readFile(createdPath, "utf-8")
      ) as any;

      assert.deepStrictEqual(copied._templateMeta.variables, {
        feature: { type: "text", default: "authored" },
      });
    });

    test("copies a saved harness and its linked model together", async () => {
      const tm = makeManager();
      const templateDir = makeTempDir();
      tm.getTemplatesPathForScope = () => templateDir;
      tm.getTemplateInfo = async () => ({
        id: "base",
        variables: [
          {
            name: "harness",
            type: "harness",
            default: "codex-cli",
            defaultSource: TEMPLATE_VARIABLE_DEFAULT_SOURCES.USER,
          },
          {
            name: "model",
            type: "model",
            harness: "harness",
            default: "gpt-6-codex",
            authoredDefault: "opus",
            defaultSource: TEMPLATE_VARIABLE_DEFAULT_SOURCES.TEMPLATE,
          },
        ],
      });
      tm.getTemplateContent = async () =>
        [
          "_templateMeta:",
          "  variables:",
          "    harness:",
          "      type: harness",
          "      default: claude-cli",
          "    model:",
          "      type: model",
          "      harness: harness",
          "      default: opus",
          "steps:",
          '  - prompt: "{harness} {model}"',
        ].join("\n");

      const createdPath = await tm.createCustomTemplate(
        "Copy",
        TEMPLATE_SCOPES.WORKSPACE,
        WORKFLOW_FILE_FORMATS.YAML,
        "base"
      );
      const copied = jsYaml.load(
        await fs.promises.readFile(createdPath, "utf-8")
      ) as any;

      assert.strictEqual(
        copied._templateMeta.variables.harness.default,
        "codex-cli"
      );
      assert.strictEqual(
        copied._templateMeta.variables.model.default,
        "gpt-6-codex"
      );
    });

    test("saves a workflow snapshot as JSON when requested", async () => {
      const tm = makeManager();
      const templateDir = makeTempDir();
      tm.getTemplatesPathForScope = () => templateDir;

      const createdPath = await tm.saveWorkflowAsTemplate(
        "Snapshot",
        TEMPLATE_SCOPES.WORKSPACE,
        {
          _templateMeta: {
            communityInstallFile: "Installed.ctrlyoke.yaml",
            description: "Snapshot metadata",
          },
          steps: [{ prompt: "Ship it" }],
        },
        WORKFLOW_FILE_FORMATS.JSON
      );

      assert.strictEqual(
        createdPath,
        path.join(templateDir, "Snapshot.ctrlyoke.json")
      );
      const parsed = JSON.parse(
        await fs.promises.readFile(createdPath, "utf-8")
      );
      assert.strictEqual(parsed._templateMeta.name, "Snapshot");
      assert.strictEqual(parsed._templateMeta.communityInstallFile, undefined);
      assert.strictEqual(parsed.steps[0].prompt, "Ship it");
      assert.strictEqual(parsed.$schema, undefined);
    });

    test("discovers YAML, YML, and JSON templates", async () => {
      const tm = makeManager();
      const templateDir = makeTempDir();
      await Promise.all([
        fs.promises.writeFile(
          path.join(templateDir, "yaml-template.ctrlyoke.yaml"),
          "steps:\n  - prompt: yaml\n",
          "utf-8"
        ),
        fs.promises.writeFile(
          path.join(templateDir, "yml-template.ctrlyoke.yml"),
          "steps:\n  - prompt: yml\n",
          "utf-8"
        ),
        fs.promises.writeFile(
          path.join(templateDir, "json-template.ctrlyoke.json"),
          JSON.stringify({ steps: [{ prompt: "json" }] }),
          "utf-8"
        ),
      ]);

      const templates = await tm.discoverTemplatesInDir(
        templateDir,
        TEMPLATE_SCOPES.WORKSPACE
      );

      assert.deepStrictEqual(
        templates.map((template: { id: string }) => template.id).sort(),
        [
          "custom:workspace:json-template",
          "custom:workspace:yaml-template",
          "custom:workspace:yml-template",
        ]
      );
    });

    suite("installTemplateContent", () => {
      const communityTemplate = [
        "# Shared by a community author; comments survive install.",
        "_templateMeta:",
        "  name: Review Branch",
        "  description: Review the branch",
        "  author: octocat",
        "  tags: [review, git]",
        "  variables:",
        "    harness:",
        "      type: harness",
        "      default: claude-cli",
        "harness: '{harness}'",
        "steps:",
        "  - prompt: Review ~diff",
        "",
      ].join("\n");

      test("writes valid content verbatim and returns its custom id", async () => {
        const tm = makeManager();
        const templateDir = makeTempDir();
        tm.getTemplatesPathForScope = () => templateDir;

        const installed = await tm.installTemplateContent(
          "octocat-review-branch",
          TEMPLATE_SCOPES.USER,
          WORKFLOW_FILE_FORMATS.YAML,
          communityTemplate
        );

        assert.deepStrictEqual(installed, {
          path: path.join(templateDir, "octocat-review-branch.ctrlyoke.yaml"),
          templateId: "custom:user:octocat-review-branch",
        });
        assert.strictEqual(
          await fs.promises.readFile(installed.path, "utf-8"),
          communityTemplate
        );
      });

      test("records the community install file and the marked copy uninstalls", async () => {
        const tm = makeManager();
        const templateDir = makeTempDir();
        tm.getTemplatesPathForScope = () => templateDir;

        const installed = await tm.installTemplateContent(
          "octocat-review-branch",
          TEMPLATE_SCOPES.USER,
          WORKFLOW_FILE_FORMATS.YAML,
          communityTemplate,
          "octocat-review-branch.ctrlyoke.yaml"
        );

        const written = await fs.promises.readFile(installed.path, "utf-8");
        assert.match(
          written,
          /^ {2}communityInstallFile: "octocat-review-branch\.ctrlyoke\.yaml"$/m
        );
        assert.strictEqual(
          await tm.uninstallCommunityTemplate(
            "octocat-review-branch",
            TEMPLATE_SCOPES.USER
          ),
          installed.path
        );
      });

      test("adds provenance without reformatting YAML comments or key order", async () => {
        const tm = makeManager();
        const templateDir = makeTempDir();
        tm.getTemplatesPathForScope = () => templateDir;
        const content = [
          "# Author comment: keep this",
          "_templateMeta:",
          "  name: Review",
          "  description: Keep layout",
          "steps:",
          "  - prompt: Review",
          "",
        ].join("\n");

        const installed = await tm.installTemplateContent(
          "review",
          TEMPLATE_SCOPES.USER,
          WORKFLOW_FILE_FORMATS.YAML,
          content,
          "review.ctrlyoke.yaml"
        );
        const written = await fs.promises.readFile(installed.path, "utf-8");
        assert.ok(written.startsWith("# Author comment: keep this\n"));
        assert.ok(
          written.indexOf("name: Review") <
            written.indexOf("description: Keep layout")
        );
        assert.ok(
          written.indexOf("description: Keep layout") <
            written.indexOf("communityInstallFile:")
        );
        const [discovered] = await tm.discoverTemplatesInDir(
          templateDir,
          TEMPLATE_SCOPES.USER
        );
        assert.strictEqual(
          discovered.communityInstallFile,
          "review.ctrlyoke.yaml"
        );
      });

      test("adds provenance to YAML metadata with an indented comment or marker-like block text", async () => {
        const tm = makeManager();
        const templateDir = makeTempDir();
        tm.getTemplatesPathForScope = () => templateDir;
        const cases: Array<[string, string, string | undefined]> = [
          [
            "commented",
            "_templateMeta:\n    # author note\n  name: Review\nsteps: []\n",
            undefined,
          ],
          [
            "blockText",
            "_templateMeta:\n  name: Review\n  description: |\n    communityInstallFile: keep me\nsteps: []\n",
            "communityInstallFile: keep me\n",
          ],
        ];
        for (const [name, content, description] of cases) {
          const installed = await tm.installTemplateContent(
            name,
            TEMPLATE_SCOPES.USER,
            WORKFLOW_FILE_FORMATS.YAML,
            content,
            `${name}.ctrlyoke.yaml`
          );
          const written = jsYaml.load(
            await fs.promises.readFile(installed.path, "utf-8")
          ) as any;
          assert.strictEqual(
            written._templateMeta.communityInstallFile,
            `${name}.ctrlyoke.yaml`,
            name
          );
          assert.strictEqual(written._templateMeta.description, description);
          assert.deepStrictEqual(written.steps, []);
        }
      });

      test("does not report a marker that names a different extension", async () => {
        const tm = makeManager();
        const templateDir = makeTempDir();
        tm.getTemplatesPathForScope = () => templateDir;
        await fs.promises.writeFile(
          path.join(templateDir, "review.ctrlyoke.json"),
          JSON.stringify({
            _templateMeta: {
              name: "Review",
              communityInstallFile: "review.ctrlyoke.yaml",
            },
            steps: [],
          }),
          "utf-8"
        );
        const [template] = await tm.discoverTemplatesInDir(
          templateDir,
          TEMPLATE_SCOPES.USER
        );
        assert.strictEqual(template.communityInstallFile, undefined);
        await assert.rejects(
          tm.uninstallCommunityTemplate("review", TEMPLATE_SCOPES.USER),
          /not recorded as a community install/
        );
      });

      test("discovers author and tags from _templateMeta", async () => {
        const tm = makeManager();
        const templateDir = makeTempDir();
        await fs.promises.writeFile(
          path.join(templateDir, "octocat-review-branch.ctrlyoke.yaml"),
          communityTemplate,
          "utf-8"
        );

        const [template] = await tm.discoverTemplatesInDir(
          templateDir,
          TEMPLATE_SCOPES.USER
        );

        assert.strictEqual(template.author, "octocat");
        assert.deepStrictEqual(template.tags, ["review", "git"]);
      });

      test("rejects content that fails the workflow schema", async () => {
        const tm = makeManager();
        const templateDir = makeTempDir();
        tm.getTemplatesPathForScope = () => templateDir;

        await assert.rejects(
          tm.installTemplateContent(
            "bad-harness",
            TEMPLATE_SCOPES.USER,
            WORKFLOW_FILE_FORMATS.YAML,
            "_templateMeta:\n  name: Bad\nharness: not-a-harness\nsteps:\n  - prompt: hi\n"
          )
        );
        assert.deepStrictEqual(await fs.promises.readdir(templateDir), []);
      });

      test("rejects content without _templateMeta or that does not parse", async () => {
        const tm = makeManager();
        const templateDir = makeTempDir();
        tm.getTemplatesPathForScope = () => templateDir;

        await assert.rejects(
          tm.installTemplateContent(
            "plain",
            TEMPLATE_SCOPES.USER,
            WORKFLOW_FILE_FORMATS.YAML,
            "steps:\n  - prompt: hi\n"
          ),
          /no _templateMeta/
        );
        await assert.rejects(
          tm.installTemplateContent(
            "broken",
            TEMPLATE_SCOPES.USER,
            WORKFLOW_FILE_FORMATS.YAML,
            "steps: [\n"
          ),
          /not valid YAML/
        );
        assert.deepStrictEqual(await fs.promises.readdir(templateDir), []);
      });

      test("never overwrites an existing template", async () => {
        const tm = makeManager();
        const templateDir = makeTempDir();
        tm.getTemplatesPathForScope = () => templateDir;
        const existing = path.join(
          templateDir,
          "octocat-review-branch.ctrlyoke.json"
        );
        await fs.promises.writeFile(existing, "{}", "utf-8");

        await assert.rejects(
          tm.installTemplateContent(
            "octocat-review-branch",
            TEMPLATE_SCOPES.USER,
            WORKFLOW_FILE_FORMATS.YAML,
            communityTemplate
          ),
          /Template already exists/
        );
        assert.strictEqual(await fs.promises.readFile(existing, "utf-8"), "{}");
      });
    });

    suite("uninstallCommunityTemplate", () => {
      test("detects only existing unmarked community install candidates", async () => {
        const tm = makeManager();
        const templateDir = makeTempDir();
        tm.getTemplatesPathForScope = () => templateDir;
        const target = path.join(templateDir, "review.ctrlyoke.yaml");
        assert.strictEqual(
          await tm.hasUnmarkedCommunityInstallCandidate(
            "review",
            TEMPLATE_SCOPES.USER,
            "review.ctrlyoke.yaml"
          ),
          false
        );
        await fs.promises.writeFile(
          target,
          "_templateMeta:\n  name: Review\nsteps: []\n",
          "utf-8"
        );
        assert.strictEqual(
          await tm.hasUnmarkedCommunityInstallCandidate(
            "review",
            TEMPLATE_SCOPES.USER,
            "review.ctrlyoke.yaml"
          ),
          true
        );
        await fs.promises.writeFile(
          target,
          "_templateMeta:\n  communityInstallFile: review.ctrlyoke.yaml\nsteps: []\n",
          "utf-8"
        );
        assert.strictEqual(
          await tm.hasUnmarkedCommunityInstallCandidate(
            "review",
            TEMPLATE_SCOPES.USER,
            "review.ctrlyoke.yaml"
          ),
          false
        );
      });

      test("marks only a byte-identical legacy community template", async () => {
        const tm = makeManager();
        const templateDir = makeTempDir();
        tm.getTemplatesPathForScope = () => templateDir;
        const target = path.join(templateDir, "review.ctrlyoke.yaml");
        const content =
          "# Keep this author comment\n_templateMeta:\n  name: Review\nsteps: []\n";
        await fs.promises.writeFile(target, content, "utf-8");

        assert.strictEqual(
          await tm.markLegacyCommunityInstall(
            "review",
            TEMPLATE_SCOPES.USER,
            WORKFLOW_FILE_FORMATS.YAML,
            "review.ctrlyoke.yaml",
            content
          ),
          true
        );
        const marked = await fs.promises.readFile(target, "utf-8");
        assert.ok(marked.startsWith("# Keep this author comment\n"));
        assert.match(marked, /communityInstallFile: "review\.ctrlyoke\.yaml"/);
        await tm.uninstallCommunityTemplate("review", TEMPLATE_SCOPES.USER);
        await assert.rejects(fs.promises.stat(target));
      });

      test("leaves a differing unmarked template untouched", async () => {
        const tm = makeManager();
        const templateDir = makeTempDir();
        tm.getTemplatesPathForScope = () => templateDir;
        const target = path.join(templateDir, "review.ctrlyoke.yaml");
        const content = "_templateMeta:\n  name: User version\nsteps: []\n";
        await fs.promises.writeFile(target, content, "utf-8");
        assert.strictEqual(
          await tm.markLegacyCommunityInstall(
            "review",
            TEMPLATE_SCOPES.USER,
            WORKFLOW_FILE_FORMATS.YAML,
            "review.ctrlyoke.yaml",
            "_templateMeta:\n  name: Library version\nsteps: []\n"
          ),
          false
        );
        await assert.rejects(
          tm.uninstallCommunityTemplate("review", TEMPLATE_SCOPES.USER),
          /not recorded as a community install/
        );
        assert.strictEqual(
          await fs.promises.readFile(target, "utf-8"),
          content
        );
      });

      test("refuses an unmarked same-id template and deletes the exact marked file", async () => {
        const tm = makeManager();
        const templateDir = makeTempDir();
        tm.getTemplatesPathForScope = () => templateDir;
        const target = path.join(templateDir, "review.ctrlyoke.yaml");
        await fs.promises.writeFile(
          target,
          "_templateMeta:\n  name: User authored\nsteps: []\n",
          "utf-8"
        );
        await assert.rejects(
          tm.uninstallCommunityTemplate("review", TEMPLATE_SCOPES.USER),
          /not recorded as a community install/
        );
        assert.ok(await fs.promises.stat(target));
        await fs.promises.writeFile(
          target,
          "_templateMeta:\n  communityInstallFile: review.ctrlyoke.yaml\nsteps: []\n",
          "utf-8"
        );
        assert.strictEqual(
          await tm.uninstallCommunityTemplate("review", TEMPLATE_SCOPES.USER),
          target
        );
        await assert.rejects(fs.promises.stat(target));
      });
    });

    test("rejects a duplicate basename even when the formats differ", async () => {
      const tm = makeManager();
      const templateDir = makeTempDir();
      tm.getTemplatesPathForScope = () => templateDir;
      await fs.promises.writeFile(
        path.join(templateDir, "taken.ctrlyoke.json"),
        "{}",
        "utf-8"
      );

      await assert.rejects(
        tm.saveWorkflowAsTemplate(
          "taken",
          TEMPLATE_SCOPES.WORKSPACE,
          { steps: [] },
          WORKFLOW_FILE_FORMATS.YAML
        ),
        /Template already exists/
      );
    });
  });

  suite("workflow instantiation", () => {
    test("registers feature-driven-loop with a required description and default plan path", async () => {
      const tm = makeManager();
      tm.getBuiltInTemplatesPath = () =>
        path.resolve(__dirname, "../../templates/workflows");
      tm.getWorkspaceFolder = () => ({ uri: { fsPath: makeTempDir() } });

      const templates = await tm.getAvailableTemplates();
      const featureTemplate = templates.find(
        (template: { id: string }) => template.id === "feature-driven-loop"
      );
      const specTemplate = templates.find(
        (template: { id: string }) => template.id === "spec-driven-loop"
      );
      assert.ok(featureTemplate);
      assert.deepStrictEqual(
        featureTemplate.variables.map(
          (variable: {
            name: string;
            required?: boolean;
            default?: string;
          }) => [variable.name, variable.required, variable.default]
        ),
        [
          ["featureDescription", true, undefined],
          ["planDoc", undefined, ".ctrlyoke/plans/plan.md"],
          ["testCommand", undefined, "npm test"],
          ["orchestratorHarness", undefined, "claude-cli"],
          ["orchestratorModel", undefined, "opus"],
          ["implementerHarness", undefined, "claude-cli"],
          ["implementerModel", undefined, "sonnet"],
        ]
      );
      assert.strictEqual(
        specTemplate?.variables.find(
          (variable: { name: string }) => variable.name === "specFile"
        )?.required,
        true
      );

      const workflow = await tm.createWorkflow("feature-driven-loop", {
        featureDescription: "x",
      });
      assert.strictEqual(workflow.steps?.length, 2);
      assert.strictEqual(workflow.steps?.[0].name, "write-plan");
      assert.strictEqual(workflow.steps?.[0].agent, undefined);
      assert.strictEqual(
        workflow.steps?.[0].endCondition?.script,
        'node -e "process.exit(require(\'fs\').existsSync(process.argv[1])?0:1)" ".ctrlyoke/plans/plan.md"'
      );
      assert.strictEqual(workflow.steps?.[0].endCondition?.maxRetries, 2);
      assert.strictEqual(workflow.steps?.[0].endCondition?.onFail, "retry");
      assert.ok(workflow.steps?.[0].endCondition?.retryPrompt);
      assert.strictEqual(workflow.steps?.[1].name, "plan");
      assert.strictEqual(workflow.finalStep?.name, "review");
      assert.strictEqual(workflow.finalStep?.sessionId, 2);
      // Planning and review run on the orchestrator pair; the review resumes
      // the plan step's session, so they must share a harness. Queued steps
      // inherit the implementer pair from the workflow defaults.
      assert.strictEqual(workflow.harness, "claude-cli");
      assert.strictEqual(workflow.model, "sonnet");
      for (const step of [
        workflow.steps?.[0],
        workflow.steps?.[1],
        workflow.finalStep,
      ]) {
        assert.strictEqual(step?.harness, "claude-cli");
        assert.strictEqual(step?.model, "opus");
        assert.strictEqual(step?.executionMode, "interactive");
      }
      assert.strictEqual(workflow.executionMode, "headless");
      assert.ok(workflow.steps?.[1].prompt.includes("`npm test`"));
      assert.ok(workflow.finalStep?.prompt.includes("`npm test`"));
      assert.deepStrictEqual(
        workflow.conditions?.committed,
        BUILT_IN_CONDITION_PRESETS.committed
      );
      assert.ok(
        workflow.steps?.[1].prompt.includes("@.ctrlyoke/plans/plan.md")
      );
      assert.ok(
        workflow.finalStep?.prompt.includes("@.ctrlyoke/plans/plan.md")
      );

      await assert.rejects(
        tm.createWorkflow("feature-driven-loop", {}),
        /Missing required template variable\(s\): featureDescription/
      );
      await assert.rejects(
        tm.createWorkflow("spec-driven-loop", {}),
        /Missing required template variable\(s\): specFile/
      );
    });

    test("rejects missing, empty, and whitespace-only required variables by name", async () => {
      const tm = makeManager();
      tm.getTemplateContent = async () =>
        [
          "_templateMeta:",
          "  variables:",
          "    featureDescription:",
          "      required: true",
          "    specFile:",
          "      required: true",
          "steps:",
          "  - prompt: Build {featureDescription} from {file:specFile}",
        ].join("\n");

      await assert.rejects(
        tm.createWorkflow("custom:test", {}),
        /Missing required template variable\(s\): featureDescription, specFile/
      );
      await assert.rejects(
        tm.createWorkflow("custom:test", {
          featureDescription: "",
          specFile: "docs/spec.md",
        }),
        /Missing required template variable\(s\): featureDescription/
      );
      await assert.rejects(
        tm.createWorkflow("custom:test", {
          featureDescription: "  \t",
          specFile: "  ",
        }),
        /Missing required template variable\(s\): featureDescription, specFile/
      );
    });

    test("accepts a required variable's declared default when omitted", async () => {
      const tm = makeManager();
      tm.getTemplateContent = async () =>
        [
          "_templateMeta:",
          "  variables:",
          "    featureDescription:",
          "      required: true",
          "      default: Build the feature",
          "steps:",
          "  - prompt: '{featureDescription}'",
        ].join("\n");

      const workflow = await tm.createWorkflow("custom:test", {});
      assert.strictEqual(workflow.steps![0].prompt, "Build the feature");

      const whitespace = await tm.createWorkflow("custom:test", {
        featureDescription: "  ",
      });
      assert.strictEqual(whitespace.steps![0].prompt, "Build the feature");
    });

    test("leaves a bare @ for a blank optional file variable", async () => {
      const tm = makeManager();
      tm.getTemplateContent = async () =>
        ["steps:", "  - prompt: 'Spec: @{file:specFile}'"].join("\n");

      const workflow = await tm.createWorkflow("custom:test", {});
      assert.strictEqual(workflow.steps![0].prompt, "Spec: @");
    });

    test("fills absent optional variables while preserving defaults and retry placeholders", async () => {
      const tm = makeManager();
      tm.getTemplateContent = async () =>
        [
          "_templateMeta:",
          "  variables:",
          "    withDefault:",
          "      default: Authored default",
          "steps:",
          "  - prompt: 'Optional [{optional}], default [{withDefault}], retry [{stdout}]'",
        ].join("\n");

      const workflow = await tm.createWorkflow("custom:test", {});
      assert.strictEqual(
        workflow.steps![0].prompt,
        "Optional [], default [Authored default], retry [{stdout}]"
      );
    });

    test("preserves explicit allowEmpty blanks while defaulting absent and ordinary blank variables", async () => {
      const tm = makeManager();
      tm.getTemplateContent = async () =>
        [
          "_templateMeta:",
          "  variables:",
          "    intentional:",
          "      default: fallback",
          "      allowEmpty: true",
          "    ordinary:",
          "      default: fallback",
          "steps:",
          "  - prompt: 'intentional=[{intentional}], ordinary=[{ordinary}]'",
        ].join("\n");

      const blank = await tm.createWorkflow("custom:test", {
        intentional: "",
        ordinary: "",
      });
      assert.strictEqual(
        blank.steps![0].prompt,
        "intentional=[], ordinary=[fallback]"
      );
      const absent = await tm.createWorkflow("custom:test", {});
      assert.strictEqual(
        absent.steps![0].prompt,
        "intentional=[fallback], ordinary=[fallback]"
      );
    });

    test("refuses required and allowEmpty together", async () => {
      const tm = makeManager();
      tm.getTemplateContent = async () =>
        [
          "_templateMeta:",
          "  variables:",
          "    value:",
          "      required: true",
          "      allowEmpty: true",
          "steps:",
          "  - prompt: '{value}'",
        ].join("\n");
      await assert.rejects(
        tm.createWorkflow("custom:test", { value: "ok" }),
        /cannot be both required and allowEmpty/
      );
    });

    test("preserves multiline feature descriptions in simple-feature prompts", async () => {
      const tm = makeManager();
      const workspaceDir = makeTempDir();
      const featureDescription = "Add login page.\nIt should support OAuth.";
      tm.getWorkspaceFolder = () => ({ uri: { fsPath: workspaceDir } });
      tm.getTemplateContent = async (templateId: string) =>
        fs.promises.readFile(
          path.resolve(
            __dirname,
            "../../templates/workflows",
            `${templateId}.ctrlyoke.yaml`
          ),
          "utf-8"
        );

      const workflow = await tm.createWorkflow("simple-feature", {
        featureDescription,
      });

      assert.strictEqual(
        workflow.steps![0].prompt,
        `${featureDescription}\n\nCreate an implementation plan for this feature. Identify all files that need changes and outline the approach.\n`
      );
    });

    test("preserves Windows paths and quotes in fix-tests commands", async () => {
      const tm = makeManager();
      const workspaceDir = makeTempDir();
      tm.getWorkspaceFolder = () => ({ uri: { fsPath: workspaceDir } });
      tm.getTemplateContent = async (templateId: string) =>
        fs.promises.readFile(
          path.resolve(
            __dirname,
            "../../templates/workflows",
            `${templateId}.ctrlyoke.yaml`
          ),
          "utf-8"
        );

      for (const testCommand of [
        ".\\tools\\run.cmd",
        ".\\scripts\\test.ps1",
        'npm test -- --grep "auth"',
      ]) {
        const workflow = await tm.createWorkflow("fix-tests", {
          testCommand,
        });
        const step = workflow.steps![0];

        assert.strictEqual(step.endCondition?.script, testCommand);
        assert.ok(step.prompt.includes(testCommand));
      }
    });

    test("declares only variables each bundled template's body uses", () => {
      const tm = makeManager();
      const workflowsDirectory = path.resolve(
        __dirname,
        "../../templates/workflows"
      );
      for (const fileName of fs
        .readdirSync(workflowsDirectory)
        .filter((name) => name.endsWith(".ctrlyoke.yaml"))) {
        const content = fs.readFileSync(
          path.join(workflowsDirectory, fileName),
          "utf-8"
        );
        const extracted = new Set(
          tm.extractVariables(content).map((v: { name: string }) => v.name)
        );
        for (const name of Object.keys(
          tm.parseTemplateMeta(content).variables
        )) {
          assert.ok(
            extracted.has(name),
            `${fileName} declares ${name} in _templateMeta but never uses it`
          );
        }
      }
    });

    // A step whose agent is missing only logs a warning and runs without its
    // instructions, so a dangling name in a built-in would fail silently.
    // Checked against the source agents: a removed agent can linger in out/.
    test("names only agents that ship with ctrlyoke", () => {
      const workflowsDirectory = path.resolve(
        __dirname,
        "../../templates/workflows"
      );
      const agentsDirectory = path.resolve(
        __dirname,
        "../../../src/templates/agents"
      );
      for (const fileName of fs
        .readdirSync(workflowsDirectory)
        .filter((name) => name.endsWith(".ctrlyoke.yaml"))) {
        const workflow = jsYaml.load(
          fs.readFileSync(path.join(workflowsDirectory, fileName), "utf-8")
        ) as {
          steps?: Array<{
            agent?: string;
            parallel?: Array<{ agent?: string }>;
          }>;
          finalStep?: { agent?: string };
        };
        const agents = [
          ...(workflow.steps ?? []).flatMap((step) => [
            step.agent,
            ...(step.parallel ?? []).map((member) => member.agent),
          ]),
          workflow.finalStep?.agent,
        ].filter((agent): agent is string => agent !== undefined);
        for (const agent of agents) {
          assert.ok(
            fs.existsSync(path.join(agentsDirectory, `${agent}.agent.md`)),
            `${fileName} names agent ${agent}, which is not bundled`
          );
        }
      }
    });

    for (const templateId of ["bug-hunt-loop", "bug-drain-loop"]) {
      test(`substitutes the bug directories and harnesses in ${templateId}`, async () => {
        const tm = makeManager();
        const workspaceDir = makeTempDir();
        tm.getWorkspaceFolder = () => ({ uri: { fsPath: workspaceDir } });
        tm.getTemplateContent = async (id: string) =>
          fs.promises.readFile(
            path.resolve(
              __dirname,
              "../../templates/workflows",
              `${id}.ctrlyoke.yaml`
            ),
            "utf-8"
          );

        const workflow = await tm.createWorkflow(templateId, {
          bugBacklogDir: "dev/bugs/backlog",
          bugImplementedDir: "dev/bugs/implemented",
          testCommand: "make check",
          fixerHarness: "opencode-cli",
          fixerModel: "opencode/big-pickle",
        });
        const prompt: string = workflow.finalStep!.prompt;

        assert.deepStrictEqual(workflow.steps, []);
        assert.strictEqual(workflow.harness, "opencode-cli");
        assert.strictEqual(workflow.model, "opencode/big-pickle");
        assert.strictEqual(workflow.finalStep!.harness, "claude-cli");
        assert.strictEqual(workflow.finalStep!.model, "opus");
        assert.deepStrictEqual(workflow.finalStep!.mcpServers, ["ctrlyoke"]);
        assert.ok(prompt.includes("dev/bugs/backlog"));
        assert.ok(prompt.includes("dev/bugs/implemented"));
        assert.ok(prompt.includes("`make check`"));
        assert.ok(!/\{[a-z][a-zA-Z0-9]*\}/.test(prompt), prompt);
      });
    }

    test("runs spec-driven-loop's orchestrator and queued steps on their own harnesses", async () => {
      const tm = makeManager();
      const workspaceDir = makeTempDir();
      tm.getWorkspaceFolder = () => ({ uri: { fsPath: workspaceDir } });
      tm.getBuiltInTemplatesPath = () =>
        path.resolve(__dirname, "../../templates/workflows");

      const templates = await tm.getAvailableTemplates();
      const specTemplate = templates.find(
        (template: { id: string }) => template.id === "spec-driven-loop"
      );
      assert.deepStrictEqual(
        specTemplate?.variables.map(
          (variable: { name: string; harness?: string; default?: string }) => [
            variable.name,
            variable.harness,
            variable.default,
          ]
        ),
        [
          ["specFile", undefined, undefined],
          ["testCommand", undefined, "npm test"],
          ["orchestratorHarness", undefined, "claude-cli"],
          ["orchestratorModel", "orchestratorHarness", "opus"],
          ["implementerHarness", undefined, "claude-cli"],
          ["implementerModel", "implementerHarness", "sonnet"],
          ["laneSetup", undefined, "npm ci"],
        ]
      );

      const workflow = await tm.createWorkflow("spec-driven-loop", {
        specFile: "docs/spec.md",
        testCommand: "make check",
        orchestratorHarness: "codex-cli",
        orchestratorModel: "gpt-6-luna",
        implementerHarness: "opencode-cli",
        implementerModel: "opencode/big-pickle",
      });

      assert.strictEqual(workflow.harness, "opencode-cli");
      assert.strictEqual(workflow.model, "opencode/big-pickle");
      assert.strictEqual(workflow.steps?.[0].harness, "codex-cli");
      assert.strictEqual(workflow.steps?.[0].model, "gpt-6-luna");
      assert.strictEqual(workflow.finalStep?.harness, "codex-cli");
      assert.strictEqual(workflow.finalStep?.model, "gpt-6-luna");
      assert.strictEqual(workflow.finalStep?.sessionId, 1);

      assert.strictEqual(workflow.executionMode, "headless");
      assert.strictEqual(workflow.steps?.[0].executionMode, "interactive");
      assert.strictEqual(workflow.finalStep?.executionMode, "interactive");
      assert.ok(workflow.steps?.[0].prompt.includes("`make check`"));
      assert.ok(workflow.finalStep?.prompt.includes("`make check`"));
      assert.deepStrictEqual(
        workflow.conditions?.committed,
        BUILT_IN_CONDITION_PRESETS.committed
      );
    });

    // The orchestrator queues parallel work as lanes from this preset; the
    // setup command comes from laneSetup; an explicitly blank value disables
    // setup because this variable opts in to allowEmpty.
    test("declares spec-driven-loop's lane worktree preset from laneSetup", async () => {
      const tm = makeManager();
      tm.getWorkspaceFolder = () => ({ uri: { fsPath: makeTempDir() } });
      tm.getBuiltInTemplatesPath = () =>
        path.resolve(__dirname, "../../templates/workflows");
      const lane = { mode: "managed", merge: true };

      for (const [laneSetup, setup] of [
        [undefined, "npm ci"],
        ["", ""],
        ["pnpm install --frozen-lockfile", "pnpm install --frozen-lockfile"],
      ] as const) {
        const workflow = await tm.createWorkflow("spec-driven-loop", {
          specFile: "docs/spec.md",
          ...(laneSetup === undefined ? {} : { laneSetup }),
        });
        assert.deepStrictEqual(workflow.worktreePresets, {
          lane: { ...lane, setup },
        });
        assert.strictEqual(workflow.worktree, undefined);
      }
    });

    // Large Spec Loop keeps no session between passes: every pass is a fresh
    // headless orchestrator, and the spec's Progress section carries the plan.
    test("runs large-spec-loop as fresh headless final-step passes", async () => {
      const tm = makeManager();
      tm.getWorkspaceFolder = () => ({ uri: { fsPath: makeTempDir() } });
      tm.getBuiltInTemplatesPath = () =>
        path.resolve(__dirname, "../../templates/workflows");

      const workflow = await tm.createWorkflow("large-spec-loop", {
        specFile: "docs/spec.md",
        testCommand: "make check",
        orchestratorHarness: "codex-cli",
        orchestratorModel: "gpt-6-luna",
        implementerHarness: "opencode-cli",
        implementerModel: "opencode/big-pickle",
      });
      const finalStep = workflow.finalStep!;

      assert.deepStrictEqual(workflow.steps, []);
      assert.strictEqual(workflow.harness, "opencode-cli");
      assert.strictEqual(workflow.model, "opencode/big-pickle");
      assert.strictEqual(workflow.executionMode, "headless");
      assert.strictEqual(finalStep.harness, "codex-cli");
      assert.strictEqual(finalStep.model, "gpt-6-luna");
      assert.strictEqual(finalStep.executionMode, undefined);
      assert.strictEqual(finalStep.resumeSession, false);
      assert.strictEqual(finalStep.sessionId, undefined);
      assert.strictEqual(finalStep.priorContext, "finalStepPrevious");
      assert.deepStrictEqual(finalStep.mcpServers, ["ctrlyoke"]);
      assert.ok(finalStep.prompt.includes("@docs/spec.md"));
      assert.ok(finalStep.prompt.includes("`make check`"));
      assert.ok(
        !/\{[a-z][a-zA-Z0-9]*\}/.test(finalStep.prompt),
        finalStep.prompt
      );
    });

    // Large Spec Loop and Bug Hunt Loop turn the usage guard on with a fixed
    // threshold. Templates have no number-typed variable, so the block is
    // written into the file; it must still survive instantiation and schema
    // validation.
    for (const templateId of ["large-spec-loop", "bug-hunt-loop"]) {
      test(`${templateId} instantiates with the usage guard on`, async () => {
        const tm = makeManager();
        tm.getWorkspaceFolder = () => ({ uri: { fsPath: makeTempDir() } });
        tm.getBuiltInTemplatesPath = () =>
          path.resolve(__dirname, "../../templates/workflows");

        const workflow = await tm.createWorkflow(templateId, {
          specFile: "docs/spec.md",
          bugBacklogDir: "bugs/backlog",
          bugImplementedDir: "bugs/implemented",
        });

        assert.deepStrictEqual(workflow.usageGuard, {
          pauseAtPercentUsed: 95,
          resumeAtReset: true,
        });
      });
    }

    // Each loop commits per step, but the clean-tree gate is never
    // workflow-level: parallel steps share one working tree, so an inherited
    // gate would fail a member on its sibling's unfinished edits. The steps
    // that never run alongside others (plan, review, final step) reference the
    // built-in `committed` preset: they may legitimately change nothing. The
    // orchestrator attaches `made-commits` to queued steps that must change
    // code. Each loop copies those built-ins into its own `conditions`, so
    // the references resolve to the built-in conditions. Every loop's first
    // step uses the built-in `clean-tree` pre-condition, so the gate never
    // pushes an agent to commit someone else's changes.
    const LOOP_TEMPLATE_DIRECTORIES = {
      builtIn: path.resolve(__dirname, "../../../src/templates/workflows"),
      workspace: path.resolve(__dirname, "../../../.ctrlyoke/templates"),
    } as const;
    const LOOP_TEMPLATES = [
      { source: "builtIn", id: "bug-drain-loop", gated: ["drain-backlog"] },
      { source: "builtIn", id: "bug-hunt-loop", gated: ["hunt-bugs"] },
      { source: "builtIn", id: "large-spec-loop", gated: ["next-round"] },
      {
        source: "builtIn",
        id: "feature-driven-loop",
        gated: ["plan", "review"],
      },
      { source: "builtIn", id: "spec-driven-loop", gated: ["plan", "review"] },
      { source: "workspace", id: "bug-drain-loop", gated: ["drain-backlog"] },
      { source: "workspace", id: "bug-hunt-loop", gated: ["hunt-bugs"] },
      { source: "workspace", id: "smell-hunt-loop", gated: ["hunt-smells"] },
      { source: "workspace", id: "yoke-driven-loop", gated: ["next-round"] },
    ] as const;
    const isCommittedReference = (condition: unknown): boolean =>
      typeof condition === "object" &&
      condition !== null &&
      "use" in condition &&
      condition.use === "committed";
    for (const { source, id, gated } of LOOP_TEMPLATES) {
      test(`loads ${source} ${id} with the built-in committed, made-commits and clean-tree presets`, async () => {
        const tm = makeManager();
        tm.getWorkspaceFolder = () => ({ uri: { fsPath: makeTempDir() } });
        const directory = LOOP_TEMPLATE_DIRECTORIES[source];
        tm.getTemplateContent = async () =>
          fs.promises.readFile(
            path.join(directory, `${id}.ctrlyoke.yaml`),
            "utf-8"
          );

        const authored = jsYaml.load(
          await fs.promises.readFile(
            path.join(directory, `${id}.ctrlyoke.yaml`),
            "utf-8"
          )
        ) as { _templateMeta: { conditions: string[] } };
        assert.deepStrictEqual(authored._templateMeta.conditions, [
          "committed",
          "made-commits",
          "clean-tree",
        ]);

        const workflow = await tm.createWorkflow(id, {
          specFile: "docs/spec.md",
          featureDescription: "x",
        });
        // Shipped templates must load clean: a schema warning here means the
        // template teaches something the schema no longer accepts.
        assert.deepStrictEqual((workflow as ParsedPromptFile).warnings, []);
        // Every loop declares the three presets its steps and orchestrator use.
        for (const name of [
          "committed",
          "made-commits",
          "clean-tree",
        ] as const) {
          assert.deepStrictEqual(
            workflow.conditions?.[name],
            BUILT_IN_CONDITION_PRESETS[name],
            name
          );
        }
        assert.strictEqual(workflow.endCondition, undefined);

        // The start-of-run check is the built-in preset, not a hand-written
        // copy of `git status --porcelain`.
        const firstStep = workflow.steps?.[0] ?? workflow.finalStep!;
        assert.deepStrictEqual(firstStep.preCondition, { use: "clean-tree" });

        const allSteps = [...(workflow.steps ?? []), workflow.finalStep!];
        assert.deepStrictEqual(
          allSteps
            .filter((step) => isCommittedReference(step.endCondition))
            .map((step) => step.name),
          gated
        );
        // The resolver copies the preset's condition fields and fills in an
        // empty `env` on the resolved condition.
        const expectedCondition = {
          ...presetConditionFields(BUILT_IN_CONDITION_PRESETS.committed),
          env: {},
        };
        for (const step of allSteps) {
          if (!isCommittedReference(step.endCondition)) continue;
          const resolved = resolveExecutionProperties(step, workflow, {
            defaults: createExecutionDefaults(),
            hostCanProvidePty: false,
          });
          assert.deepStrictEqual(
            resolved.properties.endCondition,
            expectedCondition,
            step.name
          );
          assert.strictEqual(
            resolved.properties.unresolvedConditions,
            undefined,
            step.name
          );
        }
      });
    }

    test("keeps dollar replacement tokens literal in prompt and script values", async () => {
      const tm = makeManager();
      const workspaceDir = makeTempDir();
      const input = "echo $& and $$5";
      tm.getWorkspaceFolder = () => ({ uri: { fsPath: workspaceDir } });
      tm.getTemplateContent = async () =>
        [
          "_templateMeta:",
          "  variables:",
          "    testCommand:",
          "      type: text",
          "steps:",
          '  - prompt: "{testCommand}"',
          "    endCondition:",
          '      script: "{testCommand}"',
          "      expected: pass",
        ].join("\n");

      const workflow = await tm.createWorkflow("dollar-values", {
        testCommand: input,
      });

      assert.strictEqual(workflow.steps![0].prompt, input);
      assert.strictEqual(workflow.steps![0].endCondition?.script, input);
    });

    test("keeps the shared execution-property list aligned with the schema", () => {
      const schema = JSON.parse(
        fs.readFileSync(
          path.join(__dirname, "..", "..", "schemas", "workflow-schema.json"),
          "utf-8"
        )
      );
      const schemaKeys = Object.keys(
        schema.$defs.executionProperties.properties
      ).sort();

      assert.deepStrictEqual(schemaKeys, [...EXECUTION_PROPERTY_KEYS].sort());
    });

    test("propagates every authoring property defined by the workflow schema", async () => {
      const tm = makeManager();
      const workspaceDir = makeTempDir();
      const executionProperties = {
        harness: "codex-cli",
        model: "gpt-test",
        executionMode: "headless",
        agent: "reviewer",
        skills: ["schema-audit"],
        resumeSession: true,
        mcpServers: [
          {
            id: "stdio-server",
            command: "node",
            args: ["server.js"],
            env: { MODE: "test" },
            autoApprove: ["read"],
          },
          {
            id: "remote-server",
            url: "https://example.test/mcp",
            transport: "sse",
            headers: { Authorization: "Bearer test" },
            autoApprove: true,
          },
        ],
        hooks: [{ event: "stop", command: "echo stop", timeoutSec: 5 }],
        sessionId: "schema-session",
        endCondition: {
          script: "npm test",
          expected: "ok",
          compareSource: "stdout",
          timeoutSec: 1,
          maxRetries: 2,
          retryPrompt: "retry $endCondition:stdout",
          passRetryPrompt: "pass $endCondition:stdout",
          resumeSessionOnRetry: false,
          onPass: "retry",
          onFail: "continue",
        },
        preCondition: {
          script: "npm run precheck",
          compareSource: "exitCode",
          expected: "0",
          timeoutSec: 0.5,
          onPass: "continue",
          onFail: "skipPrompt",
        },
        priorContext: [1],
        additionalArgs: "--effort high",
        toolPermissions: {
          mode: "custom",
          allowedTools: ["read"],
          deniedTools: ["write"],
        },
        errorBehavior: {
          onError: "retry",
          maxRetries: 3,
          retryDelaySec: 0.025,
        },
      };
      const runtime = {
        startedAt: 1,
        completedAt: 2,
        terminalStatus: "completed",
        retryCount: 1,
        failureKind: "unknown",
        failureMessage: "old run",
      };
      const promptStep = {
        type: "prompt",
        name: "Prompt step",
        enabled: false,
        color: "#A1b2C3",
        prompt: "Build {feature}",
        ...executionProperties,
        _runtime: runtime,
      };
      const scriptStep = {
        type: "script",
        name: "Script step",
        enabled: false,
        color: "#123456",
        executionMode: "interactive",
        script: "npm run verify",
        compareSource: "stderr",
        expected: "warning",
        timeoutSec: 2,
        errorBehavior: executionProperties.errorBehavior,
        onPass: "stopWorkflow",
        onFail: "continue",
        _runtime: runtime,
      };
      const finalStep = {
        ...promptStep,
        name: "Final prompt",
        enabled: true,
        prompt: "Finish {feature}",
      };
      const template = {
        _templateMeta: {
          name: "Schema audit",
          description: "Exercises every template metadata property",
          variables: {
            feature: {
              type: "select",
              fileFilter: ["**/*.md"],
              options: ["audit", "verify"],
              autoFillFilename: true,
              description: "Feature name",
              default: "audit",
              multiline: true,
            },
          },
        },
        ...executionProperties,
        vars: { branch: "main" },
        steps: [promptStep, scriptStep],
        finalStep,
        originalFile: "old.ctrlyoke.yaml",
        workflowName: "Old workflow",
        startedAt: 1,
        _runtime: { currentIndex: 1, executionState: "completed" },
      };

      tm.getWorkspaceFolder = () => ({ uri: { fsPath: workspaceDir } });
      tm.getTemplateContent = async () => jsYaml.dump(template);

      const workflow = await tm.createWorkflow("schema-audit", {
        feature: "verify",
      });

      const expectedPrompt = {
        type: "prompt",
        name: "Prompt step",
        enabled: false,
        color: "#A1b2C3",
        prompt: "Build verify",
        ...executionProperties,
      };
      const expectedScript = {
        type: "script",
        name: "Script step",
        enabled: false,
        color: "#123456",
        executionMode: "interactive",
        script: "npm run verify",
        compareSource: "stderr",
        expected: "warning",
        timeoutSec: 2,
        errorBehavior: executionProperties.errorBehavior,
        onPass: "stopWorkflow",
        onFail: "continue",
      };
      assert.deepStrictEqual(workflow, {
        schemaVersion: 2,
        ...executionProperties,
        vars: { branch: "main" },
        steps: [expectedPrompt, expectedScript],
        finalStep: {
          ...expectedPrompt,
          name: "Final prompt",
          enabled: true,
          prompt: "Finish verify",
        },
      });
      assert.ok(!("_templateMeta" in workflow));
      assert.ok(!("_runtime" in workflow));
      assert.ok(!("originalFile" in workflow));
      assert.ok(!("workflowName" in workflow));
      assert.ok(!("startedAt" in workflow));
      assert.ok(!("_runtime" in workflow.steps![0]));
      assert.ok(!("_runtime" in workflow.steps![1]));
      assert.ok(!("_runtime" in workflow.finalStep!));
    });
  });
});

suite("Template built-in conditions and variable order", () => {
  test("copies built-ins, preserves authored overrides, and rejects unknown names", async () => {
    const tm = makeManager();
    const template: any = {
      schemaVersion: 2,
      _templateMeta: { conditions: ["committed"] },
      steps: [{ prompt: "hello" }],
    };
    tm.getTemplateContent = async () => JSON.stringify(template);
    const first = await tm.createWorkflow("test", {});
    assert.strictEqual(
      first.conditions.committed.script,
      "git status --porcelain 2>&1"
    );
    first.conditions.committed.script = "changed";
    const second = await tm.createWorkflow("test", {});
    assert.strictEqual(
      second.conditions.committed.script,
      "git status --porcelain 2>&1"
    );
    template.conditions = {
      committed: { usedAs: "endCondition", script: "echo authored" },
    };
    assert.strictEqual(
      (await tm.createWorkflow("test", {})).conditions.committed.script,
      "echo authored"
    );
    template._templateMeta.conditions = ["missing"];
    await assert.rejects(
      tm.createWorkflow("test", {}),
      /Unknown built-in condition preset: missing/
    );
  });

  test("copies step built-ins, honors authored presets, and rejects unknown names", async () => {
    const tm = makeManager();
    const template: any = {
      schemaVersion: 2,
      _templateMeta: { stepPresets: ["fix-tests"] },
      steps: [{ prompt: "hello" }],
    };
    tm.getTemplateContent = async () => JSON.stringify(template);
    const first = await tm.createWorkflow("test", {});
    assert.match(first.stepPresets["fix-tests"].step.prompt, /project's tests/);
    first.stepPresets["fix-tests"].step.prompt = "changed";
    assert.match(
      (await tm.createWorkflow("test", {})).stepPresets["fix-tests"].step
        .prompt,
      /project's tests/
    );
    template.stepPresets = { "fix-tests": { step: { prompt: "authored" } } };
    assert.strictEqual(
      (await tm.createWorkflow("test", {})).stepPresets["fix-tests"].step
        .prompt,
      "authored"
    );
    template._templateMeta.stepPresets = ["missing"];
    await assert.rejects(
      tm.createWorkflow("test", {}),
      /Unknown built-in step preset: missing/
    );
  });

  test("resolves a reference to a copied built-in step preset", async () => {
    const tm = makeManager();
    tm.getTemplateContent = async () =>
      JSON.stringify({
        schemaVersion: 2,
        _templateMeta: { stepPresets: ["fix-tests"] },
        steps: [{ preset: "fix-tests" }],
      });
    const workflow = await tm.createWorkflow("test", {});
    const stored = collapseLinkedSteps(workflow);
    assert.deepStrictEqual(stored.steps[0], { preset: "fix-tests" });
    const expanded = expandStepPresetReferences(stored);
    assert.match(expanded.steps[0].prompt, /project's tests/);
  });

  test("copies worktree built-ins, honors authored presets, and rejects unknown names", async () => {
    const tm = makeManager();
    const template: any = {
      schemaVersion: 2,
      _templateMeta: { worktreePresets: ["isolated", "merge-back"] },
      steps: [{ prompt: "hello" }],
    };
    tm.getTemplateContent = async () => JSON.stringify(template);
    const first = await tm.createWorkflow("test", {});
    assert.deepStrictEqual(first.worktreePresets, {
      isolated: { mode: "managed" },
      "merge-back": { mode: "managed", merge: true },
    });
    first.worktreePresets.isolated.mode = "changed";
    assert.deepStrictEqual(
      (await tm.createWorkflow("test", {})).worktreePresets.isolated,
      { mode: "managed" }
    );
    template.worktreePresets = { isolated: { mode: "named", branch: "mine" } };
    assert.deepStrictEqual(
      (await tm.createWorkflow("test", {})).worktreePresets.isolated,
      template.worktreePresets.isolated
    );
    template._templateMeta.worktreePresets = ["missing"];
    await assert.rejects(
      tm.createWorkflow("test", {}),
      /Unknown built-in worktree preset: missing/
    );
  });

  test("puts declared variables first in declaration order", () => {
    const tm = makeManager();
    const extracted = tm.extractVariables("{third} {first} {fourth} {second}");
    const merged = tm.mergeVariablesWithMeta(
      extracted,
      { second: {}, first: {}, unused: {} },
      "test"
    );
    assert.deepStrictEqual(
      merged.map((v: { name: string }) => v.name),
      ["second", "first", "third", "fourth"]
    );
  });
});

suite("Template placeholders inside step presets", () => {
  const mergeBranch = {
    params: { branch: { description: "Branch to merge" } },
    step: {
      name: "Merge {branch}",
      prompt: "Merge {branch} and fix conflicts",
    },
  };

  function variableNames(tm: any, template: unknown): string[] {
    return tm
      .extractTemplateVariables(JSON.stringify(template))
      .map((v: { name: string }) => v.name);
  }

  test("a declared preset param is neither a variable nor substituted", async () => {
    const tm = makeManager();
    const template = {
      schemaVersion: 2,
      steps: [{ prompt: "hello" }],
      stepPresets: { "merge-branch": mergeBranch },
    };
    tm.getTemplateContent = async () => JSON.stringify(template);
    assert.deepStrictEqual(variableNames(tm, template), []);
    const workflow: any = await tm.createWorkflow("test", { branch: "dev" });
    const step = workflow.stepPresets["merge-branch"].step;
    assert.strictEqual(step.name, "Merge {branch}");
    assert.strictEqual(step.prompt, "Merge {branch} and fix conflicts");
  });

  test("substitutes reference params while preserving declared preset params", async () => {
    const tm = makeManager();
    const template = {
      schemaVersion: 2,
      steps: [{ preset: "review", params: { area: "{area}" } }],
      stepPresets: {
        review: {
          params: { area: { description: "Area to review" } },
          step: { prompt: "Review {area}" },
        },
      },
    };
    tm.getTemplateContent = async () => JSON.stringify(template);
    assert.deepStrictEqual(variableNames(tm, template), ["area"]);
    const workflow = await tm.createWorkflow("test", { area: "auth" });
    const stored = collapseLinkedSteps(workflow);
    assert.deepStrictEqual(stored.steps[0], {
      preset: "review",
      params: { area: "auth" },
    });
    assert.strictEqual(
      workflow.stepPresets.review.step.prompt,
      "Review {area}"
    );
    assert.strictEqual(
      expandStepPresetReferences(stored).steps[0].prompt,
      "Review auth"
    );
  });

  test("an undeclared placeholder in a preset is a template variable", async () => {
    const tm = makeManager();
    const template = {
      schemaVersion: 2,
      steps: [{ prompt: "hello" }],
      stepPresets: {
        "merge-branch": {
          ...mergeBranch,
          step: { prompt: "Merge {branch}, then run {testCommand}" },
        },
      },
    };
    tm.getTemplateContent = async () => JSON.stringify(template);
    assert.deepStrictEqual(variableNames(tm, template), ["testCommand"]);
    const workflow: any = await tm.createWorkflow("test", {
      testCommand: "npm test",
    });
    assert.strictEqual(
      workflow.stepPresets["merge-branch"].step.prompt,
      "Merge {branch}, then run npm test"
    );
  });

  test("the same name is a variable outside the preset and kept inside it", async () => {
    const tm = makeManager();
    const template = {
      schemaVersion: 2,
      steps: [{ prompt: "Check out {file:branch}" }],
      stepPresets: { "merge-branch": mergeBranch },
    };
    tm.getTemplateContent = async () => JSON.stringify(template);
    const variables = (tm as any).extractTemplateVariables(
      JSON.stringify(template)
    );
    assert.deepStrictEqual(
      variables.map((v: { name: string; type?: string }) => [v.name, v.type]),
      [["branch", "file"]]
    );
    const workflow: any = await tm.createWorkflow("test", { branch: "dev" });
    assert.strictEqual(workflow.steps[0].prompt, "Check out dev");
    assert.strictEqual(
      workflow.stepPresets["merge-branch"].step.prompt,
      "Merge {branch} and fix conflicts"
    );
  });

  test("applies inside a preset of a multi-step inline definition", async () => {
    const tm = makeManager();
    const template = {
      schemaVersion: 2,
      steps: [
        {
          type: "workflow",
          workflow: {
            steps: [{ prompt: "child {topic}" }, { prompt: "second" }],
            stepPresets: { "merge-branch": mergeBranch },
          },
        },
      ],
    };
    tm.getTemplateContent = async () => JSON.stringify(template);
    assert.deepStrictEqual(variableNames(tm, template), ["topic"]);
    const workflow: any = await tm.createWorkflow("test", {
      topic: "auth",
      branch: "dev",
    });
    const inline = workflow.steps[0].workflow;
    assert.strictEqual(inline.steps[0].prompt, "child auth");
    assert.strictEqual(
      inline.stepPresets["merge-branch"].step.prompt,
      "Merge {branch} and fix conflicts"
    );
  });

  test("built-ins named in _templateMeta keep their params intact", async () => {
    const tm = makeManager();
    const template = {
      schemaVersion: 2,
      _templateMeta: { stepPresets: ["merge-branch"] },
      steps: [{ prompt: "hello" }],
    };
    tm.getTemplateContent = async () => JSON.stringify(template);
    assert.deepStrictEqual(variableNames(tm, template), []);
    const workflow: any = await tm.createWorkflow("test", { branch: "dev" });
    assert.strictEqual(
      workflow.stepPresets["merge-branch"].step.name,
      "Merge {branch}"
    );
  });
});
