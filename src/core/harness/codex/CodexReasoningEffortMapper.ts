import { quoteTomlBasicString } from "../shared/InlineToml";
import type {
  IReasoningEffortMapper,
  ReasoningEffortApplication,
  ReasoningEffortContext,
} from "../shared/interfaces/IReasoningEffortMapper";
import {
  CODEX_EXEC_ARGUMENTS,
  CODEX_REASONING_EFFORT_CONFIG_KEY,
} from "./CodexProtocolConstants";

/**
 * Headless runs go through the app-server, which takes `effort` on every
 * `turn/start`; the interactive TUI has no turn API, so it gets a `-c` override.
 */
export class CodexReasoningEffortMapper implements IReasoningEffortMapper {
  prepare(
    level: string,
    context: ReasoningEffortContext
  ): ReasoningEffortApplication {
    return context.isInteractive
      ? {
          cliArgs: [...buildCodexReasoningEffortArgs(level)],
          diagnostics: [],
        }
      : { cliArgs: [], turnParams: { effort: level }, diagnostics: [] };
  }
}

/** Build Codex's legacy config override for either TUI or `codex exec`. */
export function buildCodexReasoningEffortArgs(level: string): string[] {
  return [
    CODEX_EXEC_ARGUMENTS.CONFIG_OVERRIDE,
    `${CODEX_REASONING_EFFORT_CONFIG_KEY}=${quoteTomlBasicString(level)}`,
  ];
}
