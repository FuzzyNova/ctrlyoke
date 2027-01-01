import type { SequenceOrigin } from "../types/OutputHistoryTypes";

/**
 * `entry` numbered with `sequence` when the timeline gave it one, otherwise with
 * the webview's `localFallback` and marked as local.
 */
export function withTimelineSequence<T extends SequenceOrigin>(
  entry: T,
  sequence: number | undefined,
  localFallback: number
): T & { sequence: number } {
  return withSequenceOrigin(
    { ...entry, sequence: sequence ?? localFallback },
    sequence === undefined
  );
}

/** `value` with the local-sequence mark set or removed. */
export function withSequenceOrigin<T extends SequenceOrigin>(
  value: T,
  isLocal: boolean | undefined
): T {
  if (Boolean(value.localSequence) === Boolean(isLocal)) return value;
  const { localSequence: _previous, ...rest } = value;
  return (isLocal ? { ...rest, localSequence: true } : rest) as T;
}
