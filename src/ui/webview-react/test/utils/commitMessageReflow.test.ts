import { describe, expect, it } from "vitest";
import { reflowCommitBody } from "@utils/commitMessageReflow";

describe("reflowCommitBody", () => {
  it("joins the hard-wrapped lines of a paragraph and keeps blank lines", () => {
    expect(
      reflowCommitBody(
        'The settings drawer edits workspace settings too, so "Global Settings"\nwas misleading.\n\nShortcuts are unchanged.'
      )
    ).toBe(
      'The settings drawer edits workspace settings too, so "Global Settings" was misleading.\n\nShortcuts are unchanged.'
    );
  });

  it("keeps list items on their own lines and joins their continuations", () => {
    expect(
      reflowCommitBody(
        "Changes:\n- first item that wraps\nonto a second line\n* second\n1. third\n2) fourth"
      )
    ).toBe(
      "Changes:\n- first item that wraps onto a second line\n* second\n1. third\n2) fourth"
    );
  });

  it("leaves indented lines and trailers alone", () => {
    expect(
      reflowCommitBody(
        "Run it with:\n\n    npm test\n    npm run lint\nafter\n\nRefs: #12\nSee-also: #13"
      )
    ).toBe(
      "Run it with:\n\n    npm test\n    npm run lint\nafter\n\nRefs: #12\nSee-also: #13"
    );
  });

  it("normalizes Windows line endings", () => {
    expect(reflowCommitBody("one\r\ntwo")).toBe("one two");
  });
});
