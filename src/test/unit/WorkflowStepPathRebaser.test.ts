import * as assert from "assert";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { setup, suite, teardown, test } from "mocha";
import {
  rebaseInlineDefinitionPaths,
  rebaseWorkflowStepPaths,
} from "../../core/WorkflowStepPathRebaser";
import { parseAllFileReferences } from "../../utils/FileReferenceParser";
import type {
  AuthoredInlineWorkflowDefinition,
  PromptStep,
  WorkflowStep,
} from "../../types/CtrlYokeTypes";
import {
  STEP_TYPES,
  UNRESOLVABLE_REFERENCE_REASONS,
} from "../../types/DashboardConstants";

suite("WorkflowStepPathRebaser", () => {
  let workspaceRoot: string;
  let sourcePath: string;

  setup(async () => {
    workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), "cy-rebaser-"));
    await fs.mkdir(path.join(workspaceRoot, "sub"));
    sourcePath = path.join(workspaceRoot, "sub", "extra.ctrlyoke.yaml");
    await fs.writeFile(sourcePath, "steps: []\n");
  });

  teardown(async () => {
    await fs.rm(workspaceRoot, { recursive: true, force: true });
  });

  async function rebasePrompt(prompt: string): Promise<string> {
    const [step] = await rebaseWorkflowStepPaths(
      [{ prompt }],
      sourcePath,
      workspaceRoot
    );
    return (step as PromptStep).prompt;
  }

  test("keeps an extensionless rebased @ path parseable by quoting it", async () => {
    const rebased = await rebasePrompt("Build with @../Makefile now");

    assert.strictEqual(rebased, 'Build with @"Makefile" now');
    const [reference] = parseAllFileReferences(rebased);
    assert.strictEqual(reference?.path, "Makefile");
  });

  test("rebases selection references and preserves their line range", async () => {
    const rebased = await rebasePrompt("See #selection:../root.ts:3-5 please");

    assert.strictEqual(rebased, "See #selection:root.ts:3-5 please");
    const [reference] = parseAllFileReferences(rebased);
    assert.strictEqual(reference?.path, "root.ts");
    assert.strictEqual(reference?.startLine, 3);
    assert.strictEqual(reference?.endLine, 5);
  });

  test("keeps an already quoted path quoted without doubling quotes", async () => {
    const rebased = await rebasePrompt('Read @"./my notes.md"');

    assert.strictEqual(rebased, 'Read @"sub/my notes.md"');
  });

  test("leaves workspace-relative references unchanged", async () => {
    const rebased = await rebasePrompt("Read @docs/guide.md");

    assert.strictEqual(rebased, "Read @docs/guide.md");
  });

  test("keeps workspace children whose names start with two dots relative", async () => {
    await fs.mkdir(path.join(workspaceRoot, "..cache"));
    const rebased = await rebasePrompt("Read @../..cache/guide.md");

    assert.strictEqual(rebased, "Read @..cache/guide.md");
  });

  test("keeps a directory reference's trailing slash", async () => {
    const rebased = await rebasePrompt('List @./docs/ and @"./my dir/"');

    assert.strictEqual(rebased, 'List @sub/docs/ and @"sub/my dir/"');
  });

  test("rebases nested inline definitions and file-child paths, not scripts", async () => {
    await fs.writeFile(
      path.join(workspaceRoot, "sub", "child.ctrlyoke.yaml"),
      "prompt: hi\n"
    );
    const steps = await rebaseWorkflowStepPaths(
      [
        { type: STEP_TYPES.SCRIPT, script: "cat ./notes.md" } as WorkflowStep,
        {
          type: STEP_TYPES.WORKFLOW,
          workflow: {
            steps: [{ prompt: "Read @./notes.md" }],
            finalStep: {
              type: STEP_TYPES.WORKFLOW,
              workflow: "./child.ctrlyoke.yaml",
            },
          },
        } as WorkflowStep,
      ],
      sourcePath,
      workspaceRoot
    );

    assert.deepStrictEqual(steps, [
      { type: STEP_TYPES.SCRIPT, script: "cat ./notes.md" },
      {
        type: STEP_TYPES.WORKFLOW,
        workflow: {
          steps: [{ prompt: "Read @sub/notes.md" }],
          finalStep: {
            type: STEP_TYPES.WORKFLOW,
            workflow: "./sub/child.ctrlyoke.yaml",
          },
        },
      },
    ]);
  });

  suite("rebaseInlineDefinitionPaths", () => {
    /** Every reference kind, written relative to `sub/extra.ctrlyoke.yaml`. */
    const SOURCE_PROMPT = [
      "@./notes.md",
      "@./docs/",
      '@"./my notes.md"',
      "#selection:./a.ts:1-2",
      "#sym:./a.ts:main:3-4",
      '#selection:"./b c.ts":5-6',
      "@../root.md",
      "@sub/bare.md",
      "#sym:sub/a.ts:main:3-4",
    ].join(" ");

    async function rebaseFor(
      targetBaseDir: string | null,
      definition: AuthoredInlineWorkflowDefinition = { prompt: SOURCE_PROMPT }
    ) {
      return rebaseInlineDefinitionPaths(
        definition,
        sourcePath,
        workspaceRoot,
        {
          targetBaseDir,
        }
      );
    }

    test("a deeper target keeps references definition-relative", async () => {
      await fs.mkdir(path.join(workspaceRoot, "sub", "deep"));
      const { definition, unresolvable } = await rebaseFor(
        path.join(workspaceRoot, "sub", "deep")
      );

      assert.strictEqual(
        (definition as PromptStep).prompt,
        [
          "@../notes.md",
          "@../docs/",
          '@"../my notes.md"',
          "#selection:../a.ts:1-2",
          "#sym:../a.ts:main:3-4",
          '#selection:"../b c.ts":5-6',
          "@../../root.md",
          "@sub/bare.md",
          "#sym:sub/a.ts:main:3-4",
        ].join(" ")
      );
      assert.deepStrictEqual(unresolvable, []);
    });

    test("a shallower target spells references from its own folder", async () => {
      const { definition } = await rebaseFor(workspaceRoot);

      assert.strictEqual(
        (definition as PromptStep).prompt,
        [
          "@./sub/notes.md",
          "@./sub/docs/",
          '@"./sub/my notes.md"',
          "#selection:./sub/a.ts:1-2",
          "#sym:./sub/a.ts:main:3-4",
          '#selection:"./sub/b c.ts":5-6',
          "@./root.md",
          "@sub/bare.md",
          "#sym:sub/a.ts:main:3-4",
        ].join(" ")
      );
    });

    test("a sibling target climbs out to the source folder", async () => {
      await fs.mkdir(path.join(workspaceRoot, "other"));
      const { definition } = await rebaseFor(path.join(workspaceRoot, "other"));

      assert.strictEqual(
        (definition as PromptStep).prompt,
        [
          "@../sub/notes.md",
          "@../sub/docs/",
          '@"../sub/my notes.md"',
          "#selection:../sub/a.ts:1-2",
          "#sym:../sub/a.ts:main:3-4",
          '#selection:"../sub/b c.ts":5-6',
          "@../root.md",
          "@sub/bare.md",
          "#sym:sub/a.ts:main:3-4",
        ].join(" ")
      );
      for (const reference of parseAllFileReferences(
        (definition as PromptStep).prompt
      )) {
        assert.ok(reference.path.length > 0);
      }
    });

    test("a dashboard-only target gets workspace spellings", async () => {
      const { definition, unresolvable } = await rebaseFor(null);

      assert.strictEqual(
        (definition as PromptStep).prompt,
        [
          "@sub/notes.md",
          "@sub/docs/",
          '@"sub/my notes.md"',
          "#selection:sub/a.ts:1-2",
          "#sym:sub/a.ts:main:3-4",
          '#selection:"sub/b c.ts":5-6',
          "@root.md",
          "@sub/bare.md",
          "#sym:sub/a.ts:main:3-4",
        ].join(" ")
      );
      assert.deepStrictEqual(unresolvable, []);
    });

    test("a dashboard-only target uses a named-root spelling, and reports a path outside every root", async () => {
      const lib = await fs.mkdtemp(path.join(os.tmpdir(), "cy-rebaser-lib-"));
      try {
        const libRelative = path
          .relative(path.join(workspaceRoot, "sub"), path.join(lib, "util.ts"))
          .split(path.sep)
          .join("/");
        const outside = path
          .relative(
            path.join(workspaceRoot, "sub"),
            path.join(os.tmpdir(), "cy-not-a-root", "x.md")
          )
          .split(path.sep)
          .join("/");
        const { definition, unresolvable } = await rebaseInlineDefinitionPaths(
          { prompt: `Use @${libRelative} and @${outside} and @lib/kept.ts` },
          sourcePath,
          workspaceRoot,
          {
            targetBaseDir: null,
            namedRoots: [
              { name: "app", fsPath: workspaceRoot },
              { name: "lib", fsPath: lib },
            ],
            trustedRoots: [workspaceRoot, lib],
          }
        );

        assert.strictEqual(
          (definition as PromptStep).prompt,
          `Use @lib/util.ts and @${outside} and @lib/kept.ts`
        );
        assert.deepStrictEqual(unresolvable, [
          {
            pointer: "/prompt",
            reference: `@${outside}`,
            reason: UNRESOLVABLE_REFERENCE_REASONS.OUTSIDE_WORKSPACE,
          },
        ]);
      } finally {
        await fs.rm(lib, { recursive: true, force: true });
      }
    });

    test("reports definition-relative references when the source has no file", async () => {
      const { definition, unresolvable } = await rebaseInlineDefinitionPaths(
        { prompt: "Read @./notes.md and @sub/bare.md" },
        undefined,
        workspaceRoot,
        { targetBaseDir: null }
      );

      assert.strictEqual(
        (definition as PromptStep).prompt,
        "Read @./notes.md and @sub/bare.md"
      );
      assert.deepStrictEqual(unresolvable, [
        {
          pointer: "/prompt",
          reference: "@./notes.md",
          reason: UNRESOLVABLE_REFERENCE_REASONS.NO_SOURCE_BASE,
        },
      ]);
    });

    test("walks root defaults, queue, parallel members, finalStep and nested definitions", async () => {
      await fs.writeFile(path.join(workspaceRoot, "sub", "p.md"), "Prompt");
      await fs.writeFile(
        path.join(workspaceRoot, "sub", "child.ctrlyoke.yaml"),
        "prompt: hi\n"
      );
      const hooks = [{ event: "Stop", command: "./hook.sh @./notes.md" }];
      const worktree = { setup: ["./setup.sh @./notes.md"] };
      const { definition, unresolvable } = await rebaseFor(workspaceRoot, {
        endCondition: {
          script: "./check.sh",
          retryPrompt: "Fix @./notes.md",
          passRetryPrompt: "Again @./notes.md",
        },
        hooks,
        worktree,
        steps: [
          { prompt: "./p.md" },
          {
            parallel: [
              { prompt: "A @./notes.md" },
              { type: STEP_TYPES.SCRIPT, script: "./run.sh ./notes.md" },
            ],
          },
          {
            type: STEP_TYPES.WORKFLOW,
            workflow: {
              prompt: "Nested @./notes.md",
              endCondition: { script: "x", retryPrompt: "R @./notes.md" },
            },
          },
          { type: STEP_TYPES.WORKFLOW, workflow: "./child.ctrlyoke.yaml" },
          { prompt: "./missing.md" },
        ],
        finalStep: { prompt: "Final @./notes.md" },
      } as unknown as AuthoredInlineWorkflowDefinition);

      assert.deepStrictEqual(definition, {
        endCondition: {
          script: "./check.sh",
          retryPrompt: "Fix @./sub/notes.md",
          passRetryPrompt: "Again @./sub/notes.md",
        },
        hooks,
        worktree,
        steps: [
          { prompt: "./sub/p.md" },
          {
            parallel: [
              { prompt: "A @./sub/notes.md" },
              { type: STEP_TYPES.SCRIPT, script: "./run.sh ./notes.md" },
            ],
          },
          {
            type: STEP_TYPES.WORKFLOW,
            workflow: {
              prompt: "Nested @./sub/notes.md",
              endCondition: { script: "x", retryPrompt: "R @./sub/notes.md" },
            },
          },
          { type: STEP_TYPES.WORKFLOW, workflow: "./sub/child.ctrlyoke.yaml" },
          { prompt: "./missing.md" },
        ],
        finalStep: { prompt: "Final @./sub/notes.md" },
      });
      assert.deepStrictEqual(unresolvable, [
        {
          pointer: "/steps/4/prompt",
          reference: "./missing.md",
          reason: UNRESOLVABLE_REFERENCE_REASONS.NOT_FOUND,
        },
      ]);
    });
  });

  test("never rebases the paths inside a file wrapper's resolvedWorkflow snapshot", async () => {
    const snapshot = {
      definition: { steps: [{ prompt: "Read @./data.txt and @../root.ts" }] },
      sourcePath: "/elsewhere/child.ctrlyoke.yaml",
      sourceHash: "a".repeat(64),
      loadedAt: 1,
    };
    const wrapper = {
      type: STEP_TYPES.WORKFLOW,
      workflow: "./child.ctrlyoke.yaml",
      resolvedWorkflow: snapshot,
    } as WorkflowStep;
    const [rebasedStep] = await rebaseWorkflowStepPaths(
      [wrapper],
      sourcePath,
      workspaceRoot
    );
    assert.deepStrictEqual(
      (rebasedStep as { resolvedWorkflow?: unknown }).resolvedWorkflow,
      snapshot
    );
    const nested = await rebaseInlineDefinitionPaths(
      {
        steps: [wrapper],
      } as unknown as AuthoredInlineWorkflowDefinition,
      sourcePath,
      workspaceRoot,
      { targetBaseDir: null }
    );
    assert.deepStrictEqual(
      (nested.definition as any).steps[0].resolvedWorkflow,
      snapshot
    );
  });
});
