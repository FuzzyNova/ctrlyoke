import * as assert from "assert";
import { suite, test } from "mocha";
import {
  resolveEffectiveEndConditionOnFail,
  type RetryBudgetCondition,
  type RetryBudgetDefaults,
} from "../../utils/RetryBudget";
import { CONDITION_ACTIONS } from "../../types/DashboardConstants";

suite("RetryBudget", () => {
  suite("resolveEffectiveEndConditionOnFail", () => {
    const noDefaults: RetryBudgetDefaults = { maxRetries: 0 };

    const cases: Array<{
      name: string;
      condition: RetryBudgetCondition;
      defaults?: RetryBudgetDefaults;
      expected: string;
    }> = [
      {
        name: "returns an authored onFail unchanged",
        condition: { onFail: CONDITION_ACTIONS.CONTINUE, retryPrompt: "fix" },
        expected: CONDITION_ACTIONS.CONTINUE,
      },
      {
        name: "retries when a retry prompt has a retry budget",
        condition: { retryPrompt: "fix it", maxRetries: 2 },
        expected: CONDITION_ACTIONS.RETRY,
      },
      {
        name: "retries with unlimited retries",
        condition: { retryPrompt: "fix it", maxRetries: -1 },
        expected: CONDITION_ACTIONS.RETRY,
      },
      {
        name: "retries when the settings default budget covers the prompt",
        condition: { retryPrompt: "fix it" },
        defaults: { maxRetries: 3 },
        expected: CONDITION_ACTIONS.RETRY,
      },
      {
        name: "retries when maxRetries uses the settings default prompt",
        condition: { maxRetries: 2 },
        defaults: { maxRetries: 0, retryPrompt: "default prompt" },
        expected: CONDITION_ACTIONS.RETRY,
      },
      {
        name: "stops when a retry prompt has no budget",
        condition: { retryPrompt: "fix it" },
        expected: CONDITION_ACTIONS.STOP_WORKFLOW,
      },
      {
        name: "stops when maxRetries is zero",
        condition: { retryPrompt: "fix it", maxRetries: 0 },
        defaults: { maxRetries: 3 },
        expected: CONDITION_ACTIONS.STOP_WORKFLOW,
      },
      {
        name: "stops when maxRetries has no prompt to send",
        condition: { maxRetries: 2 },
        expected: CONDITION_ACTIONS.STOP_WORKFLOW,
      },
      {
        name: "stops with no retry fields",
        condition: {},
        expected: CONDITION_ACTIONS.STOP_WORKFLOW,
      },
    ];

    for (const { name, condition, defaults, expected } of cases) {
      test(name, () => {
        assert.strictEqual(
          resolveEffectiveEndConditionOnFail(condition, defaults ?? noDefaults),
          expected
        );
      });
    }
  });
});
