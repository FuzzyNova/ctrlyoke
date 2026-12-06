import * as assert from "assert";
import { suite, test } from "mocha";
import { matchesKnownBrokenShellProbe } from "../harness/shellProbeSelection";

suite("shell probe known-broken selection", () => {
  test("matches only the documented platform", () => {
    const knownBroken = {
      platform: "win32" as NodeJS.Platform,
      reference: "bug.md",
    };
    assert.strictEqual(
      matchesKnownBrokenShellProbe(knownBroken, "win32"),
      true
    );
    assert.strictEqual(
      matchesKnownBrokenShellProbe(knownBroken, "darwin"),
      false
    );
    assert.strictEqual(matchesKnownBrokenShellProbe(undefined, "win32"), false);
  });
});
