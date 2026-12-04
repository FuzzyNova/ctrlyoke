import * as assert from "assert";
import { suite, test } from "mocha";
import {
  ChildRunDirectActionError,
  assertChildRunActionAllowed,
  directContinuationOf,
  ownExecutionOf,
} from "../../core/orchestration/ChildRunDirectAction";
import type { RunRef, WorkflowKey } from "../../types/CtrlYokeTypes";
import { childAddressOf } from "../../utils/ChildRunIdentity";
import { childSegmentOfInlineSegment } from "../../utils/ChildRunSelector";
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

suite("child action guard", () => {
  const child = childAddressOf(
    { workflowKey: "workflow" as WorkflowKey, runRef: "run-1" as RunRef },
    [{ segment: childSegmentOfInlineSegment("p1"), attempt: 1 }]
  );

  test("allows the host to continue and the child to edit or append its own steps", () => {
    assert.doesNotThrow(() =>
      assertChildRunActionAllowed(
        directContinuationOf(child),
        RUN_CONTINUATION_ACTIONS.CONTINUE
      )
    );
    for (const action of [
      RUN_CONTINUATION_ACTIONS.APPEND,
      RUN_CONTINUATION_ACTIONS.EDIT,
    ]) {
      assert.doesNotThrow(() =>
        assertChildRunActionAllowed(ownExecutionOf(child), action)
      );
    }
    assert.throws(
      () =>
        assertChildRunActionAllowed(
          ownExecutionOf(child),
          RUN_CONTINUATION_ACTIONS.RERUN
        ),
      ChildRunDirectActionError
    );
  });

  test("refuses unvouched direct actions", () => {
    for (const action of Object.values(RUN_CONTINUATION_ACTIONS)) {
      assert.throws(
        () => assertChildRunActionAllowed(child, action),
        ChildRunDirectActionError
      );
    }
  });
});
