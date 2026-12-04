import * as assert from "assert";
import { suite, test } from "mocha";
import { ChildRunDirectActionError } from "../../core/orchestration/ChildRunDirectAction";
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
