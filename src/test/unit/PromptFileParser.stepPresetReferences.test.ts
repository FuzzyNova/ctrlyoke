import * as assert from "assert";
import { suite, test } from "mocha";
import { stringify as stringifyYaml } from "yaml";
import { PromptFileParser } from "../../core/PromptFileParser";
import { buildAuthoredWorkflow } from "../../core/WorkflowStepSanitizer";
import type { PresetLink } from "../../types/CtrlYokeTypes";
import {
  COMPATIBILITY_DIAGNOSTIC_SEVERITIES,
  CTRLYOKE_FILE_KINDS,
  WORKFLOW_VALIDATION_WARNING_CODES,
} from "../../types/DashboardConstants";
import {
  CURRENT_SCHEMA_VERSIONS,
  PERSISTED_STORES,
} from "../../utils/PersistedSchemaGuard";

type Json = Record<string, any>;

/** A workflow file with a linked step in every placement. */
function authored(): Json {
  return {
    stepPresets: {
      changelog: {
        params: { area: { description: "What changed" } },
        step: {
          name: "Changelog ({area})",
          prompt: "Add a CHANGELOG entry for the {area} change, then commit.",
        },
      },
      review: { step: { prompt: "Review the diff." } },
    },
    steps: [
      { prompt: "Implement the parser change." },
      { preset: "changelog", params: { area: "parser" } },
      {
        // Spelled out: Save writes a parallel group's default `failFast`.
        failFast: true,
        parallel: [
          { preset: "review", name: "Review A" },
          { prompt: "Write the docs." },
        ],
      },
      {
        type: "workflow",
        workflow: {
          stepPresets: {
            review: { step: { prompt: "Review the inline change." } },
          },
          steps: [{ prompt: "Inline work." }, { preset: "review" }],
        },
      },
      {
        type: "workflow",
        workflow: {
          preset: "changelog",
          params: { area: "CLI" },
          worktree: { mode: "managed" },
        },
      },
    ],
    finalStep: { preset: "review", enabled: false },
  };
}

async function parseYaml(document: Json) {
  const parser = new PromptFileParser();
  const parsed = await parser.parsePromptFileContent(
    "/virtual/linked.ctrlyoke.yaml",
    Buffer.from(stringifyYaml(document), "utf8")
  );
  assert.ok(parsed, String(parser.lastParseError ?? "parse failed"));
  return parsed as unknown as Json;
}

const link = (step: Json): PresetLink => step.presetLink;

suite("PromptFileParser step preset references", () => {
  test("loads every placement as an expanded linked step", async () => {
    const parsed = await parseYaml(authored());
    const steps: Json[] = parsed.steps;
    assert.strictEqual(
      parsed.warnings.length,
      0,
      JSON.stringify(parsed.warnings)
    );
    assert.strictEqual(
      steps[1].prompt,
      "Add a CHANGELOG entry for the parser change, then commit."
    );
    assert.strictEqual(steps[1].name, "Changelog (parser)");
    assert.strictEqual(link(steps[1]).preset, "changelog");
    // The parallel group is flattened as usual; its linked member keeps its marker.
    assert.deepStrictEqual(parsed.parallelGroups.length, 1);
    assert.strictEqual(steps[2].prompt, "Review the diff.");
    assert.strictEqual(steps[2].name, "Review A");
    assert.ok(link(steps[2]));
    // A multi-step inline definition uses its own map.
    assert.strictEqual(
      steps[4].workflow.steps[1].prompt,
      "Review the inline change."
    );
    // A single-step inline root uses the containing map.
    assert.strictEqual(
      steps[5].workflow.prompt,
      "Add a CHANGELOG entry for the CLI change, then commit."
    );
    assert.strictEqual(parsed.finalStep.prompt, "Review the diff.");
    assert.strictEqual(parsed.finalStep.enabled, false);
  });

  test("Save writes every linked step back as its reference", async () => {
    const parsed = await parseYaml(authored());
    const saved = buildAuthoredWorkflow(parsed);
    assert.deepStrictEqual(saved, {
      schemaVersion:
        CURRENT_SCHEMA_VERSIONS[PERSISTED_STORES.WORKFLOW_DEFINITION],
      ...authored(),
    });
  });

  test("Save writes an edited linked step in full", async () => {
    const parsed = await parseYaml(authored());
    parsed.steps[1].prompt = "Edited.";
    const saved = buildAuthoredWorkflow(parsed) as Json;
    assert.deepStrictEqual(saved.steps[1], {
      name: "Changelog (parser)",
      prompt: "Edited.",
    });
    assert.ok(!JSON.stringify(saved).includes("presetLink"));
  });

  test("a file child uses its own file's map", async () => {
    const child = await parseYaml({
      stepPresets: { review: { step: { prompt: "Child review." } } },
      steps: [{ preset: "review" }],
    });
    assert.strictEqual(child.steps[0].prompt, "Child review.");
  });

  test("an unresolved reference loads as an unfinished step and saves unchanged", async () => {
    const document = {
      stepPresets: authored().stepPresets,
      steps: [
        { prompt: "First." },
        { preset: "nowhere", name: "Lost" },
        { preset: "changelog" },
      ],
    };
    const parsed = await parseYaml(document);
    assert.strictEqual(parsed.steps[1].prompt, "");
    assert.ok(link(parsed.steps[1]).unresolved);
    assert.ok(link(parsed.steps[2]).unresolved);
    assert.ok(
      parsed.warnings.some(
        (warning: Json) => warning.propertyPointer === "/steps/1"
      ),
      JSON.stringify(parsed.warnings)
    );
    const { schemaVersion: _version, ...saved } = buildAuthoredWorkflow(parsed);
    assert.deepStrictEqual(saved, document);
  });

  test("an unresolved reference raises its own warning, not the empty-step one", async () => {
    const parsed = await parseYaml({
      stepPresets: authored().stepPresets,
      steps: [
        { prompt: "First." },
        { preset: "nowhere" },
        { preset: "changelog" },
        { preset: "nowhere", enabled: false },
        { prompt: "" },
      ],
    });
    const byPointer = new Map<string, Json>(
      parsed.warnings.map((warning: Json) => [warning.propertyPointer, warning])
    );
    assert.strictEqual(
      byPointer.get("/steps/1")?.code,
      WORKFLOW_VALIDATION_WARNING_CODES.UNRESOLVED_STEP_PRESET
    );
    assert.match(byPointer.get("/steps/1")?.message, /Step 2 can't be used/);
    assert.match(
      byPointer.get("/steps/1")?.message,
      /'nowhere' is not defined/
    );
    assert.strictEqual(
      byPointer.get("/steps/2")?.code,
      WORKFLOW_VALIDATION_WARNING_CODES.UNRESOLVED_STEP_PRESET
    );
    assert.match(
      byPointer.get("/steps/2")?.message,
      /missing required param 'area'/
    );
    assert.strictEqual(byPointer.has("/steps/3"), false, "disabled is fine");
    assert.strictEqual(
      byPointer.get("/steps/4")?.code,
      WORKFLOW_VALIDATION_WARNING_CODES.EMPTY_STEP
    );
    assert.strictEqual(
      parsed.warnings.filter(
        (warning: Json) => warning.propertyPointer === "/steps/1"
      ).length,
      1
    );
  });

  test("a step preset's own step cannot be a reference", () => {
    const result = new PromptFileParser().validateWorkflowText(
      JSON.stringify({
        stepPresets: {
          outer: { step: { preset: "inner" } },
          inner: { step: { prompt: "x" } },
        },
        steps: [{ prompt: "a" }],
      }),
      CTRLYOKE_FILE_KINDS.WORKFLOW_JSON
    );
    assert.ok(
      result.issues.some(
        (issue) =>
          issue.instancePath.startsWith("/stepPresets/outer/step") &&
          issue.severity === COMPATIBILITY_DIAGNOSTIC_SEVERITIES.ERROR
      ),
      JSON.stringify(result.issues)
    );
  });

  test("a reference rejects step fields beside it", () => {
    const result = new PromptFileParser().validateWorkflowText(
      JSON.stringify({
        stepPresets: { review: { step: { prompt: "x" } } },
        steps: [{ preset: "review", model: "opus" }],
      }),
      CTRLYOKE_FILE_KINDS.WORKFLOW_JSON
    );
    assert.ok(result.issues.length > 0, JSON.stringify(result.issues));
  });

  test("text validation accepts linked steps", () => {
    const result = new PromptFileParser().validateWorkflowText(
      JSON.stringify(authored()),
      CTRLYOKE_FILE_KINDS.WORKFLOW_JSON
    );
    assert.deepStrictEqual(result.issues, []);
  });
});
