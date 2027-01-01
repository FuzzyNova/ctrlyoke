import { useMemo } from "react";
import { getOutputFilterEntry, useUiStore } from "@store/uiStore";
import { useOutputEventKindFilter } from "@hooks/useOutputEventKindFilter";
import {
  hasActiveContentFilters,
  type OutputContentFilters,
} from "@utils/outputMessageFilter";
import type { OutputRenderRow } from "@utils/outputRows";
import {
  OUTPUT_FILTERED_RUN_REASONS,
  OUTPUT_ROW_KINDS,
} from "@root/types/DashboardConstants";

const NO_ROWS: readonly OutputRenderRow[] = [];

/** The rows behind the stubs of single hidden events. */
function collectHiddenEventRows(
  rows: readonly OutputRenderRow[]
): readonly OutputRenderRow[] {
  return rows.flatMap((row) =>
    row.rowKind === OUTPUT_ROW_KINDS.FILTERED_RUN &&
    row.reason === OUTPUT_FILTERED_RUN_REASONS.EVENT
      ? (row.hiddenRows ?? [])
      : []
  );
}

/**
 * The kind, scope, subagent, child-output and single-event filters of one view
 * address, for Copy All and the export. `rows` are the pane's rows. Undefined while none is on, so callers can pass it
 * straight through and a quiet pane pays nothing.
 */
export function useOutputContentFilters(
  addressKey: string,
  rows: readonly OutputRenderRow[]
): OutputContentFilters | undefined {
  const outputFilters = useUiStore((state) => state.outputFilters);
  const { hiddenEventKinds } = useOutputEventKindFilter();
  const entry = getOutputFilterEntry(outputFilters, addressKey);
  const { subagentScope, hiddenSubagentKeys, hiddenChildOutputKeys } = entry;
  const hasHiddenEvents = entry.hiddenEventKeys.length > 0;
  const hiddenEventRows = useMemo(
    () => (hasHiddenEvents ? collectHiddenEventRows(rows) : NO_ROWS),
    [hasHiddenEvents, rows]
  );
  return useMemo(() => {
    const filters: OutputContentFilters = {
      hiddenEventKinds: new Set(hiddenEventKinds),
      subagentScope,
      hiddenSubagentKeys: new Set(hiddenSubagentKeys),
      hiddenChildOutputKeys: new Set(hiddenChildOutputKeys),
      hiddenEventRows,
    };
    return hasActiveContentFilters(filters) ? filters : undefined;
  }, [
    hiddenEventKinds,
    subagentScope,
    hiddenSubagentKeys,
    hiddenChildOutputKeys,
    hiddenEventRows,
  ]);
}
