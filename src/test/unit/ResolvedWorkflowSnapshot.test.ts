import * as assert from "assert";
import * as fs from "fs/promises";
import * as path from "path";
import { setup, suite, teardown, test } from "mocha";
import {
  carryEditedWorkflow,
  carryResolvedWorkflow,
  snapshotDefinitionOf,
} from "../../core/ResolvedWorkflowSnapshot";
import {
  buildAuthoredWorkflow,
  buildDefinitionSnapshot,
  stripStepRuntime,
} from "../../core/WorkflowStepSanitizer";
import {
  toAuthoredInlineDefinition,
  projectInlineDefinition,
  replaceEditedInlineWrapper,
} from "../../core/InlineProjection";
import {
  inlineForbiddenKeyIssues,
  inlineWorkflowIssues,
  PromptFileParser,
} from "../../core/PromptFileParser";
import { PromptQueue } from "../../core/PromptQueue";
import {
  transformEdit,
  transformFinalStep,
} from "../../core/orchestration/RunContinuationService";
import { transformUndoRedo } from "../../core/WorkingFileManager";
import { withInlineIdentities } from "../../core/InlineIdentity";
import { WorkingFileManager } from "../../core/WorkingFileManager";
import type {
  AuthoredInlineWorkflowDefinition,
  PromptFile,
  SubWorkflowStep,
  WorkflowStep,
  WorkingFile,
} from "../../types/CtrlYokeTypes";
import {
  CTRLYOKE_FILE_KINDS,
  INLINE_WORKFLOW_FORBIDDEN_KEY_MESSAGES,
  PROMPT_PROPERTIES,
  PROMPT_TERMINAL_STATUS,
  RUN_DEFINITION_INTEGRITY,
  STEP_TYPES,
} from "../../types/DashboardConstants";
import {
  INLINE_BOUNDARY_KINDS,
  stripInlineDefinitionRuntime,
  stripRunOnlyStepContent,
  visitInlineDefinitionBoundaries,
  type InlineBoundary,
} from "../../utils/InlineWorkflowDefinitionWalker";
import { verifyRunDefinitionFile } from "../../utils/RunDefinitionAnchor";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";
import { createRunParent } from "../helpers/inlineProjectionHarness";
import { writeTrustedRunFile } from "../helpers/trustedRunFile";
import { updateQueueStep } from "../helpers/queueStepMutation";

const SNAPSHOT_PATH = "/work/flows/child.ctrlyoke.yaml";

/** A recorded snapshot of `child.ctrlyoke.yaml` with one prompt and one nested file wrapper. */
function snapshot(
  extra: Record<string, unknown> = {}
): Record<string, unknown> {
  return {
    definition: {
      name: "child",
      trustedExternalRoots: ["/opt/shared"],
      steps: [
        { prompt: "inside", _runtime: { stepId: "p1" } },
        {
          type: "workflow",
          workflow: "grandchild.ctrlyoke.yaml",
          resolvedWorkflow: {
            definition: {
              steps: [{ prompt: "deep", _runtime: { stepId: "p1" } }],
            },
            sourcePath: "/work/flows/grandchild.ctrlyoke.yaml",
            sourceHash: "b".repeat(64),
            loadedAt: 2,
          },
          _runtime: { stepId: "p2" },
        },
      ],
    },
    sourcePath: SNAPSHOT_PATH,
    sourceHash: "a".repeat(64),
    loadedAt: 1,
    ...extra,
  };
}

function fileWrapper(
  workflow = "child.ctrlyoke.yaml",
  extra: Record<string, unknown> = {}
): SubWorkflowStep {
  return {
    type: STEP_TYPES.WORKFLOW,
    workflow,
    resolvedWorkflow: snapshot(),
    ...extra,
  } as unknown as SubWorkflowStep;
}

function hasKey(value: unknown, key: string): boolean {
  return JSON.stringify(value).includes(`"${key}"`);
}

suite("ResolvedWorkflowSnapshot", () => {
  suite("stripped at every exit", () => {
    test("stripRunOnlyStepContent removes _runtime and the snapshot at every depth", () => {
      const nestedFile = fileWrapper("grand.ctrlyoke.yaml", {
        _runtime: { stepId: "p1", completedAt: 5 },
      });
      const step = {
        type: STEP_TYPES.WORKFLOW,
        workflow: { steps: [nestedFile, { prompt: "x" }] },
        _runtime: { stepId: "root" },
      } as unknown as SubWorkflowStep;
      const stripped = stripRunOnlyStepContent(step);
      assert.ok(!hasKey(stripped, "resolvedWorkflow"));
      assert.ok(!hasKey(stripped, "_runtime"));
      assert.ok(hasKey(step, "resolvedWorkflow"), "the input is untouched");
      // A step with nothing to strip is returned as it is.
      const plain = { prompt: "plain" } as WorkflowStep;
      assert.strictEqual(stripRunOnlyStepContent(plain), plain);
    });

    test("stripStepRuntime (seedNewRun, timeline snapshots, clipboard) drops a top-level snapshot", () => {
      const [stripped] = stripStepRuntime([fileWrapper()]);
      assert.ok(!hasKey(stripped, "resolvedWorkflow"));
      assert.strictEqual(
        (stripped as SubWorkflowStep).workflow,
        "child.ctrlyoke.yaml"
      );
    });

    test("stripInlineDefinitionRuntime drops a nested snapshot without entering it", () => {
      const definition = {
        steps: [fileWrapper("grand.ctrlyoke.yaml")],
      } as unknown as AuthoredInlineWorkflowDefinition;
      const stripped = stripInlineDefinitionRuntime(definition);
      assert.ok(!hasKey(stripped, "resolvedWorkflow"));
      assert.ok(hasKey(definition, "resolvedWorkflow"));
    });

    test("a timeline definition snapshot never carries a snapshot", () => {
      const recorded = buildDefinitionSnapshot(
        "run",
        [fileWrapper()],
        undefined,
        fileWrapper("final.ctrlyoke.yaml")
      );
      assert.ok(!hasKey(recorded, "resolvedWorkflow"));
    });

    test("Save, Save As, template save and bundle DEFINITION drop it (buildAuthoredWorkflow)", () => {
      const authored = buildAuthoredWorkflow(
        {
          steps: [fileWrapper(), { prompt: "x" }],
          finalStep: fileWrapper("final.ctrlyoke.yaml"),
        },
        "wf"
      );
      assert.ok(!hasKey(authored, "resolvedWorkflow"));
      assert.strictEqual(
        (authored.steps as SubWorkflowStep[])[0].workflow,
        "child.ctrlyoke.yaml"
      );
    });

    test("Extract to file drops a nested snapshot", () => {
      const original = {
        steps: [
          {
            type: STEP_TYPES.WORKFLOW,
            workflow: { steps: [fileWrapper("grand.ctrlyoke.yaml")] },
          },
        ],
      } as unknown as AuthoredInlineWorkflowDefinition;
      const authored = toAuthoredInlineDefinition(
        projectInlineDefinition(original),
        original
      );
      assert.ok(!hasKey(authored, "resolvedWorkflow"));
      assert.ok(hasKey(authored, "grand.ctrlyoke.yaml"));
    });

    suite("seedNewRun", () => {
      let workspaceRoot: string;
      const originalHome = process.env.CTRLYOKE_HOME;

      setup(() => {
        workspaceRoot = makeTempDir("ctrlyoke-snapshot-seed-");
        process.env.CTRLYOKE_HOME = path.join(workspaceRoot, "state-home");
      });
      teardown(() => {
        if (originalHome === undefined) delete process.env.CTRLYOKE_HOME;
        else process.env.CTRLYOKE_HOME = originalHome;
        removeTempDir(workspaceRoot);
      });

      test("the seeded run holds no snapshot, at any depth", async () => {
        const { workflowKey, runPath, runRef } = await createRunParent(
          workspaceRoot,
          [
            fileWrapper(),
            {
              type: STEP_TYPES.WORKFLOW,
              workflow: { steps: [fileWrapper("grand.ctrlyoke.yaml")] },
            } as unknown as WorkflowStep,
          ],
          0
        );
        const source = JSON.parse(await fs.readFile(runPath, "utf8"));
        source.steps[0].resolvedWorkflow = snapshot();
        await writeTrustedRunFile(runPath, source);
        const seeded = await WorkingFileManager.seedNewRun(
          workspaceRoot,
          workflowKey,
          runRef
        );
        const text = await fs.readFile(seeded.workingFilePath, "utf8");
        assert.ok(
          !text.includes("resolvedWorkflow"),
          "no snapshot in the seeded run"
        );
        assert.ok(text.includes("child.ctrlyoke.yaml"), "the path is kept");
      });
    });
  });

  suite("walker SNAPSHOT boundary", () => {
    const body = (): AuthoredInlineWorkflowDefinition =>
      ({
        steps: [fileWrapper()],
      }) as unknown as AuthoredInlineWorkflowDefinition;

    function kinds(snapshots: boolean): string[] {
      const seen: string[] = [];
      visitInlineDefinitionBoundaries(
        body(),
        "",
        ({ kind }: InlineBoundary) => seen.push(kind),
        { snapshots }
      );
      return seen;
    }

    test("is not visited unless a caller opts in", () => {
      assert.ok(!kinds(false).includes(INLINE_BOUNDARY_KINDS.SNAPSHOT));
    });

    test("opt-in visits each snapshot root, nested ones included, with its pointer", () => {
      const pointers: string[] = [];
      visitInlineDefinitionBoundaries(
        body(),
        "",
        ({ kind, pointer }) => {
          if (kind === INLINE_BOUNDARY_KINDS.SNAPSHOT) pointers.push(pointer);
        },
        { snapshots: true }
      );
      assert.deepStrictEqual(pointers, [
        "/steps/0/resolvedWorkflow/definition",
        "/steps/0/resolvedWorkflow/definition/steps/1/resolvedWorkflow/definition",
      ]);
    });
  });

  suite("ids inside a snapshot", () => {
    test("withInlineIdentities fills a snapshot's own namespace and keeps present ids", () => {
      const file = {
        steps: [
          {
            type: STEP_TYPES.WORKFLOW,
            workflow: "child.ctrlyoke.yaml",
            resolvedWorkflow: {
              ...snapshot(),
              definition: {
                steps: [
                  { prompt: "a" },
                  { parallel: [{ prompt: "b" }, { prompt: "c" }] },
                ],
              },
            },
          },
        ],
      };
      const filled = withInlineIdentities(file) as any;
      const definition = filled.steps[0].resolvedWorkflow.definition;
      assert.strictEqual(definition.steps[0]._runtime.stepId, "p1");
      assert.strictEqual(
        definition.steps[1].parallel[0]._runtime.stepId,
        "p2.1"
      );
      assert.strictEqual(
        definition.steps[1].parallel[1]._runtime.stepId,
        "p2.2"
      );
      assert.strictEqual(definition.steps[1]._runtime.groupId, "inline-1");
      // The root queue's own namespace is not the snapshot's, and the fill is idempotent.
      assert.strictEqual(filled.steps[0]._runtime, undefined);
      assert.strictEqual(withInlineIdentities(filled), filled);
      assert.strictEqual(
        (withInlineIdentities(file) as any).steps[0].resolvedWorkflow
          .sourceHash,
        "a".repeat(64)
      );
    });
  });

  suite("validation", () => {
    const parser = new PromptFileParser();
    const authoredFile = (step: Record<string, unknown>): string =>
      JSON.stringify({ steps: [step] });

    test("an authored file refuses resolvedWorkflow on a top-level file step", () => {
      const result = parser.validateWorkflowText(
        authoredFile({
          type: "workflow",
          workflow: "child.ctrlyoke.yaml",
          resolvedWorkflow: snapshot(),
        }),
        CTRLYOKE_FILE_KINDS.WORKFLOW_JSON
      );
      assert.ok(
        result.issues.some((issue) =>
          issue.message.includes(
            INLINE_WORKFLOW_FORBIDDEN_KEY_MESSAGES.RESOLVED_WORKFLOW
          )
        ),
        JSON.stringify(result.issues)
      );
    });

    test("an authored file refuses it on a nested file step too", () => {
      const result = parser.validateWorkflowText(
        authoredFile({
          type: "workflow",
          workflow: { steps: [fileWrapper()] },
        }),
        CTRLYOKE_FILE_KINDS.WORKFLOW_JSON
      );
      assert.ok(
        result.issues.some((issue) =>
          issue.message.includes(
            INLINE_WORKFLOW_FORBIDDEN_KEY_MESSAGES.RESOLVED_WORKFLOW
          )
        )
      );
    });

    test("an authored file without it validates", () => {
      assert.deepStrictEqual(
        parser.validateWorkflowText(
          authoredFile({ type: "workflow", workflow: "child.ctrlyoke.yaml" }),
          CTRLYOKE_FILE_KINDS.WORKFLOW_JSON
        ),
        { issues: [] }
      );
    });

    test("MCP-style and queued steps are refused: top-level file step, lane wrapper, queued definition", () => {
      for (const step of [
        fileWrapper(),
        {
          type: STEP_TYPES.WORKFLOW,
          workflow: { prompt: "lane" },
          resolvedWorkflow: snapshot(),
        } as unknown as SubWorkflowStep,
        {
          type: STEP_TYPES.WORKFLOW,
          workflow: { steps: [fileWrapper()] },
        } as unknown as SubWorkflowStep,
      ]) {
        const forbidden = inlineForbiddenKeyIssues(step, "/steps/0");
        assert.strictEqual(forbidden.length, 1, JSON.stringify(forbidden));
        assert.match(forbidden[0].pointer, /resolvedWorkflow$/);
        assert.ok(
          inlineWorkflowIssues(step, "Step 1").some((issue) =>
            issue.message.includes("resolvedWorkflow")
          )
        );
      }
    });

    test("a run file accepts a snapshot, trusted roots and ids inside it", () => {
      const issues = inlineWorkflowIssues(fileWrapper(), "Step 1", {
        runFile: true,
      });
      assert.deepStrictEqual(issues, []);
    });

    test("a run file rejects a snapshot on an inline wrapper", () => {
      const issues = inlineWorkflowIssues(
        {
          type: STEP_TYPES.WORKFLOW,
          workflow: { prompt: "lane" },
          resolvedWorkflow: snapshot(),
        } as unknown as SubWorkflowStep,
        "Step 1",
        { runFile: true }
      );
      assert.ok(
        issues.some((issue) =>
          issue.message.includes(
            INLINE_WORKFLOW_FORBIDDEN_KEY_MESSAGES.RESOLVED_WORKFLOW_ON_INLINE
          )
        ),
        JSON.stringify(issues)
      );
    });

    test("a run file rejects a forbidden root key in a snapshot definition", () => {
      for (const key of [
        "schemaVersion",
        "_runtime",
        PROMPT_PROPERTIES.PARALLEL_GROUPS,
      ]) {
        const issues = inlineWorkflowIssues(
          fileWrapper("child.ctrlyoke.yaml", {
            resolvedWorkflow: {
              ...snapshot(),
              definition: {
                steps: [{ prompt: "x" }],
                [key]:
                  key === PROMPT_PROPERTIES.PARALLEL_GROUPS
                    ? [{ startIndex: 0, endIndex: 0 }]
                    : 1,
              },
            },
          }),
          "Step 1",
          { runFile: true }
        );
        assert.ok(
          issues.some((issue) => issue.pointer.endsWith(`/definition/${key}`)),
          `${key}: ${JSON.stringify(issues)}`
        );
      }
    });

    test("inlineWorkflowIssues validates the snapshot's definition as a workflow of its own", () => {
      const issues = inlineWorkflowIssues(
        fileWrapper("child.ctrlyoke.yaml", {
          resolvedWorkflow: {
            ...snapshot(),
            definition: {
              steps: [{ prompt: "a" }, { prompt: "reads $step:5" }],
            },
          },
        }),
        "Step 1",
        { runFile: true }
      );
      assert.ok(issues.length > 0, "a bad reference in the snapshot is found");
      assert.match(
        issues[0].pointer,
        /\/resolvedWorkflow\/definition\/steps\/1/
      );
    });

    test("a nested file wrapper's snapshot inside an inline body is validated in a run file", () => {
      const step = {
        type: STEP_TYPES.WORKFLOW,
        workflow: {
          steps: [
            fileWrapper("child.ctrlyoke.yaml", {
              resolvedWorkflow: {
                ...snapshot(),
                definition: { steps: [{ prompt: "a" }], schemaVersion: 1 },
              },
            }),
          ],
        },
      } as unknown as SubWorkflowStep;
      const runIssues = inlineWorkflowIssues(step, "Step 1", { runFile: true });
      assert.ok(
        runIssues.some((issue) =>
          issue.pointer.endsWith("/definition/schemaVersion")
        )
      );
      assert.deepStrictEqual(
        inlineForbiddenKeyIssues(
          { ...step, workflow: { steps: [fileWrapper()] } } as SubWorkflowStep,
          "",
          false,
          true
        ),
        []
      );
    });
  });

  suite("anchoring", () => {
    let root: string;
    const originalHome = process.env.CTRLYOKE_HOME;
    setup(() => {
      root = makeTempDir("ctrlyoke-snapshot-anchor-");
      process.env.CTRLYOKE_HOME = path.join(root, "state-home");
    });
    teardown(() => {
      if (originalHome === undefined) delete process.env.CTRLYOKE_HOME;
      else process.env.CTRLYOKE_HOME = originalHome;
      removeTempDir(root);
    });

    test("an outside edit of a nested snapshot reads CHANGED_OUTSIDE", async () => {
      const runFilePath = path.join(
        root,
        "workspace",
        ".ctrlyoke",
        ".runs",
        "anchor-test-2026-01-01T00-00-00",
        "run-2026-01-01T00-00-00-000Z",
        "workflow.ctrlyoke.json"
      );
      const file = {
        startedAt: 1,
        definitionRevision: 1,
        steps: [
          {
            type: "workflow",
            workflow: { steps: [fileWrapper()] },
            _runtime: { stepId: "s1" },
          },
        ],
        _runtime: { currentIndex: 0, executionState: "idle" },
      };
      await writeTrustedRunFile(runFilePath, file);
      assert.strictEqual(
        (await verifyRunDefinitionFile(runFilePath))?.verdict.status,
        RUN_DEFINITION_INTEGRITY.TRUSTED
      );
      const tampered = structuredClone(file) as any;
      tampered.steps[0].workflow.steps[0].resolvedWorkflow.definition.steps[0].prompt =
        "tampered";
      await fs.writeFile(runFilePath, JSON.stringify(tampered));
      assert.strictEqual(
        (await verifyRunDefinitionFile(runFilePath))?.verdict.status,
        RUN_DEFINITION_INTEGRITY.CHANGED_OUTSIDE
      );
    });
  });

  suite("anchoring of top-level and final-step snapshots", () => {
    let root: string;
    const originalHome = process.env.CTRLYOKE_HOME;
    setup(() => {
      root = makeTempDir("ctrlyoke-snapshot-anchor-top-");
      process.env.CTRLYOKE_HOME = path.join(root, "state-home");
    });
    teardown(() => {
      if (originalHome === undefined) delete process.env.CTRLYOKE_HOME;
      else process.env.CTRLYOKE_HOME = originalHome;
      removeTempDir(root);
    });

    for (const location of ["steps[0]", "finalStep"] as const) {
      for (const field of ["definition", "sourcePath", "sourceHash"] as const) {
        test(`an outside edit of ${location}.resolvedWorkflow.${field} reads CHANGED_OUTSIDE`, async () => {
          const runFilePath = path.join(
            root,
            "workspace",
            ".ctrlyoke",
            ".runs",
            "anchor-test-2026-01-01T00-00-00",
            "run-2026-01-01T00-00-00-000Z",
            "workflow.ctrlyoke.json"
          );
          const wrapper = (id: string) => ({
            ...fileWrapper(),
            _runtime: { stepId: id },
          });
          const file = {
            startedAt: 1,
            definitionRevision: 1,
            steps: [wrapper("s1")],
            finalStep: wrapper("final"),
            _runtime: { currentIndex: 0, executionState: "idle" },
          };
          await writeTrustedRunFile(runFilePath, file);
          assert.strictEqual(
            (await verifyRunDefinitionFile(runFilePath))?.verdict.status,
            RUN_DEFINITION_INTEGRITY.TRUSTED
          );
          const tampered = structuredClone(file) as any;
          const target =
            location === "finalStep" ? tampered.finalStep : tampered.steps[0];
          if (field === "definition")
            target.resolvedWorkflow.definition.steps[0].prompt = "tampered";
          else target.resolvedWorkflow[field] = "/etc/forged";
          await fs.writeFile(runFilePath, JSON.stringify(tampered));
          assert.strictEqual(
            (await verifyRunDefinitionFile(runFilePath))?.verdict.status,
            RUN_DEFINITION_INTEGRITY.CHANGED_OUTSIDE
          );
        });
      }
    }

    test("a runtime-only change beside a recorded snapshot stays TRUSTED", async () => {
      const runFilePath = path.join(
        root,
        "workspace",
        ".ctrlyoke",
        ".runs",
        "anchor-test-2026-01-01T00-00-00",
        "run-2026-01-01T00-00-00-000Z",
        "workflow.ctrlyoke.json"
      );
      const file = {
        startedAt: 1,
        definitionRevision: 1,
        steps: [{ ...fileWrapper(), _runtime: { stepId: "s1" } }],
        _runtime: { currentIndex: 0, executionState: "idle" },
      };
      await writeTrustedRunFile(runFilePath, file);
      const moved = structuredClone(file) as any;
      moved.steps[0]._runtime.status = "completed";
      moved._runtime.currentIndex = 1;
      await fs.writeFile(runFilePath, JSON.stringify(moved));
      assert.strictEqual(
        (await verifyRunDefinitionFile(runFilePath))?.verdict.status,
        RUN_DEFINITION_INTEGRITY.TRUSTED
      );
    });
  });

  suite("carry", () => {
    test("keeps the snapshot across a rename and an onFail edit", () => {
      const previous = fileWrapper();
      const edited = carryResolvedWorkflow(previous, {
        type: STEP_TYPES.WORKFLOW,
        workflow: "child.ctrlyoke.yaml",
        name: "renamed",
        onFail: "continue",
      } as SubWorkflowStep);
      assert.deepStrictEqual(
        (edited as SubWorkflowStep).resolvedWorkflow,
        previous.resolvedWorkflow
      );
      assert.strictEqual((edited as SubWorkflowStep).name, "renamed");
    });

    test("drops the snapshot when the path changes, or the step becomes inline", () => {
      const previous = fileWrapper();
      const moved = carryResolvedWorkflow(previous, {
        type: STEP_TYPES.WORKFLOW,
        workflow: "other.ctrlyoke.yaml",
        resolvedWorkflow: previous.resolvedWorkflow,
      } as SubWorkflowStep);
      assert.ok(!("resolvedWorkflow" in moved));
      const inline = carryResolvedWorkflow(previous, {
        type: STEP_TYPES.WORKFLOW,
        workflow: { prompt: "inline now" },
      } as SubWorkflowStep);
      assert.ok(!("resolvedWorkflow" in inline));
    });

    test("ignores a client-supplied snapshot, for a new step and over a recorded one", () => {
      const forged = snapshot({ sourcePath: "/etc/forged.yaml" });
      const fresh = carryResolvedWorkflow(undefined, {
        type: STEP_TYPES.WORKFLOW,
        workflow: "child.ctrlyoke.yaml",
        resolvedWorkflow: forged,
      } as unknown as SubWorkflowStep);
      assert.ok(!("resolvedWorkflow" in fresh));
      const previous = fileWrapper();
      const replaced = carryResolvedWorkflow(previous, {
        type: STEP_TYPES.WORKFLOW,
        workflow: "child.ctrlyoke.yaml",
        resolvedWorkflow: forged,
      } as unknown as SubWorkflowStep);
      assert.strictEqual(
        replaced.resolvedWorkflow?.sourcePath,
        SNAPSHOT_PATH,
        "the recorded snapshot wins"
      );
    });

    test("only an in-process server edit survives repeated carries, never its JSON copy", () => {
      const previous = fileWrapper();
      const replacement = fileWrapper();
      assert.ok(replacement.resolvedWorkflow);
      replacement.resolvedWorkflow.definition.steps![0] = {
        prompt: "server edit",
        _runtime: { stepId: "p1" },
      };
      replacement.resolvedWorkflow = {
        ...replacement.resolvedWorkflow,
        sourceHash: "forged envelope",
      };
      const edited = carryEditedWorkflow(previous, replacement, []);
      assert.strictEqual(
        edited.resolvedWorkflow?.sourceHash,
        previous.resolvedWorkflow?.sourceHash
      );
      const persisted = carryResolvedWorkflow(previous, edited);
      assert.deepStrictEqual(
        persisted.resolvedWorkflow?.definition.steps?.[0],
        { prompt: "server edit", _runtime: { stepId: "p1" } }
      );
      assert.deepStrictEqual(
        carryResolvedWorkflow(previous, structuredClone(edited))
          .resolvedWorkflow,
        previous.resolvedWorkflow,
        "a serialized client payload cannot retain server provenance"
      );
      assert.strictEqual(
        carryResolvedWorkflow(previous, {
          ...edited,
          workflow: "changed.ctrlyoke.yaml",
        }).resolvedWorkflow,
        undefined
      );
    });

    test("positional id matches discard ambiguous duplicate file snapshots after a reorder", () => {
      const previous: AuthoredInlineWorkflowDefinition = {
        steps: [
          fileWrapper("same.ctrlyoke.yaml", {
            _runtime: { stepId: "p1" },
            resolvedWorkflow: snapshot({ sourceHash: "a".repeat(64) }),
          }),
          fileWrapper("same.ctrlyoke.yaml", {
            _runtime: { stepId: "p2" },
            resolvedWorkflow: snapshot({ sourceHash: "b".repeat(64) }),
          }),
        ],
      };
      // Authored payloads omit ids. The server assigns these new positional
      // ids before the carry; neither distinguishes the two reordered copies.
      const next: AuthoredInlineWorkflowDefinition = {
        steps: [
          {
            type: STEP_TYPES.WORKFLOW,
            workflow: "same.ctrlyoke.yaml",
            _runtime: { stepId: "p1" },
          },
          {
            type: STEP_TYPES.WORKFLOW,
            workflow: "same.ctrlyoke.yaml",
            _runtime: { stepId: "p2" },
          },
        ],
      };
      const carried = carryBody(previous, next);
      assert.ok("steps" in carried);
      for (const item of carried.steps ?? []) {
        assert.ok("type" in item && item.type === STEP_TYPES.WORKFLOW);
        assert.strictEqual(item.resolvedWorkflow, undefined);
      }
    });

    test("a newly minted duplicate id cannot inherit the removed copy", () => {
      const duplicate = (id?: string, hash?: string): SubWorkflowStep =>
        fileWrapper("same.ctrlyoke.yaml", {
          ...(id ? { _runtime: { stepId: id } } : {}),
          ...(hash
            ? { resolvedWorkflow: snapshot({ sourceHash: hash.repeat(64) }) }
            : {}),
        });
      const previous: SubWorkflowStep = {
        type: STEP_TYPES.WORKFLOW,
        workflow: {
          steps: [duplicate("p1", "a"), duplicate("p2", "b")],
        },
      };
      const identified: AuthoredInlineWorkflowDefinition = {
        steps: [duplicate("p1"), duplicate()],
      };
      const result = replaceEditedInlineWrapper(
        previous,
        [],
        identified,
        identified
      );
      assert.ok(
        typeof result.workflow !== "string" && "steps" in result.workflow
      );
      const steps = result.workflow.steps as SubWorkflowStep[];
      assert.strictEqual(
        steps[1]._runtime?.stepId,
        "p2",
        "filling reused the removed id"
      );
      assert.strictEqual(steps[0].resolvedWorkflow?.sourceHash, "a".repeat(64));
      assert.strictEqual(steps[1].resolvedWorkflow, undefined);
    });

    test("an edited level does not vouch for id-less nested duplicate bodies", () => {
      const nested = (steps: WorkflowStep[]): SubWorkflowStep => ({
        type: STEP_TYPES.WORKFLOW,
        workflow: { steps },
        _runtime: { stepId: "p3" },
      });
      const previous: SubWorkflowStep = {
        type: STEP_TYPES.WORKFLOW,
        workflow: {
          steps: [
            nested(
              ["a", "b"].map((hash, index) =>
                fileWrapper("same.ctrlyoke.yaml", {
                  name: hash,
                  _runtime: { stepId: `p${index + 1}` },
                  resolvedWorkflow: snapshot({ sourceHash: hash.repeat(64) }),
                })
              )
            ),
          ],
        },
      };
      // The step editor replaces this nested body without session identities.
      const identified: AuthoredInlineWorkflowDefinition = {
        steps: [
          nested([
            fileWrapper("same.ctrlyoke.yaml", { name: "b" }),
            fileWrapper("same.ctrlyoke.yaml", { name: "a" }),
          ]),
        ],
      };
      const result = replaceEditedInlineWrapper(
        previous,
        [],
        identified,
        identified
      );
      assert.ok(
        typeof result.workflow !== "string" && "steps" in result.workflow
      );
      const outer = result.workflow.steps![0] as SubWorkflowStep;
      assert.ok(
        typeof outer.workflow !== "string" && "steps" in outer.workflow
      );
      assert.deepStrictEqual(
        (outer.workflow.steps as SubWorkflowStep[]).map(
          (step) => step.resolvedWorkflow
        ),
        [undefined, undefined],
        "nested identities were minted, never vouched for"
      );
    });

    test("a server edit that kept its step ids carries each same-file duplicate to its own copy", () => {
      const copy = (id: string, hash: string, extra = {}): SubWorkflowStep =>
        fileWrapper("same.ctrlyoke.yaml", {
          _runtime: { stepId: id },
          resolvedWorkflow: snapshot({ sourceHash: hash.repeat(64) }),
          ...extra,
        });
      const previous = {
        type: STEP_TYPES.WORKFLOW,
        workflow: { steps: [copy("p1", "a"), copy("p2", "b")] },
      } as unknown as SubWorkflowStep;
      const hashes = (step: SubWorkflowStep) =>
        (
          (
            step.workflow as AuthoredInlineWorkflowDefinition & {
              steps: SubWorkflowStep[];
            }
          ).steps ?? []
        ).map((item) => item.resolvedWorkflow?.sourceHash?.[0]);
      // Moved, and one copy's authored field edited: the ids say which is which.
      const next = {
        type: STEP_TYPES.WORKFLOW,
        workflow: {
          steps: [copy("p2", "c", { name: "second" }), copy("p1", "d")],
        },
      } as unknown as SubWorkflowStep;
      assert.deepStrictEqual(
        hashes(
          carryEditedWorkflow(previous, next, [], {
            retainedIds: new Set(["p1", "p2"]),
          })
        ),
        ["b", "a"]
      );
      // Without the vouching the same payload is ambiguous and drops both.
      assert.deepStrictEqual(hashes(carryEditedWorkflow(previous, next, [])), [
        undefined,
        undefined,
      ]);
    });

    test("an unchanged sibling body keeps the recorded object, a changed one falls to the duplicate guard", () => {
      const copy = (id: string, hash: string, extra = {}): SubWorkflowStep =>
        fileWrapper("same.ctrlyoke.yaml", {
          _runtime: { stepId: id },
          resolvedWorkflow: snapshot({ sourceHash: hash.repeat(64) }),
          ...extra,
        });
      const sibling = (steps: SubWorkflowStep[]): SubWorkflowStep =>
        ({
          type: STEP_TYPES.WORKFLOW,
          workflow: { steps },
          _runtime: { stepId: "p2" },
        }) as unknown as SubWorkflowStep;
      const previous = {
        steps: [
          { prompt: "one", _runtime: { stepId: "p1" } },
          sibling([copy("p1", "a"), copy("p2", "b")]),
        ],
      } as unknown as AuthoredInlineWorkflowDefinition;
      const wrapper = { type: STEP_TYPES.WORKFLOW, workflow: previous };
      const next = (steps: SubWorkflowStep[]) =>
        ({
          type: STEP_TYPES.WORKFLOW,
          workflow: {
            steps: [
              { prompt: "renamed", _runtime: { stepId: "p1" } },
              sibling(steps),
            ],
          },
        }) as unknown as SubWorkflowStep;
      const innerOf = (step: SubWorkflowStep) =>
        (
          (step.workflow as { steps: SubWorkflowStep[] }).steps[1].workflow as {
            steps: SubWorkflowStep[];
          }
        ).steps;
      // A clone nobody edited: the server's copy is kept, recorded copies included.
      const kept = innerOf(
        carryResolvedWorkflow(
          wrapper as unknown as SubWorkflowStep,
          next(structuredClone([copy("p1", "a"), copy("p2", "b")]))
        )
      );
      assert.deepStrictEqual(
        kept.map((step) => step.resolvedWorkflow?.sourceHash?.[0]),
        ["a", "b"]
      );
      // Each copy is kept only against the identical recorded one, never
      // swapped: a reorder keeps each by its own id, and a forged copy that
      // differs falls to the duplicate guard and gets none.
      const carried = (steps: SubWorkflowStep[]) =>
        innerOf(
          carryResolvedWorkflow(
            wrapper as unknown as SubWorkflowStep,
            next(steps)
          )
        ).map((step) => step.resolvedWorkflow?.sourceHash?.[0]);
      assert.deepStrictEqual(carried([copy("p2", "b"), copy("p1", "a")]), [
        "b",
        "a",
      ]);
      assert.deepStrictEqual(carried([copy("p1", "a"), copy("p2", "f")]), [
        "a",
        undefined,
      ]);
      assert.deepStrictEqual(carried([copy("p1", "b"), copy("p2", "a")]), [
        undefined,
        undefined,
      ]);
    });

    suite(
      "a started file wrapper beside an edited pending sibling (round 29)",
      () => {
        const startedRuntime = {
          stepId: "p1",
          startedAt: 1_000,
          completedAt: 2_000,
          terminalStatus: PROMPT_TERMINAL_STATUS.COMPLETED,
        };
        const started = (
          id: string,
          hash: string,
          runtime: Record<string, unknown> = { ...startedRuntime, stepId: id }
        ): SubWorkflowStep =>
          fileWrapper("same.ctrlyoke.yaml", {
            name: `started ${id}`,
            _runtime: runtime,
            resolvedWorkflow: snapshot({ sourceHash: hash.repeat(64) }),
          });
        const pending = (name: string): SubWorkflowStep =>
          ({
            prompt: name,
            _runtime: { stepId: "p9" },
          }) as unknown as SubWorkflowStep;
        const outer = (steps: SubWorkflowStep[]): SubWorkflowStep => ({
          type: STEP_TYPES.WORKFLOW,
          workflow: { steps },
          _runtime: { stepId: "p3" },
        });
        const stepsOf = (step: SubWorkflowStep): SubWorkflowStep[] => {
          assert.ok(
            typeof step.workflow !== "string" && "steps" in step.workflow
          );
          return step.workflow.steps as SubWorkflowStep[];
        };

        test("a client sending the started wrapper back unchanged keeps the recorded object, even beside a same-file duplicate", () => {
          // Two wrappers of one file make the duplicate guard live: only the
          // unchanged-body rule can keep either recorded copy.
          const previous = outer([
            started("p1", "a"),
            started("p2", "b"),
            pending("pending"),
          ]);
          const sent = structuredClone(previous);
          stepsOf(sent)[2] = pending("renamed by the client");
          const carried = stepsOf(carryResolvedWorkflow(undefined, sent));
          // Without a previous step nothing is recorded to keep.
          assert.deepStrictEqual(
            carried.map((step) => step.resolvedWorkflow),
            [undefined, undefined, undefined]
          );
          const result = stepsOf(carryResolvedWorkflow(previous, sent));
          const recorded = stepsOf(previous);
          assert.strictEqual(result[0], recorded[0], "kept verbatim");
          assert.strictEqual(result[1], recorded[1], "kept verbatim");
          assert.deepStrictEqual(
            result.slice(0, 2).map((step) => step._runtime),
            [
              { ...startedRuntime, stepId: "p1" },
              { ...startedRuntime, stepId: "p2" },
            ]
          );
          assert.deepStrictEqual(
            result.slice(0, 2).map((step) => step.resolvedWorkflow?.sourceHash),
            ["a".repeat(64), "b".repeat(64)]
          );
          assert.strictEqual(
            (result[2] as unknown as { prompt: string }).prompt,
            "renamed by the client"
          );
        });

        test("a client view without the copy gets it back from the recorded wrapper when the file is unique", () => {
          const previous = outer([started("p1", "a"), pending("pending")]);
          const sent = structuredClone(previous);
          const sentSteps = stepsOf(sent);
          delete sentSteps[0].resolvedWorkflow;
          sentSteps[1] = pending("renamed by the client");
          const result = stepsOf(carryResolvedWorkflow(previous, sent));
          assert.deepStrictEqual(
            result[0].resolvedWorkflow,
            stepsOf(previous)[0].resolvedWorkflow
          );
          assert.deepStrictEqual(
            result[0]._runtime,
            { ...startedRuntime, stepId: "p1" },
            "the started runtime is the client's, unchanged"
          );
        });

        test("a started wrapper whose runtime moved under a same-file duplicate loses its copy (accepted: the comparison includes _runtime)", () => {
          const previous = outer([
            started("p1", "a"),
            started("p2", "b"),
            pending("pending"),
          ]);
          const sent = structuredClone(previous);
          const sentSteps = stepsOf(sent);
          sentSteps[0]._runtime = {
            ...startedRuntime,
            stepId: "p1",
            completedAt: 9_999,
          };
          sentSteps[2] = pending("renamed by the client");
          const result = stepsOf(carryResolvedWorkflow(previous, sent));
          assert.strictEqual(
            result[0].resolvedWorkflow,
            undefined,
            "differs from the recorded step, and a duplicate file reference is ambiguous"
          );
          assert.strictEqual(
            result[1],
            stepsOf(previous)[1],
            "the sibling that did not move keeps its copy"
          );
        });

        test("a server-staged edit of the pending sibling keeps the started wrapper's copy and identity", () => {
          const previous = outer([started("p1", "a"), pending("pending")]);
          // The edit commit sends the edited level with its own ids only.
          const identified: AuthoredInlineWorkflowDefinition = {
            steps: [
              fileWrapper("same.ctrlyoke.yaml", {
                name: "started p1",
                _runtime: { stepId: "p1" },
              }),
              pending("renamed by the editor"),
            ],
          };
          const result = stepsOf(
            replaceEditedInlineWrapper(previous, [], identified, identified)
          );
          assert.strictEqual(
            result[0].resolvedWorkflow?.sourceHash,
            "a".repeat(64),
            "the recorded copy survives the sibling's edit"
          );
          assert.strictEqual(result[0]._runtime?.stepId, "p1");
          assert.strictEqual(
            (result[1] as unknown as { prompt: string }).prompt,
            "renamed by the editor"
          );
        });
      }
    );

    test("a server edit inside one of two same-file wrappers survives the in-memory carry", () => {
      // commitInlineWrapper builds the edit with carryEditedWorkflow; a live
      // queue (PromptQueue.replaceStepInOperation) then carries it again with
      // no edited path. The duplicate guard must not discard the server copy.
      const previous = {
        type: STEP_TYPES.WORKFLOW,
        workflow: {
          steps: [
            fileWrapper("same.ctrlyoke.yaml", {
              _runtime: { stepId: "p1" },
              resolvedWorkflow: snapshot({ sourceHash: "a".repeat(64) }),
            }),
            fileWrapper("same.ctrlyoke.yaml", {
              _runtime: { stepId: "p2" },
              resolvedWorkflow: snapshot({ sourceHash: "b".repeat(64) }),
            }),
          ],
        },
      } as unknown as SubWorkflowStep;
      const replacement = structuredClone(previous);
      const body = replacement.workflow as AuthoredInlineWorkflowDefinition;
      assert.ok("steps" in body);
      const target = body.steps![0] as SubWorkflowStep;
      target.resolvedWorkflow!.definition.steps![0] = {
        prompt: "server edit",
        _runtime: { stepId: "p1" },
      };
      const edited = carryEditedWorkflow(previous, replacement, ["p1"]);
      const persisted = carryResolvedWorkflow(previous, edited);
      const persistedBody =
        persisted.workflow as AuthoredInlineWorkflowDefinition;
      assert.ok("steps" in persistedBody);
      const steps = persistedBody.steps as SubWorkflowStep[];
      assert.deepStrictEqual(steps[0].resolvedWorkflow?.definition.steps?.[0], {
        prompt: "server edit",
        _runtime: { stepId: "p1" },
      });
      assert.strictEqual(steps[0].resolvedWorkflow?.sourceHash, "a".repeat(64));
      assert.strictEqual(steps[1].resolvedWorkflow?.sourceHash, "b".repeat(64));
    });

    test("carryResolvedWorkflows matches file wrappers inside a body by stable id", () => {
      const oldBody = {
        steps: [
          { prompt: "a", _runtime: { stepId: "p1" } },
          fileWrapper("child.ctrlyoke.yaml", { _runtime: { stepId: "p2" } }),
          {
            parallel: [
              fileWrapper("m.ctrlyoke.yaml", { _runtime: { stepId: "p3.1" } }),
            ],
          },
        ],
        finalStep: fileWrapper("f.ctrlyoke.yaml", { _runtime: {} }),
      };
      // The client sends the body back reordered, one snapshot forged, one
      // path changed and the final step's file kept.
      const newBody: AuthoredInlineWorkflowDefinition = {
        steps: [
          {
            type: "workflow",
            workflow: "child.ctrlyoke.yaml",
            resolvedWorkflow: {
              definition: { steps: [] },
              sourcePath: "/forged",
              sourceHash: "forged",
              loadedAt: 1,
            },
            _runtime: { stepId: "p2" },
          },
          { prompt: "a", _runtime: { stepId: "p1" } },
          {
            parallel: [
              {
                type: "workflow",
                workflow: "changed.ctrlyoke.yaml",
                _runtime: { stepId: "p3.1" },
              },
            ],
          },
        ],
        finalStep: { type: "workflow", workflow: "f.ctrlyoke.yaml" },
      };
      const carried = carryBody(oldBody, newBody) as any;
      assert.strictEqual(
        carried.steps[0].resolvedWorkflow.sourcePath,
        SNAPSHOT_PATH
      );
      assert.ok(!("resolvedWorkflow" in carried.steps[2].parallel[0]));
      // The final step is one slot, so it matches its predecessor without an id.
      assert.strictEqual(
        carried.finalStep.resolvedWorkflow.sourcePath,
        SNAPSHOT_PATH
      );
      assert.strictEqual(carryBody(oldBody, newBody) !== newBody, true);
    });

    test("is a no-op for steps that have nothing to carry", () => {
      const step = { prompt: "x" } as WorkflowStep;
      assert.strictEqual(carryResolvedWorkflow(undefined, step), step);
      const body = { steps: [step] };
      assert.strictEqual(carryBody(body, body), body);
    });
  });

  suite("snapshotDefinitionOf", () => {
    let dir: string;
    const parser = new PromptFileParser();
    setup(() => {
      dir = makeTempDir("ctrlyoke-snapshot-def-");
    });
    teardown(() => removeTempDir(dir));

    async function parse(name: string, text: string) {
      const file = path.join(dir, name);
      await fs.writeFile(file, text, "utf8");
      const parsed = await parser.parsePromptFile(file);
      assert.ok(parsed, `${name} parses`);
      return parsed;
    }

    test("a .prompt.md file becomes the queue form with one step", async () => {
      const parsed = await parse("one.prompt.md", "Do the thing\n");
      const definition = snapshotDefinitionOf(parsed) as any;
      assert.strictEqual(definition.steps.length, 1);
      assert.strictEqual(definition.steps[0].prompt, "Do the thing\n".trim());
      assert.strictEqual(definition.steps[0]._runtime.stepId, "p1");
      assert.ok(!("schemaVersion" in definition));
      assert.ok(!("prompt" in definition));
    });

    test("a YAML file with a parallel group keeps its parallel item and inline-<k> ids", async () => {
      const parsed = await parse(
        "grouped.ctrlyoke.yaml",
        [
          "name: grouped",
          "trustedExternalRoots: []",
          "steps:",
          "  - prompt: first",
          "  - parallel:",
          "      - prompt: left",
          "      - prompt: right",
          "    failFast: false",
          "  - prompt: last",
          "finalStep:",
          "  prompt: wrap up",
          "",
        ].join("\n")
      );
      const definition = snapshotDefinitionOf(parsed) as any;
      assert.strictEqual(definition.name, "grouped");
      assert.deepStrictEqual(definition.trustedExternalRoots, []);
      assert.ok(!("parallelGroups" in definition));
      assert.ok(!("schemaVersion" in definition));
      assert.strictEqual(definition.steps[1].parallel.length, 2);
      assert.strictEqual(definition.steps[1].failFast, false);
      assert.strictEqual(definition.steps[1]._runtime.groupId, "inline-1");
      assert.deepStrictEqual(
        [
          definition.steps[0],
          ...definition.steps[1].parallel,
          definition.steps[2],
        ].map((step) => step._runtime.stepId),
        ["p1", "p2.1", "p2.2", "p3"]
      );
      assert.strictEqual(definition.finalStep.prompt, "wrap up");
      // The stored form is itself valid run content.
      assert.deepStrictEqual(
        inlineWorkflowIssues(
          fileWrapper("grouped.ctrlyoke.yaml", {
            resolvedWorkflow: {
              definition,
              sourcePath: path.join(dir, "grouped.ctrlyoke.yaml"),
              sourceHash: "c".repeat(64),
              loadedAt: 1,
            },
          }),
          "Step 1",
          { runFile: true }
        ),
        []
      );
    });

    test("a single-step file becomes a one-step queue", async () => {
      const parsed = await parse(
        "single.ctrlyoke.yaml",
        "prompt: only step\nmodel: some-model\n"
      );
      const definition = snapshotDefinitionOf(parsed) as any;
      assert.strictEqual(definition.steps.length, 1);
      assert.strictEqual(definition.steps[0].prompt, "only step");
      assert.ok(!("prompt" in definition));
    });
  });

  test("final-step edits carry only the recorded snapshot for an unchanged file", () => {
    const source = { finalStep: fileWrapper() } as WorkingFile;
    const unchanged = transformFinalStep(source, fileWrapper()).workingFile
      .finalStep as SubWorkflowStep;
    assert.deepStrictEqual(
      unchanged.resolvedWorkflow,
      source.finalStep && (source.finalStep as SubWorkflowStep).resolvedWorkflow
    );
    const changed = transformFinalStep(
      source,
      fileWrapper("other.ctrlyoke.yaml")
    ).workingFile.finalStep as SubWorkflowStep;
    assert.strictEqual(changed.resolvedWorkflow, undefined);
    const fresh = transformFinalStep({} as WorkingFile, fileWrapper())
      .workingFile.finalStep as SubWorkflowStep;
    assert.strictEqual(fresh.resolvedWorkflow, undefined);
  });

  test("carry removes snapshots from non-workflow steps", () => {
    const changed = carryResolvedWorkflow(fileWrapper(), {
      prompt: "new",
      resolvedWorkflow: snapshot(),
    } as WorkflowStep);
    assert.ok(!("resolvedWorkflow" in changed));
  });

  suite("carry is wired into every client-facing write", () => {
    const recorded = fileWrapper();

    function runFile(): WorkingFile {
      return {
        startedAt: 1,
        definitionRevision: 1,
        steps: [
          { ...recorded, _runtime: { stepId: "s1" } },
          { prompt: "later", _runtime: { stepId: "s2" } },
        ],
        _runtime: { currentIndex: 0, executionState: "idle" },
      } as unknown as WorkingFile;
    }

    const wrapperAt = (file: WorkingFile, index = 0): SubWorkflowStep =>
      file.steps![index] as SubWorkflowStep;
    const edit = (change: Parameters<typeof transformEdit>[2]) =>
      transformEdit(runFile(), 0, change, { workspaceRoot: "/work" })
        .workingFile;

    test("RunContinuationService.transformEdit keeps it across a rename and drops it on a path change", () => {
      const renamed = edit({ updates: { name: "renamed" } });
      assert.deepStrictEqual(
        wrapperAt(renamed).resolvedWorkflow,
        recorded.resolvedWorkflow
      );
      const moved = edit({ updates: { workflow: "other.ctrlyoke.yaml" } });
      assert.ok(!("resolvedWorkflow" in wrapperAt(moved)));
    });

    test("transformEdit ignores a client-supplied snapshot", () => {
      const forged = snapshot({ sourcePath: "/etc/forged" });
      const kept = edit({
        updates: { name: "x", resolvedWorkflow: forged } as never,
      });
      assert.strictEqual(
        wrapperAt(kept).resolvedWorkflow?.sourcePath,
        SNAPSHOT_PATH
      );
      const replaced = edit({
        replace: {
          type: STEP_TYPES.WORKFLOW,
          workflow: "elsewhere.ctrlyoke.yaml",
          resolvedWorkflow: forged,
        } as unknown as WorkflowStep,
      });
      assert.ok(!("resolvedWorkflow" in wrapperAt(replaced)));
    });

    test("transformUndoRedo restores a step without losing the recorded snapshot", () => {
      const source = runFile();
      // An undo payload is a stripped step: it has the id and no snapshot.
      const restored = transformUndoRedo(source, [
        {
          type: STEP_TYPES.WORKFLOW,
          workflow: "child.ctrlyoke.yaml",
          _runtime: { stepId: "s1" },
        } as WorkflowStep,
        { prompt: "later", _runtime: { stepId: "s2" } } as WorkflowStep,
      ]).workingFile;
      assert.deepStrictEqual(
        wrapperAt(restored).resolvedWorkflow,
        recorded.resolvedWorkflow
      );
      const forged = transformUndoRedo(source, [
        {
          type: STEP_TYPES.WORKFLOW,
          workflow: "child.ctrlyoke.yaml",
          resolvedWorkflow: snapshot({ sourcePath: "/etc/forged" }),
          _runtime: { stepId: "s1" },
        } as unknown as WorkflowStep,
        { prompt: "later", _runtime: { stepId: "s2" } } as WorkflowStep,
      ]).workingFile;
      assert.strictEqual(
        wrapperAt(forged).resolvedWorkflow?.sourcePath,
        SNAPSHOT_PATH
      );
    });

    test("PromptQueue updatePrompt and replaceStep keep, drop and refuse a supplied snapshot", async () => {
      const queue = new PromptQueue();
      queue.loadPrompts({ steps: runFile().steps } as PromptFile);
      const snapshotOf = () =>
        (queue.getState().steps[0] as SubWorkflowStep).resolvedWorkflow;

      await updateQueueStep(queue, 0, {
        name: "renamed",
        onFail: "continue",
      } as never);
      assert.deepStrictEqual(snapshotOf(), recorded.resolvedWorkflow);

      await updateQueueStep(queue, 0, {
        resolvedWorkflow: snapshot({ sourcePath: "/etc/forged" }),
      } as never);
      assert.strictEqual(snapshotOf()?.sourcePath, SNAPSHOT_PATH);

      await queue.replaceStep(0, {
        type: STEP_TYPES.WORKFLOW,
        workflow: "child.ctrlyoke.yaml",
        resolvedWorkflow: snapshot({ sourcePath: "/etc/forged" }),
      } as unknown as WorkflowStep);
      assert.strictEqual(snapshotOf()?.sourcePath, SNAPSHOT_PATH);

      await updateQueueStep(queue, 0, {
        workflow: "other.ctrlyoke.yaml",
      } as never);
      assert.strictEqual(snapshotOf(), undefined);
    });
  });
});

function carryBody(
  previous: AuthoredInlineWorkflowDefinition | undefined,
  next: AuthoredInlineWorkflowDefinition
): AuthoredInlineWorkflowDefinition {
  return carryResolvedWorkflow(
    { type: "workflow", workflow: previous ?? { steps: [] } },
    { type: "workflow", workflow: next }
  ).workflow;
}
