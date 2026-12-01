import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CLI_EVENT_TYPES,
  FINAL_STEP_PHASES,
  OUTPUT_ROW_KINDS,
  WORKFLOW_VIEW_ADDRESS_KIND,
} from "@root/types/DashboardConstants";
import type { WorkflowViewAddress } from "@root/types/CtrlYokeTypes";
import { RUN_VIEW_PAGE_REQUEST_TIMEOUT_MS } from "@root/utils/RunViewPaging";
import { useRunViewPageFetcher } from "@hooks/useRunViewPageFetcher";
import { useRunViewPagesStore } from "@store/runViewPagesStore";
import { WebviewLog } from "@utils/logger";
import type { OutputRenderRow } from "@utils/outputRows";

const ADDRESS: WorkflowViewAddress = {
  workflowKey: "wf" as never,
  kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
  runRef: "run-2026-12-01T10-00-00-000Z" as never,
};

const stubRow = (): OutputRenderRow =>
  ({
    key: "stub",
    rowKind: OUTPUT_ROW_KINDS.STRUCTURED_EVENT,
    target: { kind: FINAL_STEP_PHASES.QUEUE, index: 0 },
    estimateSize: 100,
    event: {
      type: CLI_EVENT_TYPES.BASH_COMMAND,
      data: {},
      body: { pageId: "p0", bodyId: "b0", bytes: 10 },
    },
    eventIndex: 0,
    rawTextOutput: false,
    hideDiff: false,
  }) as OutputRenderRow;

describe("useRunViewPageFetcher stub-at-rest log", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useRunViewPagesStore.getState().clear();
    useRunViewPagesStore.getState().applyRunView({
      address: ADDRESS,
      pagedHistory: true,
      nextSequence: 1,
      pageTable: [
        {
          id: "p0",
          kind: "event" as never,
          firstOrdinal: 0,
          lastOrdinal: 0,
          bodyCount: 1,
          bytes: 10,
        },
      ],
      initialPages: undefined,
    });
  });
  afterEach(() => {
    useRunViewPagesStore.getState().clear();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  function mount() {
    const element = document.createElement("div");
    Object.defineProperty(element, "clientHeight", { value: 300 });
    return renderHook(
      ({ rows }: { rows: OutputRenderRow[] }) =>
        useRunViewPageFetcher({
          rows,
          rowLayout: {
            rowStartsByIndex: [0],
            rowSizesByKey: new Map([["stub", 100]]),
          },
          outputRef: { current: element },
          scrollSeekPlaceholderActive: false,
          scrollSeekPlaceholderRef: { current: false },
          pendingNavigationRef: { current: null },
        }),
      { initialProps: { rows: [stubRow()] } }
    );
  }

  it("logs the stub rows still in the viewport one round trip after the last arrival", () => {
    const warn = vi.spyOn(WebviewLog, "warn").mockImplementation(() => {});
    const view = mount();
    vi.advanceTimersByTime(RUN_VIEW_PAGE_REQUEST_TIMEOUT_MS - 1);
    expect(warn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(warn).toHaveBeenCalledWith(
      expect.stringMatching(
        /\[RunViewPaging\] 1 stub row\(s\) still in the viewport at rest/
      )
    );
    view.unmount();
  });

  it("stays quiet once the page has landed", () => {
    const warn = vi.spyOn(WebviewLog, "warn").mockImplementation(() => {});
    const view = mount();
    // Arrival of the page: the swap replaces the stub row with its filled row.
    useRunViewPagesStore.getState().receivePages({
      requestId: "none",
      address: ADDRESS,
      nextSequence: 1,
      pages: { p0: { b0: {} } },
    });
    view.rerender({ rows: [] });
    vi.advanceTimersByTime(RUN_VIEW_PAGE_REQUEST_TIMEOUT_MS * 2);
    expect(warn).not.toHaveBeenCalled();
    view.unmount();
  });
});
