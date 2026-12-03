import * as assert from "assert";
import { suite, test } from "mocha";
import {
  resolveEffectiveEndConditionOnFail,
  resolveRetryBudget,
  type RetryBudgetCondition,
  type RetryBudgetDefaults,
} from "../../utils/RetryBudget";
import { CONDITION_ACTIONS } from "../../types/DashboardConstants";

suite("RetryBudget", () => {
  suite("resolveRetryBudget", () => {
    test("an authored onFail other than retry permits no failure retries", () => {
      for (const onFail of [
        CONDITION_ACTIONS.STOP_WORKFLOW,
        CONDITION_ACTIONS.CONTINUE,
      ]) {
        const budget = resolveRetryBudget(
          { onFail, retryPrompt: "fix", maxRetries: 2 },
          { maxRetries: 0 }
        );
        assert.strictEqual(budget.canRetry, false, onFail);
        assert.strictEqual(budget.permittedRetries, 0, onFail);
      }
    });

    test("a retry prompt with an unset onFail permits its budget", () => {
      const budget = resolveRetryBudget(
        { retryPrompt: "fix", maxRetries: 2 },
        { maxRetries: 0 }
      );
      assert.strictEqual(budget.canRetry, true);
      assert.strictEqual(budget.permittedRetries, 2);
    });
  });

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
        name: "keeps an authored stopWorkflow over a budgeted retry prompt",
        condition: {
          onFail: CONDITION_ACTIONS.STOP_WORKFLOW,
          retryPrompt: "fix",
          maxRetries: 2,
        },
        expected: CONDITION_ACTIONS.STOP_WORKFLOW,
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
