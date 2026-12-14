import { useMemo } from "react";
import type { ChildRunRowData } from "@root/types/WebviewMessageTypes";
import type { WorkflowStep } from "@store/workflowStore";
import type { OutputMessage } from "@utils/outputProjection";
import {
  EMPTY_OUTPUT_FILTER_FACETS,
  computeChildAttemptFacets,
  computeMessageFacets,
  type OutputFilterFacets,
} from "@utils/outputFilterFacets";
import { measurePhase } from "@utils/performanceProfiler";

/**
 * Counts for the Filter drawer, memoized on the message list. Counts come from
 * messages, not rendered rows, so they hold still while a filter changes.
 *
 * Pass `enabled: false` while the drawer is closed: a streaming run appends to
 * the message list constantly and nobody reads the counts, so no pass runs.
 * The child-attempt part has its own memo, so a message append never redoes it.
 */
export function useOutputFilterFacets(
  allMessages: readonly OutputMessage[],
  steps: readonly WorkflowStep[],
  childRunRows: readonly ChildRunRowData[] | undefined,
  enabled: boolean
): OutputFilterFacets {
  const messageFacets = useMemo(
    () =>
      enabled
        ? measurePhase(
            "outputFilterFacets",
            { messages: allMessages.length },
            () => computeMessageFacets({ allMessages })
          )
        : undefined,
    [enabled, allMessages]
  );
  const childAttempts = useMemo(
    () =>
      enabled
        ? measurePhase(
            "outputFilterChildFacets",
            { rows: childRunRows?.length ?? 0 },
            () => computeChildAttemptFacets({ steps, childRunRows })
          )
        : undefined,
    [enabled, steps, childRunRows]
  );
  return useMemo(
    () =>
      messageFacets && childAttempts
        ? { ...messageFacets, childAttempts }
        : EMPTY_OUTPUT_FILTER_FACETS,
    [messageFacets, childAttempts]
  );
}
