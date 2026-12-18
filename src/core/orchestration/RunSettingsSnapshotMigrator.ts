import type { WorkingFile } from "../../types/CtrlYokeTypes";
import { RUN_DEFINITION_INTEGRITY } from "../../types/DashboardConstants";
import type { RunAddress } from "../../types/SubWorkflowTypes";
import { expandStepPresetReferences } from "../../types/StepPresetLinks";
import { describeRunAddress } from "../../utils/ChildRunIdentity";
import { getErrorMessage } from "../../utils/ErrorUtils";
import { withFileLock } from "../../utils/FileLockUtils";
import { Log } from "../../utils/Log";
import {
  assertWritableSchema,
  PERSISTED_STORES,
} from "../../utils/PersistedSchemaGuard";
import {
  isUnanchoredSettingsSnapshotOnly,
  isUntrustedRunDefinition,
  restoreTrustedRunDefinition,
  verifyRunDefinitionFile,
} from "../../utils/RunDefinitionAnchor";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { ChildRunStore, withSettingsSnapshot } from "./ChildRunStore";
import { writeRunFileAtomic } from "./RunFileWriter";

/**
 * The write half of migrating a run tree a v0.13.0 ctrlyoke started
 * (editable running sub-workflow settings plan §6.1): the root run file gets
 * the settings snapshot `ChildRunStore.migratedSettingsSnapshotOf` builds, in
 * one anchored write of the root under its lock. The snapshot is part of the
 * anchored definition (`RunDefinitionAnchor`), so the write moves the anchor;
 * `definitionRevision` stays as it is, since nothing authored changed, and no
 * child manifest or anchor is touched. A writer that reads the tree after it
 * resolves against that stored snapshot from then on; a read-only consumer
 * builds the same snapshot in memory (`ChildRunStore.readRoot`) and writes
 * nothing.
 */

function rootAddressOf(address: RunAddress): RunAddress {
  return { workflowKey: address.workflowKey, runRef: address.runRef };
}

/**
 * `rootFile` with a settings snapshot, written to disk when it had none. The
 * caller holds the root run file's lock and read `rootFile` (verified,
 * trusted, linked steps expanded) under it, so it may go on to write a root
 * derived from the result.
 */
export async function migrateRootUnderLock(
  stateRoot: string,
  address: RunAddress,
  rootFile: WorkingFile,
  options: {
    /**
     * The file on disk holds a snapshot its anchor does not cover, and
     * `rootFile` is the trusted definition with it dropped: replace it.
     */
    replaceUnanchoredSnapshot?: boolean;
  } = {}
): Promise<WorkingFile> {
  if (rootFile._runtime?.settingsSnapshot) return rootFile;
  const rootAddress = rootAddressOf(address);
  const migrated = withSettingsSnapshot(
    rootFile,
    await ChildRunStore.migratedSettingsSnapshotOf(
      stateRoot,
      rootAddress,
      rootFile
    )
  );
  await writeRunFileAtomic(
    WorkflowPaths.runStatePath(stateRoot, rootAddress),
    migrated,
    { overwriteChangedDefinition: options.replaceUnanchoredSnapshot === true }
  );
  Log.info(
    `[RunSettingsSnapshotMigrator] Recorded a settings snapshot for run ${describeRunAddress(rootAddress)}, started by an earlier ctrlyoke`
  );
  return migrated;
}

/**
 * Give the root run of `address`'s tree its settings snapshot, once: the call
 * a writable load of the tree makes (opening a run, continuing it, launching
 * a child). A root that already has one costs a cached read. Writes nothing
 * for a root that is missing, changed outside ctrlyoke (anchoring it would
 * accept the change), or written by a newer ctrlyoke (read-only). Returns
 * whether it wrote.
 *
 * One outside change is repaired here instead of left for review: a snapshot
 * the anchor does not cover on an otherwise trusted root
 * (`isUnanchoredSettingsSnapshotOnly`). Development builds of this feature
 * wrote snapshots before they were anchored; an outside writer adding one to
 * an older root looks the same. Either way the snapshot is not believed: it
 * is dropped with the rest of the restore and a migrated one is recorded in
 * its place, so such a root loads normally from then on.
 */
export async function ensureRunSettingsSnapshot(
  stateRoot: string,
  address: RunAddress
): Promise<boolean> {
  const rootAddress = rootAddressOf(address);
  const cached = await ChildRunStore.readRoot(stateRoot, rootAddress);
  // Trusted with a snapshot: done. Untrusted without one: a real outside
  // change, left for review. Untrusted with one may be the repairable case.
  if (cached.settingsSnapshotRecorded === !cached.untrusted) return false;
  const rootPath = WorkflowPaths.runStatePath(stateRoot, rootAddress);
  return withFileLock(rootPath, async () => {
    const verified = await verifyRunDefinitionFile(rootPath);
    if (!verified) return false;
    const { verdict } = verified;
    const replaceUnanchoredSnapshot = isUnanchoredSettingsSnapshotOnly(
      verdict,
      verified.workingFile
    );
    if (isUntrustedRunDefinition(verdict) && !replaceUnanchoredSnapshot) {
      return false;
    }
    const rootFile = expandStepPresetReferences(
      verdict.status === RUN_DEFINITION_INTEGRITY.CHANGED_OUTSIDE
        ? restoreTrustedRunDefinition(verified.workingFile, verdict.anchor)
        : verified.workingFile
    );
    assertWritableSchema(
      PERSISTED_STORES.RUN_FILE,
      rootFile._runtime,
      rootPath
    );
    if (rootFile._runtime?.settingsSnapshot) return false;
    await migrateRootUnderLock(stateRoot, rootAddress, rootFile, {
      replaceUnanchoredSnapshot,
    });
    return true;
  });
}

/**
 * {@link ensureRunSettingsSnapshot} for a load that must not fail on it: a
 * root that cannot be migrated is logged and read with its in-memory snapshot.
 */
export async function tryEnsureRunSettingsSnapshot(
  stateRoot: string,
  address: RunAddress
): Promise<void> {
  try {
    await ensureRunSettingsSnapshot(stateRoot, address);
  } catch (error) {
    Log.debug(
      `[RunSettingsSnapshotMigrator] Run ${describeRunAddress(rootAddressOf(address))} keeps its in-memory settings snapshot: ${getErrorMessage(error)}`
    );
  }
}
