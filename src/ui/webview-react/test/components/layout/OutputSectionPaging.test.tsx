/**
 * Mount the paged run receive path through viewport fetch and body rendering.
 */
import {
  act,
  renderHook,
  render,
  screen,
  waitFor,
  cleanup,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CliEvent } from "@root/types/CliOutputTypes";
import type {
  OrderedCliHistoryEntry,
  OutputActivityEntry,
  WorkflowOutputHistory,
} from "@root/types/OutputHistoryTypes";
import type { WorkflowViewAddress } from "@root/types/CtrlYokeTypes";
import {
  buildPagedRunHistory,
  type PagedRunHistory,
} from "@root/utils/RunViewPagedHistory";
import {
  CLI_EVENT_TYPES,
  FINAL_STEP_PHASES,
  MESSAGE_TYPES,
  OPERATION_STATUS,
  OUTPUT_ACTIVITY_KINDS,
  OUTPUT_HISTORY_KINDS,
} from "@/types/messages";
import { WORKFLOW_VIEW_ADDRESS_KIND } from "@root/types/DashboardConstants";

const { infoMock } = vi.hoisted(() => ({ infoMock: vi.fn() }));
vi.mock("@utils/logger", () => ({
  WebviewLog: {
    trace: vi.fn(),
    debug: vi.fn(),
    info: infoMock,
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

import { OutputSection } from "@components/layout/OutputSection";
import { resetSharedRunViewPageFetcherForTests } from "@utils/runViewPageLoader";
import { useInboundMessageRouter } from "@messaging/inboundMessageRouter";
import { useRunViewPagesStore } from "@store/runViewPagesStore";
import { useUiStore } from "@store/uiStore";
import { useWorkflowStore } from "@store/workflowStore";

const ADDRESS_A: WorkflowViewAddress = {
  workflowKey: "wf-a" as never,
  kind: WORKFLOW_VIEW_ADDRESS_KIND.RUN,
  runRef: "run-2026-12-01T10-00-00-000Z" as never,
};
const bash = (command: string): CliEvent =>
  ({
    type: CLI_EVENT_TYPES.BASH_COMMAND,
    data: {
      command,
      status: OPERATION_STATUS.COMPLETED,
      output: `${command}\n${"y".repeat(1500)}`,
    },
  }) as CliEvent;

function makeFullHistory(): WorkflowOutputHistory {
  const target = { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 } as const;
  const events = [bash("npm run a"), bash("npm run b"), bash("npm run c")];
  const activityEntries: OutputActivityEntry[] = events.map((event, index) => ({
    timestampMs: 1_000 + index,
    sequence: index + 1,
    target,
    runIndex: 0,
    attemptIndex: 0,
    kind: OUTPUT_ACTIVITY_KINDS.STRUCTURED,
    events: [event],
  }));
  const aggregate: OrderedCliHistoryEntry = {
    kind: OUTPUT_HISTORY_KINDS.CLI,
    target,
    runIndex: 0,
    attemptIndex: 0,
    cliOutput: {
      structured: { events, metadata: {} },
      elapsed: 1,
      isStreaming: false,
      timestampMs: 2_000,
    },
    timestampMs: 2_000,
    sequence: 10,
  };
  return {
    workflowId: "paged-fixture",
    runId: 1,
    startedAt: 1_000,
    executionState: "COMPLETED" as WorkflowOutputHistory["executionState"],
    promptOutputs: {},
    orderedEntries: [aggregate],
    activityEntries,
  };
}

function makePaged(nextSequence = 7): PagedRunHistory {
  // A 2.2 KB budget puts each ~1.6 KB body on a page of its own.
  const paged = buildPagedRunHistory(makeFullHistory(), {
    pageBudgetBytes: 2_200,
    nextSequence,
  });
  expect(paged.pageTable.length).toBeGreaterThan(1);
  return paged;
}

function runViewMessage(
  paged: PagedRunHistory,
  overrides: Record<string, unknown> = {}
): Record<string, unknown> {
  const [first] = paged.pageTable;
  return {
    address: ADDRESS_A,
    workingFile: { workflowName: "Paged", steps: [] },
    workflowName: "Paged",
    workflowProperties: {},
    runSummaries: [],
    history: paged.history,
    pagedHistory: true,
    nextSequence: 7,
    pageTable: paged.pageTable,
    initialPages: { [first.id]: paged.pages[first.id] },
    ...overrides,
  };
}

function dispatch(type: string, payload: Record<string, unknown>): void {
  act(() => {
    window.dispatchEvent(
      new MessageEvent("message", { data: { type, ...payload } })
    );
  });
}

afterEach(() => {
  cleanup();
  resetSharedRunViewPageFetcherForTests();
  useRunViewPagesStore.getState().clear();
  vi.restoreAllMocks();
});

describe("paged OutputSection", () => {
  it("requests visible stubs and fills them without changing row keys", async () => {
    useWorkflowStore.getState().resetWorkflow();
    useUiStore.getState().resetUi();
    useRunViewPagesStore.getState().clear();
    const post = vi.mocked(window.vscodeApi!.postMessage);
    post.mockClear();
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(800);
    const paged = makePaged();
    renderHook(() => useInboundMessageRouter());
    dispatch(
      MESSAGE_TYPES.RUN_VIEW_LOADED,
      runViewMessage(paged, {
        initialPages: {},
        workingFile: { workflowName: "Paged", steps: [{ name: "one" }] },
      })
    );
    const { container } = render(<OutputSection />);
    await waitFor(() =>
      expect(screen.getAllByText(/Loading/).length).toBeGreaterThan(0)
    );
    const keys = Array.from(
      container.querySelectorAll("[data-row-key]"),
      (node) => node.getAttribute("data-row-key")
    );
    expect(keys.length).toBeGreaterThan(0);
    await waitFor(() =>
      expect(
        post.mock.calls.some(
          ([message]) => message.type === MESSAGE_TYPES.LOAD_RUN_VIEW_PAGES
        )
      ).toBe(true)
    );
    const request = post.mock.calls
      .map(([message]) => message)
      .find((message) => message.type === MESSAGE_TYPES.LOAD_RUN_VIEW_PAGES)!;
    dispatch(MESSAGE_TYPES.RUN_VIEW_PAGES_LOADED, {
      address: ADDRESS_A,
      requestId: request.requestId,
      nextSequence: 7,
      pages: Object.fromEntries(
        request.pageIds.map((id: string) => [id, paged.pages[id]])
      ),
    });
    await waitFor(() =>
      expect(
        screen.getAllByText(/yyyyyyyyyyyyyyyyyyyy/).length
      ).toBeGreaterThan(0)
    );
    expect(
      Array.from(container.querySelectorAll("[data-row-key]"), (node) =>
        node.getAttribute("data-row-key")
      )
    ).toEqual(keys);
  });
});
