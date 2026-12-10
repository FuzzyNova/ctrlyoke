import * as assert from "assert";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { suite, test, setup, teardown } from "mocha";
import {
  AddressedPriorContextResolver,
  createPriorContextResolver,
} from "../../core/orchestration/AddressedPriorContextResolver";
import { RunOutputResolver } from "../../core/orchestration/RunOutputResolver";
import { WorkflowLineageRepository } from "../../core/orchestration/WorkflowLineageRepository";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import type {
  PriorContextRunSource,
  RunRef,
  WorkflowKey,
} from "../../types/CtrlYokeTypes";
import {
  TIMELINE_SCHEMA_VERSION,
  TIMELINE_STORAGE_KIND,
} from "../../types/WorkflowTimelineTypes";
import {
  PARENT_OUTPUT_PARENTLESS_MESSAGE,
  PARENT_OUTPUT_UNAVAILABLE_MESSAGE,
  PRIOR_CONTEXT_TEST_LINEAGE_MESSAGE,
} from "../../types/DashboardConstants";
import type { RunReadCutoff } from "../../core/orchestration/RunOutputResolver";
import type { PriorContextRequest } from "../../utils/PriorContextMerge";
import type { ChildRunLaunchContext } from "../../types/SubWorkflowTypes";
import { writeTrustedRunFile } from "../helpers/trustedRunFile";
import { childRunFilePath } from "../helpers/childRunTree";

suite("AddressedPriorContextResolver", () => {
  let workspaceRoot: string;
  const workflowKey = "source-2026-07-20T00-00-00" as WorkflowKey;
  const olderRunRef = "run-2026-07-20T00-00-00-000Z" as RunRef;
  const newerRunRef = "run-2026-07-21T00-00-00-000Z" as RunRef;
  /** Each run's manifest fields; the newer run is still executing. */
  const manifests = new Map<string, { runId: number; completedAt?: number }>([
    [olderRunRef, { runId: 1, completedAt: 1 }],
    [newerRunRef, { runId: 2 }],
  ]);

  async function writeDescriptor(
    key: WorkflowKey,
    workflowName: string
  ): Promise<void> {
    await fs.mkdir(WorkflowPaths.lineageDir(workspaceRoot, key), {
      recursive: true,
    });
    await fs.writeFile(
      WorkflowPaths.descriptorPath(workspaceRoot, key),
      JSON.stringify({
        schemaVersion: 1,
        workflowKey: key,
        workflowName,
        isFavorite: false,
        createdAt: 1,
        lastModifiedAt: 1,
        nextRunId: 3,
        revision: 1,
      })
    );
  }

  /** Records which source run was imported, by its manifest path. */
  function createOutputResolver(imported: string[] = []): RunOutputResolver {
    return {
      getManifest: async (manifestPath: string) => {
        const runRef = path.basename(path.dirname(manifestPath));
        const manifest = manifests.get(runRef);
        if (!manifest) throw new Error("missing");
        return manifest;
      },
      resolveAllPriorContextItems: async (manifestPath: string) => {
        imported.push(path.basename(path.dirname(manifestPath)));
        return [
          {
            index: 0,
            stepKind: "prompt",
            prompt: "source",
            text: "source output",
            detail: "full",
          },
        ];
      },
    } as unknown as RunOutputResolver;
  }

  async function importedRun(
    source: PriorContextRunSource
  ): Promise<string | undefined> {
    const imported: string[] = [];
    await new AddressedPriorContextResolver(
      workspaceRoot,
      createOutputResolver(imported)
    ).resolve([source], async () => []);
    return imported[0];
  }

  const originalStateHome = process.env.CTRLYOKE_HOME;

  setup(async () => {
    workspaceRoot = await fs.mkdtemp(path.join(os.tmpdir(), "cy-context-"));
    // Anchors live under the user state home; keep them out of the real one.
    process.env.CTRLYOKE_HOME = path.join(workspaceRoot, "state-home");
    for (const runRef of [olderRunRef, newerRunRef]) {
      await fs.mkdir(WorkflowPaths.runDir(workspaceRoot, workflowKey, runRef), {
        recursive: true,
      });
    }
    await writeDescriptor(workflowKey, "Bug Sweep");
  });

  teardown(async () => {
    if (originalStateHome === undefined) {
      delete process.env.CTRLYOKE_HOME;
    } else {
      process.env.CTRLYOKE_HOME = originalStateHome;
    }
    await fs.rm(workspaceRoot, { recursive: true, force: true });
  });

  test("a { parent } request fails as unavailable instead of resolving to nothing", async () => {
    const imported: string[] = [];
    let sameRunCalls = 0;
    const requests: PriorContextRequest[] = [
      { parent: "previous" },
      { context: { parent: [1] }, detail: "summary" },
    ];
    for (const request of requests) {
      await assert.rejects(
        new AddressedPriorContextResolver(
          workspaceRoot,
          createOutputResolver(imported)
        ).resolve(["previous", request], async () => {
          sameRunCalls++;
          return [];
        }),
        new Error(PARENT_OUTPUT_UNAVAILABLE_MESSAGE)
      );
    }
    assert.strictEqual(sameRunCalls, 0);
    assert.deepStrictEqual(imported, []);
  });

  test("same-run final-step prior context excludes a settled attempt in its current pass", async () => {
    const cutoffs: Array<RunReadCutoff | undefined> = [];
    const outputResolver = {
      resolvePriorContextItems: async (
        _manifest: string,
        _contexts: unknown,
        _prompts: unknown,
        _boundary: number,
        _options: unknown,
        _visited: unknown,
        cutoff?: RunReadCutoff
      ) => {
        cutoffs.push(cutoff);
        return cutoff?.finalStepPassesVisible === 1
          ? [
              {
                index: 0,
                stepKind: "prompt",
                prompt: "final",
                text: "pass 0 output",
                detail: "full",
              },
            ]
          : [];
      },
    } as unknown as RunOutputResolver;
    const resolve = createPriorContextResolver({
      workspaceRoot,
      historyFilePath: "run/events.jsonl",
      outputResolver,
    });
    const prompts = [{ prompt: "final" }];

    const passOne = await resolve(["finalStepPrevious"], prompts, 0, 1);
    const passZero = await resolve(["finalStepPrevious"], prompts, 0, 0);

    assert.deepStrictEqual(
      passOne.map((item) => item.text),
      ["pass 0 output"]
    );
    assert.deepStrictEqual(passZero, []);
    assert.deepStrictEqual(cutoffs, [
      { finalStepPassesVisible: 1 },
      { finalStepPassesVisible: 0 },
    ]);
  });

  test("an exact test lineage key cannot be imported as prior context", async () => {
    const descriptorPath = WorkflowPaths.descriptorPath(
      workspaceRoot,
      workflowKey
    );
    const descriptor = JSON.parse(await fs.readFile(descriptorPath, "utf8"));
    descriptor.testRunOf = { workflowKey: "parent", inlinePath: "step" };
    await fs.writeFile(descriptorPath, JSON.stringify(descriptor));
    await assert.rejects(
      importedRun({ workflow: workflowKey, run: olderRunRef }),
      new Error(PRIOR_CONTEXT_TEST_LINEAGE_MESSAGE)
    );
  });

  suite("parent scope", () => {
    const parentRunRef = "run-2026-07-22T00-00-00-000Z" as RunRef;
    const rootRunRef = "run-2026-07-22T00-05-00-000Z" as RunRef;
    const childPath = [{ segment: "000000000001", attempt: 1 }];
    const childManifest = () =>
      WorkflowPaths.childManifestPath(
        workspaceRoot,
        workflowKey,
        parentRunRef,
        childPath
      );
    const rootManifest = () =>
      WorkflowPaths.manifestPath(workspaceRoot, workflowKey, rootRunRef);
    /** The run whose manifest `ownManifest` stands for: the relocated child by default. */
    let own: "child" | "root";
    const parentScope = {
      queueBoundary: 2,
      finalStepPassesVisible: 1,
      timelineCutoff: 10,
      definitionRevision: 3,
    };
    let ownManifest: Record<string, unknown>;
    let parentManifest: Record<string, unknown> | undefined;
    let calls: Array<{
      manifest: string;
      contexts: unknown;
      boundary: number;
      cutoff?: RunReadCutoff;
    }>;

    const resolver = () =>
      ({
        getManifest: async (manifestPath: string) => {
          const runRef = path.basename(path.dirname(manifestPath));
          if (
            manifestPath ===
            (own === "child" ? childManifest() : rootManifest())
          )
            return ownManifest;
          if (runRef === parentRunRef && parentManifest) return parentManifest;
          throw new Error("missing");
        },
        resolvePriorContextItems: async (
          manifest: string,
          contexts: unknown,
          _prompts: unknown,
          boundary: number,
          _options: unknown,
          _visited: unknown,
          cutoff?: RunReadCutoff
        ) => {
          calls.push({ manifest, contexts, boundary, cutoff });
          return [
            {
              index: 0,
              stepKind: "prompt",
              text: "parent output",
              detail: "full",
            },
          ];
        },
      }) as unknown as RunOutputResolver;

    /** Records the child's anchor for the context its manifest holds now. */
    const anchorChild = (launchContext?: ChildRunLaunchContext) =>
      writeTrustedRunFile(
        own === "child"
          ? childRunFilePath(
              workspaceRoot,
              workflowKey,
              parentRunRef,
              childPath
            )
          : WorkflowPaths.runFilePath(workspaceRoot, workflowKey, rootRunRef),
        { steps: [] },
        launchContext ? { launchContext } : {}
      );

    const resolveParent = async (
      requests: PriorContextRequest[],
      options: { ownManifestPath?: string } = {
        ownManifestPath: own === "child" ? childManifest() : rootManifest(),
      }
    ) => {
      await anchorChild(
        ownManifest.launchContext as ChildRunLaunchContext | undefined
      );
      return new AddressedPriorContextResolver(
        workspaceRoot,
        resolver(),
        { workspaceRoot },
        undefined,
        options.ownManifestPath
      ).resolve(requests, async () => []);
    };

    setup(async () => {
      calls = [];
      own = "child";
      for (const runRef of [parentRunRef, rootRunRef]) {
        await fs.mkdir(
          WorkflowPaths.runDir(workspaceRoot, workflowKey, runRef),
          { recursive: true }
        );
      }
      parentManifest = { runId: 3, nextSequence: 40 };
      ownManifest = {
        runId: 4,
        launchContext: { ancestorPaths: [], parentScope },
      };
    });

    test("reads the immediate parent through the recorded scope, tagged as parent output", async () => {
      const items = await resolveParent([
        { parent: "previous" },
        { context: { parent: [1, 2] }, detail: "summary" },
      ]);
      assert.strictEqual(calls.length, 1);
      assert.strictEqual(
        path.basename(path.dirname(calls[0].manifest)),
        parentRunRef
      );
      assert.deepStrictEqual(calls[0].contexts, [
        { context: "previous", detail: "full" },
        { context: [1, 2], detail: "summary" },
      ]);
      assert.strictEqual(calls[0].boundary, 2);
      assert.deepStrictEqual(calls[0].cutoff, {
        maxSequence: 10,
        maxDefinitionRevision: 3,
        finalStepPassesVisible: 1,
      });
      assert.deepStrictEqual(
        items.map((item) => [item.fromParent, item.importedRun]),
        [[true, true]]
      );
    });

    test("reads the parent of a joined child that has no workflow file beside its manifest", async () => {
      // The anchor (not the file) vouches for the scope; remove the file.
      await anchorChild(
        ownManifest.launchContext as ChildRunLaunchContext | undefined
      );
      await fs.rm(
        childRunFilePath(workspaceRoot, workflowKey, parentRunRef, childPath)
      );
      const items = await new AddressedPriorContextResolver(
        workspaceRoot,
        resolver(),
        { workspaceRoot },
        undefined,
        childManifest()
      ).resolve([{ parent: "previous" }], async () => []);
      assert.strictEqual(calls.length, 1);
      assert.strictEqual(items[0].fromParent, true);
    });

    test("a running parent is readable: only an imported run must be terminal", async () => {
      // The parent manifest above has no completedAt.
      await resolveParent([{ parent: "all" }]);
      assert.strictEqual(calls.length, 1);
    });

    test("a run with no parent fails with the parentless message", async () => {
      own = "root";
      delete ownManifest.launchContext;
      await assert.rejects(
        resolveParent([{ parent: "previous" }]),
        new Error(PARENT_OUTPUT_PARENTLESS_MESSAGE)
      );
      assert.deepStrictEqual(calls, []);
    });

    test("a referenceParent is read only by a run whose lineage is a test lineage", async () => {
      own = "root";
      ownManifest.launchContext = {
        ancestorPaths: [],
        referenceParent: {
          workflowKey,
          runRef: parentRunRef,
          scope: parentScope,
        },
      };
      // An ordinary lineage with a claimed reference is still parentless.
      await assert.rejects(
        resolveParent([{ parent: "previous" }]),
        new Error(PARENT_OUTPUT_PARENTLESS_MESSAGE)
      );
      assert.strictEqual(calls.length, 0);

      const descriptorPath = WorkflowPaths.descriptorPath(
        workspaceRoot,
        workflowKey
      );
      const descriptor = JSON.parse(await fs.readFile(descriptorPath, "utf8"));
      descriptor.testRunOf = { workflowKey: "root", inlinePath: "step" };
      await fs.writeFile(descriptorPath, JSON.stringify(descriptor));

      const items = await resolveParent([{ parent: [1, 2] }]);
      assert.strictEqual(calls.length, 1);
      assert.strictEqual(
        path.basename(path.dirname(calls[0].manifest)),
        parentRunRef
      );
      assert.strictEqual(calls[0].boundary, 2);
      assert.deepStrictEqual(calls[0].cutoff, {
        maxSequence: 10,
        maxDefinitionRevision: 3,
        finalStepPassesVisible: 1,
      });
      assert.deepStrictEqual(
        items.map((item) => [item.fromParent, item.importedRun]),
        [[true, true]]
      );

      // The same cutoff checks apply: a shorter parent timeline is no scope.
      parentManifest = { runId: 3, nextSequence: 5 };
      await assert.rejects(
        resolveParent([{ parent: "all" }]),
        new Error(PARENT_OUTPUT_UNAVAILABLE_MESSAGE)
      );
      // And an index past the visible range names it.
      parentManifest = { runId: 3, nextSequence: 40 };
      await assert.rejects(
        resolveParent([{ parent: [3] }]),
        /Parent step 3 is not visible/
      );
    });

    test("a missing or unverifiable scope is unavailable, never the latest run", async () => {
      const unavailable = new Error(PARENT_OUTPUT_UNAVAILABLE_MESSAGE);
      // An imported child: no recorded launch context.
      delete ownManifest.launchContext;
      await assert.rejects(resolveParent([{ parent: "all" }]), unavailable);
      ownManifest.launchContext = { ancestorPaths: [] };
      await assert.rejects(resolveParent([{ parent: "all" }]), unavailable);
      // The parent run was deleted.
      ownManifest.launchContext = { ancestorPaths: [], parentScope };
      parentManifest = undefined;
      await assert.rejects(resolveParent([{ parent: "all" }]), unavailable);
      // The parent's timeline is shorter than the recorded cutoff.
      parentManifest = { runId: 3, nextSequence: 5 };
      await assert.rejects(resolveParent([{ parent: "all" }]), unavailable);
      // No run to read the scope from.
      await assert.rejects(resolveParent([{ parent: "all" }], {}), unavailable);
      assert.deepStrictEqual(calls, []);
    });

    test("a scope the manifest gained after launch is not used", async () => {
      await anchorChild({ ancestorPaths: [] });
      ownManifest.launchContext = {
        ancestorPaths: [],
        parentScope: { ...parentScope, queueBoundary: 99 },
      };
      await assert.rejects(
        new AddressedPriorContextResolver(
          workspaceRoot,
          resolver(),
          { workspaceRoot },
          undefined,
          childManifest()
        ).resolve([{ parent: [50] }], async () => []),
        new Error(PARENT_OUTPUT_UNAVAILABLE_MESSAGE)
      );
      assert.deepStrictEqual(calls, []);
    });

    test("an explicit parent step outside the visible range names the index", async () => {
      await assert.rejects(
        resolveParent([{ parent: [1, 3] }]),
        /Parent step 3 is not visible to this workflow: only parent steps 1-2/
      );
      await assert.rejects(
        resolveParent([{ context: { parent: [4, 3] }, detail: "full" }]),
        /Parent step 3, 4 is not visible/
      );
      ownManifest.launchContext = {
        ancestorPaths: [],
        parentScope: { ...parentScope, queueBoundary: 0 },
      };
      await assert.rejects(
        resolveParent([{ parent: [1] }]),
        /Parent step 1 is not visible to this workflow: no parent step finished/
      );
      assert.deepStrictEqual(calls, []);
    });
  });

  test("keeps same-run defaults and imports the source with its detail", async () => {
    let addressedDetail: string | undefined;
    const resolver = {
      getManifest: createOutputResolver().getManifest,
      resolveAllPriorContextItems: async (
        _manifest: string,
        _options: unknown,
        detail: string
      ) => {
        addressedDetail = detail;
        return [
          {
            index: 0,
            stepKind: "prompt",
            prompt: "source",
            text: "source output",
            detail: "full",
          },
        ];
      },
    } as unknown as RunOutputResolver;
    const result = await new AddressedPriorContextResolver(
      workspaceRoot,
      resolver
    ).resolve(
      [
        "previous",
        { context: { workflow: workflowKey, run: 1 }, detail: "summary" },
      ],
      async (local) => {
        assert.deepStrictEqual(local, ["previous"]);
        return [
          {
            index: 0,
            stepKind: "prompt",
            prompt: "local",
            text: "local output",
            detail: "full",
          },
        ];
      }
    );

    assert.deepStrictEqual(
      result.map((item) => item.text),
      ["local output", "source output"]
    );
    assert.strictEqual(addressedDetail, "summary");
  });

  test("routes { previous: N } to the same run instead of treating it as a source", async () => {
    const resolver = {
      getManifest: async () => {
        throw new Error("a relative selector must never be resolved as a run");
      },
      resolveAllPriorContextItems: async () => [],
    } as unknown as RunOutputResolver;
    const result = await new AddressedPriorContextResolver(
      workspaceRoot,
      resolver
    ).resolve([{ previous: 3 }], async (local) => {
      assert.deepStrictEqual(local, [{ previous: 3 }]);
      return [
        {
          index: 0,
          stepKind: "prompt",
          prompt: "local",
          text: "local output",
          detail: "full",
        },
      ];
    });

    assert.deepStrictEqual(
      result.map((item) => item.text),
      ["local output"]
    );
  });

  test("selects the workflow by key, name, or slug, and the run by number or reference", async () => {
    assert.strictEqual(
      await importedRun({ workflow: workflowKey, run: 1 }),
      olderRunRef
    );
    assert.strictEqual(
      await importedRun({ workflow: "bug sweep", run: olderRunRef }),
      olderRunRef
    );
    assert.strictEqual(
      await importedRun({ workflow: "SOURCE", run: 1 }),
      olderRunRef
    );
  });

  test("uses the latest completed run when run is omitted", async () => {
    assert.strictEqual(
      await importedRun({ workflow: "Bug Sweep" }),
      olderRunRef
    );
  });

  test("reports unknown, ambiguous, and missing selectors by name only", async () => {
    await assert.rejects(
      () => importedRun({ workflow: "nothing" }),
      /workflow "nothing" was not found/
    );
    await assert.rejects(
      () => importedRun({ workflow: workflowKey, run: 9 }),
      /run 9 was not found/
    );

    const twin = "bug-sweep-2026-07-22T00-00-00" as WorkflowKey;
    await writeDescriptor(twin, "Bug Sweep");
    await assert.rejects(
      () => importedRun({ workflow: "Bug Sweep" }),
      (error: Error) =>
        error.message.includes("matches more than one workflow") &&
        error.message.includes(twin) &&
        !error.message.includes(workspaceRoot)
    );
  });

  test("rejects a nonterminal source run without path leakage", async () => {
    await assert.rejects(
      () => importedRun({ workflow: workflowKey, run: 2 }),
      (error: Error) =>
        /unavailable, deleted, or not yet complete/.test(error.message) &&
        !error.message.includes(workspaceRoot)
    );
  });

  suite("deletion protection", () => {
    async function writeConsumer(source: PriorContextRunSource): Promise<void> {
      const repository = new WorkflowLineageRepository();
      const lineage = await repository.createLineage(
        workspaceRoot,
        "consumer",
        "consumer"
      );
      await fs.writeFile(
        lineage.draftFilePath,
        JSON.stringify({
          steps: [{ prompt: "use source", priorContext: source }],
        })
      );
      await fs.writeFile(
        WorkflowPaths.manifestPath(workspaceRoot, workflowKey, olderRunRef),
        JSON.stringify({
          schemaVersion: TIMELINE_SCHEMA_VERSION,
          storageKind: TIMELINE_STORAGE_KIND,
          workflowId: workflowKey,
          runId: 1,
          startedAt: 1,
          completedAt: 1,
          executionState: "completed",
          definitionRevision: 1,
          stepCount: 0,
          eventCount: 0,
          nextSequence: 1,
          lastUpdatedAt: 1,
        })
      );
    }

    test("keeps a run named by number from deletion", async () => {
      await writeConsumer({ workflow: "bug sweep", run: 1 });
      await assert.rejects(
        () =>
          new WorkflowLineageRepository().deleteRun(
            workspaceRoot,
            workflowKey,
            olderRunRef
          ),
        /selected as prior context/
      );
    });

    test("lets a run go when the source only follows the latest run", async () => {
      await writeConsumer({ workflow: workflowKey });
      await new WorkflowLineageRepository().deleteRun(
        workspaceRoot,
        workflowKey,
        olderRunRef
      );
    });
  });
});
