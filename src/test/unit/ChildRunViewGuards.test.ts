import * as assert from "assert";
import { suite, test } from "mocha";
import type { RunRef, WorkflowKey } from "../../types/CtrlYokeTypes";
import {
  isInlineProjectionAllowedRequest,
  isInlineRunViewAllowedRequest,
  MESSAGE_TYPES,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "../../types/DashboardConstants";
import {
  parseClientLineageViewAddress,
  sameViewAddress,
} from "../../utils/WorkflowViewAddress";
import {
  runtimeChildKey,
  settlementChildKey,
} from "../../utils/ChildRunIdentity";

const base = {
  workflowKey: "root" as WorkflowKey,
  kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
  runRef: "run-1" as RunRef,
} as const;
const child = [{ segment: "build", attempt: 1 }];

suite("child run view guards", () => {
  test("a run-mode frame allows read-only and switching types only", () => {
    assert.strictEqual(
      isInlineRunViewAllowedRequest({ type: MESSAGE_TYPES.LOAD_RUN_VIEW }),
      true
    );
    assert.strictEqual(
      isInlineRunViewAllowedRequest({
        type: MESSAGE_TYPES.START_NEW_RUN_INSTEAD,
      }),
      false
    );
    assert.strictEqual(isInlineRunViewAllowedRequest({ type: "bogus" }), false);
  });

  test("Edit in a new run is allowed in both frame modes", () => {
    const message = { type: MESSAGE_TYPES.EDIT_INLINE_IN_NEW_RUN };
    assert.strictEqual(isInlineRunViewAllowedRequest(message), true);
    assert.strictEqual(isInlineProjectionAllowedRequest(message), true);
  });

  test("a run-mode frame allows record reads always and live controls only when bound to the live child", () => {
    const reads = [
      MESSAGE_TYPES.REQUEST_WORKSPACE_SNAPSHOT_CONTENT,
      MESSAGE_TYPES.SHOW_OUTPUT,
      MESSAGE_TYPES.EXPORT_OUTPUT,
      MESSAGE_TYPES.VIEW_WORKTREE_DIFF,
      MESSAGE_TYPES.EXPORT_CONTENT_PREVIEW,
      MESSAGE_TYPES.REQUEST_ATTACHMENT_TOKEN_COUNTS,
    ];
    const controls = [
      MESSAGE_TYPES.RESPOND_TO_HEADLESS_APPROVAL,
      MESSAGE_TYPES.SEND_STEER_MESSAGE,
      MESSAGE_TYPES.INTERRUPT_HEADLESS_TURN,
      MESSAGE_TYPES.STOP_CHILD_RUN,
    ];
    for (const type of reads) {
      assert.strictEqual(isInlineRunViewAllowedRequest({ type }), true, type);
    }
    for (const type of controls) {
      assert.strictEqual(isInlineRunViewAllowedRequest({ type }), false, type);
      assert.strictEqual(
        isInlineRunViewAllowedRequest({ type }, { boundToLiveChild: true }),
        true,
        type
      );
    }
    // Mutations stay refused even bound to the live child.
    assert.strictEqual(
      isInlineRunViewAllowedRequest(
        { type: MESSAGE_TYPES.UPDATE_PROMPT },
        { boundToLiveChild: true }
      ),
      false
    );
  });

  test("a RUN client address names a top-level run: an absent or null child is tolerated, a child is refused", () => {
    assert.ok(parseClientLineageViewAddress({ ...base }));
    const parsed = parseClientLineageViewAddress({ ...base, child: null });
    assert.deepStrictEqual(parsed, base);
    assert.ok(parsed && !("child" in parsed));
    assert.strictEqual(
      parseClientLineageViewAddress({ ...base, child }),
      undefined
    );
    assert.strictEqual(
      parseClientLineageViewAddress({ ...base, child: [{ segment: 1 }] }),
      undefined
    );
  });

  test("sameViewAddress compares the run, not a child path", () => {
    assert.strictEqual(sameViewAddress(base, { ...base }), true);
    assert.strictEqual(
      sameViewAddress(base, { ...base, runRef: "run-2" as RunRef }),
      false
    );
  });

  test("a step with no recorded child has no key", () => {
    assert.strictEqual(
      runtimeChildKey({ stepId: "build", childRun: { attempt: 2 } }),
      "build#2"
    );
    assert.strictEqual(runtimeChildKey({ stepId: "build" }), undefined);
    assert.strictEqual(
      settlementChildKey({
        child: { segment: "build", attempt: 2 },
      } as never),
      "build#2"
    );
    assert.strictEqual(settlementChildKey({}), undefined);
  });

  test("a run-mode inline frame admits navigation and child-run reads, and live controls only when bound", () => {
    for (const type of [
      MESSAGE_TYPES.OPEN_INLINE_PROJECTION,
      MESSAGE_TYPES.CLOSE_INLINE_PROJECTION,
      MESSAGE_TYPES.LOAD_RUN_VIEW,
    ]) {
      assert.strictEqual(isInlineRunViewAllowedRequest({ type }), true, type);
    }
    for (const type of [
      MESSAGE_TYPES.DELETE_PROMPT,
      MESSAGE_TYPES.EXECUTE_PROMPT,
      "bogus",
    ]) {
      assert.strictEqual(isInlineRunViewAllowedRequest({ type }), false, type);
    }
    assert.strictEqual(isInlineRunViewAllowedRequest(undefined), false);
  });
});
