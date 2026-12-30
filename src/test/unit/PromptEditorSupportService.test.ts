import * as assert from "assert";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { pathToFileURL } from "url";
import { TempFileManager } from "../../utils/TempFileManager";
import { symlinkOrSkip } from "../helpers/symlinks";
import { makeTempDir } from "../helpers/tempWorkspace";
import {
  droppedUriToPath,
  PromptEditorSupportService,
  type PromptEditorOrchestratorPort,
  type PromptEditorOutputHistoryPort,
} from "../../ui/PromptEditorSupportService";
import {
  ContextExpander,
  type ContextExpanderOptions,
} from "../../utils/ContextExpander";
import { createDashboardClientContext } from "../../ui/DashboardClientContext";
import { HarnessAdapterUtils } from "../../core/harness/shared/HarnessAdapterUtils";
import { CopilotHarnessAdapter } from "../../core/harness/copilot/CopilotHarnessAdapter";
import {
  ATOMIC_REFERENCE_KINDS,
  EXECUTION_STATES,
  FINAL_STEP_PHASES,
  HARNESS_IDS,
  MESSAGE_TYPES,
  PANEL_CLIENT_ID,
  PARENT_OUTPUT_PREVIEW_NOTE,
  WORKFLOW_VIEW_ADDRESS_KIND,
  MAX_CONTENT_SIZE,
  DASHBOARD_ACTION_RESULT_STATUSES,
  TRUST_DECISIONS,
} from "../../types/DashboardConstants";
import { ConfigurationUtils } from "../../utils/ConfigurationUtils";
import { configService } from "../../config/CtrlYokeConfigService";
import { ExternalRootsTrustStore } from "../../config/ExternalRootsTrustStore";
import type { ChoiceRequest } from "../../ui/UserInteractionPort";
import {
  makeLinkedTrustedFolder,
  type LinkedTrustedFolder,
} from "../helpers/linkedTrustedFolder";
import { removeTempDir } from "../helpers/tempWorkspace";
import { requireLineageViewAddress } from "../../utils/WorkflowViewAddress";
import type { ViewDefinition } from "../../core/orchestration/ViewDefinitionSource";
import { TIMELINE_EVENT_TYPES } from "../../types/WorkflowTimelineTypes";
import type {
  RunRef,
  WorkflowKey,
  WorkflowViewAddress,
} from "../../types/CtrlYokeTypes";
import { RunOutputResolver } from "../../core/orchestration/RunOutputResolver";
import { TimelineRecorder } from "../../core/orchestration/TimelineRecorder";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { encodePriorContextTokenRef } from "../../utils/FileReferenceParser";
import { formatMergedPriorContextBody } from "../../utils/PriorContextMerge";
import { encode } from "gpt-tokenizer";
import { pathsEqual } from "../../utils/PathCasing";
import {
  CompletionCore,
  type PlainCompletionItem,
} from "../../completions/CompletionCore";
import { WORKSPACE_FILE_INDEX_STATES } from "../../types/DashboardConstants";
import type { WorkspaceFileIndexState } from "../../types/DashboardConstants";
import {
  assertNoDerivedCopy,
  inlineWrapperStep,
  writeReadableChildRunFixture,
  writeJoinedChildRunFixture,
  writeRootRunFixture,
  runAddressFilePath,
} from "../helpers/childRunTree";
import { childSegmentOfInlineSegment } from "../../utils/ChildRunSelector";
import type { ChildRunAddress, RunAddress } from "../../types/SubWorkflowTypes";
import { InMemoryWorkspaceFileQueries } from "../helpers/InMemoryWorkspaceFileQueries";
import {
  symbolCompletionGolden,
  symbolCompletionGoldenResult,
} from "../fixtures/SymbolCompletionGolden";

suite("PromptEditorSupportService", () => {
  let workspaceRoot: string;

  setup(async () => {
    workspaceRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-editor-support-")
    );
  });

  teardown(async () => {
    await fs.rm(WorkflowPaths.runsRoot(workspaceRoot), {
      recursive: true,
      force: true,
    });
    await fs.rm(workspaceRoot, { recursive: true, force: true });
  });

  suite("opening files through links", () => {
    const originalOpenable = ConfigurationUtils.getUserOpenableExternalRoots;
    const originalOffer =
      ConfigurationUtils.shouldOfferTrustForUntrustedFileLinks;
    let folder: LinkedTrustedFolder | undefined;

    teardown(() => {
      ConfigurationUtils.getUserOpenableExternalRoots = originalOpenable;
      ConfigurationUtils.shouldOfferTrustForUntrustedFileLinks = originalOffer;
      removeTempDir(folder?.temp);
      folder = undefined;
    });

    async function setUpLinks(context: Mocha.Context) {
      const links = await makeLinkedTrustedFolder(context);
      folder = links;
      ConfigurationUtils.getUserOpenableExternalRoots = () => [links.trusted];
      ConfigurationUtils.shouldOfferTrustForUntrustedFileLinks = () => true;
      const opened: string[] = [];
      const questions: string[] = [];
      const service = new PromptEditorSupportService(
        () => workspaceRoot,
        () => undefined,
        () => undefined,
        undefined,
        {
          openWorkspaceTarget: async (target) => {
            opened.push(target.path);
            return { status: DASHBOARD_ACTION_RESULT_STATUSES.OPENED };
          },
        }
      );
      const ctx = {
        ...createDashboardClientContext("test-client", () => {}),
        interactionPort: {
          canPrompt: () => true,
          requestBatchApproval: async () => undefined,
          requestChoice: async (request: ChoiceRequest) => {
            questions.push(request.detail);
            return undefined;
          },
        },
      };
      return { links, service, ctx, opened, questions };
    }

    test("opens a path through a linked parent of a trusted folder", async function () {
      const { links, service, ctx, opened, questions } = await setUpLinks(this);
      const real = path.join(links.trusted, "note.prompt.md");

      await service.handleOpenFile(ctx, links.aliasedFile);
      await service.handleOpenPromptFile(ctx, links.aliasedFile);

      assert.deepStrictEqual(questions, []);
      assert.strictEqual(opened.length, 2);
      assert.ok(opened.every((target) => pathsEqual(target, real)));
    });

    test("asks before following a link out of a trusted folder", async function () {
      const { links, service, ctx, opened, questions } = await setUpLinks(this);

      await service.handleOpenFile(ctx, links.escapingFile);
      await service.handleOpenPromptFile(ctx, links.escapingFile);

      assert.deepStrictEqual(opened, []);
      assert.strictEqual(questions.length, 1);
      assert.ok(questions[0].includes(links.escapedTarget));
    });
  });

  test("answers every attachment ref with zero when no workspace is open", async () => {
    const emitted: unknown[] = [];
    const service = new PromptEditorSupportService(
      () => "",
      () => undefined,
      () => undefined
    );

    await service.handleAttachmentTokenCountRequest(
      createDashboardClientContext("test-client", (message) =>
        emitted.push(message)
      ),
      ["@src/one.ts", "@src/two.ts"]
    );

    assert.deepStrictEqual(
      (emitted[0] as { counts: Record<string, number> }).counts,
      { "@src/one.ts": 0, "@src/two.ts": 0 }
    );
  });

  test("answers every attachment ref when setup throws", async () => {
    const emitted: unknown[] = [];
    const service = new PromptEditorSupportService(
      () => workspaceRoot,
      () => undefined,
      () => undefined,
      undefined,
      undefined,
      () => {
        throw new Error("setup failed");
      }
    );

    await service.handleAttachmentTokenCountRequest(
      createDashboardClientContext("test-client", (message) =>
        emitted.push(message)
      ),
      ["@src/one.ts", "@src/two.ts"]
    );

    assert.deepStrictEqual(
      (emitted[0] as { counts: Record<string, number> }).counts,
      { "@src/one.ts": 0, "@src/two.ts": 0 }
    );
  });

  test("estimates oversized excerpt token counts without reading file contents", async () => {
    const filePath = path.join(workspaceRoot, "large.log");
    await fs.writeFile(filePath, "small fixture", "utf8");
    // The file on disk is tiny; the expander is told it is over the inline cap
    // and must never read it in full.
    class OversizedFileExpander extends ContextExpander {
      protected override async statFile(absolutePath: string) {
        return path.resolve(absolutePath) === filePath
          ? { size: MAX_CONTENT_SIZE + 1, mtimeMs: 0 }
          : super.statFile(absolutePath);
      }
      protected override async readFileText(
        absolutePath: string
      ): Promise<string> {
        if (path.resolve(absolutePath) === filePath)
          throw new Error("unexpected readFile");
        return super.readFileText(absolutePath);
      }
    }
    class OversizedFileService extends PromptEditorSupportService {
      protected override createContextExpander(
        options: ContextExpanderOptions
      ): ContextExpander {
        return new OversizedFileExpander(options);
      }
    }
    const emitted: unknown[] = [];
    const service = new OversizedFileService(
      () => workspaceRoot,
      () => undefined,
      () => undefined
    );
    await service.handleAttachmentTokenCountRequest(
      createDashboardClientContext("test-client", (message) =>
        emitted.push(message)
      ),
      ["#selection:large.log:1-1"]
    );
    const response = emitted[0] as { counts: Record<string, number> };
    assert.ok(response.counts["#selection:large.log:1-1"] > 0);
  });

  test("counts ./ attachment refs against a requested source file instead of the view's", async () => {
    await fs.mkdir(path.join(workspaceRoot, "prompts"), { recursive: true });
    await fs.writeFile(
      path.join(workspaceRoot, "prompts", "notes.md"),
      "alpha beta gamma delta epsilon",
      "utf8"
    );
    const viewWorkflow = path.join(workspaceRoot, "other", "w.ctrlyoke.yaml");
    const emitted: unknown[] = [];
    const service = new PromptEditorSupportService(
      () => workspaceRoot,
      () =>
        ({
          // The displayed workflow lives elsewhere; it must not be the base.
          getViewSourceDefinitionPath: async () => viewWorkflow,
        }) as any,
      () => undefined
    );
    const ctx = createDashboardClientContext("test-client", (message) =>
      emitted.push(message)
    );

    await service.handleAttachmentTokenCountRequest(
      ctx,
      ["@./notes.md"],
      "prompts/review.prompt.md"
    );
    await service.handleAttachmentTokenCountRequest(ctx, ["@./notes.md"]);

    const [withBase, withViewBase] = emitted as {
      counts: Record<string, number>;
      sourceDefinitionPath?: string;
    }[];
    assert.ok(withBase.counts["@./notes.md"] > 0);
    assert.strictEqual(
      withBase.sourceDefinitionPath,
      "prompts/review.prompt.md"
    );
    assert.strictEqual(withViewBase.counts["@./notes.md"], 0);
    assert.strictEqual(withViewBase.sourceDefinitionPath, undefined);
  });

  test("never uses a requested source file outside the trusted roots as a base", async () => {
    const outside = await fs.mkdtemp(
      path.join(os.tmpdir(), "ctrlyoke-untrusted-base-")
    );
    try {
      // The target is a readable workspace file, so only the rejected base
      // can make it count as zero.
      await fs.writeFile(
        path.join(workspaceRoot, "inside.md"),
        "inside text that would count",
        "utf8"
      );
      const ref = `@./${path
        .relative(outside, path.join(workspaceRoot, "inside.md"))
        .split(path.sep)
        .join("/")}`;
      const emitted: unknown[] = [];
      const service = new PromptEditorSupportService(
        () => workspaceRoot,
        () => undefined,
        () => undefined
      );
      const ctx = createDashboardClientContext("test-client", (message) =>
        emitted.push(message)
      );
      await service.handleAttachmentTokenCountRequest(
        ctx,
        [ref],
        path.join(outside, "x.prompt.md")
      );
      // Control: both temp dirs share a parent, so the same ref from a trusted
      // base inside the workspace reaches the same file.
      await service.handleAttachmentTokenCountRequest(
        ctx,
        [ref],
        path.join(workspaceRoot, "x.prompt.md")
      );

      const [untrusted, trusted] = emitted as {
        counts: Record<string, number>;
      }[];
      assert.strictEqual(untrusted.counts[ref], 0);
      assert.ok(trusted.counts[ref] > 0);
    } finally {
      await fs.rm(outside, { recursive: true, force: true });
    }
  });

  suite("attachment token counts follow the viewed workflow's folders", () => {
    let outside: string;
    let other: string;
    let store: ExternalRootsTrustStore;
    let storeDir: string;
    let viewed: {
      identity?: string;
      declaredRoots: string[] | null | undefined;
    };
    let file: string;

    setup(async () => {
      outside = await fs.mkdtemp(
        path.join(os.tmpdir(), "ctrlyoke-token-outside-")
      );
      file = path.join(outside, "scratch-notes.md");
      await fs.writeFile(file, "alpha beta gamma delta epsilon", "utf8");
      other = path.join(os.tmpdir(), "ctrlyoke-token-other-folder");
      storeDir = await fs.mkdtemp(
        path.join(os.tmpdir(), "ctrlyoke-token-store-")
      );
      // A store in a temp folder, so approvals never touch the real home.
      store = new ExternalRootsTrustStore(
        path.join(storeDir, "external-roots-trust.json")
      );
      viewed = { declaredRoots: undefined };
    });

    teardown(async () => {
      configService.setUserBackend({
        getAll: () => ({}),
        set: async () => ({}),
      });
      await fs.rm(outside, { recursive: true, force: true });
      await fs.rm(storeDir, { recursive: true, force: true });
    });

    /** Count the outside file's reference as the viewer would for `viewed`. */
    async function countFor(sourceDefinitionPath?: string): Promise<number> {
      const ref = `@${file}`;
      // Only the viewed workflow's folders reach the counter here: the
      // injected trusted-roots getter defaults to none.
      const orchestrator = {
        getAgentExternalRootsForClient: () =>
          ConfigurationUtils.getAgentExternalRoots(
            ExternalRootsTrustStore.canonicalizeRoot(workspaceRoot),
            viewed,
            store
          ),
        getViewSourceDefinitionPath: async () => undefined,
      };
      const emitted: unknown[] = [];
      const service = new PromptEditorSupportService(
        () => workspaceRoot,
        () => orchestrator as any,
        () => undefined
      );
      await service.handleAttachmentTokenCountRequest(
        createDashboardClientContext("test-client", (message) =>
          emitted.push(message)
        ),
        [ref],
        sourceDefinitionPath
      );
      return (emitted[0] as { counts: Record<string, number> }).counts[ref]!;
    }

    test("counts a file in a folder the inheriting workflow gets from the default", async () => {
      configService.setUserBackend({
        getAll: () => ({ permissions: { trustedExternalRoots: [outside] } }),
        set: async () => ({}),
      });
      assert.ok((await countFor()) > 0);
    });

    test("counts a file in a folder a listed workflow has approved, and not before", async () => {
      // No user folders: with the user trusting `outside`, the default "all"
      // would give it to agents and the approval would prove nothing.
      configService.setUserBackend({
        getAll: () => ({}),
        set: async () => ({}),
      });
      const identity = ExternalRootsTrustStore.canonicalizeWorkflowIdentity(
        workspaceRoot,
        path.join(workspaceRoot, "review.ctrlyoke.yaml")
      );
      viewed = { identity, declaredRoots: [outside] };
      assert.strictEqual(await countFor(), 0, "not approved yet");

      await store.setDecisions(identity, [outside], TRUST_DECISIONS.ALLOW);
      assert.ok((await countFor()) > 0);
    });

    test("does not count a file for a workflow that lists another folder", async () => {
      // The user trusts `outside` for opening; that alone does not grant it.
      configService.setUserBackend({
        getAll: () => ({ permissions: { trustedExternalRoots: [outside] } }),
        set: async () => ({}),
      });
      viewed = { declaredRoots: [other] };
      assert.strictEqual(await countFor(), 0);
    });

    test("does not count a file for a workflow that says null", async () => {
      configService.setUserBackend({
        getAll: () => ({ permissions: { trustedExternalRoots: [outside] } }),
        set: async () => ({}),
      });
      viewed = { declaredRoots: null };
      assert.strictEqual(await countFor(), 0);
    });

    test("a request with its own source path uses the default even when the viewed workflow says null", async () => {
      configService.setUserBackend({
        getAll: () => ({
          permissions: { trustedExternalRoots: [outside] },
          defaults: { trustedExternalRoots: [outside] },
        }),
        set: async () => ({}),
      });
      viewed = { declaredRoots: null };
      const requestedSource = path.join(
        workspaceRoot,
        "prompts",
        "review.prompt.md"
      );

      assert.strictEqual(await countFor(), 0, "viewed workflow says null");
      assert.ok(
        (await countFor(requestedSource)) > 0,
        "own source uses default"
      );
    });
  });

  test("returns a resolved prompt file's frontmatter-free text for token counting", async () => {
    const promptFile = path.join(
      workspaceRoot,
      ".ctrlyoke",
      "prompts",
      "review.prompt.md"
    );
    await fs.mkdir(path.dirname(promptFile), { recursive: true });
    await fs.writeFile(
      promptFile,
      "---\nname: Review\n---\n\nReview @src/app.ts\n",
      "utf8"
    );

    const emitted: unknown[] = [];
    const service = new PromptEditorSupportService(
      () => workspaceRoot,
      () => undefined,
      () => undefined
    );
    await service.handleFileRefValidation(
      createDashboardClientContext("test-client", (message) => {
        emitted.push(message);
      }),
      "./.ctrlyoke/prompts/review.prompt.md",
      7
    );

    const validation = emitted[0] as { exists: boolean; content?: string };
    assert.strictEqual(validation.exists, true);
    assert.strictEqual(validation.content, "Review @src/app.ts");
  });

  test("omits content for a prompt file that does not resolve", async () => {
    const emitted: unknown[] = [];
    const service = new PromptEditorSupportService(
      () => workspaceRoot,
      () => undefined,
      () => undefined
    );
    await service.handleFileRefValidation(
      createDashboardClientContext("test-client", (message) => {
        emitted.push(message);
      }),
      "./.ctrlyoke/prompts/missing.prompt.md",
      8
    );

    const validation = emitted[0] as { exists: boolean; content?: string };
    assert.strictEqual(validation.exists, false);
    assert.strictEqual(validation.content, undefined);
  });

  test("reports empty prompt files with the request sequence and resolved path", async () => {
    const promptFile = path.join(
      workspaceRoot,
      ".ctrlyoke",
      "prompts",
      "empty.prompt.md"
    );
    await fs.mkdir(path.dirname(promptFile), { recursive: true });
    await fs.writeFile(promptFile, " \n\t ", "utf8");

    const emitted: unknown[] = [];
    const service = new PromptEditorSupportService(
      () => workspaceRoot,
      () => undefined,
      () => undefined
    );
    await service.handleFileRefValidation(
      createDashboardClientContext("test-client", (message) => {
        emitted.push(message);
      }),
      "./.ctrlyoke/prompts/empty.prompt.md",
      42,
      { workflowKey: "test", kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT }
    );

    const validation = emitted[0] as {
      type: string;
      seq: number;
      filePath: string;
      exists: boolean;
      isEmpty: boolean;
      resolvedPath: string;
    };
    assert.strictEqual(validation.type, MESSAGE_TYPES.FILE_REF_VALIDATION);
    assert.strictEqual(validation.seq, 42);
    assert.strictEqual(
      validation.filePath,
      "./.ctrlyoke/prompts/empty.prompt.md"
    );
    assert.strictEqual(validation.exists, true);
    assert.strictEqual(validation.isEmpty, true);
    assert.ok(
      pathsEqual(validation.resolvedPath, promptFile),
      `expected ${validation.resolvedPath} to resolve to ${promptFile}`
    );
  });

  test("returns current editor selections in the panel's partial # response", async () => {
    const core = new CompletionCore({
      files: new InMemoryWorkspaceFileQueries(),
      isMultiRoot: () => false,
      symbols: {
        workspaceSymbols: async () => [symbolCompletionGolden],
        documentSymbols: async () => [symbolCompletionGolden],
      },
      editorContext: {
        getSelections: () => [
          {
            viewerPath: "src/Widget.ts",
            startLine: 4,
            endLine: 8,
            text: "class Widget {}",
            isOutput: false,
          },
        ],
        getVisibleOutputChannels: () => [],
      },
    });
    const service = new PromptEditorSupportService(
      () => workspaceRoot,
      () => undefined,
      () => undefined,
      undefined,
      undefined,
      () => [],
      () => [],
      undefined,
      core
    );
    const responses: Array<{
      partial: boolean;
      items: Array<{ insertText: string }>;
    }> = [];
    await service.handleCompletionRequest(
      createDashboardClientContext("test-client", (message) => {
        if (message.type === MESSAGE_TYPES.COMPLETIONS_RESPONSE)
          responses.push(message as (typeof responses)[number]);
      }),
      "#",
      "#",
      1,
      7
    );
    assert.strictEqual(responses[0]?.partial, true);
    assert.strictEqual(
      responses[0]?.items[0]?.insertText,
      "selection:src/Widget.ts:4-8"
    );
    assert.strictEqual(responses[1]?.partial, false);
  });

  test("streams @ snapshots under one sequence and adds a non-insertable indexing row only while building", async () => {
    let state: WorkspaceFileIndexState = WORKSPACE_FILE_INDEX_STATES.BUILDING;
    class RecordingCompletionCore extends CompletionCore {
      constructor() {
        super({
          files: new InMemoryWorkspaceFileQueries(),
          isMultiRoot: () => false,
        });
      }

      override getFileIndexStatus() {
        return {
          state,
          indexed: 23,
        };
      }

      override async getFileCompletions(
        _query: string,
        options: { onPartial?: (items: PlainCompletionItem[]) => void } = {}
      ): Promise<PlainCompletionItem[]> {
        const items: PlainCompletionItem[] = [
          { label: "Widget.ts", kind: 17, insertText: "src/Widget.ts" },
        ];
        options.onPartial?.(items);
        state = WORKSPACE_FILE_INDEX_STATES.READY;
        return items;
      }
    }
    const core = new RecordingCompletionCore();
    const service = new PromptEditorSupportService(
      () => workspaceRoot,
      () => undefined,
      () => undefined,
      undefined,
      undefined,
      () => [],
      () => [],
      undefined,
      core
    );
    const responses: Array<{
      partial: boolean;
      seq: number;
      items: Array<{ label: string; status?: boolean; insertText?: string }>;
    }> = [];
    await service.handleCompletionRequest(
      createDashboardClientContext("test-client", (message) => {
        if (message.type === MESSAGE_TYPES.COMPLETIONS_RESPONSE)
          responses.push(message as (typeof responses)[number]);
      }),
      "@",
      "@Wid",
      4,
      19
    );

    assert.deepStrictEqual(
      responses.map(({ partial, seq }) => ({ partial, seq })),
      [
        { partial: true, seq: 19 },
        { partial: false, seq: 19 },
      ]
    );
    const indexingRow = responses[0].items.at(-1)!;
    assert.strictEqual(
      indexingRow.label,
      "Indexing workspace files… (23 so far)"
    );
    assert.strictEqual(indexingRow.status, true);
    assert.strictEqual("insertText" in indexingRow, false);
    assert.deepStrictEqual(
      responses[1].items.map(({ label }) => label),
      ["Widget.ts"]
    );
  });

  test("reports zero-byte prompt files as empty too", async () => {
    const promptFile = path.join(
      workspaceRoot,
      ".ctrlyoke",
      "prompts",
      "zero.prompt.md"
    );
    await fs.mkdir(path.dirname(promptFile), { recursive: true });
    await fs.writeFile(promptFile, "", "utf8");

    const emitted: unknown[] = [];
    const service = new PromptEditorSupportService(
      () => workspaceRoot,
      () => undefined,
      () => undefined
    );
    await service.handleFileRefValidation(
      createDashboardClientContext("test-client", (message) => {
        emitted.push(message);
      }),
      "./.ctrlyoke/prompts/zero.prompt.md",
      43
    );

    assert.strictEqual((emitted[0] as { exists: boolean }).exists, true);
    assert.strictEqual((emitted[0] as { isEmpty: boolean }).isEmpty, true);
    assert.strictEqual((emitted[0] as { seq: number }).seq, 43);
  });

  test("validates relocated workflow-relative context references", async () => {
    const workflowPath = path.join(
      workspaceRoot,
      "bundles",
      "workflow.ctrlyoke.yaml"
    );
    const assetPath = path.join(
      workspaceRoot,
      "bundles",
      "workflow.assets",
      "shot.png"
    );
    await fs.mkdir(path.dirname(assetPath), { recursive: true });
    await fs.writeFile(assetPath, "asset", "utf8");

    const emitted: unknown[] = [];
    const service = new PromptEditorSupportService(
      () => workspaceRoot,
      () =>
        ({
          getViewSourceDefinitionPath: async () => workflowPath,
        }) as any,
      () => undefined
    );

    await service.handleContextRefsValidation(
      createDashboardClientContext("test-client", (message) => {
        emitted.push(message);
      }),
      [{ id: "asset", type: "file", path: "./workflow.assets/shot.png" }]
    );

    const result = emitted[0] as {
      results: Array<{ exists: boolean; message?: string }>;
    };
    assert.deepStrictEqual(result.results, [{ id: "asset", exists: true }]);
  });

  test("resolves #sym: kinds for the dashboard but not when the caller opts out", async () => {
    await fs.mkdir(path.join(workspaceRoot, "src"), { recursive: true });
    await fs.writeFile(
      path.join(workspaceRoot, "src", "Widget.ts"),
      "\n".repeat(20),
      "utf8"
    );
    let symbolQueries = 0;
    const core = new CompletionCore({
      files: new InMemoryWorkspaceFileQueries(),
      isMultiRoot: () => false,
      symbols: {
        workspaceSymbols: async () => {
          symbolQueries++;
          return [symbolCompletionGolden];
        },
        documentSymbols: async () => {
          symbolQueries++;
          return [symbolCompletionGolden];
        },
      },
    });
    const service = new PromptEditorSupportService(
      () => workspaceRoot,
      () => undefined,
      () => undefined,
      undefined,
      undefined,
      () => [],
      () => [],
      undefined,
      core
    );
    const reference = {
      id: "sym",
      type: ATOMIC_REFERENCE_KINDS.SYMBOL,
      path: "src/Widget.ts",
      symbolName: "Widget",
      lineStart: "4",
      lineEnd: "18",
    };

    assert.deepStrictEqual(
      await service.validateContextReferences(
        [{ ...reference, from: 0, to: 1 }],
        undefined,
        { resolveSymbolKind: false }
      ),
      [{ id: "sym", exists: true }]
    );
    assert.strictEqual(symbolQueries, 0, "no symbol provider was queried");

    const emitted: Array<{ results: Array<{ symbolKind?: number }> }> = [];
    await service.handleContextRefsValidation(
      createDashboardClientContext("test-client", (message) => {
        emitted.push(message as (typeof emitted)[number]);
      }),
      [reference]
    );
    assert.strictEqual(
      emitted[0]?.results[0]?.symbolKind,
      symbolCompletionGoldenResult.completionKind
    );
    assert.ok(symbolQueries > 0);
  });

  test("explains when a relative context reference has no workflow location", async () => {
    const emitted: unknown[] = [];
    const service = new PromptEditorSupportService(
      () => workspaceRoot,
      () => undefined,
      () => undefined
    );

    await service.handleContextRefsValidation(
      createDashboardClientContext("test-client", (message) => {
        emitted.push(message);
      }),
      [{ id: "asset", type: "file", path: "./workflow.assets/shot.png" }]
    );

    const result = emitted[0] as {
      results: Array<{ exists: boolean; message?: string }>;
    };
    assert.strictEqual(result.results[0].exists, false);
    assert.match(
      result.results[0].message ?? "",
      /relative to the workflow file, which has no known location/i
    );
  });

  test("guides old workspace run-history refs to path-independent priorContext", async () => {
    const emitted: unknown[] = [];
    const service = new PromptEditorSupportService(
      () => workspaceRoot,
      () => undefined,
      () => undefined
    );

    await service.handleContextRefsValidation(
      createDashboardClientContext("test-client", (message) => {
        emitted.push(message);
      }),
      [
        {
          id: "old-run",
          type: "file",
          path: "@.ctrlyoke/.runs/workflow/run/manifest.json",
        },
      ]
    );

    const result = emitted[0] as {
      results: Array<{ exists: boolean; message?: string }>;
    };
    assert.strictEqual(result.results[0].exists, false);
    assert.match(result.results[0].message ?? "", /priorContext/);
    assert.match(
      result.results[0].message ?? "",
      /priorContext: \{ workflow, run \}/
    );
  });

  test("emits script completions through the requesting client context", async () => {
    const emitted: unknown[] = [];
    const service = new PromptEditorSupportService(
      () => workspaceRoot,
      () => undefined,
      () => undefined
    );

    await service.handleScriptCompletionRequest(
      createDashboardClientContext("browser:1", (message) => {
        emitted.push(message);
      }),
      "git st",
      6,
      101
    );

    const response = emitted[0] as {
      type: string;
      items: Array<{ insertText: string }>;
      from: number;
      seq: number;
    };
    assert.strictEqual(
      response.type,
      MESSAGE_TYPES.SCRIPT_COMPLETIONS_RESPONSE
    );
    assert.strictEqual(response.from, 0);
    assert.strictEqual(response.seq, 101);
    assert.ok(response.items.some((item) => item.insertText === "git status"));
  });

  test("emits empty script items when the completion source fails", async () => {
    const emitted: unknown[] = [];
    const service = new PromptEditorSupportService(
      () => {
        throw new Error("workspace lookup failed");
      },
      () => undefined,
      () => undefined
    );
    await service.handleScriptCompletionRequest(
      createDashboardClientContext("test-client", (message) => {
        emitted.push(message);
      }),
      "npm ",
      4,
      102
    );

    const response = emitted[0] as {
      type: string;
      items: unknown[];
      from: number;
      seq: number;
    };
    assert.strictEqual(
      response.type,
      MESSAGE_TYPES.SCRIPT_COMPLETIONS_RESPONSE
    );
    assert.deepStrictEqual(response.items, []);
    assert.strictEqual(response.from, 4);
    assert.strictEqual(response.seq, 102);
  });

  test("emits harness flag completions from the selected CLI help output", async () => {
    const emitted: unknown[] = [];
    const originalRunHelpCommand = HarnessAdapterUtils.runHelpCommand;
    let requestedCommand: string | undefined;
    HarnessAdapterUtils.runHelpCommand = async (command) => {
      requestedCommand = command;
      return [
        "Options:",
        "  --reasoning-effort <level>  Select reasoning effort",
        "  --model <model>  Model to use",
      ].join("\n");
    };

    try {
      const service = new PromptEditorSupportService(
        () => workspaceRoot,
        () => undefined,
        () => undefined
      );
      await service.handleHarnessFlagCompletionRequest(
        createDashboardClientContext("browser:1", (message) => {
          emitted.push(message);
        }),
        HARNESS_IDS.COPILOT_CLI,
        "--",
        2,
        201
      );
    } finally {
      HarnessAdapterUtils.runHelpCommand = originalRunHelpCommand;
    }

    const response = emitted[0] as {
      type: string;
      items: Array<{ flag: string }>;
      from: number;
      seq: number;
    };
    assert.strictEqual(
      requestedCommand,
      CopilotHarnessAdapter.CLI_HELP_COMMAND
    );
    assert.strictEqual(
      response.type,
      MESSAGE_TYPES.HARNESS_FLAG_COMPLETIONS_RESPONSE
    );
    assert.deepStrictEqual(
      response.items.map((item) => item.flag),
      ["--reasoning-effort", "--model"]
    );
    assert.strictEqual(response.from, 0);
    assert.strictEqual(response.seq, 201);
  });

  test("emits empty harness flag items when the help command fails", async () => {
    const emitted: unknown[] = [];
    const originalRunHelpCommand = HarnessAdapterUtils.runHelpCommand;
    HarnessAdapterUtils.runHelpCommand = async () => {
      throw new Error("CLI not installed");
    };

    try {
      const service = new PromptEditorSupportService(
        () => workspaceRoot,
        () => undefined,
        () => undefined
      );
      await service.handleHarnessFlagCompletionRequest(
        createDashboardClientContext("test-client", (message) => {
          emitted.push(message);
        }),
        HARNESS_IDS.COPILOT_CLI,
        "--rea",
        5,
        202
      );
    } finally {
      HarnessAdapterUtils.runHelpCommand = originalRunHelpCommand;
    }

    const response = emitted[0] as {
      type: string;
      items: unknown[];
      from: number;
      seq: number;
    };
    assert.strictEqual(
      response.type,
      MESSAGE_TYPES.HARNESS_FLAG_COMPLETIONS_RESPONSE
    );
    assert.deepStrictEqual(response.items, []);
    assert.strictEqual(response.from, 0);
    assert.strictEqual(response.seq, 202);
  });

  test("filters harness flags by the token containing the cursor", async () => {
    const emitted: unknown[] = [];
    const originalRunHelpCommand = HarnessAdapterUtils.runHelpCommand;
    HarnessAdapterUtils.runHelpCommand = async () =>
      [
        "Options:",
        "  --model <model>  Model to use",
        "  --reasoning-effort <level>  Select reasoning effort",
        "  --safe-mode  Safe mode",
      ].join("\n");

    const text = "--model value --rea";
    try {
      const service = new PromptEditorSupportService(
        () => workspaceRoot,
        () => undefined,
        () => undefined
      );
      await service.handleHarnessFlagCompletionRequest(
        createDashboardClientContext("test-client", (message) => {
          emitted.push(message);
        }),
        HARNESS_IDS.COPILOT_CLI,
        text,
        text.length,
        203
      );
    } finally {
      HarnessAdapterUtils.runHelpCommand = originalRunHelpCommand;
    }

    const response = emitted[0] as {
      items: Array<{ flag: string }>;
      from: number;
      seq: number;
    };
    assert.deepStrictEqual(
      response.items.map((item) => item.flag),
      ["--reasoning-effort"]
    );
    assert.strictEqual(response.from, 14);
    assert.strictEqual(response.seq, 203);
  });

  test("emits branch completions through the requesting client context", async () => {
    const emitted: unknown[] = [];
    const service = new PromptEditorSupportService(
      () => workspaceRoot,
      () => undefined,
      () => undefined
    );

    await service.handleBranchListRequest(
      createDashboardClientContext("browser:1", (message) => {
        emitted.push(message);
      }),
      "feat/",
      103
    );

    const response = emitted[0] as {
      type: string;
      items: unknown[];
      seq: number;
    };
    assert.strictEqual(response.type, MESSAGE_TYPES.BRANCH_LIST_RESPONSE);
    assert.deepStrictEqual(response.items, []);
    assert.strictEqual(response.seq, 103);
  });

  suite("parent prior-context preview and token counts", () => {
    const parentKey = "parent-2026-07-22T00-00-00" as WorkflowKey;
    const parentRunRef = "run-2026-07-22T00-00-00-000Z" as RunRef;
    const scopedChild: ChildRunAddress["child"] = [
      { segment: "000000000001", attempt: 1 },
    ];
    const unscopedChild: ChildRunAddress["child"] = [
      { segment: "000000000002", attempt: 1 },
    ];
    const missingChild: ChildRunAddress["child"] = [
      { segment: "000000000009", attempt: 1 },
    ];

    class FakeOutputHistory implements PromptEditorOutputHistoryPort {
      constructor(
        private readonly root: string,
        private readonly resolver: RunOutputResolver
      ) {}
      getRunOutputResolver(): RunOutputResolver {
        return this.resolver;
      }
      getHistoryFilePath(address: RunAddress): string {
        return WorkflowPaths.runAddressManifestPath(this.root, address);
      }
    }

    class FakeOrchestrator implements PromptEditorOrchestratorPort {
      getAgentExternalRootsForClient(): string[] {
        return [];
      }
      viewAddress: WorkflowViewAddress | null = null;
      shownChild?: ChildRunAddress;
      getShownChildRunAddress() {
        return this.shownChild;
      }
      /** A working file the view resolves to beneath its address (a child run's own file). */
      viewFilePathOverride?: string;
      queueWorkingFilePath?: string;
      /** Frames open under an unaddressed workflow (no INLINE address). */
      framesOpen = false;
      projection: ViewDefinition | null = null;
      viewsInlineProjection(_clientId: string): boolean {
        return (
          this.framesOpen ||
          this.viewAddress?.kind === WORKFLOW_VIEW_ADDRESS_KIND.INLINE
        );
      }
      async getViewDefinition(
        _clientId: string
      ): Promise<ViewDefinition | null> {
        return this.projection;
      }
      constructor(
        private readonly root: string,
        private readonly history: PromptEditorOutputHistoryPort
      ) {}
      getViewAddress(_clientId: string): WorkflowViewAddress | null {
        return this.viewAddress;
      }
      getViewFilePath(_clientId: string): string | null {
        if (
          !this.viewAddress ||
          this.viewAddress.kind === WORKFLOW_VIEW_ADDRESS_KIND.INLINE
        ) {
          return null;
        }
        if (this.viewFilePathOverride) return this.viewFilePathOverride;
        const address = requireLineageViewAddress(this.viewAddress);
        return address.kind === WORKFLOW_VIEW_ADDRESS_KIND.DRAFT
          ? WorkflowPaths.draftFilePath(this.root, address.workflowKey)
          : WorkflowPaths.runFilePath(
              this.root,
              address.workflowKey,
              address.runRef
            );
      }
      async getViewSourceDefinitionPath(): Promise<string | null> {
        return null;
      }
      async updateWorkflowTrustedExternalRootsForClient(): Promise<void> {}
      getQueueState(): { workingFilePath?: string } | undefined {
        return { workingFilePath: this.queueWorkingFilePath };
      }
      getOutputHistoryManager(): PromptEditorOutputHistoryPort {
        return this.history;
      }
      getPriorContextProjectionOptions() {
        return { workspaceRoot: this.root };
      }
    }

    test("resolves $parent: preview and token counts for a viewed scoped child run and falls back to the note and zero tokens otherwise", async () => {
      const recorder = new TimelineRecorder();
      const resolver = new RunOutputResolver(recorder);
      const orchestrator = new FakeOrchestrator(
        workspaceRoot,
        new FakeOutputHistory(workspaceRoot, resolver)
      );
      const service = new PromptEditorSupportService(
        () => workspaceRoot,
        () => orchestrator,
        () => undefined
      );

      // Seed parent run with step 1 output.
      const parentDir = WorkflowPaths.runDir(
        workspaceRoot,
        parentKey,
        parentRunRef
      );
      await fs.mkdir(parentDir, { recursive: true });
      await fs.writeFile(
        WorkflowPaths.runFilePath(workspaceRoot, parentKey, parentRunRef),
        JSON.stringify({ steps: [{ prompt: "plan change" }] }),
        "utf8"
      );
      const parentManifest = await recorder.initializeRunAt(
        parentDir,
        parentKey,
        1,
        1,
        EXECUTION_STATES.RUNNING,
        1,
        { workflowName: "Parent", steps: [{ prompt: "plan change" }] }
      );
      await recorder.appendEvents(parentManifest, [
        {
          eventType: TIMELINE_EVENT_TYPES.ATTEMPT_STARTED,
          timestampMs: 10,
          target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
          runIndex: 0,
          attemptIndex: 0,
          definitionRevision: 1,
          payload: {
            kind: "ai",
            startReason: "initial",
            prompt: "plan change",
          },
        },
        {
          eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED,
          timestampMs: 11,
          target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
          runIndex: 0,
          attemptIndex: 0,
          definitionRevision: 1,
          responseKind: "ai",
          payload: {
            cliOutput: {
              structured: {
                events: [
                  {
                    type: "text",
                    data: { text: "parent architectural plan" },
                  },
                ],
                metadata: {},
              },
              elapsed: 1,
              isStreaming: false,
            },
          },
        },
      ]);
      const cutoff =
        (await resolver.getManifest(parentManifest)).nextSequence - 1;

      // Seed a draft, a scoped child run and an unscoped child run.
      const childDraftFile = WorkflowPaths.draftFilePath(
        workspaceRoot,
        parentKey
      );
      await fs.mkdir(path.dirname(childDraftFile), { recursive: true });
      await fs.writeFile(
        childDraftFile,
        JSON.stringify({ steps: [{ prompt: "implement $parent:previous" }] }),
        "utf8"
      );

      for (const [child, launchContext] of [
        [
          scopedChild,
          {
            ancestorPaths: [],
            parentScope: {
              queueBoundary: 1,
              finalStepPassesVisible: 0,
              timelineCutoff: cutoff,
              definitionRevision: 1,
            },
          },
        ],
        [unscopedChild, undefined],
      ] as const) {
        await writeReadableChildRunFixture({
          stateRoot: workspaceRoot,
          workflowKey: parentKey,
          runRef: parentRunRef,
          child,
          launchContext,
        });
      }

      const tokenRef = encodePriorContextTokenRef(
        formatMergedPriorContextBody([
          { context: { parent: "previous" }, detail: "full" },
        ]),
        0
      );
      const countFor = async (
        clientId: string = PANEL_CLIENT_ID
      ): Promise<number> => {
        const emitted: Array<{ counts: Record<string, number> }> = [];
        await service.handleAttachmentTokenCountRequest(
          createDashboardClientContext(clientId, (msg) =>
            emitted.push(msg as { counts: Record<string, number> })
          ),
          [tokenRef]
        );
        return emitted[0].counts[tokenRef];
      };
      const previewFor = (clientId: string = PANEL_CLIENT_ID) =>
        service.buildPriorContextContent(
          createDashboardClientContext(clientId, () => {}),
          "parent:previous",
          0
        );
      const expectedNote = `<!-- $parent:previous: ${PARENT_OUTPUT_PREVIEW_NOTE} -->`;

      // Point queueWorkingFilePath at the root run to prove the viewed address wins.
      orchestrator.queueWorkingFilePath = WorkflowPaths.runFilePath(
        workspaceRoot,
        parentKey,
        parentRunRef
      );

      // 1. Scoped child run resolves against the parent run's launch scope.
      orchestrator.viewAddress = {
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        workflowKey: parentKey,
        runRef: parentRunRef,
      };
      orchestrator.viewFilePathOverride = WorkflowPaths.childRunStatePath(
        workspaceRoot,
        WorkflowPaths.childAddressOf(
          { workflowKey: parentKey, runRef: parentRunRef },
          scopedChild
        )
      );
      const resolvedXml = await previewFor();
      assert.match(resolvedXml, /<step index="1" parent="true">/);
      assert.match(resolvedXml, /parent architectural plan/);
      assert.strictEqual(await countFor(), encode(resolvedXml).length);
      assert.ok((await countFor()) > 0);

      // 2. Draft view keeps the note and counts zero.
      orchestrator.viewFilePathOverride = undefined;
      orchestrator.viewAddress = {
        kind: WORKFLOW_VIEW_ADDRESS_KIND.DRAFT,
        workflowKey: parentKey,
      };
      assert.strictEqual(await previewFor(), expectedNote);
      assert.strictEqual(await countFor(), 0);

      // 3. Root run keeps the note and counts zero.
      orchestrator.viewAddress = {
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        workflowKey: parentKey,
        runRef: parentRunRef,
      };
      assert.strictEqual(await previewFor(), expectedNote);
      assert.strictEqual(await countFor(), 0);

      // 4. Unscoped child run keeps the note and counts zero.
      orchestrator.viewAddress = {
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        workflowKey: parentKey,
        runRef: parentRunRef,
      };
      orchestrator.viewFilePathOverride = WorkflowPaths.childRunStatePath(
        workspaceRoot,
        WorkflowPaths.childAddressOf(
          { workflowKey: parentKey, runRef: parentRunRef },
          unscopedChild
        )
      );
      assert.strictEqual(await previewFor(), expectedNote);
      assert.strictEqual(await countFor(), 0);

      // 5. Resolver error (a child that is not on disk) keeps the note and counts zero.
      orchestrator.viewAddress = {
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        workflowKey: parentKey,
        runRef: parentRunRef,
      };
      orchestrator.viewFilePathOverride = WorkflowPaths.childRunStatePath(
        workspaceRoot,
        WorkflowPaths.childAddressOf(
          { workflowKey: parentKey, runRef: parentRunRef },
          missingChild
        )
      );
      assert.strictEqual(await previewFor(), expectedNote);
      assert.strictEqual(await countFor(), 0);

      orchestrator.viewFilePathOverride = undefined;
      // 6. Unbound browser client never borrows the panel's scoped child queue.
      orchestrator.viewAddress = null;
      orchestrator.queueWorkingFilePath = WorkflowPaths.childRunStatePath(
        workspaceRoot,
        WorkflowPaths.childAddressOf(
          { workflowKey: parentKey, runRef: parentRunRef },
          scopedChild
        )
      );
      assert.strictEqual(await previewFor("browser:1"), expectedNote);
      assert.strictEqual(await countFor("browser:1"), 0);

      // 7. A projection never borrows its bound parent: the queue file below
      // is a scoped child run that would resolve, and the view's base is one.
      orchestrator.queueWorkingFilePath = WorkflowPaths.childRunStatePath(
        workspaceRoot,
        WorkflowPaths.childAddressOf(
          { workflowKey: parentKey, runRef: parentRunRef },
          scopedChild
        )
      );
      const base = {
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        workflowKey: parentKey,
        runRef: parentRunRef,
      } as const;
      orchestrator.viewAddress = {
        workflowKey: parentKey,
        kind: WORKFLOW_VIEW_ADDRESS_KIND.INLINE,
        base,
        inlinePath: ["s1"],
      };
      orchestrator.projection = {
        definition: { steps: [{ prompt: "local" }] },
        address: orchestrator.viewAddress,
        definitionRevision: 1,
      };
      assert.strictEqual(await previewFor(), expectedNote);
      assert.strictEqual(await countFor(), 0);
      const localRef = (clientId: string = PANEL_CLIENT_ID) =>
        service.buildPriorContextContent(
          createDashboardClientContext(clientId, () => {}),
          "previous",
          0
        );
      assert.match(await localRef(), /no executed run output is available/);

      const childManifest = WorkflowPaths.runAddressManifestPath(
        workspaceRoot,
        {
          workflowKey: parentKey,
          runRef: parentRunRef,
          child: scopedChild,
        }
      );
      await recorder.appendEvents(childManifest, [
        {
          eventType: TIMELINE_EVENT_TYPES.ATTEMPT_STARTED,
          timestampMs: 210,
          target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
          runIndex: 0,
          attemptIndex: 0,
          definitionRevision: 1,
          payload: { kind: "ai", startReason: "initial", prompt: "child step" },
        },
        {
          eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED,
          timestampMs: 211,
          target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
          runIndex: 0,
          attemptIndex: 0,
          definitionRevision: 1,
          responseKind: "ai",
          payload: {
            cliOutput: {
              structured: {
                events: [
                  { type: "text", data: { text: "child execution result" } },
                ],
                metadata: {},
              },
              elapsed: 1,
              isStreaming: false,
            },
          },
        },
      ]);
      // A run-mode frame resolves the shown child's own launch scope.
      orchestrator.shownChild = {
        workflowKey: parentKey,
        runRef: parentRunRef,
        child: scopedChild,
      };
      assert.match(await previewFor(), /parent architectural plan/);
      const childPreview = await service.buildPriorContextContent(
        createDashboardClientContext(PANEL_CLIENT_ID, () => {}),
        "previous",
        1
      );
      assert.match(childPreview, /child execution result/);
      orchestrator.shownChild = undefined;

      // 8. Frames under an unaddressed workflow never fall back to the queue.
      orchestrator.viewAddress = null;
      orchestrator.framesOpen = true;
      assert.strictEqual(await previewFor(), expectedNote);
      assert.match(await localRef(), /no executed run output is available/);
      orchestrator.projection = null;
      assert.match(await localRef(), /Could not read workflow state/);
      assert.strictEqual(await countFor(), 0);
    });

    test("previews a shown joined child's own prior context from the join, with no derived copy", async () => {
      const key = "joined-prior-2026-07-22T00-00-00" as WorkflowKey;
      const wrapper = inlineWrapperStep(
        "p2",
        [{ stepId: "c1", prompt: "joined step" }],
        { startedAt: 1, completedAt: 2, childRun: { attempt: 1 } }
      );
      await writeRootRunFixture({
        stateRoot: workspaceRoot,
        workflowKey: key,
        runRef: parentRunRef,
        steps: [wrapper],
      });
      const child: ChildRunAddress["child"] = [
        { segment: childSegmentOfInlineSegment("p2"), attempt: 1 },
      ];
      const written = await writeJoinedChildRunFixture({
        stateRoot: workspaceRoot,
        workflowKey: key,
        runRef: parentRunRef,
        child,
        wrapper,
      });
      await assertNoDerivedCopy(written.dir);
      const recorder = new TimelineRecorder();
      await recorder.appendEvents(written.manifestPath, [
        {
          eventType: TIMELINE_EVENT_TYPES.ATTEMPT_STARTED,
          timestampMs: 210,
          target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
          runIndex: 0,
          attemptIndex: 0,
          definitionRevision: 1,
          payload: {
            kind: "ai",
            startReason: "initial",
            prompt: "joined step",
          },
        },
        {
          eventType: TIMELINE_EVENT_TYPES.CLI_OUTPUT_RECORDED,
          timestampMs: 211,
          target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
          runIndex: 0,
          attemptIndex: 0,
          definitionRevision: 1,
          responseKind: "ai",
          payload: {
            cliOutput: {
              structured: {
                events: [
                  { type: "text", data: { text: "joined execution result" } },
                ],
                metadata: {},
              },
              elapsed: 1,
              isStreaming: false,
            },
          },
        },
      ]);
      const orchestrator = new FakeOrchestrator(
        workspaceRoot,
        new FakeOutputHistory(workspaceRoot, new RunOutputResolver(recorder))
      );
      class RecordingPromptEditorSupportService extends PromptEditorSupportService {
        readPath: string | undefined;

        protected override readShownChildRunFile(
          root: string,
          address: ChildRunAddress
        ) {
          this.readPath = WorkflowPaths.agentWorkingFilePath(
            runAddressFilePath(root, address)
          );
          return super.readShownChildRunFile(root, address);
        }
      }
      const service = new RecordingPromptEditorSupportService(
        () => workspaceRoot,
        () => orchestrator,
        () => undefined
      );
      orchestrator.framesOpen = true;
      orchestrator.viewAddress = {
        kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
        workflowKey: key,
        runRef: parentRunRef,
      };
      orchestrator.shownChild = {
        workflowKey: key,
        runRef: parentRunRef,
        child,
      };
      const preview = await service.buildPriorContextContent(
        createDashboardClientContext(PANEL_CLIENT_ID, () => {}),
        "previous",
        1
      );
      assert.match(preview, /joined execution result/);
      assert.strictEqual(service.readPath, written.statePath);
    });
  });
});

suite("PromptEditorSupportService dropped files", () => {
  let root: string;
  let outside: string;

  setup(() => {
    root = makeTempDir("ctrlyoke-drop-root-");
    outside = makeTempDir("ctrlyoke-drop-outside-");
  });

  teardown(() => {
    removeTempDir(root);
    removeTempDir(outside);
  });

  class SmallLimitTempFileManager extends TempFileManager {
    protected override getMaxDroppedFileCopyBytes(): number {
      return 8;
    }
  }

  class SmallLimitService extends PromptEditorSupportService {
    protected override getMaxUploadBytes(): number {
      return 8;
    }
    protected override createTempFileManager(): TempFileManager {
      return new SmallLimitTempFileManager(root);
    }
  }

  interface Reply {
    type: string;
    seq?: number;
    relativePath?: string;
    isDirectory?: boolean;
    error?: string;
  }

  interface Options {
    namedRoots?: Array<{ name: string; fsPath: string }>;
    agentRoots?: string[];
    smallLimits?: boolean;
  }

  function makeService(options: Options): PromptEditorSupportService {
    const Service = options.smallLimits
      ? SmallLimitService
      : PromptEditorSupportService;
    const orchestrator = {
      getAgentExternalRootsForClient: () => options.agentRoots ?? [],
    } as unknown as PromptEditorOrchestratorPort;
    return new Service(
      () => root,
      () => orchestrator,
      () => undefined,
      undefined,
      undefined,
      () => options.namedRoots ?? []
    );
  }

  async function request(
    run: (
      ctx: ReturnType<typeof createDashboardClientContext>
    ) => Promise<void>,
    clientId: string
  ): Promise<Reply> {
    const replies: Reply[] = [];
    await run(
      createDashboardClientContext(clientId, (message) =>
        replies.push(message as Reply)
      )
    );
    assert.strictEqual(replies.length, 1);
    return replies[0]!;
  }

  function resolveUri(
    uri: string,
    clientId: string = PANEL_CLIENT_ID,
    options: Options = {}
  ): Promise<Reply> {
    return request(
      (ctx) =>
        makeService(options).handleResolveDroppedUri(ctx, { seq: 7, uri }),
      clientId
    );
  }

  function resolvePath(
    filePath: string,
    clientId?: string,
    options?: Options
  ): Promise<Reply> {
    return resolveUri(pathToFileURL(filePath).href, clientId, options);
  }

  function save(
    name: string,
    contents: string,
    options: Options = {}
  ): Promise<Reply> {
    return request(
      (ctx) =>
        makeService(options).handleSaveDroppedFile(ctx, {
          seq: 3,
          name,
          dataBase64: Buffer.from(contents).toString("base64"),
        }),
      "browser:a"
    );
  }

  async function write(filePath: string, contents = "data"): Promise<string> {
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, contents);
    return filePath;
  }

  async function attachmentCount(): Promise<number> {
    const dir = path.join(root, ".ctrlyoke", "attachments");
    return fs.readdir(dir).then(
      (entries) => entries.length,
      () => 0
    );
  }

  const BROWSER = "browser:a";

  test("converts file and vscode-remote URIs to local paths", () => {
    const file = path.join(os.tmpdir(), "my notes #1 é.txt");
    const url = pathToFileURL(file);
    assert.ok(url.href.includes("%20") && url.href.includes("%23"));
    assert.strictEqual(droppedUriToPath(url.href), file);
    assert.strictEqual(
      droppedUriToPath(`vscode-remote://ssh-remote%2Bbox${url.pathname}`),
      file
    );
  });

  test("converts the Windows drive form VS Code sends", function () {
    if (process.platform !== "win32") this.skip();
    assert.strictEqual(droppedUriToPath("file:///c%3A/dev/x"), "c:\\dev\\x");
  });

  test("refuses other schemes and malformed addresses", () => {
    for (const uri of [
      "https://example.com/a.txt",
      "untitled:Untitled-1",
      "not a uri",
      "",
      "file:///a%2Fb",
      "file:///a%00b",
      "file:///a#b",
    ]) {
      assert.throws(() => droppedUriToPath(uri), /^Error: Cannot attach/, uri);
    }
  });

  test("resolves files and directories inside the workspace", async () => {
    const file = await write(path.join(root, "src", "a b.ts"));
    assert.deepStrictEqual(await resolvePath(file, BROWSER), {
      type: MESSAGE_TYPES.DROPPED_URI_RESOLVED,
      seq: 7,
      relativePath: "src/a b.ts",
      isDirectory: false,
    });
    const directory = await resolvePath(path.join(root, "src"));
    assert.strictEqual(directory.relativePath, "src");
    assert.strictEqual(directory.isDirectory, true);
    assert.strictEqual(await attachmentCount(), 0);
  });

  test("prefixes multi-root paths, including a root folder itself", async () => {
    const namedRoots = [
      { name: "root1", fsPath: root },
      { name: "root2", fsPath: outside },
    ];
    const file = await write(path.join(outside, "lib", "b.ts"));
    const reply = await resolvePath(file, BROWSER, { namedRoots });
    assert.strictEqual(reply.relativePath, "root2/lib/b.ts");
    const rootReply = await resolvePath(outside, BROWSER, { namedRoots });
    assert.strictEqual(rootReply.relativePath, "root2");
    assert.strictEqual(rootReply.isDirectory, true);
  });

  test("refuses the single-root workspace folder", async () => {
    const reply = await resolvePath(root);
    assert.match(reply.error!, /not the workspace folder itself/);
    assert.strictEqual(reply.relativePath, undefined);
  });

  test("reports a missing path without a raw error code", async () => {
    for (const missing of [
      path.join(root, "gone.txt"),
      path.join(outside, "gone.txt"),
    ]) {
      const reply = await resolvePath(missing);
      assert.strictEqual(
        reply.error,
        'Cannot attach "gone.txt": it does not exist.'
      );
    }
  });

  test("lets only the panel copy an outside file, once per content", async () => {
    const file = await write(path.join(outside, "design.pdf"), "pdf");
    const refused = await resolvePath(file, BROWSER);
    const missing = await resolvePath(
      path.join(outside, "nope", "design.pdf"),
      BROWSER
    );
    assert.ok(refused.error);
    assert.strictEqual(refused.error, missing.error);
    assert.strictEqual(await attachmentCount(), 0);

    const first = await resolvePath(file);
    const second = await resolvePath(file);
    assert.match(
      first.relativePath!,
      /^\.ctrlyoke\/attachments\/[0-9a-f]{12}\/design\.pdf$/
    );
    assert.strictEqual(first.isDirectory, false);
    assert.strictEqual(second.relativePath, first.relativePath);
    assert.strictEqual(await attachmentCount(), 1);
  });

  test("refuses an outside folder", async () => {
    const reply = await resolvePath(outside);
    assert.match(reply.error!, /folders outside the workspace/);
    assert.ok(reply.error!.includes(path.basename(outside)));
  });

  test("limits the size of an outside copy", async () => {
    const file = await write(path.join(outside, "big.bin"), "123456789");
    const reply = await resolvePath(file, PANEL_CLIENT_ID, {
      smallLimits: true,
    });
    assert.strictEqual(
      reply.error,
      'Cannot copy "big.bin": the file is larger than the 8 B limit.'
    );
    assert.strictEqual(await attachmentCount(), 0);
  });

  test("treats a link that leaves the workspace like an @ reference", async function () {
    const target = await write(path.join(outside, "secret.txt"));
    const link = path.join(root, "linked");
    await symlinkOrSkip(this, outside, link, "dir");
    const linkedFile = path.join(link, "secret.txt");

    const refused = await resolvePath(linkedFile, BROWSER);
    const missing = await resolvePath(path.join(link, "none.txt"), BROWSER);
    assert.ok(refused.error);
    assert.strictEqual(
      missing.error,
      refused.error!.replace("secret.txt", "none.txt")
    );
    assert.strictEqual(await attachmentCount(), 0);

    const copied = await resolvePath(linkedFile);
    assert.match(copied.relativePath!, /^\.ctrlyoke\/attachments\//);
    assert.match((await resolvePath(link)).error!, /folders outside/);

    // A folder agents may read is referenced in place, by any client.
    const approved = await resolvePath(linkedFile, BROWSER, {
      agentRoots: [path.dirname(target)],
    });
    assert.strictEqual(approved.relativePath, "linked/secret.txt");
  });

  test("saves a dropped file under a safe name, once per content", async () => {
    const first = await save("../../x.txt", "hello");
    assert.strictEqual(first.type, MESSAGE_TYPES.DROPPED_FILE_SAVED);
    assert.strictEqual(first.seq, 3);
    assert.match(
      first.relativePath!,
      /^\.ctrlyoke\/attachments\/[0-9a-f]{12}\/x\.txt$/
    );
    assert.strictEqual(
      await fs.readFile(path.join(root, first.relativePath!), "utf8"),
      "hello"
    );
    const second = await save("x.txt", "hello");
    assert.strictEqual(second.relativePath, first.relativePath);
    assert.strictEqual(await attachmentCount(), 1);
  });

  test("refuses empty, oversize, and unnamed uploads", async () => {
    assert.strictEqual(
      (await save("empty.txt", "")).error,
      'Cannot attach "empty.txt": the file is empty.'
    );
    assert.strictEqual(
      (await save("big.txt", "123456789", { smallLimits: true })).error,
      'Cannot attach "big.txt": the file is larger than the 8 B limit.'
    );
    assert.strictEqual(
      (await save("", "hello")).error,
      "Missing dropped file name"
    );
    assert.strictEqual(await attachmentCount(), 0);
  });
});
