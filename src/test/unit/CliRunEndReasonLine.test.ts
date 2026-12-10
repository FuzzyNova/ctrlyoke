import * as assert from "assert";
import chalk from "chalk";
import { suite, setup, teardown, test } from "mocha";
import { CliTerminalFormatter } from "../../cli/CliTerminalFormatter";
import { RUN_END_REASON_KINDS } from "../../types/DashboardConstants";

suite("CliTerminalFormatter.renderRunEndReason", () => {
  let level: typeof chalk.level;
  setup(() => {
    level = chalk.level;
    chalk.level = 0;
  });
  teardown(() => {
    chalk.level = level;
  });

  test("prints one line with the reason, step, reset time and next command", () => {
    const lines: string[] = [];
    CliTerminalFormatter.renderRunEndReason(
      {
        kind: RUN_END_REASON_KINDS.HARNESS_QUOTA_EXHAUSTED,
        step: "3",
        resumeAt: "2026-12-10T19:17:00.000Z",
        resumable: true,
        nextCommand: "ctrlyoke continue --workflow wf --run run-1",
      },
      (line) => lines.push(line)
    );
    assert.deepStrictEqual(lines, [
      "Ended: the harness usage limit was reached at step 3 (resets 2026-12-10T19:17:00.000Z). Next: ctrlyoke continue --workflow wf --run run-1",
    ]);
  });

  test("says the reset time is unknown for a quota stop without one", () => {
    const lines: string[] = [];
    CliTerminalFormatter.renderRunEndReason(
      {
        kind: RUN_END_REASON_KINDS.HARNESS_QUOTA_EXHAUSTED,
        step: "3",
        resumable: true,
        nextCommand: "ctrlyoke continue --workflow wf --run run-1",
      },
      (line) => lines.push(line)
    );
    assert.deepStrictEqual(lines, [
      "Ended: the harness usage limit was reached at step 3 (reset time unknown). Next: ctrlyoke continue --workflow wf --run run-1",
    ]);
  });

  test("prints nothing for a completed run", () => {
    const lines: string[] = [];
    CliTerminalFormatter.renderRunEndReason(
      {
        kind: RUN_END_REASON_KINDS.COMPLETED,
        resumable: false,
        nextCommand: "-",
      },
      (line) => lines.push(line)
    );
    assert.deepStrictEqual(lines, []);
  });
});
