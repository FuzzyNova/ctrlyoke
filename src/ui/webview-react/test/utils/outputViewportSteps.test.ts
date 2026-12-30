import { describe, expect, it } from "vitest";
import {
  EXECUTION_STATES,
  OUTPUT_ROW_KINDS,
} from "@root/types/DashboardConstants";
import { FINAL_STEP_PHASES } from "@/types/messages";
import { getTargetKey } from "@utils/outputProjection";
import type {
  CliHeaderRow,
  OutputRenderRow,
  ParallelGroupHeaderRow,
  PlainResponseRow,
  PromptRow,
  ScriptCommandRow,
  StepAnchorRow,
  SubWorkflowChildRow,
  SubWorkflowHeaderRow,
} from "@utils/outputRows";
import type { ChildRunRowData } from "@root/types/WebviewMessageTypes";
import {
  buildOutputStepSections,
  MIN_IN_VIEW_STEP_PX,
  resolveOutputViewportSteps,
} from "@utils/outputViewportSteps";

describe("filtered sticky previews", () => {
  it("skips a stub before a visible prompt, and respects its group boundary", () => {
    const stub = {
      key: "stub",
      rowKind: OUTPUT_ROW_KINDS.FILTERED_RUN,
      target: target(0),
      estimateSize: 28,
      reason: "filter",
      hiddenCount: 1,
      kindCounts: {},
      expanded: false,
      depth: 0,
    } as OutputRenderRow;
    expect(
      buildOutputStepSections([
        header("h", 0),
        stub,
        prompt("p", 0),
      ]).previewRowByHeaderRow.get(0)
    ).toBe(2);
    expect(
      buildOutputStepSections([
        header("h", 0),
        stub,
        stub,
        stub,
        prompt("p", 0),
      ]).previewRowByHeaderRow.get(0)
    ).toBe(4);
    expect(
      buildOutputStepSections([
        header("h", 0),
        { ...stub, groupEnd: true },
        prompt("p", 0),
      ]).previewRowByHeaderRow.has(0)
    ).toBe(false);
  });
});

const ROW_HEIGHT = 100;
const STICKY_HEIGHT = 60;

function target(index: number) {
  return { kind: FINAL_STEP_PHASES.QUEUE, index } as const;
}

function anchor(key: string, step: number): StepAnchorRow {
  return {
    key,
    rowKind: OUTPUT_ROW_KINDS.STEP_ANCHOR,
    target: target(step),
    estimateSize: 1,
  };
}

function header(key: string, step: number): CliHeaderRow {
  return {
    key,
    rowKind: OUTPUT_ROW_KINDS.CLI_HEADER,
    target: target(step),
    estimateSize: 40,
    groupStart: true,
    output: { elapsed: 0, isStreaming: false },
    stepIndex: step,
    isFinalStep: false,
    stepLabel: `Step ${step + 1}`,
    attemptIndex: 0,
    runIndex: 0,
  };
}

function prompt(key: string, step: number): PromptRow {
  return {
    key,
    rowKind: OUTPUT_ROW_KINDS.PROMPT,
    target: target(step),
    estimateSize: 40,
    text: "Do the thing",
  };
}

function scriptCommand(key: string, step: number): ScriptCommandRow {
  return {
    key,
    rowKind: OUTPUT_ROW_KINDS.SCRIPT_COMMAND,
    target: target(step),
    estimateSize: 40,
    command: "npm test",
    workingDirectory: "packages/app",
  };
}

function response(key: string, step: number): PlainResponseRow {
  return {
    key,
    rowKind: OUTPUT_ROW_KINDS.PLAIN_RESPONSE,
    target: target(step),
    estimateSize: 40,
    text: "Done.",
    rawTextOutput: false,
    animated: false,
  };
}

function groupHeader(
  key: string,
  startIndex: number,
  endIndex: number
): ParallelGroupHeaderRow {
  return {
    key,
    rowKind: OUTPUT_ROW_KINDS.PARALLEL_GROUP_HEADER,
    target: target(startIndex),
    estimateSize: 60,
    groupId: "group-a",
    startIndex,
    endIndex,
    members: [],
    running: 0,
    complete: 2,
    failed: 0,
    isAllVisible: true,
  };
}

/**
 *  0 anchor q0      7 anchor q1           11 group header (q2-q3)
 *  1 header q0      8 header q1           12 header q2
 *  2 prompt q0      9 script command q1   13 header q3
 *  3 response q0   10 response q1         14 response q2
 *  4 header q0 (retry)                    15 response q3
 *  5 prompt q0                            16 header q4
 *  6 response q0
 */
const ROWS: OutputRenderRow[] = [
  anchor("a0", 0),
  header("h0", 0),
  prompt("p0", 0),
  response("r0", 0),
  header("h0-retry", 0),
  prompt("p0-retry", 0),
  response("r0-retry", 0),
  anchor("a1", 1),
  header("h1", 1),
  scriptCommand("c1", 1),
  response("r1", 1),
  groupHeader("g", 2, 3),
  header("h2", 2),
  header("h3", 3),
  response("r2", 2),
  response("r3", 3),
  header("h4", 4),
];
const ROW_STARTS = ROWS.map((_, index) => index * ROW_HEIGHT);
const TOTAL_SIZE = ROWS.length * ROW_HEIGHT;
const MODEL = buildOutputStepSections(ROWS);

function resolveAt(viewportTop: number, viewportHeight = 300) {
  return resolveOutputViewportSteps({
    rows: ROWS,
    model: MODEL,
    rowStarts: ROW_STARTS,
    totalSize: TOTAL_SIZE,
    viewportTop,
    viewportBottom: viewportTop + viewportHeight,
    stickyHeightPx: STICKY_HEIGHT,
  });
}

describe("buildOutputStepSections", () => {
  it("splits rows into one section per step and one per parallel group", () => {
    expect(MODEL.sections).toEqual([
      { startRow: 0, endRow: 7, headerRows: [1, 4] },
      { startRow: 7, endRow: 11, headerRows: [8] },
      // Members' own headers stay in the stream; only the group header sticks.
      { startRow: 11, endRow: 16, headerRows: [11] },
      { startRow: 16, endRow: 17, headerRows: [16] },
    ]);
  });

  it("pairs each CLI header with the prompt or command row that opens its block", () => {
    expect(Object.fromEntries(MODEL.previewRowByHeaderRow)).toEqual({
      1: 2,
      4: 5,
      8: 9,
    });
  });
});

describe("buildOutputStepSections for a workflow step", () => {
  const child: ChildRunRowData = {
    attemptsTruncated: false,
    child: { segment: "lane", attempt: 1 },
    stepId: "lane",
    name: "Lane",
    executionState: EXECUTION_STATES.RUNNING,
    stepsRun: 1,
    stepCount: 2,
    descendantCount: 0,
  };
  const workflowHeader = (
    key: string,
    attempt: number
  ): SubWorkflowHeaderRow => ({
    key,
    rowKind: OUTPUT_ROW_KINDS.SUB_WORKFLOW_HEADER,
    target: target(0),
    estimateSize: 30,
    child: { ...child, child: { segment: "lane", attempt } },
    stepLabel: "Step 1",
    stepName: "Lane",
    showAttempt: true,
  });
  const summary = (key: string, attempt: number): SubWorkflowChildRow => ({
    key,
    rowKind: OUTPUT_ROW_KINDS.SUB_WORKFLOW_CHILD,
    target: target(0),
    estimateSize: 40,
    child: { ...child, child: { segment: "lane", attempt } },
  });

  it("makes each attempt's header a sticky header previewing its summary", () => {
    const model = buildOutputStepSections([
      anchor("a", 0),
      workflowHeader("h1", 1),
      summary("s1", 1),
      workflowHeader("h2", 2),
      summary("s2", 2),
    ]);
    expect(model.sections).toEqual([
      { startRow: 0, endRow: 5, headerRows: [1, 3] },
    ]);
    expect(Object.fromEntries(model.previewRowByHeaderRow)).toEqual({
      1: 2,
      3: 4,
    });
  });
});

describe("resolveOutputViewportSteps", () => {
  it("sticks nothing while the step's header is still in view", () => {
    expect(resolveAt(0)).toEqual({
      inViewTargetKeys: [getTargetKey(target(0))],
      readingTargetKey: getTargetKey(target(0)),
      sticky: null,
    });
    // Exactly at the top edge counts as in view: the real header is there.
    expect(resolveAt(100).sticky).toBeNull();
  });

  it("sticks the header once it scrolls above the top of a single-step viewport", () => {
    expect(resolveAt(101).sticky).toEqual({
      headerRow: 1,
      previewRow: 2,
      offsetPx: 0,
    });
  });

  it("pushes the stuck header out as the step's next header reaches it", () => {
    // Retry header at 400; the sticky (60px) at 360 overlaps it by 20px.
    // Keep the viewport short enough that the retry header is not meaningfully
    // in view, so this exercises push-out rather than duplicate suppression.
    expect(resolveAt(360, 40).sticky).toEqual({
      headerRow: 1,
      previewRow: 2,
      offsetPx: -20,
    });
    // Past it, the retry header is the one stuck.
    expect(resolveAt(401, 200).sticky).toEqual({
      headerRow: 4,
      previewRow: 5,
      offsetPx: 0,
    });
  });

  it("steps aside while the step's next attempt header is on screen below it", () => {
    // Retry header at 400 is fully in view (viewport 101-501): its real header
    // is visible, so a sticky copy of the first attempt would show it twice.
    expect(resolveAt(101, 400).sticky).toBeNull();
    // Only a sliver of it at the bottom edge does not count.
    expect(resolveAt(101, 300).sticky).not.toBeNull();
  });

  it("keeps the earlier attempt's sticky header hidden through the next header", () => {
    let hiddenForRetryHeader = false;
    for (let viewportTop = 101; viewportTop <= 400; viewportTop++) {
      const sticky = resolveAt(viewportTop).sticky;
      if (sticky === null) {
        hiddenForRetryHeader = true;
      }
      if (hiddenForRetryHeader) {
        expect(sticky, `viewportTop=${viewportTop}`).toBeNull();
      }
    }
    expect(hiddenForRetryHeader).toBe(true);
  });

  it("slides the header in from the top as the next step leaves the bottom", () => {
    // The group after step 2 starts at 1100. Its first row has just left the
    // bottom edge, so step 2's header is mounted but still fully above the
    // top...
    expect(resolveAt(900, 200).sticky).toEqual({
      headerRow: 8,
      previewRow: 9,
      offsetPx: -60,
    });
    // ...comes down as the boundary moves further below...
    expect(resolveAt(870, 200).sticky?.offsetPx).toBe(-30);
    // ...and is fully in place one header height later.
    expect(resolveAt(840, 200).sticky?.offsetPx).toBe(0);
    expect(resolveAt(810, 200).sticky?.offsetPx).toBe(0);
  });

  it("never slides the last step's header, which has no step below it", () => {
    expect(resolveAt(1601, 99).sticky).toEqual({
      headerRow: 16,
      offsetPx: 0,
    });
  });

  it("sticks nothing once a second step is in view", () => {
    const result = resolveAt(450);
    expect(result.sticky).toBeNull();
    expect(result.inViewTargetKeys).toEqual([
      getTargetKey(target(0)),
      getTargetKey(target(1)),
    ]);
  });

  it("ignores a sliver of the step above after navigating to a step", () => {
    // Step 2's anchor starts at 700; the landing is a pixel short, leaving
    // step 1's last row 1px on screen.
    expect(resolveAt(699).inViewTargetKeys).toEqual([getTargetKey(target(1))]);
    expect(resolveAt(700 - MIN_IN_VIEW_STEP_PX).inViewTargetKeys).toEqual([
      getTargetKey(target(0)),
      getTargetKey(target(1)),
    ]);
  });

  it("ignores a sliver of the next step at the bottom edge", () => {
    expect(resolveAt(401).inViewTargetKeys).toEqual([getTargetKey(target(0))]);
  });

  it("counts a short step that is entirely on screen", () => {
    const rows = [response("r0", 0), response("r1", 1), response("r2", 2)];
    const result = resolveOutputViewportSteps({
      rows,
      model: buildOutputStepSections(rows),
      rowStarts: [0, 100, 110],
      totalSize: 300,
      viewportTop: 50,
      viewportBottom: 200,
      stickyHeightPx: 0,
    });
    expect(result.inViewTargetKeys).toEqual([
      getTargetKey(target(0)),
      getTargetKey(target(1)),
      getTargetKey(target(2)),
    ]);
  });

  it("still reports the step filling a viewport shorter than the threshold", () => {
    expect(resolveAt(150, 10).inViewTargetKeys).toEqual([
      getTargetKey(target(0)),
    ]);
  });

  it("sticks a parallel group's header, never a member's, and reports every member in view", () => {
    const result = resolveAt(1301, 200);
    expect(result.sticky).toEqual({ headerRow: 11, offsetPx: 0 });
    expect(result.inViewTargetKeys).toEqual([
      getTargetKey(target(3)),
      getTargetKey(target(2)),
    ]);
  });

  it("names the topmost step in view as the step being read", () => {
    expect(resolveAt(450).readingTargetKey).toBe(getTargetKey(target(0)));
    expect(resolveAt(699).readingTargetKey).toBe(getTargetKey(target(1)));
    // A parallel group: the first of its members in row order.
    expect(resolveAt(1301, 200).readingTargetKey).toBe(getTargetKey(target(3)));
  });

  it("reports nothing without rows or a usable viewport", () => {
    const nothing = {
      inViewTargetKeys: [],
      readingTargetKey: null,
      sticky: null,
    };
    expect(
      resolveOutputViewportSteps({
        rows: [],
        model: buildOutputStepSections([]),
        rowStarts: [],
        totalSize: 0,
        viewportTop: 0,
        viewportBottom: 500,
        stickyHeightPx: 0,
      })
    ).toEqual(nothing);
    expect(resolveAt(200, 0)).toEqual(nothing);
  });
});
