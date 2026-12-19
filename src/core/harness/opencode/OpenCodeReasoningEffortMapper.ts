import { OPENCODE_VARIANT_SEPARATOR } from "../../../utils/ReasoningEffortSupport";
import type {
  IReasoningEffortMapper,
  ReasoningEffortApplication,
} from "../shared/interfaces/IReasoningEffortMapper";

export class OpenCodeReasoningEffortMapper implements IReasoningEffortMapper {
  prepare(level: string): ReasoningEffortApplication {
    return {
      cliArgs: [],
      modelSuffix: `${OPENCODE_VARIANT_SEPARATOR}${level}`,
      diagnostics: [],
    };
  }
}
