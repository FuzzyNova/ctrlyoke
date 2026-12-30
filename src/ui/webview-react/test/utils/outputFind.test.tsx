import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import type { CliOutput, FileEditData } from "@/types/cliEvents";
import { CLI_EVENT_TYPES } from "@/types/cliEvents";
import { FINAL_STEP_PHASES } from "@/types/messages";
import {
  findCollapsedRunHoldingMatch,
  findCollapsedRunHoldingRow,
  findOutputMatches,
  getOutputRowSearchSegments,
  highlightText,
  mergeCandidateMatches,
} from "@utils/outputFind";
import { locateActiveDiffMatch } from "@utils/rdvAdapter";
import type {
  FilteredRunRow,
  OutputRenderRow,
  ScriptVerdictRow,
  StructuredEventRow,
} from "@utils/outputRows";
import {
  OUTPUT_ROW_KINDS,
  SUBAGENT_SPAWN_STATES,
} from "@root/types/DashboardConstants";
import { getFileReadHeaderText } from "@root/utils/FileReadHeaderText";

const target = { kind: FINAL_STEP_PHASES.QUEUE, index: 0 } as const;

function makePromptRow(text: string, key = "prompt-1"): OutputRenderRow {
  return {
    key,
    rowKind: OUTPUT_ROW_KINDS.PROMPT,
    target,
    text,
    estimateSize: 24,
  };
}

function makePlainResponseRow(
  text: string,
  key = "response-1"
): OutputRenderRow {
  return {
    key,
    rowKind: OUTPUT_ROW_KINDS.PLAIN_RESPONSE,
    target,
    text,
    rawTextOutput: true,
    animated: false,
    estimateSize: 24,
  };
}

function makeStructuredBashRow(
  command: string,
  output = "all tests passed",
  error?: string,
  key = "bash-1"
): OutputRenderRow {
  return {
    key,
    rowKind: OUTPUT_ROW_KINDS.STRUCTURED_EVENT,
    target,
    event: {
      type: CLI_EVENT_TYPES.BASH_COMMAND,
      data: {
        command,
        output,
        error,
      },
    },
    eventIndex: 0,
    rawTextOutput: true,
    hideDiff: false,
    estimateSize: 48,
  };
}

function makeStructuredFileEditRow(): StructuredEventRow {
  return {
    key: "file-edit-1",
    rowKind: OUTPUT_ROW_KINDS.STRUCTURED_EVENT,
    target,
    event: {
      type: CLI_EVENT_TYPES.FILE_EDIT,
      data: {
        path: "src/example.ts",
        status: "completed",
        structuredPatch: [
          {
            oldStart: 1,
            oldLines: 2,
            newStart: 1,
            newLines: 2,
            lines: [
              " const a = 1;",
              "-export default a",
              "\\ No newline at end of file",
              "+export default a;",
              "\\ No newline at end of file",
            ],
          },
        ],
      },
    },
    eventIndex: 0,
    rawTextOutput: true,
    hideDiff: false,
    estimateSize: 48,
  };
}

function makeStructuredToolCallRow(
  name: string,
  result: { success: boolean; output?: string; error?: string },
  parameters: Record<string, unknown> = {},
  key = "tool-1"
): OutputRenderRow {
  return {
    key,
    rowKind: OUTPUT_ROW_KINDS.STRUCTURED_EVENT,
    target,
    event: {
      type: CLI_EVENT_TYPES.TOOL_CALL,
      data: {
        name,
        parameters,
        result,
      },
    },
    eventIndex: 0,
    rawTextOutput: true,
    hideDiff: false,
    estimateSize: 48,
  };
}

function makeStatsRow(key = "stats-1"): OutputRenderRow {
  return {
    key,
    rowKind: OUTPUT_ROW_KINDS.STATS,
    target,
    output: {
      prompt: "hidden",
      response: "hidden",
      elapsed: 0,
      isStreaming: false,
    } as CliOutput,
    outputText: "hidden output",
    estimateSize: 20,
  };
}

function makeVerdictRow(): ScriptVerdictRow {
  return {
    key: "verdict-1",
    rowKind: OUTPUT_ROW_KINDS.SCRIPT_VERDICT,
    target,
    estimateSize: 36,
    expanded: false,
    verdict: {
      compareSource: "stdout",
      operator: "eq",
      expected: "PASS",
      actual: "all tests PASS",
      outcome: "passed",
      action: "continue",
      durationMs: 1000,
    },
  };
}

describe("outputFind", () => {
  it("searches subagent description, status, and prompt fields", () => {
    const row: OutputRenderRow = {
      key: "subagent-spawn",
      rowKind: OUTPUT_ROW_KINDS.STRUCTURED_EVENT,
      target,
      event: {
        type: CLI_EVENT_TYPES.TOOL_CALL,
        data: {
          name: "task",
          parameters: {},
          subagentSpawn: {
            description: "Inspect workspace",
            statusLine: "Reading source",
            prompt: "Find implementation",
            state: SUBAGENT_SPAWN_STATES.RUNNING,
          },
        },
      },
      eventIndex: 0,
      rawTextOutput: false,
      hideDiff: false,
      estimateSize: 48,
    };

    expect(findOutputMatches([row], "Inspect", false)[0]?.field).toBe("header");
    expect(findOutputMatches([row], "Reading", false)[0]?.field).toBe("status");
    expect(findOutputMatches([row], "implementation", false)[0]?.field).toBe(
      "prompt"
    );
  });

  it("formats file-read line ranges through the shared header helper", () => {
    expect(
      getFileReadHeaderText({
        path: "src/example.ts",
        lineStart: 12,
        lineEnd: 40,
      })
    ).toBe("#selection:src/example.ts:12-40");
  });

  describe("findOutputMatches", () => {
    it("returns empty for an empty query", () => {
      expect(findOutputMatches([makePromptRow("hello")], "", false)).toEqual(
        []
      );
    });

    it("finds a single match in a prompt row", () => {
      const matches = findOutputMatches(
        [makePromptRow("Search me once")],
        "me",
        false
      );

      expect(matches).toHaveLength(1);
      expect(matches[0]).toMatchObject({
        rowKey: "prompt-1",
        rowKind: OUTPUT_ROW_KINDS.PROMPT,
        field: "prompt",
      });
    });

    it("finds multiple matches in response text", () => {
      const matches = findOutputMatches(
        [makePlainResponseRow("alpha beta alpha")],
        "alpha",
        false
      );

      expect(matches).toHaveLength(2);
      expect(matches.map((match) => match.start)).toEqual([0, 11]);
    });

    it("respects case-sensitive and case-insensitive search", () => {
      const rows = [makePromptRow("Alpha alpha")];

      expect(findOutputMatches(rows, "alpha", false)).toHaveLength(2);
      expect(findOutputMatches(rows, "alpha", true)).toHaveLength(1);
    });

    it("returns an empty array when no matches exist", () => {
      expect(
        findOutputMatches([makePromptRow("hello")], "missing", false)
      ).toEqual([]);
    });

    it("finds expected, actual, and action text in script verdict rows", () => {
      const matches = findOutputMatches([makeVerdictRow()], "PASS", false);

      expect(matches).toHaveLength(2);
      expect(matches.map((match) => match.field)).toEqual([
        "expected",
        "actual",
      ]);

      const actionMatches = findOutputMatches(
        [makeVerdictRow()],
        "continue",
        false
      );
      expect(actionMatches).toHaveLength(1);
      expect(actionMatches[0]).toMatchObject({ field: "action" });
    });

    it("searches the effective fallback expected and actual values", () => {
      const row = makeVerdictRow();
      row.verdict.expected = undefined;
      row.verdict.exitCode = 0;

      expect(
        findOutputMatches([row], "0", false).map((match) => match.field)
      ).toEqual(["expected", "actual"]);
      expect(findOutputMatches([row], "returns", false)).toHaveLength(0);
    });

    it("finds matches in structured bash command rows", () => {
      const matches = findOutputMatches(
        [makeStructuredBashRow("npm run test:ui")],
        "test:ui",
        false
      );

      expect(matches).toHaveLength(1);
      expect(matches[0]).toMatchObject({
        rowKind: OUTPUT_ROW_KINDS.STRUCTURED_EVENT,
        field: "command",
      });
    });

    it("searches only the sent text of a prompt sent to a running terminal", () => {
      const row: OutputRenderRow = {
        key: "command-1",
        rowKind: OUTPUT_ROW_KINDS.CLI_COMMAND,
        target,
        command: "summarize the running terminal output",
        sentToRunningTerminal: true,
        estimateSize: 24,
      };

      const matches = findOutputMatches([row], "terminal", false);

      expect(matches).toHaveLength(1);
      expect(matches[0]).toMatchObject({
        field: "command",
        start: "summarize the running ".length,
      });
    });

    it("searches only rendered diff content and maps offsets without prefixes or markers", () => {
      const row = makeStructuredFileEditRow();
      const patch = (row.event.data as FileEditData).structuredPatch;
      const diffSegment = getOutputRowSearchSegments(row).find(
        (segment) => segment.field === "diff"
      )!;

      expect(findOutputMatches([row], "file", false)).toHaveLength(0);
      expect(findOutputMatches([row], "+", false)).toHaveLength(0);

      const matches = findOutputMatches([row], "export", false);
      expect(matches).toHaveLength(2);
      expect(
        matches.map((match) =>
          locateActiveDiffMatch(
            patch,
            match.start - diffSegment.start,
            match.end - diffSegment.start
          )
        )
      ).toEqual([
        { side: "old", lineNumber: 2, start: 0, end: 6 },
        { side: "new", lineNumber: 2, start: 0, end: 6 },
      ]);
    });

    it("uses sanitized bash output text so match offsets align with rendered content", () => {
      const row = makeStructuredBashRow(
        "echo ok",
        "\u001b[31malpha\u001b[0m beta"
      );

      const matches = findOutputMatches([row], "alpha", false);

      expect(matches).toHaveLength(1);
      expect(matches[0]).toMatchObject({
        field: "response",
        start: "echo ok".length + 1,
        end: "echo ok".length + 1 + "alpha".length,
      });
    });

    it("finds the visible subagent label", () => {
      const row = {
        ...makeStructuredBashRow("echo ok"),
        subagent: {
          depth: 1,
          label: "Alpha agent",
          groupKey: '["spawn","agent-a"]',
          showLabel: true,
        },
      };

      expect(findOutputMatches([row], "Alpha", false)).toMatchObject([
        { field: "header", preview: "Alpha agent" },
      ]);
    });

    it("mirrors bash duplicate output suppression so matches use the rendered error segment", () => {
      const row = makeStructuredBashRow("run", "alpha", "alpha");

      const matches = findOutputMatches([row], "alpha", false);

      expect(matches).toHaveLength(1);
      expect(matches[0]).toMatchObject({
        field: "error",
        start: "run".length + 1,
        end: "run".length + 1 + "alpha".length,
      });
    });

    it("finds matches in generic tool call output text", () => {
      const matches = findOutputMatches(
        [
          makeStructuredToolCallRow("read_file", {
            success: true,
            output: "alpha beta",
          }),
        ],
        "alpha",
        false
      );

      expect(matches).toHaveLength(1);
      expect(matches[0]).toMatchObject({
        rowKind: OUTPUT_ROW_KINDS.STRUCTURED_EVENT,
        field: "toolContent",
        start: "read_file".length + 1,
      });
    });

    it("finds matches in generic tool call parameter text", () => {
      const matches = findOutputMatches(
        [
          makeStructuredToolCallRow(
            "read_file",
            { success: true, output: "done" },
            { path: "src/params-only.ts" }
          ),
        ],
        "params-only",
        false
      );

      expect(matches).toHaveLength(1);
      expect(matches[0]).toMatchObject({
        field: "params",
        start: "read_file".length + 1 + "path: src/".length,
      });
    });

    it("finds matches in MCP tool call parameter text", () => {
      const row: OutputRenderRow = {
        key: "mcp-tool-1",
        rowKind: OUTPUT_ROW_KINDS.STRUCTURED_EVENT,
        target,
        event: {
          type: CLI_EVENT_TYPES.MCP_TOOL_CALL,
          data: {
            server: "ctrlyoke",
            tool: "append_queue",
            parameters: { prompt: "mcp-params-only" },
            result: { success: true, output: "done" },
          },
        },
        eventIndex: 0,
        rawTextOutput: true,
        hideDiff: false,
        estimateSize: 48,
      };

      const matches = findOutputMatches([row], "mcp-params-only", false);

      expect(matches).toHaveLength(1);
      expect(matches[0]).toMatchObject({
        field: "params",
        start: "MCP: ctrlyoke.append_queue".length + 1 + "prompt: ".length,
      });
    });

    it("skips non-searchable row kinds", () => {
      const rows: OutputRenderRow[] = [
        {
          key: "anchor",
          rowKind: OUTPUT_ROW_KINDS.STEP_ANCHOR,
          target,
          estimateSize: 1,
        },
        makeStatsRow(),
      ];

      expect(findOutputMatches(rows, "hidden", false)).toEqual([]);
    });
  });

  describe("highlightText", () => {
    it("returns plain text when no matches exist", () => {
      expect(highlightText("plain text", [])).toBe("plain text");
    });

    it("wraps matching text in a mark element", () => {
      render(
        <>{highlightText("find me", [{ start: 5, end: 7, active: false }])}</>
      );

      const mark = screen.getByText("me");
      expect(mark.tagName).toBe("MARK");
      expect(mark).toHaveClass("bg-find-match-highlight");
    });

    it("marks the active match with data-find-active", () => {
      render(
        <>{highlightText("find me", [{ start: 5, end: 7, active: true }])}</>
      );

      expect(screen.getByText("me")).toHaveAttribute(
        "data-find-active",
        "true"
      );
      expect(screen.getByText("me")).toHaveClass(
        "bg-find-match",
        "ring-find-match-border"
      );
    });
  });
});

describe("collapsed stub lookup", () => {
  const response = (key: string, text: string) =>
    ({
      key,
      rowKind: OUTPUT_ROW_KINDS.PLAIN_RESPONSE,
      target,
      text,
    }) as unknown as OutputRenderRow;
  const stub = (
    key: string,
    hiddenRows: OutputRenderRow[] | undefined,
    stubTarget: FilteredRunRow["target"] = target
  ) =>
    ({
      key,
      rowKind: OUTPUT_ROW_KINDS.FILTERED_RUN,
      target: stubTarget,
      expanded: hiddenRows === undefined,
      hiddenRows,
    }) as unknown as FilteredRunRow;

  it("returns the first collapsed stub in the target whose hidden rows match", () => {
    const rows = [
      stub("a:filtered", [response("r1", "nothing")]),
      stub("b:filtered", [response("r2", "A Needle")]),
      stub("c:filtered", [response("r3", "needle again")]),
    ];
    expect(findCollapsedRunHoldingMatch(rows, "needle", false, target)).toBe(
      "b:filtered"
    );
    expect(findCollapsedRunHoldingMatch(rows, "needle", true, target)).toBe(
      "c:filtered"
    );
  });

  it("ignores other targets, expanded stubs and an empty query", () => {
    const rows = [
      stub("other:filtered", [response("r1", "needle")], {
        kind: FINAL_STEP_PHASES.QUEUE,
        index: 1,
      }),
      stub("open:filtered", undefined),
    ];
    expect(
      findCollapsedRunHoldingMatch(rows, "needle", false, target)
    ).toBeUndefined();
    expect(
      findCollapsedRunHoldingMatch(
        [stub("a:filtered", [response("r1", "needle")])],
        "",
        false,
        target
      )
    ).toBeUndefined();
  });

  it("finds the stub hiding a row by predicate", () => {
    const rows = [stub("a:filtered", [response("r1", "x")])];
    expect(findCollapsedRunHoldingRow(rows, (row) => row.key === "r1")).toBe(
      "a:filtered"
    );
    expect(
      findCollapsedRunHoldingRow(rows, (row) => row.key === "nope")
    ).toBeUndefined();
  });
});

describe("match attempts", () => {
  const attemptRow = (
    key: string,
    runIndex: number,
    attemptIndex: number,
    text = "needle"
  ): OutputRenderRow => ({
    ...makePlainResponseRow(text, key),
    runIndex,
    attemptIndex,
  });

  it("carries each row's attempt, and none for a row without one", () => {
    const matches = findOutputMatches(
      [
        attemptRow("initial", 0, 0),
        attemptRow("re-run", 1, 0),
        makePlainResponseRow("needle", "none"),
      ],
      "needle",
      false
    );
    expect(
      matches.map(({ runIndex, attemptIndex }) => [runIndex, attemptIndex])
    ).toEqual([
      [0, 0],
      [1, 0],
      [undefined, undefined],
    ]);
    expect(matches[2]).not.toHaveProperty("runIndex");
  });

  it("carries the attempt of a candidate's row", () => {
    const row = {
      ...makeStructuredBashRow("ls", ""),
      runIndex: 1,
      attemptIndex: 2,
    } as StructuredEventRow;
    row.event = {
      ...row.event,
      body: { pageId: "p1", bodyId: "b1", bytes: 1 },
    };
    const [match] = mergeCandidateMatches(
      [row],
      [],
      new Map([["b1", { pageId: "p1", count: 1 }]])
    );
    expect(match).toMatchObject({ runIndex: 1, attemptIndex: 2 });
  });

  it("finds the stub by the hidden rows' own attempts", () => {
    const stub = (key: string, hiddenRows: OutputRenderRow[]) =>
      ({
        key,
        rowKind: OUTPUT_ROW_KINDS.FILTERED_RUN,
        target,
        expanded: false,
        hiddenRows,
      }) as unknown as FilteredRunRow;
    const rows = [
      stub("a:filtered", [attemptRow("r1", 0, 0)]),
      stub("b:filtered", [
        attemptRow("r2", 0, 2, "nothing"),
        attemptRow("r3", 1, 0),
      ]),
      stub("c:filtered", [
        attemptRow("r4", 0, 0, "nothing"),
        attemptRow("r5", 0, 2),
      ]),
    ];
    const find = (runIndex: number, attemptIndex: number) =>
      findCollapsedRunHoldingMatch(rows, "needle", false, target, {
        runIndex,
        attemptIndex,
      });
    expect(find(0, 2)).toBe("c:filtered");
    expect(find(1, 0)).toBe("b:filtered");
    expect(find(2, 0)).toBeUndefined();
  });
});
