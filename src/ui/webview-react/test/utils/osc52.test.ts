import { describe, expect, it } from "vitest";
import { decodeOsc52Data } from "@utils/osc52";

describe("decodeOsc52Data", () => {
  it("decodes a UTF-8 base64 payload for any target list", () => {
    const encoded = btoa(
      String.fromCharCode(...new TextEncoder().encode("copy ✓"))
    );
    expect(decodeOsc52Data(`c;${encoded}`)).toBe("copy ✓");
    expect(decodeOsc52Data(`;${encoded}`)).toBe("copy ✓");
  });

  it("returns null for queries, clears and malformed data", () => {
    expect(decodeOsc52Data("c;?")).toBeNull();
    expect(decodeOsc52Data("c;")).toBeNull();
    expect(decodeOsc52Data("no-separator")).toBeNull();
    expect(decodeOsc52Data("c;not base64!")).toBeNull();
    // Valid base64 that is not valid UTF-8.
    expect(decodeOsc52Data(`c;${btoa("\xff\xfe")}`)).toBeNull();
  });
});
