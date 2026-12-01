import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  buildSchemaDocumentation,
  loadSchemaDocumentationInputs,
} from "./generate-schema-docs.mjs";

function build(overrides = {}) {
  return buildSchemaDocumentation({
    ...loadSchemaDocumentationInputs(),
    ...overrides,
  });
}

function pageEndingWith(result, name) {
  return result.pages.find(({ path }) =>
    path.replaceAll("\\", "/").endsWith(`/docs/reference/${name}.md`)
  ).markdown;
}

test("schema docs build without coverage errors", () => {
  assert.deepEqual(build().errors, []);
});

test("checked-in schema reference pages match the generator output", () => {
  for (const { path, markdown } of build().pages) {
    assert.equal(readFileSync(path, "utf8"), markdown, path);
  }
});

test("every settings leaf is documented with its compiled default", () => {
  const result = build();
  const settings = pageEndingWith(result, "settings");
  assert.match(
    settings,
    /### `execution\.scriptTimeoutSec` \{#execution-scripttimeoutsec\}/
  );
  assert.match(settings, /\*\*Default:\*\* `3600`/);
  assert.match(
    settings,
    /\*\*Workflow field:\*\* \[`harness`\]\(\/reference\/workflow-schema#execution-properties-harness\)/
  );
});

test("a new settings field without a description fails generation", () => {
  const inputs = loadSchemaDocumentationInputs();
  inputs.settingsSchema.properties.queue.properties.undocumented = {
    type: "boolean",
  };
  const { errors } = buildSchemaDocumentation(inputs);
  assert.ok(
    errors.includes("missing description: settings: queue.undocumented"),
    errors.join("\n")
  );
});

test("settings references resolve against the sibling workflow schema", () => {
  const inputs = loadSchemaDocumentationInputs();
  inputs.workflowSchema.$defs.harnessId = {
    type: "string",
    const: "sibling-schema-resolved",
  };
  inputs.settingsSchema.properties.defaults.properties.agent = {
    $ref: "workflow.json#/$defs/harnessId",
    description: "External reference used by this test.",
  };

  const result = buildSchemaDocumentation(inputs);
  assert.deepEqual(result.errors, []);
  assert.match(pageEndingWith(result, "settings"), /"sibling-schema-resolved"/);
});

test("object constraints preserve the documented MCP config shape", () => {
  const settings = pageEndingWith(build(), "settings");
  assert.match(
    settings,
    /\*\*Type:\*\* array of \(`string` or `\{ id: "ctrlyoke", deniedTools\?\s*\}` or `\{ id, description\?, command\?,/i
  );
  assert.match(settings, /- `deniedTools` · `string\[\]`/);
  assert.match(settings, /- `command` · `string`/);
  assert.match(settings, /- `url` · `string`/);
});

test("the workflow reference documents the recursive inline definition once", () => {
  const page = pageEndingWith(build(), "workflow-schema");
  // The section exists exactly once: the self-referencing definition is a
  // documented section, so it is linked from its use site, never inlined again.
  assert.equal(
    page.split("## Inline workflow definition {#inline-workflow-definition}")
      .length - 1,
    1
  );
  assert.match(
    page,
    /### `workflow` \{#sub-workflow-step-workflow\}\n\n- \*\*Type:\*\* `string` or \[Inline workflow definition\]\(#inline-workflow-definition\)/
  );
  assert.match(
    page,
    /\| \[Inline workflow definition\]\(#inline-workflow-definition\) \|/
  );
});

test("a new workflow definition must be assigned to a docs section", () => {
  const inputs = loadSchemaDocumentationInputs();
  inputs.workflowSchema.$defs.brandNewShape = { type: "object" };
  const { errors } = buildSchemaDocumentation(inputs);
  assert.ok(
    errors.some((error) => error.includes('"brandNewShape"')),
    errors.join("\n")
  );
});

test("description text cannot inject Vue interpolation or HTML", () => {
  const workflow = pageEndingWith(build(), "workflow-schema");
  const interpolations = workflow.match(/.{0,12}\{\{varName\}\}/g) ?? [];
  assert.ok(interpolations.length > 0);
  for (const match of interpolations) {
    assert.match(match, /<code v-pre>\{\{varName\}\}$/);
  }
  assert.doesNotMatch(workflow, /[^`]<agentInstructions>/);
});
