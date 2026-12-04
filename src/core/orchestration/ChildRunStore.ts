import * as fs from "fs/promises";
import * as crypto from "crypto";
import type {
  PromptFile,
  SubWorkflowStep,
  WorkflowStep,
  WorkingFile,
} from "../../types/CtrlYokeTypes";
import { isSubWorkflowStep } from "../../types/CtrlYokeTypes";
import {
  ACTIVE_EXECUTION_STATES,
  EXECUTION_STATES,
  INLINE_CHILD_RUN_NOTICES,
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
import { childAddressOf } from "../../utils/ChildRunIdentity";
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
  buildChildDefinition,
  CHILD_DEFINITION_BUILDER_VERSION,
  childDefinitionOfSnapshot,
  joinChildRun,
} from "../ChildDefinitionBuilder";
import {
  stripInlineIdentities,
  withInlineDefinitionIdentities,
} from "../InlineIdentity";
import { WorkingFileManager } from "../WorkingFileManager";
import { withFileLock } from "../../utils/FileLockUtils";
import { settleInterruptedRun } from "../../utils/InterruptedRunSettlement";
import { readJsonIfPresent, writeChildRunStateFile } from "./ChildRunStateFile";
import { readVerifiedLaunchContext } from "./RunLaunchContextReader";
import { TimelineRecorder } from "./TimelineRecorder";

/**
 * A child run as its readers see it (design §5.1). For a joined child the
 * definition is rebuilt from the root run file's wrapper and the launch
 * record, and the runtime comes from `run.json`; everything else is its own
 * self-contained `workflow.ctrlyoke.json`.
 */
export interface JoinedChildRun {
  workingFile: WorkingFile;
  /** The root run file's `definitionRevision`. */
  rootRevision: number;
  launch?: ChildRunLaunchContext;
  /**
   * Every level's launch context verified with its hash and carrying
   * `definitionInputs`, and the root file trusted (§3.4). Only a trusted
   * child may be continued or mutated.
   */
  trusted: boolean;
  /** Why the child is untrusted. */
  reason?: string;
  /** A self-contained child (a file child, or below one); not rebuilt. */
  selfContained?: true;
  /** An inline child written before phase 4 (§3.6): read-only. */
  legacy?: true;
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
  /** The definition `buildChildDefinition` rebuilds for this level. */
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
 * A level's manifest could not be read, so the chain cannot be classified as
 * joined or self-contained (design §5.1). Execution fails closed on it; a
 * display read may still show a self-contained child's own file.
 */
export class ChildManifestUnreadableError extends Error {}

const ORPHANED_REASON = "its wrapper is missing from the parent run";
const ORPHANED = {
  orphaned: true,
  notice: INLINE_CHILD_RUN_NOTICES.DEFINITION_MISSING,
} as const;

/** A missing child file, with the `ENOENT` code a plain read would carry. */
function missingChildRunFile(copyPath: string): Error {
  return Object.assign(new Error(`Child run file is missing: ${copyPath}`), {
    code: NODE_ERROR_CODES.ENOENT,
  });
}

const CACHE_LIMIT = 128;
const manifestCache = new Map<
  string,
  { stamp: string; level: ChildLaunchChain["levels"][number] }
>();
const rootCache = new Map<
  string,
  { stamp: string; workingFile: WorkingFile; untrusted?: string }
>();
const chainCache = new Map<string, ChildChainLevel[] | undefined>();

function remember<K, V>(cache: Map<K, V>, key: K, value: V): void {
  if (cache.size >= CACHE_LIMIT) {
    const oldest = cache.keys().next();
    if (!oldest.done) cache.delete(oldest.value);
  }
  cache.set(key, value);
}

/** What {@link statStamp} reports for a file that is not there. */
const MISSING_STAMP = "missing";

async function statStamp(filePath: string): Promise<string> {
  try {
    const stat = await fs.stat(filePath);
    return `${stat.mtimeMs}:${stat.size}`;
  } catch (error) {
    if (hasErrnoCode(error, NODE_ERROR_CODES.ENOENT)) return MISSING_STAMP;
    throw error;
  }
}

/** The host's variable overrides a load applied (the CLI's `--var`). */
export function hostVarsOf(promptFile: PromptFile): Record<string, string> {
  const names =
    (promptFile as PromptFile & { _runtime?: { cliVarNames?: string[] } })
      ._runtime?.cliVarNames ?? [];
  const vars = promptFile.vars ?? {};
  const hostVars: Record<string, string> = {};
  for (const name of names) {
    if (vars[name] !== undefined) hostVars[name] = vars[name];
  }
  return hostVars;
}

/** sha256 of a wrapper's inline body with its stable ids removed (§4.4). */
export function wrapperBodyHashOf(wrapper: SubWorkflowStep): string {
  return crypto
    .createHash("sha256")
    .update(stableStringify(stripInlineIdentities(wrapper.workflow)))
    .digest("hex");
}

/** `runDefinitionHashOf` a built child definition. */
export function builtDefinitionHashOf(definition: PromptFile): string {
  return runDefinitionHashOf(definition as WorkingFile);
}

/**
 * A joined child's launch (design §4.3): its launch record, completed from the
 * parent's seed, the host's variable overrides and the settings defaults the
 * launch applies, and the definition `buildChildDefinition` builds from them,
 * which the launch loads straight into the child's queue. The settings
 * defaults are computed once, over the definition built without them
 * (§4.1), exactly as a load's `populateSettingsDefaults` would.
 */
export function buildChildLaunch(
  seed: ChildDefinitionSeed,
  hostVars: Readonly<Record<string, string>>,
  settingsDefaultsOf: (definition: PromptFile) => Record<string, unknown>,
  options: { testIsolation?: boolean } = {}
): { inputs: ChildDefinitionInputs; definition: PromptFile } {
  const base: ChildDefinitionInputs = {
    version: 1,
    builderVersion: CHILD_DEFINITION_BUILDER_VERSION,
    inherited: seed.inherited,
    hostVars: { ...hostVars },
    settingsDefaults: {},
    displayName: seed.displayName,
    wrapperBodyHash: wrapperBodyHashOf(seed.wrapper),
    builtDefinitionHash: "",
  };
  const settingsDefaults = structuredClone(
    settingsDefaultsOf(buildChildDefinition(seed.wrapper, base, options))
  );
  const recorded = { ...base, settingsDefaults };
  const definition = buildChildDefinition(seed.wrapper, recorded, options);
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

function rootAddressOf(address: RunAddress): RunAddress {
  return { workflowKey: address.workflowKey, runRef: address.runRef };
}

/**
 * Rebuild each level of a joined child's definition from the root run file
 * (design §4.2). Level 1's wrapper is the root step the first segment names
 * (or the root's `finalStep` for `final-<n>`); level _k_'s is found in level
 * _k − 1_'s built definition by stable id. `undefined` when a wrapper is
 * missing or not inline: the child is orphaned.
 */
export function rebuildChildChain(
  rootFile: WorkingFile,
  address: ChildRunAddress,
  launches: readonly ChildRunLaunchContext[]
): ChildChainLevel[] | undefined {
  const levels: ChildChainLevel[] = [];
  let container: PromptFile = rootFile;
  for (let index = 0; index < address.child.length; index++) {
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
    if (
      !found ||
      !isSubWorkflowStep(found) ||
      typeof found.workflow === "string"
    )
      return undefined;
    const wrapper: SubWorkflowStep = {
      ...found,
      workflow: withInlineDefinitionIdentities(found.workflow),
    };
    const pathSegment =
      parsed.pass !== undefined
        ? STEP_KEY_FORMAT.FINAL_STEP
        : found._runtime?.stepId;
    if (!pathSegment) return undefined;
    const definition = buildChildDefinition(wrapper, inputs, {
      testIsolation: launch.testIsolation === true,
    });
    levels.push({
      address: childAddressOf(
        rootAddressOf(address),
        address.child.slice(0, index + 1)
      ) as ChildRunAddress,
      launch,
      inputs,
      wrapper,
      pathSegment,
      definition,
    });
    container = definition;
  }
  return levels;
}

/** Read access to child runs, joined or self-contained (design §5.1). */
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
        WorkflowPaths.runAddressFilePath(stateRoot, levelAddress)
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
        // An unreadable level cannot prove this chain is self-contained.
        // Do not cache I/O failures: the same stamp may succeed on retry.
        throw new ChildManifestUnreadableError(
          `Cannot read child run: its manifest is unreadable (${manifestPath}): ${getErrorMessage(error)}`
        );
      }
      remember(manifestCache, manifestPath, { stamp, level });
      levels.push(level);
    }
    return { levels };
  }

  /** Whether every level of a child claims to be joined. */
  static async isJoined(
    stateRoot: string,
    address: ChildRunAddress
  ): Promise<boolean> {
    const chain = await this.readLaunchChain(stateRoot, address);
    return chain.levels.every((level) => level.claimsJoined);
  }

  /** The root run file, verified against its anchor; cached by its stamp. */
  static async readRoot(
    stateRoot: string,
    address: RunAddress
  ): Promise<{ workingFile: WorkingFile; untrusted?: string }> {
    const rootPath = WorkflowPaths.runAddressFilePath(
      stateRoot,
      rootAddressOf(address)
    );
    const stamp = await statStamp(rootPath);
    const cached = rootCache.get(rootPath);
    if (cached && cached.stamp === stamp) return cached;
    const verified = await verifyRunDefinitionFile(rootPath);
    if (!verified) throw new Error(`Root run file is missing: ${rootPath}`);
    const entry = {
      stamp,
      workingFile: verified.workingFile,
      ...(isUntrustedRunDefinition(verified.verdict)
        ? { untrusted: "the root run's definition changed outside ctrlyoke" }
        : {}),
    };
    remember(rootCache, rootPath, entry);
    return entry;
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
   * cancelled, in memory. A step's position comes from the join; when that
   * cannot be read the order of the recorded steps stands in.
   */
  static async settledState(
    stateRoot: string,
    address: ChildRunAddress,
    state: ChildRunState
  ): Promise<ChildRunState> {
    const joined = await this.readJoined(stateRoot, address).catch(
      () => undefined
    );
    const order = joined?.workingFile.steps
      ?.map((step) => step._runtime?.stepId)
      .filter((id): id is string => id !== undefined) ?? [
      ...Object.keys(state.stepRuntime),
    ];
    const view: WorkingFile = {
      startedAt: state.startedAt,
      steps: order.map((id) => ({
        _runtime: { stepId: id, ...state.stepRuntime[id] },
      })) as WorkflowStep[],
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
      },
    } as WorkingFile;
    settleInterruptedRun(view);
    const stepRuntime = { ...state.stepRuntime };
    (view.steps ?? []).forEach((step, index) => {
      if (step._runtime) stepRuntime[order[index]] = step._runtime;
    });
    return {
      ...state,
      runtime: view._runtime as ChildRunState["runtime"],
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
   * only"): a joined child's `run.json` state, its own run file for a root or
   * a self-contained child. Throws when neither is readable. The state's
   * runtime has no `schemaVersion`/`settingsDefaultedKeys`/`cliVarNames`; a
   * reader of those reads the run file.
   */
  static async readRunRuntime(
    stateRoot: string,
    address: RunAddress
  ): Promise<Pick<WorkingFile, "_runtime">> {
    if (address.child) {
      const state = await readJsonIfPresent(
        WorkflowPaths.childRunStatePath(stateRoot, address as ChildRunAddress)
      );
      if (state !== undefined)
        return { _runtime: (state as ChildRunState).runtime as never };
    }
    return JSON.parse(
      await fs.readFile(
        WorkflowPaths.runAddressFilePath(stateRoot, address),
        "utf8"
      )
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

  /** Root file + `run.json` + manifest, as `mtime:size` stamps (taken before reading). */
  static async stamp(
    stateRoot: string,
    address: ChildRunAddress
  ): Promise<string> {
    const stamps = await Promise.all([
      statStamp(
        WorkflowPaths.runAddressFilePath(stateRoot, rootAddressOf(address))
      ),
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
    const key = `${WorkflowPaths.runAddressFilePath(stateRoot, rootAddressOf(address))}|${root.workingFile.definitionRevision ?? 1}|${stableStringify(address.child)}|${stableStringify(launches.map((launch) => launch.definitionInputs?.builtDefinitionHash))}|${
      rootCache.get(
        WorkflowPaths.runAddressFilePath(stateRoot, rootAddressOf(address))
      )?.stamp ?? ""
    }`;
    if (!chainCache.has(key))
      remember(
        chainCache,
        key,
        rebuildChildChain(root.workingFile, address, launches)
      );
    return { root, levels: chainCache.get(key) };
  }

  /** The joined view of a child run (design §5.1). Never throws for an untrusted child. */
  static async readJoined(
    stateRoot: string,
    address: ChildRunAddress
  ): Promise<JoinedChildRun> {
    const copyPath = WorkflowPaths.runAddressFilePath(stateRoot, address);
    const readCopy = () =>
      WorkingFileManager.readWorkingFileFromDisk(copyPath).catch(
        () => undefined
      );
    const chain = await this.readLaunchChain(stateRoot, address);
    const own = chain.levels[chain.levels.length - 1];
    const firstSelfContained = chain.levels.findIndex(
      (level) => !level.claimsJoined
    );
    if (firstSelfContained !== -1) {
      const copy = await readCopy();
      if (!copy) throw missingChildRunFile(copyPath);
      const root = await this.readRoot(stateRoot, address).catch(
        () => undefined
      );
      const legacy =
        firstSelfContained === chain.levels.length - 1 &&
        (await this.isInlineWrapperOf(stateRoot, address, chain));
      return {
        workingFile: copy,
        rootRevision: root?.workingFile.definitionRevision ?? 1,
        ...(own.launch ? { launch: own.launch } : {}),
        trusted: !own.rejection,
        ...(own.rejection ? { reason: own.rejection } : {}),
        selfContained: true,
        ...(legacy ? { legacy: true as const } : {}),
      };
    }
    const untrusted = (reason: string, extra: Partial<JoinedChildRun> = {}) =>
      readCopy().then((copy) => {
        if (!copy) throw missingChildRunFile(copyPath);
        return {
          workingFile: copy,
          rootRevision: copy.definitionRevision ?? 1,
          ...(own.launch ? { launch: own.launch } : {}),
          trusted: false,
          reason,
          ...extra,
        } satisfies JoinedChildRun;
      });
    const rejected = chain.levels.find((level) => level.rejection);
    if (rejected) return untrusted(rejected.rejection!);
    const launches = chain.levels.map((level) => level.launch!);
    const { root, levels } = await this.readChain(stateRoot, address, launches);
    if (!levels)
      return this.readOrphaned(
        stateRoot,
        address,
        own.launch,
        root.workingFile.definitionRevision ?? 1,
        () => untrusted(ORPHANED_REASON, ORPHANED)
      );
    if (root.untrusted) return untrusted(root.untrusted);
    let state: ChildRunState;
    try {
      state = await this.readState(stateRoot, address);
    } catch (error) {
      return untrusted(getErrorMessage(error));
    }
    const rootRevision = root.workingFile.definitionRevision ?? 1;
    return {
      workingFile: joinChildRun(
        levels[levels.length - 1].definition,
        state,
        rootRevision
      ),
      rootRevision,
      launch: own.launch,
      trusted: true,
      timelineRevision: state.timelineRevision,
    };
  }

  /**
   * An orphaned joined child (design §4.2): its wrapper chain no longer
   * rebuilds (the wrapper was removed, or is no longer inline), so it is
   * read-only and its definition is its manifest's `initialDefinition`,
   * joined with its `run.json` runtime. It needs no `workflow.ctrlyoke.json`.
   * Only a child whose state or snapshot cannot be read, or whose snapshot
   * predates recorded step ids while a derived copy still exists, falls back
   * to that copy.
   */
  private static async readOrphaned(
    stateRoot: string,
    address: ChildRunAddress,
    launch: ChildRunLaunchContext | undefined,
    rootRevision: number,
    fromCopy: () => Promise<JoinedChildRun>
  ): Promise<JoinedChildRun> {
    const [state, snapshot] = await Promise.all([
      this.readState(stateRoot, address).catch(() => undefined),
      new TimelineRecorder()
        .readManifest(WorkflowPaths.runAddressManifestPath(stateRoot, address))
        .then((manifest) => manifest.initialDefinition)
        .catch(() => undefined),
    ]);
    if (!state || !snapshot) return fromCopy();
    const hasStepIds = [...snapshot.steps, snapshot.finalStep].some(
      (step) => step?._runtime?.stepId !== undefined
    );
    if (!hasStepIds && Object.keys(state.stepRuntime).length > 0) {
      const copy = await fromCopy().catch(() => undefined);
      if (copy) return copy;
    }
    return {
      workingFile: joinChildRun(
        childDefinitionOfSnapshot(snapshot),
        state,
        rootRevision
      ),
      rootRevision,
      ...(launch ? { launch } : {}),
      trusted: false,
      reason: ORPHANED_REASON,
      ...ORPHANED,
    };
  }

  /**
   * A run file of any kind: the plain read for a root or a self-contained
   * child, the join for a joined one.
   */
  static async readRunFile(
    stateRoot: string,
    address: RunAddress
  ): Promise<WorkingFile> {
    if (!address.child)
      return WorkingFileManager.readWorkingFileFromDisk(
        WorkflowPaths.runAddressFilePath(stateRoot, address)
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
    if (address.child) {
      try {
        return (await this.readJoined(stateRoot, address as ChildRunAddress))
          .workingFile;
      } catch (error) {
        // A child with no readable manifest (a half-written or hand-built
        // tree) cannot be joined, but one that holds its own file is still
        // shown from it. A joined child always has its manifest.
        if (!(error instanceof ChildManifestUnreadableError)) throw error;
      }
    }
    return JSON.parse(
      await fs.readFile(
        WorkflowPaths.runAddressFilePath(stateRoot, address),
        "utf8"
      )
    ) as WorkingFile;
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

  /**
   * Whether a child run is there to open: its `run.json` when it is joined
   * (design §5.2: a joined leaf exists when its state does), its working file
   * parsing as JSON otherwise (a corrupt file child is not there to open). A
   * level whose manifest cannot be read cannot be classified, so it is asked
   * of the working file, as it always was.
   */
  static async runExists(
    stateRoot: string,
    address: RunAddress
  ): Promise<boolean> {
    let joined = false;
    if (address.child) {
      try {
        joined = await this.isJoined(stateRoot, address as ChildRunAddress);
      } catch {
        joined = false;
      }
    }
    if (joined)
      return (
        (await statStamp(
          WorkflowPaths.childRunStatePath(stateRoot, address as ChildRunAddress)
        )) !== MISSING_STAMP
      );
    try {
      JSON.parse(
        await fs.readFile(
          WorkflowPaths.runAddressFilePath(stateRoot, address),
          "utf8"
        )
      );
      return true;
    } catch {
      return false;
    }
  }

  /** Whether the first self-contained level's wrapper is inline (a phase 2–3 child). */
  private static async isInlineWrapperOf(
    stateRoot: string,
    address: ChildRunAddress,
    chain: ChildLaunchChain
  ): Promise<boolean> {
    try {
      const parentLevels = chain.levels.slice(0, -1);
      let container: PromptFile;
      if (parentLevels.length === 0) {
        container = (await this.readRoot(stateRoot, address)).workingFile;
      } else {
        const { levels } = await this.readChain(
          stateRoot,
          parentLevels[parentLevels.length - 1].address,
          parentLevels.map((level) => level.launch!)
        );
        container = levels?.[levels.length - 1]?.definition ?? {};
      }
      const last = address.child[address.child.length - 1];
      const parsed = parseChildRunSegment(last.segment);
      const wrapper =
        parsed?.pass !== undefined
          ? container.finalStep
          : resolveChildSegmentStep(container.steps ?? [], last.segment);
      return Boolean(
        wrapper &&
        isSubWorkflowStep(wrapper) &&
        typeof wrapper.workflow !== "string"
      );
    } catch {
      return false;
    }
  }
}
