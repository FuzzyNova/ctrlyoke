import { useCallback, useEffect, useMemo } from "react";
import {
  selectSettingWriteScope,
  useSettingsStore,
} from "@store/settingsStore";
import { useUiStore } from "@store/uiStore";
import { getVsCodeApi } from "@hooks/useVsCodeApi";
import {
  HISTORY_EVENT_KINDS,
  MESSAGE_TYPES,
} from "@root/types/DashboardConstants";
import type { HistoryEventKind } from "@root/types/WorkflowTimelineTypes";
import { normalizeHistoryEventKinds } from "@root/utils/HistoryEventKinds";

export const OUTPUT_HIDDEN_EVENT_KINDS_PATH = "ui.outputHiddenEventKinds";

/** Ticking several boxes in a row makes one settings.json write. */
export const OUTPUT_EVENT_KIND_WRITE_DEBOUNCE_MS = 300;

/**
 * How long a written value may go unechoed before a different broadcast value
 * (an edit made elsewhere) is allowed to replace the optimistic copy.
 */
const ECHO_GRACE_MS = 5000;

const ALL_KINDS = Object.values(HISTORY_EVENT_KINDS) as HistoryEventKind[];
const NO_KINDS: HistoryEventKind[] = [];

// One write channel for every mounted hook, so the drawer and the output pane
// never debounce against each other.
let writeTimer: ReturnType<typeof setTimeout> | null = null;
// `before` is the stored value when the write was sent, so the grace period
// gives way only to a broadcast that actually changed it.
let awaitingEcho: {
  kinds: HistoryEventKind[];
  before: HistoryEventKind[];
  sentAtMs: number;
} | null = null;

function sameKinds(
  a: readonly HistoryEventKind[],
  b: readonly HistoryEventKind[]
): boolean {
  return a.length === b.length && a.every((kind) => b.includes(kind));
}

function readStored(): HistoryEventKind[] {
  return normalizeHistoryEventKinds(
    useSettingsStore.getState().globalSettings.outputHiddenEventKinds
  );
}

function flushWrite(): void {
  writeTimer = null;
  const ui = useUiStore.getState();
  const draft = ui.outputHiddenKindsDraft;
  if (!draft) return;
  const stored = readStored();
  // Compare with the last value sent, not the stored one: undoing a choice
  // whose write has not echoed yet must still write the undo.
  if (sameKinds(draft, awaitingEcho?.kinds ?? stored)) {
    // Ticked and unticked within the debounce window: nothing to save.
    if (!awaitingEcho) ui.setOutputHiddenKindsDraft(null);
    return;
  }
  awaitingEcho = { kinds: draft, before: stored, sentAtMs: Date.now() };
  getVsCodeApi()?.postMessage({
    type: MESSAGE_TYPES.UPDATE_GLOBAL_SETTING,
    path: OUTPUT_HIDDEN_EVENT_KINDS_PATH,
    value: draft,
    // The scope that supplies the value, else user scope, so a workspace value
    // is never shadowed by a write that then changes nothing.
    scope: selectSettingWriteScope(
      useSettingsStore.getState(),
      OUTPUT_HIDDEN_EVENT_KINDS_PATH
    ),
  });
}

function scheduleWrite(): void {
  if (writeTimer) clearTimeout(writeTimer);
  writeTimer = setTimeout(flushWrite, OUTPUT_EVENT_KIND_WRITE_DEBOUNCE_MS);
}

/**
 * Let the settings store take over from the optimistic copy once the value
 * has been echoed, or once a different value arrives after the grace period.
 */
function reconcileDraft(stored: readonly HistoryEventKind[]): void {
  const ui = useUiStore.getState();
  if (!ui.outputHiddenKindsDraft || writeTimer) return;
  if (!awaitingEcho) {
    ui.setOutputHiddenKindsDraft(null);
    return;
  }
  const settled =
    sameKinds(stored, awaitingEcho.kinds) ||
    (Date.now() - awaitingEcho.sentAtMs > ECHO_GRACE_MS &&
      !sameKinds(stored, awaitingEcho.before));
  if (settled) {
    awaitingEcho = null;
    ui.setOutputHiddenKindsDraft(null);
  }
}

function applyKinds(kinds: readonly HistoryEventKind[]): void {
  useUiStore
    .getState()
    .setOutputHiddenKindsDraft(normalizeHistoryEventKinds(kinds));
  scheduleWrite();
}

/** Drop pending work. For tests, which share this module's state. */
export function resetOutputEventKindFilterWrites(): void {
  if (writeTimer) clearTimeout(writeTimer);
  writeTimer = null;
  awaitingEcho = null;
}

export interface OutputEventKindFilter {
  /** Kinds the Output pane hides; unknown stored values are dropped. */
  hiddenEventKinds: readonly HistoryEventKind[];
  toggle: (kind: HistoryEventKind) => void;
  set: (kinds: readonly HistoryEventKind[]) => void;
  /** Show only `kind`: hide every other kind. */
  solo: (kind: HistoryEventKind) => void;
  /** Show every kind. */
  clear: () => void;
  /**
   * Clear every filter dimension: the address's step, subagent and child
   * output hides, plus the kind setting.
   */
  clearAll: (address: string) => void;
}

/**
 * The Output pane's event-kind filter, backed by the
 * `ui.outputHiddenEventKinds` setting so it applies in every run and on every
 * surface. Edits show at once from an optimistic copy and reach settings.json
 * as one debounced write; a change made elsewhere (the Settings page, another
 * tab) replaces the copy when its broadcast arrives and remeasures the pane.
 */
export function useOutputEventKindFilter(): OutputEventKindFilter {
  const storedRaw = useSettingsStore(
    (s) => s.globalSettings.outputHiddenEventKinds
  );
  const draft = useUiStore((s) => s.outputHiddenKindsDraft);

  const stored = useMemo(
    () => (storedRaw ? normalizeHistoryEventKinds(storedRaw) : NO_KINDS),
    [storedRaw]
  );
  const hiddenEventKinds = draft ?? stored;
  const key = useMemo(
    () => [...hiddenEventKinds].sort().join(","),
    [hiddenEventKinds]
  );

  useEffect(() => {
    reconcileDraft(stored);
  }, [stored]);

  useEffect(() => {
    useUiStore.getState().syncOutputEventKindsKey(key);
  }, [key]);

  const set = useCallback((kinds: readonly HistoryEventKind[]) => {
    applyKinds(kinds);
  }, []);

  const toggle = useCallback((kind: HistoryEventKind) => {
    const current =
      useUiStore.getState().outputHiddenKindsDraft ?? readStored();
    applyKinds(
      current.includes(kind)
        ? current.filter((item) => item !== kind)
        : [...current, kind]
    );
  }, []);

  const solo = useCallback((kind: HistoryEventKind) => {
    applyKinds(ALL_KINDS.filter((item) => item !== kind));
  }, []);

  const clear = useCallback(() => {
    applyKinds([]);
  }, []);

  const clearAll = useCallback((address: string) => {
    useUiStore.getState().clearOutputFilters(address);
    applyKinds([]);
  }, []);

  return { hiddenEventKinds, toggle, set, solo, clear, clearAll };
}
