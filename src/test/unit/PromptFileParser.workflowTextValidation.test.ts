import * as assert from "assert";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { suite, test } from "mocha";
import { PromptFileParser } from "../../core/PromptFileParser";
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
});
