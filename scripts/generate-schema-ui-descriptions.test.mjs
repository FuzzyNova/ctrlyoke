import assert from "node:assert/strict";
import test from "node:test";

import {
  buildSchemaDescriptionsModule,
  mergeSchemaUiEntry,
} from "./generate-schema-ui-descriptions.mjs";

const schema = (properties) => ({ type: "object", properties });

test("colliding paths keep settings and workflow descriptions reachable", () => {
  const output = buildSchemaDescriptionsModule(
    schema({
      worktreePresets: { type: "object", description: "Settings text" },
    }),
    schema({
      worktreePresets: { type: "object", description: "Workflow text" },
    })
  );
  assert.match(output, /"settings:worktreePresets": "Settings text"/);
  assert.match(output, /"worktreePresets": "Workflow text"/);
});

test("conflicting values at an undisambiguated key throw", () => {
  const output = { worktreePresets: ["settings"] };
  assert.throws(
    () =>
      mergeSchemaUiEntry(output, "worktreePresets", ["workflow"], "enum sets"),
    /Conflicting enum sets for schema UI key "worktreePresets"/
  );
});
