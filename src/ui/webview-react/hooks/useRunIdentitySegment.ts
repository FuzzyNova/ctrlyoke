import { useEffect } from "react";
import {
  INLINE_FRAME_MODES,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "@root/types/DashboardConstants";
import type {
  InlineViewAddress,
  WorkflowKey,
  WorkflowLineageViewAddress,
} from "@root/types/CtrlYokeTypes";
import {
  testRunCrumbLabel,
  testRunsPanelTitle,
  testRunsSegmentLabel,
} from "@root/utils/TestRunLabels";
import { useUiStore } from "@store/uiStore";
import {
  INLINE_TEST_RUN_LIST_STATUSES,
  useInlineTestRunStore,
} from "@store/inlineTestRunStore";
import { useOpenedTestRun } from "@hooks/useOpenedTestRun";
import { inlineRootLabel } from "@utils/inlineUndoStash";
import {
  isDisplayedLineageDrillable,
  viewedRunLabel,
} from "@utils/runNavigation";
import { topInlineFrameMode, workflowViewAddressKey } from "@utils/viewAddress";

/** The inline workflow a Test run panel lists the Test runs of. */
export interface TestRunPanelContext {
  /** Its address: the parent the tests belong to, and the path below it. */
  address: InlineViewAddress;
  /** Breadcrumb labels for the frames down to it, for the Test run a row opens. */
  frameLabels: string[];
  /** Its Test run lineage, when already known (an opened Test run). */
  workflowKey?: WorkflowKey;
}

/** The lineage whose run panel the segment opens. */
export interface RunPanelTarget {
  workflowKey: WorkflowKey;
  workflowName: string;
  /** Set when the panel lists an inline workflow's Test runs. */
  testRuns?: TestRunPanelContext;
}

/** The header's third segment: which run is on screen, or the Test runs of a definition. */
export interface RunIdentitySegment {
  label: string;
  accessibleLabel: string;
  panel: RunPanelTarget;
}

/**
 * The header's run segment, which always answers "which run is this?":
 *  - a workflow's draft or run → `Run 7` / `Draft` (only when the lineage has
 *    more than one, as before), opening its runs;
 *  - an inline workflow in run mode → the parent's `Run 7`, which it is part
 *    of, opening the parent's runs;
 *  - an inline workflow's definition → `Test runs · 4`: it belongs to no run,
 *    so the segment opens the runs it does have, its Test runs;
 *  - an opened Test run → `Test run #4`, opening the same Test runs.
 * Null when there is no segment.
 */
export function useRunIdentitySegment(
  displayName: string,
  isNarrow: boolean
): RunIdentitySegment | null {
  const viewed = useUiStore((s) => s.displayedViewAddress);
  const runSummaries = useUiStore((s) => s.runSummaries);
  const recentWorkflows = useUiStore((s) => s.recentWorkflows);
  const isRunModeFrame = useUiStore(
    (s) => topInlineFrameMode(s) === INLINE_FRAME_MODES.RUN
  );
  const inlineFrames = useUiStore((s) => s.inlineFrames);
  const opened = useOpenedTestRun();
  const definition =
    viewed?.kind === WORKFLOW_VIEW_ADDRESS_KIND.INLINE && !isRunModeFrame
      ? viewed
      : null;
  const listKey = definition ? workflowViewAddressKey(definition) : null;
  const list = useInlineTestRunStore((s) =>
    listKey ? s.runLists[listKey] : undefined
  );

  // The count in the label: ask once per definition opened.
  const needsList = definition !== null && list === undefined;
  useEffect(() => {
    if (needsList && definition) {
      useInlineTestRunStore.getState().requestRuns(definition);
    }
  }, [needsList, definition]);

  if (!viewed) return null;

  if (opened) {
    const runId = runSummaries.find(
      (summary) => summary.runRef === opened.runRef
    )?.runId;
    const label =
      runId === undefined
        ? (opened.crumbLabel ?? testRunsSegmentLabel(undefined, isNarrow))
        : isNarrow
          ? `#${runId}`
          : testRunCrumbLabel(runId);
    const testedLabel =
      opened.frameLabels[opened.frameLabels.length - 1] ?? inlineRootLabel();
    const title = testRunsPanelTitle(testedLabel);
    return {
      label,
      accessibleLabel: `${runId === undefined ? label : testRunCrumbLabel(runId)} — browse ${title}`,
      panel: {
        workflowKey: opened.workflowKey,
        workflowName: title,
        testRuns: {
          address: inlineAddressOf(opened.base, opened.inlinePath),
          frameLabels: opened.frameLabels,
          workflowKey: opened.workflowKey,
        },
      },
    };
  }

  if (viewed.kind === WORKFLOW_VIEW_ADDRESS_KIND.INLINE) {
    const rootName = inlineRootLabel();
    if (!definition) {
      const label = viewedRunLabel(viewed.base, runSummaries, isNarrow);
      return {
        label,
        accessibleLabel: `${viewedRunLabel(viewed.base, runSummaries, false)} — browse runs of ${rootName}`,
        panel: { workflowKey: viewed.base.workflowKey, workflowName: rootName },
      };
    }
    const count =
      list?.status === INLINE_TEST_RUN_LIST_STATUSES.LOADED
        ? list.runs.length
        : undefined;
    const frameLabels = inlineFrames.map((frame) => frame.label);
    const title = testRunsPanelTitle(
      frameLabels[frameLabels.length - 1] ?? rootName
    );
    return {
      label: testRunsSegmentLabel(count, isNarrow),
      accessibleLabel: `Browse ${title}`,
      panel: {
        // Replaced by the Test run lineage once the list names it; a path
        // never tested has none, and its panel lists nothing.
        workflowKey: viewed.base.workflowKey,
        workflowName: title,
        testRuns: { address: definition, frameLabels },
      },
    };
  }

  if (!isDisplayedLineageDrillable(viewed, recentWorkflows, runSummaries)) {
    return null;
  }
  return {
    label: viewedRunLabel(viewed, runSummaries, isNarrow),
    accessibleLabel: `${viewedRunLabel(viewed, runSummaries, false)} — browse runs of ${displayName}`,
    panel: { workflowKey: viewed.workflowKey, workflowName: displayName },
  };
}

function inlineAddressOf(
  base: WorkflowLineageViewAddress,
  inlinePath: InlineViewAddress["inlinePath"]
): InlineViewAddress {
  return {
    workflowKey: base.workflowKey,
    kind: WORKFLOW_VIEW_ADDRESS_KIND.INLINE,
    base,
    inlinePath,
  };
}
