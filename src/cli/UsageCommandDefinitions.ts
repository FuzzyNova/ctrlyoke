import { Command } from "commander";

export interface UsageOptions {
  cwd?: string;
  harness?: string;
  json?: boolean;
}

export function registerUsageCommand(
  program: Command,
  handlers: { usage(options: UsageOptions): Promise<void> }
): void {
  program
    .command("usage")
    .description("Show stored harness quota and observed usage")
    .option("--harness <id>", "Restrict to one harness")
    .option(
      "-d, --cwd <path>",
      "Working directory (default: current directory)"
    )
    .option("--json", "Output as JSON")
    .action(async (options: UsageOptions) => handlers.usage(options));
}
