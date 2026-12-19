import { FlagReasoningEffortMapper } from "../shared/FlagReasoningEffortMapper";
import { CLAUDE_EFFORT_FLAG } from "./ClaudeProtocolConstants";

/** `--effort <level>` (low, medium, high, xhigh, max). */
export class ClaudeReasoningEffortMapper extends FlagReasoningEffortMapper {
  protected readonly flag = CLAUDE_EFFORT_FLAG;
}
