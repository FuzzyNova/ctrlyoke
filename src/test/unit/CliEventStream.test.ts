import * as assert from "assert";
import chalk from "chalk";
import { suite, setup, teardown, test } from "mocha";
import { CliEventStream } from "../../cli/CliEventStream";
import type { CliEvent } from "../../types/CliOutputTypes";
import {
  CLI_EVENT_TYPES,
  SUBAGENT_SPAWN_STATES,
} from "../../types/DashboardConstants";

suite("CliEventStream subagent prefix", () => {
  const originalWrite = process.stdout.write;
  const logDescriptor = Object.getOwnPropertyDescriptor(console, "log");
  const originalLevel = chalk.level;
  let output = "";

  setup(() => {
    chalk.level = 0;
    output = "";
    process.stdout.write = ((chunk: string | Uint8Array): boolean => {
      output += chunk.toString();
      return true;
    }) as typeof process.stdout.write;
    // The extension host's console is not plainly assignable.
    Object.defineProperty(console, "log", {
      value: (...args: unknown[]) => {
        output += `${args.join(" ")}\n`;
      },
      configurable: true,
      writable: true,
    });
  });

  teardown(() => {
    process.stdout.write = originalWrite;
    if (logDescriptor) Object.defineProperty(console, "log", logDescriptor);
    chalk.level = originalLevel;
  });

  function render(label: string | undefined, description?: string): string {
    const stream = new CliEventStream("t", { stepIndex: 0, stepName: "S" });
    const events: CliEvent[] = [
      {
        type: CLI_EVENT_TYPES.TOOL_CALL,
        timestamp: 1,
        data: {
          id: "spawn",
          name: "task",
          parameters: {},
          subagentSpawn: {
            description,
            children: [{ agentId: "agent-12345678", label }],
            state: SUBAGENT_SPAWN_STATES.RUNNING,
          },
        },
      },
      {
        type: CLI_EVENT_TYPES.TEXT,
        timestamp: 2,
        data: { text: "first line\nsecond line" },
        subagent: { parentToolCallId: "spawn", agentId: "agent-12345678" },
      },
    ];
    stream.append(events);
    stream.finish();
    return output;
  }

  test("names a child by its spawn description when it has no label", () => {
    const out = render(undefined, "Reviewer");
    assert.ok(out.includes("[Reviewer] "), JSON.stringify(out));
  });

  test("prefers the child's own label", () => {
    assert.ok(render("Alpha", "Reviewer").includes("[Alpha] "));
  });

  test("falls back to a short id", () => {
    assert.ok(render(undefined).includes("[agent-12] "));
  });
});
