import type { WorkflowInstance } from "../core/WorkflowInstance";
import type { WorkingFileRuntime } from "../types/CtrlYokeTypes";

/**
 * `ctrlyoke continue` pushes a run past the usage guard that paused it: the
 * persisted pause reason's harness is overridden until its window resets. The
 * reason comes from the run file, because the CLI builds the instance fresh
 * and has no in-memory pause to read it from.
 */
export function recordContinueUsageGuardOverride(
  instance: Pick<WorkflowInstance, "recordUsageGuardOverride">,
  persisted: {
    _runtime?: Pick<WorkingFileRuntime, "executionState" | "pauseReason">;
  }
): void {
  instance.recordUsageGuardOverride({
    status: persisted._runtime?.executionState,
    pauseReason: persisted._runtime?.pauseReason,
  });
}
