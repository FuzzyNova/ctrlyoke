import * as assert from "assert";
import * as fs from "fs/promises";
import * as path from "path";
import { setup, suite, teardown, test } from "mocha";
import {
  InlineExtractService,
  type InlineExtractHost,
  type InlineExtractWrapper,
} from "../../core/orchestration/InlineExtractService";
import { WorkflowLineageRepository } from "../../core/orchestration/WorkflowLineageRepository";
import type { InlineProjectionFrame } from "../../core/orchestration/InlineProjectionRegistry";
import { WorkflowOrchestrator } from "../../core/WorkflowOrchestrator";
import type {
  AuthoredInlineWorkflowDefinition,
  PromptFile,
  WorkingFile,
  WorkflowKey,
  WorkflowLineageViewAddress,
  WorkflowViewAddress,
} from "../../types/CtrlYokeTypes";
import {
  EXECUTION_STATES,
  FINAL_STEP_PHASES,
  INLINE_COPY_PROVENANCE_ACTIONS,
  INLINE_EXTRACT_PHASES,
  INLINE_EXTRACT_REFUSAL_CODES,
  INLINE_EXTRACT_TRUST_SCOPES,
  MESSAGE_TYPES,
  STEP_TYPES,
  WORKFLOW_VIEW_ADDRESS_KIND,
  type InlineExtractPhase,
} from "../../types/DashboardConstants";
import type {
  ExtractInlineDefinitionMessage,
  InlineDefinitionExtractedMessage,
  InlineWrapperTarget,
  WorkflowDefinitionMutation,
} from "../../types/WebviewMessageTypes";
import type { ResolverWorkspaceFolder } from "../../platform/WorkspaceRootResolver";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";
import { writeTrustedRunFile } from "../helpers/trustedRunFile";
import { isolateExternalRoots } from "../helpers/isolatedExternalRoots";

const CLIENT = "client-1";
const QUEUE_0: InlineWrapperTarget = {
  phase: FINAL_STEP_PHASES.QUEUE,
  index: 0,
};
const DRAFT: WorkflowViewAddress = {
  workflowKey: "parent" as WorkflowKey,
  kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
};
const MUTATION: WorkflowDefinitionMutation = {
  address: DRAFT,
  expectedDefinitionRevision: 3,
  expectedDescriptorRevision: 1,
} as WorkflowDefinitionMutation;

type Ok = Extract<InlineDefinitionExtractedMessage, { ok: true }>;
type Refused = Extract<InlineDefinitionExtractedMessage, { ok: false }>;

function expectOk(reply: InlineDefinitionExtractedMessage): Ok {
  assert.ok(
    reply.ok,
    `refused: ${!reply.ok && `${reply.code} ${reply.message}`}`
  );
  return reply;
}

function expectRefused(
  reply: InlineDefinitionExtractedMessage,
  code: string
): Refused {
  assert.strictEqual(reply.ok, false, "expected a refusal");
  assert.strictEqual((reply as Refused).code, code, (reply as Refused).message);
  return reply as Refused;
}

/** A parent working file as run storage holds it. */
function workingRoot(
  fields: Record<string, unknown>,
  settingsDefaultedKeys: string[] = []
): WorkingFile {
  return {
    steps: [],
    startedAt: 0,
    definitionRevision: 1,
    ...fields,
    _runtime: {
      currentIndex: 0,
      executionState: EXECUTION_STATES.IDLE,
      settingsDefaultedKeys,
    },
  } as WorkingFile;
}

/** The parent a client views, as the orchestrator would expose it. */
class FakeHost implements InlineExtractHost {
  viewed: WorkflowViewAddress | null = DRAFT;
  wrapper: InlineExtractWrapper | undefined;
  pending: string[] = [];
  unapproved: string[] = [];
  /** Roots a file with no restriction of its own falls back to. */
  inherited: string[] = [];
  secretsError?: Error;
  /** The parent's wrapper `workflow` value: what a refused edit must leave alone. */
  parentWorkflow: unknown;
  prepareError?: Error;
  replaceError?: Error;
  /** Runs inside replaceWrapper before it fails, e.g. to edit the new file. */
  duringReplace?: () => Promise<void>;
  replaced: Array<[WorkflowDefinitionMutation, InlineWrapperTarget, string]> =
    [];
  pendingRequests: Array<[string, readonly string[]]> = [];

  constructor(private readonly root: string) {}

  workspaceRoot(): string | undefined {
    return this.root;
  }
  getViewAddress(): WorkflowViewAddress | null {
    return this.viewed;
  }
  namedRoots(): readonly ResolverWorkspaceFolder[] {
    return [];
  }
  trustedRoots(): readonly string[] {
    return [this.root];
  }
  async readWrapper(): Promise<InlineExtractWrapper | undefined> {
    return this.wrapper;
  }
  inheritedExternalRoots(): readonly string[] {
    return this.inherited;
  }
  pendingExternalRoots(
    identityPath: string,
    roots: readonly string[]
  ): string[] {
    this.pendingRequests.push([identityPath, roots]);
    return this.pending;
  }
  async unapprovedSecretGrants(workflow: PromptFile): Promise<string[]> {
    if (this.secretsError) throw this.secretsError;
    return (workflow.secrets ?? []).filter((name) =>
      this.unapproved.includes(name)
    );
  }
  async prepareMutation(): Promise<void> {
    if (this.prepareError) throw this.prepareError;
  }
  async replaceWrapper(
    _clientId: string,
    mutation: WorkflowDefinitionMutation,
    target: InlineWrapperTarget,
    reference: string
  ): Promise<void> {
    await this.duringReplace?.();
    if (this.replaceError) throw this.replaceError;
    this.replaced.push([mutation, target, reference]);
    this.parentWorkflow = reference;
  }
}

suite("InlineExtractService (I12)", () => {
  let tempRoot: string;
  let ws: string;
  let host: FakeHost;
  let service: InlineExtractService;

  setup(async () => {
    tempRoot = makeTempDir("cy-inline-extract-svc-");
    ws = path.join(tempRoot, "ws");
    await fs.mkdir(path.join(ws, "flows"), { recursive: true });
    await fs.writeFile(path.join(ws, "flows", "notes.md"), "notes\n");
    host = new FakeHost(ws);
    const definition = {
      steps: [{ prompt: "Read @./notes.md" }],
    } as AuthoredInlineWorkflowDefinition;
    host.parentWorkflow = definition;
    host.wrapper = {
      definition,
      name: "Lane",
      parent: {
        workingRoot: workingRoot({
          harness: "codex-cli",
          secrets: ["API_TOKEN"],
          trustedExternalRoots: [path.join(tempRoot, "shared")],
          vars: { topic: "t" },
        }),
        sourceDefinitionPath: path.join(ws, "flows", "parent.ctrlyoke.yaml"),
      },
      parentUntrusted: false,
    };
    service = new InlineExtractService(host);
  });

  teardown(async () => {
    await removeTempDir(tempRoot);
  });

  const request = (
    phase: InlineExtractPhase,
    extra: Partial<ExtractInlineDefinitionMessage> = {}
  ): ExtractInlineDefinitionMessage => ({
    type: MESSAGE_TYPES.EXTRACT_INLINE_DEFINITION,
    requestId: `req-${phase}`,
    address: DRAFT,
    target: QUEUE_0,
    phase,
    ...(phase === INLINE_EXTRACT_PHASES.COMMIT && { mutation: MUTATION }),
    ...extra,
  });

  const exists = (relative: string) =>
    fs
      .access(path.join(ws, relative))
      .then(() => true)
      .catch(() => false);

  test("preview proposes a target, reports what it bakes and the rechecks, and writes nothing", async () => {
    host.pending = [path.join(tempRoot, "shared")];
    host.unapproved = ["API_TOKEN"];

    const reply = expectOk(
      await service.extract(CLIENT, request(INLINE_EXTRACT_PHASES.PREVIEW))
    );

    assert.strictEqual(reply.requestId, "req-preview");
    assert.deepStrictEqual(reply.target, QUEUE_0);
    assert.strictEqual(reply.report.filePath, "flows/lane.ctrlyoke.yaml");
    assert.strictEqual(reply.report.workflowReference, "./lane.ctrlyoke.yaml");
    assert.deepStrictEqual(reply.report.addedKeys, ["harness", "secrets"]);
    assert.deepStrictEqual(reply.report.addedVars, ["topic"]);
    assert.deepStrictEqual(reply.report.trust, {
      scope: INLINE_EXTRACT_TRUST_SCOPES.RESTRICTED,
      roots: [path.join(tempRoot, "shared")],
    });
    // Rechecked under the new file's identity, not the parent's.
    assert.deepStrictEqual(host.pendingRequests, [
      [
        path.join(ws, "flows", "lane.ctrlyoke.yaml"),
        [path.join(tempRoot, "shared")],
      ],
    ]);
    assert.deepStrictEqual(reply.report.pendingExternalRoots, [
      path.join(tempRoot, "shared"),
    ]);
    assert.deepStrictEqual(reply.report.unapprovedSecretGrants, ["API_TOKEN"]);
    assert.match(reply.content, /Read @\.\/notes\.md/);
    assert.strictEqual(await exists("flows/lane.ctrlyoke.yaml"), false);
    assert.deepStrictEqual(host.replaced, []);
  });

  test("commit writes exactly the previewed file and points the wrapper at it", async () => {
    const preview = expectOk(
      await service.extract(
        CLIENT,
        request(INLINE_EXTRACT_PHASES.PREVIEW, {
          targetPath: "lanes/review.ctrlyoke.yaml",
        })
      )
    );
    const commit = expectOk(
      await service.extract(
        CLIENT,
        request(INLINE_EXTRACT_PHASES.COMMIT, {
          targetPath: "lanes/review.ctrlyoke.yaml",
        })
      )
    );

    const written = await fs.readFile(
      path.join(ws, "lanes", "review.ctrlyoke.yaml"),
      "utf8"
    );
    assert.strictEqual(written, preview.content);
    assert.strictEqual(commit.content, preview.content);
    // The `./` reference is re-spelled from the new file's folder.
    assert.match(written, /Read @\.\.\/flows\/notes\.md/);
    assert.deepStrictEqual(host.replaced, [
      [MUTATION, QUEUE_0, "../lanes/review.ctrlyoke.yaml"],
    ]);
  });

  test("never overwrites: an existing target is refused at preview and commit", async () => {
    const existing = path.join(ws, "flows", "taken.ctrlyoke.yaml");
    await fs.writeFile(existing, "mine\n");
    for (const phase of [
      INLINE_EXTRACT_PHASES.PREVIEW,
      INLINE_EXTRACT_PHASES.COMMIT,
    ]) {
      expectRefused(
        await service.extract(
          CLIENT,
          request(phase, { targetPath: "flows/taken.ctrlyoke.yaml" })
        ),
        INLINE_EXTRACT_REFUSAL_CODES.FILE_EXISTS
      );
    }
    assert.strictEqual(await fs.readFile(existing, "utf8"), "mine\n");
    assert.deepStrictEqual(host.replaced, []);
  });

  test("a revision conflict before the write leaves no file and the parent unchanged", async () => {
    host.prepareError = new Error(
      "Definition revision conflict: expected 3, found 4"
    );
    const reply = expectRefused(
      await service.extract(
        CLIENT,
        request(INLINE_EXTRACT_PHASES.COMMIT, {
          targetPath: "lanes/review.ctrlyoke.yaml",
        })
      ),
      INLINE_EXTRACT_REFUSAL_CODES.COMMIT_REFUSED
    );
    assert.match(reply.message, /revision conflict/);
    assert.strictEqual(reply.createdFile, undefined);
    assert.strictEqual(await exists("lanes"), false);
    assert.deepStrictEqual(host.parentWorkflow, host.wrapper!.definition);
  });

  test("a refused parent edit removes the still-unchanged file and the folders it created", async () => {
    host.replaceError = new Error(
      "Definition revision conflict: expected 3, found 4"
    );
    const reply = expectRefused(
      await service.extract(
        CLIENT,
        request(INLINE_EXTRACT_PHASES.COMMIT, {
          targetPath: "lanes/deep/review.ctrlyoke.yaml",
        })
      ),
      INLINE_EXTRACT_REFUSAL_CODES.COMMIT_REFUSED
    );
    assert.deepStrictEqual(reply.createdFile, {
      path: "lanes/deep/review.ctrlyoke.yaml",
      removed: true,
    });
    assert.strictEqual(await exists("lanes"), false);
    assert.deepStrictEqual(host.parentWorkflow, host.wrapper!.definition);
  });

  test("a file edited before the refusal is kept and reported", async () => {
    const file = path.join(ws, "lanes", "review.ctrlyoke.yaml");
    host.duringReplace = () => fs.appendFile(file, "# my note\n");
    host.replaceError = new Error("The wrapper has started");
    const reply = expectRefused(
      await service.extract(
        CLIENT,
        request(INLINE_EXTRACT_PHASES.COMMIT, {
          targetPath: "lanes/review.ctrlyoke.yaml",
        })
      ),
      INLINE_EXTRACT_REFUSAL_CODES.COMMIT_REFUSED
    );
    assert.deepStrictEqual(reply.createdFile, {
      path: "lanes/review.ctrlyoke.yaml",
      removed: false,
    });
    assert.match(await fs.readFile(file, "utf8"), /# my note/);
  });

  test("a refused parent edit that already landed keeps the file: the parent no longer holds the inline definition", async () => {
    const file = path.join(ws, "lanes", "review.ctrlyoke.yaml");
    host.duringReplace = async () => {
      // The write landed (the step now points at the file), then it threw.
      host.wrapper = undefined;
    };
    host.replaceError = new Error("The provenance write failed");
    const reply = expectRefused(
      await service.extract(
        CLIENT,
        request(INLINE_EXTRACT_PHASES.COMMIT, {
          targetPath: "lanes/review.ctrlyoke.yaml",
        })
      ),
      INLINE_EXTRACT_REFUSAL_CODES.COMMIT_REFUSED
    );
    assert.deepStrictEqual(reply.createdFile, {
      path: "lanes/review.ctrlyoke.yaml",
      removed: false,
    });
    assert.match(reply.message, /kept/);
    assert.ok((await fs.readFile(file, "utf8")).length > 0);
  });

  test("a file with no restriction of its own reports the roots it falls back to as pending", async () => {
    host.wrapper = {
      ...host.wrapper!,
      parent: {
        ...host.wrapper!.parent,
        workingRoot: workingRoot({}),
      },
    };
    host.inherited = [path.join(tempRoot, "user-root")];
    host.pending = [path.join(tempRoot, "user-root")];
    const reply = expectOk(
      await service.extract(CLIENT, request(INLINE_EXTRACT_PHASES.PREVIEW))
    );
    assert.deepStrictEqual(reply.report.trust, {
      scope: INLINE_EXTRACT_TRUST_SCOPES.INHERIT,
    });
    assert.deepStrictEqual(host.pendingRequests, [
      [path.join(ws, "flows", "lane.ctrlyoke.yaml"), host.inherited],
    ]);
    assert.deepStrictEqual(reply.report.pendingExternalRoots, host.pending);
  });

  test("a secret check that cannot run is reported as unchecked, not as no grants", async () => {
    host.secretsError = new Error("secret store unavailable");
    const failed = expectOk(
      await service.extract(CLIENT, request(INLINE_EXTRACT_PHASES.PREVIEW))
    );
    assert.strictEqual(failed.report.secretGrantsChecked, false);
    assert.deepStrictEqual(failed.report.unapprovedSecretGrants, []);

    host.secretsError = undefined;
    const ok = expectOk(
      await service.extract(CLIENT, request(INLINE_EXTRACT_PHASES.PREVIEW))
    );
    assert.strictEqual(ok.report.secretGrantsChecked, true);
  });

  test("refuses a stale address, a step that is not an inline wrapper, and an untrusted parent", async () => {
    host.viewed = { ...DRAFT, workflowKey: "other" as WorkflowKey };
    expectRefused(
      await service.extract(CLIENT, request(INLINE_EXTRACT_PHASES.PREVIEW)),
      INLINE_EXTRACT_REFUSAL_CODES.REQUEST_REFUSED
    );
    host.viewed = DRAFT;
    const wrapper = host.wrapper;
    host.wrapper = undefined;
    expectRefused(
      await service.extract(CLIENT, request(INLINE_EXTRACT_PHASES.PREVIEW)),
      INLINE_EXTRACT_REFUSAL_CODES.REQUEST_REFUSED
    );
    host.wrapper = { ...wrapper!, parentUntrusted: true };
    expectRefused(
      await service.extract(CLIENT, request(INLINE_EXTRACT_PHASES.PREVIEW)),
      INLINE_EXTRACT_REFUSAL_CODES.DEFINITION_UNTRUSTED
    );
  });

  test("a commit needs a target and a revision, and no reference without a valid spelling", async () => {
    expectRefused(
      await service.extract(CLIENT, request(INLINE_EXTRACT_PHASES.COMMIT)),
      INLINE_EXTRACT_REFUSAL_CODES.INVALID_TARGET
    );
    expectRefused(
      await service.extract(
        CLIENT,
        request(INLINE_EXTRACT_PHASES.COMMIT, {
          targetPath: "lanes/x.ctrlyoke.yaml",
          mutation: undefined,
        })
      ),
      INLINE_EXTRACT_REFUSAL_CODES.REQUEST_REFUSED
    );
    host.wrapper = {
      ...host.wrapper!,
      parent: { ...host.wrapper!.parent, sourceDefinitionPath: null },
    };
    // Previewable (the confirmation lists it), never committed.
    const preview = expectOk(
      await service.extract(
        CLIENT,
        request(INLINE_EXTRACT_PHASES.PREVIEW, {
          targetPath: "lanes/x.ctrlyoke.yaml",
        })
      )
    );
    assert.strictEqual(preview.report.unresolvableReferences.length, 1);
    expectRefused(
      await service.extract(
        CLIENT,
        request(INLINE_EXTRACT_PHASES.COMMIT, {
          targetPath: "lanes/x.ctrlyoke.yaml",
        })
      ),
      INLINE_EXTRACT_REFUSAL_CODES.UNRESOLVABLE_REFERENCES
    );
    assert.strictEqual(await exists("lanes"), false);
  });

  test("fails closed when the parent's trust restriction cannot be carried", async () => {
    host.wrapper = {
      ...host.wrapper!,
      parent: {
        ...host.wrapper!.parent,
        workingRoot: workingRoot({ trustedExternalRoots: ["relative/root"] }),
      },
    };
    expectRefused(
      await service.extract(
        CLIENT,
        request(INLINE_EXTRACT_PHASES.COMMIT, {
          targetPath: "lanes/x.ctrlyoke.yaml",
        })
      ),
      INLINE_EXTRACT_REFUSAL_CODES.TRUST_SCOPE_UNAVAILABLE
    );
    assert.strictEqual(await exists("lanes"), false);
  });
});

suite("WorkflowOrchestrator.extractInlineDefinition", () => {
  const repository = new WorkflowLineageRepository();
  let tempRoot: string;
  let ws: string;
  let parentKey: WorkflowKey;
  let base: WorkflowLineageViewAddress;

  setup(async () => {
    tempRoot = makeTempDir("cy-inline-extract-orch-");
    ws = path.join(tempRoot, "ws");
    await fs.mkdir(path.join(ws, "flows"), { recursive: true });
    parentKey = (await repository.createLineage(ws, "parent", "Parent Flow"))
      .workflowKey;
    base = { workflowKey: parentKey, kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT };
  });

  teardown(async () => {
    await removeTempDir(tempRoot);
  });

  /** An orchestrator with only what Extract touches, recording the step-save calls. */
  function orchestratorFor(options: {
    viewed: WorkflowViewAddress;
    frames?: Partial<InlineProjectionFrame>[];
    projected?: PromptFile;
    failUpdate?: Error;
  }) {
    const calls: unknown[][] = [];
    const orchestrator = Object.create(
      WorkflowOrchestrator.prototype
    ) as WorkflowOrchestrator;
    Object.assign(orchestrator, {
      currentWorkspaceFolderPath: ws,
      platform: {
        getNamedWorkspaceRoots: () => [],
        getWorkspaceRoots: () => [ws],
      },
      getViewAddress: () => options.viewed,
      getViewSourceDefinitionPath: async () =>
        path.join(ws, "flows", "parent.ctrlyoke.yaml"),
      prepareDefinitionMutation: async (...args: unknown[]) => {
        calls.push(["prepare", ...args]);
      },
      updatePromptInQueue: async (...args: unknown[]) => {
        calls.push(["updatePrompt", ...args]);
        if (options.failUpdate) throw options.failUpdate;
      },
      updateFinalStepInQueue: async (...args: unknown[]) => {
        calls.push(["updateFinalStep", ...args]);
        if (options.failUpdate) throw options.failUpdate;
      },
      recordInlineCopySource: async (...args: unknown[]) => {
        calls.push(["provenance", ...args]);
      },
    });
    Object.defineProperty(orchestrator, "inlineProjectionService", {
      value: {
        frames: () => options.frames ?? [],
        projectedDefinition: () =>
          options.frames?.length && options.projected
            ? { frame: options.frames.at(-1), definition: options.projected }
            : undefined,
      },
    });
    return { orchestrator, calls };
  }

  const extract = (
    orchestrator: WorkflowOrchestrator,
    address: WorkflowViewAddress,
    target: InlineWrapperTarget,
    phase: InlineExtractPhase,
    targetPath: string
  ) =>
    orchestrator.extractInlineDefinition(CLIENT, {
      type: MESSAGE_TYPES.EXTRACT_INLINE_DEFINITION,
      requestId: "r1",
      address,
      target,
      phase,
      targetPath,
      mutation: {
        address,
        expectedDefinitionRevision: 1,
      } as WorkflowDefinitionMutation,
    });

  test("a top-level finalStep wrapper: written, replaced through the final-step save, provenance cleared", async () => {
    await writeTrustedRunFile(WorkflowPaths.draftFilePath(ws, parentKey), {
      definitionRevision: 1,
      harness: "codex-cli",
      _runtime: { settingsDefaultedKeys: [] },
      steps: [{ prompt: "plan" }],
      finalStep: {
        type: STEP_TYPES.WORKFLOW,
        name: "Wrap",
        workflow: { steps: [{ prompt: "final lane" }] },
      },
    });
    const { orchestrator, calls } = orchestratorFor({ viewed: base });
    const finalTarget: InlineWrapperTarget = {
      phase: FINAL_STEP_PHASES.FINAL_STEP,
    };
    const reply = expectOk(
      await extract(
        orchestrator,
        base,
        finalTarget,
        INLINE_EXTRACT_PHASES.COMMIT,
        "flows/wrap.ctrlyoke.yaml"
      )
    );
    assert.deepStrictEqual(reply.report.addedKeys, ["harness"]);
    assert.ok(
      (await fs.readFile(path.join(ws, "flows", "wrap.ctrlyoke.yaml"), "utf8"))
        .length > 0
    );
    assert.deepStrictEqual(
      calls.map((call) => call[0]),
      ["prepare", "updateFinalStep", "provenance"]
    );
    assert.deepStrictEqual(calls[1][2], {
      type: STEP_TYPES.WORKFLOW,
      workflow: "./wrap.ctrlyoke.yaml",
    });
    assert.deepStrictEqual(calls[2].slice(1), [
      CLIENT,
      base,
      finalTarget,
      { action: INLINE_COPY_PROVENANCE_ACTIONS.CLEAR },
    ]);
  });

  for (const value of [[], null]) {
    test(`an inheriting workflow reports no pending folder under a ${JSON.stringify(value)} default`, async () => {
      const roots = await isolateExternalRoots();
      try {
        await roots.writeUserSettings({
          permissions: {
            trustedExternalRoots: [path.join(roots.home, "open-only")],
          },
          defaults: { trustedExternalRoots: value },
        });
        await writeTrustedRunFile(WorkflowPaths.draftFilePath(ws, parentKey), {
          definitionRevision: 1,
          _runtime: { settingsDefaultedKeys: [] },
          steps: [
            {
              type: STEP_TYPES.WORKFLOW,
              workflow: { steps: [{ prompt: "lane" }] },
            },
          ],
        });
        const { orchestrator } = orchestratorFor({ viewed: base });

        const reply = expectOk(
          await extract(
            orchestrator,
            base,
            QUEUE_0,
            INLINE_EXTRACT_PHASES.PREVIEW,
            "flows/lane.ctrlyoke.yaml"
          )
        );

        assert.strictEqual(
          reply.report.trust.scope,
          INLINE_EXTRACT_TRUST_SCOPES.INHERIT
        );
        assert.deepStrictEqual(reply.report.pendingExternalRoots, []);
      } finally {
        await roots.restore();
      }
    });
  }

  test("a nested wrapper inside a projection inherits through the frames and commits through the projection edit", async () => {
    await writeTrustedRunFile(WorkflowPaths.draftFilePath(ws, parentKey), {
      definitionRevision: 1,
      harness: "codex-cli",
      vars: { top: "t" },
      _runtime: { settingsDefaultedKeys: [] },
      steps: [
        {
          type: STEP_TYPES.WORKFLOW,
          workflow: {
            model: "lane-model",
            steps: [
              {
                type: STEP_TYPES.WORKFLOW,
                workflow: { steps: [{ prompt: "nested" }] },
              },
            ],
          },
          _runtime: { stepId: "s1" },
        },
      ],
    });
    const levelOne = {
      model: "lane-model",
      steps: [
        {
          type: STEP_TYPES.WORKFLOW,
          workflow: { steps: [{ prompt: "nested" }] },
        },
      ],
    } as AuthoredInlineWorkflowDefinition;
    const inlineAddress = {
      kind: WORKFLOW_VIEW_ADDRESS_KIND.INLINE,
      workflowKey: parentKey,
      base,
      inlinePath: ["s1"],
    } as WorkflowViewAddress;
    const frame: Partial<InlineProjectionFrame> = {
      base,
      inlinePath: ["s1"],
      committed: true,
      session: { authoredBase: levelOne } as InlineProjectionFrame["session"],
    };
    const projected = {
      model: "lane-model",
      steps: [
        {
          type: STEP_TYPES.WORKFLOW,
          workflow: { steps: [{ prompt: "nested" }] },
          _runtime: { stepId: "1" },
        },
      ],
    } as unknown as PromptFile;

    // A refused projection commit leaves no file behind.
    const refused = orchestratorFor({
      viewed: inlineAddress,
      frames: [frame],
      projected,
      failUpdate: new Error("Definition revision conflict"),
    });
    const refusal = expectRefused(
      await extract(
        refused.orchestrator,
        inlineAddress,
        QUEUE_0,
        INLINE_EXTRACT_PHASES.COMMIT,
        "flows/nested.ctrlyoke.yaml"
      ),
      INLINE_EXTRACT_REFUSAL_CODES.COMMIT_REFUSED
    );
    assert.deepStrictEqual(refusal.createdFile, {
      path: "flows/nested.ctrlyoke.yaml",
      removed: true,
    });
    assert.deepStrictEqual(
      refused.calls.map((call) => call[0]),
      ["prepare", "updatePrompt"]
    );

    const { orchestrator, calls } = orchestratorFor({
      viewed: inlineAddress,
      frames: [frame],
      projected,
    });
    const reply = expectOk(
      await extract(
        orchestrator,
        inlineAddress,
        QUEUE_0,
        INLINE_EXTRACT_PHASES.COMMIT,
        "flows/nested.ctrlyoke.yaml"
      )
    );
    // harness from the top-level parent, model from the enclosing frame.
    assert.deepStrictEqual(reply.report.addedKeys, ["harness", "model"]);
    assert.deepStrictEqual(reply.report.addedVars, ["top"]);
    // The step save for index 0 of the projection, with the file path as its text.
    const update = calls.find((call) => call[0] === "updatePrompt")!;
    assert.deepStrictEqual(update.slice(2, 5), [
      0,
      "./nested.ctrlyoke.yaml",
      { type: STEP_TYPES.WORKFLOW },
    ]);
    assert.strictEqual(
      (update[1] as WorkflowDefinitionMutation).address,
      inlineAddress
    );
  });

  test("an uncommitted frame or a step that is not an inline wrapper is refused", async () => {
    await writeTrustedRunFile(WorkflowPaths.draftFilePath(ws, parentKey), {
      definitionRevision: 1,
      steps: [{ type: STEP_TYPES.WORKFLOW, workflow: "child.ctrlyoke.yaml" }],
    });
    const { orchestrator } = orchestratorFor({ viewed: base });
    expectRefused(
      await extract(
        orchestrator,
        base,
        QUEUE_0,
        INLINE_EXTRACT_PHASES.PREVIEW,
        "flows/x.ctrlyoke.yaml"
      ),
      INLINE_EXTRACT_REFUSAL_CODES.REQUEST_REFUSED
    );
  });

  test("a parent changed outside ctrlyoke is refused", async () => {
    const draft = WorkflowPaths.draftFilePath(ws, parentKey);
    await writeTrustedRunFile(draft, {
      definitionRevision: 1,
      steps: [
        { type: STEP_TYPES.WORKFLOW, workflow: { steps: [{ prompt: "a" }] } },
      ],
    });
    await fs.writeFile(
      draft,
      JSON.stringify({
        definitionRevision: 1,
        steps: [
          {
            type: STEP_TYPES.WORKFLOW,
            workflow: { steps: [{ prompt: "tampered" }] },
          },
        ],
      })
    );
    const { orchestrator } = orchestratorFor({ viewed: base });
    expectRefused(
      await extract(
        orchestrator,
        base,
        QUEUE_0,
        INLINE_EXTRACT_PHASES.PREVIEW,
        "flows/x.ctrlyoke.yaml"
      ),
      INLINE_EXTRACT_REFUSAL_CODES.DEFINITION_UNTRUSTED
    );
  });
});
