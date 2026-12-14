import { render } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SETTINGS_SEARCH_HIGHLIGHTS,
  useSettingsSearchHighlights,
} from "@hooks/useSettingsSearchHighlights";
import { settingsSearchSection } from "@components/settings/settingsSearchAnchors";

/** jsdom has no CSS Custom Highlight API; record what would be painted. */
class FakeHighlight {
  readonly ranges: Range[];
  constructor(...ranges: Range[]) {
    this.ranges = ranges;
  }
}

const registry = new Map<string, FakeHighlight>();

function painted(name: string): string[] {
  return (registry.get(name)?.ranges ?? []).map((range) => range.toString());
}

function Harness(props: {
  tokens: string[];
  matchIds: string[];
  activeMatchId?: string;
  enabled?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useSettingsSearchHighlights(ref, {
    enabled: props.enabled ?? true,
    tokens: props.tokens,
    matchIds: new Set(props.matchIds),
    activeMatchId: props.activeMatchId ?? null,
  });
  return (
    <div ref={ref}>
      <section {...settingsSearchSection("terminal.mobile")}>
        <h3>Mobile Control Bar</h3>
        <p>Press a key combination to capture it.</p>
        <div data-settings-search-id="terminal.fontSize">
          <span>Font size of the key</span>
        </div>
        <span className="sr-only">key hidden</span>
      </section>
      <div data-settings-search-id="terminal.cursorBlink">
        <span>Cursor blink</span>
      </div>
    </div>
  );
}

describe("useSettingsSearchHighlights", () => {
  beforeEach(() => {
    registry.clear();
    vi.stubGlobal("Highlight", FakeHighlight);
    vi.stubGlobal("CSS", { highlights: registry });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("highlights the tokens in the text each matching anchor owns", () => {
    render(
      <Harness
        tokens={["key", "combination"]}
        matchIds={["section:terminal.mobile"]}
      />
    );
    // The nested row's "key" belongs to the row, which did not match, and
    // screen-reader-only text is never painted.
    expect(painted(SETTINGS_SEARCH_HIGHLIGHTS.MATCH)).toEqual([
      "key",
      "combination",
    ]);
    expect(painted(SETTINGS_SEARCH_HIGHLIGHTS.ACTIVE)).toEqual([]);
  });

  it("paints the active match separately, case-insensitively", () => {
    render(
      <Harness
        tokens={["c"]}
        matchIds={["terminal.cursorBlink", "section:terminal.mobile"]}
        activeMatchId="terminal.cursorBlink"
      />
    );
    expect(painted(SETTINGS_SEARCH_HIGHLIGHTS.ACTIVE)).toEqual(["C"]);
    expect(painted(SETTINGS_SEARCH_HIGHLIGHTS.MATCH)).toEqual(["C", "c", "c"]);
  });

  it("clears its highlights when search closes", () => {
    const { rerender } = render(
      <Harness tokens={["key"]} matchIds={["section:terminal.mobile"]} />
    );
    expect(registry.size).toBe(2);
    rerender(
      <Harness
        tokens={["key"]}
        matchIds={["section:terminal.mobile"]}
        enabled={false}
      />
    );
    expect(registry.size).toBe(0);
  });

  it("does nothing where the browser lacks the highlight API", () => {
    vi.stubGlobal("CSS", {});
    expect(() =>
      render(
        <Harness tokens={["key"]} matchIds={["section:terminal.mobile"]} />
      )
    ).not.toThrow();
  });
});
