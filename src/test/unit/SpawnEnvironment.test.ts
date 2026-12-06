import * as assert from "assert";
import { suite, test } from "mocha";
import { withWorkingDirectoryEnv } from "../../utils/SpawnEnvironment";

suite("SpawnEnvironment", () => {
  test("strips undefined values and points PWD at the working directory", () => {
    assert.deepStrictEqual(
      withWorkingDirectoryEnv(
        { KEEP: "value", OMIT: undefined, PWD: "/outer" },
        "/workspace"
      ),
      { KEEP: "value", PWD: "/workspace" }
    );
  });
});
