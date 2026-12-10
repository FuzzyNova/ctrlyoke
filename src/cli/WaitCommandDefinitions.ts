import { Command, InvalidArgumentError, Option } from "commander";
import {
  WAIT_EXPECT_START_DEFAULT_SECONDS,
  WAIT_UNTIL_MODES,
  type WaitUntilMode,
} from "../types/DashboardConstants";
import { parseStrictInteger } from "./CliIntegerParsing";
import {
  CLI_WORKFLOW_OPTION_DESCRIPTION,
  CLI_WORKFLOW_OPTION_FLAGS,
} from "./CliWorkflowOption";

export interface WaitOptions {
  cwd?: string;
  workflow: string;
  run?: string;
  until?: WaitUntilMode;
  /** Seconds. */
  timeout?: number;
  /** Seconds, or `true` when given without a value (the default length). */
  expectStart?: number | true;
  json?: boolean;
}

export interface WaitCommandHandlers {
  wait(options: WaitOptions): Promise<void>;
}

export function registerWaitCommand(
  program: Command,
  handlers: WaitCommandHandlers
): void {
  program
    .command("wait")
    .description(
      "Block until a run that another process owns settles, changes step, or needs attention"
    )
    .requiredOption(CLI_WORKFLOW_OPTION_FLAGS, CLI_WORKFLOW_OPTION_DESCRIPTION)
    .option("--run <ref|runId>", "Run to watch (default: the latest run)")
    .addOption(
      new Option(
        "--until <event>",
        "What to wait for: settled (completed, ended or paused), step-change, or attention"
      )
        .choices(Object.values(WAIT_UNTIL_MODES))
        .default(WAIT_UNTIL_MODES.SETTLED)
    )
    .option(
      "--timeout <seconds>",
      "Give up after this many seconds (exit code 10)",
      (value: string) => {
        try {
          return parseStrictInteger(value, "--timeout", { minimum: 1 });
        } catch (error) {
          throw error instanceof InvalidArgumentError
            ? error
            : new InvalidArgumentError(String(error));
        }
      }
    )
    .option(
      "--expect-start [seconds]",
      `Treat a run with no live runner as not yet started for this long (default ${WAIT_EXPECT_START_DEFAULT_SECONDS}), for a restart still in progress`,
      (value: string) => {
        try {
          return parseStrictInteger(value, "--expect-start", { minimum: 1 });
        } catch (error) {
          throw error instanceof InvalidArgumentError
            ? error
            : new InvalidArgumentError(String(error));
        }
      }
    )
    .option(
      "-d, --cwd <path>",
      "Working directory (default: current directory)"
    )
    .option("--json", "Output as JSON")
    .addHelpText(
      "after",
      "\nExit codes: 0 the run completed; 7 it settled any other way (error, stopped, paused); 8 a step change (--until step-change); 9 attention needed while the run is still going (--until attention); 10 --timeout elapsed; 2 usage error.\n"
    )
    .action(async (options: WaitOptions) => handlers.wait(options));
}
