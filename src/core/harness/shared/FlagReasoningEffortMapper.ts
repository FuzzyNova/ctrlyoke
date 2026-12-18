import type {
  IReasoningEffortMapper,
  ReasoningEffortApplication,
} from "./interfaces/IReasoningEffortMapper";

/** A harness that takes the effort as `<flag> <level>`. */
export abstract class FlagReasoningEffortMapper implements IReasoningEffortMapper {
  protected abstract readonly flag: string;

  prepare(level: string): ReasoningEffortApplication {
    return { cliArgs: [this.flag, level], diagnostics: [] };
  }
}
