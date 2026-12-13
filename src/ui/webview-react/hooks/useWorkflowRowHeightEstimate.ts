import {
  WORKFLOW_DROPDOWN_ROW_HEIGHT_ESTIMATE,
  WORKFLOW_DROPDOWN_ROW_HEIGHT_ESTIMATE_TOUCH,
} from "../constants";
import { useIsCoarsePointer } from "./useMediaQuery";

/**
 * Virtualizer size estimate (px) for a workflow dropdown row, which is taller
 * on a touchscreen because its action buttons grow.
 */
export function useWorkflowRowHeightEstimate(): number {
  return useIsCoarsePointer()
    ? WORKFLOW_DROPDOWN_ROW_HEIGHT_ESTIMATE_TOUCH
    : WORKFLOW_DROPDOWN_ROW_HEIGHT_ESTIMATE;
}
