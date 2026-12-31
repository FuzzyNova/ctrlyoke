import * as assert from "node:assert/strict";
import { suite, test } from "mocha";
import { canExecServerUpdate } from "../../utils/ServerUpdateExecveCheck";

suite("ServerUpdateExecveCheck", () => {
  test("requires an executable Node binary and an existing entry", () => {
    assert.equal(
      canExecServerUpdate({
        execPath: "/node",
        entryPath: "/cli",
        accessSync: () => {},
        existsSync: () => true,
      }),
      true
    );
    assert.equal(
      canExecServerUpdate({
        execPath: "/node",
        entryPath: "/cli",
        accessSync: () => {
          throw new Error("missing");
        },
        existsSync: () => true,
      }),
      false
    );
    assert.equal(
      canExecServerUpdate({
        execPath: "/node",
        entryPath: "/cli",
        accessSync: () => {},
        existsSync: () => false,
      }),
      false
    );
  });
});
