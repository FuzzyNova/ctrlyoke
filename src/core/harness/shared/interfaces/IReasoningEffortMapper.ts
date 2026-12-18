import type { CompatibilityDiagnostic } from "../../../../types/CompatibilityTypes";

export interface ReasoningEffortContext {
  isInteractive: boolean;
  /** The resolved model; empty or undefined when None. */
  model?: string;
  additionalArgs?: string;
}

/**
 * What a mapper asks of the launch. Each harness fills the channel it uses;
 * `ExecutionPlanBuilder` carries the rest on the plan.
 */
export interface ReasoningEffortApplication {
  /** Flags (Claude, Copilot, Antigravity, Codex TUI), placed before `additionalArgs`. */
  cliArgs: string[];
  /**
   * OpenCode `#variant`, to append to the `--model` value.
   * TODO(OpenCode step): the adapter reads it from `ExecutionPlan.reasoningEffort`.
   */
  modelSuffix?: string;
  /**
   * Antigravity: the model ID to launch with instead of the resolved one (a
   * suffixed ID replaced by its base ID).
   * TODO(Antigravity step): the adapter reads it from `ExecutionPlan.reasoningEffort`.
   */
  modelOverride?: string;
  /**
   * Qwen: keys for the per-launch system settings file.
   * TODO(Qwen step): `QwenSystemSettings` reads it from `ExecutionPlan.reasoningEffort`.
   */
  systemSettings?: Record<string, unknown>;
  /**
   * Codex app-server: params for every `turn/start`.
   * TODO(Codex step): the headless control channel reads it from
   * `ExecutionPlan.reasoningEffort`.
   */
  turnParams?: { effort: string };
  diagnostics: CompatibilityDiagnostic[];
}

/**
 * Turns the reasoning effort a step asks for into harness arguments. Only
 * called with a level `reasoningEffortToSend` approved; never for None.
 */
export interface IReasoningEffortMapper {
  prepare(
    level: string,
    context: ReasoningEffortContext
  ): ReasoningEffortApplication;
}
