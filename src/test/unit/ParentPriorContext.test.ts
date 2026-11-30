import * as assert from "assert";
import { suite, test } from "mocha";
import { PromptFileParser } from "../../core/PromptFileParser";
import {
  isParentPriorContext,
  isPriorContextRunSource,
  isPreviousStepsPriorContext,
  type PriorContext,
} from "../../types/CtrlYokeTypes";
import {
  COMPATIBILITY_DIAGNOSTIC_SEVERITIES,
  CTRLYOKE_FILE_KINDS,
  PARENT_OUTPUT_PREVIEW_NOTE,
} from "../../types/DashboardConstants";
import type { RunOutputResolver } from "../../core/orchestration/RunOutputResolver";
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
