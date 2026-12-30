import { useShallow } from "zustand/react/shallow";
import { useIsViewingInlineProjection } from "../../hooks/useIsViewingInlineProjection";
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useWorkflowStore, type WorkflowStep } from "@store/workflowStore";
import {
  getStepType,
  isPromptStep,
  isSubWorkflowStep,
} from "@root/types/CtrlYokeTypes";
import {
  DOCS_URLS,
  KEYBOARD_KEYS,
  SELECT_ALL_SCOPE_ATTRIBUTE,
  PANEL_SHORTCUT_TARGETS,
  SELECT_ALL_SCOPES,
} from "@root/types/DashboardConstants";
import { withPanelShortcutHint } from "@utils/platform";
import { useTouchTap } from "@hooks/useTouchTap";
import type { ParallelGroupDefinition } from "@root/types/CtrlYokeTypes";
import { useUiStore } from "@store/uiStore";
import { useEditorStore } from "@store/editorStore";
import { useSettingsStore } from "@store/settingsStore";
import { useElementNarrow } from "../../hooks/useElementNarrow";
import { useSubWorkflowRanWithIndex } from "@hooks/useSubWorkflowRanWithIndex";
import { useStepsPanelFollowOutput } from "@hooks/useStepsPanelFollowOutput";
import {
  useStepStatus,
  useStepClickHandler,
  useStepCapabilityContext,
  useLatestStepOutput,
  useLongPress,
  useSortableDndSensors,
  useStepListContextMenus,
} from "@hooks/index";
import {
  getStepAttempts,
  useFinalPassDividerPositions,
} from "@hooks/useLatestStepOutput";
import { getHarnessDisplayName } from "../../types/messages";
import { formatParallelStepsLabel } from "@root/utils/FinalStepLabels";
import type { HarnessId } from "../../types/messages";
import { type StepOverrideChip } from "../steps/WorkflowStepItem";
import { FinalStepFooter } from "../steps/FinalStepFooter";
import { StepCounter } from "../steps/StepCounter";
import { StepChipRail } from "../steps/StepChipRail";
import { PauseBoundary } from "../steps/ExecutingStepHighlight";
import {
  WorkflowStepRow,
  WorkflowStepRowFrame,
  SortableWorkflowStepWrapper,
} from "../steps/WorkflowStepRow";
import { ParallelGroupPanel } from "../steps/ParallelGroupPanel";
import { FinalPassDivider } from "../steps/FinalPassDivider";
import { getFinalPassDurationSeconds } from "@hooks/useFinalStepAttemptList";
import { getStepKindIconClass } from "@utils/status";
import {
  getSelectionCapabilities,
  isStepExecutionLocked,
} from "@utils/stepCapabilities";
import {
  MESSAGE_TYPES,
  EXECUTION_STATES,
  FINAL_STEP_PHASES,
  type StepStatus,
} from "../../types/messages";
import { isTerminalStepStatus } from "@root/types/DashboardConstants";
import { sendMessage } from "@messaging/sendMessage";
import {
  DndContext,
  closestCenter,
  useDroppable,
  type CollisionDetection,
  type DragCancelEvent,
  type DragEndEvent,
  type DragMoveEvent,
  type DragOverEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { SortableContext, arrayMove } from "@dnd-kit/sortable";
import { triggerPanelAnimation } from "@utils/panelAnimation";
import { WebviewLog } from "@utils/logger";
import { ExitButton } from "../shared";
import {
  executionOwnsCurrentStep,
  isFinalStepExecuting,
  isStepExecuting,
} from "../../utils/status";
import {
  resolveStepColor,
  type StepColorGroupMember,
} from "../../utils/stepColor";
import {
  isEditableClipboardTarget,
  writeClipboardText,
} from "@utils/clipboard";
import {
  readWorkflowStepFromClipboard,
  serializeWorkflowStepText,
} from "@utils/workflowStepSerialization";
import { isParallelGroupTopologyLocked } from "@utils/stepContextMenuItems";
import { buildStepOverrideChips } from "@utils/stepOverrideChips";
import {
  getInlinePromptStep,
  getRecordedLaneRanWith,
  resolveEffectiveStepHarness,
} from "@utils/subWorkflowDisplay";
import {
  PENDING_TAIL_DRAG_ID,
  absoluteIndexFromStepDragId,
  groupDragId,
  isGroupDragId,
  isStepDragId,
  livePreviewSortingStrategy,
  stepDragId,
} from "@utils/dndKit";
import { Icon } from "../shared/Icon";
import { ParallelStepsIcon } from "../shared/ParallelStepsIcon";
import { remapIndicesThroughPermutation } from "@utils/stepMultiSelection";

/**
 * The harness/model line for values a run recorded (a started prompt step's
 * `_runtime`, a lane's child run's `ranWith`): shown as they are, never
 * marked default.
 */
function recordedHarnessModel(
  harnessId: HarnessId | undefined,
  recorded: { harness?: string; model?: string }
) {
  return {
    harnessId,
    harnessLabel: recorded.harness
      ? getHarnessDisplayName(recorded.harness)
      : undefined,
    harnessIsDefault: false,
    modelLabel: recorded.model,
    modelIsDefault: false,
  };
}

type PendingDragContainer = {
  id: string;
  items: string[];
  groupId?: string;
};

type PendingDragState = {
  order: string[];
  containers: Record<string, PendingDragContainer>;
};

const PENDING_DROP_TARGET_KINDS = {
  /** A position in the top-level pending order. */
  SIBLING: "sibling",
  /** A position inside one parallel group. */
  MEMBER: "member",
} as const;
const EMPTY_STEP_INDICES: readonly number[] = [];

/**
 * Where a drop lands, resolved from the id dnd-kit reports as `over`.
 *
 * The distinction the steps panel needs is "beside a group" versus "inside
 * one", and the id alone answers it: a *container* id (a standalone step, or a
 * parallel group) is a position in the top-level `order`, while a group
 * *member* id is a position inside that group. That is what makes a step
 * droppable above a leading group — the group's own id is a reachable
 * top-level slot (see `pendingDragCollisionDetection`), where before, every
 * collision over a group resolved to one of its members and the step could
 * only ever be absorbed into it.
 *
 * `PENDING_TAIL_DRAG_ID` is the one id that is not a container: it is the slot
 * past the end of `order`, which exists because a *trailing* group would
 * otherwise have no slot below it at all.
 *
 * A step drag can only ever reach a group's own id through
 * `pendingDragCollisionDetection`'s "above the first member" re-point (the
 * group's panel-spanning rect is kept out of `closestCenter` entirely), so
 * that id has exactly one meaning: **insert immediately before this group**.
 * It carries `beforeContainerId` to say so, because plain `orderIndex` is
 * `arrayMove` semantics — "take the slot this container currently holds",
 * which lands *after* the group for a downward drag and *before* it for an
 * upward one. Direction-dependence is wrong for a target the pointer chose
 * geometrically, and it was what sent a step dragged down onto a group's
 * header all the way past the group instead of parking it above.
 */
type PendingDropTarget =
  | {
      kind: typeof PENDING_DROP_TARGET_KINDS.SIBLING;
      orderIndex: number;
      /**
       * When set, the drop means "immediately before this container" rather
       * than "take `orderIndex`". Resolved against the order the dragged item
       * has already been removed from, so it reads the same in both drag
       * directions.
       */
      beforeContainerId?: string;
    }
  | {
      kind: typeof PENDING_DROP_TARGET_KINDS.MEMBER;
      containerId: string;
      itemIndex: number;
    };

function resolvePendingDropTarget(
  state: PendingDragState,
  overId: string
): PendingDropTarget | undefined {
  if (overId === PENDING_TAIL_DRAG_ID) {
    return {
      kind: PENDING_DROP_TARGET_KINDS.SIBLING,
      orderIndex: state.order.length,
    };
  }
  if (state.containers[overId]) {
    const orderIndex = state.order.indexOf(overId);
    if (orderIndex < 0) return undefined;
    return state.containers[overId].groupId
      ? {
          kind: PENDING_DROP_TARGET_KINDS.SIBLING,
          orderIndex,
          beforeContainerId: overId,
        }
      : { kind: PENDING_DROP_TARGET_KINDS.SIBLING, orderIndex };
  }
  const ownerId = findPendingDragContainer(state, overId);
  if (!ownerId) return undefined;
  const owner = state.containers[ownerId];
  if (!owner.groupId) {
    const orderIndex = state.order.indexOf(ownerId);
    return orderIndex < 0
      ? undefined
      : { kind: PENDING_DROP_TARGET_KINDS.SIBLING, orderIndex };
  }
  return {
    kind: PENDING_DROP_TARGET_KINDS.MEMBER,
    containerId: ownerId,
    itemIndex: owner.items.indexOf(overId),
  };
}

/**
 * The parallel group, if any, that the done/pending boundary runs through:
 * its anchor has settled but at least one member has not.
 *
 * A group is one container and is drawn whole, so this state has to resolve to
 * one section or the other. It resolves to the done section, at the group's own
 * anchor — `ParallelGroupPanel` already dims per member (`index < currentStep`)
 * and offers each one the rewind/forward start-position direction that matches
 * its side of the boundary, so the whole group stays readable there while the
 * pending list below keeps starting at a step it genuinely owns.
 *
 * This is reachable without a run: `Set Start Position` onto a group's second
 * member rewinds to exactly here. It is deliberately *not* reachable while a
 * group is executing — `PromptQueue` holds `currentIndex` at the anchor until
 * the group closes, and `WorkflowExecutor.broadcastProgress` publishes that
 * index rather than a count of settled steps.
 */
function straddlingParallelGroup(
  currentStep: number,
  parallelGroups: readonly ParallelGroupDefinition[]
): ParallelGroupDefinition | undefined {
  return parallelGroups.find(
    (group) => group.startIndex < currentStep && currentStep <= group.endIndex
  );
}

export function buildPendingDragState(
  steps: WorkflowStep[],
  currentStep: number,
  parallelGroups: ParallelGroupDefinition[],
  selectedIndices: readonly number[] = [],
  activeId?: string
): PendingDragState {
  const order: string[] = [];
  const containers: Record<string, PendingDragContainer> = {};
  const groupsByStart = new Map(
    parallelGroups
      .filter((group) => group.startIndex >= currentStep)
      .map((group) => [group.startIndex, group])
  );
  // Every grouped index, not just the ones in a pending container. A group
  // whose anchor already settled (`startIndex < currentStep <= endIndex`) is
  // drawn whole by the done section — see `straddlingParallelGroup` — so its
  // still-pending members must not also appear as loose pending rows here.
  const groupedIndices = new Set(
    parallelGroups.flatMap((group) =>
      Array.from(
        { length: group.endIndex - group.startIndex + 1 },
        (_, offset) => group.startIndex + offset
      )
    )
  );

  for (let index = currentStep; index < steps.length; index++) {
    const group = groupsByStart.get(index);
    if (group) {
      const id = groupDragId(group.id);
      const items = Array.from(
        { length: group.endIndex - group.startIndex + 1 },
        (_, offset) => stepDragId(group.startIndex + offset)
      );
      order.push(id);
      containers[id] = { id, items, groupId: group.id };
    } else if (!groupedIndices.has(index)) {
      const id = stepDragId(index);
      order.push(id);
      containers[id] = { id, items: [id] };
    }
  }
  const activeIndex =
    activeId && isStepDragId(activeId)
      ? absoluteIndexFromStepDragId(activeId)
      : -1;
  const selectedPending = [...new Set(selectedIndices)]
    .filter((index) => index >= currentStep && index < steps.length)
    .sort((a, b) => a - b);
  if (
    activeIndex >= 0 &&
    selectedPending.length > 1 &&
    selectedPending.includes(activeIndex) &&
    selectedPending.every((index) => !groupedIndices.has(index))
  ) {
    const itemIds = selectedPending.map(stepDragId);
    const firstItem = itemIds[0];
    const insertionIndex = order.findIndex((id) => id === firstItem);
    if (insertionIndex >= 0) {
      for (const itemId of itemIds) {
        order.splice(order.indexOf(itemId), 1);
        delete containers[itemId];
      }
      const blockContainerId = stepDragId(activeIndex);
      order.splice(insertionIndex, 0, blockContainerId);
      containers[blockContainerId] = {
        id: blockContainerId,
        items: itemIds,
      };
    }
  }
  return { order, containers };
}

function findPendingDragContainer(
  state: PendingDragState,
  id: string
): string | undefined {
  if (state.containers[id]) return id;
  return state.order.find((containerId) =>
    state.containers[containerId]?.items.includes(id)
  );
}

/**
 * Whether the pending list ends in a parallel group, and therefore needs the
 * tail slot rendered. Every other container ends in a step row whose own id is
 * already a reachable "drop below everything" target.
 */
export function hasTrailingPendingGroup(state: PendingDragState): boolean {
  const lastId = state.order[state.order.length - 1];
  return lastId ? Boolean(state.containers[lastId]?.groupId) : false;
}

function clonePendingDragState(state: PendingDragState): PendingDragState {
  return {
    order: [...state.order],
    containers: Object.fromEntries(
      Object.entries(state.containers).map(([id, container]) => [
        id,
        { ...container, items: [...container.items] },
      ])
    ),
  };
}

export function movePendingDragItem(
  state: PendingDragState,
  activeId: string,
  overId: string
): PendingDragState {
  const sourceId = findPendingDragContainer(state, activeId);
  // The target index is captured from the pre-mutation state (mirroring
  // dnd-kit's own arrayMove). Recomputing it after removing the dragged item
  // would under-count by one whenever the item being dragged sits before the
  // drop target in the same order/items array (i.e. dragging downward), since
  // the removal shifts everything after it left by one.
  const target = resolvePendingDropTarget(state, overId);
  if (!sourceId || !target) return state;
  const source = state.containers[sourceId];
  if (target.kind === PENDING_DROP_TARGET_KINDS.MEMBER) {
    // Reordering inside the step's own group is a within-container move.
    if (target.containerId === sourceId) return state;
  } else if (!source.groupId && state.order[target.orderIndex] === sourceId) {
    // A standalone step dropped on its own slot has not moved. A *member*
    // dropped on its group's slot has: it leaves the group and takes that slot.
    return state;
  }

  // A multi-selection is represented as one loose container whose items are
  // the selected positional ids. Move that container as a block and keep its
  // member order intact.
  if (!source.groupId && source.items.length > 1) {
    const fromIndex = state.order.indexOf(sourceId);
    if (fromIndex < 0) return state;
    const next = clonePendingDragState(state);
    next.order.splice(fromIndex, 1);
    const targetIndex =
      target.kind === PENDING_DROP_TARGET_KINDS.MEMBER
        ? next.order.indexOf(target.containerId)
        : target.orderIndex;
    const insertAt = Math.min(
      targetIndex < 0 ? next.order.length : targetIndex,
      next.order.length
    );
    next.order.splice(insertAt, 0, sourceId);
    return next;
  }

  const next = clonePendingDragState(state);
  const nextSource = next.containers[sourceId];
  nextSource.items = nextSource.items.filter((id) => id !== activeId);

  if (nextSource.groupId && nextSource.items.length < 2) {
    const sourcePosition = next.order.indexOf(sourceId);
    next.order.splice(sourcePosition, 1);
    delete next.containers[sourceId];
    for (const item of nextSource.items) {
      const standalone = { id: item, items: [item] };
      next.order.splice(sourcePosition, 0, item);
      next.containers[item] = standalone;
    }
  } else if (!nextSource.groupId) {
    next.order = next.order.filter((id) => id !== sourceId);
    delete next.containers[sourceId];
  }

  if (target.kind === PENDING_DROP_TARGET_KINDS.MEMBER) {
    const destination = next.containers[target.containerId];
    if (!destination) return state;
    const insertIndex =
      target.itemIndex < 0
        ? destination.items.length
        : Math.min(target.itemIndex, destination.items.length);
    destination.items.splice(insertIndex, 0, activeId);
  } else {
    // `beforeContainerId` is resolved against the *post-removal* order so it
    // means the same thing whichever way the drag came from. It can be missing
    // when the dragged step was the second-to-last member of that very group
    // and taking it out dissolved the group; the remaining member has then
    // inherited the group's slot, so the pre-mutation `orderIndex` is still
    // exactly "before it".
    const beforeIndex = target.beforeContainerId
      ? next.order.indexOf(target.beforeContainerId)
      : -1;
    next.order.splice(
      beforeIndex >= 0
        ? beforeIndex
        : Math.min(target.orderIndex, next.order.length),
      0,
      activeId
    );
    next.containers[activeId] = { id: activeId, items: [activeId] };
  }
  return next;
}

/**
 * Move a whole parallel group to another top-level slot. Groups never nest, so
 * a drop that resolves inside another group is taken as that group's slot.
 */
export function movePendingDragContainer(
  state: PendingDragState,
  containerId: string,
  overId: string
): PendingDragState {
  if (!state.containers[containerId]) return state;
  const target = resolvePendingDropTarget(state, overId);
  if (!target) return state;
  const fromIndex = state.order.indexOf(containerId);
  const toIndex =
    target.kind === PENDING_DROP_TARGET_KINDS.SIBLING
      ? target.orderIndex
      : state.order.indexOf(target.containerId);
  if (fromIndex < 0 || toIndex < 0 || fromIndex === toIndex) return state;
  const next = clonePendingDragState(state);
  next.order = arrayMove(next.order, fromIndex, toIndex);
  return next;
}

/**
 * Reorder a member inside the parallel group it already belongs to. Top-level
 * siblings never reach this path — every one of them is its own container, so
 * their drops resolve as cross-container moves through `movePendingDragItem`.
 */
function movePendingDragMemberWithinGroup(
  state: PendingDragState,
  containerId: string,
  activeId: string,
  overId: string
): PendingDragState {
  const container = state.containers[containerId];
  if (!container?.groupId) return state;
  const fromIndex = container.items.indexOf(activeId);
  const toIndex = container.items.indexOf(overId);
  if (fromIndex === -1 || toIndex === -1 || fromIndex === toIndex) return state;
  const next = clonePendingDragState(state);
  next.containers[containerId].items = arrayMove(
    container.items,
    fromIndex,
    toIndex
  );
  return next;
}

/**
 * Resolve the full live preview of the pending list for the current drag,
 * always computed fresh from the *committed* baseline — never from a
 * previously computed preview. This is what makes the preview trustworthy at
 * every frame and at drop: the result for a given (committed, activeId,
 * overId) triple is always the same, so there is nothing that can drift
 * across a drag with several crossings the way the old incremental
 * "fold whatever the last preview produced" approach could.
 *
 * A step whose own container differs from where it started (it moved across
 * a container boundary, or reordered within one) is applied with
 * `movePendingDragMemberWithinGroup` only when it is still hovering *within
 * its committed group*; every other case — a plain sibling move, a group
 * crossing in either direction, or a whole-group drag — goes through
 * `movePendingDragItem` / `movePendingDragContainer`, which already know how
 * to resolve a cross-container drop.
 */
export function computeLivePreviewState(
  committedState: PendingDragState,
  activeId: string,
  overId: string
): PendingDragState {
  if (!isStepDragId(activeId)) {
    return movePendingDragContainer(committedState, activeId, overId);
  }
  const sourceId = findPendingDragContainer(committedState, activeId);
  const target = resolvePendingDropTarget(committedState, overId);
  if (!sourceId || !target) return committedState;
  if (
    target.kind === PENDING_DROP_TARGET_KINDS.MEMBER &&
    target.containerId === sourceId
  ) {
    return movePendingDragMemberWithinGroup(
      committedState,
      sourceId,
      activeId,
      overId
    );
  }
  return movePendingDragItem(committedState, activeId, overId);
}

/**
 * One-line rendering of a drag state's topology for the trace log: each
 * container in order, as the absolute step indices it holds, with a parallel
 * group's members wrapped in brackets. `0 1 [2,3] 4` is "two loose steps, a
 * group of two, one more loose step".
 *
 * This exists because a drag's correctness is a claim about *order*, and order
 * is the one thing a screenshot of a drag in progress cannot settle — dnd-kit
 * paints rows at an offset from where the model has them, so what the user
 * sees and what will be committed can disagree. Logging the same string at
 * every preview and at the drop turns "it dropped somewhere else" into two
 * comparable lines: the ids still name where each step *started* the drag, so
 * `[3,2]` against a baseline of `[2,3]` reads directly as "those two swapped".
 */
export function describePendingDragState(state: PendingDragState): string {
  return state.order
    .map((containerId) => {
      const container = state.containers[containerId];
      if (!container) return "?";
      const items = container.items
        .map((id) => absoluteIndexFromStepDragId(id))
        .join(",");
      return container.groupId ? `[${items}]` : items;
    })
    .join(" ");
}

/**
 * The same one-line topology, but numbered by each row's *resulting* slot
 * rather than by the index its drag id was minted at — i.e. exactly how
 * `buildPendingDragState` will render this layout once the round trip lands.
 *
 * This is the only form in which a drop and the committed result are
 * comparable. `describePendingDragState` renumbers nothing, so after the round
 * trip a committed layout always reads back as plain ascending order: a
 * successful in-group swap logged `drop=… [3,2] …` against `committed=… [2,3]
 * …` and the comparison reported `DIFFERS` on every healthy reorder, which is
 * worse than no check at all.
 *
 * What survives renumbering is the *topology* — how many containers, in what
 * order, which are groups and how many members each holds — and that is what
 * the committed line genuinely verifies: whether `reorderPendingPrompts` and
 * the group-range rebuild produced the shape the payload asked for. Pure order
 * is not checkable from here, because the webview's drag ids are positional
 * and `_runtime.stepId` is not populated for every step (older working files,
 * and some drafts, carry none). Use the preview/drop lines for order.
 */
export function describePendingDragTopology(
  state: PendingDragState,
  baseIndex: number
): string {
  const slots = computeDisplaySlots(state, baseIndex);
  return state.order
    .map((containerId) => {
      const container = state.containers[containerId];
      if (!container) return "?";
      const items = container.items.map((id) => slots.get(id) ?? "?").join(",");
      return container.groupId ? `[${items}]` : items;
    })
    .join(" ");
}

/**
 * Every rendered row's live display slot (0-based absolute step index),
 * keyed by drag id — the single source of truth for both the number shown
 * next to a row and, via `slotNumber - 1`, a unique-mode identity color. A
 * plain walk over the preview's containers in order: standalone steps and
 * parallel-group members are numbered by the same running counter, so two
 * rows can never land on the same number, and a step that crossed a group
 * boundary always shows the number matching where it is currently rendered
 * rather than where it started the drag.
 *
 * `baseIndex` is `currentStep` unless a parallel group straddles the
 * done/pending boundary, in which case its still-pending tail is rendered
 * elsewhere (see `straddlingParallelGroup`) and excluded from this list
 * entirely — the walk has to start after it. That case never overlaps with
 * an active drag: `canReorder` is already false whenever a straddling group
 * exists, so `state` is always the untouched committed baseline there.
 */
export function computeDisplaySlots(
  state: PendingDragState,
  baseIndex: number
): Map<string, number> {
  const slots = new Map<string, number>();
  let cursor = baseIndex;
  for (const containerId of state.order) {
    const container = state.containers[containerId];
    if (!container) continue;
    for (const itemId of container.items) {
      slots.set(itemId, cursor);
      cursor += 1;
    }
  }
  return slots;
}

export type PendingReorderPayload = {
  newPendingOrder: number[];
  pendingGroups: Array<{
    id?: string;
    start: number;
    end: number;
    failFast: boolean;
  }>;
};

export function buildPendingReorderPayload(
  state: PendingDragState,
  currentStep: number,
  parallelGroups: ParallelGroupDefinition[]
): PendingReorderPayload {
  const newPendingOrder: number[] = [];
  const pendingGroups: Array<{
    id?: string;
    start: number;
    end: number;
    failFast: boolean;
  }> = [];

  for (const containerId of state.order) {
    const container = state.containers[containerId];
    if (!container) continue;
    const start = newPendingOrder.length;
    for (const item of container.items) {
      newPendingOrder.push(absoluteIndexFromStepDragId(item) - currentStep);
    }
    if (container.groupId) {
      const group = parallelGroups.find(
        (candidate) => candidate.id === container.groupId
      );
      pendingGroups.push({
        id: container.groupId,
        start,
        end: newPendingOrder.length - 1,
        failFast: group?.failFast ?? true,
      });
    }
  }
  return { newPendingOrder, pendingGroups };
}

/**
 * Resolve the outcome of a drop, or `undefined` when it leaves the committed
 * topology unchanged. Goes through the exact same `computeLivePreviewState`
 * every live preview frame already used, against the same `committedState`
 * baseline — a drop can never apply something different from whatever was
 * last rendered, which is what a drag with several crossings used to be able
 * to get wrong.
 */
export function resolvePendingDragEnd(
  committedState: PendingDragState,
  activeId: string,
  overId: string,
  currentStep: number,
  parallelGroups: ParallelGroupDefinition[]
): { state: PendingDragState; payload: PendingReorderPayload } | undefined {
  const nextState = computeLivePreviewState(committedState, activeId, overId);
  const payload = buildPendingReorderPayload(
    nextState,
    currentStep,
    parallelGroups
  );
  const committedPayload = buildPendingReorderPayload(
    committedState,
    currentStep,
    parallelGroups
  );
  if (JSON.stringify(payload) === JSON.stringify(committedPayload)) {
    return undefined;
  }
  return { state: nextState, payload };
}

/**
 * `closestCenter`, with two corrections a nested sortable needs.
 *
 * A parallel group registers one droppable spanning the whole panel *and* one
 * per member row inside it, and the panel's rect is not the neutral outer box
 * it looks like: it covers the header as well as the members, so its centre
 * sits roughly half a header-height *above* the middle of the member band —
 * which for any group lands it right around the first member's lower half.
 * Left in `closestCenter`'s candidates it therefore beats the first member on
 * distance across most of that member's own row, and a group id means "beside
 * this group", so a step aimed at the group's first slot was pulled straight
 * back out of it. That is why every group container is filtered out here for a
 * step drag: a group's own slot is only ever reachable through the explicit
 * geometric rule below, never by winning on distance.
 *
 * That rule is the header: a collision on a member while the dragged centre is
 * still *above* the first member's top is re-pointed at the group, which means
 * "insert immediately before it" (see `resolvePendingDropTarget`). Everything
 * from the first member's top downwards belongs to the members themselves, one
 * clean band each.
 *
 * Past the last row of a *trailing* group the re-point goes to the tail slot,
 * the only id that says "after everything". It is kept out of `closestCenter`'s
 * own candidates and injected only by this rule, so it cannot poach the lower
 * half of the last member row — which is still a perfectly good place to join
 * the group. No other group needs a rule there: once the dragged centre clears
 * the last member's bottom it is inside the next container's own rect, whose
 * rows are nearer collisions than that last member is.
 *
 * Dragging a group has the mirror-image problem: its own members sit under the
 * pointer for the entire drag and would be the only collisions ever reported,
 * leaving `overIndex` outside the outer list and killing every transform. A
 * group can only land in a top-level slot anyway, so `state.order` membership
 * is what the filter tests — that, and nothing more.
 *
 * In particular the dragged container itself stays a candidate, exactly as the
 * dragged *step* does above. Its own rect is what gives its current slot a
 * band: `over` resolving to the active id means "the preview already matches
 * the pointer" (`handleDragOver` ignores it), so the list holds still. Drop it
 * from the candidates and the home slot becomes unreachable — the only targets
 * left are the neighbour above and the neighbour below, which at the home
 * position are equidistant by construction, since a container sits centred
 * between them. The drag then has no stable middle and flips straight from
 * "above the previous row" to "below the next one", skipping the slot the user
 * was aiming for. That is a two-slot jump for one pixel of movement, and it
 * showed up in the `[StepsDrag]` trace as two layouts alternating for a whole
 * drag with the committed one never appearing between them.
 */
export function pendingDragCollisionDetection(
  state: PendingDragState
): CollisionDetection {
  return (args) => {
    const activeId = String(args.active.id);
    if (!isStepDragId(activeId)) {
      return closestCenter({
        ...args,
        droppableContainers: args.droppableContainers.filter((container) =>
          state.order.includes(String(container.id))
        ),
      });
    }

    const collisions = closestCenter({
      ...args,
      droppableContainers: args.droppableContainers.filter((container) => {
        const id = String(container.id);
        return id !== PENDING_TAIL_DRAG_ID && !isGroupDragId(id);
      }),
    });
    const overId = collisions[0] ? String(collisions[0].id) : undefined;
    if (!overId) return collisions;
    const target = resolvePendingDropTarget(state, overId);
    if (target?.kind !== PENDING_DROP_TARGET_KINDS.MEMBER) return collisions;

    const items = state.containers[target.containerId]?.items ?? [];
    const firstMemberRect = args.droppableRects.get(items[0] ?? "");
    const lastMemberRect = args.droppableRects.get(
      items[items.length - 1] ?? ""
    );
    if (!firstMemberRect || !lastMemberRect) return collisions;

    const centerY = args.collisionRect.top + args.collisionRect.height / 2;
    if (centerY < firstMemberRect.top) {
      return [{ id: target.containerId }, ...collisions];
    }
    if (
      centerY >= lastMemberRect.bottom &&
      state.order[state.order.length - 1] === target.containerId
    ) {
      return [{ id: PENDING_TAIL_DRAG_ID }, ...collisions];
    }
    return collisions;
  };
}

/**
 * The drop slot below a trailing parallel group. Its id has to be listed in the
 * enclosing `SortableContext` as well as registered as a droppable:
 * `useSortable` throws away *every* transform — including the one keeping the
 * dragged row under the cursor — the moment `over` is not one of the context's
 * own items, so a droppable the outer list has never heard of would freeze the
 * drag the instant the pointer cleared the group.
 */
const PendingTailDropSlot: React.FC = () => {
  const { setNodeRef } = useDroppable({ id: PENDING_TAIL_DRAG_ID });
  return (
    <div
      ref={setNodeRef}
      className="h-2"
      data-testid="pending-tail-drop-slot"
      aria-hidden="true"
    />
  );
};

/**
 * WorkflowStepsPanel - Left panel showing the list of steps in the workflow
 *
 * Features:
 * - Collapsible header with step count
 * - List of PromptStep components with status
 * - Click to select step for editing
 * - Empty state when no steps loaded
 * - Retry and end condition result display
 */
const WorkflowStepsPanelInner: React.FC<{
  onRequestSidebar?: () => void;
  onRequestClose?: () => void;
}> = ({ onRequestSidebar, onRequestClose }) => {
  const {
    steps,
    parallelGroups,
    currentStep,
    activeStepIndices,
    executionState,
    retryStates,
    finalStep,
    finalStepStatus,
    finalStepLoopCount,
    finalStepPhase,
    liveContextWindow,
    liveFinalStepContextWindow,
  } = useWorkflowStore(
    useShallow((state) => ({
      steps: state.steps,
      parallelGroups: state.parallelGroups,
      currentStep: state.currentStep,
      activeStepIndices: state.activeStepIndices,
      executionState: state.executionState,
      retryStates: state.retryStates,
      finalStep: state.finalStep,
      finalStepStatus: state.finalStepStatus,
      finalStepLoopCount: state.finalStepLoopCount,
      finalStepPhase: state.finalStepPhase,
      liveContextWindow: state.liveContextWindow,
      liveFinalStepContextWindow: state.liveFinalStepContextWindow,
    }))
  );
  const {
    stepsCollapsed,
    togglePromptsCollapse,
    finalStepFooterExpanded,
    toggleFinalStepFooterExpanded,
  } = useUiStore(
    useShallow((state) => ({
      stepsCollapsed: state.stepsCollapsed,
      togglePromptsCollapse: state.togglePromptsCollapse,
      finalStepFooterExpanded: state.finalStepFooterExpanded,
      toggleFinalStepFooterExpanded: state.toggleFinalStepFooterExpanded,
    }))
  );
  const isInlineProjection = useIsViewingInlineProjection();
  const runWarnings = useUiStore((state) => state.runWarnings);
  const {
    isExternallyManaged,
    isLineageReadOnly,
    isStepListBlocked,
    allowSelection,
    isPaused,
    canChangeStartPosition,
    canPasteStep,
    pendingGroups,
    stepContextMenu: {
      openContextMenu,
      handleDeleteSelection,
      handleSetStartPosition,
      contextMenuPortal,
      setPositionModal,
      deleteModal,
    },
    addStepAvailability,
    pasteToEndContextMenu: {
      openPasteToEndMenu,
      openAddStepMenu,
      pasteToEndMenuPortal,
    },
    handleFinalStepSelect,
    handleFinalPassSelect,
    handleToggleFinalStepEnabled,
    finalStepIsReadOnly,
    finalStepLatestOutput,
    finalStepContextMenu: {
      openFinalStepContextMenu,
      finalStepContextMenuPortal,
    },
  } = useStepListContextMenus({ onRequestClose });

  const getStepStatus = useStepStatus();
  const handleStepClick = useStepClickHandler(allowSelection);
  const getLatestOutput = useLatestStepOutput();
  const finalPassDividerPositions = useFinalPassDividerPositions(
    steps.length,
    parallelGroups
  );

  const { selectionTarget, deselect } = useEditorStore();
  const multiSelectionIndices = useEditorStore(
    (state) => state.multiSelection?.indices
  );
  const selectedStepIndices = useMemo(
    () =>
      new Set([
        ...(selectionTarget.kind === FINAL_STEP_PHASES.QUEUE
          ? [selectionTarget.index]
          : []),
        ...(multiSelectionIndices ?? []),
      ]),
    [multiSelectionIndices, selectionTarget]
  );
  const { workflowProperties, globalSettings, getEffectiveModel } =
    useSettingsStore();
  const [headerRef, isHeaderNarrow] = useElementNarrow<HTMLDivElement>(200);
  const bgLongPressHandlers = useLongPress(openPasteToEndMenu, 500, true);

  // Compute the harness/model to display for a step.
  //
  // For steps that have already started executing, use _runtime values so
  // the display shows what was actually used and doesn't change if the
  // workflow-level settings are later modified.
  //
  // For pending steps, compute from the three-tier precedence (step →
  // workflow → global) so the display stays live and reflects any changes.
  // The model is harness-scoped as at execution: a step on another harness
  // than the workflow's shows that harness's default, never the workflow's.
  const getPendingHarnessModel = useCallback(
    (step: { harness?: string; model?: string }) => {
      const effectiveHarness = (step.harness ??
        workflowProperties.harness ??
        globalSettings.harness) as HarnessId | undefined;
      return {
        harnessId: effectiveHarness,
        harnessLabel:
          effectiveHarness && getHarnessDisplayName(effectiveHarness),
        harnessIsDefault: step.harness === undefined,
        modelLabel:
          step.model ??
          getEffectiveModel(step.harness as HarnessId | undefined),
        modelIsDefault: step.model === undefined,
      };
    },
    [globalSettings, workflowProperties, getEffectiveModel]
  );

  const recordedRanWith = useSubWorkflowRanWithIndex();
  const getStepHarnessModel = useCallback(
    (step: (typeof steps)[0], status?: StepStatus) => {
      // The row rail, the chip rail and the output blocks all colour a step
      // by this harness, so it comes from the one shared resolver.
      const harnessId = resolveEffectiveStepHarness(
        step,
        (workflowProperties.harness ?? globalSettings.harness) as
          HarnessId | undefined,
        recordedRanWith,
        status
      );
      // An inline prompt child (a lane) runs with the same defaults an
      // ordinary step here would (D13), so it shows what its inner prompt
      // step would. Once its child's prompt step starts, the child's run
      // file records what it runs with, shown as a started prompt step's
      // runtime values are.
      const inlinePrompt = isSubWorkflowStep(step)
        ? getInlinePromptStep(step)
        : undefined;
      if (inlinePrompt && isSubWorkflowStep(step)) {
        const ranWith = getRecordedLaneRanWith(step, recordedRanWith, status);
        if (ranWith) {
          return recordedHarnessModel(harnessId, ranWith);
        }
        return { ...getPendingHarnessModel(inlinePrompt), harnessId };
      }
      if (!isPromptStep(step))
        return {
          harnessId: undefined,
          harnessLabel: undefined,
          harnessIsDefault: true,
          modelLabel: undefined,
          modelIsDefault: true,
        };
      // Use runtime values when they're present, OR when the step has reached a
      // terminal status and any _runtime exists — this covers the case where a step
      // completed after the last SESSION_RESTORED so harness/model weren't yet in
      // the working file snapshot but were since delivered via STEP_STATUS_CHANGED.
      const isTerminalStatus = isTerminalStepStatus(status);
      if (
        (step._runtime?.harness ?? step._runtime?.model) ||
        (isTerminalStatus && step._runtime != null)
      ) {
        return recordedHarnessModel(harnessId, {
          harness: step._runtime?.harness,
          model: step._runtime?.model,
        });
      }

      // Pending / queued — reflect live settings with default indicators
      return { ...getPendingHarnessModel(step), harnessId };
    },
    [
      getPendingHarnessModel,
      globalSettings,
      recordedRanWith,
      workflowProperties,
    ]
  );

  // Step-level property overrides to surface as chips. Recomputed whenever
  // workflow or global settings change, so a pinned value that stops matching
  // the inherited one gets its chip back.
  const getStepOverrides = useCallback(
    (step: (typeof steps)[0]): StepOverrideChip[] =>
      buildStepOverrideChips(step, workflowProperties, globalSettings),
    [globalSettings, workflowProperties]
  );

  const sensors = useSortableDndSensors();
  const reorderableStepCount = executionOwnsCurrentStep(
    executionState,
    finalStepPhase
  )
    ? steps.length - currentStep - 1
    : steps.length - currentStep;
  // A reorder payload is slice-relative to `currentStep` and has to cover every
  // step from there on (`PromptQueue.reorderPendingPrompts`). While a group
  // straddles the boundary its unfinished members live in a container the
  // pending list does not own, so no drag here can describe a valid payload —
  // and that group's topology is locked in this state anyway.
  const straddlingGroup = useMemo(
    () => straddlingParallelGroup(currentStep, parallelGroups),
    [currentStep, parallelGroups]
  );
  const canReorder =
    !isExternallyManaged &&
    !isLineageReadOnly &&
    executionState !== EXECUTION_STATES.CANCELLING &&
    reorderableStepCount > 1 &&
    !straddlingGroup;

  const committedDragState = useMemo(
    () => buildPendingDragState(steps, currentStep, parallelGroups),
    [currentStep, parallelGroups, steps]
  );

  /**
   * A locally-applied drop result, shown immediately in place of the (now
   * stale) committed order until the round trip to the extension host
   * confirms it — otherwise every drop would flash back to its pre-drop order
   * for one render while the message is in flight. Cleared whenever fresh
   * committed data arrives, whether that's this same drop landing or
   * something else superseding it.
   *
   * Cleared during render (React's supported "adjusting state when a prop
   * changes" pattern), not from a `useEffect`. A drag id embeds the absolute
   * index it had when `buildPendingDragState` ran (see `stepDragId`), so it is
   * only meaningful paired with the exact `steps` array it was derived from.
   * The store's `steps` updates the instant the round trip lands — in the
   * very same render as `committedDragState` recomputing from it — but an
   * effect-based clear runs a whole render *later*, after that update has
   * already committed. For that one render, every row lookup elsewhere in
   * this component reads the *new* `steps` while still walking the *stale*
   * optimistic order's ids, so a row can end up rendering a completely
   * different step than the one whose slot it occupies — the reported
   * "flash of the old step" before things settle. Clearing synchronously
   * here means the switch from stale-ids-over-new-steps to
   * fresh-ids-over-new-steps happens before that render is ever painted.
   */
  const [optimisticDragState, setOptimisticDragState] =
    useState<PendingDragState | null>(null);
  const [prevCommittedDragState, setPrevCommittedDragState] =
    useState(committedDragState);
  /** The step or group currently being dragged, or `null` when idle. */
  const [activeDragId, setActiveDragId] = useState<string | null>(null);
  const followOutputRef = useStepsPanelFollowOutput(activeDragId !== null);
  if (committedDragState !== prevCommittedDragState) {
    setPrevCommittedDragState(committedDragState);
    if (optimisticDragState !== null) {
      setOptimisticDragState(null);
    }
  }

  const multiSelectionForDrag = useEditorStore(
    (state) => state.multiSelection?.indices ?? EMPTY_STEP_INDICES
  );
  const multiSelectionCapabilityContext = useStepCapabilityContext(
    multiSelectionForDrag
  );
  const multiSelectionCapabilities = getSelectionCapabilities(
    multiSelectionForDrag,
    steps,
    multiSelectionCapabilityContext
  );
  const multiDragAllowed =
    canReorder &&
    multiSelectionForDrag.length > 1 &&
    multiSelectionCapabilities.canReorder &&
    multiSelectionForDrag.every((index) => index >= currentStep) &&
    !(
      executionOwnsCurrentStep(executionState, finalStepPhase) &&
      multiSelectionForDrag.includes(currentStep)
    );
  const baselineDragState = useMemo(() => {
    if (optimisticDragState) return optimisticDragState;
    if (!activeDragId || !canReorder) return committedDragState;
    return buildPendingDragState(
      steps,
      currentStep,
      parallelGroups,
      multiDragAllowed ? multiSelectionForDrag : EMPTY_STEP_INDICES,
      activeDragId
    );
  }, [
    activeDragId,
    canReorder,
    committedDragState,
    currentStep,
    multiSelectionForDrag,
    multiDragAllowed,
    optimisticDragState,
    parallelGroups,
    steps,
  ]);

  /**
   * Where the pending list's numbering starts — `currentStep`, unless a group
   * straddles the done/pending boundary and its tail is drawn elsewhere (see
   * `computeDisplaySlots`). Single-sourced because the drop trace has to
   * renumber against exactly the base the rendered rows used.
   */
  const pendingBaseIndex = straddlingGroup
    ? straddlingGroup.endIndex + 1
    : currentStep;

  /**
   * The *renumbered* topology the last drop applied locally (see
   * `describePendingDragTopology`), held until the extension host's reorder
   * round trip lands so the two can be compared in the trace log. This is the
   * only part of a drag the webview cannot verify for itself: everything up to
   * `sendMessage` is a pure function of state it owns, while what comes back
   * has been through `reorderPendingPrompts` and the group-range rebuild.
   *
   * It must be the renumbered form, not the drop line's own: the round trip
   * mints fresh positional ids, so comparing against un-renumbered drag ids
   * reported a mismatch on every successful reorder.
   */
  const droppedLayoutRef = useRef<string | null>(null);

  useEffect(() => {
    const dropped = droppedLayoutRef.current;
    if (dropped === null) return;
    droppedLayoutRef.current = null;
    const committed = describePendingDragTopology(
      committedDragState,
      pendingBaseIndex
    );
    WebviewLog.trace(
      `[StepsDrag] committed topology=${committed} ${
        committed === dropped
          ? "(matches drop)"
          : `(DIFFERS from drop=${dropped})`
      }`
    );
  }, [committedDragState, pendingBaseIndex]);

  /** What the pointer is currently over, or `null` before the first measurement. */
  const [overDragId, setOverDragId] = useState<string | null>(null);

  /**
   * The dragged row's measured position at drag start, in viewport
   * coordinates — set once per drag (cheap, low frequency) so the overlay
   * clone below can render at a fixed `top`/`left` and let its `transform`
   * (mutated directly on the node, not through state — see
   * `handleDragOverlayMove`) carry all the per-frame movement.
   *
   * This clone exists instead of dnd-kit's own `<DragOverlay>` because that
   * component is unusable here: its internal `AnimationManager` calls
   * `React.cloneElement` unconditionally the instant a drag ends (to keep the
   * previous overlay content mounted for the drop animation), and under the
   * installed React version that throws `TypeError: reactDispatcher.getOwner
   * is not a function` — crashing the whole dashboard on *every* drop,
   * confirmed via manual testing, regardless of `dropAnimation` config (the
   * clone happens whether or not an animation is configured). There is no
   * newer `@dnd-kit/core` release that fixes this. Do not swap this back for
   * `<DragOverlay>` without confirming that incompatibility is gone.
   */
  const [dragOverlayRect, setDragOverlayRect] = useState<{
    top: number;
    left: number;
    width: number;
  } | null>(null);
  const dragOverlayNodeRef = useRef<HTMLDivElement | null>(null);

  /**
   * The full live preview of the pending list for the current drag — always
   * recomputed fresh from `baselineDragState`, never incrementally built on a
   * previous preview (see `computeLivePreviewState`). This is what every
   * rendered row's number, color, and container membership is driven from
   * while idle and while dragging alike.
   */
  const previewDragState = useMemo(
    () =>
      activeDragId && overDragId
        ? computeLivePreviewState(baselineDragState, activeDragId, overDragId)
        : baselineDragState,
    [baselineDragState, activeDragId, overDragId]
  );

  /**
   * Trace the layout the drag is currently previewing. Deliberately keyed on
   * `previewDragState` rather than fired from `handleDragOver`, so it reports
   * what was actually *rendered* — the same value every row's number, colour
   * and container membership came from — rather than what a handler intended.
   * Logging only ever posts a message, so it cannot feed the preview-recompute
   * loop the position budget above exists to break.
   */
  useEffect(() => {
    if (!activeDragId) return;
    WebviewLog.trace(
      `[StepsDrag] preview active=${activeDragId} over=${overDragId ?? "none"} layout=${describePendingDragState(previewDragState)}`
    );
  }, [activeDragId, overDragId, previewDragState]);

  /**
   * Where the pending list's numbering starts — `currentStep`, unless a group
   * straddles the done/pending boundary and its tail is drawn elsewhere (see
   * `computeDisplaySlots`). Single-sourced because the drop trace has to
   * renumber against exactly the base the rendered rows used.
   */
  /** Absolute 0-based display slot per drag id, from the live preview. */
  const displaySlots = useMemo(
    () => computeDisplaySlots(previewDragState, pendingBaseIndex),
    [previewDragState, pendingBaseIndex]
  );

  const resolveSlotNumber = useCallback(
    (id: string) => (displaySlots.get(id) ?? 0) + 1,
    [displaySlots]
  );

  const handleFailFastChange = useCallback(
    (group: (typeof parallelGroups)[number], failFast: boolean) => {
      if (
        isParallelGroupTopologyLocked(
          group,
          steps,
          currentStep,
          executionState,
          finalStepPhase
        )
      ) {
        return;
      }
      sendMessage(MESSAGE_TYPES.REORDER_PROMPTS, {
        newPendingOrder: Array.from(
          { length: steps.length - currentStep },
          (_, index) => index
        ),
        pendingGroups: pendingGroups.map((candidate) =>
          candidate.id === group.id ? { ...candidate, failFast } : candidate
        ),
      });
    },
    [currentStep, executionState, finalStepPhase, pendingGroups, steps]
  );

  const renderParallelGroup = useCallback(
    (group: (typeof parallelGroups)[number], isPending = false) => (
      <ParallelGroupPanel
        key={`parallel-${group.id}`}
        group={group}
        steps={steps}
        currentStep={currentStep}
        activeStepIndices={activeStepIndices}
        finalStepPhase={finalStepPhase}
        executionState={executionState}
        statuses={steps
          .slice(group.startIndex, group.endIndex + 1)
          .map((step, offset) =>
            getStepStatus(step, group.startIndex + offset)
          )}
        retryStates={retryStates}
        liveContextWindow={liveContextWindow ?? {}}
        selectedIndices={selectedStepIndices}
        allowSelection={allowSelection}
        canSetStartPosition={canChangeStartPosition}
        getLatestOutput={getLatestOutput}
        getStepHarnessModel={getStepHarnessModel}
        stepColorMode={globalSettings.stepColorMode}
        harnessColorSettings={globalSettings.harnessColors}
        getStepOverrides={getStepOverrides}
        onStepClick={handleStepClick}
        onSetStartPosition={handleSetStartPosition}
        onOpenContextMenu={openContextMenu}
        onFailFastChange={handleFailFastChange}
        containerId={groupDragId(group.id)}
        memberIds={
          isPending
            ? previewDragState.containers[groupDragId(group.id)]?.items
            : undefined
        }
        resolveSlotNumber={isPending ? resolveSlotNumber : undefined}
        dragDisabled={
          !canReorder ||
          isParallelGroupTopologyLocked(
            group,
            steps,
            currentStep,
            executionState,
            finalStepPhase
          )
        }
      />
    ),
    [
      canChangeStartPosition,
      currentStep,
      activeStepIndices,
      finalStepPhase,
      executionState,
      getLatestOutput,
      getStepStatus,
      getStepHarnessModel,
      getStepOverrides,
      globalSettings.harnessColors,
      globalSettings.stepColorMode,
      handleFailFastChange,
      handleSetStartPosition,
      handleStepClick,
      canReorder,
      previewDragState,
      resolveSlotNumber,
      liveContextWindow,
      openContextMenu,
      retryStates,
      selectedStepIndices,
      allowSelection,
      steps,
    ]
  );

  const handleSelectedStepCopy = useCallback(() => {
    if (selectionTarget.kind !== FINAL_STEP_PHASES.QUEUE) {
      return;
    }

    const selectedStep = steps[selectionTarget.index];
    if (!selectedStep) {
      return;
    }

    void writeClipboardText(serializeWorkflowStepText(selectedStep));
  }, [selectionTarget, steps]);

  const handleSelectedStepPaste = useCallback(() => {
    if (
      isExternallyManaged ||
      isLineageReadOnly ||
      !canPasteStep ||
      selectionTarget.kind !== FINAL_STEP_PHASES.QUEUE
    ) {
      return;
    }

    const afterIndex = selectionTarget.index;
    void readWorkflowStepFromClipboard()
      .then((step) => {
        sendMessage(MESSAGE_TYPES.INSERT_WORKFLOW_STEP, {
          afterIndex,
          step,
        });
      })
      .catch(() => {});
  }, [canPasteStep, isExternallyManaged, isLineageReadOnly, selectionTarget]);

  // Compute resolved harness/model for the final step using the same
  // three-tier logic as regular steps, so defaults are shown correctly.
  const getFinalStepHarnessModel = () => {
    if (!finalStep || !isPromptStep(finalStep)) return {};
    if (finalStep._runtime?.harness ?? finalStep._runtime?.model) {
      const h = finalStep._runtime!.harness;
      const m = finalStep._runtime!.model;
      return {
        harnessId: h as HarnessId | undefined,
        harnessLabel: h ? getHarnessDisplayName(h) : undefined,
        harnessIsDefault: false,
        modelLabel: m,
        modelIsDefault: false,
      };
    }
    return getPendingHarnessModel(finalStep);
  };

  const finalStepColor = finalStep
    ? resolveStepColor({
        step: finalStep,
        harnessId: getFinalStepHarnessModel().harnessId,
        stepIndex: steps.length,
        stepColorMode: globalSettings.stepColorMode,
        settings: globalSettings.harnessColors,
      })
    : undefined;

  // Compute overrides for the final step (same logic as regular steps)
  const finalStepOverrides = finalStep
    ? getStepOverrides(finalStep)
    : undefined;

  /** Latest drag position dnd-kit measured, or `null` before the first one. */
  const dragPositionRef = useRef<number | null>(null);

  const collisionDetection = useMemo<CollisionDetection>(() => {
    const detect = pendingDragCollisionDetection(previewDragState);
    return (args) => {
      // `collisionRect` is the drag's *input* position: dnd-kit subtracts the
      // active node's re-measurement delta from the sensor translate, so it
      // resolves to `initialActiveNodeRect + translate` and moves only when a
      // sensor moves. That is the property `handleDragOver` needs and cannot
      // get from its own event — `event.delta` is the modified translate,
      // which shifts by a row height the instant the preview relocates a
      // row's DOM node. Recorded during render because collision detection
      // runs in the render that produces the `over` this drag reacts to;
      // nothing renders off it.
      dragPositionRef.current = args.collisionRect.top;
      return detect(args);
    };
  }, [previewDragState]);

  // A trailing parallel group is the only container with no slot below it, so
  // the tail is rendered (and listed) only for that case — everywhere else the
  // last step row's own id already means "drop below everything".
  const showPendingTail =
    canReorder && hasTrailingPendingGroup(previewDragState);
  const pendingDragItems = useMemo(
    () =>
      showPendingTail
        ? [...previewDragState.order, PENDING_TAIL_DRAG_ID]
        : previewDragState.order,
    [previewDragState.order, showPendingTail]
  );

  /**
   * Drag position at which `overDragId` was last updated. Every live-preview
   * recompute reflows the list (a row's DOM node can move between nested
   * `SortableContext`s), which makes dnd-kit re-measure every droppable
   * against a drag position that did not move; the new rects can resolve
   * `over` right back to a different id purely from that reflow, and
   * `onDragOver` fires on every `over` change. Nothing in that cycle needs the
   * user to move, so unless it's capped here it spins until React tears the
   * webview down with "Maximum update depth exceeded" (minified #185). At
   * most one `overDragId` update per measured position is enough: recomputing
   * the preview is pure and always starts from the same `baselineDragState`,
   * so refusing a redundant update never loses anything — `handleDragEnd`
   * resolves the drop from that same baseline regardless of how many
   * intermediate positions were skipped.
   */
  const lastAppliedPositionRef = useRef<number | null>(null);

  const handleDragStart = useCallback((event: DragStartEvent) => {
    lastAppliedPositionRef.current = null;
    setActiveDragId(String(event.active.id));
    // `over` isn't known yet at drag start — the first `onDragOver` fires
    // almost immediately and fills it in; until then the preview falls back
    // to `baselineDragState` (see `previewDragState`).
    setOverDragId(null);
    const initial = event.active.rect.current.initial;
    setDragOverlayRect(
      initial
        ? { top: initial.top, left: initial.left, width: initial.width }
        : null
    );
  }, []);

  const handleDragOver = useCallback((event: DragOverEvent) => {
    const overId = event.over ? String(event.over.id) : null;
    // The dragged row is rendered by the live preview at the slot the preview
    // put it in, so once it has moved at all, the pointer is sitting on top of
    // the row's *own* droppable and `over` resolves to the active id. That is
    // not a drop target: it says the preview already matches the pointer, so
    // the only correct response is to leave it alone. Feeding it through would
    // make `computeLivePreviewState` resolve a self-drop and fall back to the
    // untouched committed baseline — the row snapping out of wherever it was
    // previewed and back to where the drag began. It is worst on an upward
    // drag into a parallel group, where the previewed row lands squarely under
    // the pointer, so every other frame cancelled the one before it and the
    // first member slot could never be held long enough to drop onto.
    // The drag position is deliberately *not* recorded for this case: nothing
    // was applied, so a real target arriving at the same position still may.
    if (overId !== null && overId === String(event.active.id)) return;
    const position = dragPositionRef.current;
    if (position !== null && position === lastAppliedPositionRef.current) {
      return;
    }
    lastAppliedPositionRef.current = position;
    setOverDragId(overId);
  }, []);

  /**
   * Moves the hand-rolled overlay clone by mutating its transform directly on
   * the DOM node rather than through React state — this fires on every
   * pointer move, and routing it through `setState` would re-render the
   * whole panel every frame, reintroducing the jank the live-preview redesign
   * was meant to remove. See `dragOverlayNodeRef` for why this element exists
   * at all instead of dnd-kit's own `<DragOverlay>`.
   */
  const handleDragOverlayMove = useCallback((event: DragMoveEvent) => {
    const node = dragOverlayNodeRef.current;
    if (!node) return;
    node.style.transform = `translate3d(${event.delta.x}px, ${event.delta.y}px, 0)`;
  }, []);

  const handleDragCancel = useCallback((_event: DragCancelEvent) => {
    lastAppliedPositionRef.current = null;
    setActiveDragId(null);
    setOverDragId(null);
    setDragOverlayRect(null);
  }, []);

  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      // `overDragId` (not `event.over`) is the source of truth for the drop
      // target. Recomputing the live preview on every `onDragOver` reflows the
      // list, which makes dnd-kit re-measure every droppable — and at the
      // exact position where the drag is about to settle, that re-measurement
      // finds the *dragged row's own* rect has moved (via the reflow) to
      // where the target used to be, so a second collision pass at the same
      // position resolves `over` back to the active id itself. That second,
      // self-referencing pass is always what dnd-kit hands `onDragEnd` —
      // `overDragId` never picks it up because it is exactly the same
      // repeated-position bounce `lastAppliedPositionRef` already exists to
      // reject for the live preview (see its comment). Trusting `event.over`
      // here made a drop silently no-op whenever the settle-then-release
      // happened fast enough for that bounce to be the last thing dnd-kit
      // measured — reproducible on every drop, not just at the ends of the
      // list, but most visible there because there is nowhere left to
      // overshoot into that would otherwise re-arm a correct resolution.
      const overId =
        overDragId ?? (event.over ? String(event.over.id) : undefined);
      lastAppliedPositionRef.current = null;
      setActiveDragId(null);
      setOverDragId(null);
      setDragOverlayRect(null);
      const activeId = String(event.active.id);
      if (!overId) return;

      const outcome = resolvePendingDragEnd(
        baselineDragState,
        activeId,
        overId,
        currentStep,
        parallelGroups
      );
      // `applied` is what the drop resolved to and `preview` is what the list
      // was last rendered from. They are the same pure function of the same
      // baseline, so a mismatch here means `overDragId` moved between the last
      // render and the release; if instead they agree while the *screen*
      // disagreed, the model was right all along and a transform was painting
      // rows away from their slots.
      WebviewLog.trace(
        `[StepsDrag] drop active=${activeId} over=${overId} preview=${describePendingDragState(previewDragState)} applied=${
          outcome ? describePendingDragState(outcome.state) : "no-change"
        }`
      );
      if (!outcome) return;
      droppedLayoutRef.current = describePendingDragTopology(
        outcome.state,
        pendingBaseIndex
      );
      setOptimisticDragState(outcome.state);
      sendMessage(MESSAGE_TYPES.REORDER_PROMPTS, outcome.payload);

      const editorStore = useEditorStore.getState();
      const selected = editorStore.multiSelection;
      if (selected) {
        const absoluteOrder = outcome.payload.newPendingOrder.map(
          (offset) => offset + currentStep
        );
        const indices = remapIndicesThroughPermutation(
          selected.indices,
          absoluteOrder,
          currentStep
        );
        const anchor = remapIndicesThroughPermutation(
          [selected.anchorIndex],
          absoluteOrder,
          currentStep
        )[0];
        if (anchor !== undefined) {
          useEditorStore.setState({
            multiSelection: { indices, anchorIndex: anchor },
          });
        }
      }
      if (editorStore.selectionTarget.kind === FINAL_STEP_PHASES.QUEUE) {
        editorStore.cancelEdit();
      }
    },
    [
      baselineDragState,
      currentStep,
      overDragId,
      parallelGroups,
      pendingBaseIndex,
      previewDragState,
    ]
  );

  /**
   * The floating clone that follows the cursor while dragging — a full clone
   * of the real row (or, for a whole-group drag, the group's header bar),
   * reusing the same components and live slot/color resolution as the real
   * list. This is what decouples the dragged row's cursor-follow motion from
   * the real list's re-layout: the real row underneath only ever needs its
   * ordinary `isDragging` fade (already handled by
   * `SortableWorkflowStepWrapper` / `ParallelGroupPanel`), never to be kept
   * under the pointer itself.
   */
  function renderDragOverlayContent(): React.ReactNode {
    if (!activeDragId) return null;
    if (!isStepDragId(activeDragId)) {
      const group = parallelGroups.find(
        (candidate) => groupDragId(candidate.id) === activeDragId
      );
      if (!group) return null;
      return (
        <div className="flex items-center gap-2 rounded-sm border border-panel-border bg-sidebar-bg px-2 py-1.5 text-xs shadow-lg">
          <ParallelStepsIcon className="text-description-fg" />
          <span className="font-semibold">
            {formatParallelStepsLabel(group)}
          </span>
        </div>
      );
    }

    const index = absoluteIndexFromStepDragId(activeDragId);
    const step = steps[index];
    if (!step) return null;
    const slotNumber = resolveSlotNumber(activeDragId);
    const status = getStepStatus(step, index);
    const harnessModel = getStepHarnessModel(step, status);

    const containerId = findPendingDragContainer(
      previewDragState,
      activeDragId
    );
    const container = containerId
      ? previewDragState.containers[containerId]
      : undefined;
    const group = container?.groupId
      ? parallelGroups.find((candidate) => candidate.id === container.groupId)
      : undefined;
    let offsetInGroup: number | undefined;
    let colorGroupMembers: StepColorGroupMember[] | undefined;
    if (group && container) {
      offsetInGroup = container.items.indexOf(activeDragId);
      colorGroupMembers = container.items.map((itemId, offset) => {
        const memberIndex = absoluteIndexFromStepDragId(itemId);
        const memberStep = steps[memberIndex];
        return {
          step: memberStep,
          harnessId: getStepHarnessModel(
            memberStep,
            getStepStatus(memberStep, memberIndex)
          ).harnessId,
          offsetInGroup: offset,
        };
      });
    }
    const stepColor = resolveStepColor({
      step,
      harnessId: harnessModel.harnessId,
      stepIndex: slotNumber - 1,
      group,
      offsetInGroup,
      stepColorMode: globalSettings.stepColorMode,
      settings: globalSettings.harnessColors,
      groupMembers: colorGroupMembers,
    });

    const companionCount = container?.items.length ?? 1;
    return (
      <div className="relative overflow-hidden rounded-sm border border-panel-border bg-editor-bg shadow-lg">
        <WorkflowStepRowFrame
          index={index}
          slotNumber={slotNumber}
          status={status}
          stepColor={stepColor}
          isCurrent={false}
        >
          <WorkflowStepRow
            step={step}
            index={index}
            slotNumber={slotNumber}
            currentStep={currentStep}
            executionState={executionState}
            parallelGroups={parallelGroups}
            allSteps={steps}
            status={status}
            retryState={retryStates[index]}
            latestOutput={getLatestOutput(index)}
            liveContextWindow={liveContextWindow?.[index]}
            isCurrent={false}
            isSelected={false}
            canSetStartPosition={false}
            startPositionDirection="forward"
            setPositionTarget={index}
            isExecutionTargetLocked={false}
            getStepHarnessModel={getStepHarnessModel}
            getStepOverrides={getStepOverrides}
            onStepClick={() => {}}
            onSetStartPosition={() => {}}
            onOpenContextMenu={() => {}}
          />
        </WorkflowStepRowFrame>
        {companionCount > 1 && (
          <span className="absolute right-1 top-1 rounded-full bg-badge-bg px-1.5 text-xxs font-semibold text-badge-fg">
            +{companionCount - 1}
          </span>
        )}
      </div>
    );
  }

  // In mobile mode (onRequestClose present), disable all collapse interactions —
  // the panel is a full-screen overlay and has its own close button.
  const isMobileMode = Boolean(onRequestClose);

  function handleToggle() {
    if (isMobileMode) return;
    triggerPanelAnimation();
    togglePromptsCollapse();
  }
  const headerTap = useTouchTap(handleToggle);
  const requestSidebarTap = useTouchTap((event) => {
    event.stopPropagation();
    onRequestSidebar?.();
  });

  if (stepsCollapsed && !isMobileMode) {
    return (
      <StepChipRail
        onExpand={handleToggle}
        getStepHarnessModel={getStepHarnessModel}
      />
    );
  }

  return (
    <div className="cy-touch-text flex flex-col h-full bg-editor-bg cy-no-select">
      {/* Header — clickable to collapse in desktop mode; non-interactive in mobile */}
      <div
        ref={headerRef}
        className={`cy-panel-header px-2 bg-sidebar-bg transition-colors${isMobileMode ? "" : " cursor-pointer select-none text-description-fg hover:text-foreground"}`}
        {...(isMobileMode ? {} : headerTap)}
        role={isMobileMode ? undefined : "button"}
        aria-label={isMobileMode ? undefined : "Collapse steps"}
        title={
          isMobileMode
            ? undefined
            : withPanelShortcutHint(
                "Collapse steps",
                PANEL_SHORTCUT_TARGETS.STEPS
              )
        }
        tabIndex={isMobileMode ? undefined : 0}
        onKeyDown={
          isMobileMode
            ? undefined
            : (e) => e.key === KEYBOARD_KEYS.ENTER && handleToggle()
        }
      >
        {/* Left: collapse chevron (desktop) OR collapse-to-sidebar arrow (mobile fullwidth) */}
        {!isMobileMode && (
          <Icon
            name="chevron-right"
            className="rotate-90 transition-transform duration-150"
          />
        )}
        {onRequestSidebar && (
          <button
            type="button"
            className="icon-btn cy-section-header-btn"
            {...requestSidebarTap}
            title="Collapse to sidebar"
            aria-label="Collapse steps to sidebar"
          >
            <Icon name="chevron-left" />
          </button>
        )}
        <Icon name="list-ordered" className="ml-1" />
        <span className="text-xs font-semibold uppercase tracking-wide ml-1.5">
          Steps
        </span>
        <div className="flex-1" />
        {/* Inside the collapse-on-click header: clicks and Enter/Space on the
            button must not reach it, or opening the menu collapses the panel. */}
        <button
          type="button"
          className="cy-mode-switch-trigger h-(--cy-section-header-button) mr-1 normal-case tracking-normal"
          aria-label="Add step"
          aria-haspopup="menu"
          title={
            addStepAvailability.disabled
              ? (addStepAvailability.disabledTitle ??
                "Steps can't be added right now")
              : "Add a step to the end of the queue without running it"
          }
          disabled={addStepAvailability.disabled}
          onClick={(e) => {
            e.stopPropagation();
            const rect = e.currentTarget.getBoundingClientRect();
            openAddStepMenu(rect.left, rect.bottom + 2);
          }}
          onKeyDown={(e) => e.stopPropagation()}
        >
          <Icon name="add" />
          {!isHeaderNarrow && <span>Add</span>}
          <Icon name="chevron-down" />
        </button>
        {onRequestClose && (
          <ExitButton
            className="ml-1"
            onClick={(e) => {
              e.stopPropagation();
              onRequestClose();
            }}
            title="Close steps"
            aria-label="Close steps panel"
          />
        )}
      </div>

      <StepCounter narrow={isHeaderNarrow} />

      {/* Step list */}
      <div
        ref={followOutputRef}
        className={`flex-1 overflow-y-auto min-h-0${isStepListBlocked ? " opacity-60 select-none" : ""}`}
        role="listbox"
        tabIndex={0}
        {...{ [SELECT_ALL_SCOPE_ATTRIBUTE]: SELECT_ALL_SCOPES.HANDLED }}
        onClick={(e) => {
          // Deselect the current step when clicking blank space in the list.
          // Only fire when the click target is this container itself (not a child).
          if (e.target === e.currentTarget) {
            useEditorStore.getState().clearMultiSelection();
            deselect();
          }
        }}
        onContextMenu={(e) => {
          // Only open the paste menu when right-clicking blank background
          // (step items call e.stopPropagation() so they won't bubble here).
          e.preventDefault();
          openPasteToEndMenu(e.clientX, e.clientY);
        }}
        {...bgLongPressHandlers}
        onKeyDown={(e) => {
          if (e.key === KEYBOARD_KEYS.ESCAPE) {
            useEditorStore.getState().clearMultiSelection();
            deselect();
            return;
          }

          if (
            e.key === KEYBOARD_KEYS.DELETE &&
            !e.ctrlKey &&
            !e.metaKey &&
            !e.altKey &&
            !e.shiftKey &&
            !isEditableClipboardTarget(e.target)
          ) {
            if (isExternallyManaged || isLineageReadOnly) return;
            e.preventDefault();
            handleDeleteSelection();
            return;
          }

          if (
            (e.ctrlKey || e.metaKey) &&
            !e.altKey &&
            !e.shiftKey &&
            e.key.toLowerCase() === "a" &&
            !isEditableClipboardTarget(e.target)
          ) {
            e.preventDefault();
            if (allowSelection) useEditorStore.getState().selectAllSteps();
            return;
          }

          if (
            !e.ctrlKey ||
            e.altKey ||
            e.metaKey ||
            e.shiftKey ||
            isEditableClipboardTarget(e.target)
          ) {
            return;
          }

          const key = e.key.toLowerCase();
          if (key === "c") {
            if (selectionTarget.kind !== FINAL_STEP_PHASES.QUEUE) {
              return;
            }
            e.preventDefault();
            handleSelectedStepCopy();
            return;
          }

          if (key === "v") {
            if (
              isExternallyManaged ||
              isLineageReadOnly ||
              !canPasteStep ||
              selectionTarget.kind !== FINAL_STEP_PHASES.QUEUE
            ) {
              return;
            }
            e.preventDefault();
            handleSelectedStepPaste();
          }
        }}
      >
        {steps.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-full gap-3 p-6 text-center">
            <p className="text-xs font-medium text-foreground">
              No workflow steps yet
            </p>
            <button
              type="button"
              className="rounded-sm bg-btn-bg px-3 py-1.5 text-xs font-medium text-btn-fg hover:bg-btn-hover"
              disabled={addStepAvailability.disabled}
              onClick={(e) => {
                const rect = e.currentTarget.getBoundingClientRect();
                openAddStepMenu(rect.left, rect.bottom + 2);
              }}
            >
              Add a step
            </button>
            {!isInlineProjection && (
              <button
                type="button"
                className="rounded-sm bg-btn-secondary-bg px-3 py-1.5 text-xs font-medium text-btn-secondary-fg hover:bg-btn-secondary-hover"
                onClick={() => sendMessage(MESSAGE_TYPES.NEW_WORKFLOW)}
              >
                Create from Template
              </button>
            )}
            <p className="text-xxs text-description-fg">
              Or write a prompt in the editor
              {isMobileMode ? " below the steps list" : ""} and press Queue (+)
              to add it, or Send to run it now.
            </p>
            <p className="text-xxs text-description-fg">
              Or ask the built-in <code>ctrlyoke-tech-support</code> agent for
              help getting started.
            </p>
            <a
              href={DOCS_URLS.ROOT}
              target="_blank"
              rel="noreferrer"
              className="text-xxs text-link-fg hover:underline"
            >
              {DOCS_URLS.ROOT.replace(/^https:\/\//, "")}
            </a>
          </div>
        ) : (
          <div className="relative py-1">
            {/* Done steps (indices 0..doneStepCount-1).
                doneStepCount is capped at currentStep to guarantee no overlap with
                the pending section (which starts at currentStep). History entries
                are NOT used to further cap doneStepCount: a step should remain
                visible even if its output wasn't captured in the current history
                file (e.g. script step ran in session 1, AI step ran in
                session 2 appended to the same history, or output capture failed). */}
            {(() => {
              const doneStepCount = currentStep;
              const dividersAfter = (stepIndex: number) =>
                finalPassDividerPositions
                  .filter((position) => position.stepIndex === stepIndex)
                  .map(({ loopIndex }) => (
                    <FinalPassDivider
                      key={`final-pass-${loopIndex}`}
                      loopIndex={loopIndex}
                      durationSeconds={getFinalPassDurationSeconds(
                        !!finalStep && isSubWorkflowStep(finalStep),
                        loopIndex,
                        getStepAttempts({
                          kind: FINAL_STEP_PHASES.FINAL_STEP,
                          index: loopIndex,
                        }),
                        useUiStore.getState().childRunRows
                      )}
                      iconClass={getStepKindIconClass(
                        finalStep ? getStepType(finalStep) : undefined
                      )}
                      stepColor={finalStepColor}
                      onSelect={handleFinalPassSelect}
                    />
                  ));
              const doneRows = steps
                .slice(0, doneStepCount)
                .flatMap((step, sliceIdx) => {
                  const index = sliceIdx;
                  // Any group anchored in the done range renders here as one
                  // container, including a group the boundary runs through (see
                  // `straddlingParallelGroup`) — its still-pending members are
                  // drawn inside it rather than as loose rows further down.
                  const group = parallelGroups.find(
                    (candidate) => candidate.startIndex === index
                  );
                  if (group)
                    return [
                      renderParallelGroup(group),
                      ...dividersAfter(group.endIndex),
                    ];
                  if (
                    parallelGroups.some(
                      (candidate) =>
                        index > candidate.startIndex &&
                        index <= candidate.endIndex
                    )
                  ) {
                    return [];
                  }
                  const slotNumber = index + 1;
                  const status = getStepStatus(step, index);
                  const retryState = retryStates[index];
                  const latestOutput = getLatestOutput(index);
                  const isSelected = selectedStepIndices.has(index);
                  const isExecutionTargetLocked =
                    isStepExecutionLocked(
                      step,
                      index,
                      currentStep,
                      executionState
                    ) ||
                    (executionOwnsCurrentStep(executionState, finalStepPhase) &&
                      index === currentStep);
                  // No group context to resolve: every grouped step, settled or
                  // not, is rendered by `ParallelGroupPanel` above.
                  const stepColor = resolveStepColor({
                    step,
                    harnessId: getStepHarnessModel(step, status).harnessId,
                    stepIndex: index,
                    stepColorMode: globalSettings.stepColorMode,
                    settings: globalSettings.harnessColors,
                  });
                  return [
                    <WorkflowStepRowFrame
                      key={`step-${index}-${step.name || ""}`}
                      index={index}
                      slotNumber={slotNumber}
                      status={status}
                      stepColor={stepColor}
                      isCurrent={isStepExecuting(
                        executionState,
                        index,
                        currentStep,
                        activeStepIndices,
                        finalStepPhase
                      )}
                    >
                      <WorkflowStepRow
                        step={step}
                        stepColorMode={globalSettings.stepColorMode}
                        harnessColorSettings={globalSettings.harnessColors}
                        index={index}
                        slotNumber={slotNumber}
                        currentStep={currentStep}
                        executionState={executionState}
                        parallelGroups={parallelGroups}
                        allSteps={steps}
                        status={status}
                        retryState={retryState}
                        latestOutput={latestOutput}
                        liveContextWindow={liveContextWindow?.[index]}
                        isCurrent={isStepExecuting(
                          executionState,
                          index,
                          currentStep,
                          activeStepIndices,
                          finalStepPhase
                        )}
                        isSelected={isSelected}
                        allowSelection={allowSelection}
                        canSetStartPosition={canChangeStartPosition}
                        startPositionDirection="rewind"
                        setPositionTarget={index}
                        isExecutionTargetLocked={isExecutionTargetLocked}
                        hideBorderBottom={
                          sliceIdx === doneStepCount - 1 &&
                          doneStepCount < steps.length
                        }
                        dimmed
                        getStepHarnessModel={getStepHarnessModel}
                        getStepOverrides={getStepOverrides}
                        onStepClick={handleStepClick}
                        onSetStartPosition={handleSetStartPosition}
                        onOpenContextMenu={openContextMenu}
                      />
                    </WorkflowStepRowFrame>,
                    ...dividersAfter(index),
                  ];
                });
              // A pass that ran before every step, such as one that queued them.
              return [...dividersAfter(-1), ...doneRows];
            })()}

            {/* Sortable pending steps (currentStep..end) — includes current step */}
            <DndContext
              sensors={sensors}
              collisionDetection={collisionDetection}
              onDragStart={handleDragStart}
              onDragMove={handleDragOverlayMove}
              onDragOver={handleDragOver}
              onDragEnd={handleDragEnd}
              onDragCancel={handleDragCancel}
            >
              <SortableContext
                items={pendingDragItems}
                strategy={livePreviewSortingStrategy}
              >
                {(() => {
                  return previewDragState.order.map(
                    (containerId, orderIndex) => {
                      const container =
                        previewDragState.containers[containerId];
                      if (!container) return null;
                      if (container.groupId) {
                        const group = parallelGroups.find(
                          (candidate) => candidate.id === container.groupId
                        );
                        return group ? renderParallelGroup(group, true) : null;
                      }

                      const id =
                        activeDragId && container.items.includes(activeDragId)
                          ? activeDragId
                          : container.items[0];
                      if (!id) return null;
                      const index = absoluteIndexFromStepDragId(id);
                      const step = steps[index];
                      if (!step) return null;
                      const isCurrentStep = index === currentStep;
                      const status = getStepStatus(step, index);
                      const retryState = retryStates[index];
                      const latestOutput = getLatestOutput(index);
                      const isCurrent = isStepExecuting(
                        executionState,
                        index,
                        currentStep,
                        activeStepIndices,
                        finalStepPhase
                      );
                      const isSelected = selectedStepIndices.has(index);
                      const setPositionTarget = index;
                      // From the live preview's own numbering (see
                      // `computeDisplaySlots`) — the row's current rendered
                      // position, not its identity, so it can never collide
                      // with a neighbour's number mid-drag.
                      const slotNumber = resolveSlotNumber(id);
                      const isExecutionTargetLocked =
                        isStepExecutionLocked(
                          step,
                          index,
                          currentStep,
                          executionState
                        ) ||
                        (executionOwnsCurrentStep(
                          executionState,
                          finalStepPhase
                        ) &&
                          isCurrentStep);
                      return (
                        <SortableWorkflowStepWrapper
                          key={id}
                          id={id}
                          disabled={!canReorder || isExecutionTargetLocked}
                          slotNumber={slotNumber}
                          showPauseBoundaryBefore={
                            isPaused && currentStep > 0 && orderIndex === 0
                          }
                          step={step}
                          index={index}
                          stepColorMode={globalSettings.stepColorMode}
                          harnessColorSettings={globalSettings.harnessColors}
                          currentStep={currentStep}
                          executionState={executionState}
                          status={status}
                          retryState={retryState}
                          latestOutput={latestOutput}
                          liveContextWindow={liveContextWindow?.[index]}
                          isCurrent={isCurrent}
                          isSelected={isSelected}
                          allowSelection={allowSelection}
                          canSetStartPosition={
                            canChangeStartPosition && !isCurrentStep
                          }
                          startPositionDirection="forward"
                          setPositionTarget={setPositionTarget}
                          isExecutionTargetLocked={isExecutionTargetLocked}
                          getStepHarnessModel={getStepHarnessModel}
                          getStepOverrides={getStepOverrides}
                          onStepClick={handleStepClick}
                          onSetStartPosition={handleSetStartPosition}
                          onOpenContextMenu={openContextMenu}
                        />
                      );
                    }
                  );
                })()}
                {showPendingTail && <PendingTailDropSlot />}
              </SortableContext>
              {activeDragId && dragOverlayRect && (
                <div
                  ref={dragOverlayNodeRef}
                  style={{
                    position: "fixed",
                    top: dragOverlayRect.top,
                    left: dragOverlayRect.left,
                    width: dragOverlayRect.width,
                    zIndex: 999,
                    pointerEvents: "none",
                    transform: "translate3d(0px, 0px, 0)",
                  }}
                >
                  {renderDragOverlayContent()}
                </div>
              )}
            </DndContext>
          </div>
        )}
      </div>

      {isPaused &&
        currentStep === steps.length &&
        finalStep &&
        finalStep.enabled !== false && (
          <div className="relative h-0 shrink-0">
            <PauseBoundary />
          </div>
        )}
      <FinalStepFooter
        finalStep={finalStep}
        stepColor={finalStepColor}
        status={finalStepStatus}
        loopCount={finalStepLoopCount}
        phase={finalStepPhase}
        isExecuting={isFinalStepExecuting(
          executionState,
          finalStepStatus,
          finalStepPhase
        )}
        isExpanded={finalStepFooterExpanded}
        isSelected={selectionTarget.kind === FINAL_STEP_PHASES.FINAL_STEP}
        isReadOnly={finalStepIsReadOnly}
        isNarrow={isHeaderNarrow}
        isDisabled={finalStep?.enabled === false}
        onSelect={handleFinalStepSelect}
        onSelectPass={handleFinalPassSelect}
        onToggleExpanded={toggleFinalStepFooterExpanded}
        onToggleEnabled={handleToggleFinalStepEnabled}
        onContextMenu={openFinalStepContextMenu}
        {...getFinalStepHarnessModel()}
        latestOutput={finalStepLatestOutput}
        warnings={runWarnings}
        liveContextWindow={liveFinalStepContextWindow[finalStepLoopCount]}
        overrides={finalStepOverrides}
      />
      {contextMenuPortal}
      {setPositionModal}
      {deleteModal}
      {pasteToEndMenuPortal}
      {finalStepContextMenuPortal}
    </div>
  );
};

WorkflowStepsPanelInner.displayName = "WorkflowStepsPanel";

export const WorkflowStepsPanel = React.memo(WorkflowStepsPanelInner);
