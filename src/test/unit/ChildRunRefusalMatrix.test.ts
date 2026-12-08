import { updateChildFinalStep } from "../helpers/queueStepMutation";
import { workflowStep, promptStep } from "../helpers/workflowStepAssertions";
import { projectInlineDefinition } from "../../core/InlineProjection";
import * as assert from "assert";
import * as fs from "fs/promises";
import { suite, setup, teardown, test } from "mocha";
import type { PromptStep, WorkingFile } from "../../types/CtrlYokeTypes";
import {
  EXECUTION_MODES,
  EXECUTION_STATES,
  HARNESS_IDS,
  RUN_CONTINUATION_ACTIONS,
} from "../../types/DashboardConstants";
import type { ChildRunAddress } from "../../types/SubWorkflowTypes";
import {
  ChildDefinitionTransaction,
  changedRootKeys,
} from "../../core/orchestration/ChildDefinitionTransaction";
import {
  ChildRunDirectActionError,
  directContinuationOf,
} from "../../core/orchestration/ChildRunDirectAction";
import { ChildRunStore } from "../../core/orchestration/ChildRunStore";
import { writeChildRunStateFile } from "../../core/orchestration/ChildRunStateFile";
import { RunContinuationService } from "../../core/orchestration/RunContinuationService";
import { WorkflowLineageRepository } from "../../core/orchestration/WorkflowLineageRepository";
import { wrapperBodyOf } from "../../core/InlineProjection";
import { childSegmentOfInlineSegment } from "../../utils/ChildRunSelector";
import { childAddressOf } from "../../utils/ChildRunIdentity";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import {
  inlineWrapperStep,
  writeJoinedChildRunFixture,
} from "../helpers/childRunTree";
import {
  createRunParent,
  readWorkingFile,
} from "../helpers/inlineProjectionHarness";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";

const RAN = { startedAt: 110, completedAt: 120 };
const BODY = ["c1", "c2", "c3", "c4"].map((stepId) => ({
  stepId,
  prompt: stepId,
}));

/**
 * What a caller may do to a joined inline child (phase 4 scope): append, edit,
 * remove and reorder its steps go through `ChildDefinitionTransaction`; its
 * settings, "continue from step N" and Re-run stay refused. This file drives
 * the service entry points the CLI (`step`, `append`, `continue`), the MCP
 * tools and the dashboard host all share; the CLI binary, MCP server and
 * dashboard router have their own cases beside their other tests (the matrix
 * is in the commit message).
 */
suite("joined inline child: allowed and refused actions", () => {
  let root: string;
  setup(async () => {
    root = await makeTempDir("child-refusal-matrix-");
  });
  teardown(async () => {
    await removeTempDir(root);
  });

  async function joinedChild(
    options: { pendingRewind?: boolean } = {}
  ): Promise<{
    address: ChildRunAddress;
    runPath: string;
    revision(): Promise<number>;
    rootBytes(): Promise<string>;
    body(): Promise<string[]>;
    readBody(): Promise<{ finalStep?: PromptStep }>;
  }> {
    const wrapper = inlineWrapperStep("wrapper", BODY);
    const parent = await createRunParent(root, [wrapper], 0);
    const file = await readWorkingFile(parent.runPath);
    const child = [
      { segment: childSegmentOfInlineSegment(parent.wrapperId), attempt: 1 },
    ];
    const address = childAddressOf(parent, child);
    await writeJoinedChildRunFixture({
      stateRoot: root,
      ...parent,
      child,
      wrapper: workflowStep(file.steps![0]),
      runtimeById: { c1: RAN },
      currentIndex: 1,
      state: EXECUTION_STATES.STOPPED,
    });
    if (options.pendingRewind) {
      const statePath = WorkflowPaths.childRunStatePath(root, address);
      const state = JSON.parse(await fs.readFile(statePath, "utf8"));
      state.runtime.pendingRewind = { fromIndex: 1, createdAt: 1 };
      await writeChildRunStateFile(statePath, state, { skipLock: true });
    }
    return {
      address,
      runPath: parent.runPath,
      revision: async () =>
        (await readWorkingFile(parent.runPath)).definitionRevision ?? 1,
      rootBytes: () => fs.readFile(parent.runPath, "utf8"),
      readBody: async () => {
        const body = projectInlineDefinition(
          wrapperBodyOf((await readWorkingFile(parent.runPath)).steps![0])!.body
        );
        return {
          finalStep: body.finalStep ? promptStep(body.finalStep) : undefined,
        };
      },
      body: async () =>
        projectInlineDefinition(
          wrapperBodyOf((await readWorkingFile(parent.runPath)).steps![0])!.body
        ).steps!.map((step) => promptStep(step).prompt),
    };
  }

  test("append, edit, remove, reorder and a final step are allowed through the shared service", async () => {
    const { address, revision, body, readBody } = await joinedChild();
    const repository = new WorkflowLineageRepository();

    await RunContinuationService.appendStepsToRun(
      root,
      address,
      [{ prompt: "c5" }],
      await revision(),
      100,
      repository
    );
    assert.deepStrictEqual(await body(), ["c1", "c2", "c3", "c4", "c5"]);

    await RunContinuationService.editStepAtRun(
      root,
      address,
      1,
      { updates: { prompt: "c2 edited" } },
      await revision(),
      repository
    );
    assert.deepStrictEqual(await body(), ["c1", "c2 edited", "c3", "c4", "c5"]);

    await RunContinuationService.removeStepsAtRun(
      root,
      address,
      [3],
      await revision(),
      repository
    );
    assert.deepStrictEqual(await body(), ["c1", "c2 edited", "c3", "c5"]);

    await RunContinuationService.reorderStepsAtRun(
      root,
      address,
      [3, 2, 1],
      await revision(),
      repository
    );
    assert.deepStrictEqual(await body(), ["c1", "c5", "c3", "c2 edited"]);

    await updateChildFinalStep(
      root,
      address,
      { prompt: "wrap up" },
      undefined,
      await revision(),
      repository
    );
    assert.strictEqual((await readBody()).finalStep?.prompt, "wrap up");
  });

  test("continue from step N and Re-run of a child are refused, even from a host-vouched address", async () => {
    const { address, rootBytes } = await joinedChild();
    const before = await rootBytes();
    const repository = new WorkflowLineageRepository();
    const candidates: ChildRunAddress[] = [
      address,
      directContinuationOf(address),
    ];
    for (const candidate of candidates) {
      await assert.rejects(
        RunContinuationService.validateContinuationTarget(
          root,
          candidate,
          repository,
          RUN_CONTINUATION_ACTIONS.RERUN
        ),
        (error: unknown) =>
          error instanceof ChildRunDirectActionError &&
          /Cannot re-run a sub-workflow child run directly/.test(error.message)
      );
    }
    // A plain address may not continue; only a host
    // that vouched for the continuation (`directContinuationOf`) may.
    for (const candidate of [address]) {
      await assert.rejects(
        RunContinuationService.validateContinuationTarget(
          root,
          candidate,
          repository,
          RUN_CONTINUATION_ACTIONS.CONTINUE
        ),
        ChildRunDirectActionError
      );
    }
    assert.strictEqual(await rootBytes(), before);
  });

  test("a rewind pending on the child refuses every definition change", async () => {
    const { address, revision, rootBytes } = await joinedChild({
      pendingRewind: true,
    });
    const before = await rootBytes();
    await assert.rejects(
      RunContinuationService.appendStepsToRun(
        root,
        address,
        [{ prompt: "late" }],
        await revision(),
        100
      ),
      /continuation from an earlier step is pending/
    );
    await assert.rejects(
      RunContinuationService.editStepAtRun(
        root,
        address,
        2,
        { updates: { prompt: "late" } },
        await revision()
      ),
      /continuation from an earlier step is pending/
    );
    assert.strictEqual(await rootBytes(), before);
  });

  suite("settings", () => {
    const mutate = async (
      address: ChildRunAddress,
      revision: number,
      change: Partial<WorkingFile>
    ) =>
      ChildDefinitionTransaction.mutate(
        root,
        address,
        revision,
        (joined) => ({ workingFile: { ...joined, ...change }, result: 0 }),
        { action: RUN_CONTINUATION_ACTIONS.EDIT }
      );

    for (const [key, value] of [
      ["harness", HARNESS_IDS.CODEX_CLI],
      ["model", "some-model"],
      ["vars", { greeting: "hello" }],
      ["executionMode", EXECUTION_MODES.HEADLESS],
    ] as const) {
      test(`a transform that changes the child's ${key} is refused by name and writes nothing`, async () => {
        const { address, revision, rootBytes } = await joinedChild();
        const before = await rootBytes();
        await assert.rejects(
          mutate(address, await revision(), { [key]: value }),
          (error: unknown) =>
            error instanceof Error &&
            error.message.includes(
              `reaches outside its own definition settings (${key})`
            )
        );
        assert.strictEqual(await rootBytes(), before);
        assert.strictEqual(
          (await ChildRunStore.readJoined(root, address)).trusted,
          true
        );
      });
    }

    test("persists a preset-only addition to a joined child", async () => {
      const { address, revision, runPath } = await joinedChild();
      const result = await ChildDefinitionTransaction.mutate(
        root,
        address,
        await revision(),
        (joined) => ({
          workingFile: {
            ...joined,
            conditions: { gate: { usedAs: "any", script: "true" } },
          },
          result: 0,
        }),
        { action: RUN_CONTINUATION_ACTIONS.APPEND }
      );
      assert.strictEqual(result.changed, true);
      const parent = await readWorkingFile(runPath);
      const child = projectInlineDefinition(
        wrapperBodyOf(parent.steps![0])!.body
      );
      assert.deepStrictEqual(child.conditions, {
        gate: { usedAs: "any", script: "true" },
      });
    });

    test("several changed settings are all named, sorted", async () => {
      const { address, revision } = await joinedChild();
      await assert.rejects(
        mutate(address, await revision(), {
          model: "m",
          harness: HARNESS_IDS.CODEX_CLI,
        }),
        /settings \(harness, model\)/
      );
    });

    test("a settings change alongside a legal step edit refuses the whole change", async () => {
      const { address, revision, body } = await joinedChild();
      await assert.rejects(
        ChildDefinitionTransaction.mutate(
          root,
          address,
          await revision(),
          (joined) => ({
            workingFile: {
              ...joined,
              model: "m",
              steps: [
                ...joined.steps!,
                { prompt: "c5", _runtime: { stepId: "c5" } },
              ],
            },
            result: 0,
          }),
          { action: RUN_CONTINUATION_ACTIONS.APPEND }
        ),
        /settings \(model\)/
      );
      assert.deepStrictEqual(await body(), ["c1", "c2", "c3", "c4"]);
    });

    test("changedRootKeys ignores steps, groups, final step and runtime", () => {
      const before: WorkingFile = {
        startedAt: 1,
        definitionRevision: 1,
        steps: [{ prompt: "a" }],
        harness: HARNESS_IDS.CLAUDE_CLI,
      };
      const after: WorkingFile = {
        ...before,
        steps: [{ prompt: "b" }],
        parallelGroups: [],
        finalStep: { prompt: "f" },
        startedAt: 1,
        definitionRevision: 1,
        _runtime: {
          currentIndex: 3,
          executionState: EXECUTION_STATES.RUNNING,
        },
      };
      assert.deepStrictEqual(changedRootKeys(before, after), []);
      assert.deepStrictEqual(
        changedRootKeys(before, { ...before, harness: undefined, model: "m" }),
        ["harness", "model"]
      );
    });

    test("changedRootKeys lets a preset catalog gain entries and refuses a changed or removed one", () => {
      const gate = { usedAs: "any", script: "npm test" } as any;
      const before: WorkingFile = {
        startedAt: 1,
        definitionRevision: 1,
        steps: [{ prompt: "a" }],
        conditions: { tests: gate },
      };
      assert.deepStrictEqual(
        changedRootKeys(before, {
          ...before,
          conditions: { tests: gate, lint: gate },
          worktreePresets: { isolated: { mode: "managed" } },
          stepPresets: { fix: { step: { prompt: "fix" } } },
        }),
        []
      );
      assert.deepStrictEqual(
        changedRootKeys(before, {
          ...before,
          conditions: { tests: { ...gate, script: "other" } },
        }),
        ["conditions"]
      );
      assert.deepStrictEqual(
        changedRootKeys(before, { ...before, conditions: {} }),
        ["conditions"]
      );
      assert.deepStrictEqual(
        changedRootKeys(before, { ...before, conditions: undefined }),
        ["conditions"]
      );
    });
  });
});
