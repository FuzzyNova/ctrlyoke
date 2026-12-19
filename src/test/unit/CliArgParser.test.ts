import * as assert from "assert";
import { suite, test } from "mocha";
import {
  formatArgString,
  insertBeforeAdditionalArgs,
  parseArgString,
} from "../../utils/CliArgParser";

suite("CliArgParser", () => {
  suite("parseArgString", () => {
    test("parses simple space-separated args", () => {
      assert.deepStrictEqual(parseArgString("--effort high --max-turns 10"), [
        "--effort",
        "high",
        "--max-turns",
        "10",
      ]);
    });

    test("returns empty array for empty string", () => {
      assert.deepStrictEqual(parseArgString(""), []);
    });

    test("returns empty array for whitespace-only string", () => {
      assert.deepStrictEqual(parseArgString("   "), []);
    });

    test("preserves double-quoted string as single token", () => {
      assert.deepStrictEqual(parseArgString('--arg "foo bar"'), [
        "--arg",
        "foo bar",
      ]);
    });

    test("preserves single-quoted string as single token", () => {
      assert.deepStrictEqual(parseArgString('--config \'{"key":"val"}\''), [
        "--config",
        '{"key":"val"}',
      ]);
    });

    test("handles escaped quotes inside double-quoted strings", () => {
      assert.deepStrictEqual(parseArgString('"foo \\"bar\\""'), ['foo "bar"']);
    });

    test("handles single argument with no spaces", () => {
      assert.deepStrictEqual(parseArgString("--verbose"), ["--verbose"]);
    });

    test("handles multiple spaces between args", () => {
      assert.deepStrictEqual(parseArgString("a   b    c"), ["a", "b", "c"]);
    });

    test("handles leading and trailing whitespace", () => {
      assert.deepStrictEqual(parseArgString("  --flag value  "), [
        "--flag",
        "value",
      ]);
    });

    test("preserves an empty double-quoted argument", () => {
      assert.deepStrictEqual(parseArgString('--system-prompt "" --model x'), [
        "--system-prompt",
        "",
        "--model",
        "x",
      ]);
    });

    test("preserves an empty single-quoted argument", () => {
      assert.deepStrictEqual(parseArgString("--arg ''"), ["--arg", ""]);
    });

    test("handles mixed quoted and unquoted args", () => {
      assert.deepStrictEqual(parseArgString('--name "John Doe" --age 30'), [
        "--name",
        "John Doe",
        "--age",
        "30",
      ]);
    });

    test("handles adjacent quoted and unquoted text", () => {
      // --prefix"quoted" should merge into single token
      assert.deepStrictEqual(parseArgString('--prefix"quoted"'), [
        "--prefixquoted",
      ]);
    });

    test("handles tab characters as whitespace", () => {
      assert.deepStrictEqual(parseArgString("a\tb"), ["a", "b"]);
    });
  });

  suite("formatArgString", () => {
    test("round-trips argument boundaries, quotes, whitespace, and empty args", () => {
      const args = [
        "--append-system-prompt",
        "be terse",
        "it's",
        'say "hello"',
        "",
        "trailing\\",
        "two\\\\slashes",
        "with space and \\\\slashes",
      ];

      assert.deepStrictEqual(parseArgString(formatArgString(args)), args);
    });

    test("round-trips an empty argument list", () => {
      assert.deepStrictEqual(parseArgString(formatArgString([])), []);
    });
  });

  suite("insertBeforeAdditionalArgs", () => {
    test("inserts before the additionalArgs run", () => {
      assert.deepStrictEqual(
        insertBeforeAdditionalArgs(
          ["--model", "m", "--max-turns", "5", "--add-dir", "d"],
          "--max-turns 5",
          ["--effort", "high"]
        ),
        [
          "--model",
          "m",
          "--effort",
          "high",
          "--max-turns",
          "5",
          "--add-dir",
          "d",
        ]
      );
    });

    test("appends when there are no additionalArgs or they aren't found", () => {
      assert.deepStrictEqual(
        insertBeforeAdditionalArgs(["a"], undefined, ["--effort", "low"]),
        ["a", "--effort", "low"]
      );
      assert.deepStrictEqual(
        insertBeforeAdditionalArgs(["a"], "--gone", ["--effort", "low"]),
        ["a", "--effort", "low"]
      );
    });
  });
});
