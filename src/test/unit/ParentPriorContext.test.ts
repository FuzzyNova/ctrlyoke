import { initializeLegacyChildRunAt } from "../helpers/legacyChildManifest";
import * as assert from "assert";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { setup, suite, teardown, test } from "mocha";
import { PromptFileParser } from "../../core/PromptFileParser";
import {
  isParentPriorContext,
  isPriorContextRunSource,
  isPreviousStepsPriorContext,
  type PriorContext,
  type RunRef,
  type WorkflowKey,
} from "../../types/CtrlYokeTypes";
import {
  COMPATIBILITY_DIAGNOSTIC_SEVERITIES,
  CTRLYOKE_FILE_KINDS,
  EXECUTION_STATES,
  FINAL_STEP_PHASES,
  PARENT_OUTPUT_PREVIEW_NOTE,
} from "../../types/DashboardConstants";
import { TIMELINE_EVENT_TYPES } from "../../types/WorkflowTimelineTypes";
import { buildPriorContextXmlFromItems } from "../../core/HarnessIntegration";
import { RunOutputResolver } from "../../core/orchestration/RunOutputResolver";
import { TimelineRecorder } from "../../core/orchestration/TimelineRecorder";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { writeTrustedRunFile } from "../helpers/trustedRunFile";
import { formatMergedPriorContextBody } from "../../utils/PriorContextMerge";
import { PriorContextPreviewBuilder } from "../../utils/PriorContextPreviewBuilder";
import {
  addedParentSelectors,
  assertNoAddedParentReads,
  parentSelectorsInStep,
  parentSelectorsInText,
} from "../../utils/ParentReferenceGuard";

function schemaErrorsFor(priorContext: unknown): string[] {
  const result = new PromptFileParser().validateWorkflowText(
    JSON.stringify({ steps: [{ prompt: "go", priorContext }] }),
    CTRLYOKE_FILE_KINDS.WORKFLOW_JSON
  );
  return result.issues
    .filter(
      (issue) => issue.severity === COMPATIBILITY_DIAGNOSTIC_SEVERITIES.ERROR
    )
    .map((issue) => `${issue.instancePath}: ${issue.message}`);
}

suite("{ parent } prior context", () => {
  suite("isParentPriorContext", () => {
    test("accepts the same-run selectors under parent", () => {
      for (const parent of [
        "previous",
        "all",
        "none",
        "finalStepAll",
        "finalStepPrevious",
        [1, 3],
        { previous: 2 },
      ]) {
        assert.strictEqual(
          isParentPriorContext({ parent }),
          true,
          String(parent)
        );
      }
    });

    test("rejects run addresses, nested parents and malformed selectors", () => {
      for (const value of [
        { parent: { parent: "previous" } },
        { parent: { workflow: "release", run: 2 } },
        { parent: [] },
        { parent: [0] },
        { parent: [1.5] },
        { parent: { previous: 0 } },
        { parent: "bogus" },
        { parent: 3 },
        {},
        { previous: 2 },
        { workflow: "release" },
        [1, 2],
        "previous",
        null,
        undefined,
      ]) {
        assert.strictEqual(
          isParentPriorContext(value),
          false,
          JSON.stringify(value)
        );
      }
    });

    test("no other object-form guard claims a { parent } value", () => {
      for (const parent of ["previous", [1], { previous: 2 }]) {
        const value = { parent } as PriorContext;
        assert.strictEqual(isPriorContextRunSource(value), false);
        assert.strictEqual(isPreviousStepsPriorContext(value), false);
      }
      assert.strictEqual(
        isParentPriorContext({ workflow: "release", run: 1 }),
        false
      );
      assert.strictEqual(isParentPriorContext({ previous: 2 }), false);
    });
  });

  suite("schema", () => {
    test("accepts { parent } with a keyword, step numbers or { previous: N }", () => {
      for (const parent of ["previous", "all", [1, 3], { previous: 2 }]) {
        assert.deepStrictEqual(schemaErrorsFor({ parent }), [], String(parent));
      }
    });

    test("still accepts the released priorContext forms", () => {
      for (const value of [
        "previous",
        [1, 2],
        { previous: 3 },
        { workflow: "release", run: 2 },
      ]) {
        assert.deepStrictEqual(
          schemaErrorsFor(value),
          [],
          JSON.stringify(value)
        );
      }
    });

    test("rejects a run address or another { parent } under parent, and stray keys", () => {
      for (const value of [
        { parent: { workflow: "release", run: 2 } },
        { parent: { parent: "previous" } },
        { parent: [] },
        { parent: [0] },
        { parent: { previous: 0 } },
        { parent: "bogus" },
        { parent: "previous", workflow: "release" },
        { parent: "previous", previous: 2 },
        {},
      ]) {
        assert.notDeepStrictEqual(
          schemaErrorsFor(value),
          [],
          JSON.stringify(value)
        );
      }
    });
  });

  suite("preview", () => {
    let workspaceRoot: string;
    const parentKey = "parent-2026-07-22T00-00-00" as WorkflowKey;
    const childKey = "child-2026-07-22T00-05-00" as WorkflowKey;
    const parentRunRef = "run-2026-07-22T00-00-00-000Z" as RunRef;
    const lineageChildRun = "run-2026-07-22T00-05-00-000Z" as RunRef;

    setup(async () => {
      workspaceRoot = await fs.mkdtemp(
        path.join(os.tmpdir(), "cy-parent-preview-")
      );
    });

    teardown(async () => {
      await fs.rm(WorkflowPaths.runsRoot(workspaceRoot), {
        recursive: true,
        force: true,
      });
      await fs.rm(workspaceRoot, { recursive: true, force: true });
    });

    test("a $parent: token previews as resolved when the parent runs, never as empty context", async () => {
      const unusedResolver = {
        resolvePriorContextItems: async () => {
          throw new Error("a parent read must not touch this run's history");
        },
      } as unknown as RunOutputResolver;
      assert.strictEqual(
        await PriorContextPreviewBuilder.buildPreview(
          "parent:step:summary:1-2",
          2,
          [],
          unusedResolver,
          "manifest.json",
          { workspaceRoot: "." }
        ),
        `<!-- $parent:step:summary:1-2: ${PARENT_OUTPUT_PREVIEW_NOTE} -->`
      );
    });

    test("resolves $parent: against a scoped child run's launch boundary and falls back to the note otherwise", async () => {
      const recorder = new TimelineRecorder();
      const resolver = new RunOutputResolver(recorder);
      const parentRunDir = WorkflowPaths.runDir(
        workspaceRoot,
        parentKey,
        parentRunRef
      );
      await fs.mkdir(parentRunDir, { recursive: true });
      const parentManifest = await recorder.initializeRunAt(
        parentRunDir,
        parentKey,
        1,
        1,
        EXECUTION_STATES.RUNNING,
        1,
        {
          workflowName: "Parent",
          steps: [{ prompt: "plan step" }, { prompt: "later step" }],
        }
      );
      await recorder.appendEvents(parentManifest, [
        {
          eventType: TIMELINE_EVENT_TYPES.ATTEMPT_STARTED,
          timestampMs: 10,
          target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
          runIndex: 0,
          attemptIndex: 0,
          definitionRevision: 1,
          payload: {
            kind: "ai",
            startReason: "initial",
            prompt: "plan step",
          },
        },
        {
          eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED,
          timestampMs: 11,
          target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
          runIndex: 0,
          attemptIndex: 0,
          definitionRevision: 1,
          responseKind: "ai",
          payload: {
            cliOutput: {
              structured: {
                events: [
                  { type: "text", data: { text: "parent plan output" } },
                ],
                metadata: {},
              },
              elapsed: 1,
              isStreaming: false,
            },
          },
        },
      ]);
      const launchManifest = await resolver.getManifest(parentManifest);
      const timelineCutoff = launchManifest.nextSequence - 1;

      // Output appended to the parent after the child launched must stay hidden.
      await recorder.appendEvents(parentManifest, [
        {
          eventType: TIMELINE_EVENT_TYPES.ATTEMPT_STARTED,
          timestampMs: 20,
          target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 1 },
          runIndex: 0,
          attemptIndex: 0,
          definitionRevision: 1,
          payload: {
            kind: "ai",
            startReason: "initial",
            prompt: "later step",
          },
        },
        {
          eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED,
          timestampMs: 21,
          target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 1 },
          runIndex: 0,
          attemptIndex: 0,
          definitionRevision: 1,
          responseKind: "ai",
          payload: {
            cliOutput: {
              structured: {
                events: [
                  { type: "text", data: { text: "post-launch parent output" } },
                ],
                metadata: {},
              },
              elapsed: 1,
              isStreaming: false,
            },
          },
        },
      ]);

      const childRunDir = WorkflowPaths.runDir(
        workspaceRoot,
        childKey,
        lineageChildRun
      );
      await fs.mkdir(childRunDir, { recursive: true });
      const childLaunchContext = {
        ancestorPaths: [],
        parentScope: {
          queueBoundary: 1,
          finalStepPassesVisible: 0,
          timelineCutoff,
          definitionRevision: 1,
        },
      };
      const childManifest = await initializeLegacyChildRunAt(
        recorder,
        childRunDir,
        childKey,
        1,
        12,
        EXECUTION_STATES.RUNNING,
        1,
        {
          workflowName: "Child",
          steps: [{ prompt: "local child step" }, { prompt: "use parent" }],
        },
        {
          workflowKey: parentKey,
          runRef: parentRunRef,
          phase: FINAL_STEP_PHASES.QUEUE,
          stepId: "s2",
        },
        childLaunchContext
      );
      await writeTrustedRunFile(
        WorkflowPaths.runFilePath(workspaceRoot, childKey, lineageChildRun),
        { steps: [] },
        { launchContext: childLaunchContext }
      );
      await recorder.appendEvents(childManifest, [
        {
          eventType: TIMELINE_EVENT_TYPES.ATTEMPT_STARTED,
          timestampMs: 13,
          target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
          runIndex: 0,
          attemptIndex: 0,
          definitionRevision: 1,
          payload: {
            kind: "ai",
            startReason: "initial",
            prompt: "local child step",
          },
        },
        {
          eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED,
          timestampMs: 14,
          target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
          runIndex: 0,
          attemptIndex: 0,
          definitionRevision: 1,
          responseKind: "ai",
          payload: {
            cliOutput: {
              structured: {
                events: [
                  { type: "text", data: { text: "child local output" } },
                ],
                metadata: {},
              },
              elapsed: 1,
              isStreaming: false,
            },
          },
        },
      ]);

      const parentPreview = await PriorContextPreviewBuilder.buildPreview(
        "parent:previous",
        0,
        [],
        resolver,
        childManifest,
        { workspaceRoot }
      );
      assert.match(parentPreview, /<step index="1" parent="true">/);
      assert.match(parentPreview, /parent plan output/);
      assert.doesNotMatch(parentPreview, /post-launch parent output/);

      // An out-of-range parent step index resolves to the note instead of throwing.
      assert.strictEqual(
        await PriorContextPreviewBuilder.buildPreview(
          "parent:step:2",
          0,
          [],
          resolver,
          childManifest,
          { workspaceRoot }
        ),
        `<!-- $parent:step:2: ${PARENT_OUTPUT_PREVIEW_NOTE} -->`
      );

      // Merged local + parent request combines both in one XML block.
      const mergedBody = formatMergedPriorContextBody([
        { context: "previous", detail: "full" },
        { context: { parent: "previous" }, detail: "full" },
      ]);
      const mergedPreview = await PriorContextPreviewBuilder.buildPreview(
        mergedBody,
        1,
        [{ prompt: "local child step" }, { prompt: "use parent" }],
        resolver,
        childManifest,
        { workspaceRoot }
      );
      assert.match(mergedPreview, /child local output/);
      assert.match(mergedPreview, /parent plan output/);

      // Root run (no parentRun) and unscoped run (no parentScope) return the note,
      // while keeping local context in a merged request.
      const rootRunRef = "run-2026-07-22T00-10-00-000Z" as RunRef;
      const rootRunDir = WorkflowPaths.runDir(
        workspaceRoot,
        parentKey,
        rootRunRef
      );
      await fs.mkdir(rootRunDir, { recursive: true });
      const rootManifest = await recorder.initializeRunAt(
        rootRunDir,
        parentKey,
        2,
        30,
        EXECUTION_STATES.COMPLETED,
        1,
        { workflowName: "Root", steps: [{ prompt: "root step" }] }
      );
      await recorder.appendEvents(rootManifest, [
        {
          eventType: TIMELINE_EVENT_TYPES.ATTEMPT_STARTED,
          timestampMs: 31,
          target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
          runIndex: 0,
          attemptIndex: 0,
          definitionRevision: 1,
          payload: {
            kind: "ai",
            startReason: "initial",
            prompt: "root step",
          },
        },
        {
          eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED,
          timestampMs: 32,
          target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
          runIndex: 0,
          attemptIndex: 0,
          definitionRevision: 1,
          responseKind: "ai",
          payload: {
            cliOutput: {
              structured: {
                events: [{ type: "text", data: { text: "root step output" } }],
                metadata: {},
              },
              elapsed: 1,
              isStreaming: false,
            },
          },
        },
      ]);
      assert.strictEqual(
        await PriorContextPreviewBuilder.buildPreview(
          "parent:previous",
          1,
          [{ prompt: "root step" }],
          resolver,
          rootManifest,
          { workspaceRoot }
        ),
        `<!-- $parent:previous: ${PARENT_OUTPUT_PREVIEW_NOTE} -->`
      );

      const localOnlyXml = buildPriorContextXmlFromItems(
        await resolver.resolvePriorContextItems(
          rootManifest,
          ["previous"],
          [{ prompt: "root step" }],
          1,
          { workspaceRoot }
        )
      );
      assert.strictEqual(
        await PriorContextPreviewBuilder.buildPreview(
          mergedBody,
          1,
          [{ prompt: "root step" }],
          resolver,
          rootManifest,
          { workspaceRoot }
        ),
        localOnlyXml
      );

      const unscopedRunRef = "run-2026-07-22T00-15-00-000Z" as RunRef;
      const unscopedDir = WorkflowPaths.runDir(
        workspaceRoot,
        childKey,
        unscopedRunRef
      );
      await fs.mkdir(unscopedDir, { recursive: true });
      const unscopedManifest = await initializeLegacyChildRunAt(
        recorder,
        unscopedDir,
        childKey,
        2,
        40,
        EXECUTION_STATES.COMPLETED,
        1,
        { workflowName: "Unscoped", steps: [{ prompt: "use parent" }] },
        {
          workflowKey: parentKey,
          runRef: parentRunRef,
          phase: FINAL_STEP_PHASES.QUEUE,
          stepId: "s2",
        }
      );
      assert.strictEqual(
        await PriorContextPreviewBuilder.buildPreview(
          "parent:previous",
          0,
          [],
          resolver,
          unscopedManifest,
          { workspaceRoot }
        ),
        `<!-- $parent:previous: ${PARENT_OUTPUT_PREVIEW_NOTE} -->`
      );
    });
  });

  suite("ParentReferenceGuard", () => {
    test("canonicalizes each unmasked $parent: token and ignores code and local refs", () => {
      assert.deepStrictEqual(
        parentSelectorsInText(
          "a $parent:previous b $parent:step:3,1 c $previous d `$parent:all`\n```\n$parent:all\n```"
        ),
        ["$parent:previous", "$parent:step:1,3"]
      );
      assert.deepStrictEqual(
        parentSelectorsInText("$parent:previous:summary:2"),
        ["$parent:previous:summary:2"]
      );
    });

    test("reads prompt, retry text, condition params and a { parent } priorContext", () => {
      assert.deepStrictEqual(
        parentSelectorsInStep({
          prompt: "p $parent:all",
          endCondition: {
            retryPrompt: "r $parent:previous",
            passRetryPrompt: "q $parent:finalStep",
            params: { scope: "$parent:step:1" },
          },
          preCondition: { retryPrompt: "$parent:allFinalStep" },
          priorContext: { parent: [2] },
        }),
        [
          "$parent:all",
          "$parent:previous",
          "$parent:finalStep",
          "$parent:step:1",
          "$parent:allFinalStep",
          'priorContext:{"parent":[2]}',
        ]
      );
      assert.deepStrictEqual(
        parentSelectorsInStep({
          prompt: "{{plan}} @notes.md",
          priorContext: "all",
        }),
        []
      );
    });

    test("compares selectors as multisets", () => {
      assert.deepStrictEqual(
        addedParentSelectors(["$parent:all", "$parent:all"], ["$parent:all"]),
        []
      );
      assert.deepStrictEqual(
        addedParentSelectors(["$parent:all"], ["$parent:all", "$parent:all"]),
        ["$parent:all"]
      );
      assert.deepStrictEqual(
        addedParentSelectors(
          ["$parent:previous"],
          ["$parent:previous:2", "$parent:previous"]
        ),
        ["$parent:previous:2"]
      );
    });

    test("refuses an added read and any { parent } priorContext, naming the tool", () => {
      assert.throws(
        () =>
          assertNoAddedParentReads("append_step", { prompt: "x $parent:all" }),
        /^Error: append_step: reading the parent workflow's output .* is set by the workflow author, not through this tool \(\$parent:all\)/
      );
      assert.throws(
        () =>
          assertNoAddedParentReads("append_step", {
            prompt: "x",
            priorContext: { parent: "previous" },
          }),
        /priorContext:\{"parent":"previous"\}/
      );
      assert.doesNotThrow(() =>
        assertNoAddedParentReads(
          "edit_step",
          { prompt: "again $parent:all" },
          { prompt: "first $parent:all" }
        )
      );
      assert.throws(() =>
        assertNoAddedParentReads(
          "edit_step",
          { prompt: "again $parent:all" },
          { prompt: "first" }
        )
      );
    });
  });
});
