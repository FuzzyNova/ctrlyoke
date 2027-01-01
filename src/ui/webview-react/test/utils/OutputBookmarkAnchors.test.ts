import { describe, expect, it, vi } from "vitest";
import type { CliEvent } from "@root/types/CliOutputTypes";
import {
  CLI_EVENT_TYPES,
  OUTPUT_BOOKMARK_LIMITS,
} from "@root/types/DashboardConstants";
import {
  createBookmarkAnchor,
  getBookmarkSnippet,
  getDefaultBookmarkName,
  resolveBookmarkAnchors,
  type OutputBookmarkCandidate,
} from "@root/utils/OutputBookmarkAnchors";

const text = (value: string): CliEvent => ({
  type: CLI_EVENT_TYPES.TEXT,
  data: { text: value },
});

const candidate = (
  eventIndex: number,
  value: string,
  sequence = 1
): OutputBookmarkCandidate => ({ sequence, eventIndex, event: text(value) });

const resolve = (
  anchored: OutputBookmarkCandidate,
  items: OutputBookmarkCandidate[]
) =>
  resolveBookmarkAnchors(
    [createBookmarkAnchor(anchored)],
    items,
    (item) => item
  )[0];

describe("bookmark snippets and names", () => {
  it("names an event from its first non-empty line", () => {
    expect(getDefaultBookmarkName(text("\n  \n  Run   these\nas sudo"))).toBe(
      "Run these"
    );
    expect(
      getDefaultBookmarkName({
        type: CLI_EVENT_TYPES.FILE_READ,
        data: { path: "src/foo.ts" },
      })
    ).toBe("src/foo.ts");
    expect(
      getDefaultBookmarkName({
        type: CLI_EVENT_TYPES.THINKING,
        data: { text: "" },
      })
    ).toBe("Thinking");
  });

  it("leaves markdown's marks out of a response's name, but not a command's", () => {
    expect(
      getDefaultBookmarkName(
        text("---\n## Run **these** `now` for [snake_case](https://a.b)")
      )
    ).toBe("Run these now for snake_case");
    expect(getDefaultBookmarkName(text("```bash\nsudo ls\n```"))).toBe(
      "sudo ls"
    );
    const command = "echo **bold** > `pwd`/*.txt";
    expect(
      getDefaultBookmarkName({
        type: CLI_EVENT_TYPES.BASH_COMMAND,
        data: { command },
      })
    ).toBe(command);
  });

  it("omits the snippet of an event with no text", () => {
    expect(createBookmarkAnchor(candidate(0, "  \n "))).not.toHaveProperty(
      "snippet"
    );
  });

  it("never splits a surrogate pair", () => {
    const limit = OUTPUT_BOOKMARK_LIMITS.SNIPPET_MAX_CHARS;
    expect(getBookmarkSnippet(text(`${"a".repeat(limit - 1)}😀`))).toBe(
      "a".repeat(limit - 1)
    );
  });
});

describe("resolveBookmarkAnchors", () => {
  it("matches a snippet by prefix in either direction", () => {
    const short = candidate(0, "Run these");
    const grown = candidate(0, "Run these as sudo");
    expect(resolve(short, [grown])).toBe(grown);
    expect(resolve(grown, [short])).toBe(short);
  });

  it("finds a moved event by snippet within its sequence only", () => {
    const moved = candidate(2, "target");
    expect(resolve(candidate(0, "target"), [candidate(0, "x"), moved])).toBe(
      moved
    );
    expect(
      resolve(candidate(0, "target"), [candidate(0, "target", 2)])
    ).toBeUndefined();
  });

  it("does not guess between two matches", () => {
    expect(
      resolve(candidate(0, "same"), [
        candidate(1, "same"),
        candidate(2, "same"),
      ])
    ).toBeUndefined();
  });

  it("decides an event with no text by its index and type", () => {
    const empty = candidate(1, "");
    expect(resolve(empty, [candidate(0, ""), empty])).toBe(empty);
    expect(resolve(empty, [candidate(0, "")])).toBeUndefined();
  });

  it("walks the items once for any number of anchors", () => {
    const items = [candidate(0, "a", 1), candidate(0, "b", 2)];
    const describeItem = vi.fn((item: OutputBookmarkCandidate) => item);
    expect(
      resolveBookmarkAnchors(
        items.map(createBookmarkAnchor),
        items,
        describeItem
      )
    ).toEqual(items);
    expect(describeItem).toHaveBeenCalledTimes(items.length);
  });
});
