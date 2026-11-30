import type {
  AuthoredInlineWorkflowDefinition,
  InlinePath,
  WorkflowLineageViewAddress,
  WorkflowViewAddress,
} from "../../types/CtrlYokeTypes";
import { WORKFLOW_VIEW_ADDRESS_KIND } from "../../types/DashboardConstants";
import { sameViewAddress } from "../../utils/WorkflowViewAddress";
import type { PromptQueue } from "../PromptQueue";

/**
 * The in-memory editing state behind one projection frame (design §2). The
 * queue has no working file, so edits reuse every queue rule and persist
 * nothing; the parent is the only durable copy.
 */
export interface InlineProjectionSession {
  /** The projected definition being edited; never backed by a file. */
  queue: PromptQueue;
  /** The authored subtree the queue was projected from (the serializer's shape hint). */
  authoredBase: AuthoredInlineWorkflowDefinition;
  /** The base definition's revision when this session was last loaded or committed. */
  baseRevision: number;
}

/** One level of a client's projection stack, outermost first. */
export interface InlineProjectionFrame {
  readonly base: WorkflowLineageViewAddress;
  readonly inlinePath: InlinePath;
  /**
   * Whether the wrapper exists in the parent. Always true until lazy creation
   * (an uncommitted frame opened from a step-editor draft) lands.
   */
  readonly committed: boolean;
  session: InlineProjectionSession;
}

/** The INLINE view address a frame stands for. */
export function inlineFrameAddress(
  frame: Pick<InlineProjectionFrame, "base" | "inlinePath">
): Extract<WorkflowViewAddress, { kind: "inline" }> {
  return {
    workflowKey: frame.base.workflowKey,
    kind: WORKFLOW_VIEW_ADDRESS_KIND.INLINE,
    base: frame.base,
    inlinePath: frame.inlinePath,
  };
}

export interface InlineProjectionRegistryPort {
  /** The client's current view address (the instance registry's map is authoritative). */
  getViewAddress(clientId: string): WorkflowViewAddress | null;
  /** Move a client's view address. */
  setViewAddress(clientId: string, address: WorkflowViewAddress): void;
}

/**
 * Per-client projection stacks (design §1, "Per-client navigation state").
 * While a client has frames, its view address is the INLINE address of the
 * innermost frame; closing the last frame returns it to the base. The client's
 * bound instance never moves: it stays the parent's.
 *
 * A stack lives only while the client's address is its innermost frame. Any
 * other writer that moves the address (switching workflows, a draft promoted
 * under the client, a trashed lineage) leaves the stack stale, and it is
 * discarded the next time it is read, so a projection can never outlive the
 * view that showed it.
 */
export class InlineProjectionRegistry {
  private readonly stacks = new Map<string, InlineProjectionFrame[]>();

  constructor(private readonly port: InlineProjectionRegistryPort) {}

  frames(clientId: string): readonly InlineProjectionFrame[] {
    return this.liveStack(clientId) ?? [];
  }

  top(clientId: string): InlineProjectionFrame | undefined {
    const stack = this.liveStack(clientId);
    return stack?.[stack.length - 1];
  }

  hasFrames(clientId: string): boolean {
    return this.liveStack(clientId) !== undefined;
  }

  private liveStack(clientId: string): InlineProjectionFrame[] | undefined {
    const stack = this.stacks.get(clientId);
    const top = stack?.[stack.length - 1];
    if (!top) return undefined;
    if (
      !sameViewAddress(
        this.port.getViewAddress(clientId),
        inlineFrameAddress(top)
      )
    ) {
      this.stacks.delete(clientId);
      return undefined;
    }
    return stack;
  }

  /** Push one frame and point the client's view at it. */
  push(clientId: string, frame: InlineProjectionFrame): void {
    const stack = this.liveStack(clientId) ?? [];
    stack.push(frame);
    this.stacks.set(clientId, stack);
    this.port.setViewAddress(clientId, inlineFrameAddress(frame));
  }

  /**
   * Pop frames until `toDepth` remain, then point the client's view at the new
   * innermost frame, or at the base once none remain. Returns the new address,
   * or null when the client had no frames (its address is left alone).
   */
  popTo(clientId: string, toDepth: number): WorkflowViewAddress | null {
    const stack = this.liveStack(clientId);
    if (!stack) return null;
    const base = stack[0].base;
    stack.length = Math.max(0, Math.min(toDepth, stack.length));
    const top = stack[stack.length - 1];
    if (!top) this.stacks.delete(clientId);
    const address = top ? inlineFrameAddress(top) : base;
    this.port.setViewAddress(clientId, address);
    return address;
  }

  /**
   * Discard a client's frames without moving its address, for a caller that is
   * about to point the client somewhere else (switching workflows).
   */
  clear(clientId: string): void {
    this.stacks.delete(clientId);
  }

  /** The client disconnected: nothing it had open survives (§1). */
  dropClient(clientId: string): void {
    this.stacks.delete(clientId);
  }
}
