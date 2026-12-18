import type {
  IReasoningEffortMapper,
  ReasoningEffortApplication,
} from "../shared/interfaces/IReasoningEffortMapper";

export class OpenCodeReasoningEffortMapper implements IReasoningEffortMapper {
  prepare(level: string): ReasoningEffortApplication {
    return { cliArgs: [], modelSuffix: `#${level}`, diagnostics: [] };
  }
}
