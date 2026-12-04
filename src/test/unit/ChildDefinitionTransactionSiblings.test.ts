import { SUB_WORKFLOW_SOURCE_KINDS } from "../../types/SubWorkflowTypes";
import { snapshotDefinitionOf } from "../../core/ResolvedWorkflowSnapshot";
import {
  projectInlineDefinition,
  wrapperBodyOf,
} from "../../core/InlineProjection";
import * as assert from "assert";
import * as fs from "fs/promises";
import * as path from "path";
import { suite, setup, teardown, test } from "mocha";
import { ChildDefinitionTransaction } from "../../core/orchestration/ChildDefinitionTransaction";
import { ChildRunStore } from "../../core/orchestration/ChildRunStore";
import type {
  SubWorkflowStep,
  WorkingFile,
  WorkflowStep,
} from "../../types/CtrlYokeTypes";
import {
  EXECUTION_STATES,
  PARALLEL_GROUP_ADMISSION,
  RUN_CONTINUATION_ACTIONS,
  type RunContinuationAction,
} from "../../types/DashboardConstants";
import type { ChildRunAddress } from "../../types/SubWorkflowTypes";
import { childSegmentOfInlineSegment } from "../../utils/ChildRunSelector";
import { withFileLock } from "../../utils/FileLockUtils";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { childAddressOf } from "../../utils/WorkflowPaths";
import { writeChildRunStateFile } from "../../core/orchestration/ChildRunStateFile";
import {
  inlineWrapperStep,
  fileWrapperStep,
  writeJoinedChildRunFixture,
} from "../helpers/childRunTree";
import {
  createRunParent,
  readWorkingFile,
} from "../helpers/inlineProjectionHarness";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";
import { writeTrustedRunFile } from "../helpers/trustedRunFile";

const RAN = { startedAt: 110, completedAt: 120 };
const BODY = ["p1", "p2", "p3"].map((stepId) => ({ stepId, prompt: stepId }));
const HEAD_STEP: WorkflowStep = { prompt: "head" };

/** p1 and p2 as one parallel group, then p3 (an authored inline body). */
const GROUPED_WRAPPER: SubWorkflowStep = {
  type: "workflow",
  workflow: {
    steps: [
      {
        parallel: [
          { prompt: "p1", _runtime: { stepId: "p1" } },
          { prompt: "p2", _runtime: { stepId: "p2" } },
        ],
        failFast: true,
      },
      { prompt: "p3", _runtime: { stepId: "p3" } },
    ],
  },
  _runtime: { stepId: "wrapper" },
};

const pause = (ms: number) =>
  new Promise<"waiting">((resolve) => setTimeout(() => resolve("waiting"), ms));

type Transform = (joined: WorkingFile) => WorkingFile;

/**
 * Sibling attempts and passes share one wrapper body, so a step any of them
 * ran cannot change through another (design note, round 19).
 */
for (const source of Object.values(SUB_WORKFLOW_SOURCE_KINDS)) {
  suite(
    `ChildDefinitionTransaction: ${source} sibling attempts and passes`,
    () => {
      let root: string;
      setup(async () => {
        root = await makeTempDir("child-siblings-");
      });
      teardown(async () => {
        await removeTempDir(root);
      });

      /**
       * A parent whose wrapper (a queue step, or its `finalStep`) has two joined
       * children: the first ran the first `firstRan` steps, the second only `p1`.
       * Resolves to the second's address and a mutator against it.
       */
      async function twoChildren(
        inFinalStep: boolean,
        firstRan: number,
        options: {
          wrapper?: SubWorkflowStep;
          secondRan?: string[];
          samePass?: boolean;
        } = {}
      ) {
        let wrapper = options.wrapper ?? inlineWrapperStep("wrapper", BODY);
        if (source === SUB_WORKFLOW_SOURCE_KINDS.FILE) {
          const file = fileWrapperStep(
            "wrapper",
            BODY,
            path.join(root, "child.yaml")
          );
          file.resolvedWorkflow = {
            ...file.resolvedWorkflow!,
            definition: snapshotDefinitionOf(
              projectInlineDefinition(wrapperBodyOf(wrapper)!.body)
            ),
          };
          wrapper = file;
        }
        const parent = await createRunParent(
          root,
          inFinalStep ? [HEAD_STEP] : [wrapper],
          0
        );
        let working = await readWorkingFile(parent.runPath);
        let actual: SubWorkflowStep;
        let segments: [string, string];
        if (!inFinalStep) {
          const step = working.steps![0];
          assert.ok(step.type === "workflow");
          actual = step;
          const segment = childSegmentOfInlineSegment(parent.wrapperId);
          segments = [segment, segment];
        } else {
          working = { ...working, finalStep: wrapper };
          await writeTrustedRunFile(parent.runPath, working);
          actual = wrapper;
          segments = ["final-1", options.samePass ? "final-1" : "final-2"];
        }
        const fixture = {
          stateRoot: root,
          workflowKey: parent.workflowKey,
          runRef: parent.runRef,
          wrapper: actual,
        };
        const attempts: [number, number] =
          inFinalStep && !options.samePass ? [1, 1] : [1, 2];
        await writeJoinedChildRunFixture({
          ...fixture,
          child: [{ segment: segments[0], attempt: attempts[0] }],
          runtimeById: Object.fromEntries(
            BODY.slice(0, firstRan).map((step) => [step.stepId, RAN])
          ),
          currentIndex: firstRan,
        });
        await writeJoinedChildRunFixture({
          ...fixture,
          child: [{ segment: segments[1], attempt: attempts[1] }],
          runtimeById: Object.fromEntries(
            (options.secondRan ?? ["p1"]).map((stepId) => [stepId, RAN])
          ),
          currentIndex: 1,
          state: EXECUTION_STATES.STOPPED,
        });
        const addressOf = (index: 0 | 1) =>
          childAddressOf(
            { workflowKey: parent.workflowKey, runRef: parent.runRef },
            [{ segment: segments[index], attempt: attempts[index] }]
          );
        const mutateAt =
          (address: ChildRunAddress) =>
          async (
            transform: Transform,
            action: RunContinuationAction = RUN_CONTINUATION_ACTIONS.EDIT
          ) =>
            ChildDefinitionTransaction.mutate(
              root,
              address,
              working.definitionRevision ?? 1,
              (joined) => ({
                workingFile: transform(joined),
                result: undefined,
              }),
              { action }
            );
        const first = addressOf(0);
        const firstStatePath = WorkflowPaths.childRunStatePath(root, first);
        return {
          /** Through the second child (the other is its sibling). */
          mutate: mutateAt(addressOf(1)),
          mutateFirst: mutateAt(first),
          first,
          firstStatePath,
          /** Rewrite the first child's `run.json`, as its runtime flush would. */
          async flushFirst(change: (state: Record<string, any>) => void) {
            const state = JSON.parse(await fs.readFile(firstStatePath, "utf8"));
            change(state);
            await writeChildRunStateFile(firstStatePath, state, {
              skipLock: true,
            });
          },
        };
      }

      const editStep =
        (id: string): Transform =>
        (joined) => ({
          ...joined,
          steps: joined.steps!.map((step) =>
            step._runtime?.stepId === id ? { ...step, prompt: "edited" } : step
          ),
        });
      const removeStep =
        (id: string): Transform =>
        (joined) => ({
          ...joined,
          steps: joined.steps!.filter((step) => step._runtime?.stepId !== id),
        });
      const swapLast: Transform = (joined) => {
        const steps = [...joined.steps!];
        [steps[1], steps[2]] = [steps[2], steps[1]];
        return { ...joined, steps };
      };
      const append: Transform = (joined) => ({
        ...joined,
        steps: [
          ...joined.steps!,
          {
            prompt: "follow-up",
            _runtime: { stepId: "p4" },
          },
        ],
      });

      test("a step the first attempt ran is refused where one it did not run is not", async () => {
        const { mutate } = await twoChildren(false, 2);
        await assert.rejects(mutate(editStep("p2")), /already run|completed/);
        assert.strictEqual((await mutate(editStep("p3"))).changed, true);
      });

      for (const inFinalStep of [false, true]) {
        const kind = inFinalStep ? "final" : "queue";
        const label = inFinalStep ? "pass 1" : "attempt #1";
        test(`a step ${label} ran cannot be edited, removed or reordered through the other child`, async () => {
          const { mutate } = await twoChildren(inFinalStep, 3);
          await assert.rejects(mutate(editStep("p3")), /already run|completed/);
          await assert.rejects(
            mutate(removeStep("p3")),
            /already run|completed/
          );
          await assert.rejects(mutate(swapLast), /already run|completed/);
        });

        test(`an append through the other ${inFinalStep ? "pass" : "attempt"} still lands`, async () => {
          const { mutate } = await twoChildren(inFinalStep, 3);
          const commit = await mutate(append, RUN_CONTINUATION_ACTIONS.APPEND);
          assert.strictEqual(commit.changed, true);
          assert.strictEqual(commit.workingFile.steps?.length, 4);
        });

        test(`a step no sibling ran can still be edited (${kind})`, async () => {
          const { mutate } = await twoChildren(inFinalStep, 2);
          const commit = await mutate(editStep("p3"));
          assert.strictEqual(commit.changed, true);
        });
      }

      suite("sibling run state", () => {
        for (const samePass of [false, true]) {
          test(`a final-step sibling error names ${samePass ? "another attempt" : "another pass"}`, async () => {
            const { mutate, firstStatePath } = await twoChildren(true, 1, {
              samePass,
            });
            await fs.writeFile(firstStatePath, "{ invalid");
            await assert.rejects(
              mutate(editStep("p3")),
              samePass
                ? /sibling attempt .* could not be read/
                : /sibling final step pass 1 .* could not be read/
            );
          });
        }

        test("a flush that lands while the transaction waits for the sibling's lock refuses the edit", async () => {
          const { mutate, firstStatePath, flushFirst } = await twoChildren(
            false,
            1
          );
          let outcome!: ReturnType<typeof mutate>;
          await withFileLock(firstStatePath, async () => {
            outcome = mutate(editStep("p2"));
            outcome.catch(() => undefined);
            // The transaction cannot get past the held lock, so it is still pending.
            assert.strictEqual(
              await Promise.race([outcome, pause(300)]),
              "waiting"
            );
            await flushFirst((state) => {
              state.stepRuntime.p2 = { stepId: "p2", ...RAN };
            });
          });
          await assert.rejects(outcome, /already run|completed/);
        });

        test("a flush after the edit still sees its step, now edited", async () => {
          const { mutate, first, flushFirst } = await twoChildren(false, 1);
          assert.strictEqual((await mutate(editStep("p3"))).changed, true);
          await flushFirst((state) => {
            state.stepRuntime.p3 = { stepId: "p3", ...RAN };
          });
          const sibling = await ChildRunStore.readJoined(root, first);
          const p3 = sibling.workingFile.steps!.find(
            (step) => step._runtime?.stepId === "p3"
          );
          assert.ok(p3 && "prompt" in p3);
          assert.strictEqual(p3.prompt, "edited");
          assert.strictEqual(p3?._runtime?.startedAt, RAN.startedAt);
        });

        test("transactions through different siblings serialize their revisions", async () => {
          // Both transactions acquire the root descriptor lock first; this tests
          // revision serialization, not independent sibling lock ordering.
          const { mutate, mutateFirst } = await twoChildren(false, 1);
          const outcomes = await Promise.allSettled([
            mutateFirst(editStep("p3")),
            mutate(editStep("p2")),
          ]);
          assert.ok(
            outcomes.some((outcome) => outcome.status === "fulfilled"),
            "one lands"
          );
          for (const outcome of outcomes) {
            if (outcome.status === "rejected")
              assert.match(String(outcome.reason), /revision/);
          }
        });

        test("an inaccessible sibling state names the sibling", async function () {
          // Windows can require elevated privileges to create a symbolic link.
          if (process.platform === "win32") this.skip();
          const { mutate, first, firstStatePath } = await twoChildren(false, 1);
          await fs.rm(firstStatePath);
          await fs.symlink(path.basename(firstStatePath), firstStatePath);
          await assert.rejects(mutate(editStep("p3")), (error: Error) => {
            assert.match(error.message, /sibling attempt .* could not be read/);
            assert.ok(error.message.includes(first.runRef));
            assert.ok(error.message.includes(first.child[0].segment));
            return true;
          });
        });

        for (const [label, write, message] of [
          [
            "cannot be read",
            async (statePath: string) => fs.writeFile(statePath, "{ not json"),
            /sibling attempt .* could not be read/,
          ],
          [
            "has no step runtime",
            async (statePath: string) => fs.writeFile(statePath, "{}"),
            /sibling attempt .* is malformed/,
          ],
          [
            "was written by a newer ctrlyoke",
            async (statePath: string) =>
              fs.writeFile(statePath, JSON.stringify({ schemaVersion: 9999 })),
            /sibling attempt .* newer ctrlyoke/,
          ],
        ] as const) {
          test(`a sibling run.json that ${label} refuses the change, an append included`, async () => {
            const { mutate, firstStatePath } = await twoChildren(false, 1);
            await write(firstStatePath);
            await assert.rejects(mutate(editStep("p3")), message);
            await assert.rejects(
              mutate(append, RUN_CONTINUATION_ACTIONS.APPEND),
              message
            );
          });
        }

        test("a sibling with no run.json has run nothing", async () => {
          const { mutate, firstStatePath } = await twoChildren(false, 3);
          await fs.rm(firstStatePath);
          assert.strictEqual((await mutate(editStep("p3"))).changed, true);
        });

        test("removing the group a paused sibling is inside is refused", async () => {
          const { mutate, flushFirst } = await twoChildren(false, 0, {
            wrapper: GROUPED_WRAPPER,
            secondRan: [],
          });
          let groupId: string | undefined;
          await mutate((joined) => {
            groupId = joined.parallelGroups![0].id;
            return joined;
          });
          assert.ok(groupId, "the body has a group");
          await flushFirst((state) => {
            state.runtime.activeParallelGroup = {
              groupId,
              admission: PARALLEL_GROUP_ADMISSION.ACCEPTING,
            };
          });
          await assert.rejects(
            mutate((joined) => ({ ...joined, parallelGroups: [] })),
            /active parallel group .* is missing/
          );
        });
      });
    }
  );
}
