import { useMemo } from "react";
import type { ChildRunRowData } from "@root/types/WebviewMessageTypes";
import type { WorkflowStep } from "@store/workflowStore";
import type { OutputMessage } from "@utils/outputProjection";
import {
  computeOutputFilterFacets,
  type OutputFilterFacets,
} from "@utils/outputFilterFacets";
import { measurePhase } from "@utils/performanceProfiler";

/**
 * Counts for the Filter drawer, memoized on the message list. Counts come from
 * messages, not rendered rows, so they hold still while a filter changes.
 */
export function useOutputFilterFacets(
  allMessages: readonly OutputMessage[],
  steps: readonly WorkflowStep[],
  childRunRows?: readonly ChildRunRowData[]
): OutputFilterFacets {
  return useMemo(
    () =>
      measurePhase("outputFilterFacets", { messages: allMessages.length }, () =>
        computeOutputFilterFacets({ allMessages, steps, childRunRows })
      ),
    [allMessages, steps, childRunRows]
  );
}
