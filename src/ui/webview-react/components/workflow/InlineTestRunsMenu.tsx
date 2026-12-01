import React from "react";
import {
  INLINE_PROJECTION_UI_TEXT,
  INLINE_TEST_RUN_ICON,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "@root/types/DashboardConstants";
import type { RunRef, WorkflowKey } from "@root/types/CtrlYokeTypes";
import type { HEADER_BUTTON_SIZES } from "../../constants";
import { useUiStore } from "@store/uiStore";
import { workflowViewAddressKey } from "@utils/viewAddress";
import {
  INLINE_TEST_RUN_LIST_STATUSES,
  useInlineTestRunStore,
} from "@store/inlineTestRunStore";
import { openTestRunAsFrame } from "@utils/inlineTestRunNavigation";
import { Icon } from "../shared/Icon";

interface InlineTestRunsMenuProps {
  btnSize: (typeof HEADER_BUTTON_SIZES)[keyof typeof HEADER_BUTTON_SIZES];
}

/**
 * The projection's run panel: the Test runs of the open inline workflow's
 * path, newest first, each labelled **Test run**. They live here and not in the
 * parent's history dropdown. Choosing one opens it as a frame.
 */
export const InlineTestRunsMenu: React.FC<InlineTestRunsMenuProps> = ({
  btnSize,
}) => {
  const [open, setOpen] = React.useState(false);
  const address = useUiStore((s) => {
    const viewed = s.displayedViewAddress;
    return viewed?.kind === WORKFLOW_VIEW_ADDRESS_KIND.INLINE ? viewed : null;
  });
  const pathKey = address ? workflowViewAddressKey(address) : null;
  const list = useInlineTestRunStore((s) =>
    pathKey ? s.runLists[pathKey] : undefined
  );

  const toggle = () => {
    if (!open && address) useInlineTestRunStore.getState().requestRuns(address);
    setOpen(!open);
  };

  const openRun = (
    runRef: RunRef,
    workflowKey: WorkflowKey,
    crumbLabel: string
  ) => {
    if (!address) return;
    const ui = useUiStore.getState();
    setOpen(false);
    openTestRunAsFrame({
      workflowKey,
      runRef,
      base: address.base,
      inlinePath: address.inlinePath,
      frameLabels: ui.inlineFrames.map((frame) => frame.label),
      crumbLabel,
    });
  };

  return (
    <div className="relative flex h-full self-stretch">
      <button
        type="button"
        className={`control-button flex h-full self-stretch items-center justify-center ${btnSize.iconButton} rounded-none border-0 bg-btn-secondary-bg text-btn-secondary-fg hover:bg-btn-secondary-hover`}
        onClick={toggle}
        aria-haspopup="true"
        aria-expanded={open}
        aria-label={INLINE_PROJECTION_UI_TEXT.TEST_RUNS_MENU_LABEL}
        title={INLINE_PROJECTION_UI_TEXT.TEST_RUNS_MENU_LABEL}
      >
        <Icon name="chevron-down" className={btnSize.icon} />
      </button>
      {open && (
        <ul
          aria-label={INLINE_PROJECTION_UI_TEXT.TEST_RUNS_MENU_LABEL}
          className="absolute right-0 top-full z-50 mt-1 min-w-48 list-none rounded-sm border border-panel-border bg-editor-bg p-1 shadow-lg"
        >
          {list?.status !== INLINE_TEST_RUN_LIST_STATUSES.LOADED && (
            <li className="px-2 py-1 text-sm text-description-fg">
              {INLINE_PROJECTION_UI_TEXT.TEST_RUNS_LOADING}
            </li>
          )}
          {list?.status === INLINE_TEST_RUN_LIST_STATUSES.LOADED &&
            list.runs.length === 0 && (
              <li className="px-2 py-1 text-sm text-description-fg">
                {INLINE_PROJECTION_UI_TEXT.TEST_RUNS_EMPTY}
              </li>
            )}
          {list?.status === INLINE_TEST_RUN_LIST_STATUSES.LOADED &&
            list.runs.map((entry) => (
              <li key={entry.summary.runRef}>
                <button
                  type="button"
                  className="flex w-full items-center gap-2 rounded-sm border-0 bg-transparent px-2 py-1 text-left text-sm text-foreground hover:bg-list-hover-bg"
                  onClick={() =>
                    openRun(
                      entry.summary.runRef,
                      entry.summary.workflowKey,
                      entry.crumbLabel
                    )
                  }
                >
                  <Icon name={INLINE_TEST_RUN_ICON} />
                  <span>{entry.crumbLabel}</span>
                  <span className="ml-auto text-xs text-description-fg">
                    {entry.summary.executionState}
                  </span>
                </button>
              </li>
            ))}
        </ul>
      )}
    </div>
  );
};
