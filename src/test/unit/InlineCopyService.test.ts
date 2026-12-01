import * as assert from "assert";
import * as fs from "fs/promises";
import * as path from "path";
import { setup, suite, teardown, test } from "mocha";
import {
  InlineCopyService,
  type InlineCopyHost,
} from "../../core/orchestration/InlineCopyService";
import { WorkflowLineageRepository } from "../../core/orchestration/WorkflowLineageRepository";
import type {
  WorkflowKey,
  WorkflowViewAddress,
} from "../../types/CtrlYokeTypes";
import {
  INLINE_COPY_REFUSAL_CODES,
  INLINE_COPY_REQUEST_SOURCE_KINDS,
  INLINE_COPY_SOURCE_KINDS,
  MESSAGE_TYPES,
  UNRESOLVABLE_REFERENCE_REASONS,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "../../types/DashboardConstants";
import type {
  CopyInlineDefinitionMessage,
  InlineCopyRequestSource,
  InlineDefinitionCopiedMessage,
} from "../../types/WebviewMessageTypes";
import type { ResolverWorkspaceFolder } from "../../platform/WorkspaceRootResolver";
import { PromptFileParser } from "../../core/PromptFileParser";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { makeTempDir, removeTempDir } from "../helpers/tempWorkspace";
import { writeTrustedRunFile } from "../helpers/trustedRunFile";

const CLIENT = "client-1";

/** The host a client's open view and the workspace stand behind. */
class FakeHost implements InlineCopyHost {
  viewed: WorkflowViewAddress | null = null;
  sourcePath: string | null = null;
  parserFeedbackSinks: unknown[] = [];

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
  createParser(): PromptFileParser {
    // No feedback sink, as the orchestrator builds it.
    return new PromptFileParser();
  }
}

/** Every file under `dir` with its bytes, to prove a request wrote nothing. */
async function snapshot(dir: string): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  const walk = async (current: string): Promise<void> => {
    for (const entry of await fs.readdir(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) await walk(full);
      else files[full] = await fs.readFile(full, "utf8");
    }
  };
  await walk(dir);
  return files;
}

suite("InlineCopyService", () => {
  const repository = new WorkflowLineageRepository();
  let tempRoot: string;
  let ws: string;
  let host: FakeHost;
  let service: InlineCopyService;
  let parentKey: WorkflowKey;
  let parentAddress: WorkflowViewAddress;

  setup(async () => {
    tempRoot = makeTempDir("cy-inline-copy-svc-");
    ws = path.join(tempRoot, "ws");
    await fs.mkdir(path.join(ws, "flows", "deep"), { recursive: true });
    await fs.writeFile(path.join(ws, "flows", "notes.md"), "notes\n");
    await fs.writeFile(
      path.join(ws, "flows", "file.ctrlyoke.yaml"),
      "name: File Flow\nsteps:\n  - prompt: Read @./notes.md\n"
    );
    host = new FakeHost(ws);
    service = new InlineCopyService(host);
    parentKey = (await repository.createLineage(ws, "parent", "Parent Flow"))
      .workflowKey;
    parentAddress = {
      workflowKey: parentKey,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
    };
    host.viewed = parentAddress;
  });

  teardown(async () => {
    await removeTempDir(tempRoot);
  });

  /** A lineage whose authored file is `flows/source.ctrlyoke.yaml`. */
  async function createSourceLineage(): Promise<WorkflowKey> {
    const sourceFile = path.join(ws, "flows", "source.ctrlyoke.yaml");
    await fs.writeFile(
      sourceFile,
      "name: Source\nsteps:\n  - prompt: Read @./notes.md\n"
    );
    const lineage = await repository.createLineage(
      ws,
      "source",
      "Source",
      sourceFile
    );
    await writeTrustedRunFile(
      WorkflowPaths.draftFilePath(ws, lineage.workflowKey),
      { steps: [{ prompt: "Draft" }] }
    );
    return lineage.workflowKey;
  }

  function request(
    source: InlineCopyRequestSource,
    address: WorkflowViewAddress = parentAddress,
    requestId = "req-1"
  ): CopyInlineDefinitionMessage {
    return {
      type: MESSAGE_TYPES.COPY_INLINE_DEFINITION,
      requestId,
      address,
      source,
    };
  }

  function expectCopied(
    reply: InlineDefinitionCopiedMessage
  ): Extract<InlineDefinitionCopiedMessage, { ok: true }> {
    assert.ok(reply.ok, `refused: ${!reply.ok && reply.message}`);
    return reply;
  }

  function expectRefused(
    reply: InlineDefinitionCopiedMessage,
    code: string
  ): void {
    assert.ok(!reply.ok, "expected a refusal");
    assert.strictEqual(reply.code, code);
  }

  const lineageSource = (
    workflowKey: WorkflowKey
  ): InlineCopyRequestSource => ({
    kind: INLINE_COPY_REQUEST_SOURCE_KINDS.LINEAGE,
    workflowKey,
  });
  const fileSource = (filePath: string): InlineCopyRequestSource => ({
    kind: INLINE_COPY_REQUEST_SOURCE_KINDS.FILE,
    path: filePath,
  });

  test("copies a lineage for a file-backed parent, re-spelling references for its directory", async () => {
    const sourceKey = await createSourceLineage();
    host.sourcePath = path.join(ws, "flows", "deep", "parent.ctrlyoke.yaml");

    const reply = expectCopied(
      await service.copy(CLIENT, request(lineageSource(sourceKey)))
    );

    assert.strictEqual(reply.type, MESSAGE_TYPES.INLINE_DEFINITION_COPIED);
    assert.strictEqual(reply.requestId, "req-1");
    assert.deepStrictEqual(reply.address, parentAddress);
    assert.strictEqual(reply.report.source.kind, INLINE_COPY_SOURCE_KINDS.FILE);
    assert.deepStrictEqual(reply.definition, {
      name: "Source",
      steps: [{ prompt: "Read @../notes.md" }],
    });
  });

  test("copies a lineage for a dashboard-only parent with workspace spellings", async () => {
    const sourceKey = await createSourceLineage();
    host.sourcePath = null;

    const reply = expectCopied(
      await service.copy(CLIENT, request(lineageSource(sourceKey)))
    );

    assert.deepStrictEqual((reply.definition as { steps: unknown[] }).steps, [
      { prompt: "Read @flows/notes.md" },
    ]);
    assert.deepStrictEqual(reply.report.unresolvableReferences, []);
  });

  test("a dashboard-only parent reports a reference with no workspace spelling", async () => {
    await fs.writeFile(path.join(tempRoot, "outside.md"), "x\n");
    await fs.writeFile(
      path.join(ws, "flows", "wild.ctrlyoke.yaml"),
      "steps:\n  - prompt: Read @../../outside.md\n"
    );
    host.sourcePath = null;

    const reply = expectCopied(
      await service.copy(
        CLIENT,
        request(fileSource("flows/wild.ctrlyoke.yaml"))
      )
    );

    assert.deepStrictEqual(reply.report.unresolvableReferences, [
      {
        pointer: "/steps/0/prompt",
        reference: "@../../outside.md",
        reason: UNRESOLVABLE_REFERENCE_REASONS.OUTSIDE_WORKSPACE,
      },
    ]);
  });

  test("copies the step's workflow file for a file-backed parent", async () => {
    host.sourcePath = path.join(ws, "flows", "deep", "parent.ctrlyoke.yaml");

    const reply = expectCopied(
      await service.copy(
        CLIENT,
        request(fileSource("flows/file.ctrlyoke.yaml"))
      )
    );

    // Shown workspace-relative in the confirmation.
    assert.deepStrictEqual(reply.report.source, {
      kind: INLINE_COPY_SOURCE_KINDS.FILE,
      path: "flows/file.ctrlyoke.yaml",
    });
    assert.deepStrictEqual(reply.definition, {
      name: "File Flow",
      steps: [{ prompt: "Read @../notes.md" }],
    });
  });

  test("resolves a ./ file path from the parent's own file", async () => {
    host.sourcePath = path.join(ws, "flows", "parent.ctrlyoke.yaml");

    const reply = expectCopied(
      await service.copy(CLIENT, request(fileSource("./file.ctrlyoke.yaml")))
    );

    assert.deepStrictEqual((reply.definition as { steps: unknown[] }).steps, [
      { prompt: "Read @./notes.md" },
    ]);
  });

  test("refuses a file that does not exist", async () => {
    expectRefused(
      await service.copy(CLIENT, request(fileSource("flows/nope.yaml"))),
      INLINE_COPY_REFUSAL_CODES.FILE_NOT_FOUND
    );
  });

  test("refuses a lineage that does not exist", async () => {
    expectRefused(
      await service.copy(
        CLIENT,
        request(lineageSource("missing-lineage" as WorkflowKey))
      ),
      INLINE_COPY_REFUSAL_CODES.LINEAGE_NOT_FOUND
    );
  });

  test("serves a client viewing an inline workflow, based on the top-level parent", async () => {
    const sourceKey = await createSourceLineage();
    host.sourcePath = path.join(ws, "flows", "deep", "parent.ctrlyoke.yaml");
    const inlineAddress: WorkflowViewAddress = {
      workflowKey: parentKey,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.INLINE,
      base: { workflowKey: parentKey, kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT },
      inlinePath: ["step-1"],
    };
    host.viewed = inlineAddress;

    const reply = expectCopied(
      await service.copy(
        CLIENT,
        request(lineageSource(sourceKey), inlineAddress, "req-inline")
      )
    );

    assert.strictEqual(reply.requestId, "req-inline");
    assert.deepStrictEqual(reply.address, inlineAddress);
    assert.deepStrictEqual((reply.definition as { steps: unknown[] }).steps, [
      { prompt: "Read @../notes.md" },
    ]);
  });

  test("refuses a stale or foreign address and a missing view", async () => {
    const sourceKey = await createSourceLineage();
    const other: WorkflowViewAddress = {
      workflowKey: sourceKey,
      kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
    };

    expectRefused(
      await service.copy(CLIENT, request(lineageSource(sourceKey), other)),
      INLINE_COPY_REFUSAL_CODES.REQUEST_REFUSED
    );
    host.viewed = null;
    expectRefused(
      await service.copy(CLIENT, request(lineageSource(sourceKey))),
      INLINE_COPY_REFUSAL_CODES.REQUEST_REFUSED
    );
  });

  test("refuses to copy a workflow into itself", async () => {
    expectRefused(
      await service.copy(CLIENT, request(lineageSource(parentKey))),
      INLINE_COPY_REFUSAL_CODES.REQUEST_REFUSED
    );
  });

  test("writes nothing: run storage and the parent's descriptor are unchanged", async () => {
    const sourceKey = await createSourceLineage();
    await writeTrustedRunFile(WorkflowPaths.draftFilePath(ws, parentKey), {
      definitionRevision: 3,
      steps: [{ prompt: "Parent" }],
    });
    host.sourcePath = path.join(ws, "flows", "parent.ctrlyoke.yaml");
    const before = await snapshot(tempRoot);
    const descriptorBefore = await repository.readDescriptor(ws, parentKey);

    expectCopied(await service.copy(CLIENT, request(lineageSource(sourceKey))));
    expectCopied(
      await service.copy(
        CLIENT,
        request(fileSource("flows/file.ctrlyoke.yaml"))
      )
    );
    await service.copy(CLIENT, request(fileSource("flows/nope.yaml")));

    assert.deepStrictEqual(await snapshot(tempRoot), before);
    assert.deepStrictEqual(
      await repository.readDescriptor(ws, parentKey),
      descriptorBefore
    );
    const draft = JSON.parse(
      await fs.readFile(WorkflowPaths.draftFilePath(ws, parentKey), "utf8")
    ) as { definitionRevision: number };
    assert.strictEqual(draft.definitionRevision, 3);
  });
});
