import { Command, Option } from "commander";
import {
  SERVER_THEME_MODES,
  type ServerThemeMode,
} from "../types/DashboardConstants";
import { parseStrictInteger } from "./CliIntegerParsing";

export interface ServerOptions {
  cwd?: string;
  port?: number;
  strictPort?: boolean;
  bind?: string;
  https?: boolean;
  cert?: string;
  key?: string;
  theme?: ServerThemeMode;
  open?: boolean;
  regenerateToken?: boolean;
  verbose?: boolean;
}

export interface ServerCommandHandlers {
  server(options: ServerOptions): Promise<void>;
}

export function registerServerCommand(
  program: Command,
  handlers: ServerCommandHandlers
): void {
  program
    .command("server")
    .description(
      "Open the full ctrlyoke dashboard in a browser: prompt editor, terminal, history, workflows, and workspace viewer"
    )
    .option("-d, --cwd <path>", "Workspace root (default: current directory)")
    .option("-p, --port <n>", "Port to listen on", (value: string) =>
      parseStrictInteger(value, "--port", { minimum: 0, maximum: 65535 })
    )
    .option("--strict-port", "Fail if the requested port is unavailable")
    .option("--bind <addr>", "Address to bind (default: 127.0.0.1)")
    .option("--https", "Enable HTTPS")
    .option("--no-https", "Disable HTTPS")
    .option("--cert <path>", "TLS certificate path")
    .option("--key <path>", "TLS private key path")
    .addOption(
      new Option(
        "--theme <mode>",
        `Dashboard theme (${Object.values(SERVER_THEME_MODES).join(", ")})`
      ).choices(Object.values(SERVER_THEME_MODES))
    )
    .option("--open", "Open the tokenized URL in the default browser")
    .option(
      "--regenerate-token",
      "Rotate this workspace's persisted server token"
    )
    .option("--verbose", "Enable diagnostic file logging")
    .action(async (options: ServerOptions) => handlers.server(options));
}
