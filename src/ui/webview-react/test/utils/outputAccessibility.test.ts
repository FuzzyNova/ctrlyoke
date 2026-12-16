import { describe, expect, it } from "vitest";
import {
  CLI_EVENT_TYPES,
  FINAL_STEP_PHASES,
  OUTPUT_ROW_KINDS,
} from "@root/types/DashboardConstants";
import {
  computeResponsePositions,
  describeResponseArticle,
} from "@utils/outputAccessibility";
import type { OutputRenderRow } from "@utils/outputRows";

const target = { kind: FINAL_STEP_PHASES.QUEUE, index: 0 };

function header(key: string): OutputRenderRow {
  return {
    key,
    target,
    estimateSize: 44,
    rowKind: OUTPUT_ROW_KINDS.CLI_HEADER,
    output: { elapsed: 0, isStreaming: false },
    stepIndex: 0,
    isFinalStep: false,
    stepLabel: "Step 1",
    attemptIndex: 0,
    runIndex: 0,
  };
}

function message(key: string): OutputRenderRow {
  return {
    key,
    target,
    estimateSize: 20,
    rowKind: OUTPUT_ROW_KINDS.PLAIN_RESPONSE,
    text: key,
    rawTextOutput: true,
    animated: false,
  };
}

describe("computeResponsePositions", () => {
  it("numbers messages within each step heading and skips single ones", () => {
    const positions = computeResponsePositions([
      header("h1"),
      message("a"),
      message("b"),
      header("h2"),
      message("c"),
      header("h3"),
      message("d"),
      message("e"),
      message("f"),
    ]);
    expect(Object.fromEntries(positions)).toEqual({
      a: { position: 1, count: 2 },
      b: { position: 2, count: 2 },
      d: { position: 1, count: 3 },
      e: { position: 2, count: 3 },
      f: { position: 3, count: 3 },
    });
  });

  it("does not count non-text events", () => {
    const toolCall: OutputRenderRow = {
      ...message("tool"),
      rowKind: OUTPUT_ROW_KINDS.STRUCTURED_EVENT,
      event: { type: CLI_EVENT_TYPES.BASH_COMMAND, data: { command: "ls" } },
    } as unknown as OutputRenderRow;
    expect(
      computeResponsePositions([header("h"), message("a"), toolCall]).size
    ).toBe(0);
  });
});

describe("describeResponseArticle", () => {
  it("omits the number for a lone message", () => {
    expect(describeResponseArticle(target)).toBe("Response, Step 1");
  });

  it("includes the position when the step has several", () => {
    expect(describeResponseArticle(target, { position: 1, count: 2 })).toBe(
      "Response 1 of 2, Step 1"
    );
  });
});
