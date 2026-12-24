import * as assert from "assert";
import * as fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import * as path from "path";
import { setup, suite, teardown, test } from "mocha";
import { WorkflowOrchestrator } from "../../core/WorkflowOrchestrator";
import { TemplateManager } from "../../core/TemplateManager";
import { exportRunBundle } from "../../core/orchestration/RunBundleExporter";
import { RunBundleImporter } from "../../core/orchestration/RunBundleImporter";
import { WorkflowVariantService } from "../../core/orchestration/WorkflowVariantService";
import { HarnessAdapterUtils } from "../../core/harness/shared/HarnessAdapterUtils";
import {
  ExternalRootsTrustStore,
  externalRootsTrustStore,
} from "../../config/ExternalRootsTrustStore";
import { addWorkflowAgentRoot } from "../../ui/AgentFolderGrants";
import { DashboardSettingsSync } from "../../ui/DashboardSettingsSync";
import { createPanelWorkflowFolders } from "../../ui/PanelWorkflowFolders";
import { WorkflowLibraryHandlers } from "../../ui/WorkflowLibraryHandlers";
import { NodeFileWatcherFactory } from "../../platform/NodeFileWatcher";
import {
  MESSAGE_TYPES,
  PROMPT_PROPERTIES,
  RUNNER_IDS,
  TRUST_DECISIONS,
  WORKFLOW_FILE_FORMATS,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "../../types/DashboardConstants";
import type { RunRef } from "../../types/CtrlYokeTypes";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { resolveWorkflowTrustSourcePath } from "../../utils/WorkflowTrustIdentity";
import { createExecutionHarness } from "./helpers/executionHarness";
import {
  isolateExternalRoots,
  type IsolatedExternalRoots,
} from "../helpers/isolatedExternalRoots";
import { MockPlatform } from "../helpers/mockHarness";

const PANEL = "panel";

suite("Folders of a workflow that was never saved", () => {
  let roots: IsolatedExternalRoots;
  let orchestrator: WorkflowOrchestrator;
  let sync: DashboardSettingsSync;
  let outside: string;
  /** What the folder picker returns. */
  let picked: string;
  let messages: Array<{ type: string; severity?: string; message?: string }>;

  const post = (message: unknown) => {
    messages.push(message as (typeof messages)[number]);
  };

  setup(async () => {
    roots = await isolateExternalRoots();
    outside = path.join(roots.home, "outside");
    picked = outside;
    messages = [];
    await roots.writeUserSettings({
      defaults: { trustedExternalRoots: null },
    });
    orchestrator = new WorkflowOrchestrator({
      platform: new MockPlatform(roots.workspace),
      dashboardHostActions: {
        openWorkspaceTarget: async () => ({ status: "unsupported" }),
      },
      workspaceFolderPathResolver: () => roots.workspace,
      userFeedbackSink: { notify: () => {} },
      runnerHostIdentity: {
        runner: RUNNER_IDS.VSCODE,
        hostInstanceId: randomUUID(),
        pid: process.pid,
      },
      fileWatcherFactory: new NodeFileWatcherFactory(),
      disposableRegistry: { add: () => undefined },
      workspaceState: {
        get: () => undefined,
        update: async () => {},
      },
    });
    sync = new DashboardSettingsSync(
      () => {},
      () => orchestrator,
      undefined,
      undefined,
      undefined,
      {
        getWorkspaceRoot: () => roots.workspace,
        getNamedRoots: () => [],
        selectWorkspacePath: async () => picked,
      }
    );
  });

  teardown(async () => {
    orchestrator.dispose();
    await roots.restore();
  });

  const folder = (name: string) => path.join(roots.home, name);

  const write = (
    properties: Record<string, unknown>,
    restoreUndoSnapshot = false
  ) =>
    sync.handleUpdateWorkflowProperties(
      undefined,
      properties,
      post,
      PANEL,
      undefined,
      restoreUndoSnapshot
    );

  const identityOf = (sourcePath: string) =>
    ExternalRootsTrustStore.canonicalizeWorkflowIdentity(
      roots.workspace,
      sourcePath
    );

  const workingFilePath = () =>
    orchestrator.getQueueState(PANEL)!.workingFilePath!;

  const workflowKey = () =>
    WorkflowPaths.parseWorkingFileAddressFromPath(workingFilePath())!
      .workflowKey;

  const lineageIdentity = () =>
    identityOf(WorkflowPaths.lineageDir(roots.workspace, workflowKey()));

  /** What a harness gets for a run of the workflow loaded from `filePath`. */
  const harnessRoots = (filePath: string, declared: string[]) =>
    HarnessAdapterUtils.getDeclaredAgentExternalRoots(roots.workspace, {
      filePath,
      stateRoot: roots.workspace,
      workflowFile: { trustedExternalRoots: declared },
    });

  const pendingRoots = () =>
    orchestrator.approvePendingWorkflowExternalRootsForClient(
      PANEL,
      () => {},
      {
        // Nobody to ask, so nothing is recorded.
        canPrompt: () => false,
        requestChoice: async () => undefined,
        requestMultiSelect: async () => undefined,
      } as any,
      false
    );

  /** A new workflow that lists folders it has no approval for, as a template's does. */
  async function createFromTemplate(declared: string[]): Promise<void> {
    await orchestrator.createWorkflowFromTemplateForClient(
      { steps: [{ prompt: "noop" }], trustedExternalRoots: declared },
      "From a template",
      () => {},
      PANEL
    );
  }

  const ways: Array<[string, () => Promise<unknown>]> = [
    ["typing it", () => write({ trustedExternalRoots: [outside] })],
    [
      "Browse",
      () =>
        sync.handleBrowseAndAddExternalRoot(
          "workspace",
          post,
          PANEL,
          PROMPT_PROPERTIES.TRUSTED_EXTERNAL_ROOTS
        ),
    ],
    [
      "Give this workflow the folder",
      async () => {
        const panel = createPanelWorkflowFolders(orchestrator, {
          refreshAfterDefinitionWrite: async () => {},
        });
        assert.strictEqual(panel.canGrantToWorkflow(), true);
        await addWorkflowAgentRoot(outside, {
          workspaceRoot: roots.workspace,
          getWorkflowSourcePath: () => panel.getGrantSourcePath(),
          declaredRoots: panel.getDeclaredRoots(),
          writeRoots: (list) => panel.setDeclaredRoots(list),
        });
      },
    ],
  ];

  for (const [way, add] of ways) {
    test(`a folder added to a new workflow by ${way} is approved for its draft and runs`, async () => {
      await add();

      assert.deepStrictEqual(await pendingRoots(), []);
      assert.deepStrictEqual(
        orchestrator.getAgentExternalRootsForClient(PANEL),
        [outside]
      );
      const key = workflowKey();
      for (const filePath of [
        WorkflowPaths.draftFilePath(roots.workspace, key),
        WorkflowPaths.runFilePath(
          roots.workspace,
          key,
          WorkflowPaths.formatRunRef(Date.UTC(2026, 11, 23, 10))
        ),
        WorkflowPaths.runFilePath(
          roots.workspace,
          key,
          WorkflowPaths.formatRunRef(Date.UTC(2026, 11, 23, 11))
        ),
      ]) {
        assert.deepStrictEqual(harnessRoots(filePath, [outside]), [outside]);
      }
    });
  }

  test("a working copy run by its path keeps the lineage's decisions", async () => {
    await write({ trustedExternalRoots: [outside] });
    // What a run hands the harness when `ctrlyoke run` is given the draft.
    const rootsOf = (workflowTrustSourcePath?: string) =>
      HarnessAdapterUtils.getDeclaredAgentExternalRoots(roots.workspace, {
        filePath: workingFilePath(),
        sourceDefinitionPath: workingFilePath(),
        workflowTrustSourcePath,
        stateRoot: roots.workspace,
        workflowFile: { trustedExternalRoots: [outside] },
      });
    const identityPath = resolveWorkflowTrustSourcePath({
      sourceDefinitionPath: workingFilePath(),
    })!;
    assert.strictEqual(identityOf(identityPath), lineageIdentity());
    assert.deepStrictEqual(rootsOf(), [outside]);

    await externalRootsTrustStore.setDecisions(
      identityOf(identityPath),
      [outside],
      TRUST_DECISIONS.DENY
    );
    assert.deepStrictEqual(rootsOf(), []);
    assert.deepStrictEqual(rootsOf(identityPath), []);
  });

  test("another lineage and a duplicated workflow start without the approval", async () => {
    await write({ trustedExternalRoots: [outside] });

    const copy = await new WorkflowVariantService(
      roots.workspace
    ).createWorkflowVariant({
      source: {
        workflowKey: workflowKey(),
        kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
      },
      workflowName: "Copy",
    });

    assert.notStrictEqual(copy.workflowKey, workflowKey());
    const copyFile = WorkflowPaths.draftFilePath(
      roots.workspace,
      copy.workflowKey
    );
    assert.deepStrictEqual(
      JSON.parse(await fs.readFile(copyFile, "utf-8")).trustedExternalRoots,
      [outside]
    );
    assert.deepStrictEqual(harnessRoots(copyFile, [outside]), []);
  });

  test("an instance keeps one identity across its runs, and an import starts without approvals", async () => {
    const harness = createExecutionHarness(roots.workspace);
    try {
      const { instance } = harness;
      await instance.loadFromTemplate(
        { steps: [{ prompt: "noop" }], trustedExternalRoots: [outside] },
        "From a template"
      );
      const sourcePath = instance.getWorkflowTrustSourcePath()!;
      const key = instance.getQueueState().workflowKey!;
      assert.strictEqual(
        sourcePath,
        WorkflowPaths.lineageDir(roots.workspace, key)
      );
      await externalRootsTrustStore.setDecisions(
        identityOf(sourcePath),
        [outside],
        TRUST_DECISIONS.ALLOW
      );

      const runRefs: RunRef[] = [];
      for (let run = 0; run < 2; run++) {
        await instance.executeLoadedPromptFile();
        runRefs.push(instance.getQueueState().runRef!);
        assert.strictEqual(instance.getWorkflowTrustSourcePath(), sourcePath);
      }
      assert.notStrictEqual(runRefs[0], runRefs[1]);

      await instance.outputHistoryManager.flushPendingIndexRefresh();
      const bundleDir = folder("bundle");
      await exportRunBundle({
        stateRoot: roots.workspace,
        workspaceRoot: roots.workspace,
        workflowKey: key,
        runRef: runRefs[1],
        bundleDir,
        exportedByVersion: "0.0.0",
      });
      const imported = await new RunBundleImporter().importRun({
        workspaceRoot: roots.workspace,
        bundleDir,
      });
      assert.ok(imported.status === "imported");
      const importedFile = WorkflowPaths.runFilePath(
        roots.workspace,
        imported.workflowKey,
        imported.runRef!
      );
      assert.deepStrictEqual(harnessRoots(importedFile, [outside]), []);
    } finally {
      await harness.dispose();
    }
  });

  test("saving as a file carries over only approvals, and replaces no decision", async () => {
    const [approved, denied, undecided, deniedForFile] = [
      "approved",
      "denied",
      "undecided",
      "denied-for-file",
    ].map(folder);
    const list = [approved, denied, undecided, deniedForFile];
    await createFromTemplate(list);
    await externalRootsTrustStore.setDecisions(
      lineageIdentity(),
      [approved, deniedForFile],
      TRUST_DECISIONS.ALLOW
    );
    await externalRootsTrustStore.setDecisions(
      lineageIdentity(),
      [denied],
      TRUST_DECISIONS.DENY
    );
    const saved = path.join(roots.workspace, "saved.ctrlyoke.yaml");
    await externalRootsTrustStore.setDecisions(
      identityOf(saved),
      [deniedForFile],
      TRUST_DECISIONS.DENY
    );
    const handlers = new WorkflowLibraryHandlers(
      post,
      {} as TemplateManager,
      () => orchestrator,
      () => undefined,
      { get: () => undefined, update: async () => {} },
      {
        actions: {
          openWorkspaceTarget: async () => ({ status: "unsupported" }),
        },
        getWorkspaceRoot: () => roots.workspace,
        getNamedRoots: () => [],
        getTrustedRoots: () => [roots.workspace],
      }
    );

    await handlers.handleSaveWorkflow(
      "save",
      { workflowKey: workflowKey(), kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT },
      saved,
      WORKFLOW_FILE_FORMATS.YAML,
      post,
      PANEL
    );

    assert.ok(
      messages.some((message) => message.type === MESSAGE_TYPES.WORKFLOW_SAVED),
      JSON.stringify(messages)
    );
    assert.deepStrictEqual(
      list.map((root) =>
        externalRootsTrustStore.getDecision(identityOf(saved), root)
      ),
      [TRUST_DECISIONS.ALLOW, undefined, undefined, TRUST_DECISIONS.DENY]
    );
  });

  test("a workflow with an authored file keeps its identity", async () => {
    const file = path.join(roots.workspace, "authored.ctrlyoke.json");
    await fs.writeFile(file, JSON.stringify({ steps: [{ prompt: "noop" }] }));
    await orchestrator.loadPromptFileForClient(file, () => {}, PANEL);

    await write({ trustedExternalRoots: [outside] });

    // The key approvals are already stored under on users' machines.
    const key = `workflow:${ExternalRootsTrustStore.canonicalizeRoot(
      roots.workspace
    )}::${ExternalRootsTrustStore.canonicalizeRoot(file)}`;
    assert.strictEqual(
      externalRootsTrustStore.getDecision(key, outside),
      TRUST_DECISIONS.ALLOW
    );
    assert.deepStrictEqual(await pendingRoots(), []);
  });

  test("creating a workflow and undo and redo approve nothing", async () => {
    await createFromTemplate([outside]);
    assert.deepStrictEqual(await pendingRoots(), [outside]);

    await write({ trustedExternalRoots: [] }, true);
    await write({ trustedExternalRoots: [outside] }, true);

    assert.deepStrictEqual(await pendingRoots(), [outside]);
  });

  test("undo and redo approve nothing in a workflow without a file yet", async () => {
    await write({ trustedExternalRoots: [outside] }, true);

    assert.deepStrictEqual(await pendingRoots(), [outside]);
  });

  const defaultRoots = () =>
    JSON.parse(require("fs").readFileSync(roots.userSettingsPath, "utf-8"))
      .defaults.trustedExternalRoots;

  const setAsDefault = (value: unknown) =>
    sync.handleSetAsDefault(
      PROMPT_PROPERTIES.TRUSTED_EXTERNAL_ROOTS,
      value,
      undefined,
      post,
      PANEL
    );

  const warnings = () =>
    messages.filter((message) => message.type === MESSAGE_TYPES.USER_FEEDBACK);

  test("Set as default writes only the folders the workflow's agents get", async () => {
    const given = folder("given");
    const approved = folder("approved");
    const denied = folder("denied");
    const undecided = folder("undecided\u202e");
    await roots.writeUserSettings({
      defaults: { trustedExternalRoots: [given] },
    });
    await createFromTemplate([given, approved, denied, undecided]);
    await externalRootsTrustStore.setDecisions(
      lineageIdentity(),
      [approved],
      TRUST_DECISIONS.ALLOW
    );
    await externalRootsTrustStore.setDecisions(
      lineageIdentity(),
      [denied],
      TRUST_DECISIONS.DENY
    );

    // The list in the message is not the one that counts.
    await setAsDefault([denied, undecided, folder("never-listed")]);

    assert.deepStrictEqual(defaultRoots(), [given, approved]);
    assert.strictEqual(warnings().length, 1);
    const [{ severity, message }] = warnings();
    assert.strictEqual(severity, "warning");
    assert.ok(
      message!.includes(`${denied}, ${folder("undecided\\u202e")}.`),
      message
    );
    assert.ok(!message!.includes(approved), message);
  });

  test("Set as default with only undecided folders writes nothing", async () => {
    await createFromTemplate([outside]);

    await setAsDefault([outside]);

    assert.strictEqual(defaultRoots(), null);
    assert.ok(warnings()[0]?.message?.includes(outside));
  });

  test("Set as default still writes None", async () => {
    await roots.writeUserSettings({
      defaults: { trustedExternalRoots: [outside] },
    });
    await createFromTemplate([outside]);

    await setAsDefault(null);

    assert.strictEqual(defaultRoots(), null);
    assert.deepStrictEqual(warnings(), []);
  });
});
