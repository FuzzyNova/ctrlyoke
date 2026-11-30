import * as assert from "assert";
import { inlinePathKey, parseInlinePathKey } from "../../core/StepIdentity";
import type {
  InlinePath,
  RunRef,
  WorkflowKey,
  WorkflowViewAddress,
} from "../../types/CtrlYokeTypes";
import {
  INLINE_PROJECTION_NOT_AVAILABLE,
  STEP_KEY_FORMAT,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "../../types/DashboardConstants";
import {
  describeViewAddress,
  isLineageViewAddress,
  messageNamesInlineAddress,
  parseClientLineageViewAddress,
  requireLineageViewAddress,
  sameViewAddress,
} from "../../utils/WorkflowViewAddress";

const key = "wf-a" as WorkflowKey;
const run = "run-1" as RunRef;
const draft: WorkflowViewAddress = {
  workflowKey: key,
  kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
};
const runAddress: WorkflowViewAddress = {
  workflowKey: key,
  kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
  runRef: run,
};
function inline(
  base: Extract<WorkflowViewAddress, { kind: "draft" | "run" }>,
  inlinePath: InlinePath
): WorkflowViewAddress {
  return {
    workflowKey: base.workflowKey,
    kind: WORKFLOW_VIEW_ADDRESS_KIND.INLINE,
    base,
    inlinePath,
  };
}

suite("inline path keys", () => {
  test("round-trips UUID, positional and finalStep segments", () => {
    const paths: InlinePath[] = [
      ["3f2b8c1e-5d4a-4f6b-9c7d-0a1b2c3d4e5f"],
      ["3f2b8c1e-5d4a-4f6b-9c7d-0a1b2c3d4e5f", "p2", "p3.1"],
      [STEP_KEY_FORMAT.FINAL_STEP, "p1", STEP_KEY_FORMAT.FINAL_STEP],
    ];
    for (const path of paths) {
      const joined = inlinePathKey(path);
      assert.strictEqual(
        joined,
        path.join(STEP_KEY_FORMAT.INLINE_PATH_SEPARATOR)
      );
      assert.deepStrictEqual(parseInlinePathKey(joined), path);
    }
    assert.strictEqual(inlinePathKey(["p2", "p3.1"]), "p2/p3.1");
  });

  test("rejects ambiguous path segments", () => {
    assert.throws(() => inlinePathKey(["p1/p2"]));
    assert.throws(() => inlinePathKey([""]));
    assert.throws(() => parseInlinePathKey("p1//p2"));
    assert.throws(() => parseInlinePathKey("/p1"));
  });

  test("the empty path is the empty key", () => {
    assert.strictEqual(inlinePathKey([]), "");
    assert.deepStrictEqual(parseInlinePathKey(""), []);
  });
});

suite("WorkflowViewAddress INLINE arm", () => {
  test("sameViewAddress compares base and every path segment", () => {
    const a = inline({ workflowKey: key, kind: "draft" }, ["s1", "p2"]);
    assert.ok(
      sameViewAddress(
        a,
        inline({ workflowKey: key, kind: "draft" }, ["s1", "p2"])
      )
    );
    assert.ok(
      !sameViewAddress(
        a,
        inline({ workflowKey: key, kind: "draft" }, ["s1", "p3"])
      )
    );
    assert.ok(
      !sameViewAddress(a, inline({ workflowKey: key, kind: "draft" }, ["s1"]))
    );
    assert.ok(
      !sameViewAddress(
        a,
        inline({ workflowKey: key, kind: "run", runRef: run }, ["s1", "p2"])
      )
    );
  });

  test("an inline address is never the same as its base", () => {
    const projection = inline({ workflowKey: key, kind: "draft" }, ["s1"]);
    assert.ok(!sameViewAddress(projection, draft));
    assert.ok(!sameViewAddress(draft, projection));
    const runProjection = inline(
      { workflowKey: key, kind: "run", runRef: run },
      ["s1"]
    );
    assert.ok(!sameViewAddress(runProjection, runAddress));
    assert.ok(sameViewAddress(draft, draft));
    assert.ok(sameViewAddress(runAddress, { ...runAddress }));
  });

  test("describeViewAddress names the base and the path", () => {
    assert.strictEqual(
      describeViewAddress(
        inline({ workflowKey: key, kind: "draft" }, ["s1", "p2"])
      ),
      "wf-a/draft#s1/p2"
    );
    assert.strictEqual(describeViewAddress(runAddress), "wf-a/run-1");
    assert.strictEqual(describeViewAddress(null), "(none)");
  });

  test("requireLineageViewAddress refuses INLINE and passes draft/run", () => {
    assert.strictEqual(requireLineageViewAddress(draft), draft);
    assert.strictEqual(requireLineageViewAddress(runAddress), runAddress);
    assert.throws(
      () =>
        requireLineageViewAddress(
          inline({ workflowKey: key, kind: "draft" }, ["s1"])
        ),
      (error: Error) =>
        error.message.startsWith(INLINE_PROJECTION_NOT_AVAILABLE)
    );
    assert.ok(!isLineageViewAddress(inline(draft as never, ["s1"])));
  });
});

suite("client view address validation", () => {
  test("accepts draft and run addresses", () => {
    assert.deepStrictEqual(parseClientLineageViewAddress(draft), draft);
    assert.deepStrictEqual(
      parseClientLineageViewAddress(runAddress),
      runAddress
    );
  });

  test("rejects the INLINE arm and malformed addresses", () => {
    const projection = inline({ workflowKey: key, kind: "draft" }, ["s1"]);
    assert.strictEqual(parseClientLineageViewAddress(projection), undefined);
    assert.strictEqual(parseClientLineageViewAddress(null), undefined);
    assert.strictEqual(parseClientLineageViewAddress("run"), undefined);
    assert.strictEqual(
      parseClientLineageViewAddress({ workflowKey: key, kind: "run" }),
      undefined
    );
    assert.strictEqual(
      parseClientLineageViewAddress({ workflowKey: 1, kind: "draft" }),
      undefined
    );
  });

  test("messageNamesInlineAddress sees address and mutation.address", () => {
    const projection = inline({ workflowKey: key, kind: "draft" }, ["s1"]);
    assert.ok(messageNamesInlineAddress({ address: projection }));
    assert.ok(messageNamesInlineAddress({ source: projection }));
    assert.ok(messageNamesInlineAddress({ mutation: { address: projection } }));
    assert.ok(!messageNamesInlineAddress({ address: draft }));
    assert.ok(
      !messageNamesInlineAddress({ mutation: { address: runAddress } })
    );
    assert.ok(!messageNamesInlineAddress({}));
    assert.ok(!messageNamesInlineAddress(undefined));
  });
});
