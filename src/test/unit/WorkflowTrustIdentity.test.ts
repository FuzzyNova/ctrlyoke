import * as assert from "assert";
import * as os from "os";
import * as path from "path";
import { suite, test } from "mocha";
import { formatRunRef } from "../../utils/WorkflowPaths";
import { resolveWorkflowTrustSourcePath } from "../../utils/WorkflowTrustIdentity";

suite("WorkflowTrustIdentity", () => {
  const key = "review-2026-12-23T10-00-00-000";
  const run = formatRunRef(Date.UTC(2026, 11, 23, 11));
  const file = "workflow.ctrlyoke.json";
  const authored = path.join(os.tmpdir(), "ws", "review.ctrlyoke.yaml");
  // Run storage in user mode, then in workspace mode.
  const lineages = [
    path.join(os.tmpdir(), "state", "projects", "ws-abc", ".runs", key),
    path.join(os.tmpdir(), "ws", ".ctrlyoke", ".runs", key),
  ];

  for (const lineage of lineages) {
    test(`a workflow without an authored file is its lineage folder (${path.basename(path.dirname(path.dirname(lineage)))})`, () => {
      for (const filePath of [
        path.join(lineage, "draft", file),
        path.join(lineage, run, file),
        path.join(lineage, run, "children", "s-1", "1", file),
      ]) {
        assert.strictEqual(
          resolveWorkflowTrustSourcePath({ filePath }),
          lineage,
          filePath
        );
        // A working copy recorded as the identity, or run by its path as if it
        // were authored, means the same workflow.
        for (const source of [
          { workflowTrustSourcePath: filePath },
          { sourceDefinitionPath: filePath },
          { workflowTrustSourcePath: lineage },
        ]) {
          assert.strictEqual(resolveWorkflowTrustSourcePath(source), lineage);
        }
      }
    });
  }

  test("an explicit identity wins, then the authored file, then the loaded file", () => {
    const filePath = path.join(lineages[0], "draft", file);
    assert.strictEqual(
      resolveWorkflowTrustSourcePath({
        workflowTrustSourcePath: lineages[1],
        sourceDefinitionPath: authored,
        filePath,
      }),
      lineages[1]
    );
    assert.strictEqual(
      resolveWorkflowTrustSourcePath({
        sourceDefinitionPath: authored,
        filePath,
      }),
      authored
    );
    assert.strictEqual(
      resolveWorkflowTrustSourcePath({ filePath: authored }),
      authored
    );
  });

  test("a user's own file in a folder named draft keeps its path", () => {
    const own = path.join(os.tmpdir(), "ws", "flows", "draft", file);
    for (const source of [
      { filePath: own },
      { workflowTrustSourcePath: own, sourceDefinitionPath: own },
    ]) {
      assert.strictEqual(resolveWorkflowTrustSourcePath(source), own);
    }
  });

  test("a placeholder path is no identity", () => {
    assert.strictEqual(
      resolveWorkflowTrustSourcePath({ filePath: "<inline>" }),
      undefined
    );
    assert.strictEqual(
      resolveWorkflowTrustSourcePath({ sourceDefinitionPath: "<inline>" }),
      undefined
    );
    assert.strictEqual(resolveWorkflowTrustSourcePath({}), undefined);
  });
});
