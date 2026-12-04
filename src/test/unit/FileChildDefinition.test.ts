import { inlineWorkflowIssues } from "../../core/PromptFileParser";
import { childAddressOf } from "../../utils/ChildRunIdentity";
import { captureLog } from "../helpers/logCapture";
import {
  createRunParent,
  readWorkingFile,
} from "../helpers/inlineProjectionHarness";
import { childSegmentOfInlineSegment } from "../../utils/ChildRunSelector";
import type { ChildRunAddress } from "../../types/SubWorkflowTypes";
import { assertFileChildShadow } from "../helpers/fileChildShadow";
import * as assert from "assert";
import * as fs from "fs/promises";
import * as path from "path";
import { suite, test, setup, teardown } from "mocha";
import {
  materializeInlineChain,
  InlineChainSegmentMissingError,
} from "../../core/InlineChainMaterializer";
import { buildChildDefinition } from "../../core/ChildDefinitionBuilder";
import {
  buildChildLaunch,
  RebuildWarningLog,
  rebuildChildChain,
  wrapperBodyHashOf,
} from "../../core/orchestration/ChildRunStore";
import {
  wrapperBodyOf,
  withWrapperBody,
  resolveInlinePath,
  replaceInlineWrapper,
  projectInlineDefinition,
} from "../../core/InlineProjection";
import { withPositionalStepIds } from "../../core/StepIdentity";
import { PromptFileLoader } from "../../core/orchestration/PromptFileLoader";
import type {
  SubWorkflowStep,
  ResolvedWorkflowDefinition,
} from "../../types/CtrlYokeTypes";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";

function fileWrapper(
  definition: ResolvedWorkflowDefinition,
  sourcePath: string
): SubWorkflowStep {
  return {
    type: "workflow",
    workflow: "child.ctrlyoke.yaml",
    resolvedWorkflow: {
      definition,
      sourcePath,
      sourceHash: "a".repeat(64),
      loadedAt: 1,
    },
  };
}

const SMALL_WARNING_LIMIT = 3;

/** A rebuild-warning log that evicts after a few reports. */
class SmallRebuildWarningLog extends RebuildWarningLog {
  protected override readonly limit = SMALL_WARNING_LIMIT;
}

suite("file child definition plumbing", () => {
  let root: string;
  setup(() => {
    root = makeTempDir("ctrlyoke-file-builder-");
  });
  teardown(() => removeTempDir(root));

  test("body accessors and paths cross inline and recorded file levels without mutation", () => {
    const file = fileWrapper(
      { steps: [{ type: "workflow", workflow: { prompt: "old" } }] },
      path.join(root, "child.ctrlyoke.yaml")
    );
    const inline: SubWorkflowStep = {
      type: "workflow",
      workflow: { steps: [file] },
    };
    const missing: SubWorkflowStep = {
      type: "workflow",
      workflow: "missing.ctrlyoke.yaml",
    };
    assert.strictEqual(wrapperBodyOf(undefined), undefined);
    assert.strictEqual(wrapperBodyOf(missing), undefined);
    assert.strictEqual(wrapperBodyOf({ prompt: "plain" }), undefined);
    assert.strictEqual(wrapperBodyOf(inline)?.body, inline.workflow);
    assert.strictEqual(
      wrapperBodyOf(file)?.body,
      file.resolvedWorkflow!.definition
    );
    assert.throws(
      () => withWrapperBody(missing, { steps: [] }),
      /no recorded snapshot/
    );
    const before = structuredClone(inline);
    const replaced = replaceInlineWrapper(
      inline,
      ["p1", "p1"],
      { prompt: "new" },
      { keepIdentities: true }
    );
    const projected = projectInlineDefinition(wrapperBodyOf(replaced)!.body);
    const target = resolveInlinePath(projected, ["p1", "p1"]);
    assert.deepStrictEqual(wrapperBodyOf(target)?.body, { prompt: "new" });
    const changedFile = resolveInlinePath(projected, ["p1"])!;
    assert.strictEqual(changedFile.workflow, file.workflow);
    assert.strictEqual(
      changedFile.resolvedWorkflow!.sourceHash,
      file.resolvedWorkflow!.sourceHash
    );
    assert.deepStrictEqual(inline, before);
    const withoutIds = replaceInlineWrapper(inline, ["p1", "p1"], {
      prompt: "default mode",
    });
    const authoredBody = wrapperBodyOf(withoutIds)!.body;
    const authoredFile = projectInlineDefinition(authoredBody).steps![0];
    assert.ok(authoredFile.type === "workflow");
    assert.strictEqual(authoredFile.workflow, file.workflow);
    assert.strictEqual(authoredFile.resolvedWorkflow, undefined);
  });

  test("body replacement keeps snapshot identity", () => {
    const file = fileWrapper(
      { steps: [{ prompt: "old" }] },
      path.join(root, "child.ctrlyoke.yaml")
    );
    const changed = withWrapperBody(file, { steps: [{ prompt: "new" }] });
    assert.deepStrictEqual(changed.resolvedWorkflow, {
      ...file.resolvedWorkflow,
      definition: { steps: [{ prompt: "new" }] },
    });
    assert.throws(
      () => withWrapperBody(file, { prompt: "not a file queue" }),
      /requires a queue definition/
    );
  });

  test("materialization builds a recorded file level and refuses an unrecorded one", () => {
    const sourcePath = path.join(root, "child.ctrlyoke.yaml");
    const recorded = fileWrapper(
      { name: "Snapshot child", steps: [{ prompt: "snapshot" }] },
      sourcePath
    );
    const base = withPositionalStepIds({ steps: [recorded] });
    const chain = materializeInlineChain(base, [
      base.steps![0]._runtime!.stepId!,
    ]);
    assert.strictEqual(chain.displayName, "Snapshot child");
    assert.strictEqual(
      (chain.definition.steps?.[0] as { prompt?: string }).prompt,
      "snapshot"
    );
    assert.strictEqual(
      chain.referenceBase?.trustIdentityPath,
      sourcePath,
      "the level resolves from its own file"
    );
    assert.strictEqual(chain.referenceBase?.sourceDefinitionPath, sourcePath);

    const bareStep: SubWorkflowStep = {
      type: "workflow",
      workflow: recorded.workflow,
    };
    const bare = withPositionalStepIds({ steps: [bareStep] });
    const bareId = bare.steps![0]._runtime!.stepId!;
    assert.throws(
      () => materializeInlineChain(bare, [bareId]),
      InlineChainSegmentMissingError
    );
  });

  test("a file chain retains every file ancestor for cycle checks", () => {
    const innerPath = path.join(root, "inner.ctrlyoke.yaml");
    const outerPath = path.join(root, "outer.ctrlyoke.yaml");
    const base = withPositionalStepIds({
      steps: [
        fileWrapper(
          { steps: [fileWrapper({ steps: [] }, innerPath)] },
          outerPath
        ),
      ],
    });
    const chain = materializeInlineChain(base, [
      base.steps![0]._runtime!.stepId!,
      "p1",
    ]);
    assert.ok("fileSourcePaths" in chain);
    assert.deepStrictEqual(chain.fileSourcePaths, [outerPath, innerPath]);
  });

  test("a file level without a name takes its file-name stem", () => {
    const base = withPositionalStepIds({
      steps: [
        fileWrapper(
          { steps: [{ prompt: "snapshot" }] },
          path.join(root, "nameless.ctrlyoke.yaml")
        ),
      ],
    });
    const chain = materializeInlineChain(base, [
      base.steps![0]._runtime!.stepId!,
    ]);
    assert.strictEqual(chain.displayName, "nameless");
    assert.strictEqual(chain.ancestors.length, 1);
  });

  test("authored replacement strips nested snapshots and ids", () => {
    const recorded = fileWrapper(
      { steps: [{ prompt: "snapshot" }] },
      path.join(root, "child.ctrlyoke.yaml")
    );
    const wrapper: SubWorkflowStep = {
      type: "workflow",
      workflow: {
        steps: [recorded, { type: "workflow", workflow: { prompt: "old" } }],
      },
    };
    const result = replaceInlineWrapper(wrapper, ["p2"], { prompt: "new" });
    const ownLevel = replaceInlineWrapper(
      wrapper,
      [],
      wrapperBodyOf(wrapper)!.body
    );
    assert.ok(!JSON.stringify(ownLevel).includes("resolvedWorkflow"));
    assert.ok(!JSON.stringify(result).includes("resolvedWorkflow"));
    assert.ok(!JSON.stringify(result).includes("_runtime"));
    assert.ok(JSON.stringify(wrapper).includes("resolvedWorkflow"));
  });

  for (const trustedExternalRoots of [null, ["../shared"]]) {
    test(`file rules keep own root and trusted roots ${JSON.stringify(trustedExternalRoots)}`, () => {
      const file = fileWrapper(
        {
          vars: { own: "file", shared: "file" },
          trustedExternalRoots,
          model: "own-model",
          toolPermissions: { mode: "none" },
          worktree: { mode: "managed", merge: true },
          steps: [{ prompt: "read @./data.txt" }],
          finalStep: { type: "workflow", workflow: "./final.ctrlyoke.yaml" },
        },
        path.join(root, "flows", "child.ctrlyoke.yaml")
      );
      const { inputs, definition } = buildChildLaunch(
        {
          wrapper: file,
          source: "file",
          inherited: { model: "parent", vars: { parent: "no" } },
          displayName: "child",
        },
        { shared: "host" },
        () => ({ toolPermissions: { mode: "default" } })
      );
      assert.strictEqual(inputs.source, "file");
      assert.strictEqual(inputs.inherited, undefined);
      assert.deepStrictEqual(inputs.snapshot, {
        sourcePath: file.resolvedWorkflow!.sourcePath,
        sourceHash: file.resolvedWorkflow!.sourceHash,
      });
      assert.deepStrictEqual(definition.vars, { own: "file", shared: "host" });
      assert.deepStrictEqual(
        definition.trustedExternalRoots,
        trustedExternalRoots
      );
      assert.strictEqual(definition.model, "own-model");
      assert.deepStrictEqual(definition.toolPermissions, { mode: "default" });
      assert.ok(definition.finalStep?.type === "workflow");
      assert.strictEqual(
        definition.finalStep.workflow,
        "./final.ctrlyoke.yaml"
      );
      assert.deepStrictEqual(buildChildDefinition(file, inputs), definition);
      const isolated = buildChildDefinition(file, inputs, {
        testIsolation: true,
      });
      assert.ok(
        typeof isolated.worktree === "object" && isolated.worktree !== null
      );
      assert.ok("merge" in isolated.worktree);
      assert.strictEqual(isolated.worktree.merge, false);
      assert.strictEqual(wrapperBodyHashOf(file), inputs.wrapperBodyHash);
      assert.throws(
        () =>
          buildChildLaunch(
            {
              wrapper: { type: "workflow", workflow: "missing" },
              source: "file",
              displayName: "missing",
            },
            {},
            () => ({})
          ),
        /no recorded snapshot/
      );
    });
  }

  test("depth-2 inline to file normalization retains the nested snapshot", () => {
    const nested = fileWrapper(
      { steps: [{ prompt: "inside" }] },
      path.join(root, "nested.ctrlyoke.yaml")
    );
    const inline: SubWorkflowStep = {
      type: "workflow",
      workflow: { steps: [nested] },
    };
    const { definition } = buildChildLaunch(
      { wrapper: inline, inherited: {}, displayName: "inline" },
      {},
      () => ({})
    );
    const built = definition.steps![0];
    assert.ok(built.type === "workflow");
    assert.deepStrictEqual(built.resolvedWorkflow, nested.resolvedWorkflow);
    const child = buildChildLaunch(
      { wrapper: built, source: "file", displayName: "file" },
      {},
      () => ({})
    );
    assert.strictEqual(child.definition.steps![0]._runtime!.stepId, "p1");
  });

  test("partial file permissions use the loader's defaults without parent layering", () => {
    const wrapper = fileWrapper(
      {
        toolPermissions: { allowedTools: ["Read"] },
        steps: [{ prompt: "own" }],
      },
      path.join(root, "permissions.ctrlyoke.yaml")
    );
    const { inputs, definition } = buildChildLaunch(
      { wrapper, source: "file", displayName: "permissions" },
      {},
      (built) => PromptFileLoader.populateSettingsDefaults({ ...built })
    );
    const expected = Object.assign(
      { toolPermissions: { allowedTools: ["Read"] } },
      PromptFileLoader.populateSettingsDefaults({
        toolPermissions: { allowedTools: ["Read"] },
      })
    );
    assert.deepStrictEqual(
      definition.toolPermissions,
      expected.toolPermissions
    );
    assert.deepStrictEqual(buildChildDefinition(wrapper, inputs), definition);
    const changed = withWrapperBody(wrapper, { steps: [{ prompt: "edited" }] });
    assert.notStrictEqual(
      wrapperBodyHashOf(changed),
      wrapperBodyHashOf(wrapper)
    );
    assert.strictEqual(
      changed.resolvedWorkflow!.sourcePath,
      inputs.snapshot!.sourcePath
    );
  });

  test("file finalStep at level two builds in its own namespace", async () => {
    const final = fileWrapper(
      { steps: [{ prompt: "final child" }] },
      path.join(root, "final.yaml")
    );
    const outer = fileWrapper(
      { steps: [{ prompt: "outer" }], finalStep: final },
      path.join(root, "outer.yaml")
    );
    const first = buildChildLaunch(
      { wrapper: outer, source: "file", displayName: "outer" },
      {},
      () => ({})
    );
    assert.ok(first.definition.finalStep?.type === "workflow");
    const second = buildChildLaunch(
      {
        wrapper: first.definition.finalStep,
        source: "file",
        displayName: "final",
      },
      {},
      () => ({})
    );
    assert.deepStrictEqual(second.definition.steps, [
      { prompt: "final child", _runtime: { stepId: "p1" } },
    ]);
    assert.deepStrictEqual(
      first.definition.finalStep.resolvedWorkflow,
      final.resolvedWorkflow
    );
    const parent = await createRunParent(root, [outer], 0);
    const rootFile = await readWorkingFile(parent.runPath);
    const top = rootFile.steps![0];
    assert.ok(top.type === "workflow");
    const launch = buildChildLaunch(
      { wrapper: top, source: "file", displayName: "outer" },
      {},
      () => ({})
    );
    const address = childAddressOf(parent, [
      { segment: childSegmentOfInlineSegment(parent.wrapperId), attempt: 1 },
      { segment: "final-1", attempt: 1 },
    ]);
    const levels = rebuildChildChain(rootFile, address, [
      { definitionInputs: launch.inputs },
      { definitionInputs: second.inputs },
    ]);
    assert.strictEqual(levels?.length, 2);
    assert.deepStrictEqual(levels?.[1].definition, second.definition);
  });

  test("test isolation applies at every launch without rewriting nested snapshots", () => {
    const leaf = fileWrapper(
      { worktree: false, steps: [{ prompt: "leaf" }] },
      path.join(root, "leaf.yaml")
    );
    const middle: SubWorkflowStep = {
      type: "workflow",
      workflow: {
        worktree: { mode: "named", branch: "shared", base: "main" },
        steps: [leaf],
      },
    };
    const outer = fileWrapper(
      { worktree: { mode: "managed", merge: true }, steps: [middle] },
      path.join(root, "outer.yaml")
    );
    const before = structuredClone(outer);
    const first = buildChildLaunch(
      { wrapper: outer, source: "file", displayName: "outer" },
      {},
      () => ({}),
      { testIsolation: true }
    );
    assert.deepStrictEqual(first.definition.worktree, {
      mode: "managed",
      merge: false,
    });
    const nested = first.definition.steps![0];
    assert.ok(nested.type === "workflow");
    const second = buildChildLaunch(
      { wrapper: nested, inherited: first.definition, displayName: "middle" },
      {},
      () => ({}),
      { testIsolation: true }
    );
    assert.deepStrictEqual(second.definition.worktree, {
      mode: "managed",
      base: "main",
      merge: false,
    });
    const deepest = second.definition.steps![0];
    assert.ok(deepest.type === "workflow");
    const third = buildChildLaunch(
      { wrapper: deepest, source: "file", displayName: "leaf" },
      {},
      () => ({}),
      { testIsolation: true }
    );
    assert.strictEqual(Object.hasOwn(third.definition, "worktree"), false);
    assert.deepStrictEqual(outer, before);
  });

  test("an authored empty parallelGroups survives snapshot rebuilding as an own key", async () => {
    const file = path.join(root, "empty-groups.ctrlyoke.json");
    await fs.writeFile(
      file,
      JSON.stringify({ steps: [{ prompt: "own" }], parallelGroups: [] })
    );
    await assertFileChildShadow(file);
    const wrapper = fileWrapper(
      { steps: [{ prompt: "own" }], parallelGroups: [] },
      file
    );
    const { definition } = buildChildLaunch(
      { wrapper, source: "file", displayName: "own" },
      {},
      () => ({})
    );
    const { parallelGroups, ...rest } = definition;
    assert.deepStrictEqual(definition, { ...rest, parallelGroups: [] });
    assert.deepStrictEqual(parallelGroups, []);
    assert.deepStrictEqual(
      inlineWorkflowIssues(wrapper, "file", { runFile: true }),
      []
    );
    const inline: SubWorkflowStep = {
      type: "workflow",
      workflow: Object.assign(
        { steps: [{ prompt: "own" }] },
        { parallelGroups: [] }
      ),
    };
    assert.ok(
      inlineWorkflowIssues(inline, "inline", { runFile: true }).length > 0
    );
  });

  test("an unchanged file snapshot with an older builder warns on a built hash mismatch and still rebuilds", async () => {
    const wrapper = fileWrapper(
      { steps: [{ prompt: "unchanged" }] },
      path.join(root, "child.yaml")
    );
    const parent = await createRunParent(root, [wrapper], 0);
    const file = await readWorkingFile(parent.runPath);
    const actual = file.steps![0];
    assert.ok(actual.type === "workflow");
    const { inputs, definition } = buildChildLaunch(
      { wrapper: actual, source: "file", displayName: "child" },
      {},
      () => ({})
    );
    const address: ChildRunAddress = childAddressOf(parent, [
      { segment: childSegmentOfInlineSegment(parent.wrapperId), attempt: 1 },
    ]);
    // A small log reaches its eviction limit in a few reports.
    const warnings = new SmallRebuildWarningLog();
    const log = captureLog();
    try {
      const levels = rebuildChildChain(
        file,
        address,
        [
          {
            definitionInputs: {
              ...inputs,
              builderVersion: inputs.builderVersion - 1,
              builtDefinitionHash: "old-builder-output",
            },
          },
        ],
        warnings
      );
      assert.deepStrictEqual(levels?.[0].definition, definition);
      assert.ok(
        log.lines.some((line) =>
          /Unchanged child body rebuilt differently.*builder/.test(line.message)
        ),
        JSON.stringify(log.lines)
      );
      rebuildChildChain(
        file,
        address,
        [
          {
            definitionInputs: {
              ...inputs,
              builderVersion: inputs.builderVersion - 1,
              builtDefinitionHash: "old-builder-output",
            },
          },
        ],
        warnings
      );
      assert.strictEqual(
        log.lines.filter((line) =>
          /Unchanged child body rebuilt differently/.test(line.message)
        ).length,
        1,
        "repeated rebuilds of the same child and hash pair warn once"
      );
      for (let pair = 0; pair < SMALL_WARNING_LIMIT; pair++) {
        rebuildChildChain(
          file,
          address,
          [
            {
              definitionInputs: {
                ...inputs,
                builtDefinitionHash: `drift-${pair}`,
              },
            },
          ],
          warnings
        );
      }
      const beforeEvicted = log.lines.length;
      rebuildChildChain(
        file,
        address,
        [
          {
            definitionInputs: {
              ...inputs,
              builtDefinitionHash: "old-builder-output",
            },
          },
        ],
        warnings
      );
      assert.strictEqual(
        log.lines.length,
        beforeEvicted + 1,
        "an evicted pair can warn again"
      );
      log.lines.splice(0);
      rebuildChildChain(
        file,
        address,
        [
          {
            definitionInputs: {
              ...inputs,
              builderVersion: inputs.builderVersion - 1,
            },
          },
        ],
        warnings
      );
      assert.deepStrictEqual(
        log.lines,
        [],
        "version alone does not imply different output"
      );
    } finally {
      log.restore();
    }
  });

  const representatives: Record<string, string> = {
    "plain.prompt.md": "Do the thing\n",
    "groups.ctrlyoke.yaml":
      "name: grouped\nsteps:\n  - prompt: first\n  - parallel:\n      - prompt: left\n      - prompt: right\n    failFast: false\nfinalStep:\n  prompt: finish\n",
    "single.ctrlyoke.yaml": "prompt: only\nmodel: own-model\n",
    "own-root.ctrlyoke.json": JSON.stringify({
      name: "own",
      vars: { shared: "file", own: "yes" },
      trustedExternalRoots: ["../shared"],
      harness: "codex-cli",
      model: "own-model",
      resumeSession: false,
      toolPermissions: { mode: "none" },
      maxSteps: 12,
      conditions: { ready: { script: "./ready.sh" } },
      steps: [
        { type: "script", script: "./script.sh" },
        { type: "workflow", workflow: "./nested.ctrlyoke.yaml" },
      ],
    }),
  };

  test("shadow: snapshot builds equal the file loader's parsed definitions and recorded defaults", async () => {
    await fs.writeFile(
      path.join(root, "nested.ctrlyoke.yaml"),
      "prompt: nested\n"
    );
    const fixtures = path.resolve(
      __dirname,
      "../../../src/test/fixtures/prompts"
    );
    const files = (await fs.readdir(fixtures))
      .filter(
        (name) => !name.startsWith("invalid") && name !== "empty.prompt.md"
      )
      .map((name) => path.join(fixtures, name));
    for (const [name, text] of Object.entries(representatives)) {
      const file = path.join(root, name);
      await fs.writeFile(file, text);
      files.push(file);
    }
    for (const sourcePath of files) await assertFileChildShadow(sourcePath);
  });
});
