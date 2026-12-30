import React from "react";
import {
  ACTIVE_EXECUTION_STATES,
  formatStepChildRunsButton,
  joinStepChildRunLabel,
  KEYBOARD_KEYS,
  STEP_LIST_READ_ONLY_LABEL,
  SUB_WORKFLOW_DASHBOARD_LABELS,
  type ExecutionState,
} from "@root/types/DashboardConstants";
import type { StepChildRunEntry } from "@root/types/WebviewMessageTypes";
import { formatFinalPassLabel } from "@root/utils/FinalStepLabels";
import { getVsCodeApi } from "@hooks/useVsCodeApi";
import { useClickOutside } from "@hooks/useClickOutside";
import { useIsStepListBlocked } from "@hooks/useIsStepListBlocked";
import { useDropdownPortalPosition } from "@hooks/useDropdownPortalPosition";
import { constrainPopupToViewport } from "@utils/dropdownUtils";
import { enabledMenuItems, moveMenuFocus } from "@utils/menuKeyboardNavigation";
import { useUiStore } from "@store/uiStore";
import { openChildRunAddress } from "@utils/inlineAddressNavigation";
import {
  requestDeleteChildRun,
  requestStepChildRuns,
  stepChildRunEntryAddress,
  type StepChildRunsMenuInput,
} from "@utils/stepChildRuns";
import { DropdownPortal } from "../shared/DropdownPortal";
import { ExecutionStateBadge } from "../shared/ExecutionStateBadge";
import { Icon } from "../shared/Icon";
import { DeleteChildRunModal } from "./DeleteChildRunModal";

const LABELS = SUB_WORKFLOW_DASHBOARD_LABELS;

/**
 * The popup is sized by its rows, not by the small trigger button: "Run 10 ·
 * Pass 2 · Attempt 3" plus a state badge needs far more than the button's
 * width. It stays inside these bounds and inside the viewport.
 */
const POPUP_MIN_WIDTH_PX = 256;
const POPUP_MAX_WIDTH_PX = 480;

/** "Pass 2 · Attempt 3", "Attempt 1", prefixed with "Run 4" for another run. */
function entryLabel(entry: StepChildRunEntry): string {
  const parts: string[] = [];
  if (!entry.inThisRun) parts.push(`${LABELS.runsRunPrefix} ${entry.runId}`);
  if (entry.pass !== undefined) parts.push(formatFinalPassLabel(entry.pass));
  parts.push(`${LABELS.runsAttemptPrefix} ${entry.attempt}`);
  return joinStepChildRunLabel(parts);
}

const isActive = (state: ExecutionState): boolean =>
  ACTIVE_EXECUTION_STATES.has(state);

/**
 * "Runs of this step": the button on a workflow step's row (and the final-step
 * card) that lists the step's child runs. "This run"
 * holds every attempt (and pass) under the run on screen; "Other runs" the
 * lineage's other runs, for a level-1 step. Choosing one opens the merged view
 * at that address; **Delete** removes an attempt permanently, after a
 * confirmation. The host answers each request with the whole list.
 */
export const StepChildRunsMenu: React.FC<{ menu: StepChildRunsMenuInput }> = ({
  menu,
}) => {
  const [open, setOpen] = React.useState(false);
  const [pendingDelete, setPendingDelete] =
    React.useState<StepChildRunEntry | null>(null);
  const requestRef = React.useRef<string | null>(null);
  // Mirrors requestRef for rendering: the store holds one list for whichever
  // menu asked last, and only that menu may show its entries and count.
  const [requestId, setRequestId] = React.useState<string | null>(null);
  const identity = JSON.stringify([menu.parent, menu.stepKey]);
  const isStepListBlocked = useIsStepListBlocked();
  const buttonRef = React.useRef<HTMLButtonElement>(null);
  const popupRef = React.useRef<HTMLDivElement>(null);
  const anchoredPos = useDropdownPortalPosition(buttonRef, open, "50vh");
  const popupPos = React.useMemo(() => {
    if (!anchoredPos) return null;
    const horizontal = constrainPopupToViewport({
      left: anchoredPos.left,
      minWidth: POPUP_MIN_WIDTH_PX,
      maxWidth: POPUP_MAX_WIDTH_PX,
    });
    return {
      ...anchoredPos,
      left: horizontal.left,
      width: undefined,
      minWidth: horizontal.minWidth,
      maxWidth: horizontal.maxWidth,
    };
  }, [anchoredPos]);
  const list = useUiStore((state) => state.stepChildRuns);
  const entries =
    requestId !== null && list?.requestId === requestId
      ? (list.entries ?? null)
      : null;

  const close = React.useCallback(() => {
    setOpen(false);
    if (useUiStore.getState().stepChildRuns?.requestId === requestRef.current) {
      useUiStore.getState().clearStepChildRuns();
    }
    requestRef.current = null;
    setRequestId(null);
  }, []);
  // The confirmation is a modal over the page: the click that confirms it
  // lands outside the popup, which must not close the menu behind it.
  useClickOutside([buttonRef, popupRef], open && !pendingDelete, close);
  // The popup is fixed to the button; a page that moves under it would leave it dangling.
  React.useEffect(
    () => () => {
      if (
        useUiStore.getState().stepChildRuns?.requestId === requestRef.current
      ) {
        useUiStore.getState().clearStepChildRuns();
      }
    },
    []
  );

  const previousIdentity = React.useRef(identity);
  React.useEffect(() => {
    if (previousIdentity.current !== identity) {
      previousIdentity.current = identity;
      close();
      setPendingDelete(null);
    }
  }, [identity, close]);

  // Opened from the keyboard (a click with no pointer, detail 0): focus moves
  // into the list once its entries arrive, as in any menu.
  const focusOnOpenRef = React.useRef(false);
  React.useEffect(() => {
    if (!open || entries === null || !focusOnOpenRef.current) return;
    const popup = popupRef.current;
    if (!popup) return;
    focusOnOpenRef.current = false;
    enabledMenuItems(popup)[0]?.focus({ preventScroll: true });
  }, [open, entries, popupPos]);

  const closeToButton = () => {
    close();
    buttonRef.current?.focus({ preventScroll: true });
  };
  const handleMenuKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === KEYBOARD_KEYS.ESCAPE || event.key === KEYBOARD_KEYS.TAB) {
      event.preventDefault();
      event.stopPropagation();
      closeToButton();
      return;
    }
    moveMenuFocus(event, event.currentTarget);
  };

  const toggle = (event: React.MouseEvent) => {
    event.stopPropagation();
    if (open) {
      close();
      return;
    }
    focusOnOpenRef.current = event.detail === 0;
    requestRef.current = requestStepChildRuns(menu);
    useUiStore.getState().beginStepChildRuns(requestRef.current);
    setRequestId(requestRef.current);
    setOpen(true);
  };

  const thisRun = entries?.filter((entry) => entry.inThisRun) ?? [];
  const otherRuns = entries?.filter((entry) => !entry.inThisRun) ?? [];
  const count = entries ? thisRun.length : menu.thisRunCount;
  const label = formatStepChildRunsButton(count);

  const choose = (entry: StepChildRunEntry) => {
    openChildRunAddress(
      getVsCodeApi(),
      stepChildRunEntryAddress(menu.parent.workflowKey, entry)
    );
    close();
  };

  const confirmDelete = () => {
    if (pendingDelete) {
      requestDeleteChildRun(
        stepChildRunEntryAddress(menu.parent.workflowKey, pendingDelete)
      );
    }
    setPendingDelete(null);
  };

  const renderEntry = (entry: StepChildRunEntry) => {
    const entryName = entryLabel(entry);
    return (
      <li
        role="none"
        key={`${entry.runRef}/${entry.child.map((c) => `${c.segment}#${c.attempt}`).join("/")}`}
        className="flex items-center gap-1"
      >
        <button
          type="button"
          role="menuitem"
          className="cy-dropdown-row flex min-w-0 flex-1 items-center gap-2 rounded-sm border-0 bg-transparent px-2 py-1 text-left text-sm text-foreground hover:bg-list-hover-bg"
          onClick={() => choose(entry)}
        >
          <span className="truncate" title={entryName}>
            {entryName}
          </span>
          {entry.current && (
            <span className="text-xxs text-description-fg">
              {LABELS.runsCurrent}
            </span>
          )}
          <ExecutionStateBadge
            state={entry.executionState}
            className="ml-auto shrink-0"
          />
        </button>
        <button
          type="button"
          role="menuitem"
          className="shrink-0 rounded-sm border-0 bg-transparent px-1 text-description-fg hover:text-error-fg disabled:opacity-40"
          aria-label={`${LABELS.runsDelete} ${entryName}`}
          title={
            isStepListBlocked
              ? STEP_LIST_READ_ONLY_LABEL
              : LABELS.runsDeleteTitle
          }
          disabled={isStepListBlocked || isActive(entry.executionState)}
          onClick={() => setPendingDelete(entry)}
        >
          <Icon name="trash" />
        </button>
      </li>
    );
  };

  const section = (title: string, rows: StepChildRunEntry[], empty?: string) =>
    (rows.length > 0 || empty) && (
      <div role="group" aria-label={title}>
        <h4
          aria-hidden="true"
          className="px-2 pt-1 text-xxs uppercase text-description-fg"
        >
          {title}
        </h4>
        {rows.length === 0 ? (
          <p className="px-2 py-1 text-sm text-description-fg">{empty}</p>
        ) : (
          <ul role="none" className="m-0 list-none p-0">
            {rows.map(renderEntry)}
          </ul>
        )}
      </div>
    );

  return (
    <>
      {/* A closed select, not a link: it always opens the list. The row's
          chevron is the one-click way into the latest attempt. */}
      <button
        ref={buttonRef}
        type="button"
        className="cy-select-trigger inline-flex h-5 w-auto gap-1 px-1.5 py-0 align-middle text-xxs"
        aria-haspopup="menu"
        aria-expanded={open}
        title={LABELS.runsButtonTitle}
        aria-label={menu.stepName ? `${label}: ${menu.stepName}` : label}
        onClick={toggle}
      >
        <span>{label}</span>
        <Icon name={open ? "chevron-up" : "chevron-down"} />
      </button>
      <DropdownPortal
        isOpen={open}
        popupPos={popupPos}
        ref={popupRef}
        role="menu"
        ariaLabel={label}
        onKeyDown={handleMenuKeyDown}
        className="w-max overflow-y-auto p-1"
      >
        {entries === null ? (
          <p className="px-2 py-1 text-sm text-description-fg">
            {LABELS.runsLoading}
          </p>
        ) : entries.length === 0 ? (
          <p className="px-2 py-1 text-sm text-description-fg">
            {LABELS.runsEmpty}
          </p>
        ) : (
          <>
            {section(
              LABELS.runsThisRun,
              thisRun,
              "runRef" in menu.parent ? LABELS.runsEmptyThisRun : undefined
            )}
            {section(LABELS.runsOtherRuns, otherRuns)}
          </>
        )}
      </DropdownPortal>
      <DeleteChildRunModal
        subject={pendingDelete ? entryLabel(pendingDelete) : null}
        onConfirm={confirmDelete}
        onCancel={() => setPendingDelete(null)}
      />
    </>
  );
};
