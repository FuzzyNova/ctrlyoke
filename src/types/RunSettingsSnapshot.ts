import type {
  ConditionPreset,
  ConditionPresetReference,
  EndCondition,
  ErrorBehavior,
  McpServerConfig,
  PreCondition,
  PriorContext,
  StepPreset,
  UserHookConfig,
  WorkflowUsageGuard,
  WorktreePresets,
} from "./CtrlYokeTypes";
import type {
  HarnessId,
  HeadlessApprovalPolicy,
  PermissionMode,
} from "./DashboardConstants";

/**
 * Field names of {@link RunSettingsSnapshot}: one per global setting the
 * workflow-level defaults are computed from (`populateSettingsDefaults`).
 */
export const RUN_SETTINGS_SNAPSHOT_FIELDS = {
  DEFAULT_HARNESS: "defaultHarness",
  MODEL_BY_HARNESS: "modelByHarness",
  ADDITIONAL_ARGS_BY_HARNESS: "additionalArgsByHarness",
  EXECUTION_MODE: "executionMode",
  DEFAULT_AGENT: "defaultAgent",
  DEFAULT_SKILLS: "defaultSkills",
  RESUME_SESSION: "resumeSession",
  MCP_SERVERS: "mcpServers",
  HOOKS: "hooks",
  CONDITION_PRESETS: "conditionPresets",
  DEFAULT_CONDITION_PRESETS: "defaultConditionPresets",
  DEFAULT_END_CONDITION: "defaultEndCondition",
  DEFAULT_PRE_CONDITION: "defaultPreCondition",
  WORKTREE_PRESETS: "worktreePresets",
  DEFAULT_WORKTREE_PRESETS: "defaultWorktreePresets",
  STEP_PRESETS: "stepPresets",
  DEFAULT_STEP_PRESETS: "defaultStepPresets",
  PRIOR_CONTEXT: "priorContext",
  ERROR_BEHAVIOR: "errorBehavior",
  USAGE_GUARD: "usageGuard",
  TOOL_PERMISSION_MODE: "toolPermissionMode",
  ALLOWED_TOOLS: "allowedTools",
  DENIED_TOOLS: "deniedTools",
  HEADLESS_APPROVALS: "headlessApprovals",
  HEADLESS_APPROVAL_TIMEOUT_SEC: "headlessApprovalTimeoutSec",
  MAX_STEPS: "maxSteps",
} as const;

const F = RUN_SETTINGS_SNAPSHOT_FIELDS;

/**
 * The snapshot fields `populateSettingsDefaults` fills into a workflow's
 * `toolPermissions`, each with the sub-field it fills.
 */
export const TOOL_PERMISSION_SNAPSHOT_FIELDS = {
  [F.TOOL_PERMISSION_MODE]: "mode",
  [F.ALLOWED_TOOLS]: "allowedTools",
  [F.DENIED_TOOLS]: "deniedTools",
  [F.HEADLESS_APPROVALS]: "headlessApprovals",
  [F.HEADLESS_APPROVAL_TIMEOUT_SEC]: "headlessApprovalTimeoutSec",
} as const;

/** A snapshot field seeded into `toolPermissions`. */
export type ToolPermissionSnapshotField =
  keyof typeof TOOL_PERMISSION_SNAPSHOT_FIELDS;

/**
 * The global settings a run tree's workflow-level defaults are computed from,
 * captured once when the root run's working file is created and stored in its
 * `_runtime.settingsSnapshot` (editable running sub-workflow settings plan,
 * decision 2). It holds the value of every read `populateSettingsDefaults`
 * makes, and it is plain JSON: a `null`/`undefined` setting means "none".
 *
 * `SettingsDefaultsSource` reads exactly these fields, so a new default
 * cannot be read without a field here.
 */
export interface RunSettingsSnapshot {
  /** The resolved default harness (`defaults.harness`, or the first installed one). */
  [F.DEFAULT_HARNESS]: HarnessId;
  /** The default model of every harness: a child can switch harness. */
  [F.MODEL_BY_HARNESS]: Record<HarnessId, string>;
  /** The default additional CLI arguments of every harness. */
  [F.ADDITIONAL_ARGS_BY_HARNESS]: Record<HarnessId, string>;
  [F.EXECUTION_MODE]: string;
  /** The default agent as stored (`""` means none). */
  [F.DEFAULT_AGENT]: string;
  [F.DEFAULT_SKILLS]: string[];
  [F.RESUME_SESSION]: boolean;
  [F.MCP_SERVERS]: (string | McpServerConfig)[];
  [F.HOOKS]: UserHookConfig[];
  /** The condition-preset library. */
  [F.CONDITION_PRESETS]: Record<string, ConditionPreset>;
  /** Names of the condition presets a new workflow is seeded with. */
  [F.DEFAULT_CONDITION_PRESETS]: string[];
  /** The default end condition as stored: a condition, a preset reference or none. */
  [F.DEFAULT_END_CONDITION]?: EndCondition | ConditionPresetReference | null;
  /** The default pre-condition as stored. */
  [F.DEFAULT_PRE_CONDITION]?: PreCondition | ConditionPresetReference | null;
  [F.WORKTREE_PRESETS]: WorktreePresets;
  /** Names of the worktree presets a new workflow is seeded with. */
  [F.DEFAULT_WORKTREE_PRESETS]: string[];
  [F.STEP_PRESETS]: Record<string, StepPreset>;
  /** Names of the step presets a new workflow is seeded with. */
  [F.DEFAULT_STEP_PRESETS]: string[];
  [F.PRIOR_CONTEXT]: PriorContext;
  [F.ERROR_BEHAVIOR]?: ErrorBehavior | null;
  [F.USAGE_GUARD]?: WorkflowUsageGuard | null;
  [F.TOOL_PERMISSION_MODE]: PermissionMode;
  [F.ALLOWED_TOOLS]: string[];
  [F.DENIED_TOOLS]: string[];
  /**
   * The headless approval policy and its timeout. Absent from a snapshot taken
   * before ctrlyoke seeded them; such a run reads current settings at launch.
   */
  [F.HEADLESS_APPROVALS]?: HeadlessApprovalPolicy;
  [F.HEADLESS_APPROVAL_TIMEOUT_SEC]?: number;
  /**
   * The step cap (`queue.maxSteps`, `-1` for unlimited). Absent from a
   * snapshot taken before ctrlyoke seeded it; such a run reads current
   * settings at each check.
   */
  [F.MAX_STEPS]?: number;
}

/** A field name of {@link RunSettingsSnapshot}. */
export type RunSettingsSnapshotField = keyof RunSettingsSnapshot;

/**
 * Where `populateSettingsDefaults` reads global settings from. Every read is
 * one snapshot field, so the live settings (`LiveSettingsSource`) and a stored
 * snapshot (`SnapshotSettingsSource`) answer the same questions and cannot
 * drift.
 */
export interface SettingsDefaultsSource {
  read<Field extends RunSettingsSnapshotField>(
    field: Field
  ): RunSettingsSnapshot[Field];
}
