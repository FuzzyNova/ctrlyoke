/**
 * Nesting of child lineages under their parents in the workflow dropdown, and
 * the state a parent's row inherits from its descendants (I13).
 *
 * The host sends one flat list in which a child row carries `parentLineage`
 * (only while its parent exists), so single-row pushes keep working. This
 * module is the one place that turns that list into a tree. Dependency-free so
 * the webview imports it through `@root/utils`.
 */
import {
  ACTIVE_EXECUTION_STATES,
  EXECUTION_STATES,
} from "../types/DashboardConstants";
import type { ExecutionState } from "../types/DashboardConstants";
import type { WorkflowKey } from "../types/CtrlYokeTypes";

/** The slice of a recent-workflow row the tree needs. */
export interface RecentWorkflowTreeNode {
  address: { workflowKey: WorkflowKey };
  executionState: string;
  lastModifiedAt?: number;
  parentLineage?: { workflowKey: WorkflowKey };
}

export interface RecentWorkflowTree<T extends RecentWorkflowTreeNode> {
  /** Rows shown at the top level: not children, or children whose parent is absent. */
  topLevel: T[];
  /** Direct children per parent, live ones first, then most recently modified. */
  childrenOf: ReadonlyMap<WorkflowKey, readonly T[]>;
}

function isLive(state: string): boolean {
  return ACTIVE_EXECUTION_STATES.has(state as ExecutionState);
}

/** Live children first, then most recently modified. */
function compareChildren(a: RecentWorkflowTreeNode, b: RecentWorkflowTreeNode) {
  return (
    Number(isLive(b.executionState)) - Number(isLive(a.executionState)) ||
    (b.lastModifiedAt ?? 0) - (a.lastModifiedAt ?? 0)
  );
}

export function buildRecentWorkflowTree<T extends RecentWorkflowTreeNode>(
  entries: readonly T[]
): RecentWorkflowTree<T> {
  const keys = new Set(entries.map((entry) => entry.address.workflowKey));
  const topLevel: T[] = [];
  const childrenOf = new Map<WorkflowKey, T[]>();
  for (const entry of entries) {
    const parentKey = entry.parentLineage?.workflowKey;
    // A child whose parent is not in the list is never hidden.
    if (parentKey === undefined || !keys.has(parentKey)) {
      topLevel.push(entry);
      continue;
    }
    const siblings = childrenOf.get(parentKey) ?? [];
    siblings.push(entry);
    childrenOf.set(parentKey, siblings);
  }
  for (const siblings of childrenOf.values()) {
    siblings.sort(compareChildren);
  }
  return { topLevel, childrenOf };
}

/** Every descendant of `workflowKey`, nearest first; cycle-safe. */
export function collectDescendants<T extends RecentWorkflowTreeNode>(
  childrenOf: ReadonlyMap<WorkflowKey, readonly T[]>,
  workflowKey: WorkflowKey
): T[] {
  const seen = new Set<WorkflowKey>([workflowKey]);
  const result: T[] = [];
  const queue: WorkflowKey[] = [workflowKey];
  while (queue.length > 0) {
    for (const child of childrenOf.get(queue.shift()!) ?? []) {
      const key = child.address.workflowKey;
      if (seen.has(key)) continue;
      seen.add(key);
      result.push(child);
      queue.push(key);
    }
  }
  return result;
}

/**
 * How urgently a descendant's state wants the user, highest first: waiting on
 * an interactive terminal, failed, paused, then running. Anything else is
 * quiet history and is not bubbled up.
 */
const TERMINAL_RANK = 4;
const STATE_ATTENTION_RANK: Readonly<Record<string, number>> = {
  [EXECUTION_STATES.ERROR]: 3,
  [EXECUTION_STATES.PAUSED]: 2,
  [EXECUTION_STATES.PAUSING]: 1,
  [EXECUTION_STATES.RUNNING]: 1,
  [EXECUTION_STATES.CANCELLING]: 1,
};

export interface BubbledChildState<T extends RecentWorkflowTreeNode> {
  /** The most urgent descendant's own state. */
  state: string;
  /** That descendant is waiting on an interactive terminal. */
  waitingOnTerminal: boolean;
  /** The descendant that earned the badge, so the row can name it. */
  source: T;
}

/** The most urgent state among all descendants, or undefined when none needs attention. */
export function bubbledChildState<T extends RecentWorkflowTreeNode>(
  childrenOf: ReadonlyMap<WorkflowKey, readonly T[]>,
  workflowKey: WorkflowKey,
  hasActiveTerminal: (entry: T) => boolean = () => false
): BubbledChildState<T> | undefined {
  let best: { rank: number; node: T; terminal: boolean } | undefined;
  for (const node of collectDescendants(childrenOf, workflowKey)) {
    const terminal = hasActiveTerminal(node);
    const rank = terminal
      ? TERMINAL_RANK
      : (STATE_ATTENTION_RANK[node.executionState] ?? 0);
    if (rank > 0 && (!best || rank > best.rank)) {
      best = { rank, node, terminal };
    }
  }
  return best
    ? {
        state: best.node.executionState,
        waitingOnTerminal: best.terminal,
        source: best.node,
      }
    : undefined;
}
