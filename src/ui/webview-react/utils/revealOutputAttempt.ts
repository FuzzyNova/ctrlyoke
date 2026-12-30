import { useUiStore, type OutputFilterEntry } from "@store/uiStore";
import { isAttemptKeyOfTarget } from "./outputAttemptKeys";
import type { OutputAttempt } from "./outputRows";

/**
 * How to show the attempt that something navigates to. A hidden step's other
 * attempts stay hidden. Without a listed attempt (none named, or a workflow
 * step's, whose rows are its child's attempts) the whole step is shown.
 * Undefined when nothing is hidden.
 */
export function findOutputReveal(
  address: string,
  entry: OutputFilterEntry,
  targetKey: string,
  attemptKey: string | undefined,
  attempts: readonly OutputAttempt[] = []
): (() => void) | undefined {
  const isStepHidden = entry.hiddenTargetKeys.includes(targetKey);
  if (attempts.some(({ key }) => key === attemptKey)) {
    if (!isStepHidden && !entry.hiddenAttemptKeys.includes(attemptKey!)) {
      return undefined;
    }
    return () =>
      useUiStore.getState().setOutputAttemptHidden(
        address,
        targetKey,
        attemptKey!,
        attempts.map(({ key }) => key),
        false
      );
  }
  const isPartlyHidden = entry.hiddenAttemptKeys.some((key) =>
    isAttemptKeyOfTarget(key, targetKey)
  );
  if (!isStepHidden && !isPartlyHidden) return undefined;
  return () =>
    useUiStore.getState().setOutputTargetsHidden(address, [targetKey], false);
}
