import * as assert from "assert";
import chalk from "chalk";
import { suite, setup, teardown, test } from "mocha";
import {
  deriveRunWarnings,
  type RecordedMcpMutationRefusal,
} from "../../utils/RunWarningDerivation";
import {
  FINAL_STEP_PHASES,
  RUN_WARNING_KINDS,
} from "../../types/DashboardConstants";
import { CliTerminalFormatter } from "../../cli/CliTerminalFormatter";

function finalRefusal(loopIndex: number): RecordedMcpMutationRefusal {
  return {
    tool: "append_step",
    reason: "the run is no longer executing. Nothing was changed.",
    target: { kind: FINAL_STEP_PHASES.FINAL_STEP, loopIndex },
  };
}

suite("deriveRunWarnings", () => {
  test("warns when the final step's last pass was refused", () => {
    const warnings = deriveRunWarnings({
      refusals: [finalRefusal(7)],
      lastFinalPassIndex: 7,
    });
    assert.strictEqual(warnings.length, 1);
    assert.strictEqual(
      warnings[0].kind,
      RUN_WARNING_KINDS.FINAL_STEP_QUEUEING_REFUSED
    );
    assert.strictEqual(warnings[0].step, "final:8");
    assert.match(warnings[0].message, /final step pass 8 called append_step/);
    // Only the first sentence of the server's reason is kept.
    assert.match(
      warnings[0].message,
      /Reason: the run is no longer executing\.$/
    );
  });

  test("identical warnings collapse, so retried refusals warn once", () => {
    const warnings = deriveRunWarnings({
      refusals: [finalRefusal(7), finalRefusal(7), finalRefusal(7)],
      lastFinalPassIndex: 7,
    });
    assert.strictEqual(warnings.length, 1);
    // A different tool is a different warning.
    const other = { ...finalRefusal(7), tool: "insert_step" };
    assert.strictEqual(
      deriveRunWarnings({
        refusals: [finalRefusal(7), other, finalRefusal(7)],
        lastFinalPassIndex: 7,
      }).length,
      2
    );
  });

  test("ignores refusals from earlier passes, queue steps, and runs with no final step", () => {
    assert.deepStrictEqual(
      deriveRunWarnings({
        refusals: [finalRefusal(2)],
        lastFinalPassIndex: 3,
      }),
      []
    );
    assert.deepStrictEqual(
      deriveRunWarnings({
        refusals: [
          {
            ...finalRefusal(0),
            target: { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: 0 },
          },
        ],
        lastFinalPassIndex: 0,
      }),
      []
    );
    assert.deepStrictEqual(
      deriveRunWarnings({ refusals: [finalRefusal(0)] }),
      []
    );
  });
});

suite("CliTerminalFormatter.renderRunWarnings", () => {
  let level: typeof chalk.level;
  setup(() => {
    level = chalk.level;
    chalk.level = 0;
  });
  teardown(() => {
    chalk.level = level;
  });

  test("prints one warning line per warning", () => {
    const lines: string[] = [];
    CliTerminalFormatter.renderRunWarnings(
      [
        {
          kind: RUN_WARNING_KINDS.FINAL_STEP_QUEUEING_REFUSED,
          step: "final:8",
          message: "append_step was refused.",
        },
      ],
      (line) => lines.push(line)
    );
    assert.deepStrictEqual(lines, [
      "⚠ Completed with warnings: append_step was refused.",
    ]);
    CliTerminalFormatter.renderRunWarnings([], (line) => lines.push(line));
    assert.strictEqual(lines.length, 1);
  });

  test("emits yellow when color is on", () => {
    chalk.level = 1;
    const lines: string[] = [];
    CliTerminalFormatter.renderRunWarnings(
      [{ kind: RUN_WARNING_KINDS.FINAL_STEP_QUEUEING_REFUSED, message: "x" }],
      (line) => lines.push(line)
    );
    assert.ok(lines[0].includes("\u001b[33m"));
  });
});
