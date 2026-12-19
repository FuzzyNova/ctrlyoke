import type { CompatibilityDiagnostic } from "../../../../types/CompatibilityTypes";

export interface ReasoningEffortContext {
  isInteractive: boolean;
  /** The resolved model; empty or undefined when None. */
  model?: string;
  additionalArgs?: string;
}

/**
 * What a mapper asks of the launch. Each harness fills the channel it uses;
 * `ExecutionPlanBuilder` carries the rest on the plan, and hands the adapter the
 * whole application through the workflow context (`reasoningEffort`) and
 * `systemSettings` through the hook-settings methods.
 */
export interface ReasoningEffortApplication {
  /** Flags (Claude, Copilot, Antigravity, Codex TUI), placed before `additionalArgs`. */
  cliArgs: string[];
  /**
   * OpenCode `#variant`. The adapter appends it to the model wherever the model
   * travels (the `-m` flag, or the OpenCode 2 inline config), because
   * `ExecutionPlanBuilder` only sees the flag.
   */
  modelSuffix?: string;
  /**
   * Antigravity: the model ID to launch with instead of the resolved one (a
   * suffixed ID replaced by its base ID). `ExecutionPlanBuilder` rewrites the
   * value of the `--model`/`-m` flag ctrlyoke passed; `_runtime.model` keeps the
   * model the user chose.
   */
  modelOverride?: string;
  /**
   * Qwen: keys for the per-launch system settings file.
   */
  systemSettings?: Record<string, unknown>;
  /**
   * Codex app-server: params for every `turn/start`. `CliExecutionRunner`
   * hands it to the headless control channel through
   * `HeadlessControlChannelContext.turnParams`.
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
