import { FlagReasoningEffortMapper } from "../shared/FlagReasoningEffortMapper";
import { COPILOT_CLI_FLAGS } from "./CopilotProtocolConstants";

/** `--reasoning-effort <level>`; the levels a model takes depend on the model. */
export class CopilotReasoningEffortMapper extends FlagReasoningEffortMapper {
  protected readonly flag = COPILOT_CLI_FLAGS.REASONING_EFFORT;
}
