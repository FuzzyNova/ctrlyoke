import * as assert from "assert";
import { suite, test } from "mocha";
import {
  getOpenCodeReasoningEfforts,
  parseOpenCodeModelListResponse,
  parseOpenCodeModelsOutput,
} from "../../utils/ModelRegistry";

suite("ModelRegistry OpenCode reasoning efforts", () => {
  // Shape of `opencode api model.list` (OpenCode 2.6.3), trimmed.
  const v2 = JSON.stringify({
    data: [
      {
        id: "deepseek-v4-pro",
        providerID: "opencode",
        limit: { context: 1000000 },
        variants: [
          { id: "high", settings: { reasoningEffort: "high" } },
          { id: "max", settings: { reasoningEffort: "max" } },
        ],
      },
      { id: "plain", providerID: "opencode" },
    ],
  });

  test("reads variant ids from OpenCode 2's model.list", () => {
    assert.deepStrictEqual(parseOpenCodeModelListResponse(v2), [
      "opencode/deepseek-v4-pro",
      "opencode/plain",
    ]);
    assert.deepStrictEqual(
      getOpenCodeReasoningEfforts("opencode/deepseek-v4-pro"),
      ["high", "max"]
    );
    assert.strictEqual(
      getOpenCodeReasoningEfforts("opencode/plain"),
      undefined
    );
  });

  test("reads variants from OpenCode 1's --verbose JSON blocks", () => {
    const stdout = [
      "opencode/gpt-x",
      JSON.stringify(
        {
          limit: { context: 1000 },
          variants: { low: {}, high: {}, off: { disabled: true } },
        },
        null,
        2
      ),
      "opencode/no-variants",
      JSON.stringify({ limit: { context: 5 } }, null, 2),
    ].join("\n");
    assert.deepStrictEqual(parseOpenCodeModelsOutput(stdout), [
      "opencode/gpt-x",
      "opencode/no-variants",
    ]);
    assert.deepStrictEqual(getOpenCodeReasoningEfforts("opencode/gpt-x"), [
      "low",
      "high",
    ]);
    assert.strictEqual(
      getOpenCodeReasoningEfforts("opencode/no-variants"),
      undefined
    );
  });
});
