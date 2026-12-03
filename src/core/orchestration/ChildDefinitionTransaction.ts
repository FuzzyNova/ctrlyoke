import * as fs from "fs/promises";
import { isDeepStrictEqual } from "util";
import type {
  AuthoredInlineWorkflowDefinition,
  PromptFile,
  SubWorkflowStep,
  WorkflowStep,
  WorkingFile,
} from "../../types/CtrlYokeTypes";
import {
  INLINE_ID_FORMAT,
  NODE_ERROR_CODES,
} from "../../types/DashboardConstants";
import type { ChildRunAddress, RunAddress } from "../../types/SubWorkflowTypes";
import {
  parseChildRunSegment,
  resolveChildSegmentStep,
  stepMatchesChildSegment,
} from "../../utils/ChildRunSelector";
import { hasErrnoCode } from "../../utils/ErrorUtils";
import { withFileLock } from "../../utils/FileLockUtils";
import { Log } from "../../utils/Log";
import {
  isNewerRunFile,
  PERSISTED_STORES,
  readSchemaVersion,
  refuseNewerSchema,
} from "../../utils/PersistedSchemaGuard";
import {
  isUntrustedRunDefinition,
  verifyRunDefinitionFile,
} from "../../utils/RunDefinitionAnchor";
import { hasStarted } from "../../utils/StepStatusDerivation";
import * as WorkflowPaths from "../../utils/WorkflowPaths";
import { joinChildRun } from "../ChildDefinitionBuilder";
import { inlineIdAllocator, type InlineIdAllocator } from "../InlineIdentity";
import {
  projectInlineDefinition,
  replaceInlineWrapper,
  toRunInlineDefinition,
} from "../InlineProjection";
import { inlineWorkflowIssues } from "../PromptFileParser";
import { assertStartedStepPositionsPreserved } from "../StepIdentity";
import { WorkingFileManager } from "../WorkingFileManager";
import {
  buildDefinitionSnapshot,
  stripViewOnlyWorkflowStepFields,
} from "../WorkflowStepSanitizer";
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
  ids: InlineIdAllocator
) => { workingFile: WorkingFile; result: T };

export interface ChildDefinitionCommit<T> {
  result: T;
  /** The child's run file after the commit (the join; the derived copy mirrors it until 17b). */
  workingFile: WorkingFile;
  /**
   * The child's joined revision after the commit: the root run file's. It is
   * the token callers echo, since the derived copy they still read carries it.
   */
  definitionRevision: number;
  /** The root run file's revision after the commit. */
  rootDefinitionRevision: number;
  descriptorRevision: number;
  /** Whether anything was written; an identical result writes nothing. */
  changed: boolean;
}

export interface ChildDefinitionMutationOptions {
  /** The action, for refusal messages (`append`, `edit`, …). */
  readonly action: string;
  readonly lineageRepository?: WorkflowLineageRepository;
}

/** A committed child definition, for live instances that should adopt it. */
export interface ChildDefinitionCommitted {
  readonly stateRoot: string;
  readonly address: ChildRunAddress;
  readonly root: RunAddress;
}

type CommitListener = (committed: ChildDefinitionCommitted) => unknown;
const commitListeners = new Set<CommitListener>();

type Obj = Record<string, unknown>;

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
function assertExecutedChildStepsUnchanged(
  before: WorkingFile,
  after: WorkingFile,
  action: string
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
  const finalStarted =
    hasStarted(before.finalStep) ||
    (before._runtime?.finalStep?.loopCount ?? 0) > 0 ||
    before._runtime?.finalStep?.phase !== undefined;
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

/**
 * Ids are the keys `run.json`, `activeParallelGroup` and `children/<id>/`
 * use, so a commit may not drop one that holds state, reuse one for another
 * step, or leave the active group's id naming nothing (design §6.3).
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
  for (const step of before.steps ?? []) {
    if (hasRuntimeContent(step) && !afterIds.includes(idOf(step)))
      throw new Error(
        `Step ${idOf(step)} of the child run holds runtime and cannot be removed`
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
 * Lock order: root descriptor, root run file, child copy (and its
 * `run.json`, inside the copy's writer). No writer holds a child lock while
 * taking a root lock, so there is no cycle.
 *
 * The engine executes from the join (design §5.3): the transaction reads the
 * child's runtime from `run.json`, checks the caller's revision against the
 * root's, and regenerates the derived copy (which mirrors into `run.json`)
 * from the new join. The copy exists only for readers not yet converted
 * (until 17b) and is never read here.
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
    const chain = await ChildRunStore.readLaunchChain(stateRoot, address);
    const selfContained = chain.levels.find((level) => !level.claimsJoined);
    if (selfContained)
      throw new Error(
        `Cannot ${action} child run: it keeps its own definition (it is not joined to its parent run)`
      );
    const rejected = chain.levels.find((level) => level.rejection);
    if (rejected)
      throw new Error(`Cannot ${action} child run: ${rejected.rejection}`);
    if (state === undefined)
      throw new Error(
        `Cannot ${action} child run: its run state is missing (${statePath})`
      );
    const launches = chain.levels.map((level) => level.launch!);

    // 2. Locks: root descriptor, root run file, child copy.
    const rootPath = WorkflowPaths.runAddressFilePath(stateRoot, root);
    const copyPath = WorkflowPaths.runAddressFilePath(stateRoot, address);
    const committed = await withFileLock(
      WorkflowPaths.descriptorPath(stateRoot, address.workflowKey),
      () =>
        withFileLock(rootPath, () =>
          withFileLock(copyPath, async () => {
            // 3. Read and check under the locks.
            const descriptor = await lineageRepository.readDescriptor(
              stateRoot,
              address.workflowKey
            );
            if (descriptor.pendingEdit)
              throw new Error(
                `Cannot ${action} while this workflow has a draft or pending continuation`
              );
            const verified = await verifyRunDefinitionFile(rootPath);
            if (!verified)
              throw new Error(`Cannot ${action}: the parent run is missing`);
            if (isUntrustedRunDefinition(verified.verdict))
              throw new Error(
                `Cannot ${action} child run: the root run's definition changed outside ctrlyoke`
              );
            const rootFile = verified.workingFile;
            if (isNewerRunFile(rootFile))
              refuseNewerSchema(
                PERSISTED_STORES.RUN_FILE,
                rootFile._runtime?.schemaVersion as number,
                rootPath
              );
            const levels = rebuildChildChain(rootFile, address, launches);
            if (!levels)
              throw new Error(
                `Cannot ${action} child run: its wrapper is missing from the parent run`
              );
            // The child as the engine sees it: the rebuilt definition with its
            // `run.json` runtime (design §5.1). The derived copy is never read.
            const level = levels[levels.length - 1];
            const currentState = await ChildRunStore.readState(
              stateRoot,
              address
            );
            const rootRevision = rootFile.definitionRevision ?? 1;
            const copy = joinChildRun(
              level.definition,
              currentState,
              rootRevision
            );
            // The joined revision is the root's, and so is the check.
            assertDefinitionRevision(expectedRevision, rootRevision);
            if (copy._runtime?.pendingRewind)
              throw new Error(
                `Cannot ${action} child run while a continuation from an earlier step is pending`
              );
            const body = level.wrapper
              .workflow as AuthoredInlineWorkflowDefinition;
            const joined = joinedViewOf(body, copy, action);

            // 4. The transform, with ids in the body's scheme.
            const { workingFile: next, result } = transform(
              structuredClone(joined),
              inlineIdAllocator(joined)
            );

            // 5. Nested-path guard.
            assertStartedStepPositionsPreserved(
              joined.steps ?? [],
              next.steps ?? [],
              action
            );
            assertExecutedChildStepsUnchanged(joined, next, action);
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
                workingFile: copy,
                definitionRevision: rootRevision,
                rootDefinitionRevision: rootRevision,
                descriptorRevision: descriptor.revision,
                changed: false,
              } satisfies ChildDefinitionCommit<T>;
            }

            // 6. The new body, validated as a workflow of its own.
            const newBody = toRunInlineDefinition(
              {
                ...projectionRootOf(body),
                steps: (next.steps ?? []).map(reduceToId),
                ...(next.parallelGroups?.length
                  ? { parallelGroups: next.parallelGroups }
                  : {}),
                ...(next.finalStep
                  ? { finalStep: definitionOf(next.finalStep) as WorkflowStep }
                  : {}),
              },
              body
            );
            const newLevelWrapper: SubWorkflowStep = {
              ...level.wrapper,
              workflow: newBody,
            };
            const issues = inlineWorkflowIssues(newLevelWrapper, `Child run`, {
              runFile: true,
            });
            if (issues.length)
              throw new Error(
                `Cannot ${action}: ${issues.map((issue) => issue.message).join("; ")}`
              );

            // 7. Commit into the root: replace the level-1 wrapper's body,
            // keeping the root step's own `_runtime` and every other step.
            const newRoot = replaceWrapperChain(rootFile, levels, newBody);
            await writeRunFileAtomic(rootPath, newRoot);

            // 8. Regenerate the derived copy from the new join (until 17b),
            // keeping its runtime; its write mirrors into `run.json`, whose
            // timeline revision moves because the built definition did.
            const rebuilt = rebuildChildChain(newRoot, address, launches);
            if (!rebuilt)
              throw new Error(
                `Cannot ${action}: the committed wrapper does not rebuild`
              );
            const newCopy = rewriteCopy(
              copy,
              joined,
              next,
              rebuilt[rebuilt.length - 1].definition,
              newRoot.definitionRevision ?? 1
            );
            await WorkingFileManager.writeWorkingFileAtomic(copyPath, newCopy, {
              skipLock: true,
            });
            // The child's timeline records the new revision now, not at its
            // next output: a stopped child is reattached at the revision its
            // manifest records, and it may never write output again first.
            await new OutputHistoryManager(stateRoot).commitDefinitionRevision(
              WorkflowPaths.runAddressManifestPath(stateRoot, address),
              {
                definitionRevision: childRunStateOf(newCopy, currentState)
                  .timelineRevision,
                definition: buildDefinitionSnapshot(
                  rebuilt[rebuilt.length - 1].definition.name ?? "",
                  newCopy.steps ?? [],
                  undefined,
                  newCopy.finalStep,
                  newCopy.worktree,
                  newCopy.parallelGroups
                ),
              }
            );
            return {
              result,
              workingFile: newCopy,
              definitionRevision: newRoot.definitionRevision ?? 1,
              rootDefinitionRevision: newRoot.definitionRevision ?? 1,
              descriptorRevision: descriptor.revision,
              changed: true,
            } satisfies ChildDefinitionCommit<T>;
          })
        )
    );
    if (committed.changed) {
      for (const listener of [...commitListeners]) {
        try {
          await listener({ stateRoot, address, root });
        } catch (error) {
          Log.warn(
            `[ChildDefinitionTransaction] A live instance could not adopt the committed child definition: ${String(error)}`
          );
        }
      }
    }
    return committed;
  }
}

/** The body's projection without its steps, groups and final step: its root keys. */
function projectionRootOf(body: AuthoredInlineWorkflowDefinition): PromptFile {
  const {
    steps: _steps,
    parallelGroups: _groups,
    finalStep: _finalStep,
    ...root
  } = projectInlineDefinition(body);
  void _steps;
  void _groups;
  void _finalStep;
  return root as PromptFile;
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
  body: AuthoredInlineWorkflowDefinition,
  copy: WorkingFile,
  action: string
): WorkingFile {
  const projection = projectInlineDefinition(body);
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
    newRoot.finalStep = {
      ...(rootFile.finalStep as SubWorkflowStep),
      workflow: replaced.workflow,
    };
  } else {
    const target = resolveChildSegmentStep(rootFile.steps ?? [], segment);
    newRoot.steps = (rootFile.steps ?? []).map((step) =>
      step === target
        ? ({
            ...(step as SubWorkflowStep),
            workflow: replaced.workflow,
          } as WorkflowStep)
        : step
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
  rebuilt: PromptFile,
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
  const { name: _displayName, ...copyWithoutName } = copy;
  void _displayName;
  const newCopy: WorkingFile = {
    ...copyWithoutName,
    steps,
    parallelGroups: rebuilt.parallelGroups ?? [],
    definitionRevision: rootRevision,
    _runtime: {
      ...copy._runtime!,
      ...next._runtime,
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
