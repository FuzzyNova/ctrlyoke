import type { HarnessId } from "./DashboardConstants";

/** The model option shape persisted in `.ctrlyoke/capabilities.json`. */
export interface CapabilitiesModel {
  value: string;
  label: string;
  /** Shown under the label in dashboard pickers and in the option's tooltip. */
  description?: string;
  /**
   * The harness keeps this model out of its own default picker (Codex's
   * `model/list` `hidden` flag; Claude's pinned versions, which its picker
   * puts behind "More models"). It can still be selected; dashboard pickers
   * start it in their hidden section until the user unhides it.
   */
  hidden?: boolean;
  /**
   * Reasoning-effort levels this model accepts, as the harness reports them
   * (Codex `model/list` `supportedReasoningEfforts`, OpenCode model variants).
   * Absent means unknown: the harness's own list applies. An empty list means
   * the model offers no levels and every level is rejected (Antigravity models
   * whose IDs carry no effort suffix). Discovery that finds nothing leaves it absent.
   */
  reasoningEfforts?: string[];
  /** The level the harness runs this model at when none is asked for, where reported. */
  defaultReasoningEffort?: string;
}

/** The harness availability and model data persisted in capabilities.json. */
export interface CapabilitiesHarness {
  id: string;
  displayName: string;
  available: boolean;
  models: CapabilitiesModel[];
}

/** Cross-process contract written by the extension and read by the CLI and MCP server. */
export interface CapabilitiesFile {
  generatedAt: number;
  harnesses: CapabilitiesHarness[];
}
export type ModelReasoningEffort = Pick<
  CapabilitiesModel,
  "value" | "reasoningEfforts" | "defaultReasoningEffort"
>;

export type ModelReasoningEffortLookup = Readonly<
  Partial<Record<HarnessId, readonly ModelReasoningEffort[]>>
>;
