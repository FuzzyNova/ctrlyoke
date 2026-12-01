import * as assert from "assert";
import { suite, test } from "mocha";
import {
  PromptFileParser,
  inlineWorkflowErrors,
  inlineWorkflowIssues,
  type InlineWorkflowIssue,
} from "../../core/PromptFileParser";
import type {
  ParallelGroupDefinition,
  SubWorkflowStep,
  WorkflowStep,
} from "../../types/CtrlYokeTypes";
import {
  inlineFinalParentPosition,
  inlineParentPositionAt,
  type InlineParentPosition,
} from "../../core/InlineWorkflowReferenceBounds";
import {
  CTRLYOKE_FILE_KINDS,
  INLINE_WORKFLOW_BOUNDARY_MESSAGES,
  INLINE_WORKFLOW_FORBIDDEN_KEY_MESSAGES,
  INLINE_WORKFLOW_TEMPLATE_HARNESS_ERROR,
  STEP_TYPES,
  WORKFLOW_VALIDATION_WARNING_CODES,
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

  suite("$parent: references", () => {
    const parentAt = (index: number, groups: ParallelGroupDefinition[] = []) =>
      inlineParentPositionAt(index, groups);
    const issuesWithParent = (
      workflow: unknown,
      parentPosition: InlineParentPosition | undefined
    ) =>
      inlineWorkflowIssues(wrapper(workflow), "Step 3", {
        stepPointer: "/steps/2",
        parentPosition,
      });

    test("the first-step message for a local reference suggests $parent:previous", () => {
      const [multi] = issuesOf({
        steps: [{ prompt: "read $previous" }, { prompt: "second" }],
      });
      assert.match(
        multi.message,
        /has no earlier step in this inline workflow to read; use \$parent:previous to read the parent's output$/
      );
      const [single] = issuesOf({ prompt: "read $all" });
      assert.match(
        single.message,
        /cannot select parent-run output; use \$parent:previous to read the parent's output$/
      );
    });

    test("a $parent: read is never a local reference, wherever the step sits", () => {
      const tokens = [
        "$parent:previous",
        "$parent:previous:2",
        "$parent:all",
        "$parent:finalStep",
        "$parent:allFinalStep",
        "$parent:previous:summary",
      ].join(" ");
      assert.deepStrictEqual(
        issuesOf({ steps: [{ prompt: tokens }, { prompt: "second" }] }),
        []
      );
      assert.deepStrictEqual(issuesOf({ prompt: tokens }), []);
      assert.deepStrictEqual(
        issuesOf({
          steps: [
            {
              prompt: "a",
              priorContext: { parent: "previous" },
              endCondition: {
                script: "x.sh",
                retryPrompt: "again $parent:all",
              },
            },
          ],
        }),
        []
      );
    });

    test("accepts $parent:step:N and { parent: [N] } up to the parent's earlier steps", () => {
      assert.deepStrictEqual(
        issuesWithParent(
          {
            steps: [
              { prompt: "a $parent:step:1,2" },
              {
                prompt: "b $parent:step:summary:1-2",
                priorContext: { parent: [2] },
              },
            ],
          },
          parentAt(2)
        ),
        []
      );
    });

    test("rejects a parent step that is not earlier, with a pointer", () => {
      const issues = issuesWithParent(
        {
          steps: [
            { prompt: "a $parent:step:3" },
            { prompt: "b", priorContext: { parent: [1, 4] } },
          ],
        },
        parentAt(2)
      );
      assert.strictEqual(issues.length, 2, JSON.stringify(issues));
      assert.strictEqual(issues[0].pointer, "/steps/2/workflow/steps/0/prompt");
      assert.match(
        issues[0].message,
        /^Step 3 → inline Step 1: \$parent:step:3 does not refer to an earlier step of the parent workflow \(parent steps 1-2 come before this inline workflow\)$/
      );
      assert.strictEqual(
        issues[1].pointer,
        "/steps/2/workflow/steps/1/priorContext"
      );
      assert.match(
        issues[1].message,
        /^Step 3 → inline Step 2: priorContext: \{"parent":\[1,4\]\} does not refer/
      );
    });

    test("a first parent step has nothing earlier to read", () => {
      const [issue] = issuesWithParent(
        { steps: [{ prompt: "a $parent:step:1" }] },
        parentAt(0)
      );
      assert.match(
        issue.message,
        /\(the parent has no step before this inline workflow\)$/
      );
    });

    test("a step in the launcher's own parallel group is not earlier", () => {
      const group: ParallelGroupDefinition = {
        id: "g",
        startIndex: 1,
        endIndex: 2,
        failFast: false,
      };
      assert.deepStrictEqual(
        issuesWithParent(
          { steps: [{ prompt: "a $parent:step:1" }] },
          parentAt(2, [group])
        ),
        []
      );
      for (const number of [2, 3]) {
        const [issue] = issuesWithParent(
          { steps: [{ prompt: `a $parent:step:${number}` }] },
          parentAt(2, [group])
        );
        assert.match(
          issue.message,
          /refers to a step in the parent's parallel group that launches this inline workflow/,
          String(number)
        );
      }
    });

    test("a final-step launcher has no upper bound, and an unknown parent skips the check", () => {
      assert.deepStrictEqual(
        issuesWithParent(
          { steps: [{ prompt: "a $parent:step:9" }] },
          inlineFinalParentPosition(2)
        ),
        []
      );
      assert.deepStrictEqual(
        issuesWithParent(
          { steps: [{ prompt: "a $parent:step:9" }] },
          undefined
        ),
        []
      );
    });

    test("a single-step definition is judged against the parent too", () => {
      const [issue] = issuesWithParent(
        { prompt: "a $parent:step:4" },
        parentAt(1)
      );
      assert.strictEqual(issue.pointer, "/steps/2/workflow/prompt");
      assert.match(
        issue.message,
        /^Step 3: \$parent:step:4 does not refer to an earlier step of the parent workflow \(only parent step 1 comes before this inline workflow\)$/
      );
    });

    test("validateWorkflowSteps knows where each launcher sits, groups included", () => {
      const parser = new PromptFileParser();
      const launcher = wrapper({ steps: [{ prompt: "x $parent:step:2" }] });
      const outside = parser.validateWorkflowSteps([
        { prompt: "one" },
        { prompt: "two" },
        launcher,
      ]);
      assert.deepStrictEqual(outside.errors, []);
      const grouped = parser.validateWorkflowSteps(
        [{ prompt: "one" }, launcher, { prompt: "three" }],
        {
          parallelGroups: [
            { id: "g", startIndex: 1, endIndex: 2, failFast: false },
          ],
        }
      );
      assert.strictEqual(grouped.errors.length, 1, grouped.errors.join("\n"));
      assert.match(
        grouped.errors[0],
        /^Step 2 → inline Step 1: \$parent:step:2 refers to a step in the parent's parallel group/
      );
      const final = parser.validateWorkflowSteps([{ prompt: "one" }], {
        finalStep: wrapper({ steps: [{ prompt: "x $parent:step:7" }] }),
      });
      assert.deepStrictEqual(final.errors, []);
    });

    test("text validation bounds a nested definition by its enclosing definition", () => {
      const parser = new PromptFileParser();
      const result = parser.validateWorkflowText(
        JSON.stringify({
          steps: [
            { prompt: "first" },
            wrapper({
              steps: [
                { prompt: "outer one" },
                wrapper({
                  steps: [
                    { prompt: "ok $parent:step:1" },
                    { prompt: "bad $parent:step:2" },
                  ],
                }),
              ],
            }),
          ],
        }),
        CTRLYOKE_FILE_KINDS.WORKFLOW_JSON
      );
      const parentIssues = result.issues.filter((issue) =>
        issue.message.includes("$parent:")
      );
      assert.strictEqual(parentIssues.length, 1, JSON.stringify(parentIssues));
      assert.strictEqual(
        parentIssues[0].instancePath,
        "/steps/1/workflow/steps/1/workflow/steps/1/prompt"
      );
      assert.match(
        parentIssues[0].message,
        /^Step 2 → inline Step 2 → inline Step 2: \$parent:step:2 does not refer to an earlier step of the parent workflow \(only parent step 1 comes before this inline workflow\)$/
      );
    });

    test("validate warns, never errors, on a $parent: read in a root file", () => {
      const parser = new PromptFileParser();
      const steps = [
        { prompt: "plan $parent:previous" },
        { prompt: "code", priorContext: { parent: [1] } },
        wrapper({ steps: [{ prompt: "inline owns $parent:all" }] }),
        { prompt: "quoted `$parent:all` stays literal" },
      ] as WorkflowStep[];
      const quiet = parser.validateWorkflowSteps(steps);
      assert.deepStrictEqual(quiet.warnings, []);
      const result = parser.validateWorkflowSteps(steps, {
        finalStep: { prompt: "end $parent:finalStep" } as WorkflowStep,
        workflowProperties: { priorContext: { parent: "all" } },
        warnOnParentReferences: true,
      });
      assert.deepStrictEqual(result.errors, []);
      assert.strictEqual(result.valid, true);
      assert.deepStrictEqual(
        result.warnings.map((warning) => [
          warning.code,
          warning.propertyPointer,
        ]),
        [
          [
            WORKFLOW_VALIDATION_WARNING_CODES.PARENT_REFERENCE_IN_ROOT_FILE,
            "/priorContext",
          ],
          [
            WORKFLOW_VALIDATION_WARNING_CODES.PARENT_REFERENCE_IN_ROOT_FILE,
            "/steps/0",
          ],
          [
            WORKFLOW_VALIDATION_WARNING_CODES.PARENT_REFERENCE_IN_ROOT_FILE,
            "/steps/1",
          ],
          [
            WORKFLOW_VALIDATION_WARNING_CODES.PARENT_REFERENCE_IN_ROOT_FILE,
            "/finalStep",
          ],
        ]
      );
      assert.match(
        result.warnings[1].message,
        /^Step 1: \$parent:previous reads the parent workflow's output/
      );
    });
  });
});
