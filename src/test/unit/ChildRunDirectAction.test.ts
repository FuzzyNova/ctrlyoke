import * as assert from "assert";
import { suite, test } from "mocha";
import {
  ChildRunDirectActionError,
  assertChildRunActionAllowed,
  directContinuationOf,
} from "../../core/orchestration/ChildRunDirectAction";
import type { ChildRunAddress } from "../../types/SubWorkflowTypes";
import { RUN_CONTINUATION_ACTIONS } from "../../types/DashboardConstants";

suite("ChildRunDirectActionError", () => {
  test("accepts the shared Re-run action and preserves the default refusal", () => {
    assert.match(new ChildRunDirectActionError().message, /Cannot act on/);
    assert.match(
      new ChildRunDirectActionError(RUN_CONTINUATION_ACTIONS.RERUN).message,
      /Cannot re-run/
    );
    // @ts-expect-error Unknown actions must fail type checking.
    const invalid = new ChildRunDirectActionError("unknown action");
    assert.ok(invalid instanceof Error);
  });
});

suite("joined child action guard", () => {
  test("allows joined definition mutations and a host's direct continue", () => {
    const child = {
      workflowKey: "workflow",
      runRef: "run-1",
      child: [{ segment: "p1", attempt: 1 }],
    } as unknown as ChildRunAddress;
    for (const action of [
      undefined,
      RUN_CONTINUATION_ACTIONS.APPEND,
      RUN_CONTINUATION_ACTIONS.EDIT,
    ]) {
      assert.doesNotThrow(() =>
        assertChildRunActionAllowed(child, action, true)
      );
    }
    assert.doesNotThrow(() =>
      assertChildRunActionAllowed(
        directContinuationOf(child),
        RUN_CONTINUATION_ACTIONS.CONTINUE,
        true
      )
    );
    for (const action of [
      RUN_CONTINUATION_ACTIONS.CONTINUE,
      RUN_CONTINUATION_ACTIONS.RERUN,
    ]) {
      assert.throws(() => assertChildRunActionAllowed(child, action, true), {
        name: "ChildRunDirectActionError",
        message: `Cannot ${action} a sub-workflow child run directly; continue the parent run instead`,
      });
    }
  });

  test("still refuses direct actions on self-contained children", () => {
    const child = {
      workflowKey: "workflow",
      runRef: "run-1",
      child: [{ segment: "p1", attempt: 1 }],
    } as unknown as ChildRunAddress;
    for (const action of Object.values(RUN_CONTINUATION_ACTIONS)) {
      assert.throws(() => assertChildRunActionAllowed(child, action), {
        name: "ChildRunDirectActionError",
        message: `Cannot ${action} a sub-workflow child run directly; continue the parent run instead`,
      });
    }
  });
});
