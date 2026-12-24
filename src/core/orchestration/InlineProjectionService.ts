import type { WorkingFilePropertiesResult } from "../WorkingFileManager";
import { SUB_WORKFLOW_SOURCE_KINDS } from "../../types/SubWorkflowTypes";
import { isDeepStrictEqual } from "util";
import {
  PRESETS_PATCH_ACTIONS,
  PRESETS_PATCH_KIND_LIST,
  type PresetsPatch,
} from "../../types/PresetsPatch";
import { hasPresetsPatch, mergePresetsPatch } from "../../utils/PresetsPatch";
import { isMultiStepInlineDefinition } from "../../types/CtrlYokeTypes";
import type {
  AuthoredInlineWorkflowDefinition,
  InlinePath,
  InlinePathSegment,
  InlinePendingWrapper,
  PromptFile,
  RunRef,
  SubWorkflowStep,
  WorkflowKey,
  WorkflowStep,
  WorkflowLineageViewAddress,
  WorkflowViewAddress,
  InlineViewAddress,
  WorkingFile,
  WorktreePresets,
} from "../../types/CtrlYokeTypes";
import {
  INLINE_CHILD_RUN_NOTICE_MESSAGES,
  INLINE_FILE_CHILD_NOT_RUN_MESSAGE,
  INLINE_FILE_TRUSTED_ROOTS_READ_ONLY_MESSAGE,
  INLINE_FRAME_MODES,
  INLINE_PROJECTION_COMMIT_FAILURE_REASONS,
  INLINE_PROJECTION_NOTICES,
  INLINE_PROJECTION_READ_ONLY_MESSAGES,
  INLINE_PROJECTION_READ_ONLY_REASONS,
  INLINE_RUN_VIEW_CONTAINING_PRESETS_MESSAGE,
  INLINE_RUN_VIEW_PROPERTIES_READ_ONLY_MESSAGE,
  MESSAGE_TYPES,
  NODE_ERROR_CODES,
  PROMPT_PROPERTIES,
  PROMPT_TERMINAL_STATUS,
  STEP_KEY_FORMAT,
  STEP_TYPES,
  WORKFLOW_VIEW_ADDRESS_KIND,
  type InlineChildRunNotice,
  type InlineFrameMode,
  type InlineProjectionCommitFailureReason,
} from "../../types/DashboardConstants";
import type {
  InlineProjectionAncestorDefinition,
  InlineProjectionCommitFailedMessage,
  InlineProjectionFramesCommittedMessage,
  InlineProjectionInheritedLayer,
  InlineProjectionReadOnlyState,
  InlineProjectionSettingsDefaults,
  InlineProjectionViewFrame,
  InlineProjectionViewMessage,
  WorkflowDefinitionMutation,
} from "../../types/WebviewMessageTypes";
import { getErrorMessage, hasErrnoCode } from "../../utils/ErrorUtils";
import { Log } from "../../utils/Log";
import {
  describeViewAddress,
  sameViewAddress,
} from "../../utils/WorkflowViewAddress";
import {
  authoredWorkingRoot,
  computeContainingWorktreePresets,
  inlineParentRoot,
  computeInlineInheritedLayer,
  INLINE_SETTINGS_DEFAULT_KEYS,
} from "../InlineInheritedLayer";
import {
  changesFileTrustedRoots,
  projectInlineDefinition,
  projectedDefinitionAt,
  resolveInlinePath,
  resolveInlineWrapper,
  wrapperAtPath,
  replaceEditedInlineWrapper,
  wrapperBodyOf,
  toAuthoredInlineDefinition,
  toIdentifiedInlineDefinition,
} from "../InlineProjection";
import {
  levelTopology,
  pendingWrapperLabel,
  segmentKeptPlace,
  stepAtSegment,
  summarizeAuthoredInline,
  wrapperLabel,
  wrapperReadOnlyState,
} from "./InlineProjectionResolution";
import { PromptQueue } from "../PromptQueue";
import { ConfigurationUtils } from "../../utils/ConfigurationUtils";
import { buildQueueSizeLimitStopReason } from "../../utils/GuardrailStopMessages";
import { exceedsLimit } from "../../utils/LimitUtils";
import {
  getEffectiveMaxStepsSource,
  resolveEffectiveMaxSteps,
  resolveWorkflowMaxSteps,
} from "../../utils/QueueLimitUtils";
import {
  layerInlineRoot,
  resolveInlineChildWorktree,
} from "../../utils/InlineSubWorkflowMaterializer";
import { WorktreePresetUnresolvedError } from "../../types/WorktreePresetResolver";
import {
  applyLevelSettingsDefaults,
  hostVarsOf,
  type ResolvedChildLevel,
} from "../ChildDefinitionResolver";
import { settingsSourceForTree } from "./SettingsDefaultsSources";
import { RevisionConflictError } from "./RevisionPrecondition";
import { positionalStepIds } from "../StepIdentity";
import { sanitizeClipboardWorkflowStep } from "../WorkflowStepSanitizer";
import type {
  ChildRunAddress,
  InlineParentDefinition,
  RunAddress,
} from "../../types/SubWorkflowTypes";
import type { ChildRunLevelSelection } from "../../utils/ChildRunSelector";
import { childRunLevelsKey } from "../../utils/ChildRunSelector";
import { isSameRunAddress, parentAddressOf } from "../../utils/WorkflowPaths";
import { findInlinePathStep } from "../InlineProjection";
import type {
  InlineChildRunResolution,
  ResolvedLevel,
} from "./InlineChildRunResolver";
import {
  resolvedWorkflowSourceCheck,
  snapshotCheckoutsOf,
  snapshotReferenceBase,
  type ResolvedWorkflowSourceCheck,
} from "./ResolvedWorkflowSourceCheck";
import {
  frameMode,
  inlineFrameAddress,
  type FrameFileSource,
  type InlineProjectionFrame,
  type InlineProjectionRegistry,
  type InlineProjectionSession,
} from "./InlineProjectionRegistry";

/** An inline-projection edit the parent refused; the projection was reloaded. */
export class InlineProjectionCommitError extends Error {
  constructor(
    readonly reason: InlineProjectionCommitFailureReason,
    message: string
  ) {
    super(message);
    this.name = "InlineProjectionCommitError";
  }
}

/** What one authoritative commit writes into the parent (design §2 step 3). */
export interface InlineWrapperCommit {
  clientId: string;
  base: WorkflowLineageViewAddress;
  inlinePath: InlinePath;
  authored: AuthoredInlineWorkflowDefinition;
  /**
   * `authored` with the stable id each step held in the session, so the write
   * can carry a recorded file snapshot to the step it belongs to. Built here
   * from the session's queue; never from a client.
   */
  identified?: AuthoredInlineWorkflowDefinition;
  /** Presets the edited inline root refers to in its containing workflow. */
  containingPresets?: PresetsPatch;
  expectedDefinitionRevision: number;
  expectedDescriptorRevision: number;
}

/** A first edit's one write at the top level: the wrapper of the outermost uncommitted frame. */
export interface InlineNewWrapperCommit {
  clientId: string;
  /** Null under a new, unaddressed workflow. */
  base: WorkflowLineageViewAddress | null;
  wrapper: SubWorkflowStep;
  placement: InlinePendingWrapper["placement"];
  /** Presets the new inline root refers to in its containing workflow. */
  containingPresets?: PresetsPatch;
  expectedDefinitionRevision: number;
  expectedDescriptorRevision: number;
}

export interface InlineNewWrapperResult {
  base: WorkflowLineageViewAddress;
  definitionRevision: number;
  /** The wrapper's `stepId` (or `finalStep`) in the written definition. */
  segment: InlinePathSegment;
}

/** A joined child's definition as a session stages it: its steps (ids kept), groups and final step. */
export type ChildDefinitionBody = Pick<
  WorkingFile,
  "steps" | "parallelGroups" | "finalStep"
> & {
  /** Presets the edit added to the child's own catalogs, merged on commit. */
  presets?: PresetsPatch;
};

/**
 * What an edit in a joined child's run-mode frame (or a definition frame below
 * one) commits (design §6.5): the child's whole staged definition, written
 * into its root run through the child's definition transaction.
 */
export interface InlineChildDefinitionCommit {
  clientId: string;
  address: ChildRunAddress;
  body: ChildDefinitionBody;
  /** The root run's revision the edit was staged against. */
  expectedRootRevision: number;
}

export interface InlineProjectionServicePort {
  workspaceRoot?(): string | undefined;
  getViewAddress(clientId: string): WorkflowViewAddress | null;
  /** The base's current definition and revision, read from disk. */
  readBaseDefinition(
    base: WorkflowLineageViewAddress
  ): Promise<{ definition: PromptFile; definitionRevision: number }>;
  /**
   * Write one wrapper replacement at the base, re-resolving the level-1
   * wrapper and checking it is mutable under the write. Resolves to the
   * base's new definition revision.
   */
  commitWrapper(commit: InlineWrapperCommit): Promise<number>;
  /**
   * Commit a joined child's staged definition through its definition
   * transaction (design §6.1), in place of {@link commitWrapper}, which
   * refuses a started wrapper. Resolves to the root run's new revision.
   */
  commitChildDefinition(commit: InlineChildDefinitionCommit): Promise<number>;
  /**
   * A child run's join (design §5.1), when the child is joined and trusted,
   * so its run-mode frame is editable; undefined for an orphaned or untrusted
   * child, which stays read-only.
   */
  readJoinedChild(address: ChildRunAddress): Promise<WorkingFile | undefined>;
  /**
   * Write a new wrapper step into the top-level definition at `base`, as one
   * parent mutation (the draft/run split `commitWrapper` uses). With no base
   * (a new workflow with no working file) the working file is created first,
   * and the result names the new DRAFT. The wrapper's real key is read back
   * from what was written.
   */
  commitNewWrapper(
    commit: InlineNewWrapperCommit
  ): Promise<InlineNewWrapperResult>;
  /** Deliver a message to one client's own sink. */
  sendToClient(clientId: string, message: unknown): void;
  /** The base's current definition and descriptor revisions, for a published view. */
  readBaseRevisions(base: WorkflowLineageViewAddress): Promise<{
    definitionRevision: number;
    descriptorRevision: number;
    /** The root crumb's text: `<workflow name> — Run <runId>` for a run base. */
    baseLabel?: string;
  }>;
  /** Read a root or joined child view; unreadable child state is an error. */
  readRunFile(address: RunAddress): Promise<PromptFile>;
  /** How each level of an INLINE address resolves against the child runs on disk. */
  resolveChildRuns(
    address: InlineViewAddress
  ): Promise<InlineChildRunResolution>;
  /**
   * Show a run-mode frame's child run to the client: bind it to the shown run
   * and send `RUN_VIEW_LOADED` under the INLINE `address`.
   */
  publishRunModeView(
    clientId: string,
    address: InlineViewAddress,
    runAddress: ChildRunAddress,
    reply?: (message: unknown) => void
  ): Promise<void>;
  /**
   * The client left run mode: bind it to the parent's lineage again and, when
   * it returned to the base itself (no frames left), resend the base's view.
   */
  leaveRunMode(
    clientId: string,
    base: WorkflowLineageViewAddress,
    options: { reloadBase: boolean },
    reply?: (message: unknown) => void
  ): Promise<void>;
  /**
   * The client is switching to another workflow: stop watching its shown child
   * run and forget what it was shown (its history pin included), without
   * rebinding or replaying anything for the base it is leaving.
   */
  forgetRunMode(clientId: string): void;
}

/** Which bases a re-resolution covers: a lineage, optionally narrowed to its draft or one run. */
export interface InlineBaseMatch {
  workflowKey: WorkflowKey;
  /** Undefined matches every base of the lineage; null only its draft. */
  runRef?: RunRef | null;
}

function baseMatches(
  base: WorkflowLineageViewAddress,
  match: InlineBaseMatch
): boolean {
  if (base.workflowKey !== match.workflowKey) return false;
  if (match.runRef === undefined) return true;
  return match.runRef === null
    ? base.kind === WORKFLOW_VIEW_ADDRESS_KIND.DRAFT
    : base.kind === WORKFLOW_VIEW_ADDRESS_KIND.RUN &&
        base.runRef === match.runRef;
}

/** Options for publishing a client's view. */
interface PublishOptions {
  notice?: string;
  /** The reply channel of the request that caused this publish (`ctx.emit`). */
  reply?: (message: unknown) => void;
  /** Publish even when nothing the view shows changed. */
  force?: boolean;
  /** The base a now-empty stack hung from. */
  closedBase?: WorkflowLineageViewAddress | null;
  /** Attach every ancestor level's definition: set by the publish that follows a commit. */
  withAncestors?: boolean;
}

/** One level's flat definition, as the client's undo stash holds it. */
function ancestorLevel(
  level: number,
  definition: PromptFile
): InlineProjectionAncestorDefinition {
  return structuredClone({
    level,
    steps: definition.steps,
    ...(definition.parallelGroups
      ? { parallelGroups: definition.parallelGroups }
      : {}),
    ...(definition.finalStep ? { finalStep: definition.finalStep } : {}),
  });
}

const STALE_TARGET_MESSAGE =
  "Inline workflow edit no longer targets this client's open inline workflow";

/** A level-1 wrapper that is gone or no longer inline. */
export function inlineWrapperLost(
  segment: InlinePathSegment
): InlineProjectionCommitError {
  return new InlineProjectionCommitError(
    INLINE_PROJECTION_COMMIT_FAILURE_REASONS.WRAPPER_LOST,
    `Step ${segment} is no longer an inline workflow step in its parent`
  );
}

export function classifyCommitFailure(
  error: unknown
): InlineProjectionCommitError {
  if (error instanceof InlineProjectionCommitError) return error;
  const message = getErrorMessage(error);
  return new InlineProjectionCommitError(
    error instanceof RevisionConflictError
      ? INLINE_PROJECTION_COMMIT_FAILURE_REASONS.REVISION_CONFLICT
      : INLINE_PROJECTION_COMMIT_FAILURE_REASONS.WRITE_FAILED,
    message
  );
}

function createSessionQueue(projection: PromptFile): PromptQueue {
  const queue = new PromptQueue();
  queue.loadPrompts(structuredClone(projection));
  return queue;
}

/** A queue over a joined child's join, its runtime restored so `PromptQueue`'s guards apply. */
function joinedSessionQueue(joined: WorkingFile): PromptQueue {
  const queue = new PromptQueue();
  queue.loadJoinedRun(structuredClone(joined));
  return queue;
}

/**
 * A run-mode frame's session over a joined child (design §6.5): the queue is
 * the join, and `authored` (the wrapper body in the root run) keeps the
 * summary, the inherited layer and re-resolution working as for a definition.
 */
function joinedSession(
  joined: WorkingFile,
  authored: AuthoredInlineWorkflowDefinition
): JoinedSession {
  const authoredBase = structuredClone(authored);
  return {
    queue: joinedSessionQueue(joined),
    authoredBase,
    baseRevision: joined.definitionRevision ?? 1,
    topology: levelTopology(projectInlineDefinition(authoredBase)),
    joined: structuredClone(joined),
  };
}

/** Put back the queue a session held before an edit was staged on it. */
function restoreSessionQueue(
  session: InlineProjectionSession,
  staged: PromptFile
): void {
  session.queue = session.joined
    ? joinedSessionQueue(session.joined)
    : createSessionQueue(staged);
}

/** A session over a joined child's join. */
type JoinedSession = InlineProjectionSession & { joined: WorkingFile };

/** A run-mode frame over a joined child, whose definition its session edits. */
type JoinedRunFrame = InlineProjectionFrame & {
  runAddress: ChildRunAddress;
  session: JoinedSession;
};

export function isJoinedRunFrame(
  frame: InlineProjectionFrame
): frame is JoinedRunFrame {
  return (
    frameMode(frame) === INLINE_FRAME_MODES.RUN &&
    frame.runAddress !== undefined &&
    frame.session.joined !== undefined
  );
}

/** The child definition a joined session's queue holds. */
function childDefinitionOf(queue: PromptQueue): ChildDefinitionBody {
  const projection = currentProjection(queue);
  return {
    steps: projection.steps ?? [],
    parallelGroups: projection.parallelGroups ?? [],
    ...(projection.finalStep ? { finalStep: projection.finalStep } : {}),
  };
}

/** A step's definition and id, without its runtime: what an edit can change. */
function stepDefinitionKey(step: WorkflowStep | undefined): unknown {
  if (!step) return undefined;
  const { _runtime: runtime, ...definition } = step;
  return { definition, id: runtime?.stepId };
}

/** What a joined child's edit commits: its steps, groups and final step, runtime aside. */
function childDefinitionKey(projection: PromptFile): unknown {
  return {
    steps: (projection.steps ?? []).map(stepDefinitionKey),
    parallelGroups: projection.parallelGroups ?? [],
    finalStep: stepDefinitionKey(projection.finalStep ?? undefined),
  };
}

/**
 * A joined child's definition with one of its pending wrapper steps holding
 * `authored` at `frame`'s path below it (design §6.3, last paragraph): an edit
 * in a definition frame under a started ancestor is, to the transaction, an
 * edit of that pending step of the ancestor's child.
 */
function childDefinitionWithWrapper(
  child: JoinedRunFrame,
  frame: InlineProjectionFrame,
  authored: AuthoredInlineWorkflowDefinition,
  identified: AuthoredInlineWorkflowDefinition,
  containingPresets?: PresetsPatch
): ChildDefinitionBody {
  const body = childDefinitionOf(child.session.queue);
  const depth = child.inlinePath.length;
  const segment = frame.inlinePath[depth];
  const wrapper = resolveInlineWrapper(body as PromptFile, segment);
  if (!wrapper) throw inlineWrapperLost(segment);
  const deeper = frame.inlinePath.slice(depth + 1);
  assertFileTrustedRootsUnchanged(wrapperAtPath(wrapper, deeper), authored);
  const replacement = replaceEditedInlineWrapper(
    wrapper,
    deeper,
    authored,
    identified,
    deeper.length > 0 ? containingPresets : undefined
  );
  const presets =
    deeper.length === 0 && hasPresetsPatch(containingPresets)
      ? { presets: containingPresets }
      : {};
  if (segment === STEP_KEY_FORMAT.FINAL_STEP) {
    return { ...body, ...presets, finalStep: replacement };
  }
  return {
    ...body,
    ...presets,
    steps: (body.steps ?? []).map((step) =>
      step === wrapper ? replacement : step
    ),
  };
}

/**
 * A file level's `trustedExternalRoots` are the file's own (phase 5 §5): a
 * commit that changes them is refused here, not only hidden in the panel.
 */
export function assertFileTrustedRootsUnchanged(
  target: SubWorkflowStep | undefined,
  authored: AuthoredInlineWorkflowDefinition
): void {
  const body = wrapperBodyOf(target);
  if (
    body?.kind === SUB_WORKFLOW_SOURCE_KINDS.FILE &&
    changesFileTrustedRoots(body.body, authored)
  ) {
    throw new InlineProjectionCommitError(
      INLINE_PROJECTION_COMMIT_FAILURE_REASONS.WRITE_FAILED,
      INLINE_FILE_TRUSTED_ROOTS_READ_ONLY_MESSAGE
    );
  }
}

/**
 * Workflow-level keys guarded on the joined step-edit path. Settings writes
 * go through the authored property transaction. Preset additions made by
 * a step edit are checked separately by {@link presetAdditions}.
 */
function childRootKeys(projection: PromptFile): Partial<WorkingFile> {
  const {
    steps,
    parallelGroups,
    finalStep,
    _runtime: runtime,
    definitionRevision,
    ...root
  } = projection as WorkingFile;
  void [steps, parallelGroups, finalStep, runtime, definitionRevision];
  for (const kind of PRESETS_PATCH_KIND_LIST) delete root[kind];
  return root;
}

/**
 * The presets an edit added to a joined projection's catalogs (a step save's
 * presets patch): the entries `after` holds that `before` does not. Undefined
 * when it added none. `null` when the edit changed or removed an existing
 * entry, which a run view may not do.
 */
function presetAdditions(
  before: PromptFile,
  after: PromptFile
): PresetsPatch | undefined | null {
  let additions: Record<string, Record<string, unknown>> | undefined;
  for (const kind of PRESETS_PATCH_KIND_LIST) {
    const was = (before[kind] ?? {}) as Record<string, unknown>;
    const now = (after[kind] ?? {}) as Record<string, unknown>;
    for (const name of Object.keys(was)) {
      if (!isDeepStrictEqual(was[name], now[name])) return null;
    }
    for (const name of Object.keys(now)) {
      if (!Object.prototype.hasOwnProperty.call(was, name)) {
        ((additions ??= {})[kind] ??= {})[name] = now[name];
      }
    }
  }
  return additions as PresetsPatch | undefined;
}

/**
 * A session after its definition was written: re-projected from what was
 * committed, preserving its stable identities and current topology.
 */
function adoptCommitted(
  session: InlineProjectionSession,
  authored: AuthoredInlineWorkflowDefinition,
  definitionRevision: number,
  identified: AuthoredInlineWorkflowDefinition = authored
): void {
  const projection = projectInlineDefinition(identified);
  session.queue = createSessionQueue(projection);
  session.authoredBase = structuredClone(authored);
  session.baseRevision = definitionRevision;
  session.topology = levelTopology(projection);
}

/**
 * The file a body was read from, when the body is a file wrapper's recorded
 * snapshot: what a frame keeps to say whether the file has changed since.
 * `root` is the run file the wrapper was read from, whose worktree names the
 * checkouts the path may have to be mapped between.
 */
function fileSourceOf(
  body: NonNullable<ReturnType<typeof wrapperBodyOf>>,
  root: PromptFile
): FrameFileSource | undefined {
  if (body.kind !== SUB_WORKFLOW_SOURCE_KINDS.FILE) return undefined;
  return {
    sourcePath: body.snapshot.sourcePath,
    sourceHash: body.snapshot.sourceHash,
    loadedAt: body.snapshot.loadedAt,
    checkouts: snapshotCheckoutsOf(root),
  };
}

/** A session freshly projected from the authored definition the parent holds. */
function freshSession(
  authored: AuthoredInlineWorkflowDefinition,
  definitionRevision: number
): InlineProjectionSession {
  const authoredBase = structuredClone(authored);
  const projection = projectInlineDefinition(authoredBase);
  return {
    queue: createSessionQueue(projection),
    authoredBase,
    baseRevision: definitionRevision,
    topology: levelTopology(projection),
  };
}

/** The view of a client that has left its projection: back on `base`. */
function emptyView(
  base: WorkflowLineageViewAddress | null
): InlineProjectionViewMessage {
  return {
    type: MESSAGE_TYPES.INLINE_PROJECTION_VIEW,
    frames: [],
    base,
    address: base,
  };
}

/** The queue's definition as one flat projection, ready to serialize. */
function currentProjection(queue: PromptQueue): PromptFile {
  const state = queue.getState();
  return structuredClone({
    ...queue.getWorkflowFile(),
    steps: state.steps,
    parallelGroups: state.parallelGroups,
  });
}

function lineageKey(base: WorkflowLineageViewAddress | null, clientId: string) {
  // A chain under an unaddressed workflow has no base to serialize on.
  return base ? describeViewAddress(base) : `unaddressed:${clientId}`;
}

/** How one frame's address resolved against the child runs on disk. */
interface FrameResolution {
  mode: InlineFrameMode;
  levels?: ResolvedLevel[];
  runAddress?: ChildRunAddress;
  notice?: InlineChildRunNotice;
}

/**
 * The per-level selection a frame opened from `from` carries: `from`'s own
 * levels plus `selection` for the new one. Only a RUN base has run levels, and
 * an all-default selection is the same as none.
 */
function levelSelectionsFor(
  from: WorkflowViewAddress,
  base: WorkflowLineageViewAddress,
  selection?: ChildRunLevelSelection
): ChildRunLevelSelection[] | undefined {
  if (base.kind !== WORKFLOW_VIEW_ADDRESS_KIND.RUN) return undefined;
  const prior =
    from.kind === WORKFLOW_VIEW_ADDRESS_KIND.INLINE
      ? (from.levels ?? from.inlinePath.map((): ChildRunLevelSelection => ({})))
      : [];
  const levels = [...prior, selection ?? {}];
  return childRunLevelsKey(levels) ? levels : undefined;
}

/** The frame fields a resolution fills. */
function frameResolutionFields(
  resolved: FrameResolution
): Pick<InlineProjectionFrame, "mode" | "levels" | "runAddress"> {
  return {
    mode: resolved.mode,
    ...(resolved.levels ? { levels: resolved.levels } : {}),
    ...(resolved.runAddress ? { runAddress: resolved.runAddress } : {}),
  };
}

/** The published `selection`/`attempts`/`passes` of a frame's own level. */
function frameLevelFields(
  frame: InlineProjectionFrame
): Pick<InlineProjectionViewFrame, "selection" | "attempts" | "passes"> {
  const level = frame.levels?.[frame.inlinePath.length - 1];
  if (!level) return {};
  const selection = {
    ...(level.pass === undefined ? {} : { pass: level.pass }),
    ...(level.selected === undefined ? {} : { attempt: level.selected }),
  };
  return {
    ...(Object.keys(selection).length ? { selection } : {}),
    ...(level.attempts.length ? { attempts: level.attempts } : {}),
    ...(level.passes?.length ? { passes: level.passes } : {}),
  };
}

/** A read-only session over an orphaned joined child's launch snapshot. */
function snapshotSession(
  file: PromptFile,
  definitionRevision: number
): InlineProjectionSession {
  const projection: PromptFile = structuredClone({
    steps: file.steps ?? [],
    ...(file.parallelGroups ? { parallelGroups: file.parallelGroups } : {}),
    ...(file.finalStep ? { finalStep: file.finalStep } : {}),
  });
  return {
    queue: createSessionQueue(projection),
    authoredBase: { steps: projection.steps ?? [] },
    baseRevision: definitionRevision,
    topology: levelTopology(projection),
  };
}

/** The wrapper a pending frame is written as: the step editor's fields around its definition. */
function buildPendingWrapper(
  pending: InlinePendingWrapper,
  workflow: AuthoredInlineWorkflowDefinition
): SubWorkflowStep {
  return sanitizeClipboardWorkflowStep({
    ...pending.wrapperFields,
    type: STEP_TYPES.WORKFLOW,
    workflow,
  }) as SubWorkflowStep;
}

/**
 * A definition that holds only `wrapper`, for an uncommitted level (which is
 * always still empty), with the wrapper's positional key in it.
 */
function wrapIntoEmptyDefinition(
  wrapper: SubWorkflowStep,
  placement: InlinePendingWrapper["placement"]
): {
  definition: AuthoredInlineWorkflowDefinition;
  segment: InlinePathSegment;
} {
  if ("replaceSegment" in placement)
    throw new Error("Cannot replace a step in an empty inline workflow");
  if ("finalStep" in placement) {
    return {
      definition: {
        steps: [],
        finalStep: wrapper,
      } as AuthoredInlineWorkflowDefinition,
      segment: STEP_KEY_FORMAT.FINAL_STEP,
    };
  }
  return {
    definition: { steps: [wrapper] } as AuthoredInlineWorkflowDefinition,
    segment: positionalStepIds(1)[0],
  };
}

const STEP_STARTED_READ_ONLY: InlineProjectionReadOnlyState = {
  reason: INLINE_PROJECTION_READ_ONLY_REASONS.STEP_STARTED,
  message:
    INLINE_PROJECTION_READ_ONLY_MESSAGES[
      INLINE_PROJECTION_READ_ONLY_REASONS.STEP_STARTED
    ],
};

/**
 * Whether the parent has moved past the attempt a run-mode frame shows (design
 * §8.3): its wrapper step completed successfully or was skipped, or the parent records a
 * later attempt (or, for a `finalStep` child, a later pass) than the one
 * shown. Not when the child failed and the parent stopped on that step, since
 * continuing the parent re-enters the child (§7.1), and never while the step
 * still waits on the child.
 */
function frameParentContinued(
  stack: readonly InlineProjectionFrame[],
  index: number,
  baseDefinition: PromptFile
): true | undefined {
  const frame = stack[index];
  if (frameMode(frame) !== INLINE_FRAME_MODES.RUN) return undefined;
  const segment = frame.inlinePath[frame.inlinePath.length - 1];
  const level = frame.levels?.[frame.inlinePath.length - 1];
  if (
    level?.recordedAttempt !== undefined &&
    level.selected !== undefined &&
    level.recordedAttempt !== level.selected
  ) {
    return true;
  }
  if (
    level?.pass !== undefined &&
    level.passes?.some((pass) => pass > level.pass!)
  ) {
    return true;
  }
  const parentDefinition =
    index === 0
      ? baseDefinition
      : currentProjection(stack[index - 1].session.queue);
  const wrapper = stepAtSegment(parentDefinition, segment);
  return wrapper?._runtime?.completedAt !== undefined &&
    (wrapper._runtime.terminalStatus === PROMPT_TERMINAL_STATUS.COMPLETED ||
      wrapper._runtime.terminalStatus === PROMPT_TERMINAL_STATUS.SKIPPED)
    ? true
    : undefined;
}

/**
 * Whether the frame at `index` is frozen, given the state of the frame above
 * it (`above`):
 * - A run-mode frame over a joined child is editable (design §8.3): its steps
 *   change through the child's definition transaction, whose guards keep
 *   what ran. Any other run-mode frame (a file child, or below one) is not.
 * - A level-1 definition frame follows its wrapper in the base
 *   (`wrapperReadOnlyState`), as in phase 3.
 * - A definition frame below a joined child's frame is editable while its
 *   own wrapper step has not started in that child (§6.3, last paragraph).
 * - Any other definition frame takes the state of the frame above it.
 */
function frameReadOnlyState(
  stack: readonly InlineProjectionFrame[],
  index: number,
  baseDefinition: PromptFile,
  above: InlineProjectionReadOnlyState | undefined
): InlineProjectionReadOnlyState | undefined {
  const frame = stack[index];
  if (frameMode(frame) === INLINE_FRAME_MODES.RUN) {
    return isJoinedRunFrame(frame) ? undefined : STEP_STARTED_READ_ONLY;
  }
  const segment = frame.inlinePath[frame.inlinePath.length - 1];
  if (index === 0) {
    return wrapperReadOnlyState(stepAtSegment(baseDefinition, segment));
  }
  const parent = stack[index - 1];
  if (frameMode(parent) !== INLINE_FRAME_MODES.RUN) return above;
  if (!isJoinedRunFrame(parent)) return STEP_STARTED_READ_ONLY;
  return wrapperReadOnlyState(
    stepAtSegment(currentProjection(parent.session.queue), segment)
  );
}

function isValidPending(pending: unknown): pending is InlinePendingWrapper {
  if (typeof pending !== "object" || pending === null) return false;
  const { wrapperFields, placement } = pending as Partial<InlinePendingWrapper>;
  if (typeof wrapperFields !== "object" || wrapperFields === null) return false;
  if (typeof placement !== "object" || placement === null) return false;
  return (
    ("finalStep" in placement && placement.finalStep === true) ||
    ("afterIndex" in placement && Number.isInteger(placement.afterIndex)) ||
    ("replaceSegment" in placement &&
      typeof placement.replaceSegment === "string" &&
      placement.replaceSegment.length > 0 &&
      !placement.replaceSegment.includes(STEP_KEY_FORMAT.INLINE_PATH_SEPARATOR))
  );
}

/**
 * Owns the sessions behind each client's projection frames and the one
 * authoritative commit (design §2). Every edit is staged on the session's
 * in-memory queue, serialized back to the authored shape, and committed as a
 * single wrapper replacement at the base; nothing is acknowledged until that
 * parent write succeeds.
 *
 * A frame opened from a step-editor draft is uncommitted: its wrapper exists
 * nowhere until the first edit inside it, which writes the whole uncommitted
 * chain as one parent mutation (lazy creation).
 */
export class InlineProjectionService {
  /**
   * Lineages deleted to Recently deleted while stacks were open on them. Their
   * stacks stay open, as their parent's view stays under the deleted banner,
   * so a re-resolution that cannot read the trashed base keeps them instead
   * of closing them. Forgotten once the base reads again (restored).
   */
  private readonly removedLineages = new Set<WorkflowKey>();
  /** Commits chained per base address; handlers may be fire-and-forget. */
  private readonly commitChains = new Map<string, Promise<void>>();
  /** `<base>|<clientId>` of re-resolutions queued but not started. */
  private readonly queuedReresolutions = new Set<string>();
  private pendingSequence = 0;
  /**
   * Clients whose run-mode frame the host last showed, keyed to what was shown,
   * so a re-resolution that left the shown run alone sends nothing and a client
   * that left run mode is told to re-bind to its parent.
   */
  private readonly shownRuns = new Map<string, string>();

  constructor(
    private readonly registry: InlineProjectionRegistry,
    private readonly port: InlineProjectionServicePort,
    private readonly sourceCheck: Pick<
      ResolvedWorkflowSourceCheck,
      "check"
    > = resolvedWorkflowSourceCheck
  ) {}

  hasFrames(clientId: string): boolean {
    return this.registry.hasFrames(clientId);
  }

  /**
   * The client's innermost frame and its projected definition, as the editor
   * sees it (flat steps, only keys the author wrote). A live clone: the
   * session's queue is never handed out.
   */
  projectedDefinition(
    clientId: string
  ): { frame: InlineProjectionFrame; definition: PromptFile } | undefined {
    const frame = this.registry.top(clientId);
    return frame
      ? { frame, definition: currentProjection(frame.session.queue) }
      : undefined;
  }

  joinedAuthoredDefinition(clientId: string): PromptFile | undefined {
    const frame = this.registry.top(clientId);
    if (frame && isJoinedRunFrame(frame)) {
      return projectInlineDefinition(frame.session.authoredBase);
    }
    return undefined;
  }

  /**
   * The file the client's innermost file level was read from, which is where
   * every definition below that level resolves its relative references and
   * trust from (design phase 5 §3.6, §7.2); undefined when no level is a file.
   * A path whose checkout is gone is mapped to the source checkout.
   */
  async fileReferenceBaseOf(
    clientId: string
  ): Promise<InlineParentDefinition | undefined> {
    const source = [...this.registry.frames(clientId)]
      .reverse()
      .find((frame) => frame.fileSource)?.fileSource;
    if (!source) return undefined;
    return snapshotReferenceBase(source.sourcePath, source.checkouts);
  }

  /** The client's whole stack, outermost first (empty: none). */
  frames(clientId: string): readonly InlineProjectionFrame[] {
    return this.registry.frames(clientId);
  }

  /** The client's innermost frame, if any. */
  topFrame(clientId: string): InlineProjectionFrame | undefined {
    return this.registry.top(clientId);
  }

  /** The mode of the client's innermost frame; undefined while it has none. */
  topFrameMode(clientId: string): InlineFrameMode | undefined {
    return this.registry.topMode(clientId);
  }

  /** The child run the client's innermost frame shows, when that frame is in run mode. */
  shownRunAddress(clientId: string): ChildRunAddress | undefined {
    const top = this.registry.top(clientId);
    return top && frameMode(top) === INLINE_FRAME_MODES.RUN
      ? top.runAddress
      : undefined;
  }

  /**
   * The joined child run the client's innermost frame shows, whose steps that
   * frame edits and whose Continue it offers (design §8.3); undefined for a
   * definition frame or an untrusted child.
   */
  shownJoinedRunAddress(clientId: string): ChildRunAddress | undefined {
    const top = this.registry.top(clientId);
    return top && isJoinedRunFrame(top) ? top.runAddress : undefined;
  }

  /**
   * Re-send the run view to every client whose innermost frame shows
   * `runAddress`, so each binds to the run's live instance once it has one
   * (a direct continue started after the view was shown).
   */
  async republishShownRun(runAddress: ChildRunAddress): Promise<void> {
    for (const [clientId, stack] of this.registry.liveStacks()) {
      const top = stack[stack.length - 1];
      if (
        frameMode(top) !== INLINE_FRAME_MODES.RUN ||
        !top.runAddress ||
        !isSameRunAddress(top.runAddress, runAddress)
      ) {
        continue;
      }
      try {
        await this.syncRunMode(clientId, { force: true });
      } catch (error) {
        Log.warn(
          `[InlineProjectionService] could not re-send client=${clientId.slice(0, 12)}'s run view: ${getErrorMessage(error)}`
        );
      }
    }
  }

  private assertCurrentAddress(
    clientId: string,
    from: WorkflowViewAddress | null
  ): void {
    const current = this.port.getViewAddress(clientId);
    const same =
      from === null ? current === null : sameViewAddress(current, from);
    if (!same) {
      throw new Error(
        `Cannot open an inline workflow from ${describeViewAddress(from)}: ` +
          `this client is viewing ${describeViewAddress(current)}`
      );
    }
  }

  /**
   * Open an existing inline workflow step one level below `from`, which must
   * be the client's current address. Writes nothing.
   */
  async open(
    clientId: string,
    from: WorkflowViewAddress,
    segment: InlinePathSegment,
    reply?: (message: unknown) => void,
    selection?: ChildRunLevelSelection
  ): Promise<InlineViewAddress> {
    this.assertCurrentAddress(clientId, from);
    if (this.registry.top(clientId)?.committed === false) {
      throw new Error(
        "An inline workflow that has not been created yet has no steps to open"
      );
    }
    const base =
      from.kind === WORKFLOW_VIEW_ADDRESS_KIND.INLINE ? from.base : from;
    const inlinePath =
      from.kind === WORKFLOW_VIEW_ADDRESS_KIND.INLINE
        ? [...from.inlinePath, segment]
        : [segment];
    const selections = levelSelectionsFor(from, base, selection);
    const resolved = await this.resolveFrameRun(base, inlinePath, selections);
    const definitionLoaded = await this.loadSession(base, inlinePath);
    // A joined child's run-mode frame edits the child itself: its session is
    // the join, not the wrapper's bare definition (design §6.5).
    const joined =
      definitionLoaded && resolved.runAddress
        ? await this.joinedSessionFor(
            resolved.runAddress,
            definitionLoaded.session.authoredBase
          )
        : undefined;
    const loaded = definitionLoaded
      ? { ...definitionLoaded, session: joined ?? definitionLoaded.session }
      : await this.loadSnapshotSession(base, inlinePath, resolved);
    if (!loaded) {
      throw new Error(
        (await this.isFileWorkflowStep(base, inlinePath))
          ? INLINE_FILE_CHILD_NOT_RUN_MESSAGE
          : `Step ${segment} is not an inline workflow step in ${describeViewAddress(from)}`
      );
    }
    const frame: InlineProjectionFrame = {
      base,
      inlinePath,
      committed: true,
      session: loaded.session,
      label: loaded.label,
      ...(selections ? { selection: selections } : {}),
      ...frameResolutionFields(resolved),
      // A file level always projects its recorded snapshot.
      ...(definitionLoaded?.fileSource ? { fileChild: true as const } : {}),
      ...(definitionLoaded?.fileSource
        ? { fileSource: definitionLoaded.fileSource }
        : {}),
    };
    this.registry.push(clientId, frame);
    Log.debug(
      `[InlineProjectionService] client=${clientId.slice(0, 12)} opened ${describeViewAddress(inlineFrameAddress(frame))}`
    );
    // Frozen by its level-1 wrapper; a deeper frame links one run deeper, and
    // a joined child's frame (or a pending wrapper in one) stays editable.
    this.applyReadOnly(clientId, loaded.baseDefinition);
    await this.publishView(clientId, {
      reply,
      force: true,
      ...(resolved.notice
        ? { notice: INLINE_CHILD_RUN_NOTICE_MESSAGES[resolved.notice] }
        : {}),
    });
    return inlineFrameAddress(frame)!;
  }

  /**
   * Reopen a remembered projection after a reload (`READY`): the client is
   * already viewing `address.base`. The whole path must still resolve before
   * any frame opens, so a path that no longer does leaves the client on its
   * base with nothing sent. Frames open outermost first, each publishing its
   * view to `reply`. Resolves to whether the chain was restored. An
   * uncommitted frame is never restorable: it has no address to remember.
   */
  async restoreChain(
    clientId: string,
    address: InlineViewAddress,
    reply?: (message: unknown) => void
  ): Promise<boolean> {
    try {
      const { definition } = await this.port.readBaseDefinition(address.base);
      // A path through a file-backed child (or below one) exists only as run
      // data, so a run base may resolve it by what ran instead.
      if (
        !resolveInlinePath(definition, address.inlinePath) &&
        !(await this.port.resolveChildRuns(address)).runAddress
      ) {
        return false;
      }
    } catch (error) {
      Log.debug(
        `[InlineProjectionService] not restoring ${describeViewAddress(address)}: ${getErrorMessage(error)}`
      );
      return false;
    }
    let from: WorkflowViewAddress = address.base;
    try {
      for (const [index, segment] of address.inlinePath.entries()) {
        from = await this.open(
          clientId,
          from,
          segment,
          reply,
          address.levels?.[index]
        );
      }
      return true;
    } catch (error) {
      Log.warn(
        `[InlineProjectionService] could not restore ${describeViewAddress(address)}: ${getErrorMessage(error)}`
      );
      await this.close(clientId, 0, reply);
      return false;
    }
  }

  /**
   * Open a new, empty inline workflow the step editor is drafting, one level
   * below `from` (the client's current address, null for a new workflow with
   * no address). The frame is uncommitted and its session starts empty:
   * nothing is written until the first edit inside it. Resolves to the new
   * frame's address, or null while the chain hangs from an unaddressed workflow.
   */
  async openPending(
    clientId: string,
    from: WorkflowViewAddress | null,
    pending: InlinePendingWrapper,
    reply?: (message: unknown) => void
  ): Promise<InlineViewAddress | null> {
    this.assertCurrentAddress(clientId, from);
    if (!isValidPending(pending)) {
      throw new Error(
        "A new inline workflow needs its wrapper fields and a placement"
      );
    }
    const parent = this.registry.top(clientId);
    if (!parent && from?.kind === WORKFLOW_VIEW_ADDRESS_KIND.INLINE) {
      throw new Error(
        `This client has no open inline workflow at ${describeViewAddress(from)}`
      );
    }
    // Its first edit could only fail: the stack it would be written into is frozen.
    if (parent?.readOnly) {
      throw new InlineProjectionCommitError(
        INLINE_PROJECTION_COMMIT_FAILURE_REASONS.WRAPPER_STARTED,
        parent.readOnly.message
      );
    }
    const placeholder = `${STEP_KEY_FORMAT.PENDING_PREFIX}${++this.pendingSequence}`;
    const frame: InlineProjectionFrame = {
      base: parent ? parent.base : (from as WorkflowLineageViewAddress | null),
      inlinePath: parent ? [...parent.inlinePath, placeholder] : [placeholder],
      committed: false,
      pending: structuredClone(pending),
      label: pendingWrapperLabel(pending),
      session: {
        queue: createSessionQueue({ steps: [] }),
        authoredBase: { steps: [] } as AuthoredInlineWorkflowDefinition,
        baseRevision: 0,
      },
    };
    this.registry.push(clientId, frame);
    Log.debug(
      `[InlineProjectionService] client=${clientId.slice(0, 12)} opened an uncommitted inline workflow (depth ${this.registry.frames(clientId).length})`
    );
    await this.publishView(clientId, { reply, force: true });
    return inlineFrameAddress(frame);
  }

  /**
   * Pop frames down to `toDepth`. The frame that becomes innermost is reloaded
   * from its parent, since edits made below it changed its definition. An
   * uncommitted frame is simply dropped: it never wrote anything.
   */
  async close(
    clientId: string,
    toDepth: number,
    reply?: (message: unknown) => void
  ): Promise<WorkflowViewAddress | null> {
    const base = this.registry.frames(clientId)[0]?.base ?? null;
    const address = this.registry.popTo(clientId, toDepth);
    if (this.registry.top(clientId) && base) {
      // Re-resolved rather than merely reloaded: the frame now on top may have
      // moved or been removed while deeper frames were open.
      await this.chainCommit(base, clientId, () =>
        this.reresolveClient(clientId, { reply, force: true })
      );
    } else {
      await this.publishView(clientId, {
        reply,
        force: true,
        closedBase: base,
      });
    }
    return address;
  }

  /** Discard a client's frames before its view moves elsewhere. */
  clear(clientId: string): void {
    this.registry.clear(clientId);
    this.shownRuns.delete(clientId);
  }

  /**
   * The client is switching to another workflow: drop its frames and tell it
   * to leave them without returning to the base (`leftForSwitch`). Sent on the
   * client's own channel just before the new workflow's state, so that state
   * applies normally and the base is never reloaded in between.
   */
  leaveForSwitch(clientId: string, send: (message: unknown) => void): void {
    if (!this.registry.top(clientId)) return;
    const base = this.registry.frames(clientId)[0]?.base ?? null;
    this.registry.clear(clientId);
    if (this.shownRuns.delete(clientId)) this.port.forgetRunMode(clientId);
    const left: InlineProjectionViewMessage = {
      ...emptyView(base),
      address: null,
      leftForSwitch: true,
    };
    send(left);
  }

  /** Commit a settings patch to the same child and through the same chain as a step edit. */
  async applyJoinedProperties(
    clientId: string,
    mutation: WorkflowDefinitionMutation,
    write: (frame: JoinedRunFrame) => Promise<WorkingFilePropertiesResult>
  ): Promise<WorkingFilePropertiesResult> {
    const frame = this.requireTargetFrame(clientId, mutation.address);
    return this.chainCommit(frame.base, clientId, async () => {
      if (this.registry.top(clientId) !== frame || !isJoinedRunFrame(frame)) {
        throw new Error(STALE_TARGET_MESSAGE);
      }
      const result = await this.commitWithRecovery(clientId, frame, () =>
        write(frame)
      );
      await this.reloadJoinedSession(frame);
      await this.publishView(clientId, {
        force: result.stepsChanged,
        withAncestors: true,
      });
      if (frame.base) this.refreshLinkedViewers(frame.base, clientId);
      return result;
    });
  }

  /**
   * Stage `edit` on the client's innermost projection and commit it to the
   * parent as one wrapper replacement (design §2, "The commit, step by step").
   * An edit that throws is undone and its error returned; a commit the parent
   * refuses is undone, the projection reloaded from the parent, the client
   * told with `INLINE_PROJECTION_COMMIT_FAILED`, and an
   * {@link InlineProjectionCommitError} thrown. The first edit inside an
   * uncommitted frame writes the whole uncommitted chain instead.
   *
   * `mutation` is undefined only for a chain hanging from an unaddressed new
   * workflow, whose client has no address to name.
   */
  async applyEdit<T>(
    clientId: string,
    mutation: WorkflowDefinitionMutation | undefined,
    edit: (queue: PromptQueue) => Promise<T>,
    /** Presets the edited inline root refers to in its containing workflow. */
    containingPresets?: PresetsPatch
  ): Promise<T> {
    const frame = this.requireTargetFrame(clientId, mutation?.address ?? null);
    return this.chainCommit(frame.base, clientId, async () => {
      // The frame can be closed while an earlier commit holds the chain.
      if (this.registry.top(clientId) !== frame) {
        throw new Error(STALE_TARGET_MESSAGE);
      }
      if (frame.readOnly) {
        const refusal = new InlineProjectionCommitError(
          INLINE_PROJECTION_COMMIT_FAILURE_REASONS.WRAPPER_STARTED,
          frame.readOnly.message
        );
        this.sendCommitFailed(clientId, frame, refusal);
        throw refusal;
      }
      // A joined child's runtime moves without its root (a direct continue),
      // so its guards read it fresh; a changed definition is left to the
      // revision check, which refuses and re-resolves.
      const child = this.childCommitTarget(clientId, frame);
      if (child) await this.refreshJoinedRuntime(child);
      const session = frame.session;
      const staged = currentProjection(session.queue);
      let result: T;
      try {
        result = await edit(session.queue);
      } catch (error) {
        restoreSessionQueue(session, staged);
        throw error;
      }
      // The projection's queue persists nothing itself, so the step limit a
      // launch would enforce on this definition is checked here, before the
      // edit can reach the parent.
      const limitMessage = await this.stepLimitMessage(
        clientId,
        staged,
        currentProjection(session.queue)
      );
      if (limitMessage) {
        restoreSessionQueue(session, staged);
        throw new Error(limitMessage);
      }
      // A file child resolves its own root `worktree` against its own file's
      // map, never the containing workflow's.
      const parentPresets =
        !frame.fileChild && hasPresetsPatch(containingPresets)
          ? containingPresets
          : undefined;
      let authored: AuthoredInlineWorkflowDefinition | undefined;
      let childPresets: PresetsPatch | undefined;
      if (session.joined) {
        // A joined run-mode frame edits the child run itself, so presets for
        // "the workflow containing the root" have no map to land in (and its
        // root `worktree` is read-only below). Refuse them rather than let
        // `commitFrame` drop them.
        if (hasPresetsPatch(parentPresets)) {
          restoreSessionQueue(session, staged);
          throw new Error(INLINE_RUN_VIEW_CONTAINING_PRESETS_MESSAGE);
        }
        const after = currentProjection(session.queue);
        // This path writes steps and any presets a step save adds. Workflow
        // settings use applyJoinedProperties so clears preserve inheritance.
        const additions = presetAdditions(staged, after);
        if (
          additions === null ||
          !isDeepStrictEqual(childRootKeys(staged), childRootKeys(after))
        ) {
          restoreSessionQueue(session, staged);
          throw new Error(INLINE_RUN_VIEW_PROPERTIES_READ_ONLY_MESSAGE);
        }
        childPresets = additions;
        if (
          !childPresets &&
          isDeepStrictEqual(
            childDefinitionKey(staged),
            childDefinitionKey(after)
          )
        ) {
          return result;
        }
      } else {
        authored = toAuthoredInlineDefinition(
          currentProjection(session.queue),
          session.authoredBase
        );
        // Equal authored content can still move distinct recorded copies of
        // the same file: their stable identities make that a real edit.
        // A containing-map presets patch (e.g. re-picking a dangling preset
        // from the library to copy it back in) is also a real edit.
        if (
          !parentPresets &&
          isDeepStrictEqual(authored, session.authoredBase) &&
          isDeepStrictEqual(
            levelTopology(currentProjection(session.queue)),
            session.topology
          )
        ) {
          return result;
        }
      }
      const expected = {
        expectedDefinitionRevision: mutation?.expectedDefinitionRevision ?? 0,
        expectedDescriptorRevision: mutation?.expectedDescriptorRevision ?? 0,
      };
      await this.commitWithRecovery(
        clientId,
        frame,
        async () => {
          if (frame.committed) {
            await this.commitFrame(
              clientId,
              frame,
              authored,
              expected,
              childPresets,
              parentPresets
            );
          } else {
            await this.commitUncommittedChain(
              clientId,
              authored!,
              expected,
              parentPresets
            );
          }
        },
        () => restoreSessionQueue(session, staged)
      );
      await this.publishView(clientId, { force: true, withAncestors: true });
      if (frame.base) this.refreshLinkedViewers(frame.base, clientId);
      return result;
    });
  }

  private async commitWithRecovery<T>(
    clientId: string,
    frame: InlineProjectionFrame,
    commit: () => Promise<T>,
    restore?: () => void
  ): Promise<T> {
    try {
      return await commit();
    } catch (error) {
      restore?.();
      const failure = classifyCommitFailure(error);
      Log.warn(
        `[InlineProjectionService] commit to ${describeViewAddress(frame.base)} refused (${failure.reason}): ${failure.message}`
      );
      this.sendCommitFailed(clientId, frame, failure);
      // A refused edit may have been based on a stale ancestor session, or a
      // wrapper that started or disappeared. Refresh the whole stack.
      await this.reresolveClient(clientId, { force: true });
      throw failure;
    }
  }

  /**
   * The step-limit refusal for an edit that grew the projection's queue past
   * the `maxSteps` its launch would get: its own, else the one it inherits
   * through the enclosing definitions, else `queue.maxSteps`. An edit that
   * does not add steps is never refused, so a definition already over the
   * limit stays editable.
   */
  private async stepLimitMessage(
    clientId: string,
    before: PromptFile,
    after: PromptFile
  ): Promise<string | undefined> {
    const beforeCount = before.steps?.length ?? 0;
    const afterCount = after.steps?.length ?? 0;
    if (afterCount <= beforeCount) return undefined;
    const effective = await this.materializedPreviewDefinition(clientId);
    let workflowMaxSteps: number | undefined;
    try {
      workflowMaxSteps = effective
        ? resolveWorkflowMaxSteps(effective)
        : undefined;
    } catch (error) {
      // An unresolvable `maxSteps` variable is reported at launch.
      Log.debug(
        `[InlineProjectionService] maxSteps unresolved for ${clientId}: ${getErrorMessage(error)}`
      );
      workflowMaxSteps = undefined;
    }
    const maxSteps = resolveEffectiveMaxSteps(
      workflowMaxSteps,
      ConfigurationUtils.getGlobalMaxSteps()
    );
    if (!exceedsLimit(afterCount, maxSteps)) return undefined;
    return buildQueueSizeLimitStopReason(
      beforeCount,
      maxSteps,
      getEffectiveMaxStepsSource(workflowMaxSteps)
    ).message;
  }

  private sendCommitFailed(
    clientId: string,
    frame: InlineProjectionFrame,
    failure: InlineProjectionCommitError
  ): void {
    const message: InlineProjectionCommitFailedMessage = {
      type: MESSAGE_TYPES.INLINE_PROJECTION_COMMIT_FAILED,
      reason: failure.reason,
      error: failure.message,
      address: inlineFrameAddress(frame),
    };
    this.port.sendToClient(clientId, message);
  }

  /**
   * The first edit inside an uncommitted chain (design §2, "Lazy creation").
   * Every uncommitted frame is still empty, so the chain folds inward-out into
   * one wrapper: the innermost frame's wrapper goes into its parent's
   * definition, that wrapper into the next, and the outermost is written to
   * the parent as a single mutation. Frames then become committed and take
   * their real path segments.
   */
  private async commitUncommittedChain(
    clientId: string,
    editedDefinition: AuthoredInlineWorkflowDefinition,
    expected: {
      expectedDefinitionRevision: number;
      expectedDescriptorRevision: number;
    },
    containingPresets?: PresetsPatch
  ): Promise<void> {
    const stack = [...this.registry.frames(clientId)];
    const first = stack.findIndex((frame) => !frame.committed);
    const chain = stack.slice(first);
    const committedParent = first > 0 ? stack[first - 1] : undefined;

    // definitions[i] is chain[i]'s authored definition; segments[i] is the key
    // of chain[i + 1]'s wrapper inside it.
    const definitions: AuthoredInlineWorkflowDefinition[] = [];
    const nestedSegments: InlinePathSegment[] = [];
    definitions[chain.length - 1] = editedDefinition;
    for (let level = chain.length - 2; level >= 0; level--) {
      const child = chain[level + 1];
      const wrapped = wrapIntoEmptyDefinition(
        buildPendingWrapper(child.pending!, definitions[level + 1]),
        child.pending!.placement
      );
      if (level === chain.length - 2 && containingPresets) {
        const mergedPresets = mergePresetsPatch(
          wrapped.definition as PromptFile,
          containingPresets,
          PRESETS_PATCH_ACTIONS.UPDATE_PROPERTIES
        );
        if (mergedPresets) Object.assign(wrapped.definition, mergedPresets);
      }
      definitions[level] = wrapped.definition;
      nestedSegments[level] = wrapped.segment;
    }
    const outerContainingPresets =
      chain.length === 1 ? containingPresets : undefined;
    const outerPending = chain[0].pending!;
    const outerWrapper = buildPendingWrapper(outerPending, definitions[0]);

    let base: WorkflowLineageViewAddress;
    let segment: InlinePathSegment;
    let definitionRevision: number;
    if (committedParent) {
      ({ base, segment, definitionRevision } = await this.commitIntoParentFrame(
        clientId,
        committedParent,
        outerWrapper,
        outerPending.placement,
        expected,
        outerContainingPresets
      ));
    } else {
      ({ base, segment, definitionRevision } = await this.port.commitNewWrapper(
        {
          clientId,
          base: chain[0].base,
          wrapper: outerWrapper,
          placement: outerPending.placement,
          ...(outerContainingPresets
            ? { containingPresets: outerContainingPresets }
            : {}),
          ...expected,
        }
      ));
    }

    let path: InlinePath = committedParent
      ? [...committedParent.inlinePath, segment]
      : [segment];
    chain.forEach((frame, level) => {
      if (level > 0) path = [...path, nestedSegments[level - 1]];
      frame.base = base;
      frame.inlinePath = path;
      frame.committed = true;
      delete frame.pending;
      adoptCommitted(frame.session, definitions[level], definitionRevision);
    });
    stack.forEach((frame) => {
      frame.base = base;
    });
    this.registry.reinstall(clientId, stack);
    const message: InlineProjectionFramesCommittedMessage = {
      type: MESSAGE_TYPES.INLINE_PROJECTION_FRAMES_COMMITTED,
      frames: chain.map((frame, level) => ({
        depth: first + level + 1,
        address: inlineFrameAddress(frame)!,
      })),
      definitionRevision,
    };
    this.port.sendToClient(clientId, message);
    Log.debug(
      `[InlineProjectionService] client=${clientId.slice(0, 12)} created ${chain.length} inline workflow(s) under ${describeViewAddress(base)}`
    );
  }

  /** Insert the outermost new wrapper into a committed parent frame's definition and commit that frame. */
  private async commitIntoParentFrame(
    clientId: string,
    parent: InlineProjectionFrame,
    wrapper: SubWorkflowStep,
    placement: InlinePendingWrapper["placement"],
    expected: {
      expectedDefinitionRevision: number;
      expectedDescriptorRevision: number;
    },
    containingPresets?: PresetsPatch
  ): Promise<{
    base: WorkflowLineageViewAddress;
    segment: InlinePathSegment;
    definitionRevision: number;
  }> {
    const queue = parent.session.queue;
    const staged = currentProjection(queue);
    const knownIds = new Set(
      queue.getState().steps.map((step) => step._runtime?.stepId)
    );
    try {
      const mergedPresets = mergePresetsPatch(
        staged,
        containingPresets,
        PRESETS_PATCH_ACTIONS.UPDATE_PROPERTIES
      );
      if (mergedPresets) {
        for (const [key, value] of Object.entries(mergedPresets)) {
          queue.updateWorkflowProperty(key, value);
        }
      }
      if ("replaceSegment" in placement) {
        await queue.replaceStepById(placement.replaceSegment, () => wrapper);
      } else if ("finalStep" in placement) {
        if (queue.getWorkflowFile().finalStep) {
          throw new Error("This inline workflow already has a final step");
        }
        queue.updateWorkflowProperty(PROMPT_PROPERTIES.FINAL_STEP, wrapper);
      } else {
        await queue.insertStepAfterIndex(placement.afterIndex, wrapper);
      }
      const index =
        "replaceSegment" in placement || "finalStep" in placement
          ? -1
          : queue
              .getState()
              .steps.findIndex((step) => !knownIds.has(step._runtime?.stepId));
      const authored = parent.session.joined
        ? undefined
        : toAuthoredInlineDefinition(
            currentProjection(queue),
            parent.session.authoredBase
          );
      const base = parent.base!;
      const definitionRevision = await this.commitFrame(
        clientId,
        parent,
        authored,
        expected,
        parent.session.joined ? containingPresets : undefined
      );
      let segment: InlinePathSegment = STEP_KEY_FORMAT.FINAL_STEP;
      if ("replaceSegment" in placement) {
        segment = placement.replaceSegment;
      } else if (index >= 0) {
        // A joined parent's new step takes the id its transaction minted.
        const committed = authored
          ? projectInlineDefinition(authored).steps
          : parent.session.queue.getState().steps;
        segment = committed?.[index]?._runtime?.stepId as InlinePathSegment;
      }
      return { base, segment, definitionRevision };
    } catch (error) {
      restoreSessionQueue(parent.session, staged);
      throw error;
    }
  }

  /**
   * Commit a committed frame's staged definition (design §6.5): through the
   * child's definition transaction when the frame is a joined child's run-mode
   * frame or a definition frame below one (§6.3, last paragraph), else as one
   * wrapper replacement at the base. `authored` is the frame's definition in
   * authored form; a joined frame commits its queue instead. Resolves to the
   * base's new revision, with the committed sessions adopted.
   */
  private async commitFrame(
    clientId: string,
    frame: InlineProjectionFrame,
    authored: AuthoredInlineWorkflowDefinition | undefined,
    expected: {
      expectedDefinitionRevision: number;
      expectedDescriptorRevision: number;
    },
    /** A joined child's added presets, written with its definition. */
    childPresets?: PresetsPatch,
    /** Presets the edited inline root refers to in its containing workflow. */
    containingPresets?: PresetsPatch
  ): Promise<number> {
    const child = this.childCommitTarget(clientId, frame);
    const identified =
      authored &&
      toIdentifiedInlineDefinition(
        currentProjection(frame.session.queue),
        frame.session.authoredBase
      );
    const adoptParentPresets = (definitionRevision: number) => {
      if (!containingPresets) return;
      const stack = this.registry.frames(clientId);
      const parentFrame = stack[stack.indexOf(frame) - 1];
      if (!parentFrame || parentFrame.session.joined) return;
      const parentProjection = currentProjection(parentFrame.session.queue);
      const merged = mergePresetsPatch(
        parentProjection,
        containingPresets,
        PRESETS_PATCH_ACTIONS.UPDATE_PROPERTIES
      );
      if (merged) {
        for (const [key, value] of Object.entries(merged)) {
          parentFrame.session.queue.updateWorkflowProperty(key, value);
        }
        parentFrame.session.authoredBase = toAuthoredInlineDefinition(
          currentProjection(parentFrame.session.queue),
          parentFrame.session.authoredBase
        );
      }
      parentFrame.session.baseRevision = definitionRevision;
    };
    if (!child) {
      const definitionRevision = await this.port.commitWrapper({
        clientId,
        base: frame.base!,
        inlinePath: frame.inlinePath,
        authored: authored!,
        identified,
        ...(containingPresets ? { containingPresets } : {}),
        ...expected,
        // The session is what the edit was staged on, so the write must be
        // based on the revision it was projected from, not the one the
        // client was last sent: another session's commit moves that on.
        expectedDefinitionRevision: frame.session.baseRevision,
      });
      adoptCommitted(frame.session, authored!, definitionRevision, identified);
      adoptParentPresets(definitionRevision);
      return definitionRevision;
    }
    if (child === frame && hasPresetsPatch(containingPresets)) {
      // `applyEdit` refuses these first; this keeps a new caller from having
      // them silently dropped (a run-mode frame has no containing map).
      throw new Error(INLINE_RUN_VIEW_CONTAINING_PRESETS_MESSAGE);
    }
    const definitionRevision = await this.port.commitChildDefinition({
      clientId,
      address: child.runAddress,
      body:
        child === frame
          ? {
              ...childDefinitionOf(frame.session.queue),
              ...(childPresets ? { presets: childPresets } : {}),
            }
          : childDefinitionWithWrapper(
              child,
              frame,
              authored!,
              identified!,
              containingPresets
            ),
      expectedRootRevision: frame.session.baseRevision,
    });
    if (child !== frame) {
      adoptCommitted(frame.session, authored!, definitionRevision, identified);
      adoptParentPresets(definitionRevision);
    }
    await this.reloadJoinedSession(child);
    return definitionRevision;
  }

  /**
   * The joined child an edit of `frame` commits into: the frame itself in run
   * mode, or, for a definition frame, its nearest run-mode ancestor when that
   * one is joined. Undefined for a frame under no run-mode frame (the commit
   * is a wrapper replacement) or under an untrusted child (read-only).
   */
  private childCommitTarget(
    clientId: string,
    frame: InlineProjectionFrame
  ): JoinedRunFrame | undefined {
    const stack = this.registry.frames(clientId);
    for (let index = stack.indexOf(frame); index >= 0; index--) {
      const candidate = stack[index];
      if (frameMode(candidate) === INLINE_FRAME_MODES.RUN) {
        return isJoinedRunFrame(candidate) ? candidate : undefined;
      }
    }
    return undefined;
  }

  /** A joined child's session, or undefined when the child is not joined (or cannot be read). */
  private async joinedSessionFor(
    runAddress: ChildRunAddress,
    authored: AuthoredInlineWorkflowDefinition
  ): Promise<JoinedSession | undefined> {
    try {
      const joined = await this.port.readJoinedChild(runAddress);
      return joined ? joinedSession(joined, authored) : undefined;
    } catch (error) {
      Log.debug(
        `[InlineProjectionService] child run ${runAddress.workflowKey}/${runAddress.runRef} is shown read-only: ${getErrorMessage(error)}`
      );
      return undefined;
    }
  }

  /**
   * Re-read a joined frame's runtime before an edit is staged, so the
   * session's guards see what has run since. Only when the root has not moved:
   * a changed definition must reach the revision check instead.
   */
  private async refreshJoinedRuntime(frame: JoinedRunFrame): Promise<void> {
    const fresh = await this.joinedSessionFor(
      frame.runAddress,
      frame.session.authoredBase
    );
    if (fresh && fresh.baseRevision === frame.session.baseRevision) {
      frame.session = fresh;
    }
  }

  /** After a commit into a joined child: its session is the new join, at the new revision. */
  private async reloadJoinedSession(frame: JoinedRunFrame): Promise<void> {
    let authored = frame.session.authoredBase;
    if (frame.base) {
      try {
        const { definition } = await this.port.readBaseDefinition(frame.base);
        const body = wrapperBodyOf(
          resolveInlinePath(definition, frame.inlinePath)
        );
        if (body) authored = body.body;
      } catch (error) {
        Log.debug(
          `[InlineProjectionService] keeping the shown wrapper body for ${describeViewAddress(frame.base)}: ${getErrorMessage(error)}`
        );
      }
    }
    const fresh = await this.joinedSessionFor(frame.runAddress, authored);
    if (fresh) frame.session = fresh;
  }

  /**
   * The client's innermost frame, provided `address` names it and the client
   * is still viewing it. A message sent before Back, or after another view
   * replaced the projection, is refused. `address` is null for a chain under
   * an unaddressed workflow, which the client's null view address names.
   */
  private requireTargetFrame(
    clientId: string,
    address: WorkflowViewAddress | null
  ): InlineProjectionFrame {
    const frame = this.registry.top(clientId);
    const viewed = this.port.getViewAddress(clientId);
    const frameAddress = frame ? inlineFrameAddress(frame) : null;
    const valid = frame
      ? frameAddress
        ? sameViewAddress(frameAddress, address) &&
          sameViewAddress(viewed, address)
        : address === null && viewed === null
      : false;
    if (!frame || !valid) {
      throw new Error(
        `${STALE_TARGET_MESSAGE} (targeted: ${describeViewAddress(address)}, ` +
          `viewing: ${describeViewAddress(viewed)})`
      );
    }
    return frame;
  }

  /**
   * A definition-mode session for the wrapper `inlinePath` names, read through
   * the body accessor: an inline body, or a file wrapper's recorded snapshot
   * (`fileSource` is set for the latter). Undefined when a level has no body
   * (a file wrapper whose run has not read its file yet).
   */
  private async loadSession(
    base: WorkflowLineageViewAddress,
    inlinePath: InlinePath
  ): Promise<
    | {
        session: InlineProjectionSession;
        label: string;
        baseDefinition: PromptFile;
        fileSource?: FrameFileSource;
      }
    | undefined
  > {
    const { definition, definitionRevision } =
      await this.port.readBaseDefinition(base);
    const parentPath = inlinePath.slice(0, -1);
    const parent = projectedDefinitionAt(definition, parentPath);
    if (!parent) return undefined;
    const segment = inlinePath[inlinePath.length - 1];
    const wrapper = resolveInlineWrapper(parent, segment);
    const body = wrapperBodyOf(wrapper);
    if (!body) return undefined;
    const fileSource = fileSourceOf(body, definition);
    return {
      session: freshSession(body.body, definitionRevision),
      label: wrapperLabel(parent, segment),
      baseDefinition: definition,
      ...(fileSource ? { fileSource } : {}),
    };
  }

  /** How the frame at `inlinePath` resolves against the child runs on disk (design note §1.3). */
  private async resolveFrameRun(
    base: WorkflowLineageViewAddress,
    inlinePath: InlinePath,
    selection: readonly ChildRunLevelSelection[] | undefined
  ): Promise<FrameResolution> {
    if (base.kind !== WORKFLOW_VIEW_ADDRESS_KIND.RUN) {
      return { mode: INLINE_FRAME_MODES.DEFINITION };
    }
    const resolution = await this.port.resolveChildRuns(
      inlineFrameAddress({ base, inlinePath, selection })!
    );
    return {
      mode: resolution.runAddress
        ? INLINE_FRAME_MODES.RUN
        : INLINE_FRAME_MODES.DEFINITION,
      levels: resolution.levels,
      ...(resolution.runAddress ? { runAddress: resolution.runAddress } : {}),
      ...(resolution.notice ? { notice: resolution.notice } : {}),
    };
  }

  /** Display an orphaned joined child's snapshot when its wrapper no longer projects. */
  private async loadSnapshotSession(
    base: WorkflowLineageViewAddress,
    inlinePath: InlinePath,
    resolved: FrameResolution
  ): Promise<
    | {
        session: InlineProjectionSession;
        label: string;
        baseDefinition: PromptFile;
      }
    | undefined
  > {
    const runAddress = resolved.runAddress;
    if (resolved.mode !== INLINE_FRAME_MODES.RUN || !runAddress) {
      return undefined;
    }
    const [{ definition, definitionRevision }, childFile, parentFile] =
      await Promise.all([
        this.port.readBaseDefinition(base),
        this.port.readRunFile(runAddress),
        this.port.readRunFile(parentAddressOf(runAddress)),
      ]);
    return {
      session: snapshotSession(childFile, definitionRevision),
      label: wrapperLabel(parentFile, inlinePath[inlinePath.length - 1]),
      baseDefinition: definition,
    };
  }

  /** Whether `inlinePath` ends at a `workflow: <path>` step of the authored definition. */
  private async isFileWorkflowStep(
    base: WorkflowLineageViewAddress,
    inlinePath: InlinePath
  ): Promise<boolean> {
    try {
      const { definition } = await this.port.readBaseDefinition(base);
      const parentPath = inlinePath.slice(0, -1);
      const parent = projectedDefinitionAt(definition, parentPath);
      if (!parent) return false;
      const step = findInlinePathStep(
        parent,
        inlinePath[inlinePath.length - 1]
      );
      return (
        step?.type === STEP_TYPES.WORKFLOW && typeof step.workflow === "string"
      );
    } catch {
      return false;
    }
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Publishing (design §1, INLINE_PROJECTION_VIEW)
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * Send the client its stack as it stands. Address-scoped: a client whose
   * view has moved off the stack's innermost frame gets nothing (its stack is
   * already gone). Unless forced or carrying a notice, a view identical to the
   * last one published is not sent again.
   */
  async publishView(
    clientId: string,
    options: PublishOptions = {}
  ): Promise<void> {
    const view = await this.buildView(clientId, options.closedBase ?? null);
    const stack = this.registry.frames(clientId);
    const key = JSON.stringify(view);
    if (stack[0]) {
      if (!options.force && !options.notice && stack[0].publishedView === key) {
        return;
      }
      stack[0].publishedView = key;
    }
    const message: InlineProjectionViewMessage = options.notice
      ? { ...view, notice: options.notice }
      : { ...view };
    if (options.withAncestors) {
      const ancestors = await this.buildAncestors(clientId);
      if (ancestors) message.ancestors = ancestors;
    }
    if (options.reply) options.reply(message);
    else this.port.sendToClient(clientId, message);
    await this.syncRunMode(clientId, options);
  }

  /**
   * Make what the client is shown match its innermost frame's mode: a run-mode
   * frame sends the child run's view (once per shown run, unless forced); a
   * client that was shown one and no longer is re-binds to its parent, and
   * gets the base's view back when it returned to the base itself.
   */
  private async syncRunMode(
    clientId: string,
    options: PublishOptions
  ): Promise<void> {
    const top = this.registry.top(clientId);
    const address = top ? inlineFrameAddress(top) : null;
    if (top && address && frameMode(top) === INLINE_FRAME_MODES.RUN) {
      const runAddress = top.runAddress;
      if (!runAddress) return;
      const key = `${describeViewAddress(address)}|${JSON.stringify(runAddress)}`;
      if (!options.force && this.shownRuns.get(clientId) === key) return;
      this.shownRuns.set(clientId, key);
      await this.port.publishRunModeView(
        clientId,
        address,
        runAddress,
        options.reply
      );
      return;
    }
    if (!this.shownRuns.delete(clientId)) return;
    const base = top?.base ?? options.closedBase ?? null;
    if (!base) return;
    const stack = this.registry.snapshot(clientId);
    await this.port.leaveRunMode(
      clientId,
      base,
      { reloadBase: !top },
      options.reply
    );
    // The re-bind moved the client's address to the base's; the frames below
    // (a definition frame after a deleted or rewound attempt) still stand.
    this.registry.restoreAfterRebind(clientId, stack);
  }

  /**
   * What every level above the innermost frame holds in the base right now,
   * lowest level first. Read from the base, not from the stack's sessions:
   * only the innermost session is current after a commit.
   */
  private async buildAncestors(
    clientId: string
  ): Promise<InlineProjectionAncestorDefinition[] | undefined> {
    const stack = this.registry.frames(clientId);
    const base = stack[0]?.base;
    if (!base || stack.length === 0) return undefined;
    try {
      const { definition } = await this.port.readBaseDefinition(base);
      const levels = [ancestorLevel(0, definition)];
      let parent = definition;
      for (let index = 0; index < stack.length - 1; index++) {
        const path = stack[index].inlinePath;
        const wrapper = resolveInlineWrapper(parent, path[path.length - 1]);
        const body = wrapperBodyOf(wrapper);
        if (!body) return undefined;
        parent = projectInlineDefinition(body.body);
        levels.push(ancestorLevel(index + 1, parent));
      }
      return levels;
    } catch (error) {
      Log.debug(
        `[InlineProjectionService] no ancestor levels for ${describeViewAddress(base)}: ${getErrorMessage(error)}`
      );
      return undefined;
    }
  }

  /**
   * Each file frame's `sourcePath` and how its file compares with the run's
   * copy now (design phase 5 §6). Display only: a check that cannot answer
   * leaves the fields off.
   */
  private async sourceFieldsOf(
    stack: readonly InlineProjectionFrame[]
  ): Promise<
    Map<
      InlineProjectionFrame,
      Pick<InlineProjectionViewFrame, "sourcePath" | "loadedAt" | "sourceState">
    >
  > {
    const fields = new Map<
      InlineProjectionFrame,
      Pick<InlineProjectionViewFrame, "sourcePath" | "loadedAt" | "sourceState">
    >();
    await Promise.all(
      stack.map(async (frame) => {
        const source = frame.fileSource;
        if (!source) return;
        try {
          fields.set(frame, {
            sourcePath: source.sourcePath,
            loadedAt: source.loadedAt,
            sourceState: await this.sourceCheck.check(source, {
              sourceCheckoutRoot: this.port.workspaceRoot?.(),
              ...source.checkouts,
            }),
          });
        } catch (error) {
          Log.debug(
            `[InlineProjectionService] no source state for ${source.sourcePath}: ${getErrorMessage(error)}`
          );
        }
      })
    );
    return fields;
  }

  /** The client's view; with no frames, the now-empty view of `closedBase`. */
  async buildView(
    clientId: string,
    closedBase: WorkflowLineageViewAddress | null = null
  ): Promise<InlineProjectionViewMessage> {
    const stack = this.registry.frames(clientId);
    const top = stack[stack.length - 1];
    if (!top) return emptyView(closedBase);
    const base = stack[0].base;
    const sourceFields = await this.sourceFieldsOf(stack);
    const view: InlineProjectionViewMessage = {
      type: MESSAGE_TYPES.INLINE_PROJECTION_VIEW,
      frames: stack.map((frame, index): InlineProjectionViewFrame => ({
        depth: index + 1,
        address: frame.committed ? inlineFrameAddress(frame) : null,
        committed: frame.committed,
        ...(frame.committed ? {} : { pending: true as const }),
        label: frame.label ?? frame.inlinePath[frame.inlinePath.length - 1],
        summary: summarizeAuthoredInline(frame.session.authoredBase),
        mode: frameMode(frame),
        ...(frame.fileChild ? { fileChild: true as const } : {}),
        ...(!frame.fileChild &&
        !isMultiStepInlineDefinition(frame.session.authoredBase)
          ? { singleStep: true as const }
          : {}),
        ...(frame.parentContinued ? { parentContinued: true as const } : {}),
        ...frameLevelFields(frame),
        ...sourceFields.get(frame),
      })),
      base,
      address: inlineFrameAddress(top),
      definition: currentProjection(top.session.queue),
    };
    if (top.readOnly) view.readOnly = structuredClone(top.readOnly);
    if (base) {
      try {
        const revisions = await this.port.readBaseRevisions(base);
        view.definitionRevision = revisions.definitionRevision;
        view.descriptorRevision = revisions.descriptorRevision;
        if (revisions.baseLabel) view.baseLabel = revisions.baseLabel;
      } catch (error) {
        Log.debug(
          `[InlineProjectionService] no revisions for ${describeViewAddress(base)}: ${getErrorMessage(error)}`
        );
      }
    }
    const inheritedLayer = await this.inheritedLayer(clientId);
    if (inheritedLayer) view.inheritedLayer = inheritedLayer;
    const settingsDefaults = await this.inheritedSettingsDefaults(clientId);
    if (settingsDefaults) view.settingsDefaults = settingsDefaults;
    const containing = await this.containingWorktreePresets(clientId);
    if (containing) view.containingWorktreePresets = containing;
    return view;
  }

  /**
   * What the client's innermost frame inherits from its ancestors (design §3):
   * the base's authored root (minus its settings-backfilled keys) layered
   * through every enclosing frame's definition. Each frame's session holds the
   * definition at its level; an uncommitted frame's is still empty. Undefined
   * with no frames; a base that cannot be read contributes nothing.
   */
  async inheritedLayer(
    clientId: string
  ): Promise<InlineProjectionInheritedLayer | undefined> {
    const stack = this.registry.frames(clientId);
    if (stack.length === 0) return undefined;
    const base = stack[0].base;
    let topLevelRoot: PromptFile = { steps: [] };
    let hostVars: Record<string, string> = {};
    if (base) {
      try {
        const definition = (await this.port.readBaseDefinition(base))
          .definition;
        topLevelRoot = authoredWorkingRoot(definition);
        // The host's `--var` overrides apply at every level a child runs with.
        hostVars = hostVarsOf(definition);
      } catch (error) {
        Log.debug(
          `[InlineProjectionService] no base root for ${describeViewAddress(base)}: ${getErrorMessage(error)}`
        );
      }
    }
    return computeInlineInheritedLayer(
      topLevelRoot,
      stack.map((frame) => frame.session.authoredBase),
      new Set(
        stack.flatMap((frame, index) => (frame.fileSource ? [index] : []))
      ),
      hostVars
    );
  }

  /**
   * The `worktreePresets` the innermost frame's root `worktree` reference
   * resolves against (decision 4 of the worktree presets plan). At depth 1 that
   * is the top-level root's effective map, including one settings seeded, as a
   * launch uses; a file child uses its own. Undefined with no frames or no map.
   */
  async containingWorktreePresets(
    clientId: string
  ): Promise<WorktreePresets | undefined> {
    const stack = this.registry.frames(clientId);
    if (stack.length === 0) return undefined;
    const base = stack[0].base;
    let topLevelRoot: PromptFile = { steps: [] };
    if (base) {
      try {
        topLevelRoot = inlineParentRoot(
          (await this.port.readBaseDefinition(base)).definition
        );
      } catch (error) {
        Log.debug(
          `[InlineProjectionService] no base root for ${describeViewAddress(base)}: ${getErrorMessage(error)}`
        );
      }
    }
    return computeContainingWorktreePresets(
      topLevelRoot,
      stack.map((frame) => frame.session.authoredBase),
      new Set(
        stack.flatMap((frame, index) => (frame.fileSource ? [index] : []))
      )
    );
  }

  /**
   * The live projection as the child it describes would run: each frame
   * layered over the level above's resolved authored root with the host's
   * variable overrides and its worktree reference resolved, then the
   * settings defaults computed against its own explicit values from the run
   * tree's settings (`settingsSourceForTree`). The same layering and defaults
   * `resolveChildLevel` applies to a started child. A worktree reference the
   * enclosing definition does not define is left unresolved here (the launch
   * reports it).
   */
  async materializedPreviewDefinition(
    clientId: string
  ): Promise<PromptFile | undefined> {
    return (await this.resolveInnermostLevel(clientId))?.resolved.definition;
  }

  /**
   * The settings defaults the innermost frame's child runs with for the keys
   * no level sets: the resolver's defaults for that level restricted to its
   * `settingsDefaultedKeys`, with the snapshot's per-harness model and
   * arguments. Undefined unless the base run holds a settings snapshot, so a
   * draft, a tree not yet started and a top-level run read live settings as
   * before (a top-level root already holds its backfilled values).
   */
  async inheritedSettingsDefaults(
    clientId: string
  ): Promise<InlineProjectionSettingsDefaults | undefined> {
    const level = await this.resolveInnermostLevel(clientId);
    const snapshot = (level?.baseDefinition as WorkingFile | undefined)
      ?._runtime?.settingsSnapshot;
    if (!level || !snapshot) return undefined;
    const definition = level.resolved.definition as Record<string, unknown>;
    const defaulted = new Set(
      level.resolved.definition._runtime?.settingsDefaultedKeys ?? []
    );
    const values: Record<string, unknown> = {};
    for (const key of INLINE_SETTINGS_DEFAULT_KEYS) {
      if (defaulted.has(key) && definition[key] !== undefined) {
        values[key] = structuredClone(definition[key]);
      }
    }
    return {
      values,
      harnessDefaultModels: structuredClone(snapshot.modelByHarness ?? {}),
      harnessDefaultAdditionalArgs: structuredClone(
        snapshot.additionalArgsByHarness ?? {}
      ),
    };
  }

  /**
   * Resolve every frame of the client's stack as the child it describes
   * would run (see {@link materializedPreviewDefinition}) and return the
   * innermost level with the base definition the tree's settings came from.
   */
  private async resolveInnermostLevel(clientId: string): Promise<
    | {
        resolved: ResolvedChildLevel;
        baseDefinition: WorkingFile | PromptFile | undefined;
      }
    | undefined
  > {
    const stack = this.registry.frames(clientId);
    if (!stack.length) return undefined;
    const base = stack[0].base;
    const baseDefinition = base
      ? (await this.port.readBaseDefinition(base)).definition
      : undefined;
    const settings = settingsSourceForTree(baseDefinition);
    const hostVars = baseDefinition ? hostVarsOf(baseDefinition) : {};
    let parent: PromptFile = baseDefinition
      ? authoredWorkingRoot(baseDefinition)
      : { steps: [] };
    let resolved: ResolvedChildLevel | undefined;
    for (const frame of stack) {
      const projection = currentProjection(frame.session.queue);
      let authored: PromptFile;
      if (frame.fileSource) {
        // A file level is its own definition: it takes nothing from above.
        authored = Object.keys(hostVars).length
          ? { ...projection, vars: { ...projection.vars, ...hostVars } }
          : projection;
      } else {
        authored = layerInlineRoot(parent, projection, hostVars);
        try {
          authored = resolveInlineChildWorktree(parent, authored);
        } catch (error) {
          if (!(error instanceof WorktreePresetUnresolvedError)) throw error;
        }
      }
      resolved = applyLevelSettingsDefaults(
        authored,
        !!frame.fileSource,
        settings,
        Object.keys(hostVars)
      );
      parent = inlineParentRoot(resolved.definition);
    }
    return resolved ? { resolved, baseDefinition } : undefined;
  }

  // ─────────────────────────────────────────────────────────────────────────
  // Re-resolution (design §3)
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * Re-resolve every other client's stack that hangs from `base` (or, with a
   * lineage match, from any base of it): after a commit here, or a parent-level
   * draft or run edit made outside any projection. Fire-and-forget: each
   * re-resolution is queued behind the commits on its base, and a client with
   * one already queued is not queued twice.
   */
  refreshLinkedViewers(
    base: WorkflowLineageViewAddress | InlineBaseMatch,
    exceptClientId?: string
  ): void {
    const match: InlineBaseMatch =
      "kind" in base
        ? {
            workflowKey: base.workflowKey,
            runRef:
              base.kind === WORKFLOW_VIEW_ADDRESS_KIND.RUN ? base.runRef : null,
          }
        : base;
    for (const [clientId, stack] of this.registry.liveStacks()) {
      const stackBase = stack[0]?.base;
      if (clientId === exceptClientId || !stackBase) continue;
      if (!baseMatches(stackBase, match)) continue;
      const key = `${lineageKey(stackBase, clientId)}|${clientId}`;
      if (this.queuedReresolutions.has(key)) continue;
      this.queuedReresolutions.add(key);
      void this.chainCommit(stackBase, clientId, async () => {
        this.queuedReresolutions.delete(key);
        await this.reresolveClient(clientId);
      }).catch((error: unknown) => {
        this.queuedReresolutions.delete(key);
        Log.warn(
          `[InlineProjectionService] re-resolving client=${clientId.slice(0, 12)} failed: ${getErrorMessage(error)}`
        );
      });
    }
  }

  /** Resolves once every queued commit and re-resolution has settled (tests, shutdown). */
  async whenIdle(): Promise<void> {
    while (this.commitChains.size > 0) {
      await Promise.all([...this.commitChains.values()]);
    }
  }

  /**
   * A whole workflow was moved to Recently deleted: stacks open on it stay
   * open (read-only under the deleted banner, like the parent's own view)
   * rather than closing when their base can no longer be read.
   */
  keepForRemovedLineage(workflowKey: WorkflowKey): void {
    this.removedLineages.add(workflowKey);
  }

  /**
   * The run a stack hangs from was deleted or moved to Recently deleted
   * (a whole deleted workflow keeps its stacks; see
   * `WorkflowOrchestrator.forgetRunActivity`): every stack on it empties at
   * once, the client returns to the base address, and it is told why.
   */
  closeForRemovedBase(match: InlineBaseMatch): void {
    for (const [clientId, stack] of this.registry.liveStacks()) {
      const base = stack[0]?.base;
      if (!base || !baseMatches(base, match)) continue;
      this.closeAll(clientId, base, INLINE_PROJECTION_NOTICES.BASE_REMOVED);
    }
  }

  /**
   * Empty the stack and tell the client why, synchronously: a caller that
   * goes on to move the client off the deleted base (unloading the lineage)
   * must find it already outside the projection.
   */
  private closeAll(
    clientId: string,
    base: WorkflowLineageViewAddress,
    notice: string
  ): void {
    this.registry.popTo(clientId, 0);
    Log.info(
      `[InlineProjectionService] closed client=${clientId.slice(0, 12)}'s inline workflows under ${describeViewAddress(base)}: ${notice}`
    );
    this.port.sendToClient(clientId, { ...emptyView(base), notice });
    if (this.shownRuns.delete(clientId)) {
      void this.port
        .leaveRunMode(clientId, base, { reloadBase: false })
        .catch((error: unknown) => {
          Log.warn(
            `[InlineProjectionService] could not re-bind client=${clientId.slice(0, 12)} after closing a run view: ${getErrorMessage(error)}`
          );
        });
    }
  }

  /**
   * Re-resolve a client's stack from its base (design §3): re-project each
   * committed frame whose definition changed, close frames down to the deepest
   * one that still resolves (a removed wrapper, a positional segment moved by
   * someone else's reorder, a deleted base), switch the whole stack read-only
   * once the level-1 wrapper has started, and publish what changed. Runs on
   * the base's commit chain.
   */
  private async reresolveClient(
    clientId: string,
    options: { reply?: (message: unknown) => void; force?: boolean } = {}
  ): Promise<void> {
    const stack = [...this.registry.frames(clientId)];
    const base = stack[0]?.base;
    if (!base) {
      if (options.force) await this.publishView(clientId, options);
      return;
    }
    let read: { definition: PromptFile; definitionRevision: number };
    try {
      read = await this.port.readBaseDefinition(base);
    } catch (error) {
      if (hasErrnoCode(error, NODE_ERROR_CODES.ENOENT)) {
        if (this.removedLineages.has(base.workflowKey)) return;
        this.closeAll(clientId, base, INLINE_PROJECTION_NOTICES.BASE_REMOVED);
        return;
      }
      Log.warn(
        `[InlineProjectionService] could not re-resolve ${describeViewAddress(base)}: ${getErrorMessage(error)}`
      );
      if (options.force) await this.publishView(clientId, options);
      return;
    }
    this.removedLineages.delete(base.workflowKey);
    const { definition, definitionRevision } = read;
    // Captured first: the loop re-projects sessions as it goes, and each
    // deeper segment must be checked against what its level held before.
    const seenTopologies = stack.map((frame) => frame.session.topology);
    let parent: PromptFile = definition;
    let notice: string | undefined;
    let valid = 0;
    for (const [index, frame] of stack.entries()) {
      if (!frame.committed) break;
      const segment = frame.inlinePath[frame.inlinePath.length - 1];
      if (
        index > 0 &&
        !segmentKeptPlace(
          seenTopologies[index - 1],
          levelTopology(parent),
          segment
        )
      ) {
        notice = INLINE_PROJECTION_NOTICES.WRAPPER_MOVED;
        break;
      }
      const resolved = await this.resolveFrameRun(
        base,
        frame.inlinePath,
        frame.selection
      );
      const wrapper = resolveInlineWrapper(parent, segment);
      const body = wrapperBodyOf(wrapper);
      if (body) {
        const authored = body.body;
        frame.label = wrapperLabel(parent, segment);
        // A file level keeps its marker and snapshot (it may have been
        // re-recorded by a rewind and relaunch); an inline one has neither.
        const fileSource = fileSourceOf(body, definition);
        if (fileSource) {
          frame.fileChild = true;
          frame.fileSource = fileSource;
        } else {
          delete frame.fileChild;
          delete frame.fileSource;
        }
        // A joined child's frame is re-read whole: its runtime moves with
        // every step it runs, not only when the wrapper's body changes.
        const joined = resolved.runAddress
          ? await this.joinedSessionFor(resolved.runAddress, authored)
          : undefined;
        if (joined) {
          frame.session = joined;
        } else if (
          !frame.session.joined &&
          isDeepStrictEqual(authored, frame.session.authoredBase)
        ) {
          // Unchanged here, but the base moved on: later commits must be based
          // on the revision this content was confirmed at.
          frame.session.baseRevision = definitionRevision;
          frame.session.topology ??= levelTopology(
            projectInlineDefinition(authored)
          );
        } else {
          frame.session = freshSession(authored, definitionRevision);
        }
        parent = projectInlineDefinition(authored);
      } else if (
        resolved.runAddress &&
        findInlinePathStep(parent, segment)?.type === STEP_TYPES.WORKFLOW
      ) {
        // An orphaned joined child still displays its launch snapshot. This
        // read goes through the child store and requires readable run.json.
        const child = await this.port.readRunFile(resolved.runAddress);
        frame.label = wrapperLabel(parent, segment);
        frame.session = snapshotSession(child, definitionRevision);
        delete frame.fileChild;
        delete frame.fileSource;
        parent = child;
      } else {
        notice = INLINE_PROJECTION_NOTICES.WRAPPER_REMOVED;
        break;
      }
      Object.assign(frame, frameResolutionFields(resolved));
      if (!resolved.runAddress) delete frame.runAddress;
      valid = index + 1;
    }
    if (notice !== undefined) {
      this.registry.popTo(clientId, valid);
      Log.info(
        `[InlineProjectionService] closed client=${clientId.slice(0, 12)}'s inline workflows below depth ${valid} under ${describeViewAddress(base)}: ${notice}`
      );
    }
    if (valid > 0) this.applyReadOnly(clientId, definition);
    await this.publishView(clientId, {
      ...options,
      ...(notice !== undefined ? { notice } : {}),
      closedBase: base,
    });
  }

  /**
   * Freeze or thaw each frame of the stack (phase 3 design §3, phase 4 design
   * §8.3), outermost first: see {@link frameReadOnlyState}.
   */
  private applyReadOnly(clientId: string, baseDefinition: PromptFile): void {
    const stack = this.registry.frames(clientId);
    if (!stack[0]?.committed) return;
    let above: InlineProjectionReadOnlyState | undefined;
    for (const [index, frame] of stack.entries()) {
      const readOnly = frameReadOnlyState(stack, index, baseDefinition, above);
      if (readOnly) frame.readOnly = readOnly;
      else delete frame.readOnly;
      const parentContinued = frameParentContinued(
        stack,
        index,
        baseDefinition
      );
      if (parentContinued) frame.parentContinued = parentContinued;
      else delete frame.parentContinued;
      above = readOnly;
    }
  }

  private async chainCommit<T>(
    base: WorkflowLineageViewAddress | null,
    clientId: string,
    run: () => Promise<T>
  ): Promise<T> {
    const key = lineageKey(base, clientId);
    const previous = this.commitChains.get(key) ?? Promise.resolve();
    const next = previous.then(run);
    const settled = next.then(
      () => undefined,
      () => undefined
    );
    this.commitChains.set(key, settled);
    void settled.then(() => {
      if (this.commitChains.get(key) === settled) {
        this.commitChains.delete(key);
      }
    });
    return next;
  }
}
