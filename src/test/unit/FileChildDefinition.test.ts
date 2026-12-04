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
  wrapperBodyHashOf,
} from "../../core/orchestration/ChildRunStore";
import {
  wrapperBodyOf,
  withWrapperBody,
  resolveInlinePath,
  replaceInlineWrapper,
  projectInlineDefinition,
} from "../../core/InlineProjection";
import { snapshotDefinitionOf } from "../../core/ResolvedWorkflowSnapshot";
import { PromptFileParser } from "../../core/PromptFileParser";
import { withPositionalStepIds } from "../../core/StepIdentity";
import { stripInlineIdentities } from "../../core/InlineIdentity";
import { PromptFileLoader } from "../../core/orchestration/PromptFileLoader";
import { mergeCliVarsIntoWorkflow } from "../../cli/CliVarOverrides";
import type {
  PromptFile,
  PromptFileWithRuntime,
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
    const authoredFile = projectInlineDefinition(authoredBody)
      .steps![0] as SubWorkflowStep;
    assert.strictEqual(authoredFile.workflow, file.workflow);
    assert.strictEqual(authoredFile.resolvedWorkflow, undefined);
  });

  test("body replacement keeps snapshot identity and supports empty comparison masks", () => {
    const file = fileWrapper(
      { steps: [{ prompt: "old" }] },
      path.join(root, "child.ctrlyoke.yaml")
    );
    const changed = withWrapperBody(file, { steps: [{ prompt: "new" }] });
    assert.deepStrictEqual(changed.resolvedWorkflow, {
      ...file.resolvedWorkflow,
      definition: { steps: [{ prompt: "new" }] },
    });
    assert.deepStrictEqual(
      withWrapperBody(file, {}),
      withWrapperBody(changed, {})
    );
    assert.throws(
      () => withWrapperBody(file, { prompt: "not a file queue" }),
      /requires a queue definition/
    );
  });

  test("materialization refuses a recorded file wrapper just like an unrecorded one", () => {
    const recorded = fileWrapper(
      { steps: [{ prompt: "snapshot" }] },
      path.join(root, "child.ctrlyoke.yaml")
    );
    for (const wrapper of [
      recorded,
      { type: "workflow", workflow: recorded.workflow } as SubWorkflowStep,
    ]) {
      const base = withPositionalStepIds({ steps: [wrapper] });
      assert.throws(
        () => materializeInlineChain(base, [base.steps![0]._runtime!.stepId!]),
        InlineChainSegmentMissingError
      );
    }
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
      assert.strictEqual(
        (definition.finalStep as SubWorkflowStep).workflow,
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
    const built = definition.steps![0] as SubWorkflowStep;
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
    const parser = new PromptFileParser();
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
    for (const sourcePath of files) {
      const parsed = await parser.parsePromptFile(sourcePath);
      assert.ok(parsed, sourcePath);
      const overrides: Record<string, string>[] = [
        {},
        { shared: "host", extra: "override" },
      ];
      for (const hostVars of overrides) {
        const wrapper = fileWrapper(snapshotDefinitionOf(parsed), sourcePath);
        const settings = { executionMode: "headless" };
        const { definition } = buildChildLaunch(
          {
            wrapper,
            source: "file",
            displayName: parsed.name ?? path.basename(sourcePath),
          },
          hostVars,
          () => settings
        );
        const prepared: PromptFile = structuredClone(parsed);
        mergeCliVarsIntoWorkflow(prepared, hostVars);
        const loaded: PromptFile = Object.assign(
          withPositionalStepIds(prepared),
          settings
        );
        // Compare every definition field. Parser diagnostics are non-enumerable;
        // the name belongs to the lineage and load bookkeeping is runtime-only.
        const comparable = (value: PromptFile) => {
          const {
            name: _name,
            _runtime: _runtime,
            ...result
          } = value as PromptFileWithRuntime;
          if (result.parallelGroups)
            result.parallelGroups = result.parallelGroups.map((group) => ({
              ...group,
              id: "group",
            }));
          return JSON.parse(JSON.stringify(stripInlineIdentities(result)));
        };
        assert.deepStrictEqual(
          comparable(definition),
          comparable(loaded),
          sourcePath
        );
      }
    }
  });
});
