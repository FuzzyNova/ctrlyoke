import { resolvedPathKey } from "../utils/PathCasing";
import type {
  ConditionEvaluationSummary,
  PromptFile,
  WorkflowStep,
  WorktreeResolution,
} from "./CtrlYokeTypes";
import type {
  ApprovalDecision,
  FINAL_STEP_PHASES,
  HarnessId,
  HeadlessApprovalPolicy,
} from "./DashboardConstants";
import type { ResolvedProperties } from "../utils/SettingsPropertyResolver";
import type {
  HarnessIntegration,
  PriorContextItem,
} from "../core/HarnessIntegration";
import type { CompatibilityDiagnostic } from "./CompatibilityTypes";
import type { ResolverWorkspaceFolder } from "../platform/WorkspaceRootResolver";
import type { RunSecretRedactor } from "../utils/SecretRedactionService";
import type { PriorContextRequest } from "../utils/PriorContextMerge";

/**
 * Immutable roots used by one workflow execution.
 *
 * The state and execution roots are identical until worktree support supplies
 * a separate checkout. Keeping both roots in the contract now prevents later
 * callers from adding an ad-hoc cwd override.
 */
export interface ExecutionWorkspace {
  /** The resolved run-storage state root for history, queue state, and locks. */
  readonly stateRoot: string;

  /** The cwd used by the harness, scripts, conditions, and temp prompt files. */
  readonly executionRoot: string;

  /** Canonical Git toplevel from which a linked checkout is created. */
  readonly sourceCheckoutRoot?: string;

  /** Canonical Git toplevel of the checkout in which execution occurs. */
  readonly executionCheckoutRoot?: string;

  /** Trusted project roots as seen by execution, with repo-owned roots remapped. */
  readonly workspaceRoots: readonly string[];

  /** Name/path pairs used by multi-root references and snapshots, also remapped. */
  readonly namedWorkspaceRoots: readonly ResolverWorkspaceFolder[];

  /** External roots approved against stateRoot's trust identity. */
  readonly approvedExternalRoots: readonly string[];

  /** Worktree selection and its authored/default origin for this execution. */
  readonly worktree?: WorktreeResolution;
}

/** The three facts a workflow's trust identity is resolved from. */
export interface WorkflowTrustSource {
  /** An identity set explicitly, e.g. the one an inline child inherits. */
  workflowTrustSourcePath?: string;
  /** The authored workflow file, when there is one. */
  sourceDefinitionPath?: string;
  /** The loaded file (a run's working copy); the fallback when nothing is authored. */
  filePath?: string;
}

/**
 * The path `trustedExternalRoots` approvals are keyed by: an explicit identity,
 * else the authored file, else the loaded file. The single source of this rule
 * for `WorkflowInstance.getWorkflowTrustSourcePath` and the harness side.
 */
export function resolveWorkflowTrustSourcePath(
  source: WorkflowTrustSource
): string | undefined {
  return (
    source.workflowTrustSourcePath ??
    source.sourceDefinitionPath ??
    source.filePath
  );
}

/** Stable identity used to decide whether a retained integration may be reused. */
export function getExecutionWorkspaceIdentity(
  workspace: ExecutionWorkspace
): string {
  const normalize = resolvedPathKey;
  return JSON.stringify({
    stateRoot: normalize(workspace.stateRoot),
    executionRoot: normalize(workspace.executionRoot),
    sourceCheckoutRoot: workspace.sourceCheckoutRoot
      ? normalize(workspace.sourceCheckoutRoot)
      : undefined,
    executionCheckoutRoot: workspace.executionCheckoutRoot
      ? normalize(workspace.executionCheckoutRoot)
      : undefined,
    workspaceRoots: workspace.workspaceRoots.map(normalize),
    namedWorkspaceRoots: workspace.namedWorkspaceRoots.map((root) => ({
      name: root.name,
      fsPath: normalize(root.fsPath),
    })),
    approvedExternalRoots: workspace.approvedExternalRoots.map(normalize),
  });
}

/** Narrow working-file persistence contract exposed to harnesses. */
export interface WorkflowWorkingFilePersistence {
  updateWorkingFile(skipMerge?: boolean): Promise<void>;
  /** Persist a newly discovered harness session before the prompt completes. */
  persistSessionId?(
    target: RuntimeStepTarget,
    sessionId: string
  ): Promise<void>;
  /** Record a launch plan's effort decision, including when it sends no level. */
  persistSentReasoningEffort?(
    target: RuntimeStepTarget,
    level: string | undefined
  ): Promise<void>;
  /** Persist the reasoning effort a harness reported it runs at. */
  persistEffectiveReasoningEffort?(
    target: RuntimeStepTarget,
    level: string
  ): Promise<void>;
}

/** Stable address for runtime writes made after queue topology can change. */
export type RuntimeStepTarget =
  | { kind: typeof FINAL_STEP_PHASES.QUEUE; stepId: string }
  | { kind: typeof FINAL_STEP_PHASES.FINAL_STEP };

/** Approval request metadata passed from the headless transport to the host. */
export interface HeadlessApprovalRequestContext {
  policy: HeadlessApprovalPolicy;
  workflowId: string;
  controlSessionId: string;
  stepIndex: number;
  harnessId: HarnessId;
  requestId: string;
  toolName: string;
  inputSummary: string;
  timeoutMs: number;
}

/** Host decision returned to the harness control channel. */
export interface HeadlessApprovalResolution {
  decision: ApprovalDecision;
  message?: string;
}

/**
 * Runtime addresses used by the built-in MCP-as-skill instructions.
 *
 * The server and workspace paths are always available during execution. The
 * Coordination-only flags are optional because sequential participants need
 * only the run address; parallel-group participants add their step identity.
 */
export interface McpToolSkillRunContext {
  readonly mcpServerPath: string;
  readonly workspaceRoot: string;
  readonly executionRoot?: string;
  readonly workingFilePath?: string;
  readonly commitOutputPath?: string;
  readonly stepIndex?: number;
  readonly parallelGroupId?: string;
  /**
   * ctrlyoke tools this step denied. The generated skills omit them, so a
   * denied tool is never documented to the agent. In `ctrlyokeMcpMode:
   * "skill"` mode the skill *is* the tool listing, which makes this the
   * only expression of a denial — the CLI entry point does not enforce it, the
   * same way attestation is an accuracy signal rather than a security boundary.
   */
  readonly deniedTools?: readonly string[];
}

/**
 * Workflow context passed to harness sendPrompt calls.
 * Single source of truth — replaces all per-file inline type duplicates.
 *
 * Add fields here; no other file needs updating for new context properties.
 */
export interface WorkflowContext {
  promptIndex: number;
  /** Stable live-usage identity for the queue step or final pass. */
  stepTarget?: string;
  /** Stable target for runtime persistence; unlike promptIndex, survives appends. */
  runtimeTarget?: RuntimeStepTarget;
  /** Signed step identity for terminal metadata; falls back to promptIndex when absent. */
  terminalStepIndex?: number;
  allPrompts: WorkflowStep[];
  filePath?: string;
  /**
   * The authored workflow file, before any worktree mapping. Workflow-scoped
   * trust approvals (`trustedExternalRoots`) are keyed by this path; during a
   * real run `filePath` names the run's working copy instead.
   */
  sourceDefinitionPath?: string;
  /**
   * The trust identity `trustedExternalRoots` approvals are keyed by, as
   * {@link resolveWorkflowTrustSourcePath} resolves it. It differs from
   * `sourceDefinitionPath` for a workflow with no authored file and for an
   * inline sub-workflow child, which inherits its parent's identity (D13).
   */
  workflowTrustSourcePath?: string;
  /** Human-readable workflow name (derived from file basename or first prompt text).
   *  Used for temp file naming — avoids ISO timestamps embedded in working file paths. */
  workflowName?: string;
  /** Workflow instance UUID — matches activeWorkflowId in the webview for PTY session keying. */
  instanceId?: string;
  /** Path to the .ctrlyoke.json working file (sets CTRLYOKE_WORKING_FILE for MCP). */
  workingFilePath?: string;
  /** Concrete addresses for generated built-in MCP skill instructions. */
  mcpToolSkillContext?: McpToolSkillRunContext;
  /**
   * Skip the headless limited-permissions warning. Set by ctrlyoke's own
   * one-shot feature runs (commit message generation), whose narrow tool
   * permissions are deliberate rather than authored by the user.
   */
  suppressHeadlessPermissionWarning?: boolean;
  resolvedProperties?: ResolvedProperties;
  workflowFile?: PromptFile;
  /** Whether the current host can provide a PTY for this execution. */
  hostCanProvidePty?: boolean;
  /** Whether the host can multiplex concurrent interactive sessions. */
  supportsConcurrentInteractiveSessions?: boolean;
  /** Extension-clock timestamp for the prompt output this context is about to start. */
  promptStartedAt?: number;
  /** Minimal working-file persistence hook used for prompt runtime metadata. */
  workingFilePersistence?: WorkflowWorkingFilePersistence;
  /** Latest pre-condition result recorded for this prompt's dispatch target. */
  preConditionResult?: ConditionEvaluationSummary;
  /** Latest end-condition result recorded for this prompt's dispatch target. */
  endConditionResult?: ConditionEvaluationSummary;
  /** Forward runtime compatibility diagnostics to the workflow dashboard. */
  reportCompatibilityDiagnostics?: (
    diagnostics: readonly CompatibilityDiagnostic[],
    timestampMs?: number
  ) => void;
  /**
   * Report a status line for this step's dispatch target: shown in its output
   * and recorded on the timeline (`statusMessageRecorded`). Never part of the
   * harness response, so it stays out of `$previous` and end-condition input.
   */
  reportStatusMessage?: (
    message: string,
    severity: import("./DashboardConstants").StatusMessageSeverity
  ) => void;
  /** Resolve one harness approval request through the host-side policy service. */
  requestHeadlessApproval?: (
    request: HeadlessApprovalRequestContext,
    signal: AbortSignal
  ) => Promise<HeadlessApprovalResolution>;
  /** Settle an interactive prompt whose input did not start a harness turn. */
  markNoTurnStarted?: () => Promise<void>;
  /** Analyze resolved prompt attachments at the final execution boundary. */
  analyzeCompatibilityForPrompt?: (
    promptIndex: number,
    prompt: import("./CtrlYokeTypes").PromptStep,
    resolvedProperties: ResolvedProperties,
    imageFileRefs: readonly string[]
  ) => Promise<readonly CompatibilityDiagnostic[]>;
  /**
   * Timeline-backed prior-context projection for an executing promoted run.
   * The timeline is the only response source; execution caches are in-memory only.
   */
  resolvePriorContextItems?: (
    contexts: readonly PriorContextRequest[],
    allPrompts: readonly WorkflowStep[],
    groupStartBoundary: number,
    finalStepPassesVisible?: number
  ) => Promise<PriorContextItem[]>;
  /**
   * Retire any *other* live harness process in this workflow that still owns
   * the AI session this prompt is about to resume, and close its terminal.
   *
   * Harnesses reject or corrupt a `--resume` of a session another process still
   * holds open — including a finished terminal-reuse TUI left running for a later
   * step — so the takeover has to be ordered: kill, await exit, then spawn.
   * `requester` is excluded; it retires its own PTY through its own paths.
   */
  releaseConflictingAiSession?: (
    aiSessionId: string,
    requester: HarnessIntegration
  ) => Promise<void>;
  /** Exclusive queue boundary used by grouped prior-context/session lookups. */
  groupStartBoundary?: number;
  /** Final-step pass index; prior-context reads may see only earlier passes. */
  finalStepPassesVisible?: number;
  /**
   * A session the executor already resolved, used instead of `SessionResolver`:
   * frozen by parallel-group preflight, or the retried attempt's own session
   * for an end-condition retry. `sessionId: undefined` starts a new session.
   */
  preflightSession?: { readonly sessionId?: string };
  /** Session ID from the most recent finalStep execution. Consumed by SessionResolver
   *  when sessionId is the "finalStep" sentinel on any prompt (queue or finalStep phase).
   *  Note: only applies when finalStep is an AI prompt step (not a ScriptStep). */
  finalStepSessionId?: string;
  /** State root exported to MCP by an execution integration. */
  stateRoot?: string;
  /**
   * Resolved values for this prompt's secret grants. This is execution-only
   * state used by providers that cannot expand MCP references; it is never
   * persisted or included in workflow/runtime serialization.
   */
  secretEnvironment?: Readonly<Record<string, string>>;
  /** Run-owned redactor populated only with values resolved during execution. */
  secretRedactor?: RunSecretRedactor;
}
