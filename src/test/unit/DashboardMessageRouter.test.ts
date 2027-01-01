/**
 * DashboardMessageRouter — client-supplied workflow file paths.
 *
 * Dashboard clients name workflow files by path in two messages: LOAD_WORKFLOW
 * ("Load from File") and APPEND_FILE ("Append Steps from File"). Neither path is
 * guaranteed absolute — `WorkflowFilePickerModal`'s manual field is documented
 * as workspace-relative — and nothing downstream resolves one: the parser does a
 * bare `fs.readFile`, so a relative path silently resolves against the extension
 * host's cwd. Both handlers must resolve at the transport edge, identically.
 */
import * as assert from "assert";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import * as vscode from "vscode";
import { DashboardMessageRouter } from "../../ui/DashboardMessageRouter";
import type { WorkflowOrchestrator } from "../../core/WorkflowOrchestrator";
import {
  INLINE_FRAME_MODES,
  LICENSE_ACTIONS,
  MESSAGE_TYPES,
  PROMPT_PROPERTIES,
  COMPLETION_TRIGGERS,
  SETTING_SCOPES,
  FINAL_STEP_PHASES,
  HARNESS_IDS,
  END_CONDITION_SCRIPT_TYPES,
  USER_FEEDBACK_SEVERITY,
  SEARCH_HISTORY_ERROR_CODES,
  VSCODE_COMMANDS,
  WORKFLOW_VIEW_ADDRESS_KIND,
  isClientMessageType,
  DASHBOARD_HOST_ACTIONS,
  DASHBOARD_ACTION_RESULT_STATUSES,
  PATH_SELECTION_KINDS,
  PATH_SELECTION_TITLES,
  WORKSPACE_FOLDER_PICKERS,
  LOG_LEVELS,
  EXECUTION_STATES,
  WORKTREE_MERGE_OUTCOMES,
  APPEND_MODES,
  INLINE_COPY_PROVENANCE_ACTIONS,
  INLINE_COPY_REQUEST_SOURCE_KINDS,
  STEPS_PARALLEL_APPEND_REFUSAL,
  PANEL_CLIENT_ID,
  QUEUE_POSITION,
  CTRLYOKE_FILE_KINDS,
  ACTION_TYPES,
  INLINE_PROJECTION_MESSAGE_POLICY,
  INLINE_PROJECTION_POLICY,
  isInlineProjectionAllowedRequest,
  APPROVAL_DECISIONS,
} from "../../types/DashboardConstants";
import type { HarnessId, WorkingFile } from "../../types/CtrlYokeTypes";
import { WorkflowLineageRepository } from "../../core/orchestration/WorkflowLineageRepository";
import { RUN_BUNDLE_FILES } from "../../types/RunBundleTypes";
import { TimelineRecorder } from "../../core/orchestration/TimelineRecorder";
import { WorkingFileManager } from "../../core/WorkingFileManager";
import { Log } from "../../utils/Log";
import type { DashboardHostActions, NamedRoot } from "../../core/HostPorts";
import { getVsCodeNamedWorkspaceRoots } from "../../platform/VsCodeWorkspaceRoot";
import { WorkflowVariantService } from "../../core/orchestration/WorkflowVariantService";
import { HarnessCapabilityRegistry } from "../../core/HarnessCapabilityRegistry";
import {
  HistorySearchRegexTimeoutError,
  InvalidHistorySearchPatternError,
} from "../../core/orchestration/HistorySearchMatcher";
import { VsCodeUserFeedbackSink } from "../../platform/VsCodeUserFeedbackSink";
import {
  LicenseActivationLimitError,
  type Entitlement,
  type LicenseMachineSummary,
  type LicenseSeatUsage,
} from "../../license/LicenseService";
import type { LicenseActionService } from "../../ui/LicenseSettingsHandlers";
import { snapshotProperty } from "../helpers/propertySnapshot";
import { ConfigurationUtils } from "../../utils/ConfigurationUtils";

function buildRouter(
  orchestrator: unknown,
  defaultPostMessage: (message: unknown) => void = () => {},
  licenseService?: LicenseActionService,
  actions: DashboardHostActions = {
    openWorkspaceTarget: async () => ({ status: "unsupported" }),
  },
  getNamedRoots: () => NamedRoot[] = getVsCodeNamedWorkspaceRoots,
  completionCore?: import("../../completions/CompletionCore").CompletionCore,
  getExtensionPath?: () => string
): DashboardMessageRouter {
  const settingsSync = {
    sendWorkflowPropertiesToSettings: async () => {},
  } as any;
  return new DashboardMessageRouter(
    defaultPostMessage,
    settingsSync,
    {} as any,
    () => orchestrator as any,
    {} as any,
    { handleClearWorkflow: async () => {}, updateWorkflowName: () => {} },
    undefined,
    licenseService,
    { actions, getNamedRoots, completionCore, getExtensionPath }
  );
}

suite("DashboardMessageRouter — About info", () => {
  test("answers only the requesting client with adapter version policies", async () => {
    const firstReplies: unknown[] = [];
    const broadcastReplies: unknown[] = [];
    const packageRoot = path.resolve("test-extension-root");
    const router = buildRouter(
      undefined,
      (message) => broadcastReplies.push(message),
      undefined,
      undefined,
      undefined,
      undefined,
      () => packageRoot
    );

    await router.route(
      { type: MESSAGE_TYPES.REQUEST_ABOUT_INFO },
      {
        clientTag: "browser:first",
        postMessage: (message) => firstReplies.push(message),
      }
    );

    assert.strictEqual(firstReplies.length, 1);
    assert.deepStrictEqual(broadcastReplies, []);
    const reply = firstReplies[0] as {
      type: string;
      harnesses: Array<{
        harnessId: string;
        minimumVersion: string;
        testedWithVersion: string;
      }>;
    };
    assert.strictEqual(reply.type, MESSAGE_TYPES.ABOUT_INFO_UPDATED);
    const expected =
      HarnessCapabilityRegistry.getDocumentationFacts().harnesses.map(
        ({ harnessId, versionPolicy }) => ({
          harnessId,
          minimumVersion: versionPolicy.minimum,
          testedWithVersion: versionPolicy.testedWith,
        })
      );
    assert.deepStrictEqual(reply.harnesses, expected);
    assert.strictEqual(reply.harnesses.length, Object.keys(HARNESS_IDS).length);
  });
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

suite("DashboardMessageRouter — completion routing", () => {
  test("routes completions while a queued handler is still running", async () => {
    const slow = deferred<unknown>();
    const completion = deferred<unknown[]>();
    const emitted: unknown[] = [];
    const router = buildRouter(
      {
        getWorkspaceStatsService: () => ({ getSnapshot: () => slow.promise }),
        refreshWorkspaceStats: async () => undefined,
      },
      () => undefined,
      undefined,
      undefined,
      () => [],
      {
        getHashSelectionCompletions: () => [],
        getHashCompletions: () => completion.promise,
      } as any
    );
    const queued = router.route({
      type: MESSAGE_TYPES.REQUEST_WORKSPACE_STATS,
    });
    let completionFinished = false;
    const request = router
      .route(
        {
          type: MESSAGE_TYPES.REQUEST_COMPLETIONS,
          trigger: "#",
          prefix: "#W",
          position: 2,
        },
        {
          clientTag: "browser:completion",
          postMessage: (message) => emitted.push(message),
        }
      )
      .then(() => {
        completionFinished = true;
      });
    await Promise.resolve();
    assert.strictEqual(
      completionFinished,
      false,
      "completion awaits its own lookup"
    );
    completion.resolve([]);
    await request;
    assert.strictEqual(
      completionFinished,
      true,
      "completion did not wait behind the queued handler"
    );
    slow.resolve({});
    await queued;
    router.disposeClient("browser:completion");
  });

  test("a newer same-source completion aborts the first with an empty final reply", async () => {
    const first = deferred<unknown[]>();
    const emitted: unknown[] = [];
    let calls = 0;
    const router = buildRouter(
      undefined,
      () => undefined,
      undefined,
      undefined,
      () => [],
      {
        getHashSelectionCompletions: () => [],
        getHashCompletions: () =>
          ++calls === 1 ? first.promise : Promise.resolve([]),
      } as any
    );
    const postMessage = (message: unknown) => emitted.push(message);
    const stale = router.route(
      {
        type: MESSAGE_TYPES.REQUEST_COMPLETIONS,
        trigger: "#",
        prefix: "#W",
        position: 2,
        seq: 1,
      },
      { clientTag: "browser:completion", postMessage }
    );
    await Promise.resolve();
    await router.route(
      {
        type: MESSAGE_TYPES.REQUEST_COMPLETIONS,
        trigger: "#",
        prefix: "#Wi",
        position: 3,
        seq: 2,
      },
      { clientTag: "browser:completion", postMessage }
    );
    first.resolve([{ label: "Widget", insertText: "sym" }]);
    await stale;
    const replies = emitted.filter(
      (message) =>
        (message as { type?: string }).type ===
        MESSAGE_TYPES.COMPLETIONS_RESPONSE
    ) as Array<{ seq?: number; items?: unknown[]; partial?: boolean }>;
    assert.deepStrictEqual(
      replies.map((message) => message.seq).sort(),
      [1, 2]
    );
    assert.deepStrictEqual(
      replies.find((message) => message.seq === 1),
      {
        type: MESSAGE_TYPES.COMPLETIONS_RESPONSE,
        items: [],
        from: 2,
        seq: 1,
        partial: false,
      }
    );
    router.disposeClient("browser:completion");
  });

  test("path and custom completion requests from one client both receive replies", async () => {
    const path = deferred<unknown[]>();
    const custom = deferred<unknown[]>();
    const emitted: unknown[] = [];
    const router = buildRouter(
      undefined,
      () => undefined,
      undefined,
      undefined,
      () => [],
      {
        getPromptFileCompletions: () => path.promise,
        getHashSelectionCompletions: () => [],
        getHashCompletions: () => custom.promise,
      } as any
    );
    const postMessage = (message: unknown) => emitted.push(message);
    const pathRequest = router.route(
      {
        type: MESSAGE_TYPES.REQUEST_COMPLETIONS,
        trigger: COMPLETION_TRIGGERS.PATH,
        prefix: "./",
        position: 2,
        seq: 3,
      },
      { clientTag: "browser:completion", postMessage }
    );
    const customRequest = router.route(
      {
        type: MESSAGE_TYPES.REQUEST_COMPLETIONS,
        trigger: COMPLETION_TRIGGERS.HASH,
        prefix: "#W",
        position: 2,
        seq: 4,
      },
      { clientTag: "browser:completion", postMessage }
    );

    path.resolve([{ label: "workflow.md" }]);
    custom.resolve([{ label: "Widget" }]);
    await Promise.all([pathRequest, customRequest]);

    assert.deepStrictEqual(
      emitted
        .filter(
          (message) =>
            (message as { type?: string }).type ===
            MESSAGE_TYPES.COMPLETIONS_RESPONSE
        )
        .map((message) => (message as { seq?: number }).seq)
        .sort(),
      [3, 4]
    );
    router.disposeClient("browser:completion");
  });
});

suite("DashboardMessageRouter — run bundle import", () => {
  test("opens the native directory picker and replies with an import preview", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "run-import-router-"));
    const selected = path.join(root, "missing.ctrlyokerun");
    const selectWorkspacePath = async (request: { kind: string }) => {
      assert.strictEqual(request.kind, PATH_SELECTION_KINDS.FOLDER);
      return selected;
    };
    const emitted: unknown[] = [];
    const router = buildRouter(
      {},
      () => undefined,
      undefined,
      {
        openWorkspaceTarget: async () => ({ status: "unsupported" }),
        selectWorkspacePath,
      },
      () => [{ name: "workspace", fsPath: root }]
    );
    try {
      await router.route(
        { type: MESSAGE_TYPES.SELECT_RUN_BUNDLE },
        { clientTag: "panel", postMessage: (message) => emitted.push(message) }
      );
      assert.ok(
        emitted.some(
          (message) =>
            (message as { type?: string }).type ===
              MESSAGE_TYPES.RUN_IMPORT_PREVIEW &&
            typeof (message as { error?: unknown }).error === "string"
        )
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});

suite("DashboardMessageRouter — sub-workflow step file picker", () => {
  type StepReferenceBuilder = Pick<
    WorkflowOrchestrator,
    "buildSubWorkflowStepReferenceForClient"
  >;

  /**
   * Records what the router asks the orchestrator to build and answers with
   * `answer`: the orchestrator owns the reference build and its check
   * (covered against real files in WorkflowOrchestrator.test.ts).
   */
  class RecordingReferenceBuilder implements StepReferenceBuilder {
    readonly calls: Array<{ filePath: string; clientId: string }> = [];
    constructor(
      private readonly answer: (
        filePath: string
      ) => Awaited<
        ReturnType<
          StepReferenceBuilder["buildSubWorkflowStepReferenceForClient"]
        >
      >
    ) {}
    async buildSubWorkflowStepReferenceForClient(
      filePath: string,
      clientId: string
    ) {
      this.calls.push({ filePath, clientId });
      return this.answer(filePath);
    }
  }

  const root = path.join(os.tmpdir(), "sub-workflow-picker-root");
  const relativeTo = (filePath: string) =>
    path.relative(root, filePath).split(path.sep).join("/");
  /** Inside the workspace: its relative path; outside: the launch's refusal. */
  const workspaceRelative = (
    filePath: string
  ): Awaited<
    ReturnType<StepReferenceBuilder["buildSubWorkflowStepReferenceForClient"]>
  > =>
    filePath.startsWith(root)
      ? { ok: true, workflow: relativeTo(filePath) }
      : { ok: false, message: `Sub-workflow could not resolve '${filePath}'` };

  function pickerRouter(
    orchestrator: StepReferenceBuilder,
    picked: string | undefined,
    requests: Array<{ kind: string; title?: string }> = []
  ): DashboardMessageRouter {
    return buildRouter(
      orchestrator,
      () => undefined,
      undefined,
      {
        openWorkspaceTarget: async () => ({ status: "unsupported" }),
        selectWorkspacePath: async (request: {
          kind: string;
          title?: string;
        }) => {
          requests.push(request);
          return picked;
        },
      },
      () => [{ name: "workspace", fsPath: root }]
    );
  }

  test("replies with the orchestrator's workspace-relative reference for the native pick", async () => {
    const requests: Array<{ kind: string; title?: string }> = [];
    const emitted: unknown[] = [];
    const orchestrator = new RecordingReferenceBuilder(workspaceRelative);
    const picked = path.join(root, "workflows", "verify.ctrlyoke.yaml");
    const router = pickerRouter(orchestrator, picked, requests);

    await router.route(
      {
        type: MESSAGE_TYPES.SELECT_SUB_WORKFLOW_STEP_FILE,
        targetKey: "queue:2",
      },
      {
        clientTag: "browser:editor",
        postMessage: (message) => emitted.push(message),
      }
    );

    assert.deepStrictEqual(requests, [
      {
        kind: PATH_SELECTION_KINDS.FILE,
        title: PATH_SELECTION_TITLES.SUB_WORKFLOW_STEP_FILE,
      },
    ]);
    // Built for the workflow this client edits, not the panel's.
    assert.deepStrictEqual(orchestrator.calls, [
      { filePath: picked, clientId: "browser:editor" },
    ]);
    assert.deepStrictEqual(emitted, [
      {
        type: MESSAGE_TYPES.SUB_WORKFLOW_STEP_FILE_SELECTED,
        path: "workflows/verify.ctrlyoke.yaml",
        // Echoed so the editor drops a pick that returns after it moved on.
        targetKey: "queue:2",
      },
    ]);
  });

  test("refuses a pick the launch would refuse, through WORKFLOW_ACTION_FAILED", async () => {
    const emitted: any[] = [];
    const orchestrator = new RecordingReferenceBuilder(workspaceRelative);
    const outside = path.join(os.tmpdir(), "elsewhere", "child.ctrlyoke.yaml");
    const router = pickerRouter(orchestrator, outside);

    await router.route(
      { type: MESSAGE_TYPES.SELECT_SUB_WORKFLOW_STEP_FILE },
      { clientTag: "panel", postMessage: (message) => emitted.push(message) }
    );

    assert.strictEqual(
      emitted.some(
        (message) =>
          message.type === MESSAGE_TYPES.SUB_WORKFLOW_STEP_FILE_SELECTED
      ),
      false
    );
    const failure = emitted.find(
      (message) => message.type === MESSAGE_TYPES.WORKFLOW_ACTION_FAILED
    );
    assert.deepStrictEqual(
      { action: failure?.action, error: failure?.error },
      {
        action: "use the workflow file for this step",
        error: `Sub-workflow could not resolve '${outside}'`,
      }
    );
  });

  test("normalizes a hosted modal's pick the same way, resolving a workspace-relative path first", async () => {
    const emitted: unknown[] = [];
    const orchestrator = new RecordingReferenceBuilder(workspaceRelative);
    // The hosted dashboard never opens the native picker.
    const router = pickerRouter(orchestrator, undefined);

    await router.route(
      {
        type: MESSAGE_TYPES.NORMALIZE_SUB_WORKFLOW_STEP_FILE,
        filePath: path.join(root, "flows", "absolute.ctrlyoke.yaml"),
        targetKey: "newPrompt",
      },
      {
        clientTag: "browser:hosted",
        postMessage: (message) => emitted.push(message),
      }
    );
    await router.route(
      {
        type: MESSAGE_TYPES.NORMALIZE_SUB_WORKFLOW_STEP_FILE,
        filePath: "flows/typed.ctrlyoke.yaml",
      },
      {
        clientTag: "browser:hosted",
        postMessage: (message) => emitted.push(message),
      }
    );

    assert.deepStrictEqual(
      orchestrator.calls.map((call) => call.filePath),
      [
        path.join(root, "flows", "absolute.ctrlyoke.yaml"),
        path.join(root, "flows", "typed.ctrlyoke.yaml"),
      ]
    );
    assert.deepStrictEqual(emitted, [
      {
        type: MESSAGE_TYPES.SUB_WORKFLOW_STEP_FILE_SELECTED,
        path: "flows/absolute.ctrlyoke.yaml",
        targetKey: "newPrompt",
      },
      {
        type: MESSAGE_TYPES.SUB_WORKFLOW_STEP_FILE_SELECTED,
        path: "flows/typed.ctrlyoke.yaml",
      },
    ]);
  });

  test("validates typed paths without normalizing the editor value or raising an action failure", async () => {
    const emitted: unknown[] = [];
    const orchestrator = new RecordingReferenceBuilder((filePath) =>
      filePath.endsWith("missing.yaml")
        ? { ok: false, message: "Workflow file is missing" }
        : { ok: true, workflow: "flows/normalized.yaml" }
    );
    const router = pickerRouter(orchestrator, undefined);
    const context = {
      clientTag: "browser:hosted",
      postMessage: (message: unknown) => emitted.push(message),
    };

    await router.route(
      {
        type: MESSAGE_TYPES.NORMALIZE_SUB_WORKFLOW_STEP_FILE,
        filePath: "flows/valid.yaml",
        validationOnly: true,
        requestId: "validation-1",
      },
      context
    );
    await router.route(
      {
        type: MESSAGE_TYPES.NORMALIZE_SUB_WORKFLOW_STEP_FILE,
        filePath: "flows/missing.yaml",
        validationOnly: true,
        requestId: "validation-2",
      },
      context
    );

    assert.deepStrictEqual(emitted, [
      {
        type: MESSAGE_TYPES.SUB_WORKFLOW_STEP_FILE_VALIDATED,
        requestId: "validation-1",
        filePath: "flows/valid.yaml",
      },
      {
        type: MESSAGE_TYPES.SUB_WORKFLOW_STEP_FILE_VALIDATED,
        requestId: "validation-2",
        filePath: "flows/missing.yaml",
        error: "Workflow file is missing",
      },
    ]);
    assert.deepStrictEqual(
      emitted.some(
        (message) =>
          (message as { type?: string }).type ===
          MESSAGE_TYPES.WORKFLOW_ACTION_FAILED
      ),
      false
    );
    assert.strictEqual(orchestrator.calls.length, 2);
  });

  test("refuses an empty hosted pick without asking the orchestrator", async () => {
    const emitted: any[] = [];
    const orchestrator = new RecordingReferenceBuilder(workspaceRelative);
    const router = pickerRouter(orchestrator, undefined);

    await router.route(
      { type: MESSAGE_TYPES.NORMALIZE_SUB_WORKFLOW_STEP_FILE, filePath: "  " },
      { clientTag: "browser:hosted", postMessage: (m) => emitted.push(m) }
    );

    assert.deepStrictEqual(orchestrator.calls, []);
    assert.strictEqual(
      emitted.filter(
        (message) => message.type === MESSAGE_TYPES.WORKFLOW_ACTION_FAILED
      ).length,
      1
    );
  });

  test("replies nothing when the picker is cancelled", async () => {
    const emitted: unknown[] = [];
    const orchestrator = new RecordingReferenceBuilder(workspaceRelative);
    const router = pickerRouter(orchestrator, undefined);
    await router.route(
      { type: MESSAGE_TYPES.SELECT_SUB_WORKFLOW_STEP_FILE },
      { clientTag: "panel", postMessage: (message) => emitted.push(message) }
    );
    assert.deepStrictEqual(emitted, []);
    assert.deepStrictEqual(orchestrator.calls, []);
  });
});

suite("DashboardMessageRouter — run export", () => {
  test("answers a run export preflight on the requesting hosted client", async () => {
    const workspaceRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-export-route-")
    );
    try {
      const emitted: any[] = [];
      const router = buildRouter(
        {},
        () => undefined,
        undefined,
        undefined,
        () => [{ name: "workspace", fsPath: workspaceRoot }]
      );
      await router.route(
        {
          type: MESSAGE_TYPES.REQUEST_RUN_EXPORT_INFO,
          requestId: "export-preflight-1",
          address: {
            workflowKey: "missing-workflow",
            kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
            runRef: "run-2026-01-01T00-00-00-000Z",
          },
          workflowName: "Missing run",
        },
        {
          clientTag: "browser:export-test",
          postMessage: (message) => emitted.push(message),
        }
      );

      assert.strictEqual(emitted.length, 1);
      assert.strictEqual(emitted[0].type, MESSAGE_TYPES.RUN_EXPORT_FAILED);
      assert.strictEqual(emitted[0].requestId, "export-preflight-1");
      assert.match(
        emitted[0].error,
        /no timeline|ENOENT|no such file|cannot find/i
      );
    } finally {
      await fs.rm(workspaceRoot, { recursive: true, force: true });
    }
  });

  test("finds a run stored under the workspace's project state root", async () => {
    // Regression: the handler projected the workspace root onto its run
    // storage before calling the exporter, which projects again, so every
    // existing run reported "has no timeline to export".
    const workspaceRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-export-route-")
    );
    try {
      const repository = new WorkflowLineageRepository();
      const lineage = await repository.createLineage(
        workspaceRoot,
        "export route fixture",
        "Export route fixture"
      );
      const allocation = await repository.allocateRun(
        workspaceRoot,
        lineage.workflowKey
      );
      const workingFile = {
        steps: [{ prompt: "done" }],
        startedAt: 100,
        definitionRevision: 1,
        _runtime: {
          currentIndex: 1,
          executionState: EXECUTION_STATES.COMPLETED,
        },
      } as unknown as WorkingFile;
      await WorkingFileManager.writeWorkingFileAtomic(
        allocation.stagingRunFilePath,
        workingFile
      );
      await new TimelineRecorder().initializeRunAt(
        allocation.stagingRunDir,
        lineage.workflowKey,
        allocation.runId,
        100,
        EXECUTION_STATES.COMPLETED
      );
      await WorkingFileManager.publishAnchoredRun(
        workspaceRoot,
        lineage.workflowKey,
        allocation,
        workingFile,
        repository
      );

      const emitted: any[] = [];
      const router = buildRouter(
        {},
        () => undefined,
        undefined,
        undefined,
        () => [{ name: "workspace", fsPath: workspaceRoot }]
      );
      await router.route(
        {
          type: MESSAGE_TYPES.REQUEST_RUN_EXPORT_INFO,
          requestId: "export-preflight-2",
          address: {
            workflowKey: lineage.workflowKey,
            kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
            runRef: allocation.runRef,
          },
          workflowName: "Export route fixture",
        },
        {
          clientTag: "browser:export-test",
          postMessage: (message) => emitted.push(message),
        }
      );

      assert.strictEqual(emitted.length, 1, JSON.stringify(emitted));
      assert.strictEqual(emitted[0].type, MESSAGE_TYPES.RUN_EXPORT_INFO);
      assert.strictEqual(emitted[0].continuable, false);
      assert.strictEqual(emitted[0].hasBookmarks, false);

      const bundleDir = path.join(
        workspaceRoot,
        "without-bookmarks.ctrlyokerun"
      );
      await router.route(
        {
          type: MESSAGE_TYPES.EXPORT_RUN,
          requestId: "export-omit-bookmarks-1",
          address: {
            workflowKey: lineage.workflowKey,
            kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
            runRef: allocation.runRef,
          },
          bundleDir,
          includeSnapshots: false,
          includeChanges: true,
          includeBookmarks: false,
        },
        {
          clientTag: "browser:export-test",
          postMessage: (message) => emitted.push(message),
        }
      );
      await assert.rejects(
        fs.access(path.join(bundleDir, RUN_BUNDLE_FILES.BOOKMARKS)),
        { code: "ENOENT" }
      );
    } finally {
      await fs.rm(workspaceRoot, { recursive: true, force: true });
    }
  });
});

suite("DashboardMessageRouter — standalone editor file routing", () => {
  test("routes conversion, attachment, and preview requests while the queue is blocked", async () => {
    const slow = deferred<unknown>();
    const router = buildRouter(
      {
        getWorkspaceStatsService: () => ({ getSnapshot: () => slow.promise }),
        refreshWorkspaceStats: async () => undefined,
      },
      () => undefined,
      undefined,
      undefined,
      () => []
    );
    const queued = router.route({
      type: MESSAGE_TYPES.REQUEST_WORKSPACE_STATS,
    });
    const requests: Array<Record<string, unknown>> = [
      { type: MESSAGE_TYPES.CONVERT_PROMPT_TO_FILE, seq: 1, text: "prompt" },
      {
        type: MESSAGE_TYPES.SAVE_PASTED_IMAGE,
        seq: 2,
        mimeType: "image/png",
        dataBase64: "AQ==",
      },
      {
        type: MESSAGE_TYPES.SAVE_DROPPED_FILE,
        seq: 5,
        name: "notes.txt",
        dataBase64: "AQ==",
      },
      {
        type: MESSAGE_TYPES.RESOLVE_DROPPED_URI,
        seq: 6,
        uri: "https://example.com/notes.txt",
      },
      {
        type: MESSAGE_TYPES.SAVE_OUTPUT_SNAPSHOT,
        seq: 3,
        captureId: "missing",
      },
      {
        type: MESSAGE_TYPES.REQUEST_FILE_PREVIEW_URI,
        seq: 4,
        relativePath: "image.png",
      },
    ];

    for (const message of requests) {
      let completed = false;
      await router.route(message, { clientTag: "panel" }).then(() => {
        completed = true;
      });
      assert.strictEqual(
        completed,
        true,
        `${String(message.type)} waited on routeQueue`
      );
    }

    slow.resolve({});
    await queued;
  });

  test("logs a forwarded client log line while the queue is blocked", async () => {
    const slow = deferred<unknown>();
    const router = buildRouter(
      {
        getWorkspaceStatsService: () => ({ getSnapshot: () => slow.promise }),
        refreshWorkspaceStats: async () => undefined,
      },
      () => undefined,
      undefined,
      undefined,
      () => []
    );
    const restoreInfo = snapshotProperty(Log, "info");
    const logged: string[] = [];
    Log.info = (message: string) => void logged.push(message);
    try {
      const queued = router.route({
        type: MESSAGE_TYPES.REQUEST_WORKSPACE_STATS,
      });
      await router.route(
        {
          type: MESSAGE_TYPES.LOG_MESSAGE,
          level: LOG_LEVELS.INFO,
          message: "socket opened",
        },
        { clientTag: "browser:log" }
      );
      assert.deepStrictEqual(logged, ["[browser:log] socket opened"]);
      slow.resolve({});
      await queued;
    } finally {
      restoreInfo();
    }
  });
});

suite("DashboardMessageRouter — Stop skips the route queue", () => {
  const runA = {
    kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
    workflowKey: "wf",
    runRef: "run-a",
  };
  const runB = { ...runA, runRef: "run-b" };

  function buildControlRouter(calls: string[]) {
    let slow = deferred<unknown>();
    const router = buildRouter(
      {
        isInitialized: () => true,
        getWorkspaceStatsService: () => ({ getSnapshot: () => slow.promise }),
        refreshWorkspaceStats: async () => undefined,
        executeLoadedPromptFile: async () => void calls.push("run"),
        resumeAtRun: async (address: { runRef: string }) =>
          void calls.push(`resume:${address.runRef}`),
        stopAtRun: async (address: { runRef: string }) =>
          void calls.push(`stop:${address.runRef}`),
      },
      () => undefined,
      undefined,
      undefined,
      () => []
    );
    // Holds routeQueue until the test releases it.
    let blocker: Promise<void>;
    const block = () => {
      slow = deferred<unknown>();
      blocker = router.route({ type: MESSAGE_TYPES.REQUEST_WORKSPACE_STATS });
    };
    block();
    return {
      router,
      block,
      release: async () => {
        slow.resolve({});
        await blocker;
      },
    };
  }

  test("routes Stop while a slow handler holds the queue", async () => {
    const calls: string[] = [];
    const { router, release } = buildControlRouter(calls);
    await router.route({ type: MESSAGE_TYPES.STOP_RUN, address: runA });
    assert.deepStrictEqual(calls, ["stop:run-a"]);
    await release();
  });

  test("waits behind a queued Resume of the same run", async () => {
    const calls: string[] = [];
    const { router, release } = buildControlRouter(calls);
    const resume = router.route({
      type: MESSAGE_TYPES.RESUME_RUN,
      address: runA,
    });
    const stop = router.route({ type: MESSAGE_TYPES.STOP_RUN, address: runA });
    await Promise.resolve();
    assert.deepStrictEqual(calls, []);
    await release();
    await Promise.all([resume, stop]);
    assert.deepStrictEqual(calls, ["resume:run-a", "stop:run-a"]);
  });

  test("a Resume queued for another run does not hold Stop back", async () => {
    const calls: string[] = [];
    const { router, release } = buildControlRouter(calls);
    const resume = router.route({
      type: MESSAGE_TYPES.RESUME_RUN,
      address: runB,
    });
    await router.route({ type: MESSAGE_TYPES.STOP_RUN, address: runA });
    assert.deepStrictEqual(calls, ["stop:run-a"]);
    await release();
    await resume;
    assert.deepStrictEqual(calls, ["stop:run-a", "resume:run-b"]);
  });

  test("an unaddressed Run holds back every Stop until it has routed", async () => {
    const calls: string[] = [];
    const { router, block, release } = buildControlRouter(calls);
    const run = router.route({ type: MESSAGE_TYPES.RUN });
    const stop = router.route({ type: MESSAGE_TYPES.STOP_RUN, address: runA });
    await Promise.resolve();
    assert.deepStrictEqual(calls, []);
    await release();
    await Promise.all([run, stop]);
    assert.deepStrictEqual(calls, ["run", "stop:run-a"]);

    // Once the Run has routed, Stop skips the queue again.
    block();
    await router.route({ type: MESSAGE_TYPES.STOP_RUN, address: runB });
    assert.deepStrictEqual(calls.at(-1), "stop:run-b");
    await release();
  });
});

suite("DashboardMessageRouter — external file access", () => {
  const originalOpenable = ConfigurationUtils.getUserOpenableExternalRoots;
  const originalOffer =
    ConfigurationUtils.shouldOfferTrustForUntrustedFileLinks;
  let temp: string;
  let file: string;

  setup(async () => {
    temp = await fs.mkdtemp(path.join(os.tmpdir(), "cy-route-file-"));
    file = path.join(temp, "scratch.txt");
    await fs.writeFile(file, "scratch");
    ConfigurationUtils.getUserOpenableExternalRoots = () => [];
    ConfigurationUtils.shouldOfferTrustForUntrustedFileLinks = () => true;
  });

  teardown(async () => {
    ConfigurationUtils.getUserOpenableExternalRoots = originalOpenable;
    ConfigurationUtils.shouldOfferTrustForUntrustedFileLinks = originalOffer;
    await fs.rm(temp, { recursive: true, force: true });
  });

  type Reply = { type: string; request?: { id: string } };

  function buildFileRouter(replies: Reply[]) {
    const router = buildRouter(
      {
        isInitialized: () => true,
        getWorkspaceStatsService: () => ({ getSnapshot: async () => ({}) }),
        refreshWorkspaceStats: async () => undefined,
      },
      () => {},
      undefined,
      undefined,
      () => [{ name: "workspace", fsPath: path.join(temp, "workspace") }]
    );
    const send = (
      clientTag: string,
      message: unknown,
      inbox: Reply[] = replies
    ) =>
      router.route(message, {
        clientTag,
        postMessage: (reply) => void inbox.push(reply as Reply),
      });
    const request = () =>
      send("browser:1", {
        type: MESSAGE_TYPES.REQUEST_EXTERNAL_FILE_ACCESS,
        requestId: "r1",
        path: file,
      });
    return { send, request };
  }

  const result = (granted: boolean) => ({
    type: MESSAGE_TYPES.EXTERNAL_FILE_ACCESS_RESULT,
    requestId: "r1",
    granted,
  });

  test("handles a second client while the first one's dialog is open", async () => {
    const replies: Reply[] = [];
    const secondReplies: Reply[] = [];
    const { send, request } = buildFileRouter(replies);

    const first = request();
    let dialog: Reply | undefined;
    while (!dialog) {
      await new Promise((resolve) => setTimeout(resolve, 5));
      dialog = replies.find(
        (reply) => reply.type === MESSAGE_TYPES.SHOW_CHOICE_REQUEST
      );
    }
    await send(
      "browser:2",
      { type: MESSAGE_TYPES.REQUEST_WORKSPACE_STATS },
      secondReplies
    );
    assert.ok(secondReplies.length > 0);
    assert.strictEqual(replies.length, 1);

    await send("browser:1", {
      type: MESSAGE_TYPES.CHOICE_RESPONSE,
      id: dialog.request?.id,
      value: null,
    });
    await first;

    assert.deepStrictEqual(replies.at(-1), result(false));
  });

  test("sends a result when the offer fails", async () => {
    ConfigurationUtils.getUserOpenableExternalRoots = () => {
      throw new Error("settings unreadable");
    };
    const replies: Reply[] = [];

    await buildFileRouter(replies).request();

    assert.deepStrictEqual(replies, [result(false)]);
  });
});

class FakeLicenseActionService implements LicenseActionService {
  readonly calls: string[] = [];
  readonly machines: LicenseMachineSummary[] = [
    {
      id: "machine-1",
      name: "Desktop",
      platform: "win32",
      createdAt: "2026-08-28T12:00:00.000Z",
      isThisMachine: true,
    },
  ];
  storedKey = "license-key";
  activationError: Error | undefined;

  getStoredLicenseKey(): Promise<string | undefined> {
    return Promise.resolve(this.storedKey);
  }

  activateWithKey(key: string): Promise<Entitlement> {
    this.calls.push(`activate:${key}`);
    if (this.activationError) {
      return Promise.reject(this.activationError);
    }
    return Promise.resolve({} as Entitlement);
  }

  importLicenseFile(blob: string): Promise<Entitlement> {
    this.calls.push(`import:${blob}`);
    return Promise.resolve({} as Entitlement);
  }

  deactivate(): Promise<void> {
    this.calls.push("deactivate");
    return Promise.resolve();
  }

  listMachines(key: string): Promise<LicenseMachineSummary[]> {
    this.calls.push(`list:${key}`);
    return Promise.resolve(this.machines);
  }

  getSeatUsage(key: string): Promise<LicenseSeatUsage> {
    this.calls.push(`seats:${key}`);
    return Promise.resolve({ used: 42, max: 3000 });
  }

  deactivateMachine(key: string, machineId: string): Promise<void> {
    this.calls.push(`deactivateMachine:${key}:${machineId}`);
    return Promise.resolve();
  }
}

suite("DashboardMessageRouter — dashboard host actions", () => {
  test("dispatches LSP local scans to the language server manager", async () => {
    const sent: unknown[] = [];
    const router = buildRouter(
      undefined,
      (message) => sent.push(message),
      undefined,
      {
        openWorkspaceTarget: async () => ({ status: "unsupported" }),
      },
      () => [{ name: "workspace", fsPath: process.cwd() }]
    );
    await router.route(
      { type: MESSAGE_TYPES.REQUEST_LSP_LOCAL_SCAN },
      { postMessage: (message) => sent.push(message), clientTag: "test:lsp" }
    );
    assert.ok(
      sent.some(
        (message) =>
          (message as { type?: string }).type ===
          MESSAGE_TYPES.LSP_LOCAL_SCAN_RESULT
      )
    );
    router.disposeClient("test:lsp");
  });

  test("echoes a step selection with the view address it names", async () => {
    const sent: unknown[] = [];
    const router = buildRouter(undefined, (message) => sent.push(message));
    const viewAddress = {
      workflowKey: "wf",
      kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
      runRef: "run-1",
    };
    await router.route(
      { type: MESSAGE_TYPES.SELECT_PROMPT_FOR_EDIT, index: 2, viewAddress },
      { postMessage: (message) => sent.push(message), clientTag: "test:select" }
    );
    // The webview drops a select without the address of the view on screen.
    assert.deepStrictEqual(sent, [
      { type: MESSAGE_TYPES.SELECT_PROMPT_FOR_EDIT, index: 2, viewAddress },
    ]);
    router.disposeClient("test:select");
  });

  test("routes run controls directly to the orchestrator", async () => {
    const calls: string[] = [];
    const orchestrator = {
      executeLoadedPromptFile: async () => void calls.push("run"),
      pause: async () => void calls.push("pause"),
      resume: async () => void calls.push("resume"),
      stop: async () => void calls.push("stop"),
    };
    const router = buildRouter(orchestrator);

    await router.route({ type: MESSAGE_TYPES.RUN });
    await router.route({ type: MESSAGE_TYPES.PAUSE });
    await router.route({ type: MESSAGE_TYPES.RESUME });
    await router.route({ type: MESSAGE_TYPES.STOP });

    assert.deepStrictEqual(calls, ["run", "pause", "resume", "stop"]);
  });

  test("calls the orchestrator for worktree merge and scopes failures to the initiator", async () => {
    const mergeAddress = { kind: "run", workflowKey: "wf", runRef: "run" };
    const initiatorReplies: unknown[] = [];
    const otherClientReplies: unknown[] = [];
    let mergedAddress: unknown;
    const router = buildRouter(
      {
        executeLoadedPromptFile: async () => {},
        mergeManagedWorktreeAtRun: async (address: unknown) => {
          mergedAddress = address;
          throw new Error("merge conflict");
        },
      },
      undefined,
      undefined,
      { openWorkspaceTarget: async () => ({ status: "unsupported" }) }
    );

    await router.route(
      { type: MESSAGE_TYPES.MERGE_WORKTREE, address: mergeAddress },
      {
        clientTag: "browser:initiator",
        postMessage: (reply) => initiatorReplies.push(reply),
      }
    );
    await router.route(
      { type: MESSAGE_TYPES.RUN },
      {
        clientTag: "browser:other",
        postMessage: (reply) => otherClientReplies.push(reply),
      }
    );

    assert.strictEqual(mergedAddress, mergeAddress);
    assert.deepStrictEqual(initiatorReplies, [
      {
        type: MESSAGE_TYPES.WORKFLOW_ACTION_FAILED,
        action: "merge worktree",
        error: "merge conflict",
      },
    ]);
    assert.deepStrictEqual(otherClientReplies, []);
  });

  test("returns worktree management failures only to the initiating client", async () => {
    const initiatorReplies: unknown[] = [];
    const otherClientReplies: unknown[] = [];
    const router = buildRouter(
      {
        executeLoadedPromptFile: async () => {},
        applyWorktreeManagementAction: async () => {
          throw new Error("worktree is locked");
        },
      },
      undefined,
      undefined,
      { openWorkspaceTarget: async () => ({ status: "unsupported" }) }
    );

    await router.route(
      {
        type: MESSAGE_TYPES.WORKTREE_MANAGEMENT_ACTION,
        action: "remove",
        worktreePath: "worktree",
      },
      {
        clientTag: "browser:initiator",
        postMessage: (reply) => initiatorReplies.push(reply),
      }
    );
    await router.route(
      { type: MESSAGE_TYPES.RUN },
      {
        clientTag: "browser:other",
        postMessage: (reply) => otherClientReplies.push(reply),
      }
    );

    assert.strictEqual(
      initiatorReplies[0] && (initiatorReplies[0] as any).type,
      MESSAGE_TYPES.WORKTREE_MANAGEMENT_ACTION_RESULT
    );
    assert.strictEqual((initiatorReplies[0] as any).success, false);
    assert.strictEqual(
      (initiatorReplies[0] as any).error,
      "Worktree action failed: worktree is locked"
    );
    assert.deepStrictEqual(otherClientReplies, []);
  });

  suite("worktree action results", () => {
    const worktreeState = { entries: [] };

    function buildResultRouter(
      orchestrator: Record<string, unknown>
    ): DashboardMessageRouter {
      return buildRouter({
        executeLoadedPromptFile: async () => {},
        refreshWorktreeManagementState: async () => worktreeState,
        ...orchestrator,
      });
    }

    async function routeWorktreeMessage(
      orchestrator: Record<string, unknown>,
      message: Parameters<DashboardMessageRouter["route"]>[0]
    ): Promise<unknown[]> {
      const replies: unknown[] = [];
      await buildResultRouter(orchestrator).route(message, {
        clientTag: "test:worktree-results",
        postMessage: (reply) => replies.push(reply),
      });
      return replies;
    }

    const stateReply = {
      type: MESSAGE_TYPES.WORKTREE_MANAGEMENT_STATE,
      state: worktreeState,
    };

    test("reports a two-way fast-forward sync with its request id", async () => {
      const replies = await routeWorktreeMessage(
        {
          syncNamedWorktree: async () => ({
            sourceBranch: "main",
            worktreeBranch: "feature",
            intoSource: {
              mergeOutcome: WORKTREE_MERGE_OUTCOMES.FAST_FORWARD,
            },
            intoWorktree: {
              mergeOutcome: WORKTREE_MERGE_OUTCOMES.FAST_FORWARD,
            },
          }),
        },
        {
          type: MESSAGE_TYPES.SYNC_NAMED_WORKTREE,
          worktreePath: "worktree",
          requestId: "req-sync",
        }
      );

      assert.deepStrictEqual(replies, [
        {
          type: MESSAGE_TYPES.WORKTREE_MANAGEMENT_ACTION_RESULT,
          requestId: "req-sync",
          success: true,
          message:
            'Worktree synced. "main": up to date — "feature": up to date',
        },
        stateReply,
      ]);
    });

    test("reports a partial sync without a request id and includes its error", async () => {
      const replies = await routeWorktreeMessage(
        {
          syncNamedWorktree: async () => ({
            sourceBranch: "main",
            worktreeBranch: "feature",
            intoSource: {
              mergeOutcome: WORKTREE_MERGE_OUTCOMES.CONFLICT,
              message: "source conflict",
            },
            intoWorktree: {
              mergeOutcome: WORKTREE_MERGE_OUTCOMES.FAST_FORWARD,
            },
          }),
        },
        {
          type: MESSAGE_TYPES.SYNC_NAMED_WORKTREE,
          worktreePath: "worktree",
        }
      );

      const resultMessage =
        'Worktree sync finished with issues. "main": source conflict — "feature": up to date';
      assert.deepStrictEqual(replies, [
        {
          type: MESSAGE_TYPES.WORKTREE_MANAGEMENT_ACTION_RESULT,
          success: false,
          message: resultMessage,
          error: resultMessage,
        },
        stateReply,
      ]);
    });

    test("reports a thrown sync failure even without a request id", async () => {
      const replies = await routeWorktreeMessage(
        {
          syncNamedWorktree: async () => {
            throw new Error("sync failed");
          },
        },
        {
          type: MESSAGE_TYPES.SYNC_NAMED_WORKTREE,
          worktreePath: "worktree",
        }
      );

      assert.deepStrictEqual(replies, [
        {
          type: MESSAGE_TYPES.WORKTREE_MANAGEMENT_ACTION_RESULT,
          success: false,
          message: "Worktree sync failed: sync failed",
          error: "Worktree sync failed: sync failed",
        },
        stateReply,
      ]);
    });

    test("reports an update merge commit with its request id", async () => {
      const replies = await routeWorktreeMessage(
        {
          updateNamedWorktreeFromSource: async () => ({
            mergeOutcome: WORKTREE_MERGE_OUTCOMES.MERGE_COMMIT,
          }),
        },
        {
          type: MESSAGE_TYPES.UPDATE_NAMED_WORKTREE_FROM_SOURCE,
          worktreePath: "worktree",
          requestId: "req-update",
        }
      );

      assert.deepStrictEqual(replies, [
        {
          type: MESSAGE_TYPES.WORKTREE_MANAGEMENT_ACTION_RESULT,
          requestId: "req-update",
          success: true,
          message: "Worktree updated from source. merge-commit",
        },
        stateReply,
      ]);
    });

    test("does not report a successful update without a request id", async () => {
      const replies = await routeWorktreeMessage(
        {
          updateNamedWorktreeFromSource: async () => ({
            mergeOutcome: WORKTREE_MERGE_OUTCOMES.MERGE_COMMIT,
          }),
        },
        {
          type: MESSAGE_TYPES.UPDATE_NAMED_WORKTREE_FROM_SOURCE,
          worktreePath: "worktree",
        }
      );

      assert.deepStrictEqual(replies, [stateReply]);
    });

    test("reports a blocked update with its error", async () => {
      const replies = await routeWorktreeMessage(
        {
          updateNamedWorktreeFromSource: async () => ({
            mergeOutcome: WORKTREE_MERGE_OUTCOMES.BLOCKED,
            message: "source branch changed",
          }),
        },
        {
          type: MESSAGE_TYPES.UPDATE_NAMED_WORKTREE_FROM_SOURCE,
          worktreePath: "worktree",
        }
      );

      const resultMessage =
        "Worktree update finished with issues. source branch changed";
      assert.deepStrictEqual(replies, [
        {
          type: MESSAGE_TYPES.WORKTREE_MANAGEMENT_ACTION_RESULT,
          success: false,
          message: resultMessage,
          error: resultMessage,
        },
        stateReply,
      ]);
    });
  });

  suite("exit idle terminals", () => {
    function buildExitRouter(exited: number, scopes: unknown[]) {
      return buildRouter({
        executeLoadedPromptFile: async () => {},
        exitIdleWorkflowTerminals: async (workflowKey?: string) => {
          scopes.push(workflowKey);
          return exited;
        },
        getWorktreeManagementState: async () => ({ entries: [] }),
      });
    }

    test("answers a worktree-panel request with a correlated result, then the fresh worktree state", async () => {
      const scopes: unknown[] = [];
      const replies: any[] = [];
      await buildExitRouter(1, scopes).route(
        {
          type: MESSAGE_TYPES.EXIT_IDLE_TERMINALS,
          workflowKey: "wf",
          requestId: "req-1",
        },
        { clientTag: "test:exit", postMessage: (reply) => replies.push(reply) }
      );

      assert.deepStrictEqual(scopes, ["wf"]);
      assert.deepStrictEqual(
        replies.map((reply) => reply.type),
        [
          MESSAGE_TYPES.WORKTREE_MANAGEMENT_ACTION_RESULT,
          MESSAGE_TYPES.WORKTREE_MANAGEMENT_STATE,
        ]
      );
      assert.strictEqual(replies[0].requestId, "req-1");
      assert.strictEqual(replies[0].success, true);
      assert.strictEqual(replies[0].message, "Exited 1 workflow terminal.");
    });

    test("answers a context-menu request with a toast, including when nothing was open", async () => {
      const scopes: unknown[] = [];
      const replies: any[] = [];
      await buildExitRouter(0, scopes).route(
        { type: MESSAGE_TYPES.EXIT_IDLE_TERMINALS },
        { clientTag: "test:exit", postMessage: (reply) => replies.push(reply) }
      );

      assert.deepStrictEqual(scopes, [undefined]);
      assert.strictEqual(replies[0].type, MESSAGE_TYPES.USER_FEEDBACK);
      assert.strictEqual(replies[0].severity, USER_FEEDBACK_SEVERITY.INFO);
      assert.strictEqual(
        replies[0].message,
        "No idle workflow has an open harness terminal."
      );
    });
  });

  test("replies with a typed unsupported result for every missing native capability", async () => {
    const panelReplies: unknown[] = [];
    const clientReplies: unknown[] = [];
    const router = buildRouter(
      undefined,
      (message) => panelReplies.push(message),
      undefined,
      { openWorkspaceTarget: async () => ({ status: "unsupported" }) }
    );
    const messages = [
      { type: MESSAGE_TYPES.SELECT_FILE },
      { type: MESSAGE_TYPES.APPEND_FILE },
      { type: MESSAGE_TYPES.EDIT_FILE },
      { type: MESSAGE_TYPES.SHOW_OUTPUT },
      { type: MESSAGE_TYPES.OPEN_GIT_CHANGE, ref: "HEAD" },
      { type: MESSAGE_TYPES.OPEN_WORKTREE, worktreePath: "worktree" },
      {
        type: MESSAGE_TYPES.VIEW_WORKTREE_DIFF,
        sourceCheckoutRoot: "root",
        baseCommit: "base",
        branchName: "branch",
      },
      {
        type: MESSAGE_TYPES.EXPORT_CONTENT_PREVIEW,
        content: "diff",
        language: "diff",
      },
      { type: MESSAGE_TYPES.OPEN_VSCODE_MCP_BROWSER },
      {
        type: MESSAGE_TYPES.EXECUTE_VSCODE_COMMAND,
        command: VSCODE_COMMANDS.ACTIVATE_OFFLINE_PRO,
      },
      { type: MESSAGE_TYPES.RELOAD_WINDOW },
      { type: MESSAGE_TYPES.OPEN_WORKTREE_OWNER, stateRoot: "owner" },
      {
        type: MESSAGE_TYPES.OPEN_WORKSPACE_FOLDER,
        picker: WORKSPACE_FOLDER_PICKERS.BROWSE,
      },
    ];

    for (const message of messages) {
      await router.route(message, {
        clientTag: "browser:7",
        postMessage: (reply) => clientReplies.push(reply),
      });
    }

    assert.deepStrictEqual(
      clientReplies,
      [
        DASHBOARD_HOST_ACTIONS.SELECT_FILE,
        DASHBOARD_HOST_ACTIONS.APPEND_FILE,
        DASHBOARD_HOST_ACTIONS.EDIT_FILE,
        DASHBOARD_HOST_ACTIONS.SHOW_OUTPUT,
        DASHBOARD_HOST_ACTIONS.OPEN_GIT_CHANGE,
        DASHBOARD_HOST_ACTIONS.OPEN_WORKTREE,
        DASHBOARD_HOST_ACTIONS.VIEW_WORKTREE_DIFF,
        DASHBOARD_HOST_ACTIONS.EXPORT_CONTENT_PREVIEW,
        DASHBOARD_HOST_ACTIONS.OPEN_VSCODE_MCP_BROWSER,
        DASHBOARD_HOST_ACTIONS.ACTIVATE_OFFLINE_PRO,
        DASHBOARD_HOST_ACTIONS.RELOAD_WINDOW,
        DASHBOARD_HOST_ACTIONS.OPEN_WORKTREE_OWNER,
        DASHBOARD_HOST_ACTIONS.OPEN_WORKSPACE_FOLDER,
      ].map((action) => ({
        type: MESSAGE_TYPES.DASHBOARD_HOST_ACTION_RESULT,
        action,
        status: DASHBOARD_ACTION_RESULT_STATUSES.UNSUPPORTED,
        message: undefined,
      }))
    );
    assert.deepStrictEqual(panelReplies, []);
  });

  test("forwards native messages to the matching host actions", async () => {
    const calls: unknown[][] = [];
    const actions: DashboardHostActions = {
      openWorkspaceTarget: async (target) => {
        calls.push(["openWorkspaceTarget", target]);
        return { status: "opened" };
      },
      openContentPreview: async (content) => {
        calls.push(["openContentPreview", content]);
        return { status: "opened" };
      },
      selectWorkspacePath: async (request) => {
        calls.push(["selectWorkspacePath", request]);
        return undefined;
      },
      revealOutput: async () => {
        calls.push(["revealOutput"]);
      },
      openFolderWindow: async (path) => {
        calls.push(["openFolderWindow", path]);
        return { status: "opened" };
      },
      pickWorkspaceFolder: async (picker) => {
        calls.push(["pickWorkspaceFolder", picker]);
        return { status: "opened" };
      },
      openGitDiff: async (request) => {
        calls.push(["openGitDiff", request]);
        return { status: "opened" };
      },
      browseMcpGallery: async () => {
        calls.push(["browseMcpGallery"]);
      },
      reloadHost: async () => {
        calls.push(["reloadHost"]);
      },
    };
    const router = buildRouter(
      { getCurrentPromptFilePathForClient: () => "current.yaml" },
      () => {},
      undefined,
      actions,
      () => [{ name: "root", fsPath: process.cwd() }]
    );
    await router.route({ type: MESSAGE_TYPES.SELECT_FILE });
    await router.route({ type: MESSAGE_TYPES.APPEND_FILE });
    await router.route({ type: MESSAGE_TYPES.EDIT_FILE });
    await router.route({ type: MESSAGE_TYPES.SHOW_OUTPUT });
    await router.route({ type: MESSAGE_TYPES.OPEN_GIT_CHANGE, ref: "HEAD" });
    await router.route({
      type: MESSAGE_TYPES.OPEN_WORKTREE,
      worktreePath: "wt",
    });
    await router.route({
      type: MESSAGE_TYPES.VIEW_WORKTREE_DIFF,
      sourceCheckoutRoot: "root",
      baseCommit: "base",
      branchName: "branch",
    });
    await router.route({
      type: MESSAGE_TYPES.EXPORT_CONTENT_PREVIEW,
      content: "text",
      language: "markdown",
    });
    await router.route({ type: MESSAGE_TYPES.OPEN_VSCODE_MCP_BROWSER });
    await router.route({
      type: MESSAGE_TYPES.EXECUTE_VSCODE_COMMAND,
      command: VSCODE_COMMANDS.ACTIVATE_OFFLINE_PRO,
    });
    await router.route({ type: MESSAGE_TYPES.RELOAD_WINDOW });
    await router.route({
      type: MESSAGE_TYPES.OPEN_WORKTREE_OWNER,
      stateRoot: "owner",
    });
    await router.route({
      type: MESSAGE_TYPES.OPEN_WORKSPACE_FOLDER,
      picker: WORKSPACE_FOLDER_PICKERS.RECENT,
    });

    assert.deepStrictEqual(calls, [
      [
        "selectWorkspacePath",
        {
          kind: PATH_SELECTION_KINDS.FILE,
          title: PATH_SELECTION_TITLES.LOAD_WORKFLOW,
        },
      ],
      [
        "selectWorkspacePath",
        {
          kind: PATH_SELECTION_KINDS.FILE,
          title: PATH_SELECTION_TITLES.APPEND_WORKFLOW,
        },
      ],
      ["openWorkspaceTarget", { path: "current.yaml" }],
      ["revealOutput"],
      [
        "openGitDiff",
        { kind: "change", workspaceRoot: process.cwd(), ref: "HEAD" },
      ],
      ["openFolderWindow", "wt"],
      [
        "openGitDiff",
        {
          kind: "worktree",
          sourceCheckoutRoot: "root",
          baseCommit: "base",
          branchName: "branch",
        },
      ],
      ["openContentPreview", { content: "text", language: "markdown" }],
      ["browseMcpGallery"],
      [
        "selectWorkspacePath",
        {
          kind: PATH_SELECTION_KINDS.FILE,
          title: PATH_SELECTION_TITLES.IMPORT_OFFLINE_LICENSE,
          openLabel: PATH_SELECTION_TITLES.IMPORT_OFFLINE_LICENSE,
          fileExtensions: ["license", "txt", "json", "lic", "*"],
        },
      ],
      ["reloadHost"],
      ["openFolderWindow", "owner"],
      ["pickWorkspaceFolder", WORKSPACE_FOLDER_PICKERS.RECENT],
    ]);
  });
});

suite("DashboardMessageRouter — client workflow file paths", () => {
  test("LOAD_WORKFLOW resolves a workspace-relative path to an absolute one", async () => {
    const loaded: string[] = [];
    const router = buildRouter({
      loadPromptFileForClient: async (filePath: string) => {
        loaded.push(filePath);
      },
    });

    await router.route({
      type: MESSAGE_TYPES.LOAD_WORKFLOW,
      filePath: "manual-test/pass-retry-test.ctrlyoke.json",
    });

    assert.strictEqual(loaded.length, 1, "the file should have been loaded");
    assert.ok(
      path.isAbsolute(loaded[0]),
      `a relative payload must be resolved before loading, got "${loaded[0]}"`
    );
    assert.ok(
      loaded[0]
        .replace(/\\/g, "/")
        .endsWith("manual-test/pass-retry-test.ctrlyoke.json"),
      `resolution must preserve the requested file, got "${loaded[0]}"`
    );
  });

  test("OPEN_WEB_LINK opens web addresses for the panel only", async () => {
    const opened: string[] = [];
    const router = buildRouter(undefined, undefined, undefined, {
      openWorkspaceTarget: async () => ({ status: "unsupported" }),
      openWebLink: (href) => {
        opened.push(href);
        // An unanswered trust prompt must not hold up the route queue.
        return new Promise(() => {});
      },
    });
    const open = (href: unknown, clientTag?: string) =>
      router.route(
        { type: MESSAGE_TYPES.OPEN_WEB_LINK, href },
        clientTag ? { clientTag, postMessage: () => {} } : undefined
      );

    await open("https://example.com/a?b=c%20d");
    await open("mailto:me@example.com");
    await open("command:workbench.action.quit");
    await open("file:///etc/passwd");
    await open(undefined);
    await open("https://browser.example", "browser:1");

    assert.deepStrictEqual(opened, [
      "https://example.com/a?b=c%20d",
      "mailto:me@example.com",
    ]);
  });

  test("RELOAD_WINDOW delegates to the injected host action", async () => {
    let reloaded = false;
    await buildRouter(undefined, undefined, undefined, {
      openWorkspaceTarget: async () => ({ status: "unsupported" }),
      reloadHost: async () => {
        reloaded = true;
      },
    }).route({ type: MESSAGE_TYPES.RELOAD_WINDOW });

    assert.strictEqual(reloaded, true);
  });

  test("APPEND_FILE resolves a workspace-relative path to an absolute one", async () => {
    const appended: string[] = [];
    const router = buildRouter({
      appendFromFileForClient: async (_mutation: unknown, filePath: string) => {
        appended.push(filePath);
      },
    });

    await router.route({
      type: MESSAGE_TYPES.APPEND_FILE,
      filePath: "manual-test/pass-retry-test.ctrlyoke.json",
    });

    assert.strictEqual(appended.length, 1, "the file should have been queued");
    assert.ok(
      path.isAbsolute(appended[0]),
      `a relative payload must be resolved before queueing, got "${appended[0]}"`
    );
    assert.ok(
      appended[0]
        .replace(/\\/g, "/")
        .endsWith("manual-test/pass-retry-test.ctrlyoke.json"),
      `resolution must preserve the requested file, got "${appended[0]}"`
    );
  });

  test("an absolute path is passed through unchanged by both handlers", async () => {
    const absolute = path.join(
      path.sep === "\\" ? "C:\\tmp" : "/tmp",
      "flows",
      "example.ctrlyoke.yaml"
    );
    const seen: string[] = [];
    const router = buildRouter({
      loadPromptFileForClient: async (filePath: string) => {
        seen.push(filePath);
      },
      appendFromFileForClient: async (_mutation: unknown, filePath: string) => {
        seen.push(filePath);
      },
    });

    await router.route({
      type: MESSAGE_TYPES.LOAD_WORKFLOW,
      filePath: absolute,
    });
    await router.route({
      type: MESSAGE_TYPES.APPEND_FILE,
      filePath: absolute,
    });

    assert.deepStrictEqual(
      seen,
      [absolute, absolute],
      "an already-absolute path must not be rewritten"
    );
  });

  type AppendCall = [unknown, string, string, unknown, unknown];
  function appendRecorder(calls: AppendCall[], failWith?: Error) {
    return {
      appendFromFileForClient: async (
        mutation: unknown,
        filePath: string,
        clientId: string,
        position: unknown,
        appendMode: unknown
      ) => {
        calls.push([mutation, filePath, clientId, position, appendMode]);
        if (failWith) throw failWith;
      },
      publishViewIdentityToViewers: async () => null,
    };
  }

  test("APPEND_FILE forwards appendMode and position with the mutation", async () => {
    const calls: AppendCall[] = [];
    const router = buildRouter(appendRecorder(calls));
    const mutation = {
      address: {
        workflowKey: "wf",
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: "run-1",
      },
      expectedDefinitionRevision: 3,
      expectedDescriptorRevision: 4,
    };

    await router.route({
      type: MESSAGE_TYPES.APPEND_FILE,
      filePath: path.resolve("flows/child.ctrlyoke.yaml"),
      mutation,
      appendMode: APPEND_MODES.SUB_WORKFLOW,
      position: QUEUE_POSITION.PARALLEL_WITH_CURRENT,
    });
    await router.route({
      type: MESSAGE_TYPES.APPEND_FILE,
      filePath: path.resolve("flows/inline.ctrlyoke.yaml"),
    });

    assert.deepStrictEqual(
      calls.map(([m, , , position, appendMode]) => [m, position, appendMode]),
      [
        [
          mutation,
          QUEUE_POSITION.PARALLEL_WITH_CURRENT,
          APPEND_MODES.SUB_WORKFLOW,
        ],
        [undefined, QUEUE_POSITION.END, APPEND_MODES.STEPS],
      ]
    );
  });

  test("APPEND_FILE without a path forwards appendMode, position and mutation after the picker", async () => {
    const calls: AppendCall[] = [];
    const picked = path.resolve("flows/picked.ctrlyoke.yaml");
    const router = buildRouter(appendRecorder(calls), () => {}, undefined, {
      openWorkspaceTarget: async () => ({ status: "unsupported" }),
      selectWorkspacePath: async () => picked,
    });
    const mutation = {
      address: { workflowKey: "wf", kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT },
      expectedDefinitionRevision: 1,
      expectedDescriptorRevision: 1,
    };

    await router.route({
      type: MESSAGE_TYPES.APPEND_FILE,
      mutation,
      appendMode: APPEND_MODES.SUB_WORKFLOW,
      position: QUEUE_POSITION.NEXT,
    });
    await router.route({ type: MESSAGE_TYPES.APPEND_FILE, mutation });

    assert.deepStrictEqual(calls, [
      [
        mutation,
        picked,
        PANEL_CLIENT_ID,
        QUEUE_POSITION.NEXT,
        APPEND_MODES.SUB_WORKFLOW,
      ],
      // Steps mode carries the viewed address too, like the hosted modal.
      [
        mutation,
        picked,
        PANEL_CLIENT_ID,
        QUEUE_POSITION.END,
        APPEND_MODES.STEPS,
      ],
    ]);
  });

  test("APPEND_FILE reports a refused sub-workflow queue to the client instead of throwing", async () => {
    const calls: AppendCall[] = [];
    const replies: { type?: string; action?: string; error?: string }[] = [];
    const router = buildRouter(
      appendRecorder(calls, new Error("Parallel width is 1."))
    );

    await router.route(
      {
        type: MESSAGE_TYPES.APPEND_FILE,
        filePath: path.resolve("flows/child.ctrlyoke.yaml"),
        appendMode: APPEND_MODES.SUB_WORKFLOW,
        position: QUEUE_POSITION.PARALLEL_WITH_CURRENT,
      },
      { clientTag: "browser:3", postMessage: (reply) => replies.push(reply) }
    );

    const failure = replies.find(
      (reply) => reply.type === MESSAGE_TYPES.WORKFLOW_ACTION_FAILED
    );
    assert.ok(failure, "the refusal must reach the client");
    assert.strictEqual(
      failure.action,
      "run the workflow alongside the current step"
    );
    assert.match(failure.error ?? "", /Parallel width is 1/);
  });

  test("APPEND_INLINE_SUB_WORKFLOW forwards the definition, position, mutation and a checked copy source", async () => {
    const calls: unknown[][] = [];
    const router = buildRouter({
      appendInlineSubWorkflowForClient: async (...args: unknown[]) => {
        calls.push(args);
      },
    });
    const mutation = {
      address: {
        workflowKey: "wf",
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: "run-1",
      },
      expectedDefinitionRevision: 3,
      expectedDescriptorRevision: 4,
    };
    const definition = { name: "Copied", steps: [{ prompt: "a" }] };
    const inlineCopy = {
      action: INLINE_COPY_PROVENANCE_ACTIONS.RECORD,
      source: {
        kind: INLINE_COPY_REQUEST_SOURCE_KINDS.LINEAGE,
        workflowKey: "wf-source",
      },
    };

    await router.route({
      type: MESSAGE_TYPES.APPEND_INLINE_SUB_WORKFLOW,
      definition,
      position: QUEUE_POSITION.NEXT,
      mutation,
      inlineCopy,
    });
    // A malformed copy source is dropped, never a reason to refuse.
    await router.route({
      type: MESSAGE_TYPES.APPEND_INLINE_SUB_WORKFLOW,
      definition,
      position: QUEUE_POSITION.END,
      inlineCopy: { action: "record", source: { kind: "nope" } },
    });

    assert.deepStrictEqual(calls, [
      [mutation, definition, PANEL_CLIENT_ID, QUEUE_POSITION.NEXT, inlineCopy],
      [undefined, definition, PANEL_CLIENT_ID, QUEUE_POSITION.END, undefined],
    ]);
  });

  test("APPEND_INLINE_SUB_WORKFLOW reports a refusal to the client instead of throwing", async () => {
    const replies: { type?: string; action?: string; error?: string }[] = [];
    const router = buildRouter({
      appendInlineSubWorkflowForClient: async () => {
        throw new Error("Cannot queue the workflow: nothing was queued.");
      },
    });

    await router.route(
      {
        type: MESSAGE_TYPES.APPEND_INLINE_SUB_WORKFLOW,
        definition: { steps: [] },
        position: QUEUE_POSITION.PARALLEL_WITH_CURRENT,
      },
      { clientTag: "browser:3", postMessage: (reply) => replies.push(reply) }
    );

    const failure = replies.find(
      (reply) => reply.type === MESSAGE_TYPES.WORKFLOW_ACTION_FAILED
    );
    assert.ok(failure, "the refusal must reach the client");
    assert.strictEqual(
      failure.action,
      "run the workflow alongside the current step"
    );
    assert.match(failure.error ?? "", /nothing was queued/);
  });

  test("APPEND_FILE refuses steps parallelWithCurrent on both branches, before the picker opens", async () => {
    const calls: AppendCall[] = [];
    const replies: { type?: string; action?: string; error?: string }[] = [];
    let picked = 0;
    const router = buildRouter(appendRecorder(calls), () => {}, undefined, {
      openWorkspaceTarget: async () => ({ status: "unsupported" }),
      selectWorkspacePath: async () => {
        picked += 1;
        return path.resolve("flows/picked.ctrlyoke.yaml");
      },
    });

    for (const extra of [
      {},
      { filePath: path.resolve("flows/child.ctrlyoke.yaml") },
    ]) {
      await router.route(
        {
          type: MESSAGE_TYPES.APPEND_FILE,
          appendMode: APPEND_MODES.STEPS,
          position: QUEUE_POSITION.PARALLEL_WITH_CURRENT,
          ...extra,
        },
        { clientTag: "browser:3", postMessage: (reply) => replies.push(reply) }
      );
    }

    assert.strictEqual(calls.length, 0);
    assert.strictEqual(picked, 0, "no file is asked for");
    const failures = replies.filter(
      (reply) => reply.type === MESSAGE_TYPES.WORKFLOW_ACTION_FAILED
    );
    assert.strictEqual(failures.length, 2);
    for (const failure of failures) {
      assert.strictEqual(
        failure.action,
        "run the workflow alongside the current step"
      );
      assert.strictEqual(failure.error, STEPS_PARALLEL_APPEND_REFUSAL);
    }
  });

  test("APPEND_FILE refuses an unknown append mode or position without queueing", async () => {
    const calls: AppendCall[] = [];
    const replies: { type?: string }[] = [];
    const router = buildRouter(appendRecorder(calls));

    for (const extra of [{ appendMode: "nested" }, { position: "sideways" }]) {
      await router.route(
        {
          type: MESSAGE_TYPES.APPEND_FILE,
          filePath: path.resolve("flows/child.ctrlyoke.yaml"),
          ...extra,
        },
        { clientTag: "browser:3", postMessage: (reply) => replies.push(reply) }
      );
    }

    assert.strictEqual(calls.length, 0);
    assert.strictEqual(
      replies.filter(
        (reply) => reply.type === MESSAGE_TYPES.WORKFLOW_ACTION_FAILED
      ).length,
      2
    );
  });
});

suite("DashboardMessageRouter — new workflow failure feedback", () => {
  test("restores the draft and emits a warning when starting a new workflow fails", async () => {
    const messages: unknown[] = [];
    const router = buildRouter(
      {
        runInNewWorkflowForClient: async () => {
          throw new Error("harness unavailable");
        },
      },
      (message) => messages.push(message)
    );

    await router.route({
      type: MESSAGE_TYPES.RUN_IN_NEW_WORKFLOW,
      text: "new workflow draft",
    });
    await new Promise<void>((resolve) => setImmediate(resolve));

    assert.deepStrictEqual(messages, [
      {
        type: MESSAGE_TYPES.EXECUTE_PROMPT_ERROR,
        text: "new workflow draft",
      },
      {
        type: MESSAGE_TYPES.USER_FEEDBACK,
        id: messages[1] && (messages[1] as { id: string }).id,
        severity: USER_FEEDBACK_SEVERITY.WARNING,
        message: "harness unavailable",
      },
    ]);
  });
});

suite("DashboardMessageRouter — native feedback", () => {
  test("delegates each severity to the existing VS Code feedback sink", async () => {
    const calls: string[] = [];
    const sink = new VsCodeUserFeedbackSink({
      showInformationMessage: () => calls.push("info"),
      showWarningMessage: () => calls.push("warning"),
      showErrorMessage: () => calls.push("error"),
    });
    const router = new DashboardMessageRouter(
      () => {},
      { sendWorkflowPropertiesToSettings: async () => {} } as any,
      {} as any,
      () => undefined,
      {} as any,
      {
        handleClearWorkflow: async () => {},
        updateWorkflowName: () => {},
        handleNativeFeedback: (feedback) => sink.notify(feedback),
      }
    );

    for (const [severity, expectedApi] of [
      [USER_FEEDBACK_SEVERITY.INFO, "info"],
      [USER_FEEDBACK_SEVERITY.SUCCESS, "info"],
      [USER_FEEDBACK_SEVERITY.WARNING, "warning"],
      [USER_FEEDBACK_SEVERITY.ERROR, "error"],
    ] as const) {
      await router.route({
        type: MESSAGE_TYPES.SHOW_NATIVE_FEEDBACK,
        severity,
        message: "Feedback",
        detail: "More detail",
      });
      assert.strictEqual(calls.at(-1), expectedApi);
    }
  });

  test("ignores malformed feedback payloads", async () => {
    const received: unknown[] = [];
    const router = new DashboardMessageRouter(
      () => {},
      { sendWorkflowPropertiesToSettings: async () => {} } as any,
      {} as any,
      () => undefined,
      {} as any,
      {
        handleClearWorkflow: async () => {},
        updateWorkflowName: () => {},
        handleNativeFeedback: (feedback) => received.push(feedback),
      }
    );

    await router.route({
      type: MESSAGE_TYPES.SHOW_NATIVE_FEEDBACK,
      severity: "unknown",
      message: "Feedback",
    });
    await router.route({
      type: MESSAGE_TYPES.SHOW_NATIVE_FEEDBACK,
      severity: USER_FEEDBACK_SEVERITY.INFO,
      message: 42,
    });

    assert.deepStrictEqual(received, []);
  });
});

suite("DashboardMessageRouter — statusline tracking", () => {
  test("forwards the typed disable request for both supported harnesses", async () => {
    const received: Array<{
      harnessId: string;
      restoreCustomCommand: boolean;
      postMessage: (message: unknown) => void;
    }> = [];
    const sentinelPostMessage = () => {};
    const settingsSync = {
      sendWorkflowPropertiesToSettings: async () => {},
      handleDisableStatusLineTracking: async (
        request: {
          harnessId: string;
          restoreCustomCommand: boolean;
        },
        postMessage: (message: unknown) => void
      ) => {
        received.push({ ...request, postMessage });
      },
    } as any;
    const router = new DashboardMessageRouter(
      () => {},
      settingsSync,
      {} as any,
      () => undefined,
      {} as any,
      { handleClearWorkflow: async () => {}, updateWorkflowName: () => {} }
    );

    for (const harnessId of [
      HARNESS_IDS.CLAUDE_CLI,
      HARNESS_IDS.ANTIGRAVITY_CLI,
    ]) {
      await router.route(
        {
          type: MESSAGE_TYPES.DISABLE_STATUS_LINE_TRACKING,
          harnessId,
          restoreCustomCommand: true,
        },
        { postMessage: sentinelPostMessage }
      );
    }

    assert.deepStrictEqual(
      received.map(({ harnessId, restoreCustomCommand, postMessage }) => ({
        harnessId,
        restoreCustomCommand,
        postMessage,
      })),
      [
        {
          harnessId: HARNESS_IDS.CLAUDE_CLI,
          restoreCustomCommand: true,
          postMessage: sentinelPostMessage,
        },
        {
          harnessId: HARNESS_IDS.ANTIGRAVITY_CLI,
          restoreCustomCommand: true,
          postMessage: sentinelPostMessage,
        },
      ]
    );
  });

  test("reloads full settings after saving template variable defaults", async () => {
    const calls: string[] = [];
    const postMessage = () => {};
    const router = new DashboardMessageRouter(
      () => {},
      {
        sendWorkflowPropertiesToSettings: async () => {},
        handleGlobalSettingsLoadRequest: async (pm: unknown) => {
          assert.strictEqual(pm, postMessage);
          calls.push("load");
        },
      } as any,
      {
        handleSetTemplateVariableDefaults: async () => {
          calls.push("write");
        },
      } as any,
      () => undefined,
      {} as any,
      { handleClearWorkflow: async () => {}, updateWorkflowName: () => {} }
    );

    await router.route(
      {
        type: MESSAGE_TYPES.SET_TEMPLATE_VARIABLE_DEFAULTS,
        templateId: "bug-hunt-loop",
        values: { testCommand: null },
        scope: SETTING_SCOPES.USER,
      },
      { postMessage }
    );

    assert.deepStrictEqual(calls, ["write", "load"]);
  });

  test("rejects unsupported harness ids before dispatch", async () => {
    let calls = 0;
    const router = new DashboardMessageRouter(
      () => {},
      {
        sendWorkflowPropertiesToSettings: async () => {},
        handleDisableStatusLineTracking: async () => {
          calls++;
        },
      } as any,
      {} as any,
      () => undefined,
      {} as any,
      { handleClearWorkflow: async () => {}, updateWorkflowName: () => {} }
    );

    await router.route({
      type: MESSAGE_TYPES.DISABLE_STATUS_LINE_TRACKING,
      harnessId: HARNESS_IDS.CODEX_CLI,
      restoreCustomCommand: false,
    });

    assert.strictEqual(calls, 0);
  });
});

suite("DashboardMessageRouter — end-condition script creation", () => {
  test("delegates to the evaluator and replies only to the initiating client", async () => {
    const created: string[] = [];
    const panelMessages: unknown[] = [];
    const browserMessages: unknown[] = [];
    const router = buildRouter(
      {
        createSampleScript: async (scriptType: string, scriptName: string) => {
          created.push(`${scriptType}:${scriptName}`);
          return ".ctrlyoke/scripts/check_condition.js";
        },
      },
      (message) => panelMessages.push(message)
    );

    await router.route(
      {
        type: MESSAGE_TYPES.CREATE_END_CONDITION_SCRIPT,
        requestId: "create-1",
        scriptType: END_CONDITION_SCRIPT_TYPES.JAVASCRIPT,
        scriptName: "custom-check.js",
      },
      {
        clientTag: "browser:1",
        postMessage: (message: unknown) => browserMessages.push(message),
      }
    );

    assert.deepStrictEqual(created, [
      `${END_CONDITION_SCRIPT_TYPES.JAVASCRIPT}:custom-check.js`,
    ]);
    assert.deepStrictEqual(browserMessages, [
      {
        type: MESSAGE_TYPES.END_CONDITION_SCRIPT_CREATED,
        requestId: "create-1",
        scriptPath: ".ctrlyoke/scripts/check_condition.js",
      },
    ]);
    assert.deepStrictEqual(panelMessages, []);
  });

  test("returns a typed, scoped failure when generation fails", async () => {
    const panelMessages: unknown[] = [];
    const browserMessages: unknown[] = [];
    const router = buildRouter(
      {
        createSampleScript: async () => {
          throw new Error("permission denied");
        },
      },
      (message) => panelMessages.push(message)
    );

    await router.route(
      {
        type: MESSAGE_TYPES.CREATE_END_CONDITION_SCRIPT,
        requestId: "create-2",
        scriptType: END_CONDITION_SCRIPT_TYPES.PYTHON,
      },
      {
        clientTag: "browser:2",
        postMessage: (message: unknown) => browserMessages.push(message),
      }
    );

    assert.deepStrictEqual(browserMessages, [
      {
        type: MESSAGE_TYPES.END_CONDITION_SCRIPT_CREATION_FAILED,
        requestId: "create-2",
        error: "permission denied",
      },
    ]);
    assert.deepStrictEqual(panelMessages, []);
  });
});

suite("DashboardMessageRouter — harness detection retry", () => {
  test("routes queued messages while detection retry is pending", async () => {
    const retryPending = deferred<HarnessId[]>();
    const panelMessages: unknown[] = [];
    const browserMessages: unknown[] = [];
    const router = buildRouter(
      {
        retryHarnessDetection: () => retryPending.promise,
        getWorkspaceStatsService: () => ({
          getSnapshot: async () => ({ workflowCount: 1 }),
        }),
        refreshWorkspaceStats: async () => undefined,
      },
      (message) => panelMessages.push(message)
    );

    const retryRoute = router.route(
      {
        type: MESSAGE_TYPES.RETRY_HARNESS_DETECTION,
        requestId: "retry-pending",
      },
      {
        clientTag: "browser:retry-pending",
        postMessage: (message: unknown) => browserMessages.push(message),
      }
    );
    await router.route({ type: MESSAGE_TYPES.REQUEST_WORKSPACE_STATS });

    assert.deepStrictEqual(panelMessages, [
      {
        type: MESSAGE_TYPES.WORKSPACE_STATS_UPDATED,
        snapshot: { workflowCount: 1 },
      },
    ]);
    retryPending.resolve([HARNESS_IDS.CLAUDE_CLI]);
    await retryRoute;
  });

  test("retries detection and replies only to the initiating client", async () => {
    const panelMessages: unknown[] = [];
    const browserMessages: unknown[] = [];
    let retryCount = 0;
    const router = buildRouter(
      {
        retryHarnessDetection: async () => {
          retryCount += 1;
          return [HARNESS_IDS.CLAUDE_CLI];
        },
      },
      (message) => panelMessages.push(message)
    );

    await router.route(
      {
        type: MESSAGE_TYPES.RETRY_HARNESS_DETECTION,
        requestId: "retry-1",
      },
      {
        clientTag: "browser:retry",
        postMessage: (message: unknown) => browserMessages.push(message),
      }
    );

    assert.strictEqual(retryCount, 1);
    assert.deepStrictEqual(browserMessages, [
      {
        type: MESSAGE_TYPES.HARNESS_DETECTION_RETRY_RESULT,
        requestId: "retry-1",
        success: true,
        availableHarnesses: [HARNESS_IDS.CLAUDE_CLI],
      },
    ]);
    assert.deepStrictEqual(panelMessages, []);
  });
});

suite("DashboardMessageRouter — workspace statistics", () => {
  const snapshot = { workflowCount: 2 } as any;

  function makeStatsRouter(emitted: unknown[], calls: string[]) {
    return new DashboardMessageRouter(
      (message: unknown) => emitted.push(message),
      { sendWorkflowPropertiesToSettings: async () => {} } as any,
      {} as any,
      () =>
        ({
          getWorkspaceStatsService: () => ({
            getSnapshot: async () => {
              calls.push("getSnapshot");
              return snapshot;
            },
          }),
          refreshWorkspaceStats: async () => {
            calls.push("refreshWorkspaceStats");
            return snapshot;
          },
        }) as any,
      {} as any,
      { handleClearWorkflow: async () => {}, updateWorkflowName: () => {} }
    );
  }

  test("returns the cached snapshot and starts a background refresh", async () => {
    const emitted: unknown[] = [];
    const calls: string[] = [];
    const router = makeStatsRouter(emitted, calls);

    await router.route({ type: MESSAGE_TYPES.REQUEST_WORKSPACE_STATS });

    assert.deepStrictEqual(emitted[0], {
      type: MESSAGE_TYPES.WORKSPACE_STATS_UPDATED,
      snapshot,
    });
    assert.deepStrictEqual(calls, ["getSnapshot", "refreshWorkspaceStats"]);
  });

  test("awaits an explicit stats refresh", async () => {
    const emitted: unknown[] = [];
    const calls: string[] = [];
    const router = makeStatsRouter(emitted, calls);

    await router.route({ type: MESSAGE_TYPES.REFRESH_WORKSPACE_STATS });

    assert.deepStrictEqual(emitted[0], {
      type: MESSAGE_TYPES.WORKSPACE_STATS_UPDATED,
      snapshot,
    });
    assert.deepStrictEqual(calls, ["refreshWorkspaceStats"]);
  });
});

suite("DashboardMessageRouter — workflow variant delivery", () => {
  const originalCreateWorkflowVariant =
    WorkflowVariantService.prototype.createWorkflowVariant;

  teardown(() => {
    WorkflowVariantService.prototype.createWorkflowVariant =
      originalCreateWorkflowVariant;
  });

  function variantMessage(requestId: string) {
    return {
      type: MESSAGE_TYPES.CREATE_WORKFLOW_VARIANT,
      requestId,
      source: { workflowKey: "source-workflow", kind: "draft" as const },
      workflowName: "Variant",
    };
  }

  test("creates once and replays the same reply to identical same-client retries", async () => {
    let createCount = 0;
    WorkflowVariantService.prototype.createWorkflowVariant = async () => {
      createCount += 1;
      return {
        workflowKey: "created-workflow" as never,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
      };
    };
    const browserMessages: unknown[] = [];
    const otherClientMessages: unknown[] = [];
    const router = buildRouter(undefined, (reply) =>
      otherClientMessages.push(reply)
    );
    const message = variantMessage("duplicate-1");

    await Promise.all([
      router.route(message, {
        clientTag: "browser:one",
        postMessage: (reply) => browserMessages.push(reply),
      }),
      router.route(
        { ...message },
        {
          clientTag: "browser:one",
          postMessage: (reply) => browserMessages.push(reply),
        }
      ),
    ]);

    assert.strictEqual(createCount, 1);
    assert.strictEqual(browserMessages.length, 2);
    assert.deepStrictEqual(browserMessages[1], browserMessages[0]);
    assert.strictEqual(
      otherClientMessages.length,
      0,
      "variant replies must not be broadcast to another client"
    );
  });

  test("allows different request ids to create independently", async () => {
    let createCount = 0;
    WorkflowVariantService.prototype.createWorkflowVariant = async () => ({
      workflowKey: `created-${++createCount}` as never,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
    });
    const messages: unknown[] = [];
    const router = buildRouter(undefined);

    await router.route(variantMessage("duplicate-a"), {
      clientTag: "browser:one",
      postMessage: (reply) => messages.push(reply),
    });
    await router.route(variantMessage("duplicate-b"), {
      clientTag: "browser:one",
      postMessage: (reply) => messages.push(reply),
    });

    assert.strictEqual(createCount, 2);
    assert.notDeepStrictEqual(messages[0], messages[1]);
  });

  test("replays a failed result without retrying creation", async () => {
    let createCount = 0;
    WorkflowVariantService.prototype.createWorkflowVariant = async () => {
      createCount += 1;
      throw new Error("creation failed");
    };
    const messages: unknown[] = [];
    const router = buildRouter(undefined);
    const message = variantMessage("failed-1");

    await router.route(message, {
      clientTag: "browser:one",
      postMessage: (reply) => messages.push(reply),
    });
    await router.route(
      { ...message },
      {
        clientTag: "browser:one",
        postMessage: (reply) => messages.push(reply),
      }
    );

    assert.strictEqual(createCount, 1);
    assert.deepStrictEqual(messages[1], messages[0]);
    assert.strictEqual(
      (messages[0] as any).type,
      MESSAGE_TYPES.WORKFLOW_VARIANT_FAILED
    );
  });
});

/**
 * A run-view request the client never gets an answer to is not merely a lost
 * click: while it is outstanding the client suppresses every *requestless*
 * RUN_VIEW_LOADED, so definition mutations from other clients, draft→run
 * promotions, and rewind invalidations all stop landing — and a cross-lineage
 * switch leaves the interaction-blocking WorkflowSwitchOverlay on top of that.
 * Every LOAD_RUN_VIEW must therefore terminate in a reply carrying its
 * requestId, including the paths that decline to do any work.
 */
suite(
  "DashboardMessageRouter — LOAD_RUN_VIEW always answers its requestId",
  () => {
    test("joins a duplicate in-flight requestId for the same client", async () => {
      let resolveLoad!: () => void;
      const loadGate = new Promise<void>((resolve) => {
        resolveLoad = resolve;
      });
      let loadCount = 0;
      const router = new DashboardMessageRouter(
        () => {},
        { sendWorkflowPropertiesToSettings: async () => {} } as any,
        {} as any,
        () =>
          ({
            loadRunViewForClient: async () => {
              loadCount++;
              await loadGate;
            },
            publishViewIdentityToViewers: async () => undefined,
          }) as any,
        {} as any,
        { handleClearWorkflow: async () => {}, updateWorkflowName: () => {} }
      );
      const message = {
        type: MESSAGE_TYPES.LOAD_RUN_VIEW,
        address: {
          workflowKey: "workflow-a",
          kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
          runRef: "run-2026-01-01T00-00-00-000Z",
        },
        requestId: "run-view-duplicate",
      };

      const first = router.route(message, { clientTag: "browser:1" });
      const duplicate = router.route(message, { clientTag: "browser:1" });
      await Promise.resolve();
      assert.strictEqual(loadCount, 1);
      resolveLoad();
      await Promise.all([first, duplicate]);
      assert.strictEqual(loadCount, 1);
    });

    test("refuses an INLINE address from a client before any handler reads it", async () => {
      let loadCount = 0;
      const router = new DashboardMessageRouter(
        () => {},
        { sendWorkflowPropertiesToSettings: async () => {} } as any,
        {} as any,
        () =>
          ({
            loadRunViewForClient: async () => {
              loadCount++;
            },
            publishViewIdentityToViewers: async () => undefined,
          }) as any,
        {} as any,
        { handleClearWorkflow: async () => {}, updateWorkflowName: () => {} }
      );
      const base = {
        workflowKey: "workflow-a",
        kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
      };
      const replies: any[] = [];
      await router.route(
        {
          type: MESSAGE_TYPES.LOAD_RUN_VIEW,
          address: {
            workflowKey: "workflow-a",
            kind: WORKFLOW_VIEW_ADDRESS_KIND.INLINE,
            base,
            inlinePath: ["p1"],
          },
          requestId: "inline-load",
        },
        { clientTag: "browser:1", postMessage: (m: unknown) => replies.push(m) }
      );
      assert.strictEqual(loadCount, 0);
      const failure = replies.find(
        (reply) => reply.type === MESSAGE_TYPES.WORKFLOW_ACTION_FAILED
      );
      assert.ok(failure, "the client is told the load was refused");
      assert.strictEqual(failure.requestId, "inline-load");
    });

    test("passes an allow-listed definition edit naming an INLINE address to its handler", async () => {
      const renames: unknown[] = [];
      const router = new DashboardMessageRouter(
        () => {},
        { sendWorkflowPropertiesToSettings: async () => {} } as any,
        {} as any,
        () =>
          ({
            updateWorkflowName: async (mutation: unknown, name: string) => {
              renames.push({ mutation, name });
            },
            publishViewIdentityToViewers: async () => undefined,
          }) as any,
        {} as any,
        { handleClearWorkflow: async () => {}, updateWorkflowName: () => {} }
      );
      const address = {
        workflowKey: "workflow-a",
        kind: WORKFLOW_VIEW_ADDRESS_KIND.INLINE,
        base: {
          workflowKey: "workflow-a",
          kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
        },
        inlinePath: ["step-1"],
      };
      const replies: any[] = [];
      await router.route(
        {
          type: MESSAGE_TYPES.UPDATE_WORKFLOW_NAME,
          workflowName: "Inline name",
          mutation: {
            address,
            expectedDefinitionRevision: 3,
            expectedDescriptorRevision: 1,
          },
        },
        { clientTag: "browser:1", postMessage: (m: unknown) => replies.push(m) }
      );
      assert.strictEqual(renames.length, 1);
      assert.ok(
        !replies.some(
          (reply) => reply.type === MESSAGE_TYPES.WORKFLOW_ACTION_FAILED
        )
      );
    });

    test("READY passes an INLINE preferred view to the host, and drops a malformed one", async () => {
      const preferred: unknown[] = [];
      const router = new DashboardMessageRouter(
        () => {},
        {
          sendInitialState: async () => {},
          sendWorkflowPropertiesToSettings: async () => {},
          sendStartupComplete: () => {},
        } as any,
        {} as any,
        () =>
          ({
            handleClientReady: async (
              _clientId: string,
              _send: unknown,
              options: { preferredViewAddress?: unknown }
            ) => {
              preferred.push(options.preferredViewAddress);
            },
            getActivationWorktreeOwnership: () => undefined,
            awaitStartupAutoLoad: async () => null,
            hasViewedWorkflow: () => true,
          }) as any,
        {} as any,
        { handleClearWorkflow: async () => {}, updateWorkflowName: () => {} }
      );
      const base = {
        workflowKey: "workflow-a",
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: "run-1",
      };
      const inline = {
        workflowKey: "workflow-a",
        kind: WORKFLOW_VIEW_ADDRESS_KIND.INLINE,
        base,
        inlinePath: ["step-1", "p2"],
      };
      const ctx = { clientTag: "browser:7", postMessage: () => {} };

      await router.route(
        { type: MESSAGE_TYPES.READY, preferredViewAddress: inline },
        ctx
      );
      await router.route(
        {
          type: MESSAGE_TYPES.READY,
          preferredViewAddress: { ...inline, inlinePath: [] },
        },
        ctx
      );
      await router.route(
        { type: MESSAGE_TYPES.READY, preferredViewAddress: base },
        ctx
      );

      assert.deepStrictEqual(preferred, [inline, undefined, base]);
    });

    test("opens and closes an inline projection for the sending client only", async () => {
      const calls: unknown[][] = [];
      const router = new DashboardMessageRouter(
        () => {},
        { sendWorkflowPropertiesToSettings: async () => {} } as any,
        {} as any,
        () =>
          ({
            // The view is answered through the request's own reply channel.
            openInlineProjection: async (...args: unknown[]) => {
              const reply = args.pop() as (message: unknown) => void;
              calls.push(["open", ...args]);
              reply({
                type: MESSAGE_TYPES.INLINE_PROJECTION_VIEW,
                opened: true,
              });
            },
            closeInlineProjection: async (...args: unknown[]) => {
              const reply = args.pop() as (message: unknown) => void;
              calls.push(["close", ...args]);
              reply({
                type: MESSAGE_TYPES.INLINE_PROJECTION_VIEW,
                closed: true,
              });
              return null;
            },
            publishViewIdentityToViewers: async () => undefined,
          }) as any,
        {} as any,
        { handleClearWorkflow: async () => {}, updateWorkflowName: () => {} }
      );
      const base = {
        workflowKey: "workflow-a",
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: "run-1",
      };
      const from = {
        workflowKey: "workflow-a",
        kind: WORKFLOW_VIEW_ADDRESS_KIND.INLINE,
        base,
        inlinePath: ["step-1"],
      };
      const replies: any[] = [];
      const ctx = {
        clientTag: "browser:2",
        postMessage: (m: unknown) => replies.push(m),
      };
      await router.route(
        { type: MESSAGE_TYPES.OPEN_INLINE_PROJECTION, from, segment: "p2" },
        ctx
      );
      await router.route(
        { type: MESSAGE_TYPES.CLOSE_INLINE_PROJECTION, toDepth: 0 },
        ctx
      );
      assert.deepStrictEqual(calls, [
        ["open", "browser:2", from, "p2"],
        ["close", "browser:2", 0],
      ]);
      assert.deepStrictEqual(
        replies.filter(
          (reply) => reply.type === MESSAGE_TYPES.INLINE_PROJECTION_VIEW
        ),
        [
          { type: MESSAGE_TYPES.INLINE_PROJECTION_VIEW, opened: true },
          { type: MESSAGE_TYPES.INLINE_PROJECTION_VIEW, closed: true },
        ]
      );

      await router.route(
        {
          type: MESSAGE_TYPES.OPEN_INLINE_PROJECTION,
          from: { ...from, inlinePath: [] },
          segment: "p2",
          requestId: "bad-open",
        },
        ctx
      );
      assert.strictEqual(calls.length, 2, "a malformed origin is not opened");
      const failure = replies.find(
        (reply) => reply.type === MESSAGE_TYPES.WORKFLOW_ACTION_FAILED
      );
      assert.ok(failure);
      assert.strictEqual(failure.requestId, "bad-open");
    });

    test("runs and lists an inline workflow's Test runs for the sending client only", async () => {
      const calls: unknown[][] = [];
      const router = new DashboardMessageRouter(
        () => {},
        { sendWorkflowPropertiesToSettings: async () => {} } as any,
        {} as any,
        () =>
          ({
            runInlineTest: async (clientId: string, request: any) => {
              calls.push(["run", clientId, request]);
              return {
                type: MESSAGE_TYPES.INLINE_TEST_RUN_RESULT,
                requestId: request.requestId,
                address: request.address,
                status: "refused",
                reason: "staleRevision",
                error: "stale",
              };
            },
            loadInlineTestRuns: async (request: any) => {
              calls.push(["list", request]);
              return {
                type: MESSAGE_TYPES.INLINE_TEST_RUNS_LOADED,
                requestId: request.requestId,
                address: request.address,
                runs: [],
              };
            },
            publishViewIdentityToViewers: async () => undefined,
          }) as any,
        {} as any,
        { handleClearWorkflow: async () => {}, updateWorkflowName: () => {} }
      );
      const base = {
        workflowKey: "workflow-a",
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: "run-1",
      };
      const address = {
        workflowKey: "workflow-a",
        kind: WORKFLOW_VIEW_ADDRESS_KIND.INLINE,
        base,
        inlinePath: ["step-1"],
      };
      const replies: any[] = [];
      const ctx = {
        clientTag: "browser:3",
        postMessage: (m: unknown) => replies.push(m),
      };

      await router.route(
        {
          type: MESSAGE_TYPES.RUN_INLINE_TEST,
          requestId: "run-1",
          address,
          expectedDefinitionRevision: 4,
          confirmWorkspaceCheckout: true,
        },
        ctx
      );
      await router.route(
        {
          type: MESSAGE_TYPES.LOAD_INLINE_TEST_RUNS,
          requestId: "list-1",
          address,
        },
        ctx
      );

      const [run, list] = calls;
      assert.strictEqual(run[1], "browser:3");
      assert.deepStrictEqual(run[2], {
        type: MESSAGE_TYPES.RUN_INLINE_TEST,
        requestId: "run-1",
        address,
        expectedDefinitionRevision: 4,
        confirmWorkspaceCheckout: true,
        acknowledgeParentOutputReads: false,
      });
      assert.strictEqual(
        run.length,
        3,
        "no native prompt port: the dashboard modal asks, never the host"
      );
      assert.strictEqual((list[1] as any).requestId, "list-1");
      assert.deepStrictEqual(
        replies.map((reply) => [reply.type, reply.requestId]),
        [
          [MESSAGE_TYPES.INLINE_TEST_RUN_RESULT, "run-1"],
          [MESSAGE_TYPES.INLINE_TEST_RUNS_LOADED, "list-1"],
        ]
      );

      // Not an inline address, or no revision to check: reported, never launched.
      await router.route(
        {
          type: MESSAGE_TYPES.RUN_INLINE_TEST,
          requestId: "bad-1",
          address: base,
          expectedDefinitionRevision: 4,
        },
        ctx
      );
      await router.route(
        {
          type: MESSAGE_TYPES.RUN_INLINE_TEST,
          requestId: "bad-2",
          address,
        },
        ctx
      );
      assert.strictEqual(calls.length, 2);
      assert.deepStrictEqual(
        replies
          .filter(
            (reply) =>
              reply.type === MESSAGE_TYPES.INLINE_TEST_RUN_RESULT &&
              reply.reason === "failed"
          )
          .map((reply) => reply.requestId),
        ["bad-1", "bad-2"]
      );
    });

    test("answers an inline copy request for the sending client with its requestId", async () => {
      const calls: unknown[][] = [];
      const router = new DashboardMessageRouter(
        () => {},
        {} as any,
        {} as any,
        () =>
          ({
            copyInlineDefinition: async (clientId: string, request: any) => {
              calls.push([clientId, request]);
              return {
                type: MESSAGE_TYPES.INLINE_DEFINITION_COPIED,
                requestId: request.requestId,
                address: request.address,
                ok: false,
                code: "fileNotFound",
                message: "gone",
              };
            },
          }) as any,
        {} as any,
        {} as any
      );
      const address = {
        workflowKey: "workflow-a",
        kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
      };
      const source = { kind: "file", path: "flows/a.yaml" };
      const replies: any[] = [];
      const ctx = {
        clientTag: "browser:3",
        postMessage: (m: unknown) => replies.push(m),
      };

      await router.route(
        {
          type: MESSAGE_TYPES.COPY_INLINE_DEFINITION,
          requestId: "copy-1",
          address,
          source,
        },
        ctx
      );
      // A malformed source never reaches the host, and is still answered.
      await router.route(
        {
          type: MESSAGE_TYPES.COPY_INLINE_DEFINITION,
          requestId: "copy-bad",
          address,
          source: { kind: "lineage" },
        },
        ctx
      );

      assert.strictEqual(calls.length, 1);
      assert.strictEqual(calls[0][0], "browser:3");
      assert.deepStrictEqual(calls[0][1], {
        type: MESSAGE_TYPES.COPY_INLINE_DEFINITION,
        requestId: "copy-1",
        address,
        source,
      });
      assert.deepStrictEqual(
        replies.map((reply) => [
          reply.type,
          reply.requestId,
          reply.ok,
          reply.code,
        ]),
        [
          [
            MESSAGE_TYPES.INLINE_DEFINITION_COPIED,
            "copy-1",
            false,
            "fileNotFound",
          ],
          [
            MESSAGE_TYPES.INLINE_DEFINITION_COPIED,
            "copy-bad",
            false,
            "requestRefused",
          ],
        ]
      );
    });

    test("answers an Extract request with its requestId and republishes revisions after a commit", async () => {
      const calls: unknown[][] = [];
      let identityPublishes = 0;
      const router = new DashboardMessageRouter(
        () => {},
        {} as any,
        {} as any,
        () =>
          ({
            extractInlineDefinition: async (clientId: string, request: any) => {
              calls.push([clientId, request]);
              return {
                type: MESSAGE_TYPES.INLINE_DEFINITION_EXTRACTED,
                requestId: request.requestId,
                address: request.address,
                target: request.target,
                phase: request.phase,
                ok: false,
                code: "fileExists",
                message: "taken",
              };
            },
            publishViewIdentityToViewers: async () => {
              identityPublishes++;
              return undefined;
            },
          }) as any,
        {} as any,
        {} as any
      );
      const address = {
        workflowKey: "workflow-a",
        kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
      };
      const target = { phase: "queue", index: 2 };
      const mutation = { address, expectedDefinitionRevision: 4 };
      const replies: any[] = [];
      const ctx = {
        clientTag: "browser:4",
        postMessage: (m: unknown) => replies.push(m),
      };

      await router.route(
        {
          type: MESSAGE_TYPES.EXTRACT_INLINE_DEFINITION,
          requestId: "preview-1",
          address,
          target,
          phase: "preview",
        },
        ctx
      );
      assert.strictEqual(identityPublishes, 0);
      await router.route(
        {
          type: MESSAGE_TYPES.EXTRACT_INLINE_DEFINITION,
          requestId: "commit-1",
          address,
          target,
          phase: "commit",
          targetPath: "flows/a.ctrlyoke.yaml",
          mutation,
        },
        ctx
      );
      assert.strictEqual(identityPublishes, 1);
      // A malformed target never reaches the host, and is still answered.
      await router.route(
        {
          type: MESSAGE_TYPES.EXTRACT_INLINE_DEFINITION,
          requestId: "bad",
          address,
          target: { phase: "queue", index: -1 },
          phase: "preview",
        },
        ctx
      );

      assert.deepStrictEqual(calls, [
        [
          "browser:4",
          {
            type: MESSAGE_TYPES.EXTRACT_INLINE_DEFINITION,
            requestId: "preview-1",
            address,
            target,
            phase: "preview",
          },
        ],
        [
          "browser:4",
          {
            type: MESSAGE_TYPES.EXTRACT_INLINE_DEFINITION,
            requestId: "commit-1",
            address,
            target,
            phase: "commit",
            targetPath: "flows/a.ctrlyoke.yaml",
            mutation,
          },
        ],
      ]);
      assert.deepStrictEqual(
        replies
          .filter(
            (reply) => reply.type === MESSAGE_TYPES.INLINE_DEFINITION_EXTRACTED
          )
          .map((reply) => [reply.requestId, reply.ok, reply.code]),
        [
          ["preview-1", false, "fileExists"],
          ["commit-1", false, "fileExists"],
          ["bad", false, "requestRefused"],
        ]
      );
    });

    test("replies to a failed Test run launch", async () => {
      const router = new DashboardMessageRouter(
        () => {},
        {} as any,
        {} as any,
        () =>
          ({
            runInlineTest: async () => {
              throw new Error("launch broke");
            },
          }) as any,
        {} as any,
        {} as any
      );
      const address = {
        workflowKey: "workflow-a",
        kind: WORKFLOW_VIEW_ADDRESS_KIND.INLINE,
        base: {
          workflowKey: "workflow-a",
          kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
        },
        inlinePath: ["step-1"],
      };
      const replies: any[] = [];
      await router.route(
        {
          type: MESSAGE_TYPES.RUN_INLINE_TEST,
          requestId: "failed-launch",
          address,
          expectedDefinitionRevision: 4,
        },
        { clientTag: "browser:3", postMessage: (m: unknown) => replies.push(m) }
      );
      assert.deepStrictEqual(replies, [
        {
          type: MESSAGE_TYPES.INLINE_TEST_RUN_RESULT,
          requestId: "failed-launch",
          address,
          status: "refused",
          reason: "failed",
          error: "launch broke",
        },
      ]);
    });

    test("loads again after reconnect so later output uses the new connection", async () => {
      const loadGates = [deferred<void>(), deferred<void>()];
      let loadCount = 0;
      let viewSink: ((message: unknown) => void) | undefined;
      const firstReplies: unknown[] = [];
      const reconnectedReplies: unknown[] = [];
      const snapshot = {
        type: MESSAGE_TYPES.RUN_VIEW_LOADED,
        requestId: "run-view-reconnect",
      };
      const router = new DashboardMessageRouter(
        () => {},
        { sendWorkflowPropertiesToSettings: async () => {} } as any,
        {} as any,
        () =>
          ({
            loadRunViewForClient: async (
              _address: unknown,
              send: (message: unknown) => void
            ) => {
              const call = loadCount++;
              await loadGates[call].promise;
              // RunViewPublisher binds its per-client view sink before it
              // sends the snapshot. A later run-view push uses this sink.
              viewSink = send;
              send(snapshot);
            },
            publishViewIdentityToViewers: async () => undefined,
          }) as any,
        {} as any,
        { handleClearWorkflow: async () => {}, updateWorkflowName: () => {} }
      );
      const message = {
        type: MESSAGE_TYPES.LOAD_RUN_VIEW,
        address: {
          workflowKey: "workflow-a",
          kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
          runRef: "run-2026-01-01T00-00-00-000Z",
        },
        requestId: "run-view-reconnect",
      };

      const first = router.route(message, {
        clientTag: "browser:1",
        postMessage: (reply) => firstReplies.push(reply),
      });
      const reconnected = router.route(message, {
        clientTag: "browser:1",
        postMessage: (reply) => reconnectedReplies.push(reply),
      });
      await Promise.resolve();
      assert.strictEqual(loadCount, 1);

      loadGates[0].resolve();
      await first;
      await Promise.resolve();
      assert.strictEqual(loadCount, 2);
      loadGates[1].resolve();
      await reconnected;

      const liveOutput = {
        type: MESSAGE_TYPES.CLI_WATCH_OUTPUT,
        output: "later",
      };
      viewSink?.(liveOutput);

      assert.deepStrictEqual(firstReplies, [snapshot]);
      assert.deepStrictEqual(reconnectedReplies, [snapshot, liveOutput]);
    });

    test("replies with a failure when the orchestrator is not available yet", async () => {
      const emitted: any[] = [];
      const router = new DashboardMessageRouter(
        (message: unknown) => emitted.push(message),
        { sendWorkflowPropertiesToSettings: async () => {} } as any,
        {} as any,
        () => undefined,
        {} as any,
        { handleClearWorkflow: async () => {}, updateWorkflowName: () => {} }
      );

      await router.route({
        type: MESSAGE_TYPES.LOAD_RUN_VIEW,
        address: {
          workflowKey: "workflow-a",
          kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
        },
        requestId: "run-view-42",
      });

      const failure = emitted.find(
        (message) => message.type === MESSAGE_TYPES.WORKFLOW_ACTION_FAILED
      );
      assert.ok(
        failure,
        "returning silently leaves the client's request outstanding forever"
      );
      assert.strictEqual(
        failure.requestId,
        "run-view-42",
        "the client retires a pending request only on a matching requestId"
      );
    });

    test("replies with a failure when the addressed view cannot be read", async () => {
      const emitted: any[] = [];
      const router = new DashboardMessageRouter(
        (message: unknown) => emitted.push(message),
        { sendWorkflowPropertiesToSettings: async () => {} } as any,
        {} as any,
        () =>
          ({
            loadRunViewForClient: async () => {
              throw new Error("run directory was pruned");
            },
            publishViewIdentityToViewers: async () => undefined,
          }) as any,
        {} as any,
        { handleClearWorkflow: async () => {}, updateWorkflowName: () => {} }
      );

      await router.route({
        type: MESSAGE_TYPES.LOAD_RUN_VIEW,
        address: {
          workflowKey: "workflow-a",
          kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
          runRef: "run-2026-01-01T00-00-00-000Z",
        },
        requestId: "run-view-43",
      });

      const failure = emitted.find(
        (message) => message.type === MESSAGE_TYPES.WORKFLOW_ACTION_FAILED
      );
      assert.strictEqual(failure?.requestId, "run-view-43");
    });
  }
);

suite("DashboardMessageRouter — execution preview transport", () => {
  test("redacts the preview immediately before emitting it", async () => {
    const emitted: any[] = [];
    const router = new DashboardMessageRouter(
      (message: unknown) => emitted.push(message),
      { sendWorkflowPropertiesToSettings: async () => {} } as any,
      {} as any,
      () =>
        ({
          viewsInlineProjection: () => false,
          buildExecutionPreviewForClient: async () => ({
            address: {
              workflowKey: "workflow-a",
              kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
            },
            displayedDefinitionRevision: 7,
            preview: {
              workflow: {
                name: "Workflow A",
                stepCount: 1,
                harnessIds: [],
                totalByteCount: 0,
                totalTokenEstimate: 0,
                workspaceMutationCount: 0,
              },
              steps: [
                {
                  stepIndex: 0,
                  type: "prompt",
                  resolvedProperties: {
                    harnessId: "copilot-cli",
                    session: { present: false },
                    skills: [],
                    mcpServerIds: [],
                    hooks: [],
                    permissions: { allowedRules: [], deniedRules: [] },
                    limits: {},
                    conditions: { pre: [], end: [], retry: { maxAttempts: 1 } },
                    propertySources: {},
                  },
                  command: {
                    executable: "harness",
                    args: ["api_key=supersecret"],
                    displayCommand: "harness api_key=supersecret",
                    displayShell: "powershell",
                    requiresShellVerbatimArgs: false,
                    cwd: "C:\\workspace",
                    environmentKeys: [],
                  },
                  workspaceMutations: [],
                  variables: [],
                  conditions: { pre: [], end: [], retry: { maxAttempts: 1 } },
                  diagnostics: [],
                },
              ],
              diagnostics: [],
            },
          }),
        }) as any,
      {} as any,
      { handleClearWorkflow: async () => {}, updateWorkflowName: () => {} }
    );

    await router.route({
      type: MESSAGE_TYPES.REQUEST_EXECUTION_PREVIEW,
      scope: { kind: "workflow" },
      requestToken: 12,
    });

    const result = emitted.find(
      (message) => message.type === MESSAGE_TYPES.EXECUTION_PREVIEW_RESULT
    );
    assert.ok(result);
    assert.strictEqual(result.requestToken, 12);
    assert.strictEqual(result.displayedDefinitionRevision, 7);
    assert.ok(!JSON.stringify(result.preview).includes("supersecret"));
  });
});

suite("DashboardMessageRouter — workspace snapshot content", () => {
  test("routes an addressed file request and returns the correlated content", async () => {
    const emitted: any[] = [];
    let call: unknown;
    const router = buildRouter(
      {
        getWorkspaceSnapshotFileContent: async (...args: unknown[]) => {
          call = args;
          return { beforeContent: "before", contentCaptureSkipped: false };
        },
      },
      (message) => emitted.push(message)
    );

    const request = {
      workflowKey: "workflow-a",
      runRef: "run-2026-01-01T00-00-00-000Z",
    };
    const target = { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 3 };
    await router.route({
      type: MESSAGE_TYPES.REQUEST_WORKSPACE_SNAPSHOT_CONTENT,
      requestId: "snapshot-7",
      address: request,
      target,
      path: "src/example.ts",
    });

    assert.deepStrictEqual(call, [request, target, "src/example.ts"]);
    assert.deepStrictEqual(emitted[0], {
      type: MESSAGE_TYPES.WORKSPACE_SNAPSHOT_CONTENT,
      requestId: "snapshot-7",
      address: request,
      target,
      path: "src/example.ts",
      beforeContent: "before",
      contentCaptureSkipped: false,
    });
  });

  test("does not hold other messages behind a slow content lookup", async () => {
    const slow = deferred<undefined>();
    const panelMessages: unknown[] = [];
    const router = buildRouter(
      {
        getWorkspaceSnapshotFileContent: () => slow.promise,
        getWorkspaceStatsService: () => ({
          getSnapshot: async () => ({ workflowCount: 1 }),
        }),
        refreshWorkspaceStats: async () => undefined,
      },
      (message) => panelMessages.push(message)
    );

    const contentRoute = router.route({
      type: MESSAGE_TYPES.REQUEST_WORKSPACE_SNAPSHOT_CONTENT,
      requestId: "snapshot-slow",
      address: {
        workflowKey: "workflow-a",
        runRef: "run-2026-01-01T00-00-00-000Z",
      },
      target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
      path: "src/example.ts",
    });
    await router.route({ type: MESSAGE_TYPES.REQUEST_WORKSPACE_STATS });

    assert.strictEqual(
      (panelMessages[0] as { type?: string }).type,
      MESSAGE_TYPES.WORKSPACE_STATS_UPDATED
    );
    slow.resolve(undefined);
    await contentRoute;
  });

  test("answers with request-correlated missing content", async () => {
    const emitted: any[] = [];
    let called = false;
    const router = buildRouter(
      {
        getWorkspaceSnapshotFileContent: async () => {
          called = true;
          return undefined;
        },
      },
      (message) => emitted.push(message)
    );

    await router.route({
      type: MESSAGE_TYPES.REQUEST_WORKSPACE_SNAPSHOT_CONTENT,
      requestId: "snapshot-missing",
      address: {
        workflowKey: "workflow-a",
        runRef: "run-2026-01-01T00-00-00-000Z",
      },
      target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
      path: "../../secret.txt",
    });

    assert.strictEqual(called, true);
    assert.strictEqual(emitted[0].requestId, "snapshot-missing");
    assert.strictEqual(emitted[0].beforeContent, undefined);
  });

  test("answers malformed requests when a request id is available", async () => {
    const emitted: any[] = [];
    const router = buildRouter(undefined, (message) => emitted.push(message));

    await router.route({
      type: MESSAGE_TYPES.REQUEST_WORKSPACE_SNAPSHOT_CONTENT,
      requestId: "snapshot-malformed",
      address: {
        workflowKey: "workflow-a",
        runRef: "run-2026-01-01T00-00-00-000Z",
      },
      target: { kind: "invalid-target" },
      path: "src/example.ts",
    });

    assert.strictEqual(emitted.length, 1);
    assert.deepStrictEqual(emitted[0], {
      type: MESSAGE_TYPES.WORKSPACE_SNAPSHOT_CONTENT,
      requestId: "snapshot-malformed",
      address: {
        workflowKey: "workflow-a",
        runRef: "run-2026-01-01T00-00-00-000Z",
      },
      target: { kind: "invalid-target" },
      path: "src/example.ts",
    });
  });
});

suite("DashboardMessageRouter — child attempt changes", () => {
  const root = {
    workflowKey: "workflow-a",
    runRef: "run-2026-01-01T00-00-00-000Z",
  };
  const child = [{ segment: "abcdef012345", attempt: 2 }];
  const target = { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 1 };

  test("a snapshot content request naming a child attempt reads that attempt", async () => {
    const emitted: any[] = [];
    let call: unknown;
    const router = buildRouter(
      {
        getWorkspaceSnapshotFileContent: async (...args: unknown[]) => {
          call = args;
          return { contentToRestore: "before" };
        },
      },
      (message) => emitted.push(message)
    );

    await router.route({
      type: MESSAGE_TYPES.REQUEST_WORKSPACE_SNAPSHOT_CONTENT,
      requestId: "snapshot-child",
      address: { ...root, child },
      target,
      path: "src/example.ts",
    });

    assert.deepStrictEqual(call, [
      { ...root, child },
      target,
      "src/example.ts",
    ]);
    assert.deepStrictEqual(emitted[0].address, { ...root, child });
    assert.strictEqual(emitted[0].contentToRestore, "before");
  });

  test("a malformed child path is answered empty without reading anything", async () => {
    const emitted: any[] = [];
    let called = false;
    const router = buildRouter(
      {
        getWorkspaceSnapshotFileContent: async () => {
          called = true;
          return { contentToRestore: "secret" };
        },
      },
      (message) => emitted.push(message)
    );

    await router.route({
      type: MESSAGE_TYPES.REQUEST_WORKSPACE_SNAPSHOT_CONTENT,
      requestId: "snapshot-bad-child",
      address: { ...root, child: [{ segment: "../escape", attempt: 1 }] },
      target,
      path: "src/example.ts",
    });

    assert.strictEqual(called, false);
    assert.strictEqual(emitted.length, 1);
    assert.strictEqual(emitted[0].contentToRestore, undefined);
  });

  test("LOAD_CHILD_RUN_CHANGES replies with the child's history for that address", async () => {
    const emitted: any[] = [];
    const reads: unknown[] = [];
    const history = { runId: 9, orderedEntries: [] };
    const router = buildRouter(
      {
        readChildRunChanges: async (run: unknown) => {
          reads.push(run);
          return history;
        },
      },
      (message) => emitted.push(message)
    );

    await router.route({
      type: MESSAGE_TYPES.LOAD_CHILD_RUN_CHANGES,
      requestId: "changes-1",
      run: { ...root, child },
    });

    assert.deepStrictEqual(reads, [{ ...root, child }]);
    assert.deepStrictEqual(emitted, [
      {
        type: MESSAGE_TYPES.CHILD_RUN_CHANGES,
        requestId: "changes-1",
        run: { ...root, child },
        history,
      },
    ]);
  });

  test("LOAD_CHILD_RUN_CHANGES answers without a history when the attempt is unreadable", async () => {
    const emitted: any[] = [];
    const router = buildRouter(
      { readChildRunChanges: async () => undefined },
      (message) => emitted.push(message)
    );

    await router.route({
      type: MESSAGE_TYPES.LOAD_CHILD_RUN_CHANGES,
      requestId: "changes-2",
      run: { ...root, child },
    });

    assert.strictEqual(emitted.length, 1);
    assert.strictEqual(emitted[0].requestId, "changes-2");
    assert.ok(!("history" in emitted[0]));
  });

  test("LOAD_CHILD_RUN_CHANGES ignores a top-level or malformed address", async () => {
    const emitted: any[] = [];
    let called = false;
    const router = buildRouter(
      {
        readChildRunChanges: async () => {
          called = true;
          return undefined;
        },
      },
      (message) => emitted.push(message)
    );

    await router.route({
      type: MESSAGE_TYPES.LOAD_CHILD_RUN_CHANGES,
      requestId: "changes-root",
      run: root,
    });
    await router.route({
      type: MESSAGE_TYPES.LOAD_CHILD_RUN_CHANGES,
      requestId: "changes-bad",
      run: { ...root, child: [{ segment: "x/y", attempt: 0 }] },
    });

    assert.strictEqual(called, false);
    assert.deepStrictEqual(emitted, []);
  });
});

suite("DashboardMessageRouter — output bookmarks", () => {
  const run = {
    workflowKey: "bookmark-lineage",
    runRef: "run-2026-12-01T10-00-00-000Z",
  };
  const anchor = { sequence: 4, eventIndex: 0, eventType: "text" };
  const add = { type: MESSAGE_TYPES.ADD_OUTPUT_BOOKMARK, run, anchor };

  test("passes validated changes on, copying only known fields", async () => {
    const changes: unknown[] = [];
    const router = buildRouter({
      changeOutputBookmarks: async (request: unknown) => {
        changes.push(request);
      },
    });

    await router.route({
      ...add,
      anchor: { ...anchor, extra: "dropped" },
      name: "list",
      color: "purple",
      path: "/etc/passwd",
    });
    await router.route({
      type: MESSAGE_TYPES.UPDATE_OUTPUT_BOOKMARK,
      run,
      id: "a",
      name: "renamed",
    });
    await router.route({
      type: MESSAGE_TYPES.REMOVE_OUTPUT_BOOKMARK,
      run,
      id: "a",
    });

    assert.deepStrictEqual(changes, [
      { ...add, name: "list", color: "purple" },
      {
        type: MESSAGE_TYPES.UPDATE_OUTPUT_BOOKMARK,
        run,
        id: "a",
        name: "renamed",
      },
      { type: MESSAGE_TYPES.REMOVE_OUTPUT_BOOKMARK, run, id: "a" },
    ]);
  });

  test("ignores malformed payloads", async () => {
    let called = false;
    const emitted: unknown[] = [];
    const router = buildRouter(
      {
        changeOutputBookmarks: async () => {
          called = true;
        },
      },
      (message) => emitted.push(message)
    );
    const update = {
      type: MESSAGE_TYPES.UPDATE_OUTPUT_BOOKMARK,
      run,
      id: "a",
    };

    for (const message of [
      { ...add, run: undefined },
      { ...add, run: undefined, data: run },
      { ...add, run: { ...run, runRef: "../escape" } },
      { ...add, run: { ...run, child: [{ segment: "../x", attempt: 1 }] } },
      { ...add, anchor: undefined },
      { ...add, anchor: { ...anchor, sequence: -1 } },
      { ...add, anchor: { ...anchor, eventType: "bogus" } },
      { ...add, anchor: { ...anchor, snippet: "x".repeat(121) } },
      { ...add, color: "#ff0000" },
      { ...add, name: "x".repeat(81) },
      update,
      { ...update, name: 5 },
      { type: MESSAGE_TYPES.REMOVE_OUTPUT_BOOKMARK, run },
    ]) {
      await router.route(message);
    }

    assert.strictEqual(called, false);
    assert.deepStrictEqual(emitted, []);
  });

  test("a failed write sends the sender the current list and reports it", async () => {
    const emitted: any[] = [];
    const current = {
      type: MESSAGE_TYPES.OUTPUT_BOOKMARKS_UPDATED,
      run,
      bookmarks: [],
    };
    const router = buildRouter(
      {
        changeOutputBookmarks: async () => {
          throw new Error("disk full");
        },
        readOutputBookmarksMessage: async () => current,
        publishViewIdentityToViewers: async () => {},
        getViewIdentity: async () => null,
      },
      (message) => emitted.push(message)
    );

    await router.route(add);

    assert.deepStrictEqual(emitted[0], current);
    const failure = emitted.find(
      (message) => message.type === MESSAGE_TYPES.WORKFLOW_ACTION_FAILED
    );
    assert.strictEqual(failure.action, MESSAGE_TYPES.ADD_OUTPUT_BOOKMARK);
    assert.strictEqual(failure.error, "disk full");
  });
});

suite("DashboardMessageRouter — license actions", () => {
  test("delegates license actions and refreshes machines after deactivation", async () => {
    const messages: any[] = [];
    const service = new FakeLicenseActionService();
    const router = buildRouter(
      undefined,
      (message) => messages.push(message),
      service
    );

    await router.route({
      type: MESSAGE_TYPES.ACTIVATE_LICENSE_KEY,
      key: " online-key ",
    });
    await router.route({
      type: MESSAGE_TYPES.IMPORT_LICENSE_FILE,
      blob: "license-blob",
    });
    await router.route({ type: MESSAGE_TYPES.DEACTIVATE_LICENSE });
    await router.route({ type: MESSAGE_TYPES.REQUEST_LICENSE_MACHINES });
    await router.route({
      type: MESSAGE_TYPES.DEACTIVATE_LICENSE_MACHINE,
      machineId: "machine-2",
    });

    assert.deepStrictEqual(service.calls, [
      "activate: online-key ",
      "import:license-blob",
      "deactivate",
      "list:license-key",
      "deactivateMachine:license-key:machine-2",
      "list:license-key",
    ]);
    assert.strictEqual(
      messages.filter(
        (message) => message.type === MESSAGE_TYPES.LICENSE_ACTION_RESULT
      ).length,
      5
    );
    assert.strictEqual(
      messages.filter(
        (message) => message.type === MESSAGE_TYPES.LICENSE_MACHINES_UPDATED
      ).length,
      2
    );
  });

  test("replies with seat usage, never the machine list", async () => {
    const messages: any[] = [];
    const service = new FakeLicenseActionService();
    const router = buildRouter(
      undefined,
      (message) => messages.push(message),
      service
    );

    await router.route({ type: MESSAGE_TYPES.REQUEST_LICENSE_SEAT_USAGE });

    assert.deepStrictEqual(service.calls, ["seats:license-key"]);
    assert.deepStrictEqual(
      messages.find(
        (message) => message.type === MESSAGE_TYPES.LICENSE_SEAT_USAGE_UPDATED
      )?.usage,
      { used: 42, max: 3000 }
    );
    assert.ok(
      !messages.some(
        (message) => message.type === MESSAGE_TYPES.LICENSE_MACHINES_UPDATED
      )
    );
    assert.strictEqual(
      messages.find(
        (message) => message.type === MESSAGE_TYPES.LICENSE_ACTION_RESULT
      )?.action,
      MESSAGE_TYPES.REQUEST_LICENSE_SEAT_USAGE
    );
  });

  test("uses a distinct action for activation machine-limit errors", async () => {
    const messages: any[] = [];
    const service = new FakeLicenseActionService();
    service.activationError = new LicenseActivationLimitError("license-123");
    const router = buildRouter(
      undefined,
      (message) => messages.push(message),
      service
    );

    await router.route({
      type: MESSAGE_TYPES.ACTIVATE_LICENSE_KEY,
      key: "online-key",
    });

    assert.deepStrictEqual(messages, [
      {
        type: MESSAGE_TYPES.LICENSE_ACTION_RESULT,
        action: LICENSE_ACTIONS.ACTIVATION_LIMIT,
        status: "error",
        message:
          "This Pro license has reached its machine limit. Deactivate another machine and try again.",
      },
    ]);
  });

  test("keeps action and machine replies isolated between browser clients", async () => {
    const firstClient: any[] = [];
    const secondClient: any[] = [];
    const panelMessages: any[] = [];
    const service = new FakeLicenseActionService();
    const router = buildRouter(
      undefined,
      (message) => panelMessages.push(message),
      service
    );

    await router.route(
      { type: MESSAGE_TYPES.REQUEST_LICENSE_MACHINES },
      {
        clientTag: "browser:1",
        postMessage: (message) => firstClient.push(message),
      }
    );
    await router.route(
      { type: MESSAGE_TYPES.ACTIVATE_LICENSE_KEY, key: "other-key" },
      {
        clientTag: "browser:2",
        postMessage: (message) => secondClient.push(message),
      }
    );

    assert.ok(
      firstClient.some(
        (message) => message.type === MESSAGE_TYPES.LICENSE_MACHINES_UPDATED
      )
    );
    assert.ok(
      firstClient.some(
        (message) => message.type === MESSAGE_TYPES.LICENSE_ACTION_RESULT
      )
    );
    assert.deepStrictEqual(
      secondClient.map((message) => message.type),
      [MESSAGE_TYPES.LICENSE_ACTION_RESULT]
    );
    assert.deepStrictEqual(panelMessages, []);
  });

  suite("history search supersession", () => {
    /**
     * Scrolling a result set issues one SEARCH_HISTORY per page, all for the
     * same query and filters. Aborting the previous one on every arrival (the
     * original per-client rule) killed those page requests, and a page that
     * never answers leaves its rows stuck as placeholders: the drawer asks
     * for each offset exactly once.
     */
    interface RecordedSearch {
      offset?: number;
      query: string;
      deep?: boolean;
      regex?: boolean;
      signal?: AbortSignal;
      allowRebuild?: boolean;
      rebuildInBackground?: boolean;
      indexState?: "ready" | "building";
      resolve: () => void;
    }

    function buildSearchRouter(recorded: RecordedSearch[]): {
      router: DashboardMessageRouter;
      restore: () => void;
      emitted: any[];
    } {
      const emitted: any[] = [];
      const restoreWorkspaceFolders = snapshotProperty(
        vscode.workspace,
        "workspaceFolders"
      );
      Object.defineProperty(vscode.workspace, "workspaceFolders", {
        value: [{ uri: vscode.Uri.file(path.join(__dirname, "workspace")) }],
        configurable: true,
      });
      const historySearchService = {
        search: (
          request: {
            query: string;
            offset?: number;
            deep?: boolean;
            regex?: boolean;
          },
          _workspacePath: string,
          _onProgress: unknown,
          signal?: AbortSignal,
          _onPartialResults?: unknown,
          options?: {
            allowRebuild?: boolean;
            rebuildInBackground?: boolean;
          }
        ) =>
          new Promise((resolve) => {
            recorded.push({
              query: request.query,
              offset: request.offset,
              deep: request.deep,
              regex: request.regex,
              signal,
              allowRebuild: options?.allowRebuild,
              rebuildInBackground: options?.rebuildInBackground,
              resolve: () =>
                resolve({
                  query: request.query,
                  offset: request.offset ?? 0,
                  results: [],
                  totalCount: 0,
                  countState: "exact",
                  hasMore: false,
                  indexState: recorded.at(-1)?.indexState ?? "ready",
                }),
            });
          }),
        enqueueWorkspaceRefresh: () => Promise.resolve(),
        waitForActiveRefresh: () => Promise.resolve({ failed: false }),
      };
      const router = new DashboardMessageRouter(
        (message) => emitted.push(message),
        { sendWorkflowPropertiesToSettings: async () => {} } as any,
        {} as any,
        () => undefined as any,
        historySearchService as any,
        { handleClearWorkflow: async () => {}, updateWorkflowName: () => {} },
        undefined,
        undefined,
        {
          actions: {
            openWorkspaceTarget: async () => ({ status: "unsupported" }),
          },
          getNamedRoots: getVsCodeNamedWorkspaceRoots,
        }
      );
      return {
        router,
        emitted,
        restore: restoreWorkspaceFolders,
      };
    }

    const settle = async (): Promise<void> => {
      for (let i = 0; i < 5; i += 1) {
        await Promise.resolve();
      }
    };

    test("a page request does not cancel an in-flight search for the same listing", async () => {
      const recorded: RecordedSearch[] = [];
      const { router, restore, emitted } = buildSearchRouter(recorded);
      try {
        const first = router.route({
          type: MESSAGE_TYPES.SEARCH_HISTORY,
          query: "codemirroreditor",
          listingId: "listing-a",
          limit: 50,
        });
        await settle();
        assert.strictEqual(recorded.length, 1);
        assert.strictEqual(recorded[0].allowRebuild, false);
        assert.strictEqual(recorded[0].rebuildInBackground, true);

        const second = router.route({
          type: MESSAGE_TYPES.SEARCH_HISTORY,
          query: "codemirroreditor",
          listingId: "listing-a",
          limit: 50,
          offset: 50,
        });
        await settle();
        assert.strictEqual(
          recorded[0].signal?.aborted,
          false,
          "a later page of the same listing must not abort the page still running"
        );

        recorded[0].resolve();
        await first;
        assert.strictEqual(emitted[0].listingId, "listing-a");
        await settle();
        assert.strictEqual(recorded.length, 2);
        recorded[1].resolve();
        await second;
        assert.strictEqual(recorded[1].signal?.aborted, false);
      } finally {
        restore();
      }
    });

    test("a different query cancels the in-flight search", async () => {
      const recorded: RecordedSearch[] = [];
      const { router, restore } = buildSearchRouter(recorded);
      try {
        const first = router.route({
          type: MESSAGE_TYPES.SEARCH_HISTORY,
          query: "codemirroreditor",
          limit: 50,
        });
        await settle();
        assert.strictEqual(recorded.length, 1);

        const second = router.route({
          type: MESSAGE_TYPES.SEARCH_HISTORY,
          query: "something-else",
          limit: 50,
        });
        await settle();
        assert.strictEqual(recorded[0].signal?.aborted, true);

        recorded[0].resolve();
        await first;
        await settle();
        recorded[1].resolve();
        await second;
      } finally {
        restore();
      }
    });

    test("repeats the active search after its background rebuild finishes", async () => {
      const recorded: RecordedSearch[] = [];
      const rebuild = deferred<void>();
      const { router, restore, emitted } = buildSearchRouter(recorded);
      try {
        const service = (router as any).historySearchService;
        let joins = 0;
        let enqueues = 0;
        service.enqueueWorkspaceRefresh = () => {
          enqueues += 1;
          return Promise.resolve({ failed: false });
        };
        service.waitForActiveRefresh = () => {
          joins += 1;
          return rebuild.promise.then(() => ({ failed: false }));
        };
        const first = router.route({
          type: MESSAGE_TYPES.SEARCH_HISTORY,
          query: "background-ready-term",
          listingId: "listing-ready",
          limit: 10,
        });
        await settle();
        assert.strictEqual(recorded.length, 1);
        assert.strictEqual(joins, 0);
        assert.strictEqual(enqueues, 0);
        recorded[0].indexState = "building";
        recorded[0].resolve();
        await first;
        assert.strictEqual(recorded.length, 1);
        assert.strictEqual(joins, 1);
        assert.strictEqual(enqueues, 0);

        rebuild.resolve();
        await settle();
        assert.strictEqual(recorded.length, 2);
        recorded[1].resolve();
        await settle();
        assert.strictEqual(recorded[1].query, "background-ready-term");
        assert.strictEqual(recorded[1].offset, undefined);
        assert.ok(
          emitted.filter(
            (message) =>
              message.type === MESSAGE_TYPES.SEARCH_HISTORY_RESULTS &&
              message.listingId === "listing-ready"
          ).length >= 2,
          "the building reply and refreshed active-listing results should both be emitted"
        );
      } finally {
        restore();
      }
    });

    test("does not run a superseded search after the rebuild", async () => {
      const recorded: RecordedSearch[] = [];
      const rebuild = deferred<void>();
      const { router, restore } = buildSearchRouter(recorded);
      try {
        const service = (router as any).historySearchService;
        service.waitForActiveRefresh = () =>
          rebuild.promise.then(() => ({ failed: false }));
        const first = router.route({
          type: MESSAGE_TYPES.SEARCH_HISTORY,
          query: "old-term",
          limit: 10,
        });
        await settle();
        recorded[0].indexState = "building";
        recorded[0].resolve();
        await first;
        const second = router.route({
          type: MESSAGE_TYPES.SEARCH_HISTORY,
          query: "new-term",
          limit: 10,
        });
        await settle();
        assert.strictEqual(recorded[0].signal?.aborted, true);
        rebuild.resolve();
        await settle();
        assert.strictEqual(recorded.length, 2, "old follow-up must not search");
        recorded[1].resolve();
        await second;
      } finally {
        restore();
      }
    });

    test("disposal aborts the detached follow-up search", async () => {
      const recorded: RecordedSearch[] = [];
      const rebuild = deferred<void>();
      const { router, restore } = buildSearchRouter(recorded);
      try {
        const service = (router as any).historySearchService;
        service.waitForActiveRefresh = () =>
          rebuild.promise.then(() => ({ failed: false }));
        const first = router.route(
          {
            type: MESSAGE_TYPES.SEARCH_HISTORY,
            query: "disposed-term",
            limit: 10,
          },
          { clientTag: "browser:dispose" }
        );
        await settle();
        recorded[0].indexState = "building";
        recorded[0].resolve();
        await first;
        router.disposeClient("browser:dispose");
        assert.strictEqual(recorded[0].signal?.aborted, true);
        rebuild.resolve();
        await settle();
        assert.strictEqual(recorded.length, 1);
      } finally {
        restore();
      }
    });

    test("reports a failed rebuild with the fallback index state", async () => {
      const recorded: RecordedSearch[] = [];
      const { router, restore, emitted } = buildSearchRouter(recorded);
      try {
        const service = (router as any).historySearchService;
        service.waitForActiveRefresh = () =>
          Promise.resolve({ failed: true, error: new Error("disk full") });
        const first = router.route({
          type: MESSAGE_TYPES.SEARCH_HISTORY,
          query: "failed-term",
          listingId: "listing-failed",
          limit: 10,
        });
        await settle();
        recorded[0].indexState = "building";
        recorded[0].resolve();
        await first;
        await settle();
        const failure = emitted.find(
          (message) =>
            message.type === MESSAGE_TYPES.SEARCH_HISTORY_RESULTS &&
            message.indexState === "fallback"
        );
        assert.ok(failure, "failed rebuild should end the building state");
      } finally {
        restore();
      }
    });

    test("deep and shallow listings supersede each other for the same query", async () => {
      const recorded: RecordedSearch[] = [];
      const { router, restore } = buildSearchRouter(recorded);
      try {
        const shallow = router.route({
          type: MESSAGE_TYPES.SEARCH_HISTORY,
          query: "codemirroreditor",
          limit: 50,
        });
        await settle();
        assert.strictEqual(recorded.length, 1);
        assert.strictEqual(recorded[0].deep, false);

        const deep = router.route({
          type: MESSAGE_TYPES.SEARCH_HISTORY,
          query: "codemirroreditor",
          limit: 50,
          deep: true,
        });
        await settle();
        assert.strictEqual(recorded[0].signal?.aborted, true);

        recorded[0].resolve();
        await shallow;
        await settle();
        assert.strictEqual(recorded.length, 2);
        assert.strictEqual(recorded[1].deep, true);

        const shallowAgain = router.route({
          type: MESSAGE_TYPES.SEARCH_HISTORY,
          query: "codemirroreditor",
          limit: 50,
        });
        await settle();
        assert.strictEqual(recorded[1].signal?.aborted, true);

        recorded[1].resolve();
        await deep;
        await settle();
        assert.strictEqual(recorded.length, 3);
        assert.strictEqual(recorded[2].deep, false);
        recorded[2].resolve();
        await shallowAgain;
      } finally {
        restore();
      }
    });

    test("regex and substring listings supersede each other for the same query", async () => {
      const recorded: RecordedSearch[] = [];
      const { router, restore } = buildSearchRouter(recorded);
      try {
        const substring = router.route({
          type: MESSAGE_TYPES.SEARCH_HISTORY,
          query: "codemirroreditor",
          limit: 50,
        });
        await settle();
        assert.strictEqual(recorded.length, 1);
        assert.strictEqual(recorded[0].regex, false);

        const regex = router.route({
          type: MESSAGE_TYPES.SEARCH_HISTORY,
          query: "codemirroreditor",
          limit: 50,
          regex: true,
        });
        await settle();
        assert.strictEqual(recorded[0].signal?.aborted, true);

        recorded[0].resolve();
        await substring;
        await settle();
        assert.strictEqual(recorded.length, 2);
        assert.strictEqual(recorded[1].regex, true);
        recorded[1].resolve();
        await regex;
      } finally {
        restore();
      }
    });

    test("case-significant regex queries supersede each other", async () => {
      const recorded: RecordedSearch[] = [];
      const { router, restore } = buildSearchRouter(recorded);
      try {
        const digits = router.route({
          type: MESSAGE_TYPES.SEARCH_HISTORY,
          query: "\\d{3}",
          limit: 50,
          regex: true,
        });
        await settle();
        const nonDigits = router.route({
          type: MESSAGE_TYPES.SEARCH_HISTORY,
          query: "\\D{3}",
          limit: 50,
          regex: true,
        });
        await settle();

        assert.strictEqual(recorded[0].signal?.aborted, true);
        recorded[0].resolve();
        await digits;
        await settle();
        assert.strictEqual(recorded.length, 2);
        recorded[1].resolve();
        await nonDigits;
      } finally {
        restore();
      }
    });

    test("returns invalid regex patterns as typed webview errors", async () => {
      const emitted: any[] = [];
      const restoreWorkspaceFolders = snapshotProperty(
        vscode.workspace,
        "workspaceFolders"
      );
      Object.defineProperty(vscode.workspace, "workspaceFolders", {
        value: [{ uri: vscode.Uri.file(path.join(__dirname, "workspace")) }],
        configurable: true,
      });
      const historySearchService = {
        search: () =>
          Promise.reject(
            new InvalidHistorySearchPatternError(
              "[a",
              "Unterminated character class"
            )
          ),
      };
      const router = new DashboardMessageRouter(
        (message) => emitted.push(message),
        { sendWorkflowPropertiesToSettings: async () => {} } as any,
        {} as any,
        () => undefined as any,
        historySearchService as any,
        { handleClearWorkflow: async () => {}, updateWorkflowName: () => {} },
        undefined,
        undefined,
        {
          actions: {
            openWorkspaceTarget: async () => ({ status: "unsupported" }),
          },
          getNamedRoots: getVsCodeNamedWorkspaceRoots,
        }
      );
      try {
        await router.route({
          type: MESSAGE_TYPES.SEARCH_HISTORY,
          query: "[a",
          limit: 50,
          regex: true,
        });
        assert.deepStrictEqual(emitted, [
          {
            type: MESSAGE_TYPES.SEARCH_HISTORY_ERROR,
            query: "[a",
            regex: true,
            code: "invalidPattern",
            pattern: "[a",
            message:
              'Invalid history search pattern "[a": Unterminated character class',
          },
        ]);
      } finally {
        restoreWorkspaceFolders();
      }
    });

    test("returns regex timeouts as a typed webview error", async () => {
      const emitted: any[] = [];
      const restoreWorkspaceFolders = snapshotProperty(
        vscode.workspace,
        "workspaceFolders"
      );
      Object.defineProperty(vscode.workspace, "workspaceFolders", {
        value: [{ uri: vscode.Uri.file(path.join(__dirname, "workspace")) }],
        configurable: true,
      });
      const historySearchService = {
        search: () =>
          Promise.reject(new HistorySearchRegexTimeoutError("(a+)+$")),
      };
      const router = new DashboardMessageRouter(
        (message) => emitted.push(message),
        { sendWorkflowPropertiesToSettings: async () => {} } as any,
        {} as any,
        () => undefined as any,
        historySearchService as any,
        { handleClearWorkflow: async () => {}, updateWorkflowName: () => {} },
        undefined,
        undefined,
        {
          actions: {
            openWorkspaceTarget: async () => ({ status: "unsupported" }),
          },
          getNamedRoots: getVsCodeNamedWorkspaceRoots,
        }
      );
      try {
        await router.route({
          type: MESSAGE_TYPES.SEARCH_HISTORY,
          query: "(a+)+$",
          limit: 50,
          regex: true,
        });
        assert.deepStrictEqual(emitted, [
          {
            type: MESSAGE_TYPES.SEARCH_HISTORY_ERROR,
            query: "(a+)+$",
            regex: true,
            code: SEARCH_HISTORY_ERROR_CODES.REGEX_TIMEOUT,
            pattern: "(a+)+$",
            message: new HistorySearchRegexTimeoutError("(a+)+$").message,
          },
        ]);
      } finally {
        restoreWorkspaceFolders();
      }
    });

    test("a changed filter cancels the in-flight search for the old listing", async () => {
      const recorded: RecordedSearch[] = [];
      const { router, restore } = buildSearchRouter(recorded);
      try {
        const first = router.route({
          type: MESSAGE_TYPES.SEARCH_HISTORY,
          query: "codemirroreditor",
          limit: 50,
          filters: { harnesses: [HARNESS_IDS.CLAUDE_CLI] },
        });
        await settle();
        const second = router.route({
          type: MESSAGE_TYPES.SEARCH_HISTORY,
          query: "codemirroreditor",
          limit: 50,
          filters: { harnesses: [HARNESS_IDS.CODEX_CLI] },
        });
        await settle();
        assert.strictEqual(recorded[0].signal?.aborted, true);

        recorded[0].resolve();
        await first;
        await settle();
        recorded[1].resolve();
        await second;
      } finally {
        restore();
      }
    });
  });
});

suite("DashboardMessageRouter — inline action gate", () => {
  test("inside an inline workflow, deleting its own parent goes through, as it does from the parent", async () => {
    const removed: string[] = [];
    const replies: any[] = [];
    const router = new DashboardMessageRouter(
      () => {},
      { sendWorkflowPropertiesToSettings: async () => {} } as any,
      {
        handleRemoveWorkflowHistory: async (address: {
          workflowKey: string;
        }) => {
          removed.push(address.workflowKey);
          return false;
        },
      } as any,
      () =>
        ({
          hasInlineProjectionFrames: () => true,
          inlineProjectionBaseWorkflowKey: () => "parent",
        }) as any,
      {} as any,
      { handleClearWorkflow: async () => {}, updateWorkflowName: () => {} }
    );
    const ctx = {
      clientTag: "browser:delete",
      postMessage: (message: unknown) => replies.push(message),
    };
    const draft = (workflowKey: string) => ({
      type: MESSAGE_TYPES.REMOVE_WORKFLOW_HISTORY,
      address: { workflowKey, kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT },
    });

    await router.route(draft("other"), ctx);
    await router.route(draft("parent"), ctx);
    assert.deepStrictEqual(removed, ["other", "parent"]);
    assert.deepStrictEqual(replies, []);
  });

  test("refuses unaddressed Run and Save until the client closes its projection", async () => {
    let open = true;
    let runs = 0;
    const replies: any[] = [];
    const router = new DashboardMessageRouter(
      () => {},
      { sendWorkflowPropertiesToSettings: async () => {} } as any,
      {} as any,
      () =>
        ({
          hasInlineProjectionFrames: () => open,
          closeInlineProjection: async () => {
            open = false;
            return null;
          },
          executeLoadedPromptFile: () => {
            runs++;
          },
          publishViewIdentityToViewers: async () => undefined,
        }) as any,
      {} as any,
      { handleClearWorkflow: async () => {}, updateWorkflowName: () => {} }
    );
    const ctx = {
      clientTag: "browser:gate",
      postMessage: (message: unknown) => replies.push(message),
    };
    await router.route({ type: MESSAGE_TYPES.RUN, requestId: "run" }, ctx);
    await router.route(
      { type: MESSAGE_TYPES.EXECUTE_DRAFT, requestId: "draft" },
      ctx
    );
    assert.deepStrictEqual(
      replies.map((reply) => [reply.type, reply.action, reply.requestId]),
      [
        [
          MESSAGE_TYPES.INLINE_PROJECTION_ACTION_REFUSED,
          MESSAGE_TYPES.RUN,
          "run",
        ],
        [
          MESSAGE_TYPES.INLINE_PROJECTION_ACTION_REFUSED,
          MESSAGE_TYPES.EXECUTE_DRAFT,
          "draft",
        ],
      ]
    );
    assert.strictEqual(runs, 0);
    await router.route(
      { type: MESSAGE_TYPES.CLOSE_INLINE_PROJECTION, toDepth: 0 },
      ctx
    );
    await router.route({ type: MESSAGE_TYPES.RUN }, ctx);
    assert.strictEqual(runs, 1);
  });
});

suite("DashboardMessageRouter — inline queue action gate", () => {
  function makeRouter(submitted: Array<{ text: string; action: unknown }>) {
    return new DashboardMessageRouter(
      () => {},
      { sendWorkflowPropertiesToSettings: async () => {} } as any,
      {} as any,
      () =>
        ({
          hasInlineProjectionFrames: () => true,
          executeEphemeralPrompt: async (
            text: string,
            _p: unknown,
            action: unknown
          ) => {
            submitted.push({ text, action });
          },
          publishViewIdentityToViewers: async () => undefined,
        }) as any,
      {} as any,
      { handleClearWorkflow: async () => {}, updateWorkflowName: () => {} }
    );
  }

  test("the request predicate admits EXECUTE_PROMPT only for its queue actions", () => {
    for (const action of [ACTION_TYPES.QUEUE, ACTION_TYPES.QUEUE_NEXT]) {
      assert.strictEqual(
        isInlineProjectionAllowedRequest({
          type: MESSAGE_TYPES.EXECUTE_PROMPT,
          action,
        }),
        true,
        action
      );
    }
    for (const action of [
      ACTION_TYPES.RUN,
      ACTION_TYPES.RUN_NEXT,
      ACTION_TYPES.RUN_BEFORE_CURRENT,
      ACTION_TYPES.RUN_PARALLEL,
      undefined,
    ]) {
      assert.strictEqual(
        isInlineProjectionAllowedRequest({
          type: MESSAGE_TYPES.EXECUTE_PROMPT,
          action,
        }),
        false,
        String(action)
      );
    }
    // Every other message keeps its per-type verdict, whatever its action.
    assert.strictEqual(
      isInlineProjectionAllowedRequest({
        type: MESSAGE_TYPES.UPDATE_PROMPT,
        action: ACTION_TYPES.RUN,
      }),
      true
    );
    assert.strictEqual(
      isInlineProjectionAllowedRequest({
        type: MESSAGE_TYPES.RUN,
        action: ACTION_TYPES.QUEUE,
      }),
      false
    );
    assert.strictEqual(isInlineProjectionAllowedRequest(undefined), false);
  });

  test("serves a queue submission and refuses every run action before its handler", async () => {
    const submitted: Array<{ text: string; action: unknown }> = [];
    const replies: any[] = [];
    const router = makeRouter(submitted);
    const ctx = {
      clientTag: "browser:queue-gate",
      postMessage: (message: unknown) => replies.push(message),
    };

    await router.route(
      {
        type: MESSAGE_TYPES.EXECUTE_PROMPT,
        text: "queued",
        properties: {},
        action: ACTION_TYPES.QUEUE,
      },
      ctx
    );
    assert.deepStrictEqual(submitted, [
      { text: "queued", action: ACTION_TYPES.QUEUE },
    ]);

    for (const action of [
      ACTION_TYPES.RUN,
      ACTION_TYPES.RUN_NEXT,
      ACTION_TYPES.RUN_BEFORE_CURRENT,
      ACTION_TYPES.RUN_PARALLEL,
    ]) {
      replies.length = 0;
      await router.route(
        {
          type: MESSAGE_TYPES.EXECUTE_PROMPT,
          text: "run it",
          properties: {},
          action,
        },
        ctx
      );
      assert.deepStrictEqual(
        replies.map((reply) => [reply.type, reply.action]),
        [
          [
            MESSAGE_TYPES.INLINE_PROJECTION_ACTION_REFUSED,
            MESSAGE_TYPES.EXECUTE_PROMPT,
          ],
        ],
        action
      );
    }
    assert.strictEqual(
      submitted.length,
      1,
      "no run action reached the handler"
    );
  });
});

suite("DashboardMessageRouter — inline read-only editor support", () => {
  const inlineAddress = {
    workflowKey: "wf",
    kind: WORKFLOW_VIEW_ADDRESS_KIND.INLINE,
    base: { workflowKey: "wf", kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT },
    inlinePath: ["s1"],
  };

  function makeRouter(calls: string[]) {
    return new DashboardMessageRouter(
      () => {},
      { sendWorkflowPropertiesToSettings: async () => {} } as any,
      {} as any,
      () =>
        ({
          hasInlineProjectionFrames: () => true,
          viewsInlineProjection: () => true,
          buildExecutionPreviewForClient: async () => {
            calls.push("preview");
            throw new Error("must not preview the parent");
          },
          executeLoadedPromptFile: () => {
            calls.push("run");
          },
          publishViewIdentityToViewers: async () => undefined,
        }) as any,
      {} as any,
      { handleClearWorkflow: async () => {}, updateWorkflowName: () => {} }
    );
  }

  test("allows the read-only editor-support messages and still refuses Run, Save and the rest", () => {
    for (const type of [
      MESSAGE_TYPES.REQUEST_EXECUTION_PREVIEW,
      MESSAGE_TYPES.REQUEST_ATTACHMENT_TOKEN_COUNTS,
      MESSAGE_TYPES.REQUEST_PRIOR_CONTEXT_PREVIEW,
      MESSAGE_TYPES.VALIDATE_FILE_REF,
      MESSAGE_TYPES.VALIDATE_CONTEXT_REFS,
      MESSAGE_TYPES.VALIDATE_WORKFLOW_DOCUMENT,
      MESSAGE_TYPES.BRANCH_LIST_REQUEST,
      MESSAGE_TYPES.WORKTREE_DIRECTORY_LIST_REQUEST,
      MESSAGE_TYPES.OPEN_FILE,
      MESSAGE_TYPES.REQUEST_FILE_PREVIEW_URI,
    ]) {
      assert.strictEqual(
        isInlineProjectionAllowedRequest({ type }),
        true,
        type
      );
    }
    for (const type of [
      MESSAGE_TYPES.RUN,
      MESSAGE_TYPES.EXECUTE_DRAFT,
      MESSAGE_TYPES.CONVERT_PROMPT_TO_FILE,
      MESSAGE_TYPES.SAVE_OUTPUT_SNAPSHOT,
      MESSAGE_TYPES.EXPORT_CONTENT_PREVIEW,
    ]) {
      assert.strictEqual(
        isInlineProjectionAllowedRequest({ type }),
        false,
        type
      );
    }
  });

  test("a message naming an INLINE address passes the gate when allow-listed", async () => {
    const calls: string[] = [];
    const replies: any[] = [];
    const router = makeRouter(calls);
    await router.route(
      {
        type: MESSAGE_TYPES.VALIDATE_WORKFLOW_DOCUMENT,
        seq: 1,
        text: "steps: []",
        kind: CTRLYOKE_FILE_KINDS.WORKFLOW_YAML,
        address: inlineAddress,
      },
      {
        clientTag: "browser:inline-editor",
        postMessage: (message: unknown) => replies.push(message),
      }
    );
    assert.deepStrictEqual(
      replies.map((reply) => reply.type),
      [MESSAGE_TYPES.WORKFLOW_DOCUMENT_DIAGNOSTICS]
    );

    // A message that is not allow-listed is still refused for the address.
    replies.length = 0;
    await router.route(
      { type: MESSAGE_TYPES.RUN, requestId: "run", address: inlineAddress },
      {
        clientTag: "browser:inline-editor",
        postMessage: (message: unknown) => replies.push(message),
      }
    );
    assert.deepStrictEqual(
      replies.map((reply) => reply.type),
      [MESSAGE_TYPES.INLINE_PROJECTION_ACTION_REFUSED]
    );
    assert.deepStrictEqual(calls, []);
  });
});

suite("DashboardMessageRouter — inline message classification", () => {
  test("every classified type carries a known policy, and an unknown type is refused", () => {
    const policies = new Set<string>(Object.values(INLINE_PROJECTION_POLICY));
    const messageTypes = new Set<string>(Object.values(MESSAGE_TYPES));
    for (const [type, policy] of Object.entries(
      INLINE_PROJECTION_MESSAGE_POLICY
    )) {
      assert.ok(policies.has(policy), `${type} policy`);
      assert.ok(messageTypes.has(type), `${type} is a message type`);
    }
    assert.strictEqual(
      isInlineProjectionAllowedRequest({ type: "notARealMessage" }),
      false
    );
    assert.strictEqual(isInlineProjectionAllowedRequest({}), false);
  });

  test("workflow switches, pickers and addressed actions pass the gate; the bound parent's own run stays refused", () => {
    const expected: Array<[string, string]> = [
      [MESSAGE_TYPES.CLEAR_WORKFLOW, INLINE_PROJECTION_POLICY.SWITCHES],
      [MESSAGE_TYPES.CREATE_WORKFLOW, INLINE_PROJECTION_POLICY.SWITCHES],
      [MESSAGE_TYPES.SELECT_FILE, INLINE_PROJECTION_POLICY.SWITCHES],
      [MESSAGE_TYPES.LOAD_WORKFLOW, INLINE_PROJECTION_POLICY.SWITCHES],
      [MESSAGE_TYPES.SWITCH_WORKFLOW, INLINE_PROJECTION_POLICY.SWITCHES],
      [MESSAGE_TYPES.NEW_WORKFLOW, INLINE_PROJECTION_POLICY.WORKSPACE_GLOBAL],
      [
        MESSAGE_TYPES.TEMPLATE_SELECTED,
        INLINE_PROJECTION_POLICY.WORKSPACE_GLOBAL,
      ],
      [MESSAGE_TYPES.SAVE_WORKFLOW, INLINE_PROJECTION_POLICY.ADDRESSED],
      [MESSAGE_TYPES.STOP_RUN, INLINE_PROJECTION_POLICY.ADDRESSED],
      [
        MESSAGE_TYPES.TOGGLE_WORKFLOW_FAVORITE,
        INLINE_PROJECTION_POLICY.ADDRESSED,
      ],
      [
        MESSAGE_TYPES.REMOVE_WORKFLOW_HISTORY,
        INLINE_PROJECTION_POLICY.ADDRESSED,
      ],
    ];
    for (const [type, policy] of expected) {
      assert.strictEqual(
        INLINE_PROJECTION_MESSAGE_POLICY[
          type as keyof typeof INLINE_PROJECTION_MESSAGE_POLICY
        ],
        policy,
        type
      );
      assert.strictEqual(
        isInlineProjectionAllowedRequest({ type }),
        true,
        type
      );
    }
    for (const type of [MESSAGE_TYPES.RUN, MESSAGE_TYPES.CONTINUE_RUN]) {
      assert.strictEqual(
        isInlineProjectionAllowedRequest({ type }),
        false,
        type
      );
    }
  });

  test("Test run messages are served from a projection while ordinary Run stays refused", () => {
    for (const type of [
      MESSAGE_TYPES.RUN_INLINE_TEST,
      MESSAGE_TYPES.LOAD_INLINE_TEST_RUNS,
      MESSAGE_TYPES.COPY_INLINE_DEFINITION,
      MESSAGE_TYPES.EXTRACT_INLINE_DEFINITION,
    ]) {
      assert.strictEqual(
        INLINE_PROJECTION_MESSAGE_POLICY[type],
        INLINE_PROJECTION_POLICY.SERVED,
        type
      );
      assert.strictEqual(isInlineProjectionAllowedRequest({ type }), true);
    }
    assert.strictEqual(
      isInlineProjectionAllowedRequest({
        type: MESSAGE_TYPES.EXECUTE_PROMPT,
        action: ACTION_TYPES.RUN,
      }),
      false
    );
  });

  test("global settings and registries are allowed; run, parent-scoped roots and history deletion are not", () => {
    for (const type of [
      MESSAGE_TYPES.GLOBAL_SETTINGS_LOAD_REQUEST,
      MESSAGE_TYPES.UPDATE_GLOBAL_SETTING,
      MESSAGE_TYPES.UPDATE_CONFIG,
      MESSAGE_TYPES.REQUEST_MCP_REGISTRY_SERVERS,
      MESSAGE_TYPES.REQUEST_SKILLS_REGISTRY_SEARCH,
      MESSAGE_TYPES.REQUEST_LSP_SERVERS,
      MESSAGE_TYPES.THEME_VARS_CAPTURED,
      MESSAGE_TYPES.LOAD_RUN_SUMMARIES,
      MESSAGE_TYPES.TERMINAL_VIEWPORT_HINT,
      MESSAGE_TYPES.NORMALIZE_SUB_WORKFLOW_STEP_FILE,
    ]) {
      assert.strictEqual(
        isInlineProjectionAllowedRequest({ type }),
        true,
        type
      );
    }
    for (const type of [
      MESSAGE_TYPES.RUN,
      MESSAGE_TYPES.CONTINUE_RUN,
      MESSAGE_TYPES.SELECT_SUB_WORKFLOW_STEP_FILE,
    ]) {
      assert.strictEqual(
        isInlineProjectionAllowedRequest({ type }),
        false,
        type
      );
    }
    // The workflow-scoped form edits the bound parent's own roots.
    assert.strictEqual(
      isInlineProjectionAllowedRequest({
        type: MESSAGE_TYPES.BROWSE_AND_ADD_EXTERNAL_ROOT,
        scope: "workspace",
      }),
      true
    );
    assert.strictEqual(
      isInlineProjectionAllowedRequest({
        type: MESSAGE_TYPES.BROWSE_AND_ADD_EXTERNAL_ROOT,
        scope: "workflow",
        target: PROMPT_PROPERTIES.TRUSTED_EXTERNAL_ROOTS,
      }),
      false
    );
  });

  test("with frames open, settings messages reach their handlers and a parent-scoped root write is refused", async () => {
    const calls: string[] = [];
    const replies: any[] = [];
    const router = new DashboardMessageRouter(
      () => {},
      {
        sendWorkflowPropertiesToSettings: async () => {},
        handleGlobalSettingsLoadRequest: () => {
          calls.push("load");
        },
        handleUpdateGlobalSetting: async () => {
          calls.push("update");
        },
        handleBrowseAndAddExternalRoot: async () => {
          calls.push("browse-root");
        },
      } as any,
      {} as any,
      () =>
        ({
          hasInlineProjectionFrames: () => true,
          executeLoadedPromptFile: () => {
            calls.push("run");
          },
        }) as any,
      {} as any,
      { handleClearWorkflow: async () => {}, updateWorkflowName: () => {} }
    );
    const ctx = {
      clientTag: "browser:settings-gate",
      postMessage: (message: unknown) => replies.push(message),
    };
    await router.route(
      { type: MESSAGE_TYPES.GLOBAL_SETTINGS_LOAD_REQUEST },
      ctx
    );
    await router.route(
      {
        type: MESSAGE_TYPES.UPDATE_GLOBAL_SETTING,
        path: "ui.showCostEstimates",
        value: true,
        scope: "workspace",
      },
      ctx
    );
    await router.route(
      { type: MESSAGE_TYPES.BROWSE_AND_ADD_EXTERNAL_ROOT, scope: "workspace" },
      ctx
    );
    assert.deepStrictEqual(calls, ["load", "update", "browse-root"]);
    assert.strictEqual(replies.length, 0);

    await router.route(
      {
        type: MESSAGE_TYPES.BROWSE_AND_ADD_EXTERNAL_ROOT,
        scope: "workflow",
        target: PROMPT_PROPERTIES.TRUSTED_EXTERNAL_ROOTS,
      },
      ctx
    );
    await router.route({ type: MESSAGE_TYPES.RUN }, ctx);
    assert.deepStrictEqual(calls, ["load", "update", "browse-root"]);
    assert.deepStrictEqual(
      replies.map((reply) => [reply.type, reply.action]),
      [
        [
          MESSAGE_TYPES.INLINE_PROJECTION_ACTION_REFUSED,
          MESSAGE_TYPES.BROWSE_AND_ADD_EXTERNAL_ROOT,
        ],
        [MESSAGE_TYPES.INLINE_PROJECTION_ACTION_REFUSED, MESSAGE_TYPES.RUN],
      ]
    );
  });
});

suite("DashboardMessageRouter — LOAD_RUN_VIEW_PAGES", () => {
  function makeRouter(
    loadRunViewPagesForClient: (...args: unknown[]) => Promise<void>
  ): DashboardMessageRouter {
    return new DashboardMessageRouter(
      () => {},
      { sendWorkflowPropertiesToSettings: async () => {} } as any,
      {} as any,
      () => ({ loadRunViewPagesForClient }) as any,
      {} as any,
      { handleClearWorkflow: async () => {}, updateWorkflowName: () => {} }
    );
  }

  const address = {
    workflowKey: "workflow-a",
    kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
    runRef: "run-2026-01-01T00-00-00-000Z",
  };

  test("is a recognized client message and reaches the orchestrator with the sender's id", async () => {
    assert.ok(isClientMessageType(MESSAGE_TYPES.LOAD_RUN_VIEW_PAGES));
    const calls: unknown[][] = [];
    const router = makeRouter(async (...args) => {
      calls.push(args);
    });
    await router.route(
      {
        type: MESSAGE_TYPES.LOAD_RUN_VIEW_PAGES,
        address,
        requestId: "pages-1",
        pageIds: ["e0-1@5"],
        nextSequence: 5,
      },
      { clientTag: "browser:1", postMessage: () => {} }
    );
    assert.strictEqual(calls.length, 1);
    assert.deepStrictEqual(calls[0][0], {
      address,
      requestId: "pages-1",
      pageIds: ["e0-1@5"],
      nextSequence: 5,
    });
    assert.strictEqual(calls[0][2], "browser:1");
  });

  test("ignores a malformed request without calling the orchestrator", async () => {
    let called = 0;
    const router = makeRouter(async () => {
      called++;
    });
    await router.route(
      {
        type: MESSAGE_TYPES.LOAD_RUN_VIEW_PAGES,
        address,
        requestId: "pages-2",
        pageIds: [1],
        nextSequence: 5,
      },
      { clientTag: "browser:1", postMessage: () => {} }
    );
    assert.strictEqual(called, 0);
  });
});

suite("DashboardMessageRouter — FIND_IN_RUN_VIEW", () => {
  test("routes valid requests and ignores malformed requests", async () => {
    const calls: unknown[][] = [];
    const router = new DashboardMessageRouter(
      () => {},
      { sendWorkflowPropertiesToSettings: async () => {} } as any,
      {} as any,
      () =>
        ({
          findInRunViewForClient: async (...args: unknown[]) => {
            calls.push(args);
          },
        }) as any,
      {} as any,
      { handleClearWorkflow: async () => {}, updateWorkflowName: () => {} }
    );
    const request = {
      type: MESSAGE_TYPES.FIND_IN_RUN_VIEW,
      address: {
        workflowKey: "workflow-a",
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: "run-2026-01-01T00-00-00-000Z",
      },
      requestId: "find",
      nextSequence: 5,
      query: "needle",
      caseSensitive: false,
    };
    assert.ok(isClientMessageType(request.type));
    await router.route(request, {
      clientTag: "browser:1",
      postMessage: () => {},
    });
    await router.route(
      { ...request, caseSensitive: "false" },
      { clientTag: "browser:1", postMessage: () => {} }
    );
    assert.strictEqual(calls.length, 1);
    assert.strictEqual(calls[0][2], "browser:1");
  });
});

suite("DashboardMessageRouter — run-mode inline frame gate", () => {
  function makeRouter(boundToLiveChild: boolean, joinedChild = false) {
    const reached: string[] = [];
    const stoppedAddresses: unknown[] = [];
    const router = new DashboardMessageRouter(
      () => {},
      { sendWorkflowPropertiesToSettings: async () => {} } as any,
      {} as any,
      () =>
        ({
          hasInlineProjectionFrames: () => true,
          inlineProjectionTopFrameMode: () => INLINE_FRAME_MODES.RUN,
          isBoundToLiveChildRun: () => boundToLiveChild,
          showsJoinedChildRun: () => joinedChild,
          isInitialized: () => true,
          publishViewIdentityToViewers: async () => undefined,
          prepareDefinitionMutation: async () => undefined,
          deletePromptFromQueue: async () => {
            reached.push(MESSAGE_TYPES.DELETE_PROMPT);
            return undefined;
          },
          executeEphemeralPrompt: async (
            _text: string,
            _properties: unknown,
            action: string
          ) => {
            reached.push(`${MESSAGE_TYPES.EXECUTE_PROMPT}:${action}`);
          },
          continueShownChildRun: async (
            _clientId: string,
            address: unknown,
            expectedDefinitionRevision: number
          ) => {
            reached.push(MESSAGE_TYPES.CONTINUE_CHILD_RUN);
            stoppedAddresses.push({ address, expectedDefinitionRevision });
          },
          sendSteerMessage: async () => {
            reached.push(MESSAGE_TYPES.SEND_STEER_MESSAGE);
          },
          respondToHeadlessApproval: () => {
            reached.push(MESSAGE_TYPES.RESPOND_TO_HEADLESS_APPROVAL);
            return true;
          },
          stopShownChildRun: async (_clientId: string, address: unknown) => {
            reached.push(MESSAGE_TYPES.STOP_CHILD_RUN);
            stoppedAddresses.push(address);
          },
        }) as any,
      {} as any,
      { handleClearWorkflow: async () => {}, updateWorkflowName: () => {} }
    );
    return { router, reached, stoppedAddresses };
  }
  const failures = (replies: any[]) =>
    replies
      .filter(
        (reply) => reply.type === MESSAGE_TYPES.INLINE_PROJECTION_ACTION_REFUSED
      )
      .map((reply) => reply.action);

  test("a headless approval and a steer reach the handler when bound to the live child", async () => {
    const { router, reached } = makeRouter(true);
    const replies: any[] = [];
    const ctx = {
      clientTag: "browser:child-live",
      postMessage: (message: unknown) => replies.push(message),
    };
    await router.route(
      {
        type: MESSAGE_TYPES.RESPOND_TO_HEADLESS_APPROVAL,
        decision: APPROVAL_DECISIONS.DENY,
      },
      ctx
    );
    await router.route({ type: MESSAGE_TYPES.SEND_STEER_MESSAGE }, ctx);
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
    assert.deepStrictEqual(reached, [
      MESSAGE_TYPES.RESPOND_TO_HEADLESS_APPROVAL,
      MESSAGE_TYPES.SEND_STEER_MESSAGE,
    ]);
    assert.deepStrictEqual(failures(replies), []);
  });

  test("live controls are refused when the client is not bound to the live child", async () => {
    const { router, reached } = makeRouter(false);
    const replies: any[] = [];
    const ctx = {
      clientTag: "browser:child-settled",
      postMessage: (message: unknown) => replies.push(message),
    };
    await router.route({ type: MESSAGE_TYPES.SEND_STEER_MESSAGE }, ctx);
    assert.deepStrictEqual(reached, []);
    assert.deepStrictEqual(failures(replies), [
      MESSAGE_TYPES.SEND_STEER_MESSAGE,
    ]);
  });

  const stopChildMessage = {
    type: MESSAGE_TYPES.STOP_CHILD_RUN,
    address: {
      workflowKey: "workflow-a",
      kind: WORKFLOW_VIEW_ADDRESS_KIND.INLINE,
      base: {
        workflowKey: "workflow-a",
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: "run-2026-01-01T00-00-00-000Z",
      },
      inlinePath: ["step-1"],
    },
  };

  test("Stop for the child reaches the orchestrator with the frame's address when bound to the live child", async () => {
    const { router, reached, stoppedAddresses } = makeRouter(true);
    const replies: any[] = [];
    await router.route(stopChildMessage, {
      clientTag: "browser:child-stop",
      postMessage: (message: unknown) => replies.push(message),
    });
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
    assert.deepStrictEqual(reached, [MESSAGE_TYPES.STOP_CHILD_RUN]);
    assert.deepStrictEqual(stoppedAddresses, [stopChildMessage.address]);
    assert.deepStrictEqual(failures(replies), []);
  });

  test("Stop for the child is refused when the client is not bound to the live child", async () => {
    const { router, reached } = makeRouter(false);
    const replies: any[] = [];
    await router.route(stopChildMessage, {
      clientTag: "browser:child-stop-unbound",
      postMessage: (message: unknown) => replies.push(message),
    });
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
    assert.deepStrictEqual(reached, []);
  });

  test("a definition edit is refused in a run-mode frame even when bound to the live child", async () => {
    const { router, reached } = makeRouter(true);
    const replies: any[] = [];
    const ctx = {
      clientTag: "browser:child-edit",
      postMessage: (message: unknown) => replies.push(message),
    };
    await router.route({ type: MESSAGE_TYPES.UPDATE_PROMPT }, ctx);
    assert.deepStrictEqual(reached, []);
    assert.deepStrictEqual(failures(replies), [MESSAGE_TYPES.UPDATE_PROMPT]);
  });

  test("a joined child's frame refuses continue-from-step, Re-run and the parent's continue", async () => {
    const { router, reached } = makeRouter(false, true);
    const replies: any[] = [];
    const ctx = {
      clientTag: "browser:joined-child-refusals",
      postMessage: (message: unknown) => replies.push(message),
    };
    const refused: Array<Record<string, unknown>> = [
      { type: MESSAGE_TYPES.UPDATE_WORKFLOW_NAME },
      // Continue from step N (a rewind) and discarding a pending one.
      { type: MESSAGE_TYPES.SET_START_POSITION },
      { type: MESSAGE_TYPES.DISCARD_CONTINUATION },
      // Re-run, or continuing/starting the parent from the child's frame.
      { type: MESSAGE_TYPES.SEED_NEW_RUN },
      { type: MESSAGE_TYPES.START_NEW_RUN_INSTEAD },
      { type: MESSAGE_TYPES.CONTINUE_RUN },
      { type: MESSAGE_TYPES.APPEND_AND_CONTINUE_RUN },
      // A parallel lane would join the bound parent's live group.
      { type: MESSAGE_TYPES.EXECUTE_PROMPT, action: ACTION_TYPES.RUN_PARALLEL },
    ];
    for (const message of refused) await router.route(message, ctx);
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
    assert.deepStrictEqual(reached, []);
    assert.deepStrictEqual(
      failures(replies),
      refused.map((message) => String(message.type))
    );
  });

  test("a joined child's frame routes step edits, the composer's Queue and Run, and Continue to the orchestrator", async () => {
    const { router, reached, stoppedAddresses } = makeRouter(false, true);
    const replies: any[] = [];
    const ctx = {
      clientTag: "browser:joined-child",
      postMessage: (message: unknown) => replies.push(message),
    };
    const mutation = {
      address: stopChildMessage.address,
      expectedDefinitionRevision: 4,
      expectedDescriptorRevision: 1,
    };
    await router.route(
      { type: MESSAGE_TYPES.DELETE_PROMPT, indices: [1], mutation },
      ctx
    );
    for (const action of [ACTION_TYPES.QUEUE, ACTION_TYPES.RUN]) {
      await router.route(
        {
          type: MESSAGE_TYPES.EXECUTE_PROMPT,
          text: "follow up",
          action,
          mutation,
        },
        ctx
      );
    }
    await router.route(
      {
        type: MESSAGE_TYPES.CONTINUE_CHILD_RUN,
        address: stopChildMessage.address,
        expectedDefinitionRevision: 4,
      },
      ctx
    );
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
    assert.deepStrictEqual(reached, [
      MESSAGE_TYPES.DELETE_PROMPT,
      `${MESSAGE_TYPES.EXECUTE_PROMPT}:${ACTION_TYPES.QUEUE}`,
      `${MESSAGE_TYPES.EXECUTE_PROMPT}:${ACTION_TYPES.RUN}`,
      MESSAGE_TYPES.CONTINUE_CHILD_RUN,
    ]);
    assert.deepStrictEqual(stoppedAddresses, [
      { address: stopChildMessage.address, expectedDefinitionRevision: 4 },
    ]);
    assert.deepStrictEqual(failures(replies), []);
  });

  test("a joined child's frame still refuses its name, Run in Parallel, and other runs' Continue", async () => {
    const { router, reached } = makeRouter(false, true);
    const replies: any[] = [];
    const ctx = {
      clientTag: "browser:joined-child-refused",
      postMessage: (message: unknown) => replies.push(message),
    };
    await router.route({ type: MESSAGE_TYPES.UPDATE_WORKFLOW_NAME }, ctx);
    await router.route(
      {
        type: MESSAGE_TYPES.EXECUTE_PROMPT,
        text: "x",
        action: ACTION_TYPES.RUN_PARALLEL,
      },
      ctx
    );
    await router.route({ type: MESSAGE_TYPES.CONTINUE_RUN }, ctx);
    for (let i = 0; i < 5; i += 1) await Promise.resolve();
    assert.deepStrictEqual(reached, []);
    assert.deepStrictEqual(failures(replies), [
      MESSAGE_TYPES.UPDATE_WORKFLOW_NAME,
      MESSAGE_TYPES.EXECUTE_PROMPT,
      MESSAGE_TYPES.CONTINUE_RUN,
    ]);
  });

  test("Continue for a child is refused in a frame that does not show a joined child", async () => {
    const { router, reached } = makeRouter(true, false);
    const replies: any[] = [];
    await router.route(
      {
        type: MESSAGE_TYPES.CONTINUE_CHILD_RUN,
        address: stopChildMessage.address,
        expectedDefinitionRevision: 1,
      },
      {
        clientTag: "browser:file-child",
        postMessage: (message: unknown) => replies.push(message),
      }
    );
    assert.deepStrictEqual(reached, []);
    assert.deepStrictEqual(failures(replies), [
      MESSAGE_TYPES.CONTINUE_CHILD_RUN,
    ]);
  });
});
