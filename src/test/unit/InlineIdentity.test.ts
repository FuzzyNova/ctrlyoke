import * as assert from "assert";
import { suite, test } from "mocha";
import {
  applyInlineIdentities,
  inlineIdAllocator,
  readInlineIdentities,
  reduceInlineRuntimeToIdentities,
  stripInlineIdentities,
  withInlineDefinitionIdentities,
  withInlineIdentities,
} from "../../core/InlineIdentity";
import {
  projectInlineDefinition,
  toAuthoredInlineDefinition,
} from "../../core/InlineProjection";
import {
  buildAuthoredWorkflow,
  stripStepRuntime,
} from "../../core/WorkflowStepSanitizer";
import type {
  AuthoredInlineWorkflowDefinition,
  PromptFile,
  SubWorkflowStep,
  WorkflowStep,
} from "../../types/CtrlYokeTypes";

/** A body as a run file holds it: `body` is cast, since ids are not authored. */
function body(value: unknown): AuthoredInlineWorkflowDefinition {
  return value as AuthoredInlineWorkflowDefinition;
}

function stepsOf(file: { steps?: WorkflowStep[] }): WorkflowStep[] {
  return file.steps ?? [];
}

function wrapper(workflow: unknown, extra: object = {}): SubWorkflowStep {
  return { type: "workflow", workflow, ...extra } as SubWorkflowStep;
}

/** The ids of a queue body in reading order: steps, members, then groups. */
function idsOf(definition: unknown): { steps: unknown[]; groups: unknown[] } {
  const { stepIds, groupIds } = readInlineIdentities(definition);
  return { steps: [...stepIds], groups: [...groupIds] };
}

suite("InlineIdentity", () => {
  suite("withInlineDefinitionIdentities", () => {
    test("a body with no ids gets the positional ones its projection uses", () => {
      const filled = withInlineDefinitionIdentities(
        body({
          steps: [
            { prompt: "a" },
            { parallel: [{ prompt: "b" }, { prompt: "c" }] },
            { prompt: "d" },
            { parallel: [{ prompt: "e" }, { prompt: "f" }] },
          ],
        })
      );
      assert.deepStrictEqual(idsOf(filled), {
        steps: ["p1", "p2.1", "p2.2", "p3", "p4.1", "p4.2"],
        groups: ["inline-1", "inline-2"],
      });
      const projection = projectInlineDefinition(
        body({
          steps: [
            { prompt: "a" },
            { parallel: [{ prompt: "b" }, { prompt: "c" }] },
            { prompt: "d" },
            { parallel: [{ prompt: "e" }, { prompt: "f" }] },
          ],
        })
      );
      assert.deepStrictEqual(
        stepsOf(projection).map((s) => s._runtime?.stepId),
        idsOf(filled).steps
      );
      assert.deepStrictEqual(
        projection.parallelGroups?.map((g) => g.id),
        idsOf(filled).groups
      );
    });

    test("a body with some ids gives each missing one the next unused id", () => {
      const filled = withInlineDefinitionIdentities(
        body({
          steps: [
            { prompt: "a", _runtime: { stepId: "p1" } },
            { prompt: "b" },
            { prompt: "c", _runtime: { stepId: "p5" } },
            {
              parallel: [{ prompt: "d" }, { prompt: "e" }],
              _runtime: { groupId: "inline-3" },
            },
            { parallel: [{ prompt: "f" }, { prompt: "g" }] },
          ],
        })
      );
      assert.deepStrictEqual(idsOf(filled), {
        steps: ["p1", "p6", "p5", "p7", "p8", "p9", "p10"],
        groups: ["inline-3", "inline-4"],
      });
    });

    test("ids that are not positional are kept and ignored when counting", () => {
      const filled = withInlineDefinitionIdentities(
        body({
          steps: [
            { prompt: "a", _runtime: { stepId: "7d3f-uuid" } },
            { prompt: "b" },
          ],
        })
      );
      assert.deepStrictEqual(idsOf(filled).steps, ["7d3f-uuid", "p1"]);
    });

    test("is idempotent and returns the same object when nothing is missing", () => {
      const once = withInlineDefinitionIdentities(
        body({ steps: [{ prompt: "a" }, { prompt: "b" }] })
      );
      assert.strictEqual(withInlineDefinitionIdentities(once), once);
      assert.deepStrictEqual(
        withInlineDefinitionIdentities(structuredClone(once)),
        once
      );
    });

    test("does not mutate its input", () => {
      const input = body({ steps: [{ prompt: "a" }] });
      const snapshot = structuredClone(input);
      withInlineDefinitionIdentities(input);
      assert.deepStrictEqual(input, snapshot);
    });

    test("every nested body has its own namespace", () => {
      const filled = withInlineDefinitionIdentities(
        body({
          steps: [
            { prompt: "outer a" },
            {
              type: "workflow",
              workflow: {
                steps: [
                  { prompt: "inner a" },
                  { parallel: [{ prompt: "m1" }, { prompt: "m2" }] },
                  {
                    type: "workflow",
                    workflow: { steps: [{ prompt: "deep" }] },
                  },
                ],
                finalStep: {
                  type: "workflow",
                  workflow: { steps: [{ prompt: "final inner" }] },
                },
              },
            },
          ],
        })
      );
      const outer = filled as unknown as { steps: SubWorkflowStep[] };
      assert.deepStrictEqual(idsOf(filled).steps, ["p1", "p2"]);
      const inner = outer.steps[1].workflow;
      assert.deepStrictEqual(idsOf(inner), {
        steps: ["p1", "p2.1", "p2.2", "p3"],
        groups: ["inline-1"],
      });
      const innerSteps = (inner as { steps: SubWorkflowStep[] }).steps;
      assert.deepStrictEqual(idsOf(innerSteps[2].workflow).steps, ["p1"]);
      // A finalStep is addressed by its constant key, so it gets no id of its
      // own, but the body it wraps is a definition like any other.
      const finalStep = (inner as { finalStep: SubWorkflowStep }).finalStep;
      assert.strictEqual(finalStep._runtime, undefined);
      assert.deepStrictEqual(idsOf(finalStep.workflow).steps, ["p1"]);
    });

    test("a single-step shorthand holds no ids, but a workflow shorthand's body does", () => {
      const prompt = body({ prompt: "only" });
      assert.strictEqual(withInlineDefinitionIdentities(prompt), prompt);
      const shorthand = withInlineDefinitionIdentities(
        body({
          type: "workflow",
          workflow: { steps: [{ prompt: "a" }, { prompt: "b" }] },
        })
      ) as unknown as SubWorkflowStep;
      assert.strictEqual(shorthand._runtime, undefined);
      assert.deepStrictEqual(idsOf(shorthand.workflow).steps, ["p1", "p2"]);
    });

    test("a final-step-only body is walked", () => {
      const filled = withInlineDefinitionIdentities(
        body({
          finalStep: {
            type: "workflow",
            workflow: { steps: [{ prompt: "x" }] },
          },
        })
      ) as unknown as { finalStep: SubWorkflowStep };
      assert.deepStrictEqual(idsOf(filled.finalStep.workflow).steps, ["p1"]);
    });
  });

  suite("withInlineIdentities", () => {
    test("fills the inline bodies of queue steps, members and the final step", () => {
      const file = {
        steps: [
          { prompt: "plain" },
          wrapper({ steps: [{ prompt: "a" }, { prompt: "b" }] }),
        ],
        finalStep: wrapper({ steps: [{ prompt: "z" }] }),
      } as unknown as PromptFile;
      const filled = withInlineIdentities(file);
      assert.deepStrictEqual(
        idsOf((stepsOf(filled)[1] as SubWorkflowStep).workflow).steps,
        ["p1", "p2"]
      );
      assert.deepStrictEqual(
        idsOf((filled.finalStep as SubWorkflowStep).workflow).steps,
        ["p1"]
      );
      // The top-level steps are not inline bodies and keep what they hold.
      assert.strictEqual(stepsOf(filled)[0], stepsOf(file)[0]);
      assert.strictEqual(withInlineIdentities(filled), filled);
    });

    test("leaves a file with no inline body untouched", () => {
      const file = { steps: [{ prompt: "a" }, { prompt: "b" }] } as PromptFile;
      assert.strictEqual(withInlineIdentities(file), file);
    });
  });

  suite("read and apply", () => {
    test("reads ids in flat order and applies them to a flat copy", () => {
      const filled = withInlineDefinitionIdentities(
        body({
          steps: [
            { prompt: "a" },
            { parallel: [{ prompt: "b" }, { prompt: "c" }] },
          ],
        })
      );
      const identities = readInlineIdentities(filled);
      const flat = {
        steps: [{ prompt: "a" }, { prompt: "b" }, { prompt: "c" }],
        parallelGroups: [
          { id: "random-uuid", startIndex: 1, endIndex: 2, failFast: true },
        ],
      } as unknown as PromptFile;
      const applied = applyInlineIdentities(flat, identities);
      assert.deepStrictEqual(
        stepsOf(applied).map((s) => s._runtime?.stepId),
        ["p1", "p2.1", "p2.2"]
      );
      assert.strictEqual(applied.parallelGroups?.[0].id, "inline-1");
      assert.strictEqual(flat.parallelGroups?.[0].id, "random-uuid");
      assert.strictEqual(stepsOf(flat)[0]._runtime, undefined);
    });

    test("a position with no id keeps whatever the flat file gave it", () => {
      const applied = applyInlineIdentities(
        {
          steps: [{ prompt: "a" }, { prompt: "b" }] as WorkflowStep[],
        },
        { stepIds: ["x", undefined], groupIds: [] }
      );
      assert.deepStrictEqual(
        stepsOf(applied).map((s) => s._runtime?.stepId),
        ["x", undefined]
      );
    });

    test("a shorthand has nothing to read", () => {
      assert.deepStrictEqual(readInlineIdentities(body({ prompt: "x" })), {
        stepIds: [],
        groupIds: [],
      });
    });
  });

  suite("inlineIdAllocator", () => {
    test("returns ids above every one in use, counting up", () => {
      const allocator = inlineIdAllocator({
        steps: [
          { prompt: "a", _runtime: { stepId: "p2" } },
          { prompt: "b", _runtime: { stepId: "p10.2" } },
          { prompt: "c", _runtime: { stepId: "some-uuid" } },
        ] as WorkflowStep[],
        parallelGroups: [{ id: "inline-4" }, { id: "a-uuid" }],
      });
      assert.deepStrictEqual(
        [
          allocator.stepId(),
          allocator.stepId(),
          allocator.groupId(),
          allocator.groupId(),
        ],
        ["p11", "p12", "inline-5", "inline-6"]
      );
    });

    test("an empty definition starts at p1 and inline-1", () => {
      const allocator = inlineIdAllocator({});
      assert.deepStrictEqual(
        [allocator.stepId(), allocator.groupId()],
        ["p1", "inline-1"]
      );
    });
  });

  suite("stripping", () => {
    const withIds = (): AuthoredInlineWorkflowDefinition =>
      withInlineDefinitionIdentities(
        body({
          steps: [
            { prompt: "a" },
            {
              parallel: [
                { prompt: "b" },
                {
                  type: "workflow",
                  workflow: { steps: [{ prompt: "n" }] },
                },
              ],
            },
          ],
          finalStep: { prompt: "f" },
        })
      );

    test("stripInlineIdentities inverts the fill", () => {
      const authored = body({
        steps: [
          { prompt: "a" },
          {
            parallel: [
              { prompt: "b" },
              { type: "workflow", workflow: { steps: [{ prompt: "n" }] } },
            ],
          },
        ],
        finalStep: { prompt: "f" },
      });
      assert.notDeepStrictEqual(withIds(), authored);
      assert.deepStrictEqual(stripInlineIdentities(withIds()), authored);
      assert.strictEqual(stripInlineIdentities(authored), authored);
    });

    test("reduceInlineRuntimeToIdentities keeps exactly the two id shapes", () => {
      const dirty = withIds() as unknown as {
        steps: Record<string, any>[];
        finalStep: Record<string, any>;
      };
      Object.assign(dirty, { _runtime: { sessionId: "root" } });
      dirty.steps[0]._runtime.sessionId = "leak";
      dirty.steps[1]._runtime.terminalStatus = "completed";
      dirty.finalStep._runtime = { stepId: "p9", sessionId: "leak" };
      const reduced = reduceInlineRuntimeToIdentities(dirty) as unknown as {
        _runtime?: unknown;
        steps: Record<string, any>[];
        finalStep: Record<string, any>;
      };
      assert.strictEqual(reduced._runtime, undefined);
      assert.deepStrictEqual(reduced.steps[0]._runtime, { stepId: "p1" });
      assert.deepStrictEqual(reduced.steps[1]._runtime, {
        groupId: "inline-1",
      });
      assert.deepStrictEqual(reduced.steps[1].parallel[1]._runtime, {
        stepId: "p2.2",
      });
      assert.deepStrictEqual(
        reduced.steps[1].parallel[1].workflow.steps[0]._runtime,
        { stepId: "p1" }
      );
      assert.strictEqual(reduced.finalStep._runtime, undefined);
    });
  });

  suite("authored exits strip the ids", () => {
    const runBody = (): AuthoredInlineWorkflowDefinition =>
      withInlineDefinitionIdentities(
        body({
          steps: [
            { prompt: "a" },
            {
              parallel: [
                { prompt: "b" },
                { type: "workflow", workflow: { steps: [{ prompt: "n" }] } },
              ],
            },
          ],
        })
      );
    const authoredBody = (): AuthoredInlineWorkflowDefinition =>
      stripInlineIdentities(runBody());

    function containsRuntime(value: unknown): boolean {
      return JSON.stringify(value).includes("_runtime");
    }

    test("Save, Save As, template save and bundle export", () => {
      assert.ok(containsRuntime(runBody()));
      const authored = buildAuthoredWorkflow({
        steps: [wrapper(runBody())],
      }) as { steps: SubWorkflowStep[] };
      assert.strictEqual(containsRuntime(authored), false);
      assert.deepStrictEqual(authored.steps[0].workflow, authoredBody());
    });

    test("Extract to file converts a projection back without ids", () => {
      const original = runBody();
      const projection = projectInlineDefinition(original);
      assert.deepStrictEqual(
        toAuthoredInlineDefinition(projection, original),
        authoredBody()
      );
    });

    test("seeding a run and timeline snapshots drop them from the wrapper's body", () => {
      const [stripped] = stripStepRuntime([wrapper(runBody())]);
      assert.strictEqual(containsRuntime(stripped), false);
      assert.deepStrictEqual(
        (stripped as SubWorkflowStep).workflow,
        authoredBody()
      );
    });
  });
});
