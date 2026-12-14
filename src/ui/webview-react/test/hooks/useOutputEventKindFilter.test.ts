import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSettingsStore } from "@store/settingsStore";
import { useUiStore } from "@store/uiStore";
import {
  OUTPUT_EVENT_KIND_WRITE_DEBOUNCE_MS,
  resetOutputEventKindFilterWrites,
  useOutputEventKindFilter,
} from "@hooks/useOutputEventKindFilter";
import {
  HISTORY_EVENT_KINDS,
  MESSAGE_TYPES,
  SETTING_SCOPES,
} from "@root/types/DashboardConstants";
import type { HistoryEventKind } from "@root/types/WorkflowTimelineTypes";

const postMessage = vi.hoisted(() => vi.fn());
vi.mock("@hooks/useVsCodeApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@hooks/useVsCodeApi")>()),
  getVsCodeApi: () => ({ postMessage }),
}));

const PATH = "ui.outputHiddenEventKinds";

function broadcast(
  kinds: unknown[],
  settingSources: Record<string, string> = {}
) {
  const { globalSettings, setGlobalSettings } = useSettingsStore.getState();
  setGlobalSettings({
    ...globalSettings,
    outputHiddenEventKinds: kinds as HistoryEventKind[],
    settingSources,
  });
}

function flushDebounce() {
  act(() => {
    vi.advanceTimersByTime(OUTPUT_EVENT_KIND_WRITE_DEBOUNCE_MS);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  postMessage.mockClear();
  resetOutputEventKindFilterWrites();
  useUiStore.setState({
    outputHiddenKindsDraft: null,
    outputEventKindsKey: null,
    outputFilterVersion: 0,
    outputFilters: {},
  });
  broadcast([]);
});

afterEach(() => {
  resetOutputEventKindFilterWrites();
  vi.useRealTimers();
});

describe("useOutputEventKindFilter", () => {
  it("makes one write for several toggles in quick succession", () => {
    const { result } = renderHook(() => useOutputEventKindFilter());

    act(() => result.current.toggle(HISTORY_EVENT_KINDS.BASH));
    act(() => result.current.toggle(HISTORY_EVENT_KINDS.THINKING));
    act(() => result.current.toggle(HISTORY_EVENT_KINDS.FILE_READ));
    expect(postMessage).not.toHaveBeenCalled();

    flushDebounce();

    expect(postMessage).toHaveBeenCalledTimes(1);
    expect(postMessage).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.UPDATE_GLOBAL_SETTING,
      path: PATH,
      value: ["bash", "thinking", "fileRead"],
      scope: SETTING_SCOPES.USER,
    });
  });

  it("writes to the workspace when a workspace file supplies the value", () => {
    broadcast(["bash"], { [PATH]: SETTING_SCOPES.WORKSPACE });
    const { result } = renderHook(() => useOutputEventKindFilter());

    act(() => result.current.toggle(HISTORY_EVENT_KINDS.THINKING));
    flushDebounce();

    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        value: ["bash", "thinking"],
        scope: SETTING_SCOPES.WORKSPACE,
      })
    );
  });

  it("ignores unknown and duplicate stored kinds", () => {
    broadcast(["bash", "someFutureKind", "bash", 7]);
    const { result } = renderHook(() => useOutputEventKindFilter());

    expect(result.current.hiddenEventKinds).toEqual(["bash"]);
  });

  it("solo hides every other kind", () => {
    const { result } = renderHook(() => useOutputEventKindFilter());

    act(() => result.current.solo(HISTORY_EVENT_KINDS.RESPONSE));

    const hidden = result.current.hiddenEventKinds;
    expect(hidden).not.toContain(HISTORY_EVENT_KINDS.RESPONSE);
    expect(hidden).toHaveLength(Object.values(HISTORY_EVENT_KINDS).length - 1);
    flushDebounce();
    expect(postMessage).toHaveBeenCalledTimes(1);
  });

  it("clear writes an empty list", () => {
    broadcast(["bash", "thinking"]);
    const { result } = renderHook(() => useOutputEventKindFilter());

    act(() => result.current.clear());
    flushDebounce();

    expect(result.current.hiddenEventKinds).toEqual([]);
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ path: PATH, value: [] })
    );
  });

  it("clearAll clears the address's filters and writes []", () => {
    broadcast(["bash"]);
    useUiStore.getState().toggleHiddenOutputTarget("run-a", "step:1");
    const { result } = renderHook(() => useOutputEventKindFilter());

    act(() => result.current.clearAll("run-a"));
    flushDebounce();

    expect(useUiStore.getState().outputFilters["run-a"]).toBeUndefined();
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ path: PATH, value: [] })
    );
  });

  it("shows the optimistic value before the echo and the stored value after", () => {
    const { result } = renderHook(() => useOutputEventKindFilter());

    act(() => result.current.toggle(HISTORY_EVENT_KINDS.BASH));
    expect(result.current.hiddenEventKinds).toEqual(["bash"]);
    // The store still holds the old value until the broadcast returns.
    expect(
      useSettingsStore.getState().globalSettings.outputHiddenEventKinds
    ).toEqual([]);
    flushDebounce();
    expect(result.current.hiddenEventKinds).toEqual(["bash"]);

    act(() => broadcast(["bash"]));

    expect(useUiStore.getState().outputHiddenKindsDraft).toBeNull();
    expect(result.current.hiddenEventKinds).toEqual(["bash"]);
  });

  it("does not let a stale broadcast revert a choice awaiting its echo", () => {
    const { result } = renderHook(() => useOutputEventKindFilter());

    act(() => result.current.toggle(HISTORY_EVENT_KINDS.BASH));
    flushDebounce();
    act(() => broadcast(["thinking"]));

    expect(result.current.hiddenEventKinds).toEqual(["bash"]);
  });

  it("skips the write when the choice is undone inside the debounce window", () => {
    const { result } = renderHook(() => useOutputEventKindFilter());

    act(() => result.current.toggle(HISTORY_EVENT_KINDS.BASH));
    act(() => result.current.toggle(HISTORY_EVENT_KINDS.BASH));
    flushDebounce();

    expect(postMessage).not.toHaveBeenCalled();
    expect(useUiStore.getState().outputHiddenKindsDraft).toBeNull();
  });

  it("writes an undo made before the first write has echoed", () => {
    const { result } = renderHook(() => useOutputEventKindFilter());

    act(() => result.current.toggle(HISTORY_EVENT_KINDS.BASH));
    flushDebounce();
    act(() => result.current.toggle(HISTORY_EVENT_KINDS.BASH));
    flushDebounce();

    expect(postMessage).toHaveBeenCalledTimes(2);
    expect(postMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({ path: PATH, value: [] })
    );
    // The first write's echo arrives late; the undo still wins.
    act(() => broadcast(["bash"]));
    expect(result.current.hiddenEventKinds).toEqual([]);
  });

  it("keeps the choice past the grace period while broadcasts repeat the old value", () => {
    const { result } = renderHook(() => useOutputEventKindFilter());

    act(() => result.current.toggle(HISTORY_EVENT_KINDS.BASH));
    flushDebounce();
    act(() => {
      vi.advanceTimersByTime(6000);
    });
    act(() => broadcast([]));

    expect(result.current.hiddenEventKinds).toEqual(["bash"]);

    act(() => broadcast(["thinking"]));
    expect(result.current.hiddenEventKinds).toEqual(["thinking"]);
  });

  it("remeasures the output when the setting changes elsewhere", () => {
    renderHook(() => useOutputEventKindFilter());
    const before = useUiStore.getState().outputFilterVersion;

    act(() => broadcast(["thinking"]));

    expect(useUiStore.getState().outputFilterVersion).toBe(before + 1);
  });

  it("bumps the version once with several hooks mounted", () => {
    renderHook(() => useOutputEventKindFilter());
    renderHook(() => useOutputEventKindFilter());
    const before = useUiStore.getState().outputFilterVersion;

    act(() => broadcast(["thinking"]));

    expect(useUiStore.getState().outputFilterVersion).toBe(before + 1);
  });
});
