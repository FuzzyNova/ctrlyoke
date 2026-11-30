import * as assert from "assert";
import { suite, test } from "mocha";
import {
  PromptFileParser,
  inlineWorkflowErrors,
  inlineWorkflowIssues,
  type InlineWorkflowIssue,
} from "../../core/PromptFileParser";
import type { SubWorkflowStep } from "../../types/CtrlYokeTypes";
import {
  CTRLYOKE_FILE_KINDS,
  INLINE_WORKFLOW_BOUNDARY_MESSAGES,
  INLINE_WORKFLOW_FORBIDDEN_KEY_MESSAGES,
  INLINE_WORKFLOW_TEMPLATE_HARNESS_ERROR,
  STEP_TYPES,
} from "../../types/DashboardConstants";

/** A parent's workflow step that holds `workflow` inline. */
function wrapper(workflow: unknown): SubWorkflowStep {
  return { type: STEP_TYPES.WORKFLOW, workflow } as SubWorkflowStep;
}

function issuesOf(
  workflow: unknown,
  options?: { outerTemplate?: boolean; stepPointer?: string }
): InlineWorkflowIssue[] {
  return inlineWorkflowIssues(wrapper(workflow), "Step 3", {
    stepPointer: "/steps/2",
    ...options,
  });
}

suite("Inline workflow validation", () => {
  suite("sequential reference bounds", () => {
    test("rejects $previous in the first local step, with a pointer", () => {
      const issues = issuesOf({
        steps: [{ prompt: "read $previous" }, { prompt: "second" }],
      });
      assert.strictEqual(issues.length, 1, JSON.stringify(issues));
      assert.strictEqual(issues[0].pointer, "/steps/2/workflow/steps/0/prompt");
      assert.match(
        issues[0].message,
        /^Step 3 → inline Step 1: \$previous has no earlier step/
      );
      assert.strictEqual(issues[0].shape, false);
    });

    test("rejects numeric sessionId, relative priorContext and $step:N in the first step", () => {
      for (const [field, step] of [
        ["sessionId", { prompt: "a", sessionId: 1 }],
        ["priorContext", { prompt: "a", priorContext: "previous" }],
        ["priorContext", { prompt: "a", priorContext: [1] }],
        ["prompt", { prompt: "a $step:1" }],
        [
          "endCondition/retryPrompt",
          {
            prompt: "a",
            endCondition: { script: "x.sh", retryPrompt: "again $all" },
          },
        ],
      ] as const) {
        const issues = issuesOf({ steps: [step, { prompt: "b" }] });
        assert.strictEqual(issues.length, 1, JSON.stringify([field, issues]));
        assert.strictEqual(
          issues[0].pointer,
          `/steps/2/workflow/steps/0/${field}`
        );
      }
    });

    test("accepts references to earlier local steps and to run addresses", () => {
      assert.deepStrictEqual(
        issuesOf({
          steps: [
            { prompt: "one" },
            { prompt: "two $step:1 and $previous", sessionId: 1 },
            {
              prompt: "three $step:1,2",
              priorContext: [1, 2],
              endCondition: { script: "x.sh", retryPrompt: "again $previous" },
            },
            { prompt: "four", priorContext: { workflow: "release", run: 2 } },
          ],
        }),
        []
      );
    });

    test("rejects a $step:N past the current local position", () => {
      const issues = issuesOf({
        steps: [{ prompt: "one" }, { prompt: "two $step:5" }],
      });
      assert.strictEqual(issues.length, 1, JSON.stringify(issues));
      assert.strictEqual(issues[0].pointer, "/steps/2/workflow/steps/1/prompt");
      assert.match(
        issues[0].message,
        /^Step 3 → inline Step 2: \$step:5 does not refer to an earlier step of this inline workflow \(only step 1 comes before this step\)/
      );
      // A step cannot read itself, nor a later one.
      assert.strictEqual(
        issuesOf({ steps: [{ prompt: "a" }, { prompt: "b", sessionId: 2 }] })
          .length,
        1
      );
    });

    test("counts parallel members individually and rejects sibling references", () => {
      const siblings = issuesOf({
        steps: [
          { prompt: "one" },
          { parallel: [{ prompt: "a" }, { prompt: "b", priorContext: [2] }] },
        ],
      });
      assert.strictEqual(siblings.length, 1, JSON.stringify(siblings));
      assert.strictEqual(
        siblings[0].pointer,
        "/steps/2/workflow/steps/1/parallel/1"
      );
      assert.match(
        siblings[0].message,
        /^Step 3 → inline Step 3: Numeric priorContext reference 2 cannot target a sibling in parallel group \(steps 2, 3\)/
      );
      // Steps before the group are readable; later positions are not.
      assert.deepStrictEqual(
        issuesOf({
          steps: [
            { prompt: "one" },
            { parallel: [{ prompt: "a $step:1" }, { prompt: "b $step:1" }] },
            { prompt: "after $step:2,3" },
          ],
        }),
        []
      );
      const later = issuesOf({
        steps: [
          { prompt: "one" },
          { parallel: [{ prompt: "a $step:4" }, { prompt: "b" }] },
          { prompt: "after" },
        ],
      });
      assert.strictEqual(later.length, 1, JSON.stringify(later));
      assert.match(later[0].message, /^Step 3 → inline Step 2: \$step:4/);
    });

    test("a nested grandchild is judged against its own steps, with a deep pointer", () => {
      const issues = issuesOf({
        steps: [
          { prompt: "one" },
          {
            type: "workflow",
            workflow: {
              steps: [{ prompt: "ok" }, { prompt: "bad $step:2" }],
            },
          },
        ],
      });
      assert.strictEqual(issues.length, 1, JSON.stringify(issues));
      assert.strictEqual(
        issues[0].pointer,
        "/steps/2/workflow/steps/1/workflow/steps/1/prompt"
      );
      assert.match(
        issues[0].message,
        /^Step 3 → inline Step 2 → inline Step 2: \$step:2 /
      );
      // The parent's own step 1 does not make $step:1 valid for a grandchild's first step.
      const first = issuesOf({
        steps: [
          { prompt: "one" },
          { type: "workflow", workflow: { steps: [{ prompt: "$step:1" }] } },
        ],
      });
      assert.strictEqual(first.length, 1);
      assert.strictEqual(
        first[0].pointer,
        "/steps/2/workflow/steps/1/workflow/steps/0/prompt"
      );
    });

    test("recurses through finalStep and a shorthand workflow root", () => {
      const inFinal = issuesOf({
        steps: [{ prompt: "one" }],
        finalStep: {
          type: "workflow",
          workflow: { steps: [{ prompt: "$previous" }] },
        },
      });
      assert.strictEqual(inFinal.length, 1, JSON.stringify(inFinal));
      assert.strictEqual(
        inFinal[0].pointer,
        "/steps/2/workflow/finalStep/workflow/steps/0/prompt"
      );
      assert.match(
        inFinal[0].message,
        /^Step 3 → inline Final step → inline Step 1: \$previous/
      );

      const shorthand = issuesOf({
        type: "workflow",
        workflow: { steps: [{ prompt: "a" }, { prompt: "b $step:9" }] },
      });
      assert.strictEqual(shorthand.length, 1, JSON.stringify(shorthand));
      assert.strictEqual(
        shorthand[0].pointer,
        "/steps/2/workflow/workflow/steps/1/prompt"
      );
    });

    test("does not reject a workflow-level default that also reaches step 1", () => {
      assert.deepStrictEqual(
        issuesOf({
          priorContext: "previous",
          sessionId: "7d5c2f0a-aaaa-bbbb-cccc-111122223333",
          steps: [{ prompt: "one" }, { prompt: "two" }],
        }),
        []
      );
    });

    test("final-pass references belong to the final step", () => {
      assert.deepStrictEqual(
        issuesOf({
          steps: [{ prompt: "one" }],
          finalStep: {
            prompt: "again $finalStep and $step:7",
            priorContext: "finalStepPrevious",
            sessionId: "finalStep",
          },
        }),
        []
      );
      const queued = issuesOf({
        steps: [{ prompt: "one" }, { prompt: "two $allFinalStep" }],
        finalStep: { prompt: "done" },
      });
      assert.strictEqual(queued.length, 1, JSON.stringify(queued));
      assert.match(
        queued[0].message,
        /^Step 3 → inline Step 2: \$allFinalStep/
      );
      // A final-step-only definition has no queued output for $previous.
      const finalOnly = issuesOf({ finalStep: { prompt: "$previous" } });
      assert.strictEqual(finalOnly.length, 1, JSON.stringify(finalOnly));
      assert.strictEqual(
        finalOnly[0].pointer,
        "/steps/2/workflow/finalStep/prompt"
      );
    });

    test("ignores references inside code", () => {
      assert.deepStrictEqual(
        issuesOf({
          steps: [{ prompt: "price$previous `$step:3`\n```\n$all\n```" }],
        }),
        []
      );
    });
  });

  suite("single-step definitions", () => {
    const boundary = `Step 3: ${INLINE_WORKFLOW_BOUNDARY_MESSAGES.PREFIX}; `;

    test("keep the run-boundary messages, pointing at the definition", () => {
      const cases: Array<[Record<string, unknown>, string, string]> = [
        [
          { prompt: "c", sessionId: 2 },
          "sessionId",
          INLINE_WORKFLOW_BOUNDARY_MESSAGES.SESSION_ID,
        ],
        [
          { prompt: "c", priorContext: "previous" },
          "priorContext",
          INLINE_WORKFLOW_BOUNDARY_MESSAGES.PRIOR_CONTEXT,
        ],
        [
          { prompt: "c $previous", worktree: true },
          "prompt",
          INLINE_WORKFLOW_BOUNDARY_MESSAGES.PROMPT_REFERENCES,
        ],
        [
          { prompt: "c", endCondition: { retryPrompt: "again $step:1" } },
          "endCondition/retryPrompt",
          INLINE_WORKFLOW_BOUNDARY_MESSAGES.PROMPT_REFERENCES,
        ],
      ];
      for (const [workflow, field, message] of cases) {
        const issues = issuesOf(workflow);
        assert.deepStrictEqual(
          issues,
          [
            {
              pointer: "/steps/2/workflow",
              message: `${boundary}${message}`,
              shape: false,
            },
          ],
          field
        );
      }
    });

    test("accept a run address and a lone prompt", () => {
      assert.deepStrictEqual(
        issuesOf({
          prompt: "child",
          worktree: true,
          priorContext: { workflow: "release", run: 2 },
        }),
        []
      );
    });
  });

  suite("forbidden keys and template harnesses", () => {
    test("are reported as shape issues alongside the bounds findings", () => {
      const issues = issuesOf({
        steps: [{ prompt: "a $previous", _runtime: {} }],
        schemaVersion: 1,
      });
      const shape = issues.filter((issue) => issue.shape);
      assert.deepStrictEqual(shape.map((issue) => issue.pointer).sort(), [
        "/steps/2/workflow/schemaVersion",
        "/steps/2/workflow/steps/0/_runtime",
      ]);
      assert.ok(
        shape.every(
          (issue) =>
            issue.message.includes(
              INLINE_WORKFLOW_FORBIDDEN_KEY_MESSAGES.RUNTIME
            ) ||
            issue.message.includes(
              INLINE_WORKFLOW_FORBIDDEN_KEY_MESSAGES.FILE_LEVEL
            )
        ),
        JSON.stringify(shape)
      );
    });

    test("reject an inline harness placeholder unless the outer file is a template", () => {
      const workflow = { steps: [{ prompt: "a", harness: "{harness}" }] };
      const rejected = issuesOf(workflow);
      assert.ok(
        rejected.some(
          (issue) =>
            issue.message.includes(INLINE_WORKFLOW_TEMPLATE_HARNESS_ERROR) &&
            issue.pointer === "/steps/2/workflow/steps/0/harness"
        ),
        JSON.stringify(rejected)
      );
      assert.deepStrictEqual(issuesOf(workflow, { outerTemplate: true }), []);
    });

    test("a malformed definition is a shape issue at the definition", () => {
      const issues = issuesOf({
        steps: [{ prompt: "a" }, { type: "workflow", workflow: { name: "x" } }],
      });
      assert.strictEqual(issues.length, 1, JSON.stringify(issues));
      assert.strictEqual(issues[0].shape, true);
      assert.strictEqual(
        issues[0].pointer,
        "/steps/2/workflow/steps/1/workflow"
      );
      assert.match(issues[0].message, /^Step 3 → inline Step 2: /);
    });
  });

  suite("content and callers", () => {
    test("a multi-step definition with nothing to run is an error", () => {
      const issues = issuesOf({ steps: [] });
      assert.strictEqual(issues.length, 1, JSON.stringify(issues));
      assert.strictEqual(issues[0].message, "Step 3: No steps found");
      assert.strictEqual(
        issuesOf({ steps: [{ prompt: "a" }, { prompt: "  " }] })[0].pointer,
        "/steps/2/workflow/steps/1"
      );
    });

    test("a file path has nothing to validate", () => {
      assert.deepStrictEqual(
        inlineWorkflowIssues(wrapper("child.ctrlyoke.yaml"), "Step 1"),
        []
      );
    });

    test("labelled errors carry the pointer below the definition", () => {
      assert.deepStrictEqual(
        inlineWorkflowErrors(
          wrapper({ steps: [{ prompt: "a" }, { prompt: "b $step:4" }] }),
          "worktree"
        ),
        [
          "worktree → inline Step 2: $step:4 does not refer to an earlier step of this inline workflow (only step 1 comes before this step) (at /workflow/steps/1/prompt)",
        ]
      );
    });

    test("validateWorkflowSteps (load and CLI validate) reports the same findings", () => {
      const parser = new PromptFileParser();
      const result = parser.validateWorkflowSteps([
        { prompt: "first" },
        wrapper({ steps: [{ prompt: "ok" }, { prompt: "bad $step:3" }] }),
      ]);
      assert.strictEqual(result.valid, false);
      assert.strictEqual(result.errors.length, 1, result.errors.join("\n"));
      assert.match(result.errors[0], /^Step 2 → inline Step 2: \$step:3 /);
    });

    test("text validation points at the offending field through every level", () => {
      const parser = new PromptFileParser();
      const result = parser.validateWorkflowText(
        JSON.stringify({
          steps: [
            { prompt: "first" },
            {
              parallel: [
                { prompt: "a" },
                wrapper({
                  steps: [
                    { prompt: "ok" },
                    wrapper({ steps: [{ prompt: "deep $previous" }] }),
                  ],
                  finalStep: { prompt: "end $step:9" },
                }),
              ],
            },
          ],
        }),
        CTRLYOKE_FILE_KINDS.WORKFLOW_JSON
      );
      const byPointer = new Map(
        result.issues.map((issue) => [issue.instancePath, issue.message])
      );
      assert.match(
        byPointer.get(
          "/steps/1/parallel/1/workflow/steps/1/workflow/steps/0/prompt"
        ) ?? "",
        /^Step 3 → inline Step 2 → inline Step 1: \$previous /,
        JSON.stringify(result.issues)
      );
      // A final step may name any step number: appended steps extend the numbering.
      assert.strictEqual(
        byPointer.has("/steps/1/parallel/1/workflow/finalStep/prompt"),
        false
      );
    });
  });
});
