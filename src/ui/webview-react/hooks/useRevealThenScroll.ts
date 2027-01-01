import { useCallback, useEffect, useRef } from "react";

/** A step or attempt, its subagents, and a collapsed stub, with room to spare. */
const MAX_REVEAL_PASSES = 5;

/**
 * Going to output that may be hidden. `reveal` scrolls to it and returns false,
 * or shows one thing hiding it and returns true, to run again once the rows
 * have been rebuilt. It gives up if they never produce the target.
 */
export function useRevealThenScroll(
  rows: readonly unknown[],
  reveal: (key: string) => boolean
): (key: string) => void {
  const pendingRef = useRef<{
    key: string;
    rows: readonly unknown[];
    passes: number;
  } | null>(null);

  const run = useCallback(
    (key: string, passes: number) => {
      pendingRef.current =
        reveal(key) && passes < MAX_REVEAL_PASSES
          ? { key, rows, passes }
          : null;
    },
    [reveal, rows]
  );

  useEffect(() => {
    const pending = pendingRef.current;
    if (!pending || pending.rows === rows) return;
    run(pending.key, pending.passes + 1);
  }, [rows, run]);

  return useCallback((key: string) => run(key, 1), [run]);
}
