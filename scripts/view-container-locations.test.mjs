import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const { contributes } = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8")
);

// Editors register containers in declaration order and ignore a repeated ID, so
// the first location the editor accepts wins. Cursor rejects secondarySidebar.
test("the ctrlyoke container prefers the secondary side bar and falls back to the activity bar", () => {
  const { viewsContainers, views } = contributes;
  assert.deepEqual(Object.keys(viewsContainers), [
    "secondarySidebar",
    "activitybar",
  ]);
  assert.deepEqual(
    viewsContainers.activitybar,
    viewsContainers.secondarySidebar
  );
  assert.deepEqual(
    views[viewsContainers.secondarySidebar[0].id].map((view) => view.id),
    ["ctrlyoke.dashboard"]
  );
});
