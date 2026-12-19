import { suite, test, setup, teardown } from "mocha";
import * as assert from "assert";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { TIMELINE_EVENT_TYPES } from "../../types/WorkflowTimelineTypes";
import {
  createExecutionHarness,
  type ExecutionHarness,
} from "./helpers/executionHarness";
import * as WorkflowPaths from "../../utils/WorkflowPaths";

/**
 * "Recording what ran": the reasoning effort a step resolved to is written to
 * the step's `_runtime` and to its `attemptStarted` timeline payload, and is
 * absent from both when nothing was requested (None).
 */
suite("Reasoning effort recording (load -> run)", function () {
  this.timeout(60_000);

  let workspace: string;
  let harness: ExecutionHarness | undefined;

  setup(async () => {
    workspace = await fs.mkdtemp(path.join(os.tmpdir(), "ctrlyoke-effort-"));
  });

  teardown(async () => {
    await harness?.dispose();
    harness = undefined;
    await fs.rm(workspace, {
      recursive: true,
      force: true,
      maxRetries: 30,
      retryDelay: 100,
    });
  });

  async function findFiles(root: string, fileName: string): Promise<string[]> {
    const matches: string[] = [];
    for (const entry of await fs.readdir(root, { withFileTypes: true })) {
      const entryPath = path.join(root, entry.name);
      if (entry.isDirectory()) {
        matches.push(...(await findFiles(entryPath, fileName)));
      } else if (entry.name === fileName) {
        matches.push(entryPath);
      }
    }
    return matches;
  }

  async function runAndRead(
    definition: Record<string, unknown>,
    onSend?: ExecutionHarness["integration"]["onSend"]
  ): Promise<{
    runtime: Record<string, unknown>;
    attemptEfforts: unknown[];
  }> {
    const filePath = path.join(workspace, "wf.ctrlyoke.json");
    await fs.writeFile(
      filePath,
      JSON.stringify({ steps: [{ prompt: "step 1" }], ...definition })
    );
    harness = createExecutionHarness(workspace);
    harness.integration.onSend = onSend;
    await harness.instance.loadPromptFile(filePath);
    await harness.instance.executeLoadedPromptFile();

    const runsRoot = WorkflowPaths.runsRoot(workspace);
    const [eventsPath] = await findFiles(runsRoot, "events.jsonl");
    const runFiles = (
      await findFiles(runsRoot, "workflow.ctrlyoke.json")
    ).filter((file) => path.basename(path.dirname(file)).startsWith("run-"));
    assert.ok(eventsPath, "the run must persist a timeline");
    assert.strictEqual(runFiles.length, 1, "the run must keep a working copy");
    const runtime = JSON.parse(await fs.readFile(runFiles[0], "utf8")).steps[0]
      ._runtime as Record<string, unknown>;
    const attemptEfforts = (await fs.readFile(eventsPath, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line))
      .filter(
        (event) =>
          event.eventType === TIMELINE_EVENT_TYPES.ATTEMPT_STARTED &&
          event.payload.kind === "ai"
      )
      .map((event) => event.payload.reasoningEffort);
    return { runtime, attemptEfforts };
  }

  test("records the resolved level on _runtime and attemptStarted", async () => {
    const recorded = await runAndRead({ reasoningEffort: "high" });

    assert.strictEqual(recorded.runtime.reasoningEffort, "high");
    assert.deepStrictEqual(recorded.attemptEfforts, ["high"]);
  });

  test("records no level on attemptStarted when None is set", async () => {
    const recorded = await runAndRead({ reasoningEffort: null });

    assert.strictEqual(recorded.runtime.reasoningEffort ?? null, null);
    assert.deepStrictEqual(recorded.attemptEfforts, [undefined]);
  });

  test("records no level when nothing sets one", async () => {
    const recorded = await runAndRead({});

    assert.strictEqual(recorded.runtime.reasoningEffort ?? null, null);
    assert.deepStrictEqual(recorded.attemptEfforts, [undefined]);
  });

  for (const [name, level] of [
    ["sent", "high"],
    ["withheld", undefined],
  ] as const) {
    test(`keeps the resolved level and records a ${name} launch decision on disk`, async () => {
      const recorded = await runAndRead(
        { reasoningEffort: "high" },
        async (_prompt, context) => {
          // The mock transport supplies the decision of a plan with or without a level.
          const persistence = context?.workingFilePersistence;
          assert.ok(context?.runtimeTarget);
          assert.ok(persistence?.persistSentReasoningEffort);
          await persistence.persistSentReasoningEffort(
            context.runtimeTarget,
            level
          );
          return { success: true, responseText: "ok" };
        }
      );

      assert.strictEqual(recorded.runtime.reasoningEffort, "high");
      assert.strictEqual(recorded.runtime.reasoningEffortPlanRecorded, true);
      assert.strictEqual(recorded.runtime.sentReasoningEffort, level);
      assert.strictEqual(
        "sentReasoningEffort" in recorded.runtime,
        level !== undefined
      );
      assert.deepStrictEqual(recorded.attemptEfforts, ["high"]);
    });
  }
});
