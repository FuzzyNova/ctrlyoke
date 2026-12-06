import React from "react";
import {
  INLINE_PROJECTION_UI_TEXT,
  INLINE_TEST_RUN_ICON,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "@root/types/DashboardConstants";
import type { RunRef, WorkflowKey } from "@root/types/CtrlYokeTypes";
import { useClickOutside } from "@hooks/useClickOutside";
import { useDropdownPortalPosition } from "@hooks/useDropdownPortalPosition";
import { useUiStore } from "@store/uiStore";
import { constrainPopupToViewport } from "@utils/dropdownUtils";
import { workflowViewAddressKey } from "@utils/viewAddress";
import {
  INLINE_TEST_RUN_LIST_STATUSES,
  useInlineTestRunStore,
} from "@store/inlineTestRunStore";
import { openTestRunAsFrame } from "@utils/inlineTestRunNavigation";
import { DropdownPortal } from "../shared/DropdownPortal";
import { ExecutionStateBadge } from "../shared/ExecutionStateBadge";
import { Icon } from "../shared/Icon";

const POPUP_MIN_WIDTH = 240;
const POPUP_MAX_HEIGHT = "50vh";

/**
 * The projection's run panel, in the breadcrumb bar: the Test runs of the
 * open inline workflow's path, newest first, each labelled **Test run**. They
 * live here and not in the parent's history dropdown. Choosing one opens it
 * as a frame. (The header's Run / Pause / Stop act on the active one.)
 *
 * Built like the editor header's `StepTypePicker`: the same trigger style and
 * the shared dropdown portal, so it closes on an outside click and animates.
 */
export const InlineTestRunsMenu: React.FC = () => {
  const [open, setOpen] = React.useState(false);
  const buttonRef = React.useRef<HTMLButtonElement>(null);
  const popupRef = React.useRef<HTMLDivElement>(null);
  const address = useUiStore((s) => {
    const viewed = s.displayedViewAddress;
    return viewed?.kind === WORKFLOW_VIEW_ADDRESS_KIND.INLINE ? viewed : null;
  });
  const pathKey = address ? workflowViewAddressKey(address) : null;
  const list = useInlineTestRunStore((s) =>
    pathKey ? s.runLists[pathKey] : undefined
  );

  const rawPosition = useDropdownPortalPosition(
    buttonRef,
    open,
    POPUP_MAX_HEIGHT
  );
  const popupPos = React.useMemo(() => {
    if (!rawPosition) return null;
    const constrained = constrainPopupToViewport({
      left: rawPosition.left,
      minWidth: POPUP_MIN_WIDTH,
      preferredWidth: POPUP_MIN_WIDTH,
    });
    return {
      ...rawPosition,
      left: constrained.left,
      width: undefined,
      minWidth: constrained.minWidth,
      maxWidth: constrained.maxWidth,
    };
  }, [rawPosition]);

  const close = () => setOpen(false);
  useClickOutside([buttonRef, popupRef], open, close);

  const toggle = () => {
    if (!open && address) useInlineTestRunStore.getState().requestRuns(address);
    setOpen(!open);
  };

  const closeOnEscape = (event: React.KeyboardEvent) => {
    if (event.key !== "Escape" || !open) return;
    event.stopPropagation();
    close();
    buttonRef.current?.focus();
  };

  const openRun = (
    runRef: RunRef,
    workflowKey: WorkflowKey,
    crumbLabel: string
  ) => {
    if (!address) return;
    const ui = useUiStore.getState();
    close();
    openTestRunAsFrame({
      workflowKey,
      runRef,
      base: address.base,
      inlinePath: address.inlinePath,
      frameLabels: ui.inlineFrames.map((frame) => frame.label),
      crumbLabel,
    });
  };

  const runs =
    list?.status === INLINE_TEST_RUN_LIST_STATUSES.LOADED ? list.runs : null;

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className="cy-mode-switch-trigger"
        onClick={toggle}
        onKeyDown={closeOnEscape}
        aria-haspopup="true"
        aria-expanded={open}
        aria-label={INLINE_PROJECTION_UI_TEXT.TEST_RUNS_MENU_LABEL}
        title={INLINE_PROJECTION_UI_TEXT.TEST_RUNS_MENU_LABEL}
      >
        <Icon name={INLINE_TEST_RUN_ICON} className="text-sm" />
        <span>{INLINE_PROJECTION_UI_TEXT.TEST_RUNS_BUTTON}</span>
        <Icon name="chevron-down" className="text-xxs" />
      </button>
      <DropdownPortal
        isOpen={open}
        popupPos={popupPos}
        ref={popupRef}
        className="overflow-y-auto"
      >
        {runs === null || runs.length === 0 ? (
          <p className="m-0 px-2 py-1.5 text-xs text-description-fg">
            {runs === null
              ? INLINE_PROJECTION_UI_TEXT.TEST_RUNS_LOADING
              : INLINE_PROJECTION_UI_TEXT.TEST_RUNS_EMPTY}
          </p>
        ) : (
          <ul
            aria-label={INLINE_PROJECTION_UI_TEXT.TEST_RUNS_MENU_LABEL}
            className="m-0 list-none p-0"
          >
            {runs.map((entry) => (
              <li key={entry.summary.runRef}>
                <button
                  type="button"
                  className="cy-dropdown-row flex w-full items-center gap-2 border-0 bg-transparent px-2 py-1.5 text-left text-xs text-foreground hover:bg-list-hover-bg hover:text-list-highlight-fg cursor-pointer"
                  onKeyDown={closeOnEscape}
                  onClick={() =>
                    openRun(
                      entry.summary.runRef,
                      entry.summary.workflowKey,
                      entry.crumbLabel
                    )
                  }
                >
                  <Icon
                    name={INLINE_TEST_RUN_ICON}
                    className="text-sm shrink-0"
                  />
                  <span className="truncate">{entry.crumbLabel}</span>
                  <ExecutionStateBadge
                    state={entry.summary.executionState}
                    className="ml-auto shrink-0"
                  />
                </button>
              </li>
            ))}
          </ul>
        )}
      </DropdownPortal>
    </>
  );
};
