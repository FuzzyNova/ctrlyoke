import * as assert from "assert";
import { suite, test } from "mocha";
import {
  ChildRunDirectActionError,
  requireTopLevelRunView,
} from "../../core/orchestration/ChildRunDirectAction";
import type {
  RunRef,
  WorkflowKey,
  WorkflowViewAddress,
} from "../../types/CtrlYokeTypes";
import {
  isChildRunViewAllowedRequest,
  isInlineRunViewAllowedRequest,
  mayNameChildRunAddress,
  MESSAGE_TYPES,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "../../types/DashboardConstants";
import {
  messageNamesChildRunAddress,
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
  test("requireTopLevelRunView refuses a child address and strips nothing else", () => {
    assert.throws(
      () => requireTopLevelRunView({ ...base, child }),
      ChildRunDirectActionError
    );
    assert.deepStrictEqual(requireTopLevelRunView({ ...base }), base);
  });

  test("the child view allows read-only and switching types only", () => {
    assert.strictEqual(
      isChildRunViewAllowedRequest({ type: MESSAGE_TYPES.LOAD_RUN_VIEW }),
      true
    );
    assert.strictEqual(
      isChildRunViewAllowedRequest({
        type: MESSAGE_TYPES.START_NEW_RUN_INSTEAD,
      }),
      false
    );
    assert.strictEqual(isChildRunViewAllowedRequest({ type: "bogus" }), false);
    assert.strictEqual(
      mayNameChildRunAddress(MESSAGE_TYPES.LOAD_RUN_VIEW),
      true
    );
    assert.strictEqual(
      mayNameChildRunAddress(MESSAGE_TYPES.START_NEW_RUN_INSTEAD),
      false
    );
  });

  test("the child view allows record reads always and live controls only when bound to the live child", () => {
    const reads = [
      MESSAGE_TYPES.REQUEST_WORKSPACE_SNAPSHOT_CONTENT,
      MESSAGE_TYPES.SHOW_OUTPUT,
      MESSAGE_TYPES.EXPORT_OUTPUT,
      MESSAGE_TYPES.VIEW_WORKTREE_DIFF,
      MESSAGE_TYPES.EXPORT_CONTENT_PREVIEW,
    ];
    const controls = [
      MESSAGE_TYPES.RESPOND_TO_HEADLESS_APPROVAL,
      MESSAGE_TYPES.SEND_STEER_MESSAGE,
      MESSAGE_TYPES.INTERRUPT_HEADLESS_TURN,
    ];
    for (const type of reads) {
      assert.strictEqual(isChildRunViewAllowedRequest({ type }), true, type);
    }
    for (const type of controls) {
      assert.strictEqual(isChildRunViewAllowedRequest({ type }), false, type);
      assert.strictEqual(
        isChildRunViewAllowedRequest({ type }, { boundToLiveChild: true }),
        true,
        type
      );
    }
    // Mutations stay refused even bound to the live child.
    assert.strictEqual(
      isChildRunViewAllowedRequest(
        { type: MESSAGE_TYPES.UPDATE_PROMPT },
        { boundToLiveChild: true }
      ),
      false
    );
  });

  test("messageNamesChildRunAddress finds a child in address, source or mutation", () => {
    assert.strictEqual(messageNamesChildRunAddress({ address: base }), false);
    assert.strictEqual(
      messageNamesChildRunAddress({ address: { ...base, child } }),
      true
    );
    assert.strictEqual(
      messageNamesChildRunAddress({
        mutation: { address: { ...base, child } },
      }),
      true
    );
    assert.strictEqual(messageNamesChildRunAddress(null), false);
  });

  test("a client address tolerates an absent child and rejects a malformed one", () => {
    assert.ok(parseClientLineageViewAddress({ ...base }));
    assert.deepStrictEqual(
      (
        parseClientLineageViewAddress({ ...base, child }) as {
          child?: unknown;
        }
      ).child,
      child
    );
    assert.strictEqual(
      parseClientLineageViewAddress({ ...base, child: [{ segment: 1 }] }),
      undefined
    );
  });

  test("a client address with child null is the top-level run, not a child view", () => {
    const parsed = parseClientLineageViewAddress({ ...base, child: null });
    assert.deepStrictEqual(parsed, base);
    assert.ok(parsed && !("child" in parsed));
  });

  test("sameViewAddress compares the child path", () => {
    const a = { ...base, child } as WorkflowViewAddress;
    assert.strictEqual(sameViewAddress(a, { ...base, child }), true);
    assert.strictEqual(sameViewAddress(a, { ...base }), false);
    assert.strictEqual(
      sameViewAddress(a, {
        ...base,
        child: [{ segment: "build", attempt: 2 }],
      }),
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
