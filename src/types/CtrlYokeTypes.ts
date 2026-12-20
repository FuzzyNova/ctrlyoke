import type { RunSettingsSnapshot } from "./RunSettingsSnapshot";
import type { ChildRunLevelSelection } from "../utils/ChildRunSelector";
import {
  EXECUTION_STATES,
  FINAL_STEP_PHASES,
  STEP_STATUS,
  STEP_TYPES,
  WORKFLOW_ATTEMPT_COMMANDS,
  ExecutionState,
  FinalStepPhase,
  StepStatus,
  type RunnerId,
  type PromptTerminalStatus,
  type WorkflowAttemptStatus,
  PRIOR_CONTEXT_KEYWORDS,
  PRIOR_CONTEXT_PARENT_KEY,
  type ErrorBehaviorAction,
  type ConditionAction,
  type CompareSource,
  type ScriptOperator,
  type HarnessId,
  type ExecutionMode,
  type HookEvent,
  type McpTransport,
  type FailureKind,
  type FailureSource,
  type AttemptCostConfidence,
  type AttemptCostNoteCode,
  type AttemptCostSource,
  type AttemptCostUnavailableReason,
  type WorkflowTokenCoverage,
  WORKTREE_MODES,
  WORKTREE_LIFECYCLE_OWNERS,
  WORKTREE_LIFECYCLE_STATES,
  WORKTREE_BRANCH_STATES,
  WORKTREE_DIRECTORY_STATES,
  WORKTREE_DIRECTORY_OUTCOMES,
  WORKTREE_EDIT_KINDS,
  WORKTREE_LANDING_OUTCOMES,
  WORKTREE_MERGE_OUTCOMES,
  WORKFLOW_LOCK_LOCALITIES,
  WORKTREE_SETUP_OUTCOMES,
  type WorktreeConfigOrigin,
  SCRIPT_VERDICT_OUTCOMES,
  WORKFLOW_VIEW_ADDRESS_KIND,
  type ParallelGroupAdmission,
  type WorkflowValidationWarningCode,
  type GuardrailStopCode,
  type RunEndReasonKind,
  type RunCancelCause,
  type RunWarningKind,
  type PauseReasonCode,
  type PriorContextDetail,
  type HeadlessApprovalPolicy,
  type SandboxMode,
  type SandboxRequest,
  type InlineCopySourceKind,
  type InlineCopyRequestSourceKind,
  type UnresolvableReferenceReason,
  type ConditionPresetUsedAs,
  type InlineExtractTrustScope,
  type WorkflowFileFormat,
} from "./DashboardConstants";
import type { ResolverWorkspaceFolder } from "../platform/WorkspaceRootResolver";
import type {
  ChildRunAddress,
  ChildRunPath,
  ChildRunPathEntry,
  SubWorkflowResult,
} from "./SubWorkflowTypes";
export type {
  HarnessId,
  HookEvent,
  McpTransport,
  FailureKind,
  FailureSource,
  AttemptCostConfidence,
  AttemptCostNoteCode,
  AttemptCostSource,
  AttemptCostUnavailableReason,
  WorkflowTokenCoverage,
  ParallelGroupAdmission,
};
import type { ToolPermissionMode } from "./ExecutionPropertyTypes";
export type { ToolPermissionMode };

/** Structured cause retained while a harness failure moves through the runtime. */
export interface FailureRecord {
  kind: FailureKind;
  message: string;
  source: FailureSource;
  detail?: {
    exitCode?: number;
    signal?: NodeJS.Signals;
    hookEvent?: string;
    errorType?: string;
  };
}

/**
 * Controls which prior prompt outputs are injected into the current prompt as context.
 *
 * - "all": Inject all previously-completed prompt outputs
 * - "previous": Inject only the immediately preceding prompt's output
 * - "none": Explicit no-op (same as omitting the field)
 * - number[]: Inject specific prompt outputs by 1-based prompt number (e.g., [1, 3])
 * - PreviousStepsPriorContext: Inject the last N outputs before this prompt
 *   (`{ previous: 3 }`), counted relative to the prompt so it survives reordering.
 * - PriorContextRunSource: Inject the complete, terminal timeline of a
 *   completed run in this workspace, selected by workflow and run number.
 *   Sources intentionally contain no path.
 * - ParentPriorContext: Inject output of the workflow that launched this one
 *   (`{ parent: previous }`), selected with a same-run selector.
 *
 * Context is injected as an XML block before the user's prompt text.
 * Note: When used with resumeSession:true, context may be duplicated — this is accepted behavior.
 */
export type PriorContext =
  | (typeof PRIOR_CONTEXT_KEYWORDS)[keyof typeof PRIOR_CONTEXT_KEYWORDS]
  | number[]
  | PreviousStepsPriorContext
  | PriorContextRunSource
  | ParentPriorContext;

/** The same-run selectors a {@link ParentPriorContext} applies to the parent's output. */
export type ParentPriorContextSelector =
  | (typeof PRIOR_CONTEXT_KEYWORDS)[keyof typeof PRIOR_CONTEXT_KEYWORDS]
  | number[]
  | PreviousStepsPriorContext;

/**
 * Output of the workflow that launched this one, as `$parent:previous` and
 * its siblings read it inline. `parent` takes the existing same-run selectors,
 * numbered in the parent's own steps. It never takes a run address or another
 * `{ parent }`: each level reads only its immediate parent.
 */
export interface ParentPriorContext {
  parent: ParentPriorContextSelector;
}

/** True when a prior-context value selects the parent workflow's output. */
export function isParentPriorContext(
  value: unknown
): value is ParentPriorContext {
  if (!value || Array.isArray(value) || typeof value !== "object") {
    return false;
  }
  const selector = (value as Record<string, unknown>)[PRIOR_CONTEXT_PARENT_KEY];
  if (typeof selector === "string") {
    return (Object.values(PRIOR_CONTEXT_KEYWORDS) as string[]).includes(
      selector
    );
  }
  if (Array.isArray(selector)) {
    return (
      selector.length > 0 &&
      selector.every((entry) => Number.isSafeInteger(entry) && entry >= 1)
    );
  }
  return (
    typeof selector === "object" &&
    selector !== null &&
    isPreviousStepsPriorContext(selector as PriorContext) &&
    Number.isSafeInteger((selector as PreviousStepsPriorContext).previous) &&
    (selector as PreviousStepsPriorContext).previous >= 1
  );
}

/**
 * A completed run in this workspace, as a person types it: `workflow` is a
 * lineage key, workflow name, or key slug, and `run` is the run's number or
 * `RunRef`. Without `run`, the lineage's latest completed run is used, so the
 * source follows new runs. Resolved to a `WorkflowRunAddress` at execution.
 */
export interface PriorContextRunSource {
  workflow: string;
  run?: number | RunRef;
}

/** True when a prior-context value selects another run's output. */
export function isPriorContextRunSource(
  value: unknown
): value is PriorContextRunSource {
  if (!value || Array.isArray(value) || typeof value !== "object") {
    return false;
  }
  const source = value as Record<string, unknown>;
  return (
    typeof source.workflow === "string" &&
    (source.run === undefined ||
      typeof source.run === "string" ||
      (typeof source.run === "number" &&
        Number.isSafeInteger(source.run) &&
        source.run >= 1))
  );
}

/**
 * The last `previous` earlier queue steps that produced output, oldest first.
 * Same "produced output" rule as the `"previous"` keyword, which is the
 * `previous: 1` case — steps with no output never count toward N.
 */
export interface PreviousStepsPriorContext {
  previous: number;
}

/** True when a prior-context value selects the last N outputs. */
export function isPreviousStepsPriorContext(
  value: PriorContext | undefined
): value is PreviousStepsPriorContext {
  return (
    !!value &&
    !Array.isArray(value) &&
    typeof value === "object" &&
    "previous" in value &&
    typeof value.previous === "number"
  );
}

/**
 * User-defined MCP server configuration for attaching external MCP servers to harness invocations.
 *
 * Supports two transport modes — exactly one of `command` or `url` must be set:
 * - **stdio** (`command`): Spawns a local process (e.g. `npx -y @scope/server`)
 * - **remote** (`url`): Connects to a hosted HTTP/SSE endpoint (e.g. `https://mcp.example.com`)
 */
export interface McpServerConfig {
  /** Unique server identifier */
  id: string;
  /**
   * Human-readable description, shown in the MCP manager UI. ctrlyoke-only
   * metadata — deliberately omitted by every harness export path so it never
   * leaks an unrecognized key into external tools' native config files.
   */
  description?: string;
  /** Command to run the MCP server process (stdio servers). Required when `url` is not set. */
  command?: string;
  /** Arguments to pass to the command (stdio servers only) */
  args?: string[];
  /** Environment variables for the server process (stdio servers only) */
  env?: Record<string, string>;
  /** Tools to auto-approve: true = all tools, string[] = specific tools */
  autoApprove?: boolean | string[];
  /** Remote endpoint URL (streamable-http or SSE servers). Required when `command` is not set. */
  url?: string;
  /** Transport protocol for remote servers. Defaults to "streamable-http". */
  transport?: McpTransport;
  /** HTTP headers to send with every request (remote servers only, e.g. Authorization) */
  headers?: Record<string, string>;
  /**
   * Tool names from this server to deny at execution time.
   * Use bare tool names without the `mcp__serverid__` prefix (e.g. `["append_step"]`).
   * Translated to each harness's MCP tool name and merged into its permission configuration.
   * Supported on harnesses that accept per-tool deny rules (e.g. Claude CLI `--disallowedTools`).
   */
  deniedTools?: string[];
}

/**
 * A user-defined hook to run alongside ctrlyoke's built-in hooks.
 */
export interface UserHookConfig {
  /** Logical hook event name. Unsupported events for the active harness are silently skipped. */
  event: HookEvent;
  /** Command to run. Resolved relative to workspace root if not absolute. */
  command: string;
  /** Environment map consumed by the hook process. */
  env?: Record<string, string>;
  /** Optional timeout in seconds (only respected by CLIs that support per-hook timeouts). */
  timeoutSec?: number;
}

/** Runtime-only hook launcher metadata prepared by the CLI execution planner. */
export interface PreparedUserHookConfig extends UserHookConfig {
  envFile?: string;
  envId?: string;
  bashCommand?: string;
  powershellCommand?: string;
}

/** Runtime metadata passed to OpenCode's hook plugin for scoped environments. */
export type OpenCodeUserHookConfig = PreparedUserHookConfig;

/**
 * Per-workflow/prompt tool permission overrides.
 * Follows three-tier precedence: prompt > workflow > global VS Code settings.
 * Only applies to CLI harnesses.
 */
export interface ToolPermissionsOverride {
  /** Permission mode override. Falls back to global if omitted. */
  mode?: ToolPermissionMode;
  /** Tool patterns to allow (used in custom mode). Uses Copilot CLI format — auto-converted for Claude/Qwen. */
  allowedTools?: string[];
  /** Tool patterns to deny (takes precedence over allow list). */
  deniedTools?: string[];
  /** Headless approval behavior when a harness requests human approval. */
  headlessApprovals?: HeadlessApprovalPolicy;
  /** Maximum time in seconds to wait for a headless approval response. */
  headlessApprovalTimeoutSec?: number;
}

export type { ErrorBehaviorAction };

/** Policy for internal errors in any step phase: pre-condition, prompt/harness, end-condition, or script execution. */
export interface ErrorBehavior {
  onError: ErrorBehaviorAction;
  maxRetries?: number;
  retryDelaySec?: number;
}

/**
 * Workflow-level worktree authoring. `true` is accepted at the input boundary
 * and normalized to the managed object form by PromptFileParser.
 */
export type WorktreeConfig =
  | false
  | true
  | string
  | ManagedWorktreeConfig
  | NamedWorktreeConfig
  | WorktreePresetReference;

/** The managed object form of a worktree selection. */
export interface ManagedWorktreeConfig {
  mode: typeof WORKTREE_MODES.MANAGED;
  merge?: boolean;
  keep?: boolean;
  base?: string;
  setup?: string;
}

/** The named object form of a worktree selection: one persistent worktree. */
export interface NamedWorktreeConfig {
  mode: typeof WORKTREE_MODES.NAMED;
  branch: string;
  directory?: string;
  base?: string;
  setup?: string;
}

/**
 * A reference to a preset in a `worktreePresets` map. It has no override
 * fields; it is resolved where the worktree is prepared, not at load.
 */
export interface WorktreePresetReference {
  use: string;
}

/** Settings defaults reuse the same shorthand/object forms as workflow worktree. */
export type WorktreeDefaultConfig = WorktreeConfig;
/** A worktree selection written out as an object (never a shorthand or reference). */
export type WorktreeObjectConfig = ManagedWorktreeConfig | NamedWorktreeConfig;
/** One worktree preset: the managed or the named object form, never a shorthand. */
export type WorktreePreset = WorktreeObjectConfig & { mcp?: boolean };
/** Author-defined worktree presets MCP agents may attach to appended steps. */
export type WorktreePresets = Record<string, WorktreePreset>;

/** Worktree settings plus the tier that supplied the value for one run. */
export interface WorktreeResolution {
  /** Absent means the working checkout is used. */
  config?: WorktreeObjectConfig;
  origin: WorktreeConfigOrigin;
}

/**
 * Shared execution properties for prompts, workflows, and runtime metadata.
 * Using this interface ensures consistency across all levels of the execution hierarchy.
 *
 * Precedence order:
 * 1. Prompt-level properties (highest priority)
 * 2. Workflow-level properties
 * 3. VS Code global settings (lowest priority/fallback)
 */
export interface ExecutionProperties {
  /** Harness/framework for execution (Copilot CLI, Claude CLI, Codex CLI, etc.) */
  harness?: HarnessId;

  /** AI model to use */
  model?: string;

  /**
   * Where this step runs.
   * - "interactive": live PTY/TUI — user can steer and answer questions
   * - "headless": background child process — output in the Output panel
   * - undefined: inherit from workflow, then settings (defaults.executionMode)
   *
   * Not nullable: there is no "no mode" state, so the tri-state null pattern
   * used by agent/skills/additionalArgs does not apply.
   */
  executionMode?: ExecutionMode;

  /**
   * Custom agent file (.agent.md).
   * - string: explicit agent override
   * - null: explicitly disable inherited agent
   * - undefined: inherit from workflow/settings
   */
  agent?: string | null;

  /**
   * Skills to attach (frontmatter-only progressive disclosure via <skillInstructions>).
   * - string[]: explicit skill selection
   * - null: explicitly disable inherited skills
   * - undefined: inherit from workflow/settings
   */
  skills?: string[] | null;

  /**
   * Secret environment-variable names granted to this step.
   * - string[]: explicit grant list
   * - null: explicitly disable inherited secret grants
   * - undefined: inherit from workflow/settings
   *
   * Inline !NAME references in the prompt remain authoritative grants even
   * when this array is explicitly cleared.
   */
  secrets?: string[] | null;

  /** Resume existing chat session (default: false, start new session) */
  resumeSession?: boolean;

  /**
   * MCP servers to attach for this prompt/workflow.
   * - string[]: server IDs (e.g., "ctrlyoke") or McpServerConfig objects
   * - null: explicitly disable inherited MCP servers
   * - undefined: inherit from workflow/settings
   *
   * Include "ctrlyoke" to let the harness append steps through ctrlyoke's MCP server (a dynamic workflow).
   */
  mcpServers?: (string | McpServerConfig)[] | null;

  /** Session ID for resuming CLI conversations */
  sessionId?: string | number;

  /** End condition validation
   * - EndCondition object: Run validation after prompt completion
   * - null: Explicitly disable workflow-level end condition for this prompt
   * - undefined: Inherit from workflow-level end condition (if configured)
   */
  endCondition?: EndCondition | ConditionPresetReference | null;

  /**
   * Pre-condition script gate that runs before the prompt.
   * - PreCondition object: Gate this prompt on a script check
   * - null: Explicitly disable workflow-level pre-condition for this prompt
   * - undefined: Inherit from workflow-level pre-condition (if configured)
   */
  preCondition?: PreCondition | ConditionPresetReference | null;

  /** Controls injection of prior prompt outputs into this prompt's text.
   *  See PriorContext type for valid values. Omitting the field = no injection. */
  priorContext?: PriorContext;
  priorContextDetail?: PriorContextDetail;

  /** Extra CLI flags appended to ctrlyoke's standard argument set.
   * ctrlyoke continues to manage model, permissions, workspace dirs, and session flags normally.
   * Tokens are injected before the tool permission args. Applies only to CLI harnesses.
   * Example: "--max-turns 10"
   *
   * - string: Use these additional args (overrides workflow and settings)
   * - null: Explicitly disable additional args (even if workflow/settings define some)
   * - undefined: Inherit from workflow, then settings
   */
  additionalArgs?: string | null;

  /**
   * Tool permission overrides for this prompt/workflow.
   * - object: Override tool permissions (mode, allowedTools, deniedTools)
   * - null: Explicitly disable inherited overrides (use harness local config)
   * - undefined: Inherit from workflow/settings
   */
  toolPermissions?: ToolPermissionsOverride | null;

  /**
   * Terminal-command containment.
   * - true: ctrlyoke turns the harness's sandbox on (strictness from sandboxMode)
   * - false: ctrlyoke turns the harness's sandbox off
   * - null: ctrlyoke passes no sandbox flags; the harness's own settings apply
   * - undefined: inherit from workflow/settings
   */
  sandbox?: SandboxRequest;

  /** How strict `sandbox: true` is. Undefined inherits from workflow/settings. */
  sandboxMode?: SandboxMode;

  /**
   * Reasoning effort requested from the harness.
   * - undefined: inherit from step → workflow → `defaults.reasoningEfforts[harness]`
   * - null (None): pass nothing so the harness decides
   * - string: request that reasoning level; `none` means no reasoning and is
   *   distinct from null
   */
  reasoningEffort?: string | null;

  /**
   * Internal-error policy for every phase of the step: pre-condition,
   * harness/prompt, end-condition, and script execution.
   * - object: override the workflow/settings policy
   * - null: explicitly disable inherited errorBehavior
   * - undefined: inherit from workflow/settings
   */
  errorBehavior?: ErrorBehavior | null;

  /**
   * User-defined hooks to run alongside ctrlyoke's completion-detection hooks.
   * Supported events vary by harness; unsupported events are silently ignored.
   * - undefined: inherit from workflow/settings
   * - null or []: explicitly no hooks
   * - [...]: per-event override from the tier below
   */
  hooks?: UserHookConfig[] | null;
}

/**
 * Schema-backed execution properties shared by workflows and prompt steps.
 * Parser normalization and working-file persistence both consume this list so
 * adding a property to ExecutionProperties cannot leave one path behind.
 */
export const EXECUTION_PROPERTY_KEYS = [
  "harness",
  "model",
  "executionMode",
  "agent",
  "skills",
  "secrets",
  "resumeSession",
  "mcpServers",
  "sessionId",
  "endCondition",
  "preCondition",
  "priorContext",
  "priorContextDetail",
  "additionalArgs",
  "toolPermissions",
  "sandbox",
  "sandboxMode",
  "reasoningEffort",
  "errorBehavior",
  "hooks",
] as const satisfies readonly (keyof ExecutionProperties)[];

export interface WorkflowUsageGuard {
  pauseAtPercentUsed: number;
  resumeAtReset?: boolean;
  /** Harnesses tried in order, for that dispatch only, instead of pausing. */
  fallbackHarnesses?: HarnessId[];
}

export interface PromptFile extends ExecutionProperties {
  /** Parser-only indication that the outermost source declared template metadata. */
  readonly outerTemplate?: boolean;
  /** Workflow definition schema version; omitted on hand-authored legacy files (format 1). */
  schemaVersion?: number;
  /**
   * Authored workflow display name (multi-step root `name`, or `.prompt.md`
   * frontmatter `name`). Only seeds a new lineage's descriptor `workflowName`;
   * the descriptor stays the sole runtime owner, so working files never store it.
   */
  name?: string;
  /** Maximum number of workflow steps for this run; omitted inherits settings. */
  maxSteps?: number;
  /**
   * Quota threshold for pausing at prompt step boundaries. Omitted uses
   * `defaults.usageGuard`; null turns the guard off over that default.
   */
  usageGuard?: WorkflowUsageGuard | null;
  /** Worktree selection authored at the workflow root. */
  worktree?: WorktreeConfig;
  /** External roots requested for this workflow, or null to disable access. */
  trustedExternalRoots?: string[] | null;
  /** Author-defined named condition presets available to MCP steps. */
  conditions?: Record<string, ConditionPreset>;
  /** Author-defined worktree presets MCP agents may queue lanes with (D14). */
  worktreePresets?: WorktreePresets;
  /** Named presets copied into the queue when used. */
  stepPresets?: Record<string, StepPreset>;
  prompt?: string;
  steps?: WorkflowStep[];
  /** Normalized flat-step topology for authored parallel groups. */
  parallelGroups?: ParallelGroupDefinition[];
  finalStep?: WorkflowStep;
  /**
   * Workflow-level variable defaults for `{{varName}}` substitution.
   * CLI `--var key=value` flags override these at runtime (highest precedence).
   * Substituted into: prompt text, model, additionalArgs, hook command/env,
   * preCondition script/env, endCondition script/env/retryPrompt/passRetryPrompt,
   * script-step script/env, and worktree setup commands — see `VarSubstitutor`.
   * Every script/condition process also receives each var as a
   * `CTRLYOKE_VAR_<KEY>` environment variable regardless of `{{varName}}` usage.
   */
  vars?: Record<string, string>;
}

/** A parsed workflow plus non-blocking schema warnings for authored unknown keys. */
export interface ParsedPromptFile extends PromptFile {
  warnings: WorkflowValidationWarning[];
}

/**
 * Runtime state for workflow-level finalStep execution.
 */
export interface FinalStepRuntimeState {
  phase: FinalStepPhase;
  loopCount: number;
  status?: StepStatus;
  /** Structured classification for the latest final-step failure. */
  failureKind?: FailureKind;
  /** Human-readable reason for the latest final-step failure. */
  failureMessage?: string;
  /** Source that detected the latest failure, when known. */
  failureSource?: import("./DashboardConstants").FailureSource;
  startedAt?: number;
  completedAt?: number;
  preCondition?: ConditionEvaluationSummary;
  endCondition?: ConditionEvaluationSummary;
}

/** Number of final-step passes represented by runtime state. */
export function getFinalStepPassCount(
  runtime: FinalStepRuntimeState | undefined
): number {
  if (!runtime) return 0;
  return runtime.phase === FINAL_STEP_PHASES.FINAL_STEP
    ? runtime.loopCount + 1
    : runtime.loopCount;
}

/**
 * Stable identity for a workflow lineage directory in run storage: `.runs/<workflowKey>/`.
 * A sanitized name plus creation timestamp, minted once by `WorkflowLineageRepository`
 * and never re-derived from a mutable file path. Opaque — always go through
 * `WorkflowPaths`/`WorkflowLineageRepository` to mint or validate one.
 */
export type WorkflowKey = string & { readonly __workflowKey: unique symbol };

/**
 * Stable identity for one promoted run directory in run storage: `.runs/<workflowKey>/run-<ts>/`.
 * The run directory name itself (`run-<UTC-ms-timestamp>`). Opaque — always go through
 * `WorkflowPaths`/`WorkflowLineageRepository` to mint or validate one.
 */
export type RunRef = string & { readonly __runRef: unique symbol };

export interface CoordinationParticipant {
  /** Server-assigned, stable for the lifetime of the lease. */
  participantId: string;
  kind: "ctrlyoke-step" | "external";
  /** True when ctrlyoke derived this identity rather than accepting it from the caller. */
  attested: boolean;
  label: string;
  via: "mcp" | "cli";
  address?: {
    workflowKey: WorkflowKey;
    runRef: RunRef;
    /** Child selector from the root run; absent for a top-level run (display and identity only). */
    child?: string;
    stepIndex?: number;
    stepName?: string;
    parallelGroupId?: string;
  };
  pid?: number;
  lastHeartbeat?: number;
  leaseExpiresAt?: number;
  /** Highest board sequence this participant has read notes up to; absent until its first read. */
  readCursor?: number;
  /** Sorted live participant IDs this participant was last shown; tool responses omit an unchanged list. */
  seenParticipants?: string;
}

export interface CoordinationEntry {
  /** Board format version (PersistedSchemaGuard); absent on entries written before versioning. */
  schemaVersion?: number;
  seq: number;
  at: string;
  kind: "note" | "claim" | "release" | "join" | "leave";
  /** Denormalized so readers can attribute entries after a participant is compacted away. */
  from: {
    participantId: string;
    label: string;
    /** Absent on entries written before participant kinds existed; resolve with `resolveCoordinationParticipantKind`. */
    kind?: CoordinationParticipant["kind"];
    attested: boolean;
    address?: CoordinationParticipant["address"];
  };
  /** Full lease record carried by join entries; absent on other entry kinds. */
  participant?: CoordinationParticipant;
  to?: string[];
  text?: string;
  paths?: string[];
  reason?: string;
  via: "mcp" | "cli";
}

/** Bounded execution-root coordination state projected to dashboard clients. */
export interface CoordinationScopeSnapshot {
  executionRoot: string;
  identity: string;
  /** Absolute path of this scope's `board.jsonl`, so the dashboard can offer to open the raw log. */
  boardPath: string;
  participants: CoordinationParticipant[];
  entries: CoordinationEntry[];
  claims: Array<{
    path: string;
    owner: Pick<
      CoordinationParticipant,
      "participantId" | "label" | "attested"
    >;
    reason?: string;
    claimedAtSequence: number;
  }>;
  attestationNotice: string;
}

/**
 * Where a copied inline workflow came from: a lineage (**Copy from existing…**)
 * or a workflow file as the step wrote its path (**Inline a copy**).
 */
export type InlineCopyProvenance =
  | {
      kind: Extract<InlineCopyRequestSourceKind, "lineage">;
      workflowKey: WorkflowKey;
    }
  | {
      kind: Extract<InlineCopyRequestSourceKind, "file">;
      /** The step's `workflow` path as written (workspace-relative, `/` separators). */
      path: string;
    };

/** The addresses that name a lineage's draft or one of its promoted runs. */
export type WorkflowLineageViewAddress =
  | { workflowKey: WorkflowKey; kind: typeof WORKFLOW_VIEW_ADDRESS_KIND.DRAFT }
  | {
      workflowKey: WorkflowKey;
      kind: typeof WORKFLOW_VIEW_ADDRESS_KIND.RUN;
      runRef: RunRef;
    };

/** One segment of an inline path: a carried `stepId` or `finalStep` at level 1, a positional key or `finalStep` below (I10). */
export type InlinePathSegment = string;

/** Segments from the base definition down to one inline definition (I10). */
export type InlinePath = readonly InlinePathSegment[];

/**
 * What the step editor held when **New inline workflow** was pressed: the
 * wrapper fields and the position the step editor targets. The wrapper is
 * written only by the first edit inside the new definition (lazy creation).
 */
export interface InlinePendingWrapper {
  wrapperFields: Pick<SubWorkflowStep, "name" | "color" | "enabled" | "onFail">;
  /** `afterIndex` is -1 for an empty parent queue, as for Add step. */
  placement:
    | { afterIndex: number }
    | { finalStep: true }
    | { replaceSegment: InlinePathSegment };
}

/**
 * A client's addressed view: the lineage's mutable draft, one promoted run, or
 * an in-memory projection of an inline definition inside either.
 */
export type InlineViewAddress = {
  /** Always `base.workflowKey`, so lineage-keyed UI keeps working. */
  workflowKey: WorkflowKey;
  kind: typeof WORKFLOW_VIEW_ADDRESS_KIND.INLINE;
  base: WorkflowLineageViewAddress;
  inlinePath: InlinePath;
  levels?: readonly ChildRunLevelSelection[];
};

export type WorkflowViewAddress =
  WorkflowLineageViewAddress | InlineViewAddress;

/** Addresses exactly one promoted run within a lineage. */
export interface WorkflowRunAddress {
  readonly child?: undefined;
  workflowKey: WorkflowKey;
  runRef: RunRef;
}

/** A per-lineage schedule interpreted in the host machine's local timezone. */
export interface WorkflowSchedule {
  /** Whether this schedule is active. */
  enabled: boolean;
  /** Exactly one local one-shot datetime or five-field cron expression. */
  trigger: { at: string } | { cron: string };
  /** Optional local end datetime for recurring cron schedules. */
  until?: string;
  /** Hostname that owns this schedule, captured when it is saved. */
  hostId: string;
  /**
   * The owning host's IANA time zone, recorded when the schedule is saved and
   * kept current by that host's scheduler. Other machines sharing a synced
   * state home evaluate the schedule in it; the owner itself always fires in
   * its own process zone. Absent on schedules saved before ctrlyoke 0.7.2.
   */
  timeZone?: string;
}

/** A reference a rebase had to leave as written, with where it sits. */
export interface UnresolvableReference {
  /** JSON pointer of the field holding it, from the rebased value's root. */
  readonly pointer: string;
  /** The reference token (or prompt/workflow path) exactly as written. */
  readonly reference: string;
  readonly reason: UnresolvableReferenceReason;
}

/** Which definition an inline copy was taken from. */
export type InlineCopySourceUsed =
  | {
      readonly kind: Extract<InlineCopySourceKind, "file">;
      readonly path: string;
    }
  | {
      readonly kind: Extract<InlineCopySourceKind, "head">;
      readonly workingFilePath: string;
      /** Absent when the head is the draft. */
      readonly runRef?: RunRef;
    };

/** What a confirmation must tell the user about an inline copy. */
export interface InlineCopyReport {
  readonly source: InlineCopySourceUsed;
  /** The file-level keys inline rejects that the source root held. */
  readonly droppedFileKeys: readonly string[];
  /**
   * The source's own `trustedExternalRoots` (`null`: an explicit "none"),
   * present only when it declared some. The copy inherits the parent's trust,
   * so its external references now need the parent's approval.
   */
  readonly droppedTrustedExternalRoots?: readonly string[] | null;
  /** Root keys left out because settings, not the author, supplied them. */
  readonly droppedDefaultedKeys: readonly string[];
  /**
   * True when the head had no `_runtime.settingsDefaultedKeys`, so
   * `droppedDefaultedKeys` are the keys equal to today's settings.
   */
  readonly defaultedKeysInferred: boolean;
  /** Variable names left out because the CLI's `--var` supplied them (names only, never values). */
  readonly excludedCliVars: readonly string[];
  /** Paths left as written because they have no valid spelling in the target. */
  readonly unresolvableReferences: readonly UnresolvableReference[];
}

/**
 * The external-root scope an extracted file carries: the parent's effective
 * `trustedExternalRoots`, never a broader one (I12).
 */
export type InlineExtractTrust =
  | { readonly scope: Extract<InlineExtractTrustScope, "inherit"> }
  | { readonly scope: Extract<InlineExtractTrustScope, "none"> }
  | {
      readonly scope: Extract<InlineExtractTrustScope, "restricted">;
      readonly roots: readonly string[];
    };

/** What the Extract to file confirmation must tell the user (I12). */
export interface InlineExtractReport {
  /** The new file, workspace-relative with `/` separators. */
  readonly filePath: string;
  readonly format: WorkflowFileFormat;
  /** The `workflow` value the wrapper step will hold, spelled as the parent resolves it. */
  readonly workflowReference: string;
  /**
   * Root keys written because the inline workflow inherited them from its
   * parent (execution keys, an addressed `priorContext`, `maxSteps`). Names
   * only: a value may be sensitive.
   */
  readonly addedKeys: readonly string[];
  /** Inherited variable names written because the inline root did not override them. */
  readonly addedVars: readonly string[];
  /** Root keys left out because settings filled them in rather than the parent's author. */
  readonly droppedDefaultedKeys: readonly string[];
  /**
   * True when the parent's working file has no `_runtime.settingsDefaultedKeys`,
   * so `droppedDefaultedKeys` are the keys equal to what settings supply today:
   * a guess, as for Copy.
   */
  readonly defaultedKeysInferred: boolean;
  /**
   * Parent variable names left out because the original file does not declare
   * them (a working file written before `--var` names were recorded).
   */
  readonly droppedVars: readonly string[];
  /** Parent variable names left out because the CLI's `--var` supplied them (names only, never values). */
  readonly excludedCliVars: readonly string[];
  readonly trust: InlineExtractTrust;
  /** Restricted roots with no decision under the new file's identity; it fails closed until approved. */
  readonly pendingExternalRoots: readonly string[];
  /** Secret grants the file declares that this workspace has not approved. */
  readonly unapprovedSecretGrants: readonly string[];
  /** False when the secret-grant check could not run, so `unapprovedSecretGrants` says nothing. */
  readonly secretGrantsChecked: boolean;
  /** Paths left as written because they have no valid spelling from the new file. */
  readonly unresolvableReferences: readonly UnresolvableReference[];
}

/**
 * Authoritative lineage metadata and allocation state, persisted at
 * `.runs/<workflowKey>/workflow.json` in run storage. `WorkflowLineageRepository` is the only writer.
 */
export interface WorkflowLineageDescriptor {
  schemaVersion: number;
  workflowKey: WorkflowKey;
  workflowName: string;
  /** Path to the source prompt file, if any (undefined for ephemeral/dashboard-created lineages). */
  originalFile?: string;
  /** True for internal lineages that should not appear in the recent-workflows list. */
  isSystemGenerated?: boolean;
  isFavorite: boolean;
  /** Per-lineage schedule; absent when this workflow has never been scheduled. */
  schedule?: WorkflowSchedule;
  /** Cached next schedule occurrence as epoch milliseconds. */
  scheduleNextRunAt?: number;
  /** Most recent scheduled run time as epoch milliseconds. */
  scheduleLastRunAt?: number;
  /** Most recent skipped occurrence while no host was running, in epoch milliseconds. */
  scheduleLastMissedAt?: number;
  createdAt: number;
  lastModifiedAt: number;
  /** Repairable hint, not the storage source of truth — validate against manifests before trusting. */
  latestRunRef?: RunRef;
  /** Source lineage when this workflow was created as a variant. Informational only. */
  sourceWorkflowKey?: WorkflowKey;
  /** Source run when this workflow was created from a promoted run. Informational only. */
  sourceRunRef?: RunRef;
  /** Source display name when this workflow was created as a variant. */
  sourceWorkflowName?: string;
  /** Time at which this workflow variant was created. */
  variantCreatedAt?: number;
  /** Origin details for a run imported from a ctrlyoke bundle. */
  importedFrom?: {
    kind: typeof import("./RunBundleTypes").RUN_IMPORT_SOURCE_KINDS.RUN_BUNDLE;
    provenance: {
      workflowKey: WorkflowKey;
      runRef: RunRef;
      runId: number;
      steps: Array<{
        stepIndex: number;
        harness?: string;
        model?: string;
        sessionId?: string;
      }>;
    };
    sourceRoot: string;
    exportedAt: string;
    exportedByVersion: string;
    bundleName: string;
  };
  /**
   * Test lineages of this (root) lineage's inline workflows (I4), keyed by
   * `inlinePathKey`. Written only by `WorkflowLineageRepository.resolveTestLineage`
   * under this descriptor's lock. Optional and additive.
   */
  testRunLineages?: { [inlinePathKey: string]: WorkflowKey };
  /**
   * Where each inline workflow of this lineage was copied from (I6), keyed by
   * `inlinePathKey`. Written only by
   * `WorkflowLineageRepository.setInlineCopySource` under this descriptor's
   * lock, without a `revision` bump. Optional and additive, like
   * `testRunLineages`; the source is never written into the authored
   * definition.
   */
  inlineCopySources?: { [inlinePathKey: string]: InlineCopyProvenance };
  /**
   * Back-link on a test lineage: the root lineage and the inline path (an
   * `inlinePathKey`) it tests. Never carries a client or projection identity.
   * A test lineage is not a child run of anything.
   */
  testRunOf?: { workflowKey: WorkflowKey; inlinePath: string };
  /** Monotonic; never decremented after deletion. */
  nextRunId: number;
  /**
   * The lineage's one mutable preparation target. Always `undefined` through phase 1 —
   * draft/rewind editing is introduced in phase 3.
   */
  pendingEdit?:
    | { kind: typeof WORKTREE_EDIT_KINDS.DRAFT }
    | {
        kind: typeof WORKTREE_EDIT_KINDS.REWIND;
        runRef: RunRef;
        fromStepIndex: number;
        baseDefinitionRevision: number;
      };
  /** Optimistic-concurrency counter for descriptor metadata/allocation changes. */
  revision: number;
}

/** Options for creating a draft in a new or already-known lineage. */
export interface WorkflowLineageCreationOptions {
  existingWorkflowKey?: WorkflowKey;
  isSystemGenerated?: boolean;
  /**
   * A Test run's launch (I4): the draft goes into the hidden test lineage the
   * root's `testRunLineages` names for this inline path, allocated on first
   * use.
   */
  testLineage?: TestLineageLaunch;
}

/** Where a Test run's lineage comes from, and how its launch reserves it. */
export interface TestLineageLaunch {
  /** The root lineage whose inline workflow is tested. */
  rootWorkflowKey: WorkflowKey;
  /** The `inlinePathKey` of the tested inline workflow. */
  inlinePathKey: string;
  /**
   * Whether the tested workflow's own load seeds the condition, worktree and
   * step preset catalogs from settings. A file workflow does; an inline one
   * inherits its parent's, as a real launch does. Omitted means it does.
   */
  seedsCatalogs?: boolean;
  /**
   * Takes the test lineage's start reservation (its runner lock). Called
   * after the lineage is resolved and before anything in it is touched;
   * throws when an older run still owns the lineage.
   */
  reserve(workspaceRoot: string, workflowKey: WorkflowKey): Promise<void>;
}

/**
 * Persisted worktree lifecycle metadata for a working file.
 *
 * This includes managed-worktree outcomes even while those fields are not
 * exposed by the authored workflow schema. Runtime persistence needs one
 * stable shape before the managed lifecycle is implemented.
 */
export interface WorkingFileWorktreeRuntime {
  schemaVersion: 1;
  mode: typeof WORKTREE_MODES.MANAGED | typeof WORKTREE_MODES.NAMED;
  origin: "created" | "discovered" | "recovered";
  branchName: string;
  /** The authored named-worktree `directory` this run used, when set. */
  directory?: string;
  previousBranch?: string;
  worktreePath: string;
  executionRoot: string;
  executionCheckoutRoot: string;
  sourceCheckoutRoot: string;
  namedWorkspaceRoots: ResolverWorkspaceFolder[];
  baseCommit: string;
  /** Recorded comparison base used for named-branch divergence, when known. */
  comparisonBaseLabel?: string;
  comparisonBaseCommit?: string;
  /** Number of files in the landed branch diff from baseCommit, when known. */
  changedFileCount?: number;
  /** Whether the named checkout had uncommitted changes at run start. */
  dirty?: boolean;
  /** Whether source checkout changes existed when the managed worktree was created. */
  sourceCheckoutDirty?: boolean;
  targetBranch?: string;
  lifecycleOwner: (typeof WORKTREE_LIFECYCLE_OWNERS)[keyof typeof WORKTREE_LIFECYCLE_OWNERS];
  lifecycleState: (typeof WORKTREE_LIFECYCLE_STATES)[keyof typeof WORKTREE_LIFECYCLE_STATES];
  setupOutcome?: (typeof WORKTREE_SETUP_OUTCOMES)[keyof typeof WORKTREE_SETUP_OUTCOMES];
  landingOutcome?: (typeof WORKTREE_LANDING_OUTCOMES)[keyof typeof WORKTREE_LANDING_OUTCOMES];
  mergeOutcome?: (typeof WORKTREE_MERGE_OUTCOMES)[keyof typeof WORKTREE_MERGE_OUTCOMES];
  directoryState: (typeof WORKTREE_DIRECTORY_STATES)[keyof typeof WORKTREE_DIRECTORY_STATES];
  branchState: (typeof WORKTREE_BRANCH_STATES)[keyof typeof WORKTREE_BRANCH_STATES];
  finalBranchTip?: string;
  conflictFiles?: string[];
  message?: string;
  updatedAt: number;
}

/** Persisted worktree fields safe to carry in run-list/history projections. */
export type WorktreeRunProjection = Pick<
  WorkingFileWorktreeRuntime,
  | "mode"
  | "branchName"
  | "directory"
  | "previousBranch"
  | "worktreePath"
  | "sourceCheckoutRoot"
  | "sourceCheckoutDirty"
  | "directoryState"
  | "landingOutcome"
  | "mergeOutcome"
> &
  Partial<
    Pick<
      WorkingFileWorktreeRuntime,
      | "baseCommit"
      | "changedFileCount"
      | "lifecycleState"
      | "branchState"
      | "comparisonBaseLabel"
      | "comparisonBaseCommit"
    >
  >;

/** Project the disk-authoritative runtime to fields safe for status/history views. */
export function projectWorktreeRuntime(
  worktree: WorkingFileWorktreeRuntime | undefined
): WorktreeRunProjection | undefined {
  if (!worktree) return undefined;
  return {
    mode: worktree.mode,
    branchName: worktree.branchName,
    ...(worktree.directory !== undefined
      ? { directory: worktree.directory }
      : {}),
    ...(worktree.previousBranch !== undefined
      ? { previousBranch: worktree.previousBranch }
      : {}),
    worktreePath: worktree.worktreePath,
    sourceCheckoutRoot: worktree.sourceCheckoutRoot,
    ...(worktree.sourceCheckoutDirty !== undefined
      ? { sourceCheckoutDirty: worktree.sourceCheckoutDirty }
      : {}),
    baseCommit: worktree.baseCommit,
    lifecycleState: worktree.lifecycleState,
    directoryState: worktree.directoryState,
    branchState: worktree.branchState,
    ...(worktree.landingOutcome
      ? { landingOutcome: worktree.landingOutcome }
      : {}),
    ...(worktree.mergeOutcome ? { mergeOutcome: worktree.mergeOutcome } : {}),
    ...(worktree.comparisonBaseLabel
      ? { comparisonBaseLabel: worktree.comparisonBaseLabel }
      : {}),
    ...(worktree.comparisonBaseCommit
      ? { comparisonBaseCommit: worktree.comparisonBaseCommit }
      : {}),
    ...(worktree.changedFileCount !== undefined
      ? { changedFileCount: worktree.changedFileCount }
      : {}),
  };
}

/** Partial lifecycle patch applied to persisted worktree runtime metadata. */
export type WorkingFileWorktreeRuntimePatch =
  Partial<WorkingFileWorktreeRuntime>;

/** Terminal result of a managed worktree settlement. */
export interface WorktreeCompletionResult {
  landingOutcome: (typeof WORKTREE_LANDING_OUTCOMES)[keyof typeof WORKTREE_LANDING_OUTCOMES];
  mergeOutcome?: (typeof WORKTREE_MERGE_OUTCOMES)[keyof typeof WORKTREE_MERGE_OUTCOMES];
  directoryOutcome: (typeof WORKTREE_DIRECTORY_OUTCOMES)[keyof typeof WORKTREE_DIRECTORY_OUTCOMES];
  branchState: (typeof WORKTREE_BRANCH_STATES)[keyof typeof WORKTREE_BRANCH_STATES];
  branchName: string;
  targetBranch?: string;
  conflictFiles?: string[];
  autoCommitted?: boolean;
  changedFileCount?: number;
  message?: string;
}

/**
 * The run bookkeeping a parsed workflow carries before its working file
 * exists: the CLI's `--var` names, which the loader moves into the working
 * file's `_runtime`.
 */
export interface PromptFileRuntime {
  cliVarNames?: string[];
}

/** A parsed workflow a host has tagged with run bookkeeping; never authored. */
export type PromptFileWithRuntime = PromptFile & {
  _runtime?: PromptFileRuntime;
};

/** The `--var` names recorded on a parsed workflow, if a host merged any. */
export function cliVarNamesOf(workflow: PromptFile): string[] | undefined {
  return (workflow as PromptFileWithRuntime)._runtime?.cliVarNames;
}

/**
 * Runtime metadata for working files (optional, not required for user-created files)
 * Tracks workflow execution state only - does NOT include execution properties
 * (those are tracked at workflow root and per-prompt _runtime)
 */
export interface WorkingFileRuntime extends PromptFileRuntime {
  /** Run-file format version (`PersistedSchemaGuard`); stamped on every write. */
  schemaVersion?: number;
  /** Latest persisted run activity, including edits such as appending steps. */
  lastActivityAt?: number;
  currentIndex: number;
  executionState: ExecutionState;
  /** Latest run-scoped token aggregate projected from timeline history. */
  tokenTotals?: WorkflowTokenTotals;
  /** Wall-clock timestamp when active execution timing began. */
  startTime?: number;
  /** Wall-clock timestamp when the current pause began. */
  pausedTime?: number;
  /** Accumulated time spent paused before the current pause, in milliseconds. */
  totalPausedDuration?: number;
  /** Wall-clock timestamp when execution reached a terminal state. */
  executionEndTime?: number;
  /** Structured reason when a run ended because an execution guardrail fired. */
  stopReason?: WorkflowStopReason;
  /** Why ctrlyoke itself paused the run; present only while PAUSING or PAUSED. */
  pauseReason?: WorkflowPauseReason;
  /**
   * Set when something other than the user cancelled the run (the host's
   * shutdown). Written once, after the cancel; the next ordinary runtime write
   * drops it, so it never outlives the stop it describes.
   */
  cancelCause?: RunCancelCause;
  /** Durable admission state for the currently executing parallel group. */
  activeParallelGroup?: ActiveParallelGroupRuntime;
  finalStep?: FinalStepRuntimeState;
  /**
   * Durable marker for an in-place, nonzero rewind. The full pre-rewind file is
   * kept beside the run until the continuation is committed or discarded.
   */
  pendingRewind?: {
    fromStepIndex: number;
    baseDefinitionRevision: number;
  };
  /** Disk-authoritative lifecycle metadata for a worktree-backed run. */
  worktree?: WorkingFileWorktreeRuntime;
  /** Durable notice when an inherited worktree default degraded to none. */
  worktreeNotice?: string;
  /**
   * Root properties whose value was backfilled from settings rather than
   * written by the author (sorted). An explicit write of a key removes it.
   * An inline child's inherited-values panel treats these as coming from
   * settings, not from the parent.
   */
  settingsDefaultedKeys?: string[];
  /**
   * The global settings the run tree's defaults are computed from, captured
   * once when the root run's working file is created. Root run files only: a
   * sub-workflow's `run.json` never holds one. Run bookkeeping, never part of
   * an authored copy or an extracted file.
   */
  settingsSnapshot?: RunSettingsSnapshot;
  /**
   * Names of `vars` whose value came from the CLI's `--var` rather than the
   * workflow's author (sorted). Run bookkeeping only: never part of an
   * authored copy or an extracted file.
   */
  cliVarNames?: string[];
  /** Provenance chain for a run materialized from an exported run bundle. */
  importedFrom?: {
    provenance: {
      workflowKey: WorkflowKey;
      runRef: RunRef;
      runId: number;
      steps: Array<{
        stepIndex: number;
        harness?: string;
        model?: string;
        sessionId?: string;
      }>;
    };
    exportedAt: string;
    exportedByVersion: string;
    sourceRoot: string;
    /** Why this imported copy is for history only and cannot be continued. */
    viewOnly?: { reason: string };
    /** Earlier origin carried by the bundle this run imported. */
    previous?: WorkingFileRuntime["importedFrom"];
  };
}

export interface ActiveParallelGroupRuntime {
  groupId: string;
  admission: ParallelGroupAdmission;
}

/** Pause-aware execution timing, as owned by WorkflowStateMachine and persisted on `_runtime`. */
export type ExecutionTiming = Pick<
  WorkingFileRuntime,
  "startTime" | "pausedTime" | "totalPausedDuration" | "executionEndTime"
>;

/**
 * Active execution time: wall-clock time since `startTime` minus every pause.
 * The clock freezes at `executionEndTime` once the run settles and otherwise
 * reads `now`. Returns 0 before the timer has started.
 */
export function computeActiveExecutionMs(
  timing: ExecutionTiming,
  now: number
): number {
  if (timing.startTime === undefined) {
    return 0;
  }
  const referenceTime = timing.executionEndTime ?? now;
  const activePauseDuration =
    timing.pausedTime !== undefined ? referenceTime - timing.pausedTime : 0;
  return (
    referenceTime -
    timing.startTime -
    (timing.totalPausedDuration ?? 0) -
    activePauseDuration
  );
}

/**
 * Active execution time of a persisted run whose clock is not advancing
 * (settled or paused). Returns `undefined` for a run that never started or is
 * still ticking, because a snapshot cannot say how long a live run has gone on.
 */
export function frozenActiveExecutionMs(
  timing: ExecutionTiming
): number | undefined {
  if (timing.startTime === undefined) {
    return undefined;
  }
  const frozenAt = timing.executionEndTime ?? timing.pausedTime;
  return frozenAt === undefined
    ? undefined
    : Math.max(0, computeActiveExecutionMs(timing, frozenAt));
}

/**
 * Runtime execution fields owned by WorkflowStateMachine.
 * PromptQueue projects these onto QueueState for consumers.
 */
export interface WorkflowRuntimeState {
  status: ExecutionState;
  stopped: boolean;
  startTime?: number;
  pausedTime?: number;
  totalPausedDuration: number;
  executionEndTime?: number;
  /** Structured reason when a run ended because an execution guardrail fired. */
  stopReason?: WorkflowStopReason;
  /** Why ctrlyoke itself paused the run; present only while PAUSING or PAUSED. */
  pauseReason?: WorkflowPauseReason;
}

/** Run-level execution guardrail stop details; thresholds use their native unit. */
export interface WorkflowStopReason {
  code: GuardrailStopCode;
  threshold: number;
  observed: number;
  unit: "steps" | "seconds";
  message: string;
}

/**
 * Why a run ended and what to do next. Derived from stored run state, so old
 * runs answer too; see `RunEndReasonDerivation`.
 */
export interface RunEndReason {
  kind: RunEndReasonKind;
  /** The failing step, as `--step` spells it (`3`, `final:2`, a lane path). */
  step?: string;
  /** The harness's own message, when there is one. */
  message?: string;
  /** Whether `continue` picks the run up with nothing to fix first. */
  resumable: boolean;
  /** ISO time a quota stop resets; present only when known. */
  resumeAt?: string;
  /** The exact resume command, or a short note on what to fix first. */
  nextCommand: string;
}

/** Something a completed run did that its author probably needs to know. */
export interface RunWarning {
  kind: RunWarningKind;
  /** One sentence, ready to print. */
  message: string;
  /** The step the warning is about, as `--step` spells it (`3`, `final:2`). */
  step?: string;
}

/**
 * Why ctrlyoke paused a run at a step boundary, as opposed to a user Pause.
 * Times are epoch milliseconds.
 */
export interface WorkflowPauseReason {
  code: PauseReasonCode;
  harnessId: string;
  windowLabel: string;
  percentUsed: number;
  threshold: number;
  /** When the quota window resets, if the harness reported it. */
  resetAt?: number;
  /** When ctrlyoke will resume the run on its own; absent when it won't. */
  resumeAt?: number;
  message: string;
}

export type WorkflowRuntimeCommand =
  import("./DashboardConstants").WorkflowRuntimeCommand;

export interface WorkflowRuntimeTransition {
  command: WorkflowRuntimeCommand;
  previous: WorkflowRuntimeState;
  current: WorkflowRuntimeState;
  timestampMs: number;
}

export type WorkflowAttemptTarget =
  | { kind: typeof FINAL_STEP_PHASES.QUEUE; stepIndex: number }
  | { kind: typeof FINAL_STEP_PHASES.FINAL_STEP; loopIndex: number };

export interface StepExecutionOutcome {
  target: WorkflowAttemptTarget;
  status: PromptTerminalStatus;
  failureReason?: string;
  /** False when a per-step continue policy resolved a failed attempt. */
  terminalFailure?: boolean;
  /**
   * A parallel member cancelled from outside the group (a lane whose child
   * run was stopped directly): its siblings keep running, and the group
   * stops the workflow once it joins instead of advancing without it.
   */
  stopsWorkflowAtJoin?: boolean;
}

export interface ParallelGroupOutcome {
  group: ParallelGroupDefinition;
  outcomes: StepExecutionOutcome[];
  settledCount: number;
  terminalFailure: boolean;
  paused: boolean;
  stopped: boolean;
}

export type { WorkflowAttemptStatus };

export interface WorkflowAttemptState {
  target: WorkflowAttemptTarget;
  attemptIndex: number;
  status: WorkflowAttemptStatus;
  /**
   * When the *whole-step* attempt began — i.e. before its pre-condition gate,
   * not when the harness prompt was sent. Use `promptStartedAt` to stamp
   * prompt-phase output.
   */
  startedAt: number;
  /**
   * When this attempt's prompt phase began, set once the harness prompt is
   * about to be sent. Distinct from `startedAt` because the attempt spans
   * pre-condition → prompt → end-condition: a pre-condition that runs for
   * minutes would otherwise back-date every prompt output entry to before the
   * pre-condition's own output, which sorts the prompt above the gate that
   * produced it. Undefined until the prompt phase starts.
   */
  promptStartedAt?: number;
  completedAt?: number;
  retryCount?: number;
  maxRetries?: number;
  failureReason?: string;
}

export type WorkflowAttemptCommand =
  (typeof WORKFLOW_ATTEMPT_COMMANDS)[keyof typeof WORKFLOW_ATTEMPT_COMMANDS];

export interface WorkflowAttemptTransition {
  command: WorkflowAttemptCommand;
  previous?: WorkflowAttemptState;
  current: WorkflowAttemptState;
  timestampMs: number;
}

/**
 * Working file format - same schema as PromptFile with optional runtime metadata.
 * Stored at `.runs/<workflowKey>/{draft,run-<ts>}/workflow.ctrlyoke.json` in run storage.
 */
export interface WorkingFile extends PromptFile {
  startedAt: number; // Timestamp when workflow started
  /**
   * Monotonic counter bumped in-memory by `PromptQueue` on every definition-changing
   * mutation (append/insert/replace/delete/reorder/property edit, or a rewind's suffix
   * edit — phase 3) and serialized by `WorkingFileManager`. Not bumped for pure runtime
   * persistence. Starts at 1; a promoted run restarts its own sequence at 1.
   * `OutputHistoryManager`/`TimelineRecorder` commit a `DEFINITION_REVISION_COMMITTED`
   * snapshot before a revision's first output and tag `CLI_OUTPUT_RECORDED` events with
   * the revision that produced them (revision 1 itself is not re-committed as an event —
   * the run's own `workflow.ctrlyoke.json`, written at promotion, already is that record).
   */
  definitionRevision: number;
  _runtime?: WorkingFileRuntime; // Optional runtime state (can be omitted for manual runs)
}

/** Discriminant type for workflow steps */
export type WorkflowStepType = (typeof STEP_TYPES)[keyof typeof STEP_TYPES];

/**
 * Display properties shared by every authored workflow step.
 *
 * These fields belong to the step itself rather than to either execution
 * property family, so prompt and script steps keep the same authored identity
 * when they are parsed, exported, or mutated.
 */
export interface StepDisplayProperties {
  /** Optional human-readable display label. */
  name?: string;
  /** When false, the step remains in the workflow but never executes. */
  enabled?: boolean;
  /** Optional authored identity colour in six-digit RGB hex form. */
  color?: string;
}

/**
 * A queue step that stays linked to a step preset of the definition it is
 * written in: `{ preset, params?, name?, enabled?, color? }`. It exists only
 * in files and in the raw values the read boundary has not expanded yet;
 * every reader after the boundary sees the expanded step with a
 * {@link PresetLink} (`src/types/StepPresetLinks.ts`).
 */
export interface StepPresetReference extends StepDisplayProperties {
  /** The step preset's name in the definition's `stepPresets` map. */
  preset: string;
  /** Values for the preset's declared params. */
  params?: Record<string, string>;
  /** A run file's stable step identity; a pending reference holds nothing else. */
  _runtime?: Pick<StepLifecycleRuntime, "stepId">;
}

/**
 * A single-step inline definition written as a reference: the reference plus
 * the root keys every single-step inline arm takes. It resolves against the
 * containing definition's map.
 */
export type StepPresetReferenceInlineDefinition = Omit<
  StepPresetReference,
  "_runtime"
> & {
  worktree?: WorktreeConfig;
} & Pick<PromptFile, "vars" | "maxSteps" | "usageGuard">;

/**
 * The marker an expanded linked step carries in memory and to the webview.
 * Never persisted on its own: the write boundary turns an unchanged linked
 * step back into its {@link StepPresetReference}.
 */
export interface PresetLink {
  preset: string;
  params?: Record<string, string>;
  /** `linkFingerprint` of the expansion's content fields. */
  fingerprint: string;
  /**
   * The display fields the expansion took from the preset. The write
   * boundary writes a display field on the reference only when the step's
   * value differs from this, so an untouched step keeps following the preset.
   */
  inherited?: StepDisplayProperties;
  /**
   * Why the reference could not be expanded (an unknown preset or an unusable
   * param). The step is then an unfinished placeholder.
   */
  unresolved?: string;
}

/** Whether a marker records a reference that could not be expanded. */
export function isUnresolvedPresetLink(link: unknown): boolean {
  return (
    typeof link === "object" &&
    link !== null &&
    typeof (link as PresetLink).unresolved === "string"
  );
}

/** The in-memory marker field every step kind may carry. */
export interface StepPresetLinkProperty {
  /** Set on a step expanded from a {@link StepPresetReference}. */
  presetLink?: PresetLink;
}

export interface PromptStep
  extends ExecutionProperties, StepDisplayProperties, StepPresetLinkProperty {
  /** Step type discriminant — defaults to "prompt" when absent */
  type?: typeof STEP_TYPES.PROMPT;
  prompt: string;
  sessionId?: string | number; // Session ID for resuming conversations (string session ID, or number = resume from that prompt index)
  _runtime?: PromptRuntimeMetadata; // Per-prompt runtime metadata
}

/**
 * Script step — runs a shell command with no AI harness interaction.
 * Shares _runtime with PromptRuntimeMetadata for startedAt/completedAt tracking.
 */
export interface ScriptStep
  extends ScriptProperties, StepDisplayProperties, StepPresetLinkProperty {
  type: typeof STEP_TYPES.SCRIPT;
  /** Execution mode for this script step; undefined inherits from settings. */
  executionMode?: ExecutionMode;
  /** Secret environment-variable names granted to this script step. */
  secrets?: string[] | null;
  /** Internal-error policy; undefined inherits the workflow policy. */
  errorBehavior?: ErrorBehavior | null;
  /** What to do when the script passes. Default: "continue". */
  onPass?: ScriptStepAction;
  /** What to do when the script fails. Default: "stopWorkflow". */
  onFail?: ScriptStepAction;
  /** Internal MCP provenance: env keys supplied as literal agent values. */
  mcpLiteralEnvKeys?: string[];
  _runtime?: PromptRuntimeMetadata; // Reuse for startedAt/completedAt/terminalStatus
}

/**
 * A script step whose check comes from an `any` preset in the workflow's
 * `conditions` map: `{ type: script, use, params? }`. The check fields
 * (script, env, comparison, onPass/onFail) are not allowed beside `use`; the
 * step fields stay on the step. Resolve it with `resolveScriptStepReference`
 * before reading a script from it.
 */
export interface ScriptStepReference
  extends
    StepDisplayProperties,
    StepPresetLinkProperty,
    Pick<ConditionPresetReference, "use" | "params"> {
  type: typeof STEP_TYPES.SCRIPT;
  executionMode?: ExecutionMode;
  secrets?: string[] | null;
  errorBehavior?: ErrorBehavior | null;
  /** Internal MCP provenance: param keys supplied as literal agent values. */
  mcpLiteralEnvKeys?: string[];
  _runtime?: PromptRuntimeMetadata;
}

/** A script step as authored: a full script or a preset reference. */
export type AuthoredScriptStep = ScriptStep | ScriptStepReference;

/**
 * The text that stands for a script step in a label or editor: its script, or
 * for a preset reference the preset name (`use`).
 */
export function getScriptStepLabelText(step: AuthoredScriptStep): string {
  return isScriptStepReference(step) ? step.use : step.script;
}

/**
 * What stands in for a script step's script where the full text is shown (a
 * history header, JSON output, an import preview). A preset reference has no
 * script of its own, so it reads `preset: <name>`.
 */
export function getScriptStepDisplayText(step: AuthoredScriptStep): string {
  return isScriptStepReference(step) ? `preset: ${step.use}` : step.script;
}

/** Whether a script step names a preset instead of carrying its own check. */
export function isScriptStepReference(
  step: AuthoredScriptStep
): step is ScriptStepReference {
  return typeof (step as ScriptStepReference).use === "string";
}

/** A step that executes another workflow as a child run. */
export interface SubWorkflowStep
  extends StepDisplayProperties, StepPresetLinkProperty {
  type: typeof STEP_TYPES.WORKFLOW;
  workflow: string | AuthoredInlineWorkflowDefinition;
  onFail?: ScriptStepAction;
  /**
   * Run files only: the snapshot of the file `workflow` names (never on an
   * inline wrapper). Written by ctrlyoke; authored input is refused.
   */
  resolvedWorkflow?: ResolvedWorkflowSnapshot;
  _runtime?: SubWorkflowRuntimeMetadata;
}

/** A file child's definition as its parent run recorded it (run files only). */
export interface ResolvedWorkflowSnapshot {
  /**
   * The file's definition in the inline-body (queue) shape, with stable inline
   * ids at every depth and the file-only root keys.
   */
  readonly definition: ResolvedWorkflowDefinition;
  /** The absolute path the launch read. */
  readonly sourcePath: string;
  /** sha256 (hex) of the bytes read. */
  readonly sourceHash: string;
  /** When the file was read (epoch ms). */
  readonly loadedAt: number;
}

/** A single prompt or script step authored inline as a child workflow. */
export type SingleStepInlineDefinition = (
  Omit<PromptStep, "_runtime"> | Omit<ScriptStep, "_runtime">
) & {
  worktree?: WorktreeConfig;
} & Pick<
    PromptFile,
    | "vars"
    | "maxSteps"
    | "usageGuard"
    | "conditions"
    | "worktreePresets"
    | "stepPresets"
  >;

/**
 * A workflow step authored as the inline definition itself
 * (`workflow: { type: workflow, workflow: … }`): the nested value is a file
 * path or another inline definition.
 */
export type WorkflowStepInlineDefinition = Omit<SubWorkflowStep, "_runtime"> & {
  worktree?: WorktreeConfig;
} & Pick<
    PromptFile,
    | "vars"
    | "maxSteps"
    | "usageGuard"
    | "conditions"
    | "worktreePresets"
    | "stepPresets"
  >;

/** An authored workflow, retaining parallel containers rather than runtime topology. */
export type MultiStepInlineDefinition = Omit<
  PromptFile,
  | "schemaVersion"
  | "trustedExternalRoots"
  | "prompt"
  | "steps"
  | "parallelGroups"
  | "finalStep"
> &
  (
    | {
        steps: import("../core/ParallelGroupTopology").ResolvedParallelItem[];
        finalStep?: WorkflowStep;
      }
    | {
        steps?: import("../core/ParallelGroupTopology").ResolvedParallelItem[];
        finalStep: WorkflowStep;
      }
  );

/** An authored queue definition plus the root keys a file keeps and an inline body may not. */
export type ResolvedWorkflowDefinition = MultiStepInlineDefinition & {
  /** Preserve an explicitly empty file topology; nonempty groups use parallel items. */
  readonly parallelGroups?: [];
  readonly trustedExternalRoots?: string[] | null;
};

export type AuthoredInlineWorkflowDefinition =
  | SingleStepInlineDefinition
  | WorkflowStepInlineDefinition
  | MultiStepInlineDefinition;

/** Compatibility name for existing consumers of the authored definition. */
export type InlineSubWorkflowDefinition = AuthoredInlineWorkflowDefinition;

export function isMultiStepInlineDefinition(
  value: InlineSubWorkflowDefinition
): value is MultiStepInlineDefinition {
  return "steps" in value || "finalStep" in value;
}

export function isWorkflowStepInlineDefinition(
  value: InlineSubWorkflowDefinition
): value is WorkflowStepInlineDefinition {
  return (
    !isMultiStepInlineDefinition(value) && value.type === STEP_TYPES.WORKFLOW
  );
}

/** A single prompt or script step, the shapes the step editor can open. */
export function isSingleStepInlineDefinition(
  value: InlineSubWorkflowDefinition
): value is SingleStepInlineDefinition {
  return (
    !isMultiStepInlineDefinition(value) &&
    !isWorkflowStepInlineDefinition(value)
  );
}

/** The step kinds an inline sub-workflow definition can wrap (D13). */
export type InlineSubWorkflowStepKind =
  typeof STEP_TYPES.PROMPT | typeof STEP_TYPES.SCRIPT;

export interface ChildRunRecord {
  attempt: number;
  resolvedWorkflowPath?: string;
}

/** Runtime link to the child run launched by a sub-workflow step. */
export interface SubWorkflowRuntimeMetadata extends StepLifecycleRuntime {
  childRun?: ChildRunRecord;
  childRunsByPass?: Record<string, ChildRunRecord>;
  resolvedWorkflowPath?: string;
}

function hasNonEmptyText(value: unknown): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

/**
 * Why a `workflow` value that is not a path is not an inline sub-workflow
 * definition (D13), or `undefined` when it is one. An inline definition is a
 * prompt step with non-empty `prompt` text, a script step with a non-empty
 * `script`, a workflow step whose own `workflow` is a non-empty path or an
 * inline definition, or a queue (`steps`/`finalStep`); anything else (`null`,
 * `{}`, `{ name }`) would otherwise fail only when the child loads. The single
 * source of the shape rule and its messages for the parser, the dashboard
 * sanitizer and run continuation.
 */
export function describeInvalidInlineSubWorkflowDefinition(
  value: unknown
): string | undefined {
  return describeInvalidInlineDefinitionAt(value, new Set());
}

function describeInvalidInlineDefinitionAt(
  value: unknown,
  ancestors: Set<object>
): string | undefined {
  // An aliased YAML anchor can make a document cyclic.
  if (typeof value === "object" && value !== null && ancestors.has(value)) {
    return "Inline workflow definition cannot contain itself";
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return "A workflow step needs a workflow file path or an inline definition (a workflow with steps or a finalStep, or a single prompt, script or workflow step)";
  }
  if ("_runtime" in value) {
    return "Inline workflow definition cannot contain _runtime";
  }
  // A single step linked to a preset, before or after the read boundary
  // expands it. An unresolved one expands to an unfinished placeholder.
  if (
    typeof (value as { preset?: unknown }).preset === "string" ||
    isUnresolvedPresetLink((value as StepPresetLinkProperty).presetLink)
  ) {
    return undefined;
  }
  const candidate = value as {
    type?: unknown;
    prompt?: unknown;
    script?: unknown;
    use?: unknown;
  };
  if ("steps" in candidate || "finalStep" in candidate) {
    return (!("steps" in candidate) || Array.isArray(candidate.steps)) &&
      (!("finalStep" in candidate) ||
        (candidate.finalStep !== null &&
          typeof candidate.finalStep === "object" &&
          !Array.isArray(candidate.finalStep)))
      ? undefined
      : "Inline workflow steps must be an array and finalStep must be an object";
  }
  if ("parallel" in candidate) {
    return "Inline workflow definition cannot be a bare parallel group; put the group inside steps";
  }
  if (candidate.type === STEP_TYPES.WORKFLOW) {
    const nested = (candidate as { workflow?: unknown }).workflow;
    return typeof nested === "string"
      ? hasNonEmptyText(nested)
        ? undefined
        : "Inline workflow definition's workflow step needs a non-empty workflow path"
      : describeInvalidInlineDefinitionAt(
          nested,
          new Set(ancestors).add(value)
        );
  }
  if (candidate.type === STEP_TYPES.SCRIPT) {
    return hasNonEmptyText(candidate.script) || hasNonEmptyText(candidate.use)
      ? undefined
      : "Inline workflow definition's script step needs a non-empty script";
  }
  if (candidate.type === undefined || candidate.type === STEP_TYPES.PROMPT) {
    return hasNonEmptyText(candidate.prompt)
      ? undefined
      : "Inline workflow definition needs steps or a finalStep, or a step with non-empty prompt text, or type: script with a script";
  }
  return `Inline workflow definition cannot be type ${JSON.stringify(candidate.type)}; use steps or a finalStep, or a prompt, script or workflow step`;
}

/** Type guard for an inline sub-workflow definition. */
export function isInlineSubWorkflowDefinition(
  value: unknown
): value is InlineSubWorkflowDefinition {
  return describeInvalidInlineSubWorkflowDefinition(value) === undefined;
}

/**
 * True when an inline sub-workflow definition's `sessionId` would name a
 * parent-run session (a step number or `finalStep`), which the child run
 * cannot reach (D13). A session GUID crosses the boundary.
 */
export function isParentRunSessionId(value: unknown): boolean {
  return typeof value === "number" || value === FINAL_STEP_PHASES.FINAL_STEP;
}

/**
 * True when an inline sub-workflow definition's `priorContext` would select
 * parent-run steps: a step-number list, `{ previous: N }`, or a relative
 * keyword (D13). `none`, `null` and a run address cross the boundary.
 */
export function isParentRunPriorContext(value: unknown): boolean {
  return (
    Array.isArray(value) ||
    value === PRIOR_CONTEXT_KEYWORDS.ALL ||
    value === PRIOR_CONTEXT_KEYWORDS.PREVIOUS ||
    value === PRIOR_CONTEXT_KEYWORDS.FINAL_STEP_ALL ||
    value === PRIOR_CONTEXT_KEYWORDS.FINAL_STEP_PREVIOUS ||
    (value !== null && typeof value === "object" && "previous" in value)
  );
}

/** A reusable queue step copied into a workflow when used. */
export interface StepPreset {
  description?: string;
  params?: Record<
    string,
    {
      type?: "text" | "file" | "directory" | "select";
      description?: string;
      default?: string;
      options?: string[];
      multiline?: boolean;
    }
  >;
  mcp?: boolean;
  conditions?: Record<string, ConditionPreset>;
  step: WorkflowStep;
}

/** Union type for all workflow steps */
export type WorkflowStep =
  PromptStep | ScriptStep | ScriptStepReference | SubWorkflowStep;

/**
 * Normalized topology for one authored `parallel:` item.
 * Indices are inclusive and refer to the flat `PromptFile.steps` array.
 */
export interface ParallelGroupDefinition {
  id: string;
  startIndex: number;
  endIndex: number;
  failFast: boolean;
}

/** Type guard: returns true if the step is a ScriptStep */
export function isScriptStep<T extends object>(
  step: T
): step is Extract<T, { type: typeof STEP_TYPES.SCRIPT }> {
  return "type" in step && step.type === STEP_TYPES.SCRIPT;
}

/** Type guard: returns true if the step is a SubWorkflowStep. */
export function isSubWorkflowStep<T extends object>(
  step: T
): step is Extract<T, { type: typeof STEP_TYPES.WORKFLOW }> {
  return "type" in step && step.type === STEP_TYPES.WORKFLOW;
}

/** Return the authored step kind, treating an omitted discriminator as prompt. */
export function getStepType<T extends object>(step: T): WorkflowStepType {
  return (("type" in step ? step.type : undefined) ??
    STEP_TYPES.PROMPT) as WorkflowStepType;
}

/** Type guard for prompt steps, including legacy steps without a discriminator. */
export function isPromptStep<T extends object>(
  step: T
): step is
  | Extract<T, { type?: typeof STEP_TYPES.PROMPT }>
  | Extract<T, { type?: undefined }> {
  return (
    !("type" in step) ||
    step.type === undefined ||
    step.type === STEP_TYPES.PROMPT
  );
}

/** Prompt and script steps carry the shared execution-property contract. */
export function isExecutionStep(
  step: WorkflowStep
): step is PromptStep | ScriptStep {
  return isPromptStep(step) || isScriptStep(step);
}

/** Return prompt execution metadata where present; workflow steps have lifecycle metadata only. */
export function getExecutionRuntime(
  step:
    | {
        type?: string;
        _runtime?: PromptRuntimeMetadata | SubWorkflowRuntimeMetadata;
      }
    | undefined
): PromptRuntimeMetadata | undefined {
  if (
    !step ||
    (step.type !== undefined &&
      step.type !== STEP_TYPES.PROMPT &&
      step.type !== STEP_TYPES.SCRIPT)
  ) {
    return undefined;
  }
  return step._runtime as PromptRuntimeMetadata | undefined;
}

/** Return lifecycle timestamps for any queue step, including workflow steps. */
export function getStepLifecycleRuntime(
  step: { _runtime?: StepLifecycleRuntime } | undefined
): StepLifecycleRuntime | undefined {
  return step?._runtime;
}

/**
 * Return the content an authored workflow step carries: the prompt, the script,
 * or a sub-workflow's path (an inline child's inner prompt or script). This is
 * content, never a label: editors write it back as the step's `workflow` path,
 * so use `getSubWorkflowDisplayName` for display.
 */
export function getWorkflowStepText(step: WorkflowStep): string {
  if (isPromptStep(step)) return step.prompt;
  if (isScriptStep(step)) return getScriptStepLabelText(step);
  if (typeof step.workflow === "string") return step.workflow;
  return getInlineDefinitionText(step.workflow);
}

function getInlineDefinitionText(
  definition: InlineSubWorkflowDefinition
): string {
  if (isMultiStepInlineDefinition(definition))
    return definition.name ?? "Inline workflow";
  if (isWorkflowStepInlineDefinition(definition)) {
    if (definition.name !== undefined) return definition.name;
    return typeof definition.workflow === "string"
      ? definition.workflow
      : getInlineDefinitionText(definition.workflow);
  }
  return isPromptStep(definition)
    ? definition.prompt
    : getScriptStepLabelText(definition);
}

/** Display a child by its authored name, or the inner prompt/script text. */
export function getSubWorkflowDisplayName(step: SubWorkflowStep): string {
  return step.name || getWorkflowStepText(step);
}

/** Fail at runtime when an exhaustive discriminated union gains an unhandled case. */
export function assertNever(value: never, context?: string): never {
  throw new Error(
    `Unexpected value${context ? ` in ${context}` : ""}: ${String(value)}`
  );
}

/**
 * True when a workflow has something to execute. A `finalStep` counts as a
 * step: a final-step-only workflow (empty `steps`, orchestrating `finalStep`)
 * is a valid, supported shape — the final step appends the queue at runtime via
 * `append_step`. See the Spec-Driven Loop template. Anything that
 * gates loading, validation, or execution on "does this workflow have work"
 * must use this rather than checking `steps.length` alone.
 */
export function hasExecutableSteps(workflow: {
  steps?: WorkflowStep[] | null;
  finalStep?: WorkflowStep | null;
}): boolean {
  return Boolean(workflow.steps?.length) || Boolean(workflow.finalStep);
}

function isBlankText(value: unknown): boolean {
  return typeof value !== "string" || value.trim().length === 0;
}

/**
 * True for a prompt step with no prompt text, or an inline script step (no
 * `use`) with no script text. A script reference, a workflow step and
 * anything else is never empty: an empty `use` is a broken reference, not an
 * unfinished step. Ignores `enabled`; see {@link isUnfinishedStep}. Accepts
 * raw authored data as well as typed steps, so the parser, the engine and the
 * webview share one test.
 */
export function isEmptyStep(step: unknown): boolean {
  return emptyStepField(step) !== undefined;
}

/** Which text field of an empty step is blank (`prompt` or `script`), or undefined when the step is not empty. */
export function emptyStepField(
  step: unknown
): typeof STEP_TYPES.PROMPT | typeof STEP_TYPES.SCRIPT | undefined {
  if (typeof step !== "object" || step === null || Array.isArray(step)) {
    return undefined;
  }
  const record = step as Record<string, unknown>;
  switch (record.type ?? STEP_TYPES.PROMPT) {
    case STEP_TYPES.PROMPT:
      return isBlankText(record.prompt) ? STEP_TYPES.PROMPT : undefined;
    case STEP_TYPES.SCRIPT:
      return !Object.prototype.hasOwnProperty.call(record, "use") &&
        isBlankText(record.script)
        ? STEP_TYPES.SCRIPT
        : undefined;
    default:
      return undefined;
  }
}

/** An empty step that is enabled, so the workflow cannot run until it is written or disabled. */
export function isUnfinishedStep(step: unknown): boolean {
  return isEmptyStep(step) && (step as { enabled?: unknown }).enabled !== false;
}

/**
 * Why a step linked to a step preset could not be expanded (an unknown preset
 * or an unusable param), or undefined for any other step.
 */
export function unresolvedPresetReason(step: unknown): string | undefined {
  if (typeof step !== "object" || step === null) return undefined;
  const link = (step as StepPresetLinkProperty).presetLink;
  return isUnresolvedPresetLink(link) ? link?.unresolved : undefined;
}

/** One unfinished pending step: its label and, for an unresolved reference, why. */
export interface UnfinishedStepEntry {
  label: string;
  /** Set when the step is a step preset reference that could not be expanded. */
  unresolvedReason?: string;
}

function findUnfinishedPendingEntries(
  steps: readonly unknown[],
  finalStep?: unknown
): UnfinishedStepEntry[] {
  const isPending = (step: unknown): boolean => {
    const runtime = (step as { _runtime?: { completedAt?: unknown } } | null)
      ?._runtime;
    return runtime?.completedAt === undefined;
  };
  const entry = (step: unknown, index: number | undefined) => {
    const unresolvedReason = unresolvedPresetReason(step);
    return {
      label: emptyStepLabel(index),
      ...(unresolvedReason !== undefined ? { unresolvedReason } : {}),
    };
  };
  const entries: UnfinishedStepEntry[] = [];
  steps.forEach((step, index) => {
    if (isUnfinishedStep(step) && isPending(step)) {
      entries.push(entry(step, index));
    }
  });
  if (finalStep && isUnfinishedStep(finalStep)) {
    entries.push(entry(finalStep, undefined));
  }
  return entries;
}

/**
 * The enabled, still-pending steps that have no text, as the labels a message
 * names: `Step 3` (1-based, flat queue position, as the steps panel numbers
 * them) and `Final step`. A step that has already finished or was skipped
 * (`_runtime.completedAt`) is never counted, and neither is a disabled one.
 * The final step counts whenever it is empty and enabled: it runs on every
 * pass, so an earlier pass finishing says nothing about the text it has now.
 * Starting or resuming a run refuses while this is non-empty.
 */
export function findUnfinishedPendingSteps(
  steps: readonly unknown[],
  finalStep?: unknown
): string[] {
  return findUnfinishedPendingEntries(steps, finalStep).map(
    (entry) => entry.label
  );
}

/** `Step 3` or `Final step`: how a message names a step by its flat 1-based position (`undefined` = the final step). */
export function emptyStepLabel(queueIndex: number | undefined): string {
  return queueIndex === undefined || queueIndex < 0
    ? "Final step"
    : `Step ${queueIndex + 1}`;
}

/**
 * What a run, dry run or editor says about one unfinished step. A step linked
 * to a step preset that cannot be used says why instead of calling itself empty.
 */
export function describeEmptyStep(label: string, step?: unknown): string {
  const reason = unresolvedPresetReason(step);
  return reason === undefined
    ? `${label} is empty, so it can't run until it is written or disabled`
    : `${label} can't run: ${reason}`;
}

/**
 * The refusal for a run that would start or resume with unfinished steps
 * (naming each, and why for an unresolved step preset reference), or undefined
 * when every enabled pending step has text.
 */
export function unfinishedStepsRefusal(
  steps: readonly unknown[],
  finalStep?: unknown
): string | undefined {
  const entries = findUnfinishedPendingEntries(steps, finalStep);
  if (entries.length === 0) return undefined;
  const many = entries.length > 1;
  if (entries.some((entry) => entry.unresolvedReason !== undefined)) {
    const parts = entries.map((entry) =>
      entry.unresolvedReason === undefined
        ? `${entry.label} is empty`
        : `${entry.label} can't be used: ${entry.unresolvedReason.replace(/\.$/, "")}`
    );
    return `${parts.join("; ")}, so this workflow can't run until ${many ? "they are" : "it is"} fixed, disabled or deleted`;
  }
  const labels = entries.map((entry) => entry.label);
  const list = many
    ? `${labels.slice(0, -1).join(", ")} and ${labels[labels.length - 1]}`
    : (labels[0] ?? "");
  return `${list} ${many ? "are" : "is"} empty, so this workflow can't run until ${many ? "they are" : "it is"} written, disabled or deleted`;
}

/**
 * Script execution output captured from a ScriptStep run.
 * Stored in PromptRuntimeMetadata to enable priorContext injection for script steps.
 */
export interface ScriptRuntimeOutput {
  /** The script command that was run */
  command: string;
  stdout: string;
  stderr: string;
  exitCode?: number;
}

/** Durable metadata for a settled child workflow run. */
export type SubWorkflowOutput = {
  resolvedWorkflowPath?: string;
  /**
   * The child's path relative to the run that records the event. Absent when
   * the step failed before a child run existed (an unresolvable path, a
   * cycle, a bad inline definition, a refused launch): the event then records
   * only the outcome and its `failureMessage`. Read tolerantly.
   */
  child?: ChildRunPathEntry;
  /** Queue steps in the child definition at settlement (excludes finalStep). */
  stepCount?: number;
  outcome: Omit<SubWorkflowResult, "worktree" | "ranWith">;
  worktree?: SubWorkflowResult["worktree"];
  /** Optional and read tolerantly: older events omit it (no format bump). */
  ranWith?: SubWorkflowResult["ranWith"];
};

export interface ScriptVerdict {
  compareSource: CompareSource;
  /** The comparison the author configured. Never inferred from the output. */
  operator: ScriptOperator;
  expected?: string;
  actual: string;
  exitCode?: number;
  outcome: (typeof SCRIPT_VERDICT_OUTCOMES)[keyof typeof SCRIPT_VERDICT_OUTCOMES];
  action: ConditionAction;
  actionDetail?: string;
  durationMs: number;
  timedOut?: boolean;
  error?: string;
}

/** Default expectation shown when a script comparison omits `expected`. */
export const DEFAULT_SCRIPT_VERDICT_EXPECTED_TEXT =
  "exit code 0 (no `expected` set)";

/**
 * The latest evaluation details retained for the automation result projection.
 * The action is populated for pre-conditions, where it explains a gate decision.
 */
export interface ConditionEvaluationSummary {
  passed: boolean;
  /** True when execution never reached this condition phase. */
  skipped?: boolean;
  action?: ConditionAction;
  script: string;
  expected?: string;
  compareSource?: CompareSource;
  operator?: ScriptOperator;
  actual: string;
  stdout: string;
  stderr: string;
  exitCode?: number;
  durationMs: number;
  error?: string;
  /** Evaluator could not run. */
  errored?: boolean;
  /** Evaluator timed out. */
  timedOut?: boolean;
}

/**
 * Per-prompt runtime execution metadata.
 * Tracks execution state for individual prompts within a workflow.
 */
export interface StepLifecycleRuntime {
  /** Stable identity for this queue step within its run. */
  stepId?: string;
  /** Timestamp when the executor claimed this step for dispatch. */
  startedAt?: number;
  /** Timestamp when this prompt completed, for any terminal state. */
  completedAt?: number;
  /** Terminal state of this prompt. */
  terminalStatus?: PromptTerminalStatus;
  /** Completed prompt duration in seconds. */
  elapsed?: number;
  /** Human-readable message describing the last harness/session failure. */
  failureMessage?: string;
  /** Structured runtime failure classification for this step. */
  failureKind?: FailureKind;
  /** Preserves queue-index history ownership after a failed step is rewound. */
  rewoundFailure?: boolean;
  /** False when the failed step was resolved by its per-step continue policy. */
  terminalFailure?: boolean;
  /**
   * Full SHA `HEAD` pointed at in the step's execution directory when the step
   * first started. Recorded once and never overwritten while set, so retries,
   * Stop then Continue and crash recovery keep the original baseline. Absent
   * outside a git repository or before the first commit. Exposed to the
   * step's scripts as `CTRLYOKE_STEP_START_HEAD`.
   */
  stepStartHead?: string;
  /**
   * The step preset a linked step was expanded from, set when the step
   * starts and freezes (`freezeLinkedStep`). The step itself is stored in
   * full, as it ran.
   */
  presetLink?: StartedPresetLink;
}

/** What a started step records of the preset it was linked to. */
export interface StartedPresetLink {
  preset: string;
  params?: Record<string, string>;
}

export interface ReasoningEffortRuntime extends Pick<
  ExecutionProperties,
  "reasoningEffort"
> {
  /** The level ctrlyoke applied to the launch plan, if any. */
  sentReasoningEffort?: string;
  /** Whether ctrlyoke recorded the launch plan's effort decision. */
  reasoningEffortPlanRecorded?: boolean;
  /**
   * The reasoning effort the harness reported it ran at, which may differ from
   * `sentReasoningEffort` or exist when none was sent. Only
   * Codex headless reports it today; absent otherwise.
   */
  effectiveReasoningEffort?: string;
}

export interface PromptRuntimeMetadata
  extends ExecutionProperties, StepLifecycleRuntime, ReasoningEffortRuntime {
  /** Retry count if applicable */
  retryCount?: number;

  /** Session ID associated with the completed prompt output. */
  sessionId?: string;

  /** Context window usage captured from the last completed output. */
  contextWindowUsed?: number;
  contextWindowSize?: number;

  /** Source that detected the failure, when known. */
  failureSource?: import("./DashboardConstants").FailureSource;
}

/**
 * Which output source is compared against `expected`. Default: `"exitCode"`.
 *
 * - `"exitCode"`: the numeric exit code. `"true"`/`"false"` are NOT accepted —
 *   exit 0 means "no error", and the boolean translation was removed.
 * - `"stdout"` / `"stderr"`: the trimmed text. Neither also requires a clean
 *   exit; if the author asked about the text, the text is the condition.
 *
 * How the comparison is made is `operator`'s job, never inferred from the value.
 */
export type EndConditionCompareSource = CompareSource;

/** Action options for endCondition onPass/onFail */
export type EndConditionAction = Exclude<ConditionAction, "skipPrompt">;

/** Action options for preCondition onPass/onFail */
export type PreConditionAction = Exclude<ConditionAction, "retry">;

/** Action options for scriptStep onPass/onFail */
export type ScriptStepAction = Exclude<ConditionAction, "retry" | "skipPrompt">;

/**
 * A non-blocking finding from PromptFileParser: the workflow parses, loads, and
 * runs, but something it states may not take effect. Warnings carry a stable
 * `code` and RFC 6901 `propertyPointer`; consumers identify them by those
 * rather than by parsing `message`.
 */
export interface WorkflowValidationWarning {
  code: WorkflowValidationWarningCode;
  message: string;
  /** RFC 6901 pointer to the authored value, e.g. `/steps/2/endCondition/expected`. */
  propertyPointer: string;
}

/** The result of `PromptFileParser.validateWorkflowSteps`. */
export interface WorkflowValidationResult {
  /** False only when `errors` is non-empty — warnings never invalidate a workflow. */
  valid: boolean;
  errors: string[];
  warnings: WorkflowValidationWarning[];
}

/**
 * Shared script execution properties used by endCondition, preCondition, and scriptStep.
 */
export interface ScriptProperties {
  script: string;
  /** Environment map consumed by the script process. */
  env?: Record<string, string>;
  /** Which output source is compared against `expected`. Default: `"exitCode"`. */
  compareSource?: EndConditionCompareSource;
  /** How the source is compared against `expected`. Default: `"eq"`. */
  operator?: ScriptOperator;
  /**
   * Value the source is compared against. When absent, the condition passes on
   * exit code 0 — there is no boolean form, and `true`/`false` are not accepted.
   * A number is accepted at the authoring boundary (`expected: 0`) and
   * normalized to a string by `resolveScriptComparison`.
   */
  expected?: string | number;
  /** Compare text case-insensitively. Only applies to string operators. */
  ignoreCase?: boolean;
  timeoutSec?: number;
  /** Pins the shell for this script's inline-text execution path. See scriptProperties description. */
  shell?: string;
}

export interface EndCondition extends ScriptProperties {
  /** Internal MCP provenance: env keys supplied as literal agent values. */
  mcpLiteralEnvKeys?: string[];
  /** Maximum shared retry attempts across both pass and fail directions (default: 0). */
  maxRetries?: number;
  retryPrompt?: string; // Template with placeholders for retry messages
  passRetryPrompt?: string; // Template with placeholders for pass-retry messages
  resumeSessionOnRetry?: boolean; // Resume the same session for retries (default: true). Set false to start a fresh session for each retry.
  /** What to do when the end condition passes. Default: "continue". */
  onPass?: EndConditionAction;
  /** What to do when the end condition fails. Unset: retries when a retryPrompt has a retry budget, otherwise "stopWorkflow". An authored value always wins over retryPrompt. When "retry" and maxRetries unset, defaults to 1 retry. */
  onFail?: EndConditionAction;
}

/**
 * Pre-condition script gate that runs before a prompt step.
 * Determines whether to run the prompt, skip it, or stop the workflow.
 */
export interface PreCondition extends ScriptProperties {
  /** Internal MCP provenance: env keys supplied as literal agent values. */
  mcpLiteralEnvKeys?: string[];
  /** What to do when the pre-condition passes. Default: "continue" (run the prompt). */
  onPass?: PreConditionAction;
  /** What to do when the pre-condition fails. Default: "skipPrompt". */
  onFail?: PreConditionAction;
}

/** Author-defined condition preset, including its MCP-only parameter declarations. */
export interface ConditionPreset extends ScriptProperties {
  /** Help text shown with the preset; not part of the condition it resolves to. */
  description?: string;
  mcp?: boolean;
  usedAs: ConditionPresetUsedAs;
  maxRetries?: number;
  retryPrompt?: string;
  passRetryPrompt?: string;
  resumeSessionOnRetry?: boolean;
  onPass?: EndConditionAction | PreConditionAction;
  onFail?: EndConditionAction | PreConditionAction;
  /** Environment-variable names an MCP agent may provide when selecting this preset. */
  params?: string[];
}

/**
 * A reference to a condition preset declared in a workflow's `conditions`
 * map. Used by MCP callers and authored conditions; only the
 * fields a reference may set are listed, the check itself stays in the preset.
 */
export interface ConditionPresetReference {
  use: string;
  params?: Record<string, string>;
  retryPrompt?: string;
  passRetryPrompt?: string;
  maxRetries?: number;
}

/**
 * Full public state of the queue, combining topology fields from PromptQueue
 * with runtime execution fields from WorkflowStateMachine.
 *
 * Consumers always receive this combined shape via PromptQueue.getState().
 * The WorkflowRuntimeState fields (status, stopped, startTime, pausedTime,
 * totalPausedDuration) are authoritative in WorkflowStateMachine and projected
 * here by spreading stateMachine.getSnapshot() last in getState().
 */
export interface QueueState extends WorkflowRuntimeState {
  childRun?: ChildRunAddress;
  currentIndex: number;
  steps: WorkflowStep[];
  parallelGroups: ParallelGroupDefinition[];
  results: PromptResult[];
  completedIndices: Set<string>; // Fast-lookup cache of completed prompt indices (as strings: "0", "1", ...)
  totalExecutionTime: number; // Milliseconds of active execution time (pause-aware)
  queueExtensions: number; // How many times queue was extended
  lastReloadTime?: number; // Timestamp of last reload
  workingFilePath?: string; // Path to working file (source of truth)
  workflowName?: string; // Custom workflow name (from working file)
  /** Stable lineage identity for the loaded workflow; set once by WorkingFileManager.createWorkingFile. */
  workflowKey?: WorkflowKey;
  /** The run this working file currently addresses (undefined while still a draft, pre-first-execution). */
  runRef?: RunRef;
  /** Mirrors `WorkingFile.definitionRevision`; see that field's doc comment. */
  definitionRevision: number;
  /** Present only while this promoted run has an editable rewound suffix. */
  pendingRewind?: {
    fromStepIndex: number;
    baseDefinitionRevision: number;
  };
  /** Latest run-scoped token aggregate projected from timeline history. */
  tokenTotals?: WorkflowTokenTotals;
}

/**
 * Dynamic queue configuration
 */
export interface DynamicQueueConfig {
  maxSteps: number; // -1 or positive integer (default: 100)
  maxParallelSteps: number; // Active members per parallel group (default: 6)
  maxWorkflowExecutionTime: number; // In seconds (-1 or 3600-604800, default: 86400)
}

export interface PromptResult {
  prompt: string;
  status: StepStatus; // Use type from DashboardConstants
  timestamp: Date;
  endConditionResult?: boolean;
  error?: string;
  /** Structured classification for failures raised by the harness runtime. */
  failureKind?: FailureKind;
  retryCount?: number; // Track retry attempts for this prompt
  scriptOutput?: string; // Capture last script output for debugging
  preCondition?: ConditionEvaluationSummary;
  endCondition?: ConditionEvaluationSummary;
}

/**
 * Lightweight per-lineage run-navigation metadata for workflow-list rows: whether a
 * lineage is drillable (more than one run, or a run plus a draft), and what to show
 * without loading every run's full `RunSummary`. Shared across `RecentWorkflow` and
 * `WorkflowSummary` rather than duplicated as parallel optional fields on each.
 */
export interface WorkflowRunNavigationSummary {
  primaryAddress: WorkflowViewAddress;
  primaryRunId?: number;
  runCount: number;
  hasDraft: boolean;
  draftDirectory?: string;
}

export interface AttemptCostEstimate {
  /** Total estimated cost in USD for this attempt. */
  usd: number;
  /** Where the number came from — governs the label and the disclaimer. */
  source: AttemptCostSource;
  /** Whether every billing relationship used by the calculation is verified. */
  confidence: AttemptCostConfidence;
  /** Machine-readable explanation for a fallback/substitution shown in the tooltip. */
  noteCode?: AttemptCostNoteCode;
  /** Model the price table was keyed on; shown in the tooltip. */
  modelId?: string;
  /** Optional component breakdown for the tooltip. */
  breakdown?: {
    inputUsd?: number;
    outputUsd?: number;
    cachedInputUsd?: number;
    cacheWriteUsd?: number;
    reasoningUsd?: number;
  };
}

export interface WorkflowTokenTotals {
  /** Sum of every AI attempt's `TokenStats.total` observed in this run. */
  total: number;
  /** Complete only when every executed AI attempt reported a usable total. */
  coverage: WorkflowTokenCoverage;
  /** AI attempts included in `total`. */
  reportedAttemptCount: number;
  /** AI attempts executed, including retries and manual reruns. */
  attemptCount: number;
  /** False while the run can still add usage. */
  isFinal: boolean;
  /** Summed attempt cost. Absent when no attempt was priceable. */
  costUsd?: number;
  /** True when at least one included attempt could not be priced. */
  costPartial?: boolean;
  /** Distinct attempt cost sources represented, in stable display order. */
  costSources?: AttemptCostSource[];
  /** Same aggregate partitioned by the harness recorded on each immutable attempt output. */
  byHarness: Partial<Record<HarnessId, WorkflowHarnessTokenTotals>>;
  /** Same per-harness subtotals partitioned by the attempt start's local day. */
  byLocalDay: Record<
    string,
    Partial<Record<HarnessId, WorkflowHarnessTokenTotals>>
  >;
}

export interface WorkflowHarnessTokenTotals {
  input: number;
  output: number;
  cachedInput?: number;
  cacheCreated?: number;
  reasoningOutput?: number;
  total: number;
  coverage: WorkflowTokenCoverage;
  reportedAttemptCount: number;
  attemptCount: number;
  costUsd?: number;
  costPartial?: boolean;
  costSources?: AttemptCostSource[];
}

/** Redacted ownership projection for a proven external execution. */
export interface ExternalExecutionOwnerSummary {
  locality: typeof WORKFLOW_LOCK_LOCALITIES.EXTERNAL;
  runner: RunnerId;
}

/**
 * Summary of a workflow instance — used by WorkflowOrchestrator to expose
 * lightweight status information without leaking the full WorkflowInstance.
 */
/**
 * The most urgent thing a run's sub-workflow children want from the user.
 * Children have no rows of their own, so it rides on the root run's summary.
 */
export interface DescendantAttention {
  /** The needy descendant's own state. */
  state: ExecutionState;
  /** That descendant is waiting on an interactive terminal. */
  awaitingInput: boolean;
}

export interface WorkflowSummary {
  /** In-memory instance identity, retained only for live execution/terminal ownership. */
  id: string;
  /** Stable lineage identity for navigation and persisted selection. */
  workflowKey?: WorkflowKey;
  /** Exact promoted run being executed, when this summary represents a run. */
  runRef?: RunRef;
  workflowName: string;
  filePath: string;
  workingFilePath?: string; // Path to .ctrlyoke.json working file (for dedup with recent workflows list)
  executionState: ExecutionState;
  /** Structured reason when a run ended because an execution guardrail fired. */
  stopReason?: WorkflowStopReason;
  /** Failure that stopped this run, when execution ended in ERROR. */
  failure?: { stepLabel: string; kind: FailureKind; message: string };
  /** 0-indexed: index of the next prompt to execute (mirrors PromptQueue.state.currentIndex) */
  currentStep: number;
  totalSteps: number;
  startedAt?: number;
  /** Active workflow execution time, excluding confirmed pauses. */
  executionTimeMs?: number;
  /** Timestamp when executionTimeMs was sampled for a live-running summary. */
  executionTimeUpdatedAt?: number;
  completedAt?: number;
  /** Present only when a proven external execution owns this run. */
  externalOwner?: ExternalExecutionOwnerSummary;
  /** Resolved harness this workflow runs on (workflow/step override, or the global default). */
  harness?: HarnessId;
  /** Resolved worktree identity for the currently executing run, when applicable. */
  worktree?: Pick<WorktreeRunProjection, "branchName" | "worktreePath">;
  /** Present when the workflow definition has an enabled final step. */
  hasFinalStep?: boolean;
  /** Current execution phase of the final step, when one is configured. */
  finalStepPhase?: FinalStepPhase;
  /** Set only while the final step is the attempt actually executing right now. */
  finalStepRunning?: boolean;
  /** Run-navigation metadata for this lineage's list row. Not yet populated for running workflows. */
  runNav?: WorkflowRunNavigationSummary;
  tokenTotals?: WorkflowTokenTotals;
  /**
   * The most urgent need among this run's sub-workflow children (waiting on a
   * terminal, paused, failed). Children have no rows, so it folds in here.
   */
  descendantAttention?: DescendantAttention;
  /**
   * Set on a sub-workflow child run: the top-level run whose tree it belongs
   * to. A child gets no dropdown row while that run has one; it is reached
   * through its parent's step.
   */
  rootRun?: WorkflowRunAddress;
  /**
   * Set on a Test run: the lineage and inline path it tests (its descriptor's
   * `testRunOf`). A Test run gets its own running row, marked as a test.
   */
  testRunOf?: NonNullable<WorkflowLineageDescriptor["testRunOf"]>;
}

/**
 * Derive the final-step state carried by lightweight workflow summaries.
 * Keep this definition/runtime pairing single-sourced across local and external runs.
 */
export function deriveWorkflowFinalStepSummary(
  finalStep: PromptFile["finalStep"],
  finalStepRuntime: FinalStepRuntimeState | undefined
): Pick<
  WorkflowSummary,
  "hasFinalStep" | "finalStepPhase" | "finalStepRunning"
> {
  return {
    hasFinalStep: !!finalStep && finalStep.enabled !== false,
    ...(finalStepRuntime ? { finalStepPhase: finalStepRuntime.phase } : {}),
    finalStepRunning:
      finalStepRuntime?.phase === FINAL_STEP_PHASES.FINAL_STEP &&
      finalStepRuntime.status === STEP_STATUS.RUNNING,
  };
}

/** Read-only ownership identity discovered when a window opens on a managed worktree. */
export interface WorkspaceWorktreeOwnership {
  branchName: string;
  worktreePath: string;
  sourceCheckoutRoot: string;
}

/**
 * Returns the 1-indexed step number for display (logs, UI labels), bounded by
 * the queue size. The internal cursor equals `totalSteps` after completion, so
 * adding one without clamping would report impossible progress such as 3/2.
 */
export const workflowDisplayStep = (
  s: Pick<WorkflowSummary, "currentStep" | "totalSteps">
): number => Math.max(0, Math.min(s.currentStep + 1, s.totalSteps));

/** Visible row text for a lineage executing its final step. */
export const FINAL_STEP_PROGRESS_LABEL = "Final step";

/**
 * Whether a running row has step progress to show. A workflow whose only work
 * is its final step (`steps: []`) has no queue to count, but while that final
 * step executes it still reports "Final step".
 */
export const hasWorkflowStepProgress = (
  s: Pick<WorkflowSummary, "totalSteps" | "finalStepRunning">
): boolean => s.totalSteps > 0 || s.finalStepRunning === true;

/**
 * Returns the running row's step-progress label, including its final-step state.
 */
export const workflowStepProgressLabel = (
  s: Pick<WorkflowSummary, "currentStep" | "totalSteps" | "finalStepRunning">
): string =>
  s.finalStepRunning
    ? FINAL_STEP_PROGRESS_LABEL
    : `${workflowDisplayStep(s)}/${s.totalSteps}`;

/**
 * The spoken form of `workflowStepProgressLabel`, branching on the same field so
 * the visible text and the accessible name can never disagree about *which*
 * state the row is in. They are phrased differently on purpose: a screen reader
 * reads "2/2" as "two slash two", so the numeric branch stays spelled out.
 */
export const workflowStepProgressAccessibleLabel = (
  s: Pick<WorkflowSummary, "currentStep" | "totalSteps" | "finalStepRunning">
): string =>
  s.finalStepRunning
    ? FINAL_STEP_PROGRESS_LABEL.toLowerCase()
    : `step ${workflowDisplayStep(s)} of ${s.totalSteps}`;

/**
 * Process lock file written at the lineage root while one of its runs is executing.
 * Enables the VS Code extension and CLI to coexist without stomping on each other's state.
 * Lock file path: `.runs/<workflowKey>/runner.json` in run storage.
 */
export interface RunnerHostIdentity {
  /** Runner process represented by this host identity. */
  runner: RunnerId;
  /** Stable identity for one VS Code Extension Host or CLI process. */
  hostInstanceId: string;
  /** OS process ID of the host. */
  pid: number;
}

export interface WorkflowRunnerLock {
  /** Persisted lock schema version. */
  schemaVersion: 2;
  /** Lineage this lock belongs to. */
  workflowKey: WorkflowKey;
  /** The exact run this lock is executing — never merely the viewed run. */
  runRef: RunRef;
  /** Which runner created this lock */
  runner: RunnerId;
  /** OS process ID of the runner (Extension Host PID for vscode, CLI process PID for cli) */
  pid: number;
  /** Stable identity for the process/Extension Host that owns this lock. */
  hostInstanceId: string;
  /** Identity of the workflow execution represented by this lock. */
  executionInstanceId: string;
  /**
   * Random token generated fresh on every acquire. Heartbeat/release must present a matching
   * token, so a stale process can never refresh or unlink a successor's lock.
   */
  ownerToken: string;
  /** Unix ms timestamp when execution started */
  startedAt: number;
  /** Unix ms timestamp updated every 5s while running — guards against PID recycling */
  lastHeartbeat: number;
  /**
   * Child runs executing inside `runRef`'s tree, relative to it. Additive to
   * schema 2: an older reader sees only "the root run executes", which holds.
   */
  executingChildren?: ChildRunPath[];
}

// Re-export constants for convenience
export { EXECUTION_STATES };
