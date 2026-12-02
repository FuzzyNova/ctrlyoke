import * as fs from "fs";
import * as path from "path";
import * as crypto from "crypto";
import type {
  RunRef,
  WorkflowKey,
  WorkflowLineageDescriptor,
  WorkflowLineageCreationOptions,
  InlineCopyProvenance,
} from "../../types/CtrlYokeTypes";
import { isDeepStrictEqual } from "util";
import { isPriorContextRunSource } from "../../types/CtrlYokeTypes";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { withFileLock } from "../../utils/FileLockUtils";
import {
  renameWithTransientRetry,
  writeFileAtomic,
} from "../../utils/AtomicFileUtils";
import { getErrorMessage, hasErrnoCode } from "../../utils/ErrorUtils";
import {
  WORKTREE_EDIT_KINDS,
  NODE_ERROR_CODES,
} from "../../types/DashboardConstants";
import { assertDescriptorRevision } from "./RevisionPrecondition";
import {
  assertWritableSchema,
  CURRENT_SCHEMA_VERSIONS,
  PERSISTED_STORES,
} from "../../utils/PersistedSchemaGuard";
import { migrateToCurrent } from "../../utils/FormatMigrations";
import { removeRunDefinitionAnchors } from "../../utils/RunDefinitionAnchor";
import { TimelineRecorder } from "./TimelineRecorder";
import { selectorNamesLineage } from "./WorkflowRunSelector";
import { Log } from "../../utils/Log";
import { validateWorkflowSchedule } from "../../utils/WorkflowSchedule";

const DESCRIPTOR_SCHEMA_VERSION =
  CURRENT_SCHEMA_VERSIONS[PERSISTED_STORES.LINEAGE_DESCRIPTOR];
/** How long a `.creating-*` staging dir can go without a new write before `pruneStaleStagingDirs` removes it. */
const STALE_STAGING_DIR_MS = 5 * 60 * 1000;

export interface CreatedLineage {
  workflowKey: WorkflowKey;
  descriptor: WorkflowLineageDescriptor;
  draftFilePath: string;
}

export interface AllocatedRun {
  runRef: RunRef;
  runId: number;
  /** Hidden directory used while the three run artifacts are being written. */
  stagingRunDir: string;
  stagingRunFilePath: string;
  /** Final public directory. It does not exist until `finalizeAllocatedRun`. */
  runDir: string;
  runFilePath: string;
  /** Descriptor revision written while reserving this run ID. */
  reservationDescriptorRevision: number;
  /** True when this is the lineage's first-ever run (a draft is being promoted). */
  isFirstRun: boolean;
  /** The draft file path to remove after the caller finishes writing the new run's definition. */
  draftFilePathToRemove?: string;
}

export interface ResolvedChildLineage {
  workflowKey: WorkflowKey;
  /** True when this call allocated the lineage; false when it reused one. */
  created: boolean;
  descriptor: WorkflowLineageDescriptor;
}

export interface ChildLineageOptions {
  /** Hint for the new lineage's `WorkflowKey`. */
  nameHint: string;
  /** Display name for the new lineage's descriptor. */
  workflowName: string;
  originalFile?: string;
  isSystemGenerated?: boolean;
}

/** One hidden child lineage and the lineage whose index names it. */
export interface ChildLineageLink {
  workflowKey: WorkflowKey;
  parentWorkflowKey: WorkflowKey;
}

export interface DeletedRun {
  /** Run refs still present after the deletion, newest first. */
  remainingRunRefs: RunRef[];
  /** The descriptor revision after its repair write. */
  descriptorRevision: number;
}

/**
 * One of the two indexes a lineage descriptor keeps for hidden lineages that
 * travel with it: child lineages (`childLineages`/`parentLineage`) and test
 * lineages (`testRunLineages`/`testRunOf`). The table keeps their lookup,
 * back-link and publish rules in one place so both allocate identically.
 */
interface HiddenLineageIndex {
  kind: "child" | "test";
  entries(parent: WorkflowLineageDescriptor): { [key: string]: WorkflowKey };
  /** The index entry for `entryKey`; only an own property counts. */
  read(
    parent: WorkflowLineageDescriptor,
    entryKey: string
  ): WorkflowKey | undefined;
  /** `parent` with `entryKey` pointing at `childKey`. */
  publish(
    parent: WorkflowLineageDescriptor,
    entryKey: string,
    childKey: WorkflowKey
  ): WorkflowLineageDescriptor;
  /** True when the child's back-link names exactly this parent and entry. */
  backLinkNames(
    child: WorkflowLineageDescriptor,
    parentKey: WorkflowKey,
    entryKey: string
  ): boolean;
  /** The back-link written in the child's first descriptor write. */
  creationLink(
    parentKey: WorkflowKey,
    entryKey: string
  ): Pick<WorkflowLineageDescriptor, "parentLineage" | "testRunOf">;
  parentOf(child: WorkflowLineageDescriptor): WorkflowKey | undefined;
  entryKeyOf(child: WorkflowLineageDescriptor): string | undefined;
  deletedMessage(parentKey: WorkflowKey): string;
}

function readOwnEntry<T>(
  index: { [key: string]: T } | undefined,
  entryKey: string
): T | undefined {
  return Object.prototype.hasOwnProperty.call(index ?? {}, entryKey)
    ? index?.[entryKey]
    : undefined;
}

const HIDDEN_LINEAGE_INDEXES = {
  CHILD: {
    kind: "child",
    entries: (parent) => parent.childLineages ?? {},
    read: (parent, entryKey) => readOwnEntry(parent.childLineages, entryKey),
    publish: (parent, entryKey, childKey) => ({
      ...parent,
      childLineages: { ...parent.childLineages, [entryKey]: childKey },
    }),
    backLinkNames: (child, parentKey, entryKey) =>
      child.parentLineage?.workflowKey === parentKey &&
      child.parentLineage.stepKey === entryKey,
    creationLink: (parentKey, entryKey) => ({
      parentLineage: { workflowKey: parentKey, stepKey: entryKey },
    }),
    parentOf: (child) => child.parentLineage?.workflowKey,
    entryKeyOf: (child) => child.parentLineage?.stepKey,
    deletedMessage: (parentKey) =>
      `Workflow "${parentKey}" was deleted while its step was launching a child workflow`,
  },
  TEST: {
    kind: "test",
    entries: (parent) => parent.testRunLineages ?? {},
    read: (parent, entryKey) => readOwnEntry(parent.testRunLineages, entryKey),
    publish: (parent, entryKey, childKey) => ({
      ...parent,
      testRunLineages: { ...parent.testRunLineages, [entryKey]: childKey },
    }),
    backLinkNames: (child, parentKey, entryKey) =>
      child.testRunOf?.workflowKey === parentKey &&
      child.testRunOf.inlinePath === entryKey,
    creationLink: (parentKey, entryKey) => ({
      testRunOf: { workflowKey: parentKey, inlinePath: entryKey },
    }),
    parentOf: (child) => child.testRunOf?.workflowKey,
    entryKeyOf: (child) => child.testRunOf?.inlinePath,
    deletedMessage: (parentKey) =>
      `Workflow "${parentKey}" was deleted while its test run was starting`,
  },
} as const satisfies Record<string, HiddenLineageIndex>;

/**
 * Owns everything about a workflow lineage that has no pre-existing single owner: the
 * `workflow.json` descriptor, `WorkflowKey` allocation, and `RunRef` allocation/promotion.
 *
 * `WorkingFileManager` remains the only writer of run/draft `workflow.ctrlyoke.json` content;
 * `TimelineRecorder` remains the only writer of `manifest.json`/`events.jsonl`. This repository
 * only creates/renames directories and reads/writes the descriptor — it never writes those
 * other files' content itself.
 */
export class WorkflowLineageRepository {
  /**
   * Child lineages allocated (back-link written) whose parent index entry
   * failed to publish, keyed by parent + step. The next resolve adopts them
   * instead of allocating a duplicate. Process-local: a crash between the two
   * writes leaves an unreferenced hidden lineage, which is harmless.
   */
  private readonly unpublishedChildLineages = new Map<string, WorkflowKey>();

  /**
   * Allocates a new lineage: mints a `WorkflowKey` (exclusive directory create with
   * collision retry), writes the initial descriptor, and ensures the draft directory
   * exists. The draft's `workflow.ctrlyoke.json` content itself is written by the caller
   * through `WorkingFileManager`.
   */
  async createLineage(
    workspaceRoot: string,
    nameHint: string,
    workflowName: string,
    originalFile?: string,
    provenance?: {
      sourceWorkflowKey: WorkflowKey;
      sourceRunRef?: RunRef;
      sourceWorkflowName: string;
      variantCreatedAt: number;
    },
    options?: WorkflowLineageCreationOptions & {
      importedFrom?: WorkflowLineageDescriptor["importedFrom"];
      parentLineage?: WorkflowLineageDescriptor["parentLineage"];
      testRunOf?: WorkflowLineageDescriptor["testRunOf"];
    }
  ): Promise<CreatedLineage> {
    if (options?.existingWorkflowKey) {
      const workflowKey = options.existingWorkflowKey;
      const descriptor = await this.readDescriptor(workspaceRoot, workflowKey);
      if (descriptor.workflowKey !== workflowKey) {
        throw new Error(
          `Lineage descriptor key mismatch for workflow "${workflowKey}"`
        );
      }

      if (options.isSystemGenerated && !descriptor.isSystemGenerated) {
        await this.updateDescriptorMetadata(
          workspaceRoot,
          workflowKey,
          (current) => ({
            ...current,
            isSystemGenerated: true,
          })
        );
      }

      await fs.promises.mkdir(
        WorkflowPaths.draftDir(workspaceRoot, workflowKey),
        { recursive: true }
      );

      return {
        workflowKey,
        descriptor: await this.readDescriptor(workspaceRoot, workflowKey),
        draftFilePath: WorkflowPaths.draftFilePath(workspaceRoot, workflowKey),
      };
    }

    const workflowKey = await WorkflowPaths.allocateWorkflowKey(
      workspaceRoot,
      nameHint
    );

    const now = Date.now();
    const descriptor: WorkflowLineageDescriptor = {
      schemaVersion: DESCRIPTOR_SCHEMA_VERSION,
      workflowKey,
      workflowName,
      ...(originalFile ? { originalFile } : {}),
      ...(options?.isSystemGenerated ? { isSystemGenerated: true } : {}),
      ...(provenance ?? {}),
      ...(options?.importedFrom ? { importedFrom: options.importedFrom } : {}),
      ...(options?.parentLineage
        ? { parentLineage: options.parentLineage }
        : {}),
      ...(options?.testRunOf ? { testRunOf: options.testRunOf } : {}),
      isFavorite: false,
      createdAt: now,
      lastModifiedAt: now,
      nextRunId: 1,
      revision: 1,
    };

    await this.writeDescriptorDirect(workspaceRoot, workflowKey, descriptor);
    await fs.promises.mkdir(
      WorkflowPaths.draftDir(workspaceRoot, workflowKey),
      { recursive: true }
    );

    return {
      workflowKey,
      descriptor,
      draftFilePath: WorkflowPaths.draftFilePath(workspaceRoot, workflowKey),
    };
  }

  /**
   * Removes only a newly-created lineage that has not published a run. This is
   * used to roll back a failed draft write after `createLineage` allocated its
   * key; established lineages and any lineage with a run are never removed by
   * this method.
   */
  async removeIncompleteLineage(
    workspaceRoot: string,
    workflowKey: WorkflowKey
  ): Promise<void> {
    const descriptor = await this.readDescriptor(workspaceRoot, workflowKey);
    assertWritableSchema(
      PERSISTED_STORES.LINEAGE_DESCRIPTOR,
      descriptor,
      WorkflowPaths.descriptorPath(workspaceRoot, workflowKey)
    );
    if (descriptor.workflowKey !== workflowKey || descriptor.latestRunRef) {
      throw new Error(
        `Refusing to remove published lineage "${workflowKey}" during rollback`
      );
    }
    if ((await this.listRunRefs(workspaceRoot, workflowKey)).length > 0) {
      throw new Error(
        `Refusing to remove lineage "${workflowKey}" with published runs`
      );
    }
    await fs.promises.rm(WorkflowPaths.lineageDir(workspaceRoot, workflowKey), {
      recursive: true,
      force: true,
    });
    await removeRunDefinitionAnchors(workspaceRoot, workflowKey, [], {
      includeDraft: true,
    });
  }

  async readDescriptor(
    workspaceRoot: string,
    workflowKey: WorkflowKey
  ): Promise<WorkflowLineageDescriptor> {
    return this.readDescriptorFromPath(
      WorkflowPaths.descriptorPath(workspaceRoot, workflowKey)
    );
  }

  async readDescriptorFromPath(
    descriptorPath: string
  ): Promise<WorkflowLineageDescriptor> {
    const content = await fs.promises.readFile(descriptorPath, "utf8");
    const descriptor = migrateToCurrent(
      PERSISTED_STORES.LINEAGE_DESCRIPTOR,
      JSON.parse(content)
    ).doc as WorkflowLineageDescriptor;
    if (descriptor.schedule !== undefined) {
      const validation = validateWorkflowSchedule(descriptor.schedule);
      if (typeof validation === "string") {
        Log.warn(
          `Dropping invalid schedule from lineage descriptor ${descriptor.workflowKey}: ${validation}`
        );
        delete descriptor.schedule;
      } else {
        descriptor.schedule = validation;
      }
    }
    return descriptor;
  }

  /**
   * The lineage's display name for read-only consumers (history search's
   * indexer, its disk-scan fallback, and its deep rescan), with the same
   * fallback all three need: a lineage whose descriptor is missing or nameless
   * — a legacy run directory, or one being written right now — still has to
   * render as something, and its key minus the run timestamp suffix is that
   * something. Single-sourced here because three copies of the pair had
   * already drifted into existence.
   */
  async readWorkflowDisplayName(
    workspaceRoot: string,
    workflowKey: WorkflowKey
  ): Promise<string> {
    try {
      const descriptor = await this.readDescriptor(workspaceRoot, workflowKey);
      if (descriptor.workflowName?.trim().length > 0) {
        return descriptor.workflowName;
      }
    } catch {
      // Fall through to the key-derived name below.
    }
    return WorkflowPaths.workflowNameFromKey(workflowKey);
  }

  async tryReadDescriptor(
    workspaceRoot: string,
    workflowKey: WorkflowKey
  ): Promise<WorkflowLineageDescriptor | undefined> {
    try {
      return await this.readDescriptor(workspaceRoot, workflowKey);
    } catch {
      return undefined;
    }
  }

  /**
   * Reserves a RunRef and a monotonic display ID in a hidden staging directory.  The
   * public run directory and `latestRunRef` are deliberately not published here: callers
   * must first write workflow.json, manifest.json, and events.jsonl, then call
   * `finalizeAllocatedRun`.  This is what makes a promoted run atomically visible as a
   * complete three-artifact unit.
   *
   * `preferredRunRef` is a RunRef the caller already reserved the lineage's
   * runner lock under (a child launch reserves before it touches the lineage).
   * It is used exactly or the allocation fails: a different RunRef would leave
   * the lock naming a run that never exists.
   */
  async allocateRun(
    workspaceRoot: string,
    workflowKey: WorkflowKey,
    expectedDescriptorRevision?: number,
    preferredRunRef?: RunRef
  ): Promise<AllocatedRun> {
    const descriptorPath = WorkflowPaths.descriptorPath(
      workspaceRoot,
      workflowKey
    );

    return withFileLock(descriptorPath, async () => {
      const descriptor = await this.readDescriptor(workspaceRoot, workflowKey);
      assertWritableSchema(
        PERSISTED_STORES.LINEAGE_DESCRIPTOR,
        descriptor,
        descriptorPath
      );
      if (expectedDescriptorRevision !== undefined) {
        assertDescriptorRevision(
          expectedDescriptorRevision,
          descriptor.revision
        );
      }
      const isFirstRun = !descriptor.latestRunRef;

      const maxAttempts = preferredRunRef === undefined ? 25 : 1;
      let runRef: RunRef | undefined;
      let runDir = "";
      let stagingRunDir = "";
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        const candidate =
          preferredRunRef ?? WorkflowPaths.formatRunRef(Date.now() + attempt);
        const candidateDir = WorkflowPaths.runDir(
          workspaceRoot,
          workflowKey,
          candidate
        );
        try {
          await fs.promises.access(candidateDir);
          continue;
        } catch (error) {
          if (!hasErrnoCode(error, NODE_ERROR_CODES.ENOENT)) {
            throw error;
          }
        }
        try {
          const candidateStagingDir = WorkflowPaths.stagingRunDir(
            workspaceRoot,
            workflowKey,
            `${candidate}-${crypto.randomUUID()}`
          );
          await fs.promises.mkdir(candidateStagingDir);
          runRef = candidate;
          runDir = candidateDir;
          stagingRunDir = candidateStagingDir;
          break;
        } catch (error) {
          if (!hasErrnoCode(error, NODE_ERROR_CODES.EEXIST)) {
            throw error;
          }
        }
      }
      if (!runRef) {
        throw new Error(
          preferredRunRef === undefined
            ? `Failed to allocate a unique runRef for lineage "${workflowKey}" after ${maxAttempts} attempts`
            : `Reserved runRef ${preferredRunRef} already exists in lineage "${workflowKey}"`
        );
      }

      const runId = descriptor.nextRunId;
      const updatedDescriptor: WorkflowLineageDescriptor = {
        ...descriptor,
        nextRunId: descriptor.nextRunId + 1,
        lastModifiedAt: Date.now(),
        revision: descriptor.revision + 1,
      };
      await this.writeDescriptorDirect(
        workspaceRoot,
        workflowKey,
        updatedDescriptor
      );

      return {
        runRef,
        runId,
        runDir,
        stagingRunDir,
        stagingRunFilePath: path.join(
          stagingRunDir,
          WorkflowPaths.WORKING_FILE_NAME
        ),
        runFilePath: WorkflowPaths.runFilePath(
          workspaceRoot,
          workflowKey,
          runRef
        ),
        reservationDescriptorRevision: updatedDescriptor.revision,
        isFirstRun,
        draftFilePathToRemove: isFirstRun
          ? WorkflowPaths.draftFilePath(workspaceRoot, workflowKey)
          : undefined,
      };
    });
  }

  /**
   * Publishes a fully initialized staged run.  The final rename happens before the
   * descriptor hint is updated, so a crash can at worst leave an independently
   * discoverable complete run; it can never expose a partial one.
   */
  async finalizeAllocatedRun(
    workspaceRoot: string,
    workflowKey: WorkflowKey,
    allocation: AllocatedRun
  ): Promise<void> {
    const requiredFiles = [
      allocation.stagingRunFilePath,
      path.join(allocation.stagingRunDir, "manifest.json"),
      path.join(allocation.stagingRunDir, "events.jsonl"),
    ];
    for (const requiredFile of requiredFiles) {
      const stat = await fs.promises.lstat(requiredFile);
      if (!stat.isFile() || stat.isSymbolicLink()) {
        throw new Error("Cannot publish a run without all required artifacts");
      }
    }

    const descriptorPath = WorkflowPaths.descriptorPath(
      workspaceRoot,
      workflowKey
    );
    await withFileLock(descriptorPath, async () => {
      const descriptor = await this.readDescriptor(workspaceRoot, workflowKey);
      assertWritableSchema(
        PERSISTED_STORES.LINEAGE_DESCRIPTOR,
        descriptor,
        descriptorPath
      );
      if (descriptor.revision !== allocation.reservationDescriptorRevision) {
        throw new Error(
          `Descriptor revision conflict while publishing run: expected ${allocation.reservationDescriptorRevision}, found ${descriptor.revision}`
        );
      }
      try {
        await fs.promises.lstat(allocation.runDir);
        throw new Error(
          `Run ref collision while publishing ${allocation.runRef}`
        );
      } catch (error) {
        if (!hasErrnoCode(error, NODE_ERROR_CODES.ENOENT)) {
          throw error;
        }
      }
      try {
        // A directory rename, but the same Windows sharing failures apply: the
        // staging directory's files were just written, so a scanner can still
        // be holding one when this publishes.
        await renameWithTransientRetry(
          allocation.stagingRunDir,
          allocation.runDir
        );
      } catch (error) {
        if (hasErrnoCode(error, NODE_ERROR_CODES.EEXIST)) {
          throw new Error(
            `Run ref collision while publishing ${allocation.runRef}`
          );
        }
        throw error;
      }
      await this.writeDescriptorDirect(workspaceRoot, workflowKey, {
        ...descriptor,
        latestRunRef: allocation.runRef,
        lastModifiedAt: Date.now(),
        // Allocation already advanced the optimistic revision while reserving the
        // monotonic run ID. Publishing completes that same transaction; exposing a
        // second revision would invalidate a client that only observed one run create.
        revision: descriptor.revision,
      });
    });
  }

  /**
   * Removes one promoted run while holding the lineage metadata lock and repairs
   * the descriptor's cache-like latest-run hint. Callers supply every run that
   * is temporarily in use by their operation; the durable pending-rewind target
   * is always protected here as well.
   *
   * `removeRunDir` decides where the directory goes. User deletes pass one that
   * moves it into Recently deleted (`HistoryTrashBatch.moveRunDir`); retention
   * pruning keeps the default, a permanent delete that also drops the run's
   * definition anchor. It must fail with ENOENT when the directory is missing.
   */
  async deleteRun(
    workspaceRoot: string,
    workflowKey: WorkflowKey,
    runRef: RunRef,
    protectedRunRefs: ReadonlySet<RunRef> = new Set(),
    removeRunDir: (runDir: string) => Promise<void> = async (runDir) => {
      await fs.promises.rm(runDir, { recursive: true, force: false });
      // The run is already gone; a leftover anchor must not stop the
      // descriptor repair below.
      await removeRunDefinitionAnchors(workspaceRoot, workflowKey, [
        runRef,
      ]).catch((error: unknown) =>
        // console.warn (not Log) — this module is imported by mcp-server.ts, which has no vscode logging infrastructure.
        console.warn(
          `[WorkflowLineageRepository] Failed to remove definition anchor for ${workflowKey}/${runRef}: ${getErrorMessage(error)}`
        )
      );
    }
  ): Promise<DeletedRun> {
    const descriptorPath = WorkflowPaths.descriptorPath(
      workspaceRoot,
      workflowKey
    );
    return withFileLock(descriptorPath, async () => {
      const descriptor = await this.readDescriptor(workspaceRoot, workflowKey);
      assertWritableSchema(
        PERSISTED_STORES.LINEAGE_DESCRIPTOR,
        descriptor,
        descriptorPath
      );
      const protectedByPendingRewind =
        descriptor.pendingEdit?.kind === WORKTREE_EDIT_KINDS.REWIND &&
        descriptor.pendingEdit.runRef === runRef;
      if (protectedByPendingRewind || protectedRunRefs.has(runRef)) {
        throw new Error("Cannot delete a protected run");
      }
      if (
        await this.isReferencedAsPriorContext(
          workspaceRoot,
          workflowKey,
          descriptor.workflowName,
          descriptor,
          runRef
        )
      ) {
        throw new Error(
          "Cannot delete a run that is selected as prior context by another workflow"
        );
      }

      const runDir = WorkflowPaths.runDir(workspaceRoot, workflowKey, runRef);
      try {
        await removeRunDir(runDir);
      } catch (error) {
        if (!hasErrnoCode(error, NODE_ERROR_CODES.ENOENT)) {
          throw error;
        }
        throw new Error(
          `Run ${runRef} does not exist for workflow ${workflowKey}`
        );
      }

      const remainingRunRefs = await this.listRunRefs(
        workspaceRoot,
        workflowKey
      );
      const latestRunRef = remainingRunRefs[0];
      const updated: WorkflowLineageDescriptor = {
        ...descriptor,
        latestRunRef,
        lastModifiedAt: Date.now(),
        revision: descriptor.revision + 1,
      };
      await this.writeDescriptorDirect(workspaceRoot, workflowKey, updated);
      return { remainingRunRefs, descriptorRevision: updated.revision };
    });
  }

  /**
   * Puts restored run directories back into a lineage while holding its
   * descriptor lock, then repairs the descriptor: `latestRunRef` is recomputed
   * and `nextRunId` is raised past every restored run's ID so a later run can
   * never reuse one. A lineage whose descriptor is gone (it was deleted after
   * the runs were) gets a fresh minimal one named `workflowName`.
   *
   * `moveIn` performs the moves and returns the restored runs' display IDs.
   */
  async restoreRuns(
    workspaceRoot: string,
    workflowKey: WorkflowKey,
    workflowName: string,
    moveIn: (lineageDir: string) => Promise<number[]>,
    fallbackDescriptor?: WorkflowLineageDescriptor
  ): Promise<void> {
    const lineageDir = WorkflowPaths.lineageDir(workspaceRoot, workflowKey);
    await fs.promises.mkdir(lineageDir, { recursive: true });
    const descriptorPath = WorkflowPaths.descriptorPath(
      workspaceRoot,
      workflowKey
    );
    await withFileLock(descriptorPath, async () => {
      const existing = await this.tryReadDescriptor(workspaceRoot, workflowKey);
      if (existing) {
        assertWritableSchema(
          PERSISTED_STORES.LINEAGE_DESCRIPTOR,
          existing,
          descriptorPath
        );
      }
      const restoredRunIds = await moveIn(lineageDir);
      const latestRunRef = (
        await this.listRunRefs(workspaceRoot, workflowKey)
      )[0];
      const minimumNextRunId = Math.max(0, ...restoredRunIds) + 1;
      const now = Date.now();
      // A single-run restore can synthesize this exact minimal descriptor before
      // a whole-lineage restore arrives. In that one case, the trashed descriptor
      // is the only copy of its original metadata. Any descriptor with later edits
      // or additional metadata is treated as live and remains the base.
      const synthesizedDescriptor =
        existing !== undefined &&
        fallbackDescriptor !== undefined &&
        existing.revision === 1 &&
        existing.createdAt === existing.lastModifiedAt &&
        !existing.isFavorite &&
        existing.originalFile === undefined &&
        existing.isSystemGenerated === undefined &&
        existing.sourceWorkflowKey === undefined &&
        existing.sourceRunRef === undefined &&
        existing.sourceWorkflowName === undefined &&
        existing.variantCreatedAt === undefined &&
        existing.pendingEdit === undefined;
      const base = synthesizedDescriptor ? fallbackDescriptor : existing;
      const descriptor: WorkflowLineageDescriptor = base
        ? {
            ...base,
            latestRunRef,
            nextRunId: Math.max(
              existing?.nextRunId ?? 0,
              base.nextRunId,
              minimumNextRunId
            ),
            lastModifiedAt: now,
            revision: (existing?.revision ?? base.revision) + 1,
          }
        : {
            schemaVersion: DESCRIPTOR_SCHEMA_VERSION,
            workflowKey,
            workflowName,
            isFavorite: false,
            createdAt: now,
            lastModifiedAt: now,
            ...(latestRunRef ? { latestRunRef } : {}),
            nextRunId: minimumNextRunId,
            revision: 1,
          };
      await this.writeDescriptorDirect(workspaceRoot, workflowKey, descriptor);
    });
  }

  /**
   * Returns the child lineage for `(parentWorkflowKey, stepKey)`, allocating it
   * on first use. The whole lookup/allocate/publish sequence runs under the
   * parent descriptor's lock, which is the outermost lock: nothing here takes a
   * parent lock while holding a child's, and the child is written without a lock.
   *
   * An index entry is trusted only when the child descriptor exists and its
   * `parentLineage` names this parent and step. Anything else (missing
   * directory, mismatched back-link) allocates fresh and overwrites the entry;
   * it never adopts another lineage. A child allocated by an earlier call whose
   * index publish failed is adopted rather than duplicated.
   */
  async resolveChildLineage(
    workspaceRoot: string,
    parentWorkflowKey: WorkflowKey,
    stepKey: string,
    options: ChildLineageOptions
  ): Promise<ResolvedChildLineage> {
    return this.resolveIndexedLineage(
      workspaceRoot,
      parentWorkflowKey,
      HIDDEN_LINEAGE_INDEXES.CHILD,
      stepKey,
      options
    );
  }

  /**
   * Returns the test lineage of `rootWorkflowKey`'s inline workflow at
   * `inlinePathKey` (I4), allocating it on first use. Same protocol as
   * {@link resolveChildLineage}, over `testRunLineages` and the `testRunOf`
   * back-link. The root may itself be a child lineage.
   */
  async resolveTestLineage(
    workspaceRoot: string,
    rootWorkflowKey: WorkflowKey,
    inlinePathKey: string,
    options: ChildLineageOptions
  ): Promise<ResolvedChildLineage> {
    return this.resolveIndexedLineage(
      workspaceRoot,
      rootWorkflowKey,
      HIDDEN_LINEAGE_INDEXES.TEST,
      inlinePathKey,
      options
    );
  }

  /**
   * The shared lookup-or-allocate for both hidden-lineage indexes. Lock order,
   * back-link check, index publication without a `revision` bump and the
   * process-local recovery of an unpublished allocation are identical for both.
   */
  private async resolveIndexedLineage(
    workspaceRoot: string,
    parentWorkflowKey: WorkflowKey,
    index: HiddenLineageIndex,
    entryKey: string,
    options: ChildLineageOptions
  ): Promise<ResolvedChildLineage> {
    const parentDescriptorPath = WorkflowPaths.descriptorPath(
      workspaceRoot,
      parentWorkflowKey
    );
    const pendingKey = JSON.stringify([
      workspaceRoot,
      parentWorkflowKey,
      index.kind,
      entryKey,
    ]);
    const isBackLinked = (
      child: WorkflowLineageDescriptor | undefined,
      childKey: WorkflowKey
    ): child is WorkflowLineageDescriptor =>
      child !== undefined &&
      child.workflowKey === childKey &&
      index.backLinkNames(child, parentWorkflowKey, entryKey);

    return withFileLock(parentDescriptorPath, async () => {
      const parent = await this.readDescriptor(
        workspaceRoot,
        parentWorkflowKey
      );
      assertWritableSchema(
        PERSISTED_STORES.LINEAGE_DESCRIPTOR,
        parent,
        parentDescriptorPath
      );

      const indexed = index.read(parent, entryKey);
      if (indexed !== undefined) {
        const child = await this.tryReadDescriptor(workspaceRoot, indexed);
        if (isBackLinked(child, indexed)) {
          this.unpublishedChildLineages.delete(pendingKey);
          return { workflowKey: indexed, created: false, descriptor: child };
        }
      }

      let childKey: WorkflowKey | undefined;
      let child: WorkflowLineageDescriptor | undefined;
      let created = true;
      const pending = this.unpublishedChildLineages.get(pendingKey);
      if (pending !== undefined) {
        const candidate = await this.tryReadDescriptor(workspaceRoot, pending);
        if (isBackLinked(candidate, pending)) {
          childKey = pending;
          child = candidate;
        }
        // Whether adopted or stale, the record has served its purpose.
        this.unpublishedChildLineages.delete(pendingKey);
      }
      if (childKey === undefined || child === undefined) {
        const allocated = await this.createLineage(
          workspaceRoot,
          options.nameHint,
          options.workflowName,
          options.originalFile,
          undefined,
          {
            isSystemGenerated: options.isSystemGenerated,
            ...index.creationLink(parentWorkflowKey, entryKey),
          }
        );
        childKey = allocated.workflowKey;
        child = allocated.descriptor;
        created = true;
      } else {
        created = false;
      }

      this.unpublishedChildLineages.set(pendingKey, childKey);
      // An index publish is metadata: keep `revision` so client descriptor
      // snapshots are not invalidated by a child launch. It never recreates
      // the parent's directory: a parent moved to Recently deleted mid-launch
      // fails the launch instead of reappearing as a half-trashed lineage.
      try {
        await this.writeDescriptorDirect(
          workspaceRoot,
          parentWorkflowKey,
          {
            ...index.publish(parent, entryKey, childKey),
            lastModifiedAt: Date.now(),
            revision: parent.revision,
          },
          false
        );
      } catch (error) {
        if (hasErrnoCode(error, NODE_ERROR_CODES.ENOENT)) {
          this.unpublishedChildLineages.delete(pendingKey);
          if (created) {
            await this.removeIncompleteLineage(workspaceRoot, childKey).catch(
              () => undefined
            );
          }
          throw new Error(index.deletedMessage(parentWorkflowKey));
        }
        throw error;
      }
      this.unpublishedChildLineages.delete(pendingKey);
      return { workflowKey: childKey, created, descriptor: child };
    });
  }

  /**
   * Every hidden lineage under `rootKey` (child lineages and test lineages),
   * recursively, parents before their children. An index entry is followed
   * only when the descriptor exists and its back-link names that parent and
   * entry; a missing or mismatched one is skipped, never adopted. Read-only
   * and cycle-safe.
   */
  async collectChildLineages(
    workspaceRoot: string,
    rootKey: WorkflowKey
  ): Promise<ChildLineageLink[]> {
    const found: ChildLineageLink[] = [];
    const seen = new Set<WorkflowKey>([rootKey]);
    const visit = async (parentKey: WorkflowKey): Promise<void> => {
      const parent = await this.tryReadDescriptor(workspaceRoot, parentKey);
      if (!parent) return;
      for (const index of Object.values(HIDDEN_LINEAGE_INDEXES)) {
        for (const [entryKey, childKey] of Object.entries(
          index.entries(parent)
        )) {
          if (seen.has(childKey)) continue;
          const child = await this.tryReadDescriptor(workspaceRoot, childKey);
          if (
            child?.workflowKey !== childKey ||
            !index.backLinkNames(child, parentKey, entryKey)
          ) {
            continue;
          }
          seen.add(childKey);
          found.push({ workflowKey: childKey, parentWorkflowKey: parentKey });
          await visit(childKey);
        }
      }
    };
    await visit(rootKey);
    return found;
  }

  /**
   * Like {@link collectChildLineages}, but taken under `rootKey`'s descriptor
   * lock (the lock `resolveChildLineage` uses), so no launch can allocate a
   * new child into the tree while the caller inspects it. The caller must not
   * hold the lock while it moves the lineage: the lock file lives inside it.
   */
  async collectChildLineagesLocked(
    workspaceRoot: string,
    rootKey: WorkflowKey
  ): Promise<ChildLineageLink[]> {
    if (!(await this.tryReadDescriptor(workspaceRoot, rootKey))) return [];
    return withFileLock(
      WorkflowPaths.descriptorPath(workspaceRoot, rootKey),
      () => this.collectChildLineages(workspaceRoot, rootKey)
    );
  }

  /**
   * True when `key` is a hidden child that its parent's index still names,
   * so it travels with that parent instead of standing alone.
   */
  async isIndexedChildLineage(
    workspaceRoot: string,
    key: WorkflowKey
  ): Promise<boolean> {
    return this.isIndexedLineage(
      workspaceRoot,
      key,
      HIDDEN_LINEAGE_INDEXES.CHILD
    );
  }

  /**
   * True when `key` is a test lineage (I4) that its root's `testRunLineages`
   * still names. Such a lineage is never listed on its own.
   */
  async isIndexedTestLineage(
    workspaceRoot: string,
    key: WorkflowKey
  ): Promise<boolean> {
    return this.isIndexedLineage(
      workspaceRoot,
      key,
      HIDDEN_LINEAGE_INDEXES.TEST
    );
  }

  /** True for either kind of indexed hidden lineage: it travels with its parent. */
  async isIndexedHiddenLineage(
    workspaceRoot: string,
    key: WorkflowKey
  ): Promise<boolean> {
    return (
      (await this.isIndexedChildLineage(workspaceRoot, key)) ||
      (await this.isIndexedTestLineage(workspaceRoot, key))
    );
  }

  private async isIndexedLineage(
    workspaceRoot: string,
    key: WorkflowKey,
    index: HiddenLineageIndex
  ): Promise<boolean> {
    const child = await this.tryReadDescriptor(workspaceRoot, key);
    const parentKey = child && index.parentOf(child);
    if (!child || !parentKey || parentKey === key) return false;
    const parent = await this.tryReadDescriptor(workspaceRoot, parentKey);
    const entryKey = index.entryKeyOf(child);
    return (
      parent !== undefined &&
      entryKey !== undefined &&
      index.read(parent, entryKey) === key
    );
  }

  /**
   * Records (or, with `undefined`, removes) where the inline workflow at
   * `inlinePathKey` was copied from (I6). A metadata write under the
   * descriptor lock: `revision` is kept so client descriptor snapshots are not
   * invalidated, and an unchanged record writes nothing. Never recreates a
   * lineage directory that was moved to Recently deleted.
   * @returns whether the descriptor changed.
   */
  async setInlineCopySource(
    workspaceRoot: string,
    workflowKey: WorkflowKey,
    inlinePathKey: string,
    provenance: InlineCopyProvenance | undefined
  ): Promise<boolean> {
    const descriptorPath = WorkflowPaths.descriptorPath(
      workspaceRoot,
      workflowKey
    );
    return withFileLock(descriptorPath, async () => {
      const descriptor = await this.readDescriptor(workspaceRoot, workflowKey);
      assertWritableSchema(
        PERSISTED_STORES.LINEAGE_DESCRIPTOR,
        descriptor,
        descriptorPath
      );
      const current = readOwnEntry(descriptor.inlineCopySources, inlinePathKey);
      if (isDeepStrictEqual(current, provenance)) return false;
      const { [inlinePathKey]: _removed, ...rest } =
        descriptor.inlineCopySources ?? {};
      const inlineCopySources = provenance
        ? { ...rest, [inlinePathKey]: provenance }
        : rest;
      const { inlineCopySources: _previous, ...withoutSources } = descriptor;
      await this.writeDescriptorDirect(
        workspaceRoot,
        workflowKey,
        {
          ...withoutSources,
          ...(Object.keys(inlineCopySources).length > 0
            ? { inlineCopySources }
            : {}),
          lastModifiedAt: Date.now(),
          revision: descriptor.revision,
        },
        false
      );
      return true;
    });
  }

  /** Marks `isFavorite` and/or bumps `lastModifiedAt` without allocating anything. */
  async updateDescriptor(
    workspaceRoot: string,
    workflowKey: WorkflowKey,
    mutate: (descriptor: WorkflowLineageDescriptor) => WorkflowLineageDescriptor
  ): Promise<WorkflowLineageDescriptor> {
    const descriptorPath = WorkflowPaths.descriptorPath(
      workspaceRoot,
      workflowKey
    );
    return withFileLock(descriptorPath, async () => {
      const descriptor = await this.readDescriptor(workspaceRoot, workflowKey);
      assertWritableSchema(
        PERSISTED_STORES.LINEAGE_DESCRIPTOR,
        descriptor,
        descriptorPath
      );
      const updated: WorkflowLineageDescriptor = {
        ...mutate(descriptor),
        lastModifiedAt: Date.now(),
        revision: descriptor.revision + 1,
      };
      await this.writeDescriptorDirect(workspaceRoot, workflowKey, updated);
      return updated;
    });
  }

  /** Updates lineage display metadata without invalidating descriptor snapshots. */
  async updateDescriptorMetadata(
    workspaceRoot: string,
    workflowKey: WorkflowKey,
    mutate: (descriptor: WorkflowLineageDescriptor) => WorkflowLineageDescriptor
  ): Promise<WorkflowLineageDescriptor> {
    const descriptorPath = WorkflowPaths.descriptorPath(
      workspaceRoot,
      workflowKey
    );
    return withFileLock(descriptorPath, async () => {
      const descriptor = await this.readDescriptor(workspaceRoot, workflowKey);
      assertWritableSchema(
        PERSISTED_STORES.LINEAGE_DESCRIPTOR,
        descriptor,
        descriptorPath
      );
      const updated: WorkflowLineageDescriptor = {
        ...mutate(descriptor),
        lastModifiedAt: Date.now(),
        revision: descriptor.revision,
      };
      await this.writeDescriptorDirect(workspaceRoot, workflowKey, updated);
      return updated;
    });
  }

  /**
   * Runs a short lineage mutation while holding the descriptor lock. The caller may
   * persist a coupled working-file change in `mutate`; this repository remains the
   * sole descriptor writer. `expectedRevision` makes client-side descriptor views
   * optimistic rather than silently overwriting another client's draft preparation.
   */
  async mutateDescriptorAtRevision<T>(
    workspaceRoot: string,
    workflowKey: WorkflowKey,
    expectedRevision: number,
    mutate: (
      descriptor: WorkflowLineageDescriptor
    ) => Promise<{ value: T; descriptor: WorkflowLineageDescriptor }>
  ): Promise<T> {
    const descriptorPath = WorkflowPaths.descriptorPath(
      workspaceRoot,
      workflowKey
    );
    return withFileLock(descriptorPath, async () => {
      const descriptor = await this.readDescriptor(workspaceRoot, workflowKey);
      assertWritableSchema(
        PERSISTED_STORES.LINEAGE_DESCRIPTOR,
        descriptor,
        descriptorPath
      );
      assertDescriptorRevision(expectedRevision, descriptor.revision);
      const result = await mutate(descriptor);
      const updated = {
        ...result.descriptor,
        lastModifiedAt: Date.now(),
        revision: descriptor.revision + 1,
      };
      await this.writeDescriptorDirect(workspaceRoot, workflowKey, updated);
      return result.value;
    });
  }

  /** Lists every valid lineage directory's `WorkflowKey` directly under run storage. */
  async listLineageKeys(workspaceRoot: string): Promise<WorkflowKey[]> {
    const root = WorkflowPaths.runsRoot(workspaceRoot);
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(root, { withFileTypes: true });
    } catch {
      return [];
    }
    return entries
      .filter((entry) => WorkflowPaths.isLineageDirEntry(entry))
      .map((entry) => entry.name as WorkflowKey);
  }

  /** Lists valid promoted run directories newest first. */
  async listRunRefs(
    workspaceRoot: string,
    workflowKey: WorkflowKey
  ): Promise<RunRef[]> {
    try {
      const entries = await fs.promises.readdir(
        WorkflowPaths.lineageDir(workspaceRoot, workflowKey),
        { withFileTypes: true }
      );
      return entries
        .filter((entry) => WorkflowPaths.isRunDirEntry(entry))
        .map((entry) => entry.name as RunRef)
        .sort(
          (left, right) =>
            (WorkflowPaths.parseRunRefTimestamp(right) ?? 0) -
            (WorkflowPaths.parseRunRefTimestamp(left) ?? 0)
        );
    } catch {
      return [];
    }
  }

  /**
   * Removes `.creating-*` staging directories left behind when an `allocateRun` never
   * reached `finalizeAllocatedRun` (crash, disk full, a thrown validation error before
   * publishing) — otherwise they accumulate forever, since nothing else lists, counts,
   * or surfaces them. Only removes directories whose last write is older than
   * `STALE_STAGING_DIR_MS`, so this never races a legitimate in-flight allocation (which
   * normally publishes within milliseconds of creation).
   */
  async pruneStaleStagingDirs(
    workspaceRoot: string,
    workflowKey: WorkflowKey
  ): Promise<void> {
    const lineageDir = WorkflowPaths.lineageDir(workspaceRoot, workflowKey);
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(lineageDir, { withFileTypes: true });
    } catch {
      return;
    }
    const now = Date.now();
    for (const entry of entries) {
      if (!WorkflowPaths.isStagingDirEntry(entry)) {
        continue;
      }
      const dir = path.join(lineageDir, entry.name);
      try {
        const stat = await fs.promises.stat(dir);
        if (now - stat.mtimeMs < STALE_STAGING_DIR_MS) {
          continue;
        }
        await fs.promises.rm(dir, { recursive: true, force: true });
      } catch (error) {
        // console.warn (not Log) — this module is imported by mcp-server.ts, which has no vscode logging infrastructure.
        console.warn(
          `[WorkflowLineageRepository] Failed to prune stale staging dir ${dir}: ${getErrorMessage(error)}`
        );
      }
    }
  }

  /**
   * A source naming an exact run is a durable dependency. One without `run`
   * follows the latest completed run, so it pins none. A name selector counts
   * whenever it could name this lineage, even if it is ambiguous. Scan only
   * known working-file locations and never follow a link while deciding
   * whether deletion is safe.
   */
  private async isReferencedAsPriorContext(
    workspaceRoot: string,
    workflowKey: WorkflowKey,
    workflowName: string,
    hiddenLink: Pick<WorkflowLineageDescriptor, "parentLineage" | "testRunOf">,
    runRef: RunRef
  ): Promise<boolean> {
    let runId: number | undefined;
    try {
      runId = (
        await new TimelineRecorder().readManifest(
          WorkflowPaths.manifestPath(workspaceRoot, workflowKey, runRef)
        )
      ).runId;
    } catch {
      // Without a readable manifest only a RunRef selector can name the run.
    }
    const namesRun = (context: unknown): boolean =>
      isPriorContextRunSource(context) &&
      context.run !== undefined &&
      (context.run === runRef || context.run === runId) &&
      (context.workflow === workflowKey ||
        selectorNamesLineage(
          context.workflow,
          workflowKey,
          workflowName,
          hiddenLink
        ));

    for (const key of await this.listLineageKeys(workspaceRoot)) {
      const files = [WorkflowPaths.draftFilePath(workspaceRoot, key)];
      for (const candidate of await this.listRunRefs(workspaceRoot, key)) {
        files.push(WorkflowPaths.runFilePath(workspaceRoot, key, candidate));
        // A child run's own file can name a prior-context run too.
        for await (const child of WorkflowPaths.listChildRunDirs(
          WorkflowPaths.runDir(workspaceRoot, key, candidate)
        )) {
          files.push(path.join(child.dir, WorkflowPaths.WORKING_FILE_NAME));
        }
      }
      for (const filePath of files) {
        try {
          const stat = await fs.promises.lstat(filePath);
          if (!stat.isFile() || stat.isSymbolicLink()) continue;
          const parsed = migrateToCurrent(
            PERSISTED_STORES.RUN_FILE,
            JSON.parse(await fs.promises.readFile(filePath, "utf8"))
          ).doc as {
            priorContext?: unknown;
            steps?: Array<{ priorContext?: unknown }>;
            finalStep?: { priorContext?: unknown };
          };
          const contexts = [
            parsed.priorContext,
            ...(parsed.steps ?? []).map((step) => step.priorContext),
            parsed.finalStep?.priorContext,
          ];
          if (contexts.some(namesRun)) {
            return true;
          }
        } catch {
          // Malformed or concurrently removed files cannot authorize deletion.
        }
      }
    }
    return false;
  }

  protected async writeDescriptorDirect(
    workspaceRoot: string,
    workflowKey: WorkflowKey,
    descriptor: WorkflowLineageDescriptor,
    createDirectory: boolean = true
  ): Promise<void> {
    const descriptorPath = WorkflowPaths.descriptorPath(
      workspaceRoot,
      workflowKey
    );
    // Every update spreads the descriptor it read under the lock, so a newer
    // host's schemaVersion reaches here intact and is refused rather than
    // rewritten by a build that may not know its fields.
    assertWritableSchema(
      PERSISTED_STORES.LINEAGE_DESCRIPTOR,
      descriptor,
      descriptorPath
    );
    if (createDirectory) {
      await fs.promises.mkdir(path.dirname(descriptorPath), {
        recursive: true,
      });
    }
    try {
      await writeFileAtomic(
        descriptorPath,
        JSON.stringify(
          { ...descriptor, schemaVersion: DESCRIPTOR_SCHEMA_VERSION },
          null,
          2
        )
      );
    } catch (error) {
      // console.warn (not Log) — this module is imported by mcp-server.ts, which has no vscode logging infrastructure.
      console.warn(
        `[WorkflowLineageRepository] Failed to write descriptor for ${workflowKey}: ${getErrorMessage(error)}`
      );
      throw error;
    }
  }
}
