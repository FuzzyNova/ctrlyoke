import * as assert from "assert";
import { suite, test } from "mocha";
import { WORKFLOW_VIEW_ADDRESS_KIND } from "../../types/DashboardConstants";
import type {
  WorkflowKey,
  RunRef,
  WorkflowViewAddress,
} from "../../types/CtrlYokeTypes";
import {
  sameViewAddress,
  parseClientViewAddress,
  describeViewAddress,
} from "../../utils/WorkflowViewAddress";

suite("WorkflowViewAddress levels", () => {
  test("normalizes defaults and validates selections", () => {
    const base = {
      workflowKey: "key" as WorkflowKey,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
      runRef: "run" as RunRef,
    };
    const address: Extract<WorkflowViewAddress, { kind: "inline" }> = {
      workflowKey: base.workflowKey,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.INLINE,
      base,
      inlinePath: ["p1", "finalStep"],
    };
    assert.ok(sameViewAddress(address, { ...address, levels: [{}, {}] }));
    const selected = { ...address, levels: [{ attempt: 2 }, { pass: 3 }] };
    assert.ok(!sameViewAddress(address, selected));
    assert.deepStrictEqual(parseClientViewAddress(selected), selected);
    assert.ok(describeViewAddress(selected).includes("#2/3"));
    assert.strictEqual(
      parseClientViewAddress({ ...address, levels: [{ pass: 2 }, {}] }),
      undefined
    );
    assert.strictEqual(
      parseClientViewAddress({
        ...address,
        base: { ...base, kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT },
        levels: [{}, {}],
      }),
      undefined
    );
  });
});
