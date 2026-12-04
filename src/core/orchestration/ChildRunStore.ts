import { Log } from "../../utils/Log";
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
  buildChildDefinition,
  CHILD_DEFINITION_BUILDER_VERSION,
  childDefinitionOfSnapshot,
  joinChildRun,
} from "../ChildDefinitionBuilder";
import {
  stripInlineIdentities,
  withInlineDefinitionIdentities,
} from "../InlineIdentity";
import { wrapperBodyOf, withWrapperBody } from "../InlineProjection";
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
/** The newest id-bearing snapshot of a child's timeline, by that file's stamp. */
const snapshotCache = new Map<
  string,
  { stamp: string; latest?: WorkflowDefinitionSnapshot }
>();

function remember<K, V>(cache: Map<K, V>, key: K, value: V): void {
  if (cache.size >= CACHE_LIMIT) {
    const oldest = cache.keys().next();
    if (!oldest.done) cache.delete(oldest.value);
  }
  cache.set(key, value);
}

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
  const body = wrapperBodyOf(seed.wrapper);
  const file = seed.source === SUB_WORKFLOW_SOURCE_KINDS.FILE;
  if (file && body?.kind !== SUB_WORKFLOW_SOURCE_KINDS.FILE)
    throw new Error("File workflow has no recorded snapshot");
  const base: ChildDefinitionInputs = {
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

/** Builder drift is reported once for each child and recorded/rebuilt hash pair. */
export const MAX_REBUILD_WARNINGS = 256;
const warnedRebuilds = new Set<string>();

/**
 * Rebuild each level of a joined child's definition from the root run file
 * (design §4.2). Level 1's wrapper is the root step the first segment names
 * (or the root's `finalStep` for `final-<n>`); level _k_'s is found in level
 * _k − 1_'s built definition by stable id. `undefined` when a wrapper is
 * missing, or its source kind or snapshot identity differs from the launch
 * record: the child is orphaned.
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
    const wrapper = withWrapperBody(
      found,
      withInlineDefinitionIdentities(body.body)
    );
    const pathSegment =
      parsed.pass !== undefined
        ? STEP_KEY_FORMAT.FINAL_STEP
        : found._runtime?.stepId;
    if (!pathSegment) return undefined;
    const definition = buildChildDefinition(wrapper, inputs, {
      testIsolation: launch.testIsolation === true,
    });
    const childAddress = childAddressOf(
      rootAddressOf(address),
      address.child.slice(0, index + 1)
    );
    const rebuiltHash = builtDefinitionHashOf(definition);
    const warningKey = JSON.stringify([
      describeRunAddress(childAddress),
      inputs.builtDefinitionHash,
      rebuiltHash,
    ]);
    if (
      !warnedRebuilds.has(warningKey) &&
      wrapperBodyHashOf(wrapper) === inputs.wrapperBodyHash &&
      rebuiltHash !== inputs.builtDefinitionHash
    ) {
      warnedRebuilds.add(warningKey);
      if (warnedRebuilds.size > MAX_REBUILD_WARNINGS) {
        const oldest = warnedRebuilds.values().next().value;
        if (oldest !== undefined) warnedRebuilds.delete(oldest);
      }
      Log.warn(
        `[ChildRunStore] Unchanged child body rebuilt differently (recorded builder ${inputs.builderVersion}, current builder ${CHILD_DEFINITION_BUILDER_VERSION}); using the rebuilt definition`
      );
    }
    levels.push({
      address: childAddress,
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

  /**
   * {@link isJoined} for a writer that has a self-contained fallback, the one
   * {@link readOwnFileOr} gives a reader: a child whose manifest cannot be read
   * is not joined when it has no `run.json` and does hold its own run file.
   * Otherwise (a `run.json` is its state, and a missing own file leaves
   * nothing to fall back on) the manifest error stands.
   */
  static async isJoinedOrOwnFile(
    stateRoot: string,
    address: ChildRunAddress
  ): Promise<boolean> {
    try {
      return await this.isJoined(stateRoot, address);
    } catch (error) {
      if (
        !(error instanceof ChildManifestUnreadableError) ||
        (await this.hasState(stateRoot, address)) ||
        (await statStamp(
          WorkflowPaths.runAddressFilePath(stateRoot, address)
        )) === MISSING_STAMP
      )
        throw error;
      return false;
    }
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
    const positional = joined?.trusted === true && !joined.selfContained;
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
      const childAddress = address as ChildRunAddress;
      const statePath = WorkflowPaths.childRunStatePath(
        stateRoot,
        childAddress
      );
      const state = await readJsonIfPresent(statePath);
      if (state !== undefined)
        return { _runtime: (state as ChildRunState).runtime as never };
      // No `run.json`: a self-contained child keeps its runtime in its own
      // file, but a joined child has no other, so that is the error.
      let joined: boolean;
      try {
        joined = await this.isJoined(stateRoot, childAddress);
      } catch (error) {
        if (!(error instanceof ChildManifestUnreadableError)) throw error;
        return this.readOwnFileOr(stateRoot, address, error);
      }
      if (joined) throw new Error(`Child run state is missing: ${statePath}`);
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

  /** Root file + `run.json` + manifest, as {@link statStamp}s (taken before reading). */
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
    address: ChildRunAddress
  ): Promise<JoinedChildRun> {
    const chain = await this.readLaunchChain(stateRoot, address);
    const own = chain.levels[chain.levels.length - 1];
    const firstSelfContained = chain.levels.findIndex(
      (level) => !level.claimsJoined
    );
    if (firstSelfContained !== -1) {
      // A self-contained child keeps its own file; it is the only reader of it.
      const copyPath = WorkflowPaths.runAddressFilePath(stateRoot, address);
      const copy = await readWorkingFileFromDisk(copyPath).catch(
        () => undefined
      );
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
    // Every result below is built from `run.json`; without it there is no
    // child to show, and that, not a missing copy, is the error.
    const state = await this.readState(stateRoot, address);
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
    return {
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
        remember(snapshotCache, manifestPath, { stamp, latest });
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
   * A run file of any kind: the plain read for a root or a self-contained
   * child, the join for a joined one.
   */
  static async readRunFile(
    stateRoot: string,
    address: RunAddress
  ): Promise<WorkingFile> {
    if (!address.child)
      return readWorkingFileFromDisk(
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
        return this.readDisplayAfterJoinFailure(stateRoot, address, error);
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
   * What a reader that already tried {@link readJoined} and failed with
   * `error` shows instead, without joining again. A child with no readable
   * manifest (a half-written or hand-built tree) cannot be joined, but one
   * that holds its own file is still shown from it. A joined child has none:
   * the original error stands, as does any other failure.
   */
  static async readDisplayAfterJoinFailure(
    stateRoot: string,
    address: RunAddress,
    error: unknown
  ): Promise<WorkingFile> {
    if (!(error instanceof ChildManifestUnreadableError)) throw error;
    return this.readOwnFileOr(stateRoot, address, error);
  }

  /** Whether a child run has a `run.json`, which only a joined child has. */
  private static async hasState(
    stateRoot: string,
    address: RunAddress
  ): Promise<boolean> {
    return (
      address.child !== undefined &&
      (await statStamp(
        WorkflowPaths.childRunStatePath(stateRoot, address as ChildRunAddress)
      )) !== MISSING_STAMP
    );
  }

  /**
   * A child's own `workflow.ctrlyoke.json`, parsed as it is, for a child that
   * could not be classified; `cause` (why not) when it has no such file, or
   * when it has a `run.json` and so is joined: a joined child's derived copy
   * is never read in its place.
   */
  private static async readOwnFileOr(
    stateRoot: string,
    address: RunAddress,
    cause: Error
  ): Promise<WorkingFile> {
    if (await this.hasState(stateRoot, address)) throw cause;
    try {
      return JSON.parse(
        await fs.readFile(
          WorkflowPaths.runAddressFilePath(stateRoot, address),
          "utf8"
        )
      ) as WorkingFile;
    } catch (error) {
      if (hasErrnoCode(error, NODE_ERROR_CODES.ENOENT)) throw cause;
      throw error;
    }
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
   * level whose manifest cannot be read cannot be classified: one with a
   * `run.json` is joined and there (its reader then names the manifest
   * error), any other is asked of its working file, as it always was.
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
        if (await this.hasState(stateRoot, address)) return true;
        joined = false;
      }
    }
    if (joined) return this.hasState(stateRoot, address);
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
