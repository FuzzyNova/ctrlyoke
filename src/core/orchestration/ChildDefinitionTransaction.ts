import { formatFinalPassPhrase } from "../../utils/FinalStepLabels";
import {
  readRootDefinitionForChildWrite,
  readJoinedLaunches,
} from "./ChildDefinitionPreflight";
import * as fs from "fs/promises";
import { isDeepStrictEqual } from "util";
import type {
  AuthoredInlineWorkflowDefinition,
  SubWorkflowStep,
  PromptFile,
  PromptFileWithRuntime,
  WorkflowStep,
  WorkingFile,
} from "../../types/CtrlYokeTypes";
import {
  FINAL_STEP_PHASES,
  INLINE_ID_FORMAT,
  NODE_ERROR_CODES,
  PROMPT_PROPERTIES,
  STEP_KEY_FORMAT,
  WORKFLOW_PAYLOAD_PROPERTY_KEYS,
  type RunContinuationAction,
} from "../../types/DashboardConstants";
import { SUB_WORKFLOW_SOURCE_KINDS } from "../../types/SubWorkflowTypes";
import type {
  ChildRunAddress,
  ChildRunState,
  RunAddress,
  SubWorkflowSourceKind,
} from "../../types/SubWorkflowTypes";
import {
  parseChildRunSegment,
  resolveChildSegmentStep,
  stepMatchesChildSegment,
} from "../../utils/ChildRunSelector";
import {
  childAddressOf,
  describeRunAddress,
} from "../../utils/ChildRunIdentity";
import { getErrorMessage, hasErrnoCode } from "../../utils/ErrorUtils";
import { withFileLock } from "../../utils/FileLockUtils";
import { Log } from "../../utils/Log";
import {
  isNewerSchemaVersion,
  PERSISTED_STORES,
  readSchemaVersion,
  refuseNewerSchema,
} from "../../utils/PersistedSchemaGuard";
import { hasStarted } from "../../utils/StepStatusDerivation";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import {
  buildChildDefinitionSnapshot,
  joinChildRun,
} from "../ChildDefinitionBuilder";
import {
  inlineIdAllocator,
  withInlineIdentities,
  type InlineIdAllocator,
} from "../InlineIdentity";
import {
  wrapperBodyOf,
  withWrapperBody,
  projectInlineDefinition,
  replaceInlineWrapper,
  resolveInlineWrapper,
  toRunInlineDefinition,
} from "../InlineProjection";
import { inlineWorkflowIssues } from "../PromptFileParser";
import { ROOT_KEYS_NOT_ADOPTED_DURING_EXECUTION } from "../RootDefinitionAdoption";
import { assertStartedStepPositionsPreserved } from "../StepIdentity";
import { withoutChildRunName } from "../WorkingFileManager";
import { stripViewOnlyWorkflowStepFields } from "../WorkflowStepSanitizer";
import { OutputHistoryManager } from "./OutputHistoryManager";
import { childRunStateOf, readJsonIfPresent } from "./ChildRunStateFile";
import { ChildRunStore, rebuildChildChain } from "./ChildRunStore";
import type { ChildChainLevel } from "./ChildRunStore";
import { assertDefinitionRevision } from "./RevisionPrecondition";
import { writeRunFileAtomic } from "./RunFileWriter";
import { WorkflowLineageRepository } from "./WorkflowLineageRepository";

/**
 * A change to a joined child's definition: the transform runs on the child's
 * joined view (a `WorkingFile`), so the top-level guards run unchanged
 * (design §6.2). `ids` mints ids in the child body's own scheme.
 */
export type ChildDefinitionTransform<T> = (
  joined: WorkingFile,
  ids: InlineIdAllocator,
  /** The authored root of the wrapper body, before inheritance and defaults. */
  authoredRoot: Record<string, unknown>
) => { workingFile: WorkingFile; result: T };

/** Fields a settings write to an already-started child may not change. */
export function lockedStartedChildRootKeys(
  kind: SubWorkflowSourceKind
): ReadonlySet<string> {
  return kind === SUB_WORKFLOW_SOURCE_KINDS.FILE
    ? new Set([
        ...ROOT_KEYS_NOT_ADOPTED_DURING_EXECUTION,
        PROMPT_PROPERTIES.TRUSTED_EXTERNAL_ROOTS,
      ])
    : ROOT_KEYS_NOT_ADOPTED_DURING_EXECUTION;
}

export interface ChildDefinitionCommit<T> {
  result: T;
  /** The child's run file after the commit (the join; its `run.json` holds the runtime). */
  workingFile: WorkingFile;
  /**
   * The child's joined revision after the commit: the root run file's. It is
   * the token callers echo, since the join they read carries it.
   */
  definitionRevision: number;
  /** The root run file's revision after the commit. */
  rootDefinitionRevision: number;
  descriptorRevision: number;
  timelineRevision: number;
  /** Effective root settings changed by the rebuilt definition. */
  effectiveRootKeys: string[];
  /** Whether anything was written; an identical result writes nothing. */
  changed: boolean;
}

export interface ChildDefinitionMutationOptions {
  /**
   * The validated action, for refusal messages: `append` (an append or a
   * parallel join) or `edit` (an edit, removal or reorder).
   */
  readonly action: RunContinuationAction;
  readonly lineageRepository?: WorkflowLineageRepository;
}

/** A root definition commit, addressed to the root or joined child that should adopt it. */
export interface ChildDefinitionCommitted {
  readonly stateRoot: string;
  readonly address: RunAddress;
  readonly root: RunAddress;
}

type CommitListener = (committed: ChildDefinitionCommitted) => unknown;
const commitListeners = new Set<CommitListener>();

type Obj = Record<string, unknown>;
const childSettingsKeys: ReadonlySet<string> = new Set(
  WORKFLOW_PAYLOAD_PROPERTY_KEYS
);

/** A step's definition: everything but `_runtime` and view-only fields. */
function definitionOf(step: WorkflowStep | undefined): unknown {
  if (!step) return undefined;
  const { _runtime: _runtimeState, ...definition } =
    stripViewOnlyWorkflowStepFields(step) as WorkflowStep & Obj;
  void _runtimeState;
  return definition;
}

function idOf(step: WorkflowStep | undefined): string | undefined {
  return step?._runtime?.stepId;
}

function withRuntime<T extends WorkflowStep>(
  step: T,
  runtime: WorkflowStep["_runtime"] | undefined
): T {
  if (!runtime) return step;
  return { ...step, _runtime: { ...runtime } } as T;
}

function hasRuntimeContent(step: WorkflowStep): boolean {
  return Object.keys(step._runtime ?? {}).some(
    (key) => key !== INLINE_ID_FORMAT.STEP_ID_KEY
  );
}

/**
 * The step definitions a child's run may not lose: a started or terminal step
 * keeps its definition, and so does a started `finalStep` (design §6.3).
 */
export function assertExecutedChildStepsUnchanged(
  before: WorkingFile,
  after: WorkingFile,
  action: RunContinuationAction
): void {
  const afterById = new Map(
    (after.steps ?? []).map((step) => [idOf(step), step])
  );
  (before.steps ?? []).forEach((step, index) => {
    if (!hasStarted(step) && step._runtime?.terminalStatus === undefined)
      return;
    const next = afterById.get(idOf(step));
    if (!next || !isDeepStrictEqual(definitionOf(step), definitionOf(next))) {
      throw new Error(
        `Cannot ${action}: step ${index + 1} of the child run has already run`
      );
    }
  });
  // `phase` alone is not evidence: the executor records `queue` at run start,
  // long before any final-step pass.
  const finalStarted =
    hasStarted(before.finalStep) ||
    (before._runtime?.finalStep?.loopCount ?? 0) > 0 ||
    before._runtime?.finalStep?.phase === FINAL_STEP_PHASES.FINAL_STEP;
  if (
    before.finalStep &&
    finalStarted &&
    !isDeepStrictEqual(
      definitionOf(before.finalStep),
      definitionOf(after.finalStep)
    )
  ) {
    throw new Error(
      `Cannot ${action}: the child run's final step has already run`
    );
  }
}

/** The step ids a group covers, in order. */
function groupMemberIds(
  file: WorkingFile,
  group: { startIndex: number; endIndex: number }
): (string | undefined)[] {
  return (file.steps ?? [])
    .slice(group.startIndex, group.endIndex + 1)
    .map(idOf);
}

/**
 * Ids are the keys `run.json`, `activeParallelGroup` and `children/<id>/`
 * use, so a commit may not give an existing step or group another id, drop
 * one that holds state, reuse one for another step or group, or leave the
 * active group's id naming nothing (design §6.3).
 *
 * A step that keeps its definition but appears under a new id while its old
 * id vanishes has been renamed; no single action both removes a step and adds
 * an identical one. A group is the same group while some group of the new
 * definition still holds all its members, and that group must keep its id.
 */
export function assertInlineIdsPreserved(
  before: WorkingFile,
  after: WorkingFile,
  childSegments: readonly string[]
): void {
  const afterSteps = after.steps ?? [];
  const afterIds = afterSteps.map(idOf);
  if (afterIds.some((id) => !id))
    throw new Error("Every step of the child run must keep a stable id");
  if (new Set(afterIds).size !== afterIds.length)
    throw new Error("Two steps of the child run share an id");
  const afterGroups = new Set(
    (after.parallelGroups ?? []).map((group) => group.id)
  );
  const beforeIds = new Set((before.steps ?? []).map(idOf));
  const added = afterSteps.filter((step) => !beforeIds.has(idOf(step)));
  for (const step of before.steps ?? []) {
    if (afterIds.includes(idOf(step))) continue;
    if (hasRuntimeContent(step))
      throw new Error(
        `Step ${idOf(step)} of the child run holds runtime and cannot be removed`
      );
    const renamed = added.find((next) =>
      isDeepStrictEqual(definitionOf(next), definitionOf(step))
    );
    if (renamed)
      throw new Error(
        `Step ${idOf(step)} of the child run cannot change its id to ${idOf(renamed)}`
      );
  }
  for (const group of before.parallelGroups ?? []) {
    const members = groupMemberIds(before, group);
    const holder = (after.parallelGroups ?? []).find((candidate) => {
      const held = groupMemberIds(after, candidate);
      return members.every((id) => held.includes(id));
    });
    if (holder && holder.id !== group.id)
      throw new Error(
        `Parallel group ${group.id} of the child run cannot change its id to ${holder.id}`
      );
    const sameId = (after.parallelGroups ?? []).find(
      (candidate) => candidate.id === group.id
    );
    if (
      sameId &&
      !groupMemberIds(after, sameId).some((id) => members.includes(id))
    )
      throw new Error(
        `Parallel group id ${group.id} of the child run cannot name a different group`
      );
  }
  const active = after._runtime?.activeParallelGroup?.groupId;
  if (active !== undefined && !afterGroups.has(active))
    throw new Error(
      `The child run's active parallel group ${active} is missing from its new definition`
    );
  for (const segment of childSegments) {
    const parsed = parseChildRunSegment(segment);
    if (!parsed || parsed.pass !== undefined) continue;
    if (!afterIds.some((id) => id && stepMatchesChildSegment(id, segment)))
      throw new Error(
        `The child run's own child run ${segment} would lose its step`
      );
  }
}

/**
 * The other children built from the addressed child's wrapper body: every
 * other attempt of the same segment and, for a `finalStep` wrapper, every
 * attempt of every `final-<pass>` segment. They share one definition, so a
 * step any of them ran is executed for all (design note, round 19).
 */
async function listSiblingAttempts(
  stateRoot: string,
  address: ChildRunAddress
): Promise<ChildRunAddress[]> {
  const own = address.child[address.child.length - 1];
  const parentAddress = WorkflowPaths.parentAddressOf(address);
  const parentDir = WorkflowPaths.runAddressDir(stateRoot, parentAddress);
  const ownParsed = parseChildRunSegment(own.segment);
  const segments =
    ownParsed?.pass === undefined
      ? [own.segment]
      : (await readChildSegments(WorkflowPaths.childRunsDir(parentDir))).filter(
          (segment) => parseChildRunSegment(segment)?.pass !== undefined
        );
  const siblings: ChildRunAddress[] = [];
  for (const segment of segments) {
    for (const attempt of await WorkflowPaths.listChildAttempts(
      parentDir,
      segment
    )) {
      if (segment === own.segment && attempt === own.attempt) continue;
      siblings.push(
        childAddressOf(parentAddress, [
          ...(parentAddress.child ?? []),
          { segment, attempt },
        ]) as ChildRunAddress
      );
    }
  }
  return siblings;
}

/** Hold `paths`' locks (already in their fixed order) around `action`. */
async function withLocksInOrder<T>(
  paths: readonly string[],
  action: () => Promise<T>
): Promise<T> {
  if (paths.length === 0) return action();
  const [first, ...rest] = paths;
  return withFileLock(first, () => withLocksInOrder(rest, action));
}

function siblingKind(address: ChildRunAddress, own: ChildRunAddress): string {
  const segment = address.child[address.child.length - 1].segment;
  const ownSegment = own.child[own.child.length - 1].segment;
  const pass = parseChildRunSegment(segment)?.pass;
  return segment === ownSegment || pass === undefined
    ? "sibling attempt"
    : `sibling ${formatFinalPassPhrase(pass)}`;
}

/**
 * Hold the write lock of every sibling's `run.json` that exists, so a live
 * sibling cannot record a step start between the guard's read and the commit.
 * Siblings are taken after the own child's lock, sorted by path: with the
 * root descriptor and root run file taken first, that is one global order, so
 * two transactions through different siblings serialize on the root file and
 * never wait on each other crosswise. A child's own runtime flush takes only
 * its own `run.json`, never the root's, so it adds no edge. A sibling with no
 * `run.json` has nothing to lock (staging, a file child).
 */
async function withSiblingStateLocks<T>(
  stateRoot: string,
  siblings: readonly ChildRunAddress[],
  own: ChildRunAddress,
  operation: RunContinuationAction,
  action: () => Promise<T>
): Promise<T> {
  const present: string[] = [];
  for (const sibling of siblings) {
    const statePath = WorkflowPaths.childRunStatePath(stateRoot, sibling);
    try {
      await fs.access(statePath);
      present.push(statePath);
    } catch (error) {
      if (!hasErrnoCode(error, NODE_ERROR_CODES.ENOENT)) {
        throw new Error(
          `Cannot ${operation} child run: the run state of its ${siblingKind(sibling, own)} ${describeRunAddress(sibling)} could not be read (${getErrorMessage(error)})`
        );
      }
    }
  }
  return withLocksInOrder(present.sort(), action);
}

/**
 * `next` as a sibling sees it: the same definition, with the sibling's own
 * active parallel group (not the addressed child's) as the one that must
 * still exist.
 */
function seenBySibling(next: WorkingFile, sibling: WorkingFile): WorkingFile {
  const { activeParallelGroup: _own, ...runtime } = next._runtime ?? {};
  void _own;
  const active = sibling._runtime?.activeParallelGroup;
  return {
    ...next,
    _runtime: {
      ...runtime,
      ...(active ? { activeParallelGroup: active } : {}),
    } as WorkingFile["_runtime"],
  };
}

/** What `joined` would be if it carried `state`'s runtime instead of its own. */
function siblingViewOf(joined: WorkingFile, state: ChildRunState): WorkingFile {
  const bare = <T extends WorkflowStep>(step: T): T => {
    const id = idOf(step);
    const { _runtime: _own, ...rest } = step as T & Obj;
    void _own;
    return (id ? { ...rest, _runtime: { stepId: id } } : rest) as T;
  };
  const { _runtime: _ownRuntime, finalStep, ...definition } = joined;
  void _ownRuntime;
  return joinChildRun(
    {
      ...definition,
      steps: (joined.steps ?? []).map(bare),
      ...(finalStep ? { finalStep: bare(finalStep) } : {}),
    },
    state,
    joined.definitionRevision ?? 1
  );
}

/**
 * Each sibling as the addressed child's `joined` view carrying that sibling's
 * runtime (its `run.json`). Fails closed: a `run.json` that exists but cannot
 * be read or parsed, or that a newer ctrlyoke wrote, refuses the change (as
 * the own child's does), since the guards cannot tell what it ran. A missing
 * one means the sibling ran nothing. Call with the siblings' locks held.
 */
async function readSiblingAttemptViews(
  stateRoot: string,
  siblings: readonly ChildRunAddress[],
  own: ChildRunAddress,
  joined: WorkingFile,
  action: RunContinuationAction
): Promise<{ address: ChildRunAddress; view: WorkingFile }[]> {
  const views: { address: ChildRunAddress; view: WorkingFile }[] = [];
  for (const sibling of siblings) {
    const statePath = WorkflowPaths.childRunStatePath(stateRoot, sibling);
    const name = describeRunAddress(sibling);
    let raw: unknown;
    try {
      raw = await readJsonIfPresent(statePath);
    } catch (error) {
      throw new Error(
        `Cannot ${action} child run: the run state of its ${siblingKind(sibling, own)} ${name} could not be read (${getErrorMessage(error)})`
      );
    }
    if (raw === undefined) continue;
    if (
      isNewerSchemaVersion(
        PERSISTED_STORES.CHILD_RUN_STATE,
        readSchemaVersion(raw)
      )
    )
      throw new Error(
        `Cannot ${action} child run: its ${siblingKind(sibling, own)} ${name} was written by a newer ctrlyoke (${statePath})`
      );
    const state = raw as Partial<ChildRunState> | null;
    if (
      typeof state !== "object" ||
      state === null ||
      typeof state.stepRuntime !== "object" ||
      state.stepRuntime === null
    )
      throw new Error(
        `Cannot ${action} child run: the run state of its ${siblingKind(sibling, own)} ${name} is malformed (${statePath})`
      );
    views.push({
      address: sibling,
      view: siblingViewOf(joined, state as ChildRunState),
    });
  }
  return views;
}

async function readChildSegments(dir: string): Promise<string[]> {
  try {
    return (await fs.readdir(dir, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  } catch (error) {
    if (hasErrnoCode(error, NODE_ERROR_CODES.ENOENT)) return [];
    throw error;
  }
}

/**
 * The one write path of a joined child's definition (design §6.1): a change
 * is committed as a replacement of the wrapper chain inside the **root** run
 * file, under the root's file lock, whether the root is idle or running. The
 * root's live queue adopts it on its next runtime flush (disk steps are
 * authoritative, memory keeps `_runtime`); a live child adopts the rewritten
 * copy through its usual disk merge.
 *
 * Lock order: root descriptor, root run file, the child's `run.json`, then
 * the `run.json` of every sibling attempt or pass that shares its wrapper body
 * (sorted by path), held through the guards and the commit so a live sibling
 * cannot start a step in between. No writer holds a child lock while taking a
 * root lock (a child's runtime flush takes only its own `run.json`), and every
 * transaction takes the root file first, so there is no cycle.
 *
 * The engine executes from the join (design §5.3): the transaction reads the
 * child's runtime from `run.json`, checks the caller's revision against the
 * root's, and regenerates `run.json` from the new join. A joined child has
 * no `workflow.ctrlyoke.json`.
 *
 * Recovery. Everything that can refuse (guards, validation, the rebuild of
 * the new chain) runs before this mutation's first write. The one exception
 * is `reconcileLaggingChild`, which runs first and may rewrite a child that
 * lags its root even when the mutation is then refused: that write only
 * catches the child up to a root that already committed, so it is the
 * recovery, not part of the refused change. The root write is then the
 * commit point, and the child's copy, `run.json` and timeline follow it,
 * derived from the root. A failure (or a crash) between them leaves the child
 * lagging its root, never ahead of it: the engine already loads the join, and
 * the next transaction regenerates the child's files before it does anything
 * else (`reconcileLaggingChild`). Writing the child first instead could leave
 * its runtime naming steps or groups a root that failed to write never had.
 * The locks are taken in the same order either way (root, then child).
 */
export class ChildDefinitionTransaction {
  /**
   * Observe commits, so an in-process host can nudge the live instances of
   * the child and its root to adopt the change at once (design §5.4).
   */
  static onDidCommit(listener: CommitListener): { dispose(): void } {
    commitListeners.add(listener);
    return { dispose: () => commitListeners.delete(listener) };
  }

  /** Notify live instances after an anchored root definition write. */
  static async notifyCommit(
    committed: ChildDefinitionCommitted
  ): Promise<void> {
    for (const listener of [...commitListeners]) {
      try {
        await listener(committed);
      } catch (error) {
        Log.warn(
          `[ChildDefinitionTransaction] A live instance could not adopt the committed child definition: ${String(error)}`
        );
      }
    }
  }

  static async mutate<T>(
    stateRoot: string,
    address: ChildRunAddress,
    expectedRevision: number,
    transform: ChildDefinitionTransform<T>,
    options: ChildDefinitionMutationOptions
  ): Promise<ChildDefinitionCommit<T>> {
    const { action } = options;
    const lineageRepository =
      options.lineageRepository ?? new WorkflowLineageRepository();
    const root: RunAddress = {
      workflowKey: address.workflowKey,
      runRef: address.runRef,
    };

    // 1. Preflight, no locks.
    const statePath = WorkflowPaths.childRunStatePath(stateRoot, address);
    const state = await readJsonIfPresent(statePath);
    if (await ChildRunStore.hasNewerState(stateRoot, address))
      refuseNewerSchema(
        PERSISTED_STORES.CHILD_RUN_STATE,
        readSchemaVersion(state) as number,
        statePath
      );
    const launches = await readJoinedLaunches(stateRoot, address, {
      missingInputs: `Cannot ${action} child run: its launch record has no definition inputs`,
      rejected: (reason) => `Cannot ${action} child run: ${reason}`,
      missingLaunch: `Cannot ${action} child run: its launch record is missing`,
    });
    if (state === undefined)
      throw new Error(
        `Cannot ${action} child run: its run state is missing (${statePath})`
      );

    // 2. Locks: root descriptor, root run file, child `run.json`.
    const rootPath = WorkflowPaths.runStatePath(stateRoot, root);
    const committed = await withFileLock(
      WorkflowPaths.descriptorPath(stateRoot, address.workflowKey),
      () =>
        withFileLock(rootPath, () =>
          withFileLock(statePath, async () => {
            // 3. Read and check under the locks, siblings' included.
            const siblings = await listSiblingAttempts(stateRoot, address);
            return withSiblingStateLocks(
              stateRoot,
              siblings,
              address,
              action,
              async () => {
                const { descriptor, rootFile } =
                  await readRootDefinitionForChildWrite(
                    stateRoot,
                    root,
                    lineageRepository,
                    {
                      pending: `Cannot ${action} while this workflow has a draft or pending continuation`,
                      missing: `Cannot ${action}: the parent run is missing`,
                      untrusted: `Cannot ${action} child run: the root run's definition changed outside ctrlyoke`,
                    }
                  );
                const levels = rebuildChildChain(rootFile, address, launches);
                if (!levels)
                  throw new Error(
                    `Cannot ${action} child run: its wrapper is missing from the parent run`
                  );
                // The child as the engine sees it: the rebuilt definition with its
                // `run.json` runtime (design §5.1).
                const level = levels[levels.length - 1];
                const rootRevision = rootFile.definitionRevision ?? 1;
                const copy = joinChildRun(
                  level.definition,
                  await ChildRunStore.readState(stateRoot, address),
                  rootRevision
                );
                // 3b. Recovery: bring a child whose files lag its root up to date
                // before anything else (see the class comment).
                const currentState = await reconcileLaggingChild(
                  stateRoot,
                  address,
                  copy,
                  await ChildRunStore.readState(stateRoot, address)
                );
                // The joined revision is the root's, and so is the check.
                assertDefinitionRevision(expectedRevision, rootRevision);
                if (copy._runtime?.pendingRewind)
                  throw new Error(
                    `Cannot ${action} child run while a continuation from an earlier step is pending`
                  );
                const { body, kind } = wrapperBodyOf(level.wrapper)!;
                const projection = projectInlineDefinition(body);
                const beforeRoot = rootKeysOf(projection);
                const nextRoot: Obj = structuredClone(beforeRoot);
                const joined = joinedViewOf(projection, copy, action);

                // 4. The transform, with ids in the body's scheme.
                const { workingFile: next, result } = transform(
                  structuredClone(joined),
                  inlineIdAllocator(joined),
                  nextRoot
                );

                const changedKeys = changedRootKeys(joined, next);
                const locked = lockedStartedChildRootKeys(kind);
                const rootEdits = [
                  ...new Set([
                    ...changedKeys,
                    ...differentKeys(beforeRoot, nextRoot),
                  ]),
                ].sort();
                const refused = rootEdits.filter((key) => locked.has(key));
                if (refused.length > 0)
                  throw new Error(
                    `Cannot ${action} child run: locked workflow properties (${refused.join(", ")})`
                  );
                const unknown = rootEdits.filter(
                  (key) => !childSettingsKeys.has(key)
                );
                if (unknown.length > 0)
                  throw new Error(
                    `Cannot ${action} child run: unknown workflow properties (${unknown.join(", ")})`
                  );
                const transformedRoot: Obj = rootKeysOf(next);
                for (const key of changedKeys) {
                  if (transformedRoot[key] === undefined) delete nextRoot[key];
                  else nextRoot[key] = transformedRoot[key];
                }

                // 5. Nested-path guard.
                assertStartedStepPositionsPreserved(
                  joined.steps ?? [],
                  next.steps ?? [],
                  action
                );
                assertExecutedChildStepsUnchanged(joined, next, action);
                // Sibling attempts and passes share this wrapper body: what any
                // of them ran is as fixed as what this child ran, and the ids
                // their runtime names (an active group, a child run of their own)
                // must still resolve.
                for (const {
                  address: siblingAddress,
                  view,
                } of await readSiblingAttemptViews(
                  stateRoot,
                  siblings,
                  address,
                  joined,
                  action
                )) {
                  assertStartedStepPositionsPreserved(
                    view.steps ?? [],
                    next.steps ?? [],
                    action
                  );
                  assertExecutedChildStepsUnchanged(view, next, action);
                  assertInlineIdsPreserved(
                    view,
                    seenBySibling(next, view),
                    await readChildSegments(
                      WorkflowPaths.childRunsDir(
                        WorkflowPaths.runAddressDir(stateRoot, siblingAddress)
                      )
                    )
                  );
                }
                assertInlineIdsPreserved(
                  joined,
                  next,
                  await readChildSegments(
                    WorkflowPaths.childRunsDir(
                      WorkflowPaths.runAddressDir(stateRoot, address)
                    )
                  )
                );
                const unchangedDefinition =
                  isDeepStrictEqual(beforeRoot, nextRoot) &&
                  isDeepStrictEqual(
                    (joined.steps ?? []).map(definitionOf),
                    (next.steps ?? []).map(definitionOf)
                  ) &&
                  isDeepStrictEqual(
                    (joined.steps ?? []).map(idOf),
                    (next.steps ?? []).map(idOf)
                  ) &&
                  isDeepStrictEqual(
                    joined.parallelGroups ?? [],
                    next.parallelGroups ?? []
                  ) &&
                  isDeepStrictEqual(
                    definitionOf(joined.finalStep),
                    definitionOf(next.finalStep)
                  );
                if (unchangedDefinition) {
                  return {
                    result,
                    workingFile: withoutChildRunName(copy),
                    definitionRevision: rootRevision,
                    rootDefinitionRevision: rootRevision,
                    descriptorRevision: descriptor.revision,
                    timelineRevision: currentState.timelineRevision,
                    effectiveRootKeys: [],
                    changed: false,
                  } satisfies ChildDefinitionCommit<T>;
                }

                // 6. The new body, validated as a workflow of its own.
                const newBody = toRunInlineDefinition(
                  {
                    ...nextRoot,
                    steps: (next.steps ?? []).map(reduceToId),
                    ...(next.parallelGroups?.length
                      ? { parallelGroups: next.parallelGroups }
                      : {}),
                    ...(next.finalStep
                      ? {
                          finalStep: definitionOf(
                            next.finalStep
                          ) as WorkflowStep,
                        }
                      : {}),
                  },
                  body
                );
                const newLevelWrapper = withWrapperBody(level.wrapper, newBody);
                const issues = inlineWorkflowIssues(
                  newLevelWrapper,
                  `Child run`,
                  {
                    runFile: true,
                  }
                );
                if (issues.length)
                  throw new Error(
                    `Cannot ${action}: ${issues.map((issue) => issue.message).join("; ")}`
                  );

                // 7. Prepare every write before the first one: the new root (only
                // the addressed body may differ, §6.3 check 1), the child's
                // definition rebuilt from it, its regenerated `run.json` and the
                // timeline snapshot. Anything that can refuse refuses here.
                const newRoot = replaceWrapperChain(rootFile, levels, newBody);
                assertOnlyAddressedBodyChanged(
                  rootFile,
                  newRoot,
                  levels.map((entry) => entry.pathSegment),
                  action
                );
                const rebuilt = rebuildChildChain(newRoot, address, launches);
                if (!rebuilt)
                  throw new Error(
                    `Cannot ${action}: the committed wrapper does not rebuild`
                  );
                const rebuiltDefinition =
                  rebuilt[rebuilt.length - 1].definition;
                const newCopy = rewriteCopy(
                  copy,
                  joined,
                  next,
                  rebuiltDefinition,
                  newRoot.definitionRevision ?? 1
                );
                const nextState = childRunStateOf(newCopy, currentState);

                // 8. Commit: the root write is the commit point.
                await writeRunFileAtomic(rootPath, newRoot);
                const commit = {
                  result,
                  workingFile: newCopy,
                  definitionRevision: newRoot.definitionRevision ?? 1,
                  rootDefinitionRevision: newRoot.definitionRevision ?? 1,
                  descriptorRevision: descriptor.revision,
                  timelineRevision: nextState.timelineRevision,
                  effectiveRootKeys: changedRootKeys(copy, newCopy).filter(
                    (key) => !locked.has(key)
                  ),
                  changed: true,
                } satisfies ChildDefinitionCommit<T>;

                // 9. The child's own files, derived from the committed root: its
                // `run.json` (a joined child has no other file, §5.3), and the
                // timeline, which records the new revision now rather than at the
                // child's next output (a stopped child is reattached at the
                // revision its manifest records, and may never write output
                // first). A failure here leaves the child lagging its root, which
                // the next transaction repairs; the change itself has landed.
                try {
                  await ChildRunStore.writeState(
                    stateRoot,
                    address,
                    nextState,
                    {
                      skipLock: true,
                    }
                  );
                  await commitChildTimeline(
                    stateRoot,
                    address,
                    nextState.timelineRevision,
                    newCopy,
                    rebuiltDefinition.name
                  );
                } catch (error) {
                  return {
                    ...commit,
                    childError: new Error(
                      `The change was committed to the parent run, but the child run's own files could not be updated (${getErrorMessage(error)}); they are brought up to date on its next change or load`
                    ),
                  };
                }
                return commit;
              }
            );
          })
        )
    );
    if (committed.changed) {
      await ChildDefinitionTransaction.notifyCommit({
        stateRoot,
        address,
        root,
      });
    }
    if ("childError" in committed) throw committed.childError;
    return committed;
  }
}

/** Record `timelineRevision` on the child's timeline; a no-op once it is there. */
async function commitChildTimeline(
  stateRoot: string,
  address: ChildRunAddress,
  timelineRevision: number,
  file: WorkingFile,
  name: string | undefined
): Promise<void> {
  await new OutputHistoryManager(stateRoot).commitDefinitionRevision(
    WorkflowPaths.runAddressManifestPath(stateRoot, address),
    {
      definitionRevision: timelineRevision,
      // Keeps each step's stable id, so an orphan joins `run.json` onto the
      // newest snapshot rather than losing its follow-ups (design §4.2).
      definition: buildChildDefinitionSnapshot(name ?? "", file),
    }
  );
}

/**
 * Bring a joined child whose own files lag its root up to date, and return
 * its `run.json` state as it now stands.
 *
 * The root write is a transaction's commit point; the child's
 * `run.json` and timeline are derived from it afterwards (under the same
 * locks, which are never taken in the other order). If one of those writes
 * failed, or the process died between them, `run.json`'s `definitionHash`
 * no longer matches the definition the root builds for the child. `run.json`
 * is then regenerated from the join (which moves the child's timeline
 * revision), and the timeline records that revision. Only definition state is recovered: runtime the interrupted
 * transform would have written (a promoted group's admission) was never
 * persisted and is not replayed. The engine needs no repair of its own: it
 * loads the join, and its next write regenerates the same files.
 */
async function reconcileLaggingChild(
  stateRoot: string,
  address: ChildRunAddress,
  joined: WorkingFile,
  state: ChildRunState
): Promise<ChildRunState> {
  const shape = withoutChildRunName(joined);
  const expected = childRunStateOf(shape, state);
  const lagging = expected.definitionHash !== state.definitionHash;
  if (lagging) {
    Log.warn(
      `[ChildDefinitionTransaction] Child run ${WorkflowPaths.childRunStatePath(stateRoot, address)} lags its parent run's definition; bringing it up to date`
    );
    await ChildRunStore.writeState(stateRoot, address, expected, {
      skipLock: true,
    });
    await commitChildTimeline(
      stateRoot,
      address,
      expected.timelineRevision,
      shape,
      joined.name
    );
  }
  return lagging ? expected : state;
}

/**
 * §6.3 check 1: a commit changes only the addressed child's definition. Along
 * `path` (the level-1 wrapper's step id or `finalStep`, then each deeper
 * wrapper's inline id), every container must be unchanged apart from the
 * wrapper the path continues through, and that wrapper apart from its
 * body (`workflow` or `resolvedWorkflow.definition`). Snapshot identity and
 * file trust roots stay fixed. The innermost body, the child's definition, is the one
 * thing that may change; the other guards check it. Bodies are compared with
 * their ids filled, since a run-file write fills them.
 */
export function assertOnlyAddressedBodyChanged(
  before: PromptFile,
  after: PromptFile,
  path: readonly string[],
  action: RunContinuationAction
): void {
  const refuse = () =>
    new Error(
      `Cannot ${action} child run: the change reaches outside its own definition`
    );
  let oldContainer: PromptFile = withInlineIdentities(before);
  let newContainer: PromptFile = withInlineIdentities(after);
  for (const segment of path) {
    if (
      !isDeepStrictEqual(
        outsideOf(oldContainer, segment),
        outsideOf(newContainer, segment)
      )
    )
      throw refuse();
    const oldWrapper = resolveInlineWrapper(oldContainer, segment);
    const newWrapper = resolveInlineWrapper(newContainer, segment);
    if (!oldWrapper || !newWrapper) throw refuse();
    if (
      !isDeepStrictEqual(
        maskWrapperBody(oldWrapper),
        maskWrapperBody(newWrapper)
      )
    )
      throw refuse();
    const oldBody = wrapperBodyOf(oldWrapper)!;
    const newBody = wrapperBodyOf(newWrapper)!;
    if (
      oldBody.kind === SUB_WORKFLOW_SOURCE_KINDS.FILE &&
      newBody.kind === SUB_WORKFLOW_SOURCE_KINDS.FILE &&
      !isDeepStrictEqual(
        oldBody.body.trustedExternalRoots,
        newBody.body.trustedExternalRoots
      )
    )
      throw refuse();
    oldContainer = projectInlineDefinition(oldBody.body);
    newContainer = projectInlineDefinition(newBody.body);
  }
}

/** Compare the wrapper envelope while excluding its executable body. */
function maskWrapperBody(step: SubWorkflowStep): unknown {
  if (typeof step.workflow !== "string") return { ...step, workflow: null };
  return {
    ...step,
    resolvedWorkflow: step.resolvedWorkflow
      ? { ...step.resolvedWorkflow, definition: null }
      : undefined,
  };
}

const ADDRESSED_WRAPPER = "<addressed wrapper>";

/** A container with the wrapper `segment` names blanked out (and its revision). */
function outsideOf(container: PromptFile, segment: string): unknown {
  const {
    steps,
    finalStep,
    definitionRevision: _revision,
    ...rest
  } = container as PromptFile & { definitionRevision?: number };
  void _revision;
  return {
    ...rest,
    steps: (steps ?? []).map((step) =>
      step._runtime?.stepId === segment ? ADDRESSED_WRAPPER : step
    ),
    finalStep:
      segment === STEP_KEY_FORMAT.FINAL_STEP ? ADDRESSED_WRAPPER : finalStep,
  };
}

/**
 * A definition's root keys: everything but its steps, groups, final step and
 * runtime. The one definition of "settings" for a child body (harness, model,
 * vars, executionMode, ...), shared by the settings guard and the rebuilt body.
 */
function rootKeysOf<T extends PromptFileWithRuntime>(
  file: T
): Omit<T, "steps" | "parallelGroups" | "finalStep" | "_runtime"> {
  const {
    steps: _steps,
    parallelGroups: _groups,
    finalStep: _finalStep,
    _runtime: _runtimeState,
    ...root
  } = file;
  void _steps;
  void _groups;
  void _finalStep;
  void _runtimeState;
  return root;
}

/**
 * The root keys whose value differs between `before` and `after`, sorted.
 */
export function changedRootKeys(
  before: PromptFile,
  after: PromptFile
): string[] {
  return differentKeys(rootKeysOf(before), rootKeysOf(after)).sort();
}

function differentKeys(before: Obj, after: Obj): string[] {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(
    (key) => !isDeepStrictEqual(before[key], after[key])
  );
}

function reduceToId(step: WorkflowStep): WorkflowStep {
  const id = idOf(step);
  const definition = definitionOf(step) as WorkflowStep;
  return id
    ? ({ ...definition, _runtime: { stepId: id } } as WorkflowStep)
    : definition;
}

/**
 * The view the transforms run on: the child copy's root (its settings and
 * root `_runtime`) with the wrapper body's own steps, groups and final step
 * (authored form, stable ids) carrying the copy's per-step runtime by id. The
 * copy must name the same steps and groups, or it is out of step with its
 * parent and nothing is committed.
 */
function joinedViewOf(
  projection: PromptFile,
  copy: WorkingFile,
  action: string
): WorkingFile {
  const projectedIds = (projection.steps ?? []).map(idOf);
  const copyIds = (copy.steps ?? []).map(idOf);
  const projectedGroups = (projection.parallelGroups ?? []).map((g) => g.id);
  const copyGroups = (copy.parallelGroups ?? []).map((g) => g.id);
  if (
    !isDeepStrictEqual(projectedIds, copyIds) ||
    !isDeepStrictEqual(projectedGroups, copyGroups) ||
    Boolean(projection.finalStep) !== Boolean(copy.finalStep)
  ) {
    throw new Error(
      `Cannot ${action} child run: its definition is out of step with its parent run`
    );
  }
  const runtimeById = new Map(
    (copy.steps ?? []).map((step) => [idOf(step), step._runtime])
  );
  const joined: WorkingFile = {
    ...copy,
    steps: (projection.steps ?? []).map((step) =>
      withRuntime(step, runtimeById.get(idOf(step)))
    ),
    parallelGroups: projection.parallelGroups ?? [],
  };
  if (projection.finalStep)
    joined.finalStep = withRuntime(
      projection.finalStep,
      copy.finalStep?._runtime
    );
  else delete joined.finalStep;
  return joined;
}

/** The root file with the wrapper chain's level-1 body replaced. */
function replaceWrapperChain(
  rootFile: WorkingFile,
  levels: readonly ChildChainLevel[],
  newBody: AuthoredInlineWorkflowDefinition
): WorkingFile {
  const first = levels[0];
  const replaced = replaceInlineWrapper(
    first.wrapper,
    levels.slice(1).map((level) => level.pathSegment),
    newBody,
    { keepIdentities: true }
  );
  const segment = first.address.child[0].segment;
  const isFinal = parseChildRunSegment(segment)?.pass !== undefined;
  const newRoot: WorkingFile = {
    ...rootFile,
    definitionRevision: (rootFile.definitionRevision ?? 1) + 1,
  };
  if (isFinal) {
    newRoot.finalStep = replaced;
  } else {
    const target = resolveChildSegmentStep(rootFile.steps ?? [], segment);
    newRoot.steps = (rootFile.steps ?? []).map((step) =>
      step === target ? replaced : step
    );
  }
  return newRoot;
}

/**
 * The child copy after a commit: the rebuilt definition's steps (a step the
 * transform left unchanged keeps the copy's own definition, so nothing the
 * engine already runs moves), each with the transformed runtime, and the
 * transformed root `_runtime`. It carries the root's revision (the joined one).
 */
function rewriteCopy(
  copy: WorkingFile,
  joined: WorkingFile,
  next: WorkingFile,
  rebuilt: PromptFile & { _runtime?: Partial<WorkingFile["_runtime"]> },
  rootRevision: number
): WorkingFile {
  const copyById = new Map((copy.steps ?? []).map((s) => [idOf(s), s]));
  const joinedById = new Map((joined.steps ?? []).map((s) => [idOf(s), s]));
  const nextById = new Map((next.steps ?? []).map((s) => [idOf(s), s]));
  const steps = (rebuilt.steps ?? []).map((built) => {
    const id = idOf(built);
    const nextStep = nextById.get(id);
    const before = joinedById.get(id);
    const unchanged =
      before !== undefined &&
      nextStep !== undefined &&
      isDeepStrictEqual(definitionOf(before), definitionOf(nextStep));
    const definition = (
      unchanged ? definitionOf(copyById.get(id)) : definitionOf(built)
    ) as WorkflowStep;
    return {
      ...definition,
      _runtime: nextStep?._runtime ?? { stepId: id! },
    } as WorkflowStep;
  });
  // A run file never holds `name` (the manifest names a child), so the copy
  // regenerated from the join does not either.
  const { name: _displayName, ...definition } = rebuilt;
  const newCopy: WorkingFile = {
    ...definition,
    startedAt: copy.startedAt,
    steps,
    definitionRevision: rootRevision,
    _runtime: {
      ...copy._runtime!,
      ...next._runtime,
      ...rebuilt._runtime,
      lastActivityAt: Date.now(),
    },
  };
  if (rebuilt.finalStep) {
    const unchanged = isDeepStrictEqual(
      definitionOf(joined.finalStep),
      definitionOf(next.finalStep)
    );
    const definition = (
      unchanged && copy.finalStep
        ? definitionOf(copy.finalStep)
        : definitionOf(rebuilt.finalStep)
    ) as WorkflowStep;
    newCopy.finalStep = withRuntime(definition, next.finalStep?._runtime);
  } else delete newCopy.finalStep;
  return newCopy;
}
