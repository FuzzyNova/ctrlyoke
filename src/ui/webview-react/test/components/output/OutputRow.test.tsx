import { afterEach, describe, expect, it, vi } from "vitest";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { OutputRow } from "@components/output/OutputRow";
import { getStepIdentityBarStyle } from "@components/output/outputStyles";
import {
  estimateOutputRowHeight,
  type OutputRenderRow,
  type StructuredEventRow,
} from "@utils/outputRows";
import { findOutputMatches, type OutputFindMatch } from "@utils/outputFind";
import {
  CLI_EVENT_TYPES,
  OPERATION_STATUS,
  type UserSteerData,
} from "@/types/cliEvents";
import {
  FINAL_STEP_PHASES,
  MESSAGE_TYPES,
  SCRIPT_OUTPUT_SOURCES,
  type TokenStats,
} from "@/types/messages";
import {
  ATTEMPT_COST_CONFIDENCE,
  ATTEMPT_COST_SOURCES,
  OUTPUT_ROW_KINDS,
  SCRIPT_VERDICT_OUTCOMES,
  STEP_TYPES,
  SUB_WORKFLOW_DASHBOARD_LABELS,
  SUBAGENT_SPAWN_STATES,
  USER_STEER_ATTRIBUTIONS,
} from "@root/types/DashboardConstants";
import { useSettingsStore } from "@store/settingsStore";
import { useUiStore } from "@store/uiStore";
import { useWorkflowStore } from "@store/workflowStore";
import type { OutputBookmark } from "@root/types/OutputBookmarkTypes";

afterEach(() => {
  useSettingsStore.setState({ fullGlobalSettings: null });
  useUiStore.setState({ displayedViewAddress: null, appliedViewAddress: null });
});

const TARGET = { kind: FINAL_STEP_PHASES.QUEUE, index: 0 } as const;

function buildBashRow(
  command: string,
  output: string | undefined,
  error: string | undefined
): StructuredEventRow {
  return {
    key: "row-bash",
    target: TARGET,
    estimateSize: 0,
    rowKind: OUTPUT_ROW_KINDS.STRUCTURED_EVENT,
    event: {
      type: CLI_EVENT_TYPES.BASH_COMMAND,
      data: {
        command,
        output,
        error,
        exitCode: error ? 1 : 0,
        status: OPERATION_STATUS.COMPLETED,
      },
    },
    eventIndex: 0,
    rawTextOutput: false,
    hideDiff: false,
  };
}

function buildToolCallRow(
  name: string,
  result: { success: boolean; output?: string; error?: string }
): StructuredEventRow {
  return {
    key: "row-tool",
    target: TARGET,
    estimateSize: 0,
    rowKind: OUTPUT_ROW_KINDS.STRUCTURED_EVENT,
    event: {
      type: CLI_EVENT_TYPES.TOOL_CALL,
      data: { name, parameters: {}, result },
    },
    eventIndex: 0,
    rawTextOutput: false,
    hideDiff: false,
  };
}

function buildActiveMatch(
  row: StructuredEventRow,
  field: OutputFindMatch["field"],
  start: number,
  end: number
): OutputFindMatch {
  return {
    matchId: `0-${field}-${start}`,
    rowKey: row.key,
    rowIndex: 0,
    rowKind: row.rowKind,
    field,
    start,
    end,
    preview: "",
  };
}

const TWENTY_LINES = Array.from({ length: 20 }, (_, i) => `line ${i}`).join(
  "\n"
);

function buildStatsRow(tokens: TokenStats): OutputRenderRow {
  return {
    key: "row-stats",
    target: TARGET,
    estimateSize: 24,
    rowKind: OUTPUT_ROW_KINDS.STATS,
    output: {
      structured: {
        events: [{ type: "text", data: { text: "response" } }],
        metadata: {},
      },
      elapsed: 1,
      isStreaming: false,
      tokens,
    },
  };
}

describe("OutputRow stats copy button", () => {
  it("offers Copy response for a prompt step", () => {
    render(
      <OutputRow
        row={{
          key: "row-stats",
          target: TARGET,
          estimateSize: 24,
          rowKind: OUTPUT_ROW_KINDS.STATS,
          output: {
            structured: {
              events: [{ type: "text", data: { text: "response" } }],
              metadata: {},
            },
            elapsed: 1,
            isStreaming: false,
          },
          outputText: "response",
        }}
        isExecutionActive={false}
      />
    );
    expect(
      screen.getByRole("button", { name: "Copy response to clipboard" })
    ).toHaveTextContent("Copy response");
  });

  it("offers Copy output for a script step", () => {
    render(
      <OutputRow
        row={{
          key: "row-stats",
          target: TARGET,
          estimateSize: 24,
          rowKind: OUTPUT_ROW_KINDS.STATS,
          output: {
            elapsed: 1,
            isStreaming: false,
            source: SCRIPT_OUTPUT_SOURCES.SCRIPT_STEP,
            scriptOutput: { command: "npm test", stdout: "ok", stderr: "" },
          },
          outputText: "ok",
        }}
        isExecutionActive={false}
      />
    );
    expect(
      screen.getByRole("button", { name: "Copy output to clipboard" })
    ).toHaveTextContent("Copy output");
  });
});

describe("OutputRow stats duration", () => {
  const scriptStatsRow = (withVerdict: boolean): OutputRenderRow => ({
    key: "row-stats",
    target: TARGET,
    estimateSize: 24,
    rowKind: OUTPUT_ROW_KINDS.STATS,
    output: {
      elapsed: 1.5,
      isStreaming: false,
      exitCode: 0,
      source: SCRIPT_OUTPUT_SOURCES.END_CONDITION,
      scriptOutput: { command: "check.sh", stdout: "", stderr: "" },
      ...(withVerdict
        ? {
            scriptVerdict: {
              compareSource: "stdout",
              operator: "isEmpty",
              actual: "",
              outcome: SCRIPT_VERDICT_OUTCOMES.PASSED,
              action: "continue",
              durationMs: 1500,
            },
          }
        : {}),
    },
    outputText: "",
  });

  it("leaves the duration to the verdict row when the script has one", () => {
    render(<OutputRow row={scriptStatsRow(true)} isExecutionActive={false} />);
    expect(screen.queryByTitle("Step duration")).toBeNull();
    expect(screen.getByText(/Exit code: 0/)).toBeInTheDocument();
  });

  it("shows the duration when the script has no verdict", () => {
    render(<OutputRow row={scriptStatsRow(false)} isExecutionActive={false} />);
    expect(screen.getByTitle("Step duration")).toHaveTextContent("0:01.5");
  });
});

describe("OutputRow token stats", () => {
  it("shows current context without inventing a visible total", () => {
    const { container } = render(
      <OutputRow
        row={buildStatsRow({
          contextWindowUsed: 10000,
          contextWindowSize: 200000,
        } as TokenStats)}
        isExecutionActive={false}
      />
    );

    expect(container).toHaveTextContent("Context: 10k/200k (5%)");
    expect(container).not.toHaveTextContent("Total:");
  });

  it("uses the provider total when there is no current context window", () => {
    const { container } = render(
      <OutputRow
        row={buildStatsRow({
          prompt: 8000,
          completion: 2000,
          total: 410000,
          cached: 390000,
        })}
        isExecutionActive={false}
      />
    );

    expect(container).toHaveTextContent("Tokens: 8k in / 2k out / 410k total");
    expect(container).not.toHaveTextContent("Total: 10k");
    expect(
      container.querySelector("[title*='Attempt total: 410k']")
    ).not.toBeNull();
  });

  it("renders a source-labelled cost and omits unavailable dollars", () => {
    const { container } = render(
      <OutputRow
        row={buildStatsRow({
          prompt: 8000,
          completion: 2000,
          total: 10000,
          cost: {
            usd: 0.41,
            source: ATTEMPT_COST_SOURCES.PRICE_TABLE,
            confidence: ATTEMPT_COST_CONFIDENCE.COMPLETE,
          },
        })}
        isExecutionActive={false}
      />
    );

    expect(container).toHaveTextContent("≈$0.41");
    expect(
      container.querySelector("[title*='API list prices']")
    ).not.toBeNull();
    expect(container).not.toHaveTextContent("$0.00");
  });

  it("hides cost when the setting is disabled", () => {
    useSettingsStore.setState({
      fullGlobalSettings: {
        settings: { ui: { showCostEstimates: false } },
      } as never,
    });
    const { container } = render(
      <OutputRow
        row={buildStatsRow({
          prompt: 1000,
          completion: 1000,
          total: 2000,
          cost: {
            usd: 0.41,
            source: ATTEMPT_COST_SOURCES.PRICE_TABLE,
            confidence: ATTEMPT_COST_CONFIDENCE.COMPLETE,
          },
        })}
        isExecutionActive={false}
      />
    );

    expect(container).not.toHaveTextContent("$0.41");
  });
});

describe("OutputRow snapshot diffs", () => {
  it("offers no file undo on a child run's latest event", () => {
    const onFileUndo = vi.fn();
    const row: StructuredEventRow = {
      key: "child-latest",
      target: TARGET,
      estimateSize: 80,
      rowKind: OUTPUT_ROW_KINDS.STRUCTURED_EVENT,
      event: {
        type: CLI_EVENT_TYPES.FILE_WRITE,
        data: {
          path: "src/A.ts",
          content: "updated",
          status: OPERATION_STATUS.COMPLETED,
        },
      },
      eventIndex: 0,
      rawTextOutput: false,
      hideDiff: false,
      isChildLatestEvent: true,
    };
    const { container } = render(
      <>
        <OutputRow
          row={{
            key: "child-latest-label",
            target: TARGET,
            estimateSize: 24,
            rowKind: OUTPUT_ROW_KINDS.SUB_WORKFLOW_LATEST_LABEL,
            label: SUB_WORKFLOW_DASHBOARD_LABELS.latestOutput,
            childKey: "child",
            child: { segment: "child", attempt: 1 },
            childName: "child",
            hidden: false,
          }}
          isExecutionActive={false}
        />
        <OutputRow
          row={row}
          isExecutionActive={false}
          onFileUndo={onFileUndo}
        />
      </>
    );

    expect(container).toHaveTextContent(
      SUB_WORKFLOW_DASHBOARD_LABELS.latestOutput
    );
    expect(container).toHaveTextContent("src/A.ts");
    expect(
      screen.queryByRole("button", { name: "Undo file operation" })
    ).toBeNull();
  });

  it("draws a running child's events inside an inert window of the row's fixed height", () => {
    render(
      <OutputRow
        row={{
          key: "child-live",
          target: TARGET,
          estimateSize: 0,
          rowKind: OUTPUT_ROW_KINDS.SUB_WORKFLOW_LIVE_WINDOW,
          heightPx: 168,
          rows: [
            {
              key: "child-live:script",
              target: TARGET,
              estimateSize: 40,
              rowKind: OUTPUT_ROW_KINDS.SCRIPT_OUTPUT,
              text: "compiling",
              fullText: "compiling",
              isFirstSegment: true,
              isLastSegment: true,
              isChildLatestEvent: true,
            },
          ],
        }}
        isExecutionActive
      />
    );

    const frame = screen.getByTestId("child-live-window");
    expect(frame).toHaveStyle({ height: "168px" });
    expect(frame).toHaveAttribute("inert");
    expect(frame).toHaveTextContent("compiling");
  });

  it("continues the parent step's color bar over a running child's rows", () => {
    const stepColor = "#123456";
    render(
      <OutputRow
        row={{
          key: "child-live",
          target: TARGET,
          estimateSize: 0,
          stepColor,
          rowKind: OUTPUT_ROW_KINDS.SUB_WORKFLOW_LIVE_WINDOW,
          heightPx: 168,
          rows: [
            {
              key: "child-live:script",
              target: TARGET,
              estimateSize: 40,
              rowKind: OUTPUT_ROW_KINDS.SCRIPT_OUTPUT,
              text: "compiling",
              fullText: "compiling",
              isFirstSegment: true,
              isLastSegment: true,
              isChildLatestEvent: true,
            },
          ],
        }}
        isExecutionActive
      />
    );

    const frame = screen.getByTestId("child-live-window");
    const inner = frame.querySelector("[data-step-color-bar]");
    expect(inner).toHaveStyle(getStepIdentityBarStyle(stepColor));
    expect(frame.closest("[data-step-color-bar]")).toHaveStyle(
      getStepIdentityBarStyle(stepColor)
    );
  });

  it("says above a child's script output that the host cut it", () => {
    render(
      <OutputRow
        row={{
          key: "child-script",
          target: TARGET,
          estimateSize: 40,
          rowKind: OUTPUT_ROW_KINDS.SCRIPT_OUTPUT,
          text: "last lines",
          fullText: "last lines",
          isFirstSegment: true,
          isLastSegment: true,
          outputCut: true,
        }}
        isExecutionActive={false}
      />
    );

    expect(
      screen.getByText(SUB_WORKFLOW_DASHBOARD_LABELS.outputCut)
    ).toBeInTheDocument();
  });

  it("shows redo only for files undone in the current step record", () => {
    const onFileUndo = vi.fn();
    const makeRow = (
      key: string,
      filePath: string,
      undoRecord?: StructuredEventRow["undoRecord"]
    ): StructuredEventRow => ({
      key,
      target: TARGET,
      estimateSize: 80,
      rowKind: OUTPUT_ROW_KINDS.STRUCTURED_EVENT,
      event: {
        type: CLI_EVENT_TYPES.FILE_WRITE,
        data: {
          path: filePath,
          content: "updated",
          status: OPERATION_STATUS.COMPLETED,
        },
      },
      eventIndex: 0,
      rawTextOutput: false,
      hideDiff: false,
      undoRecord,
    });
    const initialRows = [
      makeRow("file-a", "src/A.ts"),
      makeRow("file-b", "src/B.ts"),
    ];
    const view = render(
      <>
        {initialRows.map((row) => (
          <OutputRow
            key={row.key}
            row={row}
            isExecutionActive={false}
            onFileUndo={onFileUndo}
          />
        ))}
      </>
    );

    fireEvent.click(
      screen.getAllByRole("button", { name: "Undo file operation" })[0]!
    );
    expect(onFileUndo).toHaveBeenCalledTimes(1);
    const afterUndoA = {
      appliedAt: 1,
      restoredFiles: ["src/A.ts"],
      redoInstructions: [{ path: "src/A.ts", action: "delete" as const }],
    };
    view.rerender(
      <>
        {["src/A.ts", "src/B.ts"].map((filePath, index) => (
          <OutputRow
            key={filePath}
            row={makeRow(`file-${index}`, filePath, afterUndoA)}
            isExecutionActive={false}
            onFileUndo={onFileUndo}
          />
        ))}
      </>
    );
    expect(
      screen.getByRole("button", { name: "Redo file operation" })
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Undo file operation" })
    ).toBeTruthy();

    fireEvent.click(
      screen.getByRole("button", { name: "Undo file operation" })
    );
    expect(onFileUndo).toHaveBeenCalledTimes(2);
    const afterUndoB = {
      appliedAt: 2,
      restoredFiles: ["src/A.ts", "src/B.ts"],
      redoInstructions: [
        { path: "src/A.ts", action: "delete" as const },
        { path: "src/B.ts", action: "delete" as const },
      ],
    };
    view.rerender(
      <>
        {["src/A.ts", "src/B.ts"].map((filePath, index) => (
          <OutputRow
            key={filePath}
            row={makeRow(`file-${index}`, filePath, afterUndoB)}
            isExecutionActive={false}
            onFileUndo={onFileUndo}
          />
        ))}
      </>
    );
    expect(
      screen.getAllByRole("button", { name: "Redo file operation" })
    ).toHaveLength(2);
  });

  it("hydrates a diff that mounts already expanded", async () => {
    const postMessage = vi.mocked(window.vscodeApi!.postMessage);
    postMessage.mockClear();
    const runAddress = {
      workflowKey: "workflow-1" as never,
      kind: "run" as const,
      runRef: "run-2026-01-01T00-00-00-000Z" as never,
    };
    useUiStore.setState({
      displayedViewAddress: runAddress,
      appliedViewAddress: runAddress,
    });
    const onFileUndo = vi.fn();
    const row: StructuredEventRow = {
      key: "expanded-on-mount",
      target: TARGET,
      estimateSize: 80,
      rowKind: OUTPUT_ROW_KINDS.STRUCTURED_EVENT,
      event: {
        type: CLI_EVENT_TYPES.FILE_EDIT,
        data: {
          path: "src/expanded-on-mount.ts",
          newContent: "new value",
          status: OPERATION_STATUS.COMPLETED,
          structuredPatch: [
            {
              oldStart: 1,
              oldLines: 1,
              newStart: 1,
              newLines: 1,
              lines: ["-old value", "+new value"],
            },
          ],
        },
      },
      eventIndex: 0,
      rawTextOutput: false,
      hideDiff: false,
      diff: {
        key: "expanded-on-mount-diff",
        addedLines: 1,
        removedLines: 1,
        runs: [],
        isCollapsed: false,
        renderPlan: { viewType: "unified" } as never,
      },
      workspaceSnapshot: {
        capturedAt: 1,
        strategy: "filesystem",
        changedFiles: [
          {
            path: "src/expanded-on-mount.ts",
            changeType: "modified",
            contentAvailableOnDemand: true,
          },
        ],
      },
    };

    render(
      <OutputRow
        row={row}
        isExecutionActive={false}
        onFileUndo={onFileUndo}
        onDiffCollapsedChange={vi.fn()}
      />
    );

    await waitFor(() => expect(postMessage).toHaveBeenCalledTimes(1));
    const request = postMessage.mock.calls[0]?.[0] as {
      type: string;
      requestId: string;
    };
    expect(request.type).toBe(MESSAGE_TYPES.REQUEST_WORKSPACE_SNAPSHOT_CONTENT);
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: {
            type: MESSAGE_TYPES.WORKSPACE_SNAPSHOT_CONTENT,
            requestId: request.requestId,
            beforeContent: "persisted expansion content",
          },
        })
      );
    });
    await waitFor(() => {
      fireEvent.click(
        screen.getByRole("button", { name: "Undo file operation" })
      );
      expect(onFileUndo).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.objectContaining({ oldContent: "persisted expansion content" })
      );
    });
  });

  it("applies fetched absolute-path content only to the run it belongs to", async () => {
    const postMessage = vi.mocked(window.vscodeApi!.postMessage);
    postMessage.mockClear();
    const runA = {
      workflowKey: "workflow-1" as never,
      kind: "run" as const,
      runRef: "run-2026-01-01T00-00-00-000Z" as never,
    };
    const runB = { ...runA, runRef: "run-2026-01-02T00-00-00-000Z" as never };
    useUiStore.setState({
      displayedViewAddress: runB,
      appliedViewAddress: runA,
    });
    const onFileUndo = vi.fn();
    const row: StructuredEventRow = {
      key: "indexed-file-edit",
      target: TARGET,
      estimateSize: 80,
      rowKind: OUTPUT_ROW_KINDS.STRUCTURED_EVENT,
      event: {
        type: CLI_EVENT_TYPES.FILE_EDIT,
        data: {
          path: "C:\\dev\\proj\\src\\example.ts",
          newContent: "new value",
          status: OPERATION_STATUS.COMPLETED,
          structuredPatch: [
            {
              oldStart: 1,
              oldLines: 1,
              newStart: 1,
              newLines: 1,
              lines: ["-old value", "+new value"],
            },
          ],
        },
      },
      eventIndex: 0,
      rawTextOutput: false,
      hideDiff: false,
      diff: {
        key: "indexed-file-edit-diff",
        addedLines: 1,
        removedLines: 1,
        runs: [],
        isCollapsed: true,
        renderPlan: { viewType: "unified" } as never,
      },
      workspaceSnapshot: {
        capturedAt: 1,
        strategy: "filesystem",
        changedFiles: [
          {
            path: "src/example.ts",
            changeType: "modified",
            contentAvailableOnDemand: true,
          },
        ],
      },
    };

    const view = render(
      <OutputRow
        row={row}
        isExecutionActive={false}
        onFileUndo={onFileUndo}
        onDiffCollapsedChange={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "Toggle diff" }));
    const request = postMessage.mock.calls[0]?.[0] as
      { type: string; requestId: string } | undefined;
    expect(request?.type).toBe(
      MESSAGE_TYPES.REQUEST_WORKSPACE_SNAPSHOT_CONTENT
    );
    expect(request).toMatchObject({
      address: {
        workflowKey: runA.workflowKey,
        runRef: runA.runRef,
      },
      path: "src/example.ts",
    });
    window.dispatchEvent(
      new MessageEvent("message", {
        data: {
          type: MESSAGE_TYPES.WORKSPACE_SNAPSHOT_CONTENT,
          requestId: request?.requestId,
          beforeContent: "run-a-before-content",
        },
      })
    );
    await waitFor(() => {
      fireEvent.click(
        screen.getByRole("button", { name: "Undo file operation" })
      );
      expect(onFileUndo).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.objectContaining({ oldContent: "run-a-before-content" })
      );
    });

    useUiStore.setState({
      displayedViewAddress: runB,
      appliedViewAddress: runB,
    });
    onFileUndo.mockClear();
    view.rerender(
      <OutputRow
        row={{
          ...row,
          workspaceSnapshot: {
            ...row.workspaceSnapshot!,
            changedFiles: [
              {
                ...row.workspaceSnapshot!.changedFiles[0],
                beforeContent: "run-b-before-content",
              },
            ],
          },
          diff: { ...row.diff!, isCollapsed: false },
        }}
        isExecutionActive={false}
        onFileUndo={onFileUndo}
        onDiffCollapsedChange={vi.fn()}
      />
    );
    await waitFor(() => {
      fireEvent.click(
        screen.getByRole("button", { name: "Undo file operation" })
      );
      expect(onFileUndo).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.objectContaining({ oldContent: "run-b-before-content" })
      );
    });
  });
});

describe("OutputRow script commands", () => {
  it("renders the working-directory prefix with the script border", () => {
    const row: OutputRenderRow = {
      key: "row-script-command",
      target: TARGET,
      estimateSize: 0,
      rowKind: OUTPUT_ROW_KINDS.SCRIPT_COMMAND,
      command: "npm test",
      workingDirectory: "/workspace",
    };

    const { container } = render(
      <OutputRow row={row} isExecutionActive={false} />
    );

    expect(container).toHaveTextContent("/workspace> npm test");
    expect(
      container.querySelector(".border-l-output-script-border")
    ).not.toBeNull();
  });
});

describe("OutputRow steer attribution", () => {
  function buildSteerRow(data: UserSteerData): StructuredEventRow {
    return {
      key: "row-steer",
      target: TARGET,
      estimateSize: 0,
      rowKind: OUTPUT_ROW_KINDS.STRUCTURED_EVENT,
      event: { type: CLI_EVENT_TYPES.USER_STEER, data },
      eventIndex: 0,
      rawTextOutput: false,
      hideDiff: false,
    };
  }

  it("labels a steer with no attribution as a user message", () => {
    const { container } = render(
      <OutputRow
        row={buildSteerRow({ text: "also fix the tests" })}
        isExecutionActive={false}
      />
    );

    expect(container).toHaveTextContent("● User message");
    expect(container).not.toHaveTextContent("System message");
  });

  it("labels a system-attributed steer as a system message", () => {
    const { container } = render(
      <OutputRow
        row={buildSteerRow({
          text: "[Image: original 3390x748, displayed at 2000x441.]",
          attribution: USER_STEER_ATTRIBUTIONS.SYSTEM,
        })}
        isExecutionActive={false}
      />
    );

    expect(container).toHaveTextContent("● System message");
    expect(container).not.toHaveTextContent("User message");
  });
});

describe("OutputRow redacted reasoning", () => {
  function buildThinkingRow(data: Record<string, unknown>): StructuredEventRow {
    return {
      key: "row-thinking",
      target: TARGET,
      estimateSize: 0,
      rowKind: OUTPUT_ROW_KINDS.STRUCTURED_EVENT,
      event: {
        type: CLI_EVENT_TYPES.THINKING,
        data: { label: "Reasoning", redacted: true, ...data },
      },
      eventIndex: 0,
      rawTextOutput: false,
      hideDiff: false,
    } as StructuredEventRow;
  }

  it("shows the token count of encrypted reasoning with no summary as a label-only row", () => {
    const row = buildThinkingRow({ text: "", reasoningTokens: 453 });
    const { container } = render(
      <OutputRow row={row} isExecutionActive={false} />
    );

    expect(container).toHaveTextContent("Reasoning · 453 tokens · encrypted");
    expect(container.querySelector(".border-l")).toBeNull();
    expect(estimateOutputRowHeight(row, 13, 760)).toBeLessThan(
      estimateOutputRowHeight(
        buildThinkingRow({ text: "**Summary**", reasoningTokens: 453 }),
        13,
        760
      )
    );
  });

  it("renders the summary under a summary label", () => {
    const { container } = render(
      <OutputRow
        row={buildThinkingRow({
          text: "**Counting primes**",
          reasoningTokens: 631,
          segmentCount: 2,
        })}
        isExecutionActive={false}
      />
    );

    expect(container).toHaveTextContent(
      "Reasoning summary · 2 parts · 631 tokens"
    );
    expect(container).toHaveTextContent("Counting primes");
  });
});

describe("OutputRow hidden steps", () => {
  it("shows the step label and toggles the hidden target", () => {
    useUiStore.getState().clearHiddenOutputTargets("_shell");
    const row: OutputRenderRow = {
      key: "queue:2:hidden",
      target: { kind: FINAL_STEP_PHASES.QUEUE, index: 2 },
      estimateSize: 40,
      rowKind: OUTPUT_ROW_KINDS.STEP_HIDDEN,
      stepLabel: "Step 3",
      stepName: "research-db",
    };

    render(<OutputRow row={row} isExecutionActive={false} />);

    expect(
      screen.getByText("Step 3 · research-db · hidden")
    ).toBeInTheDocument();
    const showButtons = screen.getAllByRole("button", {
      name: "Show output for Step 3 · research-db",
    });
    expect(showButtons).toHaveLength(2);

    fireEvent.click(showButtons[0]);
    expect(
      useUiStore.getState().outputFilters._shell?.hiddenTargetKeys
    ).toEqual(["queue:2"]);
    fireEvent.click(showButtons[1]);
    expect(useUiStore.getState().outputFilters).toEqual({});
  });

  it("names a hidden attempt and shows only that one", () => {
    useUiStore.getState().clearHiddenOutputTargets("_shell");
    useUiStore.getState().toggleHiddenOutputTarget("_shell", "queue:2");
    const attempts = [0, 1].map((n) => `queue:2:run0:attempt${n}`);
    const row: OutputRenderRow = {
      key: `${attempts[1]}:hidden`,
      target: { kind: FINAL_STEP_PHASES.QUEUE, index: 2 },
      estimateSize: 40,
      rowKind: OUTPUT_ROW_KINDS.STEP_HIDDEN,
      stepLabel: "Step 3",
      stepName: "research-db",
      attemptKey: attempts[1],
      attemptLabel: "Retry 1",
      presentAttemptKeys: attempts,
    };

    render(<OutputRow row={row} isExecutionActive={false} />);

    expect(
      screen.getByText("Step 3 · research-db · Retry 1 · hidden")
    ).toBeInTheDocument();
    fireEvent.click(
      screen.getAllByRole("button", {
        name: "Show output for Step 3 · research-db · Retry 1",
      })[1]
    );
    expect(useUiStore.getState().outputFilters._shell).toMatchObject({
      hiddenTargetKeys: [],
      hiddenAttemptKeys: [attempts[0]],
    });
    useUiStore.getState().clearHiddenOutputTargets("_shell");
  });

  it("reveals the activity indicator only while the hidden step is active", () => {
    const row: OutputRenderRow = {
      key: "queue:2:hidden",
      target: { kind: FINAL_STEP_PHASES.QUEUE, index: 2 },
      estimateSize: 40,
      rowKind: OUTPUT_ROW_KINDS.STEP_HIDDEN,
      stepLabel: "Step 3",
      stepName: "research-db",
    };

    const { container, rerender } = render(
      <OutputRow row={row} isExecutionActive={false} />
    );
    expect(
      container.querySelector("[data-hidden-output-activity]")
    ).toHaveClass("invisible");

    rerender(<OutputRow row={row} isExecutionActive hasHiddenActivity />);
    expect(
      container.querySelector("[data-hidden-output-activity]")
    ).not.toHaveClass("invisible");
  });
});

describe("OutputRow step identity bar", () => {
  it("paints the bar on both row wrapper paths without changing height estimates", () => {
    const stepColor = "#123456";
    const cliRow = {
      ...buildStatsRow({ prompt: 0, completion: 0, total: 1 }),
      stepColor,
    };
    const nonCliRow: OutputRenderRow = {
      key: "queue:0:anchor",
      target: TARGET,
      estimateSize: 1,
      rowKind: OUTPUT_ROW_KINDS.STEP_ANCHOR,
    };
    const { container, rerender } = render(
      <OutputRow row={cliRow} isExecutionActive={false} />
    );

    const cliBar = container.querySelector("[data-step-color-bar]");
    expect(cliBar).toHaveStyle(getStepIdentityBarStyle(stepColor));
    expect(cliBar).not.toHaveStyle({ boxShadow: `inset 3px 0 0 ${stepColor}` });
    // overflow-x: clip creates no block formatting context; without flow-root
    // child margins collapse past the row's background and gap the bar.
    expect(cliBar).toHaveClass("flow-root", "overflow-x-clip");

    rerender(
      <OutputRow row={{ ...nonCliRow, stepColor }} isExecutionActive={false} />
    );
    const nonCliBar = container.querySelector("[data-step-color-bar]");
    expect(nonCliBar).toHaveStyle(getStepIdentityBarStyle(stepColor));
    expect(nonCliRow.estimateSize).toBe(1);
    expect(estimateOutputRowHeight(cliRow, 13, 760)).toBe(
      estimateOutputRowHeight(
        buildStatsRow({ prompt: 0, completion: 0, total: 1 }),
        13,
        760
      )
    );
  });

  it("keeps a status severity border beside the identity bar", () => {
    const statusRow: OutputRenderRow = {
      key: "queue:0:status",
      target: TARGET,
      estimateSize: 36,
      rowKind: OUTPUT_ROW_KINDS.STATUS,
      status: {
        message:
          "A warning message long enough to wrap in a narrow output pane",
        severity: "warning",
        timestamp: "12:00:00",
        timestampMs: 0,
      },
      stepColor: "#123456",
    };

    const { container } = render(
      <OutputRow row={statusRow} isExecutionActive={false} />
    );

    const identityBar = container.querySelector("[data-step-color-bar]");
    const severityBorder = container.querySelector(
      ".border-l-severity-warning"
    );
    expect(identityBar).toHaveClass("pl-[6px]");
    expect(identityBar).toHaveStyle(getStepIdentityBarStyle("#123456"));
    expect(severityBorder).not.toBeNull();
    expect(identityBar).not.toHaveClass("border-l-severity-warning");
    expect(severityBorder).not.toBe(identityBar);
    expect(severityBorder?.parentElement).toBe(identityBar);
    expect(statusRow.estimateSize).toBe(36);
  });

  it("keeps the pre-existing bare render when no step color is set", () => {
    const statusRow: OutputRenderRow = {
      key: "queue:0:status-no-color",
      target: TARGET,
      estimateSize: 36,
      rowKind: OUTPUT_ROW_KINDS.STATUS,
      status: {
        message: "Informational status",
        severity: "info",
        timestamp: "12:00:00",
        timestampMs: 0,
      },
    };

    const { container } = render(
      <OutputRow row={statusRow} isExecutionActive={false} />
    );

    expect(container.querySelector("[data-step-color-bar]")).toBeNull();
    expect(container.children).toHaveLength(1);
    expect(container.firstElementChild).toHaveClass("border-l-severity-info");
  });
});

describe("OutputRow bookmark outline", () => {
  const row: OutputRenderRow = {
    key: "bookmark-row",
    target: TARGET,
    estimateSize: 80,
    rowKind: OUTPUT_ROW_KINDS.PLAIN_RESPONSE,
    text: "Run these commands",
    rawTextOutput: false,
    animated: false,
  };
  const bookmark: OutputBookmark = {
    id: "bookmark-1",
    anchor: { sequence: 4, eventIndex: 0, eventType: CLI_EVENT_TYPES.TEXT },
    name: "Useful commands",
    color: "purple",
    createdAt: 1,
  };
  const activeMatch: OutputFindMatch = {
    matchId: "match-1",
    rowKey: row.key,
    rowIndex: 0,
    rowKind: row.rowKind,
    field: "response",
    start: 0,
    end: 3,
    preview: "Run",
  };

  it.each([undefined, "#123456"])(
    "draws the bookmark color with step color %s",
    (stepColor) => {
      const { container } = render(
        <OutputRow
          row={{ ...row, stepColor }}
          bookmark={bookmark}
          isExecutionActive={false}
        />
      );
      const outline = container.querySelector<HTMLElement>(
        "[data-output-bookmark-outline]"
      );
      expect(outline).not.toBeNull();
      expect(outline?.style.border).toBe(
        "2px solid var(--vscode-charts-purple)"
      );
      expect(outline?.style.top).toBe("4px");
      expect(outline?.style.right).toBe("4px");
      expect(outline?.style.bottom).toBe("4px");
      expect(outline?.style.left).toBe("5px");
      expect(outline).toHaveClass("pointer-events-none");
      // A z-index would lift it over the pinned step header.
      expect(outline?.className).not.toMatch(/\bz-/);
      expect(outline).toHaveAttribute("aria-hidden", "true");
      expect(container.querySelector(".codicon-bookmark")).not.toBeNull();
      expect(container).toHaveTextContent("Bookmarked: Useful commands");
    }
  );

  it("keeps the find ring and the same inset outline together", () => {
    const { container, rerender } = render(
      <OutputRow row={row} bookmark={bookmark} isExecutionActive={false} />
    );
    const initial = container.querySelector<HTMLElement>(
      "[data-output-bookmark-outline]"
    )!;
    const inset = [
      initial.style.top,
      initial.style.right,
      initial.style.bottom,
      initial.style.left,
    ];

    rerender(
      <OutputRow
        row={row}
        bookmark={bookmark}
        activeFindMatch={activeMatch}
        isExecutionActive={false}
      />
    );
    const outline = container.querySelector<HTMLElement>(
      "[data-output-bookmark-outline]"
    )!;
    expect(outline.parentElement).toHaveClass("ring-1", "ring-focus-border");
    expect([
      outline.style.top,
      outline.style.right,
      outline.style.bottom,
      outline.style.left,
    ]).toEqual(inset);
  });

  it("does not change row classes or estimated height, and omits the overlay when unbookmarked", () => {
    const plain = render(<OutputRow row={row} isExecutionActive={false} />);
    const plainRoot = plain.container.querySelector(".flow-root");
    const plainClasses = plainRoot?.getAttribute("class");
    const bookmarked = render(
      <OutputRow row={row} bookmark={bookmark} isExecutionActive={false} />
    );
    const bookmarkedRoot = bookmarked.container.querySelector(
      "[data-output-bookmark-outline]"
    )?.parentElement;
    expect(
      plain.container.querySelector("[data-output-bookmark-outline]")
    ).toBeNull();
    expect(bookmarkedRoot?.getAttribute("class")).toBe(plainClasses);
    expect(estimateOutputRowHeight(row, 13)).toBe(
      estimateOutputRowHeight({ ...row }, 13)
    );
  });

  it("does not decorate the sticky header copy", () => {
    const header: OutputRenderRow = {
      key: "bookmark-header",
      target: TARGET,
      estimateSize: 40,
      rowKind: OUTPUT_ROW_KINDS.CLI_HEADER,
      output: { elapsed: 0, isStreaming: false },
      stepIndex: 0,
      isFinalStep: false,
      stepLabel: "Step 1",
      attemptIndex: 0,
      runIndex: 0,
    };
    const { container } = render(
      <OutputRow
        row={header}
        bookmark={bookmark}
        isStickyCopy
        isExecutionActive={false}
      />
    );
    expect(
      container.querySelector("[data-output-bookmark-outline]")
    ).toBeNull();
  });
});

describe("OutputRow activity attribution label", () => {
  function buildActivityLabelRow(
    overrides: Partial<OutputRenderRow>
  ): OutputRenderRow {
    return {
      key: "queue:0:activity",
      target: TARGET,
      estimateSize: 24,
      rowKind: OUTPUT_ROW_KINDS.STEP_ANCHOR,
      activityFirst: true,
      activityLabel: "Step 1",
      activityName: "research-auth",
      ...overrides,
    } as OutputRenderRow;
  }

  it("draws the step kind glyph in the step identity color", () => {
    const stepColor = "#123456";
    const { container, rerender } = render(
      <OutputRow
        row={buildActivityLabelRow({
          activityStepType: STEP_TYPES.PROMPT,
          stepColor,
        })}
        isExecutionActive={false}
      />
    );

    const promptIcon = container.querySelector(".codicon-comment");
    expect(promptIcon).not.toBeNull();
    expect(container.querySelector(".codicon-symbol-event")).toBeNull();
    expect(promptIcon).toHaveStyle({ color: stepColor });

    rerender(
      <OutputRow
        row={buildActivityLabelRow({
          activityStepType: STEP_TYPES.SCRIPT,
          stepColor,
        })}
        isExecutionActive={false}
      />
    );
    expect(
      container.querySelector(".codicon-terminal-powershell")
    ).not.toBeNull();
    expect(container.querySelector(".codicon-comment")).toBeNull();
  });

  it("falls back to the neutral glyph treatment when step colors are off", () => {
    const { container } = render(
      <OutputRow
        row={buildActivityLabelRow({ activityStepType: STEP_TYPES.PROMPT })}
        isExecutionActive={false}
      />
    );

    const promptIcon = container.querySelector(".codicon-comment");
    expect(promptIcon).toHaveClass("text-description-fg");
    expect(promptIcon?.getAttribute("style")).toBeNull();
  });
});

describe("OutputRow auto-expand on hidden active match", () => {
  it("shows effective verdict values for valueless and fallback comparisons", () => {
    const row: OutputRenderRow = {
      key: "verdict-effective-rule",
      target: TARGET,
      estimateSize: 36,
      rowKind: OUTPUT_ROW_KINDS.SCRIPT_VERDICT,
      expanded: true,
      verdict: {
        compareSource: "stdout",
        operator: "isEmpty",
        actual: "x",
        outcome: SCRIPT_VERDICT_OUTCOMES.FAILED,
        action: "continue",
        durationMs: 1,
      },
    };
    const { rerender } = render(
      <OutputRow row={row} isExecutionActive={false} />
    );
    expect(screen.getByText("stdout is empty")).toBeInTheDocument();
    expect(screen.getByText("x")).toBeInTheDocument();
    expect(screen.queryByText("Expected")).toBeNull();

    rerender(
      <OutputRow
        row={{
          ...row,
          key: "verdict-fallback-rule",
          verdict: {
            ...row.verdict,
            operator: "contains",
            actual: "hello",
            exitCode: 0,
          },
        }}
        isExecutionActive={false}
      />
    );
    expect(screen.getByText("exit code == 0")).toBeInTheDocument();
    expect(screen.getAllByText("0", { selector: "dd" })).toHaveLength(2);
  });

  it.each([
    [SCRIPT_VERDICT_OUTCOMES.PASSED, "✔ Passed"],
    [SCRIPT_VERDICT_OUTCOMES.FAILED, "✖ Failed"],
    [SCRIPT_VERDICT_OUTCOMES.ERRORED, "⚠ Errored"],
  ] as const)("renders the %s verdict outcome", (outcome, label) => {
    const row: OutputRenderRow = {
      key: `verdict-${outcome}`,
      target: TARGET,
      estimateSize: 36,
      rowKind: OUTPUT_ROW_KINDS.SCRIPT_VERDICT,
      expanded: false,
      verdict: {
        compareSource: "stdout",
        operator: "eq",
        expected: "ok",
        actual:
          outcome === SCRIPT_VERDICT_OUTCOMES.ERRORED
            ? "spawn npm ENOENT"
            : "ok",
        outcome,
        action:
          outcome === SCRIPT_VERDICT_OUTCOMES.FAILED ? "retry" : "continue",
        durationMs: 1200,
      },
    };

    render(<OutputRow row={row} isExecutionActive={false} />);

    expect(screen.getByRole("button")).toHaveTextContent(label);
    expect(screen.getByRole("button")).toHaveTextContent("stdout == ok");
  });

  it("wraps a collapsed exit-code verdict without shrinking the actual value away", () => {
    const row: OutputRenderRow = {
      key: "verdict-exit-code",
      target: TARGET,
      estimateSize: 36,
      rowKind: OUTPUT_ROW_KINDS.SCRIPT_VERDICT,
      expanded: false,
      verdict: {
        compareSource: "exitCode",
        operator: "eq",
        expected: "0",
        actual: "1",
        exitCode: 1,
        outcome: SCRIPT_VERDICT_OUTCOMES.FAILED,
        action: "stopWorkflow",
        durationMs: 130_600,
      },
    };

    render(<OutputRow row={row} isExecutionActive={false} />);

    const summary = screen.getByRole("button");
    expect(summary).toHaveClass("whitespace-normal", "wrap-anywhere");
    expect(summary).not.toHaveClass("overflow-hidden");
    expect(summary).toHaveTextContent("exit code == 0");
    expect(summary).toHaveTextContent("actual 1");
    expect(summary).toHaveTextContent("stopWorkflow");
    expect(summary).toHaveTextContent("2:10");
    expect(summary).toHaveAccessibleName(/2 minutes 10 seconds$/);
    expect(summary.querySelector(".truncate")).toBeNull();
  });

  it("truncates long actual values while collapsed and reveals them when expanded", () => {
    const actual = Array.from(
      { length: 20 },
      (_, index) => `line ${index}`
    ).join("\n");
    const row: OutputRenderRow = {
      key: "verdict-truncated",
      target: TARGET,
      estimateSize: 36,
      rowKind: OUTPUT_ROW_KINDS.SCRIPT_VERDICT,
      expanded: false,
      verdict: {
        compareSource: "stdout",
        operator: "eq",
        expected: "PASS",
        actual,
        outcome: SCRIPT_VERDICT_OUTCOMES.FAILED,
        action: "stopWorkflow",
        durationMs: 100,
      },
    };

    const { container, rerender } = render(
      <OutputRow row={row} isExecutionActive={false} />
    );
    expect(screen.getByRole("button")).toHaveTextContent("line 0");
    expect(screen.getByRole("button")).not.toHaveTextContent("line 19");

    fireEvent.click(screen.getByRole("button"));
    rerender(
      <OutputRow row={{ ...row, expanded: true }} isExecutionActive={false} />
    );
    expect(container).toHaveTextContent("line 19");
  });

  it.each([
    [SCRIPT_OUTPUT_SOURCES.PRE_CONDITION, 0, "Pre-condition"],
    [SCRIPT_OUTPUT_SOURCES.END_CONDITION, 0, "End condition"],
    [SCRIPT_OUTPUT_SOURCES.END_CONDITION, 1, "End condition retry 2"],
  ])("labels %s output as %s", (source, attemptIndex, label) => {
    const row: OutputRenderRow = {
      key: `header-${source}-${attemptIndex}`,
      target: TARGET,
      estimateSize: 44,
      rowKind: OUTPUT_ROW_KINDS.CLI_HEADER,
      output: {
        cliCommand: "npm test",
        elapsed: 0,
        isStreaming: true,
        source,
      },
      stepIndex: 0,
      isFinalStep: false,
      stepLabel: "Step 1",
      attemptIndex,
      runIndex: 0,
    };

    const { container } = render(
      <OutputRow row={row} isExecutionActive={true} />
    );

    expect(container).toHaveTextContent(label);
  });

  it("hides one attempt from its header and keeps a one-attempt header step-level", () => {
    const attempts = ["queue:0:run0:attempt0", "queue:0:run0:attempt1"];
    const multiAttemptRow: OutputRenderRow = {
      key: "header-attempt",
      target: TARGET,
      estimateSize: 44,
      rowKind: OUTPUT_ROW_KINDS.CLI_HEADER,
      output: { cliCommand: "npm test", elapsed: 0, isStreaming: false },
      stepIndex: 0,
      isFinalStep: false,
      stepLabel: "Step 1",
      attemptIndex: 1,
      runIndex: 0,
      attemptKey: attempts[1],
      presentAttemptKeys: attempts,
    };
    const { rerender } = render(
      <OutputRow row={multiAttemptRow} isExecutionActive={false} />
    );
    fireEvent.click(screen.getByRole("button", { name: "Hide this attempt" }));
    expect(
      useUiStore.getState().outputFilters._shell?.hiddenAttemptKeys
    ).toEqual([attempts[1]]);

    const singleAttemptRow = {
      ...multiAttemptRow,
      attemptKey: undefined,
      presentAttemptKeys: undefined,
    };
    rerender(<OutputRow row={singleAttemptRow} isExecutionActive={false} />);
    expect(
      screen.getByRole("button", { name: "Hide output for this step" })
    ).toBeInTheDocument();
  });

  it("uses the attempt eye action for a condition script header", () => {
    const attempts = ["queue:0:run0:attempt0", "queue:0:run0:attempt1"];
    const row: OutputRenderRow = {
      key: "condition-attempt",
      target: TARGET,
      estimateSize: 44,
      rowKind: OUTPUT_ROW_KINDS.CLI_HEADER,
      output: {
        cliCommand: "node condition.js",
        elapsed: 0,
        isStreaming: false,
        source: SCRIPT_OUTPUT_SOURCES.END_CONDITION,
      },
      stepIndex: 0,
      isFinalStep: false,
      stepLabel: "Step 1",
      attemptIndex: 1,
      runIndex: 0,
      attemptKey: attempts[1],
      presentAttemptKeys: attempts,
    };
    render(<OutputRow row={row} isExecutionActive={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Hide this attempt" }));
    expect(
      useUiStore.getState().outputFilters._shell?.hiddenAttemptKeys
    ).toEqual([attempts[1]]);
  });

  it("keeps harness and model on one line, truncating the model", () => {
    const row: OutputRenderRow = {
      key: "header-harness-model",
      target: TARGET,
      estimateSize: 44,
      rowKind: OUTPUT_ROW_KINDS.CLI_HEADER,
      output: {
        structured: {
          events: [],
          metadata: { harness: "claude-cli", model: "claude-opus-5-5" },
        },
        elapsed: 0,
        isStreaming: false,
      },
      stepIndex: 0,
      isFinalStep: false,
      stepLabel: "Step 1",
      attemptIndex: 0,
      runIndex: 0,
    };

    render(<OutputRow row={row} isExecutionActive={false} />);

    // The step title is a level-3 heading with a plain spoken name.
    expect(
      screen.getByRole("heading", {
        level: 3,
        name: "Step 1, Claude Code, finished",
      })
    ).toBeInTheDocument();

    const line = screen.getByTestId("cli-header-harness-model");
    // Led by the separator that sets it apart from the step label.
    expect(line.textContent).toBe(" · Claude Code · claude-opus-5-5");
    expect(line.getAttribute("title")).toBe("Claude Code · claude-opus-5-5");
    expect(line.lastElementChild).toHaveClass("truncate");
  });

  it("separates label, name and harness with dots and shows no start time", () => {
    const row: OutputRenderRow = {
      key: "header-separators",
      target: TARGET,
      estimateSize: 44,
      rowKind: OUTPUT_ROW_KINDS.CLI_HEADER,
      output: {
        structured: {
          events: [],
          metadata: { harness: "claude-cli", model: "claude-opus-5-5" },
        },
        elapsed: 0,
        isStreaming: false,
        timestampMs: new Date(2026, 11, 8, 16, 13, 42).getTime(),
      },
      stepIndex: 3,
      isFinalStep: false,
      stepLabel: "Step 4",
      stepName: "Audit rows",
      attemptIndex: 0,
      runIndex: 0,
    };

    render(<OutputRow row={row} isExecutionActive={false} />);

    const heading = screen.getByRole("heading", { level: 3 });
    expect(heading.textContent).toBe(
      "Step 4 · Audit rows · Claude Code · claude-opus-5-5"
    );
    // The start time moved to the menu's Copy Details row.
    expect(heading.textContent).not.toMatch(/\d:\d\d/);
  });

  it("marks a streaming step with a bare dot after its label", () => {
    const row: OutputRenderRow = {
      key: "header-streaming-dot",
      target: TARGET,
      estimateSize: 44,
      rowKind: OUTPUT_ROW_KINDS.CLI_HEADER,
      output: { elapsed: 0, isStreaming: true },
      stepIndex: 0,
      isFinalStep: false,
      stepLabel: "Step 1",
      stepName: "Refactor the dashboard",
      attemptIndex: 0,
      runIndex: 0,
    };

    const { rerender } = render(
      <OutputRow row={row} isExecutionActive={true} />
    );
    const dot = screen.getByTestId("cli-header-streaming-indicator");
    // No "Streaming..." text competing with the step name for title room.
    expect(dot.textContent).toBe("");
    // The same small dot as every other "live" marker, not a text glyph.
    expect(dot).toHaveClass("h-1.5", "w-1.5", "bg-indicator-success");
    expect(dot).toHaveAttribute("aria-hidden", "true");
    expect(dot).toHaveAttribute("title", "Streaming");
    // Sits right after the label, ahead of the separator and the truncating
    // name.
    expect(dot.previousElementSibling).toHaveTextContent("Step 1");
    expect(dot.nextElementSibling?.nextElementSibling).toHaveTextContent(
      "Refactor the dashboard"
    );
    // The heading still speaks the running state.
    expect(
      screen.getByRole("heading", { level: 3 }).getAttribute("aria-label")
    ).toContain("running");

    rerender(<OutputRow row={row} isExecutionActive={false} />);
    expect(screen.queryByTestId("cli-header-streaming-indicator")).toBeNull();
  });

  it("keeps the whole header on one line, truncating a long step name", () => {
    const stepName = "This is a prompt with a really ".repeat(6).trim();
    const row: OutputRenderRow = {
      key: "header-one-line",
      target: TARGET,
      estimateSize: 44,
      rowKind: OUTPUT_ROW_KINDS.CLI_HEADER,
      output: {
        structured: {
          events: [],
          metadata: { harness: "qwen-cli", model: "qwen3.6-plus" },
        },
        elapsed: 0,
        isStreaming: false,
      },
      stepIndex: 0,
      isFinalStep: false,
      stepLabel: "Step 1",
      stepName,
      attemptIndex: 0,
      runIndex: 0,
    };

    const { rerender } = render(
      <OutputRow row={row} isExecutionActive={false} />
    );
    const heading = screen.getByRole("heading", { level: 3 });
    expect(heading.parentElement).toHaveClass("whitespace-nowrap");
    expect(heading).not.toHaveClass("flex-wrap");
    expect(screen.getByText(stepName)).toHaveClass("truncate");
    // The tooltip carries everything the line may have truncated.
    expect(heading.getAttribute("title")).toContain(stepName);
    expect(heading.getAttribute("title")).toContain("qwen3.6-plus");

    // A narrow pane drops harness · model from the line, not from the tooltip.
    rerender(
      <OutputRow
        row={{ ...row, narrowLayout: true }}
        isExecutionActive={false}
      />
    );
    expect(screen.queryByTestId("cli-header-harness-model")).toBeNull();
    expect(
      screen.getByRole("heading", { level: 3 }).getAttribute("title")
    ).toContain("qwen3.6-plus");
  });

  it("renders one neutral change viewer for mixed step state", () => {
    const onPromptView = vi.fn();
    const row: OutputRenderRow = {
      key: "header-view-changes",
      target: TARGET,
      estimateSize: 44,
      rowKind: OUTPUT_ROW_KINDS.CLI_HEADER,
      output: {
        elapsed: 0,
        isStreaming: false,
      },
      stepIndex: 0,
      isFinalStep: false,
      stepLabel: "Step 1",
      attemptIndex: 0,
      runIndex: 0,
      promptUndo: {
        workspacePath: "/repo",
        allStepOutputs: [],
        summary: {
          total: 2,
          undoable: 1,
          undone: 1,
          blocked: 0,
          label: "View 2 changes (1 undone)",
          compactLabel: "View 2",
          title: "2 files changed · 1 undone, can be redone",
        },
      },
    };

    render(
      <OutputRow
        row={row}
        isExecutionActive={false}
        onPromptView={onPromptView}
      />
    );

    const button = screen.getByRole("button", {
      name: "View 2 changes (1 undone)",
    });
    expect(button).toHaveClass("text-link-fg");
    expect(button.querySelector(".codicon-diff")).toBeInTheDocument();
    expect(button.querySelector(".text-terminal-ansiGreen")).toHaveTextContent(
      "(1 undone)"
    );
    fireEvent.click(button);
    expect(onPromptView).toHaveBeenCalledWith(row);
  });

  it("renders a change viewer when every step change is blocked", () => {
    const onPromptView = vi.fn();
    const row: OutputRenderRow = {
      key: "header-blocked-changes",
      target: TARGET,
      estimateSize: 44,
      rowKind: OUTPUT_ROW_KINDS.CLI_HEADER,
      output: {
        elapsed: 0,
        isStreaming: false,
      },
      stepIndex: 0,
      isFinalStep: false,
      stepLabel: "Step 1",
      attemptIndex: 0,
      runIndex: 0,
      promptUndo: {
        workspacePath: "/repo",
        allStepOutputs: [],
        summary: {
          total: 3,
          undoable: 0,
          undone: 0,
          blocked: 3,
          label: "View 3 changes",
          compactLabel: "View 3",
          title: "3 files changed",
        },
      },
    };

    render(
      <OutputRow
        row={row}
        isExecutionActive={false}
        onPromptView={onPromptView}
      />
    );

    const button = screen.getByRole("button", {
      name: "View 3 changes",
    });
    expect(button).toBeInTheDocument();
    fireEvent.click(button);
    expect(onPromptView).toHaveBeenCalledWith(row);
  });

  it("expands a truncated bash command when the active match is hidden", () => {
    const command = `node -e "${"x".repeat(220)} target"`;
    const row = buildBashRow(command, undefined, undefined);
    const localStart = command.indexOf("target");
    const activeMatch = buildActiveMatch(
      row,
      "command",
      localStart,
      localStart + "target".length
    );
    const onBashExpansionChange = vi.fn();

    render(
      <OutputRow
        row={row}
        findDecorations={{
          matches: [
            {
              start: localStart,
              end: localStart + "target".length,
              active: true,
            },
          ],
        }}
        activeFindMatch={activeMatch}
        isExecutionActive={false}
        bashExpansion={{
          commandExpanded: false,
          outputExpanded: false,
          errorExpanded: false,
        }}
        onBashExpansionChange={onBashExpansionChange}
      />
    );

    expect(onBashExpansionChange).toHaveBeenCalledWith(
      "row-bash",
      "command",
      true
    );
  });

  it("expands bash output when the active match is hidden behind 'show more'", () => {
    const command = "cat";
    const row = buildBashRow(command, TWENTY_LINES, undefined);
    const localStart = TWENTY_LINES.indexOf("line 19");
    const globalStart = command.length + 1 + localStart;
    const globalEnd = globalStart + "line 19".length;
    const activeMatch = buildActiveMatch(
      row,
      "response",
      globalStart,
      globalEnd
    );
    const onBashExpansionChange = vi.fn();

    render(
      <OutputRow
        row={row}
        findDecorations={{
          matches: [{ start: globalStart, end: globalEnd, active: true }],
        }}
        activeFindMatch={activeMatch}
        isExecutionActive={false}
        bashExpansion={{
          commandExpanded: false,
          outputExpanded: false,
          errorExpanded: false,
        }}
        onBashExpansionChange={onBashExpansionChange}
      />
    );

    expect(onBashExpansionChange).toHaveBeenCalledWith(
      "row-bash",
      "output",
      true
    );
  });

  it("expands bash error output when the active match is hidden behind 'show more'", () => {
    const command = "cat";
    const row = buildBashRow(command, undefined, TWENTY_LINES);
    const localStart = TWENTY_LINES.indexOf("line 19");
    const globalStart = command.length + 1 + localStart;
    const globalEnd = globalStart + "line 19".length;
    const activeMatch = buildActiveMatch(row, "error", globalStart, globalEnd);
    const onBashExpansionChange = vi.fn();

    render(
      <OutputRow
        row={row}
        findDecorations={{
          matches: [{ start: globalStart, end: globalEnd, active: true }],
        }}
        activeFindMatch={activeMatch}
        isExecutionActive={false}
        bashExpansion={{
          commandExpanded: false,
          outputExpanded: false,
          errorExpanded: false,
        }}
        onBashExpansionChange={onBashExpansionChange}
      />
    );

    expect(onBashExpansionChange).toHaveBeenCalledWith(
      "row-bash",
      "error",
      true
    );
  });

  it("does not expand bash output when the active match is already visible", () => {
    const command = "cat";
    const row = buildBashRow(command, TWENTY_LINES, undefined);
    const localStart = TWENTY_LINES.indexOf("line 0");
    const globalStart = command.length + 1 + localStart;
    const globalEnd = globalStart + "line 0".length;
    const activeMatch = buildActiveMatch(
      row,
      "response",
      globalStart,
      globalEnd
    );
    const onBashExpansionChange = vi.fn();

    render(
      <OutputRow
        row={row}
        findDecorations={{
          matches: [{ start: globalStart, end: globalEnd, active: true }],
        }}
        activeFindMatch={activeMatch}
        isExecutionActive={false}
        bashExpansion={{
          commandExpanded: false,
          outputExpanded: false,
          errorExpanded: false,
        }}
        onBashExpansionChange={onBashExpansionChange}
      />
    );

    expect(onBashExpansionChange).not.toHaveBeenCalled();
  });

  it("does not expand when the row is not the active find row", () => {
    const command = "cat";
    const row = buildBashRow(command, TWENTY_LINES, undefined);
    const localStart = TWENTY_LINES.indexOf("line 19");
    const globalStart = command.length + 1 + localStart;
    const globalEnd = globalStart + "line 19".length;
    const activeMatch: OutputFindMatch = {
      ...buildActiveMatch(row, "response", globalStart, globalEnd),
      rowKey: "some-other-row",
    };
    const onBashExpansionChange = vi.fn();

    render(
      <OutputRow
        row={row}
        findDecorations={{
          matches: [{ start: globalStart, end: globalEnd, active: false }],
        }}
        activeFindMatch={activeMatch}
        isExecutionActive={false}
        bashExpansion={{
          commandExpanded: false,
          outputExpanded: false,
          errorExpanded: false,
        }}
        onBashExpansionChange={onBashExpansionChange}
      />
    );

    expect(onBashExpansionChange).not.toHaveBeenCalled();
  });

  it("expands tool call output when the active match is hidden behind 'show more'", () => {
    const name = "Read";
    const row = buildToolCallRow(name, { success: true, output: TWENTY_LINES });
    const localStart = TWENTY_LINES.indexOf("line 19");
    const globalStart = name.length + 1 + localStart;
    const globalEnd = globalStart + "line 19".length;
    const activeMatch = buildActiveMatch(
      row,
      "toolContent",
      globalStart,
      globalEnd
    );
    const onToolCallExpansionChange = vi.fn();

    render(
      <OutputRow
        row={row}
        findDecorations={{
          matches: [{ start: globalStart, end: globalEnd, active: true }],
        }}
        activeFindMatch={activeMatch}
        isExecutionActive={false}
        onToolCallExpansionChange={onToolCallExpansionChange}
      />
    );

    expect(onToolCallExpansionChange).toHaveBeenCalledWith(
      "row-tool",
      "output",
      true
    );
  });

  it.each([
    ["the prompt", "weather", "subagentPrompt"],
    ["the response", "sunny", "output"],
  ])(
    "expands a subagent spawn's collapsed %s for an active find match",
    (_label, query, section) => {
      const row: StructuredEventRow = {
        ...buildToolCallRow("Agent", { success: true, output: "It is sunny" }),
        event: {
          type: CLI_EVENT_TYPES.TOOL_CALL,
          data: {
            name: "Agent",
            parameters: {},
            result: { success: true, output: "It is sunny" },
            subagentSpawn: {
              description: "Forecast",
              prompt: "Find the weather",
              state: SUBAGENT_SPAWN_STATES.COMPLETED,
            },
          },
        },
      };
      const [match] = findOutputMatches([row], query, false);
      expect(match).toBeDefined();
      const onToolCallExpansionChange = vi.fn();

      render(
        <OutputRow
          row={row}
          findDecorations={{
            matches: [{ start: match!.start, end: match!.end, active: true }],
          }}
          activeFindMatch={match!}
          isExecutionActive={false}
          onToolCallExpansionChange={onToolCallExpansionChange}
        />
      );

      expect(onToolCallExpansionChange).toHaveBeenCalledWith(
        "row-tool",
        section,
        true
      );
    }
  );

  it("expands tool call error when the active match is hidden behind 'show more'", () => {
    const name = "Bash";
    const row = buildToolCallRow(name, { success: false, error: TWENTY_LINES });
    const localStart = TWENTY_LINES.indexOf("line 19");
    const globalStart = name.length + 1 + localStart;
    const globalEnd = globalStart + "line 19".length;
    const activeMatch = buildActiveMatch(
      row,
      "toolContent",
      globalStart,
      globalEnd
    );
    const onToolCallExpansionChange = vi.fn();

    render(
      <OutputRow
        row={row}
        findDecorations={{
          matches: [{ start: globalStart, end: globalEnd, active: true }],
        }}
        activeFindMatch={activeMatch}
        isExecutionActive={false}
        onToolCallExpansionChange={onToolCallExpansionChange}
      />
    );

    expect(onToolCallExpansionChange).toHaveBeenCalledWith(
      "row-tool",
      "error",
      true
    );
  });

  it("expands tool call params when the active match is hidden behind the collapsed params toggle", () => {
    const name = "Read";
    const row: StructuredEventRow = {
      key: "row-tool-params",
      target: TARGET,
      estimateSize: 0,
      rowKind: OUTPUT_ROW_KINDS.STRUCTURED_EVENT,
      event: {
        type: CLI_EVENT_TYPES.TOOL_CALL,
        data: {
          name,
          parameters: { path: "src/target-file.ts" },
          result: { success: true },
        },
      },
      eventIndex: 0,
      rawTextOutput: false,
      hideDiff: false,
    };
    const paramsText = "path: src/target-file.ts";
    const localStart = paramsText.indexOf("target-file");
    const globalStart = name.length + 1 + localStart;
    const globalEnd = globalStart + "target-file".length;
    const activeMatch = buildActiveMatch(row, "params", globalStart, globalEnd);
    const onToolCallExpansionChange = vi.fn();

    render(
      <OutputRow
        row={row}
        findDecorations={{
          matches: [{ start: globalStart, end: globalEnd, active: true }],
        }}
        activeFindMatch={activeMatch}
        isExecutionActive={false}
        onToolCallExpansionChange={onToolCallExpansionChange}
      />
    );

    expect(onToolCallExpansionChange).toHaveBeenCalledWith(
      "row-tool-params",
      "params",
      true
    );
  });

  it("expands MCP tool call output when the active match is hidden behind 'show more'", () => {
    const label = "MCP: srv.Read";
    const row: StructuredEventRow = {
      key: "row-mcp",
      target: TARGET,
      estimateSize: 0,
      rowKind: OUTPUT_ROW_KINDS.STRUCTURED_EVENT,
      event: {
        type: CLI_EVENT_TYPES.MCP_TOOL_CALL,
        data: {
          server: "srv",
          tool: "Read",
          parameters: {},
          result: { success: true, output: TWENTY_LINES },
        },
      },
      eventIndex: 0,
      rawTextOutput: false,
      hideDiff: false,
    };
    const localStart = TWENTY_LINES.indexOf("line 19");
    const globalStart = label.length + 1 + localStart;
    const globalEnd = globalStart + "line 19".length;
    const activeMatch = buildActiveMatch(
      row,
      "toolContent",
      globalStart,
      globalEnd
    );
    const onToolCallExpansionChange = vi.fn();

    render(
      <OutputRow
        row={row}
        findDecorations={{
          matches: [{ start: globalStart, end: globalEnd, active: true }],
        }}
        activeFindMatch={activeMatch}
        isExecutionActive={false}
        onToolCallExpansionChange={onToolCallExpansionChange}
      />
    );

    expect(onToolCallExpansionChange).toHaveBeenCalledWith(
      "row-mcp",
      "output",
      true
    );
  });

  it.each([
    {
      section: "output",
      result: { success: true, output: "alpha result" },
    },
    {
      section: "error",
      result: { success: false, error: "alpha failure" },
    },
  ])("highlights the active match in MCP tool call $section", ({ result }) => {
    const row: StructuredEventRow = {
      key: "row-mcp-highlight",
      target: TARGET,
      estimateSize: 0,
      rowKind: OUTPUT_ROW_KINDS.STRUCTURED_EVENT,
      event: {
        type: CLI_EVENT_TYPES.MCP_TOOL_CALL,
        data: {
          server: "srv",
          tool: "Read",
          parameters: {},
          result,
        },
      },
      eventIndex: 0,
      rawTextOutput: false,
      hideDiff: false,
    };
    const [match] = findOutputMatches([row], "alpha", false);

    const { container } = render(
      <OutputRow
        row={row}
        findDecorations={{
          matches: [{ start: match.start, end: match.end, active: true }],
        }}
        activeFindMatch={match}
        isExecutionActive={false}
      />
    );

    const mark = container.querySelector("mark");
    expect(mark).toHaveTextContent("alpha");
    expect(mark).toHaveAttribute("data-find-active", "true");
  });

  it("highlights sanitized bash output at the rendered location", () => {
    const row = buildBashRow(
      "echo ok",
      "\u001b[31malpha\u001b[0m beta",
      undefined
    );
    const [match] = findOutputMatches([row], "alpha", false);

    const { container } = render(
      <OutputRow
        row={row}
        findDecorations={{
          matches: [{ start: match.start, end: match.end, active: true }],
        }}
        activeFindMatch={match}
        isExecutionActive={false}
      />
    );

    const mark = container.querySelector("mark");
    expect(mark?.textContent).toBe("alpha");
    expect(mark).toHaveAttribute("data-find-active", "true");
  });

  it("renders ctrlyoke references in the prompt row as clickable links", () => {
    const row: OutputRenderRow = {
      key: "row-prompt",
      target: TARGET,
      estimateSize: 0,
      rowKind: OUTPUT_ROW_KINDS.PROMPT,
      text: "Review @src/app.ts and #sym:src/utils.ts:runWorkflow:42-58 now",
    };

    const { container } = render(
      <OutputRow row={row} isExecutionActive={false} />
    );

    const links = container.querySelectorAll('[role="link"]');
    expect(links.length).toBe(2);
    expect(links[0].textContent).toBe("@src/app.ts");
    expect(links[1].textContent).toBe("#sym:src/utils.ts:runWorkflow:42-58");
    // Plain prose stays as text, not links.
    expect(container).toHaveTextContent(
      "Review @src/app.ts and #sym:src/utils.ts:runWorkflow:42-58 now"
    );
  });

  it("renders every prompt reference as a chip when atomic formatting is enabled", () => {
    const text =
      "@src/app.ts @src/ #selection:src/app.ts:2-4 #sym:src/app.ts:run:2-4 ~staged $previous";
    const row: OutputRenderRow = {
      key: "row-prompt-chips",
      target: TARGET,
      estimateSize: 0,
      rowKind: OUTPUT_ROW_KINDS.PROMPT,
      text,
    };

    const { container } = render(
      <OutputRow row={row} isExecutionActive={false} atomicContextReferences />
    );

    const chips = container.querySelectorAll(
      "[data-atomic-reference-copy-text]"
    );
    expect(chips).toHaveLength(6);
    expect(chips[0]).toHaveTextContent("app.ts");
    expect(chips[5]).toHaveTextContent("previous");

    fireEvent.click(chips[0]);
    expect(window.vscodeApi?.postMessage).toHaveBeenCalled();
  });

  it("renders explicit skill/mcp references as chips and opens them like other atomic references", () => {
    const postMessage = vi.mocked(window.vscodeApi!.postMessage);
    postMessage.mockClear();
    const row: OutputRenderRow = {
      key: "row-prompt-slash-tokens",
      target: TARGET,
      estimateSize: 0,
      rowKind: OUTPUT_ROW_KINDS.PROMPT,
      text: "using /skill:commit, commit just the changes with /mcp:playwright",
    };

    const { container } = render(
      <OutputRow row={row} isExecutionActive={false} atomicContextReferences />
    );

    const chips = container.querySelectorAll(
      "[data-atomic-reference-copy-text]"
    );
    expect(chips).toHaveLength(2);
    expect(chips[0]).toHaveTextContent("commit");
    expect(chips[0].querySelector(".codicon-tools")).not.toBeNull();
    expect(chips[1]).toHaveTextContent("playwright");
    expect(chips[1].querySelector(".codicon-mcp")).not.toBeNull();

    fireEvent.click(chips[0]);
    expect(postMessage).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.OPEN_SKILL,
      skillName: "commit",
    });

    fireEvent.click(chips[1]);
    expect(postMessage).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.REQUEST_MCP_CONFIG_PREVIEW,
      mcpServerName: "playwright",
    });
  });

  it("keeps skill/mcp references as selectable links when atomic formatting is off", () => {
    const postMessage = vi.mocked(window.vscodeApi!.postMessage);
    postMessage.mockClear();
    const row: OutputRenderRow = {
      key: "row-prompt-slash-tokens-plain",
      target: TARGET,
      estimateSize: 0,
      rowKind: OUTPUT_ROW_KINDS.PROMPT,
      text: "/skill:commit /mcp:playwright",
    };

    const { container } = render(
      <OutputRow row={row} isExecutionActive={false} />
    );

    const links = container.querySelectorAll('[role="link"]');
    expect(links).toHaveLength(2);
    expect(links[0]).toHaveTextContent("/skill:commit");
    expect(links[0]).toHaveAttribute("title", "Open ctrlyoke skill commit");
    expect(links[1]).toHaveTextContent("/mcp:playwright");
    expect(links[1]).toHaveAttribute(
      "title",
      "Open ctrlyoke MCP server playwright in MCP Manager"
    );

    fireEvent.click(links[0]);
    expect(postMessage).toHaveBeenCalledWith({
      type: MESSAGE_TYPES.OPEN_SKILL,
      skillName: "commit",
    });
  });

  it("renders an embedded symbol kind in output without a host lookup", () => {
    const postMessage = vi.mocked(window.vscodeApi!.postMessage);
    postMessage.mockClear();
    const row: OutputRenderRow = {
      key: "row-prompt-kind-chip",
      target: TARGET,
      estimateSize: 0,
      rowKind: OUTPUT_ROW_KINDS.PROMPT,
      text: "Review #sym.class:src/app.ts:Widget:2-8",
    };

    const { container } = render(
      <OutputRow row={row} isExecutionActive={false} atomicContextReferences />
    );

    expect(container.querySelector(".codicon-symbol-class")).not.toBeNull();
    expect(postMessage).not.toHaveBeenCalled();
  });

  it("keeps prompt references as selectable links when atomic formatting is off", () => {
    const row: OutputRenderRow = {
      key: "row-prompt-links",
      target: TARGET,
      estimateSize: 0,
      rowKind: OUTPUT_ROW_KINDS.PROMPT,
      text: "Open @src/app.ts and $previous",
    };

    const { container } = render(
      <OutputRow row={row} isExecutionActive={false} />
    );

    expect(container.querySelectorAll('[role="link"]')).toHaveLength(2);
    expect(container.querySelectorAll("button")).toHaveLength(0);
  });

  it("makes echoed $context clickable in both presentation modes", () => {
    const row: OutputRenderRow = {
      key: "row-context",
      target: TARGET,
      estimateSize: 0,
      rowKind: OUTPUT_ROW_KINDS.PROMPT,
      text: "Use $previous",
    };

    const plain = render(<OutputRow row={row} isExecutionActive={false} />);
    expect(plain.getByRole("link")).toHaveTextContent("$previous");
    plain.unmount();

    const chips = render(
      <OutputRow row={row} isExecutionActive={false} atomicContextReferences />
    );
    expect(chips.container.querySelector("button")).toHaveTextContent(
      "previous"
    );
  });

  it("opens a prior-context reference from step 3 with its preceding-step boundary", () => {
    const originalState = useWorkflowStore.getState();
    useWorkflowStore.setState({
      steps: [{ prompt: "step 1" }, { prompt: "step 2" }, { prompt: "step 3" }],
      parallelGroups: [],
    });
    const postMessage = vi.mocked(window.vscodeApi!.postMessage);
    postMessage.mockClear();

    try {
      const row: OutputRenderRow = {
        key: "row-step-three-prompt",
        target: { kind: FINAL_STEP_PHASES.QUEUE, index: 2 },
        estimateSize: 0,
        rowKind: OUTPUT_ROW_KINDS.PROMPT,
        text: "Use $previous:2",
      };
      const { getByRole } = render(
        <OutputRow row={row} isExecutionActive={false} />
      );

      fireEvent.click(getByRole("link", { name: "$previous:2" }));

      expect(postMessage).toHaveBeenCalledWith({
        type: MESSAGE_TYPES.REQUEST_PRIOR_CONTEXT_PREVIEW,
        ref: "previous:2",
        stepCount: 2,
      });
    } finally {
      useWorkflowStore.setState({
        steps: originalState.steps,
        parallelGroups: originalState.parallelGroups,
      });
    }
  });

  it("marks each assistant message as an article named for its step", () => {
    const row: OutputRenderRow = {
      key: "row-final-response",
      target: { kind: FINAL_STEP_PHASES.FINAL_STEP, index: 1 },
      estimateSize: 0,
      rowKind: OUTPUT_ROW_KINDS.PLAIN_RESPONSE,
      text: "All done.",
      rawTextOutput: true,
      animated: false,
    };
    render(<OutputRow row={row} isExecutionActive={false} />);

    expect(
      screen.getByRole("article", { name: "Response, Final Step Pass 2" })
    ).toHaveTextContent("All done.");
  });

  it("numbers an article when its step has several assistant messages", () => {
    const row: OutputRenderRow = {
      key: "row-second-response",
      target: TARGET,
      estimateSize: 0,
      rowKind: OUTPUT_ROW_KINDS.PLAIN_RESPONSE,
      text: "After the tool call.",
      rawTextOutput: true,
      animated: false,
    };
    render(
      <OutputRow
        row={row}
        responseNumber={2}
        responseCount={3}
        isExecutionActive={false}
      />
    );

    expect(
      screen.getByRole("article", { name: "Response 2 of 3, Step 1" })
    ).toHaveTextContent("After the tool call.");
  });

  it("gives the pinned copy of a step header no heading", () => {
    const row: OutputRenderRow = {
      key: "header-sticky",
      target: TARGET,
      estimateSize: 44,
      rowKind: OUTPUT_ROW_KINDS.CLI_HEADER,
      output: { elapsed: 0, isStreaming: true },
      stepIndex: 0,
      isFinalStep: false,
      stepLabel: "Step 1",
      stepName: "Plan",
      attemptIndex: 0,
      runIndex: 0,
    };
    const { rerender } = render(
      <OutputRow row={row} isExecutionActive={true} />
    );
    expect(
      screen.getByRole("heading", { name: "Step 1, Plan, running" })
    ).toBeInTheDocument();

    rerender(<OutputRow row={row} isExecutionActive={true} isStickyCopy />);
    expect(screen.queryByRole("heading")).not.toBeInTheDocument();
  });

  it("passes the row boundary through Markdown reply references", () => {
    const originalState = useWorkflowStore.getState();
    useWorkflowStore.setState({
      steps: [{ prompt: "step 1" }, { prompt: "step 2" }, { prompt: "step 3" }],
      parallelGroups: [],
    });
    const postMessage = vi.mocked(window.vscodeApi!.postMessage);
    postMessage.mockClear();

    try {
      const row: OutputRenderRow = {
        key: "row-step-three-response",
        target: { kind: FINAL_STEP_PHASES.QUEUE, index: 2 },
        estimateSize: 0,
        rowKind: OUTPUT_ROW_KINDS.PLAIN_RESPONSE,
        text: "I used $previous:2",
        rawTextOutput: false,
        animated: false,
      };
      const { getByRole } = render(
        <OutputRow row={row} isExecutionActive={false} />
      );

      fireEvent.click(getByRole("link", { name: "$previous:2" }));

      expect(postMessage).toHaveBeenCalledWith({
        type: MESSAGE_TYPES.REQUEST_PRIOR_CONTEXT_PREVIEW,
        ref: "previous:2",
        stepCount: 2,
      });
    } finally {
      useWorkflowStore.setState({
        steps: originalState.steps,
        parallelGroups: originalState.parallelGroups,
      });
    }
  });

  it("uses the queued step count for prior-context references in final-step output", () => {
    const originalState = useWorkflowStore.getState();
    useWorkflowStore.setState({
      steps: [{ prompt: "step 1" }, { prompt: "step 2" }],
      parallelGroups: [],
      finalStep: { prompt: "final" },
    });
    const postMessage = vi.mocked(window.vscodeApi!.postMessage);
    postMessage.mockClear();

    try {
      const row: OutputRenderRow = {
        key: "row-final-prompt",
        target: { kind: FINAL_STEP_PHASES.FINAL_STEP, index: 0 },
        estimateSize: 0,
        rowKind: OUTPUT_ROW_KINDS.PROMPT,
        text: "Use $previous",
      };
      const { getByRole } = render(
        <OutputRow row={row} isExecutionActive={false} />
      );

      fireEvent.click(getByRole("link", { name: "$previous" }));

      expect(postMessage).toHaveBeenCalledWith({
        type: MESSAGE_TYPES.REQUEST_PRIOR_CONTEXT_PREVIEW,
        ref: "previous",
        stepCount: 2,
      });
    } finally {
      useWorkflowStore.setState({
        steps: originalState.steps,
        parallelGroups: originalState.parallelGroups,
        finalStep: originalState.finalStep,
      });
    }
  });

  it("projects find marks onto an echoed chip while preserving its full copy text", () => {
    const text = "Review @src/webview-react/app.ts";
    const row: OutputRenderRow = {
      key: "row-prompt-find",
      target: TARGET,
      estimateSize: 0,
      rowKind: OUTPUT_ROW_KINDS.PROMPT,
      text,
    };
    const start = text.indexOf("webview-react");

    const { container } = render(
      <OutputRow
        row={row}
        isExecutionActive={false}
        atomicContextReferences
        findDecorations={{
          matches: [
            { start, end: start + "webview-react".length, active: true },
          ],
        }}
      />
    );

    const chip = container.querySelector("button");
    expect(chip).toHaveTextContent("webview-react");
    expect(chip).toHaveAttribute(
      "data-atomic-reference-copy-text",
      "@src/webview-react/app.ts"
    );
    expect(chip?.querySelector("mark")).toHaveTextContent("webview-react");
    expect(chip?.querySelector("mark")).toHaveAttribute(
      "data-find-active",
      "true"
    );
  });

  it("does not linkify prompt references inside fenced code blocks", () => {
    const row: OutputRenderRow = {
      key: "row-prompt-fenced",
      target: TARGET,
      estimateSize: 0,
      rowKind: OUTPUT_ROW_KINDS.PROMPT,
      text: "Use @src/app.ts here\n```\n@src/ignored.ts\n```",
    };

    const { container } = render(
      <OutputRow row={row} isExecutionActive={false} />
    );

    const links = container.querySelectorAll('[role="link"]');
    expect(links.length).toBe(1);
    expect(links[0].textContent).toBe("@src/app.ts");
    // The fenced reference is still shown as plain text, just not a link.
    expect(container).toHaveTextContent("@src/ignored.ts");
  });

  it("renders legacy user-stop error rows as warnings", () => {
    const row: OutputRenderRow = {
      key: "row-error",
      target: TARGET,
      estimateSize: 0,
      rowKind: OUTPUT_ROW_KINDS.ERROR,
      errorMessage: "Stopped by user",
      timestamp: "12:03:21",
    };

    const { container } = render(
      <OutputRow row={row} isExecutionActive={false} />
    );

    expect(container).toHaveTextContent("[12:03:21] Warning: Stopped by user");
    expect(container).not.toHaveTextContent(
      "[12:03:21] Error: Stopped by user"
    );
  });

  describe("script output rows", () => {
    const buildScriptOutputRow = (
      overrides: Partial<
        Extract<
          OutputRenderRow,
          { rowKind: typeof OUTPUT_ROW_KINDS.SCRIPT_OUTPUT }
        >
      >
    ): OutputRenderRow => ({
      key: "row-script-output",
      target: TARGET,
      estimateSize: 0,
      rowKind: OUTPUT_ROW_KINDS.SCRIPT_OUTPUT,
      text: "line 1\nline 2",
      fullText: "line 1\nline 2",
      isFirstSegment: true,
      isLastSegment: true,
      ...overrides,
    });

    it("renders a slice without a toggle when nothing is withheld", () => {
      const { container } = render(
        <OutputRow row={buildScriptOutputRow({})} isExecutionActive={false} />
      );

      expect(container).toHaveTextContent("line 1");
      expect(screen.queryByRole("button")).toBeNull();
    });

    it("reports the toggle key rather than the row key when expanding", () => {
      const onScriptOutputExpansionChange = vi.fn();
      const row = buildScriptOutputRow({
        tailToggle: {
          key: "toggle-key",
          hiddenLineCount: 412,
          expanded: false,
        },
      });

      render(
        <OutputRow
          row={row}
          isExecutionActive={true}
          onScriptOutputExpansionChange={onScriptOutputExpansionChange}
        />
      );

      fireEvent.click(
        screen.getByText("[show full output — 412 earlier lines]")
      );

      expect(onScriptOutputExpansionChange).toHaveBeenCalledWith(
        "row-script-output",
        "toggle-key",
        true
      );
    });

    it("collapses back from the expanded toggle", () => {
      const onScriptOutputExpansionChange = vi.fn();

      render(
        <OutputRow
          row={buildScriptOutputRow({
            tailToggle: {
              key: "toggle-key",
              hiddenLineCount: 0,
              expanded: true,
            },
          })}
          isExecutionActive={true}
          onScriptOutputExpansionChange={onScriptOutputExpansionChange}
        />
      );

      fireEvent.click(screen.getByRole("button", { name: "[show less]" }));

      expect(onScriptOutputExpansionChange).toHaveBeenCalledWith(
        "row-script-output",
        "toggle-key",
        false
      );
    });

    it("charges block padding only to the outer slices", () => {
      const middle = render(
        <OutputRow
          row={buildScriptOutputRow({
            isFirstSegment: false,
            isLastSegment: false,
          })}
          isExecutionActive={false}
        />
      );
      const segment = middle.container.querySelector(".border-l-transparent");

      expect(segment?.className).not.toContain("pt-(--spacing-sm)");
      expect(segment?.className).not.toContain("pb-(--spacing-sm)");

      const only = render(
        <OutputRow row={buildScriptOutputRow({})} isExecutionActive={false} />
      );
      const onlySegment = only.container.querySelector(".border-l-transparent");

      expect(onlySegment?.className).toContain("pt-(--spacing-sm)");
      expect(onlySegment?.className).toContain("pb-(--spacing-sm)");
    });
  });
});

describe("child output label toggle", () => {
  it("shows visibility and toggles the named child, omitting sticky controls", () => {
    const toggle = vi.fn();
    const row = {
      key: "latest",
      rowKind: OUTPUT_ROW_KINDS.SUB_WORKFLOW_LATEST_LABEL,
      target: TARGET,
      label: "Latest output",
      childKey: "child-key",
      child: { segment: "lane", attempt: 2 },
      childName: "Lane workflow",
      hidden: false,
      estimateSize: 24,
    } as const;
    const view = render(
      <OutputRow
        row={row}
        isExecutionActive={false}
        onToggleChildOutput={toggle}
      />
    );
    fireEvent.click(
      screen.getByRole("button", {
        name: "Hide latest output of Lane workflow",
      })
    );
    expect(toggle).toHaveBeenCalledWith("child-key");
    expect(
      screen.getByRole("button", { name: "Open child run: Lane workflow" })
    ).toBeTruthy();
    view.rerender(
      <OutputRow
        row={{ ...row, hidden: true }}
        isExecutionActive={false}
        onToggleChildOutput={toggle}
      />
    );
    expect(screen.getByText(/Latest output · hidden/)).toBeTruthy();
    expect(
      screen.getByRole("button", {
        name: "Show latest output of Lane workflow",
      })
    ).toBeTruthy();
    view.rerender(
      <OutputRow
        row={{ ...row, hidden: true }}
        isExecutionActive={false}
        onToggleChildOutput={toggle}
        isStickyCopy
      />
    );
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("OutputRow subagent strip", () => {
  const hiddenKey = '["spawn","a"]';
  function subagentRow(
    overrides: Partial<NonNullable<StructuredEventRow["subagent"]>> = {}
  ): StructuredEventRow {
    return {
      ...buildBashRow("ls", "out", undefined),
      key: "row-sub",
      subagent: {
        depth: 1,
        label: "Alpha",
        groupKey: hiddenKey,
        ordinal: "3",
        showLabel: true,
        ...overrides,
      },
    };
  }

  it("renders the first row's label as a strip with a handle and a Hide toggle", () => {
    const onSubagentHiddenChange = vi.fn();
    const row = subagentRow();
    const { container } = render(
      <OutputRow
        row={row}
        isExecutionActive={false}
        onSubagentHiddenChange={onSubagentHiddenChange}
      />
    );
    const strip = container.querySelector("[data-subagent-strip]")!;
    expect(strip.textContent).toContain("Subagent: Alpha");
    expect(strip.textContent).toContain("#3");
    // No longer aria-hidden: assistive tech reads it.
    expect(strip.closest("[aria-hidden]")).toBeNull();

    fireEvent.click(
      screen.getByRole("button", { name: "Hide output of subagent Alpha" })
    );
    expect(onSubagentHiddenChange).toHaveBeenCalledWith(
      [hiddenKey],
      true,
      "row-sub"
    );
  });

  it("shows no strip on a later row, and no buttons in a sticky copy or without a handler", () => {
    const { container, rerender } = render(
      <OutputRow
        row={subagentRow({ showLabel: false })}
        isExecutionActive={false}
        onSubagentHiddenChange={vi.fn()}
      />
    );
    expect(container.querySelector("[data-subagent-strip]")).toBeNull();

    rerender(
      <OutputRow
        row={subagentRow()}
        isExecutionActive={false}
        onSubagentHiddenChange={vi.fn()}
        isStickyCopy
      />
    );
    expect(container.querySelector("[data-subagent-strip]")).not.toBeNull();
    expect(screen.queryByRole("button", { name: /subagent/i })).toBeNull();

    rerender(<OutputRow row={subagentRow()} isExecutionActive={false} />);
    expect(screen.queryByRole("button", { name: /subagent/i })).toBeNull();
  });

  it("reads a hidden subagent from the threaded key set", () => {
    render(
      <OutputRow
        row={subagentRow()}
        isExecutionActive={false}
        hiddenSubagentKeys={new Set([hiddenKey])}
        onSubagentHiddenChange={vi.fn()}
      />
    );
    expect(
      screen.getByRole("button", { name: "Show subagent Alpha" })
    ).toBeInTheDocument();
  });

  it("estimates the strip's height in step with the rendered strip", () => {
    const stripHeight = (fontSize: number) =>
      estimateOutputRowHeight(subagentRow(), fontSize) -
      estimateOutputRowHeight(subagentRow({ showLabel: false }), fontSize);
    // One text-xs line (4/3 of base - 1) plus the button's 2px of borders.
    expect(stripHeight(13)).toBeCloseTo(18);
    expect(stripHeight(22)).toBeCloseTo(30);
    const { container } = render(
      <OutputRow row={subagentRow()} isExecutionActive={false} />
    );
    expect(container.querySelector("[data-subagent-strip]")).toHaveClass(
      "h-[calc(4em/3+2px)]"
    );
  });

  it("threads the spawn card's toggles with the row key", () => {
    const onSubagentHiddenChange = vi.fn();
    const row: StructuredEventRow = {
      key: "row-card",
      target: TARGET,
      estimateSize: 0,
      rowKind: OUTPUT_ROW_KINDS.STRUCTURED_EVENT,
      event: {
        type: CLI_EVENT_TYPES.TOOL_CALL,
        data: {
          id: "spawn",
          name: "task",
          parameters: {},
          subagentSpawn: {
            description: "Workers",
            state: SUBAGENT_SPAWN_STATES.RUNNING,
          },
        },
      },
      spawnGroups: [{ groupKey: hiddenKey, label: "Workers" }],
      eventIndex: 0,
      rawTextOutput: false,
      hideDiff: false,
    };
    render(
      <OutputRow
        row={row}
        isExecutionActive={false}
        onSubagentHiddenChange={onSubagentHiddenChange}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "Hide output" }));
    expect(onSubagentHiddenChange).toHaveBeenCalledWith(
      [hiddenKey],
      true,
      "row-card"
    );
  });
});
