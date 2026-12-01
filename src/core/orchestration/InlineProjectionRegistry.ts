import type {
  AuthoredInlineWorkflowDefinition,
  InlinePath,
  InlinePendingWrapper,
  WorkflowLineageViewAddress,
  WorkflowViewAddress,
} from "../../types/CtrlYokeTypes";
import { WORKFLOW_VIEW_ADDRESS_KIND } from "../../types/DashboardConstants";
import { sameViewAddress } from "../../utils/WorkflowViewAddress";
import type { PromptQueue } from "../PromptQueue";
import type { InlineProjectionReadOnlyState } from "../../types/WebviewMessageTypes";
import type { LevelTopology } from "./InlineProjectionResolution";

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
  /**
   * The queue topology this level had when last loaded or committed: what a
   * deeper frame's positional segment is checked against on re-resolution.
   */
  topology?: LevelTopology;
}

/**
 * One level of a client's projection stack, outermost first.
 *
 * Uncommitted frames (opened with `pending`) are always a suffix of the stack:
 * the first edit commits every one of them, and a frame below the edited one
 * cannot be open. The service owns the mutable fields and updates them when a
 * first edit writes the chain.
 */
export interface InlineProjectionFrame {
  /** The draft/run the chain hangs from; null under a new workflow that has no working file yet. */
  base: WorkflowLineageViewAddress | null;
  /** An uncommitted frame's last segment is a placeholder until its wrapper is written. */
  inlinePath: InlinePath;
  /** Whether the wrapper exists in the parent. */
  committed: boolean;
  /** The step-editor wrapper an uncommitted frame will be written as. */
  pending?: InlinePendingWrapper;
  /**
   * For a stack with no base: the instance the client was viewing when it was
   * opened. A stack under an unaddressed workflow lives only while the client
   * still views that same instance with no address.
   */
  unaddressedViewerId?: string | null;
  session: InlineProjectionSession;
  /** Breadcrumb text: the wrapper's name, else its position (design §1). */
  label?: string;
  /** Set on every frame once the level-1 wrapper has started (design §3). */
  readOnly?: InlineProjectionReadOnlyState;
  /**
   * On the outermost frame only: the last view published to the client, so a
   * re-resolution that changed nothing it shows publishes nothing.
   */
  publishedView?: string;
}

type InlineViewAddress = Extract<WorkflowViewAddress, { kind: "inline" }>;

/**
 * The INLINE view address a frame stands for, or null while the frame hangs
 * from an unaddressed workflow (the client's address stays null then).
 */
export function inlineFrameAddress(
  frame: Pick<InlineProjectionFrame, "base" | "inlinePath">
): InlineViewAddress | null {
  if (!frame.base) return null;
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
  /** The instance the client currently views, or null. */
  getViewedWorkflowId(clientId: string): string | null;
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

  /** Every client whose live stack hangs from a committed base, with its frames. */
  liveStacks(): Array<[string, readonly InlineProjectionFrame[]]> {
    const live: Array<[string, readonly InlineProjectionFrame[]]> = [];
    for (const clientId of [...this.stacks.keys()]) {
      const stack = this.liveStack(clientId);
      if (stack) live.push([clientId, stack]);
    }
    return live;
  }

  hasFrames(clientId: string): boolean {
    return this.liveStack(clientId) !== undefined;
  }

  private liveStack(clientId: string): InlineProjectionFrame[] | undefined {
    const stack = this.stacks.get(clientId);
    const top = stack?.[stack.length - 1];
    if (!top) return undefined;
    if (!this.isLive(clientId, top)) {
      this.removeStack(clientId);
      return undefined;
    }
    return stack;
  }

  private isLive(clientId: string, top: InlineProjectionFrame): boolean {
    const current = this.port.getViewAddress(clientId);
    const expected = inlineFrameAddress(top);
    if (expected) return sameViewAddress(current, expected);
    return (
      current === null &&
      this.port.getViewedWorkflowId(clientId) === top.unaddressedViewerId
    );
  }

  /** Push one frame and point the client's view at it. */
  push(clientId: string, frame: InlineProjectionFrame): void {
    const stack = this.liveStack(clientId) ?? [];
    if (!frame.base) {
      frame.unaddressedViewerId =
        stack[0]?.unaddressedViewerId ??
        this.port.getViewedWorkflowId(clientId);
    }
    stack.push(frame);
    this.stacks.set(clientId, stack);
    const address = inlineFrameAddress(frame);
    // Under an unaddressed workflow the address stays null.
    if (address) this.port.setViewAddress(clientId, address);
  }

  /**
   * Re-install a stack after a first edit wrote its chain: the frames now have
   * a base and real path segments, and the client's address moves to the
   * innermost one. The address was possibly moved meanwhile (a new workflow's
   * first write adopts its lineage), so the stack is set unconditionally.
   */
  reinstall(clientId: string, stack: InlineProjectionFrame[]): void {
    const top = stack[stack.length - 1];
    if (!top) {
      this.removeStack(clientId);
      return;
    }
    for (const frame of stack) delete frame.unaddressedViewerId;
    this.stacks.set(clientId, stack);
    const address = inlineFrameAddress(top);
    if (address) this.port.setViewAddress(clientId, address);
  }

  /**
   * Pop frames until `toDepth` remain, then point the client's view at the new
   * innermost frame, or at the base once none remain. Returns the new address,
   * or null when the client had no frames (its address is left alone).
   */
  popTo(clientId: string, toDepth: number): WorkflowViewAddress | null {
    // Popping the last frame of an unaddressed chain leaves the address null.
    const stack = this.liveStack(clientId);
    if (!stack) return null;
    const base = stack[0].base;
    stack.length = Math.max(0, Math.min(toDepth, stack.length));
    const top = stack[stack.length - 1];
    if (!top) this.removeStack(clientId);
    const address = top ? inlineFrameAddress(top) : base;
    if (address) this.port.setViewAddress(clientId, address);
    return address;
  }

  /**
   * Discard a client's frames without moving its address, for a caller that is
   * about to point the client somewhere else (switching workflows).
   */
  clear(clientId: string): void {
    this.removeStack(clientId);
  }

  /** The client disconnected: nothing it had open survives (§1). */
  dropClient(clientId: string): void {
    this.removeStack(clientId);
  }

  private removeStack(clientId: string): void {
    const base = this.stacks.get(clientId)?.[0]?.base;
    this.stacks.delete(clientId);
    const address = this.port.getViewAddress(clientId);
    if (address?.kind === WORKFLOW_VIEW_ADDRESS_KIND.INLINE) {
      this.port.setViewAddress(clientId, base ?? address.base);
    }
  }
}
