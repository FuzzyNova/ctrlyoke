import React from "react";
import {
  INLINE_PROJECTION_UI_TEXT,
  INLINE_TEST_RUN_ICON,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "@root/types/DashboardConstants";
import type { RunRef, WorkflowKey } from "@root/types/CtrlYokeTypes";
import { useUiStore } from "@store/uiStore";
import { workflowViewAddressKey } from "@utils/viewAddress";
import {
  INLINE_TEST_RUN_LIST_STATUSES,
  useInlineTestRunStore,
} from "@store/inlineTestRunStore";
import { openTestRunAsFrame } from "@utils/inlineTestRunNavigation";
import { Icon } from "../shared/Icon";

/**
 * The projection's run panel, in the breadcrumb bar: the Test runs of the
 * open inline workflow's path, newest first, each labelled **Test run**. They
 * live here and not in the parent's history dropdown. Choosing one opens it
 * as a frame. (The header's Run / Pause / Stop act on the active one.)
 */
export const InlineTestRunsMenu: React.FC = () => {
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
    <div className="relative flex shrink-0">
      <button
        type="button"
        className="flex items-center gap-1 border-0 bg-transparent p-0 text-sm text-link-fg hover:underline cursor-pointer"
        onClick={toggle}
        aria-haspopup="true"
        aria-expanded={open}
        aria-label={INLINE_PROJECTION_UI_TEXT.TEST_RUNS_MENU_LABEL}
        title={INLINE_PROJECTION_UI_TEXT.TEST_RUNS_MENU_LABEL}
      >
        <Icon name={INLINE_TEST_RUN_ICON} />
        <span>{INLINE_PROJECTION_UI_TEXT.TEST_RUNS_BUTTON}</span>
        <Icon name="chevron-down" />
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
