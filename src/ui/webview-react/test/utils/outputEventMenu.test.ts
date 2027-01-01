import { describe, expect, it, vi } from "vitest";
import type {
  ContextMenuEntry,
  ContextMenuItem,
} from "@components/shared/ContextMenu";
import {
  CLI_EVENT_TYPES,
  HISTORY_EVENT_KINDS,
  OUTPUT_FILTERED_RUN_REASONS,
  OUTPUT_ROW_KINDS,
  STATUS_MESSAGE_SEVERITY,
} from "@root/types/DashboardConstants";
import type { CliEvent } from "@root/types/CliOutputTypes";
import type { HistoryEventKind } from "@root/types/WorkflowTimelineTypes";
import { FINAL_STEP_PHASES } from "@/types/messages";
import { getOutputEventCopyText } from "@utils/outputEventCopy";
import { buildOutputEventEntries } from "@utils/outputEventMenu";
import type {
  FilteredRunRow,
  OutputRenderRow,
  ScriptOutputRow,
  StructuredEventRow,
} from "@utils/outputRows";

const target = { kind: FINAL_STEP_PHASES.QUEUE, index: 0 } as const;

function eventRow(
  type: CliEvent["type"],
  data: unknown,
  overrides: Partial<StructuredEventRow> = {}
): StructuredEventRow {
  return {
    key: "queue:0:run0:attempt0:event:1",
    rowKind: OUTPUT_ROW_KINDS.STRUCTURED_EVENT,
    target,
    estimateSize: 1,
    event: { type, data } as CliEvent,
    eventIndex: 1,
    rawTextOutput: false,
    hideDiff: false,
    ...overrides,
  };
}

const longOutput = Array.from({ length: 200 }, (_, i) => `line ${i}`).join(
  "\n"
);
const bashRow = eventRow(CLI_EVENT_TYPES.BASH_COMMAND, {
  command: "npm test \\\n  --watch",
  output: longOutput,
  status: "completed",
});

function stub(overrides: Partial<FilteredRunRow> = {}): FilteredRunRow {
  return {
    key: "stub-key",
    rowKind: OUTPUT_ROW_KINDS.FILTERED_RUN,
    target,
    estimateSize: 1,
    reason: OUTPUT_FILTERED_RUN_REASONS.FILTER,
    hiddenCount: 2,
    kindCounts: { [HISTORY_EVENT_KINDS.BASH]: 2 },
    expanded: false,
    hiddenRows: [bashRow, bashRow],
    depth: 0,
    ...overrides,
  };
}

function build(
  row: OutputRenderRow | undefined,
  hiddenEventKinds: HistoryEventKind[] = []
) {
  const actions = {
    hideEvent: vi.fn(),
    toggleStub: vi.fn(),
    toggleEventKind: vi.fn(),
  };
  const entries = buildOutputEventEntries({
    row,
    hiddenEventKinds,
    toolCallKind: () => undefined,
    actions,
  });
  const item = (entry: ContextMenuEntry) => entry as ContextMenuItem;
  return {
    actions,
    copy: item(entries.copy),
    visibility: item(entries.visibility),
    kind: item(entries.kind),
  };
}

describe("getOutputEventCopyText", () => {
  it("copies a command with its line breaks and its whole output", () => {
    expect(getOutputEventCopyText(bashRow)).toBe(
      `npm test \\\n  --watch\n\n${longOutput}`
    );
  });

  it("does not repeat an error that equals the output", () => {
    const row = eventRow(CLI_EVENT_TYPES.BASH_COMMAND, {
      command: "x",
      output: "same\n",
      error: "same",
    });
    expect(getOutputEventCopyText(row)).toBe("x\n\nsame");
  });

  it("copies an edit as a diff", () => {
    const row = eventRow(CLI_EVENT_TYPES.FILE_EDIT, {
      path: "a.ts",
      structuredPatch: [
        {
          oldStart: 1,
          oldLines: 1,
          newStart: 1,
          newLines: 1,
          lines: ["-old", "+new"],
        },
      ],
    });
    expect(getOutputEventCopyText(row)).toContain("-old\n+new");
  });

  it("copies an MCP call's parameters and result", () => {
    const text = getOutputEventCopyText(
      eventRow(CLI_EVENT_TYPES.MCP_TOOL_CALL, {
        server: "github",
        tool: "search",
        parameters: { query: "needle" },
        result: { success: true, output: longOutput },
      })
    );
    expect(text).toContain("needle");
    expect(text).toContain("line 199");
  });

  it("copies a steer message, which find does not index", () => {
    expect(
      getOutputEventCopyText(
        eventRow(CLI_EVENT_TYPES.USER_STEER, { text: "go left" })
      )
    ).toBe("go left");
  });

  it("copies a script's withheld lines", () => {
    const row: ScriptOutputRow = {
      key: "queue:0:run0:attempt0:response:tail",
      rowKind: OUTPUT_ROW_KINDS.SCRIPT_OUTPUT,
      target,
      estimateSize: 1,
      text: "last",
      fullText: "first\nlast",
      isFirstSegment: true,
      isLastSegment: true,
    };
    expect(getOutputEventCopyText(row)).toBe("first\nlast");
  });
});

describe("buildOutputEventEntries", () => {
  it("hides the one event, or its whole kind", () => {
    const { actions, copy, visibility, kind } = build(bashRow);
    expect(copy).toMatchObject({ label: "Copy Event", disabled: false });
    expect(visibility).toMatchObject({ label: "Hide Event", disabled: false });
    expect(kind).toMatchObject({
      label: "Hide All Bash Events",
      disabled: false,
    });
    visibility.onClick();
    kind.onClick();
    expect(actions.hideEvent).toHaveBeenCalledWith(bashRow.key);
    expect(actions.toggleEventKind).toHaveBeenCalledWith(
      HISTORY_EVENT_KINDS.BASH
    );
  });

  it("offers to show a kind the filter already hides", () => {
    const { visibility, kind } = build(bashRow, [HISTORY_EVENT_KINDS.BASH]);
    expect(visibility.label).toBe("Hide Event");
    expect(kind.label).toBe("Show All Bash Events");
  });

  it("shows a single hidden event, and can still copy it", () => {
    const { actions, copy, visibility, kind } = build(
      stub({
        reason: OUTPUT_FILTERED_RUN_REASONS.EVENT,
        hiddenCount: 1,
        kindCounts: { [HISTORY_EVENT_KINDS.BASH]: 1 },
        hiddenRows: [bashRow],
      })
    );
    expect(copy.disabled).toBe(false);
    expect(visibility.label).toBe("Show Event");
    expect(kind.label).toBe("Hide All Bash Events");
    visibility.onClick();
    expect(actions.toggleStub).toHaveBeenCalledWith("stub-key");
  });

  it("shows a hidden group, and folds it away again", () => {
    const { copy, visibility } = build(stub());
    expect(copy.disabled).toBe(true);
    expect(visibility.label).toBe("Show Events");
    expect(build(stub({ expanded: true })).visibility.label).toBe(
      "Hide Events"
    );
  });

  it("names no kind for a group of several", () => {
    const { kind } = build(
      stub({
        kindCounts: {
          [HISTORY_EVENT_KINDS.BASH]: 1,
          [HISTORY_EVENT_KINDS.TOOL]: 1,
        },
      })
    );
    expect(kind).toMatchObject({
      label: "Hide All Events of This Type",
      disabled: true,
    });
  });

  it("disables hiding for errors, child run rows and no row, and says why", () => {
    const error: OutputRenderRow = {
      key: "status",
      rowKind: OUTPUT_ROW_KINDS.STATUS,
      target,
      estimateSize: 1,
      status: {
        message: "Execution failed",
        severity: STATUS_MESSAGE_SEVERITY.ERROR,
        timestamp: "",
        timestampMs: 0,
      },
    };
    const onError = build(error);
    expect(onError.copy.disabled).toBe(false);
    expect(onError.visibility).toMatchObject({
      disabled: true,
      disabledTitle: "This kind of line can't be hidden",
    });
    const onChild = build({ ...bashRow, isChildLatestEvent: true });
    expect(onChild.copy.disabled).toBe(false);
    expect(onChild.visibility.disabledTitle).toBe(
      "Open the child run to hide this"
    );
    expect(onChild.kind.disabled).toBe(true);
    const onNothing = build(undefined);
    for (const entry of [
      onNothing.copy,
      onNothing.visibility,
      onNothing.kind,
    ]) {
      expect(entry).toMatchObject({
        disabled: true,
        disabledTitle: "No event under the pointer",
      });
    }
  });
});
