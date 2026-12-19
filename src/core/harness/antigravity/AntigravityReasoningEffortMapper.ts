import { splitAntigravityModelEffort } from "../../../utils/ReasoningEffortSupport";
import { FlagReasoningEffortMapper } from "../shared/FlagReasoningEffortMapper";
import type {
  ReasoningEffortApplication,
  ReasoningEffortContext,
} from "../shared/interfaces/IReasoningEffortMapper";
import { ANTIGRAVITY_EFFORT_FLAG } from "./AntigravityProtocolConstants";

/**
 * `--effort <level>`. agy rejects `--model gemini-4-neon-high --effort low`, and
 * a matching suffix beside `--effort` is unverified, so a model whose ID carries
 * an effort suffix launches under its base ID (`gemini-4-neon`) instead.
 */
export class AntigravityReasoningEffortMapper extends FlagReasoningEffortMapper {
  protected readonly flag = ANTIGRAVITY_EFFORT_FLAG;

  override prepare(
    level: string,
    context?: ReasoningEffortContext
  ): ReasoningEffortApplication {
    const application = super.prepare(level);
    const suffixed = splitAntigravityModelEffort(context?.model);
    return suffixed
      ? { ...application, modelOverride: suffixed.base }
      : application;
  }
}
