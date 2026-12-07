import {
  PREVIEW_STEP_TYPES,
  type HarnessId,
  type PreviewPermissionAction,
  type PreviewPermissionRuleStatus,
  type PreviewMutationScope,
  type PreviewPropertySource,
  type PreviewPromptCategory,
  type PreviewStepType,
  type PreviewTruncationReason,
  type WorktreeConfigOrigin,
  type WorktreeMode,
} from "./DashboardConstants";
import type { CompatibilityDiagnostic } from "./CompatibilityTypes";
import type { CommandDisplayShell } from "./CommandDisplayFormatter";
import type { ParallelGroupDefinition } from "./CtrlYokeTypes";
import type { SUB_WORKFLOW_SOURCE_KINDS } from "./SubWorkflowTypes";
import type { TEST_RUN_PLACEMENT_KINDS } from "./DashboardConstants";

/** Whether a preview step starts a harness process itself. */
export function previewStepRunsHarness(step: StepExecutionPreview): boolean {
  return step.type === PREVIEW_STEP_TYPES.PROMPT;
}

export type { CommandDisplayShell } from "./CommandDisplayFormatter";

export type {
  PreviewPermissionAction,
  PreviewPermissionRuleStatus,
  PreviewMutationScope,
  PreviewPropertySource,
  PreviewPromptCategory,
  PreviewStepType,
  PreviewTruncationReason,
} from "./DashboardConstants";

export interface RedactionSpan {
  start: number;
  end: number;
  ruleId: string;
  replacement: string;
}

export interface WorkflowExecutionPreview {
  workflow: WorkflowPreviewSummary;
  steps: StepExecutionPreview[];
  parallelGroups: ParallelGroupDefinition[];
  parallelGroupPreflights: ParallelGroupPreflightPreview[];
  diagnostics: CompatibilityDiagnostic[];
  /** Absent when the workflow is not configured to use a worktree. */
  worktree?: WorktreeExecutionPreview;
  /**
   * Workflow-root and worktree fields whose authored `{{name}}` placeholders
   * were substituted (`harness`, `maxSteps`, `worktree.branch`, ...).
   */
  substitutions?: SubstitutedFieldPreview[];
  /**
   * Fields whose substitution failed its policy. A run would stop on each
   * before any side effect: a run-start blocker fails the whole run start,
   * a step blocker fails that step. Blocked steps have no step preview.
   */
  substitutionBlockers?: VariableSubstitutionBlockerPreview[];
  /**
   * Enabled steps with no prompt or script text. A run refuses to start while
   * any is pending, and one reached mid-run fails as an internal error, so none
   * has a step preview. Absent when every enabled step has text.
   */
  unfinishedSteps?: UnfinishedStepPreview[];
  /**
   * Only on a preview of an open inline workflow: where a Test run of it would
   * execute (I11). Planned from the committed parent without creating a
   * worktree or branch. Absent when the Test run cannot be planned (the
   * workflow is not part of its parent yet, or the parent cannot be read).
   */
  testRunPlacement?: TestRunPlacementPreview;
}

/** Where a Test run of an inline workflow would execute. */
export type TestRunPlacementPreview =
  /** A fresh, non-merging, kept managed worktree; shown like any worktree. */
  | {
      kind: typeof TEST_RUN_PLACEMENT_KINDS.ISOLATED;
      worktree: WorktreeExecutionPreview;
    }
  /** The workspace checkout; the Test run asks for confirmation first. */
  | {
      kind: typeof TEST_RUN_PLACEMENT_KINDS.WORKSPACE;
      /** Finishes "This Test run would run in the workspace checkout because …". */
      why: string;
    }
  /** The ref the test's worktree must start from does not resolve; the Test run is refused. */
  | {
      kind: typeof TEST_RUN_PLACEMENT_KINDS.UNRESOLVABLE;
      base: string;
      detail: string;
    };

/** One field whose authored placeholders were substituted. */
export interface SubstitutedFieldPreview {
  /** Field path, relative to the step for a step's own list. */
  path: string;
  /** The authored text, placeholders included. */
  authored: string;
  /** The value the run uses. */
  value: string;
}

/** An enabled step with no text. */
export interface UnfinishedStepPreview {
  /** The queue step; absent for the final step. */
  stepIndex?: number;
  /** "Step 3 is empty, so it can't run until it is written or disabled". */
  message: string;
}

/** A variable substitution that fails validation, reported instead of thrown. */
export interface VariableSubstitutionBlockerPreview {
  /** The failure, naming the field, the variable and its value. */
  message: string;
  /** The blocked step; absent for a run-start (workflow-level) blocker. */
  stepIndex?: number;
}

export interface ParallelGroupPreflightPreview {
  parallelGroupId: string;
  effectiveWidth: number;
  executableMemberCount: number;
}

export interface WorktreeExecutionPreview {
  mode: WorktreeMode;
  /** Which tier supplied the mode: the workflow itself, or a settings default. */
  origin: WorktreeConfigOrigin;
  branch?: string;
  /** The authored named-worktree `directory`, when one was set. */
  directory?: string;
  /** Branch the existing `directory` holds now, before any switch. */
  directoryCurrentBranch?: string;
  switchBlocker?: string;
  base?: string;
  /** Setup command after variable substitution, as it will be executed. */
  setupCommand?: string;
  eligible: boolean;
  eligibilityReason?: string;
  /** The directory the run is expected to execute in, when knowable without
   *  creating anything. Absent for managed mode (its path depends on a
   *  run ID assigned only when the workflow actually runs). */
  plannedDirectory?: string;
  /** True when `plannedDirectory` was confirmed against an existing Git
   *  worktree entry rather than computed as a best guess. */
  plannedDirectoryIsExact: boolean;
  /** Explains why `plannedDirectory` is absent, or why it is only a guess. */
  plannedDirectoryNotice?: string;
}

export interface WorkflowPreviewSummary {
  name: string;
  stepCount: number;
  sourcePath?: string;
  definitionRevision?: string;
  harnessIds: HarnessId[];
  totalByteCount: number;
  totalTokenEstimate: number;
  workspaceMutationCount: number;
}

export interface StepExecutionPreview {
  stepIndex: number;
  stepId?: string;
  parallelGroupId?: string;
  stepName?: string;
  type: PreviewStepType;
  resolvedProperties: ResolvedPropertiesPreview;
  prompt?: CategorizedPromptPreview;
  command?: CommandPreview;
  permissionApplication?: PermissionApplicationPreview;
  sandbox?: EffectiveSandboxPreview;
  mcpApplication?: McpApplicationPreview;
  workspaceMutations: WorkspaceMutationPreview[];
  variables: VariableResolutionPreview[];
  conditions: ConditionPreview;
  diagnostics: CompatibilityDiagnostic[];
  /** This step's fields whose authored placeholders were substituted. */
  substitutions?: SubstitutedFieldPreview[];
  /** Present for a `type: workflow` step; see {@link SubWorkflowStepPreview}. */
  subWorkflow?: SubWorkflowStepPreview;
}

/**
 * What a `type: workflow` step's preview stands for. A file child is never
 * expanded; a multi-step inline child expands into {@link InlineChildPreview}.
 *
 * - `file`: the step previews as one `workflow`-type entry, "Runs <file>".
 *   The child resolves its own harness, model and settings when it starts,
 *   so the entry carries no prompt or command, and its `resolvedProperties`
 *   (kept for the DTO's shape) are not the child's; show `workflowPath`.
 * - `inline`: a single-step definition previews as the prompt or script step
 *   it wraps (a full one as a `workflow`-type entry with `nested`),
 *   materialized as at launch (D13): the parent's workflow-level properties
 *   and effective vars, substituted by the child. `worktree` is the child's
 *   own managed or named worktree; absent when it runs in the parent's
 *   checkout or the main checkout.
 */
export type SubWorkflowStepPreview =
  | {
      source: typeof SUB_WORKFLOW_SOURCE_KINDS.FILE;
      /** The authored path; a workflow path is never substituted (D11). */
      workflowPath: string;
    }
  | {
      source: typeof SUB_WORKFLOW_SOURCE_KINDS.INLINE;
      /** The child run's name: the step's name, else parent and position. */
      childName: string;
      worktree?: WorktreeExecutionPreview;
      /**
       * Set when the wrapped step is disabled: the child still starts, skips
       * it and runs nothing, so the entry has no prompt or command to show.
       */
      note?: string;
      /**
       * Set when the inline definition is a full workflow (a queue and/or a
       * `finalStep`): the entry is then a `workflow`-type step with no prompt
       * or command of its own, and the child's steps are in here. A
       * single-step inline definition previews as the step it wraps instead.
       */
      nested?: InlineChildPreview;
    };

/**
 * The preview of a full inline workflow definition's own steps, resolved with
 * the settings it inherits and built by the same per-step preview, so an
 * inline child nested in it carries its own `subWorkflow.nested` in turn.
 * `StepExecutionPreview.stepIndex` is local to the child; `parallelGroupId`
 * refers to {@link InlineChildPreview.parallelGroups}. Disabled steps have no
 * preview, as at the top level.
 */
export interface InlineChildPreview {
  /** Segment identifying the wrapper in its parent view. */
  segment?: string;
  /** The row summary, e.g. "Inline workflow: 3 steps + final step". */
  summary: string;
  /** Queue members the definition runs; parallel members count individually. */
  queueStepCount: number;
  /** True for a definition with a `finalStep` and no queue steps. */
  finalStepOnly: boolean;
  /** The child's queue steps, in order. */
  steps: StepExecutionPreview[];
  /** The child's `finalStep`, when it has an enabled one. */
  finalStep?: StepExecutionPreview;
  parallelGroups: ParallelGroupDefinition[];
  parallelGroupPreflights: ParallelGroupPreflightPreview[];
}

export interface EffectiveSandboxPreview {
  kind: "on" | "off" | "harness";
  detail?: string;
}

export interface ResolvedPropertiesPreview {
  harnessId: HarnessId;
  harnessVersion?: string;
  model?: string;
  executionMode?: string;
  continuationMode?: string;
  session: SessionPreview;
  agent?: string;
  skills: string[];
  /** Granted names only; values are intentionally never part of a preview DTO. */
  secrets?: string[];
  mcpServerIds: string[];
  hooks: HookPreview[];
  permissions: PermissionSettingsPreview;
  limits: ExecutionLimitsPreview;
  conditions: ConditionPreview;
  propertySources: Record<string, PreviewPropertySource>;
}

export interface SessionPreview {
  present: boolean;
  resolutionSource?: string;
}

export interface HookPreview {
  event: string;
  command: string;
  redactions: RedactionSpan[];
  inlineConfigFragment?: string;
  inlineConfigRedactions?: RedactionSpan[];
}

export interface PermissionSettingsPreview {
  mode?: string;
  allowedRules: string[];
  deniedRules: string[];
}

export interface ExecutionLimitsPreview {
  maxQueueSteps?: number;
  maxStepsSource?: "workflow maxSteps" | "setting queue.maxSteps";
  maxExecutionSeconds?: number;
  maxPromptTimeoutSeconds?: number;
  scriptTimeoutSeconds?: number;
  maxTokens?: number;
  violations: string[];
}

export interface CategorizedPromptPreview {
  sections: CategorizedPromptSectionPreview[];
  totalByteCount: number;
  includedBodyByteCount: number;
  bodyBudgetBytes: number;
}

export interface CategorizedPromptSectionPreview {
  category: PreviewPromptCategory;
  byteCount: number;
  lineCount: number | null;
  tokenEstimate: number | null;
  chunkIndex: number;
  contentHash: string | null;
  body?: string;
  truncationReason?: PreviewTruncationReason;
  path?: string;
  providerReference?: string;
  modifiedTimeMs?: number;
}

export interface CommandPreview {
  executable: string;
  args: string[];
  displayCommand: string;
  /** Shell dialect `displayCommand` is quoted for; the dashboard offers a
   * toggle to re-render `args` for another dialect (see
   * `CommandDisplayFormatter.renderCommandForDisplay`). */
  displayShell: CommandDisplayShell;
  /** True when `args` is already a fully cmd.exe-escaped verbatim payload
   * (the `.cmd`/`.bat` launcher fallback) — re-rendering for another shell
   * would mangle it, so the dashboard must not offer the toggle. */
  requiresShellVerbatimArgs: boolean;
  /** True when a headless prompt is sent on stdin, so `args` and
   * `displayCommand` do not contain it. */
  promptOnStdin?: boolean;
  cwd: string;
  environmentKeys: string[];
}

export interface PermissionApplicationPreview {
  effectiveMode?: string;
  rules: PermissionRulePreview[];
  nativeArguments: string[];
  workspaceMutation?: WorkspaceMutationPreview;
  diagnostics: CompatibilityDiagnostic[];
}

export interface PermissionRulePreview {
  action: PreviewPermissionAction;
  rule: string;
  status: PreviewPermissionRuleStatus;
  nativeRule?: string;
  reason?: string;
}

export interface McpApplicationPreview {
  injectionMethod: string;
  servers: McpServerPreview[];
}

export interface McpServerPreview {
  id: string;
  transport: string;
  toolFilters: string[];
  environmentKeys: string[];
  injectionMethod?: string;
  inlineConfigFragment?: string;
  inlineConfigRedactions?: RedactionSpan[];
}

export interface WorkspaceMutationPreview {
  path?: string;
  scope: PreviewMutationScope;
  ownedKeys: string[];
  operation: string;
  warning?: string;
}

export interface VariableResolutionPreview {
  name: string;
  source: PreviewPropertySource;
  value: string;
  redactions: RedactionSpan[];
}

export interface ConditionPreview {
  pre: ConditionDefinitionPreview[];
  end: ConditionDefinitionPreview[];
  retry: RetryPreview;
  errorBehavior?: string;
}

export interface ConditionDefinitionPreview {
  kind: string;
  configured: boolean;
  scriptPath?: string;
  description?: string;
}

export interface RetryPreview {
  maxAttempts: number;
  backoffSeconds?: number;
}
