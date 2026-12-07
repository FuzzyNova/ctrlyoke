import * as assert from "assert";
import { suite, test } from "mocha";
import {
  readInlineSaveCopy,
  type InlineSaveCopyHost,
} from "../../core/orchestration/InlineSaveCopy";
import type { InlineProjectionFrame } from "../../core/orchestration/InlineProjectionRegistry";
import { PromptQueue } from "../../core/PromptQueue";
import type {
  AuthoredInlineWorkflowDefinition,
  InlineViewAddress,
  RunRef,
  WorkflowKey,
  WorkflowLineageViewAddress,
  WorkingFile,
} from "../../types/CtrlYokeTypes";
import {
  INLINE_FRAME_MODES,
  INLINE_SAVE_UNCOMMITTED_MESSAGE,
  WORKFLOW_VIEW_ADDRESS_KIND,
  type InlineFrameMode,
} from "../../types/DashboardConstants";
import type { ChildRunAddress } from "../../types/SubWorkflowTypes";

const BASE: WorkflowLineageViewAddress = {
  workflowKey: "parent" as WorkflowKey,
  kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
  runRef: "run-1" as RunRef,
};

const CHILD_RUN = {
  workflowKey: "parent",
  runRef: "run-1",
  child: "step-1",
} as unknown as ChildRunAddress;

function inlineAddress(inlinePath: readonly string[]): InlineViewAddress {
  return {
    workflowKey: BASE.workflowKey,
    kind: WORKFLOW_VIEW_ADDRESS_KIND.INLINE,
    base: BASE,
    inlinePath,
  };
}

function frame(
  inlinePath: readonly string[],
  authoredBase: AuthoredInlineWorkflowDefinition,
  fields: {
    label?: string;
    committed?: boolean;
    mode?: InlineFrameMode;
    runAddress?: ChildRunAddress;
  } = {}
): InlineProjectionFrame {
  return {
    base: BASE,
    inlinePath,
    committed: fields.committed ?? true,
    ...(fields.label ? { label: fields.label } : {}),
    ...(fields.mode ? { mode: fields.mode } : {}),
    ...(fields.runAddress ? { runAddress: fields.runAddress } : {}),
    session: { queue: new PromptQueue(), authoredBase, baseRevision: 1 },
  };
}

/** A working root whose settings-default record is empty, so nothing is guessed away. */
function workingRoot(fields: Record<string, unknown>): WorkingFile {
  const withRecord: Record<string, unknown> = {
    _runtime: { settingsDefaultedKeys: [] },
    ...fields,
  };
  return {
    steps: [],
    startedAt: 0,
    definitionRevision: 1,
    ...withRecord,
  } as WorkingFile;
}

function host(
  frames: readonly InlineProjectionFrame[],
  options: {
    viewed?: InlineViewAddress;
    base?: WorkingFile;
    childRun?: WorkingFile;
  } = {}
): InlineSaveCopyHost {
  const top = frames.at(-1);
  return {
    getViewAddress: () =>
      options.viewed ?? (top ? inlineAddress(top.inlinePath) : null),
    frames: () => frames,
    readBase: async () => options.base ?? workingRoot({}),
    baseSourceDefinitionPath: async () => "/ws/flows/parent.ctrlyoke.yaml",
    readChildRun: async () => options.childRun ?? workingRoot({}),
    childSourceDefinitionPath: async () => "/ws/flows/child-base.ctrlyoke.yaml",
    fileSourceDefinitionPath: async () => null,
    environment: () => ({ settingsDefaults: () => ({}) }),
  };
}

suite("InlineSaveCopy", () => {
  test("a definition frame copies the inline workflow with what it inherits written in, never the parent", async () => {
    const top = frame(
      ["step-1"],
      { steps: [{ prompt: "Write about {{topic}}" }] },
      { label: "Verify" }
    );
    const copy = await readInlineSaveCopy(
      host([top], {
        base: workingRoot({
          name: "Parent",
          harness: "codex-cli",
          vars: { topic: "parent", audience: "devs" },
          steps: [
            { type: "workflow", workflow: top.session.authoredBase },
            { prompt: "parent-only step" },
          ],
        }),
      }),
      "panel",
      inlineAddress(["step-1"])
    );

    assert.ok(copy);
    assert.strictEqual(copy.mode, INLINE_FRAME_MODES.DEFINITION);
    assert.strictEqual(copy.displayName, "Verify");
    assert.strictEqual(copy.workflow.name, "Verify");
    assert.strictEqual(copy.workflow.harness, "codex-cli");
    assert.deepStrictEqual(copy.workflow.vars, {
      topic: "parent",
      audience: "devs",
    });
    assert.deepStrictEqual(copy.workflow.steps, [
      { prompt: "Write about {{topic}}" },
    ]);
    assert.deepStrictEqual(copy.inheritedKeys, ["harness"]);
    assert.deepStrictEqual(copy.inheritedVars, ["topic", "audience"]);
    assert.strictEqual(
      copy.sourceDefinitionPath,
      "/ws/flows/parent.ctrlyoke.yaml"
    );
    assert.strictEqual(typeof copy.workflow.schemaVersion, "number");
  });

  test("an inline workflow's own name wins over its wrapper's label", async () => {
    const copy = await readInlineSaveCopy(
      host([
        frame(
          ["step-1"],
          { name: "Lint pass", steps: [{ prompt: "lint" }] },
          { label: "Step 1" }
        ),
      ]),
      "panel",
      inlineAddress(["step-1"])
    );
    assert.strictEqual(copy?.displayName, "Lint pass");
    assert.strictEqual(copy?.workflow.name, "Lint pass");
  });

  test("a run-mode frame copies the child run's own workflow, runtime stripped", async () => {
    const top = frame(
      ["step-1"],
      { steps: [{ prompt: "authored" }] },
      { label: "Verify", mode: INLINE_FRAME_MODES.RUN, runAddress: CHILD_RUN }
    );
    const copy = await readInlineSaveCopy(
      host([top], {
        childRun: workingRoot({
          model: "child-model",
          steps: [
            {
              prompt: "ran",
              _runtime: { stepId: "s1", status: "completed" },
            },
          ],
        }),
      }),
      "panel",
      inlineAddress(["step-1"])
    );

    assert.ok(copy);
    assert.strictEqual(copy.mode, INLINE_FRAME_MODES.RUN);
    assert.strictEqual(copy.workflow.name, "Verify");
    assert.strictEqual(copy.workflow.model, "child-model");
    assert.deepStrictEqual(copy.workflow.steps, [{ prompt: "ran" }]);
    assert.strictEqual("_runtime" in copy.workflow, false);
    assert.strictEqual(
      copy.sourceDefinitionPath,
      "/ws/flows/child-base.ctrlyoke.yaml"
    );
  });

  test("a definition frame below a run-mode frame inherits from the child run, not the base", async () => {
    const runFrame = frame(
      ["step-1"],
      { steps: [] },
      { mode: INLINE_FRAME_MODES.RUN, runAddress: CHILD_RUN }
    );
    const top = frame(
      ["step-1", "0"],
      { steps: [{ prompt: "nested" }] },
      { label: "Nested" }
    );
    const copy = await readInlineSaveCopy(
      host([runFrame, top], {
        base: workingRoot({ harness: "codex-cli" }),
        childRun: workingRoot({ harness: "claude-cli" }),
      }),
      "panel",
      inlineAddress(["step-1", "0"])
    );

    assert.strictEqual(copy?.workflow.harness, "claude-cli");
    assert.strictEqual(
      copy?.sourceDefinitionPath,
      "/ws/flows/child-base.ctrlyoke.yaml"
    );
  });

  test("refuses an inline workflow its parent does not hold yet", async () => {
    await assert.rejects(
      readInlineSaveCopy(
        host([frame(["step-1"], { steps: [] }, { committed: false })]),
        "panel",
        inlineAddress(["step-1"])
      ),
      { message: INLINE_SAVE_UNCOMMITTED_MESSAGE }
    );
  });

  test("answers nothing once the client views something else", async () => {
    const copy = await readInlineSaveCopy(
      host([frame(["step-2"], { steps: [{ prompt: "x" }] })]),
      "panel",
      inlineAddress(["step-1"])
    );
    assert.strictEqual(copy, undefined);
  });
});
