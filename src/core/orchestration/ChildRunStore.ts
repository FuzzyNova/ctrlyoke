import { expandStepPresetReferences } from "../../types/StepPresetLinks";
import { BoundedLruCache } from "../../utils/BoundedLruCache";
import { Log } from "../../utils/Log";
import * as fs from "fs/promises";
import * as crypto from "crypto";
import type {
  PromptFile,
  SubWorkflowStep,
  WorkflowStep,
  WorkingFile,
  WorkingFileRuntime,
} from "../../types/CtrlYokeTypes";
import { isSubWorkflowStep } from "../../types/CtrlYokeTypes";
import {
  ACTIVE_EXECUTION_STATES,
  EXECUTION_STATES,
  INLINE_CHILD_RUN_NOTICES,
  INITIAL_TIMELINE_REVISION,
  NODE_ERROR_CODES,
  STEP_KEY_FORMAT,
  type InlineChildRunNotice,
} from "../../types/DashboardConstants";
import type {
  ChildDefinitionInputs,
  ChildDefinitionSeed,
  ChildRunAddress,
  ChildRunLaunchContext,
  ChildRunState,
  RunAddress,
} from "../../types/SubWorkflowTypes";
import {
  parseChildRunSegment,
  resolveChildSegmentStep,
} from "../../utils/ChildRunSelector";
import {
  childAddressOf,
  describeRunAddress,
} from "../../utils/ChildRunIdentity";
import { getErrorMessage, hasErrnoCode } from "../../utils/ErrorUtils";
import {
  isNewerSchemaVersion,
  PERSISTED_STORES,
  readSchemaVersion,
} from "../../utils/PersistedSchemaGuard";
import {
  isUntrustedRunDefinition,
  runDefinitionHashOf,
  verifyRunDefinitionFile,
} from "../../utils/RunDefinitionAnchor";
import { stableStringify } from "../../utils/StableJson";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import {
  resolveChildChain,
  resolveChildLevel,
} from "../ChildDefinitionResolver";
import type {
  RunSettingsSnapshot,
  SettingsDefaultsSource,
} from "../../types/RunSettingsSnapshot";
import {
  migrateRunSettingsSnapshot,
  type RecordedChildSettings,
} from "../RunSettingsSnapshotMigration";
import { workflowPropertiesOf } from "../SettingsDefaults";
import {
  LIVE_SETTINGS_SOURCE,
  SnapshotSettingsSource,
} from "./SettingsDefaultsSources";
import {
  buildChildDefinitionBase,
  CHILD_DEFINITION_BUILDER_VERSION,
  childDefinitionOfSnapshot,
  joinChildRun,
} from "../ChildDefinitionBuilder";
import {
  stripInlineIdentities,
  withInlineDefinitionIdentities,
} from "../InlineIdentity";
import {
  projectInlineDefinition,
  wrapperBodyOf,
  withWrapperBody,
} from "../InlineProjection";
import { SUB_WORKFLOW_SOURCE_KINDS } from "../../types/SubWorkflowTypes";
import { readWorkingFileFromDisk } from "./RunFileReader";
import { withFileLock } from "../../utils/FileLockUtils";
import { settleInterruptedRun } from "../../utils/InterruptedRunSettlement";
import { readJsonIfPresent, writeChildRunStateFile } from "./ChildRunStateFile";
import { readVerifiedLaunchContext } from "./RunLaunchContextReader";
import { TimelineRecorder } from "./TimelineRecorder";
import {
  TIMELINE_EVENT_TYPES,
  type WorkflowDefinitionSnapshot,
  type WorkflowRunManifest,
} from "../../types/WorkflowTimelineTypes";

/**
 * A child run as its readers see it (design §5.1). For a joined child the
 * definition is rebuilt from the root run file's wrapper and the launch
 * record, and the runtime comes from `run.json`. Missing or unreadable state
 * is an unreadable child; no child definition file is read.
 */
export interface JoinedChildRun {
  workingFile: WorkingFile;
  /** The root run file's `definitionRevision`. */
  rootRevision: number;
  launch?: ChildRunLaunchContext;
  /** The editable settings come from the wrapper, before inheritance and defaults. */
  authoredDefinition?: PromptFile;
  /**
   * Every level's launch context verified with its hash and carrying
   * `definitionInputs`, and the root file trusted (§3.4). Only a trusted
   * child may be continued or mutated.
   */
  trusted: boolean;
  /** Why the child is untrusted. */
  reason?: string;
  /** A joined child whose wrapper is gone from its parent (§4.2): read-only. */
  orphaned?: true;
  /** What to tell the user about an orphaned child. */
  notice?: InlineChildRunNotice;
  /**
   * The child's own timeline revision (§5.5), from its `run.json`: what its
   * attempts record, independent of the root revision. Set for a trusted
   * joined child.
   */
  timelineRevision?: number;
}

/** What a parent run records of its steps (see {@link ChildRunStore.readParentStepRecords}). */
export interface ParentStepRecords {
  readonly steps: readonly { readonly _runtime?: WorkflowStep["_runtime"] }[];
  readonly finalStep?: { readonly _runtime?: WorkflowStep["_runtime"] };
}

/** One level of a joined child's chain, outermost first. */
export interface ChildChainLevel {
  readonly address: ChildRunAddress;
  readonly launch: ChildRunLaunchContext;
  readonly inputs: ChildDefinitionInputs;
  /** The wrapper as its container holds it, ids filled at every depth. */
  readonly wrapper: SubWorkflowStep;
  /** The wrapper's segment in an inline path: its step id, or `finalStep`. */
  readonly pathSegment: string;
  /** The definition this level resolves to (`rebuildChildChain`). */
  readonly definition: PromptFile;
}

/** A child's launch contexts by level, read and verified (strict when joined). */
export interface ChildLaunchChain {
  readonly levels: readonly {
    readonly address: ChildRunAddress;
    readonly launch?: ChildRunLaunchContext;
    /** The manifest claims `definitionInputs`. */
    readonly claimsJoined: boolean;
    /** Why the claim is not believed, when it is not. */
    readonly rejection?: string;
  }[];
}

/**
 * A level's manifest could not be read. Addressed reads fail with this cause;
 * listings skip the unreadable child and warn.
 */
export class ChildManifestUnreadableError extends Error {}

const ORPHANED_REASON = "its wrapper is missing from the parent run";

/** Whether a definition snapshot keeps its steps' stable ids. */
function hasStepIds(snapshot: WorkflowDefinitionSnapshot): boolean {
  return [...snapshot.steps, snapshot.finalStep].some(
    (step) => step?._runtime?.stepId !== undefined
  );
}
const ORPHANED = {
  orphaned: true,
  notice: INLINE_CHILD_RUN_NOTICES.DEFINITION_MISSING,
} as const;

const CACHE_LIMIT = 128;
const manifestCache = new BoundedLruCache<
  string,
  { stamp: string; level: ChildLaunchChain["levels"][number] }
>(CACHE_LIMIT);
const rootCache = new BoundedLruCache<
  string,
  ChildTreeRoot & { stamp: string }
>(CACHE_LIMIT);
const chainCache = new BoundedLruCache<string, ChildChainLevel[] | undefined>(
  CACHE_LIMIT
);
/** The newest id-bearing snapshot of a child's timeline, by that file's stamp. */
const snapshotCache = new BoundedLruCache<
  string,
  { stamp: string; latest?: WorkflowDefinitionSnapshot }
>(CACHE_LIMIT);

/** What {@link statStamp} reports for a file that is not there. */
const MISSING_STAMP = "missing";

/**
 * A file's identity and last write: its inode and change time too, so a
 * same-size rewrite within one mtime tick (or a rename over it) is seen.
 */
async function statStamp(filePath: string): Promise<string> {
  try {
    const stat = await fs.stat(filePath);
    return `${stat.ino}:${stat.mtimeMs}:${stat.ctimeMs}:${stat.size}`;
  } catch (error) {
    if (hasErrnoCode(error, NODE_ERROR_CODES.ENOENT)) return MISSING_STAMP;
    throw error;
  }
}

export { hostVarsOf } from "../ChildDefinitionResolver";

/** sha256 of a wrapper's inline body with its stable ids removed (§4.4). */
export function wrapperBodyHashOf(wrapper: SubWorkflowStep): string {
  return crypto
    .createHash("sha256")
    .update(
      stableStringify(
        stripInlineIdentities(wrapperBodyOf(wrapper)?.body ?? wrapper.workflow)
      )
    )
    .digest("hex");
}

/** `runDefinitionHashOf` a built child definition. */
export function builtDefinitionHashOf(definition: PromptFile): string {
  return runDefinitionHashOf(definition as WorkingFile);
}

/** A launch record before its settings defaults and built hash are known. */
function launchRecordBase(
  seed: ChildDefinitionSeed,
  hostVars: Readonly<Record<string, string>>
): ChildDefinitionInputs {
  const body = wrapperBodyOf(seed.wrapper);
  const file = seed.source === SUB_WORKFLOW_SOURCE_KINDS.FILE;
  if (file && body?.kind !== SUB_WORKFLOW_SOURCE_KINDS.FILE)
    throw new Error("File workflow has no recorded snapshot");
  return {
    version: 1,
    builderVersion: CHILD_DEFINITION_BUILDER_VERSION,
    ...(file && body?.kind === SUB_WORKFLOW_SOURCE_KINDS.FILE
      ? {
          source: SUB_WORKFLOW_SOURCE_KINDS.FILE,
          snapshot: {
            sourcePath: body.snapshot.sourcePath,
            sourceHash: body.snapshot.sourceHash,
          },
        }
      : { inherited: seed.inherited }),
    hostVars: { ...hostVars },
    settingsDefaults: {},
    displayName: seed.displayName,
    wrapperBodyHash: wrapperBodyHashOf(seed.wrapper),
    builtDefinitionHash: "",
  };
}

/** The finished launch: the record with its built hash, and the queue's own copy. */
function finishLaunch(
  recorded: ChildDefinitionInputs,
  definition: PromptFile
): { inputs: ChildDefinitionInputs; definition: PromptFile } {
  return {
    inputs: {
      ...recorded,
      builtDefinitionHash: builtDefinitionHashOf(definition),
    },
    // The record goes into the manifest at publish; the queue's copy must
    // not share its objects.
    definition: structuredClone(definition),
  };
}

/**
 * A joined child's launch through the resolver (editable running sub-workflow
 * settings plan §4.3), for a root run file with a settings snapshot:
 * `settings` reads that snapshot and `hostVars` are the root's, so the child
 * launches with what every later read of it resolves to. The record keeps
 * its shape: `inherited` and `settingsDefaults` are what the resolver used
 * and produced, a record of the launch that nothing builds from.
 */
export function resolveChildLaunch(
  seed: ChildDefinitionSeed,
  hostVars: Readonly<Record<string, string>>,
  settings: SettingsDefaultsSource,
  options: { testIsolation?: boolean } = {}
): { inputs: ChildDefinitionInputs; definition: PromptFile } {
  const base = launchRecordBase(seed, hostVars);
  const { definition, settingsDefaults } = resolveChildLevel(
    seed.wrapper,
    base,
    settings,
    options
  );
  return finishLaunch(
    { ...base, settingsDefaults: structuredClone(settingsDefaults) },
    definition
  );
}

function rootAddressOf(address: RunAddress): RunAddress {
  return { workflowKey: address.workflowKey, runRef: address.runRef };
}

/**
 * Find level `index` of `address` in its container (the root run file, or
 * the level above's definition) and check it against its launch record:
 * `undefined` when the wrapper is gone or its source kind or snapshot
 * identity differs from what the launch recorded.
 */
function locateChainLevel(
  container: PromptFile,
  address: ChildRunAddress,
  launches: readonly ChildRunLaunchContext[],
  index: number
):
  | {
      readonly launch: ChildRunLaunchContext;
      readonly inputs: ChildDefinitionInputs;
      readonly wrapper: SubWorkflowStep;
      readonly pathSegment: string;
    }
  | undefined {
  const launch = launches[index];
  const inputs = launch?.definitionInputs;
  if (!inputs) return undefined;
  const entry = address.child[index];
  const parsed = parseChildRunSegment(entry.segment);
  if (!parsed) return undefined;
  let found;
  try {
    found =
      parsed.pass !== undefined
        ? container.finalStep
        : resolveChildSegmentStep(container.steps ?? [], entry.segment);
  } catch {
    return undefined;
  }
  if (!found || !isSubWorkflowStep(found)) return undefined;
  const body = wrapperBodyOf(found);
  if (!body) return undefined;
  if (body.kind === SUB_WORKFLOW_SOURCE_KINDS.FILE) {
    if (
      inputs.source !== SUB_WORKFLOW_SOURCE_KINDS.FILE ||
      inputs.snapshot?.sourcePath !== body.snapshot.sourcePath ||
      inputs.snapshot?.sourceHash !== body.snapshot.sourceHash
    )
      return undefined;
  } else if (inputs.source !== undefined) return undefined;
  const pathSegment =
    parsed.pass !== undefined
      ? STEP_KEY_FORMAT.FINAL_STEP
      : found._runtime?.stepId;
  if (!pathSegment) return undefined;
  return {
    launch,
    inputs,
    wrapper: withWrapperBody(found, withInlineDefinitionIdentities(body.body)),
    pathSegment,
  };
}

/**
 * Rebuild each level of a joined child's definition from the root run file
 * (design §4.2). Level 1's wrapper is the root step the first segment names
 * (or the root's `finalStep` for `final-<n>`); level _k_'s is found in level
 * _k − 1_'s definition by stable id.
 *
 * Every level resolves through the resolver (`resolveChildChain`): each
 * wrapper's current body over the level above as it is now, settings
 * defaults from the root's `_runtime.settingsSnapshot`, host vars from the
 * root. A root run file read through {@link ChildRunStore.readRoot} always
 * holds a snapshot (a tree a v0.13.0 ctrlyoke started gets one built in
 * memory, `migrateRunSettingsSnapshot`); a caller that reads the root itself
 * must migrate it first (`ensureRunSettingsSnapshot`).
 *
 * `undefined` when a wrapper is missing, its source kind or snapshot identity
 * differs from the launch record, a level does not build (a missing
 * inherited root, an unresolvable worktree preset), or the root has no
 * settings snapshot: the child is orphaned. A level that does not build is
 * logged once per read.
 */
export function rebuildChildChain(
  rootFile: WorkingFile,
  address: ChildRunAddress,
  launches: readonly ChildRunLaunchContext[]
): ChildChainLevel[] | undefined {
  try {
    return resolveRecordedChain(rootFile, address, launches);
  } catch (error) {
    Log.warn(
      `[ChildRunStore] Child ${describeRunAddress(address)} does not rebuild from its parent run, so it is read as orphaned: ${getErrorMessage(error)}`
    );
    return undefined;
  }
}

/** {@link rebuildChildChain} without its catch: throws what a level throws. */
function resolveRecordedChain(
  rootFile: WorkingFile,
  address: ChildRunAddress,
  launches: readonly ChildRunLaunchContext[]
): ChildChainLevel[] | undefined {
  const snapshot = rootFile._runtime?.settingsSnapshot;
  if (!snapshot) throw new Error("its root run has no settings snapshot");
  const resolved = resolveChildChain(
    rootFile,
    address.child.length,
    (container, index) => {
      const located = locateChainLevel(container, address, launches, index);
      return located
        ? {
            ...located,
            source: located.inputs.source,
            displayName: located.inputs.displayName,
            testIsolation: located.launch.testIsolation === true,
          }
        : undefined;
    },
    new SnapshotSettingsSource(snapshot)
  );
  return resolved?.map(({ level, resolved: { definition } }, index) => ({
    address: childAddressOf(
      rootAddressOf(address),
      address.child.slice(0, index + 1)
    ),
    launch: level.launch,
    inputs: level.inputs,
    wrapper: level.wrapper,
    pathSegment: level.pathSegment,
    definition,
  }));
}

/** `rootFile` with `snapshot` as its `_runtime.settingsSnapshot`. */
export function withSettingsSnapshot<T extends WorkingFile>(
  rootFile: T,
  snapshot: RunSettingsSnapshot
): T {
  return {
    ...rootFile,
    _runtime: {
      ...rootFile._runtime,
      settingsSnapshot: snapshot,
    } as WorkingFileRuntime,
  };
}

/** A verified root run file, as {@link ChildRunStore.readRoot} returns it. */
export interface ChildTreeRoot {
  /**
   * The root run file, its linked steps expanded. It always holds a
   * `_runtime.settingsSnapshot`: the recorded one, or for a tree a v0.13.0
   * ctrlyoke started one built in memory (see `settingsSnapshotRecorded`).
   */
  workingFile: WorkingFile;
  untrusted?: string;
  /** Whether the file on disk holds the snapshot (false: built in memory). */
  settingsSnapshotRecorded: boolean;
}

/** Read access to joined child runs (design §5.1). */
export class ChildRunStore {
  /**
   * Each level's launch context from its manifest, verified against its
   * anchor. A level whose manifest claims `definitionInputs` is verified in
   * strict mode (a missing hash is a rejection, §3.4).
   */
  static async readLaunchChain(
    stateRoot: string,
    address: ChildRunAddress
  ): Promise<ChildLaunchChain> {
    const recorder = new TimelineRecorder();
    const levels: ChildLaunchChain["levels"][number][] = [];
    for (let index = 0; index < address.child.length; index++) {
      const levelAddress = childAddressOf(
        rootAddressOf(address),
        address.child.slice(0, index + 1)
      ) as ChildRunAddress;
      const manifestPath = WorkflowPaths.runAddressManifestPath(
        stateRoot,
        levelAddress
      );
      // The verdict depends on the anchor as much as on the manifest: an
      // anchor edited or removed behind a cached "trusted" must not be served.
      const anchorPath = WorkflowPaths.childDefinitionAnchorLayout(
        WorkflowPaths.runStatePath(stateRoot, levelAddress)
      )?.anchorPath;
      const stamp = `${await statStamp(manifestPath)}|${
        anchorPath ? await statStamp(anchorPath) : ""
      }`;
      const cached = manifestCache.get(manifestPath);
      if (cached && cached.stamp === stamp) {
        levels.push(cached.level);
        continue;
      }
      let level: ChildLaunchChain["levels"][number];
      try {
        const manifest = await recorder.readManifest(manifestPath);
        const claimsJoined = Boolean(manifest.launchContext?.definitionInputs);
        const verified = await readVerifiedLaunchContext(
          manifestPath,
          manifest,
          { child: true, requireHash: claimsJoined }
        );
        level = {
          address: levelAddress,
          ...(verified.context ? { launch: verified.context } : {}),
          claimsJoined,
          ...(verified.rejected
            ? {
                rejection:
                  "its launch record does not match what ctrlyoke recorded",
              }
            : claimsJoined && !verified.context
              ? { rejection: "its launch record is unavailable" }
              : {}),
        };
      } catch (error) {
        // An unreadable level cannot supply trusted launch inputs.
        // Do not cache I/O failures: the same stamp may succeed on retry.
        throw new ChildManifestUnreadableError(
          `Cannot read child run: its manifest is unreadable (${manifestPath}): ${getErrorMessage(error)}`
        );
      }
      manifestCache.set(manifestPath, { stamp, level });
      levels.push(level);
    }
    return { levels };
  }

  /**
   * The root run file, verified against its anchor; cached by its stamp. A
   * root with no settings snapshot (a tree a v0.13.0 ctrlyoke started) comes
   * back with one built in memory from its records
   * ({@link migratedSettingsSnapshotOf}); nothing is written here.
   */
  static async readRoot(
    stateRoot: string,
    address: RunAddress
  ): Promise<ChildTreeRoot> {
    const rootPath = WorkflowPaths.runStatePath(
      stateRoot,
      rootAddressOf(address)
    );
    const stamp = await statStamp(rootPath);
    const cached = rootCache.get(rootPath);
    if (cached && cached.stamp === stamp) return cached;
    const verified = await verifyRunDefinitionFile(rootPath);
    if (!verified) throw new Error(`Root run file is missing: ${rootPath}`);
    // Linked steps come back expanded (the run file read boundary).
    const workingFile = expandStepPresetReferences(verified.workingFile);
    const settingsSnapshotRecorded =
      workingFile._runtime?.settingsSnapshot !== undefined;
    const entry = {
      stamp,
      workingFile: await this.withRecoveredSettingsSnapshot(
        stateRoot,
        rootAddressOf(address),
        workingFile
      ),
      settingsSnapshotRecorded,
      ...(isUntrustedRunDefinition(verified.verdict)
        ? { untrusted: "the root run's definition changed outside ctrlyoke" }
        : {}),
    };
    rootCache.set(rootPath, entry);
    return entry;
  }

  /**
   * The settings snapshot of a tree whose root run file (`rootFile`, as read
   * from disk) has none (§6.1): `migrateRunSettingsSnapshot` over the root's
   * backfilled values, every started child's recorded defaults and the
   * current settings. The same function serves the migration's write and a
   * read-only consumer's in-memory build.
   */
  /**
   * `rootFile` with a settings snapshot: its own, or one built in memory from
   * the tree's records when it has none ({@link migratedSettingsSnapshotOf}).
   * Nothing is written.
   */
  static async withRecoveredSettingsSnapshot<T extends WorkingFile>(
    stateRoot: string,
    rootAddress: RunAddress,
    rootFile: T
  ): Promise<T> {
    return rootFile._runtime?.settingsSnapshot !== undefined
      ? rootFile
      : withSettingsSnapshot(
          rootFile,
          await this.migratedSettingsSnapshotOf(
            stateRoot,
            rootAddress,
            rootFile
          )
        );
  }

  static async migratedSettingsSnapshotOf(
    stateRoot: string,
    rootAddress: RunAddress,
    rootFile: WorkingFile
  ): Promise<RunSettingsSnapshot> {
    return migrateRunSettingsSnapshot(
      rootFile,
      await this.readRecordedChildSettings(stateRoot, rootAddress, rootFile),
      LIVE_SETTINGS_SOURCE
    );
  }

  /**
   * What every started child of the tree recorded of the settings it
   * launched with: its `definitionInputs.settingsDefaults`, its own explicit
   * values at launch, and its manifest's `startedAt`. The explicit values are
   * rebuilt from the child's wrapper with its recorded `inherited` root, which
   * is what its launch layered: a v0.13.0 child could not change its own root
   * keys, and its recorded parent is the parent as it was then. A child whose
   * launch record is missing, untrusted or no longer locates its wrapper is
   * left out (it contributes nothing it can be trusted for).
   */
  private static async readRecordedChildSettings(
    stateRoot: string,
    rootAddress: RunAddress,
    rootFile: WorkingFile
  ): Promise<RecordedChildSettings[]> {
    // Wrappers are located the same way under any snapshot; this one only
    // lets the chain resolve.
    const locating = withSettingsSnapshot(
      rootFile,
      migrateRunSettingsSnapshot(rootFile, [], LIVE_SETTINGS_SOURCE)
    );
    const recorder = new TimelineRecorder();
    const records: RecordedChildSettings[] = [];
    for await (const child of WorkflowPaths.listChildRunDirs(
      WorkflowPaths.runDir(
        stateRoot,
        rootAddress.workflowKey,
        rootAddress.runRef
      )
    )) {
      const address = childAddressOf(
        rootAddress,
        child.path
      ) as ChildRunAddress;
      try {
        const chain = await this.readLaunchChain(stateRoot, address);
        if (
          chain.levels.some(
            (level) => !level.claimsJoined || level.rejection || !level.launch
          )
        )
          continue;
        const launches = chain.levels.map((level) => level.launch!);
        const own = launches[launches.length - 1];
        const inputs = own.definitionInputs!;
        const level = resolveRecordedChain(locating, address, launches)?.at(-1);
        if (!level) continue;
        const explicit = workflowPropertiesOf(
          buildChildDefinitionBase(level.wrapper, inputs, {
            testIsolation: own.testIsolation === true,
          })
        );
        const manifest = await recorder.readManifest(
          WorkflowPaths.runAddressManifestPath(stateRoot, address)
        );
        records.push({
          settingsDefaults: inputs.settingsDefaults,
          explicit,
          launchedAt: manifest.startedAt,
        });
      } catch (error) {
        Log.debug(
          `[ChildRunStore] Child ${describeRunAddress(address)} records no settings to migrate: ${getErrorMessage(error)}`
        );
      }
    }
    return records;
  }

  /** The child's `run.json`; throws when it is missing or unreadable. */
  static async readState(
    stateRoot: string,
    address: ChildRunAddress
  ): Promise<ChildRunState> {
    const statePath = WorkflowPaths.childRunStatePath(stateRoot, address);
    const state = await readJsonIfPresent(statePath);
    if (state === undefined)
      throw new Error(`Child run state is missing: ${statePath}`);
    return state as ChildRunState;
  }

  /**
   * `state` settled as a dead owner leaves it: STOPPED, in-flight steps
   * cancelled, in memory. A step's position comes from the join, which is
   * what moves `currentIndex` past a cancelled current step. When the join
   * cannot be read, the recorded steps are settled in place, in `run.json`'s
   * own order, and `currentIndex` is left as recorded: their positions are
   * unknown (and such a child cannot be continued until it joins again).
   * Only a step whose runtime changed is written back, so an unstarted step
   * gets no entry.
   */
  static async settledState(
    stateRoot: string,
    address: ChildRunAddress,
    state: ChildRunState
  ): Promise<ChildRunState> {
    const joined = await this.readJoined(stateRoot, address).catch(
      () => undefined
    );
    const positional = joined?.trusted === true;
    const order = positional
      ? (joined.workingFile.steps ?? [])
          .map((step) => step._runtime?.stepId)
          .filter((id): id is string => id !== undefined)
      : Object.keys(state.stepRuntime);
    const before = order.map(
      (id) =>
        ({ stepId: id, ...state.stepRuntime[id] }) as NonNullable<
          WorkflowStep["_runtime"]
        >
    );
    const view: WorkingFile = {
      startedAt: state.startedAt,
      steps: before.map((runtime) => ({ _runtime: runtime })) as WorkflowStep[],
      ...(state.finalStepRuntime
        ? {
            finalStep: {
              _runtime: state.finalStepRuntime,
            } as WorkingFile["finalStep"],
          }
        : {}),
      _runtime: {
        ...state.runtime,
        executionState: EXECUTION_STATES.STOPPED,
        // Without positions no step can be the current one; the final-step
        // check then sees the queue as finished, as it is when one is running.
        ...(positional ? {} : { currentIndex: Number.MAX_SAFE_INTEGER }),
      },
    } as WorkingFile;
    settleInterruptedRun(view);
    const stepRuntime = { ...state.stepRuntime };
    (view.steps ?? []).forEach((step, index) => {
      // `settleInterruptedRun` replaces only the runtime it settles.
      if (step._runtime && step._runtime !== before[index])
        stepRuntime[order[index]] = step._runtime;
    });
    const runtime = {
      ...view._runtime,
      ...(positional ? {} : { currentIndex: state.runtime.currentIndex }),
    } as ChildRunState["runtime"];
    return {
      ...state,
      runtime,
      stepRuntime,
      ...(view.finalStep?._runtime
        ? { finalStepRuntime: view.finalStep._runtime }
        : {}),
    };
  }

  /**
   * Settle a joined child whose owner is gone, in its `run.json`: an active,
   * non-PAUSED state becomes STOPPED with its in-flight steps settled (the
   * same rule as {@link settleInterruptedRun} for a run file). A step's
   * position comes from the join; when that cannot be read the order of the
   * recorded steps stands in. Returns whether the child had a `run.json` it
   * changed; a child with none is not joined, and a newer file is left alone.
   */
  static async settleInterruptedState(
    stateRoot: string,
    address: ChildRunAddress
  ): Promise<boolean> {
    const statePath = WorkflowPaths.childRunStatePath(stateRoot, address);
    return withFileLock(statePath, async () => {
      const raw = await readJsonIfPresent(statePath).catch(() => undefined);
      if (raw === undefined || (await this.hasNewerState(stateRoot, address)))
        return false;
      const state = raw as ChildRunState;
      const executionState = state.runtime?.executionState;
      if (
        !executionState ||
        !ACTIVE_EXECUTION_STATES.has(executionState) ||
        executionState === EXECUTION_STATES.PAUSED
      )
        return false;
      await writeChildRunStateFile(
        statePath,
        await this.settledState(stateRoot, address, state),
        { skipLock: true }
      );
      return true;
    });
  }

  /**
   * A run's execution runtime and nothing else (design §5.2 "`run.json`
   * only"): a child's `run.json` state or a root run file. Throws when unreadable. The state's
   * runtime has no `schemaVersion`/`settingsDefaultedKeys`/`cliVarNames`; a
   * reader of those reads the run file.
   */
  static async readRunRuntime(
    stateRoot: string,
    address: RunAddress
  ): Promise<Pick<WorkingFile, "_runtime">> {
    if (address.child)
      return {
        _runtime: (await this.readState(stateRoot, address as ChildRunAddress))
          .runtime as never,
      };
    return JSON.parse(
      await fs.readFile(WorkflowPaths.runStatePath(stateRoot, address), "utf8")
    ) as WorkingFile;
  }

  /** Whether a child's `run.json` was written by a newer ctrlyoke. */
  static async hasNewerState(
    stateRoot: string,
    address: ChildRunAddress
  ): Promise<boolean> {
    const state = await readJsonIfPresent(
      WorkflowPaths.childRunStatePath(stateRoot, address)
    );
    return isNewerSchemaVersion(
      PERSISTED_STORES.CHILD_RUN_STATE,
      readSchemaVersion(state)
    );
  }

  static async writeState(
    stateRoot: string,
    address: ChildRunAddress,
    state: ChildRunState,
    options: { skipLock?: boolean } = {}
  ): Promise<void> {
    await writeChildRunStateFile(
      WorkflowPaths.childRunStatePath(stateRoot, address),
      state,
      options
    );
  }

  /** Root file + `run.json` + manifest, as {@link statStamp}s (taken before reading). */
  static async stamp(
    stateRoot: string,
    address: ChildRunAddress
  ): Promise<string> {
    const stamps = await Promise.all([
      statStamp(WorkflowPaths.runStatePath(stateRoot, rootAddressOf(address))),
      statStamp(WorkflowPaths.childRunStatePath(stateRoot, address)),
      statStamp(WorkflowPaths.runAddressManifestPath(stateRoot, address)),
    ]);
    return stamps.join("|");
  }

  /**
   * A child's definition levels rebuilt from the root file. Cached by the
   * root file's stamp and the levels' launch records; nothing cached takes
   * part in a revision check (the transaction rebuilds under its locks).
   */
  static async readChain(
    stateRoot: string,
    address: ChildRunAddress,
    launches: readonly ChildRunLaunchContext[]
  ): Promise<{
    root: { workingFile: WorkingFile; untrusted?: string };
    levels?: ChildChainLevel[];
  }> {
    const root = await this.readRoot(stateRoot, address);
    const key = `${WorkflowPaths.runStatePath(stateRoot, rootAddressOf(address))}|${root.workingFile.definitionRevision ?? 1}|${stableStringify(address.child)}|${stableStringify(launches.map((launch) => launch.definitionInputs?.builtDefinitionHash))}|${
      rootCache.get(
        WorkflowPaths.runStatePath(stateRoot, rootAddressOf(address))
      )?.stamp ?? ""
    }`;
    if (!chainCache.has(key))
      chainCache.set(
        key,
        rebuildChildChain(root.workingFile, address, launches)
      );
    return { root, levels: chainCache.get(key) };
  }

  /**
   * The joined view of a child run (design §5.1). An untrusted joined child
   * (a rejected launch record, a root changed outside ctrlyoke, an orphan)
   * still reads, with `trusted: false` and its reason, from the root chain or
   * its latest launch snapshot joined with `run.json`; it never reads the
   * derived `workflow.ctrlyoke.json`. Throws, naming the cause, only when
   * nothing can be built: `run.json` missing, a manifest unreadable
   * ({@link ChildManifestUnreadableError}) or recording no snapshot.
   */
  static async readJoined(
    stateRoot: string,
    address: ChildRunAddress,
    options: { includeAuthoredDefinition?: boolean } = {}
  ): Promise<JoinedChildRun> {
    const state = await this.readState(stateRoot, address);
    const chain = await this.readLaunchChain(stateRoot, address);
    const own = chain.levels[chain.levels.length - 1];
    if (chain.levels.some((level) => !level.claimsJoined))
      throw new Error(
        "Cannot read child run: its launch record has no definition inputs"
      );
    const untrusted = async (
      reason: string,
      rootRevision: number,
      definition: PromptFile | undefined,
      extra: Partial<JoinedChildRun> = {}
    ): Promise<JoinedChildRun> => {
      const built =
        definition ?? (await this.readSnapshotDefinition(stateRoot, address));
      return {
        workingFile: joinChildRun(built, state, rootRevision),
        rootRevision,
        ...(own.launch ? { launch: own.launch } : {}),
        trusted: false,
        reason,
        ...extra,
      };
    };
    const rejected = chain.levels.find((level) => level.rejection);
    if (rejected) {
      // No verified launch inputs to rebuild with: the launch snapshot.
      const root = await this.readRoot(stateRoot, address).catch(
        () => undefined
      );
      return untrusted(
        rejected.rejection!,
        root?.workingFile.definitionRevision ?? 1,
        undefined
      );
    }
    const launches = chain.levels.map((level) => level.launch!);
    const { root, levels } = await this.readChain(stateRoot, address, launches);
    const rootRevision = root.workingFile.definitionRevision ?? 1;
    if (!levels)
      return untrusted(ORPHANED_REASON, rootRevision, undefined, ORPHANED);
    // The join's objects are the cached chain's; callers get their own.
    const definition = structuredClone(levels[levels.length - 1].definition);
    if (root.untrusted)
      return untrusted(root.untrusted, rootRevision, definition);
    const body = options.includeAuthoredDefinition
      ? wrapperBodyOf(levels[levels.length - 1].wrapper)
      : undefined;
    return {
      ...(body
        ? { authoredDefinition: projectInlineDefinition(body.body) }
        : {}),
      workingFile: joinChildRun(definition, state, rootRevision),
      rootRevision,
      launch: own.launch,
      trusted: true,
      timelineRevision: state.timelineRevision,
    };
  }

  /**
   * The definition a joined child last ran with, from its own timeline
   * (design §4.2, §5.5): the newest definition snapshot that keeps its step
   * ids, else the manifest's `initialDefinition`. What an orphan (or a child
   * whose launch record cannot be trusted) is displayed from, joined with its
   * `run.json`, so a follow-up appended after the launch keeps its steps and
   * runtime. Throws when the manifest records no snapshot at all.
   */
  private static async readSnapshotDefinition(
    stateRoot: string,
    address: ChildRunAddress
  ): Promise<PromptFile> {
    const manifestPath = WorkflowPaths.runAddressManifestPath(
      stateRoot,
      address
    );
    const recorder = new TimelineRecorder();
    let manifest: WorkflowRunManifest;
    try {
      manifest = await recorder.readManifest(manifestPath);
    } catch (error) {
      throw new ChildManifestUnreadableError(
        `Cannot read child run: its manifest is unreadable (${manifestPath}): ${getErrorMessage(error)}`
      );
    }
    let latest: WorkflowDefinitionSnapshot | undefined;
    if (manifest.definitionRevision > INITIAL_TIMELINE_REVISION) {
      // The stamp is taken before the stream, so an append that lands during
      // it leaves a stale stamp behind and is rescanned, never missed.
      const stamp = await statStamp(
        TimelineRecorder.getEventsPathFromManifestPath(manifestPath)
      );
      const cached = snapshotCache.get(manifestPath);
      if (cached && cached.stamp === stamp) {
        latest = cached.latest;
      } else {
        for await (const event of recorder.streamEvents(manifestPath)) {
          if (
            event.eventType ===
              TIMELINE_EVENT_TYPES.DEFINITION_REVISION_COMMITTED &&
            hasStepIds(event.payload.definition)
          )
            latest = event.payload.definition;
        }
        snapshotCache.set(manifestPath, { stamp, latest });
      }
    }
    const snapshot = latest ?? manifest.initialDefinition;
    if (!snapshot)
      throw new Error(
        `Cannot read child run: its definition is unavailable and its manifest records no launch snapshot (${manifestPath})`
      );
    return childDefinitionOfSnapshot(snapshot);
  }

  /**
   * A run view: the plain read for a root, the join for a child.
   */
  static async readRunFile(
    stateRoot: string,
    address: RunAddress
  ): Promise<WorkingFile> {
    if (!address.child)
      return readWorkingFileFromDisk(
        WorkflowPaths.runStatePath(stateRoot, address)
      );
    return (await this.readJoined(stateRoot, address as ChildRunAddress))
      .workingFile;
  }

  /**
   * A run file for a reader that shows or reports it: a root run exactly as it
   * is on disk (no schema gate or normalization, so an older or newer run
   * still lists), a child through the store, which joins a joined one and
   * never opens its derived copy. A joined child that fails its trust checks
   * still reads (the join reports `trusted: false`; display is not execution).
   */
  static async readRunFileForDisplay(
    stateRoot: string,
    address: RunAddress
  ): Promise<WorkingFile> {
    if (address.child)
      return (await this.readJoined(stateRoot, address as ChildRunAddress))
        .workingFile;
    // No schema gate, but linked steps still expand (the read boundary), so
    // a pending one shows its prompt.
    return expandStepPresetReferences(
      JSON.parse(
        await fs.readFile(
          WorkflowPaths.runStatePath(stateRoot, address),
          "utf8"
        )
      ) as WorkingFile
    );
  }

  /**
   * The step records a parent run holds for the sub-workflow steps it
   * launched: every step's stable id with its runtime (`childRun`,
   * `childRunsByPass`, timings) and the `finalStep`'s runtime, nothing of the
   * definition. A root parent is its run file; a joined child parent is the
   * join (its definition supplies the ids, `run.json` the records), so a step
   * that has not started is still listed, and nothing reads the child's
   * derived `workflow.ctrlyoke.json` (design §5.2).
   */
  static async readParentStepRecords(
    stateRoot: string,
    parent: RunAddress
  ): Promise<ParentStepRecords> {
    const file = await this.readRunFileForDisplay(stateRoot, parent);
    return {
      steps: (file.steps ?? []).map((step) => ({ _runtime: step._runtime })),
      ...(file.finalStep
        ? { finalStep: { _runtime: file.finalStep._runtime } }
        : {}),
    };
  }

  /** Whether the addressed run's state parses as JSON; child manifests are checked on open. */
  static async runExists(
    stateRoot: string,
    address: RunAddress
  ): Promise<boolean> {
    try {
      JSON.parse(
        await fs.readFile(
          WorkflowPaths.runStatePath(stateRoot, address),
          "utf8"
        )
      );
      return true;
    } catch {
      return false;
    }
  }
}
