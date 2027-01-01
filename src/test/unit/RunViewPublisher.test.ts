import { setup, suite, teardown, test } from "mocha";
import * as assert from "assert";
import { createHash } from "crypto";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import {
  RunViewPublisher,
  runAddressOfViewAddress,
  type RunViewPublisherExternalRunWatchPort,
  type RunViewPublisherInstance,
  type RunViewPublisherLineageRepository,
  type RunViewPublisherRegistryPort,
} from "../../core/orchestration/RunViewPublisher";
import {
  RunUnavailableError,
  workflowActionFailureReason,
} from "../../core/orchestration/RunUnavailableError";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import {
  CLI_EVENT_TYPES,
  EXECUTION_STATES,
  FAILURE_KINDS,
  MESSAGE_TYPES,
  PROMPT_TERMINAL_STATUS,
  RESOLVED_WORKFLOW_SOURCE_STATES,
  RUN_END_REASON_KINDS,
  RUN_UNAVAILABLE_NOTICES,
  RUN_WARNING_KINDS,
  STEP_KEY_FORMAT,
  WORKFLOW_ACTION_FAILURE_REASONS,
  WORKFLOW_VIEW_ADDRESS_KIND,
  type ExecutionState,
} from "../../types/DashboardConstants";
import type {
  WorkflowKey,
  WorkflowSummary,
  WorkflowViewAddress,
  RunRef,
} from "../../types/CtrlYokeTypes";
import { requireLineageViewAddress } from "../../utils/WorkflowViewAddress";
import type { RunAddress } from "../../types/SubWorkflowTypes";
import { TimelineRecorder } from "../../core/orchestration/TimelineRecorder";
import { RunMetadataScanner } from "../../core/orchestration/RunMetadataScanner";
import { clearRunWarningsCache } from "../../core/orchestration/RunWarningsCache";
import { clearRunSummaryCache } from "../../core/orchestration/RunSummaryCache";
import { TIMELINE_EVENT_TYPES } from "../../types/WorkflowTimelineTypes";
import {
  writeJoinedRunFileFixture,
  childRunFilePath,
} from "../helpers/childRunTree";
import { writeReadableChildRunFixture } from "../helpers/childRunTree";
import { createRunParent } from "../helpers/inlineProjectionHarness";
import { childSegmentOfInlineSegment } from "../../utils/ChildRunSelector";
import type {
  InlineViewAddress,
  WorkflowStep,
} from "../../types/CtrlYokeTypes";
import type { IDashboardSink } from "../../types/IDashboardSink";
import type { MessageBatchMessage } from "../../types/WebviewMessageTypes";
import { OutputHistoryManager } from "../../core/orchestration/OutputHistoryManager";
import { FINAL_STEP_PHASES } from "../../types/DashboardConstants";
import {
  RunSecretRedactor,
  secretRedactionService,
} from "../../utils/SecretRedactionService";

class FakeInstance implements RunViewPublisherInstance {
  constructor(
    public readonly id: string,
    private readonly workingFilePath: string,
    private readonly activeStepIndices: number[] = [],
    private readonly events: string[] = []
  ) {}

  getSummary(): WorkflowSummary {
    return {
      id: this.id,
      workflowName: "Test workflow",
      filePath: this.workingFilePath,
      workingFilePath: this.workingFilePath,
      executionState: EXECUTION_STATES.IDLE,
      currentStep: 0,
      totalSteps: 1,
    };
  }

  replayBufferedOutputTo(_sink: IDashboardSink): void {
    this.events.push("buffer");
  }

  getActiveStepIndices(): number[] {
    return this.activeStepIndices;
  }

  replayOpenHeadlessControlTargets(): void {
    this.events.push("headlessTargets");
  }

  replayPendingHeadlessApprovals(): void {
    this.events.push("headlessApprovals");
  }

  getRunViewLiveState(): RunViewPublisherInstance["getRunViewLiveState"] extends () => infer T
    ? T
    : never {
    return {
      executionState: EXECUTION_STATES.RUNNING,
      currentIndex: 0,
      steps: [{ prompt: "one" }],
      results: [],
      parallelGroups: [],
      finalStep: null,
      finalStepRuntime: undefined,
      workflowProperties: {},
      schemaWarnings: [],
    };
  }
}

/** A child run's resident instance whose queue and execution state a test sets. */
class ChildStateFakeInstance extends FakeInstance {
  executionState: ExecutionState = EXECUTION_STATES.IDLE;

  constructor(id: string, workingFilePath: string, events: string[]) {
    super(id, workingFilePath, [], events);
  }

  override getSummary(): WorkflowSummary {
    return { ...super.getSummary(), executionState: this.executionState };
  }

  override getRunViewLiveState(): NonNullable<
    ReturnType<FakeInstance["getRunViewLiveState"]>
  > {
    const base = super.getRunViewLiveState();
    assert.ok(base);
    return {
      ...base,
      executionState: this.executionState,
      steps: [{ prompt: "stale prompt" }],
    };
  }
}

/** Replays a few buffered outputs the way OutputCaptureBuffer.replayTo does. */
class ReplayingFakeInstance extends FakeInstance {
  override replayBufferedOutputTo(sink: IDashboardSink): void {
    super.replayBufferedOutputTo(sink);
    sink.updateRetryAttempt(0, 1, 3);
    sink.updateCliOutput(0, { text: "first" }, undefined, "one");
    sink.updateCliOutput(0, { text: "second" }, undefined, "one");
    sink.updateFinalStepOutput(0, { text: "final" }, undefined, "final");
  }
}

class FakeRegistry implements RunViewPublisherRegistryPort {
  private readonly addresses = new Map<string, WorkflowViewAddress | null>();
  private readonly sinks = new Map<string, (message: unknown) => void>();
  private readonly bindings = new Set<string>();
  private readonly viewed = new Map<string, string | null>();
  private readonly lineageInstances = new Map<WorkflowKey, FakeInstance>();
  private readonly instances = new Map<string, FakeInstance>();

  constructor(private readonly events: string[]) {}

  addInstance(workflowKey: WorkflowKey, instance: FakeInstance): void {
    this.lineageInstances.set(workflowKey, instance);
    this.instances.set(instance.id, instance);
  }

  addViewer(
    clientId: string,
    address: WorkflowViewAddress,
    send: (message: unknown) => void
  ): void {
    this.addresses.set(clientId, address);
    this.sinks.set(clientId, send);
  }

  getViewAddressRegistry(): Map<string, WorkflowViewAddress | null> {
    return this.addresses;
  }

  setViewAddress(clientId: string, address: WorkflowViewAddress): void {
    this.addresses.set(clientId, address);
  }

  getViewMessageSinks(): Map<string, (message: unknown) => void> {
    return this.sinks;
  }

  getLineageBindingClients(): Set<string> {
    return this.bindings;
  }

  getViewedWorkflowId(clientId: string): string | null {
    return this.viewed.get(clientId) ?? null;
  }

  setViewedWorkflowId(clientId: string, workflowId: string | null): void {
    this.events.push("bind");
    this.viewed.set(clientId, workflowId);
  }

  findInstanceForLineage(workflowKey: WorkflowKey): FakeInstance | undefined {
    return this.lineageInstances.get(workflowKey);
  }

  findInstance(workflowId: string): FakeInstance | undefined {
    return this.instances.get(workflowId);
  }

  private readonly runInstances = new Map<string, FakeInstance>();

  addRunInstance(address: RunAddress, instance: FakeInstance): void {
    this.runInstances.set(JSON.stringify(address), instance);
    this.instances.set(instance.id, instance);
  }

  findInstanceForRunAddress(address: RunAddress): FakeInstance | undefined {
    return this.runInstances.get(JSON.stringify(address));
  }
}

class FakeLineageRepository implements RunViewPublisherLineageRepository {
  constructor(
    private readonly events: string[],
    public importedFrom?: NonNullable<
      import("../../types/CtrlYokeTypes").WorkflowLineageDescriptor["importedFrom"]
    >
  ) {}

  public descriptorMissing = false;

  async readDescriptor(): Promise<{
    revision: number;
    lastModifiedAt: number;
    workflowName: string;
    isSystemGenerated: boolean;
    importedFrom?: NonNullable<
      import("../../types/CtrlYokeTypes").WorkflowLineageDescriptor["importedFrom"]
    >;
  }> {
    this.events.push("read");
    if (this.descriptorMissing) throw new Error("ENOENT: no descriptor");
    return {
      revision: 3,
      lastModifiedAt: 12,
      workflowName: "fixture",
      isSystemGenerated: false,
      importedFrom: this.importedFrom,
    };
  }
}

class FakeExternalRunWatch implements RunViewPublisherExternalRunWatchPort {
  readonly watchedRows: string[] = [];
  readonly unwatchedRows: string[] = [];
  ensureExternalRunWatchSession?: (workingFilePath: string) => Promise<boolean>;

  async watchChildRows(clientId: string): Promise<void> {
    this.watchedRows.push(clientId);
  }

  unwatchChildRows(clientId: string): void {
    this.unwatchedRows.push(clientId);
  }

  hasSession(): boolean {
    return false;
  }

  getEntry(): undefined {
    return undefined;
  }
}

async function createPublisher(
  options: {
    executionRunRef?: RunRef;
    pagingThresholdBytes?: number;
    historyCacheLimits?: { maxEntries: number; maxBytes: number };
  } = {}
): Promise<{
  root: string;
  publisher: RunViewPublisher;
  registry: FakeRegistry;
  events: string[];
  lineageRepository: FakeLineageRepository;
  externalRunWatch: FakeExternalRunWatch;
}> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "ctrlyoke-run-view-"));
  const events: string[] = [];
  const registry = new FakeRegistry(events);
  const lineageRepository = new FakeLineageRepository(events);
  const externalRunWatch = new FakeExternalRunWatch();
  const publisher = new RunViewPublisher(
    {
      workspaceRoot: root,
      lineageRepository,
      registry,
      externalRunWatch,
      loadFreshInstanceAndReplay: async () => {},
      findExecutionRunRef: () => options.executionRunRef,
      getActiveTerminalWorkflowRefs: () => [],
      replayTerminalSessionsTo: () => events.push("terminals"),
    },
    {
      historyCacheLimits: options.historyCacheLimits,
      pagingThresholdBytes: options.pagingThresholdBytes,
    }
  );
  return {
    root,
    publisher,
    registry,
    events,
    lineageRepository,
    externalRunWatch,
  };
}

async function writeAddressedFile(
  root: string,
  address: WorkflowViewAddress,
  definitionRevision: number
): Promise<void> {
  const lineage = requireLineageViewAddress(address);
  const filePath =
    lineage.kind === WORKFLOW_VIEW_ADDRESS_KIND.DRAFT
      ? WorkflowPaths.draftFilePath(root, lineage.workflowKey)
      : WorkflowPaths.runFilePath(root, lineage.workflowKey, lineage.runRef);
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(
    filePath,
    JSON.stringify({
      workflowName: "Test workflow",
      definitionRevision,
      steps: [{ prompt: "one" }],
    }),
    "utf8"
  );
}

suite("RunViewPublisher", () => {
  test("coalesces child progress for the displayed parent", async () => {
    const { root, publisher, registry } = await createPublisher();
    try {
      const address = {
        workflowKey: "parent" as WorkflowKey,
        runRef: "run-2026-07-20T10-30-00-000Z" as RunRef,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
      };
      await writeAddressedFile(root, address, 1);
      const messages: unknown[] = [];
      let resolveUpdate: (() => void) | undefined;
      const updated = new Promise<void>((resolve) => {
        resolveUpdate = resolve;
      });
      registry.addViewer("client", address, (message) => {
        messages.push(message);
        resolveUpdate?.();
      });
      const otherMessages: unknown[] = [];
      registry.addViewer(
        "other",
        { ...address, runRef: "run-other" as RunRef },
        (message) => otherMessages.push(message)
      );
      const child = WorkflowPaths.childAddressOf(address, [
        { segment: "step", attempt: 1 },
      ]);
      publisher.scheduleChildRows(child);
      publisher.scheduleChildRows(child);
      await updated;
      assert.strictEqual(messages.length, 1);
      assert.deepStrictEqual(otherMessages, []);
      assert.strictEqual(
        (messages[0] as { type: string }).type,
        MESSAGE_TYPES.CHILD_RUN_ROWS_UPDATED
      );
      publisher.scheduleChildRows(child);
      publisher.forgetClient("client");
      await new Promise((resolve) => setTimeout(resolve, 750));
      assert.strictEqual(messages.length, 1);
      publisher.dispose();
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  test("carries lineage import provenance in the run-view payload", async () => {
    const { root, publisher, lineageRepository } = await createPublisher();
    try {
      const workflowKey = "imported-lineage" as WorkflowKey;
      const address: WorkflowViewAddress = {
        workflowKey,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
      };
      lineageRepository.importedFrom = {
        kind: "runBundle",
        provenance: {
          workflowKey: "source-lineage" as WorkflowKey,
          runRef: "run-source" as RunRef,
          runId: 4,
          steps: [],
        },
        sourceRoot: "/source/project",
        exportedAt: "2026-10-31T12:00:00.000Z",
        exportedByVersion: "0.4.1",
        bundleName: "fixture.ctrlyokerun",
      };
      await writeAddressedFile(root, address, 1);
      const sent: unknown[] = [];

      await publisher.loadRunViewForClient(
        address,
        (message) => sent.push(message),
        "imported-client"
      );

      const snapshot = sent.find(
        (message) =>
          (message as { type?: string }).type === MESSAGE_TYPES.RUN_VIEW_LOADED
      ) as { importedFrom?: typeof lineageRepository.importedFrom } | undefined;
      assert.deepStrictEqual(
        snapshot?.importedFrom,
        lineageRepository.importedFrom
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  test("fills resolvedWorkflowSources for file wrappers that hold a recorded copy", async () => {
    const { root, publisher } = await createPublisher();
    try {
      const workflowKey = "file-sources" as WorkflowKey;
      const address: WorkflowViewAddress = {
        workflowKey,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
      };
      const kept = path.join(root, "kept.ctrlyoke.yaml");
      const edited = path.join(root, "edited.ctrlyoke.yaml");
      await fs.writeFile(kept, "steps: []\n");
      await fs.writeFile(edited, "steps: [new]\n");
      const wrapper = (
        stepId: string,
        sourcePath: string,
        text: string
      ): WorkflowStep =>
        ({
          type: "workflow",
          workflow: path.basename(sourcePath),
          _runtime: { stepId },
          resolvedWorkflow: {
            definition: { steps: [] },
            sourcePath,
            sourceHash: createHash("sha256").update(text).digest("hex"),
            loadedAt: 1,
          },
        }) as WorkflowStep;
      const filePath = WorkflowPaths.draftFilePath(root, workflowKey);
      await fs.mkdir(path.dirname(filePath), { recursive: true });
      await fs.writeFile(
        filePath,
        JSON.stringify({
          workflowName: "Test workflow",
          definitionRevision: 1,
          steps: [
            wrapper("p1", kept, "steps: []\n"),
            wrapper("p2", edited, "steps: [old]\n"),
            { prompt: "plain", _runtime: { stepId: "p3" } },
          ],
          finalStep: wrapper("final", path.join(root, "gone.yaml"), "x"),
        }),
        "utf8"
      );
      const sent: unknown[] = [];
      await publisher.loadRunViewForClient(
        address,
        (message) => sent.push(message),
        "file-sources-client"
      );
      const snapshot = sent.find(
        (message) =>
          (message as { type?: string }).type === MESSAGE_TYPES.RUN_VIEW_LOADED
      ) as { resolvedWorkflowSources?: Record<string, string> } | undefined;
      assert.deepStrictEqual(snapshot?.resolvedWorkflowSources, {
        p1: RESOLVED_WORKFLOW_SOURCE_STATES.UNCHANGED,
        p2: RESOLVED_WORKFLOW_SOURCE_STATES.CHANGED,
        [STEP_KEY_FORMAT.FINAL_STEP]: RESOLVED_WORKFLOW_SOURCE_STATES.MISSING,
      });
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  suite("a run that no longer exists", () => {
    const workflowKey = "deleted-child" as WorkflowKey;
    const address: WorkflowViewAddress = {
      workflowKey,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
      runRef: "run-2026-01-01T00-00-00-000Z" as RunRef,
    };

    async function assertUnavailable(
      configure: (repository: FakeLineageRepository) => void,
      notice: string,
      viewAddress: WorkflowViewAddress = address
    ): Promise<void> {
      const { root, publisher, registry, events, lineageRepository } =
        await createPublisher();
      try {
        configure(lineageRepository);
        // A resident instance would be bound to at once if the check came late.
        registry.addInstance(
          workflowKey,
          new FakeInstance("instance-a", "run", [], events)
        );
        const sent: unknown[] = [];
        await assert.rejects(
          () =>
            publisher.loadRunViewForClient(
              viewAddress,
              (message) => sent.push(message),
              "client-a",
              "request-1"
            ),
          (error: unknown) =>
            error instanceof RunUnavailableError &&
            error.message === notice &&
            workflowActionFailureReason(error) ===
              WORKFLOW_ACTION_FAILURE_REASONS.RUN_UNAVAILABLE
        );
        assert.ok(
          !events.includes("bind"),
          "the client must not be bound to a lineage it never shows"
        );
        assert.deepStrictEqual(sent, []);
      } finally {
        await fs.rm(root, { recursive: true, force: true });
      }
    }

    test("a deleted top-level run is reported unavailable", async () => {
      await assertUnavailable(() => {}, RUN_UNAVAILABLE_NOTICES.RUN);
    });

    test("a run whose whole workflow is gone is reported unavailable", async () => {
      await assertUnavailable((repository) => {
        repository.descriptorMissing = true;
      }, RUN_UNAVAILABLE_NOTICES.WORKFLOW);
    });

    test("any other failure is not classified as unavailable", () => {
      assert.strictEqual(
        workflowActionFailureReason(new Error("boom")),
        undefined
      );
    });
  });

  test("binds the addressed lineage before reading its view", async () => {
    const { root, publisher, registry, events } = await createPublisher();
    try {
      const workflowKey = "lineage-a" as WorkflowKey;
      const address: WorkflowViewAddress = {
        workflowKey,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
      };
      await writeAddressedFile(root, address, 2);
      registry.addInstance(
        workflowKey,
        new FakeInstance("instance-a", "draft", [], events)
      );

      const sent: unknown[] = [];
      await publisher.loadRunViewForClient(
        address,
        (message) => sent.push(message),
        "client-a"
      );

      assert.ok(events.indexOf("bind") >= 0);
      assert.ok(events.indexOf("read") > events.indexOf("bind"));
      assert.strictEqual(
        (sent[0] as { type: string }).type,
        MESSAGE_TYPES.ACTIVE_TERMINAL_WORKFLOWS
      );
      assert.strictEqual(
        (sent.at(-1) as { type: string }).type,
        MESSAGE_TYPES.RUN_VIEW_LOADED
      );
      assert.strictEqual(
        events.filter((event) => event === "buffer").length,
        1
      );
      // A reconnecting client also gets open headless steer targets and
      // pending approval cards for the live run, after the output replay.
      assert.ok(
        events.indexOf("headlessTargets") > events.indexOf("buffer"),
        "headless steer targets are replayed after the output buffer"
      );
      assert.ok(
        events.indexOf("headlessApprovals") > events.indexOf("buffer"),
        "pending headless approvals are replayed after the output buffer"
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  test("starts an external run watch before binding a fresh run instance", async () => {
    const { root, publisher, registry, externalRunWatch } =
      await createPublisher();
    try {
      const address: WorkflowViewAddress = {
        workflowKey: "live-cli" as WorkflowKey,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: "run-2026-01-01T00-00-00-000Z" as RunRef,
      };
      let inspectedPath: string | undefined;
      externalRunWatch.ensureExternalRunWatchSession = async (filePath) => {
        inspectedPath = filePath;
        return true;
      };

      await publisher.bindClientToAddressedLineage(address, () => {}, "client");

      assert.strictEqual(
        inspectedPath,
        WorkflowPaths.runFilePath(root, address.workflowKey, address.runRef)
      );
      assert.strictEqual(
        registry.getViewedWorkflowId("client"),
        address.workflowKey
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  test("delivers the buffered live-output replay as one ordered batch after the snapshot", async () => {
    const { root, publisher, registry, events } = await createPublisher();
    try {
      const workflowKey = "lineage-batch" as WorkflowKey;
      const address: WorkflowViewAddress = {
        workflowKey,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
      };
      await writeAddressedFile(root, address, 2);
      registry.addInstance(
        workflowKey,
        new ReplayingFakeInstance("instance-batch", "draft", [], events)
      );

      const sent: Array<{ type: string; [key: string]: unknown }> = [];
      await publisher.loadRunViewForClient(
        address,
        (message) => sent.push(message as (typeof sent)[number]),
        "client-batch"
      );

      const types = sent.map((message) => message.type);
      assert.strictEqual(
        types.filter((type) => type === MESSAGE_TYPES.CLI_OUTPUT).length,
        0,
        "replayed outputs must not be sent as separate messages"
      );
      const batchIndex = types.indexOf(MESSAGE_TYPES.MESSAGE_BATCH);
      assert.ok(batchIndex > types.indexOf(MESSAGE_TYPES.RUN_VIEW_LOADED));
      assert.strictEqual(
        types.filter((type) => type === MESSAGE_TYPES.MESSAGE_BATCH).length,
        1
      );
      const batch = sent[batchIndex] as unknown as MessageBatchMessage;
      assert.deepStrictEqual(
        batch.messages.map((message) => [
          message.type,
          message.workflowId,
          (message.output as { text?: string } | undefined)?.text,
        ]),
        [
          [MESSAGE_TYPES.RETRY_ATTEMPT_CHANGED, "instance-batch", undefined],
          [MESSAGE_TYPES.CLI_OUTPUT, "instance-batch", "first"],
          [MESSAGE_TYPES.CLI_OUTPUT, "instance-batch", "second"],
          [MESSAGE_TYPES.FINAL_PROMPT_OUTPUT, "instance-batch", "final"],
        ]
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  test("strips captured snapshot bodies from run-view history and marks on-demand entries", async () => {
    const { root, publisher } = await createPublisher();
    try {
      const workflowKey = "snapshot-payload" as WorkflowKey;
      const runRef = "run-2026-09-30T13-41-01-546Z" as RunRef;
      const address: WorkflowViewAddress = {
        workflowKey,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef,
      };
      await writeAddressedFile(root, address, 1);
      const historyManager = new OutputHistoryManager(root);
      await historyManager.initializeRunAt(
        workflowKey,
        runRef,
        WorkflowPaths.runDir(root, workflowKey, runRef),
        1,
        1
      );
      await historyManager.saveSnapshotForTarget(
        historyManager.getHistoryFilePath(workflowKey, runRef),
        { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
        {
          capturedAt: 1,
          strategy: "filesystem",
          changedFiles: [
            {
              path: "deleted.txt",
              changeType: "deleted",
              contentToRestore: "large deleted content",
              contentCaptureSkipped: false,
            },
            {
              path: "large.ts",
              changeType: "modified",
              beforeContent: "large before content",
              baseSource: "capturedBefore",
              structuredPatch: [],
              afterHash: "hash",
              lineEnding: "crlf",
              repo: "repo",
            },
            {
              path: "skipped.bin",
              changeType: "modified",
              contentCaptureSkipped: true,
            },
          ],
        }
      );
      const sent: unknown[] = [];
      await publisher.loadRunViewForClient(
        address,
        (message) => sent.push(message),
        "client-snapshot"
      );
      const loaded = sent.find(
        (message) =>
          (message as { type?: string }).type === MESSAGE_TYPES.RUN_VIEW_LOADED
      ) as
        | {
            history?: {
              promptOutputs: Record<
                number,
                {
                  workspaceSnapshot?: {
                    changedFiles: Array<Record<string, unknown>>;
                  };
                }
              >;
            };
          }
        | undefined;
      const changes =
        loaded?.history?.promptOutputs[0]?.workspaceSnapshot?.changedFiles;
      assert.ok(changes);
      assert.deepStrictEqual(changes[0], {
        path: "deleted.txt",
        changeType: "deleted",
        contentCaptureSkipped: false,
        contentAvailableOnDemand: true,
      });
      assert.deepStrictEqual(changes[1], {
        path: "large.ts",
        changeType: "modified",
        baseSource: "capturedBefore",
        structuredPatch: [],
        afterHash: "hash",
        lineEnding: "crlf",
        repo: "repo",
        contentAvailableOnDemand: true,
      });
      assert.deepStrictEqual(changes[2], {
        path: "skipped.bin",
        changeType: "modified",
        contentCaptureSkipped: true,
      });
      assert.ok(!JSON.stringify(loaded).includes("large before content"));
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  // activeStepIndices has no persisted `_runtime` counterpart (see
  // WorkflowInstance.getActiveStepIndices) — this is the only place a switch
  // to a running workflow's addressed view learns which step(s) are actually
  // executing, so terminal-deletion gating on the just-switched-to workflow
  // doesn't fall back to `[]` and wrongly treat a live step's terminal as
  // idle.
  test("addressed switch snapshot carries the bound instance's live activeStepIndices", async () => {
    const { root, publisher, registry, events } = await createPublisher();
    try {
      const workflowKey = "lineage-running" as WorkflowKey;
      const address: WorkflowViewAddress = {
        workflowKey,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
      };
      await writeAddressedFile(root, address, 1);
      registry.addInstance(
        workflowKey,
        new FakeInstance("instance-running", "draft", [1], events)
      );

      const sent: unknown[] = [];
      await publisher.loadRunViewForClient(
        address,
        (message) => sent.push(message),
        "client-a"
      );

      const snapshot = sent.find(
        (message) =>
          (message as { type?: string }).type === MESSAGE_TYPES.RUN_VIEW_LOADED
      ) as
        | {
            activeStepIndices?: number[];
            liveState?: { executionState: string };
          }
        | undefined;
      assert.deepStrictEqual(snapshot?.activeStepIndices, [1]);
      assert.strictEqual(
        snapshot?.liveState?.executionState,
        EXECUTION_STATES.RUNNING
      );
      assert.strictEqual(
        events.filter((event) => event === "buffer").length,
        1
      );
      assert.strictEqual(
        events.filter((event) => event === "terminals").length,
        1
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  test("skipTerminalReplay leaves terminal replay to the caller", async () => {
    const { root, publisher, registry, events } = await createPublisher();
    try {
      const workflowKey = "lineage-skip-terminals" as WorkflowKey;
      const address: WorkflowViewAddress = {
        workflowKey,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
      };
      await writeAddressedFile(root, address, 1);
      registry.addInstance(
        workflowKey,
        new FakeInstance("instance-skip", "draft")
      );

      await publisher.loadRunViewForClient(
        address,
        () => {},
        "client-skip",
        undefined,
        undefined,
        false,
        true
      );

      assert.ok(!events.includes("terminals"));
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  test("publishes a write's identity to every viewer of the same address", async () => {
    const { root, publisher, registry } = await createPublisher();
    try {
      const workflowKey = "lineage-a" as WorkflowKey;
      const address: WorkflowViewAddress = {
        workflowKey,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
      };
      await writeAddressedFile(root, address, 7);
      const received = new Map<string, unknown[]>();
      for (const clientId of ["writer", "same-address", "other-address"]) {
        received.set(clientId, []);
      }
      registry.addViewer("writer", address, (message) =>
        received.get("writer")?.push(message)
      );
      registry.addViewer("same-address", address, (message) =>
        received.get("same-address")?.push(message)
      );
      registry.addViewer(
        "other-address",
        {
          workflowKey: "other" as WorkflowKey,
          kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
        },
        (message) => received.get("other-address")?.push(message)
      );

      const identity = await publisher.publishViewIdentityToViewers("writer");

      assert.strictEqual(
        (identity as { definitionRevision: number }).definitionRevision,
        7
      );
      assert.strictEqual(received.get("writer")?.length, 0);
      assert.strictEqual(received.get("same-address")?.length, 1);
      assert.strictEqual(received.get("other-address")?.length, 0);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  test("publishes fresh revisions to every viewer before a full refresh", async () => {
    const { root, publisher, registry } = await createPublisher();
    try {
      const workflowKey = "lineage-a" as WorkflowKey;
      const runRef = "run-2026-09-17T00-00-00-000Z" as RunRef;
      const address: WorkflowViewAddress = {
        workflowKey,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef,
      };
      await writeAddressedFile(root, address, 9);
      const received = [[], []] as unknown[][];
      registry.addViewer("writer", address, (message) =>
        received[0].push(message)
      );
      registry.addViewer("same-address", address, (message) =>
        received[1].push(message)
      );

      await publisher.publishRunRevisionsToViewers(workflowKey, runRef);

      assert.strictEqual(received[0].length, 1);
      assert.strictEqual(received[1].length, 1);
      assert.strictEqual(
        (received[0][0] as { definitionRevision: number }).definitionRevision,
        9
      );
      assert.strictEqual(
        (received[1][0] as { definitionRevision: number }).definitionRevision,
        9
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  test("loads request-correlated summaries without changing a client's view", async () => {
    const { root, publisher, registry } = await createPublisher();
    try {
      const workflowKey = "lineage-a" as WorkflowKey;
      registry.addViewer(
        "client-a",
        {
          workflowKey: "existing" as WorkflowKey,
          kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
        },
        () => {}
      );
      const sent: unknown[] = [];
      await publisher.loadRunSummariesForClient(
        workflowKey,
        (message) => sent.push(message),
        "request-1"
      );

      assert.deepStrictEqual(registry.getViewedWorkflowId("client-a"), null);
      assert.deepStrictEqual(sent, [
        {
          type: MESSAGE_TYPES.RUN_SUMMARIES_LOADED,
          requestId: "request-1",
          workflowKey,
          descriptorRevision: 3,
          lastModifiedAt: 12,
          runSummaries: [],
          executionRunRef: undefined,
        },
      ]);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  test("returns null for an unaddressed client identity", async () => {
    const { root, publisher } = await createPublisher();
    try {
      assert.strictEqual(await publisher.getViewIdentity("client-a"), null);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});

class MutableLiveInstance extends FakeInstance {
  activeIndices: number[] = [];
  currentIndex = 0;

  override getActiveStepIndices(): number[] {
    return this.activeIndices;
  }

  override getRunViewLiveState(): ReturnType<
    FakeInstance["getRunViewLiveState"]
  > {
    const base = super.getRunViewLiveState();
    return base && { ...base, currentIndex: this.currentIndex };
  }
}

type LoadedSnapshot = {
  type: string;
  pagedHistory: boolean;
  nextSequence: number;
  pageTable?: import("../../utils/RunViewPagedHistory").RunViewPageTableEntry[];
  initialPages?: import("../../utils/RunViewPagedHistory").RunViewPages;
  requestId?: string;
  activeStepIndices?: number[];
  liveState?: { currentIndex: number };
  history?: { promptOutputs: Record<number, unknown> } | null;
};

function findLoaded(sent: unknown[]): LoadedSnapshot {
  const loaded = sent.find(
    (message) =>
      (message as { type?: string }).type === MESSAGE_TYPES.RUN_VIEW_LOADED
  );
  assert.ok(loaded, "RUN_VIEW_LOADED was sent");
  return loaded as LoadedSnapshot;
}

suite("RunViewPublisher run-history cache", () => {
  const workflowKey = "cache-lineage" as WorkflowKey;
  const runRef = "run-2026-12-01T10-00-00-000Z" as RunRef;
  const address: WorkflowViewAddress = {
    workflowKey,
    kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
    runRef,
  };
  const originalLoadHistory = OutputHistoryManager.prototype.loadHistory;
  let loadHistoryCalls = 0;

  setup(() => {
    loadHistoryCalls = 0;
    OutputHistoryManager.prototype.loadHistory = function (
      this: OutputHistoryManager,
      ...args: Parameters<OutputHistoryManager["loadHistory"]>
    ) {
      loadHistoryCalls += 1;
      return originalLoadHistory.apply(this, args);
    };
  });

  teardown(() => {
    OutputHistoryManager.prototype.loadHistory = originalLoadHistory;
  });

  async function seedRun(root: string): Promise<OutputHistoryManager> {
    await writeAddressedFile(root, address, 1);
    const manager = new OutputHistoryManager(root);
    await manager.initializeRunAt(
      workflowKey,
      runRef,
      WorkflowPaths.runDir(root, workflowKey, runRef),
      1,
      1
    );
    return manager;
  }

  function appendSnapshot(
    manager: OutputHistoryManager,
    changedPath: string
  ): Promise<void> {
    return manager.saveSnapshotForTarget(
      manager.getHistoryFilePath(workflowKey, runRef),
      { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
      {
        capturedAt: 1,
        strategy: "filesystem",
        changedFiles: [{ path: changedPath, changeType: "modified" }],
      }
    );
  }

  async function load(
    publisher: RunViewPublisher,
    clientId: string,
    requestId?: string
  ): Promise<LoadedSnapshot> {
    const sent: unknown[] = [];
    await publisher.loadRunViewForClient(
      address,
      (message) => sent.push(message),
      clientId,
      requestId
    );
    return findLoaded(sent);
  }

  test("delivers the manifest watermark without paging by default", async () => {
    const { root, publisher } = await createPublisher();
    try {
      const manager = await seedRun(root);
      await appendSnapshot(manager, "test.ts");
      const manifest = await manager.readRunManifest(workflowKey, runRef);
      const loaded = await load(publisher, "client");
      assert.strictEqual(loaded.pagedHistory, false);
      assert.strictEqual(loaded.nextSequence, manifest.nextSequence);
      assert.strictEqual(loaded.pageTable, undefined);
      assert.strictEqual(loaded.initialPages, undefined);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  test("shares the paged history and cached serialization across deliveries", async () => {
    const { root, publisher } = await createPublisher({
      pagingThresholdBytes: 0,
    });
    try {
      const manager = await seedRun(root);
      await manager.recordFollowUpResponse(
        manager.getHistoryFilePath(workflowKey, runRef),
        { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
        0,
        0,
        "",
        [
          {
            type: CLI_EVENT_TYPES.FILE_READ,
            data: { path: "test.ts", content: "heavy body" },
          },
        ],
        undefined
      );
      const first = await load(publisher, "a");
      const second = await load(publisher, "b");
      assert.strictEqual(first.pagedHistory, true);
      assert.strictEqual(
        first.nextSequence,
        (await manager.readRunManifest(workflowKey, runRef)).nextSequence
      );
      assert.strictEqual(first.history, second.history);
      assert.strictEqual(first.pageTable, second.pageTable);
      assert.ok(first.pageTable?.length);
      assert.ok(first.initialPages && Object.keys(first.initialPages).length);
      assert.ok(JSON.stringify(first.history).includes("bodyId"));
      assert.ok(!JSON.stringify(first.history).includes("heavy body"));
      assert.ok(JSON.stringify(first.initialPages).includes("heavy body"));
      assert.ok(
        Buffer.byteLength(JSON.stringify(first.initialPages)) <= 2 * 1024 * 1024
      );
      assert.ok(
        secretRedactionService.isRedactedAtCurrentGeneration(
          first.history as object
        )
      );
      assert.strictEqual(
        publisher.getSerializedHistory(first.history as object),
        JSON.stringify(first.history)
      );
      assert.strictEqual(loadHistoryCalls, 1);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  test("loads history without caching when the manifest stamp cannot be read", async () => {
    const { root, publisher } = await createPublisher();
    try {
      await seedRun(root);
      (publisher as any).readHistoryCacheStamp = async () => {
        throw new Error("unreadable manifest");
      };
      const first = await load(publisher, "a");
      const second = await load(publisher, "b");
      assert.ok(first.history);
      assert.ok(second.history);
      assert.notStrictEqual(first.history, second.history);
      assert.strictEqual(loadHistoryCalls, 2);
      assert.strictEqual(
        publisher.getSerializedHistory(first.history as object),
        undefined
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  test("initial bodies fit the budget and leave older pages available on request", async () => {
    const { root, publisher } = await createPublisher({
      pagingThresholdBytes: 0,
    });
    try {
      const manager = await seedRun(root);
      const events = Array.from({ length: 4 }, (_, i) => ({
        type: CLI_EVENT_TYPES.FILE_READ,
        data: { path: `file-${i}.ts`, content: String(i).repeat(700_000) },
      }));
      await manager.recordFollowUpResponse(
        manager.getHistoryFilePath(workflowKey, runRef),
        { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
        0,
        0,
        "",
        events,
        undefined
      );
      const loaded = await load(publisher, "client");
      const ids = loaded.pageTable!.map((entry) => entry.id);
      const initialIds = Object.keys(loaded.initialPages!);
      assert.ok(ids.length >= 3);
      assert.ok(initialIds.length > 0 && initialIds.length < ids.length);
      assert.deepStrictEqual(
        initialIds,
        ids.slice(-initialIds.length).reverse()
      );
      assert.ok(
        Buffer.byteLength(JSON.stringify(loaded.initialPages)) <=
          2 * 1024 * 1024
      );
      const sent: any[] = [];
      await publisher.loadRunViewPagesForClient(
        pagesRequest(
          loaded,
          ids.filter((id) => !initialIds.includes(id))
        ),
        (message) => sent.push(message),
        "client"
      );
      assert.deepStrictEqual(
        Object.keys(sent[0].pages).sort(),
        ids.filter((id) => !initialIds.includes(id)).sort()
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  test("two concurrent loads of one address read the history once", async () => {
    const { root, publisher } = await createPublisher();
    try {
      await seedRun(root);
      const [first, second] = await Promise.all([
        load(publisher, "client-a"),
        load(publisher, "client-b"),
      ]);
      assert.strictEqual(loadHistoryCalls, 1);
      assert.ok(first.history);
      assert.strictEqual(first.history, second.history);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  test("hits after an unchanged manifest and shares the history object", async () => {
    const { root, publisher } = await createPublisher();
    try {
      await seedRun(root);
      const first = await load(publisher, "client-a");
      const second = await load(publisher, "client-b");
      assert.strictEqual(loadHistoryCalls, 1);
      assert.strictEqual(first.history, second.history);
      assert.ok(
        publisher.getSerializedHistory(first.history as object),
        "serialized JSON is kept for the hosted transport"
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  test("marks the cached history as redacted at the current generation", async () => {
    const { root, publisher } = await createPublisher();
    try {
      await seedRun(root);
      const loaded = await load(publisher, "client-a");
      assert.ok(
        secretRedactionService.isRedactedAtCurrentGeneration(
          loaded.history as object
        )
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  test("misses after an event append moves nextSequence", async () => {
    const { root, publisher } = await createPublisher();
    try {
      const manager = await seedRun(root);
      const first = await load(publisher, "client-a");
      await appendSnapshot(manager, "appended.ts");
      const second = await load(publisher, "client-a");
      assert.strictEqual(loadHistoryCalls, 2);
      assert.notStrictEqual(first.history, second.history);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  test("misses after a manifest-only rewrite moves lastUpdatedAt", async () => {
    const { root, publisher } = await createPublisher();
    try {
      const manager = await seedRun(root);
      await load(publisher, "client-a");
      const manifestPath = manager.getHistoryFilePath(workflowKey, runRef);
      const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
      manifest.lastUpdatedAt = (manifest.lastUpdatedAt ?? 0) + 1000;
      await fs.writeFile(manifestPath, JSON.stringify(manifest), "utf8");
      await load(publisher, "client-a");
      assert.strictEqual(loadHistoryCalls, 2);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  test("misses after a working-file rewrite that loadHistory projects", async () => {
    const { root, publisher } = await createPublisher();
    try {
      const manager = await seedRun(root);
      await load(publisher, "client-a");
      const workingFilePath = path.join(
        path.dirname(manager.getHistoryFilePath(workflowKey, runRef)),
        WorkflowPaths.WORKING_FILE_NAME
      );
      const workingFile = JSON.parse(
        await fs.readFile(workingFilePath, "utf8").catch(() => "{}")
      ) as { _runtime?: Record<string, unknown> };
      workingFile._runtime = {
        ...workingFile._runtime,
        worktreeNotice: "merged",
      };
      await fs.writeFile(workingFilePath, JSON.stringify(workingFile), "utf8");
      const future = new Date(Date.now() + 60_000);
      await fs.utimes(workingFilePath, future, future);
      const reloaded = await load(publisher, "client-a");
      assert.strictEqual(loadHistoryCalls, 2);
      assert.strictEqual(
        (reloaded.history as { worktreeNotice?: string }).worktreeNotice,
        "merged"
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  test("misses after a secret is registered, and redacts it in the next delivery", async () => {
    const { root, publisher } = await createPublisher();
    const secret = "TOPSECRETPATHVALUE9137";
    const redactor = new RunSecretRedactor();
    let dispose: (() => void) | undefined;
    try {
      const manager = await seedRun(root);
      await appendSnapshot(manager, `dir/${secret}.ts`);
      const before = await load(publisher, "client-a");
      assert.ok(JSON.stringify(before.history).includes(secret));

      redactor.addResolvedValues({ API_TOKEN: secret });
      dispose = secretRedactionService.register(redactor);
      const after = await load(publisher, "client-a");

      assert.strictEqual(loadHistoryCalls, 2);
      assert.ok(!JSON.stringify(after.history).includes(secret));
      assert.ok(
        secretRedactionService.isRedactedAtCurrentGeneration(
          after.history as object
        )
      );
    } finally {
      dispose?.();
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  test("per-client fields differ while the history object is shared", async () => {
    const { root, publisher, registry, events } = await createPublisher({
      executionRunRef: runRef,
    });
    try {
      await seedRun(root);
      const instance = new MutableLiveInstance(
        "instance-cache",
        "run",
        [],
        events
      );
      registry.addInstance(workflowKey, instance);

      instance.activeIndices = [1];
      instance.currentIndex = 1;
      const first = await load(publisher, "client-a", "request-a");
      instance.activeIndices = [2];
      instance.currentIndex = 2;
      const second = await load(publisher, "client-b", "request-b");

      assert.strictEqual(loadHistoryCalls, 1);
      assert.strictEqual(first.history, second.history);
      assert.deepStrictEqual(
        [first.requestId, second.requestId],
        ["request-a", "request-b"]
      );
      assert.deepStrictEqual(
        [first.activeStepIndices, second.activeStepIndices],
        [[1], [2]]
      );
      assert.deepStrictEqual(
        [first.liveState?.currentIndex, second.liveState?.currentIndex],
        [1, 2]
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  test("a different importedFrom does not reuse the cached history", async () => {
    const { root, publisher, lineageRepository } = await createPublisher();
    try {
      await seedRun(root);
      const first = await load(publisher, "client-a");
      lineageRepository.importedFrom = {
        kind: "runBundle",
        provenance: {
          workflowKey: "source-lineage" as WorkflowKey,
          runRef: "run-source" as RunRef,
          runId: 4,
          steps: [],
        },
        sourceRoot: "/source/project",
        exportedAt: "2026-10-31T12:00:00.000Z",
        exportedByVersion: "0.4.1",
        bundleName: "fixture.ctrlyokerun",
      };
      const second = await load(publisher, "client-a");
      assert.strictEqual(loadHistoryCalls, 2);
      assert.strictEqual(
        (first.history as { importedFrom?: unknown }).importedFrom,
        undefined
      );
      assert.deepStrictEqual(
        (second.history as { importedFrom?: unknown }).importedFrom,
        lineageRepository.importedFrom
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  async function seedPagedRun(root: string): Promise<OutputHistoryManager> {
    const manager = await seedRun(root);
    await manager.recordFollowUpResponse(
      manager.getHistoryFilePath(workflowKey, runRef),
      { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
      0,
      0,
      "",
      [
        {
          type: CLI_EVENT_TYPES.FILE_READ,
          data: { path: "test.ts", content: "heavy body" },
        },
      ],
      undefined
    );
    return manager;
  }

  function pagesRequest(loaded: LoadedSnapshot, pageIds?: string[]) {
    return {
      address,
      requestId: "pages-1",
      pageIds: pageIds ?? loaded.pageTable!.map((entry) => entry.id),
      nextSequence: loaded.nextSequence,
    };
  }

  test("serves pages from the cache without reading the history again", async () => {
    const { root, publisher } = await createPublisher({
      pagingThresholdBytes: 0,
    });
    try {
      await seedPagedRun(root);
      const loaded = await load(publisher, "client");
      assert.strictEqual(loadHistoryCalls, 1);
      const sent: any[] = [];
      await publisher.loadRunViewPagesForClient(
        pagesRequest(loaded),
        (message) => sent.push(message),
        "client"
      );
      assert.strictEqual(loadHistoryCalls, 1);
      assert.strictEqual(sent.length, 1);
      assert.strictEqual(sent[0].type, MESSAGE_TYPES.RUN_VIEW_PAGES_LOADED);
      assert.strictEqual(sent[0].requestId, "pages-1");
      assert.strictEqual(sent[0].nextSequence, loaded.nextSequence);
      assert.deepStrictEqual(
        Object.keys(sent[0].pages).sort(),
        loaded.pageTable!.map((entry) => entry.id).sort()
      );
      assert.ok(JSON.stringify(sent[0].pages).includes("heavy body"));
      // Pages are the cached, pre-redacted objects: transports pass them by identity.
      for (const page of Object.values(sent[0].pages) as object[]) {
        assert.ok(secretRedactionService.isRedactedAtCurrentGeneration(page));
        assert.strictEqual(secretRedactionService.redactValue(page), page);
      }
      assert.strictEqual(
        secretRedactionService.redactValue(sent[0].pages),
        sent[0].pages
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  test("rebuilds evicted pages deterministically and coalesces concurrent requests", async () => {
    const { root, publisher } = await createPublisher({
      pagingThresholdBytes: 0,
      historyCacheLimits: { maxEntries: 1, maxBytes: 1024 * 1024 },
    });
    try {
      const manager = await seedPagedRun(root);
      const loaded = await load(publisher, "client");
      const original: any[] = [];
      await publisher.loadRunViewPagesForClient(
        pagesRequest(loaded),
        (m) => original.push(m),
        "client"
      );
      const otherRef = "run-2026-12-01T11-00-00-000Z" as RunRef;
      const otherAddress: WorkflowViewAddress = {
        ...address,
        runRef: otherRef,
      };
      await writeAddressedFile(root, otherAddress, 1);
      await manager.initializeRunAt(
        workflowKey,
        otherRef,
        WorkflowPaths.runDir(root, workflowKey, otherRef),
        1,
        1
      );
      await publisher.loadRunViewForClient(
        otherAddress,
        () => {},
        "other-client"
      );
      const first: any[] = [];
      const second: any[] = [];
      await Promise.all([
        publisher.loadRunViewPagesForClient(
          pagesRequest(loaded),
          (m) => first.push(m),
          "client"
        ),
        publisher.loadRunViewPagesForClient(
          pagesRequest(loaded),
          (m) => second.push(m),
          "client"
        ),
      ]);
      assert.strictEqual(loadHistoryCalls, 2);
      assert.strictEqual(first.length, 1);
      assert.strictEqual(first[0].type, MESSAGE_TYPES.RUN_VIEW_PAGES_LOADED);
      assert.deepStrictEqual(first[0].pages, original[0].pages);
      assert.deepStrictEqual(second[0].pages, original[0].pages);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  test("keeps an over-budget history for page requests", async () => {
    const { root, publisher } = await createPublisher({
      pagingThresholdBytes: 0,
      historyCacheLimits: { maxEntries: 3, maxBytes: 1 },
    });
    try {
      await seedPagedRun(root);
      const loaded = await load(publisher, "client");
      const sent: any[] = [];
      await publisher.loadRunViewPagesForClient(
        pagesRequest(loaded),
        (m) => sent.push(m),
        "client"
      );
      assert.strictEqual(loadHistoryCalls, 1);
      assert.strictEqual(sent[0].type, MESSAGE_TYPES.RUN_VIEW_PAGES_LOADED);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  test("serves pinned pages after a live append and reloads an unknown watermark", async () => {
    const { root, publisher } = await createPublisher({
      pagingThresholdBytes: 0,
    });
    try {
      const manager = await seedPagedRun(root);
      const loaded = await load(publisher, "client", "nav-1");
      await appendSnapshot(manager, "later.ts");
      const sent: any[] = [];
      await publisher.loadRunViewPagesForClient(
        pagesRequest(loaded),
        (message) => sent.push(message),
        "client"
      );
      assert.strictEqual(sent[0].type, MESSAGE_TYPES.RUN_VIEW_PAGES_LOADED);
      publisher.dropClientPin("client");
      const stale: any[] = [];
      await publisher.loadRunViewPagesForClient(
        pagesRequest(loaded),
        (message) => stale.push(message),
        "client"
      );
      const fresh = findLoaded(stale);
      assert.strictEqual(fresh.requestId, undefined);
      assert.strictEqual(fresh.pagedHistory, true);
      assert.ok(fresh.nextSequence > loaded.nextSequence);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  test("drops unknown page ids and serves the known ones", async () => {
    const { root, publisher } = await createPublisher({
      pagingThresholdBytes: 0,
    });
    try {
      await seedPagedRun(root);
      const loaded = await load(publisher, "client");
      const knownId = loaded.pageTable![0].id;
      const sent: any[] = [];
      await publisher.loadRunViewPagesForClient(
        pagesRequest(loaded, [knownId, "e99-99@0", "__proto__"]),
        (message) => sent.push(message),
        "client"
      );
      assert.deepStrictEqual(Object.keys(sent[0].pages), [knownId]);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  test("drops a page request for an address the client no longer views", async () => {
    const { root, publisher } = await createPublisher({
      pagingThresholdBytes: 0,
    });
    try {
      await seedPagedRun(root);
      const loaded = await load(publisher, "client");
      const sent: unknown[] = [];
      await publisher.loadRunViewPagesForClient(
        pagesRequest(loaded),
        (message) => sent.push(message),
        "someone-else"
      );
      assert.deepStrictEqual(sent, []);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  test("a secret registered after the build is redacted in rebuilt pages", async () => {
    const { root, publisher } = await createPublisher({
      pagingThresholdBytes: 0,
    });
    const secret = "BODYSECRETVALUE5521";
    const redactor = new RunSecretRedactor();
    let dispose: (() => void) | undefined;
    try {
      const manager = await seedRun(root);
      await manager.recordFollowUpResponse(
        manager.getHistoryFilePath(workflowKey, runRef),
        { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
        0,
        0,
        "",
        [
          {
            type: CLI_EVENT_TYPES.FILE_READ,
            data: { path: "test.ts", content: `heavy ${secret} body` },
          },
        ],
        undefined
      );
      const loaded = await load(publisher, "client");
      assert.ok(JSON.stringify(loaded.initialPages).includes(secret));

      redactor.addResolvedValues({ API_TOKEN: secret });
      dispose = secretRedactionService.register(redactor);
      const sent: any[] = [];
      await publisher.loadRunViewPagesForClient(
        pagesRequest(loaded),
        (message) => sent.push(message),
        "client"
      );
      assert.strictEqual(sent[0].type, MESSAGE_TYPES.RUN_VIEW_PAGES_LOADED);
      assert.ok(!JSON.stringify(sent[0].pages).includes(secret));
    } finally {
      dispose?.();
      await fs.rm(root, { recursive: true, force: true });
    }
  });
  test("find serves current and pinned bodies, reloads stale watermarks, and drops changed addresses", async () => {
    const { root, publisher } = await createPublisher({
      pagingThresholdBytes: 0,
    });
    try {
      const manager = await seedPagedRun(root);
      const loaded = await load(publisher, "client");
      const request = {
        address,
        requestId: "find-1",
        nextSequence: loaded.nextSequence,
        query: "heavy",
        caseSensitive: false,
      };
      const sent: any[] = [];
      await publisher.findInRunViewForClient(
        request,
        (m) => sent.push(m),
        "client"
      );
      assert.strictEqual(sent[0].type, MESSAGE_TYPES.FIND_IN_RUN_VIEW_RESULT);
      assert.strictEqual(sent[0].candidates[0].count, 1);
      assert.ok(
        secretRedactionService.isRedactedAtCurrentGeneration(sent[0].candidates)
      );
      await appendSnapshot(manager, "later.ts");
      await publisher.findInRunViewForClient(
        request,
        (m) => sent.push(m),
        "client"
      );
      assert.deepStrictEqual(sent[1].candidates, sent[0].candidates);
      publisher.dropClientPin("client");
      const stale: any[] = [];
      await publisher.findInRunViewForClient(
        request,
        (m) => stale.push(m),
        "client"
      );
      assert.strictEqual(findLoaded(stale).requestId, undefined);
      const dropped: unknown[] = [];
      await publisher.findInRunViewForClient(
        request,
        (m) => dropped.push(m),
        "someone-else"
      );
      assert.deepStrictEqual(dropped, []);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  suite("a run-mode INLINE address (merged view)", () => {
    const workflowKey = "parent-lineage" as WorkflowKey;
    const runRef = "run-2026-01-01T00-00-00-000Z" as RunRef;
    const stepId = "3f9c2a1b-7d4e-4000-8000-000000000001";
    const childPath = [{ segment: "3f9c2a1b7d4e", attempt: 1 }] as const;
    const childAddress = { workflowKey, runRef, child: childPath } as const;
    const inlineAddress: Extract<WorkflowViewAddress, { kind: "inline" }> = {
      workflowKey,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.INLINE,
      base: { workflowKey, kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN, runRef },
      inlinePath: [stepId],
    };

    async function seedTree(root: string): Promise<OutputHistoryManager> {
      await writeJoinedRunFileFixture(
        WorkflowPaths.runFilePath(root, workflowKey, runRef),
        {
          workflowName: "Parent",
          definitionRevision: 1,
          steps: [
            {
              type: "workflow",
              workflow: { steps: [{ prompt: "child prompt" }] },
              _runtime: { stepId, childRun: { attempt: 1 } },
            },
          ],
        }
      );
      await new TimelineRecorder().initializeRunAt(
        WorkflowPaths.runDir(root, workflowKey, runRef),
        workflowKey,
        1,
        Date.UTC(2026, 0, 1),
        EXECUTION_STATES.COMPLETED
      );
      await writeJoinedRunFileFixture(
        childRunFilePath(root, workflowKey, runRef, childPath),
        {
          workflowName: "Child",
          definitionRevision: 1,
          steps: [{ prompt: "child prompt" }],
        }
      );
      await new TimelineRecorder().initializeRunAt(
        WorkflowPaths.childRunDir(root, workflowKey, runRef, childPath),
        workflowKey,
        1,
        Date.UTC(2026, 0, 1),
        EXECUTION_STATES.COMPLETED
      );
      const manager = new OutputHistoryManager(root);
      await manager.recordFollowUpResponse(
        manager.getHistoryFilePath(childAddress),
        { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
        0,
        0,
        "",
        [
          {
            type: CLI_EVENT_TYPES.FILE_READ,
            data: { path: "child.ts", content: "child-only body" },
          },
        ],
        undefined
      );
      return manager;
    }

    test("publishes the child's own file and history under the INLINE address", async () => {
      const { root, publisher } = await createPublisher({
        executionRunRef: runRef,
      });
      try {
        await seedTree(root);
        const sent: any[] = [];
        await publisher.loadShownRunViewForClient(
          inlineAddress,
          childAddress,
          (message) => sent.push(message),
          "client-a"
        );
        const snapshot = sent.find(
          (message) => message.type === MESSAGE_TYPES.RUN_VIEW_LOADED
        );
        assert.deepStrictEqual(snapshot.address, inlineAddress);
        assert.strictEqual(
          snapshot.workingFile.steps[0].prompt,
          "child prompt"
        );
        assert.strictEqual(
          snapshot.runDirectory,
          WorkflowPaths.childRunDir(root, workflowKey, runRef, childPath)
        );
        assert.ok(JSON.stringify(snapshot.history).includes("child-only body"));
        // The run list is the root lineage's; the root's execution is not the child's.
        assert.ok(Array.isArray(snapshot.runSummaries));
        assert.strictEqual(snapshot.executionRunRef, undefined);
        assert.deepStrictEqual(
          publisher.getViewAddress("client-a"),
          inlineAddress
        );
      } finally {
        await fs.rm(root, { recursive: true, force: true });
      }
    });

    test("never replays the root's live output into a run-mode view", async () => {
      const { root, publisher, registry, events } = await createPublisher({
        executionRunRef: runRef,
      });
      try {
        await seedTree(root);
        registry.addInstance(
          workflowKey,
          new FakeInstance("root-instance", "run", [], events)
        );
        const sent: any[] = [];
        await publisher.loadShownRunViewForClient(
          inlineAddress,
          childAddress,
          (message) => sent.push(message),
          "client-a"
        );
        const active = sent.find(
          (message) => message.type === MESSAGE_TYPES.ACTIVE_WORKFLOW_CHANGED
        );
        assert.notStrictEqual(active.workflowId, "root-instance");
        assert.ok(!events.includes("buffer"));
        assert.ok(!events.includes("terminals"));
      } finally {
        await fs.rm(root, { recursive: true, force: true });
      }
    });

    test("binds the live child instance, else a placeholder, and re-announces the parent on leaving", async () => {
      const { root, publisher, registry, events } = await createPublisher({
        executionRunRef: runRef,
      });
      try {
        await seedTree(root);
        registry.addInstance(
          workflowKey,
          new FakeInstance("root-instance", "run", [], events)
        );
        registry.setViewedWorkflowId("client-a", "root-instance");
        const sent: any[] = [];
        const send = (message: unknown) => sent.push(message);
        await publisher.loadShownRunViewForClient(
          inlineAddress,
          childAddress,
          send,
          "client-a"
        );
        const placeholder = sent.find(
          (message) => message.type === MESSAGE_TYPES.ACTIVE_WORKFLOW_CHANGED
        );
        assert.notStrictEqual(placeholder.workflowId, "root-instance");
        assert.ok(!events.includes("buffer"));

        sent.length = 0;
        await publisher.leaveShownRunView(
          inlineAddress.base,
          send,
          "client-a",
          { reloadBase: false }
        );
        assert.strictEqual(
          sent.find(
            (message) => message.type === MESSAGE_TYPES.ACTIVE_WORKFLOW_CHANGED
          ).workflowId,
          "root-instance"
        );

        registry.addRunInstance(
          childAddress,
          new FakeInstance("child-instance", "child", [0], events)
        );
        sent.length = 0;
        await publisher.loadShownRunViewForClient(
          inlineAddress,
          childAddress,
          send,
          "client-a"
        );
        assert.strictEqual(
          sent.find(
            (message) => message.type === MESSAGE_TYPES.ACTIVE_WORKFLOW_CHANGED
          ).workflowId,
          "child-instance"
        );
        assert.ok(events.includes("buffer"));
      } finally {
        await fs.rm(root, { recursive: true, force: true });
      }
    });

    test("overlays a bound child instance's queue only while it executes", async () => {
      const { root, publisher, registry, events } = await createPublisher({
        executionRunRef: runRef,
      });
      try {
        await seedTree(root);
        // The instance a direct continue left resident: its queue predates the
        // step since committed to disk through the frame.
        const child = new ChildStateFakeInstance(
          "child-instance",
          "child",
          events
        );
        registry.addRunInstance(childAddress, child);
        const snapshotFor = async (state: ExecutionState) => {
          child.executionState = state;
          const sent: any[] = [];
          await publisher.loadShownRunViewForClient(
            inlineAddress,
            childAddress,
            (message) => sent.push(message),
            "client-a"
          );
          return sent.find(
            (message) => message.type === MESSAGE_TYPES.RUN_VIEW_LOADED
          );
        };

        const settled = await snapshotFor(EXECUTION_STATES.COMPLETED);
        assert.strictEqual(settled.liveState, undefined);
        assert.strictEqual(settled.workingFile.steps[0].prompt, "child prompt");
        assert.strictEqual(
          registry.getViewedWorkflowId("client-a"),
          "child-instance"
        );

        const running = await snapshotFor(EXECUTION_STATES.RUNNING);
        assert.strictEqual(running.liveState?.steps[0].prompt, "stale prompt");
      } finally {
        await fs.rm(root, { recursive: true, force: true });
      }
    });

    test("leaving to the base reloads the base's own view", async () => {
      const { root, publisher } = await createPublisher({
        executionRunRef: runRef,
      });
      try {
        await seedTree(root);
        const sent: any[] = [];
        const send = (message: unknown) => sent.push(message);
        await publisher.loadShownRunViewForClient(
          inlineAddress,
          childAddress,
          send,
          "client-a"
        );
        sent.length = 0;
        await publisher.leaveShownRunView(
          inlineAddress.base,
          send,
          "client-a",
          { reloadBase: true }
        );
        const snapshot = sent.find(
          (message) => message.type === MESSAGE_TYPES.RUN_VIEW_LOADED
        );
        assert.deepStrictEqual(snapshot.address, inlineAddress.base);
        assert.strictEqual(snapshot.workingFile.steps[0].type, "workflow");
      } finally {
        await fs.rm(root, { recursive: true, force: true });
      }
    });

    test("pages and find resolve the child's history from the INLINE address", async () => {
      const { root, publisher } = await createPublisher({
        pagingThresholdBytes: 0,
      });
      try {
        await seedTree(root);
        const sent: any[] = [];
        await publisher.loadShownRunViewForClient(
          inlineAddress,
          childAddress,
          (message) => sent.push(message),
          "client-a"
        );
        const loaded = sent.find(
          (message) => message.type === MESSAGE_TYPES.RUN_VIEW_LOADED
        );
        assert.ok(loaded.pagedHistory);
        const pages: any[] = [];
        await publisher.loadRunViewPagesForClient(
          {
            address: inlineAddress,
            requestId: "pages-1",
            pageIds: loaded.pageTable.map((entry: { id: string }) => entry.id),
            nextSequence: loaded.nextSequence,
          },
          (message) => pages.push(message),
          "client-a"
        );
        assert.strictEqual(pages[0].type, MESSAGE_TYPES.RUN_VIEW_PAGES_LOADED);
        assert.ok(JSON.stringify(pages[0].pages).includes("child-only body"));
        const found: any[] = [];
        await publisher.findInRunViewForClient(
          {
            address: inlineAddress,
            requestId: "find-1",
            nextSequence: loaded.nextSequence,
            query: "child-only",
            caseSensitive: false,
          },
          (message) => found.push(message),
          "client-a"
        );
        assert.strictEqual(
          found[0].type,
          MESSAGE_TYPES.FIND_IN_RUN_VIEW_RESULT
        );
        assert.strictEqual(found[0].candidates[0].count, 1);
      } finally {
        await fs.rm(root, { recursive: true, force: true });
      }
    });

    test("an INLINE address resolves to its child run only when every level ran", () => {
      assert.deepStrictEqual(
        runAddressOfViewAddress(inlineAddress, { runAddress: childAddress }),
        childAddress
      );
      assert.strictEqual(runAddressOfViewAddress(inlineAddress), undefined);
      assert.strictEqual(
        runAddressOfViewAddress({
          workflowKey,
          kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
        }),
        undefined
      );
    });
  });
});

suite("RunViewPublisher child row lifecycle", () => {
  let fixtureRoot: string | undefined;

  teardown(async () => {
    if (fixtureRoot) await fs.rm(fixtureRoot, { recursive: true, force: true });
    fixtureRoot = undefined;
  });

  async function setUpRun(withChild: boolean) {
    const harness = await createPublisher();
    fixtureRoot = harness.root;
    const parent = await createRunParent(
      harness.root,
      [{ type: "workflow", workflow: { steps: [] } } as WorkflowStep],
      0
    );
    const child = WorkflowPaths.childAddressOf(parent.runAddress, [
      { segment: childSegmentOfInlineSegment(parent.wrapperId), attempt: 1 },
    ]);
    if (withChild) {
      await writeReadableChildRunFixture({
        stateRoot: harness.root,
        workflowKey: parent.workflowKey,
        runRef: parent.runRef,
        child: child.child,
      });
    }
    const inline: InlineViewAddress = {
      workflowKey: parent.workflowKey,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.INLINE,
      base: parent.runAddress,
      inlinePath: [parent.wrapperId],
    };
    return { ...harness, parent, child, inline };
  }

  function spyOnReader(publisher: RunViewPublisher) {
    const reader = (publisher as any).childRunRowReader;
    const calls = { clear: 0, clearRun: [] as string[] };
    const clear = reader.clear.bind(reader);
    const clearRun = reader.clearRun.bind(reader);
    reader.clear = () => {
      calls.clear++;
      clear();
    };
    reader.clearRun = (dir: string) => {
      calls.clearRun.push(dir);
      clearRun(dir);
    };
    return calls;
  }

  test("sends child rows for a run with children and none otherwise", async () => {
    const withChild = await setUpRun(true);
    const sent: any[] = [];
    await withChild.publisher.loadRunViewForClient(
      withChild.parent.runAddress,
      (message) => sent.push(message),
      "client"
    );
    const loaded = sent.find((m) => m.type === MESSAGE_TYPES.RUN_VIEW_LOADED);
    assert.strictEqual(loaded.childRunRows.length, 1);
    await fs.rm(fixtureRoot!, { recursive: true, force: true });

    const without = await setUpRun(false);
    const bare: any[] = [];
    await without.publisher.loadRunViewForClient(
      without.parent.runAddress,
      (message) => bare.push(message),
      "client"
    );
    assert.deepStrictEqual(
      bare.find((m) => m.type === MESSAGE_TYPES.RUN_VIEW_LOADED).childRunRows,
      []
    );
  });

  test("reads a child attempt's own history for its changes dialog, not the root's", async () => {
    const { publisher, parent, child } = await setUpRun(false);
    await writeReadableChildRunFixture({
      stateRoot: fixtureRoot!,
      workflowKey: parent.workflowKey,
      runRef: parent.runRef,
      child: child.child,
      commands: ["child-only-command"],
    });

    const history = await publisher.readChildRunChanges(child);

    assert.ok(history);
    const commands = history.orderedEntries.flatMap((entry) =>
      "cliOutput" in entry ? [entry.cliOutput.cliCommand] : []
    );
    assert.deepStrictEqual(commands, ["child-only-command"]);
    const missing = await publisher.readChildRunChanges({
      ...child,
      child: [{ segment: "abcdef012345", attempt: 9 }],
    });
    assert.strictEqual(missing, undefined, "a missing attempt has no history");
  });

  test("one client leaving a run keeps the reader caches another client shows", async () => {
    const { publisher, parent, root } = await setUpRun(true);
    const calls = spyOnReader(publisher);
    for (const clientId of ["a", "b"])
      await publisher.loadRunViewForClient(
        parent.runAddress,
        () => {},
        clientId
      );
    publisher.forgetClient("a");
    assert.deepStrictEqual(calls.clearRun, []);
    assert.strictEqual(calls.clear, 0);
    publisher.forgetClient("b");
    assert.deepStrictEqual(calls.clearRun, [
      WorkflowPaths.runAddressDir(root, parent.runAddress),
    ]);
    assert.strictEqual(calls.clear, 0);
  });

  test("reloading the same run keeps its child row cache", async () => {
    const { publisher, parent } = await setUpRun(true);
    const calls = spyOnReader(publisher);
    const snapshots: any[] = [];
    const send = (message: any) => {
      if (message.type === MESSAGE_TYPES.RUN_VIEW_LOADED)
        snapshots.push(message);
    };
    await publisher.loadRunViewForClient(parent.runAddress, send, "client");
    await publisher.loadRunViewForClient(parent.runAddress, send, "client");
    assert.deepStrictEqual(calls.clearRun, []);
    assert.strictEqual(
      snapshots[0].childRunRows[0],
      snapshots[1].childRunRows[0]
    );
    publisher.forgetClient("client");
    assert.strictEqual(calls.clearRun.length, 1);
  });

  test("a parent viewer retains caches when a child viewer leaves", async () => {
    const { publisher, parent, child, inline, root } = await setUpRun(true);
    const calls = spyOnReader(publisher);
    const snapshots: any[] = [];
    const send = (message: any) => {
      if (message.type === MESSAGE_TYPES.RUN_VIEW_LOADED)
        snapshots.push(message);
    };
    await publisher.loadRunViewForClient(parent.runAddress, send, "parent");
    await publisher.loadShownRunViewForClient(inline, child, () => {}, "child");
    publisher.forgetClient("child");
    assert.strictEqual(calls.clearRun.length, 0);
    await publisher.loadRunViewForClient(parent.runAddress, send, "parent");
    assert.strictEqual(
      snapshots[0].childRunRows[0],
      snapshots[1].childRunRows[0]
    );
    publisher.forgetClient("parent");
    assert.ok(
      calls.clearRun.includes(
        WorkflowPaths.runAddressDir(root, parent.runAddress)
      )
    );
    assert.ok(
      calls.clearRun.includes(WorkflowPaths.runAddressDir(root, child))
    );
  });

  test("a settled child pushes its final summary to the client showing it, and to no other", async () => {
    const { publisher, parent, child, inline, registry } = await setUpRun(true);
    const sent: any[] = [];
    const other: any[] = [];
    const toChild = (message: unknown) => sent.push(message);
    const toParent = (message: unknown) => other.push(message);
    registry.addViewer("child", inline, toChild);
    registry.addViewer("parent", parent.runAddress, toParent);
    await publisher.loadShownRunViewForClient(inline, child, toChild, "child");
    await publisher.loadRunViewForClient(parent.runAddress, toParent, "parent");

    publisher.scheduleShownChildSummary(child);
    publisher.scheduleShownChildSummary(child);
    const isUpdate = (m: { type: string }) =>
      m.type === MESSAGE_TYPES.SHOWN_RUN_SUMMARY_UPDATED;
    // Wait for the throttled push, then past it, so a second would show.
    for (let waited = 0; !sent.some(isUpdate) && waited < 5000; waited += 50) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    await new Promise((resolve) => setTimeout(resolve, 700));

    const updates = sent.filter(
      (m) => m.type === MESSAGE_TYPES.SHOWN_RUN_SUMMARY_UPDATED
    );
    assert.strictEqual(updates.length, 1, "coalesced to one push");
    assert.deepStrictEqual(updates[0].run, child);
    assert.strictEqual(updates[0].summary.runRef, child.runRef);
    assert.ok(
      [
        EXECUTION_STATES.COMPLETED,
        EXECUTION_STATES.ERROR,
        EXECUTION_STATES.STOPPED,
      ].includes(updates[0].summary.executionState),
      "pushed summary is terminal"
    );
    assert.deepStrictEqual(
      other.filter((m) => m.type === MESSAGE_TYPES.SHOWN_RUN_SUMMARY_UPDATED),
      []
    );
    publisher.dispose();
  });

  test("retries once when the first settled-child summary is still running", async () => {
    const { publisher, child, inline, registry } = await setUpRun(true);
    const sent: any[] = [];
    registry.addViewer("child", inline, (message) => sent.push(message));
    await publisher.loadShownRunViewForClient(
      inline,
      child,
      (message) => sent.push(message),
      "child"
    );
    const original = OutputHistoryManager.prototype.getRunSummaryAtAddress;
    let reads = 0;
    OutputHistoryManager.prototype.getRunSummaryAtAddress = async function (
      this: OutputHistoryManager,
      ...args: Parameters<OutputHistoryManager["getRunSummaryAtAddress"]>
    ) {
      reads += 1;
      const summary = await original.apply(this, args);
      return summary
        ? {
            ...summary,
            executionState: EXECUTION_STATES.RUNNING,
          }
        : undefined;
    };
    try {
      publisher.scheduleShownChildSummary(child);
      for (
        let waited = 0;
        !sent.some((m) => m.type === MESSAGE_TYPES.SHOWN_RUN_SUMMARY_UPDATED) &&
        waited < 5000;
        waited += 50
      ) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      const updates = sent.filter(
        (m) => m.type === MESSAGE_TYPES.SHOWN_RUN_SUMMARY_UPDATED
      );
      assert.strictEqual(reads, 2);
      assert.strictEqual(updates.length, 1);
      assert.strictEqual(
        updates[0].summary.executionState,
        EXECUTION_STATES.RUNNING
      );
    } finally {
      OutputHistoryManager.prototype.getRunSummaryAtAddress = original;
      publisher.dispose();
    }
  });

  test("dispose cancels a pending shown-child summary retry", async () => {
    const { publisher, child, inline, registry } = await setUpRun(true);
    const sent: any[] = [];
    registry.addViewer("child", inline, (message) => sent.push(message));
    await publisher.loadShownRunViewForClient(
      inline,
      child,
      (message) => sent.push(message),
      "child"
    );
    const original = OutputHistoryManager.prototype.getRunSummaryAtAddress;
    let reads = 0;
    OutputHistoryManager.prototype.getRunSummaryAtAddress = async function (
      this: OutputHistoryManager,
      ...args: Parameters<OutputHistoryManager["getRunSummaryAtAddress"]>
    ) {
      reads += 1;
      const summary = await original.apply(this, args);
      return summary
        ? { ...summary, executionState: EXECUTION_STATES.RUNNING }
        : undefined;
    };
    try {
      publisher.scheduleShownChildSummary(child);
      for (let waited = 0; reads === 0 && waited < 5000; waited += 10) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      assert.strictEqual(reads, 1);
      publisher.dispose();
      await new Promise((resolve) => setTimeout(resolve, 600));
      assert.strictEqual(reads, 1);
      assert.strictEqual(
        sent.filter((m) => m.type === MESSAGE_TYPES.SHOWN_RUN_SUMMARY_UPDATED)
          .length,
        0
      );
    } finally {
      OutputHistoryManager.prototype.getRunSummaryAtAddress = original;
      publisher.dispose();
    }
  });

  test("a client that left the child gets no summary push", async () => {
    const { publisher, child, inline, registry } = await setUpRun(true);
    const sent: any[] = [];
    registry.addViewer("child", inline, (message) => sent.push(message));
    await publisher.loadShownRunViewForClient(
      inline,
      child,
      (message) => sent.push(message),
      "child"
    );
    publisher.scheduleShownChildSummary(child);
    publisher.forgetClient("child");
    await new Promise((resolve) => setTimeout(resolve, 900));
    assert.deepStrictEqual(
      sent.filter((m) => m.type === MESSAGE_TYPES.SHOWN_RUN_SUMMARY_UPDATED),
      []
    );
    publisher.dispose();
  });

  test("a parent eviction deferred by a child is retried when the child leaves", async () => {
    const { publisher, parent, child, inline, root } = await setUpRun(true);
    const calls = spyOnReader(publisher);
    await publisher.loadRunViewForClient(parent.runAddress, () => {}, "parent");
    await publisher.loadShownRunViewForClient(inline, child, () => {}, "child");
    publisher.forgetClient("parent");
    assert.strictEqual(calls.clearRun.length, 0);
    publisher.forgetClient("child");
    assert.ok(
      calls.clearRun.includes(
        WorkflowPaths.runAddressDir(root, parent.runAddress)
      )
    );
  });

  test("evicts an unrelated previous run only after the new view is read", async () => {
    const { publisher, parent, root } = await setUpRun(true);
    const next = await createRunParent(
      root,
      [{ type: "workflow", workflow: { steps: [] } } as WorkflowStep],
      0
    );
    const calls = spyOnReader(publisher);
    await publisher.loadRunViewForClient(parent.runAddress, () => {}, "client");
    const read = (publisher as any).readAddressedRunView.bind(publisher);
    (publisher as any).readAddressedRunView = async (...args: unknown[]) => {
      assert.deepStrictEqual(calls.clearRun, []);
      return read(...args);
    };
    await publisher.loadRunViewForClient(next.runAddress, () => {}, "client");
    assert.deepStrictEqual(calls.clearRun, [
      WorkflowPaths.runAddressDir(root, parent.runAddress),
    ]);
    publisher.forgetClient("client");
  });

  test("dispose clears the reader once and releases timers and watches", async () => {
    const { publisher, parent, child, externalRunWatch } = await setUpRun(true);
    const calls = spyOnReader(publisher);
    for (const clientId of ["a", "b"]) {
      await publisher.loadRunViewForClient(
        parent.runAddress,
        () => {},
        clientId
      );
    }
    publisher.scheduleChildRows(child);
    const timers = (publisher as any).childRowTimers as Map<string, unknown>;
    assert.strictEqual(timers.size, 2);
    publisher.dispose();
    assert.strictEqual(timers.size, 0);
    assert.strictEqual(calls.clear, 1);
    assert.deepStrictEqual([...externalRunWatch.unwatchedRows].sort(), [
      "a",
      "a",
      "b",
      "b",
    ]);
  });

  test("forgetting a client releases its row timer and watch", async () => {
    const { publisher, parent, child, externalRunWatch } = await setUpRun(true);
    await publisher.loadRunViewForClient(parent.runAddress, () => {}, "client");
    assert.deepStrictEqual(externalRunWatch.watchedRows, ["client"]);
    publisher.scheduleChildRows(child);
    const timers = (publisher as any).childRowTimers as Map<string, unknown>;
    assert.strictEqual(timers.size, 1);
    publisher.forgetClient("client");
    assert.strictEqual(timers.size, 0);
    assert.ok(externalRunWatch.unwatchedRows.includes("client"));
  });

  test("a view load racing a disconnect delivers, pins and watches nothing", async () => {
    const { publisher, parent, externalRunWatch } = await setUpRun(true);
    const sent: any[] = [];
    const read = (publisher as any).readAddressedRunView.bind(publisher);
    (publisher as any).readAddressedRunView = async (...args: unknown[]) => {
      const view = await read(...args);
      publisher.forgetClient("client");
      return view;
    };
    await publisher.loadRunViewForClient(
      parent.runAddress,
      (message) => sent.push(message),
      "client"
    );
    assert.deepStrictEqual(
      sent.filter((m) => m.type === MESSAGE_TYPES.RUN_VIEW_LOADED),
      []
    );
    assert.deepStrictEqual(externalRunWatch.watchedRows, []);
    assert.strictEqual((publisher as any).rowRuns.size, 0);
  });

  test("a voided run-mode load leaves no bind behind", async () => {
    const { publisher, registry, parent, child, inline } = await setUpRun(true);
    registry.addRunInstance(
      child,
      new FakeInstance("live-child", parent.runPath)
    );
    const read = (publisher as any).readAddressedRunView.bind(publisher);
    (publisher as any).readAddressedRunView = async (...args: unknown[]) => {
      const view = await read(...args);
      publisher.forgetClient("client");
      return view;
    };
    const shown = await publisher.loadShownRunViewForClient(
      inline,
      child,
      () => {},
      "client"
    );
    assert.strictEqual(shown, false);
    assert.strictEqual(registry.getViewedWorkflowId("client"), null);
    assert.ok(!(publisher as any).childViewClients.has("client"));
    assert.ok(!(publisher as any).shownRuns.has("client"));
    publisher.dispose();
  });

  test("a settled top-level run pushes endReason and warnings to every viewer without reloading the view", async () => {
    const { publisher, parent, root } = await setUpRun(true);
    const panelSent: any[] = [];
    const browserSent: any[] = [];
    const otherSent: any[] = [];
    const otherRun = await createRunParent(
      root,
      [{ prompt: "other" } as WorkflowStep],
      0
    );
    try {
      await publisher.loadRunViewForClient(
        parent.runAddress,
        (message) => panelSent.push(message),
        "panel"
      );
      await publisher.loadRunViewForClient(
        parent.runAddress,
        (message) => browserSent.push(message),
        "browser-1"
      );
      await publisher.loadRunViewForClient(
        otherRun.runAddress,
        (message) => otherSent.push(message),
        "browser-other"
      );
      panelSent.length = 0;
      browserSent.length = 0;
      otherSent.length = 0;

      // Record a refusal during the final step and settle the run in ERROR.
      const historyManager = new OutputHistoryManager(root);
      const manifestPath = historyManager.getHistoryFilePath({
        workflowKey: parent.runAddress.workflowKey,
        runRef: parent.runAddress.runRef,
      });
      await historyManager.appendMcpMutationRefusal(
        manifestPath,
        { kind: FINAL_STEP_PHASES.FINAL_STEP, loopIndex: 0 },
        {
          tool: "append_step",
          reason: "the attached run is no longer executing.",
        }
      );

      const workingFile = JSON.parse(await fs.readFile(parent.runPath, "utf8"));
      workingFile._runtime = {
        ...workingFile._runtime,
        executionState: EXECUTION_STATES.ERROR,
      };
      workingFile.steps[0]._runtime = {
        ...workingFile.steps[0]._runtime,
        terminalStatus: PROMPT_TERMINAL_STATUS.FAILED,
        failureKind: FAILURE_KINDS.HARNESS_ERROR,
        failureMessage: "You've hit your usage limit.",
      };
      await fs.writeFile(parent.runPath, JSON.stringify(workingFile), "utf8");
      clearRunSummaryCache();

      publisher.scheduleShownRunSummary(
        {
          workflowKey: parent.runAddress.workflowKey,
          runRef: parent.runAddress.runRef,
        },
        { immediate: true }
      );
      const hasSummaryUpdate = (messages: any[]) =>
        messages.some(
          (m) =>
            m.type === MESSAGE_TYPES.SHOWN_RUN_SUMMARY_UPDATED &&
            m.summary !== undefined
        );
      for (
        let waited = 0;
        (!hasSummaryUpdate(panelSent) || !hasSummaryUpdate(browserSent)) &&
        waited < 5000;
        waited += 25
      ) {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }

      for (const sent of [panelSent, browserSent]) {
        assert.strictEqual(
          sent.filter((m) => m.type === MESSAGE_TYPES.RUN_VIEW_LOADED).length,
          0,
          "live push must not reload the full run view"
        );
        const summaryUpdate = sent.find(
          (m) =>
            m.type === MESSAGE_TYPES.SHOWN_RUN_SUMMARY_UPDATED &&
            m.summary !== undefined
        );
        assert.ok(summaryUpdate, "expected SHOWN_RUN_SUMMARY_UPDATED push");
        assert.deepStrictEqual(summaryUpdate.run, {
          workflowKey: parent.runAddress.workflowKey,
          runRef: parent.runAddress.runRef,
        });
        assert.strictEqual(
          summaryUpdate.summary.executionState,
          EXECUTION_STATES.ERROR
        );
        assert.strictEqual(
          summaryUpdate.summary.endReason?.kind,
          RUN_END_REASON_KINDS.HARNESS_QUOTA_EXHAUSTED
        );
        assert.ok(
          summaryUpdate.summary.endReason?.nextCommand.includes(
            `ctrlyoke continue --workflow ${parent.runAddress.workflowKey} --run ${parent.runAddress.runRef}`
          )
        );
        assert.strictEqual(summaryUpdate.runWarnings?.length, 1);
        assert.strictEqual(
          summaryUpdate.runWarnings?.[0].kind,
          RUN_WARNING_KINDS.FINAL_STEP_QUEUEING_REFUSED
        );
      }
      assert.deepStrictEqual(
        otherSent.filter(
          (m) => m.type === MESSAGE_TYPES.SHOWN_RUN_SUMMARY_UPDATED
        ),
        [],
        "clients viewing another run must not receive the push"
      );
    } finally {
      publisher.dispose();
    }
  });

  test("pushes live warnings immediately on mcpMutationRefused and clears them on a later final-step pass", async () => {
    const { publisher, parent, root } = await setUpRun(true);
    const sent: any[] = [];
    try {
      await publisher.loadRunViewForClient(
        parent.runAddress,
        (message) => sent.push(message),
        "client"
      );
      sent.length = 0;

      const historyManager = new OutputHistoryManager(root);
      const manifestPath = historyManager.getHistoryFilePath({
        workflowKey: parent.runAddress.workflowKey,
        runRef: parent.runAddress.runRef,
      });

      await historyManager.appendMcpMutationRefusal(
        manifestPath,
        { kind: FINAL_STEP_PHASES.FINAL_STEP, loopIndex: 0 },
        {
          tool: "append_step",
          reason: "the attached run is no longer executing.",
        }
      );

      const added = sent.filter(
        (m) => m.type === MESSAGE_TYPES.SHOWN_RUN_SUMMARY_UPDATED
      );
      assert.strictEqual(added.length, 1);
      assert.strictEqual(added[0].summary, undefined);
      assert.strictEqual(added[0].runWarnings?.length, 1);
      assert.strictEqual(added[0].runWarnings?.[0].step, "final:1");

      await historyManager.appendStatusMessage(
        manifestPath,
        { kind: FINAL_STEP_PHASES.FINAL_STEP, loopIndex: 1 },
        { message: "pass 2", severity: "info", timestamp: 500 }
      );

      const updates = sent.filter(
        (m) => m.type === MESSAGE_TYPES.SHOWN_RUN_SUMMARY_UPDATED
      );
      assert.strictEqual(updates.length, 2);
      assert.deepStrictEqual(updates[1].runWarnings, []);
    } finally {
      publisher.dispose();
    }
  });

  test("repeat loadRunViewForClient does not rescan settled warnings until events.jsonl grows", async () => {
    const { publisher, parent, root } = await setUpRun(true);
    clearRunWarningsCache();
    const originalScan = RunMetadataScanner.prototype.findRunWarningFacts;
    let scanCount = 0;
    RunMetadataScanner.prototype.findRunWarningFacts = async function (
      this: RunMetadataScanner,
      manifestPath: string
    ) {
      scanCount += 1;
      return originalScan.call(this, manifestPath);
    };
    const snapshots: any[] = [];
    const send = (message: unknown) => {
      if (
        (message as { type?: string }).type === MESSAGE_TYPES.RUN_VIEW_LOADED
      ) {
        snapshots.push(message);
      }
    };
    try {
      await publisher.loadRunViewForClient(parent.runAddress, send, "client");
      assert.strictEqual(scanCount, 1);
      assert.strictEqual(snapshots[0].runWarnings, undefined);

      await publisher.loadRunViewForClient(parent.runAddress, send, "client");
      assert.strictEqual(
        scanCount,
        1,
        "repeat view load of unchanged run must reuse cached warnings"
      );

      const manifestPath = WorkflowPaths.runAddressManifestPath(root, {
        workflowKey: parent.runAddress.workflowKey,
        runRef: parent.runAddress.runRef,
      });
      const eventsPath =
        TimelineRecorder.getEventsPathFromManifestPath(manifestPath);
      await fs.appendFile(
        eventsPath,
        `${JSON.stringify({
          eventType: TIMELINE_EVENT_TYPES.MCP_MUTATION_REFUSED,
          workflowId: parent.runAddress.workflowKey,
          runId: 1,
          sequence: 99,
          timestampMs: 900,
          target: { kind: FINAL_STEP_PHASES.FINAL_STEP, loopIndex: 0 },
          payload: {
            tool: "append_step",
            reason: "the attached run is no longer executing.",
          },
        })}\n`,
        "utf8"
      );

      const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
      manifest.nextSequence = 100;
      await fs.writeFile(manifestPath, JSON.stringify(manifest));

      await publisher.loadRunViewForClient(parent.runAddress, send, "client");
      assert.strictEqual(
        scanCount,
        2,
        "grown events.jsonl must re-scan on the next view load"
      );
      assert.strictEqual(snapshots[2].runWarnings?.length, 1);
      assert.strictEqual(snapshots[2].runWarnings?.[0].step, "final:1");
    } finally {
      RunMetadataScanner.prototype.findRunWarningFacts = originalScan;
      clearRunWarningsCache();
      publisher.dispose();
    }
  });

  test("coalesces cold warning notifications per run into one scan and ignores non-refusal pass-1 chunks", async () => {
    const { publisher, parent, root } = await setUpRun(true);
    const sent: any[] = [];
    let notifyUpdate!: () => void;
    const firstUpdateSent = new Promise<void>((resolve) => {
      notifyUpdate = resolve;
    });
    const originalScan = RunMetadataScanner.prototype.findRunWarningFacts;
    let scanCount = 0;
    let enteredScan!: () => void;
    const scanStarted = new Promise<void>((resolve) => {
      enteredScan = resolve;
    });
    let releaseScan!: () => void;
    const scanGate = new Promise<void>((resolve) => {
      releaseScan = resolve;
    });

    try {
      await publisher.loadRunViewForClient(
        parent.runAddress,
        (message) => {
          sent.push(message);
          if (
            (message as { type?: string }).type ===
            MESSAGE_TYPES.SHOWN_RUN_SUMMARY_UPDATED
          ) {
            notifyUpdate();
          }
        },
        "client"
      );
      sent.length = 0;
      clearRunWarningsCache();

      RunMetadataScanner.prototype.findRunWarningFacts = async function (
        this: RunMetadataScanner,
        manifestPath: string
      ) {
        scanCount += 1;
        const result = await originalScan.call(this, manifestPath);
        if (scanCount === 1) {
          enteredScan();
          await scanGate;
        }
        return result;
      };

      const historyManager = new OutputHistoryManager(root);
      const manifestPath = historyManager.getHistoryFilePath({
        workflowKey: parent.runAddress.workflowKey,
        runRef: parent.runAddress.runRef,
      });

      // Non-refusal final-step pass 1 output on a cold cache must not start any scan.
      await historyManager.appendStatusMessage(
        manifestPath,
        { kind: FINAL_STEP_PHASES.FINAL_STEP, loopIndex: 0 },
        { message: "pass 1 output", severity: "info", timestamp: 200 }
      );
      assert.strictEqual(scanCount, 0);

      // Refusal on a cold cache starts one scan; a second refusal arriving mid-scan
      // coalesces rather than starting a concurrent second scan.
      await historyManager.appendMcpMutationRefusal(
        manifestPath,
        { kind: FINAL_STEP_PHASES.FINAL_STEP, loopIndex: 0 },
        {
          tool: "append_step",
          reason: "the attached run is no longer executing.",
        }
      );
      await scanStarted;
      await historyManager.appendMcpMutationRefusal(
        manifestPath,
        { kind: FINAL_STEP_PHASES.FINAL_STEP, loopIndex: 0 },
        {
          tool: "reorder_steps",
          reason: "the attached run is no longer executing.",
        }
      );
      assert.strictEqual(
        scanCount,
        1,
        "overlapping cold notifications must not start concurrent scans"
      );

      releaseScan();
      await firstUpdateSent;
      // Wait for the coalesced drain loop to finish its re-check via the warm cache.
      while ((publisher as any).coldWarningScansInFlight.size > 0) {
        await new Promise<void>((resolve) => setImmediate(resolve));
      }

      const updates = sent.filter(
        (m) => m.type === MESSAGE_TYPES.SHOWN_RUN_SUMMARY_UPDATED
      );
      assert.strictEqual(scanCount, 1);
      assert.strictEqual(updates.length, 1);
      assert.strictEqual(updates[0].runWarnings?.length, 2);

      // Subsequent pass 2 clears the warnings incrementally with zero additional scans.
      await historyManager.appendStatusMessage(
        manifestPath,
        { kind: FINAL_STEP_PHASES.FINAL_STEP, loopIndex: 1 },
        { message: "pass 2", severity: "info", timestamp: 500 }
      );
      assert.strictEqual(scanCount, 1);
      const afterPass2 = sent.filter(
        (m) => m.type === MESSAGE_TYPES.SHOWN_RUN_SUMMARY_UPDATED
      );
      assert.deepStrictEqual(afterPass2[afterPass2.length - 1].runWarnings, []);
    } finally {
      RunMetadataScanner.prototype.findRunWarningFacts = originalScan;
      clearRunWarningsCache();
      publisher.dispose();
    }
  });

  test("resolves an in-flight summary-retry waiter when immediate push cancels it or publisher disposes", async () => {
    const { publisher, parent } = await setUpRun(true);
    const sent: any[] = [];
    try {
      await publisher.loadRunViewForClient(
        parent.runAddress,
        (message) => sent.push(message),
        "client"
      );
      sent.length = 0;

      const run = {
        workflowKey: parent.runAddress.workflowKey,
        runRef: parent.runAddress.runRef,
      };
      const retryKey = "client:summary-retry";
      const timers: Map<string, ReturnType<typeof setTimeout>> = (
        publisher as any
      ).childRowTimers;

      const waitForRetryTimer = async (): Promise<void> => {
        while (!timers.has(retryKey)) {
          await new Promise<void>((resolve) => setImmediate(resolve));
        }
      };

      // The run is still RUNNING on disk, so publishShownRunSummary enters the
      // summary-retry wait.
      let firstSettled = false;
      const firstPublish: Promise<void> = (publisher as any)
        .publishShownRunSummary("client", run)
        .then(() => {
          firstSettled = true;
        });
      await waitForRetryTimer();

      // An immediate push cancels the retry timer and must settle the first promise.
      publisher.scheduleShownRunSummary(run, { immediate: true });
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.strictEqual(
        firstSettled,
        true,
        "cancelling summary-retry via immediate push must resolve the earlier waiter"
      );
      await firstPublish;

      // Start another retry waiter, then dispose() and verify it settles at once.
      let secondSettled = false;
      const secondPublish: Promise<void> = (publisher as any)
        .publishShownRunSummary("client", run)
        .then(() => {
          secondSettled = true;
        });
      await waitForRetryTimer();

      // The immediate push above starts its own publish, which can arm the
      // same retry key before this one finishes its summary read, so the
      // timer seen above may not be this waiter's yet. Either way dispose()
      // must settle it promptly: through the waiter, or through the
      // disposed check once its read returns.
      publisher.dispose();
      let deadline: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        secondPublish,
        new Promise<void>((resolve) => {
          deadline = setTimeout(resolve, 5000);
        }),
      ]);
      clearTimeout(deadline);
      assert.strictEqual(
        secondSettled,
        true,
        "dispose() must resolve pending summary-retry waiters"
      );
    } finally {
      publisher.dispose();
    }
  });

  test("dropping a client's pin resolves its in-flight summary-retry waiter", async () => {
    const { publisher, parent } = await setUpRun(true);
    try {
      await publisher.loadRunViewForClient(
        parent.runAddress,
        () => undefined,
        "client"
      );
      const run = {
        workflowKey: parent.runAddress.workflowKey,
        runRef: parent.runAddress.runRef,
      };
      const retryKey = "client:summary-retry";
      const waiters: Map<string, () => void> = (publisher as any)
        .summaryRetryWaiters;
      let settled = false;
      const publish: Promise<void> = (publisher as any)
        .publishShownRunSummary("client", run)
        .then(() => {
          settled = true;
        });
      while (!waiters.has(retryKey)) {
        await new Promise<void>((resolve) => setImmediate(resolve));
      }

      publisher.dropClientPin("client");
      await publish;
      assert.strictEqual(settled, true);
      assert.strictEqual(waiters.has(retryKey), false);
    } finally {
      publisher.dispose();
    }
  });
});

suite("RunViewPublisher output bookmarks", () => {
  const anchor = {
    sequence: 1,
    eventIndex: 0,
    eventType: CLI_EVENT_TYPES.TEXT,
    snippet: "Run these as sudo",
  };
  let root: string | undefined;

  teardown(async () => {
    if (root) await fs.rm(root, { recursive: true, force: true });
    root = undefined;
  });

  /** A run with a child, a sibling child, and a second run of the lineage. */
  async function setUp() {
    const harness = await createPublisher();
    root = harness.root;
    const parent = await createRunParent(
      harness.root,
      [{ type: "workflow", workflow: { steps: [] } } as WorkflowStep],
      0
    );
    const segment = childSegmentOfInlineSegment(parent.wrapperId);
    const child = WorkflowPaths.childAddressOf(parent.runAddress, [
      { segment, attempt: 1 },
    ]);
    await writeReadableChildRunFixture({
      stateRoot: harness.root,
      workflowKey: parent.workflowKey,
      runRef: parent.runRef,
      child: child.child,
    });
    const otherRef = "run-2026-02-02T00-00-00-000Z" as RunRef;
    const other: WorkflowViewAddress = {
      workflowKey: parent.workflowKey,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
      runRef: otherRef,
    };
    await writeAddressedFile(harness.root, other, 1);
    await new TimelineRecorder().initializeRunAt(
      WorkflowPaths.runDir(harness.root, parent.workflowKey, otherRef),
      parent.workflowKey,
      1,
      Date.UTC(2026, 1, 2),
      EXECUTION_STATES.COMPLETED
    );
    const inline: InlineViewAddress = {
      workflowKey: parent.workflowKey,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.INLINE,
      base: parent.runAddress,
      inlinePath: [parent.wrapperId],
    };
    const run: RunAddress = {
      workflowKey: parent.workflowKey,
      runRef: parent.runRef,
    };
    return { ...harness, parent, run, child, other, inline };
  }

  type Harness = Awaited<ReturnType<typeof setUp>>;

  /** Opens the run twice, its child once and another run once. */
  async function openViewers(harness: Harness) {
    const sent: Record<string, any[]> = {
      first: [],
      second: [],
      child: [],
      other: [],
    };
    const send = (id: string) => (message: unknown) => sent[id].push(message);
    for (const id of ["first", "second"]) {
      await harness.publisher.loadRunViewForClient(
        harness.parent.runAddress,
        send(id),
        id
      );
    }
    await harness.publisher.loadShownRunViewForClient(
      harness.inline,
      harness.child,
      send("child"),
      "child"
    );
    await harness.publisher.loadRunViewForClient(
      harness.other,
      send("other"),
      "other"
    );
    const updates = () =>
      Object.fromEntries(
        Object.entries(sent).map(([id, messages]) => [
          id,
          messages.filter(
            (m) => m.type === MESSAGE_TYPES.OUTPUT_BOOKMARKS_UPDATED
          ),
        ])
      );
    const clear = () =>
      Object.values(sent).forEach((messages) => messages.splice(0));
    return { updates, clear };
  }

  async function loadedView(
    harness: Harness,
    address: WorkflowViewAddress
  ): Promise<any> {
    const sent: any[] = [];
    await harness.publisher.loadRunViewForClient(
      address,
      (message) => sent.push(message),
      "loader"
    );
    return sent.find((m) => m.type === MESSAGE_TYPES.RUN_VIEW_LOADED);
  }

  test("add, update, and remove reach every viewer of that run and no other", async () => {
    const harness = await setUp();
    const { publisher, run } = harness;
    const viewers = await openViewers(harness);
    const assertReached = (length: number) => {
      const updates = viewers.updates();
      for (const id of ["first", "second"]) {
        assert.strictEqual(updates[id].length, 1, id);
        assert.deepStrictEqual(updates[id][0].run, run);
        assert.strictEqual(updates[id][0].bookmarks.length, length);
      }
      assert.deepStrictEqual([updates.child, updates.other], [[], []]);
      return updates.first[0].bookmarks;
    };

    await publisher.changeOutputBookmarks({
      type: MESSAGE_TYPES.ADD_OUTPUT_BOOKMARK,
      run,
      anchor,
      name: "list",
    });
    const [added] = assertReached(1);
    viewers.clear();
    await publisher.changeOutputBookmarks({
      type: MESSAGE_TYPES.UPDATE_OUTPUT_BOOKMARK,
      run,
      id: added.id,
      color: "purple",
    });
    const [updated] = assertReached(1);
    assert.strictEqual(updated.color, "purple");
    assert.strictEqual(updated.name, "list");
    viewers.clear();
    await publisher.changeOutputBookmarks({
      type: MESSAGE_TYPES.REMOVE_OUTPUT_BOOKMARK,
      run,
      id: added.id,
    });
    assertReached(0);
  });

  test("a child run's change reaches only the frame that shows it", async () => {
    const harness = await setUp();
    const viewers = await openViewers(harness);

    await harness.publisher.changeOutputBookmarks({
      type: MESSAGE_TYPES.ADD_OUTPUT_BOOKMARK,
      run: harness.child,
      anchor,
    });

    const updates = viewers.updates();
    assert.strictEqual(updates.child.length, 1);
    assert.deepStrictEqual(updates.child[0].run, harness.child);
    assert.deepStrictEqual(
      [updates.first, updates.second, updates.other],
      [[], [], []]
    );
  });

  test("the run view carries a run's and a shown child's bookmarks, none for a draft", async () => {
    const harness = await setUp();
    const { publisher, run, child, inline, parent } = harness;
    await publisher.changeOutputBookmarks({
      type: MESSAGE_TYPES.ADD_OUTPUT_BOOKMARK,
      run,
      anchor,
      name: "root",
    });
    await publisher.changeOutputBookmarks({
      type: MESSAGE_TYPES.ADD_OUTPUT_BOOKMARK,
      run: child,
      anchor,
      name: "child",
    });

    const loaded = await loadedView(harness, parent.runAddress);
    assert.deepStrictEqual(
      loaded.bookmarks.map((b: any) => b.name),
      ["root"]
    );
    assert.strictEqual(loaded.bookmarksReadOnly, undefined);
    assert.ok(!loaded.history || !("bookmarks" in loaded.history));

    const sent: any[] = [];
    await publisher.loadShownRunViewForClient(
      inline,
      child,
      (message) => sent.push(message),
      "child"
    );
    assert.deepStrictEqual(
      sent
        .find((m) => m.type === MESSAGE_TYPES.RUN_VIEW_LOADED)
        .bookmarks.map((b: any) => b.name),
      ["child"]
    );

    const draft: WorkflowViewAddress = {
      workflowKey: parent.workflowKey,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
    };
    await writeAddressedFile(harness.root, draft, 1);
    assert.ok(!("bookmarks" in (await loadedView(harness, draft))));
  });

  test("a cached history still gets a fresh bookmark list", async () => {
    const harness = await setUp();
    const first = await loadedView(harness, harness.parent.runAddress);
    assert.deepStrictEqual(first.bookmarks, []);

    await harness.publisher.changeOutputBookmarks({
      type: MESSAGE_TYPES.ADD_OUTPUT_BOOKMARK,
      run: harness.run,
      anchor,
    });
    const second = await loadedView(harness, harness.parent.runAddress);

    assert.strictEqual(second.history, first.history);
    assert.strictEqual(second.bookmarks.length, 1);
  });

  test("an unknown run writes nothing", async () => {
    const harness = await setUp();
    const viewers = await openViewers(harness);
    const unknown: RunAddress = {
      workflowKey: harness.run.workflowKey,
      runRef: "run-2026-03-03T00-00-00-000Z" as RunRef,
    };

    await harness.publisher.changeOutputBookmarks({
      type: MESSAGE_TYPES.ADD_OUTPUT_BOOKMARK,
      run: unknown,
      anchor,
    });

    await assert.rejects(
      fs.stat(WorkflowPaths.runAddressDir(harness.root, unknown))
    );
    assert.ok(Object.values(viewers.updates()).every((m) => m.length === 0));
  });

  test("a newer file loads as a read-only empty list and refuses writes", async () => {
    const harness = await setUp();
    const filePath = WorkflowPaths.runAddressBookmarksPath(
      harness.root,
      harness.run
    );
    const newer = JSON.stringify({ schemaVersion: 2, bookmarks: [] });
    await fs.writeFile(filePath, newer);

    const loaded = await loadedView(harness, harness.parent.runAddress);
    assert.deepStrictEqual(loaded.bookmarks, []);
    assert.strictEqual(loaded.bookmarksReadOnly, true);
    await assert.rejects(
      harness.publisher.changeOutputBookmarks({
        type: MESSAGE_TYPES.ADD_OUTPUT_BOOKMARK,
        run: harness.run,
        anchor,
      })
    );
    assert.strictEqual(await fs.readFile(filePath, "utf8"), newer);
    assert.strictEqual(
      (await harness.publisher.readOutputBookmarksMessage(harness.run))
        .bookmarksReadOnly,
      true
    );

    await fs.writeFile(filePath, "not json");
    const broken = await loadedView(harness, harness.parent.runAddress);
    assert.deepStrictEqual(broken.bookmarks, []);
    assert.strictEqual(broken.bookmarksReadOnly, undefined);
  });
});
