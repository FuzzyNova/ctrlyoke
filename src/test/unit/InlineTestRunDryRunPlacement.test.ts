import { suite, test, setup, teardown } from "mocha";
import * as assert from "assert";
import * as fs from "fs/promises";
import { execFileSync } from "child_process";
import { WorkflowOrchestrator } from "../../core/WorkflowOrchestrator";
import type {
  WorkflowKey,
  WorkflowStep,
  WorkflowViewAddress,
} from "../../types/CtrlYokeTypes";
import {
  TEST_RUN_PLACEMENT_KINDS,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "../../types/DashboardConstants";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";
import {
  bindDraftInstance,
  createDraftParent,
  createInlineTestOrchestrator,
  readWorkingFile,
  viewClientsAs,
} from "../helpers/inlineProjectionHarness";

const CLIENT = "browser:dry-run-placement";

function git(workspace: string, ...args: string[]): string {
  return execFileSync("git", ["-C", workspace, ...args], {
    encoding: "utf8",
  }).trim();
}

function wrapper(definition: Record<string, unknown>): WorkflowStep {
  return {
    type: "workflow",
    workflow: { steps: [{ prompt: "inner" }], ...definition },
  } as WorkflowStep;
}

suite(
  "Dry Run of an inline workflow reports its Test run placement (I11)",
  () => {
    let workspace: string;
    let orchestrator: WorkflowOrchestrator;

    setup(async () => {
      workspace = await makeTempDir("ctrlyoke-inline-dry-run-placement-");
      execFileSync("git", ["init", workspace], { stdio: "ignore" });
      git(workspace, "config", "user.name", "Tests");
      git(workspace, "config", "user.email", "t@e.com");
      git(workspace, "config", "commit.gpgsign", "false");
      git(workspace, "commit", "--allow-empty", "-q", "-m", "init");
      orchestrator = createInlineTestOrchestrator(
        workspace,
        "dry-run-placement"
      );
    });

    teardown(async () => {
      await removeTempDir(workspace);
    });

    /** Opens the wrapper at index 1 of a draft parent and previews it. */
    async function previewOfWrapper(
      definition: Record<string, unknown>,
      parentExtra: Record<string, unknown> = {}
    ) {
      const created = await createDraftParent(workspace, [
        { prompt: "first" } as WorkflowStep,
        wrapper(definition),
      ]);
      if (Object.keys(parentExtra).length > 0) {
        const draft = await readWorkingFile(created.workingFilePath);
        await fs.writeFile(
          created.workingFilePath,
          JSON.stringify({ ...draft, ...parentExtra })
        );
      }
      const draft = await readWorkingFile(created.workingFilePath);
      const stepId = draft.steps![1]._runtime!.stepId!;
      const base: WorkflowViewAddress = {
        workflowKey: created.workflowKey as WorkflowKey,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
      };
      await bindDraftInstance(orchestrator, created.workingFilePath);
      viewClientsAs(orchestrator, [[CLIENT, base]]);
      await orchestrator.openInlineProjection(CLIENT, base, stepId);
      return orchestrator.buildExecutionPreviewForClient(CLIENT, {
        kind: "workflow",
      });
    }

    /** Everything a Test run would create, as git and the workspace see it. */
    async function footprint(): Promise<string[]> {
      return [
        git(workspace, "worktree", "list", "--porcelain"),
        git(workspace, "branch", "--list"),
        (await fs.readdir(workspace)).sort().join(","),
      ];
    }

    test("a managed worktree is planned from its base and setup, and nothing is created", async () => {
      const before = await footprint();
      const { preview } = await previewOfWrapper({
        worktree: {
          mode: "managed",
          base: "HEAD",
          setup: "npm ci",
          merge: true,
        },
      });
      const placement = preview.testRunPlacement;
      assert.ok(
        placement && placement.kind === TEST_RUN_PLACEMENT_KINDS.ISOLATED,
        JSON.stringify(placement)
      );
      assert.strictEqual(placement.worktree.mode, "managed");
      assert.strictEqual(placement.worktree.base, "HEAD");
      assert.strictEqual(placement.worktree.setupCommand, "npm ci");
      assert.strictEqual(placement.worktree.eligible, true);
      assert.strictEqual(placement.worktree.plannedDirectory, undefined);
      assert.deepStrictEqual(await footprint(), before);
    });

    test("an inheriting child plans a worktree from the parent's configured base", async () => {
      const { preview } = await previewOfWrapper(
        {},
        { worktree: { mode: "managed", base: "HEAD", setup: "make deps" } }
      );
      const placement = preview.testRunPlacement;
      assert.ok(
        placement && placement.kind === TEST_RUN_PLACEMENT_KINDS.ISOLATED,
        JSON.stringify(placement)
      );
      assert.strictEqual(placement.worktree.base, "HEAD");
      assert.strictEqual(placement.worktree.setupCommand, "make deps");
    });

    test("worktree: false is the workspace checkout, with the reason", async () => {
      const before = await footprint();
      const { preview } = await previewOfWrapper({ worktree: false });
      assert.deepStrictEqual(preview.testRunPlacement, {
        kind: TEST_RUN_PLACEMENT_KINDS.WORKSPACE,
        why: "its worktree is false",
      });
      assert.deepStrictEqual(await footprint(), before);
    });

    test("a base that does not resolve is named, with the git detail", async () => {
      const before = await footprint();
      const { preview } = await previewOfWrapper({
        worktree: { mode: "managed", base: "no-such-branch" },
      });
      const placement = preview.testRunPlacement;
      assert.ok(
        placement && placement.kind === TEST_RUN_PLACEMENT_KINDS.UNRESOLVABLE,
        JSON.stringify(placement)
      );
      assert.strictEqual(placement.base, "no-such-branch");
      assert.ok(placement.detail.length > 0);
      assert.deepStrictEqual(await footprint(), before);
    });

    test("a preview outside a projection carries no Test run placement", async () => {
      const created = await createDraftParent(workspace, [
        { prompt: "first" } as WorkflowStep,
        wrapper({ worktree: { mode: "managed" } }),
      ]);
      await bindDraftInstance(orchestrator, created.workingFilePath);
      viewClientsAs(orchestrator, [
        [
          CLIENT,
          {
            workflowKey: created.workflowKey,
            kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
          },
        ],
      ]);
      const { preview } = await orchestrator.buildExecutionPreviewForClient(
        CLIENT,
        { kind: "workflow" }
      );
      assert.strictEqual(preview.testRunPlacement, undefined);
    });
  }
);
