import * as assert from "assert";
import { suite, test } from "mocha";
import {
  jsonByteLength,
  jsonStringByteLength,
} from "../../utils/JsonByteLength";

function expected(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), "utf8");
}

suite("JsonByteLength", () => {
  test("agrees with JSON.stringify for every string escape class", () => {
    const everyCodeUnit = Array.from({ length: 0x900 }, (_, code) =>
      String.fromCharCode(code)
    ).join("");
    const samples = [
      "",
      "plain ascii",
      'quote " and backslash \\',
      "controls \b\t\n\f\r \u0000 \u001f \u007f",
      "latin é ü",
      "bmp    日本語 ￿",
      "astral 😀 𝒳",
      "lone high \ud83d here",
      "lone low \ude00 here",
      "high then ascii \ud83dx and reversed \ude00\ud83d",
      everyCodeUnit,
    ];
    for (const sample of samples) {
      assert.strictEqual(
        jsonStringByteLength(sample),
        expected(sample),
        JSON.stringify(sample)
      );
    }
  });

  test("agrees with JSON.stringify for nested values, omitted members and non-finite numbers", () => {
    const values: unknown[] = [
      null,
      true,
      false,
      0,
      -1.5,
      1e21,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      [],
      {},
      [1, [2, [3, []]], { a: [] }],
      [undefined, () => 1, Symbol("x"), "kept"],
      { a: undefined, b: () => 1, c: Symbol("x"), d: "kept", "é\n": [null] },
      { only: undefined },
      { nested: { deeper: { list: ["a", "😀", { k: "v" }] } } },
      new Date(0),
      { when: new Date(86400000) },
    ];
    for (const value of values) {
      assert.strictEqual(
        jsonByteLength(value),
        expected(value),
        JSON.stringify(value)
      );
    }
  });

  test("refuses a BigInt like JSON.stringify", () => {
    assert.throws(() => jsonByteLength({ big: BigInt(1) }), TypeError);
  });
});
