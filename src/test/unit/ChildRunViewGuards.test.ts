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

  test("child keys fall back to the legacy ref", () => {
    assert.strictEqual(
      runtimeChildKey({ stepId: "build", childRun: { attempt: 2 } }),
      "build#2"
    );
    assert.strictEqual(
      runtimeChildKey({ childRunRef: "run-x" as RunRef }),
      "run-x"
    );
    assert.strictEqual(
      settlementChildKey({
        child: { segment: "build", attempt: 2 },
      } as never),
      "build#2"
    );
    assert.strictEqual(
      settlementChildKey({ childRunRef: "run-x" } as never),
      "run-x"
    );
  });
});
