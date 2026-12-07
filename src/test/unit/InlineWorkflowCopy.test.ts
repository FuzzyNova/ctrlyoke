import * as assert from "assert";
import * as fs from "fs/promises";
import * as path from "path";
import { setup, suite, teardown, test } from "mocha";
import {
  INLINE_COPY_DROPPED_FILE_KEYS,
  buildInlineCopy,
  buildInlineCopyFromFile,
  withoutSettingsDefaults,
  type InlineCopyEnvironment,
  type InlineCopyResult,
} from "../../core/InlineWorkflowCopy";
import { WorkflowLineageRepository } from "../../core/orchestration/WorkflowLineageRepository";
import {
  inlineForbiddenKeyIssues,
  inlineWorkflowIssues,
} from "../../core/PromptFileParser";
import type {
  AuthoredInlineWorkflowDefinition,
  RunRef,
  SubWorkflowStep,
  WorkflowKey,
} from "../../types/CtrlYokeTypes";
import {
  INLINE_COPY_REFUSAL_CODES,
  INLINE_COPY_SOURCE_KINDS,
  STEP_TYPES,
  UNRESOLVABLE_REFERENCE_REASONS,
} from "../../types/DashboardConstants";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";
import { writeTrustedRunFile } from "../helpers/trustedRunFile";

const DEFAULT_HARNESS = "claude-cli";
const MODEL_BY_HARNESS: Record<string, string> = {
  "claude-cli": "claude-default-model",
  "codex-cli": "codex-default-model",
};

/** Stands in for `PromptFileLoader.populateSettingsDefaults`. */
function fakeSettingsDefaults(
  explicit: Record<string, unknown>
): Record<string, unknown> {
  const harness = (explicit.harness as string | undefined) ?? DEFAULT_HARNESS;
  const defaults: Record<string, unknown> = {};
  if (explicit.harness === undefined) defaults.harness = harness;
  if (explicit.model === undefined) defaults.model = MODEL_BY_HARNESS[harness];
  if (explicit.executionMode === undefined) defaults.executionMode = "visible";
  if (explicit.endCondition === undefined) defaults.endCondition = null;
  if (explicit.toolPermissions === undefined) {
    defaults.toolPermissions = {
      mode: "ask",
      allowedTools: [],
      deniedTools: [],
    };
  }
  return defaults;
}

function wrapper(workflow: unknown): SubWorkflowStep {
  return { type: STEP_TYPES.WORKFLOW, workflow } as SubWorkflowStep;
}

function expectCopy(
  result: InlineCopyResult
): Extract<InlineCopyResult, { ok: true }> {
  assert.ok(result.ok, `copy refused: ${!result.ok && result.message}`);
  return result;
}

/** The copy validates as an inline definition with no findings at all. */
function assertValidInline(definition: AuthoredInlineWorkflowDefinition): void {
  assert.deepStrictEqual(
    inlineWorkflowIssues(wrapper(definition), "Step 1").map(
      (issue) => `${issue.pointer}: ${issue.message}`
    ),
    []
  );
}

suite("InlineWorkflowCopy", () => {
  const repository = new WorkflowLineageRepository();
  let tempRoot: string;
  let ws: string;
  let environment: InlineCopyEnvironment;

  setup(async () => {
    tempRoot = makeTempDir("cy-inline-copy-");
    ws = path.join(tempRoot, "ws");
    await fs.mkdir(path.join(ws, "flows", "deep"), { recursive: true });
    await fs.writeFile(path.join(ws, "flows", "notes.md"), "notes\n");
    await fs.writeFile(path.join(ws, "flows", "prompt.md"), "Prompt\n");
    await fs.writeFile(path.join(tempRoot, "outside.md"), "outside\n");
    environment = {
      workspaceRoot: ws,
      settingsDefaults: fakeSettingsDefaults,
    };
  });

  teardown(async () => {
    await removeTempDir(tempRoot);
  });

  async function createLineage(originalFile?: string): Promise<WorkflowKey> {
    const lineage = await repository.createLineage(
      ws,
      "source",
      "Source Flow",
      originalFile
    );
    return lineage.workflowKey;
  }

  async function writeDraft(
    workflowKey: WorkflowKey,
    workingFile: Record<string, unknown>
  ): Promise<void> {
    await writeTrustedRunFile(
      WorkflowPaths.draftFilePath(ws, workflowKey),
      workingFile
    );
  }

  async function writeRun(
    workflowKey: WorkflowKey,
    workingFile: Record<string, unknown>
  ): Promise<RunRef> {
    const allocation = await repository.allocateRun(ws, workflowKey);
    await fs.writeFile(allocation.stagingRunFilePath, "{}");
    await fs.writeFile(
      path.join(allocation.stagingRunDir, "manifest.json"),
      "{}"
    );
    await fs.writeFile(path.join(allocation.stagingRunDir, "events.jsonl"), "");
    await repository.finalizeAllocatedRun(ws, workflowKey, allocation);
    await writeTrustedRunFile(
      WorkflowPaths.runFilePath(ws, workflowKey, allocation.runRef),
      workingFile
    );
    return allocation.runRef;
  }

  /** A working file as the loader writes it, run metadata and all. */
  function workingFile(
    overrides: Record<string, unknown> = {}
  ): Record<string, unknown> {
    return {
      definitionRevision: 4,
      startedAt: 123,
      harness: "codex-cli",
      model: "claude-default-model",
      endCondition: null,
      vars: { topic: "authored" },
      trustedExternalRoots: null,
      _runtime: {
        currentIndex: 1,
        settingsDefaultedKeys: ["endCondition", "model"],
      },
      steps: [
        { prompt: "Plan", _runtime: { sessionId: "s1" } },
        { prompt: "Lane A", _runtime: { sessionId: "s2" } },
        { prompt: "Lane B" },
        {
          type: STEP_TYPES.WORKFLOW,
          workflow: {
            steps: [
              { prompt: "Inner", _runtime: { sessionId: "s3" } },
              { prompt: "Inner 2 after $previous" },
            ],
            finalStep: { prompt: "Inner final", _runtime: {} },
            _runtime: { currentIndex: 0 },
          },
          _runtime: { childRun: { attempt: 1 } },
        },
      ],
      parallelGroups: [{ startIndex: 1, endIndex: 2, failFast: false }],
      finalStep: { prompt: "Wrap up", _runtime: { loopIndex: 0 } },
      ...overrides,
    };
  }

  suite("source selection", () => {
    test("a head copy keeps the working file's own conditions and their references", async () => {
      const key = await createLineage();
      await writeDraft(
        key,
        workingFile({
          conditions: {
            gate: { usedAs: "any", script: "npm test", onFail: "stopWorkflow" },
          },
          steps: [
            { prompt: "Plan", preCondition: { use: "gate" } },
            { prompt: "Build" },
          ],
          parallelGroups: undefined,
          finalStep: undefined,
        })
      );

      const { definition } = expectCopy(
        await buildInlineCopy(
          { stateRoot: ws, workflowKey: key },
          null,
          environment
        )
      );

      const copied = definition as unknown as {
        conditions: Record<string, unknown>;
        steps: Array<{ preCondition?: unknown }>;
      };
      assert.deepStrictEqual(copied.conditions, {
        gate: { usedAs: "any", script: "npm test", onFail: "stopWorkflow" },
      });
      assert.deepStrictEqual(copied.steps[0].preCondition, { use: "gate" });
      assertValidInline(definition);
    });

    test("copies a dashboard lineage's draft minus its recorded settings defaults", async () => {
      const key = await createLineage();
      await writeDraft(key, workingFile());

      const { definition, report } = expectCopy(
        await buildInlineCopy(
          { stateRoot: ws, workflowKey: key },
          null,
          environment
        )
      );

      assert.deepStrictEqual(report.source, {
        kind: INLINE_COPY_SOURCE_KINDS.HEAD,
        workingFilePath: WorkflowPaths.draftFilePath(ws, key),
      });
      assert.deepStrictEqual(report.droppedDefaultedKeys, [
        "endCondition",
        "model",
      ]);
      assert.strictEqual(report.defaultedKeysInferred, false);
      assert.deepStrictEqual(report.droppedFileKeys, ["trustedExternalRoots"]);
      assert.strictEqual(report.droppedTrustedExternalRoots, null);
      assert.deepStrictEqual(definition, {
        name: "Source Flow",
        harness: "codex-cli",
        vars: { topic: "authored" },
        steps: [
          { prompt: "Plan" },
          {
            parallel: [{ prompt: "Lane A" }, { prompt: "Lane B" }],
            failFast: false,
          },
          {
            type: STEP_TYPES.WORKFLOW,
            workflow: {
              steps: [
                { prompt: "Inner" },
                { prompt: "Inner 2 after $previous" },
              ],
              finalStep: { prompt: "Inner final" },
            },
          },
        ],
        finalStep: { prompt: "Wrap up" },
      });
      assertValidInline(definition);
    });

    test("prefers the latest run over the draft", async () => {
      const key = await createLineage();
      await writeDraft(key, workingFile({ steps: [{ prompt: "Draft" }] }));
      const runRef = await writeRun(
        key,
        workingFile({ steps: [{ prompt: "From run" }], parallelGroups: [] })
      );

      const { definition, report } = expectCopy(
        await buildInlineCopy(
          { stateRoot: ws, workflowKey: key },
          null,
          environment
        )
      );

      assert.deepStrictEqual(report.source, {
        kind: INLINE_COPY_SOURCE_KINDS.HEAD,
        workingFilePath: WorkflowPaths.runFilePath(ws, key, runRef),
        runRef,
      });
      assert.deepStrictEqual((definition as { steps: unknown[] }).steps, [
        { prompt: "From run" },
      ]);
    });

    test("copies an existing originalFile, so CLI --var values and settings defaults are not carried", async () => {
      const sourceFile = path.join(ws, "flows", "source.ctrlyoke.yaml");
      await fs.writeFile(
        sourceFile,
        [
          "$schema: https://ctrlyoke.dev/schema/workflow.json",
          "schemaVersion: 1",
          "name: Authored Name",
          "_templateMeta:",
          "  name: Template",
          "trustedExternalRoots: [../shared]",
          "vars:",
          "  topic: authored",
          "steps:",
          "  - prompt: Read @./notes.md about {{topic}}",
          "  - prompt: ./prompt.md",
          "",
        ].join("\n")
      );
      const key = await createLineage(sourceFile);
      // The working file holds what the CLI merged in and settings filled.
      await writeDraft(
        key,
        workingFile({
          vars: { topic: "from --var", extra: "cli" },
          steps: [{ prompt: "Edited in the dashboard" }],
          parallelGroups: [],
        })
      );

      const { definition, report } = expectCopy(
        await buildInlineCopy(
          { stateRoot: ws, workflowKey: key },
          path.join(ws, "flows", "deep"),
          environment
        )
      );

      assert.deepStrictEqual(report.source, {
        kind: INLINE_COPY_SOURCE_KINDS.FILE,
        path: sourceFile,
      });
      assert.deepStrictEqual(report.droppedFileKeys, [
        "$schema",
        "schemaVersion",
        "_templateMeta",
        "trustedExternalRoots",
      ]);
      assert.deepStrictEqual(report.droppedTrustedExternalRoots, ["../shared"]);
      assert.deepStrictEqual(report.droppedDefaultedKeys, []);
      assert.deepStrictEqual(report.unresolvableReferences, []);
      assert.deepStrictEqual(definition, {
        name: "Authored Name",
        vars: { topic: "authored" },
        steps: [
          { prompt: "Read @../notes.md about {{topic}}" },
          { prompt: "../prompt.md" },
        ],
      });
      assertValidInline(definition);
    });

    test("falls back to the head when originalFile is gone, rebasing from its folder", async () => {
      const missing = path.join(ws, "flows", "gone.ctrlyoke.yaml");
      const key = await createLineage(missing);
      await writeDraft(
        key,
        workingFile({
          steps: [{ prompt: "Read @./notes.md" }],
          parallelGroups: [],
        })
      );

      const { definition, report } = expectCopy(
        await buildInlineCopy(
          { stateRoot: ws, workflowKey: key },
          ws,
          environment
        )
      );

      assert.strictEqual(report.source.kind, INLINE_COPY_SOURCE_KINDS.HEAD);
      assert.deepStrictEqual((definition as { steps: unknown[] }).steps, [
        { prompt: "Read @./flows/notes.md" },
      ]);
    });

    test("falls back to the head when originalFile no longer parses", async () => {
      const broken = path.join(ws, "flows", "broken.ctrlyoke.yaml");
      await fs.writeFile(broken, "steps: [\n");
      const key = await createLineage(broken);
      await writeDraft(key, workingFile());

      const { report } = expectCopy(
        await buildInlineCopy(
          { stateRoot: ws, workflowKey: key },
          null,
          environment
        )
      );

      assert.strictEqual(report.source.kind, INLINE_COPY_SOURCE_KINDS.HEAD);
    });

    test("refuses a head changed outside ctrlyoke", async () => {
      const key = await createLineage();
      await writeDraft(key, workingFile());
      const draftPath = WorkflowPaths.draftFilePath(ws, key);
      await fs.writeFile(
        draftPath,
        JSON.stringify(workingFile({ steps: [{ prompt: "Injected" }] }))
      );

      const result = await buildInlineCopy(
        { stateRoot: ws, workflowKey: key },
        null,
        environment
      );

      assert.strictEqual(result.ok, false);
      assert.strictEqual(
        !result.ok && result.code,
        INLINE_COPY_REFUSAL_CODES.DEFINITION_UNTRUSTED
      );
    });

    test("refuses a lineage that does not exist or has no definition", async () => {
      const missing = await buildInlineCopy(
        { stateRoot: ws, workflowKey: "nope-1" as WorkflowKey },
        null,
        environment
      );
      assert.strictEqual(
        !missing.ok && missing.code,
        INLINE_COPY_REFUSAL_CODES.LINEAGE_NOT_FOUND
      );

      const key = await createLineage();
      const empty = await buildInlineCopy(
        { stateRoot: ws, workflowKey: key },
        null,
        environment
      );
      assert.strictEqual(
        !empty.ok && empty.code,
        INLINE_COPY_REFUSAL_CODES.DEFINITION_NOT_FOUND
      );
    });
  });

  suite("CLI --var values in the head fallback", () => {
    async function copyHead(runtime: Record<string, unknown>, vars: unknown) {
      const key = await createLineage();
      const head = workingFile({ vars });
      head._runtime = {
        currentIndex: 0,
        settingsDefaultedKeys: ["endCondition", "model"],
        ...runtime,
      };
      await writeDraft(key, head);
      return expectCopy(
        await buildInlineCopy(
          { stateRoot: ws, workflowKey: key },
          null,
          environment
        )
      );
    }

    test("recorded names are left out of vars and reported by name only", async () => {
      const { definition, report } = await copyHead(
        { cliVarNames: ["topic"] },
        { topic: "from-cli", audience: "devs" }
      );
      assert.deepStrictEqual((definition as { vars?: unknown }).vars, {
        audience: "devs",
      });
      assert.deepStrictEqual(report.excludedCliVars, ["topic"]);
      assert.doesNotMatch(JSON.stringify(report), /from-cli/);
    });

    test("every var supplied by the CLI leaves no empty vars behind", async () => {
      const { definition, report } = await copyHead(
        { cliVarNames: ["topic"] },
        { topic: "from-cli" }
      );
      assert.strictEqual("vars" in definition, false);
      assert.deepStrictEqual(report.excludedCliVars, ["topic"]);
    });

    test("an empty record, or none, excludes nothing", async () => {
      for (const runtime of [{ cliVarNames: [] }, {}]) {
        const { definition, report } = await copyHead(runtime, {
          topic: "dashboard",
        });
        assert.deepStrictEqual((definition as { vars?: unknown }).vars, {
          topic: "dashboard",
        });
        assert.deepStrictEqual(report.excludedCliVars, []);
      }
    });
  });

  suite("settings defaults without a record", () => {
    test("drops each root key equal to today's default, judged under the authored harness", () => {
      const { root, droppedDefaultedKeys, defaultedKeysInferred } =
        withoutSettingsDefaults(
          {
            harness: "codex-cli",
            model: "codex-default-model",
            executionMode: "headless",
            endCondition: null,
            toolPermissions: { deniedTools: [], allowedTools: [], mode: "ask" },
            _runtime: { currentIndex: 0 },
            steps: [],
          },
          fakeSettingsDefaults
        );

      assert.strictEqual(defaultedKeysInferred, true);
      assert.deepStrictEqual(droppedDefaultedKeys, [
        "endCondition",
        "model",
        "toolPermissions",
      ]);
      assert.deepStrictEqual(root, {
        harness: "codex-cli",
        executionMode: "headless",
        steps: [],
      });
    });

    test("drops a harness equal to the default along with its model", () => {
      const { root, droppedDefaultedKeys } = withoutSettingsDefaults(
        { harness: DEFAULT_HARNESS, model: "claude-default-model", steps: [] },
        fakeSettingsDefaults
      );

      assert.deepStrictEqual(droppedDefaultedKeys, ["harness", "model"]);
      assert.deepStrictEqual(root, { steps: [] });
    });

    test("an older head reports the inferred keys through buildInlineCopy", async () => {
      const key = await createLineage();
      const older = workingFile();
      older._runtime = { currentIndex: 0 };
      await writeDraft(key, older);

      const { definition, report } = expectCopy(
        await buildInlineCopy(
          { stateRoot: ws, workflowKey: key },
          null,
          environment
        )
      );

      assert.strictEqual(report.defaultedKeysInferred, true);
      // `model` is the Claude default, but the authored harness is Codex.
      assert.deepStrictEqual(report.droppedDefaultedKeys, ["endCondition"]);
      assert.strictEqual(
        (definition as { model?: string }).model,
        "claude-default-model"
      );
    });
  });

  suite("dashboard-only target", () => {
    test("spells definition-relative references from the workspace and reports those with no spelling", async () => {
      const key = await createLineage(
        path.join(ws, "flows", "gone.ctrlyoke.yaml")
      );
      await writeDraft(
        key,
        workingFile({
          steps: [
            { prompt: "Read @./notes.md and @../../outside.md" },
            { prompt: "./prompt.md" },
          ],
          parallelGroups: [],
        })
      );

      const { definition, report } = expectCopy(
        await buildInlineCopy(
          { stateRoot: ws, workflowKey: key },
          null,
          environment
        )
      );

      assert.deepStrictEqual((definition as { steps: unknown[] }).steps, [
        { prompt: "Read @flows/notes.md and @../../outside.md" },
        { prompt: "./flows/prompt.md" },
      ]);
      assert.deepStrictEqual(report.unresolvableReferences, [
        {
          pointer: "/steps/0/prompt",
          reference: "@../../outside.md",
          reason: UNRESOLVABLE_REFERENCE_REASONS.OUTSIDE_WORKSPACE,
        },
      ]);
    });
  });

  suite("file source", () => {
    const YAML_SOURCE = [
      "$schema: https://ctrlyoke.dev/schema/workflow.json",
      "schemaVersion: 1",
      "name: File Flow",
      "trustedExternalRoots: [../shared]",
      "steps:",
      "  - prompt: Read @./notes.md",
      "  - prompt: ./prompt.md",
      "",
    ].join("\n");

    test("copies a YAML workflow file, reporting the file source and its dropped keys", async () => {
      const file = path.join(ws, "flows", "file.ctrlyoke.yaml");
      await fs.writeFile(file, YAML_SOURCE);

      const { definition, report } = expectCopy(
        await buildInlineCopyFromFile(file, path.join(ws, "flows"), environment)
      );

      assert.deepStrictEqual(report.source, {
        kind: INLINE_COPY_SOURCE_KINDS.FILE,
        path: file,
      });
      assert.deepStrictEqual(report.droppedFileKeys, [
        "$schema",
        "schemaVersion",
        "trustedExternalRoots",
      ]);
      assert.deepStrictEqual(report.droppedTrustedExternalRoots, ["../shared"]);
      assert.deepStrictEqual(report.droppedDefaultedKeys, []);
      assert.strictEqual(report.defaultedKeysInferred, false);
      assert.deepStrictEqual(definition, {
        name: "File Flow",
        steps: [{ prompt: "Read @./notes.md" }, { prompt: "./prompt.md" }],
      });
      assertValidInline(definition);
    });

    test("bakes a root worktree preset reference from the file's own catalog", async () => {
      const file = path.join(ws, "flows", "wt.ctrlyoke.yaml");
      await fs.writeFile(
        file,
        [
          "worktree: { use: lane }",
          "worktreePresets:",
          "  lane: { mode: managed, merge: true }",
          "steps:",
          "  - prompt: Go",
          "  - prompt: Again",
          "",
        ].join("\n")
      );
      const { definition } = expectCopy(
        await buildInlineCopyFromFile(file, path.join(ws, "flows"), environment)
      );
      const copied = definition as Record<string, unknown>;
      assert.deepStrictEqual(copied.worktree, { mode: "managed", merge: true });
      assertValidInline(definition);
    });

    test("bakes a single-step file's reference, which an inline shorthand cannot catalog", async () => {
      const file = path.join(ws, "flows", "wt1.ctrlyoke.yaml");
      await fs.writeFile(
        file,
        [
          "worktree: { use: docs }",
          "worktreePresets:",
          "  docs: { mode: named, branch: agent/docs }",
          "steps:",
          "  - prompt: Go",
          "",
        ].join("\n")
      );
      const { definition } = expectCopy(
        await buildInlineCopyFromFile(file, path.join(ws, "flows"), environment)
      );
      assert.deepStrictEqual((definition as Record<string, unknown>).worktree, {
        mode: "named",
        branch: "agent/docs",
      });
      assertValidInline(definition);
    });

    test("leaves a dangling worktree reference as written", async () => {
      const file = path.join(ws, "flows", "wtd.ctrlyoke.yaml");
      await fs.writeFile(
        file,
        ["worktree: { use: gone }", "steps:", "  - prompt: Go", ""].join("\n")
      );
      const { definition } = expectCopy(
        await buildInlineCopyFromFile(file, path.join(ws, "flows"), environment)
      );
      assert.deepStrictEqual((definition as Record<string, unknown>).worktree, {
        use: "gone",
      });
    });

    test("carries the file's conditions with the steps that reference them", async () => {
      const file = path.join(ws, "flows", "presets.ctrlyoke.yaml");
      await fs.writeFile(
        file,
        [
          "schemaVersion: 2",
          "name: Preset Flow",
          "conditions:",
          "  committed:",
          "    usedAs: endCondition",
          "    script: git status --porcelain",
          "    operator: isEmpty",
          "steps:",
          "  - prompt: Do it",
          "    endCondition: { use: committed }",
          "",
        ].join("\n")
      );

      const { definition } = expectCopy(
        await buildInlineCopyFromFile(file, path.join(ws, "flows"), environment)
      );

      const copied = definition as unknown as {
        conditions: Record<string, unknown>;
        steps: Array<{ endCondition: unknown }>;
      };
      assert.deepStrictEqual(copied.conditions.committed, {
        usedAs: "endCondition",
        script: "git status --porcelain",
        operator: "isEmpty",
      });
      assert.deepStrictEqual(copied.steps[0].endCondition, {
        use: "committed",
      });
      assertValidInline(definition);
    });

    test("re-spells ./ references for a parent file in another directory", async () => {
      const file = path.join(ws, "flows", "file.ctrlyoke.yaml");
      await fs.writeFile(file, YAML_SOURCE);

      const { definition } = expectCopy(
        await buildInlineCopyFromFile(
          file,
          path.join(ws, "flows", "deep"),
          environment
        )
      );

      assert.deepStrictEqual((definition as { steps: unknown[] }).steps, [
        { prompt: "Read @../notes.md" },
        { prompt: "../prompt.md" },
      ]);
    });

    test("accepts a workspace-relative path and a dashboard-only target", async () => {
      await fs.writeFile(
        path.join(ws, "flows", "file.ctrlyoke.yaml"),
        YAML_SOURCE
      );

      const { definition, report } = expectCopy(
        await buildInlineCopyFromFile(
          "flows/file.ctrlyoke.yaml",
          null,
          environment
        )
      );

      assert.deepStrictEqual((definition as { steps: unknown[] }).steps, [
        { prompt: "Read @flows/notes.md" },
        { prompt: "./flows/prompt.md" },
      ]);
      assert.strictEqual(report.source.kind, INLINE_COPY_SOURCE_KINDS.FILE);
    });

    test("copies a .prompt.md file", async () => {
      const file = path.join(ws, "flows", "single.prompt.md");
      await fs.writeFile(
        file,
        "---\nname: Prompt Flow\nharness: codex-cli\n---\nRead @./notes.md\n"
      );

      const { definition, report } = expectCopy(
        await buildInlineCopyFromFile(
          file,
          path.join(ws, "flows", "deep"),
          environment
        )
      );

      assert.strictEqual(report.source.kind, INLINE_COPY_SOURCE_KINDS.FILE);
      assert.deepStrictEqual(report.droppedFileKeys, []);
      assert.strictEqual((definition as { name?: string }).name, "Prompt Flow");
      assert.deepStrictEqual((definition as { steps: unknown[] }).steps, [
        { prompt: "Read @../notes.md" },
      ]);
      assertValidInline(definition);
    });

    test("refuses a file that does not exist, or is a directory", async () => {
      for (const missing of [
        path.join(ws, "flows", "nope.ctrlyoke.yaml"),
        path.join(ws, "flows"),
      ]) {
        const result = await buildInlineCopyFromFile(
          missing,
          null,
          environment
        );
        assert.ok(!result.ok);
        assert.strictEqual(
          result.code,
          INLINE_COPY_REFUSAL_CODES.FILE_NOT_FOUND
        );
      }
    });

    test("refuses a file that does not parse as a workflow", async () => {
      const file = path.join(ws, "flows", "broken.ctrlyoke.yaml");
      await fs.writeFile(file, "steps: [unclosed\n  - : :\n");

      const result = await buildInlineCopyFromFile(file, null, environment);

      assert.ok(!result.ok);
      assert.strictEqual(
        result.code,
        INLINE_COPY_REFUSAL_CODES.FILE_UNPARSEABLE
      );
    });
  });

  test("every dropped file key is one inline rejects", () => {
    for (const key of INLINE_COPY_DROPPED_FILE_KEYS) {
      const issues = inlineForbiddenKeyIssues(
        wrapper({ prompt: "x", [key]: key === "schemaVersion" ? 1 : "x" })
      );
      assert.deepStrictEqual(
        issues.map((issue) => issue.pointer),
        [`/workflow/${key}`],
        key
      );
    }
  });
});
