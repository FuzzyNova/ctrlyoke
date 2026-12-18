import type {
  IReasoningEffortMapper,
  ReasoningEffortApplication,
} from "../shared/interfaces/IReasoningEffortMapper";

export class QwenReasoningEffortMapper implements IReasoningEffortMapper {
  prepare(level: string): ReasoningEffortApplication {
    return {
      cliArgs: [],
      systemSettings: { model: { reasoningEffort: level } },
      diagnostics: [],
    };
  }
}
