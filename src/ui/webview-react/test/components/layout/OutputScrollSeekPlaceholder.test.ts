import { describe, expect, it } from "vitest";
import {
  CLI_EVENT_TYPES,
  FINAL_STEP_PHASES,
  OUTPUT_ROW_KINDS,
} from "@root/types/DashboardConstants";
import type { CliEventType } from "@root/types/DashboardConstants";
import type { StructuredEventRow } from "@utils/outputRows";
import { shouldRenderScrollSeekPlaceholder } from "@components/layout/output-section/OutputScrollSeekPlaceholder";

function row(type: CliEventType, text = ""): StructuredEventRow {
  return {
    key: "row",
    target: { kind: FINAL_STEP_PHASES.QUEUE, index: 0 },
    estimateSize: 0,
    rowKind: OUTPUT_ROW_KINDS.STRUCTURED_EVENT,
    event: { type, data: { text } },
    eventIndex: 0,
    rawTextOutput: false,
    hideDiff: false,
  };
}

describe("shouldRenderScrollSeekPlaceholder", () => {
  it("always placeholders each paged event type", () => {
    for (const type of [
      CLI_EVENT_TYPES.TOOL_CALL,
      CLI_EVENT_TYPES.TOOL_RESULT,
      CLI_EVENT_TYPES.BASH_COMMAND,
      CLI_EVENT_TYPES.FILE_EDIT,
      CLI_EVENT_TYPES.FILE_WRITE,
      CLI_EVENT_TYPES.FILE_READ,
      CLI_EVENT_TYPES.FILE_DELETE,
      CLI_EVENT_TYPES.MCP_TOOL_CALL,
    ]) {
      expect(shouldRenderScrollSeekPlaceholder(row(type)), type).toBe(true);
    }
  });
  it("retains the long-text threshold for text, thinking and terminal output", () => {
    for (const type of [
      CLI_EVENT_TYPES.TEXT,
      CLI_EVENT_TYPES.THINKING,
      CLI_EVENT_TYPES.TERMINAL_OUTPUT,
    ]) {
      expect(
        shouldRenderScrollSeekPlaceholder(row(type, "x".repeat(1199)))
      ).toBe(false);
      expect(
        shouldRenderScrollSeekPlaceholder(row(type, "x".repeat(1200)))
      ).toBe(true);
    }
  });
});
