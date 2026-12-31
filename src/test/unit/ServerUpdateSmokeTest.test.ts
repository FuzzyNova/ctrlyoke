import * as assert from "node:assert/strict";
import * as path from "node:path";
import { suite, test } from "mocha";
import { smokeTestServerUpdate } from "../../utils/ServerUpdateSmokeTest";

suite("ServerUpdateSmokeTest", () => {
  const pkg = "/virtual/pkg";
  const node = "/virtual/node";
  test("passes when the installed CLI reports the expected version", async () => {
    let args: string[] = [];
    const result = await smokeTestServerUpdate(pkg, node, "1.2.3", {
      run: async (_cmd, actual) => {
        args = actual;
        return { exitCode: 0, stdout: "1.2.3\n", stderr: "" };
      },
    });
    assert.deepEqual(args, [path.join(pkg, "out", "cli.js"), "--version"]);
    assert.deepEqual(result, { ok: true, output: "1.2.3" });
  });
  test("returns mismatch, crash, and timeout failures with output", async () => {
    for (const [result, reason] of [
      [{ exitCode: 0, stdout: "1.2.2", stderr: "" }, "version-mismatch"],
      [{ exitCode: 9, stdout: "partial", stderr: "oops" }, "crashed"],
      [
        { exitCode: 1, stdout: "slow", stderr: "", timedOut: true },
        "timed-out",
      ],
    ] as const) {
      const smoke = await smokeTestServerUpdate(pkg, node, "1.2.3", {
        run: async () => result,
      });
      assert.equal(smoke.ok, false);
      if (!smoke.ok) {
        assert.equal(smoke.reason, reason);
        assert.ok(smoke.output);
      }
    }
  });
});
