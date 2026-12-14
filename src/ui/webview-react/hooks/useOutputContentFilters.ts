import { useMemo } from "react";
import { getOutputFilterEntry, useUiStore } from "@store/uiStore";
import { useOutputEventKindFilter } from "@hooks/useOutputEventKindFilter";
import {
  hasActiveContentFilters,
  type OutputContentFilters,
} from "@utils/outputMessageFilter";

/**
 * The kind, scope, subagent and child-output filters of one view address, for
 * Copy All and the export. Undefined while none is on, so callers can pass it
 * straight through and a quiet pane pays nothing.
 */
export function useOutputContentFilters(
  addressKey: string
): OutputContentFilters | undefined {
  const outputFilters = useUiStore((state) => state.outputFilters);
  const { hiddenEventKinds } = useOutputEventKindFilter();
  const entry = getOutputFilterEntry(outputFilters, addressKey);
  const { subagentScope, hiddenSubagentKeys, hiddenChildOutputKeys } = entry;
  return useMemo(() => {
    const filters: OutputContentFilters = {
      hiddenEventKinds: new Set(hiddenEventKinds),
      subagentScope,
      hiddenSubagentKeys: new Set(hiddenSubagentKeys),
      hiddenChildOutputKeys: new Set(hiddenChildOutputKeys),
    };
    return hasActiveContentFilters(filters) ? filters : undefined;
  }, [
    hiddenEventKinds,
    subagentScope,
    hiddenSubagentKeys,
    hiddenChildOutputKeys,
  ]);
}
