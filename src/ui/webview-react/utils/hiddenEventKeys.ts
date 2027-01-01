/**
 * Keys of events hidden one at a time (`OutputFilterEntry.hiddenEventKeys`) and
 * of the stub row each leaves behind. Kept free of other imports so the store,
 * the row builder and the scroll anchoring can all share them.
 */

/** A script's output is drawn as several slices, which are one event. */
const SCRIPT_OUTPUT_SLICE_SUFFIX = /:(?:tail|segment)\d*$/;

const HIDDEN_EVENT_STUB_SUFFIX = ":hidden-event";

/** The key an output row is hidden under: its own, without a slice suffix. */
export function outputEventKey(rowKey: string): string {
  return rowKey.replace(SCRIPT_OUTPUT_SLICE_SUFFIX, "");
}

/** The key of the stub standing in for a hidden event. */
export function hiddenEventStubKey(eventKey: string): string {
  return `${eventKey}${HIDDEN_EVENT_STUB_SUFFIX}`;
}

/** The event a stub key stands for, or undefined for any other row's key. */
export function eventKeyOfHiddenStub(rowKey: string): string | undefined {
  return rowKey.endsWith(HIDDEN_EVENT_STUB_SUFFIX)
    ? rowKey.slice(0, -HIDDEN_EVENT_STUB_SUFFIX.length)
    : undefined;
}
