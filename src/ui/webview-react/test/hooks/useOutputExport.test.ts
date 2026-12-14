import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useOutputExport } from "@hooks/useOutputExport";
import { getVsCodeApi } from "@hooks/useVsCodeApi";
import type { OutputMessage } from "@utils/outputProjection";
import { FINAL_STEP_PHASES } from "@/types/messages";
import {
  OUTPUT_HISTORY_KINDS,
  OUTPUT_MESSAGE_TYPES,
} from "@root/types/DashboardConstants";
import type { OrderedHistoryEntry } from "@root/types/OutputHistoryTypes";
import {
  HISTORY_EVENT_KINDS,
  OUTPUT_SUBAGENT_SCOPES,
} from "@root/types/DashboardConstants";
import type { OutputContentFilters } from "@utils/outputMessageFilter";

function makeCliMessage(
  index: number,
  response: string,
  timestamp: number
): OutputMessage {
  return {
    type: OUTPUT_MESSAGE_TYPES.CLI,
    target: { kind: FINAL_STEP_PHASES.QUEUE, index },
    timestamp,
    data: {
      structured: {
        events: [{ type: "text", data: { text: response } }],
        metadata: {},
      },
      elapsed: 1,
      isStreaming: false,
    },
  };
}

const allMessages = [1, 2, 3].map((timestamp) => ({
  ...makeCliMessage(0, "activity slice", timestamp),
  isActivity: true,
}));

const liveOrderedEntries: OrderedHistoryEntry[] = [0, 1, 2].map((index) => ({
  kind: OUTPUT_HISTORY_KINDS.CLI,
  target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: index },
  timestampMs: index + 1,
  sequence: index + 1,
  attemptIndex: 0,
  prompt: ["one", "two", "three"][index],
  cliOutput: {
    structured: {
      events: [
        {
          type: "text",
          data: { text: `output ${["one", "two", "three"][index]}` },
        },
      ],
      metadata: {},
    },
    elapsed: 1,
    isStreaming: false,
  },
}));

function renderExportHook({
  isViewingHistory = false,
  historyOrderedEntries,
  liveEntries = liveOrderedEntries,
  steps = [{ prompt: "one" }, { prompt: "two" }, { prompt: "three" }],
  initialHiddenTargetKeys = ["queue:1"],
}: {
  isViewingHistory?: boolean;
  historyOrderedEntries?: OrderedHistoryEntry[];
  liveEntries?: OrderedHistoryEntry[];
  steps?: Array<{ prompt: string; name?: string }>;
  initialHiddenTargetKeys?: string[];
} = {}) {
  return renderHook(
    ({ hiddenTargetKeys }: { hiddenTargetKeys: string[] }) =>
      useOutputExport({
        allMessages,
        currentStep: 3,
        executionState: "completed",
        fileName: "workflow",
        finalStep: null,
        historyOrderedEntries,
        liveOrderedEntries: isViewingHistory ? undefined : liveEntries,
        hiddenTargetKeys,
        isViewingHistory,
        steps,
        totalSteps: 3,
      }),
    { initialProps: { hiddenTargetKeys: initialHiddenTargetKeys } }
  );
}

describe("useOutputExport", () => {
  const postMessage = getVsCodeApi().postMessage as ReturnType<typeof vi.fn>;

  beforeEach(() => {
    postMessage.mockClear();
  });

  it("pre-fills the range with the visible steps when the modal opens", () => {
    const { result } = renderExportHook();

    expect(result.current.stepRange).toBe("");
    act(() => result.current.openModal());

    expect(result.current.stepRange).toBe("1,3");
  });

  it("clears the previous range after all steps are unhidden and exports every step", () => {
    const { result, rerender } = renderExportHook();

    act(() => result.current.openModal());
    expect(result.current.stepRange).toBe("1,3");
    act(() => result.current.closeModal());
    rerender({ hiddenTargetKeys: [] });
    act(() => result.current.openModal());

    expect(result.current.stepRange).toBe("");
    act(() => result.current.confirmExport());

    const message = postMessage.mock.calls[0][0] as { content: string };
    expect(message.content).toContain("output one");
    expect(message.content).toContain("output two");
    expect(message.content).toContain("output three");
  });

  it("refreshes the range when the hidden steps change between opens", () => {
    const { result, rerender } = renderExportHook();

    act(() => result.current.openModal());
    expect(result.current.stepRange).toBe("1,3");
    act(() => result.current.closeModal());
    rerender({ hiddenTargetKeys: ["queue:0"] });
    act(() => result.current.openModal());

    expect(result.current.stepRange).toBe("2,3");
  });

  it("lets a widened range override the active filter", () => {
    const { result } = renderExportHook();

    act(() => result.current.openModal());
    act(() => result.current.updateStepRange("1-3"));
    act(() => result.current.confirmExport());

    const message = postMessage.mock.calls[0][0] as {
      content: string;
    };
    expect(message.content).toContain("output two");
  });

  it("exports one aggregate section for live activity slices", () => {
    const { result } = renderExportHook({
      liveEntries: [liveOrderedEntries[0]],
    });

    act(() => result.current.confirmExport());

    const message = postMessage.mock.calls[0][0] as { content: string };
    expect(message.content.match(/^## Step 1/m)).toHaveLength(1);
    expect(message.content).toContain("output one");
    expect(message.content).not.toContain("activity slice");
    expect(result.current.totalCliSteps).toBe(1);
  });

  it.each([false, true])(
    "labels exported steps with their configured names (history: %s)",
    (isViewingHistory) => {
      const { result } = renderExportHook({
        isViewingHistory,
        historyOrderedEntries: isViewingHistory
          ? liveOrderedEntries
          : undefined,
        steps: [
          { prompt: "one", name: "Refactor parser" },
          { prompt: "two" },
          { prompt: "three" },
        ],
      });

      act(() => result.current.confirmExport());

      const message = postMessage.mock.calls[0][0] as { content: string };
      expect(message.content).toMatch(/^## Step 1: Refactor parser — /m);
    }
  );

  it("copies the same markdown to the clipboard instead of exporting it", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    // The export header embeds the current time; freeze it so the two exports match.
    vi.useFakeTimers({ toFake: ["Date"] });
    const { result } = renderExportHook({ initialHiddenTargetKeys: [] });

    act(() => result.current.openModal());
    act(() => result.current.confirmExport());
    const exported = (postMessage.mock.calls[0][0] as { content: string })
      .content;
    postMessage.mockClear();

    act(() => result.current.openModal());
    await act(async () => result.current.copyExport());

    expect(writeText).toHaveBeenCalledWith(exported);
    expect(postMessage).not.toHaveBeenCalled();
    expect(result.current.modalOpen).toBe(false);
    vi.useRealTimers();
  });

  it("keeps the modal open and copies nothing when the step range is invalid", () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    const { result } = renderExportHook();

    act(() => result.current.openModal());
    act(() => result.current.updateStepRange("1-x"));
    act(() => result.current.copyExport());

    expect(writeText).not.toHaveBeenCalled();
    expect(result.current.stepRangeError).toBe(true);
    expect(result.current.modalOpen).toBe(true);
  });

  it("keeps history export on the aggregate ordered entries", () => {
    const { result } = renderExportHook({
      isViewingHistory: true,
      historyOrderedEntries: liveOrderedEntries,
    });

    act(() => result.current.confirmExport());

    const message = postMessage.mock.calls[0][0] as { content: string };
    expect(message.content.match(/^## Step 1/m)).toHaveLength(1);
    expect(message.content).toContain("output one");
    expect(message.content).not.toContain("activity slice");
  });
});

describe("useOutputExport output filters", () => {
  const postMessage = getVsCodeApi().postMessage as ReturnType<typeof vi.fn>;
  const hideBash: OutputContentFilters = {
    hiddenEventKinds: new Set([HISTORY_EVENT_KINDS.BASH]),
    subagentScope: OUTPUT_SUBAGENT_SCOPES.ALL,
    hiddenSubagentKeys: new Set(),
    hiddenChildOutputKeys: new Set(),
  };
  const entries: OrderedHistoryEntry[] = [
    {
      ...liveOrderedEntries[0],
      cliOutput: {
        structured: {
          events: [
            { type: "text", data: { text: "kept words" } },
            {
              type: "bashCommand",
              data: {
                command: "echo bash-ran",
                status: "completed",
                output: "bash-ran",
                exitCode: 0,
              },
            },
          ],
          metadata: {},
        },
        elapsed: 1,
        isStreaming: false,
      },
    } as OrderedHistoryEntry,
  ];

  const render = (filters?: OutputContentFilters) =>
    renderHook(() =>
      useOutputExport({
        allMessages,
        currentStep: 1,
        executionState: "completed",
        fileName: "workflow",
        finalStep: null,
        liveOrderedEntries: entries,
        hiddenTargetKeys: [],
        filters,
        isViewingHistory: false,
        steps: [{ prompt: "one" }],
        totalSteps: 1,
      })
    );
  const exported = () =>
    (postMessage.mock.calls[0][0] as { content: string }).content;

  beforeEach(() => postMessage.mockClear());

  it("shows the option, ticked, only while a filter is active", () => {
    const quiet = render();
    expect(quiet.result.current.hasOutputFilters).toBe(false);
    expect(quiet.result.current.applyOutputFilters).toBe(false);
    const active = render(hideBash);
    expect(active.result.current.hasOutputFilters).toBe(true);
    expect(active.result.current.applyOutputFilters).toBe(true);
  });

  it("leaves filtered events out when ticked", () => {
    const { result } = render(hideBash);
    act(() => result.current.confirmExport());
    expect(exported()).toContain("kept words");
    expect(exported()).not.toContain("bash-ran");
  });

  it("keeps every event when the box is unticked", () => {
    const { result } = render(hideBash);
    act(() => result.current.openModal());
    act(() => result.current.setApplyOutputFilters(false));
    act(() => result.current.confirmExport());
    expect(exported()).toContain("bash-ran");
  });

  it("ticks the box again each time the dialog opens", () => {
    const { result } = render(hideBash);
    act(() => result.current.setApplyOutputFilters(false));
    act(() => result.current.openModal());
    expect(result.current.applyOutputFilters).toBe(true);
  });
});
