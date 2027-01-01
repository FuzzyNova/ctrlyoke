import * as assert from "assert";
import { suite, test } from "mocha";
import type { RunRef, WorkflowKey } from "../../types/CtrlYokeTypes";
import {
  ACTION_TYPES,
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
  changesMessageRunAddress,
  parseStepChildRunsParent,
} from "../../utils/ChangesMessageRunAddress";
import { isRunAddressWithin } from "../../utils/WorkflowPaths";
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

  test("Test run and its run list are allowed in both frame modes", () => {
    for (const type of [
      MESSAGE_TYPES.RUN_INLINE_TEST,
      MESSAGE_TYPES.LOAD_INLINE_TEST_RUNS,
    ]) {
      assert.strictEqual(isInlineRunViewAllowedRequest({ type }), true, type);
      assert.strictEqual(
        isInlineProjectionAllowedRequest({ type }),
        true,
        type
      );
    }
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

  test("a joined child's frame admits step and settings edits, undo/redo, the composer and Continue", () => {
    const joinedOnly = [
      MESSAGE_TYPES.UPDATE_PROMPT,
      MESSAGE_TYPES.UPDATE_STEP_COLOR,
      MESSAGE_TYPES.UPDATE_STEPS,
      MESSAGE_TYPES.INSERT_WORKFLOW_STEP,
      MESSAGE_TYPES.UPDATE_FINAL_PROMPT,
      MESSAGE_TYPES.DELETE_PROMPT,
      MESSAGE_TYPES.REORDER_PROMPTS,
      MESSAGE_TYPES.UNDO_REDO_SYNC,
      MESSAGE_TYPES.UPDATE_WORKFLOW_PROPERTY,
      MESSAGE_TYPES.UPDATE_WORKFLOW_PROPERTIES,
      MESSAGE_TYPES.CONTINUE_CHILD_RUN,
      MESSAGE_TYPES.REQUEST_COMPLETIONS,
      MESSAGE_TYPES.VALIDATE_CONTEXT_REFS,
    ];
    for (const type of joinedOnly) {
      assert.strictEqual(isInlineRunViewAllowedRequest({ type }), false, type);
      assert.strictEqual(
        isInlineRunViewAllowedRequest({ type }, { boundToLiveChild: true }),
        false,
        type
      );
      assert.strictEqual(
        isInlineRunViewAllowedRequest({ type }, { joinedChild: true }),
        true,
        type
      );
    }
    for (const type of [
      MESSAGE_TYPES.UPDATE_WORKFLOW_NAME,
      // The Step presets editor is read-only in a run-mode frame: its write
      // also re-expands linked steps, which a started child's transaction
      // does not do.
      MESSAGE_TYPES.SET_WORKFLOW_STEP_PRESET,
      MESSAGE_TYPES.CONTINUE_RUN,
      MESSAGE_TYPES.APPEND_AND_CONTINUE_RUN,
      MESSAGE_TYPES.RUN,
    ]) {
      assert.strictEqual(
        isInlineRunViewAllowedRequest({ type }, { joinedChild: true }),
        false,
        type
      );
    }
    const execute = (action: string, options = { joinedChild: true }) =>
      isInlineRunViewAllowedRequest(
        { type: MESSAGE_TYPES.EXECUTE_PROMPT, action },
        options
      );
    for (const action of [
      ACTION_TYPES.QUEUE,
      ACTION_TYPES.QUEUE_NEXT,
      ACTION_TYPES.RUN,
      ACTION_TYPES.RUN_NEXT,
      ACTION_TYPES.RUN_BEFORE_CURRENT,
    ]) {
      assert.strictEqual(execute(action), true, action);
      assert.strictEqual(
        execute(action, { joinedChild: false }),
        false,
        action
      );
    }
    assert.strictEqual(execute(ACTION_TYPES.RUN_PARALLEL), false);
    assert.strictEqual(execute("bogus"), false);
  });

  test("while a direct continue prepares, only the child's Stop is admitted", () => {
    const options = { preparingChild: true };
    assert.strictEqual(
      isInlineRunViewAllowedRequest(
        { type: MESSAGE_TYPES.STOP_CHILD_RUN },
        options
      ),
      true
    );
    for (const type of [
      MESSAGE_TYPES.SEND_STEER_MESSAGE,
      MESSAGE_TYPES.INTERRUPT_HEADLESS_TURN,
      MESSAGE_TYPES.RESPOND_TO_HEADLESS_APPROVAL,
    ]) {
      assert.strictEqual(
        isInlineRunViewAllowedRequest({ type }, options),
        false,
        type
      );
    }
    assert.strictEqual(
      isInlineRunViewAllowedRequest({ type: MESSAGE_TYPES.STOP_CHILD_RUN }),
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

  test("a run-mode frame serves changes-dialog messages only for the run it shows or beneath it", () => {
    const scoped = [
      MESSAGE_TYPES.LOAD_CHILD_RUN_CHANGES,
      MESSAGE_TYPES.UNDO_PROMPT_CHANGES,
      MESSAGE_TYPES.REDO_PROMPT_CHANGES,
      MESSAGE_TYPES.UNDO_WORKFLOW_CHANGES,
      MESSAGE_TYPES.REDO_WORKFLOW_CHANGES,
      MESSAGE_TYPES.ADD_OUTPUT_BOOKMARK,
      MESSAGE_TYPES.UPDATE_OUTPUT_BOOKMARK,
      MESSAGE_TYPES.REMOVE_OUTPUT_BOOKMARK,
    ];
    for (const type of scoped) {
      assert.strictEqual(isInlineRunViewAllowedRequest({ type }), false, type);
      assert.strictEqual(
        isInlineRunViewAllowedRequest({ type }, { boundToLiveChild: true }),
        false,
        type
      );
      assert.strictEqual(
        isInlineRunViewAllowedRequest({ type }, { namesShownRun: true }),
        true,
        type
      );
      // A definition-mode frame never serves them.
      assert.strictEqual(
        isInlineProjectionAllowedRequest({ type }),
        false,
        type
      );
    }
  });

  test("run addresses within a shown run include it and its descendants only", () => {
    const shown = {
      workflowKey: "root" as WorkflowKey,
      runRef: "run-1" as RunRef,
      child: [{ segment: "abcdef012345", attempt: 1 }] as const,
    };
    const within = (address: object) =>
      isRunAddressWithin(address as never, shown as never);
    assert.strictEqual(within(shown), true);
    assert.strictEqual(
      within({
        ...shown,
        child: [...shown.child, { segment: "p1", attempt: 3 }],
      }),
      true
    );
    assert.strictEqual(
      within({ workflowKey: shown.workflowKey, runRef: shown.runRef }),
      false
    );
    assert.strictEqual(
      within({ ...shown, child: [{ segment: "abcdef012345", attempt: 2 }] }),
      false
    );
    assert.strictEqual(within({ ...shown, runRef: "run-2" }), false);
  });

  test("a changes message's run address is validated, never read as the root on a bad path", () => {
    const ref = "run-2026-01-01T00-00-00-000Z";
    const valid = [{ segment: "abcdef012345", attempt: 2 }];
    assert.deepStrictEqual(
      changesMessageRunAddress({ data: { workflowKey: "wf-a", runRef: ref } }),
      { workflowKey: "wf-a", runRef: ref }
    );
    assert.deepStrictEqual(
      changesMessageRunAddress({
        run: { workflowKey: "wf-a", runRef: ref, child: valid },
      }),
      { workflowKey: "wf-a", runRef: ref, child: valid }
    );
    for (const bad of [
      { workflowKey: "wf-a", runRef: ref, child: [] },
      {
        workflowKey: "wf-a",
        runRef: ref,
        child: [{ segment: "../x", attempt: 1 }],
      },
      {
        workflowKey: "wf-a",
        runRef: ref,
        child: [{ segment: "abcdef012345", attempt: 0 }],
      },
      { workflowKey: "wf-a", runRef: ref, child: "abc" },
      { workflowKey: "../escape", runRef: ref },
      { workflowKey: "wf-a", runRef: "not-a-run" },
      { workflowKey: 3, runRef: ref },
    ]) {
      assert.strictEqual(
        changesMessageRunAddress({ data: bad }),
        undefined,
        JSON.stringify(bad)
      );
    }
    assert.strictEqual(changesMessageRunAddress(undefined), undefined);
  });

  test("listing and deleting child runs pass the gate in both frame modes", () => {
    for (const type of [
      MESSAGE_TYPES.LIST_STEP_CHILD_RUNS,
      MESSAGE_TYPES.DELETE_CHILD_RUN,
    ]) {
      assert.strictEqual(isInlineRunViewAllowedRequest({ type }), true, type);
      assert.strictEqual(
        isInlineProjectionAllowedRequest({ type }),
        true,
        type
      );
    }
  });

  test("a step-runs parent is a validated run, child run or draft lineage, never a guess", () => {
    const ref = "run-2026-01-01T00-00-00-000Z";
    const valid = [{ segment: "abcdef012345", attempt: 2 }];
    assert.deepStrictEqual(
      parseStepChildRunsParent({ workflowKey: "wf-a", runRef: ref }),
      { workflowKey: "wf-a", runRef: ref }
    );
    assert.deepStrictEqual(
      parseStepChildRunsParent({
        workflowKey: "wf-a",
        runRef: ref,
        child: valid,
      }),
      { workflowKey: "wf-a", runRef: ref, child: valid }
    );
    assert.deepStrictEqual(
      parseStepChildRunsParent({
        workflowKey: "wf-a",
        kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
      }),
      { workflowKey: "wf-a" }
    );
    for (const bad of [
      { workflowKey: "wf-a", kind: WORKFLOW_VIEW_ADDRESS_KIND.INLINE },
      { workflowKey: "../escape", kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT },
      {
        workflowKey: "wf-a",
        runRef: ref,
        child: [{ segment: "../x", attempt: 1 }],
      },
      { workflowKey: "wf-a" },
      { workflowKey: 1, runRef: ref },
      null,
    ]) {
      assert.strictEqual(
        parseStepChildRunsParent(bad),
        undefined,
        JSON.stringify(bad)
      );
    }
  });
});
