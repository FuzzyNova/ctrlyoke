import * as assert from "assert";
import * as fs from "fs/promises";
import * as path from "path";
import { setup, suite, teardown, test } from "mocha";
import {
  InlineCopyProvenanceService,
  type InlineCopyProvenanceHost,
  type InlineWrapperIdentity,
  type QueueSnapshot,
} from "../../core/orchestration/InlineCopyProvenanceService";
import { WorkflowLineageRepository } from "../../core/orchestration/WorkflowLineageRepository";
import {
  WorkflowOrchestrator,
  insertedStepIndex,
} from "../../core/WorkflowOrchestrator";
import type { InlineProjectionFrame } from "../../core/orchestration/InlineProjectionRegistry";
import type {
  InlineCopyProvenance,
  PromptFile,
  RunRef,
  WorkflowKey,
  WorkflowViewAddress,
} from "../../types/CtrlYokeTypes";
import {
  FINAL_STEP_PHASES,
  INLINE_COPY_PROVENANCE_ACTIONS,
  INLINE_COPY_REQUEST_SOURCE_KINDS,
  MESSAGE_TYPES,
  STEP_TYPES,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "../../types/DashboardConstants";
import type {
  InlineCopyProvenanceChange,
  InlineWrapperTarget,
  LoadInlineCopySourceMessage,
} from "../../types/WebviewMessageTypes";
import type { ResolverWorkspaceFolder } from "../../platform/WorkspaceRootResolver";
import { inlinePathKey } from "../../utils/InlinePath";
import {
  parseInlineCopyProvenanceChange,
  parseInlineWrapperTarget,
} from "../../utils/InlineCopyProvenanceGuards";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";

const CLIENT = "client-1";
const STEP_ID = "step-abc";
const QUEUE_TARGET: InlineWrapperTarget = {
  phase: FINAL_STEP_PHASES.QUEUE,
  index: 0,
};

const record = (source: InlineCopyProvenance): InlineCopyProvenanceChange => ({
  action: INLINE_COPY_PROVENANCE_ACTIONS.RECORD,
  source,
});
const CLEAR: InlineCopyProvenanceChange = {
  action: INLINE_COPY_PROVENANCE_ACTIONS.CLEAR,
};
const lineageSource = (workflowKey: WorkflowKey): InlineCopyProvenance => ({
  kind: INLINE_COPY_REQUEST_SOURCE_KINDS.LINEAGE,
  workflowKey,
});

/** A host whose wrapper identity the test sets, standing in for the orchestrator's view reads. */
class FakeHost implements InlineCopyProvenanceHost {
  viewed: WorkflowViewAddress | null = null;
  wrapper: InlineWrapperIdentity | undefined;
  sourcePath: string | null = null;
  /** The queue before an append; undefined: the queue cannot be read. */
  snapshot: QueueSnapshot | undefined = {
    stepIds: new Set(["existing"]),
    stepContents: [],
  };
  /** The wrapper the append added; undefined: it added none (or more than one). */
  newWrapper: InlineWrapperIdentity | undefined;
  snapshots = 0;

  constructor(private readonly root: string) {}

  workspaceRoot(): string | undefined {
    return this.root;
  }
  getViewAddress(): WorkflowViewAddress | null {
    return this.viewed;
  }
  async getViewSourceDefinitionPath(): Promise<string | null> {
    return this.sourcePath;
  }
  namedRoots(): readonly ResolverWorkspaceFolder[] {
    return [];
  }
  trustedRoots(): readonly string[] {
    return [this.root];
  }
  async resolveWrapper(): Promise<InlineWrapperIdentity | undefined> {
    return this.wrapper;
  }
  async snapshotQueue(): Promise<QueueSnapshot | undefined> {
    this.snapshots += 1;
    return this.snapshot;
  }
  async resolveNewWrapper(): Promise<InlineWrapperIdentity | undefined> {
    return this.newWrapper;
  }
}

suite("Inline copy provenance (I6)", () => {
  let workspace: string;
  let repository: WorkflowLineageRepository;
  let host: FakeHost;
  let service: InlineCopyProvenanceService;
  let parent: WorkflowKey;
  let source: WorkflowKey;
  let draft: WorkflowViewAddress;

  async function createLineage(name: string): Promise<WorkflowKey> {
    return (await repository.createLineage(workspace, name, name)).workflowKey;
  }

  const loadRequest = (
    target: InlineWrapperTarget = QUEUE_TARGET,
    address: WorkflowViewAddress = draft
  ): LoadInlineCopySourceMessage => ({
    type: MESSAGE_TYPES.LOAD_INLINE_COPY_SOURCE,
    requestId: "req-1",
    address,
    target,
  });

  async function recorded(
    key: WorkflowKey = parent
  ): Promise<Record<string, InlineCopyProvenance> | undefined> {
    return (await repository.readDescriptor(workspace, key)).inlineCopySources;
  }

  setup(async () => {
    workspace = makeTempDir("inline-copy-provenance-");
    repository = new WorkflowLineageRepository();
    parent = await createLineage("parent");
    source = await createLineage("source");
    draft = { workflowKey: parent, kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT };
    host = new FakeHost(workspace);
    host.viewed = draft;
    host.wrapper = {
      workflowKey: parent,
      pathKey: inlinePathKey([STEP_ID]),
      isInline: true,
    };
    service = new InlineCopyProvenanceService(host, repository);
  });

  teardown(async () => {
    removeTempDir(workspace);
  });

  suite("recording", () => {
    test("a committed top-level save records the source under the carried stepId, without a revision bump", async () => {
      const before = await repository.readDescriptor(workspace, parent);
      await service.applySaved(
        CLIENT,
        draft,
        QUEUE_TARGET,
        record(lineageSource(source))
      );
      const after = await repository.readDescriptor(workspace, parent);
      assert.deepStrictEqual(after.inlineCopySources, {
        [STEP_ID]: lineageSource(source),
      });
      assert.strictEqual(after.revision, before.revision);
    });

    test("a nested wrapper inside a projection records under its full inline path", async () => {
      const nested = inlinePathKey([STEP_ID, "p2", "p1"]);
      host.wrapper = { workflowKey: parent, pathKey: nested, isInline: true };
      const file: InlineCopyProvenance = {
        kind: INLINE_COPY_REQUEST_SOURCE_KINDS.FILE,
        path: "flows/lane.ctrlyoke.yaml",
      };
      await service.applySaved(CLIENT, draft, QUEUE_TARGET, record(file));
      assert.deepStrictEqual(await recorded(), { [nested]: file });
    });

    test("a save without the field keeps the record (edits inside the projection)", async () => {
      await service.applySaved(
        CLIENT,
        draft,
        QUEUE_TARGET,
        record(lineageSource(source))
      );
      await service.applySaved(CLIENT, draft, QUEUE_TARGET, undefined);
      assert.deepStrictEqual(await recorded(), {
        [STEP_ID]: lineageSource(source),
      });
    });

    test("a clear removes the entry and drops the empty map", async () => {
      await service.applySaved(
        CLIENT,
        draft,
        QUEUE_TARGET,
        record(lineageSource(source))
      );
      await service.applySaved(CLIENT, draft, QUEUE_TARGET, CLEAR);
      assert.strictEqual(await recorded(), undefined);
    });

    test("saving the wrapper as a File step removes the entry, even if the save said record", async () => {
      await service.applySaved(
        CLIENT,
        draft,
        QUEUE_TARGET,
        record(lineageSource(source))
      );
      host.wrapper = { ...host.wrapper!, isInline: false };
      await service.applySaved(
        CLIENT,
        draft,
        QUEUE_TARGET,
        record(lineageSource(source))
      );
      assert.strictEqual(await recorded(), undefined);
    });

    test("the record survives a re-run of the lineage: a run address names the same stepId key", async () => {
      await service.applySaved(
        CLIENT,
        draft,
        QUEUE_TARGET,
        record(lineageSource(source))
      );
      const run: WorkflowViewAddress = {
        workflowKey: parent,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        runRef: "run-2026-01-01T00-00-00-000Z" as RunRef,
      };
      host.viewed = run;
      const reply = await service.load(CLIENT, loadRequest(QUEUE_TARGET, run));
      assert.deepStrictEqual(reply.source?.provenance, lineageSource(source));
    });

    test("nothing is written when the wrapper cannot be named or no workspace is open", async () => {
      host.wrapper = undefined;
      await service.applySaved(
        CLIENT,
        draft,
        QUEUE_TARGET,
        record(lineageSource(source))
      );
      await service.applySaved(
        CLIENT,
        null,
        QUEUE_TARGET,
        record(lineageSource(source))
      );
      assert.strictEqual(await recorded(), undefined);
    });

    test("an unchanged record writes nothing", async () => {
      assert.strictEqual(
        await repository.setInlineCopySource(
          workspace,
          parent,
          STEP_ID,
          undefined
        ),
        false
      );
      assert.strictEqual(
        await repository.setInlineCopySource(
          workspace,
          parent,
          STEP_ID,
          lineageSource(source)
        ),
        true
      );
      assert.strictEqual(
        await repository.setInlineCopySource(
          workspace,
          parent,
          STEP_ID,
          lineageSource(source)
        ),
        false
      );
    });

    test("a failing write never throws out of applySaved", async () => {
      host.wrapper = {
        workflowKey: "no-such-lineage" as WorkflowKey,
        pathKey: STEP_ID,
        isInline: true,
      };
      await service.applySaved(
        CLIENT,
        draft,
        QUEUE_TARGET,
        record(lineageSource(source))
      );
    });
  });

  suite("recording a new step", () => {
    const NEW_KEY = inlinePathKey(["step-new"]);
    // `source` is created per test, so the change is built on use.
    const copy = () => record(lineageSource(source));

    setup(() => {
      host.newWrapper = {
        workflowKey: parent,
        pathKey: NEW_KEY,
        isInline: true,
      };
    });

    test("an append records the source under the new step's key, after the write", async () => {
      let seenDuringWrite: unknown = "unset";
      const result = await service.recordNewStep(
        CLIENT,
        draft,
        copy(),
        async () => {
          seenDuringWrite = await recorded();
          return "appended";
        }
      );
      assert.strictEqual(result, "appended");
      assert.strictEqual(seenDuringWrite, undefined);
      assert.deepStrictEqual(await recorded(), {
        [NEW_KEY]: lineageSource(source),
      });
    });

    test("an insert inside a projection records under the nested key", async () => {
      const nested = inlinePathKey([STEP_ID, "p2"]);
      host.newWrapper = {
        workflowKey: parent,
        pathKey: nested,
        isInline: true,
      };
      await service.recordNewStep(CLIENT, draft, copy(), async () => undefined);
      assert.deepStrictEqual(await recorded(), {
        [nested]: lineageSource(source),
      });
    });

    test("a refused or failed append records nothing", async () => {
      await assert.rejects(
        service.recordNewStep(CLIENT, draft, copy(), async () => {
          throw new Error("revision conflict");
        }),
        /revision conflict/
      );
      // A refusal that returns without adding a step (the step limit).
      host.newWrapper = undefined;
      await service.recordNewStep(CLIENT, draft, copy(), async () => undefined);
      assert.strictEqual(await recorded(), undefined);
    });

    test("nothing is recorded without a record change, an address, or a readable queue", async () => {
      let writes = 0;
      const write = async () => {
        writes += 1;
      };
      await service.recordNewStep(CLIENT, draft, CLEAR, write);
      await service.recordNewStep(CLIENT, draft, undefined, write);
      await service.recordNewStep(CLIENT, null, copy(), write);
      assert.strictEqual(host.snapshots, 0);
      host.snapshot = undefined;
      await service.recordNewStep(CLIENT, draft, copy(), write);
      assert.strictEqual(writes, 4);
      assert.strictEqual(await recorded(), undefined);
    });

    test("a new step that is not an inline workflow records nothing", async () => {
      host.newWrapper = { ...host.newWrapper!, isInline: false };
      await service.recordNewStep(CLIENT, draft, copy(), async () => undefined);
      assert.strictEqual(await recorded(), undefined);
    });
  });

  suite("serving", () => {
    test("reports a lineage source that exists, labelled with its name", async () => {
      await service.applySaved(
        CLIENT,
        draft,
        QUEUE_TARGET,
        record(lineageSource(source))
      );
      const reply = await service.load(CLIENT, loadRequest());
      assert.strictEqual(reply.type, MESSAGE_TYPES.INLINE_COPY_SOURCE_LOADED);
      assert.strictEqual(reply.requestId, "req-1");
      assert.deepStrictEqual(reply.target, QUEUE_TARGET);
      assert.deepStrictEqual(reply.source, {
        provenance: lineageSource(source),
        exists: true,
        label: "source",
      });
    });

    test("a deleted lineage source is reported as no longer existing", async () => {
      await service.applySaved(
        CLIENT,
        draft,
        QUEUE_TARGET,
        record(lineageSource(source))
      );
      await fs.rm(WorkflowPaths.lineageDir(workspace, source), {
        recursive: true,
        force: true,
      });
      const reply = await service.load(CLIENT, loadRequest());
      assert.strictEqual(reply.source?.exists, false);
      assert.deepStrictEqual(reply.source?.provenance, lineageSource(source));
    });

    test("a file source exists only while the file does", async () => {
      const rel = "flows/lane.ctrlyoke.yaml";
      await fs.mkdir(path.join(workspace, "flows"), { recursive: true });
      await fs.writeFile(path.join(workspace, rel), "steps: []\n");
      await service.applySaved(
        CLIENT,
        draft,
        QUEUE_TARGET,
        record({ kind: INLINE_COPY_REQUEST_SOURCE_KINDS.FILE, path: rel })
      );
      assert.strictEqual(
        (await service.load(CLIENT, loadRequest())).source?.exists,
        true
      );
      await fs.rm(path.join(workspace, rel));
      const gone = await service.load(CLIENT, loadRequest());
      assert.strictEqual(gone.source?.exists, false);
      assert.strictEqual(gone.source?.label, rel);
    });

    test("no source for a wrapper that is not inline, a stale address, or an empty record", async () => {
      assert.strictEqual(
        (await service.load(CLIENT, loadRequest())).source,
        undefined
      );
      await service.applySaved(
        CLIENT,
        draft,
        QUEUE_TARGET,
        record(lineageSource(source))
      );
      host.viewed = null;
      assert.strictEqual(
        (await service.load(CLIENT, loadRequest())).source,
        undefined
      );
      host.viewed = draft;
      host.wrapper = { ...host.wrapper!, isInline: false };
      assert.strictEqual(
        (await service.load(CLIENT, loadRequest())).source,
        undefined
      );
    });
  });

  suite("guards", () => {
    test("parseInlineCopyProvenanceChange keeps only checked fields and ignores malformed input", () => {
      assert.deepStrictEqual(
        parseInlineCopyProvenanceChange({
          action: INLINE_COPY_PROVENANCE_ACTIONS.RECORD,
          source: { ...lineageSource(source), extra: 1 },
        }),
        record(lineageSource(source))
      );
      assert.deepStrictEqual(
        parseInlineCopyProvenanceChange({ action: "clear", source: "x" }),
        CLEAR
      );
      for (const bad of [
        undefined,
        null,
        "record",
        { action: "record" },
        { action: "record", source: { kind: "file", path: "  " } },
        { action: "unknown" },
      ]) {
        assert.strictEqual(parseInlineCopyProvenanceChange(bad), undefined);
      }
    });

    test("parseInlineWrapperTarget accepts a queue index or the final step only", () => {
      assert.deepStrictEqual(
        parseInlineWrapperTarget({ phase: "queue", index: 2, extra: true }),
        { phase: FINAL_STEP_PHASES.QUEUE, index: 2 }
      );
      assert.deepStrictEqual(parseInlineWrapperTarget({ phase: "finalStep" }), {
        phase: FINAL_STEP_PHASES.FINAL_STEP,
      });
      for (const bad of [
        null,
        { phase: "queue" },
        { phase: "queue", index: -1 },
        { phase: "queue", index: 1.5 },
        { phase: "other" },
      ]) {
        assert.strictEqual(parseInlineWrapperTarget(bad), undefined);
      }
    });
  });
});

/** The orchestrator's wrapper-key resolution, with its view reads stubbed. */
suite("WorkflowOrchestrator.resolveInlineWrapper (I10 keys)", () => {
  const inlineStep = (stepId: string) => ({
    type: STEP_TYPES.WORKFLOW,
    workflow: { steps: [{ prompt: "x" }] },
    _runtime: { stepId },
  });
  const fileStep = (stepId: string) => ({
    type: STEP_TYPES.WORKFLOW,
    workflow: "child.ctrlyoke.yaml",
    _runtime: { stepId },
  });

  function orchestratorWith(options: {
    lineageDefinition?: PromptFile;
    frame?: Partial<InlineProjectionFrame>;
    projected?: PromptFile;
  }): WorkflowOrchestrator {
    const orchestrator = Object.create(
      WorkflowOrchestrator.prototype
    ) as WorkflowOrchestrator;
    Object.assign(orchestrator, {
      readLineageDefinition: async () => ({
        definition: options.lineageDefinition,
        definitionRevision: 1,
      }),
    });
    Object.defineProperty(orchestrator, "inlineProjectionService", {
      value: {
        projectedDefinition: () =>
          options.frame && options.projected
            ? { frame: options.frame, definition: options.projected }
            : undefined,
      },
    });
    return orchestrator;
  }

  const draft: WorkflowViewAddress = {
    workflowKey: "parent" as WorkflowKey,
    kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
  };

  test("a top-level queue step keys by its carried stepId; the final step by finalStep", async () => {
    const orchestrator = orchestratorWith({
      lineageDefinition: {
        steps: [inlineStep("s1"), fileStep("s2")],
        finalStep: inlineStep("ignored"),
      } as unknown as PromptFile,
    });
    const resolve = (target: InlineWrapperTarget) =>
      orchestrator["resolveInlineWrapper"](CLIENT, draft, target);
    assert.deepStrictEqual(
      await resolve({ phase: FINAL_STEP_PHASES.QUEUE, index: 0 }),
      { workflowKey: "parent", pathKey: "s1", isInline: true }
    );
    assert.strictEqual(
      (await resolve({ phase: FINAL_STEP_PHASES.QUEUE, index: 1 }))?.isInline,
      false
    );
    assert.deepStrictEqual(
      await resolve({ phase: FINAL_STEP_PHASES.FINAL_STEP }),
      { workflowKey: "parent", pathKey: "finalStep", isInline: true }
    );
    assert.strictEqual(
      await resolve({ phase: FINAL_STEP_PHASES.QUEUE, index: 9 }),
      undefined
    );
  });

  suite("a step an append or insert added", () => {
    const stepIn = (stepId: string, inline = true) =>
      inline ? inlineStep(stepId) : fileStep(stepId);
    const defOf = (...steps: unknown[]) => ({ steps }) as unknown as PromptFile;
    const known: QueueSnapshot = {
      stepIds: new Set(["s1", "s2"]),
      stepContents: [],
    };

    test("a top-level step inserted mid-queue is found by its new stepId", async () => {
      const orchestrator = orchestratorWith({
        lineageDefinition: defOf(stepIn("s1"), stepIn("fresh"), fileStep("s2")),
      });
      assert.deepStrictEqual(
        await orchestrator["resolveNewInlineWrapper"](CLIENT, draft, known),
        { workflowKey: "parent", pathKey: "fresh", isInline: true }
      );
      assert.deepStrictEqual(
        [
          ...(await orchestrator["snapshotInlineQueue"](CLIENT, draft))!
            .stepIds,
        ],
        ["s1", "fresh", "s2"]
      );
    });

    test("nothing is found when no step, or more than one, is new", async () => {
      const none = orchestratorWith({
        lineageDefinition: defOf(stepIn("s1"), fileStep("s2")),
      });
      assert.strictEqual(
        await none["resolveNewInlineWrapper"](CLIENT, draft, known),
        undefined
      );
      const two = orchestratorWith({
        lineageDefinition: defOf(stepIn("a"), stepIn("b")),
      });
      assert.strictEqual(
        await two["resolveNewInlineWrapper"](CLIENT, draft, known),
        undefined
      );
    });

    test("a new file step is found but is not an inline workflow", async () => {
      const orchestrator = orchestratorWith({
        lineageDefinition: defOf(stepIn("s1"), fileStep("fresh")),
      });
      assert.strictEqual(
        (await orchestrator["resolveNewInlineWrapper"](CLIENT, draft, known))
          ?.isInline,
        false
      );
    });

    /** A projection scope whose queue now holds `steps`, with the frame under `s1`. */
    function projection(steps: unknown[]) {
      const frame: Partial<InlineProjectionFrame> = {
        base: draft as InlineProjectionFrame["base"],
        inlinePath: ["s1"],
        committed: true,
      };
      const address = {
        kind: WORKFLOW_VIEW_ADDRESS_KIND.INLINE,
        workflowKey: draft.workflowKey,
        base: draft as never,
        inlinePath: ["s1"],
      } as WorkflowViewAddress;
      return {
        address,
        orchestrator: orchestratorWith({ frame, projected: defOf(...steps) }),
      };
    }
    const titled = (stepId: string, prompt: string) => ({
      type: STEP_TYPES.WORKFLOW,
      workflow: { steps: [{ prompt }] },
      _runtime: { stepId },
    });

    test("a step inserted mid-queue in a projection is keyed by its position, though every id was re-keyed", async () => {
      // Queue Next: before p1 (a) and p2 (b); after the commit the ids are
      // positional again, so the new step (between them) is `p2` and `b` is
      // `p3`. A diff of ids would name the last step.
      const before = projection([titled("p1", "a"), titled("p2", "b")]);
      const known = (await before.orchestrator["snapshotInlineQueue"](
        CLIENT,
        before.address
      ))!;
      const after = projection([
        titled("p1", "a"),
        titled("p2", "new"),
        titled("p3", "b"),
      ]);
      assert.deepStrictEqual(
        await after.orchestrator["resolveNewInlineWrapper"](
          CLIENT,
          after.address,
          known
        ),
        { workflowKey: "parent", pathKey: "s1/p2", isInline: true }
      );
    });

    test("an end append in a projection is keyed by its position too", async () => {
      const before = projection([titled("p1", "a")]);
      const known = (await before.orchestrator["snapshotInlineQueue"](
        CLIENT,
        before.address
      ))!;
      const after = projection([titled("p1", "a"), titled("p2", "new")]);
      assert.deepStrictEqual(
        await after.orchestrator["resolveNewInlineWrapper"](
          CLIENT,
          after.address,
          known
        ),
        { workflowKey: "parent", pathKey: "s1/p2", isInline: true }
      );
    });

    test("a projection that gained no step, or changed more than one, records nothing", async () => {
      const before = projection([titled("p1", "a")]);
      const known = (await before.orchestrator["snapshotInlineQueue"](
        CLIENT,
        before.address
      ))!;
      for (const steps of [
        [titled("p1", "a")],
        [titled("p1", "a"), titled("p2", "x"), titled("p3", "y")],
        [titled("p1", "edited"), titled("p2", "x")],
      ]) {
        const after = projection(steps);
        assert.strictEqual(
          await after.orchestrator["resolveNewInlineWrapper"](
            CLIENT,
            after.address,
            known
          ),
          undefined
        );
      }
    });

    test("insertedStepIndex names the one inserted entry", () => {
      assert.strictEqual(insertedStepIndex(["a", "b"], ["a", "x", "b"]), 1);
      assert.strictEqual(insertedStepIndex(["a"], ["x", "a"]), 0);
      assert.strictEqual(insertedStepIndex([], ["x"]), 0);
      assert.strictEqual(insertedStepIndex(["a"], ["a", "x"]), 1);
      assert.strictEqual(insertedStepIndex(["a", "b"], ["a", "b"]), undefined);
      assert.strictEqual(
        insertedStepIndex(["a", "b"], ["a", "x", "c"]),
        undefined
      );
    });

    test("a draft a Run promoted is read as the lineage's latest run", async () => {
      const promoted: WorkflowViewAddress = {
        workflowKey: "parent" as WorkflowKey,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
      };
      const run = defOf(stepIn("s1"), stepIn("fresh"));
      const reads: string[] = [];
      const orchestrator = orchestratorWith({});
      Object.assign(orchestrator, {
        readLineageDefinition: async (base: {
          kind: string;
          runRef?: string;
        }) => {
          reads.push(base.kind);
          if (base.kind === WORKFLOW_VIEW_ADDRESS_KIND.DRAFT) {
            throw Object.assign(new Error("gone"), { code: "ENOENT" });
          }
          return { definition: run, definitionRevision: 1 };
        },
        requireWorkspaceRoot: () => "/ws",
        lineageRepository: {
          readDescriptor: async () => ({ latestRunRef: "run-1" }),
        },
      });
      assert.deepStrictEqual(
        await orchestrator["resolveNewInlineWrapper"](CLIENT, promoted, {
          stepIds: new Set(["s1"]),
          stepContents: [],
        }),
        { workflowKey: "parent", pathKey: "fresh", isInline: true }
      );
      assert.deepStrictEqual(reads, [
        WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
        WORKFLOW_VIEW_ADDRESS_KIND.RUN,
      ]);
    });

    test("a draft that is gone with no run to land in records nothing; other read errors still throw", async () => {
      const orchestrator = orchestratorWith({});
      Object.assign(orchestrator, {
        readLineageDefinition: async () => {
          throw Object.assign(new Error("gone"), { code: "ENOENT" });
        },
        requireWorkspaceRoot: () => "/ws",
        lineageRepository: { readDescriptor: async () => ({}) },
      });
      const known = { stepIds: new Set<string>(), stepContents: [] };
      assert.strictEqual(
        await orchestrator["resolveNewInlineWrapper"](CLIENT, draft, known),
        undefined
      );
      Object.assign(orchestrator, {
        readLineageDefinition: async () => {
          throw new Error("unreadable");
        },
      });
      await assert.rejects(
        orchestrator["resolveNewInlineWrapper"](CLIENT, draft, known),
        /unreadable/
      );
    });
  });

  test("a step inside a projection keys by the frame's inline path plus its positional key", async () => {
    const frame: Partial<InlineProjectionFrame> = {
      base: draft as InlineProjectionFrame["base"],
      inlinePath: ["s1", "p2"],
      committed: true,
    };
    const inlineAddress: WorkflowViewAddress = {
      kind: WORKFLOW_VIEW_ADDRESS_KIND.INLINE,
      workflowKey: draft.workflowKey,
      base: draft as never,
      inlinePath: ["s1", "p2"],
    } as WorkflowViewAddress;
    const orchestrator = orchestratorWith({
      frame,
      projected: {
        steps: [inlineStep("p1")],
      } as unknown as PromptFile,
    });
    assert.deepStrictEqual(
      await orchestrator["resolveInlineWrapper"](CLIENT, inlineAddress, {
        phase: FINAL_STEP_PHASES.QUEUE,
        index: 0,
      }),
      { workflowKey: "parent", pathKey: "s1/p2/p1", isInline: true }
    );
    // An uncommitted frame or one under an unaddressed workflow has no key.
    const uncommitted = orchestratorWith({
      frame: { ...frame, committed: false },
      projected: { steps: [inlineStep("p1")] } as unknown as PromptFile,
    });
    assert.strictEqual(
      await uncommitted["resolveInlineWrapper"](CLIENT, inlineAddress, {
        phase: FINAL_STEP_PHASES.QUEUE,
        index: 0,
      }),
      undefined
    );
  });
});
