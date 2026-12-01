import * as assert from "assert";
import * as fs from "fs/promises";
import * as path from "path";
import { setup, suite, teardown, test } from "mocha";
import {
  buildExtractedWorkflowFile,
  proposeExtractTargetPath,
  resolveExtractTargetPath,
  type InlineExtractBuildResult,
  type InlineExtractEnvironment,
  type InlineExtractParent,
} from "../../core/InlineWorkflowExtract";
import { buildInlineCopyFromFile } from "../../core/InlineWorkflowCopy";
import { PromptFileParser } from "../../core/PromptFileParser";
import { PromptFileResolver } from "../../core/PromptFileResolver";
import { resolveReferencePath } from "../../platform/WorkspaceRootResolver";
import type {
  AuthoredInlineWorkflowDefinition,
  PromptFile,
} from "../../types/CtrlYokeTypes";
import {
  INLINE_EXTRACT_REFUSAL_CODES,
  INLINE_EXTRACT_TRUST_SCOPES,
  PROMPT_FILE_RESOLUTION_STATUSES,
  UNRESOLVABLE_REFERENCE_REASONS,
  WORKFLOW_FILE_FORMATS,
} from "../../types/DashboardConstants";
import { parseAllFileReferences } from "../../utils/FileReferenceParser";
import { loadYamlDocument } from "../../core/WorkflowYamlSchema";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";

function expectBuilt(
  result: InlineExtractBuildResult
): Extract<InlineExtractBuildResult, { ok: true }> {
  assert.ok(result.ok, `extract refused: ${!result.ok && result.message}`);
  return result;
}

function root(fields: Record<string, unknown>): PromptFile {
  return { steps: [], ...fields } as PromptFile;
}

suite("InlineWorkflowExtract", () => {
  let tempRoot: string;
  let ws: string;
  let environment: InlineExtractEnvironment;

  setup(async () => {
    tempRoot = makeTempDir("cy-inline-extract-");
    ws = path.join(tempRoot, "ws");
    await fs.mkdir(path.join(ws, "flows"), { recursive: true });
    await fs.mkdir(path.join(ws, "parents"), { recursive: true });
    await fs.writeFile(path.join(ws, "flows", "notes.md"), "notes\n");
    await fs.writeFile(path.join(ws, "flows", "prompt.md"), "Prompt\n");
    environment = { workspaceRoot: ws };
  });

  teardown(async () => {
    await removeTempDir(tempRoot);
  });

  const parentFile = () => path.join(ws, "parents", "parent.ctrlyoke.yaml");
  const target = (relative: string) => path.join(ws, relative);

  function parentOf(
    workingRoot: PromptFile,
    overrides: Partial<InlineExtractParent> = {}
  ): InlineExtractParent {
    return {
      workingRoot,
      sourceDefinitionPath: parentFile(),
      ...overrides,
    };
  }

  suite("baked keys", () => {
    test("bakes each inherited key the inline root omits, explicit clears included, but never a settings default", async () => {
      const working = root({
        harness: "codex-cli",
        model: "settings-model",
        toolPermissions: null,
        mcpServers: ["github"],
        maxSteps: 7,
        priorContext: { workflow: "planner", run: "latest" },
        sessionId: "run-scoped",
        resumeSession: true,
        vars: { audience: "devs", topic: "parent" },
        _runtime: { settingsDefaultedKeys: ["model"] },
      });
      const inline = {
        harness: "claude-cli",
        vars: { topic: "inline" },
        steps: [{ prompt: "Write about {{topic}}" }],
      } as AuthoredInlineWorkflowDefinition;

      const { document, report } = expectBuilt(
        await buildExtractedWorkflowFile(
          inline,
          parentOf(working),
          target("parents/lane.ctrlyoke.yaml"),
          environment
        )
      );

      assert.deepStrictEqual(report.addedKeys, [
        "mcpServers",
        "toolPermissions",
        "priorContext",
        "maxSteps",
      ]);
      assert.deepStrictEqual(report.addedVars, ["audience"]);
      assert.strictEqual(report.settingsDefaultsUnrecorded, false);
      assert.strictEqual(document.harness, "claude-cli");
      assert.strictEqual(document.toolPermissions, null);
      assert.strictEqual("model" in document, false);
      assert.strictEqual("sessionId" in document, false);
      assert.strictEqual("resumeSession" in document, false);
      assert.deepStrictEqual(document.priorContext, {
        workflow: "planner",
        run: "latest",
      });
      assert.strictEqual(document.maxSteps, 7);
      // The inline override wins; inherited names are added, unpruned.
      assert.deepStrictEqual(document.vars, {
        topic: "inline",
        audience: "devs",
      });
      assert.strictEqual(typeof document.schemaVersion, "number");
    });

    test("a relative priorContext is run-scoped and never baked; an inline maxSteps is kept", async () => {
      const { document, report } = expectBuilt(
        await buildExtractedWorkflowFile(
          {
            maxSteps: 3,
            steps: [{ prompt: "x" }],
          } as AuthoredInlineWorkflowDefinition,
          parentOf(
            root({
              priorContext: { previous: 1 },
              maxSteps: 9,
              _runtime: { settingsDefaultedKeys: [] },
            })
          ),
          target("parents/lane.ctrlyoke.yaml"),
          environment
        )
      );
      assert.deepStrictEqual(report.addedKeys, []);
      assert.strictEqual("priorContext" in document, false);
      assert.strictEqual(document.maxSteps, 3);
    });

    test("flags a parent working file with no settings-default record", async () => {
      const { report } = expectBuilt(
        await buildExtractedWorkflowFile(
          { prompt: "x" } as AuthoredInlineWorkflowDefinition,
          parentOf(root({ harness: "codex-cli" })),
          target("parents/lane.ctrlyoke.yaml"),
          environment
        )
      );
      assert.strictEqual(report.settingsDefaultsUnrecorded, true);
      assert.deepStrictEqual(report.addedKeys, ["harness"]);
    });

    test("writes a single-step shorthand in the steps form; the step's own keys need no inherited value", async () => {
      const { document, report } = expectBuilt(
        await buildExtractedWorkflowFile(
          {
            prompt: "Review",
            name: "Reviewer",
            model: "own-model",
            vars: { a: "1" },
          } as AuthoredInlineWorkflowDefinition,
          parentOf(
            root({
              harness: "codex-cli",
              model: "parent-model",
              _runtime: { settingsDefaultedKeys: [] },
            })
          ),
          target("parents/lane.ctrlyoke.yaml"),
          environment
        )
      );
      assert.deepStrictEqual(report.addedKeys, ["harness"]);
      assert.deepStrictEqual(document.steps, [
        { prompt: "Review", name: "Reviewer", model: "own-model" },
      ]);
      assert.strictEqual(document.harness, "codex-cli");
      assert.strictEqual("model" in document, false);
      assert.deepStrictEqual(document.vars, { a: "1" });
    });

    test("a nested wrapper inherits through its enclosing inline levels", async () => {
      const enclosing = {
        model: "enclosing-model",
        vars: { depth: "1" },
        steps: [{ type: "workflow", workflow: { prompt: "inner" } }],
      } as AuthoredInlineWorkflowDefinition;
      const { document, report } = expectBuilt(
        await buildExtractedWorkflowFile(
          { steps: [{ prompt: "inner" }] } as AuthoredInlineWorkflowDefinition,
          parentOf(
            root({
              harness: "codex-cli",
              model: "top-model",
              vars: { depth: "0", top: "t" },
              _runtime: { settingsDefaultedKeys: [] },
            }),
            { enclosing: [enclosing] }
          ),
          target("parents/inner.ctrlyoke.yaml"),
          environment
        )
      );
      assert.deepStrictEqual(report.addedKeys, ["harness", "model"]);
      assert.strictEqual(document.harness, "codex-cli");
      assert.strictEqual(document.model, "enclosing-model");
      assert.deepStrictEqual(document.vars, { depth: "1", top: "t" });
    });

    test("the file's format follows the target name", async () => {
      const { content, report } = expectBuilt(
        await buildExtractedWorkflowFile(
          { steps: [{ prompt: "x" }] } as AuthoredInlineWorkflowDefinition,
          parentOf(root({ _runtime: { settingsDefaultedKeys: [] } })),
          target("parents/lane.ctrlyoke.json"),
          environment
        )
      );
      assert.strictEqual(report.format, WORKFLOW_FILE_FORMATS.JSON);
      assert.deepStrictEqual(JSON.parse(content).steps, [{ prompt: "x" }]);
    });
  });

  suite("trust", () => {
    const build = (trustedExternalRoots: unknown) =>
      buildExtractedWorkflowFile(
        { steps: [{ prompt: "x" }] } as AuthoredInlineWorkflowDefinition,
        parentOf(
          root({
            trustedExternalRoots,
            _runtime: { settingsDefaultedKeys: [] },
          })
        ),
        target("parents/lane.ctrlyoke.yaml"),
        environment
      );

    test("carries an explicit restriction, null included, and omits the key when the parent declares none", async () => {
      const shared = path.join(tempRoot, "shared");
      const restricted = expectBuilt(await build([shared]));
      assert.deepStrictEqual(restricted.report.trust, {
        scope: INLINE_EXTRACT_TRUST_SCOPES.RESTRICTED,
        roots: [shared],
      });
      assert.deepStrictEqual(restricted.document.trustedExternalRoots, [
        shared,
      ]);

      const none = expectBuilt(await build(null));
      assert.deepStrictEqual(none.report.trust, {
        scope: INLINE_EXTRACT_TRUST_SCOPES.NONE,
      });
      assert.strictEqual(none.document.trustedExternalRoots, null);
      assert.match(none.content, /trustedExternalRoots: null/);

      const inherit = expectBuilt(await build(undefined));
      assert.deepStrictEqual(inherit.report.trust, {
        scope: INLINE_EXTRACT_TRUST_SCOPES.INHERIT,
      });
      assert.strictEqual("trustedExternalRoots" in inherit.document, false);
    });

    test("fails closed when the restriction cannot be carried unchanged", async () => {
      for (const value of [["../shared"], "nope", [42]]) {
        const result = await build(value);
        assert.strictEqual(result.ok, false, JSON.stringify(value));
        assert.strictEqual(
          !result.ok && result.code,
          INLINE_EXTRACT_REFUSAL_CODES.TRUST_SCOPE_UNAVAILABLE
        );
      }
    });

    test("a trust root recorded as a settings default is not the parent's restriction", async () => {
      const result = expectBuilt(
        await buildExtractedWorkflowFile(
          { steps: [{ prompt: "x" }] } as AuthoredInlineWorkflowDefinition,
          parentOf(
            root({
              trustedExternalRoots: [path.join(tempRoot, "shared")],
              _runtime: { settingsDefaultedKeys: ["trustedExternalRoots"] },
            })
          ),
          target("parents/lane.ctrlyoke.yaml"),
          environment
        )
      );
      assert.strictEqual(
        result.report.trust.scope,
        INLINE_EXTRACT_TRUST_SCOPES.INHERIT
      );
    });
  });

  suite("paths", () => {
    test("round trip: a file copied inline and extracted elsewhere references the same files", async () => {
      const source = path.join(ws, "flows", "source.ctrlyoke.yaml");
      await fs.writeFile(
        source,
        [
          "name: Source",
          "steps:",
          '  - prompt: "Read @./notes.md and @flows/notes.md"',
          "  - prompt: ./prompt.md",
          "",
        ].join("\n")
      );
      const copy = await buildInlineCopyFromFile(
        source,
        path.join(ws, "parents"),
        { workspaceRoot: ws }
      );
      assert.ok(copy.ok);

      const out = target("out/sub/lane.ctrlyoke.yaml");
      const { content, report } = expectBuilt(
        await buildExtractedWorkflowFile(
          copy.definition,
          parentOf(root({ _runtime: { settingsDefaultedKeys: [] } })),
          out,
          environment
        )
      );
      assert.deepStrictEqual(report.unresolvableReferences, []);
      assert.strictEqual(
        report.workflowReference,
        "../out/sub/lane.ctrlyoke.yaml"
      );
      assert.strictEqual(report.filePath, "out/sub/lane.ctrlyoke.yaml");

      // Written where it is going, the file parses and its references land on
      // the original files.
      await fs.mkdir(path.dirname(out), { recursive: true });
      await fs.writeFile(out, content);
      const parsed = await new PromptFileParser().parsePromptFile(out);
      assert.ok(parsed, "the extracted file parses as a workflow");
      const document = loadYamlDocument<{ steps: { prompt: string }[] }>(
        content
      )!;
      const [first, second] = document.steps.map((step) => step.prompt);
      const resolved = parseAllFileReferences(first).map(
        (reference) =>
          resolveReferencePath(reference.path, {
            primaryRoot: ws,
            namedRoots: [],
            sourceDefinitionDir: path.dirname(out),
          }).absolutePath
      );
      assert.deepStrictEqual(resolved, [
        path.join(ws, "flows", "notes.md"),
        path.join(ws, "flows", "notes.md"),
      ]);
      const prompt = await new PromptFileResolver({
        workspaceRoot: ws,
      }).resolvePath(second, out);
      assert.deepStrictEqual(
        [prompt.status, "path" in prompt && prompt.path],
        [
          PROMPT_FILE_RESOLUTION_STATUSES.RESOLVED,
          path.join(ws, "flows", "prompt.md"),
        ]
      );
      // The parent's new reference resolves to the file.
      const fromParent = await new PromptFileResolver({
        workspaceRoot: ws,
      }).resolvePath(report.workflowReference, parentFile());
      assert.strictEqual("path" in fromParent && fromParent.path, out);
    });

    test("a dashboard-only parent: workspace spellings in, `./` workspace reference out", async () => {
      const { document, report } = expectBuilt(
        await buildExtractedWorkflowFile(
          {
            steps: [
              { prompt: "Read @flows/notes.md" },
              { prompt: "./flows/prompt.md" },
              { prompt: "Broken @./nowhere.md" },
            ],
          } as AuthoredInlineWorkflowDefinition,
          parentOf(root({ _runtime: { settingsDefaultedKeys: [] } }), {
            sourceDefinitionPath: null,
          }),
          target("out/lane.ctrlyoke.yaml"),
          environment
        )
      );
      assert.deepStrictEqual(document.steps, [
        { prompt: "Read @flows/notes.md" },
        { prompt: "../flows/prompt.md" },
        { prompt: "Broken @./nowhere.md" },
      ]);
      assert.strictEqual(report.workflowReference, "./out/lane.ctrlyoke.yaml");
      assert.deepStrictEqual(
        report.unresolvableReferences.map((reference) => reference.reason),
        [UNRESOLVABLE_REFERENCE_REASONS.NO_SOURCE_BASE]
      );
    });

    test("checks the target: workspace-relative, a workflow file name, inside the workspace", async () => {
      const refused = async (targetPath: string) => {
        const result = await resolveExtractTargetPath(targetPath, ws);
        assert.strictEqual(result.ok, false, targetPath);
        assert.strictEqual(
          !result.ok && result.code,
          INLINE_EXTRACT_REFUSAL_CODES.INVALID_TARGET,
          targetPath
        );
      };
      await refused(path.join(ws, "abs.ctrlyoke.yaml"));
      await refused("../escape.ctrlyoke.yaml");
      await refused("flows/notes.md");
      await refused("   ");

      const ok = await resolveExtractTargetPath("new/dir/x.ctrlyoke.yml", ws);
      assert.ok(ok.ok);
      assert.strictEqual(
        ok.absolutePath,
        path.join(ws, "new", "dir", "x.ctrlyoke.yml")
      );
      assert.strictEqual(ok.format, WORKFLOW_FILE_FORMATS.YAML);

      // A symlinked folder that leads out of the workspace is outside it.
      const outside = path.join(tempRoot, "outside");
      await fs.mkdir(outside);
      let linked = true;
      try {
        await fs.symlink(outside, path.join(ws, "link"), "junction");
      } catch {
        linked = false;
      }
      if (linked) await refused("link/x.ctrlyoke.yaml");
    });

    test("proposes a free name beside the parent, in the parent's format", async () => {
      assert.strictEqual(
        proposeExtractTargetPath(ws, parentFile(), "Review Lane"),
        "parents/review-lane.ctrlyoke.yaml"
      );
      await fs.writeFile(
        path.join(ws, "parents", "review-lane.ctrlyoke.json"),
        "{}"
      );
      assert.strictEqual(
        proposeExtractTargetPath(
          ws,
          path.join(ws, "parents", "p.ctrlyoke.json"),
          "Review Lane"
        ),
        "parents/review-lane-2.ctrlyoke.json"
      );
      assert.strictEqual(
        proposeExtractTargetPath(ws, null, undefined),
        ".ctrlyoke/extracted-workflow.ctrlyoke.yaml"
      );
    });
  });
});
