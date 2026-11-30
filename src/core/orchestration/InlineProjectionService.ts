import { isDeepStrictEqual } from "util";
import type {
  AuthoredInlineWorkflowDefinition,
  InlinePath,
  InlinePathSegment,
  PromptFile,
  WorkflowLineageViewAddress,
  WorkflowViewAddress,
} from "../../types/CtrlYokeTypes";
import {
  INLINE_PROJECTION_COMMIT_FAILURE_REASONS,
  MESSAGE_TYPES,
  WORKFLOW_VIEW_ADDRESS_KIND,
  type InlineProjectionCommitFailureReason,
} from "../../types/DashboardConstants";
import type {
  InlineProjectionCommitFailedMessage,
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

function classifyCommitFailure(error: unknown): InlineProjectionCommitError {
  if (error instanceof InlineProjectionCommitError) return error;
  const message = getErrorMessage(error);
  return new InlineProjectionCommitError(
    /revision conflict/i.test(message)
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

function lineageKey(base: WorkflowLineageViewAddress): string {
  return describeViewAddress(base);
}

/**
 * Owns the sessions behind each client's projection frames and the one
 * authoritative commit (design §2). Every edit is staged on the session's
 * in-memory queue, serialized back to the authored shape, and committed as a
 * single wrapper replacement at the base; nothing is acknowledged until that
 * parent write succeeds.
 */
export class InlineProjectionService {
  /** Commits chained per base address; handlers may be fire-and-forget. */
  private readonly commitChains = new Map<string, Promise<void>>();

  constructor(
    private readonly registry: InlineProjectionRegistry,
    private readonly port: InlineProjectionServicePort
  ) {}

  hasFrames(clientId: string): boolean {
    return this.registry.hasFrames(clientId);
  }

  /** The client's innermost frame, if any. */
  topFrame(clientId: string): InlineProjectionFrame | undefined {
    return this.registry.top(clientId);
  }

  /**
   * Open an existing inline workflow step one level below `from`, which must
   * be the client's current address. Writes nothing.
   */
  async open(
    clientId: string,
    from: WorkflowViewAddress,
    segment: InlinePathSegment
  ): Promise<Extract<WorkflowViewAddress, { kind: "inline" }>> {
    const current = this.port.getViewAddress(clientId);
    if (!sameViewAddress(current, from)) {
      throw new Error(
        `Cannot open an inline workflow from ${describeViewAddress(from)}: ` +
          `this client is viewing ${describeViewAddress(current)}`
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
    return inlineFrameAddress(frame);
  }

  /**
   * Pop frames down to `toDepth`. The frame that becomes innermost is reloaded
   * from its parent, since edits made below it changed its definition.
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
   * {@link InlineProjectionCommitError} thrown.
   */
  async applyEdit<T>(
    clientId: string,
    mutation: WorkflowDefinitionMutation,
    edit: (queue: PromptQueue) => Promise<T>
  ): Promise<T> {
    const frame = this.requireTargetFrame(clientId, mutation.address);
    return this.chainCommit(frame.base, async () => {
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
      try {
        const definitionRevision = await this.port.commitWrapper({
          clientId,
          base: frame.base,
          inlinePath: frame.inlinePath,
          authored,
          expectedDefinitionRevision: mutation.expectedDefinitionRevision,
          expectedDescriptorRevision: mutation.expectedDescriptorRevision,
        });
        session.authoredBase = structuredClone(authored);
        session.baseRevision = definitionRevision;
        return result;
      } catch (error) {
        session.queue = createSessionQueue(staged);
        const failure = classifyCommitFailure(error);
        await this.reloadFrame(frame);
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
   * The client's innermost frame, provided `address` names it and the client
   * is still viewing it. A message sent before Back, or after another view
   * replaced the projection, is refused.
   */
  private requireTargetFrame(
    clientId: string,
    address: WorkflowViewAddress
  ): InlineProjectionFrame {
    const frame = this.registry.top(clientId);
    if (
      !frame ||
      !sameViewAddress(inlineFrameAddress(frame), address) ||
      !sameViewAddress(this.port.getViewAddress(clientId), address)
    ) {
      throw new Error(
        `${STALE_TARGET_MESSAGE} (targeted: ${describeViewAddress(address)}, ` +
          `viewing: ${describeViewAddress(this.port.getViewAddress(clientId))})`
      );
    }
    return frame;
  }

  /** Re-project a frame from its parent's current content; keeps it when the path no longer resolves. */
  private async reloadFrame(frame: InlineProjectionFrame): Promise<void> {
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
    base: WorkflowLineageViewAddress,
    run: () => Promise<T>
  ): Promise<T> {
    const key = lineageKey(base);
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
