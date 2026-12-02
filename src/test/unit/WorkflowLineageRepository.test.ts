import * as assert from "assert";
import * as fs from "fs/promises";
import * as os from "os";
import * as path from "path";
import { suite, test, afterEach } from "mocha";
import { WorkflowLineageRepository } from "../../core/orchestration/WorkflowLineageRepository";
import type { AllocatedRun } from "../../core/orchestration/WorkflowLineageRepository";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { writeTrustedRunFile } from "../helpers/trustedRunFile";
import type {
  RunRef,
  WorkflowKey,
  WorkflowLineageDescriptor,
} from "../../types/CtrlYokeTypes";
import {
  CURRENT_SCHEMA_VERSIONS,
  NewerSchemaError,
  PERSISTED_STORES,
} from "../../utils/PersistedSchemaGuard";

suite("WorkflowLineageRepository", () => {
  const repository = new WorkflowLineageRepository();
  const workspaceRoots: string[] = [];

  async function makeWorkspace(prefix: string): Promise<string> {
    const ws = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
    workspaceRoots.push(ws);
    return ws;
  }

  afterEach(async () => {
    for (const ws of workspaceRoots.splice(0)) {
      await fs.rm(ws, { recursive: true, force: true });
    }
  });

  /** Allocates a run and writes the three required artifacts so it can be finalized. */
  async function publishRun(
    workspaceRoot: string,
    workflowKey: WorkflowKey
  ): Promise<AllocatedRun> {
    const allocation = await repository.allocateRun(workspaceRoot, workflowKey);
    await fs.writeFile(allocation.stagingRunFilePath, "{}");
    await fs.writeFile(
      path.join(allocation.stagingRunDir, "manifest.json"),
      "{}"
    );
    await fs.writeFile(path.join(allocation.stagingRunDir, "events.jsonl"), "");
    await repository.finalizeAllocatedRun(
      workspaceRoot,
      workflowKey,
      allocation
    );
    return allocation;
  }

  suite("createLineage / readDescriptor / tryReadDescriptor", () => {
    test("creates a descriptor and draft dir, and reads it back", async () => {
      const ws = await makeWorkspace("ctrlyoke-lineage-create-");
      const lineage = await repository.createLineage(
        ws,
        "My Workflow",
        "My Workflow Name"
      );

      assert.ok(lineage.workflowKey.startsWith("my-workflow-"));
      assert.strictEqual(lineage.descriptor.nextRunId, 1);
      assert.strictEqual(lineage.descriptor.revision, 1);
      assert.strictEqual(lineage.descriptor.latestRunRef, undefined);
      await fs.access(WorkflowPaths.draftDir(ws, lineage.workflowKey));

      const read = await repository.readDescriptor(ws, lineage.workflowKey);
      assert.strictEqual(read.workflowName, "My Workflow Name");
    });

    test("carries an optional originalFile through to the descriptor", async () => {
      const ws = await makeWorkspace("ctrlyoke-lineage-origfile-");
      const lineage = await repository.createLineage(
        ws,
        "hint",
        "Name",
        "source.ctrlyoke.yaml"
      );
      assert.strictEqual(
        lineage.descriptor.originalFile,
        "source.ctrlyoke.yaml"
      );
    });

    test("marks system-generated lineages and reuses an existing key", async () => {
      const ws = await makeWorkspace("ctrlyoke-lineage-system-");
      const created = await repository.createLineage(
        ws,
        "commit-message-generation",
        "commit-message-generation",
        undefined,
        undefined,
        { isSystemGenerated: true }
      );
      assert.strictEqual(created.descriptor.isSystemGenerated, true);

      const reused = await repository.createLineage(
        ws,
        "commit-message-generation",
        "commit-message-generation",
        undefined,
        undefined,
        { existingWorkflowKey: created.workflowKey }
      );
      assert.strictEqual(reused.workflowKey, created.workflowKey);
      assert.strictEqual(
        reused.draftFilePath,
        WorkflowPaths.draftFilePath(ws, created.workflowKey)
      );
    });

    test("readDescriptor rejects for a missing lineage", async () => {
      const ws = await makeWorkspace("ctrlyoke-lineage-missing-");
      await assert.rejects(
        repository.readDescriptor(ws, "no-such-workflow" as WorkflowKey)
      );
    });

    test("tryReadDescriptor returns undefined instead of throwing", async () => {
      const ws = await makeWorkspace("ctrlyoke-lineage-tryread-");
      const result = await repository.tryReadDescriptor(
        ws,
        "no-such-workflow" as WorkflowKey
      );
      assert.strictEqual(result, undefined);
    });
  });

  suite("allocateRun / finalizeAllocatedRun", () => {
    test("marks the first allocated run as isFirstRun with a draft to remove", async () => {
      const ws = await makeWorkspace("ctrlyoke-lineage-firstrun-");
      const lineage = await repository.createLineage(ws, "wf", "Wf");
      const allocation = await repository.allocateRun(ws, lineage.workflowKey);

      assert.strictEqual(allocation.isFirstRun, true);
      assert.strictEqual(allocation.runId, 1);
      assert.strictEqual(
        allocation.draftFilePathToRemove,
        WorkflowPaths.draftFilePath(ws, lineage.workflowKey)
      );
    });

    test("second allocated run is not first-run and has no draft to remove", async () => {
      const ws = await makeWorkspace("ctrlyoke-lineage-secondrun-");
      const lineage = await repository.createLineage(ws, "wf", "Wf");
      await publishRun(ws, lineage.workflowKey);

      const allocation = await repository.allocateRun(ws, lineage.workflowKey);
      assert.strictEqual(allocation.isFirstRun, false);
      assert.strictEqual(allocation.runId, 2);
      assert.strictEqual(allocation.draftFilePathToRemove, undefined);
    });

    test("allocateRun uses a reserved runRef exactly and refuses one that exists", async () => {
      const ws = await makeWorkspace("ctrlyoke-lineage-reserved-");
      const lineage = await repository.createLineage(ws, "wf", "Wf");
      const reserved = WorkflowPaths.formatRunRef(Date.UTC(2026, 0, 2));
      const allocation = await repository.allocateRun(
        ws,
        lineage.workflowKey,
        undefined,
        reserved
      );
      assert.strictEqual(allocation.runRef, reserved);
      await fs.writeFile(allocation.stagingRunFilePath, "{}");
      await fs.writeFile(
        path.join(allocation.stagingRunDir, "manifest.json"),
        "{}"
      );
      await fs.writeFile(
        path.join(allocation.stagingRunDir, "events.jsonl"),
        ""
      );
      await repository.finalizeAllocatedRun(
        ws,
        lineage.workflowKey,
        allocation
      );
      const before = await repository.readDescriptor(ws, lineage.workflowKey);
      await assert.rejects(
        repository.allocateRun(ws, lineage.workflowKey, undefined, reserved),
        /Reserved runRef .* already exists/
      );
      // A refused reservation allocates nothing.
      assert.strictEqual(
        (await repository.readDescriptor(ws, lineage.workflowKey)).nextRunId,
        before.nextRunId
      );
    });

    test("allocateRun rejects on descriptor revision mismatch", async () => {
      const ws = await makeWorkspace("ctrlyoke-lineage-revconflict-");
      const lineage = await repository.createLineage(ws, "wf", "Wf");
      await assert.rejects(
        repository.allocateRun(ws, lineage.workflowKey, 99),
        /Descriptor revision conflict/
      );
    });

    test("finalizeAllocatedRun publishes the run and updates latestRunRef", async () => {
      const ws = await makeWorkspace("ctrlyoke-lineage-finalize-");
      const lineage = await repository.createLineage(ws, "wf", "Wf");
      const allocation = await publishRun(ws, lineage.workflowKey);

      await fs.access(allocation.runFilePath);
      const descriptor = await repository.readDescriptor(
        ws,
        lineage.workflowKey
      );
      assert.strictEqual(descriptor.latestRunRef, allocation.runRef);
    });

    test("finalizeAllocatedRun rejects when a required artifact is not a plain file", async () => {
      const ws = await makeWorkspace("ctrlyoke-lineage-missingartifact-");
      const lineage = await repository.createLineage(ws, "wf", "Wf");
      const allocation = await repository.allocateRun(ws, lineage.workflowKey);
      await fs.writeFile(allocation.stagingRunFilePath, "{}");
      // manifest.json is a directory instead of the expected file.
      await fs.mkdir(path.join(allocation.stagingRunDir, "manifest.json"));
      await fs.writeFile(
        path.join(allocation.stagingRunDir, "events.jsonl"),
        ""
      );

      await assert.rejects(
        repository.finalizeAllocatedRun(ws, lineage.workflowKey, allocation),
        /Cannot publish a run without all required artifacts/
      );
    });

    test("finalizeAllocatedRun rejects on descriptor revision conflict", async () => {
      const ws = await makeWorkspace("ctrlyoke-lineage-finalizeconflict-");
      const lineage = await repository.createLineage(ws, "wf", "Wf");
      const allocation = await repository.allocateRun(ws, lineage.workflowKey);
      await fs.writeFile(allocation.stagingRunFilePath, "{}");
      await fs.writeFile(
        path.join(allocation.stagingRunDir, "manifest.json"),
        "{}"
      );
      await fs.writeFile(
        path.join(allocation.stagingRunDir, "events.jsonl"),
        ""
      );

      // Simulate a concurrent mutation bumping the descriptor's revision first.
      await repository.updateDescriptor(ws, lineage.workflowKey, (d) => ({
        ...d,
        isFavorite: true,
      }));

      await assert.rejects(
        repository.finalizeAllocatedRun(ws, lineage.workflowKey, allocation),
        /Descriptor revision conflict while publishing run/
      );
    });

    test("finalizeAllocatedRun rejects if the target run directory already exists", async () => {
      const ws = await makeWorkspace("ctrlyoke-lineage-collision-");
      const lineage = await repository.createLineage(ws, "wf", "Wf");
      const allocation = await repository.allocateRun(ws, lineage.workflowKey);
      await fs.writeFile(allocation.stagingRunFilePath, "{}");
      await fs.writeFile(
        path.join(allocation.stagingRunDir, "manifest.json"),
        "{}"
      );
      await fs.writeFile(
        path.join(allocation.stagingRunDir, "events.jsonl"),
        ""
      );

      // Pre-create the public run directory so the publish rename cannot land.
      await fs.mkdir(allocation.runDir, { recursive: true });

      await assert.rejects(
        repository.finalizeAllocatedRun(ws, lineage.workflowKey, allocation)
      );
    });
  });

  suite("deleteRun", () => {
    test("removes the run directory and repairs latestRunRef to the next-newest run", async () => {
      const ws = await makeWorkspace("ctrlyoke-lineage-delete-");
      const lineage = await repository.createLineage(ws, "wf", "Wf");
      const run1 = await publishRun(ws, lineage.workflowKey);
      const run2 = await publishRun(ws, lineage.workflowKey);

      const result = await repository.deleteRun(
        ws,
        lineage.workflowKey,
        run2.runRef
      );

      assert.deepStrictEqual(result.remainingRunRefs, [run1.runRef]);
      await assert.rejects(fs.access(run2.runDir));
      const descriptor = await repository.readDescriptor(
        ws,
        lineage.workflowKey
      );
      assert.strictEqual(descriptor.latestRunRef, run1.runRef);
      assert.strictEqual(descriptor.revision, result.descriptorRevision);
    });

    test("clears latestRunRef once the last remaining run is deleted", async () => {
      const ws = await makeWorkspace("ctrlyoke-lineage-deletelast-");
      const lineage = await repository.createLineage(ws, "wf", "Wf");
      const run = await publishRun(ws, lineage.workflowKey);

      const result = await repository.deleteRun(
        ws,
        lineage.workflowKey,
        run.runRef
      );

      assert.deepStrictEqual(result.remainingRunRefs, []);
      const descriptor = await repository.readDescriptor(
        ws,
        lineage.workflowKey
      );
      assert.strictEqual(descriptor.latestRunRef, undefined);
    });

    test("rejects deleting a run that does not exist", async () => {
      const ws = await makeWorkspace("ctrlyoke-lineage-deletemissing-");
      const lineage = await repository.createLineage(ws, "wf", "Wf");
      await assert.rejects(
        repository.deleteRun(
          ws,
          lineage.workflowKey,
          "run-2026-01-01T00-00-00-000Z" as RunRef
        ),
        /does not exist/
      );
    });

    test("leaves a run untouched when its lineage descriptor is newer", async () => {
      const ws = await makeWorkspace("ctrlyoke-lineage-delete-newer-");
      const lineage = await repository.createLineage(ws, "wf", "Wf");
      const run = await publishRun(ws, lineage.workflowKey);
      const descriptorPath = WorkflowPaths.descriptorPath(
        ws,
        lineage.workflowKey
      );
      const descriptor = await repository.readDescriptor(
        ws,
        lineage.workflowKey
      );
      await fs.writeFile(
        descriptorPath,
        JSON.stringify({
          ...descriptor,
          schemaVersion:
            CURRENT_SCHEMA_VERSIONS[PERSISTED_STORES.LINEAGE_DESCRIPTOR] + 1,
        })
      );

      await assert.rejects(
        repository.deleteRun(ws, lineage.workflowKey, run.runRef),
        NewerSchemaError
      );
      await fs.access(run.runDir);
    });

    test("rejects deleting a run named in the caller-supplied protected set", async () => {
      const ws = await makeWorkspace("ctrlyoke-lineage-protectedset-");
      const lineage = await repository.createLineage(ws, "wf", "Wf");
      const run = await publishRun(ws, lineage.workflowKey);

      await assert.rejects(
        repository.deleteRun(
          ws,
          lineage.workflowKey,
          run.runRef,
          new Set([run.runRef])
        ),
        /Cannot delete a protected run/
      );
      await fs.access(run.runDir);
    });

    test("rejects deleting a run that is the target of a pending rewind", async () => {
      const ws = await makeWorkspace("ctrlyoke-lineage-pendingrewind-");
      const lineage = await repository.createLineage(ws, "wf", "Wf");
      const run = await publishRun(ws, lineage.workflowKey);

      await repository.updateDescriptor(ws, lineage.workflowKey, (d) => ({
        ...d,
        pendingEdit: {
          kind: "rewind",
          runRef: run.runRef,
          fromStepIndex: 0,
          baseDefinitionRevision: 1,
        },
      }));

      await assert.rejects(
        repository.deleteRun(ws, lineage.workflowKey, run.runRef),
        /Cannot delete a protected run/
      );
      await fs.access(run.runDir);
    });

    test("rejects deleting a run selected as prior context by another lineage", async () => {
      const ws = await makeWorkspace("ctrlyoke-lineage-priorcontext-");
      const source = await repository.createLineage(ws, "source", "Source");
      const sourceRun = await publishRun(ws, source.workflowKey);

      const referencer = await repository.createLineage(
        ws,
        "referencer",
        "Referencer"
      );
      await fs.writeFile(
        WorkflowPaths.draftFilePath(ws, referencer.workflowKey),
        JSON.stringify({
          priorContext: {
            workflow: source.workflowKey,
            run: sourceRun.runRef,
          },
        }),
        "utf8"
      );

      await assert.rejects(
        repository.deleteRun(ws, source.workflowKey, sourceRun.runRef),
        /selected as prior context/
      );
      await fs.access(sourceRun.runDir);
    });

    test("rejects deleting a run selected as prior context by a child run file", async () => {
      const ws = await makeWorkspace("ctrlyoke-lineage-priorcontext-child-");
      const source = await repository.createLineage(ws, "source", "Source");
      const sourceRun = await publishRun(ws, source.workflowKey);
      const referencer = await repository.createLineage(
        ws,
        "referencer",
        "Referencer"
      );
      const referencerRun = await publishRun(ws, referencer.workflowKey);
      // Two levels down: only the grandchild's run file names the source run.
      const grandchild = [
        { segment: "step-a", attempt: 1 },
        { segment: "p1", attempt: 1 },
      ];
      await writeTrustedRunFile(
        WorkflowPaths.childRunFilePath(
          ws,
          referencer.workflowKey,
          referencerRun.runRef,
          grandchild
        ),
        {
          steps: [
            {
              priorContext: {
                workflow: source.workflowKey,
                run: sourceRun.runRef,
              },
            },
          ],
        }
      );

      await assert.rejects(
        repository.deleteRun(ws, source.workflowKey, sourceRun.runRef),
        /selected as prior context/
      );
      await fs.access(sourceRun.runDir);
    });
  });

  test("does not move restored runs into a lineage with a newer descriptor", async () => {
    const ws = await makeWorkspace("ctrlyoke-lineage-restore-newer-");
    const lineage = await repository.createLineage(ws, "wf", "Wf");
    const descriptorPath = WorkflowPaths.descriptorPath(
      ws,
      lineage.workflowKey
    );
    await fs.writeFile(
      descriptorPath,
      JSON.stringify({
        ...lineage.descriptor,
        schemaVersion:
          CURRENT_SCHEMA_VERSIONS[PERSISTED_STORES.LINEAGE_DESCRIPTOR] + 1,
      })
    );
    const outsideRunDir = path.join(ws, "trashed-run");
    await fs.mkdir(outsideRunDir);
    let moveInCalled = false;

    await assert.rejects(
      repository.restoreRuns(ws, lineage.workflowKey, "Wf", async () => {
        moveInCalled = true;
        await fs.rm(outsideRunDir, { recursive: true });
        return [1];
      }),
      NewerSchemaError
    );

    assert.strictEqual(moveInCalled, false);
    await fs.access(outsideRunDir);
  });

  suite("resolveChildLineage", () => {
    const opts = { nameHint: "child", workflowName: "Child" };

    async function makeParent(prefix: string) {
      const ws = await makeWorkspace(prefix);
      const parent = await repository.createLineage(ws, "parent", "Parent");
      return { ws, parentKey: parent.workflowKey };
    }

    test("allocates a child with a back-link and publishes the index entry", async () => {
      const { ws, parentKey } = await makeParent("ctrlyoke-child-first-");
      const before = await repository.readDescriptor(ws, parentKey);
      const resolved = await repository.resolveChildLineage(
        ws,
        parentKey,
        "step-a",
        opts
      );
      assert.strictEqual(resolved.created, true);
      assert.deepStrictEqual(resolved.descriptor.parentLineage, {
        workflowKey: parentKey,
        stepKey: "step-a",
      });
      const parent = await repository.readDescriptor(ws, parentKey);
      assert.strictEqual(
        parent.childLineages?.["step-a"],
        resolved.workflowKey
      );
      assert.strictEqual(parent.revision, before.revision);
      const child = await repository.readDescriptor(ws, resolved.workflowKey);
      assert.strictEqual(child.parentLineage?.stepKey, "step-a");
    });

    test("returns the existing child on a lookup hit", async () => {
      const { ws, parentKey } = await makeParent("ctrlyoke-child-hit-");
      const first = await repository.resolveChildLineage(
        ws,
        parentKey,
        "s",
        opts
      );
      const second = await repository.resolveChildLineage(
        ws,
        parentKey,
        "s",
        opts
      );
      assert.strictEqual(second.created, false);
      assert.strictEqual(second.workflowKey, first.workflowKey);
      assert.deepStrictEqual(
        await repository.listLineageKeys(ws).then((k) => k.length),
        2
      );
    });

    test("different step keys get different lineages", async () => {
      const { ws, parentKey } = await makeParent("ctrlyoke-child-keys-");
      const a = await repository.resolveChildLineage(ws, parentKey, "a", opts);
      const b = await repository.resolveChildLineage(
        ws,
        parentKey,
        "finalStep",
        opts
      );
      assert.notStrictEqual(a.workflowKey, b.workflowKey);
      const parent = await repository.readDescriptor(ws, parentKey);
      assert.deepStrictEqual(parent.childLineages, {
        a: a.workflowKey,
        finalStep: b.workflowKey,
      });
    });

    test("concurrent calls for one key produce one lineage", async () => {
      const { ws, parentKey } = await makeParent("ctrlyoke-child-race-");
      const results = await Promise.all(
        Array.from({ length: 6 }, () =>
          repository.resolveChildLineage(ws, parentKey, "s", opts)
        )
      );
      assert.strictEqual(new Set(results.map((r) => r.workflowKey)).size, 1);
      assert.strictEqual(results.filter((r) => r.created).length, 1);
      assert.strictEqual((await repository.listLineageKeys(ws)).length, 2);
    });

    test("a missing child directory allocates fresh and overwrites the entry", async () => {
      const { ws, parentKey } = await makeParent("ctrlyoke-child-missing-");
      const first = await repository.resolveChildLineage(
        ws,
        parentKey,
        "s",
        opts
      );
      await fs.rm(WorkflowPaths.lineageDir(ws, first.workflowKey), {
        recursive: true,
        force: true,
      });
      const second = await repository.resolveChildLineage(
        ws,
        parentKey,
        "s",
        opts
      );
      assert.strictEqual(second.created, true);
      assert.notStrictEqual(second.workflowKey, first.workflowKey);
      const parent = await repository.readDescriptor(ws, parentKey);
      assert.strictEqual(parent.childLineages?.s, second.workflowKey);
    });

    test("a mismatched back-link is never adopted", async () => {
      const { ws, parentKey } = await makeParent("ctrlyoke-child-mismatch-");
      const first = await repository.resolveChildLineage(
        ws,
        parentKey,
        "s",
        opts
      );
      await repository.updateDescriptorMetadata(ws, first.workflowKey, (d) => ({
        ...d,
        parentLineage: { workflowKey: parentKey, stepKey: "other" },
      }));
      const stranger = await repository.createLineage(
        ws,
        "stranger",
        "Stranger"
      );
      await repository.updateDescriptorMetadata(ws, parentKey, (d) => ({
        ...d,
        childLineages: { s: stranger.workflowKey },
      }));
      const second = await repository.resolveChildLineage(
        ws,
        parentKey,
        "s",
        opts
      );
      assert.strictEqual(second.created, true);
      assert.notStrictEqual(second.workflowKey, stranger.workflowKey);
      assert.notStrictEqual(second.workflowKey, first.workflowKey);
      const untouched = await repository.readDescriptor(
        ws,
        stranger.workflowKey
      );
      assert.strictEqual(untouched.parentLineage, undefined);
    });

    test("recovers an allocation whose index publish failed", async () => {
      class FailingPublishRepository extends WorkflowLineageRepository {
        failNextIndexPublish = true;
        protected override async writeDescriptorDirect(
          workspaceRoot: string,
          workflowKey: WorkflowKey,
          descriptor: WorkflowLineageDescriptor
        ): Promise<void> {
          if (this.failNextIndexPublish && descriptor.childLineages) {
            this.failNextIndexPublish = false;
            throw new Error("simulated publish failure");
          }
          return super.writeDescriptorDirect(
            workspaceRoot,
            workflowKey,
            descriptor
          );
        }
      }
      const flaky = new FailingPublishRepository();
      const { ws, parentKey } = await makeParent("ctrlyoke-child-recover-");
      await assert.rejects(
        flaky.resolveChildLineage(ws, parentKey, "s", opts),
        /simulated publish failure/
      );
      assert.strictEqual((await flaky.listLineageKeys(ws)).length, 2);
      assert.strictEqual(
        (await flaky.readDescriptor(ws, parentKey)).childLineages,
        undefined
      );

      const resolved = await flaky.resolveChildLineage(
        ws,
        parentKey,
        "s",
        opts
      );
      assert.strictEqual(resolved.created, false);
      assert.strictEqual((await flaky.listLineageKeys(ws)).length, 2);
      const parent = await flaky.readDescriptor(ws, parentKey);
      assert.strictEqual(parent.childLineages?.s, resolved.workflowKey);
    });

    test("older-shaped descriptor writers keep the child-lineage fields", async () => {
      const { ws, parentKey } = await makeParent("ctrlyoke-child-spread-");
      const child = await repository.resolveChildLineage(
        ws,
        parentKey,
        "s",
        opts
      );
      // An older writer's mutate callback spreads the descriptor and knows
      // nothing of the new fields.
      const olderWriter = (
        d: Parameters<typeof repository.updateDescriptor>[2] extends (
          x: infer D
        ) => unknown
          ? D
          : never
      ) => ({ ...d, isFavorite: true });
      await repository.updateDescriptor(ws, parentKey, olderWriter);
      await repository.updateDescriptorMetadata(ws, parentKey, olderWriter);
      await repository.updateDescriptor(ws, child.workflowKey, olderWriter);
      await repository.updateDescriptorMetadata(
        ws,
        child.workflowKey,
        olderWriter
      );
      const parent = await repository.readDescriptor(ws, parentKey);
      assert.strictEqual(parent.childLineages?.s, child.workflowKey);
      const reread = await repository.readDescriptor(ws, child.workflowKey);
      assert.deepStrictEqual(reread.parentLineage, {
        workflowKey: parentKey,
        stepKey: "s",
      });
    });

    test("older-shaped descriptor writers keep every optional field the inline work added", async () => {
      const { ws, parentKey } = await makeParent("ctrlyoke-child-allfields-");
      const child = await repository.resolveChildLineage(
        ws,
        parentKey,
        "s",
        opts
      );
      const fileSource = {
        kind: "file",
        path: "flows/a.ctrlyoke.yaml",
      } as const;
      await repository.setInlineCopySource(ws, parentKey, "s", fileSource);
      // Seed the test-lineage fields straight into the descriptor: they are
      // written by resolveTestLineage, covered in TestRunLineageLifecycle.
      const testKey = "test-lineage" as WorkflowKey;
      await repository.updateDescriptor(ws, parentKey, (d) => ({
        ...d,
        testRunLineages: { "s/p1": testKey },
      }));
      const expected = await repository.readDescriptor(ws, parentKey);
      assert.deepStrictEqual(expected.childLineages, { s: child.workflowKey });
      assert.deepStrictEqual(expected.inlineCopySources, { s: fileSource });
      assert.deepStrictEqual(expected.testRunLineages, { "s/p1": testKey });

      // An older writer only knows the fields it declares: it spreads the
      // descriptor it read and changes one of them.
      const olderWriter = (
        d: Parameters<typeof repository.updateDescriptor>[2] extends (
          x: infer D
        ) => unknown
          ? D
          : never
      ) => ({ ...d, isFavorite: true });
      await repository.updateDescriptor(ws, parentKey, olderWriter);
      await repository.updateDescriptorMetadata(ws, parentKey, olderWriter);

      const reread = await repository.readDescriptor(ws, parentKey);
      assert.deepStrictEqual(reread.childLineages, expected.childLineages);
      assert.deepStrictEqual(
        reread.inlineCopySources,
        expected.inlineCopySources
      );
      assert.deepStrictEqual(reread.testRunLineages, expected.testRunLineages);
      assert.strictEqual(reread.isFavorite, true);
    });

    test("a descriptor written by a newer version refuses the child-lineage and copy-source writers", async () => {
      const { ws, parentKey } = await makeParent("ctrlyoke-child-newer-");
      const descriptorPath = WorkflowPaths.descriptorPath(ws, parentKey);
      const descriptor = await repository.readDescriptor(ws, parentKey);
      const newer = JSON.stringify({
        ...descriptor,
        schemaVersion:
          CURRENT_SCHEMA_VERSIONS[PERSISTED_STORES.LINEAGE_DESCRIPTOR] + 1,
      });
      await fs.writeFile(descriptorPath, newer);

      await assert.rejects(
        repository.resolveChildLineage(ws, parentKey, "s", opts),
        NewerSchemaError
      );
      await assert.rejects(
        repository.setInlineCopySource(ws, parentKey, "s", {
          kind: "file",
          path: "flows/a.ctrlyoke.yaml",
        }),
        NewerSchemaError
      );
      assert.strictEqual(await fs.readFile(descriptorPath, "utf8"), newer);
      assert.deepStrictEqual(await repository.listLineageKeys(ws), [parentKey]);
    });

    test("lineages without the fields read as ordinary lineages", async () => {
      const { ws, parentKey } = await makeParent("ctrlyoke-child-plain-");
      const d = await repository.readDescriptor(ws, parentKey);
      assert.strictEqual(d.childLineages, undefined);
      assert.strictEqual(d.parentLineage, undefined);
    });
  });

  suite("updateDescriptor", () => {
    test("applies the mutation and bumps revision/lastModifiedAt", async () => {
      const ws = await makeWorkspace("ctrlyoke-lineage-update-");
      const lineage = await repository.createLineage(ws, "wf", "Wf");

      const updated = await repository.updateDescriptor(
        ws,
        lineage.workflowKey,
        (d) => ({ ...d, isFavorite: true })
      );

      assert.strictEqual(updated.isFavorite, true);
      assert.strictEqual(updated.revision, lineage.descriptor.revision + 1);
      assert.ok(updated.lastModifiedAt >= lineage.descriptor.lastModifiedAt);

      const persisted = await repository.readDescriptor(
        ws,
        lineage.workflowKey
      );
      assert.strictEqual(persisted.isFavorite, true);
    });
  });

  suite("mutateDescriptorAtRevision", () => {
    test("applies the mutation at the expected revision and returns the mutate result", async () => {
      const ws = await makeWorkspace("ctrlyoke-lineage-matr-");
      const lineage = await repository.createLineage(ws, "wf", "Wf");

      const value = await repository.mutateDescriptorAtRevision(
        ws,
        lineage.workflowKey,
        lineage.descriptor.revision,
        async (descriptor) => ({
          value: "done",
          descriptor: { ...descriptor, isFavorite: true },
        })
      );

      assert.strictEqual(value, "done");
      const read = await repository.readDescriptor(ws, lineage.workflowKey);
      assert.strictEqual(read.isFavorite, true);
      assert.strictEqual(read.revision, lineage.descriptor.revision + 1);
    });

    test("rejects when the expected revision is stale", async () => {
      const ws = await makeWorkspace("ctrlyoke-lineage-matrconflict-");
      const lineage = await repository.createLineage(ws, "wf", "Wf");

      await assert.rejects(
        repository.mutateDescriptorAtRevision(
          ws,
          lineage.workflowKey,
          lineage.descriptor.revision + 1,
          async (descriptor) => ({ value: undefined, descriptor })
        ),
        /Descriptor revision conflict/
      );
    });
  });

  suite("listLineageKeys", () => {
    test("returns an empty array when no lineages exist yet", async () => {
      const ws = await makeWorkspace("ctrlyoke-lineage-listempty-");
      const keys = await repository.listLineageKeys(ws);
      assert.deepStrictEqual(keys, []);
    });

    test("lists created lineages and filters out non-lineage entries", async () => {
      const ws = await makeWorkspace("ctrlyoke-lineage-list-");
      const a = await repository.createLineage(ws, "alpha", "Alpha");
      const b = await repository.createLineage(ws, "beta", "Beta");

      const root = WorkflowPaths.runsRoot(ws);
      await fs.mkdir(path.join(root, ".creating-run-abc"));
      await fs.writeFile(path.join(root, "stray.txt"), "not a lineage");

      const keys = await repository.listLineageKeys(ws);
      assert.deepStrictEqual(
        new Set(keys),
        new Set([a.workflowKey, b.workflowKey])
      );
    });
  });

  suite("pruneStaleStagingDirs", () => {
    test("removes a staging dir whose last write is older than the stale threshold", async () => {
      const ws = await makeWorkspace("ctrlyoke-lineage-prune-stale-");
      const lineage = await repository.createLineage(ws, "wf", "Wf");
      const staleDir = WorkflowPaths.stagingRunDir(
        ws,
        lineage.workflowKey,
        "orphan"
      );
      await fs.mkdir(staleDir, { recursive: true });
      const old = new Date(Date.now() - 10 * 60 * 1000);
      await fs.utimes(staleDir, old, old);

      await repository.pruneStaleStagingDirs(ws, lineage.workflowKey);

      await assert.rejects(fs.access(staleDir));
    });

    test("leaves a just-created staging dir from an in-flight allocation alone", async () => {
      const ws = await makeWorkspace("ctrlyoke-lineage-prune-fresh-");
      const lineage = await repository.createLineage(ws, "wf", "Wf");
      const allocation = await repository.allocateRun(ws, lineage.workflowKey);

      await repository.pruneStaleStagingDirs(ws, lineage.workflowKey);

      await fs.access(allocation.stagingRunDir);
    });

    test("does not touch promoted run directories or the draft dir", async () => {
      const ws = await makeWorkspace("ctrlyoke-lineage-prune-safe-");
      const lineage = await repository.createLineage(ws, "wf", "Wf");
      const allocation = await publishRun(ws, lineage.workflowKey);

      await repository.pruneStaleStagingDirs(ws, lineage.workflowKey);

      await fs.access(allocation.runDir);
      await fs.access(WorkflowPaths.draftDir(ws, lineage.workflowKey));
    });
  });
});
