import {
  adoptLinkedSteps,
  detachStaleLinks,
  linkScopeAfterPatch,
} from "../types/StepPresetLinks";
import { writeChildLaunchAnchor } from "../utils/RunDefinitionAnchor";
import {
  isChildRunAddress,
  SUB_WORKFLOW_SOURCE_KINDS,
} from "../types/SubWorkflowTypes";
import * as fs from "fs/promises";
import { isDeepStrictEqual } from "util";
import * as path from "path";
import * as crypto from "crypto";
import { streamFileLines } from "../utils/TextLines";
import {
  childPathKey,
  parseChildRunSegment,
  stepMatchesChildSegment,
} from "../utils/ChildRunSelector";
import { TIMELINE_EVENT_TYPES } from "../types/WorkflowTimelineTypes";
import type {
  RunRef,
  WorkflowKey,
  WorkflowRuntimeState,
  WorkflowStep,
  PromptRuntimeMetadata,
  WorkingFile,
  SubWorkflowRuntimeMetadata,
  WorkingFileRuntime,
  ActiveParallelGroupRuntime,
  WorkingFileWorktreeRuntimePatch,
  WorkflowTokenTotals,
  WorkflowLineageCreationOptions,
  TestLineageLaunch,
  ParallelGroupDefinition,
  PromptFile,
} from "../types/CtrlYokeTypes";
import type { FinalStepRuntimeState } from "../types/CtrlYokeTypes";
import type { RunSettingsSnapshot } from "../types/RunSettingsSnapshot";
import type {
  ChildRunAddress,
  ChildRunLaunchContext,
  ChildRunLaunchTarget,
  RunAddress,
} from "../types/SubWorkflowTypes";
import {
  ACTIVE_EXECUTION_STATES,
  EXECUTION_STATES,
  IN_FLIGHT_EXECUTION_STATES,
  INITIAL_TIMELINE_REVISION,
  PROMPT_PROPERTIES,
  RUN_CONTINUATION_ACTIONS,
  QUEUE_POSITION,
  RUN_DEFINITION_DECISIONS,
  RUN_DEFINITION_INTEGRITY,
  STEP_KEY_FORMAT,
  WORKTREE_EDIT_KINDS,
  type HarnessId,
  type QueuePosition,
  type RunDefinitionChange,
  type RunDefinitionDecision,
  type RunDefinitionIntegrity,
  NODE_ERROR_CODES,
} from "../types/DashboardConstants";
import { isRecord } from "../utils/JsonTypeGuards";
import { mergePresetsPatch } from "../utils/PresetsPatch";
import {
  PRESETS_PATCH_ACTIONS,
  type PresetsPatch,
} from "../types/PresetsPatch";
import {
  applyStepPresetMutation,
  stepPresetRenames,
  type StepPresetMutation,
} from "../utils/StepPresetMutation";
import { pathsEqual } from "../utils/PathCasing";
import type {
  ExecutionState,
  RunCancelCause,
} from "../types/DashboardConstants";
import { Log } from "../utils/Log";
import { getErrorMessage, hasErrnoCode } from "../utils/ErrorUtils";
import { ConfigurationUtils } from "../utils/ConfigurationUtils";
import { withFileLock } from "../utils/FileLockUtils";
import {
  renameDirectoryNoReplace,
  writeFileAtomic,
} from "../utils/AtomicFileUtils";
import { runStateWriteOptions } from "../utils/RunStateWrites";
import {
  anchorRunDefinitionOnDisk,
  launchContextHashFor,
  assertTrustedRewindBase,
  describeRunDefinitionChanges,
  isRunDefinitionChangedError,
  isUntrustedRunDefinition,
  restoreTrustedRunDefinition,
  runDefinitionHashOf,
  verifyRunDefinitionFile,
  writeAnchoredRunDefinition,
  type AnchoredWriteOptions,
  type ChangedRunDefinitionVerdict,
  type UntrustedRunDefinitionVerdict,
  RunDefinitionChangedError,
} from "../utils/RunDefinitionAnchor";
import { invalidateRunSummaryFor } from "./orchestration/RunSummaryCache";
import * as WorkflowPaths from "../utils/WorkflowPaths";
import {
  assertBulkWorkflowStepUpdateAllowed,
  buildDefinitionSnapshot,
  mergeWorkflowStepUpdate,
  normalizeAgentSelection,
  stripStepRuntime,
  stripTimelineDuplicatedWorkingFileOutput,
  stripViewOnlyWorkflowStepFields,
} from "./WorkflowStepSanitizer";
import { carryResolvedWorkflow } from "./ResolvedWorkflowSnapshot";
import { WorkflowLineageRepository } from "./orchestration/WorkflowLineageRepository";
import {
  assertEditableDuringExecution,
  assertRunNotImportedViewOnly,
  protectedTerminalFailureOf,
  rewindTargetedFailure,
} from "./orchestration/RunContinuationService";
import {
  assertDefinitionRevision,
  assertDescriptorRevision,
} from "./orchestration/RevisionPrecondition";
import {
  RunContinuationService,
  transformFinalStep,
} from "./orchestration/RunContinuationService";
import { TimelineRecorder } from "./orchestration/TimelineRecorder";
import { ChildDefinitionTransaction } from "./orchestration/ChildDefinitionTransaction";
import { lockedStartedChildRootKeys } from "./RootDefinitionAdoption";
import {
  childRunStateOf,
  joinedChildStatePath,
  joinedChildStatePathForWrite,
  withRunWriteLock,
  writeChildRunStateFile,
  writeJoinedChildState,
} from "./orchestration/ChildRunStateFile";
import {
  ChildRunStore,
  rebuildChildChain,
  builtDefinitionHashOf,
  wrapperBodyHashOf,
} from "./orchestration/ChildRunStore";
import {
  normalizeParsedWorkingFile,
  readWorkingFileFromDisk,
} from "./orchestration/RunFileReader";
import { expandStepPresetReferences } from "../types/StepPresetLinks";
import { reexpandLinkedStepsForPresetChange } from "../types/LinkedStepWrites";
import { collapseLinkedStepsForWrite } from "./orchestration/RunFileWriter";
import { buildChildDefinitionSnapshot } from "./ChildDefinitionBuilder";
import { readRunLaunchContext } from "./orchestration/RunLaunchContextReader";
import {
  getTerminalFailureRetry,
  reorderMovesProtectedFailure,
  terminalFailureMutationMessage,
} from "../utils/StepStatusDerivation";
import {
  ensureStepIds,
  findStepById,
  findStepIndexById,
  resetStepRuntimeForRewind,
} from "./StepIdentity";
import {
  inlineIdAllocator,
  isInlineGroupId,
  isInlineStepId,
  withInlineIdentities,
  type InlineIdAllocator,
} from "./InlineIdentity";
import { assertUndoRedoPreservesExecutedSteps } from "./UndoRedoStepGuard";
import {
  assertWritableSchema,
  isNewerSchemaError,
  isNewerRunFile,
  PERSISTED_STORES,
  prepareRunFileForWrite,
  refuseNewerSchema,
} from "../utils/PersistedSchemaGuard";
import {
  assertNoParallelSiblingReferences,
  insertParallelGroupSteps,
  normalizeParallelGroupTopology,
  reorderParallelGroupPendingSteps,
  type PendingParallelGroupRange,
  replaceParallelGroupStep,
  resolveParallelGroupInsertIndex,
  snapParallelGroupIndex,
  PARALLEL_GROUP_INSERT_POSITIONS,
  type ParallelGroupInsertPlacement,
} from "./ParallelGroupTopology";
import {
  describeShiftedStepReferences,
  describeStepInsertion,
  findShiftedStepReferences,
  STEP_REFERENCE_CHANGES,
  withWarning,
} from "./StepReferenceShifts";

function normalizeWorkflowPropertyValue(key: string, value: unknown): unknown {
  return key === PROMPT_PROPERTIES.AGENT &&
    (typeof value === "string" || value === null)
    ? normalizeAgentSelection(value)
    : value;
}

/**
 * Applies a workflow-level property patch to `target`, returning only the keys
 * whose persisted value actually changed.
 *
 * The comparison is **deep** on purpose. Several workflow properties are objects
 * or arrays (`endCondition`, `preCondition`, `toolPermissions`, `mcpServers`,
 * `hooks`, `skills`, `worktree`, …), and a reference comparison reports every
 * one of them as changed on every write — the client always posts a freshly
 * deserialized object. That made `definitionRevision` climb on writes that
 * persisted nothing, which is the manufactured half of "Definition revision
 * conflict" during fast editing/undo: each no-op write superseded the revision
 * the client was still holding, and the next real action was rejected against a
 * revision it had no way to have learned yet. The tell in
 * `ctrlyoke-<timestamp>.log` is a properties `write analysis` line whose
 * `definitionRevision` is `"changed"` while every attempted field is `"no-op"`.
 *
 * Shared by the instance-owned path (`updateWorkingFileProperties`) and the
 * addressed-run path (`updatePropertiesAtRun`) so the two cannot drift.
 *
 * It also keeps `_runtime.settingsDefaultedKeys` in step: an applied key named
 * in `options.settingsDefaultedKeys` was backfilled from settings, and any
 * other applied key is now the author's own value.
 */
export function applyWorkflowPropertyWrites(
  target: Record<string, unknown>,
  properties: Record<string, unknown>,
  options: {
    onlyIfUndefined?: boolean;
    allowDeletes?: boolean;
    settingsDefaultedKeys?: readonly string[];
    cliVarNames?: readonly string[];
  } = {}
): string[] {
  const previousVars = target[PROMPT_PROPERTIES.VARS];
  const appliedKeys = applyPropertyValues(target, properties, options);
  recordSettingsDefaultedKeys(
    target,
    appliedKeys,
    options.settingsDefaultedKeys ?? []
  );
  // As an explicit write unmarks a settings default, it unmarks a `--var` name.
  if (appliedKeys.includes(PROMPT_PROPERTIES.VARS)) {
    unmarkWrittenCliVars(target, previousVars);
  }
  if (options.cliVarNames) recordCliVarNames(target, options.cliVarNames);
  return appliedKeys;
}

/**
 * Record the root run's settings snapshot in `_runtime.settingsSnapshot`. The
 * first snapshot wins: the file's defaults were computed from it, so a later
 * writer cannot replace it. A file with no root `_runtime` records nothing.
 * Returns whether the file changed.
 */
export function recordSettingsSnapshot(
  target: CliVarRecordTarget,
  snapshot: RunSettingsSnapshot
): boolean {
  const runtime = rootRuntime(target);
  if (!runtime || runtime.settingsSnapshot !== undefined) return false;
  runtime.settingsSnapshot = snapshot;
  return true;
}

/** What a workflow-level property write reports. */
export interface WorkingFilePropertiesResult {
  workingFile: WorkingFile;
  appliedKeys: string[];
  /** The joined wrapper's authored values for an inverse property patch. */
  previousProperties?: Record<string, unknown>;
  /** Linked steps were rewritten because `stepPresets` changed. */
  stepsChanged?: boolean;
}

interface ChildPropertyWriteOptions {
  onlyIfUndefined?: boolean;
  allowDeletes?: boolean;
  resolveProperties?: (workingFile: WorkingFile) => Record<string, unknown>;
  stepPresetRenames?: Readonly<Record<string, string>>;
}

/** Remove the display name from a child's joined run view. */
export function withoutChildRunName(file: WorkingFile): WorkingFile {
  const { name: _displayName, ...rest } = file;
  void _displayName;
  return rest;
}

/**
 * Replace a run's steps with an undo/redo snapshot: the pure half of
 * {@link WorkingFileManager.syncStepsForUndoRedoAtRun}, so a joined child's
 * transaction runs the same guards on its joined view (design §6.6). Preserves
 * `_runtime` from the source step with the same `stepId`; for incoming steps
 * without an ID, it falls back to the same index. Otherwise it trusts whatever
 * `_runtime` the restored snapshot carries. `ids` mints ids in the child
 * body's scheme; omitted, new steps get random ones as a top-level run's
 * always have. The caller bumps `definitionRevision`.
 */
export function transformUndoRedo(
  source: WorkingFile,
  newSteps: WorkflowStep[],
  parallelGroups?: ParallelGroupDefinition[],
  ids?: InlineIdAllocator
): { workingFile: WorkingFile; result: undefined } {
  const existingTopology = normalizeParallelGroupTopology({
    steps: source.steps ?? [],
    parallelGroups: source.parallelGroups,
  });
  const incomingTopology = normalizeParallelGroupTopology({
    steps: newSteps,
    parallelGroups: parallelGroups ?? existingTopology.parallelGroups,
  });
  const failureRetry = getTerminalFailureRetry({
    executionState: source._runtime?.executionState,
    currentIndex: source._runtime?.currentIndex,
    steps: existingTopology.steps,
    parallelGroups: existingTopology.parallelGroups,
  });
  assertUndoRedoPreservesExecutedSteps(
    existingTopology.steps,
    incomingTopology.steps,
    new Set(failureRetry?.resetIndices ?? [])
  );
  const identifiedSteps = ensureStepIds(
    incomingTopology.steps,
    existingTopology.steps,
    ids
  );
  const nextSteps = identifiedSteps.map((newStep, index) => {
    const persistableStep = stripViewOnlyWorkflowStepFields(newStep);
    const stepId = persistableStep._runtime?.stepId;
    const existing =
      (stepId === undefined
        ? undefined
        : findStepById(existingTopology.steps, stepId)) ??
      (stepId === undefined ? existingTopology.steps[index] : undefined);
    const hasExecutionRuntime = Object.keys(
      persistableStep._runtime ?? {}
    ).some((key) => key !== "stepId");
    // A snapshot is never taken from the restored step: the recorded one
    // stays while the step names the same file.
    if (hasExecutionRuntime) {
      return carryResolvedWorkflow(existing, persistableStep);
    }
    return carryResolvedWorkflow(
      existing,
      existing?._runtime
        ? {
            ...persistableStep,
            _runtime: {
              ...existing._runtime,
              ...(stepId === undefined ? {} : { stepId }),
            },
          }
        : persistableStep
    );
  });
  return {
    workingFile: {
      ...source,
      steps: nextSteps,
      parallelGroups: incomingTopology.parallelGroups,
    },
    result: undefined,
  };
}

/**
 * Replace a joined child's definition with `staged`, an edit staged on a
 * session queue built from the child's join (design §6.5, §6.6). Each step
 * keeps the runtime `source` holds for its id, so runtime written after the
 * session was read is never rolled back. A step or group `source` does not
 * know keeps an id in the body's scheme (a redo restores the id it had) and
 * otherwise (a UUID a session queue minted) takes the next unused one. The
 * executed-step guard of {@link transformUndoRedo} runs. The final step keeps
 * its runtime, and a staged definition without one removes it.
 */
export function transformDefinitionReplacement(
  source: WorkingFile,
  staged: Pick<WorkingFile, "steps" | "parallelGroups" | "finalStep"> & {
    /** Presets the edit added to the child's catalogs; a conflict refuses it. */
    presets?: PresetsPatch;
  }
): { workingFile: WorkingFile; result: undefined } {
  const mergedPresets = mergePresetsPatch(
    source,
    staged.presets,
    PRESETS_PATCH_ACTIONS.SAVE_STEP
  );
  const runtimeById = new Map(
    (source.steps ?? []).flatMap((step) =>
      step._runtime?.stepId ? [[step._runtime.stepId, step._runtime]] : []
    )
  );
  const knownGroups = new Set(
    (source.parallelGroups ?? []).map((group) => group.id)
  );
  const stagedSteps = staged.steps ?? [];
  const stagedGroups = staged.parallelGroups ?? [];
  const keepsStepId = (id: string | undefined): id is string =>
    id !== undefined && (runtimeById.has(id) || isInlineStepId(id));
  const keepsGroupId = (id: string) =>
    knownGroups.has(id) || isInlineGroupId(id);
  const ids = inlineIdAllocator({
    steps: [
      ...(source.steps ?? []),
      ...stagedSteps.filter((step) => keepsStepId(step._runtime?.stepId)),
    ],
    parallelGroups: [
      ...(source.parallelGroups ?? []),
      ...stagedGroups.filter((group) => keepsGroupId(group.id)),
    ],
  });
  const steps = stagedSteps.map((step) => {
    const { _runtime: stagedRuntime, ...definition } =
      stripViewOnlyWorkflowStepFields(step);
    const id = stagedRuntime?.stepId;
    const runtime = id === undefined ? undefined : runtimeById.get(id);
    return {
      ...definition,
      _runtime: runtime
        ? { ...runtime }
        : { stepId: keepsStepId(id) ? id : ids.stepId() },
    } as WorkflowStep;
  });
  const parallelGroups = stagedGroups.map((group) =>
    keepsGroupId(group.id) ? { ...group } : { ...group, id: ids.groupId() }
  );
  const { workingFile } = transformUndoRedo(source, steps, parallelGroups);
  const next: WorkingFile = { ...workingFile, ...(mergedPresets ?? {}) };
  if (staged.finalStep) {
    const { _runtime: _stagedRuntime, ...definition } =
      stripViewOnlyWorkflowStepFields(staged.finalStep);
    void _stagedRuntime;
    next.finalStep = {
      ...definition,
      ...(source.finalStep?._runtime
        ? { _runtime: { ...source.finalStep._runtime } }
        : {}),
    } as WorkflowStep;
  } else {
    delete next.finalStep;
  }
  return { workingFile: next, result: undefined };
}

/** What the `cliVarNames` helpers read and write: any working-file shape, typed loosely. */
export interface CliVarRecordTarget {
  _runtime?: unknown;
  vars?: unknown;
}

function isWorkingFileRuntime(value: unknown): value is WorkingFileRuntime {
  return isRecord(value);
}

/** The root `_runtime`, when the target has one. */
function rootRuntime(
  target: CliVarRecordTarget
): WorkingFileRuntime | undefined {
  return isWorkingFileRuntime(target._runtime) ? target._runtime : undefined;
}

/**
 * Add `names` (possibly none) to the root `_runtime.cliVarNames` (sorted, no
 * duplicates), creating the record when the file has none. A file with no root
 * `_runtime` records nothing.
 */
export function recordCliVarNames(
  target: CliVarRecordTarget,
  names: readonly string[]
): void {
  const runtime = rootRuntime(target);
  if (!runtime) return;
  runtime.cliVarNames = [
    ...new Set([...(runtime.cliVarNames ?? []), ...names]),
  ].sort();
}

/** The names whose value differs between two `vars` maps (added, removed or changed). */
export function changedVarNames(before: unknown, after: unknown): string[] {
  const previous = isRecord(before) ? before : {};
  const next = isRecord(after) ? after : {};
  return [...new Set([...Object.keys(previous), ...Object.keys(next)])].filter(
    (name) => !isDeepStrictEqual(previous[name], next[name])
  );
}

/**
 * Remove from the recorded `_runtime.cliVarNames` every name a write of `vars`
 * changed: it is the author's value now. A file with no record (written before
 * it existed) stays without one, so a reader still knows it cannot tell.
 */
export function unmarkWrittenCliVars(
  target: CliVarRecordTarget,
  previousVars: unknown
): void {
  const runtime = rootRuntime(target);
  if (!runtime?.cliVarNames) return;
  const changed = new Set(changedVarNames(previousVars, target.vars));
  runtime.cliVarNames = runtime.cliVarNames.filter(
    (name) => !changed.has(name)
  );
}

/**
 * Mark the applied keys that were backfilled from settings in the root
 * `_runtime.settingsDefaultedKeys`, and unmark every other applied key. A file
 * with no root `_runtime` records nothing.
 */
export function recordSettingsDefaultedKeys(
  target: Record<string, unknown>,
  appliedKeys: readonly string[],
  settingsDefaultedKeys: readonly string[]
): void {
  const runtime = target._runtime as WorkingFileRuntime | undefined;
  if (!runtime || appliedKeys.length === 0) return;
  const defaulted = new Set(runtime.settingsDefaultedKeys ?? []);
  const fromSettings = new Set(settingsDefaultedKeys);
  for (const key of appliedKeys) {
    if (fromSettings.has(key) && target[key] !== undefined) defaulted.add(key);
    else defaulted.delete(key);
  }
  if (defaulted.size > 0) runtime.settingsDefaultedKeys = [...defaulted].sort();
  else delete runtime.settingsDefaultedKeys;
}

/** Attempts a child run publish makes before giving up on a contended segment. */
const MAX_CHILD_ATTEMPT_PUBLISH_TRIES = 25;

/**
 * The settings-defaulted keys a new run inherits from the file it is built
 * from, minus keys the new run sets explicitly.
 */
function carriedSettingsDefaultedKeys(
  source: Pick<WorkingFile, "_runtime"> | undefined,
  explicitKeys: readonly string[] = []
): Pick<WorkingFileRuntime, "settingsDefaultedKeys"> {
  const keys = (source?._runtime?.settingsDefaultedKeys ?? []).filter(
    (key) => !explicitKeys.includes(key)
  );
  return keys.length > 0 ? { settingsDefaultedKeys: keys } : {};
}

/**
 * The settings snapshot a new run inherits from the file it is built from. It
 * travels with the run's `settingsDefaultedKeys`: both describe the settings
 * the root's backfilled values were computed from, and a new run copies those
 * values from its source.
 */
function carriedSettingsSnapshot(
  source: Pick<WorkingFile, "_runtime"> | undefined
): Pick<WorkingFileRuntime, "settingsSnapshot"> {
  const snapshot = source?._runtime?.settingsSnapshot;
  return snapshot ? { settingsSnapshot: structuredClone(snapshot) } : {};
}

/** The CLI `--var` names a new run inherits with the `vars` it copies from its source. */
function carriedCliVarNames(
  source: Pick<WorkingFile, "_runtime"> | undefined
): Pick<WorkingFileRuntime, "cliVarNames"> {
  const names = source?._runtime?.cliVarNames;
  // An empty record is a statement ("no --var"), so it is carried too; only a
  // source with no record at all (written before it existed) carries none.
  return names ? { cliVarNames: [...names] } : {};
}

function applyPropertyValues(
  target: Record<string, unknown>,
  properties: Record<string, unknown>,
  options: { onlyIfUndefined?: boolean; allowDeletes?: boolean }
): string[] {
  const appliedKeys: string[] = [];
  for (const [key, value] of Object.entries(properties)) {
    if (value === undefined) {
      if (options.allowDeletes && target[key] !== undefined) {
        delete target[key];
        appliedKeys.push(key);
      }
      continue;
    }

    if (options.onlyIfUndefined && target[key] !== undefined) {
      continue;
    }

    const persistedValue = normalizeWorkflowPropertyValue(key, value);
    if (!isDeepStrictEqual(target[key], persistedValue)) {
      target[key] = persistedValue;
      appliedKeys.push(key);
    }
  }
  return appliedKeys;
}

type WorkingFileWriteOptions = {
  skipLock?: boolean;
  operation?: string;
  attemptedFields?: readonly string[];
  anchor?: AnchoredWriteOptions;
};

type WorkingFileFieldStatus = "added" | "removed" | "changed" | "no-op";

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function getFieldChangeStatuses(
  before: Record<string, unknown> | undefined,
  after: Record<string, unknown> | undefined,
  excludedFields: ReadonlySet<string> = new Set()
): Record<string, WorkingFileFieldStatus> {
  const fields = new Set([
    ...Object.keys(before ?? {}),
    ...Object.keys(after ?? {}),
  ]);
  const statuses: Record<string, WorkingFileFieldStatus> = {};

  for (const field of fields) {
    if (excludedFields.has(field)) {
      continue;
    }
    const beforeHasField = before ? Object.hasOwn(before, field) : false;
    const afterHasField = after ? Object.hasOwn(after, field) : false;
    if (
      beforeHasField &&
      afterHasField &&
      isDeepStrictEqual(before?.[field], after?.[field])
    ) {
      statuses[field] = "no-op";
    } else if (!beforeHasField && afterHasField) {
      statuses[field] = "added";
    } else if (beforeHasField && !afterHasField) {
      statuses[field] = "removed";
    } else {
      statuses[field] = "changed";
    }
  }

  return statuses;
}

function getRuntimeChangeSummary(
  before: WorkingFile | undefined,
  after: WorkingFile
): {
  workflow: Record<string, WorkingFileFieldStatus>;
  steps: Record<string, WorkingFileFieldStatus>;
  finalStep: Record<string, WorkingFileFieldStatus>;
} {
  const beforeSteps = before?.steps ?? [];
  const afterSteps = after.steps ?? [];
  const stepStatuses: Record<string, WorkingFileFieldStatus> = {};
  for (
    let index = 0;
    index < Math.max(beforeSteps.length, afterSteps.length);
    index++
  ) {
    const statuses = getFieldChangeStatuses(
      asRecord(beforeSteps[index]?._runtime),
      asRecord(afterSteps[index]?._runtime)
    );
    for (const [field, status] of Object.entries(statuses)) {
      stepStatuses[`steps[${index}]._runtime.${field}`] = status;
    }
  }

  const finalStepStatuses = getFieldChangeStatuses(
    asRecord(before?.finalStep?._runtime),
    asRecord(after.finalStep?._runtime)
  );

  return {
    workflow: getFieldChangeStatuses(
      asRecord(before?._runtime),
      asRecord(after._runtime)
    ),
    steps: stepStatuses,
    finalStep: Object.fromEntries(
      Object.entries(finalStepStatuses).map(([field, status]) => [
        `finalStep._runtime.${field}`,
        status,
      ])
    ),
  };
}

function getRuntimeValues(workingFile: WorkingFile | undefined): {
  workflow: WorkingFileRuntime | undefined;
  steps: Record<number, WorkflowStep["_runtime"]>;
  finalStep: WorkflowStep["_runtime"];
} {
  const steps: Record<number, WorkflowStep["_runtime"]> = {};
  for (const [index, step] of (workingFile?.steps ?? []).entries()) {
    if (step._runtime !== undefined) {
      steps[index] = step._runtime;
    }
  }
  return {
    workflow: workingFile?._runtime,
    steps,
    finalStep: workingFile?.finalStep?._runtime,
  };
}

function getDefinitionChangeSummary(
  before: WorkingFile | undefined,
  after: WorkingFile
): {
  steps: Record<string, WorkingFileFieldStatus>;
  finalStep: Record<string, WorkingFileFieldStatus>;
} {
  const beforeSteps = before?.steps ?? [];
  const afterSteps = after.steps ?? [];
  const stepStatuses: Record<string, WorkingFileFieldStatus> = {};
  for (
    let index = 0;
    index < Math.max(beforeSteps.length, afterSteps.length);
    index++
  ) {
    const statuses = getFieldChangeStatuses(
      asRecord(beforeSteps[index]),
      asRecord(afterSteps[index]),
      new Set(["_runtime"])
    );
    for (const [field, status] of Object.entries(statuses)) {
      stepStatuses[`steps[${index}].${field}`] = status;
    }
  }

  const finalStepStatuses = getFieldChangeStatuses(
    asRecord(before?.finalStep),
    asRecord(after.finalStep),
    new Set(["_runtime"])
  );

  return {
    steps: stepStatuses,
    finalStep: Object.fromEntries(
      Object.entries(finalStepStatuses).map(([field, status]) => [
        `finalStep.${field}`,
        status,
      ])
    ),
  };
}

async function readWorkingFileForWriteDiagnostics(
  workingFilePath: string
): Promise<WorkingFile | undefined> {
  try {
    const content = await fs.readFile(workingFilePath, "utf-8");
    return stripTimelineDuplicatedWorkingFileOutput(
      JSON.parse(content) as WorkingFile
    );
  } catch (error) {
    if (!hasErrnoCode(error, NODE_ERROR_CODES.ENOENT)) {
      Log.trace(
        `[WorkingFileManager] Unable to read the previous working file for write diagnostics: ${workingFilePath}`
      );
    }
    return undefined;
  }
}

async function logWorkingFileWriteDiagnostics(
  workingFilePath: string,
  workingFile: WorkingFile,
  options: WorkingFileWriteOptions
): Promise<void> {
  const previousWorkingFile =
    await readWorkingFileForWriteDiagnostics(workingFilePath);
  const persistedWorkingFile =
    stripTimelineDuplicatedWorkingFileOutput(workingFile);
  const runtime = getRuntimeChangeSummary(
    previousWorkingFile,
    persistedWorkingFile
  );
  const topLevel = getFieldChangeStatuses(
    asRecord(previousWorkingFile),
    asRecord(persistedWorkingFile),
    new Set(["steps", "finalStep", "_runtime"])
  );
  const definition = getDefinitionChangeSummary(
    previousWorkingFile,
    persistedWorkingFile
  );

  Log.trace(
    `[WorkingFileManager] ${options.operation ?? "atomic-write"} write analysis: ` +
      JSON.stringify({
        path: workingFilePath,
        attemptedFields: options.attemptedFields ?? [],
        fileChanged: previousWorkingFile
          ? !isDeepStrictEqual(previousWorkingFile, persistedWorkingFile)
          : "new-file",
        topLevel,
        definition,
        runtime,
        runtimeValues: {
          before: getRuntimeValues(previousWorkingFile),
          after: getRuntimeValues(persistedWorkingFile),
        },
      })
  );
}

/** Write a working file atomically (temp + rename), optionally under `withFileLock`. */
async function writeWorkingFileAtomicTo(
  workingFilePath: string,
  workingFile: WorkingFile,
  options: WorkingFileWriteOptions = {}
): Promise<void> {
  // Outside the try below so a NewerSchemaError keeps its type for callers.
  // No run-storage file is written with an inline body missing its ids
  // (`withInlineIdentities`), so a step or group keeps its name from here on.
  const stamped = prepareRunFileForWrite(
    withInlineIdentities(
      collapseLinkedStepsForWrite(workingFile, workingFilePath)
    ),
    workingFilePath
  );
  // A joined child has no `workflow.ctrlyoke.json` (design §5.3): its writes
  // go to `run.json`, under that file's lock, and nothing is anchored (its
  // definition is the root's, its launch record is anchored at publish).
  const statePath = await joinedChildStatePathForWrite(workingFilePath);
  const writeAction = async () => {
    try {
      if (statePath) {
        await writeJoinedChildState(
          statePath,
          stripTimelineDuplicatedWorkingFileOutput(stamped),
          { skipLock: true }
        );
        return;
      }
      await logWorkingFileWriteDiagnostics(workingFilePath, stamped, options);
      await writeAnchoredRunDefinition(
        workingFilePath,
        stamped,
        () =>
          writeFileAtomic(
            workingFilePath,
            JSON.stringify(
              stripTimelineDuplicatedWorkingFileOutput(stamped),
              null,
              2
            ),
            runStateWriteOptions(workingFilePath, "WorkingFileManager")
          ),
        options.anchor
      );
    } catch (error) {
      if (isRunDefinitionChangedError(error) || isNewerSchemaError(error)) {
        throw error;
      }
      throw new Error(
        `Failed to write working file: ${getErrorMessage(error)}`
      );
    } finally {
      // This function is the single writer of every run/draft working file, so
      // it is the one place that can keep the run-summary cache honest for
      // in-process writes. In `finally` because a write whose outcome is
      // ambiguous must drop the entry, not keep it. Draft/staging paths are
      // not cached and no-op here.
      invalidateRunSummaryFor(workingFilePath);
    }
  };

  if (options.skipLock) {
    await writeAction();
    return;
  }

  await withFileLock(statePath ?? workingFilePath, writeAction);
}

/** Atomically writes an opaque snapshot without reserializing its JSON bytes. */
async function writeSnapshotAtomic(
  snapshotPath: string,
  content: Buffer
): Promise<void> {
  try {
    await writeFileAtomic(
      snapshotPath,
      content,
      runStateWriteOptions(snapshotPath, "WorkingFileManager")
    );
  } catch (error) {
    throw new Error(
      `Failed to write pending rewind snapshot: ${getErrorMessage(error)}`
    );
  }
}

/** Restores opaque recovery bytes without reserializing a working file. */
async function restoreSnapshotAtomic(
  workingFilePath: string,
  content: Buffer
): Promise<void> {
  const current = JSON.parse(
    await fs.readFile(workingFilePath, "utf8")
  ) as WorkingFile;
  assertWritableSchema(
    PERSISTED_STORES.RUN_FILE,
    current._runtime,
    workingFilePath
  );
  try {
    await writeFileAtomic(
      workingFilePath,
      content,
      runStateWriteOptions(workingFilePath, "WorkingFileManager")
    );
  } catch (error) {
    throw new Error(
      `Failed to restore pending rewind snapshot: ${getErrorMessage(error)}`
    );
  } finally {
    // The second writer of a run's working file — this one replaces it with
    // recovery bytes rather than reserializing, so it bypasses
    // `writeWorkingFileAtomicTo` and needs its own invalidation.
    invalidateRunSummaryFor(workingFilePath);
  }
}

class DiscardConfirmationRequiredError extends Error {}

/** A definition change made outside ctrlyoke that the live queue rejected. */
export interface RunDefinitionRejection {
  workingFilePath: string;
  changes: RunDefinitionChange[];
}

/** Options for merging a disk snapshot's steps into the live queue. */
export interface DiskStepMergeOptions {
  /** Take step `_runtime` from disk instead of memory. */
  authoritativeRuntime?: boolean;
  /**
   * The disk file's `_runtime.activeParallelGroup`. An out-of-process
   * `parallelWithCurrent` promotion writes it together with the new group, and
   * the queue must adopt it or its next write erases the admission.
   */
  diskActiveParallelGroup?: ActiveParallelGroupRuntime;
  /**
   * The disk file's `finalStep`. Its definition is adopted (memory keeps the
   * final step's `_runtime`), so a definition committed by another writer,
   * such as a child's follow-up in a final-step wrapper, reaches the next pass.
   */
  diskFinalStep?: WorkflowStep;
}

/**
 * Interface providing queue state access for working file persistence operations.
 * Implemented as an adapter by PromptQueue to decouple file I/O from queue state management.
 */
export interface IWorkingFileQueueAccess {
  /** The current working file path, if any */
  getWorkingFilePath(): string | undefined;

  /** Current steps in the queue */
  getSteps(): WorkflowStep[];

  /** Current execution index */
  getCurrentIndex(): number;

  /** Current execution status */
  getStatus(): ExecutionState;

  /** Authoritative workflow execution status/timing snapshot. */
  getRuntimeState?(): WorkflowRuntimeState;

  /** Latest timeline-projected run token aggregate, if any. */
  getTokenTotals?(): WorkflowTokenTotals | undefined;

  /** Current in-memory definition revision counter (see `WorkingFile.definitionRevision`) */
  getDefinitionRevision(): number;

  /** Reconcile the in-memory definition revision counter after a disk-authoritative write. */
  setDefinitionRevision(revision: number): void;

  /**
   * The state root this queue's run storage lives under, when the host knows
   * it. A joined child's file is read through `ChildRunStore`, which needs it;
   * without it every working file is read as a plain file.
   */
  getStateRoot?(): string | undefined;

  /**
   * A joined child's own timeline revision (design §5.5), adopted from its
   * `run.json` whenever the join is read; `undefined` for any other file.
   */
  setTimelineRevision?(revision: number | undefined): void;

  /**
   * The root keys a disk merge may not adopt: a joined child's locked set
   * whenever its join is read, `undefined` (a top-level run's) otherwise.
   */
  setLockedRootKeys?(keys: ReadonlySet<string> | undefined): void;

  /** Current workflow name */
  getWorkflowName(): string | undefined;

  /** Workflow variables that should be persisted with the current run. */
  getWorkflowVars?(): Record<string, string> | undefined;

  /** The `vars` names the CLI's `--var` supplied (`_runtime.cliVarNames`). */
  getCliVarNames?(): readonly string[] | undefined;

  /** Current normalized parallel-group topology. */
  getParallelGroups?(): ParallelGroupDefinition[];

  /** Durable admission state for the currently executing parallel group. */
  getActiveParallelGroupRuntime?(): ActiveParallelGroupRuntime | undefined;

  /** Merge disk steps into memory, returning newly added steps */
  mergeDiskSteps(
    diskSteps: WorkflowStep[],
    parallelGroups?: ParallelGroupDefinition[],
    options?: DiskStepMergeOptions
  ): WorkflowStep[];

  /** Notify the execution owner that disk supplied new queue members. */
  onDiskStepsMerged?(steps: readonly WorkflowStep[]): void;

  /** A definition change made outside ctrlyoke was found and rejected. */
  onDiskDefinitionRejected?(rejection: RunDefinitionRejection): void;

  /** Adopt the rewind marker present in the working file. */
  setPendingRewind?(pendingRewind: WorkingFileRuntime["pendingRewind"]): void;

  /** Adopt root definition properties after a rejected local mutation. */
  adoptDiskDefinition?(workingFile: WorkingFile): void;

  /** Adopt the queue position and runtime state from an authoritative snapshot. */
  adoptDiskRuntime?(workingFile: WorkingFile): void;

  /** Emit state change notification to listeners */
  emitStateChange(): void;

  /** Runtime metadata for workflow-level finalStep execution */
  getFinalStepRuntime(): FinalStepRuntimeState | undefined;

  /** Per-step execution metadata for the finalStep definition */
  getFinalStepExecutionMetadata?(): PromptRuntimeMetadata | undefined;

  /** Durable same-run rewind marker, when the queue is editing a suffix. */
  getPendingRewind?():
    { fromStepIndex: number; baseDefinitionRevision: number } | undefined;

  /** Update a workflow property in cached workflow file */
  updateWorkflowProperty(key: string, value: unknown): void;
}

/**
 * Manages run/draft working-file persistence in run storage under
 * `<workflowKey>/{draft,run-<ts>}/workflow.ctrlyoke.json`.
 *
 * Extracted from PromptQueue to separate file I/O concerns from queue state management.
 * All serialized operations go through an internal operation queue to prevent races.
 *
 * The class accesses queue state through the IWorkingFileQueueAccess interface,
 * allowing PromptQueue to remain the single owner of queue state while this class
 * handles only persistence.
 */
export class WorkingFileManager {
  private operationQueue: Promise<void> = Promise.resolve();
  private expectedDefinitionRevision: number | undefined;
  private readonly lineageRepository: WorkflowLineageRepository;
  /** The working file whose definition this queue has read as trusted or written. */
  private trustedDefinitionPath: string | undefined;
  private lastRejectedDefinitionKey: string | undefined;

  constructor(
    private readonly queueAccess: IWorkingFileQueueAccess,
    lineageRepository?: WorkflowLineageRepository
  ) {
    this.lineageRepository =
      lineageRepository ?? new WorkflowLineageRepository();
  }

  protected createChildLaunchRecorder(): TimelineRecorder {
    return new TimelineRecorder();
  }

  // ==================== Pure File Operations ====================

  /**
   * Read working file from disk
   * @param workingFilePath Path to working file
   * @returns Parsed working file
   */
  public async readWorkingFile(workingFilePath: string): Promise<WorkingFile> {
    return (await this.readVerifiedWorkingFile(workingFilePath)).workingFile;
  }

  /**
   * The queue's single read of a working file, checked against its anchor.
   *
   * When the definition was changed outside ctrlyoke after this queue already
   * held it as trusted (the live runner merging at a step boundary), the
   * change is rejected: the trusted definition is returned with the file's
   * runtime, the rejection is reported once, and this queue's next write puts
   * the trusted definition back on disk. When this queue never trusted the
   * file (it is loading it), or no ctrlyoke writer ever recorded it, the file
   * is returned as it is and `untrusted` is set; every write to it is then
   * refused until the user accepts (or restores) it.
   */
  private async readVerifiedWorkingFile(workingFilePath: string): Promise<{
    workingFile: WorkingFile;
    untrusted?: UntrustedRunDefinitionVerdict;
  }> {
    const joined = await this.readJoinedChild(workingFilePath);
    if (joined) return { workingFile: joined };
    let verified: Awaited<ReturnType<typeof verifyRunDefinitionFile>>;
    try {
      verified = await verifyRunDefinitionFile(workingFilePath);
    } catch (error) {
      if (isNewerSchemaError(error)) throw error;
      throw new Error(`Failed to read working file: ${getErrorMessage(error)}`);
    }
    if (!verified) {
      throw new Error(
        `Failed to read working file: ENOENT: no such file or directory, open '${workingFilePath}'`
      );
    }
    const { verdict, workingFile } = verified;
    if (!isUntrustedRunDefinition(verdict)) {
      this.trustedDefinitionPath = workingFilePath;
      return {
        workingFile: normalizeParsedWorkingFile(workingFile, workingFilePath),
      };
    }
    if (
      verdict.status === RUN_DEFINITION_INTEGRITY.CHANGED_OUTSIDE &&
      this.holdsTrustedDefinition(workingFilePath)
    ) {
      this.reportRejectedDefinition(workingFilePath, verdict);
      return {
        workingFile: normalizeParsedWorkingFile(
          restoreTrustedRunDefinition(workingFile, verdict.anchor),
          workingFilePath
        ),
      };
    }
    return {
      workingFile: normalizeParsedWorkingFile(workingFile, workingFilePath),
      untrusted: verdict,
    };
  }

  /**
   * A joined child's run as the join of its root run file's wrapper and its
   * `run.json` (design §5.3), or `undefined` when `workingFilePath` is not a
   * child's file: a root run, a draft, or a host that does not report a
   * state root. The path is the child's `run.json` (or its address as a
   * `workflow.ctrlyoke.json` path, which no joined child writes); it is only
   * an address, never read here. An untrusted child (tampered or unhashed launch
   * record, changed root definition, missing state, §3.4) fails the load, with
   * the reason in the error.
   */
  private async readJoinedChild(
    workingFilePath: string
  ): Promise<WorkingFile | undefined> {
    const stateRoot = this.queueAccess.getStateRoot?.();
    if (!stateRoot) return undefined;
    let address: RunAddress | undefined;
    try {
      address = WorkflowPaths.parseRunAddressFromWorkingFile(
        stateRoot,
        workingFilePath
      );
    } catch {
      return undefined;
    }
    if (!address?.child) {
      this.queueAccess.setTimelineRevision?.(undefined);
      this.queueAccess.setLockedRootKeys?.(undefined);
      return undefined;
    }
    const joined = await ChildRunStore.readJoined(stateRoot, address);

    if (!joined.trusted) {
      throw new Error(
        `Cannot load child run ${workingFilePath}: ${joined.reason ?? "its definition is not trusted"}`
      );
    }
    this.trustedDefinitionPath = workingFilePath;
    this.queueAccess.setTimelineRevision?.(joined.timelineRevision);
    this.queueAccess.setLockedRootKeys?.(
      lockedStartedChildRootKeys(
        joined.launch?.definitionInputs?.source ??
          SUB_WORKFLOW_SOURCE_KINDS.INLINE
      )
    );
    // A run file never holds `name` (the lineage owns it, and a child's is its
    // manifest's), so neither does the copy the engine's next write derives.
    return withoutChildRunName(joined.workingFile);
  }

  /**
   * Puts the trusted definition back on disk when an outside change to this
   * queue's file is waiting to be rejected. The queue's own writes do that on
   * their own; this is for the cross-process transactions the live queue runs
   * through `RunContinuationService` (step claims), which would otherwise
   * refuse the changed file and fail the step.
   */
  public async restoreRejectedDefinition(): Promise<void> {
    const workingFilePath = this.queueAccess.getWorkingFilePath();
    if (!workingFilePath || !this.holdsTrustedDefinition(workingFilePath)) {
      return;
    }
    // A joined child holds no definition of its own to restore (it is the
    // root's, whose queue restores it).
    if (await joinedChildStatePath(workingFilePath)) return;
    await withRunWriteLock(workingFilePath, async () => {
      const verified = await verifyRunDefinitionFile(workingFilePath);
      if (
        verified?.verdict.status !== RUN_DEFINITION_INTEGRITY.CHANGED_OUTSIDE
      ) {
        return;
      }
      this.reportRejectedDefinition(workingFilePath, verified.verdict);
      await this.writeWorkingFileAtomic(
        workingFilePath,
        restoreTrustedRunDefinition(
          verified.workingFile,
          verified.verdict.anchor
        ),
        { skipLock: true, operation: "restore-rejected-definition" }
      );
    });
  }

  private holdsTrustedDefinition(workingFilePath: string): boolean {
    return (
      this.trustedDefinitionPath !== undefined &&
      pathsEqual(this.trustedDefinitionPath, workingFilePath)
    );
  }

  private reportRejectedDefinition(
    workingFilePath: string,
    verdict: ChangedRunDefinitionVerdict
  ): void {
    // Every read until the next write restores the file sees the same change.
    const key = `${workingFilePath}\0${verdict.definitionHash}`;
    if (this.lastRejectedDefinitionKey === key) {
      return;
    }
    this.lastRejectedDefinitionKey = key;
    Log.warn(
      `[WorkingFileManager] Rejected a definition change made outside ctrlyoke to ${workingFilePath} ` +
        `(${describeRunDefinitionChanges(verdict.changes)}); keeping the last definition ctrlyoke wrote`
    );
    this.queueAccess.onDiskDefinitionRejected?.({
      workingFilePath,
      changes: verdict.changes,
    });
  }

  /** Read any run-storage working file without requiring a live queue adapter. */
  public static async readWorkingFileFromDisk(
    workingFilePath: string
  ): Promise<WorkingFile> {
    return readWorkingFileFromDisk(workingFilePath);
  }

  /** Write a run-storage working file atomically without requiring a live queue adapter. */
  public static async writeWorkingFileAtomic(
    workingFilePath: string,
    workingFile: WorkingFile,
    /** `skipLock`: the caller already holds the working file's lock. */
    options: Pick<WorkingFileWriteOptions, "skipLock"> = {}
  ): Promise<void> {
    return writeWorkingFileAtomicTo(workingFilePath, workingFile, options);
  }

  /**
   * Applies to the next definition write only; runtime persistence remains
   * unguarded. `undefined` disarms an expectation whose write never happened.
   */
  public expectDefinitionRevision(revision: number | undefined): void {
    this.expectedDefinitionRevision = revision;
  }

  /**
   * Consumes the pending expectation as it checks it, so it can only ever guard
   * the one write it was primed for. Leaving it armed made a superseded
   * expectation fail an unrelated later write — including writes to a different
   * lineage's file after the queue changed working files.
   */
  private assertExpectedDefinitionRevision(workingFile: WorkingFile): void {
    const expected = this.takeExpectedDefinitionRevision();
    if (expected === undefined) {
      return;
    }
    assertDefinitionRevision(expected, workingFile.definitionRevision);
  }

  private takeExpectedDefinitionRevision(): number | undefined {
    const expected = this.expectedDefinitionRevision;
    this.expectedDefinitionRevision = undefined;
    return expected;
  }

  /**
   * Write working file atomically (temp + rename)
   * @param workingFilePath Path to working file
   * @param workingFile Working file data
   */
  private async writeWorkingFileAtomic(
    workingFilePath: string,
    workingFile: WorkingFile,
    options: WorkingFileWriteOptions = {}
  ): Promise<void> {
    // This queue builds every write from `readVerifiedWorkingFile`, which hands
    // back the trusted definition once it holds one, so its writes may replace
    // an outside change (that is how a rejected change leaves the disk).
    await writeWorkingFileAtomicTo(workingFilePath, workingFile, {
      ...options,
      anchor: {
        overwriteChangedDefinition:
          this.holdsTrustedDefinition(workingFilePath),
        ...options.anchor,
      },
    });
    this.trustedDefinitionPath = workingFilePath;
  }

  // ==================== Higher-Level Operations ====================

  /**
   * Create a new lineage and its mutable draft working file, ahead of the lineage's
   * first execution.
   * @param nameForFile Display name or file path used to generate the lineage's WorkflowKey
   * @param steps Steps to store in the draft
   * @param workspaceFolder Current workspace folder
   * @param workflowName Computed display name stored in the lineage descriptor
   * @param originalFilePath The source file path stored in the lineage descriptor, if any.
   * @returns The draft's path and the lineage's new WorkflowKey
   */
  public async createWorkingFile(
    nameForFile: string,
    steps: WorkflowStep[],
    workspaceFolderPath: string,
    workflowName: string,
    originalFilePath?: string,
    options?: WorkflowLineageCreationOptions,
    parallelGroups: ParallelGroupDefinition[] = []
  ): Promise<{ workingFilePath: string; workflowKey: WorkflowKey }> {
    const { workflowKey, draftFilePath } = options?.testLineage
      ? await this.createTestLineageDraftTarget(
          workspaceFolderPath,
          nameForFile,
          workflowName,
          originalFilePath,
          options.testLineage,
          options.isSystemGenerated
        )
      : await this.lineageRepository.createLineage(
          workspaceFolderPath,
          nameForFile,
          workflowName,
          originalFilePath,
          undefined,
          options
        );

    await this.writeNewDraft(draftFilePath, steps, parallelGroups);
    return { workingFilePath: draftFilePath, workflowKey };
  }

  /**
   * Stage a joined child's launch (design §4.3): a fresh staging directory
   * under the parent run, and nothing in it. The launch loads the built
   * definition straight into the queue; {@link promoteChildRun} writes the
   * staging `run.json` and the manifest from it, then publishes the
   * directory. The returned path names the staging directory's run file and
   * is only the launch's address: no `workflow.ctrlyoke.json` is written.
   */
  public async stageChildRunLaunch(
    workspaceFolderPath: string,
    target: ChildRunLaunchTarget
  ): Promise<string> {
    const stagingDir = WorkflowPaths.childStagingRunDir(
      workspaceFolderPath,
      target,
      crypto.randomUUID()
    );
    await fs.mkdir(stagingDir, { recursive: true });
    return path.join(stagingDir, WorkflowPaths.WORKING_FILE_NAME);
  }

  /** Write a new, never-executed draft working file. */
  private async writeNewDraft(
    draftFilePath: string,
    steps: WorkflowStep[],
    parallelGroups: ParallelGroupDefinition[]
  ): Promise<void> {
    const topology = normalizeParallelGroupTopology({
      steps,
      parallelGroups,
    });
    const identifiedSteps = ensureStepIds(topology.steps);
    const workingFile: WorkingFile = {
      startedAt: Date.now(),
      definitionRevision: 1,
      steps: identifiedSteps.map(stripViewOnlyWorkflowStepFields),
      parallelGroups: topology.parallelGroups,
      _runtime: {
        currentIndex: 0,
        executionState: EXECUTION_STATES.IDLE,
        // Recorded from the start (as `[]` without `--var`), so a file with no
        // record can only be one written before the record existed.
        cliVarNames: [],
      },
    };

    // Write atomically (temp + rename)
    await this.writeWorkingFileAtomic(draftFilePath, workingFile);

    Log.info(
      `[WorkingFileManager] Created draft working file: ${draftFilePath}`
    );
  }

  /**
   * The draft target of a Test run's launch (I4): the test lineage the
   * root's index names for that inline path, allocated on first use, reserved
   * before anything in it is written. A reused lineage's name and source file
   * follow the definition being launched now; a refused reservation leaves the
   * lineage, its runs and its descriptor exactly as they were.
   */
  private async createTestLineageDraftTarget(
    workspaceFolderPath: string,
    nameForFile: string,
    workflowName: string,
    originalFilePath: string | undefined,
    launch: TestLineageLaunch,
    isSystemGenerated: boolean | undefined
  ): Promise<{ workflowKey: WorkflowKey; draftFilePath: string }> {
    const resolved = await this.lineageRepository.resolveTestLineage(
      workspaceFolderPath,
      launch.rootWorkflowKey,
      launch.inlinePathKey,
      {
        nameHint: nameForFile,
        workflowName,
        originalFile: originalFilePath,
        isSystemGenerated,
      }
    );
    const workflowKey = resolved.workflowKey;
    await launch.reserve(workspaceFolderPath, workflowKey);
    if (
      !resolved.created &&
      (resolved.descriptor.workflowName !== workflowName ||
        resolved.descriptor.originalFile !== originalFilePath)
    ) {
      await this.lineageRepository.updateDescriptorMetadata(
        workspaceFolderPath,
        workflowKey,
        ({ originalFile: _previous, ...current }) => ({
          ...current,
          workflowName,
          ...(originalFilePath ? { originalFile: originalFilePath } : {}),
        })
      );
    }
    await fs.mkdir(WorkflowPaths.draftDir(workspaceFolderPath, workflowKey), {
      recursive: true,
    });
    return {
      workflowKey,
      draftFilePath: WorkflowPaths.draftFilePath(
        workspaceFolderPath,
        workflowKey
      ),
    };
  }

  /**
   * The lineage definition the queue is currently bound to, read from disk.
   * Workflow-level properties live only in that file — the queue exposes step
   * topology and runtime, not settings — so any code that rewrites a
   * definition from queue state must merge this first.
   */
  private async readCurrentDefinitionHead(): Promise<WorkingFile | undefined> {
    const currentPath = this.queueAccess.getWorkingFilePath();
    if (!currentPath) return undefined;
    let head: Awaited<ReturnType<typeof this.readVerifiedWorkingFile>>;
    try {
      head = await this.readVerifiedWorkingFile(currentPath);
    } catch {
      // A missing/unreadable head is not fatal: promotion still produces a
      // valid run from queue state, exactly as it did before.
      return undefined;
    }
    // A new run is anchored as trusted, so it must never be seeded from a
    // change the user has not reviewed.
    if (head.untrusted) {
      throw new RunDefinitionChangedError(currentPath, head.untrusted);
    }
    return head.workingFile;
  }

  /**
   * Promotes the lineage's current definition (the draft, or the previous run if one
   * already exists) into a freshly allocated run, using the queue's CURRENT in-memory
   * state as the new run's starting definition/runtime. This is the moment a "fresh
   * execution start" (not continue/append/idle-continuation) mints a new `RunRef` —
   * mirroring the pre-refactor behavior where every such start created a new history run
   * while the single working file kept being reused.
   */
  public async promoteToNewRun(
    workspaceFolderPath: string,
    workflowKey: WorkflowKey,
    startedAt: number,
    launchContext?: ChildRunLaunchContext,
    reservedRunRef?: RunRef
  ): Promise<{
    workingFilePath: string;
    runRef: RunRef;
    runId: number;
    runDir: string;
    stagingRunDir: string;
    stagingWorkingFilePath: string;
    allocation: import("./orchestration/WorkflowLineageRepository").AllocatedRun;
  }> {
    // Read before allocating: a head a newer ctrlyoke wrote must not be
    // re-run by this build (its fresh `_runtime` would drop the version the
    // run-file writer checks), and refusing first leaves no staging run behind.
    const head = await this.readCurrentDefinitionHead();
    if (head && isNewerRunFile(head)) {
      refuseNewerSchema(
        PERSISTED_STORES.RUN_FILE,
        head._runtime?.schemaVersion as number,
        this.queueAccess.getWorkingFilePath()
      );
    }
    const allocated = await this.lineageRepository.allocateRun(
      workspaceFolderPath,
      workflowKey,
      undefined,
      reservedRunRef
    );
    // A reused child lineage promotes from a draft written beside its earlier
    // runs; that draft is superseded exactly like a first run's.
    const draftFilePath = WorkflowPaths.draftFilePath(
      workspaceFolderPath,
      workflowKey
    );
    const currentPath = this.queueAccess.getWorkingFilePath();
    const allocation =
      !allocated.draftFilePathToRemove &&
      currentPath !== undefined &&
      pathsEqual(currentPath, draftFilePath)
        ? { ...allocated, draftFilePathToRemove: draftFilePath }
        : allocated;
    const descriptor = await this.lineageRepository.readDescriptor(
      workspaceFolderPath,
      workflowKey
    );

    // The lineage's current head carries everything that is *not* queue state:
    // harness/model/agent/skills/mcpServers/hooks/conditions/permissions and
    // `finalStep`. Building the run file from queue state alone silently
    // dropped all of it, so a workflow's first execution ran with global
    // defaults and every later view of that run showed no saved settings.
    // Mirrors `seedNewRun`, which already carries its source forward.
    const workingFile = this.buildPromotedRunFile(head, startedAt);

    await this.writeWorkingFileAtomic(
      allocation.stagingRunFilePath,
      workingFile
    );
    await new TimelineRecorder().initializeRunAt(
      allocation.stagingRunDir,
      workflowKey,
      allocation.runId,
      startedAt,
      EXECUTION_STATES.RUNNING,
      workingFile.definitionRevision ?? 1,
      buildDefinitionSnapshot(
        descriptor.workflowName,
        workingFile.steps ?? [],
        undefined,
        workingFile.finalStep,
        workingFile.worktree,
        workingFile.parallelGroups
      ),
      launchContext
    );
    await WorkingFileManager.publishAnchoredRun(
      workspaceFolderPath,
      workflowKey,
      allocation,
      workingFile,
      this.lineageRepository,
      launchContext
    );
    // This queue wrote the run's definition, so it is the live owner of a
    // trusted copy from the start: an outside edit landing before its first
    // read is rejected, not mistaken for a load of someone else's file.
    this.trustedDefinitionPath = allocation.runFilePath;

    Log.info(
      `[WorkingFileManager] Promoted lineage ${workflowKey} to new run ${allocation.runRef}`
    );
    return {
      workingFilePath: allocation.runFilePath,
      runRef: allocation.runRef,
      runId: allocation.runId,
      runDir: allocation.runDir,
      stagingRunDir: allocation.stagingRunDir,
      stagingWorkingFilePath: allocation.stagingRunFilePath,
      allocation,
    };
  }

  /**
   * A new run's starting file: the current head's settings with the queue's
   * in-memory steps and runtime (see {@link promoteToNewRun}).
   */
  private buildPromotedRunFile(
    head: WorkingFile | undefined,
    startedAt: number
  ): WorkingFile {
    const finalStepRuntime = this.queueAccess.getFinalStepRuntime();
    return {
      ...head,
      ...(head?.finalStep
        ? { finalStep: resetStepRuntimeForRewind(head.finalStep) }
        : {}),
      startedAt,
      definitionRevision: 1,
      steps: ensureStepIds(this.queueAccess.getSteps()).map(
        stripViewOnlyWorkflowStepFields
      ),
      parallelGroups: normalizeParallelGroupTopology({
        steps: this.queueAccess.getSteps(),
        parallelGroups:
          this.queueAccess.getParallelGroups?.() ?? head?.parallelGroups,
      }).parallelGroups,
      _runtime: {
        currentIndex: this.queueAccess.getCurrentIndex(),
        executionState: this.queueAccess.getStatus(),
        ...this.getPersistedExecutionTiming(),
        ...(finalStepRuntime ? { finalStep: finalStepRuntime } : {}),
        ...carriedSettingsDefaultedKeys(head),
        ...carriedSettingsSnapshot(head),
        ...carriedCliVarNames(head),
      },
    };
  }

  /**
   * Publishes a child run launch's staged draft as the next attempt under its
   * parent run (`children/<segment>/<attempt>/`). The run file and timeline
   * are written in the staging directory first; the timeline names the root
   * lineage and run (`workflowId`, `runId`) and records no `parentRun`, since
   * the path is the parent link. The attempt exceeds the attempts on disk and
   * those recorded by the parent, decided under the segment's file lock.
   * No lineage is touched.
   */
  public async promoteChildRun(
    workspaceFolderPath: string,
    target: ChildRunLaunchTarget,
    startedAt: number,
    launchContext?: ChildRunLaunchContext,
    /**
     * A joined child's launched definition (the resolver, design
     * §4.3), as the queue holds it. Its launch staged no draft: this is the
     * definition the published run starts from.
     */
    joinedDefinition?: PromptFile
  ): Promise<{
    workingFilePath: string;
    address: ChildRunAddress;
    runDir: string;
    runId: number;
    launchedDefinition?: WorkingFile;
    definitionChanged?: boolean;
  }> {
    const publish = () =>
      this.publishChildRun(
        workspaceFolderPath,
        target,
        startedAt,
        launchContext,
        joinedDefinition
      );
    return launchContext?.definitionInputs
      ? withFileLock(
          WorkflowPaths.runFilePath(
            workspaceFolderPath,
            target.parent.workflowKey,
            target.parent.runRef
          ),
          publish
        )
      : publish();
  }

  private async publishChildRun(
    workspaceFolderPath: string,
    target: ChildRunLaunchTarget,
    startedAt: number,
    launchContext?: ChildRunLaunchContext,
    /**
     * A joined child's launched definition (the resolver, design
     * §4.3), as the queue holds it. Its launch staged no draft: this is the
     * definition the published run starts from.
     */
    joinedDefinition?: PromptFile
  ): Promise<{
    workingFilePath: string;
    address: ChildRunAddress;
    runDir: string;
    runId: number;
    launchedDefinition?: WorkingFile;
    definitionChanged?: boolean;
  }> {
    const stagingFilePath = this.queueAccess.getWorkingFilePath();
    if (
      !stagingFilePath ||
      !WorkflowPaths.isChildStagingRunDir(path.dirname(stagingFilePath))
    ) {
      throw new Error("Child run launch has no staged draft to publish");
    }
    const stagingDir = path.dirname(stagingFilePath);
    if (!launchContext?.definitionInputs) {
      throw new Error("Cannot publish child: definition inputs are missing");
    }
    if (!joinedDefinition) {
      throw new Error("A joined child run launch has no launched definition");
    }
    // A run file never holds `name` (a child's is its manifest's).
    let head = withoutChildRunName(joinedDefinition as WorkingFile);
    if (head && isNewerRunFile(head)) {
      refuseNewerSchema(
        PERSISTED_STORES.RUN_FILE,
        head._runtime?.schemaVersion as number,
        stagingFilePath
      );
    }
    const root = {
      workflowKey: target.parent.workflowKey,
      runRef: target.parent.runRef,
    };
    const rootManifestPath = WorkflowPaths.manifestPath(
      workspaceFolderPath,
      root.workflowKey,
      root.runRef
    );
    let rootManifest: Awaited<ReturnType<TimelineRecorder["readManifest"]>>;
    try {
      rootManifest = await new TimelineRecorder().readManifest(
        rootManifestPath
      );
      if (!Number.isSafeInteger(rootManifest.runId) || rootManifest.runId < 1)
        throw new Error("invalid run ID");
    } catch (error) {
      throw new Error(
        `Cannot publish child: root run manifest is unreadable or invalid (${rootManifestPath}): ${getErrorMessage(error)}`
      );
    }
    let workingFile = this.buildPromotedRunFile(head, startedAt);
    let definitionChanged = false;
    const prepareAttempt = async (
      candidate: ChildRunAddress,
      retry: boolean
    ) => {
      {
        // A joined child's first state carries the joined (root) revision, so a
        // reader that echoes it is never behind the root.
        // A v0.13.0 tree's root has no settings snapshot until its first
        // writable load migrates it; the launching instance does that before
        // it publishes, so this is only the in-memory build for a caller that
        // did not (only the parent run file's lock is held here, too low in
        // the lock order to take the root's).
        const rootFile = await ChildRunStore.withRecoveredSettingsSnapshot(
          workspaceFolderPath,
          root,
          await WorkingFileManager.readTrustedSourceDefinition(
            WorkflowPaths.runFilePath(
              workspaceFolderPath,
              root.workflowKey,
              root.runRef
            )
          )
        );
        const ancestors = isChildRunAddress(target.parent)
          ? (
              await ChildRunStore.readLaunchChain(
                workspaceFolderPath,
                target.parent
              )
            ).levels.map((level) => {
              if (level.rejection || !level.launch)
                throw new Error(
                  "Cannot publish child: ancestor launch is untrusted"
                );
              return level.launch;
            })
          : [];
        const levels = rebuildChildChain(rootFile, candidate, [
          ...ancestors,
          launchContext!,
        ]);
        const level = levels?.at(-1);
        if (!level)
          throw new Error(
            // A file wrapper whose snapshot never landed (or no longer
            // matches the launch record) rebuilds to nothing too.
            launchContext!.definitionInputs?.source ===
              SUB_WORKFLOW_SOURCE_KINDS.FILE
              ? "Cannot publish child: the file child's definition is missing from the parent run"
              : "Cannot publish child: inline wrapper is missing from the root run"
          );
        const builtDefinitionHash = builtDefinitionHashOf(level.definition);
        definitionChanged =
          builtDefinitionHash !== builtDefinitionHashOf(joinedDefinition!);
        if (definitionChanged) {
          Log.info(
            `[WorkingFileManager] Child ${target.segment} launch adopted the root wrapper instead of the queued definition`
          );
        }
        head = withoutChildRunName(level.definition as WorkingFile);
        workingFile = {
          ...this.buildPromotedRunFile(head, startedAt),
          steps: head.steps,
          parallelGroups: head.parallelGroups,
        };
        launchContext = {
          ...launchContext!,
          definitionInputs: {
            ...launchContext!.definitionInputs!,
            wrapperBodyHash: wrapperBodyHashOf(level.wrapper),
            builtDefinitionHash,
          },
        };
        workingFile = {
          ...workingFile,
          definitionRevision: rootFile.definitionRevision ?? 1,
        };
      }
      {
        // A joined child: its execution state lives in `run.json` (design
        // §3.1), its definition in the root run file plus the launch record.
        await writeChildRunStateFile(
          path.join(stagingDir, WorkflowPaths.CHILD_RUN_STATE_FILE_NAME),
          childRunStateOf(withInlineIdentities(workingFile)),
          { skipLock: true }
        );
      }
      const workflowName = this.queueAccess.getWorkflowName() ?? "";
      const recorder = this.createChildLaunchRecorder();
      const initialDefinition = buildChildDefinitionSnapshot(
        workflowName,
        workingFile
      );
      const manifestPath = await recorder.initializeRunAt(
        stagingDir,
        root.workflowKey,
        rootManifest.runId,
        startedAt,
        EXECUTION_STATES.RUNNING,
        // A joined child's timeline is its own counter, not the root's revision.
        INITIAL_TIMELINE_REVISION,
        // A joined child's snapshot keeps its step ids: an orphaned child
        // (design §4.2) joins its `run.json` runtime onto it.
        initialDefinition,
        launchContext
      );
      if (retry) {
        await recorder.updateManifest(manifestPath, (manifest) => ({
          ...manifest,
          initialDefinition,
          ...(launchContext ? { launchContext } : {}),
        }));
      }
    };
    const segmentDir = WorkflowPaths.childSegmentDir(
      workspaceFolderPath,
      target
    );
    const address = await withFileLock(segmentDir, async () => {
      for (let tries = 0; tries < MAX_CHILD_ATTEMPT_PUBLISH_TRIES; tries++) {
        const parentDir = WorkflowPaths.runAddressDir(
          workspaceFolderPath,
          target.parent
        );
        const attempts = await WorkflowPaths.listChildAttempts(
          parentDir,
          target.segment
        );
        const parentFile = await ChildRunStore.readParentStepRecords(
          workspaceFolderPath,
          target.parent
        );
        const parsed = parseChildRunSegment(target.segment);
        const records =
          parsed?.pass === undefined
            ? parentFile.steps
                .filter(
                  (step) =>
                    step._runtime?.stepId &&
                    stepMatchesChildSegment(
                      step._runtime.stepId,
                      target.segment
                    )
                )
                .map(
                  (step) =>
                    (step._runtime as SubWorkflowRuntimeMetadata | undefined)
                      ?.childRun?.attempt
                )
            : [
                (
                  parentFile.finalStep?._runtime as
                    SubWorkflowRuntimeMetadata | undefined
                )?.childRunsByPass?.[parsed.pass]?.attempt,
              ];
        let maxAttempt = Math.max(
          0,
          ...attempts,
          ...records.filter((value): value is number => value !== undefined)
        );
        const eventsPath = TimelineRecorder.getEventsPathFromManifestPath(
          WorkflowPaths.runAddressManifestPath(
            workspaceFolderPath,
            target.parent
          )
        );
        try {
          for await (const line of streamFileLines(eventsPath)) {
            if (
              !line.includes(
                JSON.stringify(TIMELINE_EVENT_TYPES.SUB_WORKFLOW_SETTLED)
              )
            )
              continue;
            try {
              const event = JSON.parse(line);
              if (
                event.eventType === TIMELINE_EVENT_TYPES.SUB_WORKFLOW_SETTLED &&
                event.payload?.child?.segment === target.segment &&
                Number.isSafeInteger(event.payload.child.attempt) &&
                event.payload.child.attempt > 0
              )
                maxAttempt = Math.max(maxAttempt, event.payload.child.attempt);
            } catch {
              // An incomplete or malformed event must not block a new child.
            }
          }
        } catch (error) {
          if (!hasErrnoCode(error, NODE_ERROR_CODES.ENOENT)) throw error;
        }
        const attempt = maxAttempt + 1;
        const candidate = WorkflowPaths.childAddressOf(root, [
          ...(target.parent.child ?? []),
          { segment: target.segment, attempt },
        ]);
        const attemptDir = WorkflowPaths.runAddressDir(
          workspaceFolderPath,
          candidate
        );
        try {
          await fs.lstat(attemptDir);
          continue;
        } catch (error) {
          if (!hasErrnoCode(error, NODE_ERROR_CODES.ENOENT)) throw error;
        }
        await prepareAttempt(candidate, tries > 0);
        try {
          // The anchor outlives the copy it was named for: it is keyed by
          // the child's address and holds the `launchContextHash` that
          // `readLaunchChain` verifies (design §3.4). A joined child's
          // definition is the root's, so what it anchors is an empty run.
          await writeChildLaunchAnchor(
            workspaceFolderPath,
            candidate,
            launchContext,
            () => renameDirectoryNoReplace(stagingDir, attemptDir)
          );
          return candidate;
        } catch (error) {
          if (
            hasErrnoCode(error, NODE_ERROR_CODES.EEXIST) ||
            hasErrnoCode(error, NODE_ERROR_CODES.ENOTEMPTY)
          ) {
            continue;
          }
          throw error;
        }
      }
      throw new Error(
        `Failed to publish a child run attempt for segment "${target.segment}"`
      );
    });
    // A joined child's queue is addressed by its `run.json` (design §5.3): it
    // has no `workflow.ctrlyoke.json`, and the watcher, the lock and
    // `CTRLYOKE_WORKING_FILE` all name the file that holds its state.
    const workingFilePath = WorkflowPaths.childRunStatePath(
      workspaceFolderPath,
      address
    );
    this.trustedDefinitionPath = workingFilePath;
    Log.info(
      `[WorkingFileManager] Published child run ${address.workflowKey}/${address.runRef}/${childPathKey(address.child)}`
    );
    return {
      workingFilePath,
      address,
      runDir: WorkflowPaths.runAddressDir(workspaceFolderPath, address),
      runId: rootManifest.runId,
      launchedDefinition: workingFile,
      definitionChanged,
    };
  }

  /**
   * Seeds a brand-new run from an existing run's *persisted* definition (Re-run / CLI
   * `rerun`). Unlike `promoteToNewRun`, this never reads a live queue's in-memory state —
   * `fromRunRef` may not be the run currently loaded into any queue (the lineage can be
   * idle while a client views/re-runs an older run), so the source definition is read
   * straight off disk. Strips all execution runtime (workflow-level `_runtime` and every
   * step's `_runtime`) so the new run starts fresh, applies optional harness/model
   * overrides, and leaves `fromRunRef`'s own file byte-for-byte untouched.
   *
   * Static because it has no per-queue state to coordinate with — the destination run
   * is brand new and nothing is currently writing to it.
   *
   * `initialTimelineState` is the execution state written into the seeded run's
   * manifest. Seeding and executing are separate operations — `Set start position`
   * on the first step seeds a run the user has not started — and the manifest is
   * what the dashboard's run list badges. It also has to be right the first time:
   * `TimelineRecorder.initializeRunAt` is a no-op once manifest+events exist, so the
   * executing callers' own `initializeRunAt` never corrects this value. Callers that
   * execute the seeded run immediately pass `RUNNING`.
   */
  public static async seedNewRun(
    workspaceFolderPath: string,
    workflowKey: WorkflowKey,
    fromRunRef: RunRef,
    overrides: { harness?: HarnessId; model?: string } = {},
    lineageRepository: WorkflowLineageRepository = new WorkflowLineageRepository(),
    expected?: {
      definitionRevision?: number;
      descriptorRevision?: number;
    },
    initialTimelineState: ExecutionState = EXECUTION_STATES.IDLE
  ): Promise<{
    workingFilePath: string;
    sourceRunRef: RunRef;
    runRef: RunRef;
    runId: number;
    runDir: string;
    stagingRunDir: string;
    stagingWorkingFilePath: string;
    allocation: import("./orchestration/WorkflowLineageRepository").AllocatedRun;
    startedAt: number;
  }> {
    const sourceFilePath = WorkflowPaths.runFilePath(
      workspaceFolderPath,
      workflowKey,
      fromRunRef
    );
    const source =
      await WorkingFileManager.readTrustedSourceDefinition(sourceFilePath);
    assertWritableSchema(
      PERSISTED_STORES.RUN_FILE,
      source._runtime,
      sourceFilePath
    );
    const sourceRevision = source.definitionRevision ?? 1;
    if (expected?.definitionRevision !== undefined) {
      assertDefinitionRevision(expected.definitionRevision, sourceRevision);
    }

    const sourceDescriptor = await lineageRepository.readDescriptor(
      workspaceFolderPath,
      workflowKey
    );
    const sourceContext = await readRunLaunchContext(
      workspaceFolderPath,
      { workflowKey, runRef: fromRunRef },
      {
        imported: Boolean(
          sourceDescriptor.importedFrom || source._runtime?.importedFrom
        ),
      }
    );
    // A child run's context, or a seeded re-run's (which kept only these two
    // paths), carries over so a re-run of a re-run keeps the same definition.
    // A Test run's re-run is still a test (its lineage is the test lineage), so
    // it also keeps the reference parent its `$parent:` reads are served from
    // and its isolation marker; both come from the verified context.
    const seededContext: ChildRunLaunchContext | undefined = sourceContext
      ? {
          ...(sourceContext.sourceDefinitionPath !== undefined
            ? { sourceDefinitionPath: sourceContext.sourceDefinitionPath }
            : {}),
          ...(sourceContext.trustIdentityPath !== undefined
            ? { trustIdentityPath: sourceContext.trustIdentityPath }
            : {}),
          ...(sourceDescriptor.testRunOf && sourceContext.referenceParent
            ? { referenceParent: sourceContext.referenceParent }
            : {}),
          ...(sourceDescriptor.testRunOf && sourceContext.testIsolation
            ? { testIsolation: true as const }
            : {}),
        }
      : undefined;
    if (sourceDescriptor.pendingEdit) {
      throw new Error(
        "A draft or continuation is already being prepared for this workflow"
      );
    }
    if (expected?.descriptorRevision !== undefined) {
      assertDescriptorRevision(
        expected.descriptorRevision,
        sourceDescriptor.revision
      );
    }

    const allocation = await lineageRepository.allocateRun(
      workspaceFolderPath,
      workflowKey,
      sourceDescriptor.revision
    );
    const descriptor = await lineageRepository.readDescriptor(
      workspaceFolderPath,
      workflowKey
    );

    const startedAt = Date.now();
    const sourceTopology = normalizeParallelGroupTopology({
      steps: source.steps ?? [],
      parallelGroups: source.parallelGroups,
    });
    const identifiedSteps = ensureStepIds(
      stripStepRuntime(sourceTopology.steps).map((step, index) => {
        const stepId = sourceTopology.steps[index]._runtime?.stepId;
        return stripViewOnlyWorkflowStepFields(
          stepId ? { ...step, _runtime: { stepId } } : step
        );
      })
    );
    const finalStep = source.finalStep
      ? stripViewOnlyWorkflowStepFields(stripStepRuntime([source.finalStep])[0])
      : undefined;
    const workingFile: WorkingFile = {
      ...source,
      startedAt,
      definitionRevision: 1,
      steps: identifiedSteps,
      parallelGroups: sourceTopology.parallelGroups,
      ...(finalStep ? { finalStep } : {}),
      ...(overrides.harness ? { harness: overrides.harness } : {}),
      ...(overrides.model ? { model: overrides.model } : {}),
      _runtime: {
        currentIndex: 0,
        executionState: EXECUTION_STATES.IDLE,
        ...carriedSettingsDefaultedKeys(
          source,
          Object.keys(overrides).filter(
            (key) => overrides[key as keyof typeof overrides]
          )
        ),
        ...carriedSettingsSnapshot(source),
        ...carriedCliVarNames(source),
      },
    };

    await writeWorkingFileAtomicTo(allocation.stagingRunFilePath, workingFile);
    await new TimelineRecorder().initializeRunAt(
      allocation.stagingRunDir,
      workflowKey,
      allocation.runId,
      startedAt,
      initialTimelineState,
      workingFile.definitionRevision ?? 1,
      buildDefinitionSnapshot(
        descriptor.workflowName,
        workingFile.steps ?? [],
        undefined,
        workingFile.finalStep,
        workingFile.worktree,
        workingFile.parallelGroups
      ),
      seededContext
    );
    await WorkingFileManager.publishAnchoredRun(
      workspaceFolderPath,
      workflowKey,
      allocation,
      workingFile,
      lineageRepository,
      seededContext
    );

    Log.info(
      `[WorkingFileManager] Seeded lineage ${workflowKey} run ${fromRunRef} into new run ${allocation.runRef}`
    );
    return {
      workingFilePath: allocation.runFilePath,
      sourceRunRef: fromRunRef,
      runRef: allocation.runRef,
      runId: allocation.runId,
      runDir: allocation.runDir,
      stagingRunDir: allocation.stagingRunDir,
      stagingWorkingFilePath: allocation.stagingRunFilePath,
      allocation,
      startedAt,
    };
  }

  /**
   * Anchors a staged run's definition at the path it is about to be published
   * to, then publishes it. The staging directory has no address to anchor, and
   * anchoring after the rename would leave a window in which an outside edit
   * of the brand-new file would be anchored as trusted on its first write.
   *
   * `launchContext` is what the run's first manifest write recorded (callers
   * pass the value they gave `TimelineRecorder.initializeRunAt`); its hash goes
   * into the same anchor, so every writer that creates a run's manifest anchors
   * the context it wrote (see `RunLaunchContextReader`).
   *
   * The staged file was written by `writeWorkingFileAtomicTo`, which fills
   * missing inline body ids before writing, so the anchor records the same
   * filled definition: anchoring `workingFile` as passed would leave an
   * id-less body in the anchor and the run's first write refused as changed
   * outside ctrlyoke.
   */
  public static async publishAnchoredRun(
    workspaceFolderPath: string,
    workflowKey: WorkflowKey,
    allocation: import("./orchestration/WorkflowLineageRepository").AllocatedRun,
    workingFile: WorkingFile,
    lineageRepository: WorkflowLineageRepository,
    launchContext?: ChildRunLaunchContext
  ): Promise<void> {
    await writeAnchoredRunDefinition(
      allocation.runFilePath,
      withInlineIdentities(workingFile),
      () =>
        WorkingFileManager.finalizeAllocatedRun(
          workspaceFolderPath,
          workflowKey,
          allocation,
          lineageRepository
        ),
      {
        overwriteChangedDefinition: true,
        launchContextHash: launchContextHashFor(launchContext),
      }
    );
  }

  /**
   * Reads a definition another file is about to be built from (Re-run's
   * source run). A source changed outside ctrlyoke, or never recorded by it,
   * is refused: the copy would be anchored as trusted.
   */
  private static async readTrustedSourceDefinition(
    workingFilePath: string
  ): Promise<WorkingFile> {
    const verified = await verifyRunDefinitionFile(workingFilePath);
    if (!verified) {
      return readWorkingFileFromDisk(workingFilePath);
    }
    if (isUntrustedRunDefinition(verified.verdict)) {
      throw new RunDefinitionChangedError(workingFilePath, verified.verdict);
    }
    return normalizeParsedWorkingFile(verified.workingFile, workingFilePath);
  }

  /**
   * Whether a run/draft file's definition is still the one ctrlyoke last
   * wrote. The first check in a run storage anchors the history already in it
   * (see `RunDefinitionAnchor`), so older history stays trusted.
   */
  public static async inspectDefinitionIntegrity(
    workingFilePath: string
  ): Promise<{
    status: RunDefinitionIntegrity;
    changes?: RunDefinitionChange[];
  }> {
    const verified = await verifyRunDefinitionFile(workingFilePath);
    if (!verified) {
      return { status: RUN_DEFINITION_INTEGRITY.UNANCHORABLE };
    }
    const { verdict } = verified;
    if (verdict.status === RUN_DEFINITION_INTEGRITY.CHANGED_OUTSIDE) {
      return { status: verdict.status, changes: verdict.changes };
    }
    return { status: verdict.status };
  }

  /**
   * Applies the user's answer to a definition changed outside ctrlyoke, or
   * one ctrlyoke never recorded: `accept` trusts the file as it is now;
   * `restore` puts back the last definition ctrlyoke wrote, keeping the run's
   * runtime (an unrecorded run has none to put back, so it is refused). A
   * restore lands above both revisions so no client mistakes it for a stale
   * snapshot. Returns false when there was nothing to resolve.
   */
  public static async resolveDefinitionChange(
    workingFilePath: string,
    decision: RunDefinitionDecision
  ): Promise<boolean> {
    return withFileLock(workingFilePath, async () => {
      const verified = await verifyRunDefinitionFile(workingFilePath);
      if (!verified || !isUntrustedRunDefinition(verified.verdict)) {
        return false;
      }
      const { verdict, workingFile } = verified;
      const description =
        verdict.status === RUN_DEFINITION_INTEGRITY.CHANGED_OUTSIDE
          ? `a definition change made outside ctrlyoke to ${workingFilePath} (${describeRunDefinitionChanges(verdict.changes)})`
          : `a run definition ctrlyoke has no record of writing: ${workingFilePath}`;
      if (decision === RUN_DEFINITION_DECISIONS.ACCEPT) {
        assertWritableSchema(
          PERSISTED_STORES.RUN_FILE,
          workingFile._runtime,
          workingFilePath
        );
        await anchorRunDefinitionOnDisk(workingFilePath, {
          // Accepting a run ctrlyoke never recorded vouches for its manifest
          // as it stands; an anchor that already has a record keeps it.
          ...(verdict.status === RUN_DEFINITION_INTEGRITY.UNRECORDED
            ? {
                launchContextHash: launchContextHashFor(
                  await WorkingFileManager.readManifestLaunchContext(
                    workingFilePath
                  )
                ),
              }
            : {}),
        });
        Log.warn(`[WorkingFileManager] Accepted ${description}`);
        return true;
      }
      if (verdict.status === RUN_DEFINITION_INTEGRITY.UNRECORDED) {
        throw new Error(
          `ctrlyoke has no earlier definition of this run to restore. Accept it, or delete the run. (${workingFilePath})`
        );
      }
      const restored = restoreTrustedRunDefinition(workingFile, verdict.anchor);
      await writeWorkingFileAtomicTo(
        workingFilePath,
        {
          ...restored,
          definitionRevision:
            Math.max(
              restored.definitionRevision ?? 1,
              workingFile.definitionRevision ?? 1
            ) + 1,
        },
        { skipLock: true, anchor: { overwriteChangedDefinition: true } }
      );
      Log.info(
        `[WorkingFileManager] Restored the last ctrlyoke-written definition of ${workingFilePath} ` +
          `(discarded ${describeRunDefinitionChanges(verdict.changes)})`
      );
      return true;
    });
  }

  /** The launch context the manifest beside a run file claims, if it has one. */
  private static async readManifestLaunchContext(
    workingFilePath: string
  ): Promise<ChildRunLaunchContext | undefined> {
    try {
      const manifest = await new TimelineRecorder().readManifest(
        TimelineRecorder.getManifestPathForRunDirectory(
          path.dirname(workingFilePath)
        )
      );
      return manifest.launchContext;
    } catch {
      return undefined;
    }
  }

  /** Publishes a staged run only after TimelineRecorder created its two artifacts. */
  public static async finalizeAllocatedRun(
    workspaceFolderPath: string,
    workflowKey: WorkflowKey,
    allocation: import("./orchestration/WorkflowLineageRepository").AllocatedRun,
    lineageRepository: WorkflowLineageRepository = new WorkflowLineageRepository()
  ): Promise<void> {
    await lineageRepository.finalizeAllocatedRun(
      workspaceFolderPath,
      workflowKey,
      allocation
    );
    if (allocation.draftFilePathToRemove) {
      await fs
        .rm(allocation.draftFilePathToRemove, { force: true })
        .catch((error) =>
          Log.warn(
            `[WorkingFileManager] Failed to remove promoted draft: ${getErrorMessage(error)}`
          )
        );
    }
  }

  /**
   * Begins a durable, in-place continuation for a promoted run. Lock ordering is
   * descriptor -> working file throughout this operation, matching draft seeding;
   * the lineage lock makes `pendingEdit` and the snapshot/file transition visible
   * as one transaction to other preparation requests.
   */
  public static async beginPendingRewind(
    workspaceFolderPath: string,
    workflowKey: WorkflowKey,
    runRef: RunRef,
    fromStepIndex: number,
    expectedDefinitionRevision: number,
    expectedDescriptorRevision: number,
    lineageRepository: WorkflowLineageRepository = new WorkflowLineageRepository()
  ): Promise<{
    workingFile: WorkingFile;
    definitionRevision: number;
    descriptorRevision: number;
  }> {
    if (!Number.isInteger(fromStepIndex) || fromStepIndex <= 0) {
      throw new Error("A pending rewind must start at a nonzero step index");
    }
    const runFilePath = WorkflowPaths.runFilePath(
      workspaceFolderPath,
      workflowKey,
      runRef
    );
    const snapshotPath = WorkflowPaths.pendingRewindBaseFilePath(
      workspaceFolderPath,
      workflowKey,
      runRef
    );

    return lineageRepository.mutateDescriptorAtRevision(
      workspaceFolderPath,
      workflowKey,
      expectedDescriptorRevision,
      async (descriptor) => {
        if (descriptor.pendingEdit) {
          throw new Error(
            "A draft or continuation is already being prepared for this workflow"
          );
        }
        return withFileLock(runFilePath, async () => {
          const sourceBytes = await fs.readFile(runFilePath);
          const source = JSON.parse(
            sourceBytes.toString("utf8")
          ) as WorkingFile;
          assertRunNotImportedViewOnly(source._runtime?.importedFrom);
          const sourceRevision = source.definitionRevision ?? 1;
          assertDefinitionRevision(expectedDefinitionRevision, sourceRevision);
          const topology = normalizeParallelGroupTopology({
            steps: ensureStepIds(source.steps ?? []),
            parallelGroups: source.parallelGroups,
          });
          const sourceHasBackfilledIds = topology.steps.some(
            (step, index) => step !== source.steps?.[index]
          );
          const sourceForRewind = sourceHasBackfilledIds
            ? { ...source, steps: topology.steps }
            : source;
          const snapshotBytes = sourceHasBackfilledIds
            ? Buffer.from(JSON.stringify(sourceForRewind, null, 2))
            : sourceBytes;
          if (fromStepIndex >= topology.steps.length) {
            throw new Error(
              `Invalid rewind index ${fromStepIndex}; expected a suffix within ${topology.steps.length} step(s)`
            );
          }
          const boundary = snapParallelGroupIndex(topology, fromStepIndex);

          // Snapshot first. A crash after this point is recoverable; a crash before
          // it leaves the untouched run and descriptor without a pending marker.
          await fs.mkdir(
            WorkflowPaths.pendingRewindDir(
              workspaceFolderPath,
              workflowKey,
              runRef
            ),
            { recursive: true }
          );
          await writeSnapshotAtomic(snapshotPath, snapshotBytes);
          const pendingRewind = {
            fromStepIndex: boundary,
            baseDefinitionRevision: sourceRevision,
          };
          const workingFile: WorkingFile = {
            ...sourceForRewind,
            definitionRevision: sourceRevision + 1,
            steps: topology.steps.map((step, index) =>
              index < boundary
                ? stripViewOnlyWorkflowStepFields(step)
                : stripViewOnlyWorkflowStepFields(
                    resetStepRuntimeForRewind(step)
                  )
            ),
            parallelGroups: topology.parallelGroups,
            _runtime: {
              ...sourceForRewind._runtime,
              currentIndex: boundary,
              executionState:
                sourceForRewind._runtime?.executionState ===
                EXECUTION_STATES.PAUSED
                  ? EXECUTION_STATES.PAUSED
                  : EXECUTION_STATES.IDLE,
              pendingRewind,
            },
          };
          await writeWorkingFileAtomicTo(runFilePath, workingFile, {
            skipLock: true,
            // The snapshot sits beside the run file, so discarding the rewind
            // later may only restore the exact definition anchored here.
            anchor: { rewindBaseHash: runDefinitionHashOf(sourceForRewind) },
          });
          return {
            value: {
              workingFile,
              definitionRevision: workingFile.definitionRevision,
              descriptorRevision: expectedDescriptorRevision + 1,
            },
            descriptor: {
              ...descriptor,
              pendingEdit: {
                kind: WORKTREE_EDIT_KINDS.REWIND,
                runRef,
                fromStepIndex: boundary,
                baseDefinitionRevision: sourceRevision,
              },
            },
          };
        });
      }
    );
  }

  /**
   * Appends new, runtime-free steps to one explicitly addressed promoted run.
   * The descriptor lock is acquired before the definition lock, matching the
   * other addressed definition transactions.  Existing steps are copied
   * untouched so their execution/session metadata remains associated with the
   * steps that produced it.
   */
  public static async appendStepsToRun(
    workspaceFolderPath: string,
    workflowKey: WorkflowKey,
    runRef: RunRef,
    tail: WorkflowStep[],
    expectedDefinitionRevision: number,
    globalMaxSteps: number,
    lineageRepository: WorkflowLineageRepository = new WorkflowLineageRepository(),
    allowInterruptedRun: boolean = false,
    position: QueuePosition = QUEUE_POSITION.END,
    /** Presets the tail's steps refer to, written in the same revision. */
    presetsPatch?: PresetsPatch
  ): Promise<{
    workingFile: WorkingFile;
    definitionRevision: number;
    descriptorRevision: number;
    placement: ParallelGroupInsertPlacement;
    /** @deprecated Use placement.insertedIndex. */
    insertIndex: number;
  }> {
    return RunContinuationService.appendStepsToRun(
      workspaceFolderPath,
      { workflowKey, runRef },
      tail,
      expectedDefinitionRevision,
      globalMaxSteps,
      lineageRepository,
      allowInterruptedRun,
      position,
      presetsPatch
    );
  }

  /**
   * Shared shell for every addressed, in-place edit of an idle promoted run's
   * current definition head. Mirrors `beginPendingRewind`/`appendTailToRun`'s
   * lock ordering (descriptor lock, then run-file lock) and state guards so
   * callers only supply the step/property transform itself.
   *
   * The descriptor lock here is pure mutual exclusion against a concurrent
   * draft-seed/rewind (via the `pendingEdit` gate) — this shell never writes
   * the descriptor, since a run's own steps/properties/finalStep are not
   * descriptor content. `descriptorRevision` is intentionally decoupled from
   * `expectedDefinitionRevision`'s check: only `definitionRevision` (the run
   * file's own revision) has to match, or every edit to any run in a lineage
   * would spuriously conflict with unrelated lineage-level activity (another
   * run's rewind, a favorite toggle, a second run being promoted) that never
   * touched this run's content. See `core.instructions.md`.
   *
   * A run reaching this shell is never actively `PAUSED`: a paused run always
   * has a live `WorkflowInstance` holding the runner lock, so orchestrator
   * callers route those edits through that instance instead of here. The
   * `PAUSED` rejection below is defense-in-depth, not a supported case.
   *
   * `allowDuringPendingRewind` lets a property-only transform proceed while
   * this exact run has a pending rewind continuation; step-topology
   * transforms must leave it `false` (the default) until the suffix stays
   * restricted per the pending-rewind policy.
   */
  private static async mutateRunDefinition<T>(
    workspaceFolderPath: string,
    workflowKey: WorkflowKey,
    runRef: RunRef,
    expectedDefinitionRevision: number,
    transform: (source: WorkingFile) => { workingFile: WorkingFile; result: T },
    options: {
      lineageRepository?: WorkflowLineageRepository;
      allowDuringPendingRewind?: boolean;
    } = {}
  ): Promise<{
    workingFile: WorkingFile;
    definitionRevision: number;
    descriptorRevision: number;
    result: T;
  }> {
    const lineageRepository =
      options.lineageRepository ?? new WorkflowLineageRepository();
    const runFilePath = WorkflowPaths.runFilePath(
      workspaceFolderPath,
      workflowKey,
      runRef
    );
    const descriptorPath = WorkflowPaths.descriptorPath(
      workspaceFolderPath,
      workflowKey
    );

    return withFileLock(descriptorPath, async () => {
      const descriptor = await lineageRepository.readDescriptor(
        workspaceFolderPath,
        workflowKey
      );
      if (descriptor.pendingEdit) {
        const pendingRewindOnThisRun =
          descriptor.pendingEdit.kind === "rewind" &&
          descriptor.pendingEdit.runRef === runRef;
        if (!options.allowDuringPendingRewind || !pendingRewindOnThisRun) {
          throw new Error(
            "Cannot edit while this workflow has a draft or pending continuation"
          );
        }
      }
      return withFileLock(runFilePath, async () => {
        const source = await readWorkingFileFromDisk(runFilePath);
        assertRunNotImportedViewOnly(source._runtime?.importedFrom);
        const sourceRevision = source.definitionRevision ?? 1;
        assertDefinitionRevision(expectedDefinitionRevision, sourceRevision);
        const sourceState = source._runtime?.executionState;
        if (
          sourceState === EXECUTION_STATES.RUNNING ||
          sourceState === EXECUTION_STATES.PAUSING ||
          sourceState === EXECUTION_STATES.CANCELLING ||
          sourceState === EXECUTION_STATES.PAUSED
        ) {
          throw new Error(`Cannot edit while run is in state ${sourceState}`);
        }
        const { workingFile: transformed, result } = transform(source);
        // A transform that reproduced the definition already on disk must not
        // bump `definitionRevision`. That revision is the optimistic-concurrency
        // token every client echoes on its next mutation, so bumping it for a
        // write that persists nothing supersedes a revision the client is still
        // legitimately holding and rejects its *next* real action as a
        // conflict. See `applyWorkflowPropertyWrites`.
        if (isDeepStrictEqual(source, transformed)) {
          return {
            workingFile: source,
            definitionRevision: sourceRevision,
            descriptorRevision: descriptor.revision,
            result,
          };
        }
        const workingFile: WorkingFile = {
          ...transformed,
          definitionRevision: sourceRevision + 1,
        };
        await writeWorkingFileAtomicTo(runFilePath, workingFile, {
          skipLock: true,
        });
        return {
          workingFile,
          definitionRevision: workingFile.definitionRevision,
          descriptorRevision: descriptor.revision,
          result,
        };
      });
    });
  }

  /**
   * Addressed workflow-level property edit (including a `finalStep`
   * replace, which is persisted as an ordinary property on `WorkingFile`).
   * Always allowed during a pending rewind on this exact run — properties
   * aren't part of the restricted suffix.
   */
  public static async updatePropertiesAtRun(
    workspaceFolderPath: string,
    workflowKey: WorkflowKey,
    runRef: RunRef,
    properties: Record<string, unknown>,
    expectedDefinitionRevision: number,
    lineageRepository: WorkflowLineageRepository = new WorkflowLineageRepository(),
    options: { allowDeletes?: boolean } = {}
  ): Promise<{
    workingFile: WorkingFile;
    definitionRevision: number;
    descriptorRevision: number;
    appliedKeys: string[];
    /** Linked steps were rewritten because `stepPresets` changed. */
    stepsChanged: boolean;
  }> {
    return this.mutateRunDefinition(
      workspaceFolderPath,
      workflowKey,
      runRef,
      expectedDefinitionRevision,
      (source) => {
        const workingFile: WorkingFile = { ...source };
        const appliedKeys = applyWorkflowPropertyWrites(
          workingFile as unknown as Record<string, unknown>,
          properties,
          { allowDeletes: options.allowDeletes }
        );
        const stepsChanged =
          appliedKeys.includes(PROMPT_PROPERTIES.STEP_PRESETS) &&
          reexpandLinkedStepsForPresetChange(
            workingFile,
            source.stepPresets,
            runRef
          );
        return { workingFile, result: { appliedKeys, stepsChanged } };
      },
      { lineageRepository, allowDuringPendingRewind: true }
    ).then(
      async ({
        workingFile,
        definitionRevision,
        descriptorRevision,
        result,
      }) => {
        if (result.appliedKeys.length > 0)
          await notifyRootSettingsCommit(workspaceFolderPath, {
            workflowKey,
            runRef,
          });
        return {
          workingFile,
          definitionRevision,
          descriptorRevision,
          appliedKeys: result.appliedKeys,
          stepsChanged: result.stepsChanged,
        };
      }
    );
  }

  /**
   * Edit the authored wrapper body of a started child. The resolver supplies
   * inherited and defaulted values again after the commit, including for keys
   * cleared by this patch.
   */
  public static async updateChildPropertiesAtRun(
    stateRoot: string,
    address: ChildRunAddress,
    properties: Record<string, unknown>,
    expectedDefinitionRevision: number,
    options: ChildPropertyWriteOptions = {},
    lineageRepository?: WorkflowLineageRepository
  ) {
    return ChildDefinitionTransaction.mutate(
      stateRoot,
      address,
      expectedDefinitionRevision,
      (joined, _ids, authoredRoot) => {
        const patch = options.resolveProperties?.(joined) ?? properties;
        const effectiveProperties = options.onlyIfUndefined
          ? Object.fromEntries(
              Object.entries(patch).filter(
                ([key]) => joined[key as keyof WorkingFile] === undefined
              )
            )
          : patch;
        const before = { ...authoredRoot };
        const appliedKeys = applyPropertyValues(
          authoredRoot,
          effectiveProperties,
          options
        );
        let stepsChanged = false;
        if (appliedKeys.includes(PROMPT_PROPERTIES.STEP_PRESETS)) {
          const presetView = {
            ...joined,
            stepPresets: authoredRoot.stepPresets as WorkingFile["stepPresets"],
          };
          stepsChanged = reexpandLinkedStepsForPresetChange(
            presetView,
            joined.stepPresets,
            address.runRef,
            options.stepPresetRenames
          );
          joined.steps = presetView.steps;
          joined.finalStep = presetView.finalStep;
        }
        const previousProperties = Object.fromEntries(
          appliedKeys.map((key) => [key, before[key]])
        );
        return {
          workingFile: joined,
          result: { appliedKeys, stepsChanged, previousProperties },
        };
      },
      { action: RUN_CONTINUATION_ACTIONS.EDIT, lineageRepository }
    );
  }

  /**
   * Set or delete one entry of a run's own `stepPresets` map. The next map is
   * computed from the run file read under the definition lock, so two writers
   * never lose each other's entries.
   */
  public static async updateStepPresetAtRun(
    workspaceFolderPath: string,
    workflowKey: WorkflowKey,
    runRef: RunRef,
    mutation: StepPresetMutation,
    expectedDefinitionRevision: number,
    lineageRepository: WorkflowLineageRepository = new WorkflowLineageRepository()
  ): Promise<{
    definitionRevision: number;
    changed: boolean;
    /** Linked steps were rewritten because the map changed. */
    stepsChanged: boolean;
  }> {
    return this.mutateRunDefinition(
      workspaceFolderPath,
      workflowKey,
      runRef,
      expectedDefinitionRevision,
      (source) => {
        const outcome = applyStepPresetMutation(source.stepPresets, mutation);
        const workingFile: WorkingFile = { ...source };
        let stepsChanged = false;
        if (outcome.changed) {
          if (outcome.next) workingFile.stepPresets = outcome.next;
          else delete workingFile.stepPresets;
          stepsChanged = reexpandLinkedStepsForPresetChange(
            workingFile,
            source.stepPresets,
            runRef,
            stepPresetRenames(mutation)
          );
        }
        return {
          workingFile,
          result: { changed: outcome.changed, stepsChanged },
        };
      },
      { lineageRepository, allowDuringPendingRewind: true }
    ).then(({ definitionRevision, result }) => ({
      definitionRevision,
      changed: result.changed,
      stepsChanged: result.stepsChanged,
    }));
  }

  /** Addressed workflow name rename. */
  public static async updateWorkflowNameAtRun(
    workspaceFolderPath: string,
    workflowKey: WorkflowKey,
    _runRef: RunRef,
    workflowName: string,
    _expectedDefinitionRevision: number,
    lineageRepository: WorkflowLineageRepository = new WorkflowLineageRepository()
  ): Promise<{ descriptorRevision: number }> {
    const runFilePath = WorkflowPaths.runFilePath(
      workspaceFolderPath,
      workflowKey,
      _runRef
    );
    const workingFile =
      await WorkingFileManager.readWorkingFileFromDisk(runFilePath);
    assertDefinitionRevision(
      _expectedDefinitionRevision,
      workingFile.definitionRevision ?? 1
    );
    const descriptor = await lineageRepository.updateDescriptor(
      workspaceFolderPath,
      workflowKey,
      (current) => ({ ...current, workflowName })
    );
    return { descriptorRevision: descriptor.revision };
  }

  /**
   * Addressed step insert, mirroring `PromptQueue.insertStepAfterIndex`'s
   * splice and `currentIndex` shift (adapted to the persisted
   * `_runtime.currentIndex`; `results`/`completedIndices` are in-memory-only
   * `PromptQueue` bookkeeping, not part of `WorkingFile`).
   */
  public static async insertStepAtRun(
    workspaceFolderPath: string,
    workflowKey: WorkflowKey,
    runRef: RunRef,
    afterIndex: number,
    step: WorkflowStep,
    expectedDefinitionRevision: number,
    lineageRepository: WorkflowLineageRepository = new WorkflowLineageRepository(),
    /** Presets the step needs, written in the same revision. */
    presetsPatch?: PresetsPatch
  ): Promise<{
    workingFile: WorkingFile;
    definitionRevision: number;
    descriptorRevision: number;
    /** Steps whose positional references the change left resolving differently. */
    warning?: string;
  }> {
    let warning: string | undefined;
    const written = await this.mutateRunDefinition(
      workspaceFolderPath,
      workflowKey,
      runRef,
      expectedDefinitionRevision,
      (source) => {
        // Resolved first: a conflicting name refuses the insert before any write.
        const mergedPresets = mergePresetsPatch(source, presetsPatch);
        const topology = normalizeParallelGroupTopology({
          steps: ensureStepIds(source.steps ?? []),
          parallelGroups: source.parallelGroups,
        });
        const steps = topology.steps;
        const isEmptyInsert = steps.length === 0 && afterIndex === -1;
        const isValidExistingIndex =
          steps.length > 0 && afterIndex >= 0 && afterIndex < steps.length;
        if (!isEmptyInsert && !isValidExistingIndex) {
          throw new Error(`Invalid insert index: ${afterIndex}`);
        }
        const requestedIndex = afterIndex + 1;
        const placement = resolveParallelGroupInsertIndex(
          topology,
          requestedIndex,
          PARALLEL_GROUP_INSERT_POSITIONS.AFTER
        );
        const insertIndex = placement.insertedIndex;
        const protectedFailure = protectedTerminalFailureOf(source, steps);
        if (protectedFailure.indices.includes(insertIndex)) {
          throw new Error(
            terminalFailureMutationMessage(
              "reorder",
              protectedFailure.inParallelGroup
            )
          );
        }
        const nextTopology = insertParallelGroupSteps(
          topology,
          requestedIndex,
          [
            ensureStepIds([
              ...topology.steps,
              ...stripStepRuntime(
                adoptLinkedSteps(
                  [step],
                  linkScopeAfterPatch(source, mergedPresets)
                )
              ),
            ]).at(-1)!,
          ]
        );
        const shiftedReferences = findShiftedStepReferences(
          topology.steps,
          nextTopology.steps,
          {
            finalStep: source.finalStep,
            workflowDefaults: source,
          }
        );
        warning = describeShiftedStepReferences(
          describeStepInsertion(1),
          shiftedReferences
        );

        const currentIndex = source._runtime?.currentIndex ?? 0;
        // Strict `<`, matching `PromptQueue.insertStepAfterIndex`: an insert at
        // `currentIndex` becomes the next step to run rather than being shifted
        // into the already-consumed prefix.
        const nextCurrentIndex =
          insertIndex < currentIndex ? currentIndex + 1 : currentIndex;
        return {
          workingFile: {
            ...source,
            steps: nextTopology.steps,
            parallelGroups: nextTopology.parallelGroups,
            ...(mergedPresets ?? {}),
            _runtime: source._runtime
              ? { ...source._runtime, currentIndex: nextCurrentIndex }
              : source._runtime,
          },
          result: undefined,
        };
      },
      { lineageRepository }
    );
    return { ...written, ...withWarning(warning) };
  }

  /**
   * Addressed step update: `updates` merges into the existing step (matching
   * `PromptQueue.updateSteps`); pass a full `WorkflowStep` via `replace` for
   * a type-changing edit (matching `PromptQueue.replaceStep`).
   */
  public static async updateStepAtRun(
    workspaceFolderPath: string,
    workflowKey: WorkflowKey,
    runRef: RunRef,
    index: number,
    change:
      | { updates: Partial<WorkflowStep> }
      | { replace: WorkflowStep; clearProperties?: string[] },
    expectedDefinitionRevision: number,
    lineageRepository: WorkflowLineageRepository = new WorkflowLineageRepository(),
    /** Presets the step refers to, written in the same revision. */
    presetsPatch?: PresetsPatch
  ): Promise<{
    workingFile: WorkingFile;
    definitionRevision: number;
    descriptorRevision: number;
  }> {
    return this.mutateRunDefinition(
      workspaceFolderPath,
      workflowKey,
      runRef,
      expectedDefinitionRevision,
      (source) => {
        // Resolved first: a conflicting name refuses the update before any write.
        const mergedPresets = mergePresetsPatch(
          source,
          presetsPatch,
          PRESETS_PATCH_ACTIONS.SAVE_STEP
        );
        const topology = normalizeParallelGroupTopology({
          steps: source.steps ?? [],
          parallelGroups: source.parallelGroups,
        });
        const steps = topology.steps;
        if (index < 0 || index >= steps.length) {
          throw new Error(`Invalid prompt index: ${index}`);
        }
        const rewindBoundary = source._runtime?.pendingRewind?.fromStepIndex;
        if (rewindBoundary !== undefined && index < rewindBoundary) {
          throw new Error(
            `Cannot update step ${index + 1} before pending rewind boundary ${rewindBoundary + 1}`
          );
        }
        const incomingStep =
          "replace" in change
            ? change.replace
            : (change.updates as WorkflowStep);
        const nextTopology = replaceParallelGroupStep(
          topology,
          index,
          adoptLinkedSteps(
            [
              mergeWorkflowStepUpdate(
                steps[index],
                incomingStep,
                "replace" in change ? change.clearProperties : undefined
              ),
            ],
            linkScopeAfterPatch(source, mergedPresets)
          )[0]
        );
        assertNoParallelSiblingReferences(nextTopology, source);
        return {
          workingFile: {
            ...source,
            steps: nextTopology.steps,
            parallelGroups: nextTopology.parallelGroups,
            ...(mergedPresets ?? {}),
          },
          result: undefined,
        };
      },
      // Content/type edits are safe inside the rewound suffix. Structural
      // insert/delete/reorder operations retain the stricter pending-edit
      // guard until their prefix-identity behavior is explicitly audited.
      { lineageRepository, allowDuringPendingRewind: true }
    );
  }

  /**
   * Replace one step addressed by its step key (a queue step's `stepId`, or
   * `finalStep`) with `build(existing)`. The step is resolved from the run file
   * read under the write lock, so the replacement can never land on a step that
   * moved in between; `build` may throw to refuse (for example a started step).
   * Used by the inline-projection commit, which rewrites one wrapper step.
   */
  public static async replaceStepByKeyAtRun(
    workspaceFolderPath: string,
    workflowKey: WorkflowKey,
    runRef: RunRef,
    stepKey: string,
    build: (existing: WorkflowStep | undefined) => WorkflowStep,
    expectedDefinitionRevision: number,
    lineageRepository: WorkflowLineageRepository = new WorkflowLineageRepository(),
    /** Presets the replacement's inline root refers to in this containing workflow. */
    presetsPatch?: PresetsPatch
  ): Promise<{
    workingFile: WorkingFile;
    definitionRevision: number;
    descriptorRevision: number;
  }> {
    return this.mutateRunDefinition(
      workspaceFolderPath,
      workflowKey,
      runRef,
      expectedDefinitionRevision,
      (source) => {
        const mergedPresets = mergePresetsPatch(
          source,
          presetsPatch,
          PRESETS_PATCH_ACTIONS.UPDATE_PROPERTIES
        );
        if (stepKey === STEP_KEY_FORMAT.FINAL_STEP) {
          return {
            workingFile: {
              ...source,
              ...(mergedPresets ?? {}),
              finalStep: build(source.finalStep),
            },
            result: undefined,
          };
        }
        const steps = source.steps ?? [];
        const index = findStepIndexById(steps, stepKey);
        const replacement = build(index === -1 ? undefined : steps[index]);
        const rewindBoundary = source._runtime?.pendingRewind?.fromStepIndex;
        if (rewindBoundary !== undefined && index < rewindBoundary) {
          throw new Error(
            `Cannot update step ${index + 1} before pending rewind boundary ${rewindBoundary + 1}`
          );
        }
        const nextSteps = [...steps];
        nextSteps[index] = replacement;
        return {
          workingFile: {
            ...source,
            ...(mergedPresets ?? {}),
            steps: nextSteps,
          },
          result: undefined,
        };
      },
      { lineageRepository, allowDuringPendingRewind: true }
    );
  }

  /** Apply one sparse property patch to several editable steps in one run write. */
  public static async updateStepsAtRun(
    workspaceFolderPath: string,
    workflowKey: WorkflowKey,
    runRef: RunRef,
    indices: number[],
    properties: Partial<WorkflowStep>,
    expectedDefinitionRevision: number,
    lineageRepository: WorkflowLineageRepository = new WorkflowLineageRepository(),
    clearProperties?: string[],
    /** Presets the updated steps refer to, written in the same revision. */
    presetsPatch?: PresetsPatch
  ): Promise<{
    workingFile: WorkingFile;
    definitionRevision: number;
    descriptorRevision: number;
  }> {
    return this.mutateRunDefinition(
      workspaceFolderPath,
      workflowKey,
      runRef,
      expectedDefinitionRevision,
      (source) => {
        // Resolved first: a conflicting name refuses the update before any write.
        const mergedPresets = mergePresetsPatch(
          source,
          presetsPatch,
          PRESETS_PATCH_ACTIONS.UPDATE_STEPS
        );
        const steps = [...(source.steps ?? [])];
        const unique = [...new Set(indices)];
        if (unique.length !== indices.length || unique.length === 0) {
          throw new Error(
            "Update indices must be a non-empty set of unique indices"
          );
        }
        for (const index of unique) {
          if (!Number.isInteger(index) || index < 0 || index >= steps.length) {
            throw new Error(`Invalid prompt index: ${index}`);
          }
          const rewindBoundary = source._runtime?.pendingRewind?.fromStepIndex;
          if (rewindBoundary !== undefined && index < rewindBoundary) {
            throw new Error(
              `Cannot update step ${index + 1} before pending rewind boundary ${rewindBoundary + 1}`
            );
          }
          rewindTargetedFailure(source, steps, index);
          assertEditableDuringExecution(source, steps, index, "update");
          assertBulkWorkflowStepUpdateAllowed(
            steps[index],
            index,
            properties as Record<string, unknown>,
            clearProperties
          );
        }
        const nextSteps = [...steps];
        for (const index of unique) {
          nextSteps[index] = mergeWorkflowStepUpdate(
            steps[index],
            properties,
            clearProperties
          );
        }
        assertNoParallelSiblingReferences(
          { steps: nextSteps, parallelGroups: source.parallelGroups ?? [] },
          source
        );
        return {
          workingFile: {
            ...source,
            steps: nextSteps,
            ...(mergedPresets ?? {}),
          },
          result: undefined,
        };
      },
      { lineageRepository, allowDuringPendingRewind: true }
    );
  }

  /**
   * Addressed final-step update: merge same-kind edits against the disk head,
   * replace on a prompt/script type change, and delete on an explicit null.
   */
  public static async updateFinalStepAtRun(
    workspaceFolderPath: string,
    workflowKey: WorkflowKey,
    runRef: RunRef,
    finalStep: WorkflowStep | null,
    clearProperties: string[] | undefined,
    expectedDefinitionRevision: number,
    lineageRepository: WorkflowLineageRepository = new WorkflowLineageRepository(),
    /** Presets the final step refers to, written in the same revision. */
    presetsPatch?: PresetsPatch
  ): Promise<{
    workingFile: WorkingFile;
    definitionRevision: number;
    descriptorRevision: number;
  }> {
    return this.mutateRunDefinition(
      workspaceFolderPath,
      workflowKey,
      runRef,
      expectedDefinitionRevision,
      (source) => {
        // Resolved first: a conflicting name refuses the update before any write.
        const mergedPresets = mergePresetsPatch(
          source,
          presetsPatch,
          PRESETS_PATCH_ACTIONS.SAVE_FINAL_STEP
        );
        const transformed = transformFinalStep(
          source,
          finalStep,
          clearProperties
        );
        return mergedPresets
          ? {
              ...transformed,
              workingFile: { ...transformed.workingFile, ...mergedPresets },
            }
          : transformed;
      },
      { lineageRepository, allowDuringPendingRewind: true }
    );
  }

  public static async updateStepColorsAtRun(
    workspaceFolderPath: string,
    workflowKey: WorkflowKey,
    runRef: RunRef,
    indices: number[],
    color: string | null,
    expectedDefinitionRevision: number,
    lineageRepository: WorkflowLineageRepository = new WorkflowLineageRepository()
  ): Promise<{
    workingFile: WorkingFile;
    definitionRevision: number;
    descriptorRevision: number;
  }> {
    return this.mutateRunDefinition(
      workspaceFolderPath,
      workflowKey,
      runRef,
      expectedDefinitionRevision,
      (source) => {
        const steps = [...(source.steps ?? [])];
        const unique = [...new Set(indices)];
        if (unique.length !== indices.length || unique.length === 0) {
          throw new Error(
            "Color indices must be a non-empty set of unique indices"
          );
        }
        for (const index of unique) {
          if (!Number.isInteger(index) || index < 0 || index >= steps.length) {
            throw new Error(`Invalid prompt index: ${index}`);
          }
        }
        for (const index of unique) {
          steps[index] = {
            ...steps[index],
            color: color ?? undefined,
          } as WorkflowStep;
        }
        return { workingFile: { ...source, steps }, result: undefined };
      },
      { lineageRepository, allowDuringPendingRewind: true }
    );
  }

  /**
   * Addressed reorder of the pending (not-yet-executed) suffix, mirroring
   * `PromptQueue.reorderPendingPrompts`'s done/pending split.
   * `newPendingOrder` entries are indices relative to the pending slice
   * (steps from `_runtime.currentIndex` onward), matching the existing
   * webview contract.
   */
  public static async reorderStepsAtRun(
    workspaceFolderPath: string,
    workflowKey: WorkflowKey,
    runRef: RunRef,
    newPendingOrder: number[],
    expectedDefinitionRevision: number,
    lineageRepository: WorkflowLineageRepository = new WorkflowLineageRepository(),
    pendingGroups?: PendingParallelGroupRange[]
  ): Promise<{
    workingFile: WorkingFile;
    definitionRevision: number;
    descriptorRevision: number;
    /** Steps whose positional references the change left resolving differently. */
    warning?: string;
  }> {
    let warning: string | undefined;
    const written = await this.mutateRunDefinition(
      workspaceFolderPath,
      workflowKey,
      runRef,
      expectedDefinitionRevision,
      (source) => {
        const topology = normalizeParallelGroupTopology({
          steps: source.steps ?? [],
          parallelGroups: source.parallelGroups,
        });
        const currentIndex = source._runtime?.currentIndex ?? 0;
        const protectedFailure = protectedTerminalFailureOf(
          source,
          topology.steps,
          currentIndex
        );
        const rangeStart = topology.steps.length - newPendingOrder.length;
        if (
          reorderMovesProtectedFailure(
            protectedFailure.indices,
            rangeStart,
            newPendingOrder.map((position) => position + rangeStart)
          )
        ) {
          throw new Error(
            terminalFailureMutationMessage(
              "reorder",
              protectedFailure.inParallelGroup
            )
          );
        }
        const nextTopology = reorderParallelGroupPendingSteps(
          topology,
          currentIndex,
          newPendingOrder,
          pendingGroups,
          IN_FLIGHT_EXECUTION_STATES.has(
            source._runtime?.executionState as ExecutionState
          )
        );
        const shiftedReferences = findShiftedStepReferences(
          topology.steps,
          nextTopology.steps,
          {
            finalStep: source.finalStep,
            workflowDefaults: source,
          }
        );
        warning = describeShiftedStepReferences(
          STEP_REFERENCE_CHANGES.REORDER,
          shiftedReferences
        );

        assertNoParallelSiblingReferences(
          {
            steps: nextTopology.steps,
            parallelGroups: nextTopology.parallelGroups,
          },
          source
        );
        return {
          workingFile: {
            ...source,
            steps: nextTopology.steps,
            parallelGroups: nextTopology.parallelGroups,
          },
          result: undefined,
        };
      },
      { lineageRepository }
    );
    return { ...written, ...withWarning(warning) };
  }

  /**
   * Addressed undo/redo step-array replace for an idle run. Preserves
   * `_runtime` from the current on-disk step with the same `stepId`; for
   * incoming steps without an ID, it falls back to the same index. Otherwise
   * it trusts whatever `_runtime` the restored snapshot carries. This
   * deliberately does not replicate `PromptQueue.syncStepsForUndoRedo`'s in-memory
   * `runtimeArchive` restoration: that archive is scoped to one live
   * instance's continuous editing session and was never persisted to disk,
   * so an addressed edit against an idle run (no live instance) has no
   * archive to restore from regardless.
   */
  public static async syncStepsForUndoRedoAtRun(
    workspaceFolderPath: string,
    workflowKey: WorkflowKey,
    runRef: RunRef,
    newSteps: WorkflowStep[],
    expectedDefinitionRevision: number,
    lineageRepository: WorkflowLineageRepository = new WorkflowLineageRepository(),
    parallelGroups?: ParallelGroupDefinition[]
  ): Promise<{
    workingFile: WorkingFile;
    definitionRevision: number;
    descriptorRevision: number;
  }> {
    return this.mutateRunDefinition(
      workspaceFolderPath,
      workflowKey,
      runRef,
      expectedDefinitionRevision,
      (source) => transformUndoRedo(source, newSteps, parallelGroups),
      { lineageRepository }
    );
  }

  /**
   * Restores a durable pre-rewind definition. This is deliberately the sole
   * rollback path: the in-memory runtime archive is not crash-safe and must
   * never be used to reconstruct a discarded suffix.
   */
  public static async discardPendingRewind(
    workspaceFolderPath: string,
    workflowKey: WorkflowKey,
    runRef: RunRef,
    expectedDefinitionRevision: number,
    expectedDescriptorRevision: number,
    confirmEditedSuffix: boolean = false,
    lineageRepository: WorkflowLineageRepository = new WorkflowLineageRepository()
  ): Promise<
    | { discarded: false; hasSuffixEdits: true }
    | {
        discarded: true;
        hasSuffixEdits: boolean;
        workingFile: WorkingFile;
        definitionRevision: number;
        descriptorRevision: number;
      }
  > {
    const runFilePath = WorkflowPaths.runFilePath(
      workspaceFolderPath,
      workflowKey,
      runRef
    );
    const snapshotPath = WorkflowPaths.pendingRewindBaseFilePath(
      workspaceFolderPath,
      workflowKey,
      runRef
    );

    try {
      return await lineageRepository.mutateDescriptorAtRevision<
        | { discarded: false; hasSuffixEdits: true }
        | {
            discarded: true;
            hasSuffixEdits: boolean;
            workingFile: WorkingFile;
            definitionRevision: number;
            descriptorRevision: number;
          }
      >(
        workspaceFolderPath,
        workflowKey,
        expectedDescriptorRevision,
        async (descriptor) => {
          const pending = descriptor.pendingEdit;
          if (
            pending?.kind !== WORKTREE_EDIT_KINDS.REWIND ||
            pending.runRef !== runRef
          ) {
            throw new Error(
              "This run does not have a pending continuation to discard"
            );
          }
          return withFileLock(runFilePath, async () => {
            const current = await readWorkingFileFromDisk(runFilePath);
            const currentRevision = current.definitionRevision ?? 1;
            assertDefinitionRevision(
              expectedDefinitionRevision,
              currentRevision
            );
            const snapshotBytes = await fs.readFile(snapshotPath);
            // `current` is expanded (the read boundary), so the raw snapshot
            // is too; otherwise any linked step reads as an edit.
            const base = expandStepPresetReferences(
              JSON.parse(snapshotBytes.toString("utf8")) as WorkingFile
            );
            if (
              (base.definitionRevision ?? 1) !== pending.baseDefinitionRevision
            ) {
              throw new Error(
                "Pending continuation snapshot does not match its descriptor"
              );
            }
            const boundary = pending.fromStepIndex;
            const currentSuffix = (current.steps ?? [])
              .slice(boundary)
              .map(
                (step) =>
                  stripStepRuntime([stripViewOnlyWorkflowStepFields(step)])[0]
              );
            const baseSuffix = (base.steps ?? [])
              .slice(boundary)
              .map(
                (step) =>
                  stripStepRuntime([stripViewOnlyWorkflowStepFields(step)])[0]
              );
            const hasSuffixEdits =
              JSON.stringify(currentSuffix) !== JSON.stringify(baseSuffix);
            if (hasSuffixEdits && !confirmEditedSuffix) {
              throw new DiscardConfirmationRequiredError();
            }

            await assertTrustedRewindBase(runFilePath, base);
            await writeAnchoredRunDefinition(
              runFilePath,
              base,
              () => restoreSnapshotAtomic(runFilePath, snapshotBytes),
              { overwriteChangedDefinition: true, rewindBaseHash: null }
            );
            // Never recursively remove this directory: a damaged/foreign entry
            // must survive for investigation rather than being silently erased.
            await fs.unlink(snapshotPath);
            await fs
              .rmdir(
                WorkflowPaths.pendingRewindDir(
                  workspaceFolderPath,
                  workflowKey,
                  runRef
                )
              )
              .catch((error: NodeJS.ErrnoException) => {
                if (
                  !hasErrnoCode(
                    error,
                    NODE_ERROR_CODES.ENOTEMPTY,
                    NODE_ERROR_CODES.ENOENT
                  )
                )
                  throw error;
              });
            return {
              value: {
                discarded: true as const,
                hasSuffixEdits,
                workingFile: base,
                definitionRevision: base.definitionRevision ?? 1,
                descriptorRevision: expectedDescriptorRevision + 1,
              },
              descriptor: { ...descriptor, pendingEdit: undefined },
            };
          });
        }
      );
    } catch (error) {
      if (error instanceof DiscardConfirmationRequiredError) {
        return { discarded: false, hasSuffixEdits: true };
      }
      throw error;
    }
  }

  /**
   * Commits a pending rewind in place: the rewound-and-possibly-edited current
   * head becomes the run's durable definition, the discard snapshot is removed,
   * and the descriptor's `pendingEdit` marker is cleared. This is the commit
   * counterpart to {@link discardPendingRewind}; continuing a rewound run is an
   * intentional commit, so discard availability ends here. The definition
   * revision is deliberately unchanged — clearing the runtime rewind marker is
   * not a definition edit, and the caller's continuation validates against the
   * same head revision it just observed.
   */
  public static async commitPendingRewind(
    workspaceFolderPath: string,
    workflowKey: WorkflowKey,
    runRef: RunRef,
    expectedDefinitionRevision: number,
    expectedDescriptorRevision: number,
    lineageRepository: WorkflowLineageRepository = new WorkflowLineageRepository()
  ): Promise<{ definitionRevision: number; descriptorRevision: number }> {
    return lineageRepository.mutateDescriptorAtRevision(
      workspaceFolderPath,
      workflowKey,
      expectedDescriptorRevision,
      async (descriptor) => {
        const pending = descriptor.pendingEdit;
        if (
          pending?.kind !== WORKTREE_EDIT_KINDS.REWIND ||
          pending.runRef !== runRef
        ) {
          throw new Error(
            "This run does not have a pending continuation to commit"
          );
        }
        const definitionRevision =
          await WorkingFileManager.stripPendingRewindFromRunFile(
            workspaceFolderPath,
            workflowKey,
            runRef,
            expectedDefinitionRevision
          );
        return {
          value: {
            definitionRevision,
            descriptorRevision: expectedDescriptorRevision + 1,
          },
          descriptor: { ...descriptor, pendingEdit: undefined },
        };
      }
    );
  }

  /**
   * Remove a run file's `_runtime.pendingRewind` that the lineage descriptor
   * no longer backs (no `pendingEdit` rewinding this run). Such a flag is left
   * behind when an instance that still held the rewind in memory rewrote the
   * run file after the continuation was committed; left alone, it shows the
   * continuation banner forever and cannot be discarded. A descriptor that
   * *does* back the flag is left untouched — that is a real pending
   * continuation. Returns whether anything was removed.
   */
  public static async clearOrphanedPendingRewind(
    workspaceFolderPath: string,
    workflowKey: WorkflowKey,
    runRef: RunRef,
    lineageRepository: WorkflowLineageRepository = new WorkflowLineageRepository()
  ): Promise<boolean> {
    const runFilePath = WorkflowPaths.runFilePath(
      workspaceFolderPath,
      workflowKey,
      runRef
    );
    return withFileLock(
      WorkflowPaths.descriptorPath(workspaceFolderPath, workflowKey),
      async () => {
        const descriptor = await lineageRepository.readDescriptor(
          workspaceFolderPath,
          workflowKey
        );
        if (
          descriptor.pendingEdit?.kind === WORKTREE_EDIT_KINDS.REWIND &&
          descriptor.pendingEdit.runRef === runRef
        ) {
          return false;
        }
        const current = await readWorkingFileFromDisk(runFilePath);
        if (!current._runtime?.pendingRewind) {
          return false;
        }
        Log.warn(
          `[WorkingFileManager] clearing orphaned pendingRewind on ${workflowKey}/${runRef} (descriptor has no matching pendingEdit)`
        );
        await WorkingFileManager.stripPendingRewindFromRunFile(
          workspaceFolderPath,
          workflowKey,
          runRef
        );
        return true;
      }
    );
  }

  /**
   * Drop `_runtime.pendingRewind` from a run file and clean up its rewind
   * snapshot. Callers must already hold the lineage descriptor lock.
   * Returns the run's (unchanged) definition revision.
   */
  private static async stripPendingRewindFromRunFile(
    workspaceFolderPath: string,
    workflowKey: WorkflowKey,
    runRef: RunRef,
    expectedDefinitionRevision?: number
  ): Promise<number> {
    const runFilePath = WorkflowPaths.runFilePath(
      workspaceFolderPath,
      workflowKey,
      runRef
    );
    const snapshotPath = WorkflowPaths.pendingRewindBaseFilePath(
      workspaceFolderPath,
      workflowKey,
      runRef
    );
    return withFileLock(runFilePath, async () => {
      const current = await readWorkingFileFromDisk(runFilePath);
      const currentRevision = current.definitionRevision ?? 1;
      if (expectedDefinitionRevision !== undefined) {
        assertDefinitionRevision(expectedDefinitionRevision, currentRevision);
      }
      const nextRuntime = current._runtime
        ? { ...current._runtime }
        : undefined;
      if (nextRuntime) {
        delete nextRuntime.pendingRewind;
      }
      await writeWorkingFileAtomicTo(
        runFilePath,
        { ...current, _runtime: nextRuntime },
        { skipLock: true, anchor: { rewindBaseHash: null } }
      );
      // Best-effort snapshot cleanup: the run head is now durable, so a
      // leftover snapshot must never be able to overwrite it. Never
      // recursively remove the directory — a damaged/foreign entry must
      // survive for investigation rather than being silently erased.
      await fs.unlink(snapshotPath).catch(() => {});
      await fs
        .rmdir(
          WorkflowPaths.pendingRewindDir(
            workspaceFolderPath,
            workflowKey,
            runRef
          )
        )
        .catch((error: NodeJS.ErrnoException) => {
          if (
            !hasErrnoCode(
              error,
              NODE_ERROR_CODES.ENOTEMPTY,
              NODE_ERROR_CODES.ENOENT
            )
          )
            throw error;
        });
      return currentRevision;
    });
  }

  /**
   * Update working file with current queue state (serialized through operation queue).
   * This is called after prompt completion, append, or any queue modification.
   * @param skipMerge If true, writes memory state directly without checking for MCP changes (used for deletes/updates)
   */
  public async updateWorkingFile(skipMerge: boolean = false): Promise<void> {
    if (!this.queueAccess.getWorkingFilePath()) {
      return; // No working file to update
    }

    const caller = new Error().stack
      ?.split("\n")
      .slice(2, 6)
      .map((line) => line.trim())
      .join(" <- ");
    Log.trace(
      `[WorkingFileManager] updateWorkingFile requested: ` +
        JSON.stringify({ skipMerge, caller })
    );

    // Serialize operation to prevent race conditions
    const operation = this.operationQueue.then(() =>
      this.updateWorkingFileDirect(skipMerge)
    );
    this.operationQueue = operation.then(
      () => undefined,
      () => undefined
    );
    await operation;
  }

  /**
   * Direct working file update (no operation queue serialization).
   * Use this when already executing within the operation queue context (e.g., from runInQueue).
   * @param skipMerge If true, writes memory state directly without checking for MCP changes
   * @param alreadyLocked If true, assumes the caller already holds the working-file lock
   */
  public async updateWorkingFileDirect(
    skipMerge: boolean = false,
    alreadyLocked: boolean = false
  ): Promise<void> {
    await this.writeQueueState({ skipMerge, alreadyLocked });
  }

  /**
   * Persist a local definition mutation the queue has already applied in
   * memory. Must run inside the operation queue (`runInQueue`) in the same
   * serialized operation as the mutation, so no other queued write can observe
   * the half-applied state first.
   *
   * `baseDefinitionRevision` is the queue revision the mutation was applied to
   * (before its bump). Under the working-file lock the write is rejected when
   * disk has moved past that base — another process (an MCP append/edit)
   * changed the definition the mutation never saw, and writing memory would
   * drop that change under a fresh revision number. On rejection the queue is
   * re-synchronized from disk (discarding the unpersisted local mutation), so
   * memory and disk agree again: a queue that is not executing adopts disk's
   * runtime too, since the writer that moved the definition may also have
   * advanced the run. On success the written revision is strictly
   * greater than the one on disk it replaces.
   */
  public async persistDefinitionMutationDirect(
    baseDefinitionRevision: number,
    alreadyLocked: boolean = false,
    definitionProperties?: Record<string, unknown>
  ): Promise<void> {
    await this.writeQueueState({
      skipMerge: true,
      alreadyLocked,
      definitionBase: baseDefinitionRevision,
      definitionProperties,
    });
  }

  /**
   * Discard an unpersisted local definition mutation by adopting disk's
   * definition and revision. `mergeDiskSteps` is disk-authoritative for step
   * definitions, order and topology, so memory-only edits are dropped. With
   * `authoritativeRuntime` the step and workflow `_runtime` (`currentIndex`,
   * totals, execution state) come from disk as well; without it the queue's
   * runtime metadata survives, which is only correct while this queue owns
   * the run's execution.
   */
  private resyncQueueFromWorkingFile(
    workingFile: WorkingFile,
    authoritativeRuntime = false
  ): void {
    const newStepsFromDisk = this.queueAccess.mergeDiskSteps(
      workingFile.steps ?? [],
      workingFile.parallelGroups,
      {
        authoritativeRuntime,
        diskActiveParallelGroup: workingFile._runtime?.activeParallelGroup,
        diskFinalStep: workingFile.finalStep,
      }
    );
    this.queueAccess.adoptDiskDefinition?.(workingFile);
    this.queueAccess.setDefinitionRevision(workingFile.definitionRevision ?? 1);
    this.queueAccess.setPendingRewind?.(workingFile._runtime?.pendingRewind);
    if (authoritativeRuntime) {
      this.queueAccess.adoptDiskRuntime?.(workingFile);
    }
    if (newStepsFromDisk.length > 0) {
      this.queueAccess.onDiskStepsMerged?.(newStepsFromDisk);
    }
    this.queueAccess.emitStateChange();
  }

  /**
   * Adopt the current working file snapshot in memory, including an intentional
   * revision rollback such as discarding a pending rewind. Runtime writes use
   * max(disk, memory), so they cannot perform this reconciliation themselves.
   */
  public async resyncQueueFromDisk(): Promise<void> {
    const workingFilePath = this.queueAccess.getWorkingFilePath();
    if (!workingFilePath) return;

    const operation = this.operationQueue.then(async () => {
      const workingFile = await this.readWorkingFile(workingFilePath);
      this.resyncQueueFromWorkingFile(workingFile, true);
    });
    this.operationQueue = operation.then(
      () => undefined,
      () => undefined
    );
    await operation;
  }

  private async writeQueueState(options: {
    skipMerge: boolean;
    alreadyLocked: boolean;
    definitionBase?: number;
    definitionProperties?: Record<string, unknown>;
  }): Promise<void> {
    const { skipMerge, alreadyLocked, definitionBase } = options;
    const workingFilePath = this.queueAccess.getWorkingFilePath();
    if (!workingFilePath) {
      return; // No working file to update
    }
    const isDefinitionMutation = definitionBase !== undefined;

    const update = async () => {
      // Read current working file from disk
      const workingFile = { ...(await this.readWorkingFile(workingFilePath)) };
      const diskDefinitionRevision = workingFile.definitionRevision ?? 1;
      try {
        this.assertExpectedDefinitionRevision(workingFile);
        if (isDefinitionMutation && diskDefinitionRevision > definitionBase) {
          Log.warn(
            `[WorkingFileManager] Rejecting local definition mutation based on revision ${definitionBase}: ` +
              `${workingFilePath} is at revision ${diskDefinitionRevision} (changed by another writer)`
          );
          assertDefinitionRevision(definitionBase, diskDefinitionRevision);
        }
      } catch (error) {
        if (isDefinitionMutation) {
          // All or nothing. An executing queue's runtime is newer than disk's,
          // so it keeps its own. Any other queue is only a cached copy of the
          // run, and taking the other writer's steps without its
          // `currentIndex` and totals leaves completed steps rendering as
          // pending (and editable) and lets the next write persist that mix.
          this.resyncQueueFromWorkingFile(
            workingFile,
            !ACTIVE_EXECUTION_STATES.has(this.queueAccess.getStatus())
          );
        }
        throw error;
      }
      // CRITICAL FIX: Merge steps from disk instead of blindly overwriting
      // This preserves MCP-appended steps that may have been added while we were running
      // BUT: Skip merge for intentional writes (delete/update) to avoid undoing changes
      //
      // A skipMerge write that is not a checked definition mutation is a
      // runtime or property flush (token totals, workflow name, vars). Memory
      // is authoritative for its runtime, never for step definitions: if disk
      // is past the queue's revision, another writer (a child definition
      // transaction, an MCP append) committed a definition this queue has not
      // merged, and writing the queue's steps would erase it while the
      // max(disk, memory) revision below claims it is still there. Disk wins
      // the definitions through the same merge a non-skipping write runs.
      // A definition mutation never gets here lagging: it is rejected above
      // when disk is past its base.
      const memoryLagsDisk =
        !isDefinitionMutation &&
        diskDefinitionRevision > this.queueAccess.getDefinitionRevision();
      if (!skipMerge || memoryLagsDisk) {
        const diskSteps = workingFile.steps || [];

        const newStepsFromDisk = this.queueAccess.mergeDiskSteps(
          diskSteps,
          workingFile.parallelGroups,
          {
            diskActiveParallelGroup: workingFile._runtime?.activeParallelGroup,
            diskFinalStep: workingFile.finalStep,
          }
        );

        // If disk has new steps, log and emit state change
        if (newStepsFromDisk.length > 0) {
          Log.info(
            `[WorkingFileManager] updateWorkingFile - Detected ${newStepsFromDisk.length} steps added externally (likely via MCP), merging into queue`
          );

          this.queueAccess.onDiskStepsMerged?.(newStepsFromDisk);

          // Emit state change so dashboard updates
          this.queueAccess.emitStateChange();
        }
      } // End skipMerge check

      // A runtime write carries forward the newer of disk and memory: memory
      // can lag an out-of-process append it has not merged yet, and a runtime
      // flush must never roll that append's revision back. A definition
      // mutation (already checked against disk above) must land strictly
      // above the disk revision it replaces, or a different definition would
      // share a revision number an MCP append already reported (ABA).
      // Deliberate rollbacks (`discardPendingRewind`) are static writers that
      // never pass through here.
      const definitionRevision = isDefinitionMutation
        ? Math.max(
            diskDefinitionRevision + 1,
            this.queueAccess.getDefinitionRevision()
          )
        : Math.max(
            diskDefinitionRevision,
            this.queueAccess.getDefinitionRevision()
          );
      this.queueAccess.setDefinitionRevision(definitionRevision);

      // Now write back the steps array (merged or direct from memory)
      // CRITICAL: Preserve _runtime metadata during save (Phase 4: Per-Prompt Session Management)
      // Checked against the maps this same write leaves in place: a step
      // arriving with the patch that adds its preset is not stale.
      detachStaleLinks({
        ...workingFile,
        ...linkScopeAfterPatch(
          workingFile,
          options.definitionProperties as PresetsPatch | undefined
        ),
        steps: this.queueAccess.getSteps(),
      });
      workingFile.steps = this.queueAccess
        .getSteps()
        .map(stripViewOnlyWorkflowStepFields);
      const workflowVars = this.queueAccess.getWorkflowVars?.();
      if (workflowVars !== undefined) {
        const previousVars = workingFile.vars;
        workingFile.vars = workflowVars;
        unmarkWrittenCliVars(workingFile, previousVars);
        // Only a value this write changed can have come from `--var` (the CLI
        // merges after load); one the disk already held was written by someone else.
        const changed = changedVarNames(previousVars, workflowVars);
        recordCliVarNames(
          workingFile,
          (this.queueAccess.getCliVarNames?.() ?? []).filter((name) =>
            changed.includes(name)
          )
        );
      }
      workingFile.parallelGroups = normalizeParallelGroupTopology({
        steps: this.queueAccess.getSteps(),
        parallelGroups: this.queueAccess.getParallelGroups?.() ?? [],
      }).parallelGroups;
      const tokenTotals = this.queueAccess.getTokenTotals?.();

      // The finalStep definition remains disk-authoritative, but its per-step
      // execution metadata is owned by PromptQueue just like queue-step runtime.
      // Copy only `_runtime` so a runtime flush cannot overwrite a concurrent
      // definition/property edit to the finalStep itself.
      if (
        workingFile.finalStep &&
        this.queueAccess.getFinalStepExecutionMetadata
      ) {
        const { _runtime: _diskRuntime, ...finalStepDefinition } =
          workingFile.finalStep;
        const finalStepExecutionMetadata =
          this.queueAccess.getFinalStepExecutionMetadata();
        workingFile.finalStep = finalStepExecutionMetadata
          ? { ...finalStepDefinition, _runtime: finalStepExecutionMetadata }
          : finalStepDefinition;
      }
      // Root and final-step overrides belong to the same checked definition
      // mutation as in-place queue edits. Runtime-only writes never use this.
      const definitionProperties = options.definitionProperties;
      if (definitionProperties) {
        applyWorkflowPropertyWrites(workingFile, definitionProperties, {
          allowDeletes: true,
        });
      }

      // Count steps with _runtime metadata (Phase 4: Session Management)
      const stepsWithRuntime = workingFile.steps.filter(
        (p) => p._runtime
      ).length;
      Log.trace(
        `[WorkingFileManager] updateWorkingFile - Writing ${workingFile.steps.length} steps to ${workingFilePath}, ` +
          `_runtime: ${stepsWithRuntime}/${workingFile.steps.length} steps`
      );

      workingFile.definitionRevision = definitionRevision;

      // Update workflow-level runtime state
      // completedPrompts is no longer written; per-prompt _runtime.completedAt is the source of truth
      const finalStepRuntime = this.queueAccess.getFinalStepRuntime();
      const activeParallelGroup =
        this.queueAccess.getActiveParallelGroupRuntime?.();
      const {
        finalStep: _diskFinalStep,
        activeParallelGroup: _diskActiveParallelGroup,
        pendingRewind: _diskPendingRewind,
        tokenTotals: _diskTokenTotals,
        startTime: _diskStartTime,
        pausedTime: _diskPausedTime,
        totalPausedDuration: _diskTotalPausedDuration,
        executionEndTime: _diskExecutionEndTime,
        stopReason: _diskStopReason,
        pauseReason: _diskPauseReason,
        cancelCause: _diskCancelCause,
        ...diskRuntime
      } = workingFile._runtime ?? {};
      void _diskFinalStep;
      void _diskActiveParallelGroup;
      void _diskPendingRewind;
      void _diskTokenTotals;
      void _diskStartTime;
      void _diskPausedTime;
      void _diskTotalPausedDuration;
      void _diskExecutionEndTime;
      void _diskStopReason;
      void _diskPauseReason;
      void _diskCancelCause;
      workingFile._runtime = {
        ...diskRuntime,
        currentIndex: this.queueAccess.getCurrentIndex(),
        executionState: this.queueAccess.getStatus(),
        ...(tokenTotals ? { tokenTotals } : {}),
        ...this.getPersistedExecutionTiming(),
        ...(finalStepRuntime ? { finalStep: finalStepRuntime } : {}),
        ...(activeParallelGroup ? { activeParallelGroup } : {}),
        ...(this.queueAccess.getPendingRewind?.()
          ? { pendingRewind: this.queueAccess.getPendingRewind() }
          : {}),
      };

      // Write atomically while holding lock
      await this.writeWorkingFileAtomic(workingFilePath, workingFile, {
        skipLock: true,
        operation: "updateWorkingFileDirect",
        attemptedFields: [
          "steps",
          "finalStep._runtime",
          "definitionRevision",
          "_runtime",
        ],
      });
    };

    if (alreadyLocked) {
      await update();
    } else {
      await withRunWriteLock(workingFilePath, update);
    }
  }

  private getPersistedExecutionTiming(): Pick<
    WorkingFileRuntime,
    | "startTime"
    | "pausedTime"
    | "totalPausedDuration"
    | "executionEndTime"
    | "stopReason"
    | "pauseReason"
  > {
    const {
      startTime,
      pausedTime,
      totalPausedDuration,
      executionEndTime,
      stopReason,
      pauseReason,
    } = this.queueAccess.getRuntimeState?.() ?? {
      status: this.queueAccess.getStatus(),
      stopped: false,
      totalPausedDuration: 0,
    };
    return {
      ...(startTime !== undefined ? { startTime } : {}),
      ...(pausedTime !== undefined ? { pausedTime } : {}),
      ...(startTime !== undefined || totalPausedDuration > 0
        ? { totalPausedDuration }
        : {}),
      ...(executionEndTime !== undefined ? { executionEndTime } : {}),
      ...(stopReason !== undefined ? { stopReason } : {}),
      ...(pauseReason !== undefined ? { pauseReason } : {}),
    };
  }

  /**
   * Record why a run was cancelled, after the cancel has settled. The ordinary
   * runtime write (`updateWorkingFileDirect`) drops the field, so it ends as
   * soon as the run starts again. A completed run has nothing to explain and
   * is left alone.
   */
  public static async markCancelCauseAtRun(
    workspaceFolderPath: string,
    workflowKey: WorkflowKey,
    runRef: RunRef,
    cancelCause: RunCancelCause
  ): Promise<void> {
    const workingFilePath = WorkflowPaths.runFilePath(
      workspaceFolderPath,
      workflowKey,
      runRef
    );
    await withFileLock(workingFilePath, async () => {
      const workingFile = await readWorkingFileFromDisk(workingFilePath);
      const currentRuntime = workingFile._runtime;
      if (
        !currentRuntime ||
        currentRuntime.executionState === EXECUTION_STATES.COMPLETED
      ) {
        return;
      }
      workingFile._runtime = { ...currentRuntime, cancelCause };
      await writeWorkingFileAtomicTo(workingFilePath, workingFile, {
        skipLock: true,
        operation: "markCancelCauseAtRun",
        attemptedFields: ["_runtime.cancelCause"],
      });
    });
  }

  /** Patch persisted worktree lifecycle metadata for an addressed run. */
  public static async updateWorktreeRuntimeAtRun(
    workspaceFolderPath: string,
    workflowKey: WorkflowKey,
    runRef: RunRef,
    patch: WorkingFileWorktreeRuntimePatch
  ): Promise<void> {
    const workingFilePath = WorkflowPaths.runFilePath(
      workspaceFolderPath,
      workflowKey,
      runRef
    );
    await withFileLock(workingFilePath, async () => {
      const workingFile = await readWorkingFileFromDisk(workingFilePath);
      const currentRuntime = workingFile._runtime ?? {
        currentIndex: 0,
        executionState: EXECUTION_STATES.IDLE,
      };
      const nextRuntime = {
        ...currentRuntime,
        worktree: {
          ...currentRuntime.worktree,
          ...patch,
          updatedAt: patch.updatedAt ?? Date.now(),
        } as NonNullable<typeof currentRuntime.worktree>,
      };
      workingFile._runtime = nextRuntime;
      await writeWorkingFileAtomicTo(workingFilePath, workingFile, {
        skipLock: true,
        operation: "updateWorktreeRuntimeAtRun",
        attemptedFields: ["_runtime.worktree"],
      });
    });
  }

  /**
   * Atomically patch the disk-authoritative worktree runtime block.
   *
   * Worktree lifecycle metadata is intentionally kept out of PromptQueue's
   * state projection. This operation serializes with ordinary runtime and
   * definition writes, preserves every queue-owned runtime field, and never
   * changes definitionRevision.
   */
  public async updateWorktreeRuntime(
    patch: WorkingFileWorktreeRuntimePatch
  ): Promise<void> {
    const workingFilePath = this.queueAccess.getWorkingFilePath();
    if (!workingFilePath) {
      return;
    }

    const operation = this.operationQueue.then(async () => {
      await withRunWriteLock(workingFilePath, async () => {
        const workingFile = await this.readWorkingFile(workingFilePath);
        const currentRuntime = workingFile._runtime ?? {
          currentIndex: this.queueAccess.getCurrentIndex(),
          executionState: this.queueAccess.getStatus(),
        };
        const nextRuntime = {
          ...currentRuntime,
          worktree: {
            ...currentRuntime.worktree,
            ...patch,
            updatedAt: patch.updatedAt ?? Date.now(),
          } as NonNullable<typeof currentRuntime.worktree>,
        };
        workingFile._runtime = nextRuntime;
        await this.writeWorkingFileAtomic(workingFilePath, workingFile, {
          skipLock: true,
          operation: "updateWorktreeRuntime",
          attemptedFields: ["_runtime.worktree"],
        });
      });
    });
    this.operationQueue = operation.then(
      () => undefined,
      () => undefined
    );
    await operation;
  }

  /** Persist a run-scoped notice without manufacturing a worktree runtime block. */
  public async updateWorktreeNotice(notice: string): Promise<void> {
    const workingFilePath = this.queueAccess.getWorkingFilePath();
    if (!workingFilePath) {
      return;
    }

    const operation = this.operationQueue.then(async () => {
      await withRunWriteLock(workingFilePath, async () => {
        const workingFile = await this.readWorkingFile(workingFilePath);
        const currentRuntime = workingFile._runtime ?? {
          currentIndex: this.queueAccess.getCurrentIndex(),
          executionState: this.queueAccess.getStatus(),
        };
        const nextRuntime = {
          ...currentRuntime,
          worktreeNotice: notice,
        };
        workingFile._runtime = nextRuntime;
        await this.writeWorkingFileAtomic(workingFilePath, workingFile, {
          skipLock: true,
          operation: "updateWorktreeNotice",
          attemptedFields: ["_runtime.worktreeNotice"],
        });
      });
    });
    this.operationQueue = operation.then(
      () => undefined,
      () => undefined
    );
    await operation;
  }

  /**
   * Update workflow-level properties in the working file (atomic + serialized).
   */
  public async updateWorkingFileProperties(
    properties: Record<string, unknown>,
    options: {
      onlyIfUndefined?: boolean;
      ensureHarnessAndModel?: boolean;
      allowDeletes?: boolean;
      /** Keys of `properties` whose values were backfilled from settings. */
      settingsDefaultedKeys?: readonly string[];
      /** `vars` names the CLI's `--var` supplied, recorded in `_runtime.cliVarNames`. */
      cliVarNames?: readonly string[];
      /**
       * The settings the root's defaults were computed from, recorded in
       * `_runtime.settingsSnapshot` when the file has none yet.
       */
      settingsSnapshot?: RunSettingsSnapshot;
      /**
       * Computes the properties to write from the working file read under the
       * lock (so a check against it cannot go stale before the write), and may
       * throw to refuse. Replaces `properties` when set.
       */
      resolveProperties?: (workingFile: WorkingFile) => Record<string, unknown>;
      /**
       * Step presets renamed by this write (old name to new name), so pending
       * linked steps follow the rename instead of losing their link.
       */
      stepPresetRenames?: Readonly<Record<string, string>>;
    } = {}
  ): Promise<WorkingFilePropertiesResult | null> {
    const workingFilePath = this.queueAccess.getWorkingFilePath();
    if (!workingFilePath) {
      return null;
    }

    const stateRoot = this.queueAccess.getStateRoot?.();
    const address =
      stateRoot &&
      WorkflowPaths.childRunStatePathForWorkingFile(workingFilePath)
        ? WorkflowPaths.parseRunAddressFromWorkingFile(
            stateRoot,
            workingFilePath
          )
        : undefined;
    let result: WorkingFilePropertiesResult | null = null;
    let committedRoot = false;

    const operation = this.operationQueue.then(async () => {
      if (stateRoot && address?.child) {
        const commit = await WorkingFileManager.updateChildPropertiesAtRun(
          stateRoot,
          address,
          properties,
          this.takeExpectedDefinitionRevision() ??
            this.queueAccess.getDefinitionRevision(),
          options,
          this.lineageRepository
        );
        const {
          workingFile,
          effectiveRootKeys,
          definitionRevision,
          timelineRevision,
        } = commit;
        this.queueAccess.setDefinitionRevision(definitionRevision);
        this.queueAccess.setTimelineRevision?.(timelineRevision);
        for (const key of effectiveRootKeys) {
          this.queueAccess.updateWorkflowProperty(
            key,
            workingFile[key as keyof WorkingFile]
          );
        }
        if (commit.result.stepsChanged)
          this.resyncQueueFromWorkingFile(workingFile);
        result = { workingFile, ...commit.result };
        return;
      }
      const appliedKeys: string[] = [];

      await withRunWriteLock(workingFilePath, async () => {
        const workingFile = await this.readWorkingFile(workingFilePath);
        this.assertExpectedDefinitionRevision(workingFile);
        const effectiveProperties = options.resolveProperties
          ? options.resolveProperties(workingFile)
          : properties;

        // Properties aren't part of the restricted prefix/suffix a pending
        // rewind protects (only step topology is, via PromptQueue's own
        // assertNoPendingRewindWorkflowMutation/assertPendingRewindSuffixIndex
        // guards) — mirrors updatePropertiesAtRun's allowDuringPendingRewind.
        // Discard Continuation still reverts these via its separate base
        // snapshot, taken before this write.

        const previousStepPresets = workingFile.stepPresets;
        appliedKeys.push(
          ...applyWorkflowPropertyWrites(
            workingFile as unknown as Record<string, unknown>,
            effectiveProperties,
            {
              onlyIfUndefined: options.onlyIfUndefined,
              allowDeletes: options.allowDeletes,
              settingsDefaultedKeys: options.settingsDefaultedKeys,
              cliVarNames: options.cliVarNames,
            }
          )
        );
        // A preset edit reaches every linked step that has not started, in
        // the same write.
        const stepsChanged =
          appliedKeys.includes(PROMPT_PROPERTIES.STEP_PRESETS) &&
          reexpandLinkedStepsForPresetChange(
            workingFile,
            previousStepPresets,
            workingFilePath,
            options.stepPresetRenames
          );
        let modified = appliedKeys.length > 0;
        if (
          options.settingsSnapshot &&
          recordSettingsSnapshot(workingFile, options.settingsSnapshot)
        ) {
          modified = true;
        }

        if (options.ensureHarnessAndModel) {
          const backfilled: string[] = [];
          if (!workingFile.harness) {
            workingFile.harness = ConfigurationUtils.getIntegrationMode();
            backfilled.push(PROMPT_PROPERTIES.HARNESS);
          }

          if (!workingFile.model) {
            workingFile.model = ConfigurationUtils.getModelForHarness(
              workingFile.harness
            );
            backfilled.push(PROMPT_PROPERTIES.MODEL);
          }
          if (backfilled.length > 0) {
            modified = true;
            appliedKeys.push(...backfilled);
            recordSettingsDefaultedKeys(
              workingFile as unknown as Record<string, unknown>,
              backfilled,
              backfilled
            );
          }
        }

        if (modified) {
          workingFile.definitionRevision =
            (workingFile.definitionRevision ?? 1) + 1;
          await this.writeWorkingFileAtomic(workingFilePath, workingFile, {
            skipLock: true,
            operation: "updateWorkingFileProperties",
            attemptedFields: [
              ...Object.keys(effectiveProperties),
              "harness",
              "model",
              "definitionRevision",
            ],
          });
          this.queueAccess.setDefinitionRevision(
            workingFile.definitionRevision
          );
        }

        for (const key of appliedKeys) {
          this.queueAccess.updateWorkflowProperty(
            key,
            (workingFile as any)[key]
          );
        }
        // The queue adopts the re-expanded steps (keeping its own runtime)
        // and tells its viewers.
        if (stepsChanged) this.resyncQueueFromWorkingFile(workingFile);

        result = { workingFile, appliedKeys, stepsChanged };
        if (modified) committedRoot = true;
      });
    });
    this.operationQueue = operation.then(
      () => undefined,
      () => undefined
    );
    await operation;
    // A root settings commit reaches the running children below it (their
    // definition resolves from this file). Outside the operation queue: a
    // nudged instance may read through this queue.
    const rootAddress = committedRoot
      ? WorkflowPaths.parseWorkingFileAddressFromPath(workingFilePath)
      : undefined;
    if (stateRoot && rootAddress?.runRef) {
      await notifyRootSettingsCommit(stateRoot, {
        workflowKey: rootAddress.workflowKey,
        runRef: rootAddress.runRef,
      });
    }
    return result;
  }

  /**
   * Run an async function serialized in the operation queue.
   * Used by PromptQueue for compound operations that need both state mutations
   * and file I/O to be atomic (e.g., appendSteps).
   */
  public async runInQueue(fn: () => Promise<void>): Promise<void> {
    const operation = this.operationQueue.then(fn);
    this.operationQueue = operation.then(
      () => undefined,
      (err) => {
        Log.error(
          `[WorkingFileManager] operationQueue: serialized operation failed: ${getErrorMessage(err)}`
        );
      }
    );
    await operation;
  }

  /**
   * Run a serialized queue operation while holding the working-file lock.
   * The callback must use `updateWorkingFileDirect(true, true)` for writes.
   */
  public async runInQueueWithWorkingFileLock<T>(
    fn: () => Promise<T>
  ): Promise<T> {
    const operation = this.operationQueue.then(async () => {
      const workingFilePath = this.queueAccess.getWorkingFilePath();
      if (!workingFilePath) {
        return fn();
      }
      return withRunWriteLock(workingFilePath, fn);
    });
    this.operationQueue = operation.then(
      () => undefined,
      (err) => {
        Log.error(
          `[WorkingFileManager] operationQueue: locked operation failed: ${getErrorMessage(err)}`
        );
      }
    );
    return operation;
  }
}

/**
 * Tell this process's live instances that a root run's settings were
 * committed, so the root and every running child below it adopt them (a
 * child's definition resolves from the root run file).
 */
async function notifyRootSettingsCommit(
  stateRoot: string,
  root: RunAddress
): Promise<void> {
  await ChildDefinitionTransaction.notifyCommit({
    stateRoot,
    address: root,
    root,
  });
}
