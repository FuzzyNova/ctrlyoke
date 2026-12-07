import { useMemo } from "react";
import { OUTPUT_HISTORY_KINDS } from "@root/types/DashboardConstants";
import type { OrderedHistoryEntry } from "@root/types/OutputHistoryTypes";
import type { SubWorkflowOutput } from "@root/types/CtrlYokeTypes";
import type { ChildRunRowData } from "@root/types/WebviewMessageTypes";
import type { SubWorkflowRanWith } from "@root/types/SubWorkflowTypes";
import { useUiStore } from "@store/uiStore";
import { useWorkflowStore } from "@store/workflowStore";
import {
  indexSubWorkflowRanWith,
  type SubWorkflowRanWithIndex,
} from "@utils/subWorkflowDisplay";

type SerializedIndex = {
  settled: Array<[string, SubWorkflowRanWith]>;
  live: Array<[string, SubWorkflowRanWith]>;
};

/**
 * One map of the index, serialized. Cached per source array: the selectors
 * below run on every store write, and the steps panel and the chip rail both
 * read the same arrays.
 */
const settledByEntries = new WeakMap<readonly OrderedHistoryEntry[], string>();
const liveByRows = new WeakMap<readonly ChildRunRowData[], string>();

function settledSignature(entries: readonly OrderedHistoryEntry[]): string {
  const cached = settledByEntries.get(entries);
  if (cached !== undefined) return cached;
  const outputs: SubWorkflowOutput[] = [];
  for (const entry of entries) {
    if (entry.kind === OUTPUT_HISTORY_KINDS.SUB_WORKFLOW) {
      outputs.push(entry.subWorkflowOutput);
    }
  }
  const signature = JSON.stringify([
    ...indexSubWorkflowRanWith(outputs).settled,
  ]);
  settledByEntries.set(entries, signature);
  return signature;
}

function liveSignature(rows: readonly ChildRunRowData[]): string {
  const cached = liveByRows.get(rows);
  if (cached !== undefined) return cached;
  const signature = JSON.stringify([...indexSubWorkflowRanWith([], rows).live]);
  liveByRows.set(rows, signature);
  return signature;
}

/**
 * What each child of the displayed run ran with: its settlements, from the
 * `subWorkflowSettled` entries of the output the view shows (history or
 * live), and what each child's run file records now, from its child-run row.
 * The steps panel and the chip rail colour and label a lane from it through
 * `resolveEffectiveStepHarness`.
 *
 * The selectors return serialized maps, primitives, so a streamed output
 * entry (which replaces the entry array) or a row refresh (token totals
 * change it often) re-renders a subscriber only when a ran-with value
 * changes, and the index keeps its identity until then. The index is derived
 * rather than stored beside the entries because the entry arrays have many
 * writers (appends, CLI overlays, snapshot applies, history promotion,
 * clears), each of which would have to keep a stored copy in step.
 */
export function useSubWorkflowRanWithIndex(): SubWorkflowRanWithIndex {
  const isViewingHistory = useUiStore((state) => state.isViewingHistory);
  const live = useUiStore((state) => liveSignature(state.childRunRows));
  const settled = useWorkflowStore((state) =>
    settledSignature(
      isViewingHistory && state.historyOutputs
        ? state.historyOutputs.orderedEntries
        : state.liveOrderedEntries
    )
  );
  return useMemo(() => {
    const parsed: SerializedIndex = {
      settled: JSON.parse(settled) as SerializedIndex["settled"],
      live: JSON.parse(live) as SerializedIndex["live"],
    };
    return { settled: new Map(parsed.settled), live: new Map(parsed.live) };
  }, [settled, live]);
}
