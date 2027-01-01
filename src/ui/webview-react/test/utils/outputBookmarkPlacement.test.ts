import { describe, expect, it } from "vitest";
import { OUTPUT_STICKY_TOP_CSS_VAR } from "@components/output/outputStyles";
import {
  FINAL_STEP_PHASES,
  OUTPUT_ROW_KINDS,
} from "@root/types/DashboardConstants";
import { getOutputPinnedTopPx } from "@utils/outputBookmarkPlacement";
import { alignRowElementToViewport } from "@utils/outputDom";
import type { OutputRenderRow } from "@utils/outputRows";

const target = { kind: FINAL_STEP_PHASES.QUEUE, index: 0 } as const;
const row = (key: string, rowKind: string) =>
  ({ key, rowKind, target }) as OutputRenderRow;

describe("getOutputPinnedTopPx", () => {
  const rows = [
    row("header", OUTPUT_ROW_KINDS.CLI_HEADER),
    row("prompt", OUTPUT_ROW_KINDS.PROMPT),
    row("event", OUTPUT_ROW_KINDS.STRUCTURED_EVENT),
  ];
  const scrollElement = document.createElement("div");
  scrollElement.style.setProperty(OUTPUT_STICKY_TOP_CSS_VAR, "40px");
  const measure = (rowIndex: number, isStepHeaderPinned: boolean) =>
    getOutputPinnedTopPx({
      scrollElement,
      rows,
      rowIndex,
      rowSizesByKey: new Map([
        ["header", 30],
        ["prompt", 200],
      ]),
      isStepHeaderPinned,
      outputFontSize: 14,
    });

  it("clears the pinned banner and the step header that will stick", () => {
    // Banner, header, and the clipped prompt preview.
    expect(measure(2, true)).toBe(40 + 30 + 42);
    expect(measure(2, false)).toBe(40);
  });

  it("allows for no step header above the step's own header", () => {
    expect(measure(0, true)).toBe(40);
  });
});

describe("alignRowElementToViewport with a top inset", () => {
  it("lands the row below what is pinned", () => {
    const scrollElement = document.createElement("div");
    const rowElement = document.createElement("div");
    Object.defineProperty(scrollElement, "scrollHeight", { value: 1000 });
    Object.defineProperty(scrollElement, "clientHeight", { value: 100 });
    scrollElement.scrollTop = 500;
    rowElement.getBoundingClientRect = () => ({ top: 0 }) as DOMRect;
    scrollElement.getBoundingClientRect = () => ({ top: 0 }) as DOMRect;

    expect(
      alignRowElementToViewport(scrollElement, rowElement, "start", 70)
    ).toBe(false);
    expect(scrollElement.scrollTop).toBe(430);
  });
});
