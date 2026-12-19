import type {
  ConditionAction,
  ScriptVerdictOutcome,
} from "../types/DashboardConstants";
import type {
  TimelineAttemptStartReason,
  TimelineAttemptTerminalState,
} from "../types/WorkflowTimelineTypes";
import type { PriorContextText } from "./PriorContextTranscript";

/** An end condition's verdict on one step attempt. */
export interface StepAttemptEndCondition {
  outcome: ScriptVerdictOutcome;
  action: ConditionAction;
  /** The tail of what the condition script printed, usually its reason. */
  output?: PriorContextText;
}

/**
 * One step attempt of a target, as `read_output` and prior context list it.
 * A step's condition and setup scripts share its attempt indices, so they
 * belong to it rather than counting as attempts.
 */
export interface StepAttemptSummary {
  /**
   * 1-based ordinal across the target's step attempts, counted the same way
   * as `ctrlyoke history show --attempt`.
   */
  number: number;
  runIndex: number;
  attemptIndex: number;
  startReason?: TimelineAttemptStartReason;
  /** What this attempt was sent: the step's prompt, or a retry prompt. */
  prompt?: string;
  terminalState?: TimelineAttemptTerminalState;
  terminalReason?: string;
  endCondition?: StepAttemptEndCondition;
  /** Tail of the attempt's reply (a script attempt's output). */
  responseTail: PriorContextText;
}
