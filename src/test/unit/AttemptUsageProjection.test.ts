import * as assert from "assert";
import { suite, test } from "mocha";
import {
  collectLatestAttemptUsage,
  projectAttemptUsage,
} from "../../core/orchestration/AttemptUsageProjection";
import type { RunOutputResolverAttemptEvent } from "../../core/orchestration/RunOutputResolver";
import {
  FINAL_STEP_PHASES,
  RUN_OUTPUT_RESOLVER_EVENT_KINDS,
} from "../../types/DashboardConstants";
import type { OutputExecutionTarget } from "../../types/OutputHistoryTypes";
import type { CliOutput, TokenStats } from "../../types/WebviewMessageTypes";
import { finalTargetKey, queueTargetKey } from "../../utils/OutputTargetKeys";

const cost = {
  usd: 0.25,
  source: "registry",
  confidence: "estimated",
} as unknown as NonNullable<TokenStats["cost"]>;

function output(extra: Partial<CliOutput> = {}): CliOutput {
  return { elapsed: 1, isStreaming: false, ...extra };
}

function settled(
  target: OutputExecutionTarget,
  attemptIndex: number,
  out: CliOutput,
  continuation = false
): RunOutputResolverAttemptEvent {
  return {
    kind: RUN_OUTPUT_RESOLVER_EVENT_KINDS.ATTEMPT_SETTLED,
    continuation,
    appendsOutput: continuation,
    unterminated: false,
    attempt: { target, runIndex: 0, attemptIndex, kind: "ai", output: out },
  };
}

async function* stream(events: RunOutputResolverAttemptEvent[]) {
  yield* events;
}

suite("AttemptUsageProjection", () => {
  test("projects tokens, recorded cost, context window and compactions", () => {
    const tokens: TokenStats = {
      prompt: 10,
      completion: 5,
      total: 15,
      contextWindowUsed: 250,
      contextWindowSize: 1000,
      compactionCount: 1,
      cost,
    };
    assert.deepStrictEqual(projectAttemptUsage(output({ tokens })), {
      tokens: { prompt: 10, completion: 5, total: 15 },
      cost,
      contextWindow: { usedTokens: 250, size: 1000, percentUsed: 25 },
      compactionCount: 1,
    });
  });

  test("a follow-up context window wins over the recorded one", () => {
    const projected = projectAttemptUsage(
      output({
        tokens: {
          prompt: 1,
          completion: 1,
          contextWindowUsed: 100,
          contextWindowSize: 1000,
        },
        contextWindow: { used: 600, size: 1000 },
      })
    );
    assert.deepStrictEqual(projected?.contextWindow, {
      usedTokens: 600,
      size: 1000,
      percentUsed: 60,
    });
  });

  test("leaves absent fields out instead of zero-filling them", () => {
    assert.strictEqual(projectAttemptUsage(output()), undefined);
    assert.strictEqual(projectAttemptUsage(undefined), undefined);
    // A follow-up reading without recorded tokens has nothing to report.
    assert.strictEqual(
      projectAttemptUsage(output({ contextWindow: { used: 1, size: 2 } })),
      undefined
    );
    const bare = projectAttemptUsage(
      output({ tokens: { prompt: 1, completion: 1 } })
    );
    assert.deepStrictEqual(Object.keys(bare ?? {}), ["tokens"]);
  });

  test("collects the last attempt per queue step and final pass", async () => {
    const queue0 = { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 } as const;
    const pass1 = {
      kind: FINAL_STEP_PHASES.FINAL_STEP,
      loopIndex: 0,
    } as const;
    const usage = await collectLatestAttemptUsage(
      stream([
        settled(queue0, 0, output({ tokens: { prompt: 1, completion: 1 } })),
        settled(
          queue0,
          1,
          output({ tokens: { prompt: 9, completion: 9, cost } })
        ),
        settled(
          queue0,
          1,
          output({ contextWindow: { used: 5, size: 10 } }),
          true
        ),
        settled(pass1, 0, output({ tokens: { prompt: 3, completion: 3 } })),
        settled({ kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 1 }, 0, output()),
      ])
    );
    assert.strictEqual(usage.get(queueTargetKey(0))?.tokens.prompt, 9);
    assert.deepStrictEqual(usage.get(queueTargetKey(0))?.contextWindow, {
      usedTokens: 5,
      size: 10,
      percentUsed: 50,
    });
    assert.strictEqual(usage.get(finalTargetKey(0))?.tokens.prompt, 3);
    assert.strictEqual(usage.has(queueTargetKey(1)), false);
  });
});
