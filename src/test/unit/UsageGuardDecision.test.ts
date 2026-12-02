import * as assert from "assert";
import type { WorkflowUsageGuard } from "../../types/CtrlYokeTypes";
import {
  HARNESS_IDS,
  HARNESS_QUOTA_SOURCES,
  HARNESS_USAGE_CONFIDENCE,
  HARNESS_USAGE_UNITS,
  HARNESS_USAGE_WINDOW_KINDS,
  USAGE_GUARD_ACTIONS,
  type HarnessId,
} from "../../types/DashboardConstants";
import type { HarnessQuotaSnapshot } from "../../types/UsageTypes";
import {
  decideUsageGuardAction,
  mapModelToFallbackHarness,
  type UsageGuardLookups,
  type UsageGuardStepInput,
} from "../../core/harness/shared/usage/UsageGuardDecision";

suite("UsageGuardDecision", () => {
  const NOW = 1_800_000_000_000;
  const RESET_AT = NOW + 60 * 60 * 1000;
  const MODELS: Partial<Record<HarnessId, readonly string[]>> = {
    [HARNESS_IDS.CLAUDE_CLI]: ["opus", "sonnet", "haiku"],
    [HARNESS_IDS.COPILOT_CLI]: [
      "claude-sonnet-5.5",
      "claude-opus-5.5",
      "claude-opus-4.8",
      "gpt-6.2-sol",
    ],
    [HARNESS_IDS.CODEX_CLI]: ["gpt-6.2-sol"],
    [HARNESS_IDS.ANTIGRAVITY_CLI]: ["claude-opus-5-5-high"],
  };

  function quota(
    harnessId: HarnessId,
    percentUsed: number,
    overrides: Partial<HarnessQuotaSnapshot> = {}
  ): HarnessQuotaSnapshot {
    return {
      harnessId,
      source: HARNESS_QUOTA_SOURCES.PROVIDER_LIVE,
      fetchedAt: NOW - 60_000,
      staleAfterMs: 60 * 60 * 1000,
      windows: [
        {
          id: "five_hour",
          kind: HARNESS_USAGE_WINDOW_KINDS.ROLLING,
          label: "5-hour",
          percentUsed,
          resetAt: RESET_AT,
          unit: HARNESS_USAGE_UNITS.PERCENT,
          confidence: HARNESS_USAGE_CONFIDENCE.EXACT,
        },
      ],
      ...overrides,
    };
  }

  function lookups(
    quotas: Partial<Record<HarnessId, HarnessQuotaSnapshot | Error>>,
    notReady: Partial<Record<HarnessId, string>> = {},
    overridden: readonly HarnessId[] = []
  ): UsageGuardLookups & { readinessChecks: HarnessId[] } {
    const readinessChecks: HarnessId[] = [];
    return {
      readinessChecks,
      readQuota: async (harnessId) => {
        const value = quotas[harnessId];
        if (value instanceof Error) throw value;
        return value;
      },
      checkReady: async (harnessId) => {
        readinessChecks.push(harnessId);
        return notReady[harnessId];
      },
      modelIds: (harnessId) => MODELS[harnessId] ?? [],
      isOverridden: (harnessId) => overridden.includes(harnessId),
    };
  }

  const CLAUDE_OPUS: UsageGuardStepInput = {
    harnessId: HARNESS_IDS.CLAUDE_CLI,
    model: "opus",
    resumesSession: false,
  };

  function guard(fallbackHarnesses?: HarnessId[]): WorkflowUsageGuard {
    return {
      pauseAtPercentUsed: 90,
      ...(fallbackHarnesses ? { fallbackHarnesses } : {}),
    };
  }

  test("maps a model to the first model of the same family", () => {
    assert.strictEqual(
      mapModelToFallbackHarness(
        HARNESS_IDS.CLAUDE_CLI,
        "opus",
        HARNESS_IDS.COPILOT_CLI,
        MODELS[HARNESS_IDS.COPILOT_CLI]!
      ),
      "claude-opus-5.5"
    );
    assert.strictEqual(
      mapModelToFallbackHarness(
        HARNESS_IDS.CLAUDE_CLI,
        "opus",
        HARNESS_IDS.CODEX_CLI,
        MODELS[HARNESS_IDS.CODEX_CLI]!
      ),
      undefined
    );
    assert.strictEqual(
      mapModelToFallbackHarness(
        HARNESS_IDS.CLAUDE_CLI,
        undefined,
        HARNESS_IDS.COPILOT_CLI,
        MODELS[HARNESS_IDS.COPILOT_CLI]!
      ),
      undefined
    );
  });

  test("proceeds below the threshold and on missing, stale or unreadable quota", async () => {
    for (const value of [
      quota(HARNESS_IDS.CLAUDE_CLI, 50),
      undefined,
      quota(HARNESS_IDS.CLAUDE_CLI, 99, { fetchedAt: NOW - 3 * 3_600_000 }),
      new Error("unreadable"),
    ]) {
      const decision = await decideUsageGuardAction(
        CLAUDE_OPUS,
        guard([HARNESS_IDS.COPILOT_CLI]),
        NOW,
        lookups({ [HARNESS_IDS.CLAUDE_CLI]: value })
      );
      assert.strictEqual(decision.action, USAGE_GUARD_ACTIONS.PROCEED);
    }
  });

  test("proceeds for an overridden harness without reading its quota", async () => {
    const decision = await decideUsageGuardAction(
      CLAUDE_OPUS,
      guard(),
      NOW,
      lookups({ [HARNESS_IDS.CLAUDE_CLI]: new Error("must not read") }, {}, [
        HARNESS_IDS.CLAUDE_CLI,
      ])
    );
    assert.strictEqual(decision.action, USAGE_GUARD_ACTIONS.PROCEED);
    assert.match(
      decision.action === USAGE_GUARD_ACTIONS.PROCEED
        ? (decision.notice?.key ?? "")
        : "",
      /^override:/
    );
  });

  test("pauses without fallbacks", async () => {
    const decision = await decideUsageGuardAction(
      CLAUDE_OPUS,
      guard(),
      NOW,
      lookups({ [HARNESS_IDS.CLAUDE_CLI]: quota(HARNESS_IDS.CLAUDE_CLI, 95) })
    );
    assert.strictEqual(decision.action, USAGE_GUARD_ACTIONS.PAUSE);
  });

  test("falls back to a harness with the same model family", async () => {
    const decision = await decideUsageGuardAction(
      CLAUDE_OPUS,
      guard([HARNESS_IDS.COPILOT_CLI]),
      NOW,
      lookups({
        [HARNESS_IDS.CLAUDE_CLI]: quota(HARNESS_IDS.CLAUDE_CLI, 95),
        [HARNESS_IDS.COPILOT_CLI]: quota(HARNESS_IDS.COPILOT_CLI, 20),
      })
    );
    assert.deepStrictEqual(
      decision.action === USAGE_GUARD_ACTIONS.FALL_BACK
        ? [decision.harnessId, decision.model, decision.window.percentUsed]
        : decision,
      [HARNESS_IDS.COPILOT_CLI, "claude-opus-5.5", 95]
    );
  });

  test("skips the own harness, no family match, not ready and full fallbacks in order", async () => {
    const lookup = lookups(
      {
        [HARNESS_IDS.CLAUDE_CLI]: quota(HARNESS_IDS.CLAUDE_CLI, 95),
        [HARNESS_IDS.COPILOT_CLI]: quota(HARNESS_IDS.COPILOT_CLI, 99),
      },
      { [HARNESS_IDS.ANTIGRAVITY_CLI]: "not installed" }
    );
    const decision = await decideUsageGuardAction(
      CLAUDE_OPUS,
      guard([
        HARNESS_IDS.CLAUDE_CLI,
        HARNESS_IDS.CODEX_CLI,
        HARNESS_IDS.ANTIGRAVITY_CLI,
        HARNESS_IDS.COPILOT_CLI,
      ]),
      NOW,
      lookup
    );
    assert.strictEqual(decision.action, USAGE_GUARD_ACTIONS.PAUSE);
    const skipped =
      decision.action === USAGE_GUARD_ACTIONS.PAUSE
        ? decision.skippedFallbacks
        : [];
    assert.strictEqual(skipped.length, 4);
    assert.match(skipped[0]!, /claude-cli: it is the step's own harness/);
    assert.match(skipped[1]!, /codex-cli: no model in the same family as opus/);
    assert.match(skipped[2]!, /antigravity-cli: not ready \(not installed\)/);
    assert.match(skipped[3]!, /copilot-cli: .*99% used/);
    // Codex's model never matched, so its readiness is never checked.
    assert.deepStrictEqual(lookup.readinessChecks, [
      HARNESS_IDS.ANTIGRAVITY_CLI,
      HARNESS_IDS.COPILOT_CLI,
    ]);
  });

  test("a step with no model or a model with no family never falls back", async () => {
    for (const model of [undefined, "custom-model"]) {
      const decision = await decideUsageGuardAction(
        { ...CLAUDE_OPUS, model },
        guard([HARNESS_IDS.COPILOT_CLI]),
        NOW,
        lookups({ [HARNESS_IDS.CLAUDE_CLI]: quota(HARNESS_IDS.CLAUDE_CLI, 95) })
      );
      assert.strictEqual(
        decision.action,
        USAGE_GUARD_ACTIONS.PAUSE,
        String(model)
      );
    }
  });

  test("missing, stale or unreadable fallback quota counts as room", async () => {
    for (const value of [
      undefined,
      quota(HARNESS_IDS.COPILOT_CLI, 99, { fetchedAt: NOW - 3 * 3_600_000 }),
      new Error("unreadable"),
    ]) {
      const decision = await decideUsageGuardAction(
        CLAUDE_OPUS,
        guard([HARNESS_IDS.COPILOT_CLI]),
        NOW,
        lookups({
          [HARNESS_IDS.CLAUDE_CLI]: quota(HARNESS_IDS.CLAUDE_CLI, 95),
          [HARNESS_IDS.COPILOT_CLI]: value,
        })
      );
      assert.strictEqual(decision.action, USAGE_GUARD_ACTIONS.FALL_BACK);
    }
  });

  test("a step that resumes a session never falls back", async () => {
    const lookup = lookups({
      [HARNESS_IDS.CLAUDE_CLI]: quota(HARNESS_IDS.CLAUDE_CLI, 95),
    });
    const decision = await decideUsageGuardAction(
      { ...CLAUDE_OPUS, resumesSession: true },
      guard([HARNESS_IDS.COPILOT_CLI]),
      NOW,
      lookup
    );
    assert.strictEqual(decision.action, USAGE_GUARD_ACTIONS.PAUSE);
    assert.deepStrictEqual(lookup.readinessChecks, []);
  });
});
