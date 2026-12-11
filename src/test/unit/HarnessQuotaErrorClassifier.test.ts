import * as assert from "assert";
import { suite, test } from "mocha";
import {
  classifyHarnessQuotaError,
  parseResetTime,
} from "../../utils/HarnessQuotaErrorClassifier";
import { HARNESS_IDS } from "../../types/DashboardConstants";

// 2026-12-10 12:00 local time.
const NOW = new Date(2026, 11, 10, 12, 0, 0, 0).getTime();
const local = (y: number, mo: number, d: number, h: number, mi = 0): number =>
  new Date(y, mo - 1, d, h, mi, 0, 0).getTime();

suite("HarnessQuotaErrorClassifier", () => {
  test("recognizes the Codex usage limit with a later wall-clock time", () => {
    const result = classifyHarnessQuotaError(
      HARNESS_IDS.CODEX_CLI,
      "You've hit your usage limit. Upgrade to Pro, visit https://chatgpt.com/codex/settings/usage to purchase more credits or try again at 7:17 PM.",
      NOW
    );
    assert.deepStrictEqual(result, {
      exhausted: true,
      resetAt: local(2026, 12, 10, 19, 17),
    });
  });

  test("a wall-clock time already past today resolves to tomorrow", () => {
    const result = classifyHarnessQuotaError(
      HARNESS_IDS.CODEX_CLI,
      "You've hit your usage limit. Try again at 7:17 AM.",
      NOW
    );
    assert.strictEqual(result.resetAt, local(2026, 12, 11, 7, 17));
  });

  test("reads Codex's dated form, with and without a year", () => {
    assert.strictEqual(
      classifyHarnessQuotaError(
        HARNESS_IDS.CODEX_CLI,
        "You've hit your usage limit. Visit settings or try again at Dec 14th, 2026 3:47 PM.",
        NOW
      ).resetAt,
      local(2026, 12, 14, 15, 47)
    );
    assert.strictEqual(
      classifyHarnessQuotaError(
        HARNESS_IDS.CODEX_CLI,
        "You've hit your usage limit. try again at Jan 3, 9:05 AM",
        NOW
      ).resetAt,
      local(2027, 1, 3, 9, 5)
    );
  });

  test("reads Codex's relative form", () => {
    const result = classifyHarnessQuotaError(
      HARNESS_IDS.CODEX_CLI,
      "You've hit your usage limit. Try again in 2 hours 30 minutes.",
      NOW
    );
    assert.strictEqual(result.resetAt, NOW + 150 * 60_000);
  });

  test("recognizes Claude's legacy epoch form and newer reset text", () => {
    const epoch = classifyHarnessQuotaError(
      HARNESS_IDS.CLAUDE_CLI,
      "Claude AI usage limit reached|1733853600",
      NOW
    );
    assert.deepStrictEqual(epoch, { exhausted: true, resetAt: 1733853600000 });

    const text = classifyHarnessQuotaError(
      HARNESS_IDS.CLAUDE_CLI,
      "5-hour limit reached ∙ resets 3pm",
      NOW
    );
    assert.deepStrictEqual(text, {
      exhausted: true,
      resetAt: local(2026, 12, 10, 15),
    });

    const hit = classifyHarnessQuotaError(
      HARNESS_IDS.CLAUDE_CLI,
      "You've hit your limit · resets 7pm (America/New_York)",
      NOW
    );
    assert.strictEqual(hit.exhausted, true);
    assert.strictEqual(hit.resetAt, local(2026, 12, 10, 19));
  });

  test("a quota message with no time is still exhausted", () => {
    assert.deepStrictEqual(
      classifyHarnessQuotaError(
        HARNESS_IDS.CODEX_CLI,
        "You've hit your usage limit.",
        NOW
      ),
      { exhausted: true }
    );
  });

  test("does not match unrelated errors or another harness's text", () => {
    for (const [harness, text] of [
      [HARNESS_IDS.CODEX_CLI, "Process exited with code 1"],
      [HARNESS_IDS.CODEX_CLI, "stream disconnected before completion"],
      [HARNESS_IDS.CLAUDE_CLI, "Request failed: 500 internal server error"],
      [HARNESS_IDS.CLAUDE_CLI, "Tool call limit of 10 exceeded in the script"],
      [HARNESS_IDS.COPILOT_CLI, "You've hit your usage limit."],
      [HARNESS_IDS.CODEX_CLI, ""],
    ] as const) {
      assert.strictEqual(
        classifyHarnessQuotaError(harness, text, NOW).exhausted,
        false,
        `${harness}: ${text}`
      );
    }
  });

  test("parseResetTime understands ISO timestamps and ignores no-time text", () => {
    assert.strictEqual(
      parseResetTime("limit resets at 2026-12-11T15:47:00Z", NOW),
      Date.UTC(2026, 11, 11, 15, 47)
    );
    assert.strictEqual(parseResetTime("no time here", NOW), undefined);
  });
});
