import {
  analyzeCompatibility,
  type CompatibilityExecutionTarget,
} from "../types/CompatibilityAnalyzer";
import { applyLevelSettingsDefaults } from "./ChildDefinitionResolver";
import { settingsSourceForTree } from "./orchestration/SettingsDefaultsSources";
import type { SettingsDefaultsSource } from "../types/RunSettingsSnapshot";
import type {
  CompatibilityDiagnostic,
  HarnessCapabilityRegistrySnapshot,
} from "../types/CompatibilityTypes";
import { COMPATIBILITY_DIAGNOSTIC_CODES } from "../types/CompatibilityTypes";
import { formatComparison } from "../utils/ScriptComparison";
import { relativePathEscapes } from "../utils/PathSecurity";
import { getExecutionRuntime } from "../types/CtrlYokeTypes";
import {
  isWorktreePresetReference,
  withResolvedWorktreeReference,
  WorktreePresetUnresolvedError,
} from "../types/WorktreePresetResolver";
import { foldPathForCompare } from "../utils/PathCasing";
import {
  CONDITION_ACTIONS,
  FINAL_STEP_PHASES,
  PREVIEW_PERMISSION_ACTIONS,
  PREVIEW_MUTATION_SCOPES,
  PREVIEW_PERMISSION_RULE_STATUSES,
  PREVIEW_PROPERTY_SOURCES,
  PREVIEW_SCOPES,
  PREVIEW_STEP_TYPES,
  STEP_TYPES,
  STEP_KEY_FORMAT,
  CAPABILITY_FIDELITIES,
  CAPABILITY_MECHANISMS,
  CAPABILITY_VERIFICATION_STATUSES,
  COMPATIBILITY_DIAGNOSTIC_SEVERITIES,
  EFFECTIVE_SANDBOX_KINDS,
  EXECUTION_MODES,
  HEADLESS_PROMPT_DELIVERIES,
  WORKTREE_MODES,
  WORKTREE_CONFIG_ORIGINS,
  SHELL_KINDS,
  type HarnessId,
  type PreviewPermissionAction,
  type PreviewPropertySource,
  PARALLEL_GROUP_PREFLIGHT_DIAGNOSTIC_CODES,
  SUB_WORKFLOW_DASHBOARD_LABELS,
} from "../types/DashboardConstants";
import * as path from "path";
import { positionalStepIds } from "./StepIdentity";
import type { PriorContextRequest } from "../utils/PriorContextMerge";
import type {
  EndCondition,
  ErrorBehavior,
  McpServerConfig,
  PreCondition,
  PromptFile,
  PromptStep,
  ScriptStep,
  SubWorkflowStep,
  WorkflowStep,
  WorktreeDefaultConfig,
} from "../types/CtrlYokeTypes";
import type {
  ExecutionPreviewScope,
  ManagedMcpServer,
} from "../types/WebviewMessageTypes";
import {
  assertNever,
  describeInvalidInlineSubWorkflowDefinition,
  getStepType,
  describeEmptyStep,
  emptyStepLabel,
  isInlineSubWorkflowDefinition,
  isMultiStepInlineDefinition,
  isPromptStep,
  isUnfinishedStep,
  isScriptStep,
  isScriptStepReference,
  isSubWorkflowStep,
  getWorkflowStepText,
  type AuthoredScriptStep,
  type DynamicQueueConfig,
  type MultiStepInlineDefinition,
} from "../types/CtrlYokeTypes";
import { SUB_WORKFLOW_SOURCE_KINDS } from "../types/SubWorkflowTypes";
import {
  classifyInlineChildWorktree,
  getInlineSubWorkflowPosition,
  inlineParentRoot,
  materializeInlineSubWorkflow,
  substituteInlineStepName,
} from "../utils/InlineSubWorkflowMaterializer";
import {
  countInlineQueueSteps,
  summarizeInlineWorkflowDefinition,
} from "../utils/InlineWorkflowSummary";
import { subWorkflowCreatesWorktree } from "../utils/WorktreeConfigShape";
import type {
  ExecutionPropertyDefaults,
  ResolvedExecutionTarget,
} from "../types/ExecutionPropertyResolver";
import {
  RESOLUTION_SOURCES,
  resolveExecutionProperties,
  resolveScriptStepReference,
} from "../types/ExecutionPropertyResolver";
import type { ResolvedProperties } from "../types/ExecutionPropertyTypes";
import {
  type CommandPreview,
  type CommandDisplayShell,
  type ConditionDefinitionPreview,
  type ConditionPreview,
  type ExecutionLimitsPreview,
  type HookPreview,
  type McpApplicationPreview,
  type McpServerPreview,
  type PermissionApplicationPreview,
  type InlineChildPreview,
  type PermissionRulePreview,
  type ParallelGroupPreflightPreview,
  type RetryPreview,
  type StepExecutionPreview,
  type SubWorkflowStepPreview,
  type SubstitutedFieldPreview,
  type VariableResolutionPreview,
  type UnfinishedStepPreview,
  type VariableSubstitutionBlockerPreview,
  type WorkflowExecutionPreview,
  type WorkflowPreviewSummary,
  type WorkspaceMutationPreview,
  type WorktreeExecutionPreview,
} from "../types/ExecutionPreviewTypes";
import { previewStepRunsHarness } from "../types/ExecutionPreviewTypes";
import {
  COMMAND_DISPLAY_SHELLS,
  renderCommandForDisplay,
} from "../types/CommandDisplayFormatter";
import {
  redactExecutionPreview,
  redactPreviewText,
} from "../types/PreviewRedactor";
import {
  VarSubstitutionValidationError,
  VarSubstitutor,
} from "../utils/VarSubstitutor";
import { VAR_SUBSTITUTION_PHASES } from "../utils/VarSubstitutionPolicy";
import { RunStartView } from "../utils/RunStartView";
import {
  diffSubstitutedFields,
  mergeSubstitutedFields,
} from "../utils/VarSubstitutionDiff";
import { McpServerNormalizer } from "../utils/McpServerNormalizer";
import { McpRegistryFileManager } from "../utils/McpRegistryFileManager";
import { SessionValidator } from "../utils/SessionValidator";
import { CliPromptPreparer } from "./harness/shared/CliPromptPreparer";
import { CliExecutionSession } from "./harness/shared/CliExecutionSession";
import { resolveShellInvocation } from "./harness/PtyProcessManager";
import {
  ExecutionPlanBuilder,
  type ExecutionPlan,
} from "./harness/shared/ExecutionPlanBuilder";
import type { ModelReasoningEffortLookup } from "../types/CapabilitiesTypes";
import type { IHarnessAdapter } from "./harness/shared/interfaces/IHarnessAdapter";
import type { PreparedMutation } from "./harness/shared/interfaces/PreparedMutation";
import {
  ConfigurationUtils,
  PATH_CONSTANTS,
} from "../utils/ConfigurationUtils";
import type { ResolverWorkspaceFolder } from "../platform/WorkspaceRootResolver";
import { PromptFileResolver } from "./PromptFileResolver";
import { resolvePromptTextWithVariables } from "./PromptTextResolver";
import {
  resolveEffectiveEndConditionOnFail,
  resolveRetryBudget,
  type RetryBudgetDefaults,
} from "../utils/RetryBudget";
import { resolveWorktreeSelection } from "../utils/WorktreeResolution";
import { extractWorkflowName } from "../utils/WorkflowName";
import {
  evaluateWorkspaceEligibility,
  previewWorktreePlacement,
} from "../utils/WorktreeUtils";
import { WorktreeManager } from "./orchestration/WorktreeManager";
import type { ExecutionWorkspace } from "../types/WorkflowContextTypes";
import type { SecretStore } from "../platform/SecretStore";
import {
  findMissingSecretNames,
  getProcessMapSecretNames,
} from "../utils/SecretResolver";
import { getEffectiveSecretGrants } from "../utils/SecretReferenceParser";
import { exceedsLimit, isUnlimited } from "../utils/LimitUtils";
import {
  getEffectiveMaxStepsSource,
  resolveEffectiveMaxSteps,
} from "../utils/QueueLimitUtils";
import {
  parallelGroupConsumer,
  parallelGroupIssueSeverity,
  parallelGroupWidthMessage,
  PARALLEL_PREFLIGHT_DIAGNOSTIC_STATE,
  PARALLEL_PREFLIGHT_WIDTH_STATE,
  preflightParallelGroup,
  runsInMainCheckout,
  type ParallelGroupPreflightMember,
} from "./ParallelGroupPreflight";

/** The already-wired shared planners for one CLI harness. */
export interface ExecutionPreviewHarness {
  readonly provider: IHarnessAdapter;
  readonly promptPreparer: CliPromptPreparer;
  readonly executionPlanBuilder: ExecutionPlanBuilder;
}

export interface ExecutionPreviewServiceOptions {
  readonly modelReasoningEfforts?: ModelReasoningEffortLookup;
  readonly defaults: ExecutionPropertyDefaults;
  /**
   * The settings an inline child's defaults are computed from. Set once for a
   * previewed tree (`settingsSourceForTree`) and carried to nested children;
   * absent means the tree's own root decides.
   */
  readonly settings?: SettingsDefaultsSource;
  /**
   * Workflow keys the previewed definition was filled in from settings (an
   * inline child's `_runtime.settingsDefaultedKeys`). Their values are
   * resolved from the workflow, but are labelled as defaults, since the
   * author did not write them.
   */
  readonly settingsDefaultedKeys?: readonly string[];
  readonly capabilities: HarnessCapabilityRegistrySnapshot;
  /**
   * Resolves the shared planning helpers for one harness. When the workflow
   * is worktree-configured and a planned execution directory is knowable
   * (see {@link WorktreeManager.previewExecutionWorkspace}), the resolved
   * `executionWorkspace` is passed so the caller can build/select an
   * integration whose prompt preparation reflects the worktree's remapped
   * roots instead of the ordinary source-checkout workspace — otherwise the
   * preview's attachments/`--add-dir` cannot match what a worktree run will
   * actually do.
   */
  readonly getHarness: (
    harnessId: HarnessId,
    executionWorkspace?: ExecutionWorkspace
  ) => ExecutionPreviewHarness | Promise<ExecutionPreviewHarness>;
  readonly workspaceRoot?: string;
  readonly workspaceRoots?: readonly string[];
  readonly approvedExternalRoots?: readonly string[];
  readonly namedWorkspaceRoots?: readonly ResolverWorkspaceFolder[];
  /** Reject workflow-relative refs when the authored definition is outside the source checkout. */
  readonly allowWorkflowRelativeReferences?: boolean;
  readonly extensionPath: string;
  readonly hostCanProvidePty: boolean;
  readonly supportsConcurrentInteractiveSessions?: boolean;
  readonly cwd?: string;
  readonly platform?: NodeJS.Platform;
  readonly dynamicQueueConfig?: DynamicQueueConfig;
  readonly secretStore?: SecretStore;
  readonly environment?: NodeJS.ProcessEnv;
  readonly enabledHookNotificationEvents?: readonly import("../types/CtrlYokeTypes").HookEvent[];
  readonly resolvePriorContextItems?: (
    contexts: readonly PriorContextRequest[],
    allPrompts: readonly WorkflowStep[],
    promptIndex: number,
    finalStepPassesVisible?: number
  ) => Promise<import("../core/HarnessIntegration").PriorContextItem[]>;
}

export interface ExecutionPreviewRequest {
  readonly workflow: PromptFile;
  readonly scope?: ExecutionPreviewScope;
  readonly workflowName?: string;
  readonly sourcePath?: string;
  /** Authored source definition used as the semantic base for prompt-file refs. */
  readonly sourceDefinitionPath?: string;
  /** Execution-side semantic definition path; persistence continues to use the field above. */
  readonly executionSourceDefinitionPath?: string;
  /**
   * The trust identity `trustedExternalRoots` approvals are keyed by
   * (`WorkflowInstance.getWorkflowTrustSourcePath`). An inline child's is its
   * parent's, which no path field above carries; when omitted, the harness
   * resolves it from `sourceDefinitionPath`, then `sourcePath`.
   */
  readonly workflowTrustSourcePath?: string;
  readonly workingFilePath?: string;
  readonly definitionRevision?: number | string;
  /** Higher-precedence variables, such as CLI --var values. */
  readonly variables?: Record<string, string>;
}

/** Count executable queue entries and the optional final step for summaries. */
export function countWorkflowExecutionSteps(workflow: PromptFile): number {
  return [
    ...(workflow.steps ?? []),
    ...(workflow.finalStep ? [workflow.finalStep] : []),
  ].filter((step) => step.enabled !== false).length;
}

interface PreviewStepTarget {
  readonly step: WorkflowStep;
  readonly stepIndex: number;
  readonly isFinalStep: boolean;
}

/** Where a previewed workflow runs: its worktree preview and remapped roots. */
interface PreviewExecutionCheckout {
  readonly dto?: WorktreeExecutionPreview;
  readonly executionWorkspace?: ExecutionWorkspace;
}

const DEFAULT_SCOPE: ExecutionPreviewScope = { kind: PREVIEW_SCOPES.WORKFLOW };
/** A JSON pointer into a child definition's `steps` or `finalStep`. */
function isChildStepPointer(pointer: string): boolean {
  return /^\/(steps|finalStep)(\/|$)/.test(pointer);
}

/** `stepIndex` that labels a step view as the workflow's `finalStep`. */
const FINAL_STEP_VIEW_INDEX = -1;

/**
 * Assemble the complete, side-effect-free execution snapshot.
 *
 * This class deliberately receives the same prompt preparer and plan builder
 * instances used by live CLI integrations. It owns DTO assembly only; it does
 * not resolve availability, open sessions, run conditions, or apply mutations.
 */
export class ExecutionPreviewService {
  private readonly promptFileResolver: PromptFileResolver;
  private readonly worktreeManager = new WorktreeManager();

  constructor(private readonly options: ExecutionPreviewServiceOptions) {
    this.promptFileResolver = new PromptFileResolver({
      workspaceRoot: options.workspaceRoot,
      namedRoots: options.namedWorkspaceRoots ?? [],
      trustedRoots: options.workspaceRoots?.length
        ? options.workspaceRoots
        : undefined,
      approvedExternalRoots: options.approvedExternalRoots,
      allowWorkflowRelativeReferences: options.allowWorkflowRelativeReferences,
    });
  }

  async build(
    request: ExecutionPreviewRequest,
    inheritParentCheckout = false
  ): Promise<WorkflowExecutionPreview> {
    const preview = await this.buildUnredacted(
      request,
      inheritParentCheckout ? {} : undefined
    );
    return redactExecutionPreview(preview);
  }

  /**
   * `inheritedCheckout` is set only for an inline child with no `worktree`
   * key of its own, which runs where its parent runs (D4a) rather than
   * resolving a worktree (or the settings default) for itself.
   */
  private async buildUnredacted(
    request: ExecutionPreviewRequest,
    inheritedCheckout?: PreviewExecutionCheckout
  ): Promise<WorkflowExecutionPreview> {
    const scope = request.scope ?? DEFAULT_SCOPE;
    const variables = {
      ...(request.workflow.vars ?? {}),
      ...(request.variables ?? {}),
    };
    const authoredWorkflow = request.workflow;
    // Run-start fields resolve once, before anything else, as a run does. A
    // failure there blocks the whole run start, so nothing else is planned.
    let runStart: RunStartView;
    try {
      runStart = RunStartView.resolve(
        authoredWorkflow,
        ConfigurationUtils.getDefaultWorktree(),
        variables
      );
    } catch (error) {
      if (!(error instanceof VarSubstitutionValidationError)) throw error;
      return this.buildBlockedPreview(request, scope, error);
    }
    // A root `worktree: { use }` the run-start view could not resolve names
    // no preset in this workflow's own catalog: the run would fail before
    // any step, exactly as a failed run-start field does.
    if (isWorktreePresetReference(runStart.workflow.worktree)) {
      return this.buildBlockedPreview(
        request,
        scope,
        new WorktreePresetUnresolvedError(runStart.workflow.worktree)
      );
    }
    // A settings `defaults.worktree` that names no built-in or library preset
    // fails the run the same way, when the workflow takes the default.
    if (
      runStart.workflow.worktree === undefined &&
      isWorktreePresetReference(runStart.defaultWorktree)
    ) {
      return this.buildBlockedPreview(
        request,
        scope,
        new WorktreePresetUnresolvedError(
          runStart.defaultWorktree,
          "defaults.worktree"
        )
      );
    }
    const workflow = runStart.workflow;
    const semanticSourceDefinitionPath =
      "executionSourceDefinitionPath" in request
        ? request.executionSourceDefinitionPath
        : request.sourceDefinitionPath;
    const preparedSteps = await Promise.all(
      workflow.steps?.map((step) =>
        this.substituteStep(step, variables, semanticSourceDefinitionPath)
      ) ?? []
    );
    const preparedFinalStep = workflow.finalStep
      ? await this.substituteStep(
          workflow.finalStep,
          variables,
          semanticSourceDefinitionPath
        )
      : undefined;
    const allPreparedSteps = [
      ...preparedSteps,
      ...(preparedFinalStep ? [preparedFinalStep] : []),
    ];
    const preparedWorkflow: PromptFile = {
      ...workflow,
      steps: preparedSteps,
      vars: variables,
      ...(preparedFinalStep ? { finalStep: preparedFinalStep } : {}),
    };
    const allTargets = this.selectTargets(preparedWorkflow, scope);
    const blockers = new Map<number, VariableSubstitutionBlockerPreview>();
    const blockStep = (stepIndex: number, error: unknown) => {
      if (!(error instanceof VarSubstitutionValidationError)) throw error;
      if (!blockers.has(stepIndex))
        blockers.set(stepIndex, { stepIndex, message: error.message });
    };
    // The authored step decides: a prompt-file reference to an empty file is
    // an error of its own, found when the file is resolved.
    const isUnfinishedTarget = (target: PreviewStepTarget): boolean =>
      isUnfinishedStep(this.authoredStep(authoredWorkflow, target));
    // An empty step is reported, not previewed: a run refuses to start with
    // one pending, and there is no text to expand.
    const unfinishedSteps: UnfinishedStepPreview[] = allTargets
      .filter((target) => isUnfinishedTarget(target))
      .map((target) => ({
        ...(target.isFinalStep ? {} : { stepIndex: target.stepIndex }),
        message: describeEmptyStep(
          emptyStepLabel(target.isFinalStep ? undefined : target.stepIndex),
          this.authoredStep(authoredWorkflow, target)
        ),
      }));
    const managedMcpServers = await new McpRegistryFileManager(
      this.options.workspaceRoot
    ).readAll();
    const checkout =
      inheritedCheckout ??
      (await this.buildWorktreePreview(
        preparedWorkflow,
        runStart.defaultWorktree ?? ConfigurationUtils.getDefaultWorktree(),
        variables
      ));
    const {
      dto: worktreePreview,
      executionWorkspace: worktreeExecutionWorkspace,
    } = checkout;
    const preflightMembers = new Map<number, ParallelGroupPreflightMember>();
    const parallelDiagnostics = new Map<number, CompatibilityDiagnostic[]>();
    const parallelGroupPreflights: ParallelGroupPreflightPreview[] = [];
    for (const group of preparedWorkflow.parallelGroups ?? []) {
      const result = await preflightParallelGroup({
        workflow: preparedWorkflow,
        group,
        defaults: this.options.defaults,
        hostCanProvidePty: this.options.hostCanProvidePty,
        supportsConcurrentInteractiveSessions:
          this.options.supportsConcurrentInteractiveSessions ?? true,
        configuredWidth: this.options.dynamicQueueConfig?.maxParallelSteps ?? 6,
        runStartView: runStart,
        normalizeProperties: async (properties, step, effectivePromptText) =>
          isPromptStep(step)
            ? (
                await McpServerNormalizer.applyWithDiagnostics(
                  properties,
                  managedMcpServers,
                  effectivePromptText
                )
              ).properties
            : properties,
        checkHarnessReady: (harnessId) =>
          this.options.capabilities.harnesses[harnessId]?.available
            ? undefined
            : "harness is unavailable",
        ensureIsolatedIntegration: async (member) => {
          await this.options.getHarness(
            member.resolvedProperties.harness,
            worktreeExecutionWorkspace
          );
        },
        finalStepSessionId: getExecutionRuntime(preparedWorkflow.finalStep)
          ?.sessionId as string | undefined,
        // Nothing runs yet: a worktree run will execute in its planned
        // checkout (unknown until placed), any other in the workspace.
        parentRunsInMainCheckout: runsInMainCheckout(
          resolveWorktreeSelection(
            preparedWorkflow.worktree,
            runStart.defaultWorktree ?? ConfigurationUtils.getDefaultWorktree()
          ).config
            ? worktreeExecutionWorkspace?.executionRoot
            : (this.options.workspaceRoot ?? ""),
          this.options.workspaceRoot ?? ""
        ),
      });
      parallelGroupPreflights.push({
        parallelGroupId: group.id,
        effectiveWidth: result.effectiveWidth,
        executableMemberCount: result.executableMemberCount,
      });
      for (const member of result.members) {
        if (member.varSubstitutionError) {
          blockStep(member.stepIndex, member.varSubstitutionError);
          continue;
        }
        preflightMembers.set(member.stepIndex, member);
      }
      for (const issue of result.issues) {
        for (const stepIndex of issue.memberIndices) {
          const member = preflightMembers.get(stepIndex);
          const diagnostic: CompatibilityDiagnostic = {
            code: issue.code,
            severity: parallelGroupIssueSeverity(),
            harnessId:
              member?.resolvedProperties.harness ??
              this.options.defaults.harness,
            capability: "parallelGroup",
            consumer: parallelGroupConsumer(stepIndex),
            state: PARALLEL_PREFLIGHT_DIAGNOSTIC_STATE,
            message: issue.message,
          };
          parallelDiagnostics.set(stepIndex, [
            ...(parallelDiagnostics.get(stepIndex) ?? []),
            diagnostic,
          ]);
        }
      }
      const firstMember = result.members[0];
      if (firstMember) {
        parallelDiagnostics.set(firstMember.stepIndex, [
          ...(parallelDiagnostics.get(firstMember.stepIndex) ?? []),
          {
            code: PARALLEL_GROUP_PREFLIGHT_DIAGNOSTIC_CODES.EFFECTIVE_WIDTH,
            severity: COMPATIBILITY_DIAGNOSTIC_SEVERITIES.INFO,
            harnessId: firstMember.resolvedProperties.harness,
            capability: "parallelGroup",
            consumer: parallelGroupConsumer(firstMember.stepIndex),
            state: PARALLEL_PREFLIGHT_WIDTH_STATE,
            message: parallelGroupWidthMessage(result),
          },
        ]);
      }
    }

    const resolvedTargets = new Map<number, ResolvedExecutionTarget>();
    const mcpNormalizationDiagnostics = new Map<
      number,
      readonly CompatibilityDiagnostic[]
    >();
    // Dispatch fields are validated before compatibility analysis, which then
    // sees the substituted values a run would dispatch with.
    for (const target of allTargets) {
      if (blockers.has(target.stepIndex) || isUnfinishedTarget(target)) {
        continue;
      }
      try {
        const step = this.substituteDispatchStep(
          target,
          variables,
          preparedWorkflow
        );
        VarSubstitutor.applyToResolvedProperties(
          this.resolveTarget(step, preparedWorkflow, variables).properties,
          variables
        );
      } catch (error) {
        blockStep(target.stepIndex, error);
      }
    }
    const targets = allTargets.filter(
      (target) => !blockers.has(target.stepIndex) && !isUnfinishedTarget(target)
    );
    for (const target of targets) {
      if (!isPromptStep(target.step)) {
        continue;
      }
      const resolution =
        preflightMembers.get(target.stepIndex)?.resolvedTarget ??
        this.resolveTarget(target.step, preparedWorkflow, variables);
      const normalized = await McpServerNormalizer.applyWithDiagnostics(
        VarSubstitutor.applyToResolvedProperties(
          resolution.properties,
          variables
        ),
        managedMcpServers,
        target.step.prompt
      );
      mcpNormalizationDiagnostics.set(target.stepIndex, normalized.diagnostics);
      resolvedTargets.set(target.stepIndex, {
        ...resolution,
        properties: normalized.properties,
      });
    }

    const compatibilityTargets: CompatibilityExecutionTarget[] = targets
      .filter((target) => isPromptStep(target.step))
      .map((target) => ({
        consumer: target.isFinalStep
          ? { kind: FINAL_STEP_PHASES.FINAL_STEP }
          : { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: target.stepIndex },
        resolved: resolvedTargets.get(target.stepIndex)!,
      }));
    const compatibilityDiagnostics = analyzeCompatibility({
      workflow: preparedWorkflow,
      executionTargets: compatibilityTargets,
      capabilities: this.options.capabilities,
      modelReasoningEfforts: this.options.modelReasoningEfforts,
      workspace: { workspaceRoot: this.options.workspaceRoot },
    });

    const steps: StepExecutionPreview[] = [];
    for (const target of targets) {
      if (isSubWorkflowStep(target.step)) {
        const subWorkflowStep = await this.buildSubWorkflowStepPreview(
          target,
          target.step,
          preparedWorkflow,
          variables,
          request,
          parallelDiagnostics.get(target.stepIndex) ?? [],
          checkout,
          this.authoredStep(authoredWorkflow, target),
          authoredWorkflow
        );
        if (typeof subWorkflowStep === "string") {
          blockers.set(target.stepIndex, {
            stepIndex: target.stepIndex,
            message: subWorkflowStep,
          });
        } else if (subWorkflowStep) {
          steps.push(subWorkflowStep);
        }
        continue;
      }
      steps.push(
        await this.buildStepPreview(
          target,
          preparedWorkflow,
          allPreparedSteps,
          variables,
          request,
          resolvedTargets.get(target.stepIndex),
          managedMcpServers,
          compatibilityDiagnostics,
          mcpNormalizationDiagnostics.get(target.stepIndex) ?? [],
          parallelDiagnostics.get(target.stepIndex) ?? [],
          preflightMembers.get(target.stepIndex),
          worktreePreview,
          worktreeExecutionWorkspace,
          this.authoredStep(authoredWorkflow, target)
        )
      );
    }

    // Queue limits count the persisted queue definition, including disabled
    // steps and members omitted from a scoped preview.
    const limits = this.buildLimits(workflow.steps?.length ?? 0, workflow);
    const diagnostics = [
      ...compatibilityDiagnostics,
      ...steps.flatMap((step) => step.diagnostics),
      ...this.unpreviewedMemberDiagnostics(
        preparedWorkflow,
        targets,
        parallelDiagnostics
      ),
    ];
    const workflowSummary: WorkflowPreviewSummary = {
      name: this.resolveWorkflowName(request),
      stepCount:
        scope.kind === PREVIEW_SCOPES.WORKFLOW
          ? countWorkflowExecutionSteps(workflow)
          : steps.length,
      ...(request.sourcePath ? { sourcePath: request.sourcePath } : {}),
      ...(request.definitionRevision !== undefined
        ? { definitionRevision: String(request.definitionRevision) }
        : {}),
      // A file child resolves its own harness when it starts.
      harnessIds: [
        ...new Set(
          steps
            .filter((step) => previewStepRunsHarness(step))
            .map((step) => step.resolvedProperties.harnessId)
        ),
      ],
      totalByteCount: steps.reduce(
        (total, step) => total + (step.prompt?.totalByteCount ?? 0),
        0
      ),
      totalTokenEstimate: steps.reduce(
        (total, step) =>
          total +
          (step.prompt?.sections.reduce(
            (sectionTotal, section) =>
              sectionTotal + (section.tokenEstimate ?? 0),
            0
          ) ?? 0),
        0
      ),
      workspaceMutationCount: steps.reduce(
        (total, step) => total + step.workspaceMutations.length,
        0
      ),
    };

    for (const step of steps) {
      step.resolvedProperties.limits = limits;
    }
    const substitutions = this.workflowSubstitutions(
      authoredWorkflow,
      runStart,
      worktreePreview
    );
    return {
      workflow: workflowSummary,
      steps,
      diagnostics: this.dedupeDiagnostics(diagnostics),
      parallelGroups: [...(preparedWorkflow.parallelGroups ?? [])],
      parallelGroupPreflights,
      ...(worktreePreview ? { worktree: worktreePreview } : {}),
      ...(substitutions.length > 0 ? { substitutions } : {}),
      ...(unfinishedSteps.length > 0 ? { unfinishedSteps } : {}),
      ...(blockers.size > 0
        ? {
            substitutionBlockers: [...blockers.values()].sort(
              (left, right) => (left.stepIndex ?? 0) - (right.stepIndex ?? 0)
            ),
          }
        : {}),
    };
  }

  /**
   * The preview of a workflow whose run-start substitution fails: no step is
   * planned, because a run would stop before any of them.
   */
  private buildBlockedPreview(
    request: ExecutionPreviewRequest,
    scope: ExecutionPreviewScope,
    error: VarSubstitutionValidationError | WorktreePresetUnresolvedError
  ): WorkflowExecutionPreview {
    const workflow = request.workflow;
    return {
      workflow: {
        name: this.resolveWorkflowName(request),
        stepCount:
          scope.kind === PREVIEW_SCOPES.WORKFLOW
            ? countWorkflowExecutionSteps(workflow)
            : 0,
        ...(request.sourcePath ? { sourcePath: request.sourcePath } : {}),
        ...(request.definitionRevision !== undefined
          ? { definitionRevision: String(request.definitionRevision) }
          : {}),
        harnessIds: [],
        totalByteCount: 0,
        totalTokenEstimate: 0,
        workspaceMutationCount: 0,
      },
      steps: [],
      diagnostics: [],
      parallelGroups: [...(workflow.parallelGroups ?? [])],
      parallelGroupPreflights: [],
      substitutionBlockers: [{ message: error.message }],
    };
  }

  /** Workflow-root and worktree fields the run resolves from placeholders. */
  private workflowSubstitutions(
    authored: PromptFile,
    runStart: RunStartView,
    worktree: WorktreeExecutionPreview | undefined
  ): SubstitutedFieldPreview[] {
    const authoredDefault = ConfigurationUtils.getDefaultWorktree();
    // A preset reference compares as the preset it names (it has no
    // substitutable fields of its own); a dangling one never gets here.
    authored = withResolvedWorktreeReference(
      authored,
      authored.worktreePresets
    );
    const selection = resolveWorktreeSelection(
      authored.worktree,
      authoredDefault
    );
    const fromDefault = selection.origin !== WORKTREE_CONFIG_ORIGINS.AUTHORED;
    const worktreePrefix = fromDefault ? "defaults.worktree" : "worktree";
    const setup = selection.config?.setup;
    return mergeSubstitutedFields(
      diffSubstitutedFields(authored, runStart.workflow, {
        skipKeys: ["steps", "finalStep", "vars"],
      }),
      fromDefault
        ? diffSubstitutedFields(authoredDefault, runStart.defaultWorktree, {
            prefix: worktreePrefix,
          })
        : [],
      setup !== undefined && worktree?.setupCommand !== undefined
        ? diffSubstitutedFields(setup, worktree.setupCommand, {
            prefix: `${worktreePrefix}.setup`,
          })
        : []
    );
  }

  /** The step as authored, before run-start and dispatch substitution. */
  private authoredStep(
    workflow: PromptFile,
    target: PreviewStepTarget
  ): WorkflowStep | undefined {
    return target.isFinalStep
      ? workflow.finalStep
      : workflow.steps?.[target.stepIndex];
  }

  /**
   * A script step's `use` reference as the script step a run would execute,
   * with its script and env substituted like an authored one. An unresolved
   * reference is returned as written; the preview reports it as a warning.
   */
  private resolveScriptReference(
    step: WorkflowStep,
    workflow: PromptFile,
    variables: Readonly<Record<string, string>>
  ): WorkflowStep {
    if (!isScriptStep(step) || !isScriptStepReference(step)) return step;
    const result = resolveScriptStepReference(workflow, step);
    return result.resolved
      ? VarSubstitutor.applyToScriptStep(result.value, variables)
      : step;
  }

  /** `target`'s step with its dispatch step-view fields substituted. */
  private substituteDispatchStep(
    target: PreviewStepTarget,
    variables: Readonly<Record<string, string>>,
    workflow: PromptFile
  ): WorkflowStep {
    return VarSubstitutor.substituteStepView(
      this.resolveScriptReference(target.step, workflow, variables),
      variables,
      VAR_SUBSTITUTION_PHASES.DISPATCH,
      target.isFinalStep ? FINAL_STEP_VIEW_INDEX : target.stepIndex
    );
  }

  private resolveTarget(
    step: WorkflowStep,
    workflow: PromptFile,
    variables?: Readonly<Record<string, string>>
  ): ResolvedExecutionTarget {
    const target = resolveExecutionProperties(
      isPromptStep(step) ? step : this.scriptAsPrompt(step),
      workflow,
      {
        defaults: this.options.defaults,
        hostCanProvidePty: this.options.hostCanProvidePty,
        substituteConditionReference:
          variables && VarSubstitutor.conditionReferenceSubstitution(variables),
      }
    );
    return this.withDefaultedSources(target);
  }

  /**
   * Relabels the workflow-tier sources of keys settings filled in, so Dry Run
   * names the settings, not the workflow, as where they came from.
   */
  private withDefaultedSources(
    target: ResolvedExecutionTarget
  ): ResolvedExecutionTarget {
    const defaulted = this.options.settingsDefaultedKeys;
    if (!defaulted?.length) return target;
    const sources = { ...target.sources };
    for (const key of defaulted) {
      const property = key as keyof typeof sources;
      if (sources[property] === RESOLUTION_SOURCES.WORKFLOW) {
        sources[property] = RESOLUTION_SOURCES.DEFAULTS;
      }
    }
    return { ...target, sources };
  }

  private async buildStepPreview(
    target: PreviewStepTarget,
    workflow: PromptFile,
    allSteps: WorkflowStep[],
    variables: Record<string, string>,
    request: ExecutionPreviewRequest,
    resolvedTarget: ResolvedExecutionTarget | undefined,
    managedMcpServers: readonly ManagedMcpServer[],
    compatibilityDiagnostics: readonly CompatibilityDiagnostic[],
    mcpNormalizationDiagnostics: readonly CompatibilityDiagnostic[],
    parallelDiagnostics: readonly CompatibilityDiagnostic[],
    preflightMember: ParallelGroupPreflightMember | undefined,
    worktreePreview: WorktreeExecutionPreview | undefined,
    worktreeExecutionWorkspace: ExecutionWorkspace | undefined,
    authoredStep: WorkflowStep | undefined
  ): Promise<StepExecutionPreview> {
    const step = this.substituteDispatchStep(target, variables, workflow);
    const promptStep = isPromptStep(step) ? step : this.scriptAsPrompt(step);
    const targetResolution =
      resolvedTarget ?? this.resolveTarget(step, workflow, variables);
    const substitutedProperties = VarSubstitutor.applyToResolvedProperties(
      targetResolution.properties,
      variables
    );
    const properties = await McpServerNormalizer.apply(
      substitutedProperties,
      managedMcpServers,
      promptStep.prompt
    );
    // Prompt text is shown, substituted, in the prompt sections.
    const substitutions = mergeSubstitutedFields(
      diffSubstitutedFields(authoredStep, step, { skipKeys: ["prompt"] }),
      diffSubstitutedFields(
        this.resolveTarget(authoredStep ?? step, workflow).properties,
        substitutedProperties,
        { skipKeys: ["prompt"] }
      )
    );
    const substitutionFields =
      substitutions.length > 0 ? { substitutions } : {};
    const secretNames = getEffectiveSecretGrants(
      target.step,
      properties.secrets,
      getProcessMapSecretNames(properties)
    );
    const missingSecretNames = await findMissingSecretNames(secretNames, {
      workspaceRoot: this.options.workspaceRoot ?? "",
      secretStore: this.options.secretStore,
      environment: this.options.environment,
    });
    const secretDiagnostics: CompatibilityDiagnostic[] = missingSecretNames.map(
      (name) => ({
        code: COMPATIBILITY_DIAGNOSTIC_CODES.SECRETS_UNRESOLVED,
        severity: "error",
        harnessId: properties.harness,
        capability: "secrets",
        state: {
          fidelity: CAPABILITY_FIDELITIES.UNSUPPORTED,
          mechanism: CAPABILITY_MECHANISMS.NONE,
          verification: CAPABILITY_VERIFICATION_STATUSES.VERIFIED,
        },
        message: `Secret "${name}" is missing for this step. Set it in the managed secret store or provide it through the host environment.`,
        remediation: "Resolve the secret before running this workflow.",
      })
    );
    const harness = await this.options.getHarness(
      properties.harness,
      worktreeExecutionWorkspace
    );
    const resolvedSessionId = isPromptStep(step)
      ? preflightMember !== undefined
        ? preflightMember.resolvedSessionId
        : this.resolveSessionId(
            target.stepIndex,
            allSteps,
            properties,
            this.parallelGroupStartBoundary(workflow, target.stepIndex)
          )
      : undefined;
    const conditionPreview = this.buildConditions(
      properties.preCondition,
      properties.endCondition,
      properties.errorBehavior
    );
    const resolvedProperties = this.toResolvedPropertiesPreview(
      properties,
      targetResolution,
      conditionPreview,
      Boolean(resolvedSessionId),
      secretNames,
      properties.skills ?? [],
      workflow
    );
    const variablesPreview = this.buildVariablesPreview(variables, request);
    const diagnostics = [
      ...this.stepDiagnostics(target, compatibilityDiagnostics),
      ...mcpNormalizationDiagnostics,
      ...parallelDiagnostics,
      ...secretDiagnostics,
      ...this.unresolvedScriptReferenceDiagnostics(
        target.step,
        workflow,
        properties.harness
      ),
      ...Object.entries(properties.unresolvedConditions ?? {}).map(
        ([field, unresolved]): CompatibilityDiagnostic => ({
          code: COMPATIBILITY_DIAGNOSTIC_CODES.CONDITION_PRESET_UNRESOLVED,
          severity: "warning",
          harnessId: properties.harness,
          capability: field,
          state: {
            fidelity: CAPABILITY_FIDELITIES.UNSUPPORTED,
            mechanism: CAPABILITY_MECHANISMS.NONE,
            verification: CAPABILITY_VERIFICATION_STATUSES.VERIFIED,
          },
          message: `${field}: ${unresolved.message}`,
        })
      ),
    ];

    if (isScriptStep(step)) {
      const scriptCommand = this.buildScriptCommand(step, worktreePreview);
      return {
        stepIndex: target.stepIndex,
        ...(this.parallelGroupId(workflow, target.stepIndex)
          ? {
              parallelGroupId: this.parallelGroupId(workflow, target.stepIndex),
            }
          : {}),
        ...(step.name ? { stepName: step.name } : {}),
        type: PREVIEW_STEP_TYPES.SCRIPT,
        resolvedProperties,
        command: scriptCommand,
        workspaceMutations: [],
        variables: variablesPreview,
        conditions: conditionPreview,
        diagnostics,
        ...substitutionFields,
      };
    }

    if (!isPromptStep(step)) {
      throw new Error("Unsupported workflow step type in execution preview");
    }

    if (!step.prompt.trim()) {
      throw new Error("Prompt is empty after resolving its prompt file");
    }

    const prompt = { ...step };
    const workflowContext = {
      promptIndex: target.stepIndex,
      allPrompts: allSteps,
      filePath: request.sourcePath,
      sourceDefinitionPath: request.sourceDefinitionPath,
      workflowTrustSourcePath: request.workflowTrustSourcePath,
      workflowName: request.workflowName,
      workingFilePath: request.workingFilePath,
      resolvedProperties: properties,
      workflowFile: workflow,
      hostCanProvidePty: this.options.hostCanProvidePty,
      ...(target.isFinalStep ? { finalStepPassesVisible: 0 } : {}),
      ...(preflightMember
        ? {
            groupStartBoundary: this.parallelGroupStartBoundary(
              workflow,
              target.stepIndex
            ),
            preflightSession: {
              sessionId: preflightMember.resolvedSessionId,
            },
          }
        : {}),
      ...(this.options.resolvePriorContextItems
        ? { resolvePriorContextItems: this.options.resolvePriorContextItems }
        : {}),
    };
    const session = new CliExecutionSession({
      prompt,
      workflowContext,
      resolvedProperties: properties,
      resolvedSessionId,
    });
    const promptPlan = await harness.promptPreparer.planPrompt(
      prompt,
      workflowContext,
      properties,
      resolvedSessionId
    );
    const previewResolvedProperties = {
      ...resolvedProperties,
      skills: [...promptPlan.attachedSkills],
    };
    const imageCompatibilityDiagnostics = analyzeCompatibility({
      workflow,
      executionTargets:
        promptPlan.imageFileRefs.length > 0
          ? [
              {
                consumer: target.isFinalStep
                  ? { kind: FINAL_STEP_PHASES.FINAL_STEP }
                  : {
                      kind: FINAL_STEP_PHASES.QUEUE,
                      stepIndex: target.stepIndex,
                    },
                resolved: {
                  ...targetResolution,
                  properties,
                },
                imageFileRefs: promptPlan.imageFileRefs,
              },
            ]
          : [],
      capabilities: this.options.capabilities,
      modelReasoningEfforts: this.options.modelReasoningEfforts,
      workspace: { workspaceRoot: this.options.workspaceRoot },
    });
    session.preparePrompt(
      promptPlan.promptWithInstruction,
      promptPlan.tempFilePaths,
      promptPlan.imageFileRefs,
      promptPlan.attachedSkills
    );
    const executionPlan = await harness.executionPlanBuilder.plan(session, {
      allowUnsupportedSandboxPreview: true,
      modelReasoningEfforts: this.options.modelReasoningEfforts,
    });
    const command = this.toCommandPreview(
      executionPlan,
      harness.provider,
      properties,
      worktreePreview
    );
    const permissionApplication = this.toPermissionPreview(
      executionPlan,
      properties,
      diagnostics,
      worktreeExecutionWorkspace
    );
    const mcpApplication = this.toMcpPreview(properties, executionPlan);
    const workspaceMutations = [
      ...promptPlan.mutations.map((mutation) =>
        this.toWorkspaceMutation(mutation, worktreeExecutionWorkspace)
      ),
      ...this.toWorkspaceMutations(executionPlan, worktreeExecutionWorkspace),
    ];
    return {
      stepIndex: target.stepIndex,
      ...(this.parallelGroupId(workflow, target.stepIndex)
        ? { parallelGroupId: this.parallelGroupId(workflow, target.stepIndex) }
        : {}),
      ...(step.name ? { stepName: step.name } : {}),
      type: PREVIEW_STEP_TYPES.PROMPT,
      resolvedProperties: previewResolvedProperties,
      prompt: promptPlan.promptPreview,
      command,
      permissionApplication,
      sandbox: executionPlan.effectiveSandbox ?? {
        kind: EFFECTIVE_SANDBOX_KINDS.HARNESS,
      },
      mcpApplication,
      workspaceMutations,
      variables: variablesPreview,
      conditions: conditionPreview,
      diagnostics: this.dedupeDiagnostics([
        ...promptPlan.diagnostics,
        ...executionPlan.diagnostics,
        ...diagnostics,
        ...imageCompatibilityDiagnostics,
      ]),
      ...substitutionFields,
    };
  }

  /**
   * A `type: workflow` step's preview. The preview never expands a child's
   * steps (v1): a file child is one "Runs <file>" entry, since the child
   * resolves its own harness and settings when it starts. An inline child is
   * materialized exactly as the launch does (D13) and previewed as the
   * one-step workflow it becomes, so its harness, model and properties are
   * the inherited ones, its `{{vars}}` are substituted once, by the child,
   * and its `$previous`-style references address the child run, never the
   * parent's output. Returns a blocker message when the child would fail
   * substitution before running, and `undefined` when it has nothing to run.
   */
  private async buildSubWorkflowStepPreview(
    target: PreviewStepTarget,
    preparedStep: SubWorkflowStep,
    workflow: PromptFile,
    variables: Record<string, string>,
    request: ExecutionPreviewRequest,
    parallelDiagnostics: readonly CompatibilityDiagnostic[],
    parentCheckout: PreviewExecutionCheckout,
    authoredStep: WorkflowStep | undefined,
    authoredWorkflow: PromptFile
  ): Promise<StepExecutionPreview | string | undefined> {
    const parallelGroupId = this.parallelGroupId(workflow, target.stepIndex);
    const groupField = parallelGroupId ? { parallelGroupId } : {};
    const authored =
      authoredStep && isSubWorkflowStep(authoredStep)
        ? authoredStep
        : preparedStep;
    if (typeof authored.workflow === "string") {
      return this.buildWorkflowStepEntry(
        target,
        workflow,
        variables,
        parallelDiagnostics,
        {
          source: SUB_WORKFLOW_SOURCE_KINDS.FILE,
          workflowPath: authored.workflow,
        }
      );
    }
    if (!isInlineSubWorkflowDefinition(authored.workflow)) {
      throw new Error(
        describeInvalidInlineSubWorkflowDefinition(authored.workflow) ??
          "Invalid inline workflow definition"
      );
    }

    const viewIndex = target.isFinalStep
      ? FINAL_STEP_VIEW_INDEX
      : target.stepIndex;
    const outerName = substituteInlineStepName(authored, variables, viewIndex);
    let materialized: ReturnType<typeof materializeInlineSubWorkflow>;
    try {
      materialized = materializeInlineSubWorkflow(
        inlineParentRoot(authoredWorkflow),
        variables,
        authored,
        getInlineSubWorkflowPosition(
          target.isFinalStep
            ? { isFinalStep: true, passNumber: 1 }
            : { isFinalStep: false, stepIndex: target.stepIndex }
        ),
        // The launch names an unnamed parent after its file, as this does.
        this.resolveNamedWorkflow(request),
        outerName,
        // Requested variables are host overrides: they beat an inline default.
        request.variables ?? {}
      );
    } catch (error) {
      // The child's worktree reference names no preset in this workflow, so
      // the launch would fail the step before the child runs.
      if (error instanceof WorktreePresetUnresolvedError) return error.message;
      throw error;
    }
    const { definition, displayName } = materialized;
    const { ownsCheckout, plan: childWorktreePlan } =
      classifyInlineChildWorktree(definition);
    // The child's definition was authored in the parent's file, so it
    // resolves references and trust from the parent's paths (D13).
    const inlineDefinition = authored.workflow;
    const fullDefinition = isMultiStepInlineDefinition(inlineDefinition);
    // A launched child resolves its root as `resolveChildLevel` does: the
    // settings defaults computed against its own explicit values, from the
    // run tree's snapshot (or the live settings before it starts).
    const settings =
      this.options.settings ?? settingsSourceForTree(authoredWorkflow);
    const { _runtime: levelRuntime, ...resolvedDefinition } =
      applyLevelSettingsDefaults(definition, false, settings).definition;
    const childService = new ExecutionPreviewService({
      ...this.options,
      settings,
      settingsDefaultedKeys: levelRuntime?.settingsDefaultedKeys ?? [],
    });
    const childPreview = await childService.buildUnredacted(
      {
        workflow: resolvedDefinition,
        // A full definition previews every step; a single-step one is its step.
        scope: fullDefinition
          ? DEFAULT_SCOPE
          : { kind: PREVIEW_SCOPES.STEP, stepIndex: 0 },
        workflowName: displayName,
        ...(request.variables ? { variables: request.variables } : {}),
        sourcePath: request.sourcePath,
        sourceDefinitionPath: request.sourceDefinitionPath,
        ...("executionSourceDefinitionPath" in request
          ? {
              executionSourceDefinitionPath:
                request.executionSourceDefinitionPath,
            }
          : {}),
        workflowTrustSourcePath: request.workflowTrustSourcePath,
        workingFilePath: request.workingFilePath,
      },
      ownsCheckout ? undefined : parentCheckout
    );
    const ownWorktree =
      ownsCheckout && subWorkflowCreatesWorktree(childWorktreePlan)
        ? childPreview.worktree
        : undefined;
    if (fullDefinition) {
      // Any blocked child field fails the child run, so it blocks this step.
      const blocker = childPreview.substitutionBlockers?.[0]?.message;
      if (blocker) return blocker;
      const nested = this.toInlineChildPreview(
        inlineDefinition,
        definition,
        childPreview,
        target.isFinalStep
          ? STEP_KEY_FORMAT.FINAL_STEP
          : (target.step._runtime?.stepId ??
              positionalStepIds(
                workflow.steps?.length ?? 0,
                workflow.parallelGroups
              )[target.stepIndex])
      );
      return {
        ...this.buildWorkflowStepEntry(
          target,
          workflow,
          variables,
          [
            ...childPreview.diagnostics.map((diagnostic) =>
              this.toParentDiagnostic(diagnostic, target, true)
            ),
            ...parallelDiagnostics,
          ],
          {
            source: SUB_WORKFLOW_SOURCE_KINDS.INLINE,
            childName: displayName,
            ...(ownWorktree ? { worktree: ownWorktree } : {}),
            nested,
          }
        ),
        stepName: outerName?.trim() || displayName,
      };
    }
    const child = childPreview.steps[0];
    if (!child) {
      const blocker = childPreview.substitutionBlockers?.[0]?.message;
      if (blocker) return blocker;
      // The launch still starts this child (its one step is disabled, which
      // the executor skips), so the step stays in the preview with a note.
      return {
        ...this.buildWorkflowStepEntry(
          target,
          workflow,
          variables,
          parallelDiagnostics,
          {
            source: SUB_WORKFLOW_SOURCE_KINDS.INLINE,
            childName: displayName,
            ...(ownWorktree ? { worktree: ownWorktree } : {}),
            note: SUB_WORKFLOW_DASHBOARD_LABELS.previewDisabledChildNote,
          }
        ),
        stepName: outerName?.trim() || displayName,
      };
    }
    // A one-step child has no parallel group of its own.
    return {
      ...child,
      stepIndex: target.stepIndex,
      ...groupField,
      stepName: outerName?.trim() || child.stepName || displayName,
      diagnostics: this.dedupeDiagnostics([
        ...child.diagnostics.map((diagnostic) =>
          this.toParentDiagnostic(diagnostic, target)
        ),
        ...parallelDiagnostics,
      ]),
      subWorkflow: {
        source: SUB_WORKFLOW_SOURCE_KINDS.INLINE,
        childName: displayName,
        ...(ownWorktree ? { worktree: ownWorktree } : {}),
        // A shorthand `type: workflow` child wraps an inline grandchild.
        ...(child.subWorkflow?.source === SUB_WORKFLOW_SOURCE_KINDS.INLINE &&
        child.subWorkflow.nested
          ? { nested: { ...child.subWorkflow.nested, segment: undefined } }
          : {}),
      },
    };
  }

  /**
   * The nested preview of a full inline definition, split from the child's
   * own workflow preview: the queue steps, and the final step (the entry
   * indexed after the queue). The summary and counts come from the shared
   * inline-definition helpers.
   */
  private toInlineChildPreview(
    authored: MultiStepInlineDefinition,
    materialized: PromptFile,
    childPreview: WorkflowExecutionPreview,
    segment: string | undefined
  ): InlineChildPreview {
    const finalStepIndex = materialized.steps?.length ?? 0;
    const finalStep = materialized.finalStep
      ? childPreview.steps.find((step) => step.stepIndex === finalStepIndex)
      : undefined;
    const queueStepCount = countInlineQueueSteps(authored);
    return {
      ...(segment ? { segment } : {}),
      summary: summarizeInlineWorkflowDefinition(authored),
      queueStepCount,
      finalStepOnly: queueStepCount === 0 && finalStep !== undefined,
      steps: childPreview.steps.filter((step) => step !== finalStep),
      ...(finalStep ? { finalStep } : {}),
      parallelGroups: childPreview.parallelGroups,
      parallelGroupPreflights: childPreview.parallelGroupPreflights,
    };
  }

  /**
   * The `type: workflow` entry both a file child and a child with no
   * executable step show. Its properties are the parent step's resolved
   * ones, since the child inherits the workflow-level settings.
   */
  private buildWorkflowStepEntry(
    target: PreviewStepTarget,
    workflow: PromptFile,
    variables: Record<string, string>,
    parallelDiagnostics: readonly CompatibilityDiagnostic[],
    subWorkflow: SubWorkflowStepPreview
  ): StepExecutionPreview {
    const parallelGroupId = this.parallelGroupId(workflow, target.stepIndex);
    const step = this.substituteDispatchStep(target, variables, workflow);
    const resolution = this.resolveTarget(step, workflow);
    // The child has its own conditions, so the parent's are not shown.
    const conditions = this.buildConditions(undefined, undefined, undefined);
    return {
      stepIndex: target.stepIndex,
      ...(parallelGroupId ? { parallelGroupId } : {}),
      ...(step.name ? { stepName: step.name } : {}),
      type: PREVIEW_STEP_TYPES.WORKFLOW,
      resolvedProperties: this.toResolvedPropertiesPreview(
        resolution.properties,
        resolution,
        conditions,
        false,
        [],
        [],
        workflow
      ),
      workspaceMutations: [],
      variables: [],
      conditions,
      diagnostics: [...parallelDiagnostics],
      subWorkflow,
    };
  }

  /**
   * Re-address an inline child's diagnostic to the parent step it stands
   * for. The child's root properties are the parent's (D13), so a root
   * pointer already names the parent's field; the child's step is the
   * parent step's `workflow` definition. A full definition's step pointers
   * index the flattened queue, which an authored `parallel:` item does not
   * share, so they name the `workflow` definition as a whole.
   */
  private toParentDiagnostic(
    diagnostic: CompatibilityDiagnostic,
    target: PreviewStepTarget,
    fullDefinition = false
  ): CompatibilityDiagnostic {
    const childStepPointer = "/steps/0";
    const parentStepPointer = target.isFinalStep
      ? "/finalStep/workflow"
      : `/steps/${target.stepIndex}/workflow`;
    const pointer = diagnostic.propertyPointer;
    return {
      ...diagnostic,
      ...(diagnostic.consumer
        ? {
            consumer: target.isFinalStep
              ? { kind: FINAL_STEP_PHASES.FINAL_STEP }
              : { kind: FINAL_STEP_PHASES.QUEUE, stepIndex: target.stepIndex },
          }
        : {}),
      ...(pointer && fullDefinition && isChildStepPointer(pointer)
        ? { propertyPointer: parentStepPointer }
        : pointer &&
            (pointer === childStepPointer ||
              pointer.startsWith(`${childStepPointer}/`))
          ? {
              propertyPointer:
                parentStepPointer + pointer.slice(childStepPointer.length),
            }
          : {}),
    };
  }

  /**
   * Group preflight issues on members with no step preview of their own (a
   * member outside the scope), for every group a previewed step belongs to.
   * Some issues name only such members (`WORKTREE_COLLISION` is always
   * between workflow steps), and the group still fails on them.
   */
  private unpreviewedMemberDiagnostics(
    workflow: PromptFile,
    targets: readonly PreviewStepTarget[],
    parallelDiagnostics: ReadonlyMap<number, readonly CompatibilityDiagnostic[]>
  ): CompatibilityDiagnostic[] {
    const previewed = new Set(
      targets
        .filter((target) => !target.isFinalStep)
        .map((target) => target.stepIndex)
    );
    return (workflow.parallelGroups ?? [])
      .filter((group) =>
        [...previewed].some(
          (index) => index >= group.startIndex && index <= group.endIndex
        )
      )
      .flatMap((group) =>
        [...parallelDiagnostics.entries()]
          .filter(
            ([index]) =>
              !previewed.has(index) &&
              index >= group.startIndex &&
              index <= group.endIndex
          )
          .flatMap(([, entries]) => entries)
      );
  }

  private selectTargets(
    workflow: PromptFile,
    scope: ExecutionPreviewScope
  ): PreviewStepTarget[] {
    const queue = (workflow.steps ?? []).map((step, stepIndex) => ({
      step,
      stepIndex,
      isFinalStep: false,
    }));
    const finalStep = workflow.finalStep
      ? [
          {
            step: workflow.finalStep,
            stepIndex: queue.length,
            isFinalStep: true,
          },
        ]
      : [];
    if (scope.kind === PREVIEW_SCOPES.WORKFLOW) {
      return [...queue, ...finalStep].filter(
        (target) => target.step.enabled !== false
      );
    }

    if (!Number.isInteger(scope.stepIndex) || scope.stepIndex < 0) {
      throw new Error(
        `Invalid execution preview step index: ${scope.stepIndex}`
      );
    }
    const target = [...queue, ...finalStep].find(
      (candidate) => candidate.stepIndex === scope.stepIndex
    );
    if (!target) {
      throw new Error(
        `Execution preview step index is out of range: ${scope.stepIndex}`
      );
    }
    return target.step.enabled === false ? [] : [target];
  }

  private parallelGroupId(
    workflow: PromptFile,
    stepIndex: number
  ): string | undefined {
    return workflow.parallelGroups?.find(
      (group) => stepIndex >= group.startIndex && stepIndex <= group.endIndex
    )?.id;
  }

  private parallelGroupStartBoundary(
    workflow: PromptFile,
    stepIndex: number
  ): number {
    return (
      workflow.parallelGroups?.find(
        (group) => stepIndex >= group.startIndex && stepIndex <= group.endIndex
      )?.startIndex ?? stepIndex
    );
  }

  private substituteStep(
    step: WorkflowStep,
    variables: Record<string, string>,
    sourceDefinitionPath?: string
  ): Promise<WorkflowStep> {
    const stepType = getStepType(step);
    switch (stepType) {
      case STEP_TYPES.SCRIPT:
        return Promise.resolve(
          VarSubstitutor.applyToScriptStep(step as ScriptStep, variables)
        );
      case STEP_TYPES.PROMPT:
        return resolvePromptTextWithVariables(
          (step as PromptStep).prompt,
          variables,
          this.promptFileResolver,
          sourceDefinitionPath
        ).then((prompt) => ({ ...step, prompt }));
      case STEP_TYPES.WORKFLOW:
        if (!isSubWorkflowStep(step)) {
          return Promise.reject(new Error("Invalid workflow step"));
        }
        return Promise.resolve(step);
      default:
        return assertNever(stepType);
    }
  }

  private scriptAsPrompt(
    step: AuthoredScriptStep | SubWorkflowStep
  ): PromptStep {
    if (!isScriptStep(step)) {
      return {
        prompt: getWorkflowStepText(step),
        ...(step.name ? { name: step.name } : {}),
      };
    }
    return {
      prompt: "",
      ...(step.executionMode !== undefined
        ? { executionMode: step.executionMode }
        : {}),
      ...(step.errorBehavior !== undefined
        ? { errorBehavior: step.errorBehavior }
        : {}),
    };
  }

  private resolveSessionId(
    stepIndex: number,
    allSteps: WorkflowStep[],
    properties: ResolvedProperties,
    groupStartBoundary: number = stepIndex
  ): string | undefined {
    if (!properties.resumeSession || properties.sessionId === undefined) {
      if (!properties.resumeSession) return undefined;
      for (let index = groupStartBoundary - 1; index >= 0; index -= 1) {
        const previous = allSteps[index];
        const sessionId = getExecutionRuntime(previous)?.sessionId;
        if (
          typeof sessionId === "string" &&
          getExecutionRuntime(previous)?.harness === properties.harness &&
          SessionValidator.validate(sessionId, properties.harness)
        ) {
          return sessionId;
        }
      }
      return undefined;
    }
    if (typeof properties.sessionId === "number") {
      const referencedIndex = properties.sessionId - 1;
      if (
        referencedIndex < 0 ||
        referencedIndex >= groupStartBoundary ||
        referencedIndex >= allSteps.length
      ) {
        return undefined;
      }
      const referenced = getExecutionRuntime(
        allSteps[referencedIndex]
      )?.sessionId;
      return typeof referenced === "string" &&
        SessionValidator.validate(referenced, properties.harness)
        ? referenced
        : undefined;
    }
    return SessionValidator.validate(properties.sessionId, properties.harness)
      ? properties.sessionId
      : undefined;
  }

  private toResolvedPropertiesPreview(
    properties: ResolvedProperties,
    target: ResolvedExecutionTarget,
    conditions: ConditionPreview,
    sessionPresent: boolean,
    secretNames: readonly string[],
    skills: readonly string[],
    workflow: PromptFile
  ) {
    const version =
      this.options.capabilities.harnesses[properties.harness]?.version;
    const permission = properties.toolPermissions;
    const hooks: HookPreview[] = (properties.hooks ?? []).map((hook) => ({
      event: hook.event,
      command: hook.command,
      redactions: [],
      inlineConfigFragment: JSON.stringify(hook),
      inlineConfigRedactions: [],
    }));
    return {
      harnessId: properties.harness,
      ...(version ? { harnessVersion: version } : {}),
      ...(properties.model ? { model: properties.model } : {}),
      executionMode: properties.executionMode,
      continuationMode: properties.resumeSession ? "resume" : "new-session",
      session: {
        present: sessionPresent,
        resolutionSource: this.toPropertySource(target.sources.sessionId),
      },
      ...(properties.agent ? { agent: properties.agent } : {}),
      skills: [...skills],
      secrets: [...secretNames],
      mcpServerIds: (properties.mcpServers ?? []).map((server) =>
        typeof server === "string" ? server : server.id
      ),
      hooks,
      permissions: {
        ...(permission?.mode ? { mode: permission.mode } : {}),
        allowedRules: [...(permission?.allowedTools ?? [])],
        deniedRules: [...(permission?.deniedTools ?? [])],
      },
      limits: this.buildLimits(workflow.steps?.length ?? 0, workflow),
      conditions,
      propertySources: Object.fromEntries(
        Object.entries(target.sources).map(([key, source]) => [
          key,
          this.toPropertySource(source),
        ])
      ),
    };
  }

  /**
   * Read-only preview of the workflow's worktree configuration and, where
   * knowable without a real run identity, the directory it will execute in
   * plus the remapped `ExecutionWorkspace` prompt preparation should use for
   * that directory. Never creates a branch, worktree, or directory —
   * dry-run/preview only.
   *
   * The `executionWorkspace` result matters beyond the displayed command: a
   * worktree run's reference resolution (`@file`, `#selection`, `--add-dir`)
   * is scoped to the *execution* root, not the source checkout. Without this
   * remap, the preview would build attachments/`--add-dir` against the
   * source checkout and silently diverge from what the actual worktree run
   * does — see `WORKTREE_SUPPORT_PLAN.md`'s execution-workspace root split.
   * `executionWorkspace` is only populated when `plannedDirectory` is known
   * (always true for named mode; never for managed mode, whose directory
   * depends on a `RunRef` a dry run never allocates).
   */
  private async buildWorktreePreview(
    workflow: PromptFile,
    defaultWorktree: WorktreeDefaultConfig,
    variables: Record<string, string>
  ): Promise<{
    dto?: WorktreeExecutionPreview;
    executionWorkspace?: ExecutionWorkspace;
  }> {
    // `workflow` and `defaultWorktree` come from the run-start view, so the
    // branch, base and directory are already substituted; setup is a
    // dispatch field and is substituted here, as `WorktreeManager` does.
    const selection = resolveWorktreeSelection(
      workflow.worktree,
      defaultWorktree
    );
    if (!selection.config) {
      return {};
    }
    const { mode } = selection.config;
    const base = selection.config.base || undefined;
    const setupCommand = selection.config.setup
      ? VarSubstitutor.substitute(selection.config.setup, variables, false)
      : undefined;
    const branch =
      "branch" in selection.config && selection.config.branch
        ? selection.config.branch
        : undefined;
    const directory =
      "directory" in selection.config && selection.config.directory
        ? selection.config.directory
        : undefined;
    const workspaceRoot = this.options.workspaceRoot;
    const eligibility = await evaluateWorkspaceEligibility(
      this.options.namedWorkspaceRoots ?? []
    );
    if (!eligibility.eligible || !workspaceRoot) {
      return {
        dto: {
          mode,
          origin: selection.origin,
          branch,
          base,
          ...(setupCommand ? { setupCommand } : {}),
          eligible: false,
          eligibilityReason:
            eligibility.reason ??
            "No workspace root is available to place a worktree.",
          plannedDirectoryIsExact: false,
        },
      };
    }

    const placement =
      mode === WORKTREE_MODES.MANAGED
        ? await previewWorktreePlacement({
            sourceCheckoutRoot: workspaceRoot,
            mode: "managed",
          })
        : branch
          ? await previewWorktreePlacement({
              sourceCheckoutRoot: workspaceRoot,
              mode: "named",
              branch,
              directory,
            })
          : {
              isExact: false,
              notice: "Named worktree mode requires a branch.",
            };

    const executionWorkspace = placement.directory
      ? await this.worktreeManager.previewExecutionWorkspace(
          workspaceRoot,
          placement.directory,
          {
            stateRoot: workspaceRoot,
            namedWorkspaceRoots: this.options.namedWorkspaceRoots ?? [],
            workspaceRoots: this.options.workspaceRoots,
            approvedExternalRoots: this.options.approvedExternalRoots,
          }
        )
      : undefined;

    return {
      dto: {
        mode,
        origin: selection.origin,
        branch,
        base,
        ...(setupCommand ? { setupCommand } : {}),
        eligible: true,
        plannedDirectory: placement.directory,
        plannedDirectoryIsExact: placement.isExact,
        plannedDirectoryNotice: placement.notice,
        directory: placement.authoredDirectory ?? directory,
        directoryCurrentBranch: placement.directoryCurrentBranch,
        switchBlocker: placement.switchBlocker,
      },
      executionWorkspace,
    };
  }

  private toCommandPreview(
    plan: ExecutionPlan,
    provider: IHarnessAdapter,
    properties: ResolvedProperties,
    worktreePreview: WorktreeExecutionPreview | undefined
  ): CommandPreview {
    const args = [...plan.args];
    const mcpSecrets = (properties.mcpServers ?? [])
      .filter((server): server is McpServerConfig => typeof server !== "string")
      .flatMap((server) => [
        ...Object.values(server.env ?? {}),
        ...Object.values(server.headers ?? {}),
      ]);
    const redactedArgs = args.map(
      (arg) => redactPreviewText(arg, [], mcpSecrets).text
    );
    const executable = plan.resolvedCommand.command;
    const platform = this.options.platform ?? process.platform;
    const requiresShellVerbatimArgs =
      plan.resolvedCommand.requiresShellVerbatimArgs ?? false;
    const displayShell: CommandDisplayShell = requiresShellVerbatimArgs
      ? "cmd"
      : defaultCommandDisplayShell(platform);
    const displayCommand = renderCommandForDisplay(
      executable,
      redactedArgs,
      displayShell,
      { requiresShellVerbatimArgs }
    );
    const isInteractive =
      properties.executionMode === EXECUTION_MODES.INTERACTIVE;
    const environmentKeys = new Set<string>([
      ...Object.entries(
        isInteractive
          ? (provider.getInteractiveSpawnEnv?.() ?? {})
          : (provider.getHeadlessSpawnEnv?.() ?? {})
      )
        .filter(([, value]) => value !== undefined)
        .map(([key]) => key),
    ]);
    const promptOnStdin =
      !isInteractive &&
      (provider.config.headlessPromptDelivery ===
        HEADLESS_PROMPT_DELIVERIES.STDIN ||
        typeof provider.createHeadlessControlChannel === "function");
    return {
      executable,
      args: redactedArgs,
      displayCommand,
      displayShell,
      requiresShellVerbatimArgs,
      ...(promptOnStdin ? { promptOnStdin } : {}),
      cwd: this.resolveCwd(worktreePreview),
      environmentKeys: [...environmentKeys],
    };
  }

  /** The default cwd, or the worktree's planned directory when one is known. */
  private resolveCwd(
    worktreePreview: WorktreeExecutionPreview | undefined
  ): string {
    return (
      worktreePreview?.plannedDirectory ??
      this.options.cwd ??
      this.options.workspaceRoot ??
      process.cwd()
    );
  }

  private toPermissionPreview(
    plan: ExecutionPlan,
    properties: ResolvedProperties,
    stepDiagnostics: readonly CompatibilityDiagnostic[],
    executionWorkspace: ExecutionWorkspace | undefined
  ): PermissionApplicationPreview {
    const effective =
      plan.effectiveToolPermissions ?? properties.toolPermissions;
    const rules: PermissionRulePreview[] = [];
    for (const rule of effective?.allowedTools ?? []) {
      rules.push(
        this.toPermissionRule(
          PREVIEW_PERMISSION_ACTIONS.ALLOW,
          rule,
          plan.diagnostics
        )
      );
    }
    for (const rule of effective?.deniedTools ?? []) {
      rules.push(
        this.toPermissionRule(
          PREVIEW_PERMISSION_ACTIONS.DENY,
          rule,
          plan.diagnostics
        )
      );
    }
    return {
      ...(effective?.mode ? { effectiveMode: effective.mode } : {}),
      rules,
      nativeArguments: [...plan.permissionApplication.cliArgs],
      ...(plan.permissionApplication.workspaceMutation
        ? {
            workspaceMutation: this.toWorkspaceMutation(
              plan.permissionApplication.workspaceMutation,
              executionWorkspace
            ),
          }
        : {}),
      diagnostics: this.dedupeDiagnostics([
        ...plan.permissionApplication.diagnostics,
        ...stepDiagnostics,
      ]),
    };
  }

  private toPermissionRule(
    action: PreviewPermissionAction,
    rule: string,
    diagnostics: readonly CompatibilityDiagnostic[]
  ): PermissionRulePreview {
    const relevant = diagnostics.find(
      (diagnostic) =>
        diagnostic.capability ===
        (action === PREVIEW_PERMISSION_ACTIONS.ALLOW
          ? "allowedTools"
          : "deniedTools")
    );
    const status = relevant
      ? relevant.code.toLowerCase().includes("unsupported") ||
        relevant.code.toLowerCase().includes("notenforced")
        ? PREVIEW_PERMISSION_RULE_STATUSES.IGNORED
        : relevant.code.toLowerCase().includes("partial")
          ? PREVIEW_PERMISSION_RULE_STATUSES.PARTIAL
          : PREVIEW_PERMISSION_RULE_STATUSES.UNVERIFIED
      : PREVIEW_PERMISSION_RULE_STATUSES.APPLIED;
    return {
      action,
      rule,
      status,
      ...(status === PREVIEW_PERMISSION_RULE_STATUSES.APPLIED
        ? { nativeRule: rule }
        : { reason: relevant?.message }),
    };
  }

  private toMcpPreview(
    properties: ResolvedProperties,
    plan: ExecutionPlan
  ): McpApplicationPreview {
    const servers: McpServerPreview[] = (properties.mcpServers ?? []).map(
      (server) => {
        if (typeof server === "string") {
          return {
            id: server,
            transport: "named",
            toolFilters: [],
            environmentKeys: [],
          };
        }
        const toolFilters = [
          ...(server.autoApprove === true
            ? ["*"]
            : Array.isArray(server.autoApprove)
              ? server.autoApprove
              : []),
          ...(server.deniedTools ?? []).map((tool) => `!${tool}`),
        ];
        return {
          id: server.id,
          transport: server.command
            ? "stdio"
            : (server.transport ?? "streamable-http"),
          toolFilters,
          environmentKeys: Object.keys(server.env ?? {}),
          inlineConfigFragment: JSON.stringify({
            id: server.id,
            transport: server.command
              ? "stdio"
              : (server.transport ?? "streamable-http"),
            toolFilters,
            environmentKeys: Object.keys(server.env ?? {}),
          }),
          inlineConfigRedactions: [],
        };
      }
    );
    const hasMcp = servers.length > 0;
    const args = plan.providerPreparation.cliArgs;
    const injectionMethod = !hasMcp
      ? "none"
      : args.includes("--mcp-config")
        ? "cli-argument"
        : args.includes("-c")
          ? "inline-cli-config"
          : plan.mutations.some((mutation) =>
                mutation.description?.toLowerCase().includes("opencode")
              )
            ? "process-environment"
            : "provider-native";
    return { injectionMethod, servers };
  }

  private toWorkspaceMutations(
    plan: ExecutionPlan,
    executionWorkspace: ExecutionWorkspace | undefined
  ): WorkspaceMutationPreview[] {
    return plan.mutations.map((mutation) =>
      this.toWorkspaceMutation(mutation, executionWorkspace)
    );
  }

  /**
   * A workflow running in a worktree writes its per-run temp artifacts
   * (prompt files, MCP/hook config) under `<executionRoot>/.ctrlyoke/temp`,
   * not the source checkout's — see `ExecutionWorkspace.executionRoot`. Using
   * only `workspaceRoot` here would flag every one of those as an out-of-tree
   * "shared" mutation even though they're cleaned up with the run.
   */
  private toWorkspaceMutation(
    mutation: PreparedMutation,
    executionWorkspace: ExecutionWorkspace | undefined
  ): WorkspaceMutationPreview {
    const tempRootBase =
      executionWorkspace?.executionRoot ?? this.options.workspaceRoot;
    const tempRoot = tempRootBase
      ? foldPathForCompare(
          path.resolve(
            tempRootBase,
            PATH_CONSTANTS.CTRLYOKE_DIR,
            PATH_CONSTANTS.TEMP_DIR
          )
        )
      : undefined;
    const mutationPath = mutation.path
      ? foldPathForCompare(path.resolve(mutation.path))
      : undefined;
    const relativePath =
      tempRoot && mutationPath
        ? path.relative(tempRoot, mutationPath)
        : undefined;
    const isRunLocal =
      !mutationPath ||
      (relativePath !== undefined && !relativePathEscapes(relativePath));
    const scope = isRunLocal
      ? PREVIEW_MUTATION_SCOPES.RUN_LOCAL
      : PREVIEW_MUTATION_SCOPES.SHARED;
    return {
      ...(mutation.path ? { path: mutation.path } : {}),
      scope,
      ownedKeys:
        mutation.ownedKeys ??
        (mutation.intendedContent
          ? this.extractOwnedKeys(mutation.intendedContent)
          : []),
      operation: mutation.path ? "write-or-update" : "process-local",
      ...(scope === PREVIEW_MUTATION_SCOPES.SHARED
        ? {
            warning: `Workspace-wide side effect: ${mutation.description ?? "the harness configuration will be updated"}.`,
          }
        : {}),
    };
  }

  private extractOwnedKeys(content: string): string[] {
    try {
      const parsed = JSON.parse(content) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return Object.keys(parsed as Record<string, unknown>);
      }
    } catch {
      // TOML and other provider formats are handled by the conservative matcher.
    }
    return [
      ...content.matchAll(/^\s*["']?([A-Za-z0-9_.-]+)["']?\s*[:=]/gm),
    ].map((match) => match[1]);
  }

  private buildVariablesPreview(
    variables: Record<string, string>,
    request: ExecutionPreviewRequest
  ): VariableResolutionPreview[] {
    return Object.entries(variables).map(([name, value]) => ({
      name,
      source:
        request.variables && name in request.variables
          ? PREVIEW_PROPERTY_SOURCES.PROMPT
          : PREVIEW_PROPERTY_SOURCES.WORKFLOW,
      value,
      redactions: [],
    }));
  }

  private buildConditions(
    pre: PreCondition | undefined,
    end: EndCondition | undefined,
    errorBehavior: ErrorBehavior | undefined
  ): ConditionPreview {
    const retries = resolveRetryBudget(
      end,
      this.retryBudgetDefaults()
    ).anyRetryBudget;
    const retry: RetryPreview = {
      maxAttempts: isUnlimited(retries) ? -1 : retries + 1,
      ...(end?.timeoutSec !== undefined ? { backoffSeconds: 0 } : {}),
    };
    return {
      pre: [this.toConditionDefinition("pre", pre)],
      end: [this.toConditionDefinition("end", end)],
      retry,
      ...(errorBehavior
        ? { errorBehavior: this.describeErrorBehavior(errorBehavior) }
        : {}),
    };
  }

  private retryBudgetDefaults(): RetryBudgetDefaults {
    return {
      maxRetries: ConfigurationUtils.getDefaultMaxRetries(),
      retryPrompt: ConfigurationUtils.getDefaultRetryPrompt(),
      passRetryPrompt: ConfigurationUtils.getDefaultPassRetryPrompt(),
    };
  }

  private toConditionDefinition(
    kind: "pre" | "end",
    condition: PreCondition | EndCondition | undefined
  ): ConditionDefinitionPreview {
    if (!condition) return { kind, configured: false };
    const scriptPath =
      condition.script.split(/[\\/]/).pop() || condition.script;
    return {
      kind,
      configured: true,
      scriptPath,
      description: [
        formatComparison(condition),
        condition.timeoutSec !== undefined
          ? `timeout=${condition.timeoutSec}s`
          : undefined,
        `onPass=${condition.onPass ?? CONDITION_ACTIONS.CONTINUE}`,
        `onFail=${
          kind === "pre"
            ? (condition.onFail ?? CONDITION_ACTIONS.SKIP_PROMPT)
            : resolveEffectiveEndConditionOnFail(
                condition,
                this.retryBudgetDefaults()
              )
        }`,
      ]
        .filter((part): part is string => Boolean(part))
        .join(", "),
    };
  }

  private describeErrorBehavior(errorBehavior: ErrorBehavior): string {
    return [
      `onError=${errorBehavior.onError}`,
      errorBehavior.maxRetries !== undefined
        ? `maxRetries=${errorBehavior.maxRetries}`
        : undefined,
      errorBehavior.retryDelaySec !== undefined
        ? `retryDelaySec=${errorBehavior.retryDelaySec}s`
        : undefined,
    ]
      .filter((part): part is string => Boolean(part))
      .join(", ");
  }

  private unresolvedScriptReferenceDiagnostics(
    step: WorkflowStep,
    workflow: PromptFile,
    harnessId: HarnessId
  ): CompatibilityDiagnostic[] {
    if (!isScriptStep(step) || !isScriptStepReference(step)) return [];
    const result = resolveScriptStepReference(workflow, step);
    if (result.resolved) return [];
    return [
      {
        code: COMPATIBILITY_DIAGNOSTIC_CODES.CONDITION_PRESET_UNRESOLVED,
        severity: "warning",
        harnessId,
        capability: "use",
        state: {
          fidelity: CAPABILITY_FIDELITIES.UNSUPPORTED,
          mechanism: CAPABILITY_MECHANISMS.NONE,
          verification: CAPABILITY_VERIFICATION_STATUSES.VERIFIED,
        },
        message: `use: ${result.message}`,
      },
    ];
  }

  private buildScriptCommand(
    step: AuthoredScriptStep,
    worktreePreview: WorktreeExecutionPreview | undefined
  ): CommandPreview {
    // An unresolved reference has no script; the preview warns about it.
    const invocation = resolveShellInvocation(
      isScriptStepReference(step) ? "" : step.script,
      isScriptStepReference(step) ? undefined : step.shell,
      this.options.platform ?? process.platform
    );
    const { executable, args, shellKind } = invocation;
    const displayShell: CommandDisplayShell =
      shellKind === SHELL_KINDS.PWSH || shellKind === SHELL_KINDS.POWERSHELL
        ? COMMAND_DISPLAY_SHELLS.POWERSHELL
        : shellKind === SHELL_KINDS.CMD
          ? COMMAND_DISPLAY_SHELLS.CMD
          : COMMAND_DISPLAY_SHELLS.POSIX;
    const requiresShellVerbatimArgs = shellKind === SHELL_KINDS.CMD;
    const displayCommand = renderCommandForDisplay(
      executable,
      args,
      displayShell,
      { requiresShellVerbatimArgs }
    );
    return {
      executable,
      args,
      displayCommand,
      displayShell,
      requiresShellVerbatimArgs,
      cwd: this.resolveCwd(worktreePreview),
      environmentKeys: [],
    };
  }

  private buildLimits(
    stepCount: number,
    workflow: PromptFile
  ): ExecutionLimitsPreview {
    const config =
      this.options.dynamicQueueConfig ??
      ConfigurationUtils.getDynamicQueueConfig();
    const violations: string[] = [];
    const workflowMaxSteps = workflow.maxSteps;
    const effectiveMaxSteps = resolveEffectiveMaxSteps(
      workflowMaxSteps,
      config?.maxSteps ?? ConfigurationUtils.getGlobalMaxSteps()
    );
    if (exceedsLimit(stepCount, effectiveMaxSteps)) {
      violations.push(
        `Step count ${stepCount} exceeds limit ${effectiveMaxSteps}`
      );
    }
    return {
      maxQueueSteps: effectiveMaxSteps,
      maxExecutionSeconds: config.maxWorkflowExecutionTime,
      maxPromptTimeoutSeconds: ConfigurationUtils.getPromptTimeoutSeconds(),
      scriptTimeoutSeconds: ConfigurationUtils.getScriptTimeoutSeconds(),
      violations,
      maxStepsSource: getEffectiveMaxStepsSource(workflowMaxSteps),
    };
  }

  private stepDiagnostics(
    target: PreviewStepTarget,
    diagnostics: readonly CompatibilityDiagnostic[]
  ): CompatibilityDiagnostic[] {
    return diagnostics.filter((diagnostic) =>
      target.isFinalStep
        ? diagnostic.consumer?.kind === FINAL_STEP_PHASES.FINAL_STEP
        : diagnostic.consumer?.kind === FINAL_STEP_PHASES.QUEUE &&
          diagnostic.consumer.stepIndex === target.stepIndex
    );
  }

  /**
   * Collapse diagnostics that state the same fact in the same words while
   * retaining distinct authored locations. Analyzer diagnostics carry the
   * RFC 6901 pointer needed by the editor; a provider mapper's equivalent
   * location-less diagnostic is suppressed when that richer fact exists.
   */
  private dedupeDiagnostics(
    diagnostics: readonly CompatibilityDiagnostic[]
  ): CompatibilityDiagnostic[] {
    const baseKey = (diagnostic: CompatibilityDiagnostic): string =>
      JSON.stringify([
        diagnostic.code,
        diagnostic.harnessId,
        diagnostic.capability,
        diagnostic.message,
      ]);
    const locatedKeys = new Set(
      diagnostics
        .filter((diagnostic) => diagnostic.propertyPointer)
        .map(baseKey)
    );
    const seen = new Set<string>();
    return diagnostics.filter((diagnostic) => {
      const key = baseKey(diagnostic);
      if (!diagnostic.propertyPointer && locatedKeys.has(key)) return false;
      const locationKey = diagnostic.propertyPointer
        ? `${key}:${diagnostic.propertyPointer}`
        : key;
      if (seen.has(locationKey)) return false;
      seen.add(locationKey);
      return true;
    });
  }

  private toPropertySource(source: string | undefined): PreviewPropertySource {
    switch (source) {
      case PREVIEW_PROPERTY_SOURCES.PROMPT:
        return PREVIEW_PROPERTY_SOURCES.PROMPT;
      case PREVIEW_PROPERTY_SOURCES.WORKFLOW:
        return PREVIEW_PROPERTY_SOURCES.WORKFLOW;
      default:
        return PREVIEW_PROPERTY_SOURCES.GLOBAL_DEFAULT;
    }
  }

  private resolveWorkflowName(request: ExecutionPreviewRequest): string {
    return this.resolveNamedWorkflow(request) || "Unnamed workflow";
  }

  /** The workflow's name, else its file's; undefined when it has neither. */
  private resolveNamedWorkflow(
    request: ExecutionPreviewRequest
  ): string | undefined {
    return (
      request.workflowName?.trim() ||
      this.getWorkflowName(request.workflow) ||
      (request.sourcePath ? extractWorkflowName(request.sourcePath) : undefined)
    );
  }

  private getWorkflowName(workflow: PromptFile): string | undefined {
    return typeof workflow.name === "string"
      ? workflow.name.trim() || undefined
      : undefined;
  }
}

/** PowerShell is the default shell for this audience's terminals (VS Code
 * integrated terminal, Windows Terminal) — cmd.exe stays available as an
 * explicit dashboard toggle, not the default rendering. */
export function defaultCommandDisplayShell(
  platform: NodeJS.Platform
): CommandDisplayShell {
  return platform === "win32" ? "powershell" : "posix";
}
