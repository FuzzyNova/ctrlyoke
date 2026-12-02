import { isDeepStrictEqual } from "util";
import {
  childRunAddressOf,
  latestChildPass,
} from "../../utils/ChildRunIdentity";
import type {
  AuthoredInlineWorkflowDefinition,
  InlinePath,
  InlinePathSegment,
  InlinePendingWrapper,
  PromptFile,
  RunRef,
  SubWorkflowStep,
  WorkflowKey,
  SubWorkflowRuntimeMetadata,
  WorkflowLineageViewAddress,
  WorkflowViewAddress,
} from "../../types/CtrlYokeTypes";
import {
  INLINE_PROJECTION_COMMIT_FAILURE_REASONS,
  INLINE_PROJECTION_NOTICES,
  MESSAGE_TYPES,
  NODE_ERROR_CODES,
  PROMPT_PROPERTIES,
  STEP_KEY_FORMAT,
  STEP_TYPES,
  WORKFLOW_VIEW_ADDRESS_KIND,
  type InlineProjectionCommitFailureReason,
} from "../../types/DashboardConstants";
import type {
  InlineProjectionAncestorDefinition,
  InlineProjectionCommitFailedMessage,
  InlineProjectionFramesCommittedMessage,
  InlineProjectionInheritedLayer,
  InlineProjectionReadOnlyState,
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
  computeInlineInheritedLayer,
} from "../InlineInheritedLayer";
import {
  projectInlineDefinition,
  resolveInlinePath,
  resolveInlineWrapper,
  toAuthoredInlineDefinition,
} from "../InlineProjection";
import {
  launchedChildRun,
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
import { layerInlineRoot } from "../../utils/InlineSubWorkflowMaterializer";
import { RevisionConflictError } from "./RevisionPrecondition";
import { positionalStepIds } from "../StepIdentity";
import { sanitizeClipboardWorkflowStep } from "../WorkflowStepSanitizer";
import {
  inlineFrameAddress,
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
  expectedDefinitionRevision: number;
  expectedDescriptorRevision: number;
}

export interface InlineNewWrapperResult {
  base: WorkflowLineageViewAddress;
  definitionRevision: number;
  /** The wrapper's `stepId` (or `finalStep`) in the written definition. */
  segment: InlinePathSegment;
}

export interface InlineProjectionServicePort {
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
  readBaseRevisions(
    base: WorkflowLineageViewAddress
  ): Promise<{ definitionRevision: number; descriptorRevision: number }>;
  /** A lineage descriptor's `childLineages` index (step key → child lineage). */
  readChildLineages(
    workflowKey: WorkflowKey
  ): Promise<Readonly<Record<string, WorkflowKey>> | undefined>;
  /** A run's working file, to follow a child-run link one level deeper. */
  readRunDefinition(
    workflowKey: WorkflowKey,
    runRef: RunRef
  ): Promise<PromptFile>;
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

/**
 * A session after its definition was written: re-projected from what was
 * committed, so its step keys are the canonical positional ones a deeper
 * frame's segment is resolved by, and its topology is current.
 */
function adoptCommitted(
  session: InlineProjectionSession,
  authored: AuthoredInlineWorkflowDefinition,
  definitionRevision: number
): void {
  const projection = projectInlineDefinition(authored);
  session.queue = createSessionQueue(projection);
  session.authoredBase = structuredClone(authored);
  session.baseRevision = definitionRevision;
  session.topology = levelTopology(projection);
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

type InlineViewAddress = Extract<WorkflowViewAddress, { kind: "inline" }>;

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

  constructor(
    private readonly registry: InlineProjectionRegistry,
    private readonly port: InlineProjectionServicePort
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

  /** The client's whole stack, outermost first (empty: none). */
  frames(clientId: string): readonly InlineProjectionFrame[] {
    return this.registry.frames(clientId);
  }

  /** The client's innermost frame, if any. */
  topFrame(clientId: string): InlineProjectionFrame | undefined {
    return this.registry.top(clientId);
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
    reply?: (message: unknown) => void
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
    const loaded = await this.loadSession(base, inlinePath);
    if (!loaded) {
      throw new Error(
        `Step ${segment} is not an inline workflow step in ${describeViewAddress(from)}`
      );
    }
    const frame: InlineProjectionFrame = {
      base,
      inlinePath,
      committed: true,
      session: loaded.session,
      label: loaded.label,
    };
    this.registry.push(clientId, frame);
    Log.debug(
      `[InlineProjectionService] client=${clientId.slice(0, 12)} opened ${describeViewAddress(inlineFrameAddress(frame))}`
    );
    // Frozen by its level-1 wrapper; a deeper frame links one run deeper.
    await this.applyReadOnly(clientId, base, loaded.baseDefinition);
    await this.publishView(clientId, { reply, force: true });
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
      if (!resolveInlinePath(definition, address.inlinePath)) return false;
    } catch (error) {
      Log.debug(
        `[InlineProjectionService] not restoring ${describeViewAddress(address)}: ${getErrorMessage(error)}`
      );
      return false;
    }
    let from: WorkflowViewAddress = address.base;
    try {
      for (const segment of address.inlinePath) {
        from = await this.open(clientId, from, segment, reply);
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
    const left: InlineProjectionViewMessage = {
      ...emptyView(base),
      address: null,
      leftForSwitch: true,
    };
    send(left);
  }

  /** The lineage the client's open projection belongs to, if any. */
  baseWorkflowKey(clientId: string): WorkflowKey | null {
    return this.registry.frames(clientId)[0]?.base?.workflowKey ?? null;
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
    edit: (queue: PromptQueue) => Promise<T>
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
      const session = frame.session;
      const staged = currentProjection(session.queue);
      let result: T;
      try {
        result = await edit(session.queue);
      } catch (error) {
        session.queue = createSessionQueue(staged);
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
        session.queue = createSessionQueue(staged);
        throw new Error(limitMessage);
      }
      const authored = toAuthoredInlineDefinition(
        currentProjection(session.queue),
        session.authoredBase
      );
      if (isDeepStrictEqual(authored, session.authoredBase)) {
        return result;
      }
      const expected = {
        expectedDefinitionRevision: mutation?.expectedDefinitionRevision ?? 0,
        expectedDescriptorRevision: mutation?.expectedDescriptorRevision ?? 0,
      };
      try {
        if (frame.committed) {
          const definitionRevision = await this.port.commitWrapper({
            clientId,
            base: frame.base!,
            inlinePath: frame.inlinePath,
            authored,
            ...expected,
            // The session is what the edit was staged on, so the write must be
            // based on the revision it was projected from, not the one the
            // client was last sent: another session's commit moves that on.
            expectedDefinitionRevision: session.baseRevision,
          });
          adoptCommitted(session, authored, definitionRevision);
        } else {
          await this.commitUncommittedChain(clientId, authored, expected);
        }
      } catch (error) {
        session.queue = createSessionQueue(staged);
        const failure = classifyCommitFailure(error);
        Log.warn(
          `[InlineProjectionService] commit to ${describeViewAddress(frame.base)} refused (${failure.reason}): ${failure.message}`
        );
        this.sendCommitFailed(clientId, frame, failure);
        // Every committed frame of the stack is re-resolved: the refused edit
        // may have been based on a stale ancestor session (an uncommitted
        // frame's first edit writes through its committed parent), the wrapper
        // may have started (read-only) or gone (its frames close).
        await this.reresolveClient(clientId, { force: true });
        throw failure;
      }
      await this.publishView(clientId, { force: true, withAncestors: true });
      if (frame.base) this.refreshLinkedViewers(frame.base, clientId);
      return result;
    });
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
    }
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
      definitions[level] = wrapped.definition;
      nestedSegments[level] = wrapped.segment;
    }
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
        expected
      ));
    } else {
      ({ base, segment, definitionRevision } = await this.port.commitNewWrapper(
        {
          clientId,
          base: chain[0].base,
          wrapper: outerWrapper,
          placement: outerPending.placement,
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
    }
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
      const projection = currentProjection(queue);
      const authored = toAuthoredInlineDefinition(
        projection,
        parent.session.authoredBase
      );
      let segment: InlinePathSegment = STEP_KEY_FORMAT.FINAL_STEP;
      if ("replaceSegment" in placement) {
        segment = placement.replaceSegment;
      } else if (!("finalStep" in placement)) {
        const index = queue
          .getState()
          .steps.findIndex((step) => !knownIds.has(step._runtime?.stepId));
        segment = projectInlineDefinition(authored).steps?.[index]?._runtime
          ?.stepId as InlinePathSegment;
      }
      const base = parent.base!;
      const definitionRevision = await this.port.commitWrapper({
        clientId,
        base,
        inlinePath: parent.inlinePath,
        authored,
        ...expected,
        // As in `applyEdit`: based on what the parent's session holds.
        expectedDefinitionRevision: parent.session.baseRevision,
      });
      adoptCommitted(parent.session, authored, definitionRevision);
      return { base, segment, definitionRevision };
    } catch (error) {
      parent.session.queue = createSessionQueue(staged);
      throw error;
    }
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

  private async loadSession(
    base: WorkflowLineageViewAddress,
    inlinePath: InlinePath
  ): Promise<
    | {
        session: InlineProjectionSession;
        label: string;
        baseDefinition: PromptFile;
      }
    | undefined
  > {
    const { definition, definitionRevision } =
      await this.port.readBaseDefinition(base);
    const parentPath = inlinePath.slice(0, -1);
    const parentWrapper =
      parentPath.length > 0
        ? resolveInlinePath(definition, parentPath)
        : undefined;
    if (parentPath.length > 0 && !parentWrapper) return undefined;
    const parent = parentWrapper
      ? projectInlineDefinition(
          parentWrapper.workflow as AuthoredInlineWorkflowDefinition
        )
      : definition;
    const segment = inlinePath[inlinePath.length - 1];
    const wrapper = resolveInlineWrapper(parent, segment);
    if (!wrapper || typeof wrapper.workflow === "string") return undefined;
    return {
      session: freshSession(wrapper.workflow, definitionRevision),
      label: wrapperLabel(parent, segment),
      baseDefinition: definition,
    };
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
        if (!wrapper) return undefined;
        parent = projectInlineDefinition(
          wrapper.workflow as AuthoredInlineWorkflowDefinition
        );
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

  /** The client's view; with no frames, the now-empty view of `closedBase`. */
  async buildView(
    clientId: string,
    closedBase: WorkflowLineageViewAddress | null = null
  ): Promise<InlineProjectionViewMessage> {
    const stack = this.registry.frames(clientId);
    const top = stack[stack.length - 1];
    if (!top) return emptyView(closedBase);
    const base = stack[0].base;
    const view: InlineProjectionViewMessage = {
      type: MESSAGE_TYPES.INLINE_PROJECTION_VIEW,
      frames: stack.map((frame, index): InlineProjectionViewFrame => ({
        depth: index + 1,
        address: frame.committed ? inlineFrameAddress(frame) : null,
        committed: frame.committed,
        ...(frame.committed ? {} : { pending: true as const }),
        label: frame.label ?? frame.inlinePath[frame.inlinePath.length - 1],
        summary: summarizeAuthoredInline(frame.session.authoredBase),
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
      } catch (error) {
        Log.debug(
          `[InlineProjectionService] no revisions for ${describeViewAddress(base)}: ${getErrorMessage(error)}`
        );
      }
    }
    const inheritedLayer = await this.inheritedLayer(clientId);
    if (inheritedLayer) view.inheritedLayer = inheritedLayer;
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
    if (base) {
      try {
        topLevelRoot = authoredWorkingRoot(
          (await this.port.readBaseDefinition(base)).definition
        );
      } catch (error) {
        Log.debug(
          `[InlineProjectionService] no base root for ${describeViewAddress(base)}: ${getErrorMessage(error)}`
        );
      }
    }
    return computeInlineInheritedLayer(
      topLevelRoot,
      stack.map((frame) => frame.session.authoredBase)
    );
  }

  /** Materialize the live projection through the same root layers as launch. */
  async materializedPreviewDefinition(
    clientId: string
  ): Promise<PromptFile | undefined> {
    const stack = this.registry.frames(clientId);
    if (!stack.length) return undefined;
    const base = stack[0].base;
    let effective: PromptFile = base
      ? authoredWorkingRoot(
          (await this.port.readBaseDefinition(base)).definition
        )
      : { steps: [] };
    for (const frame of stack) {
      effective = layerInlineRoot(
        effective,
        currentProjection(frame.session.queue)
      );
    }
    return effective;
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
      const wrapper = resolveInlineWrapper(parent, segment);
      if (!wrapper) {
        notice = INLINE_PROJECTION_NOTICES.WRAPPER_REMOVED;
        break;
      }
      const authored = wrapper.workflow as AuthoredInlineWorkflowDefinition;
      frame.label = wrapperLabel(parent, segment);
      if (isDeepStrictEqual(authored, frame.session.authoredBase)) {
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
      valid = index + 1;
    }
    if (notice !== undefined) {
      this.registry.popTo(clientId, valid);
      Log.info(
        `[InlineProjectionService] closed client=${clientId.slice(0, 12)}'s inline workflows below depth ${valid} under ${describeViewAddress(base)}: ${notice}`
      );
    }
    if (valid > 0) await this.applyReadOnly(clientId, base, definition);
    await this.publishView(clientId, {
      ...options,
      ...(notice !== undefined ? { notice } : {}),
      closedBase: base,
    });
  }

  /**
   * Freeze or thaw every frame of the stack by its level-1 wrapper (design
   * §3): once that step has started, nothing below it may change. The banner
   * links to the exact run executing the innermost frame's definition, when
   * one was launched.
   */
  private async applyReadOnly(
    clientId: string,
    base: WorkflowLineageViewAddress,
    baseDefinition: PromptFile
  ): Promise<void> {
    const stack = this.registry.frames(clientId);
    const level1 = stack[0];
    if (!level1?.committed) return;
    const wrapper = stepAtSegment(baseDefinition, level1.inlinePath[0]);
    let readOnly: InlineProjectionReadOnlyState | undefined;
    if (wrapper && wrapperReadOnlyState(wrapper, undefined)) {
      const committed = stack.filter((frame) => frame.committed);
      const deepest = committed[committed.length - 1];
      const childRun = await this.resolveChildRunLink(
        base,
        baseDefinition,
        deepest.inlinePath
      );
      readOnly = wrapperReadOnlyState(wrapper, childRun);
    }
    for (const frame of stack) {
      if (readOnly) frame.readOnly = readOnly;
      else delete frame.readOnly;
    }
  }

  /**
   * The run that executes the definition at the end of `path`: the level-1
   * wrapper's child run, then, level by level, the run each nested wrapper
   * launched inside it. Stops at the first level that launched no run.
   */
  private async resolveChildRunLink(
    base: WorkflowLineageViewAddress,
    baseDefinition: PromptFile,
    path: InlinePath
  ): Promise<InlineProjectionReadOnlyState["childRun"] | undefined> {
    let link = await this.childRunOf(
      base,
      path[0],
      stepAtSegment(baseDefinition, path[0])
    );
    if (!link) return undefined;
    for (const segment of path.slice(1)) {
      // A relocated child's definition is read through its own address, which
      // this resolver cannot do yet: its link stops at that level.
      if (link.child) break;
      let childDefinition: PromptFile;
      try {
        childDefinition = await this.port.readRunDefinition(
          link.workflowKey,
          link.runRef
        );
      } catch {
        break;
      }
      const next = await this.childRunOf(
        {
          workflowKey: link.workflowKey,
          kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
          runRef: link.runRef,
        },
        segment,
        stepAtSegment(childDefinition, segment)
      );
      if (!next) break;
      link = next;
    }
    return link;
  }

  /**
   * The child run a step launched: its `_runtime` records the run, and its
   * lineage comes from there or from the parent descriptor's `childLineages`.
   * A relocated child (a recorded `childRun`) is a child address under the
   * parent run, which only a run base can name.
   */
  private async childRunOf(
    parent: WorkflowLineageViewAddress,
    stepKey: string,
    step: Parameters<typeof launchedChildRun>[0]
  ): Promise<InlineProjectionReadOnlyState["childRun"] | undefined> {
    if (parent.kind === WORKFLOW_VIEW_ADDRESS_KIND.RUN) {
      const runtime = step?._runtime as SubWorkflowRuntimeMetadata | undefined;
      // The finalStep slot records one child per pass; the link names the latest.
      const recorded = childRunAddressOf(
        runtime,
        { workflowKey: parent.workflowKey, runRef: parent.runRef },
        stepKey === STEP_KEY_FORMAT.FINAL_STEP
          ? latestChildPass(runtime)
          : undefined
      );
      if (recorded?.child) {
        return {
          workflowKey: recorded.workflowKey,
          runRef: recorded.runRef,
          child: recorded.child,
        };
      }
    }
    const launched = launchedChildRun(step);
    if (!launched) return undefined;
    let workflowKey = launched.workflowKey;
    if (!workflowKey) {
      try {
        workflowKey = (await this.port.readChildLineages(parent.workflowKey))?.[
          stepKey
        ];
      } catch {
        workflowKey = undefined;
      }
    }
    return workflowKey ? { workflowKey, runRef: launched.runRef } : undefined;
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
