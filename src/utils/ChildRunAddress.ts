import * as path from "path";
import { CHILD_RUN_LAYOUT } from "../types/DashboardConstants";
import type { ChildRunPath } from "../types/SubWorkflowTypes";
import { parseChildRunSegment } from "./ChildRunSelector";

// The Node-free helpers live in ChildRunSelector so the dashboard can use them.
export * from "./ChildRunSelector";

function positiveInteger(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0;
}

export function childRunRelativeDir(entries: ChildRunPath): string {
  if (!entries.length) throw new Error("Child run path must not be empty");
  return path.join(
    ...entries.flatMap(({ segment, attempt }) => {
      if (!parseChildRunSegment(segment) || !positiveInteger(attempt))
        throw new Error("Invalid child run path");
      return [CHILD_RUN_LAYOUT.CHILDREN_DIR, segment, String(attempt)];
    })
  );
}
