import { isDeepStrictEqual } from "util";
import type {
  AuthoredInlineWorkflowDefinition,
  InlinePath,
  InlinePathSegment,
  InlinePendingWrapper,
  PromptFile,
  SubWorkflowStep,
  WorkflowLineageViewAddress,
  WorkflowViewAddress,
} from "../../types/CtrlYokeTypes";
import {
  INLINE_PROJECTION_COMMIT_FAILURE_REASONS,
  MESSAGE_TYPES,
  PROMPT_PROPERTIES,
  STEP_KEY_FORMAT,
  STEP_TYPES,
  WORKFLOW_VIEW_ADDRESS_KIND,
  type InlineProjectionCommitFailureReason,
} from "../../types/DashboardConstants";
import type {
  InlineProjectionCommitFailedMessage,
  InlineProjectionFramesCommittedMessage,
  WorkflowDefinitionMutation,
} from "../../types/WebviewMessageTypes";
import { getErrorMessage } from "../../utils/ErrorUtils";
import { Log } from "../../utils/Log";
import {
  describeViewAddress,
  sameViewAddress,
} from "../../utils/WorkflowViewAddress";
import {
  projectInlineDefinition,
  resolveInlinePath,
  toAuthoredInlineDefinition,
} from "../InlineProjection";
import { PromptQueue } from "../PromptQueue";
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
    ("afterIndex" in placement && Number.isInteger(placement.afterIndex))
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
  /** Commits chained per base address; handlers may be fire-and-forget. */
  private readonly commitChains = new Map<string, Promise<void>>();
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
    segment: InlinePathSegment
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
    const session = await this.loadSession(base, inlinePath);
    if (!session) {
      throw new Error(
        `Step ${segment} is not an inline workflow step in ${describeViewAddress(from)}`
      );
    }
    const frame: InlineProjectionFrame = {
      base,
      inlinePath,
      committed: true,
      session,
    };
    this.registry.push(clientId, frame);
    Log.debug(
      `[InlineProjectionService] client=${clientId.slice(0, 12)} opened ${describeViewAddress(inlineFrameAddress(frame))}`
    );
    return inlineFrameAddress(frame)!;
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
    pending: InlinePendingWrapper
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
    const placeholder = `${STEP_KEY_FORMAT.PENDING_PREFIX}${++this.pendingSequence}`;
    const frame: InlineProjectionFrame = {
      base: parent ? parent.base : (from as WorkflowLineageViewAddress | null),
      inlinePath: parent ? [...parent.inlinePath, placeholder] : [placeholder],
      committed: false,
      pending: structuredClone(pending),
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
    return inlineFrameAddress(frame);
  }

  /**
   * Pop frames down to `toDepth`. The frame that becomes innermost is reloaded
   * from its parent, since edits made below it changed its definition. An
   * uncommitted frame is simply dropped: it never wrote anything.
   */
  async close(
    clientId: string,
    toDepth: number
  ): Promise<WorkflowViewAddress | null> {
    const address = this.registry.popTo(clientId, toDepth);
    const top = this.registry.top(clientId);
    if (top) {
      await this.reloadFrame(top);
    }
    return address;
  }

  /** Discard a client's frames before its view moves elsewhere. */
  clear(clientId: string): void {
    this.registry.clear(clientId);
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
      const session = frame.session;
      const staged = currentProjection(session.queue);
      let result: T;
      try {
        result = await edit(session.queue);
      } catch (error) {
        session.queue = createSessionQueue(staged);
        throw error;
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
          session.authoredBase = structuredClone(authored);
          session.baseRevision = definitionRevision;
        } else {
          await this.commitUncommittedChain(clientId, authored, expected);
        }
        return result;
      } catch (error) {
        session.queue = createSessionQueue(staged);
        const failure = classifyCommitFailure(error);
        // Every committed frame of the stack is re-projected: the refused edit
        // may have been based on a stale ancestor session (an uncommitted
        // frame's first edit writes through its committed parent).
        for (const open of this.registry.frames(clientId)) {
          await this.reloadFrame(open);
        }
        Log.warn(
          `[InlineProjectionService] commit to ${describeViewAddress(frame.base)} refused (${failure.reason}): ${failure.message}`
        );
        const message: InlineProjectionCommitFailedMessage = {
          type: MESSAGE_TYPES.INLINE_PROJECTION_COMMIT_FAILED,
          reason: failure.reason,
          error: failure.message,
          address: inlineFrameAddress(frame),
        };
        this.port.sendToClient(clientId, message);
        throw failure;
      }
    });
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
      frame.session.authoredBase = structuredClone(definitions[level]);
      frame.session.baseRevision = definitionRevision;
      if (level < chain.length - 1) {
        frame.session.queue = createSessionQueue(
          projectInlineDefinition(definitions[level])
        );
      }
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
      if ("finalStep" in placement) {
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
      if (!("finalStep" in placement)) {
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
      parent.session.authoredBase = structuredClone(authored);
      parent.session.baseRevision = definitionRevision;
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

  /** Re-project a frame from its parent's current content; keeps it when the path no longer resolves. */
  private async reloadFrame(frame: InlineProjectionFrame): Promise<void> {
    // An uncommitted frame has no parent copy to reload.
    if (!frame.committed || !frame.base) return;
    try {
      const session = await this.loadSession(frame.base, frame.inlinePath);
      if (session) {
        frame.session = session;
      }
    } catch (error) {
      Log.warn(
        `[InlineProjectionService] could not reload ${describeViewAddress(inlineFrameAddress(frame))}: ${getErrorMessage(error)}`
      );
    }
  }

  private async loadSession(
    base: WorkflowLineageViewAddress,
    inlinePath: InlinePath
  ): Promise<InlineProjectionSession | undefined> {
    const { definition, definitionRevision } =
      await this.port.readBaseDefinition(base);
    const wrapper = resolveInlinePath(definition, inlinePath);
    if (!wrapper || typeof wrapper.workflow === "string") return undefined;
    const authoredBase = structuredClone(wrapper.workflow);
    return {
      queue: createSessionQueue(projectInlineDefinition(authoredBase)),
      authoredBase,
      baseRevision: definitionRevision,
    };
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
